// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { DEFAULTS, PhraseSegmenter, isNonSpeech, toPcm16, type Phrase } from "./voiceSegmenter";
import { transcribePhrase, VoiceError } from "./voiceEngine";
import { COMMAND_PROMPT, commandKeepWords, matchVoiceCommand } from "./voiceCommands";
import { loadPersonalPhrases } from "./personalPhrases";
import { loadWakeIdentity, matchWakeWord, wakeWordKeepWords, wakeWordPromptHint } from "./wakeWord";
import { checkRustpotterWakeWord } from "./rustpotterWake";
import { denoiseVoicePcm } from "./sonoraAudio";
import { isFillerOnly } from "./voiceEcho";
import { isWebClient } from "../../../platform/web/mode";
import { appLog } from "../../../shared/appLog";
import { isComputerUseRequest } from "../../chat/model/incuClient";
import { isWatchmanOperatorVoiceCommand } from "../../agent-app/model/watchmanOperatorBridge";
import {
  isGestureToggleVoicePhrase,
  isMinimizeAppVoicePhrase,
  isSpatialHudOpen,
  isSpatialHudOpenVoicePhrase,
  SPATIAL_WAKE_KEEP_WORDS,
} from "../../spatial/model/spatialHudCatalog";
import { isSpatialTourStartPhrase } from "../../spatial/model/spatialVoiceTour";

/*
 * Dictation into a chat box: record the microphone, cut it into phrases at the
 * pauses, send each phrase to the Incord engine, and hand back its words in the
 * order they were spoken. The dashboard's `NativeRecognition`, with the engine
 * in place of the app's own model.
 */

export type DictationState = "idle" | "listening" | "transcribing";

/** A running microphone: 16 kHz mono samples, until stopped. */
export interface Capture {
  stop(): void;
}
export type OpenCapture = (onSamples: (samples: Float32Array) => void) => Promise<Capture>;

/** Under the app's base path: the phone build may be served below the site root. */
const WORKLET_URL = `${import.meta.env.BASE_URL}voice/mic-worklet.js`;
const MODEL_RATE = 16_000;

/**
 * The real microphone at the model's 16 kHz. The audio context resamples when
 * the browser allows the rate; a phone browser that will not open a 16 kHz
 * context records at its own rate, resampled here (`resampleTo16k`).
 */
export const openMicrophone: OpenCapture = async (onSamples) => {
  // A page served over plain http (the LAN web client) has no microphone API.
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error("No microphone API on this page"), { name: "InsecureContext" });
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let ctx: AudioContext | null = null;
  try {
    try {
      ctx = new AudioContext({ sampleRate: MODEL_RATE });
    } catch {
      ctx = new AudioContext();
    }
    // On macOS WKWebView / iOS, `AudioContext.resume()` without a direct mouse click
    // (e.g. wake-word or hand gesture trigger) can hang indefinitely if awaited blindly.
    // Race with a 500 ms timeout and attach auto-resume hooks so the mic NEVER deadlocks!
    if (ctx.state === "suspended") {
      await Promise.race([
        ctx.resume().catch(() => undefined),
        new Promise<void>((r) => setTimeout(r, 500)),
      ]);
    }
    await ctx.audioWorklet.addModule(WORKLET_URL);
    const node = new AudioWorkletNode(ctx, "watchman-mic");
    const rate = ctx.sampleRate;
    let loggedFirstFrame = false;
    node.port.onmessage = (event) => {
      if (!loggedFirstFrame) {
        loggedFirstFrame = true;
        appLog("voice.mic_first_frame", `rate=${rate} state=${ctx?.state ?? "unknown"}`);
      }
      const samples = event.data as Float32Array;
      onSamples(rate === MODEL_RATE ? samples : resampleTo16k(samples, rate));
    };
    ctx.createMediaStreamSource(stream).connect(node);
    appLog("voice.mic_ready", `rate=${rate} state=${ctx.state}`);
  } catch (reason) {
    stream.getTracks().forEach((track) => track.stop());
    void ctx?.close();
    throw reason;
  }
  const opened = ctx;
  const retryResume = () => {
    if (opened.state === "suspended") {
      void opened.resume().catch(() => undefined);
    }
  };
  const onVis = () => {
    if (typeof document !== "undefined" && !document.hidden) retryResume();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("pointerdown", retryResume, { passive: true });
    window.addEventListener("keydown", retryResume, { passive: true });
    window.addEventListener("focus", retryResume, { passive: true });
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVis);
  }
  return {
    stop() {
      if (typeof window !== "undefined") {
        window.removeEventListener("pointerdown", retryResume);
        window.removeEventListener("keydown", retryResume);
        window.removeEventListener("focus", retryResume);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVis);
      }
      // The tracks MUST stop: a stream left open keeps the microphone light on.
      stream.getTracks().forEach((track) => track.stop());
      void opened.close();
    },
  };
};

