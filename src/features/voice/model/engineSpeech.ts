// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import {
  directMobileSynthesize,
  directMobileSynthesizeStream,
  isDirectVoiceActive,
} from "../../../platform/link/directVoice";
import { engineJson, fetchEngine } from "../../memory/model/memoryEngine";
import { appLog } from "../../../shared/appLog";
import { pcm16Samples } from "./pcm16";
import { fullWords } from "./speakable";
import { isVoiceDiverting, observeVoiceResponseHeaders, waitUntilVoiceRouteReady } from "./voiceRouteState";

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

/**
 * Keeps the local STT and TTS (Kokoro) models loaded and resets their
 * idle-unload timers while hands-free Voice Mode is open so neither listening
 * nor speaking ever hits a cold reload.
 */
export async function keepEngineVoiceHot(includeTts = true): Promise<void> {
  // Paired mobile PWA uses direct VPS voice — do NOT wake/load desktop local STT/TTS into RAM.
  if (isDirectVoiceActive()) return;
  const requests: Promise<unknown>[] = [
    fetchEngine(`${ENGINE_API.voice.status}?keep_warm=1`, { timeoutMs: 5_000 }).catch(() => undefined),
  ];
  if (includeTts) {
    requests.push(
      fetchEngine(`${ENGINE_API.voice.speechStatus}?keep_warm=1`, { timeoutMs: 5_000 }).catch(() => undefined),
    );
  }
  await Promise.all(requests);
}

/** The sample rate of the engine's voice, for its streamed pieces. */
export const ENGINE_SAMPLE_RATE = 24_000;

/**
 * Which line a speech request waits in: `now` a sentence to say now (a reply, a notice, a gesture's sound), `ahead` a line
 * made before it is needed (the hands-free acknowledgements, acknowledgements.ts `warmAcknowledgements`).
 */
export type EngineLane = "now" | "ahead";

/*
 * ONE SPEECH REQUEST AT A TIME (the owner's Mac, 2026-11-23: `speech.engine_failed ... didn't answer within 30 s` while an
 * orchestration run shared the GPU). Hands-free opening made every acknowledgement line ahead at once, and a reply's first
 * sentence waited behind them in the engine until its 30 s ran out. This window now sends the engine one request at a time,
 * a `now` request before any `ahead` one, and a request's time limit starts only when it is sent. A streamed sentence holds
 * its turn until its last piece has arrived, so the next sentence is made only once this one is playing.
 *
 * NO CALLER CAN HOLD IT FOR GOOD (the review, 2026-11-23): a streamed sentence waiting at a piece its caller never asks
 * for again (dropped without `return()`) would keep every later sentence waiting. While a turn's holder has a piece and
 * has not asked for the next one, a timer runs; at `LANE_HOLD_MS` the turn is let go, logged once (`speech.engine_lane`),
 * and the stream stops if it is ever pulled again. While the holder waits on the engine instead, the engine's own limits
 * apply (`fetchEngine`'s, `readWithin`'s).
 */
const MAX_NOW_CONCURRENCY = 2;
let laneActive = 0;
let laneGeneration = 0;
const laneWaiting: { lane: EngineLane; start: () => void }[] = [];

function canStartLane(lane: EngineLane): boolean {
  if (lane === "now") return laneActive < MAX_NOW_CONCURRENCY;
  return laneActive === 0;
}

function drainLaneQueue() {
  while (laneWaiting.length > 0) {
    const nowIdx = laneWaiting.findIndex((entry) => entry.lane === "now");
    if (nowIdx >= 0 && canStartLane("now")) {
      const [entry] = laneWaiting.splice(nowIdx, 1);
      entry?.start();
      continue;
    }
    if (canStartLane("ahead")) {
      const [entry] = laneWaiting.splice(0, 1);
      entry?.start();
      continue;
    }
    break;
  }
}

/** How long a turn's holder may sit on a piece without asking for the next one before the turn is let go. */
export const LANE_HOLD_MS = SPEAK_TIMEOUT_MS;

/**
 * One request's turn. `release` once its answer has fully arrived (or failed); around each piece it hands its caller,
 * `waiting` (the caller has it, the hold timer runs) and `pulled` (asked for the next: the timer stops), which says false
 * once the turn was let go for a stalled caller.
 */
type Turn = { release: () => void; waiting: () => void; pulled: () => boolean };

