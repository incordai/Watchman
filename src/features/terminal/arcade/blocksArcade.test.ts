// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { blocksLayout, createBlocksArcade } from "./blocksArcade";
import { bestPlacement, type Piece, type PieceKind } from "./blocksRules";

const COLS = 172;
const ROWS = 90;

function snapshot(arcade: ReturnType<typeof createBlocksArcade>, cols = COLS, rows = ROWS) {
  const out = new Float32Array(cols * rows);
  arcade.stamp(out, cols, rows);
  return out;
}

/** Grid columns holding the brightest (falling) piece. */
function activeColumns(out: Float32Array, cols = COLS) {
  const found = new Set<number>();
  out.forEach((v, i) => {
    if (v === 1) found.add(i % cols);
  });
  return [...found].sort((a, b) => a - b);
}

function playing() {
  const arcade = createBlocksArcade(() => 0.3);
  arcade.resize(COLS, ROWS);
  arcade.takeControl();
  arcade.step(10); // boot fade still under way, but the piece is on the board
  return arcade;
}

describe("falling blocks layout", () => {
  it("fills the idle band's width with wide blocks and stays above its fade", () => {
    const idle = blocksLayout(172, 28, false);
    expect(idle.blockW).toBe(idle.blockH * 2);
    expect(idle.width * idle.blockW).toBeGreaterThan(168);
    expect(idle.height * idle.blockH).toBeLessThanOrEqual(Math.floor(28 * 0.62));
  });

  it("plays a standard 10×20 well of wide blocks under the score bar", () => {
    const play = blocksLayout(172, 90, true);
    expect([play.width, play.height]).toEqual([10, 20]);
    expect([play.blockW, play.blockH]).toEqual([8, 4]);
    expect(play.top).toBeGreaterThanOrEqual(5);
    expect(play.top + play.height * play.blockH).toBeLessThanOrEqual(90);
    // The well plus the next-piece preview (4 blocks past a 2-block gap) stays on screen.
    expect(play.left + (play.width + 6) * play.blockW).toBeLessThanOrEqual(172);
    expect(play.left).toBeGreaterThanOrEqual(1);
  });

  it("narrows the blocks rather than overflow a narrow pane", () => {
    const narrow = blocksLayout(90, 90, true);
    expect(narrow.blockW).toBeLessThan(narrow.blockH * 2);
    expect(narrow.left + (narrow.width + 6) * narrow.blockW).toBeLessThanOrEqual(90);
  });
});

describe("falling blocks arcade", () => {
  it("plays itself while idle", () => {
    const arcade = createBlocksArcade(() => 0.3);
    arcade.resize(COLS, 28);
    arcade.step(1000);
    const before = Array.from(snapshot(arcade, COLS, 28));
    for (let i = 0; i < 40; i++) arcade.step(50);
    expect(Array.from(snapshot(arcade, COLS, 28))).not.toEqual(before);
    expect(arcade.controlled()).toBe(false);
  });

  it("moves the piece left and right", () => {
    const arcade = playing();
    arcade.step(1000);
    const start = activeColumns(snapshot(arcade));
    arcade.steer(-1, 0);
    const left = activeColumns(snapshot(arcade));
    const { blockW } = blocksLayout(COLS, ROWS, true);
    expect(left[0]).toBe(start[0]! - blockW);
    arcade.steer(1, 0);
    arcade.steer(1, 0);
    expect(activeColumns(snapshot(arcade))[0]).toBe(start[0]! + blockW);
  });

  it("scores a hard drop and brings on the next piece", () => {
    const arcade = playing();
    arcade.step(1000);
    arcade.press!();
    // Two points a row for the drop, and nothing has ended.
    expect(arcade.score()).toBeGreaterThan(0);
    expect(arcade.gameOver()).toBe(false);
  });

  it("ends when the well fills, and Enter starts over", () => {
    const arcade = playing();
    arcade.step(1000);
    for (let i = 0; i < 80 && !arcade.gameOver(); i++) {
      arcade.press!();
      arcade.step(300); // let any row flash finish
    }
    expect(arcade.gameOver()).toBe(true);
    arcade.press!();
    expect(arcade.gameOver()).toBe(false);
    expect(arcade.score()).toBe(0);
  });
});

