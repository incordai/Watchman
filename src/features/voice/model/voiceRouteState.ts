// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { fetchEngine } from "../../memory/model/memoryEngine";
import { appLog } from "../../../shared/appLog";

export type VoiceRouteKind = "local" | "vps";
export type VoiceDivertDirection = "vps-to-local" | "local-to-vps";
export type VoiceDivertPhase = "diverting" | "warming" | "ready";

export interface VoiceResourceMetrics {
  ramPct: number | null;
  cpuPct: number | null;
  gpuPct: number | null;
  thresholdPct: number;
}

export interface VoiceDivertBanner {
  active: boolean;
  direction: VoiceDivertDirection;
  phase: VoiceDivertPhase;
  reason: string;
  sttWarm: boolean;
  ttsWarm: boolean;
}

export interface VoiceRouteSnapshot {
  route: VoiceRouteKind;
  metrics: VoiceResourceMetrics;
  divert: VoiceDivertBanner | null;
}

const DEFAULT_THRESHOLD_PCT = 40;
const WARM_POLL_MS = 300;
const WARM_MAX_MS = 15_000;
const READY_HOLD_MS = 750;
const VPS_DIVERT_HOLD_MS = 900;

let snapshot: VoiceRouteSnapshot = {
  route: "local",
  metrics: {
    ramPct: null,
    cpuPct: null,
    gpuPct: null,
    thresholdPct: DEFAULT_THRESHOLD_PCT,
  },
  divert: null,
};

const listeners = new Set<() => void>();
let activeTransition: Promise<void> | null = null;
let transitionSeq = 0;

function emit() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function voiceRouteSnapshot(): VoiceRouteSnapshot {
  return snapshot;
}

