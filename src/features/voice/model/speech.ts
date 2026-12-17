// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Speaking replies, in the Incord engine's voice (engineSpeech.ts) or the
 * system's own (the WebView's speech synthesis). The engine speaks a sentence
 * at a time: the first is heard while the next is being made; if it has no
 * voice or fails, what is left is said with the system's voice instead.
 *
 * Called by readAloud.ts (replies, approvals, cards) and VoicePage.tsx (Try).
 * `subscribeSpeaking` drives VoiceButton.tsx's hands-free loop (it stops
 * listening while a reply is spoken), and `speechLevel` the voice mode's blob
 * (VoiceMode.tsx).
 */

import { appLog } from "../../../shared/appLog";
import { sayableText, sentences } from "./speakable";
import { ENGINE_SAMPLE_RATE, EngineSpeakError, synthesize, synthesizeStream, type EngineLane } from "./engineSpeech";
import {
  cancelMediaPipeTts,
  mediapipeSynthesizeStream,
  supportsMediaPipeAudioWasm,
  type MediaPipeTtsModelId,
} from "./mediapipeTts";
import { registerVoiceStopHandler } from "./voiceRouteState";
import { tellSpeechOutcome, type SpeechResult } from "./speechOutcome";
import { loadVoicePreferences, type VoiceSource } from "./voicePreferences";

const listeners = new Set<(speaking: boolean) => void>();
let run = 0;
let speaking = false;
/** The engine sentence being fetched or played: what `stopSpeaking` cuts off. */
let engineAbort: AbortController | null = null;
let playing: AudioBufferSourceNode | null = null;
let output: { context: AudioContext; analyser: AnalyserNode } | null = null;
/** Called when `suspendSpeaking` cuts playback for a page switch (preserving remaining audio in its queue). */
let activeSuspend: (() => void) | null = null;
/** The words being said: a command heard meanwhile that is among them is this voice coming back (voiceCommands.ts). */
let sayingNow = "";
export const wordsBeingSaid = () => (speaking ? sayingNow : "");
registerVoiceStopHandler(() => stopSpeaking());
/** How long what the voice said counts as something the microphone may hear back (`saidRecently`). */
export const SAID_KEPT_MS = 30_000;
/** What the voice said, each line with when it started: hands-free drops a phrase that is this voice heard back. */
let said: { text: string; at: number }[] = [];
function noteSaid(text: string, now = Date.now()) {
  said = [...said.filter((s) => now - s.at < SAID_KEPT_MS), { text, at: now }];
}
/**
 * Everything the voice said in the last `SAID_KEPT_MS`, as one text. Read by
 * `ui/VoiceButton.tsx` through `voiceEcho.ts` `isVoiceEcho`: a phrase made of these words is
 * the voice coming back through the microphone, not the owner (the owner, 2026-11-11).
 */
export function saidRecently(now = Date.now()): string {
  return said
    .filter((s) => now - s.at < SAID_KEPT_MS)
    .map((s) => s.text)
    .join(" ");
}
/**
 * How long the sound takes from the engine voice's player to the speaker, ms: the
 * output's own report (`outputLatency`, else `baseLatency`), 0 before it has played or
 * where neither is reported. `ui/VoiceButton.tsx` waits this long on top of its tail
 * before it counts the voice as done.
 */
export function outputDelayMs(): number {
  const context = output?.context as (AudioContext & { outputLatency?: number }) | undefined;
  const seconds = context?.outputLatency || context?.baseLatency || 0;
  return Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0;
}
/** How many short sounds are playing (`playEffect`, `sayEffect`): the microphone leaves them out of what it hears. */
let effects = 0;
export const effectPlaying = () => effects > 0;
function countEffect(done: Promise<void>) {
  effects += 1;
  void done.then(() => {
    effects -= 1;
  });
}

function setSpeaking(next: boolean) {
  if (speaking === next) return;
  speaking = next;
  for (const listener of listeners) listener(next);
}

function synth(): SpeechSynthesis | null {
  if (typeof window === "undefined") return null;
  const s = window.speechSynthesis;
  return s && typeof s.getVoices === "function" ? s : null;
}

export const speechAvailable = () => synth() !== null;

/** The voices this machine can speak with, by name. */
export function speechVoices(): string[] {
  const list = synth()?.getVoices?.();
  return Array.isArray(list) ? list.map((voice) => voice.name) : [];
}

