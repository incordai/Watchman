// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Cuts a live microphone stream into phrases at the pauses between them, and
 * sends only what is a voice. Ported unchanged from the Incord dashboard
 * (`components/terminal/voiceSegmenter.ts`).
 *
 * The speech model hears whole phrases, not a stream: each is transcribed on
 * its own, in a fixed 30-second window. So the stream is split where the
 * speaker pauses, and each phrase goes to the model once it ends.
 *
 * VOICE, NOT LOUDNESS. Loudness alone cannot tell a voice from a fan, a
 * keyboard or a breath, and a speech model given noise invents a sentence — so
 * a microphone judged by loudness types words while nobody speaks. A voice has
 * something noise does not: a pitch. Voiced speech repeats itself every
 * 2.5-14 ms (a fundamental of 70-400 Hz), which shows as a strong
 * self-similarity at that lag; fans, hiss, clicks and breath have none. A
 * phrase starts only on voiced frames and is sent only if it holds enough of
 * them.
 *
 * THE ROOM'S OWN LEVEL. A frame is loud only against the background, and the
 * background is learned by minimum statistics: the quietest level of the last
 * couple of seconds of sound that was not a voice. A steady fan raises that
 * floor and stops counting; it never has to go quiet first.
 *
 * Pure and synchronous: samples in, finished phrases out. Tested without a
 * microphone.
 */

export interface SegmenterOptions {
  sampleRate: number;
  /** Loudness and pitch are judged per frame of this length. */
  frameMs: number;
  /** This long without voice ends a phrase. */
  silenceMs: number;
  /** A phrase with less voice than this is noise, a click or a cough. */
  minVoicedMs: number;
  /**
   * A phrase with at least this much voice, but under `minVoicedMs`, is still
   * handed on as `short`: a quick "go" or "send" said on its own after a pause
   * holds only 120-150 ms of voice. Dictation keeps it only if the engine hears
   * a send word in it (dictation.ts `Dictation.enqueue`).
   */
  minCommandMs: number;
  /** A phrase is cut here even mid-speech: the model hears 30 s at most. */
  maxMs: number;
  /** Audio kept from just before the voice starts, so a leading consonant is not clipped. */
  preRollMs: number;
  /** The quietest level that can count as speech (RMS, samples in [-1, 1]). */
  minLevel: number;
  /** A frame is loud when it is this many times the background level. */
  aboveFloor: number;
  /** How far back the background level looks. */
  floorWindowMs: number;
  /** Self-similarity at a pitch lag (0-1) that makes a frame voiced. */
  voicing: number;
  /** The pitch range searched, in Hz. */
  minPitchHz: number;
  maxPitchHz: number;
  /** Consecutive voiced frames required to fire `onOnset` (~90 ms at 30 ms frames). */
  onsetFrames?: number;
  /** Fires once per phrase as soon as `onsetFrames` consecutive voiced frames are confirmed. */
  onOnset?: (voicedMs: number) => void;
}

export const DEFAULTS: SegmenterOptions = {
  sampleRate: 16_000,
  frameMs: 30,
  silenceMs: 560,
  minVoicedMs: 200,
  minCommandMs: 90,
  maxMs: 28_000,
  // 500, was 300 (the owner, 2026-11-11: the first words were lost): a soft or unvoiced
  // start before the first voiced frame is kept.
  preRollMs: 500,
  minLevel: 0.008,
  aboveFloor: 2.9,
  floorWindowMs: 2_000,
  voicing: 0.48,
  minPitchHz: 70,
  maxPitchHz: 400,
};

/** A finished phrase: its audio, and whether it held too little voice to be more than one word. */
export interface Phrase {
  samples: Float32Array;
  short: boolean;
  /**
   * How long the speaking lasted, ms: from the first voiced frame to the last,
   * without the audio kept from before it (`preRollMs`) or the pause that ended it.
   */
  speechMs: number;
}

