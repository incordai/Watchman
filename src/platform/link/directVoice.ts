// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Direct Mobile PWA → VPS Free Voice client (`incord-stt-fast` + `incord-tts`).
 *
 * On the hosted phone app (`watchman.incord.ai`), routing audio through the
 * desktop WebSocket relay (`engine.request`) adds 4-6 extra network hops,
 * base64 inflation, buffered TTS, and desktop CPU/RAM load (and boomerangs back
 * to the VPS anyway whenever desktop RAM >= 40%).
 *
 * Instead, once the phone is paired, it authenticates directly to the VPS
 * `/v1/link/u/{account}/audio/*` endpoints using its existing paired
 * `deviceToken`. On any error or timeout, direct mode cools down for 60s and
 * callers transparently fall back to the desktop relay (`fetchEngine`).
 */

import { LINK_RELAY_ORIGIN } from "../../config/engineApi";
import { pcm16Samples } from "../../features/voice/model/pcm16";
import { appLog } from "../../shared/appLog";

export interface DirectVoiceAuth {
  account: string;
  deviceToken: string;
}

const DIRECT_STT_TIMEOUT_MS = 25_000;
const DIRECT_TTS_TIMEOUT_MS = 30_000;
const DIRECT_COOLDOWN_MS = 60_000;
const DIRECT_PREF_KEY = "watchman.mobile.directVoice";

let activeAuth: DirectVoiceAuth | null = null;
let cooldownUntilMs = 0;

/** Store or clear the paired phone's direct voice credentials (kept in memory only). */
export function setDirectVoiceAuth(auth: DirectVoiceAuth | null): void {
  activeAuth = auth && auth.account && auth.deviceToken ? { ...auth } : null;
  if (!activeAuth) cooldownUntilMs = 0;
}

/** Optional user override (`localStorage`: `"off"` forces desktop relay). Default is on. */
export function isDirectVoiceEnabledByPref(): boolean {
  try {
    return localStorage.getItem(DIRECT_PREF_KEY) !== "off";
  } catch {
    return true;
  }
}

/** True when direct mobile → VPS voice is armed and not in failure cooldown. */
export function isDirectVoiceActive(nowMs = Date.now()): boolean {
  if (!activeAuth) return false;
  if (!isDirectVoiceEnabledByPref()) return false;
  return nowMs >= cooldownUntilMs;
}

/** Reset module state for unit tests. */
export function resetDirectVoiceForTests(): void {
  activeAuth = null;
  cooldownUntilMs = 0;
}

/** Build the base `/v1/link/u/{account}/audio` URL (same-origin on watchman.incord.ai). */
export function directVoiceBaseUrl(account: string): string {
  const encoded = encodeURIComponent(account);
  if (
    typeof location !== "undefined" &&
    (location.hostname === "watchman.incord.ai" || location.hostname === "api.incord.ai")
  ) {
    return `${location.origin}/v1/link/u/${encoded}/audio`;
  }
  return `${LINK_RELAY_ORIGIN.replace(/\/+$/, "")}/v1/link/u/${encoded}/audio`;
}

function markDirectFailure(reason: string): void {
  cooldownUntilMs = Date.now() + DIRECT_COOLDOWN_MS;
  appLog("voice.direct_vps", `fallback_to_relay cooldown_s=${DIRECT_COOLDOWN_MS / 1000} reason=${reason}`);
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Strip 44-byte RIFF/WAVE header if present and return raw 16-bit PCM bytes. */
export function extractPcm16FromWavOrRaw(bytes: Uint8Array): Uint8Array {
  if (
    bytes.byteLength > 44 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46    // F
  ) {
    // Walk RIFF chunks to find the exact "data" subchunk offset (handles >44B headers too).
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 12;
    while (offset + 8 <= bytes.byteLength) {
      const id =
        String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
      const size = view.getUint32(offset + 4, true);
      if (id === "data") {
        const start = offset + 8;
        const end = Math.min(bytes.byteLength, start + size);
        return bytes.subarray(start, end);
      }
      offset += 8 + size + (size & 1);
    }
    return bytes.subarray(44);
  }
  return bytes;
}

function combinedSignal(parent: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("direct voice request timed out")), timeoutMs);
  const onParentAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

/**
 * Direct Mobile → VPS fast STT (`incord-stt-fast`).
 * Returns transcript text on success, or `null` so caller falls back to desktop relay.
 */