/**
 * Long text is spoken a sentence group at a time: one very long utterance can
 * stop part-way in Chromium-based views, and short ones stop at once on
 * `stopSpeaking`.
 */
export function speechChunks(text: string, maxChars = 200): string[] {
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences(text)) {
    if (current && current.length + sentence.length + 1 > maxChars) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export type SpeakOptions = {
  /** A system voice by name (the system path). */
  voiceName?: string;
  lang?: string;
  /** "engine" speaks with the engine's voice, "mediapipe" uses local MediaPipe neural TTS, else system voice. */
  source?: VoiceSource;
  /** The engine or MediaPipe voice; "" for its default. */
  engineVoice?: string;
  /** Optional MediaPipe `.litertlm` model override (`"kokoro"` | `"phonon"` | `"pocket-tts"`). */
  mediapipeModel?: MediaPipeTtsModelId;
  /**
   * When the engine's voice fails: false says nothing more rather than change
   * voice (notifications, whose cue has already played: the owner, 2026-11-04,
   * heard them read in the computer's voice). A reply carries on in the computer's.
   */
  systemFallback?: boolean;
  /**
   * Told each part of the words as it starts to be said (a sentence with the engine's
   * voice, a group of sentences with the system's), with its place among them from 0:
   * the character gestures by it (readAloud.ts `gestureForSpoken`), so a long reply
   * moves through its clips as it goes, not once at the start.
   */
  onPart?: (part: string, index: number) => void;
  /** What is being said, for the log's line about whether it was heard (`speech.audio`): "reply", "approval", ... */
  what?: string;
  /**
   * Called if `suspendSpeaking()` pauses playback during a page switch (NOT on manual `stopSpeaking()`).
   * Receives the unsaid remaining sentences so the caller can keep them queued for that page.
   */
  onSuspend?: (remaining: string) => void;
};

/**
 * HOW EACH THING SAID ENDED (the owner's Mac, 2026-11-23: no line said whether audio played): every `speak` and
 * `playPrepared` writes exactly one `speech.audio` line, `played` or why not (speechOutcome.ts lists the results), and
 * tells speechOutcome.ts's listeners.
 */
/** One thing being said, from `speak` to its single `speech.audio` line. */
type Item = {
  readonly id: number;
  source: "engine" | "mediapipe" | "system";
  /** What went wrong on the way, kept for the line. */
  note: (detail: string) => void;
  /** The result, once; later calls do nothing. */
  end: (result: SpeechResult) => void;
};

function startItem(id: number, what: string, chars: number, source: "engine" | "mediapipe" | "system"): Item {
  const details: string[] = [];
  let ended = false;
  const item: Item = {
    id,
    source,
    note: (detail) => details.push(detail.replace(/\s+/g, " ").slice(0, 160)),
    end: (result) => {
      if (ended) return;
      ended = true;
      const detail = details.join("; ");
      appLog("speech.audio", `item=${id} what=${what} source=${item.source} result=${result} chars=${chars}${detail ? ` detail=${detail}` : ""}`);
      tellSpeechOutcome({ item: id, what, source: item.source, result, chars, detail });
    },
  };
  return item;
}

/**
 * Speaks `text`, replacing anything already being said. Resolves when it has
 * been said or was stopped; never rejects. Logs how it ended (`speech.audio`).
 */
export function speak(words: string, options: SpeakOptions = {}): Promise<void> {
  activeSuspend = null;
  cut();
  const mine = ++run;
  const text = sayableText(words);
  sayingNow = text;
  noteSaid(text);
  // The parts told in order across both voices: one the engine could not make, said by the system's, carries on the count.
  if (options.onPart) {
    const told = options.onPart;
    let parts = 0;
    options = { ...options, onPart: (part) => told(part, parts++) };
  }
  const useMediaPipe = options.source === "mediapipe" && typeof AudioContext !== "undefined";
  const engine = options.source === "engine" && typeof AudioContext !== "undefined";
  const initialSource: "engine" | "mediapipe" | "system" = useMediaPipe ? "mediapipe" : engine ? "engine" : "system";
  const item = startItem(mine, options.what ?? "speech", text.length, initialSource);
  let said: Promise<void>;
  if (useMediaPipe || engine) {
    const parts = sentences(text);
    if (parts.length === 0) {
      item.end("empty");
      return Promise.resolve();
    }
    said = streamWithEngine(parts, mine, options, item);
  } else {
    said = speakWithSystem(speechChunks(text), mine, options, item);
  }
  // Whatever ended early without saying why was cut off: by the owner, or by newer speech.
  return said.then(() => item.end("stopped"));
}

/** What a system voice's error means for the log: refused outright, cut off, or failed. */
function systemResult(error: string | undefined): SpeechResult {
  if (error === "not-allowed") return "blocked";
  if (error === "interrupted" || error === "canceled") return "stopped";
  return "system_error";
}

function speakWithSystem(chunks: string[], mine: number, options: SpeakOptions, item: Item): Promise<void> {
  item.source = "system";
  const engine = synth();
  if (!engine || chunks.length === 0) {
    item.end(engine ? "empty" : "no_voice");
    if (run === mine) setSpeaking(false);
    return Promise.resolve();
  }
  const voice = options.voiceName
    ? (engine.getVoices?.() ?? []).find((candidate) => candidate.name === options.voiceName)
    : undefined;
  setSpeaking(true);
  return new Promise<void>((resolve) => {
    let left = chunks.length;
    let doneCount = 0;
    let failed: string | undefined;
    let errored = false;
    const suspendHandler = () => {
      const remaining = chunks.slice(doneCount).join(" ").trim();
      if (remaining) options.onSuspend?.(remaining);
    };
    activeSuspend = options.onSuspend ? suspendHandler : null;
    const finish = () => {
      if (activeSuspend === suspendHandler) activeSuspend = null;
      if (run === mine) {
        if (errored) {
          if (failed) item.note(`system voice: ${failed}`);
          item.end(systemResult(failed));
        } else item.end("played");
        setSpeaking(false);
      }
      resolve();
    };
    for (const chunk of chunks) {
      const utterance = new SpeechSynthesisUtterance(chunk);
      if (voice) utterance.voice = voice;
      if (options.lang) utterance.lang = options.lang;
      const done = () => {
        doneCount += 1;
        left -= 1;
        if (run !== mine || left === 0) finish();
      };
      utterance.onstart = () => {
        if (run === mine) options.onPart?.(chunk, 0);
      };
      utterance.onend = done;
      utterance.onerror = (event?: { error?: string }) => {
        errored = true;
        failed ??= event?.error;
        done();
      };
      engine.speak(utterance);
    }
  });
}

/**
 * The engine's voice failed with `rest` still to say: logged, since a change of
 * voice was otherwise unexplained, then the system's voice says it, or nothing
 * does when `systemFallback` is off.
 */
function afterEngineFailed(rest: string[], mine: number, options: SpeakOptions, error: unknown, item: Item): Promise<void> {
  const fallBack = options.systemFallback !== false;
  appLog("speech.engine_failed", `fallback=${fallBack} left=${rest.length} error=${String(error).slice(0, 160)}`);
  item.note(`engine: ${String(error)}`);
  if (fallBack) return speakWithSystem(speechChunks(rest.join(" ")), mine, options, item);
  item.end(error instanceof AudioUnavailable ? error.result : "engine_failed");
  setSpeaking(false);
  return Promise.resolve();
}

/** The audio output could not play: suspended (it would not start) or a sound it could not decode. */
class AudioUnavailable extends Error {
  constructor(
    message: string,
    readonly result: "suspended" | "decode_error",
  ) {
    super(message);
  }
}

/** How long the audio output is given to start before the words go to the system's voice. */
export const AUDIO_WAKE_MS = 2000;

/**
 * Starts the audio output if it is suspended (a hidden window, a browser that waits for a tap), waiting at most
 * `AUDIO_WAKE_MS`; throws `AudioUnavailable` when it is still not running, so the words go to the system's voice instead
 * of to a timeline that never moves.
 */
async function wakeAudio(context: AudioContext): Promise<void> {
  if (context.state === "running") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([context.resume(), new Promise<void>((resolve) => (timer = setTimeout(resolve, AUDIO_WAKE_MS)))]);
  } catch (error) {
    throw new AudioUnavailable(`the audio output refused to start: ${String(error)}`, "suspended");
  } finally {
    clearTimeout(timer);
  }
  // Read again: `resume` changed it (TypeScript still holds the state read before it).
  const now: AudioContextState = (context as { state: AudioContextState }).state;
  if (now !== "running") throw new AudioUnavailable(`the audio output is ${now}`, "suspended");
}

