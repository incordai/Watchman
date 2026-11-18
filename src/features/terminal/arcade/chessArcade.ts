// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  bestMove,
  file,
  inCheck,
  kingSquare,
  legalMoves,
  makeMove,
  other,
  outcome,
  PIECE_VALUE,
  rank,
  startPosition,
  type Castling,
  type Move,
  type Outcome,
  type Piece,
  type PieceType,
  type Position,
} from "./chessRules";
import type { ArcadeMode, ArcadeSprite, GridArcade, LogoPickup, SpeechBubble } from "./gridArcade";

const BOOT_FADE_MS = 420;

/** Idle: the board plays itself, one move this often. */
const IDLE_MOVE_MS = 900;
/** Idle: how long a finished game stays up before the next one starts. */
const IDLE_REST_MS = 3200;
/** Idle: a game that has not ended by now starts over. */
const IDLE_MAX_PLIES = 160;
/** Idle: how quickly the view slides to the rank of the last move. */
const PAN_MS = 450;
/** Playing: the pause before the opponent answers, so your move is seen first. */
const REPLY_MS = 420;

/** How hard the opponent thinks: search depth, and centipawns of randomness between near-equal moves. */
const OPPONENT: Record<ArcadeMode, { depth: number; jitter: number }> = {
  low: { depth: 1, jitter: 80 },
  mid: { depth: 2, jitter: 20 },
  hard: { depth: 3, jitter: 0 },
};
const IDLE_OPPONENT = { depth: 1, jitter: 40 };

/** Rows the score/mode bar covers at the top while playing. */
const HUD_ROWS = 5;
/** Smallest and largest square while playing, in grid cells. */
const MIN_SQUARE = 3;
const MAX_SQUARE = 11;

const SPEECH_FADE_MS = 260;
const SPEECH_HOLD_MS = 2200;

/* Brightness of each thing stamped into the grid (0-1). */
const LIGHT_SQUARE = 0.16;
const DARK_SQUARE = 0.07;
const LAST_MOVE = 0.24;
const SELECTED = 0.34;
const CHECKED_KING = 0.42;
const TARGET = 0.62;
const CURSOR = 0.85;
const WHITE_PIECE = 1;
const BLACK_PIECE = 0.5;

/**
 * Colour slots (`ARCADE_TINTS` in `gridArcade.ts`): squares keep the text
 * colour so pieces stay readable; marks wear the accent, each side its own colour.
 */
export const CHESS_TINTS = { mark: 1, check: 2, white: 4, black: 6 } as const;

/** 5×5 pixel pieces, scaled up in whole cells on big squares. */
const GLYPHS: Record<PieceType, string[]> = {
  p: [".....", ".....", "..#..", ".###.", ".###."],
  n: [".##..", "####.", "..##.", ".###.", "#####"],
  b: ["..#..", ".#.#.", ".###.", "..#..", ".###."],
  r: ["#.#.#", "#####", ".###.", ".###.", "#####"],
  q: ["#.#.#", ".###.", "..#..", ".###.", "#####"],
  k: ["..#..", ".###.", "..#..", ".###.", "#####"],
};

/** 3×3 pieces for squares too small for the full ones. */
const MINI_GLYPHS: Record<PieceType, string[]> = {
  p: ["...", ".#.", "###"],
  n: ["##.", ".##", "###"],
  b: [".#.", ".#.", "###"],
  r: ["#.#", "###", "###"],
  q: ["#.#", ".#.", "###"],
  k: [".#.", "###", "###"],
};

type Speech = { text: string; age: number };

/** The board you play on: all of it, under the score bar. */
export function chessLayout(cols: number, rows: number) {
  const availRows = Math.max(0, rows - HUD_ROWS - 1);
  const square = Math.max(
    MIN_SQUARE,
    Math.min(MAX_SQUARE, Math.floor(availRows / 8), Math.floor((cols - 2) / 8)),
  );
  const span = square * 8;
  return {
    square,
    left: Math.max(0, Math.floor((cols - span) / 2)),
    top: HUD_ROWS + Math.max(0, Math.floor((availRows - span) / 2)),
  };
}

