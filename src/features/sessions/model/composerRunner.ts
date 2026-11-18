// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Kai (`terminal/arcade/spritePet.ts`), running the composer's top edge while
 * a turn is in flight: drawn by `ui/ComposerRunner.tsx`, which also turns the
 * run into the jump game (`runnerGame.ts`, which shares these sizes).
 */

import { mascotPath } from "../../projects/model/projectMascots";
import { kaiWidth, type KaiAnimation } from "../../terminal/arcade/spritePet";
import { petPx, subscribePet } from "../../terminal/arcade/pets";

/**
 * The runner was first a 16 px mascot; the heights and hitboxes tuned for it
 * scale with Kai by `RUNNER_SCALE`. Distances along the ledge and speeds do
 * not, so the timing of a run and of the jump game stays what it was.
 */
const FIRST_SIZE = 16;
/**
 * The pet's frame height on the ledge, in CSS px, at the owner's pet size
 * (Settings › Pet, `terminal/arcade/pets.ts` `petPx`; 43 px at Normal), and its
 * width (a frame is 192 × 208). Everything below and in `runnerGame.ts`
 * follows it, so the hitboxes and jumps fit the pet drawn.
 *
 * LIVE, not fixed at start: these were read once when the app loaded, so a
 * new size in Settings reached the runner only after a restart while every
 * other pet changed at once (2026-10-22). `applyPetSize` sets them all and runs
 * again on every pet change; ES module bindings make the new values what every
 * importer reads next.
 */
export let RUNNER_SIZE = 0;
export let RUNNER_WIDTH = 0;
export let RUNNER_SCALE = 0;
/**
 * How heights above the rim scale: the jumps, the hop away and the coins Kai
 * jumps for (here and in `runnerGame.ts`). About half his own scale, so they
 * rise about 1.5 of his heights where the 16 px mascot's rose 2.75: at his
 * full scale they climbed far above the box.
 */
export let LIFT_SCALE = 0;
/** Kai's feet stop 10 of his frame's 208 px above its bottom edge: drawn this much lower, they meet the rim. */
export let RUNNER_FOOT = 0;
/** Kai's hitbox is his sprite less this much on each side: the hair and the Watchwheel's tips are a graze. */
export let RUNNER_HIT_INSET = 0;
/** Half the width Kai bumps into things with. */
export let RUNNER_HALF = 0;
export const RUNNER_SPEED_PX = 160;
export const RUNNER_INSET = 10;
/** Start the jump this far before the obstacle, land the same distance after. */
export const JUMP_LEAD = 18;
const JUMP_CLEARANCE = 10;
const JUMP_MIN = 28;

export const COIN_SIZE = 12;
/** Coin center above the rim — high enough that Kai jumps into it. */
export let COIN_HOVER = 0;
export const COIN_WIDTH = 8;
/** Longer than the chevron hop so the takeoff reads instead of twitching. */
export const COIN_JUMP_LEAD = 34;
export const COIN_GAP_MIN_MS = 7000;
export const COIN_GAP_MAX_MS = 18000;
export const COIN_FIRST_MIN_MS = 3500;
export const COIN_FIRST_MAX_MS = 9000;
export const COLLECT_X = 10;
export const COLLECT_POP_MS = 280;
export const COLLECT_POP_PX = 16;

export const EXIT_MS = 560;
export let EXIT_PEAK = 0;
/** Deep enough that the whole of Kai drops out of sight behind the rim. */
export let EXIT_SINK = 0;
const EXIT_APEX = 0.38;

/** First chevron hit this turn: knock-back, stars, then the mascot learns the hop. */
export const CRASH_RECOIL_PX = 18;
export const CRASH_RECOIL_MS = 140;
export const CRASH_STUN_MS = 560;
export const CRASH_SHAKE_MS = 480;
export const STAR_SIZE = 8;
export const STAR_COUNT = 3;
/** Just outside Kai's hair. */
export let STAR_ORBIT = 0;
/** The stars circle his head: this far down from the top of his frame. */
let STAR_HEAD_Y = 0;