/** Maximum TTS requests kept in flight concurrently so the next sentence is ready before the current one ends without overloading the GPU. */
export const TTS_PARALLEL_WORKERS = 2;

/**
 * The engine's voice with a 2-worker parallel prefetch pipeline: sentences n and n+1
 * synthesize concurrently so audio flows seamlessly with zero gaps between sentences.
 * A sentence the engine cannot make goes to `afterEngineFailed`.
 */
async function speakWithEngine(parts: string[], mine: number, options: SpeakOptions, item: Item): Promise<void> {
  const abort = new AbortController();
  engineAbort = abort;
  setSpeaking(true);
  const voice = options.engineVoice ?? "";
  let currentIndex = 0;
  const suspendHandler = () => {
    const remaining = parts.slice(currentIndex).join(" ").trim();
    if (remaining) options.onSuspend?.(remaining);
  };
  activeSuspend = options.onSuspend ? suspendHandler : null;

  const prefetched = new Map<number, Promise<ArrayBuffer>>();
  const enqueue = (idx: number) => {
    if (idx < parts.length && !prefetched.has(idx)) {
      const p = synthesize(parts[idx]!, voice, abort.signal);
      p.catch(() => undefined); // handled when awaited in order
      prefetched.set(idx, p);
    }
  };
  for (let k = 0; k < Math.min(TTS_PARALLEL_WORKERS, parts.length); k++) {
    enqueue(k);
  }

  for (let i = 0; i < parts.length; i++) {
    currentIndex = i;
    enqueue(i + TTS_PARALLEL_WORKERS - 1);
    let wav: ArrayBuffer;
    try {
      wav = await prefetched.get(i)!;
    } catch (error) {
      if (activeSuspend === suspendHandler) activeSuspend = null;
      if (run !== mine) return;
      return afterEngineFailed(parts.slice(i), mine, options, error, item);
    }
    prefetched.delete(i);
    if (run !== mine) return;
    enqueue(i + TTS_PARALLEL_WORKERS);
    options.onPart?.(parts[i]!, i);
    try {
      await play(wav, mine);
    } catch (error) {
      if (activeSuspend === suspendHandler) activeSuspend = null;
      if (run !== mine) return;
      return afterEngineFailed(parts.slice(i), mine, options, error, item);
    }
    if (run !== mine) return;
  }
  if (activeSuspend === suspendHandler) activeSuspend = null;
  if (run === mine) {
    item.end("played");
    setSpeaking(false);
  }
}

