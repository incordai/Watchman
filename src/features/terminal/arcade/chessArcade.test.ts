// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { chessLayout, createChessArcade, idleLayout, idleViewTop } from "./chessArcade";
import { legalMoves, PIECE_VALUE, type Move, type Piece, type PieceType, type Position } from "./chessRules";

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

type ChessSave = {
  v: number;
  board: string;
  turn: "w" | "b";
  castling: { wk: boolean; wq: boolean; bk: boolean; bq: boolean };
  ep: number;
  halfmove: number;
  lastMove: Move | null;
  plies: number;
  cursor: number;
  selected: number;
  timer: number;
  score: number;
};

const saveOf = (arcade: ReturnType<typeof createChessArcade>) => arcade.snapshot!() as ChessSave | null;

const squareName = (sq: number) => `${String.fromCharCode(97 + (sq & 7))}${8 - (sq >> 3)}`;

/** The position a save holds, read back the way a player would see it. */
function positionOf(save: ChessSave): Position {
  const board = [...save.board].map((ch): Piece | null =>
    ch === "." ? null : { type: ch.toLowerCase() as PieceType, color: ch === ch.toLowerCase() ? "b" : "w" },
  );
  return { board, turn: save.turn, castling: save.castling, ep: save.ep, halfmove: save.halfmove };
}

/** Plays White's move by clicking its two squares. */
function click(arcade: ReturnType<typeof createChessArcade>, move: Move) {
  const f = frame(arcade, true);
  arcade.pointAt!(...f.cell(squareName(move.from)));
  arcade.pointAt!(...f.cell(squareName(move.to)));
}

/**
 * A game some moves in, with something taken, stopped just after White's move
 * while Black's reply is still pending. White takes the biggest piece it can,
 * or else plays its first legal move.
 */
function gameInProgress() {
  const arcade = playing();
  for (let turn = 0; turn < 30; turn++) {
    const save = saveOf(arcade)!;
    const moves = legalMoves(positionOf(save)).filter((m) => !m.promotion || m.promotion === "q");
    const capture = moves
      .filter((m) => m.captured)
      .sort((a, b) => PIECE_VALUE[b.captured!] - PIECE_VALUE[a.captured!])[0];
    click(arcade, capture ?? moves[0]!);
    arcade.step(100);
    if (arcade.score() > 0 && turn >= 3) break;
    arcade.step(1000);
    if (arcade.gameOver()) break;
  }
  return arcade;
}

function resumedFrom(state: unknown) {
  const arcade = createChessArcade(() => 0);
  arcade.resize(COLS, ROWS);
  arcade.takeControl();
  return { arcade, resumed: arcade.restore!(state) };
}

/** A position from rank 8 down, e.g. "......k." for a king on g8; blank squares are dots. */
const boardOf = (...ranks: string[]) => ranks.join("");

/** White to play and mate in one: Ra8, with Black's king boxed in by its own pawns. */
const MATE_IN_ONE: ChessSave = {
  v: 1,
  board: boardOf("......k.", ".....ppp", "........", "........", "........", "........", "........", "R.....K."),
  turn: "w",
  castling: { wk: false, wq: false, bk: false, bq: false },
  ep: -1,
  halfmove: 0,
  lastMove: null,
  plies: 0,
  cursor: 56,
  selected: -1,
  timer: 0,
  score: 0,
};

