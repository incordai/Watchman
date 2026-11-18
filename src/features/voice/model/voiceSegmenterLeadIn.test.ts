// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { DEFAULTS, PhraseSegmenter, type Phrase } from "./voiceSegmenter";

/*
 * Does a command lose the start of the word before the speech model hears it?
 * "sleep" begins with an "s", a hiss with no pitch: the segmenter starts a
 * phrase only on a voiced frame, so the "s" arrives before the phrase starts
 * and survives only as the audio kept from just before it (`preRollMs`).
 */

const RATE = DEFAULTS.sampleRate;
const len = (ms: number) => Math.round((RATE * ms) / 1000);

/** A steady vowel: a 150 Hz fundamental with harmonics. */
const vowel = (ms: number, level = 0.2) =>
  Float32Array.from({ length: len(ms) }, (_, i) => {
    const t = (2 * Math.PI * 150 * i) / RATE;
    return level * (Math.sin(t) + 0.5 * Math.sin(2 * t) + 0.3 * Math.sin(3 * t));
  });

/** An "s": unvoiced hiss, loud, with no pitch. */
function hiss(ms: number, level = 0.4): Float32Array {
  let seed = 11;
  return Float32Array.from({ length: len(ms) }, () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return level * ((seed / 0xffffffff) * 2 - 1);
  });
}
const silence = (ms: number) => new Float32Array(len(ms));

const energy = (samples: Float32Array) => samples.reduce((sum, s) => sum + s * s, 0);

function phrasesOf(...parts: Float32Array[]): Phrase[] {
  const seg = new PhraseSegmenter();
  return parts.flatMap((part) => seg.push(part));
}

describe("the start of a command word reaches the speech model", () => {
  it("keeps the unvoiced 's' of 'sleep' that comes before the vowel", () => {
    const s = hiss(150);
    const ee = vowel(350);
    const [phrase, ...more] = phrasesOf(silence(600), s, ee, silence(900));
    expect(more).toHaveLength(0);
    // Everything spoken is in the phrase: the hiss as well as the vowel.
    expect(energy(phrase.samples)).toBeGreaterThan(0.95 * (energy(s) + energy(ee)));
  });

  it("keeps a long drawn-out 's' up to the pre-roll, which is 300 ms", () => {
    expect(DEFAULTS.preRollMs).toBeGreaterThanOrEqual(300);
    const s = hiss(250);
    const ee = vowel(350);
    const [phrase] = phrasesOf(silence(600), s, ee, silence(900));
    expect(energy(phrase.samples)).toBeGreaterThan(0.95 * (energy(s) + energy(ee)));
  });

  it("keeps the 's' when the word comes soon after another phrase", () => {
    const s = hiss(150);
    const ee = vowel(350);
    const phrases = phrasesOf(silence(500), vowel(600), silence(800), s, ee, silence(900));
    expect(phrases).toHaveLength(2);
    expect(energy(phrases[1].samples)).toBeGreaterThan(0.95 * (energy(s) + energy(ee)));
  });
});
