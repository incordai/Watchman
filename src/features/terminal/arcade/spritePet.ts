// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Kai, the break games' pixel character: where each pose sits on his sprite
 * sheet and how fast it plays.
 *
 * Every pet's sheet is an 8 × 9 atlas of 192 × 208 frames: one row per
 * animation, its frames left to right, unused cells transparent. Kai's is
 * drawn by `scripts/sprites/make_kai.py`; the built-in pet's
 * (`public/sprites/ravi/spritesheet.webp`) is packed from freehand art by
 * `scripts/sprites/pack_pet.py`.
 * Every row is drawn to loop seamlessly, so `frameAt` simply wraps.
 *
 * Read by `ui/KaiSprite.tsx` (the break strip's "take a rest" button and the
 * code puzzle's buddy) and by the composer's runner
 * (`sessions/ui/ComposerRunner.tsx`, which picks the animation with
 * `sessions/model/composerRunner.ts` `runnerAnimation`).
 */

/** The sheet's grid: 8 columns by 9 rows of equal frames. */
export const KAI_ATLAS = {
  columns: 8,
  rows: 9,
  frameWidth: 192,
  frameHeight: 208,
} as const;

export type KaiAnimation =
  | "idle"
  | "runRight"
  | "runLeft"
  | "wave"
  | "jump"
  | "failed"
  | "waiting"
  | "working"
  | "review";

export type KaiAnimationSpec = {
  /** The sheet row the frames sit on. */
  row: number;
  /** How many cells of that row are drawn, from the left. */
  frames: number;
  /** Frames per second. */
  fps: number;
  /** What Kai is doing, as a screen reader says it ("Kai, meditating"). */
  label: string;
};

export const KAI_ANIMATIONS: Readonly<Record<KaiAnimation, KaiAnimationSpec>> = {
  idle: { row: 0, frames: 6, fps: 5, label: "meditating" },
  runRight: { row: 1, frames: 8, fps: 12, label: "running right" },
  runLeft: { row: 2, frames: 8, fps: 12, label: "running left" },
  wave: { row: 3, frames: 4, fps: 8, label: "waving" },
  jump: { row: 4, frames: 5, fps: 10, label: "jumping for joy" },
  failed: { row: 5, frames: 8, fps: 7, label: "sad" },
  waiting: { row: 6, frames: 6, fps: 6, label: "waiting" },
  working: { row: 7, frames: 6, fps: 10, label: "spinning the Watchwheel" },
  review: { row: 8, frames: 6, fps: 6, label: "thinking" },
};

/** Where the built-in pet's sheet is served, under the build's base path (the phone build has its own). */
export const BUILT_IN_SHEET_URL = `${import.meta.env.BASE_URL}sprites/ravi/spritesheet.webp`;

/** A frame's rectangle on the sheet, in sheet pixels. */
export type SourceRect = { sx: number; sy: number; sw: number; sh: number };

/** Which frame of the row plays `elapsedMs` after the animation started, wrapping round. */
export function frameIndex(animation: KaiAnimation, elapsedMs: number): number {
  const { frames, fps } = KAI_ANIMATIONS[animation];
  // A clock that has not started (or went backwards) shows the first frame.
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  return Math.floor((elapsedMs * fps) / 1000) % frames;
}

/** The sheet rectangle of frame `index` of `animation` (an index past the row wraps). */
export function frameRect(animation: KaiAnimation, index: number): SourceRect {
  const { row, frames } = KAI_ANIMATIONS[animation];
  const { frameWidth, frameHeight } = KAI_ATLAS;
  const column = ((Math.floor(index) % frames) + frames) % frames;
  return {
    sx: column * frameWidth,
    sy: row * frameHeight,
    sw: frameWidth,
    sh: frameHeight,
  };
}

/** The sheet rectangle to draw `elapsedMs` into `animation`, looping. */
export function frameAt(animation: KaiAnimation, elapsedMs: number): SourceRect {
  return frameRect(animation, frameIndex(animation, elapsedMs));
}

/** Kai's display width at `height` CSS px tall, keeping his frame's shape. */
export function kaiWidth(height: number): number {
  return Math.round((height * KAI_ATLAS.frameWidth) / KAI_ATLAS.frameHeight);
}

/**
 * The CSS that shows the sheet scaled so one frame fills the element's box;
 * `kaiBackgroundPosition` then picks the frame. Shared by `ui/KaiSprite.tsx`
 * and the composer's runner (`sessions/ui/ComposerRunner.tsx`), which steps
 * the frames from its own animation loop.
 */
export const KAI_SHEET_STYLE = {
  backgroundImage: `url(${BUILT_IN_SHEET_URL})`,
  backgroundSize: `${KAI_ATLAS.columns * 100}% ${KAI_ATLAS.rows * 100}%`,
  backgroundRepeat: "no-repeat",
  imageRendering: "pixelated",
} as const;

/**
 * The background position that shows `rect`. A percentage position lines the
 * sheet's p% up with the box's p%, so column c of n sits at c / (n - 1).
 */
export function kaiBackgroundPosition({ sx, sy, sw, sh }: SourceRect): string {
  const x = (sx / (sw * (KAI_ATLAS.columns - 1))) * 100;
  const y = (sy / (sh * (KAI_ATLAS.rows - 1))) * 100;
  return `${x}% ${y}%`;
}