/**
 * One block of samples at `fromRate`, as 16 kHz, by linear interpolation.
 * Each block is resampled on its own; the block edges, a few hundred samples
 * apart, are below anything the speech model hears.
 */
export function resampleTo16k(samples: Float32Array, fromRate: number): Float32Array {
  const ratio = fromRate / MODEL_RATE;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const at = i * ratio;
    const left = Math.floor(at);
    const right = Math.min(left + 1, samples.length - 1);
    out[i] = samples[left] + (samples[right] - samples[left]) * (at - left);
  }
  return out;
}

/** A refused microphone, told apart by its fix. */
export function microphoneError(reason: unknown): string {
  const name = (reason as { name?: string } | null)?.name ?? "";
  if (name === "InsecureContext") {
    return "This page can't use the microphone: browsers allow it only on a secure (https) page. Open Watchman through its phone link instead.";
  }
  if (name === "NotAllowedError" || name === "SecurityError") {
    return isWebClient()
      ? "Microphone access is off for this page. Allow it in your browser's site settings, then try again."
      : "Microphone access is off for Watchman. Allow it in your system's privacy settings.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone was found on this machine.";
  }
  return `Microphone unavailable: ${name || String(reason)}`;
}

export interface DictationEvents {
  onText: (text: string) => void;
  onState: (state: DictationState) => void;
  onError: (message: string) => void;
  /** The speaker started or paused a phrase — hands-free waits while they talk. */
  onSpeaking?: (speaking: boolean) => void;
  /** Fires as soon as ~90 ms of consecutive voiced speech onset is confirmed (full-duplex barge-in). */
  onSpeechOnset?: (voicedMs: number) => void;
  /** How loud the microphone is, 0 to 1, per block of samples: the voice mode's blob follows it. */
  onLevel?: (level: number) => void;
  /** The character's own short sound is playing: the room's audio now is not the owner, and is left out. */
  deaf?: () => boolean;
  /** Spoken commands mean something now (hands-free): a lone command is kept, however short. */
  commandWords?: () => boolean;
  /**
   * Command mode only: every short phrase as the speech model wrote it ("" for
   * nothing), with its length in ms, matched or not. Settings' "Teach your
   * voice" listens here; while set, a phrase that matched nothing is not logged
   * (`logCommandMiss`), the popup being the one looking at it.
   */
  onHeard?: (text: string, ms: number) => void;
  /** Command mode only: a phrase of more speaking than `COMMAND_PHRASE_MS` was dropped unheard; its speaking time in ms. */
  onTooLong?: (speechMs: number) => void;
  /** Optional test seam overriding local Rustpotter acoustic command matching. */
  checkRustpotter?: typeof checkRustpotterWakeWord;
  /** Optional test seam overriding local Sonora WebRTC audio denoising. */
  denoisePcm?: typeof denoiseVoicePcm;
}

/** Max voiced duration (ms) eligible for standalone Rustpotter command/shortcut interception during active dictation. */
const RUSTPOTTER_ACTIVE_MAX_SPEECH_MS = 1_850;

/**
 * The longest speaking looked at for a command, ms (`Phrase.speechMs`: the
 * audio kept before the voice and the pause that ends the phrase are not
 * counted, which used to take a second off it). Anything longer can't be a
 * command, so while only commands count it is dropped unheard: not one word of
 * a long sentence reaches the speech model. A phrase dropped here is logged.
 */
export const COMMAND_PHRASE_MS = 2_500;

/**
 * One line in watchman.log (shared/appLog.ts) for a short phrase heard in
 * command mode that was no command: what the speech model wrote and how long
 * the phrase was, so a command it mishears is read there, not guessed (the
 * owner, 2026-11-05: "sleep" not heard). It stays on this device, and it is the
 * one place the heard words are logged; no audio is.
 */