/**
 * The idle band: one board as wide as the band, like the maze games fill it.
 * The band is far shorter than the board, so it shows a slice of it — a rank
 * or two — and `viewTop` is where that slice starts. Squares never grow past
 * the band's height, so at least one whole rank is always in view.
 */
export function idleLayout(cols: number, rows: number) {
  const square = Math.max(MIN_SQUARE, Math.min(Math.floor(cols / 8), rows - 2));
  const span = square * 8;
  return {
    square,
    left: Math.max(0, Math.floor((cols - span) / 2)),
    /** The view's top edge for a board taller than the band: from 0 (rank 8) to `lowest` (rank 1). */
    lowest: Math.min(0, rows - span),
  };
}

/** Where the board's top edge sits to bring `focusRank` (0 = rank 8) to the middle of the band. */
export function idleViewTop(cols: number, rows: number, focusRank: number) {
  const { square, lowest } = idleLayout(cols, rows);
  const centred = rows / 2 - (focusRank + 0.5) * square;
  return Math.max(lowest, Math.min(0, centred));
}

function resultText(result: Outcome, player: boolean): string {
  switch (result.kind) {
    case "checkmate":
      if (!player) return "CHECKMATE";
      return result.winner === "w" ? "CHECKMATE — YOU WIN" : "CHECKMATE — YOU LOSE";
    case "stalemate":
      return "STALEMATE";
    case "draw":
      return result.reason === "fifty-move" ? "DRAW — FIFTY MOVES" : "DRAW";
    default:
      return result.check ? "CHECK!" : "";
  }
}

/** Idle starts looking at White's back rank. */
const HOME_RANK = 7;

/** Bump when `snapshot`'s shape changes; `restore` then turns older saves away. */
const SAVE_VERSION = 1;
/** More than all of Black's material even after every pawn promotes, so a tampered save cannot carry more. */
const SAVE_MAX_SCORE = 200;
/** Far past any real game's length. */
const SAVE_MAX_PLIES = 100_000;

/** A saved board is 64 of these, rank 8 first: a piece's letter (White in capitals), or "." for empty. */
const PIECE_LETTERS = "pnbrqk";
const EMPTY_SQUARE = ".";

const isInt = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const pieceLetter = (piece: Piece | null) =>
  !piece ? EMPTY_SQUARE : piece.color === "w" ? piece.type.toUpperCase() : piece.type;

/** A saved board read back, or null when it is not 64 known squares. */
function savedBoard(value: unknown): (Piece | null)[] | null {
  if (typeof value !== "string" || value.length !== 64) return null;
  const board: (Piece | null)[] = [];
  for (const ch of value) {
    if (ch === EMPTY_SQUARE) {
      board.push(null);
      continue;
    }
    const lower = ch.toLowerCase();
    const type = [...PIECE_LETTERS].find((letter) => letter === lower) as PieceType | undefined;
    if (!type) return null;
    board.push({ type, color: ch === lower ? "b" : "w" });
  }
  return board;
}

/** Castling is only possible while that king and rook still stand at home. */
function castlingFits(board: (Piece | null)[], castling: Castling): boolean {
  const at = (sq: number, type: PieceType, color: "w" | "b") =>
    board[sq]?.type === type && board[sq]?.color === color;
  return (
    (!castling.wk || (at(60, "k", "w") && at(63, "r", "w"))) &&
    (!castling.wq || (at(60, "k", "w") && at(56, "r", "w"))) &&
    (!castling.bk || (at(4, "k", "b") && at(7, "r", "b"))) &&
    (!castling.bq || (at(4, "k", "b") && at(0, "r", "b")))
  );
}

