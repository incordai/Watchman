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
import { ENGINE_SAMPLE_RATE, EngineSpeakError, synthesize, synthesizeStream } from "./engineSpeech";
import type { VoiceSource } from "./voicePreferences";

const listeners = new Set<(speaking: boolean) => void>();
let run = 0;
let speaking = false;
/** The engine sentence being fetched or played: what `stopSpeaking` cuts off. */
let engineAbort: AbortController | null = null;
let playing: AudioBufferSourceNode | null = null;
let output: { context: AudioContext; analyser: AnalyserNode } | null = null;
/** The words being said: a command heard meanwhile that is among them is this voice coming back (voiceCommands.ts). */
let sayingNow = "";
export const wordsBeingSaid = () => (speaking ? sayingNow : "");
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
  return typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
}

export const speechAvailable = () => synth() !== null;

/** The voices this machine can speak with, by name. */
export function speechVoices(): string[] {
  return synth()?.getVoices().map((voice) => voice.name) ?? [];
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
  /** "engine" speaks with the engine's voice; anything else, the system's. */
  source?: VoiceSource;
  /** The engine voice; "" for its default. */
  engineVoice?: string;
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
};

/**
 * Speaks `text`, replacing anything already being said. Resolves when it has
 * been said or was stopped; never rejects.
 */
export function speak(words: string, options: SpeakOptions = {}): Promise<void> {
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
  if (options.source === "engine" && typeof AudioContext !== "undefined") {
    const parts = sentences(text);
    if (parts.length === 0) return Promise.resolve();
    return streamWithEngine(parts, mine, options);
  }
  return speakWithSystem(speechChunks(text), mine, options);
}

function speakWithSystem(chunks: string[], mine: number, options: SpeakOptions): Promise<void> {
  const engine = synth();
  if (!engine || chunks.length === 0) {
    if (run === mine) setSpeaking(false);
    return Promise.resolve();
  }
  const voice = options.voiceName
    ? engine.getVoices().find((candidate) => candidate.name === options.voiceName)
    : undefined;
  setSpeaking(true);
  return new Promise<void>((resolve) => {
    let left = chunks.length;
    const finish = () => {
      if (run === mine) setSpeaking(false);
      resolve();
    };
    for (const chunk of chunks) {
      const utterance = new SpeechSynthesisUtterance(chunk);
      if (voice) utterance.voice = voice;
      if (options.lang) utterance.lang = options.lang;
      const done = () => {
        left -= 1;
        if (run !== mine || left === 0) finish();
      };
      utterance.onstart = () => {
        if (run === mine) options.onPart?.(chunk, 0);
      };
      utterance.onend = done;
      utterance.onerror = done;
      engine.speak(utterance);
    }
  });
}

/**
 * The engine's voice failed with `rest` still to say: logged, since a change of
 * voice was otherwise unexplained, then the system's voice says it, or nothing
 * does when `systemFallback` is off.
 */
function afterEngineFailed(rest: string[], mine: number, options: SpeakOptions, error: unknown): Promise<void> {
  const fallBack = options.systemFallback !== false;
  appLog("speech.engine_failed", `fallback=${fallBack} left=${rest.length} error=${String(error).slice(0, 160)}`);
  if (fallBack) return speakWithSystem(speechChunks(rest.join(" ")), mine, options);
  setSpeaking(false);
  return Promise.resolve();
}

/**
 * The engine's voice, one sentence at a time: sentence n+1 is being made while
 * sentence n plays. A sentence the engine cannot make goes to `afterEngineFailed`.
 */
