// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { DEFAULTS, PhraseSegmenter, isNonSpeech, periodicity, toPcm16, type Phrase } from "./voiceSegmenter";

const RATE = DEFAULTS.sampleRate;
const len = (ms: number) => Math.round((RATE * ms) / 1000);

/** A voice: a 150 Hz fundamental with its harmonics, like a sustained vowel. */
const voice = (ms: number, level = 0.2) =>
  Float32Array.from({ length: len(ms) }, (_, i) => {
    const t = (2 * Math.PI * 150 * i) / RATE;
    return level * (Math.sin(t) + 0.5 * Math.sin(2 * t) + 0.3 * Math.sin(3 * t));
  });

/** Repeatable noise, so a failure reproduces. */
function noiseSource(seed = 7) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  };
}
/** Hiss, a fan, breath: loud, with no pitch. */
const hiss = (ms: number, level = 0.2, seed = 7) => {
  const r = noiseSource(seed);
  return Float32Array.from({ length: len(ms) }, () => level * 2 * r());
};
const quiet = (ms: number) => hiss(ms, 0.0005, 3);
/** Keyboard: sharp clicks every 150 ms. */
const clicks = (ms: number) =>
  Float32Array.from({ length: len(ms) }, (_, i) => (i % len(150) < 40 ? 0.6 * Math.sin(i * 2.7) * Math.exp(-(i % len(150)) / 8) : 0));

const mix = (...parts: Float32Array[]) => {
  const out = new Float32Array(Math.max(...parts.map((p) => p.length)));
  for (const p of parts) p.forEach((v, i) => (out[i] += v));
  return out;
};

function feed(seg: PhraseSegmenter, ...parts: Float32Array[]): Phrase[] {
  return parts.flatMap((p) => seg.push(p));
}

describe("telling a voice from noise", () => {
  it("measures pitch: a voice repeats itself, hiss does not", () => {
    const frame = (s: Float32Array) => s.slice(0, len(30));
    expect(periodicity(frame(voice(30)), 40, 229)).toBeGreaterThan(0.9);
    expect(periodicity(frame(hiss(30)), 40, 229)).toBeLessThan(0.3);
  });

  it("sends nothing for loud hiss, a fan or breath", () => {
    const seg = new PhraseSegmenter();
    expect(feed(seg, hiss(4000, 0.25))).toEqual([]);
    expect(seg.flush()).toBeNull();
  });

  it("sends nothing for typing on a keyboard", () => {
    const seg = new PhraseSegmenter();
    expect(feed(seg, clicks(3000))).toEqual([]);
    expect(seg.flush()).toBeNull();
  });

  it("hears a voice over a steady fan", () => {
    const seg = new PhraseSegmenter();
    const fan = (ms: number, seed: number) => hiss(ms, 0.02, seed);
    const out = feed(seg, fan(2500, 1), mix(voice(1200), fan(1200, 2)), fan(1000, 3));
    expect(out).toHaveLength(1);
  });
});

describe("cutting the microphone into phrases", () => {
  it("sends nothing for a silent room", () => {
    const seg = new PhraseSegmenter();
    expect(feed(seg, quiet(3000))).toEqual([]);
    expect(seg.flush()).toBeNull();
  });

  it("ends a phrase at a pause, keeping a little audio from before it", () => {
    const seg = new PhraseSegmenter();
    const out = feed(seg, quiet(1000), voice(1200), quiet(900));
    expect(out).toHaveLength(1);
    expect(out[0].short).toBe(false);
    const seconds = out[0].samples.length / RATE;
    // 1.2 s of voice, plus up to 0.5 s before it and the 0.7 s pause that ended it.
    // SPEC CHANGED (the owner, 2026-11-11: the first words were lost): up to 0.3 s before
    // it was kept, and this said under 2.4 s.
    expect(seconds).toBeGreaterThan(1.8);
    expect(seconds).toBeLessThan(2.6);
  });

  it("cuts two phrases apart, and hands in the one still going on flush", () => {
    const seg = new PhraseSegmenter();
    const out = feed(seg, voice(800), quiet(800), voice(600));
    expect(out).toHaveLength(1);
    const last = seg.flush();
    expect(last).not.toBeNull();
    expect(last!.samples.length / RATE).toBeGreaterThan(0.55);
  });

  it("ignores a sound too short to be even one word", () => {
    const seg = new PhraseSegmenter();
    // 20 ms of voice: a blip, touching two 30 ms frames at most.
    expect(feed(seg, quiet(500), voice(20), quiet(1000))).toEqual([]);
  });

  it("hands on a single quick word after a pause, marked short", () => {
    const seg = new PhraseSegmenter();
    // "Fix the build", a pause, then a quick "go": 130 ms of voice.
    const out = feed(seg, quiet(500), voice(1000), quiet(900), voice(130), quiet(900));
    expect(out.map((p) => p.short)).toEqual([false, true]);
  });

  it("cuts a phrase that runs past the model's window", () => {
    const seg = new PhraseSegmenter();
    const out = feed(seg, voice(31_000));
    expect(out).toHaveLength(1);
    expect(out[0].samples.length / RATE).toBeLessThanOrEqual(28.1);
  });

  it("does not mind how the audio is chunked", () => {
    const whole = new PhraseSegmenter();
    const bits = new PhraseSegmenter();
    const audio = new Float32Array([...quiet(400), ...voice(1000), ...quiet(900)]);
    const a = whole.push(audio);
    const b: Phrase[] = [];
    for (let i = 0; i < audio.length; i += 128) b.push(...bits.push(audio.slice(i, i + 128)));
    expect(b.map((p) => p.samples.length)).toEqual(a.map((p) => p.samples.length));
  });
});

describe("the audio sent to the model", () => {
  it("is 16-bit little-endian PCM, clipped to range", () => {
    const pcm = toPcm16(new Float32Array([0, 1, -1, 0.5, 2]));
    const v = new DataView(pcm.buffer);
    expect(pcm.length).toBe(10);
    expect([0, 2, 4, 6, 8].map((o) => v.getInt16(o, true))).toEqual([0, 32767, -32768, 16384, 32767]);
  });
});

describe("what counts as words", () => {
  it("drops Whisper's captions and bare punctuation for sounds that are not speech", () => {
    expect(isNonSpeech("[BLANK_AUDIO]")).toBe(true);
    expect(isNonSpeech(" (music) ")).toBe(true);
    expect(isNonSpeech("")).toBe(true);
    expect(isNonSpeech("...")).toBe(true);
    expect(isNonSpeech(" . ")).toBe(true);
    expect(isNonSpeech("open the file (the big one)")).toBe(false);
    expect(isNonSpeech("go")).toBe(false);
    expect(isNonSpeech("नमस्ते")).toBe(false);
  });
});