/** A saved last move: two squares and only the flags a move can carry. */
function savedMove(value: unknown): Move | null {
  if (!isRecord(value)) return null;
  const { from, to, promotion, captured, enPassant, castle } = value;
  if (!isInt(from, 0, 63) || !isInt(to, 0, 63) || from === to) return null;
  const move: Move = { from, to };
  if (promotion !== undefined) {
    if (promotion !== "q" && promotion !== "r" && promotion !== "b" && promotion !== "n") return null;
    move.promotion = promotion;
  }
  if (captured !== undefined) {
    if (captured !== "p" && captured !== "n" && captured !== "b" && captured !== "r" && captured !== "q") return null;
    move.captured = captured;
  }
  if (enPassant !== undefined) {
    if (enPassant !== true) return null;
    move.enPassant = true;
  }
  if (castle !== undefined) {
    if (castle !== "k" && castle !== "q") return null;
    move.castle = castle;
  }
  return move;
}

/**
 * A saved position, or null unless it is one a game could reach and still be
 * playing: a king a side, no pawn on the end ranks, castling and en passant
 * that fit the board, the side that just moved not left in check.
 */
function savedPosition(saved: Record<string, unknown>): { pos: Position; moves: Move[] } | null {
  const board = savedBoard(saved.board);
  if (!board) return null;
  if (board.filter((p) => p?.type === "k" && p.color === "w").length !== 1) return null;
  if (board.filter((p) => p?.type === "k" && p.color === "b").length !== 1) return null;
  if (board.some((p, sq) => p?.type === "p" && (rank(sq) === 0 || rank(sq) === 7))) return null;

  const turn = saved.turn;
  if (turn !== "w" && turn !== "b") return null;
  if (!isRecord(saved.castling)) return null;
  const { wk, wq, bk, bq } = saved.castling;
  if (typeof wk !== "boolean" || typeof wq !== "boolean" || typeof bk !== "boolean" || typeof bq !== "boolean") return null;
  const castling = { wk, wq, bk, bq };
  if (!castlingFits(board, castling)) return null;

  // En passant: the square a pawn just skipped, empty, with that pawn beyond it.
  const ep = saved.ep;
  if (ep !== -1) {
    if (!isInt(ep, 0, 63) || board[ep]) return null;
    const pawn = turn === "w" ? board[ep + 8] : board[ep - 8];
    const skippedRank = turn === "w" ? 2 : 5;
    if (rank(ep) !== skippedRank || pawn?.type !== "p" || pawn.color !== other(turn)) return null;
  }
  // Past a hundred half-moves the game is a draw, so a playing save stays under it.
  if (!isInt(saved.halfmove, 0, 99)) return null;

  const pos: Position = { board, turn, castling, ep, halfmove: saved.halfmove };
  if (inCheck(pos, other(turn))) return null;
  const moves = legalMoves(pos);
  if (outcome(pos, moves).kind !== "playing") return null;
  return { pos, moves };
}