/** How far ahead of now a first piece is placed, so it is never placed in the past. */
const STREAM_LEAD_S = 0.05;

/**
 * Where a piece of `duration` seconds starts on the audio timeline: right where the last one ends
 * (`cursor`), so pieces and lines play back to back with no gap, or a moment from now when the
 * timeline has run dry. Returns the start and the new end.
 */
export function placeAfter(cursor: number, now: number, duration: number): { start: number; end: number } {
  const start = Math.max(cursor, now + STREAM_LEAD_S);
  return { start, end: start + duration };
}

/** The streamed pieces placed and not yet ended, all stopped by `cut`. */
const streamSources = new Set<AudioBufferSourceNode>();

/**
 * The engine's voice STREAMED with 2-worker parallel synthesis (`TTS_PARALLEL_WORKERS = 2`):
 * chunk 0 streams immediately onto the AudioContext timeline for minimum first-word latency,
 * and as soon as streaming is confirmed live, the next sentence is synthesized concurrently
 * in a bounded 2-worker sliding window so sentences land back-to-back on `cursor` with zero
 * audible pauses after punctuation while never flooding the GPU with unbounded requests.
 */
const MEDIAPIPE_ONLY_VOICES = new Set([
  "freya",
  "claire",
  "lukas",
  "alba",
  "marius",
  "javert",
  "jean",
  "fantine",
  "cosette",
  "eponine",
  "azelma",
]);

function safeEngineVoice(requested: string | undefined): string {
  const clean = (requested ?? "").trim();
  if (!clean) return "";
  if (MEDIAPIPE_ONLY_VOICES.has(clean.toLowerCase())) {
    const pref = (loadVoicePreferences().engineVoice ?? "").trim();
    return MEDIAPIPE_ONLY_VOICES.has(pref.toLowerCase()) ? "" : pref;
  }
  return clean;
}