/** Runs after every recompute: `runnerGame.ts` derives its jump from these. */
const sizeListeners: Array<() => void> = [];
export function onRunnerSize(listener: () => void) {
  sizeListeners.push(listener);
  listener();
}

/**
 * The pet's height at scale 1, px: here and on the floating bar
 * (`minibar/ui/BarPet.tsx`), so Normal, Large and Extra large draw it the same
 * size in both (the owner, 2026-10-29: the bar's pet was drawn from 24 px,
 * about half the size picked).
 */
export const PET_BASE_PX = 43;

/** Sets every size above from the owner's current pet size. */
export function applyPetSize() {
  RUNNER_SIZE = petPx(PET_BASE_PX);
  RUNNER_WIDTH = kaiWidth(RUNNER_SIZE);
  RUNNER_SCALE = RUNNER_SIZE / FIRST_SIZE;
  LIFT_SCALE = RUNNER_SCALE * 0.55;
  RUNNER_FOOT = Math.round((10 * RUNNER_SIZE) / 208);
  RUNNER_HIT_INSET = 3 * RUNNER_SCALE;
  RUNNER_HALF = RUNNER_WIDTH / 2 - RUNNER_HIT_INSET;
  COIN_HOVER = 42 * LIFT_SCALE;
  EXIT_PEAK = 44 * LIFT_SCALE;
  EXIT_SINK = 20 * RUNNER_SCALE;
  STAR_ORBIT = Math.round(RUNNER_WIDTH / 2) - 2;
  STAR_HEAD_Y = Math.round(RUNNER_SIZE * 0.2);
  for (const listener of sizeListeners) listener();
}
applyPetSize();
if (typeof window !== "undefined") subscribePet(applyPetSize);
/** One full star orbit. Longer than the old 280ms spin so it reads as a daze, not a blur. */
export const STAR_SPIN_MS = 520;

export const COIN_FACE_PATH = mascotPath([
  "........",
  "..####..",
  ".######.",
  "########",
  "########",
  ".######.",
  "..####..",
  "........",
]);

export const COIN_EDGE_PATH = mascotPath([
  "........",
  "...##...",
  "...##...",
  "...##...",
  "...##...",
  "...##...",
  "...##...",
  "........",
]);

export const STAR_FACE_PATH = mascotPath([
  "...##...",
  "...##...",
  "..####..",
  "########",
  "########",
  "..####..",
  "...##...",
  "...##...",
]);

export const STAR_EDGE_PATH = mascotPath([
  "........",
  "...##...",
  "...##...",
  "..####..",
  "..####..",
  "...##...",
  "...##...",
  "........",
]);

type Rect = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width?: number;
};

export type Obstacle = {
  /** Left edge of the hurdle, in box coordinates. */
  left: number;
  right: number;
  /** Peak of the jump arc, in px above the top border. */
  height: number;
};

export type Coin = {
  id: number;
  /** Center X in box coordinates. */
  x: number;
  /** How high the mascot must jump to grab it. */
  height: number;
};

export type RunnerPose = {
  /** Sprite center X, in box coordinates. */
  x: number;
  /** Feet height above the top border. Negative sinks behind the box. */
  y: number;
  facing: 1 | -1;
  airborne: boolean;
};

export function pingPong(
  distance: number,
  length: number,
): { t: number; facing: 1 | -1 } {
  if (length <= 0) return { t: 0, facing: 1 };
  const cycle = length * 2;
  const d = ((distance % cycle) + cycle) % cycle;
  if (d <= length) return { t: d, facing: 1 };
  return { t: cycle - d, facing: -1 };
}

function arc(
  x: number,
  left: number,
  right: number,
  height: number,
  lead = JUMP_LEAD,
): number {
  const start = left - lead;
  const end = right + lead;
  if (end <= start || x <= start || x >= end) return 0;
  const t = (x - start) / (end - start);
  return 4 * t * (1 - t) * height;
}