export function createChessArcade(random: () => number = Math.random): GridArcade {
  let cols = 0;
  let rows = 0;
  let player = false;
  let mode: ArcadeMode = "mid";

  let pos: Position = startPosition();
  let moves: Move[] = legalMoves(pos);
  let result: Outcome = outcome(pos, moves);
  let lastMove: Move | null = null;
  let plies = 0;

  /** Playing: the square under the cursor and the piece picked up, or -1. */
  let cursor = 52; // e2
  let selected = -1;

  /** Idle: the view's top edge now, easing toward the rank of the last move. */
  let viewTop = 0;

  let timer = 0;
  let booted = 0;
  let score = 0;
  let speech: Speech | null = null;

  /** Where the board is drawn this frame. */
  const layout = () => {
    if (player) return chessLayout(cols, rows);
    const { square, left } = idleLayout(cols, rows);
    return { square, left, top: Math.round(viewTop) };
  };

  const focusRank = () => (lastMove ? rank(lastMove.to) : HOME_RANK);

  const say = (text: string) => {
    if (text) speech = { text, age: 0 };
  };

  const reset = () => {
    pos = startPosition();
    moves = legalMoves(pos);
    result = outcome(pos, moves);
    lastMove = null;
    plies = 0;
    selected = -1;
    cursor = 52;
    timer = 0;
    score = 0;
    speech = null;
    viewTop = idleViewTop(cols, rows, HOME_RANK);
  };

  const boot = () => {
    booted = 0;
    reset();
  };

  const play = (move: Move) => {
    // Material you take is the score; what the opponent takes is not taken off.
    if (player && pos.turn === "w" && move.captured) score += PIECE_VALUE[move.captured] / 100;
    pos = makeMove(pos, move);
    moves = legalMoves(pos);
    result = outcome(pos, moves);
    lastMove = move;
    plies += 1;
    timer = 0;
    const text = resultText(result, player);
    if (result.kind !== "playing" || player) say(text);
  };

  const think = (level: { depth: number; jitter: number }) => {
    const move = bestMove(pos, level.depth, level.jitter, random);
    if (move) play(move);
  };

  /** Pick up the piece under the cursor, or drop the held one there. */
  const act = () => {
    if (!player) return;
    if (result.kind !== "playing") {
      reset();
      return;
    }
    if (pos.turn !== "w") return;
    const piece = pos.board[cursor];
    if (selected >= 0) {
      const choice = moves.find((m) => m.from === selected && m.to === cursor && (!m.promotion || m.promotion === "q"));
      if (choice) {
        selected = -1;
        play(choice);
        return;
      }
    }
    if (piece?.color === "w" && moves.some((m) => m.from === cursor)) {
      selected = selected === cursor ? -1 : cursor;
    } else {
      selected = -1;
    }
  };

  const bootAlpha = () => Math.min(1, booted / BOOT_FADE_MS);

  const light = (
    out: Float32Array,
    stampCols: number,
    stampRows: number,
    x: number,
    y: number,
    value: number,
    tints?: Uint8Array,
    tint = 0,
  ) => {
    if (x < 0 || y < 0 || x >= stampCols || y >= stampRows) return;
    const index = y * stampCols + x;
    if ((out[index] ?? 0) < value) {
      out[index] = value;
      if (tints) tints[index] = tint;
    }
  };

  return {
    resize(nextCols: number, nextRows: number) {
      if (nextCols === cols && nextRows === rows) return;
      const keepGame = player && cols > 0;
      cols = nextCols;
      rows = nextRows;
      if (!keepGame) boot();
    },

    takeControl() {
      if (player) return;
      player = true;
      boot();
    },

    releaseControl() {
      if (!player) return;
      player = false;
      boot();
    },

    /** Arrow keys move the cursor one square; White plays up the board. */
    steer(x: number, y: number) {
      if (!player) return;
      const f = Math.max(0, Math.min(7, file(cursor) + x));
      const r = Math.max(0, Math.min(7, rank(cursor) + y));
      cursor = r * 8 + f;
    },

    press() {
      act();
    },

    pointAt(col: number, row: number) {
      if (!player) return;
      const { square, left, top } = chessLayout(cols, rows);
      const f = Math.floor((col - left) / square);
      const r = Math.floor((row - top) / square);
      if (f < 0 || f > 7 || r < 0 || r > 7) return;
      cursor = r * 8 + f;
      act();
    },

    setMode(next: ArcadeMode) {
      mode = next;
    },

    mode() {
      return mode;
    },

    controlled() {
      return player;
    },

    score() {
      return score;
    },

    lives() {
      return 0;
    },

    gameOver() {
      return player && result.kind !== "playing";
    },

    step(dt: number) {
      if (!cols || !rows) return;
      booted += dt;
      if (speech) {
        speech.age += dt;
        if (speech.age >= SPEECH_HOLD_MS + SPEECH_FADE_MS) speech = null;
      }
      timer += dt;

      if (!player) {
        const target = idleViewTop(cols, rows, focusRank());
        viewTop += (target - viewTop) * Math.min(1, dt / PAN_MS);
        if (result.kind !== "playing" || plies >= IDLE_MAX_PLIES) {
          if (timer >= IDLE_REST_MS) reset();
          return;
        }
        if (timer >= IDLE_MOVE_MS) think(IDLE_OPPONENT);
        return;
      }

      if (result.kind === "playing" && pos.turn === "b" && timer >= REPLY_MS) think(OPPONENT[mode]);
    },

    speechBubble(): SpeechBubble | null {
      if (!speech) return null;
      const { square, left, top } = layout();
      const fadeIn = Math.min(1, speech.age / SPEECH_FADE_MS);
      const fadeOut = Math.max(0, 1 - (speech.age - SPEECH_HOLD_MS) / SPEECH_FADE_MS);
      // Playing: over the middle of the board. Idle: over the rank in view.
      const y = player ? top + square * 3 : Math.max(1, top + focusRank() * square);
      return {
        text: speech.text,
        x: left + square * 4,
        y,
        alpha: Math.min(fadeIn, fadeOut) * bootAlpha(),
      };
    },

    logoPickup(): LogoPickup | null {
      return null;
    },

    sprites(): ArcadeSprite[] {
      return [];
    },

    fade() {
      return bootAlpha();
    },

    stamp(out: Float32Array, stampCols: number, stampRows: number, tints?: Uint8Array) {
      const { square, left, top } = layout();
      const checked = result.kind !== "stalemate" && inCheck(pos) ? kingSquare(pos, pos.turn) : -1;
      const targets = new Set(player && selected >= 0 ? moves.filter((m) => m.from === selected).map((m) => m.to) : []);

      for (let sq = 0; sq < 64; sq++) {
        const x0 = left + file(sq) * square;
        const y0 = top + rank(sq) * square;
        // Squares wholly outside the band are skipped: idle shows only a slice.
        if (y0 >= stampRows || y0 + square <= 0) continue;
        let base = (file(sq) + rank(sq)) % 2 === 0 ? LIGHT_SQUARE : DARK_SQUARE;
        let baseTint = 0;
        if (lastMove && (sq === lastMove.from || sq === lastMove.to)) [base, baseTint] = [LAST_MOVE, CHESS_TINTS.mark];
        if (player && sq === selected) [base, baseTint] = [SELECTED, CHESS_TINTS.mark];
        if (sq === checked) [base, baseTint] = [CHECKED_KING, CHESS_TINTS.check];
        for (let dy = 0; dy < square; dy++) {
          for (let dx = 0; dx < square; dx++) light(out, stampCols, stampRows, x0 + dx, y0 + dy, base, tints, baseTint);
        }

        const piece = pos.board[sq];
        if (piece) {
          const mini = square < 6;
          const glyph = (mini ? MINI_GLYPHS : GLYPHS)[piece.type];
          const size = mini ? 3 : 5;
          const scale = mini ? 1 : Math.max(1, Math.floor((square - 1) / 5));
          const offset = Math.floor((square - size * scale) / 2);
          const value = piece.color === "w" ? WHITE_PIECE : BLACK_PIECE;
          const pieceTint = piece.color === "w" ? CHESS_TINTS.white : CHESS_TINTS.black;
          for (let gy = 0; gy < size; gy++) {
            for (let gx = 0; gx < size; gx++) {
              if (glyph[gy]?.[gx] !== "#") continue;
              for (let sy = 0; sy < scale; sy++) {
                for (let sx = 0; sx < scale; sx++) {
                  light(out, stampCols, stampRows, x0 + offset + gx * scale + sx, y0 + offset + gy * scale + sy, value, tints, pieceTint);
                }
              }
            }
          }
        }

        if (targets.has(sq)) {
          if (piece) {
            // A capture: mark the corners so the piece stays readable.
            for (const [cx, cy] of [[0, 0], [square - 1, 0], [0, square - 1], [square - 1, square - 1]] as const) {
              light(out, stampCols, stampRows, x0 + cx, y0 + cy, TARGET, tints, CHESS_TINTS.mark);
            }
          } else {
            const mid = Math.floor(square / 2);
            light(out, stampCols, stampRows, x0 + mid, y0 + mid, TARGET, tints, CHESS_TINTS.mark);
            if (square >= 8) {
              light(out, stampCols, stampRows, x0 + mid - 1, y0 + mid, TARGET, tints, CHESS_TINTS.mark);
              light(out, stampCols, stampRows, x0 + mid, y0 + mid - 1, TARGET, tints, CHESS_TINTS.mark);
              light(out, stampCols, stampRows, x0 + mid - 1, y0 + mid - 1, TARGET, tints, CHESS_TINTS.mark);
            }
          }
        }

        if (player && sq === cursor) {
          for (let i = 0; i < square; i++) {
            light(out, stampCols, stampRows, x0 + i, y0, CURSOR, tints, CHESS_TINTS.mark);
            light(out, stampCols, stampRows, x0 + i, y0 + square - 1, CURSOR, tints, CHESS_TINTS.mark);
            light(out, stampCols, stampRows, x0, y0 + i, CURSOR, tints, CHESS_TINTS.mark);
            light(out, stampCols, stampRows, x0 + square - 1, y0 + i, CURSOR, tints, CHESS_TINTS.mark);
          }
        }
      }

      const alpha = bootAlpha();
      if (alpha >= 0.999) return;
      for (let i = 0; i < out.length; i++) out[i] *= alpha;
    },

    /**
     * The player's game for `arcadeSaves.ts` to keep (taken every few seconds
     * by `ui/TerminalGridBackground.tsx`): the position (board, side to play,
     * castling, en passant, the fifty-move count), the last move, the cursor and
     * a piece held, the clock on Black's reply, and the material taken. These
     * rules have no repetition draw, so earlier moves are not needed. Null
     * while idle or once the game has ended.
     */
    snapshot() {
      if (!player || result.kind !== "playing") return null;
      return {
        v: SAVE_VERSION,
        board: pos.board.map(pieceLetter).join(""),
        turn: pos.turn,
        castling: { ...pos.castling },
        ep: pos.ep,
        halfmove: pos.halfmove,
        lastMove: lastMove ? { ...lastMove } : null,
        plies,
        cursor,
        selected,
        timer,
        score,
      };
    },

    /**
     * Puts a `snapshot` back once `takeControl` has set up a fresh board
     * (`arcadeSaves.ts`, `resumeArcadeGame`). The save is untrusted: the
     * position must be one a game could reach and still be playing, the rest
     * must agree with it, and nothing changes unless all of it holds. The
     * board scales to any pane, so there is no size to outgrow.
     */
    restore(state: unknown) {
      if (!player || !isRecord(state) || state.v !== SAVE_VERSION) return false;
      const position = savedPosition(state);
      if (!position) return false;
      const { pos: nextPos, moves: nextMoves } = position;

      // The last move ended on a piece of the side that made it, and left its square empty.
      let nextLast: Move | null = null;
      if (state.lastMove !== null) {
        nextLast = savedMove(state.lastMove);
        if (!nextLast || nextPos.board[nextLast.from]) return false;
        if (nextPos.board[nextLast.to]?.color !== other(nextPos.turn)) return false;
      }
      if (!isInt(state.plies, 0, SAVE_MAX_PLIES) || (state.plies === 0) !== (nextLast === null)) return false;

      // A piece is only held on White's turn, and only one that can move.
      if (!isInt(state.cursor, 0, 63) || !isInt(state.selected, -1, 63)) return false;
      const held = state.selected;
      if (held >= 0) {
        if (nextPos.turn !== "w" || nextPos.board[held]?.color !== "w") return false;
        if (!nextMoves.some((m) => m.from === held)) return false;
      }

      const savedTimer = state.timer;
      const savedScore = state.score;
      if (typeof savedTimer !== "number" || !Number.isFinite(savedTimer) || savedTimer < 0) return false;
      if (typeof savedScore !== "number" || !Number.isFinite(savedScore)) return false;
      if (savedScore < 0 || savedScore > SAVE_MAX_SCORE) return false;

      pos = nextPos;
      moves = nextMoves;
      result = outcome(nextPos, nextMoves);
      lastMove = nextLast;
      plies = state.plies;
      cursor = state.cursor;
      selected = held;
      timer = savedTimer;
      score = savedScore;
      speech = null;
      return true;
    },
  };
}