type BlocksSave = {
  v: number;
  width: number;
  height: number;
  cells: number[];
  bag: PieceKind[];
  next: PieceKind;
  active: Piece | null;
  flash: { rows: number[]; cells: number[]; age: number } | null;
  fallTimer: number;
  score: number;
  lines: number;
};

const saveOf = (arcade: ReturnType<typeof createBlocksArcade>) => arcade.snapshot!() as BlocksSave | null;

/** Plays the falling piece where the idle player would put it: turned, slid across, dropped. */
function placeWell(arcade: ReturnType<typeof createBlocksArcade>) {
  const save = saveOf(arcade);
  if (!save?.active) return;
  const well = { width: save.width, height: save.height, cells: Uint8Array.from(save.cells) };
  const goal = bestPlacement(well, save.active.kind);
  if (goal) {
    for (let i = 0; i < goal.rotation; i++) arcade.steer(0, -1);
    const turned = saveOf(arcade)!.active!;
    const dx = Math.sign(goal.x - turned.x);
    for (let i = 0; i < Math.abs(goal.x - turned.x); i++) arcade.steer(dx, 0);
  }
  arcade.press!();
}

/** A well a few pieces in, caught while its first cleared row is still flashing. */
function flashingWell() {
  const arcade = playing();
  arcade.step(1000);
  for (let i = 0; i < 200 && !saveOf(arcade)?.flash; i++) {
    placeWell(arcade);
    if (!saveOf(arcade)?.flash) arcade.step(300);
  }
  return arcade;
}

function resumedFrom(state: unknown, random = () => 0.3) {
  const arcade = createBlocksArcade(random);
  arcade.resize(COLS, ROWS);
  arcade.takeControl();
  return { arcade, resumed: arcade.restore!(state) };
}