/** Feet peak so the sprite's body meets the coin instead of its shoes. */
export function coinJumpPeak(coin: Coin): number {
  return Math.max(0, coin.height - RUNNER_SIZE / 2);
}

/** Mario parabola: 0 at the ends, `height` at the midpoint. */
export function jumpHeight(
  x: number,
  obstacle: Obstacle | null,
  coins: readonly Coin[] = [],
): number {
  let height = obstacle
    ? arc(x, obstacle.left, obstacle.right, obstacle.height)
    : 0;
  for (const coin of coins) {
    height = Math.max(
      height,
      arc(
        x,
        coin.x - COIN_WIDTH / 2,
        coin.x + COIN_WIDTH / 2,
        coinJumpPeak(coin),
        COIN_JUMP_LEAD,
      ),
    );
  }
  return height;
}

export function runnerPose(
  distance: number,
  boxWidth: number,
  obstacle: Obstacle | null,
  coins: readonly Coin[] = [],
  inset = RUNNER_INSET,
): RunnerPose {
  const trackWidth = Math.max(0, boxWidth - inset * 2);
  const { t, facing } = pingPong(distance, trackWidth);
  const x = inset + t;
  const y = jumpHeight(x, obstacle, coins);
  return { x, y, facing, airborne: y > 0.5 };
}

/** Keep a position in the same relative spot when the composer width changes. */
export function scaleTrackX(x: number, fromWidth: number, toWidth: number): number {
  if (fromWidth <= 0) return 0;
  return x * (toWidth / fromWidth);
}

export function stepAlong(
  along: number,
  facing: 1 | -1,
  dtMs: number,
  trackWidth: number,
  speed = RUNNER_SPEED_PX,
): { along: number; facing: 1 | -1 } {
  if (trackWidth <= 0) return { along: 0, facing: 1 };
  let next = along + facing * speed * (dtMs / 1000);
  let dir: 1 | -1 = facing;
  if (next >= trackWidth) {
    next = trackWidth;
    dir = -1;
  } else if (next <= 0) {
    next = 0;
    dir = 1;
  }
  return { along: next, facing: dir };
}

export function poseAt(
  along: number,
  facing: 1 | -1,
  boxWidth: number,
  obstacle: Obstacle | null,
  coins: readonly Coin[] = [],
  inset = RUNNER_INSET,
): RunnerPose {
  const trackWidth = Math.max(0, boxWidth - inset * 2);
  const x = inset + Math.min(trackWidth, Math.max(0, along));
  const y = jumpHeight(x, obstacle, coins);
  return { x, y, facing, airborne: y > 0.5 };
}

/** First contact with the chevron this turn — skip if they already learned, or are hopping a coin. */
export function hitsChevron(
  x: number,
  y: number,
  facing: 1 | -1,
  obstacle: Obstacle | null,
  learned: boolean,
): boolean {
  if (learned || !obstacle || y > 0.5) return false;
  const half = RUNNER_HALF;
  if (facing === 1) {
    return x + half >= obstacle.left && x - half < obstacle.right;
  }
  return x - half <= obstacle.right && x + half > obstacle.left;
}

/** Knocked back from the hurdle, easing out, clamped to the track. */
export function recoilAlong(
  hitAlong: number,
  facing: 1 | -1,
  elapsedMs: number,
  trackWidth: number,
): number {
  const t = Math.min(1, Math.max(0, elapsedMs / CRASH_RECOIL_MS));
  const eased = 1 - (1 - t) * (1 - t);
  const next = hitAlong - facing * CRASH_RECOIL_PX * eased;
  return Math.min(trackWidth, Math.max(0, next));
}