async function streamWithEngine(parts: string[], mine: number, options: SpeakOptions, item: Item): Promise<void> {
  const abort = new AbortController();
  engineAbort = abort;
  setSpeaking(true);
  const voice = options.engineVoice ?? "";
  const { context, analyser } = audioOutput();
  try {
    await wakeAudio(context);
  } catch (error) {
    if (run !== mine) return;
    return afterEngineFailed(parts, mine, options, error, item);
  }
  let cursor = 0;
  let placed = 0;
  /** Timeline end time (s) for each sentence once all its chunks are scheduled. */
  const partEnds: number[] = [];
  const suspendHandler = () => {
    let resumeFrom = parts.length;
    const now = context.currentTime;
    for (let idx = 0; idx < parts.length; idx++) {
      const end = partEnds[idx];
      if (end === undefined || end > now + 0.05) {
        resumeFrom = idx;
        break;
      }
    }
    const remaining = parts.slice(resumeFrom).join(" ").trim();
    if (remaining) options.onSuspend?.(remaining);
  };
  activeSuspend = options.onSuspend ? suspendHandler : null;

  const scheduleSamples = (samples: Float32Array, partIndex: number, isFirstInPart: boolean): number => {
    const buffer = context.createBuffer(1, samples.length, ENGINE_SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(analyser);
    const at = placeAfter(cursor, context.currentTime, buffer.duration);
    source.start(at.start);
    cursor = at.end;
    placed += 1;
    streamSources.add(source);
    playing = source;
    source.onended = () => {
      streamSources.delete(source);
      if (playing === source) playing = null;
    };
    if (isFirstInPart) {
      options.onPart?.(parts[partIndex]!, partIndex);
    }
    return at.start;
  };

  const useMediaPipe = options.source === "mediapipe" && supportsMediaPipeAudioWasm();
  const effectiveVoice = useMediaPipe ? voice : safeEngineVoice(voice);
  const mpModel = options.mediapipeModel ?? loadVoicePreferences().mediapipeTtsModel;
  const synthStream = (sentence: string): AsyncGenerator<Float32Array> =>
    useMediaPipe
      ? mediapipeSynthesizeStream(sentence, {
          modelId: mpModel,
          voiceId: effectiveVoice || undefined,
          signal: abort.signal,
        })
      : synthesizeStream(sentence, effectiveVoice, abort.signal);

  /** Collect all streamed PCM chunks for a prefetched sentence in parallel worker slot #2. */
  const collectPart = async (partIndex: number): Promise<Float32Array[]> => {
    const chunks: Float32Array[] = [];
    for await (const samples of synthStream(parts[partIndex]!)) {
      if (run !== mine || abort.signal.aborted) break;
      chunks.push(samples);
    }
    return chunks;
  };

  const prefetched = new Map<number, Promise<Float32Array[]>>();
  const startPrefetch = (idx: number) => {
    if (idx < parts.length && !prefetched.has(idx) && run === mine && !abort.signal.aborted) {
      const p = collectPart(idx);
      p.catch(() => undefined); // handled when awaited in order
      prefetched.set(idx, p);
    }
  };

  /** Keep at most TTS_PARALLEL_WORKERS (2) sentences ahead of the playback clock so audio never gaps or floods the GPU. */
  const partStarts: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    // Pace prefetching beyond the 2-sentence window: once 2 sentences ahead are scheduled, wait until
    // sentence `i - 2` has begun playing before dispatching sentence `i + 1`.
    if (i >= TTS_PARALLEL_WORKERS && partStarts[i - TTS_PARALLEL_WORKERS] !== undefined) {
      if (!(await reached(context, partStarts[i - TTS_PARALLEL_WORKERS]!, mine))) {
        if (activeSuspend === suspendHandler) activeSuspend = null;
        if (run !== mine) return;
        item.note(`the audio output stopped at ${context.state}`);
        item.end("suspended");
        setSpeaking(false);
        return;
      }
    }

    let first = true;
    try {
      const queued = prefetched.get(i);
      if (queued) {
        prefetched.delete(i);
        // Immediately kick off the next worker slot in parallel while awaiting/scheduling this one.
        if (i + 1 < parts.length && i < TTS_PARALLEL_WORKERS - 1) {
          startPrefetch(i + 1);
        }
        const chunks = await queued;
        if (run !== mine) return;
        for (const samples of chunks) {
          if (run !== mine) return;
          const startAt = scheduleSamples(samples, i, first);
          if (first) {
            partStarts[i] = startAt;
            first = false;
            // Launch next sentence in parallel as soon as this sentence is scheduled.
            if (i + 1 < parts.length && (i + 1 < TTS_PARALLEL_WORKERS || (partStarts[i - 1] !== undefined && context.currentTime >= partStarts[i - 1]!))) {
              startPrefetch(i + 1);
            }
          }
        }
      } else {
        for await (const samples of synthStream(parts[i]!)) {
          if (run !== mine) return;
          const startAt = scheduleSamples(samples, i, first);
          if (first) {
            partStarts[i] = startAt;
            first = false;
            // First chunk succeeded (stream route is live, not 404): start sentence i+1 in parallel now!
            if (i + 1 < parts.length) {
              startPrefetch(i + 1);
            }
          }
        }
      }
      partEnds[i] = cursor;
    } catch (error) {
      if (activeSuspend === suspendHandler) activeSuspend = null;
      if (run !== mine) return;
      if (useMediaPipe) {
        appLog("speech.mediapipe_fallback", `left=${parts.length - i} error=${String(error).slice(0, 160)}`);
        item.note(`mediapipe: ${String(error)}`);
        item.source = "engine";
        return streamWithEngine(parts.slice(i), mine, { ...options, source: "engine", engineVoice: safeEngineVoice(options.engineVoice) }, item);
      }
      if (effectiveVoice && error instanceof EngineSpeakError && error.status === 400 && /no voice/i.test(error.message)) {
        appLog("speech.voice_reset_default", `rejected=${effectiveVoice}`);
        return streamWithEngine(parts.slice(i), mine, { ...options, source: "engine", engineVoice: "" }, item);
      }
      if (placed === 0 && error instanceof EngineSpeakError && error.status === 404) return speakWithEngine(parts, mine, options, item);
      return afterEngineFailed(parts.slice(i), mine, options, error, item);
    }
    if (run !== mine) return;
  }
  // Every piece is placed: wait for the timeline to play out.
  const playedOut = await reached(context, cursor, mine);
  if (activeSuspend === suspendHandler) activeSuspend = null;
  if (run !== mine) return;
  if (playedOut) item.end("played");
  else {
    item.note(`the audio output stopped at ${context.state}`);
    item.end("suspended");
  }
  setSpeaking(false);
}

