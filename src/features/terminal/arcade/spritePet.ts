/**
 * Kai, the break games' pixel character: where each pose sits on his sprite
 * sheet and how fast it plays.
 *
 * The sheet (`public/sprites/kai/spritesheet.webp`, drawn by
 * `scripts/sprites/make_kai.py`) is an 8 × 9 atlas of 192 × 208 frames: one
 * row per animation, its frames left to right, unused cells transparent.
 * Every row is drawn to loop seamlessly, so `frameAt` simply wraps.
 *
 * Read by `ui/KaiSprite.tsx`, which paints the frame `frameAt` names; the
 * strip (`ui/TerminalGridBackground.tsx`, via `ui/useKaiGameMood.ts`) and the code
 * puzzle's buddy (`ui/CodePuzzle.tsx`) choose the animation.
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

/** Where the sheet is served, under the build's base path (the phone build has its own). */
export const KAI_SHEET_URL = `${import.meta.env.BASE_URL}sprites/kai/spritesheet.webp`;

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