async function speakWithEngine(parts: string[], mine: number, options: SpeakOptions): Promise<void> {
  const abort = new AbortController();
  engineAbort = abort;
  setSpeaking(true);
  const voice = options.engineVoice ?? "";
  let next: Promise<ArrayBuffer> = synthesize(parts[0]!, voice, abort.signal);
  for (let i = 0; i < parts.length; i++) {
    let wav: ArrayBuffer;
    try {
      wav = await next;
    } catch (error) {
      if (run !== mine) return;
      return afterEngineFailed(parts.slice(i), mine, options, error);
    }
    if (run !== mine) return;
    if (i + 1 < parts.length) {
      next = synthesize(parts[i + 1]!, voice, abort.signal);
      next.catch(() => undefined); // read (and handled) on the next turn of the loop
    }
    options.onPart?.(parts[i]!, i);
    try {
      await play(wav, mine);
    } catch (error) {
      if (run !== mine) return;
      return afterEngineFailed(parts.slice(i), mine, options, error);
    }
    if (run !== mine) return;
  }
  if (run === mine) setSpeaking(false);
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
 * The engine's voice STREAMED (the owner, 2026-11-10: "voice should be streaming, not stopping
 * and processing every line"): each line's pieces arrive while the next are made
 * (`synthesizeStream`) and are placed on one audio timeline back to back (`placeAfter`), across
 * lines too, so speech keeps flowing as long as the engine makes it faster than it plays. An
 * engine without the streaming route (404) gets the whole-sentence path (`speakWithEngine`); a
 * line the engine cannot make goes to `afterEngineFailed`.
 */
async function streamWithEngine(parts: string[], mine: number, options: SpeakOptions): Promise<void> {
  const abort = new AbortController();
  engineAbort = abort;
  setSpeaking(true);
  const voice = options.engineVoice ?? "";
  const { context, analyser } = audioOutput();
  if (context.state === "suspended") await context.resume();
  let cursor = 0;
  let placed = 0;
  for (let i = 0; i < parts.length; i++) {
    let first = true;
    try {
      for await (const samples of synthesizeStream(parts[i]!, voice, abort.signal)) {
        if (run !== mine) return;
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
        if (first) {
          options.onPart?.(parts[i]!, i);
          first = false;
        }
      }
    } catch (error) {
      if (run !== mine) return;
      if (placed === 0 && error instanceof EngineSpeakError && error.status === 404) return speakWithEngine(parts, mine, options);
      return afterEngineFailed(parts.slice(i), mine, options, error);
    }
    if (run !== mine) return;
  }
  // Every piece is placed: wait for the timeline to play out.
  while (run === mine && context.currentTime < cursor) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, Math.max(20, (cursor - context.currentTime) * 1000))));
  }
  if (run === mine) setSpeaking(false);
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

/** Plays one WAV to the end, or until `stopSpeaking`. */
async function play(wav: ArrayBuffer, mine: number): Promise<void> {
  const { context } = audioOutput();
  if (context.state === "suspended") await context.resume();
  const buffer = await context.decodeAudioData(wav);
  if (run !== mine) return;
  await playBuffer(buffer, mine);
}

/** Plays decoded audio to the end, or until `stopSpeaking`. */
async function playBuffer(buffer: AudioBuffer, mine: number): Promise<void> {
  const { context, analyser } = audioOutput();
  if (context.state === "suspended") await context.resume();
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
export async function prepareSpeech(text: string, engineVoice: string): Promise<AudioBuffer> {
  if (typeof AudioContext === "undefined") throw new Error("no Web Audio here");
  const { context } = audioOutput();
  const wav = await synthesize(text, engineVoice);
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
 * A short line in this computer's own voice, beside speech as `playEffect`
 * is: for the character's sounds when the owner chose the system's voice.
 */
export function sayEffect(text: string, voiceName?: string, lang?: string): { done: Promise<void>; stop: () => void } {
  const engine = synth();
  if (!engine) return { done: Promise.resolve(), stop: () => undefined };
  const utterance = new SpeechSynthesisUtterance(text);
  const voice = voiceName ? engine.getVoices().find((candidate) => candidate.name === voiceName) : undefined;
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
export async function playPrepared(buffer: AudioBuffer): Promise<void> {
  cut();
  const mine = ++run;
  setSpeaking(true);
  try {
    await playBuffer(buffer, mine);
  } catch {
    // Nothing to play it on; the reply still comes.
  }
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
  interrupts += 1;
  cut();
}

/** Ends what is being said now. */
function cut() {
  run += 1;
  engineAbort?.abort();
  engineAbort = null;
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