export function logCommandMiss(heard: string, ms: number, speechMs: number): void {
  appLog(
    "voice.command_miss",
    `ms=${ms} speech=${speechMs} chars=${heard.length} heard=${JSON.stringify(heard.slice(0, 60))}`,
  );
}

/** The same event for a phrase over `COMMAND_PHRASE_MS` of speech, which is dropped before it is heard: lengths only. */
export function logCommandDropped(ms: number, speechMs: number): void {
  appLog("voice.command_miss", `ms=${ms} speech=${speechMs} dropped=too_long`);
}

/** The loudness of one block of samples, 0 to 1 (RMS, scaled so ordinary speech reaches the top half). */
export function micLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.min(1, Math.sqrt(sum / samples.length) * 6);
}

/**
 * The longest phrase a browser sends. From a phone the audio crosses the phone
 * link: base64 in the request, base64 again in the sealed frame (linkSocket.ts,
 * seal.ts) — 16/9 of its size — and the relay refuses, and closes the link
 * on, a frame over 1 MiB (gateway `link::MAX_FRAME_BYTES`). That is ~18 s of
 * 16 kHz audio; 15 s leaves room. A longer sentence is cut and sent in parts.
 */
export const WEB_PHRASE_MS = 15_000;

/**
 * A phrase the model hears as this many words or fewer is heard again after
 * the phrase before it. Alone, a single spoken word has no context and the
 * model guesses: the owner's "send" came back as "Chen", and as "Send!" once
 * joined after the sentence before it.
 */
const LONE_WORDS = 2;
/** The pause put between the phrase before and the lone word, as spoken. */
const CONTEXT_GAP_MS = 400;
/** No sentence to hear a lone word after: it is typed as heard alone. */
const NO_CONTEXT = Symbol("no context");
/** One microphone, one dictation: starting in one box stops any other. */
let active: Dictation | null = null;

export class Dictation {
  private live = false;
  private failed = false;
  private capture: Capture | null = null;
  /** Monotonic token guarding async `open()` so overlapping `start()/stop()/start()` can NEVER leak two simultaneous microphones into one segmenter. */
  private openGen = 0;
  private segmenter = new PhraseSegmenter();
  /** Phrases are transcribed one after another, and typed in the order spoken. */
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  /** The last sentence heard, replayed as context before a lone word (`hearInContext`). */
  private previous: { samples: Float32Array; text: string } | null = null;
  /** Only a whole command gets through (`setCommandsOnly`). */
  private commandsOnly = false;
  /** Moves on with `setCommandsOnly`: a phrase heard before the change is dropped. */
  private era = 0;

  constructor(
    private readonly events: DictationEvents,
    private readonly language: () => string,
    private readonly open: OpenCapture = openMicrophone,
    private readonly transcribe: typeof transcribePhrase = transcribePhrase,
    /** The open project's folder, for its own words on the engine; "" where there is none. */
    private readonly cwd: () => string = () => "",
  ) {}

  get listening() {
    return this.live;
  }

  start(): void {
    if (this.live) return;
    if (active && active !== this) active.abort();
    active = this;
    this.live = true;
    this.failed = false;
    this.previous = null;
    this.segmenter = new PhraseSegmenter({
      ...(isWebClient() ? { maxMs: WEB_PHRASE_MS } : {}),
      onOnset: (voicedMs) => {
        if (!this.commandsOnly) this.events.onSpeechOnset?.(voicedMs);
      },
      // Commands-only / sleep mode listens for short calm-volume wake words ("Hey Uma", "Uma")
      // and voice commands without forcing the owner to shout.
      ...(this.commandsOnly
        ? {
            minLevel: 0.0035,
            aboveFloor: 2.1,
            voicing: 0.38,
            minVoicedMs: 120,
            silenceMs: 500,
          }
        : {}),
    });
    const gen = ++this.openGen;
    this.events.onState("listening");
    this.open((samples) => {
      if (gen !== this.openGen || !this.live) return;
      this.samples(samples);
    }).then(
      (capture) => {
        if (this.live && gen === this.openGen) {
          this.capture?.stop();
          this.capture = capture;
        } else {
          capture.stop(); // stopped or superseded while the microphone was opening
        }
      },
      (reason: unknown) => {
        if (gen !== this.openGen) return;
        this.fail(microphoneError(reason));
      },
    );
  }