export async function directMobileTranscribe(
  wav: Uint8Array,
  language: string,
  prompt = "",
): Promise<string | null> {
  if (!isDirectVoiceActive() || !activeAuth) return null;
  const auth = activeAuth;
  const params = new URLSearchParams();
  if (language.trim()) params.set("language", language.trim());
  if (prompt.trim()) params.set("prompt", prompt.trim().slice(0, 500));
  const qs = params.toString();
  const url = `${directVoiceBaseUrl(auth.account)}/transcriptions/fast${qs ? `?${qs}` : ""}`;
  const { signal, cleanup } = combinedSignal(undefined, DIRECT_STT_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.deviceToken}`,
        "Content-Type": "audio/wav",
      },
      body: wav as unknown as BodyInit,
      signal,
    });
    if (!resp.ok) {
      markDirectFailure(`stt_http_${resp.status}`);
      return null;
    }
    const json = (await resp.json()) as { text?: unknown };
    return typeof json?.text === "string" ? json.text : "";
  } catch (err) {
    markDirectFailure(`stt_${err instanceof Error ? err.message : String(err)}`);
    return null;
  } finally {
    cleanup();
  }
}

/**
 * Direct Mobile → VPS non-streaming TTS (`incord-tts` WAV).
 * Returns WAV `ArrayBuffer` on success, or `null` so caller falls back to desktop relay.
 */
export async function directMobileSynthesize(
  text: string,
  voice: string,
  speed: number,
  parentSignal?: AbortSignal,
): Promise<ArrayBuffer | null> {
  if (!isDirectVoiceActive() || !activeAuth) return null;
  const auth = activeAuth;
  const url = `${directVoiceBaseUrl(auth.account)}/speech`;
  const { signal, cleanup } = combinedSignal(parentSignal, DIRECT_TTS_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.deviceToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ input: text, voice, speed, response_format: "wav" }),
      signal,
    });
    if (!resp.ok) {
      markDirectFailure(`tts_http_${resp.status}`);
      return null;
    }
    return await resp.arrayBuffer();
  } catch (err) {
    if (parentSignal?.aborted) throw parentSignal.reason;
    markDirectFailure(`tts_${err instanceof Error ? err.message : String(err)}`);
    return null;
  } finally {
    cleanup();
  }
}

/**
 * Direct Mobile → VPS clause-streaming TTS (`incord-tts` SSE `event: audio.chunk`).
 * Yields 24 kHz Float32 audio chunks as soon as clause 1 arrives (~1.6-2.7s TTFB).
 * Throws if aborted by caller; returns cleanly with `yielded = false` behavior via
 * throwing a sentinel only when nothing was yielded so caller can fall back to relay.
 */
export async function* directMobileSynthesizeStream(
  text: string,
  voice: string,
  speed: number,
  parentSignal?: AbortSignal,
): AsyncGenerator<Float32Array> {
  if (!isDirectVoiceActive() || !activeAuth) {
    throw new Error("direct voice inactive");
  }
  const auth = activeAuth;
  const url = `${directVoiceBaseUrl(auth.account)}/speech/stream`;
  const { signal, cleanup } = combinedSignal(parentSignal, DIRECT_TTS_TIMEOUT_MS);
  let yieldedAny = false;
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.deviceToken}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({ input: text, voice, speed, response_format: "wav" }),
      signal,
    });
    if (!resp.ok || !resp.body) {
      markDirectFailure(`tts_stream_http_${resp.status}`);
      throw new Error(`direct tts stream returned ${resp.status}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let currentEvent = "";

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          currentEvent = "";
          continue;
        }
        if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim();
          continue;
        }
        if (!line.startsWith("data:")) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || currentEvent === "done") continue;
        if (currentEvent && currentEvent !== "audio.chunk") continue;
        let parsed: { audio_b64?: unknown };
        try {
          parsed = JSON.parse(dataStr) as { audio_b64?: unknown };
        } catch {
          continue;
        }
        if (typeof parsed.audio_b64 !== "string" || !parsed.audio_b64) continue;
        const rawBytes = decodeBase64Bytes(parsed.audio_b64);
        const pcmBytes = extractPcm16FromWavOrRaw(rawBytes);
        const { samples } = pcm16Samples(pcmBytes, null);
        if (samples.length > 0) {
          yieldedAny = true;
          yield samples;
        }
      }
    }

    if (!yieldedAny) {
      markDirectFailure("tts_stream_empty");
      throw new Error("direct tts stream yielded no audio chunks");
    }
  } catch (err) {
    if (parentSignal?.aborted) throw parentSignal.reason;
    if (!yieldedAny) markDirectFailure(`tts_stream_${err instanceof Error ? err.message : String(err)}`);
    throw err;
  } finally {
    cleanup();
  }
}
