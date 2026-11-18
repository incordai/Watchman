// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Chess rules and a small opponent for the empty-session chess board.
 *
 * Pure and synchronous: positions in, moves out. Squares are 0-63, rank 8
 * first (0 = a8, 7 = h8, 56 = a1, 63 = h1), so the board reads top to bottom
 * the way it is drawn, with White at the bottom.
 */

export type Color = "w" | "b";
export type PieceType = "p" | "n" | "b" | "r" | "q" | "k";
export type Piece = { type: PieceType; color: Color };

export type Castling = { wk: boolean; wq: boolean; bk: boolean; bq: boolean };

export type Position = {
  board: (Piece | null)[];
  turn: Color;
  castling: Castling;
  /** The square a pawn may capture onto en passant, or -1. */
  ep: number;
  /** Half-moves since the last capture or pawn move, for the fifty-move rule. */
  halfmove: number;
};

export type Move = {
  from: number;
  to: number;
  /** A pawn reaching the last rank becomes this. */
  promotion?: PieceType;
  captured?: PieceType;
  enPassant?: boolean;
  castle?: "k" | "q";
};

export type Outcome =
  | { kind: "playing"; check: boolean }
  | { kind: "checkmate"; winner: Color }
  | { kind: "stalemate" }
  | { kind: "draw"; reason: "fifty-move" | "material" };

export const file = (sq: number) => sq & 7;
export const rank = (sq: number) => sq >> 3;
const at = (f: number, r: number) => r * 8 + f;
const onBoard = (f: number, r: number) => f >= 0 && f < 8 && r >= 0 && r < 8;
export const other = (c: Color): Color => (c === "w" ? "b" : "w");

const KNIGHT = [
  [1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2],
] as const;
const KING = [
  [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1],
] as const;
const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const;

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** Reads a position from Forsyth-Edwards Notation. */
export function fromFen(fen: string): Position {
  const [placement = "", turn = "w", castle = "-", ep = "-", half = "0"] = fen.trim().split(/\s+/);
  const board: (Piece | null)[] = Array(64).fill(null);
  let sq = 0;
  for (const ch of placement) {
    if (ch === "/") continue;
    if (/\d/.test(ch)) {
      sq += Number(ch);
      continue;
    }
    const lower = ch.toLowerCase() as PieceType;
    board[sq++] = { type: lower, color: ch === lower ? "b" : "w" };
  }
  return {
    board,
    turn: turn === "b" ? "b" : "w",
    castling: {
      wk: castle.includes("K"),
      wq: castle.includes("Q"),
      bk: castle.includes("k"),
      bq: castle.includes("q"),
    },
    ep: ep === "-" ? -1 : at(ep.charCodeAt(0) - 97, 8 - Number(ep[1])),
    halfmove: Number(half) || 0,
  };
}

export const startPosition = () => fromFen(START_FEN);

/** Is `sq` attacked by any piece of colour `by`? */
export function attacked(pos: Position, sq: number, by: Color): boolean {
  const f = file(sq);
  const r = rank(sq);
  const b = pos.board;
  const is = (ff: number, rr: number, types: PieceType[]) => {
    if (!onBoard(ff, rr)) return false;
    const p = b[at(ff, rr)];
    return !!p && p.color === by && types.includes(p.type);
  };
  // A white pawn attacks upward (toward rank 8, lower indices).
  const pawnRank = by === "w" ? r + 1 : r - 1;
  if (is(f - 1, pawnRank, ["p"]) || is(f + 1, pawnRank, ["p"])) return true;
  for (const [df, dr] of KNIGHT) if (is(f + df, r + dr, ["n"])) return true;
  for (const [df, dr] of KING) if (is(f + df, r + dr, ["k"])) return true;
  const slide = (dirs: readonly (readonly [number, number])[], types: PieceType[]) => {
    for (const [df, dr] of dirs) {
      let ff = f + df;
      let rr = r + dr;
      while (onBoard(ff, rr)) {
        const p = b[at(ff, rr)];
        if (p) {
          if (p.color === by && types.includes(p.type)) return true;
          break;
        }
        ff += df;
        rr += dr;
      }
    }
    return false;
  };
  return slide(ROOK_DIRS, ["r", "q"]) || slide(BISHOP_DIRS, ["b", "q"]);
}

export function kingSquare(pos: Position, color: Color): number {
  return pos.board.findIndex((p) => p?.type === "k" && p.color === color);
}

export const inCheck = (pos: Position, color: Color = pos.turn) => {
  const king = kingSquare(pos, color);
  return king >= 0 && attacked(pos, king, other(color));
};