  /**
   * Only commands from now on, or everything again. While on, the microphone
   * listens and `onText` hears only a phrase that is wholly a command; all else
   * is thrown away, and nothing is remembered. What was half-heard goes either way.
   */
  setCommandsOnly(on: boolean): void {
    if (on === this.commandsOnly) return;
    this.commandsOnly = on;
    this.era += 1;
    this.previous = null;
    if (this.segmenter.speaking) this.events.onSpeaking?.(false);
    this.segmenter = new PhraseSegmenter({
      ...(isWebClient() ? { maxMs: WEB_PHRASE_MS } : {}),
      onOnset: (voicedMs) => {
        if (!this.commandsOnly) this.events.onSpeechOnset?.(voicedMs);
      },
      // Commands-only / sleep mode listens for short calm-volume wake words ("Hey Uma", "Uma")
      // and voice commands without forcing the owner to shout.
      ...(on
        ? {
            minLevel: 0.0035,
            aboveFloor: 2.1,
            voicing: 0.38,
            minVoicedMs: 120,
            silenceMs: 500,
          }
        : {}),
    });
  }

  /** Stops listening; the phrase in progress is still transcribed. */
  stop(): void {
    this.openGen += 1;
    if (!this.live) return;
    this.live = false;
    this.capture?.stop();
    this.capture = null;
    const last = this.segmenter.flush();
    if (last) this.enqueue(last);
    void this.queue.then(() => {
      if (active === this) active = null;
      if (!this.live) this.events.onState("idle");
    });
  }

  /** Stops at once; anything not yet transcribed is dropped. */
  abort(): void {
    this.failed = true;
    this.stop();
  }

  /** Feeds samples directly; the microphone does this through `open`. */
  samples(samples: Float32Array): void {
    if (!this.live) return;
    this.events.onLevel?.(micLevel(samples));
    if (this.events.deaf?.()) return;
    const was = this.segmenter.speaking;
    for (const phrase of this.segmenter.push(samples)) this.enqueue(phrase);
    if (!this.commandsOnly && this.segmenter.speaking !== was) this.events.onSpeaking?.(this.segmenter.speaking);
  }

  /**
   * While only commands count: a short phrase is heard by the speech model just
   * to compare it with the commands, then forgotten. No state changes, so the
   * box never reads "Writing what you said".
   */
  private enqueueCommand(phrase: Phrase): void {
    const ms = Math.round((phrase.samples.length * 1000) / MODEL_RATE);
    if (phrase.speechMs > COMMAND_PHRASE_MS) {
      // Not a word of it is heard, so only its lengths are written: they show a command said too slowly.
      logCommandDropped(ms, phrase.speechMs);
      this.events.onTooLong?.(phrase.speechMs);
      return;
    }
    const era = this.era;
    const pcm = toPcm16(phrase.samples);
    this.queue = this.queue.then(async () => {
      try {
        if (this.failed || era !== this.era) return;
        const runDenoise = this.events.denoisePcm ?? denoiseVoicePcm;
        const cleaned = await runDenoise(pcm).catch(() => ({ pcm, denoised: false }));
        if (this.failed || era !== this.era) return;
        // Live sleep/stopped command mode (not TeachVoiceModal): check trained offline Rustpotter
        // wake & activity commands first (<5 ms, 0 STT calls) before invoking STT.
        if (!this.events.onHeard) {
          const runRp = this.events.checkRustpotter ?? checkRustpotterWakeWord;
          const rp = await runRp(cleaned.pcm, {
            categories: ["wake", "voice_cmd"],
            ...(cleaned.denoised ? { skipDenoise: true } : {}),
          }).catch(() => null);
          if (this.failed || era !== this.era) return;
          if (rp?.detected && rp.phrase) {
            appLog(
              "voice",
              `rustpotter command matched "${rp.phrase}" (cat=${rp.category ?? "voice_cmd"}, score=${rp.score.toFixed(2)}, 0 STT)`,
            );
            this.events.onText(rp.phrase);
            return;
          }
        }
        const wakeId = loadWakeIdentity();
        const keep = [
          ...commandKeepWords(loadPersonalPhrases()),
          ...SPATIAL_WAKE_KEEP_WORDS,
          ...wakeWordKeepWords(wakeId),
        ];
        const prompt = `${COMMAND_PROMPT} ${wakeWordPromptHint(wakeId)}`;
        const text = (await this.transcribe(cleaned.pcm, this.language(), prompt, this.cwd(), keep)).trim();
        if (this.failed || era !== this.era) return;
        this.events.onHeard?.(text, ms);
        const isWake = Boolean(matchWakeWord(text, { name: wakeId.name, pronunciations: wakeId.pronunciations, mode: "sleep" }));
        const isAction =
          isSpatialHudOpenVoicePhrase(text) ||
          isMinimizeAppVoicePhrase(text) ||
          isGestureToggleVoicePhrase(text) ||
          isSpatialTourStartPhrase(text) ||
          isWatchmanOperatorVoiceCommand(text) ||
          isComputerUseRequest(text);
        if (matchVoiceCommand(text, loadPersonalPhrases()) || isWake || isAction) this.events.onText(text);
        else if (!this.events.onHeard) logCommandMiss(text, ms, phrase.speechMs);
      } catch (reason) {
        this.fail(reason instanceof VoiceError ? reason.message : `Voice failed: ${String(reason)}`);
      }
    });
  }

