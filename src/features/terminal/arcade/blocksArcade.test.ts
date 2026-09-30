import { describe, expect, it } from "vitest";
import { blocksLayout, createBlocksArcade } from "./blocksArcade";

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
