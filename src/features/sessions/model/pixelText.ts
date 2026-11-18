// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * A 3×5 pixel font for the composer jump game's score and hint
 * (`ui/ComposerRunner.tsx`), drawn as one SVG path like the mascots
 * (`projects/model/projectMascots.ts`). Only the characters the game shows.
 */

export const PIXEL_ROWS = 5;
const GLYPH_WIDTH = 3;
const SPACE_WIDTH = 2;
const GAP = 1;

const GLYPHS: Record<string, readonly string[]> = {
  "0": ["###", "#.#", "#.#", "#.#", "###"],
  "1": [".#.", "##.", ".#.", ".#.", "###"],
  "2": ["###", "..#", "###", "#..", "###"],
  "3": ["###", "..#", "###", "..#", "###"],
  "4": ["#.#", "#.#", "###", "..#", "..#"],
  "5": ["###", "#..", "###", "..#", "###"],
  "6": ["###", "#..", "###", "#.#", "###"],
  "7": ["###", "..#", "..#", "..#", "..#"],
  "8": ["###", "#.#", "###", "#.#", "###"],
  "9": ["###", "#.#", "###", "..#", "###"],
  A: [".#.", "#.#", "###", "#.#", "#.#"],
  C: [".##", "#..", "#..", "#..", ".##"],
  E: ["###", "#..", "##.", "#..", "###"],
  H: ["#.#", "#.#", "###", "#.#", "#.#"],
  I: ["###", ".#.", ".#.", ".#.", "###"],
  L: ["#..", "#..", "#..", "#..", "###"],
  O: [".#.", "#.#", "#.#", "#.#", ".#."],
  P: ["##.", "#.#", "##.", "#..", "#.."],
  S: [".##", "#..", ".#.", "..#", "##."],
  T: ["###", ".#.", ".#.", ".#.", ".#."],
  Y: ["#.#", "#.#", ".#.", ".#.", ".#."],
};

/** `text` (upper case; unknown characters as spaces) as path data over a `width` × 5 grid. */
export function pixelText(text: string): { path: string; width: number } {
  let path = "";
  let x = 0;
  for (const char of text.toUpperCase()) {
    const glyph = GLYPHS[char];
    if (!glyph) {
      x += SPACE_WIDTH;
      continue;
    }
    glyph.forEach((row, y) => {
      let col = 0;
      while (col < row.length) {
        if (row[col] !== "#") {
          col += 1;
          continue;
        }
        const start = col;
        while (row[col] === "#") col += 1;
        path += `M${x + start} ${y}h${col - start}v1h-${col - start}z`;
      }
    });
    x += GLYPH_WIDTH + GAP;
  }
  return { path, width: Math.max(0, x - GAP) };
}

/** The same, as an SVG drawn `scale` screen pixels per font pixel, in the text's colour. */
export function pixelTextSvg(text: string, scale = 2): string {
  const { path, width } = pixelText(text);
  return `<svg viewBox="0 0 ${width} ${PIXEL_ROWS}" width="${width * scale}" height="${PIXEL_ROWS * scale}" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true"><path d="${path}"/></svg>`;
}

/** A score as the arcade counter shows it: five digits. */
export function counter(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(5, "0");
}