  private enqueue(phrase: Phrase): void {
    if (this.commandsOnly) {
      this.enqueueCommand(phrase);
      return;
    }
    const era = this.era;
    const pcm = toPcm16(phrase.samples);
    this.pending++;
    this.events.onState("transcribing");
    this.queue = this.queue.then(async () => {
      try {
        if (this.failed || era !== this.era) return;
        const runDenoise = this.events.denoisePcm ?? denoiseVoicePcm;
        const cleaned = await runDenoise(pcm).catch(() => ({ pcm, denoised: false }));
        if (this.failed || era !== this.era) return;
        // In active hands-free mode, crisp standalone utterances (<= 1.85s) check trained offline
        // Rustpotter voice commands & incu shortcuts (<5 ms, 0 STT) before calling STT, while
        // longer dictated sentences flow straight to STT untouched.
        if (this.events.commandWords?.() && phrase.speechMs <= RUSTPOTTER_ACTIVE_MAX_SPEECH_MS) {
          const runRp = this.events.checkRustpotter ?? checkRustpotterWakeWord;
          const rp = await runRp(cleaned.pcm, {
            categories: ["wake", "voice_cmd", "incu_shortcut"],
            ...(cleaned.denoised ? { skipDenoise: true } : {}),
          }).catch(() => null);
          if (this.failed || era !== this.era) return;
          if (rp?.detected && rp.phrase) {
            appLog(
              "voice",
              `rustpotter active matched "${rp.phrase}" (cat=${rp.category ?? "voice_cmd"}, score=${rp.score.toFixed(2)}, 0 STT)`,
            );
            this.events.onText(rp.phrase);
            return;
          }
        }
        let text = (await this.transcribe(cleaned.pcm, this.language(), SEND_PROMPT, this.cwd(), this.keepWords())).trim();
        // A command, wake phrase ("Hey Uma"), or Spatial Air-Menu trigger ("open items", "open menu",
        // "show menu", "brief me", "minimize app") is whole as heard: never run a duplicate second STT
        // pass (`hearInContext`) or drop it as short/lone-word noise!
        const wakeId = loadWakeIdentity();
        const isWake = Boolean(
          matchWakeWord(text, { name: wakeId.name, pronunciations: wakeId.pronunciations, mode: "sleep" }),
        );
        const isSpatialCommand =
          isSpatialHudOpenVoicePhrase(text) ||
          isMinimizeAppVoicePhrase(text) ||
          isGestureToggleVoicePhrase(text) ||
          isSpatialTourStartPhrase(text) ||
          isSpatialHudOpen();
        const isDirectAction =
          isSpatialCommand ||
          isComputerUseRequest(text) ||
          isWatchmanOperatorVoiceCommand(text);
        if (
          (this.events.commandWords?.() && (matchVoiceCommand(text, loadPersonalPhrases()) || isWake)) ||
          isDirectAction
        ) {
          if (!this.failed && era === this.era) this.events.onText(text);
          return;
        }
        const lone = phrase.short || wordCount(text) <= LONE_WORDS;
        if (lone && !this.failed) {
          const again = await this.hearInContext(phrase.samples);
          // Heard differently in context than alone: the model is guessing at
          // unclear audio, so nothing is typed ("" counts as non-speech).
          if (again !== NO_CONTEXT) text = again ?? "";
          // No sentence near it to belong to, in hands-free, which hears the room (the owner,
          // 2026-11-11: "I'm" alone was typed and sent): a lone word or two is noise unless it is
          // a send word or a plain answer. The mic button is pressed on purpose: kept there.
          // Keep explicit voice commands, Spatial Air-Menu commands ("open items", "open menu",
          // "brief me", "pass", "read", "draft"), and computer-use commands ("open x") intact!
          else if (
            this.events.commandWords?.() &&
            !isSendWord(text) &&
            !isPlainAnswer(text) &&
            !isSpatialHudOpen() &&
            !isSpatialHudOpenVoicePhrase(text) &&
            !isMinimizeAppVoicePhrase(text) &&
            !isGestureToggleVoicePhrase(text) &&
            !isSpatialTourStartPhrase(text) &&
            matchVoiceCommand(text) === null &&
            !isComputerUseRequest(text)
          ) {
            appLog(
              "voice.noise_dropped",
              `speech=${phrase.speechMs} chars=${text.length} lone=true heard=${JSON.stringify(text.slice(0, 60))}`,
            );
            text = "";
          }
        } else if (!isNonSpeech(text)) {
          this.previous = { samples: phrase.samples, text };
        }
        // A phrase too short to be a sentence counts only as a spoken send: a
        // model handed a cough or an "mm" otherwise writes a word for it.
        // Only filler words ("yeah", "ha", "hmm") is a noise in the room the model put a
        // word to (the owner, 2026-11-11): dropped, and the drop logged with its length.
        const noise = isFillerOnly(text);
        if (noise) {
          appLog(
            "voice.noise_dropped",
            `speech=${phrase.speechMs} chars=${text.length} heard=${JSON.stringify(text.slice(0, 60))}`,
          );
        }
        const kept = !noise && !isNonSpeech(text) && (!phrase.short || isSendWord(text));
        if (!this.failed && era === this.era && kept) this.events.onText(text);
      } catch (reason) {
        this.fail(reason instanceof VoiceError ? reason.message : `Voice failed: ${String(reason)}`);
      } finally {
        this.pending--;
        if (this.pending === 0 && !this.failed) this.events.onState(this.live ? "listening" : "idle");
      }
    });
  }