/**
 * Waits until the audio timeline has reached `at` (seconds): true then, false when the output stops running before it
 * (its clock would never get there) or this speech was cut off.
 */
async function reached(context: AudioContext, at: number, mine: number): Promise<boolean> {
  while (run === mine && context.currentTime < at) {
    if (context.state !== "running") return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(20, (at - context.currentTime) * 1000))));
  }
  return run === mine;
}

function audioOutput(): { context: AudioContext; analyser: AnalyserNode } {
  if (!output) {
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    analyser.connect(context.destination);
    output = { context, analyser };
  }
  return output;
}

/** Plays one WAV to the end, or until `stopSpeaking`. Throws `AudioUnavailable` when it cannot be played. */
async function play(wav: ArrayBuffer, mine: number): Promise<void> {
  const { context } = audioOutput();
  await wakeAudio(context);
  let buffer: AudioBuffer;
  try {
    buffer = await context.decodeAudioData(wav);
  } catch (error) {
    throw new AudioUnavailable(`the sound could not be decoded: ${String(error)}`, "decode_error");
  }
  if (run !== mine) return;
  await playBuffer(buffer, mine);
}

/** Plays decoded audio to the end, or until `stopSpeaking`. */
async function playBuffer(buffer: AudioBuffer, mine: number): Promise<void> {
  const { context, analyser } = audioOutput();
  await wakeAudio(context);
  if (run !== mine) return;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(analyser);
  playing = source;
  await new Promise<void>((resolve) => {
    source.onended = () => resolve();
    source.start();
  });
  if (playing === source) playing = null;
}

/**
 * `text` in the engine's voice, made and decoded now to be played later with
 * no wait (`playPrepared`): voice/model/acknowledgements.ts keeps the short
 * lines said when a hands-free message is sent. Rejects when the engine can't
 * speak or this view has no Web Audio.
 */
export async function prepareSpeech(text: string, engineVoice: string, lane: EngineLane = "now"): Promise<AudioBuffer> {
  if (typeof AudioContext === "undefined") throw new Error("no Web Audio here");
  const { context } = audioOutput();
  const wav = await synthesize(text, engineVoice, undefined, undefined, lane);
  return context.decodeAudioData(wav);
}