/** Every move the side to play could make, before checking its own king. */
function pseudoMoves(pos: Position): Move[] {
  const moves: Move[] = [];
  const { board, turn } = pos;
  const enemy = other(turn);
  const add = (from: number, to: number, extra: Partial<Move> = {}) => {
    const target = board[to];
    moves.push({ from, to, ...(target ? { captured: target.type } : {}), ...extra });
  };

  for (let sq = 0; sq < 64; sq++) {
    const piece = board[sq];
    if (!piece || piece.color !== turn) continue;
    const f = file(sq);
    const r = rank(sq);

    if (piece.type === "p") {
      const step = turn === "w" ? -1 : 1;
      const startRank = turn === "w" ? 6 : 1;
      const lastRank = turn === "w" ? 0 : 7;
      const push = (to: number, extra: Partial<Move> = {}) => {
        if (rank(to) === lastRank) {
          for (const promotion of ["q", "r", "b", "n"] as const) add(sq, to, { ...extra, promotion });
        } else {
          add(sq, to, extra);
        }
      };
      const one = at(f, r + step);
      if (onBoard(f, r + step) && !board[one]) {
        push(one);
        const two = at(f, r + 2 * step);
        if (r === startRank && !board[two]) add(sq, two);
      }
      for (const df of [-1, 1]) {
        if (!onBoard(f + df, r + step)) continue;
        const to = at(f + df, r + step);
        if (board[to]?.color === enemy) push(to);
        else if (to === pos.ep) add(sq, to, { enPassant: true, captured: "p" });
      }
      continue;
    }

    if (piece.type === "n" || piece.type === "k") {
      for (const [df, dr] of piece.type === "n" ? KNIGHT : KING) {
        if (!onBoard(f + df, r + dr)) continue;
        const to = at(f + df, r + dr);
        if (board[to]?.color !== turn) add(sq, to);
      }
      if (piece.type === "k") {
        const home = turn === "w" ? 60 : 4;
        const rights = turn === "w" ? [pos.castling.wk, pos.castling.wq] : [pos.castling.bk, pos.castling.bq];
        if (sq === home && !attacked(pos, home, enemy)) {
          if (rights[0] && !board[home + 1] && !board[home + 2] && board[home + 3]?.type === "r"
            && !attacked(pos, home + 1, enemy) && !attacked(pos, home + 2, enemy)) {
            add(sq, home + 2, { castle: "k" });
          }
          if (rights[1] && !board[home - 1] && !board[home - 2] && !board[home - 3] && board[home - 4]?.type === "r"
            && !attacked(pos, home - 1, enemy) && !attacked(pos, home - 2, enemy)) {
            add(sq, home - 2, { castle: "q" });
          }
        }
      }
      continue;
    }

    const dirs =
      piece.type === "r" ? ROOK_DIRS : piece.type === "b" ? BISHOP_DIRS : [...ROOK_DIRS, ...BISHOP_DIRS];
    for (const [df, dr] of dirs) {
      let ff = f + df;
      let rr = r + dr;
      while (onBoard(ff, rr)) {
        const to = at(ff, rr);
        const target = board[to];
        if (target?.color === turn) break;
        add(sq, to);
        if (target) break;
        ff += df;
        rr += dr;
      }
    }
  }
  return moves;
}

/** The position after `move`; the input is left untouched. */
export function makeMove(pos: Position, move: Move): Position {
  const board = pos.board.slice();
  const piece = board[move.from];
  if (!piece) return pos;
  const castling = { ...pos.castling };

  board[move.to] = move.promotion ? { type: move.promotion, color: piece.color } : piece;
  board[move.from] = null;
  if (move.enPassant) board[move.to + (piece.color === "w" ? 8 : -8)] = null;
  if (move.castle) {
    const rookFrom = move.castle === "k" ? move.from + 3 : move.from - 4;
    const rookTo = move.castle === "k" ? move.from + 1 : move.from - 1;
    board[rookTo] = board[rookFrom] ?? null;
    board[rookFrom] = null;
  }

  // Any move from or onto a corner or king square ends those castling rights.
  const touch = (sq: number) => {
    if (sq === 60) castling.wk = castling.wq = false;
    if (sq === 4) castling.bk = castling.bq = false;
    if (sq === 63) castling.wk = false;
    if (sq === 56) castling.wq = false;
    if (sq === 7) castling.bk = false;
    if (sq === 0) castling.bq = false;
  };
  touch(move.from);
  touch(move.to);

  const double = piece.type === "p" && Math.abs(move.to - move.from) === 16;
  return {
    board,
    turn: other(pos.turn),
    castling,
    ep: double ? (move.from + move.to) / 2 : -1,
    halfmove: piece.type === "p" || move.captured ? 0 : pos.halfmove + 1,
  };
}