  /**
   * A lone word, heard again joined after the last sentence: the words the
   * model adds past that sentence's own are the lone word. `NO_CONTEXT` when
   * there is no sentence before it or the two would not fit one request; null
   * when the model hears it all differently this time (the word count no
   * longer lines up), which is the sign of a guess.
   */
  private async hearInContext(word: Float32Array): Promise<string | null | typeof NO_CONTEXT> {
    const before = this.previous;
    if (!before) return NO_CONTEXT;
    const gap = new Float32Array(Math.round((MODEL_RATE * CONTEXT_GAP_MS) / 1000));
    const limit = ((isWebClient() ? WEB_PHRASE_MS : DEFAULTS.maxMs) * MODEL_RATE) / 1000;
    if (before.samples.length + gap.length + word.length > limit) return NO_CONTEXT;
    const joined = new Float32Array(before.samples.length + gap.length + word.length);
    joined.set(before.samples);
    joined.set(word, before.samples.length + gap.length);
    const said = (await this.transcribe(toPcm16(joined), this.language(), SEND_PROMPT, this.cwd(), this.keepWords())).trim();
    const heard = said.split(/\s+/);
    const added = heard.length - wordCount(before.text);
    if (added >= 1 && added <= LONE_WORDS) return heard.slice(-added).join(" ");
    // The words no longer line up, but a send word as the last sentence is still the lone word (the
    // owner, 2026-11-17: send words must always work). The engine writes only that sentence of a
    // clip it scored as noise as a whole (engine `stt.rs` `fast_text`): "Fix the build. Go." is "Go.".
    return lastSendPhrase(said);
  }

  /**
   * The engine's keep words for a dictated phrase: the send words, and in hands-free, where a
   * heard phrase can also be a voice command (`commandWords`), every command phrase too.
   */
  private keepWords(): readonly string[] {
    return this.events.commandWords?.()
      ? [
          ...SEND_WORDS,
          ...SPATIAL_WAKE_KEEP_WORDS,
          ...commandKeepWords(loadPersonalPhrases()),
          ...wakeWordKeepWords(loadWakeIdentity()),
        ]
      : SEND_WORDS;
  }

