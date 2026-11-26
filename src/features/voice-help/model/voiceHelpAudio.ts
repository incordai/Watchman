// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { stopSpeaking } from "../../voice/model/speech";
import {
  VOICE_HELP_SPEAKING_EVENT,
  sentenceAt,
  type PublishedVoiceHelpIndex,
  type PublishedVoiceHelpPage,
} from "./voiceHelp";

const CLIP_BASE = "/voice-help";
const RESUME_TIMEOUT_MS = 80;

let indexPromise: Promise<PublishedVoiceHelpIndex | null> | null = null;
const pagePromises = new Map<string, Promise<PublishedVoiceHelpPage | null>>();

/** True when `body` has the lists the help blob reads from the published index: its pages and its asks. */
export function isVoiceHelpIndex(body: unknown): body is PublishedVoiceHelpIndex {
  if (typeof body !== "object" || body === null) return false;
  const { pages, asks } = body as Partial<Record<keyof PublishedVoiceHelpIndex, unknown>>;
  return Array.isArray(pages) && Array.isArray(asks);
}

/** Fetches `public/voice-help/index.json` (same schema as incord-website); resets cache on failure so the next click can retry. */
export function loadVoiceHelpIndex(): Promise<PublishedVoiceHelpIndex | null> {
  if (!indexPromise) {
    if (typeof fetch !== "function") return Promise.resolve(null);
    indexPromise = fetch(`${CLIP_BASE}/index.json`)
      .then((res) => {
        if (!res.ok) {
          indexPromise = null;
          return null;
        }
        return res.json() as Promise<unknown>;
      })
      .then((body) => {
        if (body === null || isVoiceHelpIndex(body)) return body;
        // Not the help index (a page served in its place, a file of another shape): the blob keeps its built-in topics.
        indexPromise = null;
        return null;
      })
      .catch(() => {
        indexPromise = null;
        return null;
      });
  }
  return indexPromise;
}

/** Fetches one page's published JSON (`public/voice-help/pages/<slug>.json`); resets cache on failure. */
export function loadVoiceHelpPublishedPage(file: string): Promise<PublishedVoiceHelpPage | null> {
  const existing = pagePromises.get(file);
  if (existing) return existing;
  if (typeof fetch !== "function") return Promise.resolve(null);
  const next = fetch(`${CLIP_BASE}/${file}`)
    .then((res) => {
      if (!res.ok) {
        pagePromises.delete(file);
        return null;
      }
      return res.json() as Promise<PublishedVoiceHelpPage>;
    })
    .catch(() => {
      pagePromises.delete(file);
      return null;
    });
  pagePromises.set(file, next);
  return next;
}

/** Resets cached index and page files (used by unit tests). */
export function resetVoiceHelpClipIndexCache(): void {
  indexPromise = null;
  pagePromises.clear();
}

/** Every other unmuted audio/video element currently playing on the page. */
export function othersSounding(own: HTMLMediaElement | null): HTMLMediaElement[] {
  if (typeof document === "undefined") return [];
  return [...document.querySelectorAll<HTMLMediaElement>("audio, video")].filter(
    (m) => m !== own && !m.paused && !m.muted,
  );
}

export type VoiceHelpPlaybackCallbacks = {
  instanceId: string;
  onLine: (line: string) => void;
  onLevel: (level: number) => void;
  onEnded: () => void;
};

function isContextRunning(ctx: AudioContext): boolean {
  return ctx.state === "running";
}

async function resumeAudioContext(ctx: AudioContext): Promise<boolean> {
  if (isContextRunning(ctx)) return true;
  try {
    await Promise.race([
      ctx.resume(),
      new Promise<void>((resolve) => setTimeout(resolve, RESUME_TIMEOUT_MS)),
    ]);
  } catch {
    return false;
  }
  return isContextRunning(ctx);
}

/**
 * Plays a voice-help script exclusively from pre-recorded local MP3 clips
 * (`public/voice-help/<id>.mp3`), never running live TTS on the fly, while
 * driving live audio level (`0..1`) and synced sentence captions.
 */
export class VoiceHelpPlayer {
  private audio: HTMLAudioElement | null = null;
  private meter: { ctx: AudioContext; analyser: AnalyserNode } | null = null;
  private raf = 0;
  private mode: "idle" | "mp3" = "idle";
  private paused = false;
  private activeSay = "";
  private activeRun = 0;
  private callbacks: VoiceHelpPlaybackCallbacks;

  constructor(callbacks: VoiceHelpPlaybackCallbacks) {
    this.callbacks = callbacks;
  }

  attachAudioElement(el: HTMLAudioElement | null): void {
    this.audio = el;
  }

  isPaused(): boolean {
    return this.paused;
  }

  isPlaying(): boolean {
    return this.mode !== "idle" && !this.paused;
  }

