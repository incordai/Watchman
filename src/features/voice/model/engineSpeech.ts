// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, fetchEngine } from "../../memory/model/memoryEngine";
import { pcm16Samples } from "./pcm16";
import { fullWords } from "./speakable";

/*
 * The Incord engine's own voice (text to speech beside its speech-to-text
 * model). One sentence per request: the first is heard while the next is being
 * made. Called by speech.ts (`speak`), which plays what comes back and falls
 * back to the system's voices when the engine has none or fails.
 *
 * ENGINE CONTRACT (Inmem, /v1/memory/tts):
 *   POST /speak  {text, voice?, speed?} → audio/wav (24 kHz mono 16-bit),
 *                headers x-audio-seconds, x-synthesis-ms; text ≤ 5000 chars,
 *                speed 0.5–2.0; 400 bad voice/text/speed, 413 too long, 503 no model
 *   GET  /voices → {voices: string[], default: string}
 *   GET  /status → {available, served_by, loaded, max_text_chars}
 * The first request after ten idle minutes loads the model (about 3 s).
 */

/** The engine's own default voice, used until the owner picks another. */
export const DEFAULT_ENGINE_VOICE = "af_heart";
/** Making one sentence; the first after an idle spell also loads the model. */
const SPEAK_TIMEOUT_MS = 30_000;

export type EngineVoices = { voices: string[]; defaultVoice: string };

/** The voices the engine can speak with; none when it has no speech model. */
export async function fetchEngineVoices(): Promise<EngineVoices> {
  const body = (await engineJson(ENGINE_API.voice.voices)) as { voices?: unknown; default?: unknown };
  const voices = Array.isArray(body.voices) ? body.voices.filter((v): v is string => typeof v === "string") : [];
  const defaultVoice = typeof body.default === "string" && body.default ? body.default : DEFAULT_ENGINE_VOICE;
  return { voices, defaultVoice };
}

/** The sample rate of the engine's voice, for its streamed pieces. */
export const ENGINE_SAMPLE_RATE = 24_000;

/** A refusal from the engine, with its status: 404 means an engine without the streaming route. */
export class EngineSpeakError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * One sentence as it is made: the engine streams raw PCM pieces (`POST /speak/stream`), and each
 * arrives here as samples while the next is still being made, so playing can start on the first.
 * Throws `EngineSpeakError` on a refusal (404: an engine without the route; the caller then uses
 * `synthesize`).
 */
/** A line of this many words or fewer is said a little slower (`SHORT_LINE_SPEED`). */
export const SHORT_LINE_WORDS = 4;
/** The pace of a short line (the owner, 2026-11-11: "the sound should be clear and a bit slow on small phrases"). */
export const SHORT_LINE_SPEED = 0.9;

/**
 * The pace `text` is said at: a short line (a greeting, an acknowledgement) a little slower so
 * every word is heard, anything longer at the voice's own pace. The default of `synthesize`
 * and `synthesizeStream`.
 */
export function paceFor(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return words > 0 && words <= SHORT_LINE_WORDS ? SHORT_LINE_SPEED : 1;
}

export async function* synthesizeStream(
  text: string,
  voice: string,
  signal?: AbortSignal,
  speed = paceFor(text),
): AsyncGenerator<Float32Array> {
  const response = await fetchEngine(ENGINE_API.voice.speakStream, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // Contractions in full: the engine's voice runs "I'm" together (`speakable.ts` fullWords).
    body: JSON.stringify({ text: fullWords(text), voice: voice || DEFAULT_ENGINE_VOICE, speed }),
    signal,
    timeoutMs: SPEAK_TIMEOUT_MS,
  });
  if (!response.ok || !response.body) {
    const reason = await response.text().catch(() => "");
    throw new EngineSpeakError(`the engine could not speak (${response.status})${reason ? `: ${reason.slice(0, 200)}` : ""}`, response.status);
  }
  const reader = response.body.getReader();
  let rest: Uint8Array | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const piece = pcm16Samples(value, rest);
    rest = piece.rest;
    if (piece.samples.length) yield piece.samples;
  }
}

/** One sentence as WAV bytes, in `voice`. Throws with the engine's reason on a refusal. */
export async function synthesize(
  text: string,
  voice: string,
  signal?: AbortSignal,
  speed = paceFor(text),
): Promise<ArrayBuffer> {
  const response = await fetchEngine(ENGINE_API.voice.speak, {
    method: "POST",
    headers: { "content-type": "application/json" },
    // Contractions in full, for every line and clip sound alike (`speakable.ts` fullWords).
    body: JSON.stringify({ text: fullWords(text), voice: voice || DEFAULT_ENGINE_VOICE, speed }),
    signal,
    timeoutMs: SPEAK_TIMEOUT_MS,
  });
  if (!response.ok) {
    const reason = await response.text().catch(() => "");
    throw new Error(`the engine could not speak (${response.status})${reason ? `: ${reason.slice(0, 200)}` : ""}`);
  }
  return response.arrayBuffer();
}
