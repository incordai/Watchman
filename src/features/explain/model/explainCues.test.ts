// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { cuesFromDurations, SENTENCE_GAP_S, stageAt } from "./explainCues";

/*
 * EACH SENTENCE TIMED TO ITS SCENE FROM THE AUDIO'S OWN LENGTHS (the owner, 2026-11-17): every sentence is spoken
 * as its own clip by the engine's speech model, so a scene starts when its clip starts and lasts as long as it.
 */
describe("the cues", () => {
  // Fails if a scene does not start when its sentence's audio starts, or the deck's length is not the audio's.
  it("starts each scene where its sentence's audio starts", () => {
    const cues = cuesFromDurations([2, 3.5, 1], 0.4);
    expect(cues.starts).toEqual([0, 2.4, 6.3]);
    expect(cues.durations).toEqual([2, 3.5, 1]);
    expect(cues.total).toBeCloseTo(7.3);
  });

  // Fails if a sentence the engine could not speak (no length) collapses the timeline or stops the deck.
  it("gives a sentence with no audio a reading time from its words", () => {
    const cues = cuesFromDurations([2, null, 1], 0.5, ["a", "one two three four five six seven eight nine ten", "b"]);
    expect(cues.durations[1]).toBeGreaterThan(2);
    expect(cues.starts[2]).toBeCloseTo(2 + 0.5 + cues.durations[1] + 0.5);
  });

  // Fails if the scene shown at a moment is not the one whose sentence is being said.
  it("shows the scene of the sentence being said", () => {
    const cues = cuesFromDurations([2, 3, 1], SENTENCE_GAP_S);
    expect(stageAt(cues, 0)).toBe(0);
    expect(stageAt(cues, 1.99)).toBe(0);
    expect(stageAt(cues, cues.starts[1])).toBe(1);
    expect(stageAt(cues, cues.total + 5)).toBe(2);
    expect(stageAt(cues, -1)).toBe(0);
  });
});
