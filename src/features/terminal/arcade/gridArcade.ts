// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Shared types for the empty-session grid games.
 *
 * Pac-man, snake, and anything that joins later all speak `GridArcade` so the
 * idle slider can host them. Each game lives in its own module and plugs into
 * `GRID_GAMES`.
 */
import type { HarnessId } from "../../sessions/model/session";

export const ARCADE_MODES = ["low", "mid", "hard"] as const;

/**
 * How many colours a game may paint with besides the text colour. A game
 * names a colour by slot: 0 is the text colour, 1 the owner's accent, 2 up to
 * this count the accent turned round the colour wheel (`arcadePalette.ts`),
 * so every colour follows the owner's Appearance choice.
 */
export const ARCADE_TINTS = 7;
export type ArcadeMode = (typeof ARCADE_MODES)[number];

/** A pixel speech bubble trailing whoever is talking. */
export type SpeechBubble = {
  text: string;
  /** Grid cell the tail points at. */
  x: number;
  y: number;
  alpha: number;
};

/** Where to draw a provider logo in place of the grid squares. */
export type LogoPickup = {
  harness: HarnessId;
  /** Top-left grid cell of the pickup. */
  x: number;
  y: number;
  /** Footprint in grid cells, square. */
  cells: number;
  /** Eases in on arrival and out on expiry. */
  alpha: number;
};

/** A drawn piece on top of the stamped grid — pac-man, a mascot, … */
export type ArcadeSprite = {
  kind: "pacman" | "ghost";
  /** Centre of the sprite, in grid cells. */
  cx: number;
  cy: number;
  /** Side of the sprite, in grid cells. */
  size: number;
  /** Heading, for pac-man's mouth and the mascots' eyes. */
  dx: number;
  dy: number;
  alpha: number;
  /** Pac-man only: 0 shut, 1 gone — chewing, or the death spin. */
  mouth: number;
  /** Mascots only. */
  mascot?: string;
  /** Mascots only: which of the mascot's two frames to paint. */
  frame?: "rest" | "talk";
  /** Mascots only: eaten ones are drawn as a pair of eyes going home. */
  eyes?: boolean;
  /** Colour slot (see `ARCADE_TINTS`); absent or 0 is the text colour. */
  tint?: number;
};

/**
 * One idle-or-playable board on the empty-session grid. Pac-man, snake, and
 * anything that joins later all speak this so the slider can host them.
 */
export type GridArcade = {
  resize(nextCols: number, nextRows: number): void;
  takeControl(): void;
  releaseControl(): void;
  steer(x: number, y: number): void;
  /** Enter / Space: act on the cursor (pick up or drop a piece). Games that only steer leave it out. */
  press?(): void;
  /** A click on grid cell (col, row). Games without a pointer leave it out. */
  pointAt?(col: number, row: number): void;
  setMode(next: ArcadeMode): void;
  mode(): ArcadeMode;
  controlled(): boolean;
  score(): number;
  lives(): number;
  gameOver(): boolean;
  step(dt: number): void;
  speechBubble(): SpeechBubble | null;
  logoPickup(): LogoPickup | null;
  sprites(): ArcadeSprite[];
  fade(): number;
  /**
   * Lights the board: `out` takes each cell's brightness, 0 to 1. `tints`,
   * when given, takes the colour slot (see `ARCADE_TINTS`) of whatever lit
   * the cell brightest. Painted by `ui/TerminalGridBackground.tsx`.
   */
  stamp(out: Float32Array, stampCols: number, stampRows: number, tints?: Uint8Array): void;
  /**
   * The game in play as plain JSON, for `arcadeSaves.ts` to keep across
   * leaving and closing (`ui/TerminalGridBackground.tsx` saves it while
   * playing). Null when there is no game worth keeping: idle, or over.
   */
  snapshot?(): unknown;
  /**
   * Puts a `snapshot` back, called just after `takeControl`. False when the
   * state is not one this game can resume (another version, a different
   * board size it cannot fit), and the game then starts fresh.
   */
  restore?(state: unknown): boolean;
};
