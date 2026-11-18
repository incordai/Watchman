// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { createBlocksArcade } from "./blocksArcade";
import { createChessArcade } from "./chessArcade";
import type { GridArcade } from "./gridArcade";
import { createPacmanArcade } from "./pacmanArcade";
import { createSnakeArcade } from "./snakeArcade";

/** How long an idle board stays up before the slider moves on. */
export const SLIDE_HOLD_MS = 16_000;

export type GridGame = {
  id: string;
  label: string;
  playLabel: string;
  /** The controls on a touch screen, shown under the board where there is no hover. */
  touchLabel: string;
  /**
   * Idle-band brightness vs a full game. Maze games fill the grid, so they
   * run quieter than a sparse one like snake.
   */
  idleDim: number;
  /** Whether the HUD should show lives. */
  lives: boolean;
  create: () => GridArcade;
};

/**
 * Games the empty-session slider rotates through. Push another entry to add
 * one — the track, dots, and take-control path all follow this list.
 */
export const GRID_GAMES: readonly GridGame[] = [
  {
    id: "pacman",
    label: "pac-man",
    playLabel: "Pac-man. Arrow keys or WASD to move. Escape to go back to work.",
    touchLabel: "swipe to turn",
    idleDim: 0.2,
    lives: true,
    create: createPacmanArcade,
  },
  {
    id: "snake",
    label: "snake",
    playLabel: "Snake. Arrow keys or WASD to move. Escape to go back to work.",
    touchLabel: "swipe to turn",
    idleDim: 0.65,
    lives: false,
    create: createSnakeArcade,
  },
  {
    id: "chess",
    label: "chess",
    playLabel:
      "Chess, as White. Arrow keys move the cursor, Enter or Space picks up and drops a piece, or click a square. Escape to go back to work.",
    touchLabel: "tap a piece, then tap its square",
    idleDim: 0.55,
    lives: false,
    create: () => createChessArcade(),
  },
  {
    id: "blocks",
    label: "blocks",
    playLabel:
      "Falling blocks. Left and right move, Up turns, Down drops a row, Enter or Space drops the piece. Escape to go back to work.",
    touchLabel: "swipe to move · swipe up turns · tap drops",
    idleDim: 0.5,
    lives: false,
    create: () => createBlocksArcade(),
  },
];

/** How far a finger travels before it counts as a swipe rather than a tap. */
export const SWIPE_PX = 24;

/**
 * A finger's travel as a heading, the touch twin of the arrow keys
 * (TerminalGridBackground.tsx `HEADING`): the longer axis wins, and travel
 * under `SWIPE_PX` is no heading yet.
 */
export function swipeHeading(dx: number, dy: number): { x: number; y: number } | null {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_PX) return null;
  return Math.abs(dx) >= Math.abs(dy) ? { x: Math.sign(dx), y: 0 } : { x: 0, y: Math.sign(dy) };
}

/**
 * Next stop on the idle slider. Walks to the end and back so a wrap never
 * has to jump the track the long way around.
 */
export function stepSlider(
  index: number,
  dir: 1 | -1,
  count: number,
): { index: number; dir: 1 | -1 } {
  if (count <= 1) return { index: 0, dir: 1 };
  const next = index + dir;
  if (next >= count) return { index: count - 2, dir: -1 };
  if (next < 0) return { index: 1, dir: 1 };
  return { index: next, dir };
}