/** A recorded sound's bytes (an .mp3, .wav or .ogg) decoded for `playEffect`. Rejects without Web Audio. */
export async function decodeSound(bytes: ArrayBuffer): Promise<AudioBuffer> {
  if (typeof AudioContext === "undefined") throw new Error("no Web Audio here");
  return audioOutput().context.decodeAudioData(bytes);
}

/**
 * Plays a short sound beside speech (model/clipSounds.ts, the character's
 * sounds with its animations): not a reply, so it neither marks this view as
 * speaking (the hands-free loop keeps listening) nor is cut by `run`; the
 * caller stops it. `done` resolves when it ends or is stopped.
 */
export function playEffect(buffer: AudioBuffer): { done: Promise<void>; stop: () => void } {
  const { context, analyser } = audioOutput();
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(analyser);
  const done = new Promise<void>((resolve) => {
    source.onended = () => resolve();
  });
  countEffect(done);
  void (context.state === "suspended" ? context.resume() : Promise.resolve()).then(
    () => source.start(),
    () => source.onended?.(new Event("ended")),
  );
  return {
    done,
    stop: () => {
      try {
        source.stop();
      } catch {
        // Not started, or already ended.
      }
    },
  };
}

/**
 * THE MUSIC DIPS WHILE THE OWNER SPEAKS (the owner, 2026-11-27: "when the music is loud the stop word is not heard; I
 * have to shout"): dance music plays a little below full, and drops low the moment the microphone hears the owner
 * (`duckMusic`, from VoiceButton.tsx's speech detection), so the words after the first one are heard over it. It comes
 * back once they have been quiet a moment. Echo cancellation alone does not take out music this loud.
 */
const MUSIC_LEVEL = 0.6;
const MUSIC_DUCKED_LEVEL = 0.1;
/** How fast it dips (s): before the next word. */
const MUSIC_DIP_S = 0.08;
/** How slowly it comes back (s), and how long after the owner stops (ms), so a pause between words does not bring it back. */
const MUSIC_RETURN_S = 0.6;
const MUSIC_RETURN_AFTER_MS = 1500;
const musicGains = new Set<GainNode>();
let musicDucked = false;
let musicReturn: ReturnType<typeof setTimeout> | undefined;

/** The music's volume, dipped or not. Pure. */
export function musicLevel(ducked: boolean): number {
  return ducked ? MUSIC_DUCKED_LEVEL : MUSIC_LEVEL;
}

const rampMusic = (ducked: boolean) => {
  musicDucked = ducked;
  for (const gain of musicGains) {
    const now = gain.context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(musicLevel(ducked), now + (ducked ? MUSIC_DIP_S : MUSIC_RETURN_S));
  }
};

/** The owner started (`true`) or stopped speaking: the music dips at once, and comes back a moment after they stop. */
export function duckMusic(speaking: boolean) {
  clearTimeout(musicReturn);
  musicReturn = undefined;
  if (speaking) {
    if (!musicDucked) rampMusic(true);
    return;
  }
  if (musicDucked) musicReturn = setTimeout(() => rampMusic(false), MUSIC_RETURN_AFTER_MS);
}

/**
 * Plays a longer background music track (vrmDance.ts): does NOT set `effectPlaying`
 * (which deafens the hands-free microphone for short clip SFX) and connects directly
 * to destination so music beats do not move the speech mouth analyser.
 */
export function playMusic(buffer: AudioBuffer): { done: Promise<void>; stop: () => void } {
  const { context } = audioOutput();
  const source = context.createBufferSource();
  source.buffer = buffer;
  // Through its own volume, so it can dip while the owner speaks (`duckMusic`).
  const gain = context.createGain();
  gain.gain.value = musicLevel(musicDucked);
  source.connect(gain).connect(context.destination);
  musicGains.add(gain);
  const done = new Promise<void>((resolve) => {
    source.onended = () => {
      musicGains.delete(gain);
      resolve();
    };
  });
  void (context.state === "suspended" ? context.resume() : Promise.resolve()).then(
    () => source.start(),
    () => source.onended?.(new Event("ended")),
  );
  return {
    done,
    stop: () => {
      try {
        source.stop();
      } catch {
        // Not started, or already ended.
      }
    },
  };
}

