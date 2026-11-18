// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { DEFAULTS, PhraseSegmenter, type Phrase } from "./voiceSegmenter";

const RATE = DEFAULTS.sampleRate;
const len = (ms: number) => Math.round((RATE * ms) / 1000);
const vowel = (ms: number) =>
  Float32Array.from({ length: len(ms) }, (_, i) => {
    const t = (2 * Math.PI * 150 * i) / RATE;
    return 0.2 * (Math.sin(t) + 0.5 * Math.sin(2 * t) + 0.3 * Math.sin(3 * t));
  });
const silence = (ms: number) => new Float32Array(len(ms));

function phrasesOf(...parts: Float32Array[]): Phrase[] {
  const seg = new PhraseSegmenter();
  return parts.flatMap((part) => seg.push(part));
}

describe("how long the speaking lasted", () => {
  it("is the voice alone, without the pre-roll before it or the pause that ends the phrase", () => {
    const [phrase] = phrasesOf(silence(600), vowel(1_500), silence(900));
    // The audio holds 300 ms of pre-roll and the 700 ms pause besides the speech.
    expect(phrase.samples.length / RATE).toBeGreaterThan(2.3);
    expect(phrase.speechMs).toBeGreaterThanOrEqual(1_440);
    expect(phrase.speechMs).toBeLessThanOrEqual(1_560);
  });

  it("is still the speech when the pre-roll is short because the voice came at once", () => {
    const [phrase] = phrasesOf(silence(60), vowel(900), silence(900));
    expect(phrase.speechMs).toBeGreaterThanOrEqual(840);
    expect(phrase.speechMs).toBeLessThanOrEqual(960);
  });
});