export function rms(frame: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

/**
 * How strongly the frame repeats itself at any lag in `[minLag, maxLag]`:
 * the peak normalised autocorrelation, 0 for noise, near 1 for a steady
 * voiced sound.
 */
export function periodicity(frame: Float32Array, minLag: number, maxLag: number): number {
  let best = 0;
  const top = Math.min(maxLag, frame.length - 1);
  for (let lag = minLag; lag <= top; lag++) {
    let xy = 0;
    let xx = 0;
    let yy = 0;
    for (let i = 0; i + lag < frame.length; i++) {
      const a = frame[i];
      const b = frame[i + lag];
      xy += a * b;
      xx += a * a;
      yy += b * b;
    }
    if (xx > 0 && yy > 0) {
      const r = xy / Math.sqrt(xx * yy);
      if (r > best) best = r;
    }
  }
  return best;
}

export class PhraseSegmenter {
  private readonly o: SegmenterOptions;
  private readonly frameLen: number;
  private readonly minLag: number;
  private readonly maxLag: number;
  private pending = new Float32Array(0);
  private preRoll: Float32Array[] = [];
  private phrase: Float32Array[] = [];
  private inPhrase = false;
  private voicedFrames = 0;
  private consecutiveVoiced = 0;
  private onsetFired = false;
  private sinceVoiced = 0;
  /** Frames of pre-roll at the front of the phrase under way. */
  private leadFrames = 0;
  /** Recent frame levels, for the background estimate. */
  private levels: number[] = [];

  constructor(options: Partial<SegmenterOptions> = {}) {
    this.o = { ...DEFAULTS, ...options };
    this.frameLen = Math.round((this.o.sampleRate * this.o.frameMs) / 1000);
    this.minLag = Math.floor(this.o.sampleRate / this.o.maxPitchHz);
    this.maxLag = Math.ceil(this.o.sampleRate / this.o.minPitchHz);
  }

  private frames(ms: number): number {
    return Math.ceil(ms / this.o.frameMs);
  }

  /** A phrase is under way: the speaker has started and not yet paused. */
  get speaking(): boolean {
    return this.inPhrase;
  }

  /**
   * The background level: 10th-percentile of recent unvoiced frames so isolated zero-dropout
   * frames cannot collapse a steady fan's floor, while an unvoiced leading consonant ("s" in
   * "sleep") after silence never raises the floor above the vowel that follows it.
   */
  private floor(): number {
    if (this.levels.length === 0) return 0;
    const sorted = [...this.levels].sort((a, b) => a - b);
    const idx = Math.floor(sorted.length * 0.1);
    return sorted[idx] ?? sorted[0]!;
  }

  /**
   * Is this frame a voice: loud against the room, and pitched.
   * Uses dual-threshold hysteresis (`sustain = true` once a phrase is underway) so soft
   * trailing syllables and consonants are never clipped mid-sentence.
   */
  isVoiced(f: Float32Array, sustain = false): boolean {
    const level = rms(f);
    const minLvl = sustain ? this.o.minLevel * 0.6 : this.o.minLevel;
    const mult = sustain ? Math.max(1.4, this.o.aboveFloor * 0.65) : this.o.aboveFloor;
    const minVoicing = sustain ? this.o.voicing * 0.72 : this.o.voicing;
    const loud = level > Math.max(minLvl, this.floor() * mult);
    return loud && periodicity(f, this.minLag, this.maxLag) >= minVoicing;
  }

  /** Feeds samples; returns every phrase that ended within them. */
  push(samples: Float32Array): Phrase[] {
    const done: Phrase[] = [];
    const all = new Float32Array(this.pending.length + samples.length);
    all.set(this.pending);
    all.set(samples, this.pending.length);
    let at = 0;
    for (; at + this.frameLen <= all.length; at += this.frameLen) {
      const out = this.frame(all.slice(at, at + this.frameLen));
      if (out) done.push(out);
    }
    this.pending = all.slice(at);
    return done;
  }

  /** Ends the stream: the phrase in progress, if it holds enough voice. */
  flush(): Phrase | null {
    const out = this.inPhrase ? this.finish() : null;
    this.pending = new Float32Array(0);
    this.preRoll = [];
    return out;
  }

  private frame(f: Float32Array): Phrase | null {
    const voiced = this.isVoiced(f, this.inPhrase);
    // The floor learns only from frames that are not a voice. Learning from
    // the voice too made a speaker who starts the moment the mic opens into
    // "the room": after one frame their own level was the floor, and nothing
    // they said was loud against it. A fan, hiss or breath is unvoiced, so it
    // still becomes the floor; a burst (a click) cannot raise a minimum.
    if (!voiced) {
      this.levels.push(rms(f));
      if (this.levels.length > this.frames(this.o.floorWindowMs)) this.levels.shift();
    }

    if (!this.inPhrase) {
      if (!voiced) {
        this.preRoll.push(f);
        if (this.preRoll.length > this.frames(this.o.preRollMs)) this.preRoll.shift();
        return null;
      }
      this.inPhrase = true;
      this.phrase = [...this.preRoll, f];
      this.leadFrames = this.preRoll.length;
      this.preRoll = [];
      this.voicedFrames = 1;
      this.consecutiveVoiced = 1;
      this.onsetFired = false;
      this.sinceVoiced = 0;
      const needed = Math.max(1, this.o.onsetFrames ?? 3);
      if (this.consecutiveVoiced >= needed && !this.onsetFired) {
        this.onsetFired = true;
        this.o.onOnset?.(this.consecutiveVoiced * this.o.frameMs);
      }
      return null;
    }
    this.phrase.push(f);
    if (voiced) {
      this.voicedFrames++;
      this.consecutiveVoiced++;
      this.sinceVoiced = 0;
      const needed = Math.max(1, this.o.onsetFrames ?? 3);
      if (this.consecutiveVoiced >= needed && !this.onsetFired) {
        this.onsetFired = true;
        this.o.onOnset?.(this.consecutiveVoiced * this.o.frameMs);
      }
    } else {
      this.consecutiveVoiced = 0;
      this.sinceVoiced++;
    }
    if (this.sinceVoiced >= this.frames(this.o.silenceMs) || this.phrase.length >= this.frames(this.o.maxMs)) {
      return this.finish();
    }
    return null;
  }

  private finish(): Phrase | null {
    const voiced = this.voicedFrames;
    const frames = this.phrase;
    const speechFrames = Math.max(0, frames.length - this.leadFrames - this.sinceVoiced);
    this.inPhrase = false;
    this.phrase = [];
    this.voicedFrames = 0;
    this.consecutiveVoiced = 0;
    this.onsetFired = false;
    this.sinceVoiced = 0;
    if (voiced < this.frames(this.o.minCommandMs)) return null;
    const out = new Float32Array(frames.length * this.frameLen);
    frames.forEach((f, i) => out.set(f, i * this.frameLen));
    return { samples: out, short: voiced < this.frames(this.o.minVoicedMs), speechMs: speechFrames * this.o.frameMs };
  }
}

/** Samples in [-1, 1] as 16-bit little-endian PCM — what the engine's transcribe route reads. */
export function toPcm16(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
  }
  return out;
}

/**
 * What a speech model writes for a sound that is not words: a bracketed or
 * parenthesised caption ("[BLANK_AUDIO]", "(music)"), or only punctuation
 * ("...", "."). Typing that into a message would be worse than typing nothing.
 */
export function isNonSpeech(text: string): boolean {
  const t = text.trim();
  return t === "" || /^[[(].*[\])]$/.test(t) || !/[\p{L}\p{N}]/u.test(t);
}