  private fail(message: string): void {
    if (this.failed) return;
    this.failed = true;
    this.events.onError(message);
    this.stop();
  }
}

/**
 * The words that send the message. At most LONE_WORDS each, since one said
 * after a pause arrives as a short phrase of its own (`Dictation.enqueue`).
 */
const SEND_PHRASES = String.raw`send(?: it| now)?|go(?: ahead)?|submit|enter`;
/** A send word as the whole phrase: said on its own, after a pause. */
const ALONE_SEND = new RegExp(String.raw`^\s*(?:${SEND_PHRASES})[.!?,]*\s*$`, "i");
/**
 * A send word as its own sentence at the end ("Fix the build. Go."): the
 * model writes a separate utterance as a separate sentence. Only so, because
 * a sentence that merely ends in one ("let's go", "press enter", "where did
 * it go") is something to type.
 */
const SENTENCE_SEND = new RegExp(String.raw`(?<=[.!?])\s+(?:${SEND_PHRASES})[.!?,]*\s*$`, "i");
/**
 * "send" alone also counts tacked on the end ("fix the build send"): a
 * message rarely ends with it, except as "... to send", which types.
 */
const TRAILING_SEND = /(?<!\bto)\s+send[.!?,]*\s*$/i;
/**
 * The engine's word hint for every phrase (`prompt` on /stt/transcribe): with
 * it the owner's lone "send" came back "Send." instead of "Chen", long
 * sentences came back unchanged, and quiet unclear audio stopped coming back
 * as invented sentences. Capitalised and punctuated, because the model copies
 * the hint's style into what it writes.
 */
const SEND_PROMPT = "Send. Go. Submit.";
/**
 * Every phrase `isSendWord` sends on, plain (`keep_words` on /stt/transcribe): the engine's default
 * model scored the owner's lone "Go." at 0.54 and 0.68 (Mac log, 2026-11-17), inside its noise
 * range, and dropped it, so nothing was sent. Named here, a phrase that is wholly one of these is
 * written however low it scored; anything else that low is still dropped as noise. Kept in step
 * with `SEND_PHRASES` and `LONE_SEND` (dictation.test.ts checks each one sends).
 */
export const SEND_WORDS: readonly string[] = ["send", "send it", "send now", "go", "go ahead", "submit", "enter", "sand"];
/**
 * "Send" said alone, after a pause, comes back from the engine's speech model
 * as "Sand." — a word nobody dictates on its own into a chat box. Only the
 * whole phrase counts: "put it in the sand" still types.
 */
const LONE_SEND = /^\s*sand[.!?,]*\s*$/i;

/**
 * Splits a spoken "send" off the end: the text to type, and whether to send.
 * Called by VoiceButton.tsx for every typed phrase, and by `Dictation.enqueue`
 * above to keep a short phrase only when it is a send word.
 */
export function spokenSend(text: string): { text: string; send: boolean } {
  if (LONE_SEND.test(text) || ALONE_SEND.test(text)) return { text: "", send: true };
  for (const ending of [SENTENCE_SEND, TRAILING_SEND]) {
    if (ending.test(text)) return { text: text.replace(ending, "").trim(), send: true };
  }
  return { text, send: false };
}

function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

/** The phrase is nothing but a send word. */
function isSendWord(text: string): boolean {
  const spoken = spokenSend(text);
  return spoken.send && spoken.text === "";
}

/** The last sentence of `text` when it is wholly a send word ("Fix the build. Go." gives "Go."), else null. */
function lastSendPhrase(text: string): string | null {
  const last = text.trim().split(/(?<=[.!?])\s+/).pop() ?? "";
  return isSendWord(last) ? last : null;
}

/** A one-word answer the owner gives the agent on its own ("yes", "no"), never noise. */
const PLAIN_ANSWER = /^\s*(?:yes|no|okay|ok|sure|nope)[.!?,]*\s*$/i;

/** Whether `text` is a plain answer (`PLAIN_ANSWER`). Called by `Dictation.enqueue`. */
function isPlainAnswer(text: string): boolean {
  return PLAIN_ANSWER.test(text);
}