describe("chess save and resume", () => {
  it("carries the same game on in a new board, Black's reply and all", () => {
    const original = gameInProgress();
    expect(original.gameOver()).toBe(false);
    const saved = saveOf(original)!;
    expect(saved.score).toBeGreaterThan(0);
    expect(saved.turn).toBe("b");
    expect(saved.lastMove).not.toBeNull();
    const stored = JSON.parse(JSON.stringify(saved));
    expect(stored).toEqual(saved);

    const { arcade: resumed, resumed: ok } = resumedFrom(stored);
    expect(ok).toBe(true);
    expect(resumed.score()).toBe(original.score());
    expect(resumed.lives()).toBe(original.lives());
    expect(saveOf(resumed)).toEqual(saved);

    // Black answers on the same clock with the same move, and the boards stay alike.
    original.step(1000);
    resumed.step(1000);
    expect(saveOf(resumed)).toEqual(saveOf(original));
    expect(saveOf(resumed)!.turn).toBe("w");
    const out = (arcade: ReturnType<typeof createChessArcade>) => {
      const stamp = new Float32Array(COLS * ROWS);
      arcade.stamp(stamp, COLS, ROWS);
      return Array.from(stamp);
    };
    expect(out(resumed)).toEqual(out(original));
  });

  it("keeps a piece held, and goes back to the idle game on release", () => {
    const original = playing();
    original.press!(); // pick up the e2 pawn under the cursor
    const saved = saveOf(original)!;
    expect(saved.selected).toBe(52);

    const { arcade: resumed, resumed: ok } = resumedFrom(saved);
    expect(ok).toBe(true);
    resumed.steer(0, -1);
    resumed.steer(0, -1);
    resumed.press!();
    resumed.step(1000);
    // The held pawn went to e4; the cursor moved and nothing else needed picking up again.
    expect(frame(resumed, true).peak("e4")).toBe(1);

    resumed.releaseControl();
    expect(resumed.controlled()).toBe(false);
    expect(resumed.score()).toBe(0);
    expect(resumed.snapshot!()).toBeNull();
    resumed.resize(COLS, 28);
    resumed.step(1000);
    const idle = () => {
      const stamp = new Float32Array(COLS * 28);
      resumed.stamp(stamp, COLS, 28);
      return Array.from(stamp);
    };
    const before = idle();
    for (let i = 0; i < 6; i++) resumed.step(1000);
    expect(idle()).not.toEqual(before);
  });

  it("has nothing to save while idle or once the game has ended", () => {
    const idle = createChessArcade(() => 0);
    expect(idle.snapshot!()).toBeNull();
    idle.resize(COLS, 28);
    idle.step(1000);
    expect(idle.snapshot!()).toBeNull();
    expect(idle.restore!(MATE_IN_ONE)).toBe(false);

    const { arcade, resumed } = resumedFrom(MATE_IN_ONE);
    expect(resumed).toBe(true);
    expect(arcade.snapshot!()).not.toBeNull();
    arcade.step(1000);
    click(arcade, { from: 56, to: 0 });
    expect(arcade.gameOver()).toBe(true);
    expect(arcade.snapshot!()).toBeNull();
  });

  it("turns away garbage, another version and positions no game reaches, leaving the fresh game as it was", () => {
    const saved = saveOf(gameInProgress())!;
    const { arcade } = resumedFrom(null);
    const fresh = saveOf(arcade);
    const mated = {
      ...MATE_IN_ONE,
      board: boardOf("R.....k.", ".....ppp", "........", "........", "........", "........", "........", "......K."),
      turn: "b",
      lastMove: { from: 56, to: 0 },
      plies: 1,
    };

    for (const bad of [
      null,
      undefined,
      1,
      "chess",
      [],
      {},
      { ...saved, v: 2 },
      { ...saved, board: saved.board.slice(1) },
      { ...saved, board: `${saved.board}.` },
      { ...saved, board: saved.board.split("") },
      { ...saved, board: saved.board.replace(".", "x") },
      { ...saved, board: saved.board.replace("K", ".") },
      { ...saved, board: saved.board.replace("k", "K") },
      { ...MATE_IN_ONE, board: boardOf("......k.", ".....ppp", "........", "........", "........", "........", "........", "R.....KP") },
      { ...saved, turn: "x" },
      { ...saved, castling: null },
      { ...saved, castling: { ...saved.castling, wk: "yes" } },
      { ...MATE_IN_ONE, castling: { wk: true, wq: false, bk: false, bq: false } },
      { ...MATE_IN_ONE, ep: 20 },
      { ...MATE_IN_ONE, ep: 64 },
      { ...saved, halfmove: 100 },
      { ...saved, halfmove: -1 },
      // Black's king in check on White's turn: the side that just moved left its king open.
      { ...MATE_IN_ONE, board: boardOf("R.....k.", ".....ppp", "........", "........", "........", "........", "........", "......K.") },
      mated,
      { ...saved, lastMove: { from: 0, to: 0 } },
      { ...saved, lastMove: { ...saved.lastMove!, promotion: "k" } },
      { ...saved, lastMove: { ...saved.lastMove!, castle: "x" } },
      { ...saved, lastMove: { from: saved.lastMove!.to, to: saved.lastMove!.from } },
      { ...saved, lastMove: null },
      { ...saved, plies: 0 },
      { ...saved, plies: 1.5 },
      { ...saved, cursor: 64 },
      { ...saved, selected: 52 },
      { ...MATE_IN_ONE, selected: 6 },
      { ...MATE_IN_ONE, selected: 13 },
      { ...saved, timer: -1 },
      { ...saved, timer: Number.NaN },
      { ...saved, score: -1 },
      { ...saved, score: 500 },
      { ...saved, score: "3" },
    ]) {
      expect(arcade.restore!(bad)).toBe(false);
    }
    expect(saveOf(arcade)).toEqual(fresh);
    expect(arcade.score()).toBe(0);
    // The real save still goes back in.
    expect(arcade.restore!(saved)).toBe(true);
    expect(arcade.score()).toBe(saved.score);
  });
});