/** Every legal move for the side to play. */
export function legalMoves(pos: Position): Move[] {
  return pseudoMoves(pos).filter((m) => !inCheck(makeMove(pos, m), pos.turn));
}

/** Neither side can mate: bare kings, or a king and one minor piece against a king. */
function insufficientMaterial(pos: Position): boolean {
  const rest = pos.board.filter((p): p is Piece => !!p && p.type !== "k");
  return rest.length === 0 || (rest.length === 1 && (rest[0]!.type === "n" || rest[0]!.type === "b"));
}

export function outcome(pos: Position, moves: Move[] = legalMoves(pos)): Outcome {
  const check = inCheck(pos);
  if (!moves.length) return check ? { kind: "checkmate", winner: other(pos.turn) } : { kind: "stalemate" };
  if (pos.halfmove >= 100) return { kind: "draw", reason: "fifty-move" };
  if (insufficientMaterial(pos)) return { kind: "draw", reason: "material" };
  return { kind: "playing", check };
}

/** Counts leaf positions to `depth` — the standard check that move generation is exactly right. */
export function perft(pos: Position, depth: number): number {
  if (depth === 0) return 1;
  const moves = legalMoves(pos);
  if (depth === 1) return moves.length;
  let total = 0;
  for (const move of moves) total += perft(makeMove(pos, move), depth - 1);
  return total;
}

/* ── The opponent ─────────────────────────────────────────────────────────── */

export const PIECE_VALUE: Record<PieceType, number> = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

/*
 * Where each piece likes to stand, from White's side (index 0 = a8). A light
 * touch: enough that the opponent develops and castles instead of shuffling.
 */
const PST: Record<PieceType, number[]> = {
  p: [
    0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5,
    0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0,
  ],
  n: [
    -50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15,
    20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50,
  ],
  b: [
    -20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10,
    5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10,
    -10, -10, -10, -10, -10, -20,
  ],
  r: [
    0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0,
    0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0,
  ],
  q: [
    -20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0,
    -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10,
    -10, -20,
  ],
  k: [
    -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40,
    -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20,
    -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20,
  ],
};

/** Material and placement, from the side to play's point of view. */
export function evaluate(pos: Position): number {
  let score = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = pos.board[sq];
    if (!p) continue;
    // Black reads the table mirrored top to bottom.
    const index = p.color === "w" ? sq : (7 - rank(sq)) * 8 + file(sq);
    const value = PIECE_VALUE[p.type] + (PST[p.type][index] ?? 0);
    score += p.color === "w" ? value : -value;
  }
  return pos.turn === "w" ? score : -score;
}

const MATE = 1_000_000;

/** Captures first, biggest victim by smallest attacker, so alpha-beta cuts early. */
function ordered(pos: Position, moves: Move[]): Move[] {
  const weight = (m: Move) =>
    (m.captured ? PIECE_VALUE[m.captured] * 10 - PIECE_VALUE[pos.board[m.from]?.type ?? "p"] : 0) +
    (m.promotion ? PIECE_VALUE[m.promotion] : 0);
  return moves.slice().sort((a, b) => weight(b) - weight(a));
}

function search(pos: Position, depth: number, alpha: number, beta: number, ply: number): number {
  // Leaves are scored as they stand: generating their moves only to spot a
  // mate one ply further would cost ~30x the search for a rare case.
  if (depth === 0) return evaluate(pos);
  const moves = legalMoves(pos);
  if (!moves.length) return inCheck(pos) ? -MATE + ply : 0;
  if (pos.halfmove >= 100) return 0;
  for (const move of ordered(pos, moves)) {
    const score = -search(makeMove(pos, move), depth - 1, -beta, -alpha, ply + 1);
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

/**
 * The opponent's choice at `depth` plies. `jitter` (centipawns) adds a little
 * randomness between near-equal moves so games do not repeat.
 */
export function bestMove(pos: Position, depth: number, jitter = 0, random: () => number = Math.random): Move | null {
  const moves = legalMoves(pos);
  if (!moves.length) return null;
  let best: Move | null = null;
  let bestScore = -Infinity;
  for (const move of ordered(pos, moves)) {
    const score =
      -search(makeMove(pos, move), Math.max(0, depth - 1), -MATE - 1, MATE + 1, 1) + (jitter ? random() * jitter : 0);
    if (score > bestScore) {
      bestScore = score;
      best = move;
    }
  }
  return best;
}
