// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  CODE_LANGUAGES,
  CODE_PUZZLES,
  GAP,
  isAnswer,
  piecesFor,
  puzzlesFor,
  shuffled,
  splitAtGap,
} from "./codePuzzles";

describe("code puzzles", () => {
  it("each puzzle has exactly one gap, on one line", () => {
    for (const puzzle of CODE_PUZZLES) {
      const gaps = puzzle.lines.reduce(
        (count, line) => count + line.split(GAP).length - 1,
        0,
      );
      expect(gaps, puzzle.id).toBe(1);
    }
  });

  it("never offers the answer twice or an empty piece", () => {
    for (const puzzle of CODE_PUZZLES) {
      const pieces = [puzzle.answer, ...puzzle.decoys];
      expect(new Set(pieces).size, puzzle.id).toBe(pieces.length);
      expect(pieces.every((piece) => piece.trim().length > 0), puzzle.id).toBe(true);
      expect(puzzle.decoys.length, puzzle.id).toBeGreaterThanOrEqual(2);
      expect(puzzle.what.length && puzzle.when.length, puzzle.id).toBeTruthy();
    }
  });

  it("has unique ids", () => {
    const ids = CODE_PUZZLES.map((puzzle) => puzzle.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("filters by language and keeps every language reachable", () => {
    expect(puzzlesFor("All")).toHaveLength(CODE_PUZZLES.length);
    for (const language of CODE_LANGUAGES) {
      const some = puzzlesFor(language);
      expect(some.length, language).toBeGreaterThan(0);
      expect(some.every((puzzle) => puzzle.language === language)).toBe(true);
    }
  });

  it("offers the answer among the pieces, in shuffled order", () => {
    const puzzle = CODE_PUZZLES[0]!;
    const pieces = piecesFor(puzzle, () => 0);
    expect([...pieces].sort()).toEqual([puzzle.answer, ...puzzle.decoys].sort());
    expect(pieces).not.toEqual([puzzle.answer, ...puzzle.decoys]);
  });

  it("shuffles without losing or adding items", () => {
    const items = [1, 2, 3, 4, 5];
    let seed = 0.37;
    const random = () => {
      seed = (seed * 9301 + 0.49297) % 1;
      return seed;
    };
    expect([...shuffled(items, random)].sort()).toEqual(items);
    expect(items).toEqual([1, 2, 3, 4, 5]);
  });

  it("accepts only the answer", () => {
    for (const puzzle of CODE_PUZZLES) {
      expect(isAnswer(puzzle, puzzle.answer), puzzle.id).toBe(true);
      for (const decoy of puzzle.decoys) {
        expect(isAnswer(puzzle, decoy), `${puzzle.id} ${decoy}`).toBe(false);
      }
    }
  });

  it("splits a line around its gap and leaves other lines alone", () => {
    expect(splitAtGap(`for i in ${GAP}(x):`)).toEqual(["for i in ", "(x):"]);
    expect(splitAtGap("print(x)")).toBeNull();
  });
});