export function subscribeVoiceRoute(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isVoiceDiverting(): boolean {
  return Boolean(snapshot.divert?.active);
}

/**
 * Suspends outgoing STT / TTS calls while a voice divert or local model
 * warm-up is in progress so nothing stalls or drops silently mid-switch.
 */
export async function waitUntilVoiceRouteReady(signal?: AbortSignal): Promise<void> {
  const pending = activeTransition;
  if (!pending) return;
  if (!signal) {
    await pending;
    return;
  }
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    pending.finally(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}

function parsePctHeader(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null;
}

/**
 * Inspects Inmem's voice provenance headers (`x-voice-route`, `x-voice-fallback`,
 * `x-voice-fallback-reason`, `x-ram-pct`, `x-cpu-pct`, `x-gpu-pct`) and triggers
 * the transparent Computer <-> Server divert flow whenever a route switch occurs.
 */
export function observeVoiceResponseHeaders(headers?: Headers | null): void {
  if (!headers || typeof headers.get !== "function") return;
  const rawRoute = headers.get("x-voice-route");
  const nextRoute: VoiceRouteKind = rawRoute === "vps" ? "vps" : rawRoute === "local" ? "local" : snapshot.route;
  const ramPct = parsePctHeader(headers, "x-ram-pct") ?? snapshot.metrics.ramPct;
  const cpuPct = parsePctHeader(headers, "x-cpu-pct") ?? snapshot.metrics.cpuPct;
  const gpuPct = parsePctHeader(headers, "x-gpu-pct") ?? snapshot.metrics.gpuPct;

  const metricsChanged =
    nextRoute !== snapshot.route ||
    ramPct !== snapshot.metrics.ramPct ||
    cpuPct !== snapshot.metrics.cpuPct ||
    gpuPct !== snapshot.metrics.gpuPct;

  if (metricsChanged) {
    snapshot = {
      ...snapshot,
      route: nextRoute,
      metrics: {
        ...snapshot.metrics,
        ramPct,
        cpuPct,
        gpuPct,
      },
    };
    emit();
  }

  const fb = headers.get("x-voice-fallback");
  if (fb === "vps-to-local" || fb === "local-to-vps") {
    const reason =
      headers.get("x-voice-fallback-reason")?.trim() ||
      (fb === "vps-to-local"
        ? "Latency issue detected — falling back to local models"
        : "Local load above 40% — diverting voice to Incord VPS");
    void triggerVoiceDivert(fb, reason);
  }
}

export interface WarmupPoller {
  pollLocalStatus: () => Promise<{ sttLoaded: boolean; ttsLoaded: boolean }>;
  sleep: (ms: number) => Promise<void>;
  stopSpeech: () => void;
}

let stopSpeechHandler: () => void = () => undefined;

/** Registered by `speech.ts` at module load so we never introduce a circular import. */
export function registerVoiceStopHandler(handler: () => void): void {
  stopSpeechHandler = handler;
}

const defaultPoller: WarmupPoller = {
  async pollLocalStatus() {
    const [sttResp, ttsResp] = await Promise.all([
      fetchEngine(`${ENGINE_API.voice.status}?keep_warm=1&force_local=1`, { timeoutMs: 4_000 }).catch(() => null),
      fetchEngine(`${ENGINE_API.voice.speechStatus}?keep_warm=1&force_local=1`, { timeoutMs: 4_000 }).catch(() => null),
    ]);
    const sttJson = sttResp?.ok ? ((await sttResp.json().catch(() => null)) as { loaded?: boolean } | null) : null;
    const ttsJson = ttsResp?.ok ? ((await ttsResp.json().catch(() => null)) as { loaded?: boolean } | null) : null;
    return {
      sttLoaded: sttJson?.loaded === true,
      ttsLoaded: ttsJson?.loaded === true,
    };
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  stopSpeech: () => stopSpeechHandler(),
};

let poller: WarmupPoller = defaultPoller;

/**
 * Starts a visible transparent divert transition in either direction:
 *   - `vps-to-local`: pauses speech, holds new STT/TTS, warms local STT+TTS
 *     with `force_local=1` until both report loaded, then resumes smoothly.
 *   - `local-to-vps`: pauses speech briefly while switching to VPS, shows
 *     the Computer -> Server animation, then resumes smoothly.
 */
export function triggerVoiceDivert(
  direction: VoiceDivertDirection,
  reason: string,
): Promise<void> {
  // Deduplicate if the exact same divert is already in progress.
  if (activeTransition && snapshot.divert?.active && snapshot.divert.direction === direction) {
    return activeTransition;
  }

  const seq = ++transitionSeq;
  appLog("voice.route_divert", `dir=${direction} reason=${reason}`);
  poller.stopSpeech();

  const run = async () => {
    snapshot = {
      ...snapshot,
      route: direction === "vps-to-local" ? "local" : "vps",
      divert: {
        active: true,
        direction,
        phase: direction === "vps-to-local" ? "warming" : "diverting",
        reason,
        sttWarm: false,
        ttsWarm: false,
      },
    };
    emit();

    if (direction === "vps-to-local") {
      const deadline = Date.now() + WARM_MAX_MS;
      while (seq === transitionSeq && Date.now() < deadline) {
        const { sttLoaded, ttsLoaded } = await poller.pollLocalStatus();
        if (seq !== transitionSeq) return;
        snapshot = {
          ...snapshot,
          divert: snapshot.divert
            ? { ...snapshot.divert, sttWarm: sttLoaded, ttsWarm: ttsLoaded }
            : null,
        };
        emit();
        if (sttLoaded && ttsLoaded) break;
        await poller.sleep(WARM_POLL_MS);
      }
    } else {
      await poller.sleep(VPS_DIVERT_HOLD_MS);
    }

    if (seq !== transitionSeq) return;
    snapshot = {
      ...snapshot,
      divert: snapshot.divert
        ? { ...snapshot.divert, phase: "ready", sttWarm: true, ttsWarm: true }
        : null,
    };
    emit();

    await poller.sleep(READY_HOLD_MS);
    if (seq !== transitionSeq) return;
    snapshot = {
      ...snapshot,
      divert: null,
    };
    activeTransition = null;
    emit();
  };

  activeTransition = run();
  return activeTransition;
}

/** Tests only: inject a fast poller and reset module state. */
export function resetVoiceRouteForTests(custom?: Partial<WarmupPoller>): void {
  transitionSeq += 1;
  activeTransition = null;
  poller = { ...defaultPoller, ...custom };
  snapshot = {
    route: "local",
    metrics: {
      ramPct: null,
      cpuPct: null,
      gpuPct: null,
      thresholdPct: DEFAULT_THRESHOLD_PCT,
    },
    divert: null,
  };
  emit();
}