  async play(id: string, say: string, gesture: boolean, fileOverride?: string): Promise<void> {
    this.stopInternal(false);
    const runId = ++this.activeRun;
    this.activeSay = say;
    this.paused = false;

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(VOICE_HELP_SPEAKING_EVENT, {
          detail: { instance: this.callbacks.instanceId, id },
        }),
      );
    }
    for (const m of othersSounding(this.audio)) m.pause();
    stopSpeaking();
    this.callbacks.onLine(sentenceAt(say, 0));

    const index = fileOverride ? null : await loadVoiceHelpIndex();
    if (runId !== this.activeRun) return;

    const audioEl = this.audio;
    if (!audioEl) {
      this.stopInternal(true);
      return;
    }

    const sharedKey = id.startsWith("shared-") ? id.slice("shared-".length) : "";
    const sharedFile =
      sharedKey && index?.shared && sharedKey in index.shared
        ? index.shared[sharedKey as keyof typeof index.shared]?.file
        : undefined;
    const file = fileOverride ?? sharedFile ?? `${id}.mp3`;
    const started = await this.playMp3(audioEl, `${CLIP_BASE}/${file}`, runId, gesture);
    if (!started && runId === this.activeRun) {
      this.stopInternal(true);
    }
  }

  private async playMp3(
    a: HTMLAudioElement,
    src: string,
    runId: number,
    gesture: boolean,
  ): Promise<boolean> {
    if (gesture && !this.meter && typeof AudioContext !== "undefined") {
      let ctx: AudioContext | null = null;
      try {
        ctx = new AudioContext();
        // Only attach createMediaElementSource if the context is actually running;
        // otherwise it would route the <audio> element into a suspended graph (silent).
        const running = await resumeAudioContext(ctx);
        if (runId !== this.activeRun) {
          void ctx.close().catch(() => undefined);
          return true;
        }
        if (running) {
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          ctx.createMediaElementSource(a).connect(analyser);
          analyser.connect(ctx.destination);
          this.meter = { ctx, analyser };
        } else {
          void ctx.close().catch(() => undefined);
        }
      } catch {
        if (ctx) void ctx.close().catch(() => undefined);
      }
    } else if (this.meter?.ctx.state === "suspended") {
      await resumeAudioContext(this.meter.ctx);
      if (runId !== this.activeRun) return true;
    }

    this.mode = "mp3";
    a.src = src;
    try {
      await a.play();
    } catch {
      if (runId === this.activeRun) {
        this.mode = "idle";
      }
      return false;
    }
    if (runId !== this.activeRun) {
      a.pause();
      return true;
    }
    this.startLevelLoop();
    return true;
  }

  pause(): void {
    if (this.mode === "idle" || this.paused) return;
    this.paused = true;
    this.stopLevelLoop();
    this.callbacks.onLevel(0);
    this.audio?.pause();
  }

  resume(): void {
    if (this.mode === "idle" || !this.paused) return;
    this.paused = false;
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(VOICE_HELP_SPEAKING_EVENT, {
          detail: { instance: this.callbacks.instanceId },
        }),
      );
    }
    for (const m of othersSounding(this.audio)) m.pause();
    stopSpeaking();
    if (this.audio) {
      if (this.meter?.ctx.state === "suspended") {
        void resumeAudioContext(this.meter.ctx);
      }
      this.startLevelLoop();
      void this.audio.play().catch(() => this.stop());
    }
  }

  onAudioTimeUpdate(currentTime: number, duration: number): void {
    if (this.mode !== "mp3" || !duration || !this.activeSay) return;
    this.callbacks.onLine(sentenceAt(this.activeSay, currentTime / duration));
  }

  onAudioEnded(): void {
    if (this.mode !== "mp3") return;
    this.stopLevelLoop();
    this.mode = "idle";
    this.paused = false;
    this.callbacks.onLevel(0);
    this.callbacks.onEnded();
  }

  stop(): void {
    this.stopInternal(true);
  }

  private stopInternal(notifyEnded: boolean): void {
    this.activeRun += 1;
    this.stopLevelLoop();
    const wasMode = this.mode;
    this.mode = "idle";
    this.paused = false;
    if (wasMode === "mp3" && this.audio) {
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load();
    }
    this.callbacks.onLevel(0);
    if (notifyEnded) this.callbacks.onEnded();
  }

  private startLevelLoop(): void {
    this.stopLevelLoop();
    if (typeof requestAnimationFrame === "undefined") return;
    const data = new Uint8Array(128);
    const tick = () => {
      if (this.mode === "mp3" && this.meter) {
        this.meter.analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
        this.callbacks.onLevel(peak / 128);
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stopLevelLoop(): void {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  dispose(): void {
    this.stopInternal(false);
    if (this.meter) {
      void this.meter.ctx.close().catch(() => undefined);
      this.meter = null;
    }
  }
}