/**
 * A short line in this computer's own voice, beside speech as `playEffect`
 * is: for the character's sounds when the owner chose the system's voice.
 */
export function sayEffect(text: string, voiceName?: string, lang?: string): { done: Promise<void>; stop: () => void } {
  const engine = synth();
  if (!engine) return { done: Promise.resolve(), stop: () => undefined };
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = voiceName ? (engine.getVoices?.() ?? []).find((candidate) => candidate.name === voiceName) : undefined;
  if (voice) utterance.voice = voice;
  if (lang) utterance.lang = lang;
  const done = new Promise<void>((resolve) => {
    utterance.onend = () => resolve();
    utterance.onerror = () => resolve();
  });
  countEffect(done);
  engine.speak(utterance);
  return { done, stop: () => engine.cancel() };
}

/**
 * Lets this view play sound from now on. A phone's browser only starts audio
 * from a tap, so VoiceButton.tsx calls it as hands-free opens.
 */
export function unlockSpeech(): void {
  if (typeof AudioContext === "undefined") return;
  const { context } = audioOutput();
  if (context.state === "suspended") void context.resume().catch(() => undefined);
}

/**
 * Says audio `prepareSpeech` made, replacing anything being said, as `speak`
 * does: the hands-free loop stops listening while it plays. Never rejects.
 */
export async function playPrepared(
  buffer: AudioBuffer,
  what = "prepared",
  options?: { onSuspend?: () => void; onStart?: () => void; text?: string },
): Promise<void> {
  activeSuspend = null;
  cut();
  const mine = ++run;
  if (options?.text) {
    sayingNow = options.text;
    noteSaid(options.text);
  }
  const item = startItem(mine, what, options?.text?.length ?? 0, "engine");
  const suspendHandler = () => {
    options?.onSuspend?.();
  };
  activeSuspend = options?.onSuspend ? suspendHandler : null;
  setSpeaking(true);
  try {
    options?.onStart?.();
    await playBuffer(buffer, mine);
    if (activeSuspend === suspendHandler) activeSuspend = null;
    if (run === mine) item.end("played");
  } catch (error) {
    if (activeSuspend === suspendHandler) activeSuspend = null;
    // Nothing to play it on; the reply still comes.
    item.note(String(error));
    item.end(error instanceof AudioUnavailable ? error.result : "suspended");
  }
  item.end("stopped");
  if (run === mine) setSpeaking(false);
}

/**
 * How many times speech was stopped by the owner (`stopSpeaking`: a tap on
 * the figure, starting to talk, sending a message), apart from one utterance
 * replacing another: readAloud.ts drops the replies waiting their turn when
 * this moves on.
 */
let interrupts = 0;
export const speechInterrupts = () => interrupts;

/** Stops speaking at once (the user started talking, or pressed stop). */
export function stopSpeaking() {
  activeSuspend = null;
  interrupts += 1;
  cut();
}

/**
 * Stops current audio immediately because the owner switched to another page,
 * WITHOUT bumping `speechInterrupts` so queued speech is preserved per page
 * and the active utterance can be re-queued via its `onSuspend` handler.
 */
export function suspendSpeaking() {
  const suspend = activeSuspend;
  activeSuspend = null;
  cut();
  suspend?.();
}

/** Ends what is being said now. */
function cut() {
  run += 1;
  engineAbort?.abort();
  engineAbort = null;
  cancelMediaPipeTts();
  try {
    playing?.stop();
  } catch {
    // Already ended.
  }
  playing = null;
  for (const source of streamSources) {
    try {
      source.stop();
    } catch {
      // Already ended.
    }
  }
  streamSources.clear();
  synth()?.cancel();
  setSpeaking(false);
}

export const isSpeaking = () => speaking;

/**
 * How loud the engine's voice is right now, 0 to 1 (0 for the system's voice,
 * which Watchman cannot hear): the voice mode's blob pulses with it.
 */
export function speechLevel(): number {
  if (!output || !playing) return 0;
  const samples = new Uint8Array(output.analyser.fftSize);
  output.analyser.getByteTimeDomainData(samples);
  let sum = 0;
  for (const sample of samples) {
    const centred = (sample - 128) / 128;
    sum += centred * centred;
  }
  // The same scale as the microphone's (dictation.ts `micLevel`): ordinary speech reaches the top half.
  return Math.min(1, Math.sqrt(sum / samples.length) * 6);
}

export function subscribeSpeaking(listener: (speaking: boolean) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
