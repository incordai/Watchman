import { describe, expect, it } from "vitest";
import { chessLayout, createChessArcade, idleLayout, idleViewTop } from "./chessArcade";

const COLS = 172;
const ROWS = 90;

/** Brightness the board stamps, and a reader for any square's pixels. */
function frame(arcade: ReturnType<typeof createChessArcade>, _player: boolean) {
  const out = new Float32Array(COLS * ROWS);
  arcade.stamp(out, COLS, ROWS);
  const { square, left, top } = chessLayout(COLS, ROWS);
  /** The brightest pixel inside a square, e.g. "e4". */
  const peak = (name: string) => {
    const f = name.charCodeAt(0) - 97;
    const r = 8 - Number(name[1]);
    let max = 0;
    for (let y = 0; y < square; y++) {
      for (let x = 0; x < square; x++) {
        max = Math.max(max, out[(top + r * square + y) * COLS + left + f * square + x] ?? 0);
      }
    }
    return max;
  };
  /** The grid cell at the centre of a square, for clicking it. */
  const cell = (name: string) => {
    const f = name.charCodeAt(0) - 97;
    const r = 8 - Number(name[1]);
    return [left + f * square + Math.floor(square / 2), top + r * square + Math.floor(square / 2)] as const;
  };
  return { peak, cell };
}

function playing() {
  const arcade = createChessArcade(() => 0);
  arcade.resize(COLS, ROWS);
  arcade.takeControl();
  arcade.step(1000); // past the boot fade
  return arcade;
}

describe("chess board layout", () => {
  it("spans the idle band with one board and shows a slice of it", () => {
    const { square, left, lowest } = idleLayout(172, 28);
    // As wide as the band: eight squares fill it to within a square.
    expect(square).toBe(21);
    expect(172 - square * 8).toBeLessThan(8);
    expect(left).toBe(Math.floor((172 - 168) / 2));
    // Taller than the band, so only part of it is ever in view.
    expect(lowest).toBe(28 - 168);
    // White's back rank starts in view; the view never runs past either edge.
    expect(idleViewTop(172, 28, 7)).toBe(lowest);
    expect(idleViewTop(172, 28, 0)).toBe(0);
    const mid = idleViewTop(172, 28, 3);
    expect(mid).toBeLessThan(0);
    expect(mid).toBeGreaterThan(lowest);
    // A square never outgrows the band, so a whole rank always fits.
    expect(idleLayout(400, 28).square).toBe(26);
  });

  it("shows the whole board when you take control", () => {
    const big = chessLayout(172, 90);
    expect(big.square).toBe(10);
    // Below the score bar, centred across.
    expect(big.top).toBeGreaterThanOrEqual(5);
    expect(big.left).toBe(Math.floor((172 - 80) / 2));
  });
});

describe("chess arcade", () => {
  it("plays itself while idle, and the view follows the moves", () => {
    const arcade = createChessArcade(() => 0.5);
    arcade.resize(COLS, 28);
    arcade.step(1000); // past the boot fade
    const snap = () => {
      const out = new Float32Array(COLS * 28);
      arcade.stamp(out, COLS, 28);
      return Array.from(out);
    };
    const before = snap();
    // White's side is in view at the start: its back rank is lit, piece-bright.
    expect(Math.max(...before)).toBe(1);
    for (let i = 0; i < 6; i++) arcade.step(1000);
    expect(snap()).not.toEqual(before);
    expect(arcade.controlled()).toBe(false);
  });

  it("moves a piece by clicking it and then its square", () => {
    const arcade = playing();
    const start = frame(arcade, true);
    expect(start.peak("e2")).toBe(1);
    expect(start.peak("e4")).toBeLessThan(0.5);

    arcade.pointAt!(...start.cell("e2"));
    arcade.pointAt!(...start.cell("e4"));
    const moved = frame(arcade, true);
    expect(moved.peak("e4")).toBe(1);
    // The pawn left e2; the square still shows the last-move highlight, not a piece.
    expect(moved.peak("e2")).toBeLessThan(0.5);
  });

  it("drives the cursor with the arrow keys and Enter", () => {
    const arcade = playing();
    // Cursor starts on e2: pick it up, go up two squares, drop it.
    arcade.press!();
    arcade.steer(0, -1);
    arcade.steer(0, -1);
    arcade.press!();
    expect(frame(arcade, true).peak("e4")).toBe(1);
  });

  it("refuses an illegal move and a click off the board", () => {
    const arcade = playing();
    const f = frame(arcade, true);
    arcade.pointAt!(...f.cell("e2"));
    arcade.pointAt!(...f.cell("e5")); // three squares: not a pawn move
    arcade.pointAt!(0, 0); // off the board
    const after = frame(arcade, true);
    expect(after.peak("e2")).toBe(1);
    // The cursor outline sits on e5 (the clicked square), but no piece went there.
    expect(after.peak("e5")).toBeLessThan(1);
  });

  it("answers as Black after a short pause, and counts what you capture", () => {
    const arcade = playing();
    const f = frame(arcade, true);
    arcade.pointAt!(...f.cell("e2"));
    arcade.pointAt!(...f.cell("e4"));
    arcade.step(100);
    // Too soon: Black has not moved, so every black pawn is still home.
    const early = frame(arcade, true);
    expect(["a7", "b7", "c7", "d7", "e7", "f7", "g7", "h7"].every((s) => early.peak(s) === 0.5)).toBe(true);
    arcade.step(1000);
    const later = frame(arcade, true);
    const blackMoved =
      ["a7", "b7", "c7", "d7", "e7", "f7", "g7", "h7"].some((s) => later.peak(s) !== 0.5) ||
      ["b8", "g8"].some((s) => later.peak(s) !== 0.5);
    expect(blackMoved).toBe(true);
    expect(arcade.score()).toBe(0);
    expect(arcade.gameOver()).toBe(false);
  });

  it("goes back to the idle game on release", () => {
    const arcade = playing();
    arcade.releaseControl();
    expect(arcade.controlled()).toBe(false);
    expect(arcade.score()).toBe(0);
  });
});
