// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { engineJson } from "../../memory/model/memoryEngine";
import { hexColours } from "./questionVisuals";

/*
 * The memory engine's colour set for a question card's option (`questionVisuals.ts` `palette`): the
 * owner, 2026-11-15, "the swatches the owner sees are the ones written into DESIGN.md". The engine
 * makes the set from one brand colour or a mood (`GET /v1/design/palette?seed=`, engine
 * `cli/design_palette.rs`), the same call `inmem design palette` prints for the document, so the card
 * shows exactly those colours. Read by `ui/usePaletteSwatches.ts` for `ui/QuestionForm.tsx`.
 */

export type PaletteSwatches = { swatches: string[]; darkSwatches: string[] };

/** The set's swatches from the engine's answer: hex colours only, both rows, else null. */
export function swatchesOf(answer: unknown): PaletteSwatches | null {
  const rec = answer && typeof answer === "object" ? (answer as Record<string, unknown>) : {};
  const swatches = hexColours(rec.swatches);
  const darkSwatches = hexColours(rec.darkSwatches);
  return swatches.length && darkSwatches.length ? { swatches, darkSwatches } : null;
}

/** One request per seed for this window's run: a seed's set never changes. */
const asked = new Map<string, Promise<PaletteSwatches | null>>();

/** The engine's set for `seed` (already checked by `paletteSeed`); null when the engine cannot say. */
export function fetchPaletteSwatches(seed: string, ask: typeof engineJson = engineJson): Promise<PaletteSwatches | null> {
  let answer = asked.get(seed);
  if (!answer) {
    answer = ask(`/v1/design/palette?seed=${encodeURIComponent(seed)}`).then(swatchesOf, () => null);
    // A failure is not kept: the engine may be back the next time the card is drawn.
    void answer.then((set) => {
      if (!set) asked.delete(seed);
    });
    asked.set(seed, answer);
  }
  return answer;
}