export function stunShake(elapsedMs: number): { x: number; y: number } {
  if (elapsedMs <= 0 || elapsedMs >= CRASH_SHAKE_MS) return { x: 0, y: 0 };
  const decay = 1 - elapsedMs / CRASH_SHAKE_MS;
  return {
    x: Math.round(Math.sin(elapsedMs / 32) * 3 * decay),
    y: Math.round(Math.cos(elapsedMs / 26) * 2 * decay),
  };
}

export function stunDone(elapsedMs: number): boolean {
  return elapsedMs >= CRASH_STUN_MS;
}

/** Pixel stars orbiting the sprite while it is stunned. Offsets are from the sprite top-left. */
export function stunStars(
  elapsedMs: number,
): { dx: number; dy: number; opacity: number }[] {
  if (elapsedMs < 0 || elapsedMs >= CRASH_STUN_MS) return [];
  const fadeAt = CRASH_STUN_MS - 140;
  const opacity =
    elapsedMs < fadeAt ? 1 : Math.max(0, 1 - (elapsedMs - fadeAt) / 140);
  const originX = (RUNNER_WIDTH - STAR_SIZE) / 2;
  const originY = STAR_HEAD_Y - STAR_SIZE / 2;
  const angle = (elapsedMs / STAR_SPIN_MS) * Math.PI * 2;
  const stars: { dx: number; dy: number; opacity: number }[] = [];
  for (let i = 0; i < STAR_COUNT; i++) {
    const a = angle + (i * (Math.PI * 2)) / STAR_COUNT;
    stars.push({
      dx: Math.round(originX + Math.cos(a) * STAR_ORBIT),
      dy: Math.round(originY + Math.sin(a) * STAR_ORBIT),
      opacity,
    });
  }
  return stars;
}

/** A jump's rocket smoke (the owner, 2026-10-25): how many puffs, how big, and how long they last. */
export const PUFF_COUNT = 4;
export const PUFF_SIZE = 6;
export const PUFF_MS = 420;

/**
 * The puffs of smoke a jump leaves under Kai's feet, `elapsedMs` after they
 * left the ledge, like a rocket's exhaust: they burst out to both sides along
 * the ledge, swell, rise a little and fade while he climbs away. Offsets are of
 * each puff's centre from the takeoff spot (his feet's centre, on the ledge);
 * up is negative. Empty once the smoke is gone. Drawn by `ComposerRunner.tsx`
 * placePuffs, for every jump: the game's, and the run's hops for coins.
 */
export function takeoffPuffs(
  elapsedMs: number,
): { dx: number; dy: number; scale: number; opacity: number }[] {
  if (elapsedMs < 0 || elapsedMs >= PUFF_MS) return [];
  const t = elapsedMs / PUFF_MS;
  // Fast out, then drifting: the burst of a rocket leaving the pad.
  const ease = 1 - (1 - t) * (1 - t);
  const puffs: { dx: number; dy: number; scale: number; opacity: number }[] = [];
  for (let i = 0; i < PUFF_COUNT; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    // Two puffs reach far along the ledge, two stay near his feet and rise more.
    const far = i < 2;
    puffs.push({
      dx: Math.round(side * (2 + (far ? 14 : 6) * ease)),
      dy: Math.round(-1 - (far ? 2 : 5) * ease),
      scale: Math.round((0.6 + 0.7 * ease) * 100) / 100,
      opacity: Math.round((1 - t) * 0.8 * 100) / 100,
    });
  }
  return puffs;
}

export function coinCollected(pose: RunnerPose, coin: Coin): boolean {
  if (Math.abs(pose.x - coin.x) > COLLECT_X) return false;
  const mascotTop = pose.y + RUNNER_SIZE - RUNNER_HIT_INSET;
  const mascotBottom = pose.y;
  const coinTop = coin.height + COIN_SIZE / 2;
  const coinBottom = coin.height - COIN_SIZE / 2;
  return mascotTop >= coinBottom && mascotBottom <= coinTop;
}

export function nextCoinDelay(first: boolean, random = Math.random): number {
  const min = first ? COIN_FIRST_MIN_MS : COIN_GAP_MIN_MS;
  const max = first ? COIN_FIRST_MAX_MS : COIN_GAP_MAX_MS;
  return min + random() * (max - min);
}

