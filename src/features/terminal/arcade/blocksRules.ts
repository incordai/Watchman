// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Falling blocks: seven four-cell pieces drop into a well; a full row clears.
 *
 * Pure and synchronous, like the chess rules: a well and a piece in, the next
 * state out. Rows count down from the top (row 0 is the top of the well).
 */

export type PieceKind = "I" | "O" | "T" | "S" | "Z" | "J" | "L";
export const PIECE_KINDS: readonly PieceKind[] = ["I", "O", "T", "S", "Z", "J", "L"];

/** Each piece's cells in its spawn rotation, inside an n×n box. */
const SHAPES: Record<PieceKind, { box: number; cells: [number, number][] }> = {
  I: { box: 4, cells: [[0, 1], [1, 1], [2, 1], [3, 1]] },
  O: { box: 2, cells: [[0, 0], [1, 0], [0, 1], [1, 1]] },
  T: { box: 3, cells: [[1, 0], [0, 1], [1, 1], [2, 1]] },
  S: { box: 3, cells: [[1, 0], [2, 0], [0, 1], [1, 1]] },
  Z: { box: 3, cells: [[0, 0], [1, 0], [1, 1], [2, 1]] },
  J: { box: 3, cells: [[0, 0], [0, 1], [1, 1], [2, 1]] },
  L: { box: 3, cells: [[2, 0], [0, 1], [1, 1], [2, 1]] },
};

export type Piece = { kind: PieceKind; rotation: number; x: number; y: number };

/**
 * The well: `width`×`height`, each cell empty (0) or filled by a piece, as
 * `pieceTint` of its kind (1–7), so a settled block keeps its colour. Every
 * rule only asks whether a cell is filled.
 */
export type Well = { width: number; height: number; cells: Uint8Array };

/** A piece kind's colour slot (1–7, `ARCADE_TINTS` in `gridArcade.ts`): its place in `PIECE_KINDS`, plus one. */
export const pieceTint = (kind: PieceKind) => PIECE_KINDS.indexOf(kind) + 1;

export function emptyWell(width: number, height: number): Well {
  return { width, height, cells: new Uint8Array(width * height) };
}

/** The piece's cells on the board, rotated clockwise `rotation` quarter turns. */
export function pieceCells(piece: Piece): [number, number][] {
  const { box, cells } = SHAPES[piece.kind];
  return cells.map(([cx, cy]) => {
    let x = cx;
    let y = cy;
    for (let i = 0; i < ((piece.rotation % 4) + 4) % 4; i++) [x, y] = [box - 1 - y, x];
    return [piece.x + x, piece.y + y];
  });
}

/** Does the piece overlap the walls, the floor or a filled cell? Above the top is allowed. */
export function collides(well: Well, piece: Piece): boolean {
  for (const [x, y] of pieceCells(piece)) {
    if (x < 0 || x >= well.width || y >= well.height) return true;
    if (y >= 0 && well.cells[y * well.width + x]) return true;
  }
  return false;
}

/** A new piece at the top, centred. */
export function spawn(well: Well, kind: PieceKind): Piece {
  const { box } = SHAPES[kind];
  return { kind, rotation: 0, x: Math.floor((well.width - box) / 2), y: 0 };
}

/** Turn a quarter clockwise (or back), nudging off a wall if that is what blocks it. */
export function rotate(well: Well, piece: Piece, dir: 1 | -1 = 1): Piece | null {
  const turned = { ...piece, rotation: (piece.rotation + dir + 4) % 4 };
  for (const kick of [0, -1, 1, -2, 2]) {
    const moved = { ...turned, x: turned.x + kick };
    if (!collides(well, moved)) return moved;
  }
  return null;
}

/** Where the piece lands if dropped straight down. */
export function dropped(well: Well, piece: Piece): Piece {
  let landed = piece;
  while (!collides(well, { ...landed, y: landed.y + 1 })) landed = { ...landed, y: landed.y + 1 };
  return landed;
}

/**
 * Fixes the piece into the well and clears full rows. Returns the new well,
 * which rows cleared (before removal, top to bottom), and whether any part of
 * the piece was left above the top — that ends the game.
 */
export function lock(well: Well, piece: Piece): { well: Well; cleared: number[]; toppedOut: boolean } {
  const cells = well.cells.slice();
  let toppedOut = false;
  for (const [x, y] of pieceCells(piece)) {
    if (y < 0) toppedOut = true;
    else cells[y * well.width + x] = pieceTint(piece.kind);
  }
  const cleared: number[] = [];
  for (let y = 0; y < well.height; y++) {
    let full = true;
    for (let x = 0; x < well.width; x++) {
      if (!cells[y * well.width + x]) {
        full = false;
        break;
      }
    }
    if (full) cleared.push(y);
  }
  if (!cleared.length) return { well: { ...well, cells }, cleared, toppedOut };

  const next = new Uint8Array(cells.length);
  let write = well.height - 1;
  for (let y = well.height - 1; y >= 0; y--) {
    if (cleared.includes(y)) continue;
    next.set(cells.subarray(y * well.width, (y + 1) * well.width), write * well.width);
    write--;
  }
  return { well: { ...well, cells: next }, cleared, toppedOut };
}

/** Points for rows cleared at once, times (level + 1) — the classic table. */
export const LINE_SCORES = [0, 100, 300, 500, 800] as const;

/** The seven pieces in a shuffled bag, so no piece is starved or flooded. */
export function makeBag(random: () => number = Math.random): PieceKind[] {
  const bag = PIECE_KINDS.slice();
  for (let i = bag.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [bag[i], bag[j]] = [bag[j]!, bag[i]!];
  }
  return bag;
}

/* ── The idle player ──────────────────────────────────────────────────────── */

/** How a well looks after a placement: the four measures the idle player weighs. */
export function measure(well: Well) {
  const heights: number[] = [];
  let holes = 0;
  for (let x = 0; x < well.width; x++) {
    let top = well.height;
    for (let y = 0; y < well.height; y++) {
      if (well.cells[y * well.width + x]) {
        top = y;
        break;
      }
    }
    heights.push(well.height - top);
    for (let y = top + 1; y < well.height; y++) if (!well.cells[y * well.width + x]) holes++;
  }
  let bumpiness = 0;
  for (let x = 1; x < heights.length; x++) bumpiness += Math.abs((heights[x] ?? 0) - (heights[x - 1] ?? 0));
  return { aggregateHeight: heights.reduce((a, b) => a + b, 0), holes, bumpiness };
}

/**
 * The best landing spot for `kind`: every rotation at every column, dropped,
 * scored on height, cleared rows, holes and bumpiness (a well-known linear
 * weighting for this game). Null when the piece cannot enter at all.
 */
export function bestPlacement(well: Well, kind: PieceKind): Piece | null {
  let best: Piece | null = null;
  let bestScore = -Infinity;
  const start = spawn(well, kind);
  const rotations = kind === "O" ? 1 : kind === "I" || kind === "S" || kind === "Z" ? 2 : 4;
  for (let rotation = 0; rotation < rotations; rotation++) {
    for (let x = -3; x < well.width + 3; x++) {
      const piece = { ...start, rotation, x };
      if (collides(well, piece)) continue;
      const landed = dropped(well, piece);
      const { well: after, cleared, toppedOut } = lock(well, landed);
      if (toppedOut) continue;
      const m = measure(after);
      const score = -0.51 * m.aggregateHeight + 0.76 * cleared.length - 0.36 * m.holes - 0.18 * m.bumpiness;
      if (score > bestScore) {
        bestScore = score;
        best = landed;
      }
    }
  }
  return best;
}
