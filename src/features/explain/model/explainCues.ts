// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * THE CUES (the owner, 2026-11-17: each sentence timed to its scene). The engine's speech model says each
 * sentence as its own clip (`explainVoice.ts`), so the cues come from the clips' own lengths: a scene starts when
 * its sentence starts and holds until the next one, with a short breath between sentences. As in the website's
 * spoken decks (`incord-website` scripts/deck.mjs, cues.json `starts` and `duration`), but measured here from the
 * audio made for this card.
 */

/** The breath between one sentence's clip ending and the next one's starting, in seconds. */
export const SENTENCE_GAP_S = 0.35;
/** A sentence with no audio (the engine could not speak it) is shown for about this long a word. */
const READ_S_PER_WORD = 0.32;
const READ_MIN_S = 1.6;

export interface ExplainCues {
  /** When each sentence (and its scene) starts, in seconds from the start of the card. */
  starts: number[];
  /** How long each sentence's clip lasts. */
  durations: number[];
  /** The whole card's length. */
  total: number;
}

/** The cues from each clip's length; a clip that could not be made (`null`) gets a reading time from its words. */
export function cuesFromDurations(
  durations: readonly (number | null)[],
  gap = SENTENCE_GAP_S,
  sentences: readonly string[] = [],
): ExplainCues {
  const lengths = durations.map((d, i) =>
    d !== null && Number.isFinite(d) && d > 0
      ? d
      : Math.max(READ_MIN_S, (sentences[i] ?? "").split(/\s+/).filter(Boolean).length * READ_S_PER_WORD),
  );
  const starts: number[] = [];
  let at = 0;
  lengths.forEach((length, i) => {
    starts.push(Number(at.toFixed(3)));
    at += length + (i < lengths.length - 1 ? gap : 0);
  });
  return { starts, durations: lengths, total: Number(at.toFixed(3)) };
}

/** Which sentence is being said at `seconds` into the card. */
export function stageAt(cues: ExplainCues, seconds: number): number {
  let stage = 0;
  cues.starts.forEach((start, i) => {
    if (seconds >= start) stage = i;
  });
  return stage;
}