/** Place a coin on the track, away from the runner and the chevron when we can. */
export function pickCoinX(
  boxWidth: number,
  runnerX: number,
  obstacle: Obstacle | null,
  random = Math.random,
): number | null {
  const min = RUNNER_INSET + COIN_JUMP_LEAD + 8;
  const max = boxWidth - RUNNER_INSET - COIN_JUMP_LEAD - 8;
  if (max <= min) return null;

  for (let i = 0; i < 8; i++) {
    const x = min + random() * (max - min);
    if (Math.abs(x - runnerX) < 40) continue;
    if (obstacle && x >= obstacle.left - 6 && x <= obstacle.right + 6) continue;
    return x;
  }
  return min + random() * (max - min);
}

/**
 * Vertical hop that peaks, then drops below the rim so the sprite can clip
 * away behind the composer.
 */
export function exitJumpY(
  t: number,
  peak = EXIT_PEAK,
  sink = EXIT_SINK,
): number {
  if (t <= 0) return 0;
  if (t >= 1) return -sink;
  if (t < EXIT_APEX) {
    const u = t / EXIT_APEX;
    return peak * (1 - (1 - u) * (1 - u));
  }
  const u = (t - EXIT_APEX) / (1 - EXIT_APEX);
  return peak + (-sink - peak) * u * u;
}

/**
 * How many pixels to clip off the sprite bottom as it sinks behind the rim:
 * what has gone below it, and the empty strip under Kai's feet (`foot`) with it.
 */
export function spriteClipBottom(y: number, size = RUNNER_SIZE, foot = RUNNER_FOOT): number {
  if (y >= 0) return 0;
  return Math.min(size, Math.ceil(foot - y));
}

/** What the runner is doing, for `runnerAnimation`. */
export type RunnerState = {
  /** The turn ended: the hop off the ledge. */
  exiting: boolean;
  /** Bonked the chevron, or crashed into a bug in the jump game. */
  hurt: boolean;
  airborne: boolean;
  facing: 1 | -1;
  /** Standing still: reduced motion keeps the runner from running. */
  still: boolean;
};

/**
 * Which of Kai's animations the runner shows (`ui/ComposerRunner.tsx`): a jump
 * for the hop away and any time he is in the air, sad when hurt, meditating
 * when he stands still, and otherwise running the way he faces.
 */
export function runnerAnimation(state: RunnerState): KaiAnimation {
  if (state.exiting) return "jump";
  if (state.hurt) return "failed";
  if (state.airborne) return "jump";
  if (state.still) return "idle";
  return state.facing === 1 ? "runRight" : "runLeft";
}

/**
 * Treat a control as a hurdle when it sits on (or just above) the composer's
 * top border and overlaps it horizontally — the jump-to-latest chevron.
 */
export function obstacleFromRects(
  box: Rect,
  button: Rect | null,
): Obstacle | null {
  if (!button) return null;
  if (button.right <= box.left || button.left >= box.right) return null;
  if (button.bottom < box.top - 48 || button.top > box.top + 12) return null;

  return {
    left: button.left - box.left,
    right: button.right - box.left,
    height: Math.max(JUMP_MIN, box.top - button.top + JUMP_CLEARANCE),
  };
}

export type RunnerTrack = {
  left: number;
  top: number;
  width: number;
};

/** Prefer the top edge of a control stacked on the composer. */
export function runnerTrack(box: Rect, ledge: Rect | null): RunnerTrack {
  const ledgeWidth = ledge
    ? (ledge.width ?? ledge.right - ledge.left)
    : 0;
  if (!ledge || ledgeWidth <= 0) {
    return {
      left: box.left,
      top: box.top,
      width: box.width ?? box.right - box.left,
    };
  }
  return {
    left: ledge.left,
    top: ledge.top,
    width: ledgeWidth,
  };
}