/** Resolves when it is this request's turn. */
function takeTurn(lane: EngineLane): Promise<Turn> {
  const generation = laneGeneration;
  return new Promise((resolve) => {
    let released = false;
    let hold: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      clearTimeout(hold);
      // A turn from before a reset (tests) frees nothing of the lane after it.
      if (released || generation !== laneGeneration) return;
      released = true;
      laneActive = Math.max(0, laneActive - 1);
      drainLaneQueue();
    };
    const turn: Turn = {
      release,
      waiting: () => {
        clearTimeout(hold);
        hold = setTimeout(() => {
          if (released) return;
          appLog("speech.engine_lane", `released=stalled lane=${lane} held_ms=${LANE_HOLD_MS}`);
          release();
        }, LANE_HOLD_MS);
      },
      pulled: () => {
        clearTimeout(hold);
        return !released;
      },
    };
    const start = () => {
      laneActive += 1;
      resolve(turn);
    };
    if (canStartLane(lane)) start();
    else laneWaiting.push({ lane, start });
  });
}

/** The next piece of a stream, or an error when none comes within `ms` (the stream is cancelled then). */
async function readWithin(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  ms: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void reader.cancel().catch(() => undefined);
      reject(new Error(`the engine stopped sending speech for ${Math.round(ms / 1000)} s`));
    }, ms);
  });
  try {
    return await Promise.race([reader.read(), stalled]);
  } finally {
    clearTimeout(timer);
  }
}

/** Tests only (the project's `reset…ForTests` seam): the lane empty again, and no turn from before it frees anything. */
export function resetEngineLaneForTests() {
  laneGeneration += 1;
  laneActive = 0;
  laneWaiting.length = 0;
}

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
  lane: EngineLane = "now",
): AsyncGenerator<Float32Array> {
  const turn = await takeTurn(lane);
  try {
    // Stopped while it waited its turn: nothing is sent.
    signal?.throwIfAborted();
    const cleanText = fullWords(text);
    const chosenVoice = voice || DEFAULT_ENGINE_VOICE;
    if (isDirectVoiceActive()) {
      let yieldedDirect = false;
      try {
        for await (const samples of directMobileSynthesizeStream(cleanText, chosenVoice, speed, signal)) {
          yieldedDirect = true;
          turn.waiting();
          yield samples;
          if (!turn.pulled()) return;
        }
        return;
      } catch (err) {
        if (signal?.aborted) throw err;
        if (yieldedDirect) return;
        // Direct VPS failed before producing audio — transparently fall back to desktop relay.
      }
    }
    if (isVoiceDiverting()) await waitUntilVoiceRouteReady(signal);
    const response = await fetchEngine(ENGINE_API.voice.speakStream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Contractions in full: the engine's voice runs "I'm" together (`speakable.ts` fullWords).
      body: JSON.stringify({ text: cleanText, voice: chosenVoice, speed }),
      signal,
      timeoutMs: SPEAK_TIMEOUT_MS,
    });
    observeVoiceResponseHeaders(response.headers);
    if (!response.ok || !response.body) {
      const reason = await response.text().catch(() => "");
      throw new EngineSpeakError(`the engine could not speak (${response.status})${reason ? `: ${reason.slice(0, 200)}` : ""}`, response.status);
    }
    const reader = response.body.getReader();
    let rest: Uint8Array | null = null;
    for (;;) {
      // A stream that stops sending would hold the turn, and every sentence after it, for good.
      const { done, value } = await readWithin(reader, SPEAK_TIMEOUT_MS);
      if (done) break;
      const piece = pcm16Samples(value, rest);
      rest = piece.rest;
      if (!piece.samples.length) continue;
      turn.waiting();
      yield piece.samples;
      // Pulled again after the turn was let go: another sentence may be with the engine now, so this one stops.
      if (!turn.pulled()) {
        void reader.cancel().catch(() => undefined);
        return;
      }
    }
  } finally {
    turn.release();
  }
}

/** One sentence as WAV bytes, in `voice`, in its turn on `lane`. Throws with the engine's reason on a refusal. */
export async function synthesize(
  text: string,
  voice: string,
  signal?: AbortSignal,
  speed = paceFor(text),
  lane: EngineLane = "now",
): Promise<ArrayBuffer> {
  const turn = await takeTurn(lane);
  try {
    signal?.throwIfAborted();
    const cleanText = fullWords(text);
    const chosenVoice = voice || DEFAULT_ENGINE_VOICE;
    if (isDirectVoiceActive()) {
      const directWav = await directMobileSynthesize(cleanText, chosenVoice, speed, signal);
      if (directWav) return directWav;
    }
    if (isVoiceDiverting()) await waitUntilVoiceRouteReady(signal);
    const response = await fetchEngine(ENGINE_API.voice.speak, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Contractions in full, for every line and clip sound alike (`speakable.ts` fullWords).
      body: JSON.stringify({ text: cleanText, voice: chosenVoice, speed }),
      signal,
      timeoutMs: SPEAK_TIMEOUT_MS,
    });
    observeVoiceResponseHeaders(response.headers);
    if (!response.ok) {
      const reason = await response.text().catch(() => "");
      throw new Error(`the engine could not speak (${response.status})${reason ? `: ${reason.slice(0, 200)}` : ""}`);
    }
    return await response.arrayBuffer();
  } finally {
    turn.release();
  }
}
