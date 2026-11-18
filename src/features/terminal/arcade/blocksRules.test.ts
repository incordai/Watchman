// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  bestPlacement,
  collides,
  dropped,
  emptyWell,
  lock,
  makeBag,
  measure,
  PIECE_KINDS,
  pieceCells,
  rotate,
  spawn,
  type Well,
} from "./blocksRules";

/** A well from rows of text, "#" filled. */
function wellOf(rows: string[]): Well {
  const well = emptyWell(rows[0]!.length, rows.length);
  rows.forEach((row, y) => [...row].forEach((ch, x) => (well.cells[y * well.width + x] = ch === "#" ? 1 : 0)));
  return well;
}

describe("falling block pieces", () => {
  it("has seven pieces of four cells", () => {
    const well = emptyWell(10, 20);
    for (const kind of PIECE_KINDS) expect(pieceCells(spawn(well, kind))).toHaveLength(4);
  });

  it("returns to the start after four quarter turns", () => {
    const well = emptyWell(10, 20);
    let piece = spawn(well, "T");
    const start = pieceCells(piece).map(String).sort();
    for (let i = 0; i < 4; i++) piece = rotate(well, piece)!;
    expect(pieceCells(piece).map(String).sort()).toEqual(start);
  });

  it("kicks off the wall when a turn would poke through it", () => {
    const well = emptyWell(10, 20);
    // An upright I against the right wall: turning flat must shift it left.
    const upright = { kind: "I" as const, rotation: 1, x: 7, y: 0 };
    expect(pieceCells(upright).every(([x]) => x === 9)).toBe(true);
    const turned = rotate(well, upright)!;
    expect(turned).not.toBeNull();
    expect(collides(well, turned)).toBe(false);
  });

  it("drops to the floor or the stack", () => {
    const well = emptyWell(10, 20);
    const landed = dropped(well, spawn(well, "O"));
    expect(Math.max(...pieceCells(landed).map(([, y]) => y))).toBe(19);
  });
});

describe("falling block rows", () => {
  it("clears a full row and lets the rest fall", () => {
    const well = wellOf(["....", "....", "#...", "#...", "##.#"]);
    // An I standing up in column 2 (rows 1-4) completes the bottom row.
    const { well: after, cleared, toppedOut } = lock(well, { kind: "I", rotation: 1, x: 0, y: 1 });
    expect(cleared).toEqual([4]);
    expect(toppedOut).toBe(false);
    // Everything above moved down one: the new bottom row is the old row 3 plus the I's cell.
    expect(Array.from(after.cells.subarray(16, 20))).toEqual([1, 0, 1, 0]);
    expect(Array.from(after.cells.subarray(0, 4))).toEqual([0, 0, 0, 0]);
  });

  it("tops out when a piece locks above the well", () => {
    const well = emptyWell(4, 4);
    expect(lock(well, { kind: "I", rotation: 1, x: 0, y: -2 }).toppedOut).toBe(true);
  });

  it("deals every piece once per bag", () => {
    const bag = makeBag(() => 0.3);
    expect(bag.slice().sort()).toEqual(PIECE_KINDS.slice().sort());
  });
});

describe("the idle player", () => {
  it("counts holes and bumpiness", () => {
    const m = measure(wellOf(["....", "#.#.", ".##."]));
    expect(m.holes).toBe(1);
    expect(m.aggregateHeight).toBe(2 + 1 + 2);
    expect(m.bumpiness).toBe(1 + 1 + 2);
  });

  it("drops an I into the gap to clear the row", () => {
    const well = wellOf(["....", "....", "....", "....", "###.", "###.", "###.", "###."].map((r) => r));
    const placed = bestPlacement(well, "I")!;
    expect(lock(well, placed).cleared).toEqual([4, 5, 6, 7]);
  });
});