describe("falling blocks save and resume", () => {
  it("carries the same well on in a new board, mid row-flash", () => {
    const original = flashingWell();
    const saved = saveOf(original)!;
    expect(saved.flash).not.toBeNull();
    expect(saved.score).toBeGreaterThan(0);
    expect(saved.lines).toBeGreaterThan(0);
    const stored = JSON.parse(JSON.stringify(saved));
    expect(stored).toEqual(saved);

    const { arcade: resumed, resumed: ok } = resumedFrom(stored);
    expect(ok).toBe(true);
    expect(resumed.score()).toBe(original.score());
    expect(resumed.lives()).toBe(original.lives());
    expect(saveOf(resumed)).toEqual(saved);

    // The flash ends, the next piece enters, and both wells fall alike from there.
    for (let i = 0; i < 20; i++) {
      original.step(50);
      resumed.step(50);
    }
    expect(Array.from(snapshot(resumed))).toEqual(Array.from(snapshot(original)));
    for (let i = 0; i < 3; i++) {
      placeWell(original);
      placeWell(resumed);
      original.step(300);
      resumed.step(300);
    }
    expect(resumed.score()).toBe(original.score());
    expect(saveOf(resumed)).toEqual(saveOf(original));
    expect(Array.from(snapshot(resumed))).toEqual(Array.from(snapshot(original)));
  });

  it("keeps the falling piece where it was, and goes back to idle on release", () => {
    const original = playing();
    original.step(1000);
    original.press!();
    original.step(600);
    original.steer(-1, 0);
    original.steer(0, -1);
    const saved = saveOf(original)!;
    expect(saved.active).not.toBeNull();

    const { arcade: resumed, resumed: ok } = resumedFrom(saved);
    expect(ok).toBe(true);
    expect(saveOf(resumed)!.active).toEqual(saved.active);
    resumed.steer(1, 0);
    original.steer(1, 0);
    expect(saveOf(resumed)!.active).toEqual(saveOf(original)!.active);

    resumed.releaseControl();
    expect(resumed.controlled()).toBe(false);
    expect(resumed.score()).toBe(0);
    expect(resumed.snapshot!()).toBeNull();
    resumed.resize(COLS, 28);
    resumed.step(1000);
    const idle = Array.from(snapshot(resumed, COLS, 28));
    for (let i = 0; i < 40; i++) resumed.step(50);
    expect(Array.from(snapshot(resumed, COLS, 28))).not.toEqual(idle);
  });

  it("has nothing to save while idle or once the well is full", () => {
    const idle = createBlocksArcade(() => 0.3);
    expect(idle.snapshot!()).toBeNull();
    idle.resize(COLS, 28);
    idle.step(1000);
    expect(idle.snapshot!()).toBeNull();
    expect(idle.restore!(saveOf(playing()))).toBe(false);

    const arcade = playing();
    arcade.step(1000);
    for (let i = 0; i < 80 && !arcade.gameOver(); i++) {
      arcade.press!();
      arcade.step(300);
    }
    expect(arcade.gameOver()).toBe(true);
    expect(arcade.snapshot!()).toBeNull();
  });

  it("turns away garbage, another version and a well of another size, leaving the fresh game as it was", () => {
    const saved = saveOf(flashingWell())!;
    const playingSave = (() => {
      const arcade = playing();
      arcade.step(1000);
      arcade.press!();
      return saveOf(arcade)!;
    })();
    const { arcade } = resumedFrom(null);
    const fresh = saveOf(arcade);
    const full = Array(200).fill(1);

    for (const bad of [
      null,
      undefined,
      7,
      "well",
      [],
      {},
      { ...saved, v: 2 },
      { ...saved, width: 12, cells: Array(240).fill(0) },
      { ...saved, height: 22, cells: Array(220).fill(0) },
      { ...saved, cells: saved.cells.slice(1) },
      { ...saved, cells: saved.cells.map((c, i) => (i === 0 ? 8 : c)) },
      { ...saved, cells: saved.cells.map((c, i) => (i === 0 ? 0.5 : c)) },
      { ...saved, cells: "0".repeat(200) },
      { ...saved, bag: ["T", "T"] },
      { ...saved, bag: ["X"] },
      { ...saved, bag: ["I", "O", "T", "S", "Z", "J", "L"] },
      { ...saved, next: "Q" },
      { ...saved, flash: { ...saved.flash!, rows: [] } },
      { ...saved, flash: { ...saved.flash!, rows: [20] } },
      { ...saved, flash: { ...saved.flash!, rows: [0] } },
      { ...saved, flash: { ...saved.flash!, age: -1 } },
      { ...saved, flash: { ...saved.flash!, cells: [] } },
      { ...saved, flash: { rows: [19, 19], cells: full, age: 0 } },
      { ...saved, flash: null, active: null },
      { ...saved, active: { kind: "T", rotation: 0, x: 3, y: 0 } },
      { ...playingSave, active: { ...playingSave.active!, rotation: 4 } },
      { ...playingSave, active: { ...playingSave.active!, x: 9 } },
      { ...playingSave, active: { ...playingSave.active!, y: 1.5 } },
      { ...playingSave, active: { ...playingSave.active!, kind: "Q" } },
      { ...playingSave, cells: full },
      { ...playingSave, fallTimer: Number.NaN },
      { ...playingSave, fallTimer: 10_000 },
      { ...playingSave, score: -5 },
      { ...playingSave, score: "100" },
      { ...playingSave, lines: 2.5 },
    ]) {
      expect(arcade.restore!(bad)).toBe(false);
    }
    expect(saveOf(arcade)).toEqual(fresh);
    expect(arcade.score()).toBe(0);
    // The real saves still go back in.
    expect(arcade.restore!(playingSave)).toBe(true);
    expect(arcade.score()).toBe(playingSave.score);
  });

  it("resumes in a pane of another size: only the drawing scales", () => {
    const saved = saveOf(flashingWell())!;
    const narrow = createBlocksArcade(() => 0.3);
    narrow.resize(90, 60);
    narrow.takeControl();
    expect(narrow.restore!(saved)).toBe(true);
    expect(narrow.score()).toBe(saved.score);
  });
});
