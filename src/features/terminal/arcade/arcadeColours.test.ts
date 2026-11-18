// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arcadePalette, parseCssRgb, slotRgb, type Rgb } from "./arcadePalette";
import { createBlocksArcade } from "./blocksArcade";
import { emptyWell, lock, pieceTint } from "./blocksRules";
import { CHESS_TINTS, createChessArcade } from "./chessArcade";
import { ARCADE_TINTS, type GridArcade } from "./gridArcade";
import { PAC_TINTS, createPacmanArcade } from "./pacmanArcade";
import { createSnakeArcade, snakeSegmentTint } from "./snakeArcade";

const RED: Rgb = [239, 68, 68];
const BLUE: Rgb = [59, 130, 246];
const WHITE: Rgb = [255, 255, 255];
const THEME_ORANGE: Rgb = [247, 132, 52];

describe("the games' palette", () => {
  it("starts from the owner's accent and turns it round the wheel", () => {
    const palette = arcadePalette(RED, THEME_ORANGE);
    expect(palette).toHaveLength(ARCADE_TINTS);
    expect(palette[0]).toBe(RED.join(", "));
    expect(new Set(palette).size).toBe(ARCADE_TINTS);
  });

  it("follows a change of accent", () => {
    expect(arcadePalette(BLUE, THEME_ORANGE)).not.toEqual(arcadePalette(RED, THEME_ORANGE));
    expect(arcadePalette(BLUE, THEME_ORANGE)[0]).toBe(BLUE.join(", "));
  });

  it("uses the theme's accent when the owner's has no colour of its own", () => {
    const palette = arcadePalette(WHITE, THEME_ORANGE);
    expect(palette).toHaveLength(ARCADE_TINTS);
    expect(palette).not.toContain(WHITE.join(", "));
    expect(palette).toEqual(arcadePalette(null, THEME_ORANGE));
  });

  it("keeps the text colour when no accent could be read", () => {
    const palette = arcadePalette(null, null);
    expect(palette).toEqual([]);
    expect(slotRgb(3, palette, "235, 238, 241")).toBe("235, 238, 241");
    expect(slotRgb(0, arcadePalette(RED, null), "235, 238, 241")).toBe("235, 238, 241");
  });

  it("reads the colours the browser computes, and nothing it cannot", () => {
    expect(parseCssRgb("rgb(239, 68, 68)")).toEqual(RED);
    expect(parseCssRgb("rgba(59, 130, 246, 0.5)")).toEqual(BLUE);
    expect(parseCssRgb("color(srgb 0.9 0.2 0.2)")).toBeNull();
  });
});

/** Steps past the boot fade and stamps, returning brightness and colour slots. */
function frame(arcade: GridArcade, cols: number, rows: number) {
  for (let t = 0; t < 600; t += 33) arcade.step(33);
  const out = new Float32Array(cols * rows);
  const tints = new Uint8Array(cols * rows);
  arcade.stamp(out, cols, rows, tints);
  return { out, tints };
}

describe("the games paint in colour", () => {
  beforeEach(() => {
    let state = 0x5eed;
    vi.spyOn(Math, "random").mockImplementation(() => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return state / 0x80000000;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("gives the snake an accent head, a many-coloured body and a coloured pellet", () => {
    const [cols, rows] = [172, 28];
    const arcade = createSnakeArcade();
    arcade.resize(cols, rows);
    const { out, tints } = frame(arcade, cols, rows);
    const lit = [...out.keys()].filter((i) => (out[i] ?? 0) > 0);
    expect(lit.length).toBeGreaterThan(3);
    // Nothing the snake lights is left in the text colour.
    expect(lit.every((i) => (tints[i] ?? 0) > 0)).toBe(true);
    const head = lit.find((i) => Math.abs((out[i] ?? 0) - 0.9) < 1e-6);
    expect(head).toBeDefined();
    expect(tints[head!]).toBe(1);
    expect(new Set(lit.map((i) => tints[i])).size).toBeGreaterThan(2);
    expect(new Set([1, 2, 3, 4, 5, 6].map(snakeSegmentTint)).size).toBeGreaterThan(2);
  });

  it("keeps each settled block in its piece's colour", () => {
    const well = emptyWell(4, 4);
    const withT = lock(well, { kind: "T", rotation: 0, x: 0, y: 2 }).well;
    const withL = lock(withT, { kind: "L", rotation: 0, x: 1, y: 0 }).well;
    expect(new Set(withL.cells)).toEqual(new Set([0, pieceTint("T"), pieceTint("L")]));
    expect(pieceTint("T")).not.toBe(pieceTint("L"));
  });

  it("paints the falling piece in colour and the well's walls in the text colour", () => {
    const [cols, rows] = [172, 90];
    const arcade = createBlocksArcade(() => 0.3);
    arcade.resize(cols, rows);
    arcade.takeControl();
    const { out, tints } = frame(arcade, cols, rows);
    const active = [...out.keys()].filter((i) => out[i] === 1);
    expect(active.length).toBeGreaterThan(0);
    const activeTints = new Set(active.map((i) => tints[i]));
    expect(activeTints.size).toBe(1);
    expect([...activeTints][0]).toBeGreaterThan(0);
    const walls = [...out.keys()].filter((i) => Math.abs((out[i] ?? 0) - 0.3) < 1e-6);
    expect(walls.length).toBeGreaterThan(0);
    expect(walls.every((i) => tints[i] === 0)).toBe(true);
  });

  it("paints the maze in the accent and pac-man and each ghost in a colour of their own", () => {
    const [cols, rows] = [172, 28];
    const arcade = createPacmanArcade();
    arcade.resize(cols, rows);
    const { out, tints } = frame(arcade, cols, rows);
    const walls = [...out.keys()].filter((i) => Math.abs((out[i] ?? 0) - 0.26) < 1e-6);
    expect(walls.length).toBeGreaterThan(0);
    expect(walls.every((i) => tints[i] === PAC_TINTS.wall)).toBe(true);
    const sprites = arcade.sprites();
    expect(sprites.find((s) => s.kind === "pacman")?.tint).toBe(PAC_TINTS.pacman);
    const ghosts = sprites.filter((s) => s.kind === "ghost" && !s.eyes);
    for (const ghost of ghosts) expect(ghost.tint).toBeGreaterThan(PAC_TINTS.energizer);
  });

  it("gives each side of the chess board its own colour", () => {
    const [cols, rows] = [172, 90];
    const arcade = createChessArcade();
    arcade.resize(cols, rows);
    arcade.takeControl();
    const { out, tints } = frame(arcade, cols, rows);
    const white = [...out.keys()].filter((i) => out[i] === 1);
    const black = [...out.keys()].filter((i) => Math.abs((out[i] ?? 0) - 0.5) < 1e-6);
    expect(white.length).toBeGreaterThan(0);
    expect(black.length).toBeGreaterThan(0);
    expect(white.every((i) => tints[i] === CHESS_TINTS.white)).toBe(true);
    expect(black.every((i) => tints[i] === CHESS_TINTS.black)).toBe(true);
  });
});
