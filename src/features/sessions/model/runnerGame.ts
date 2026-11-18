// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * The jump game the composer's runner becomes when its play button is pressed
 * (`ui/ComposerRunner.tsx`), after the browser's offline dinosaur: the
 * mascot stays put near the left of the ledge, bugs come in from the right,
 * and a jump (Space, ↑, W, a click or a tap) clears them. Points for the
 * distance run and for coins taken; the best score is kept on this device.
 *
 * Pure: the component feeds it time and jumps, and draws what it holds. The
 * mascot is Kai; his sizes and the coin art are the idle runner's (`composerRunner.ts`).
 */

import { mascotPath } from "../../projects/model/projectMascots";
import {
  COIN_SIZE,
  RUNNER_HALF,
  LIFT_SCALE,
  RUNNER_HIT_INSET,
  RUNNER_SIZE,
  onRunnerSize,
} from "./composerRunner";

/**
 * A jump's pace against the 16 px mascot's: below 1 it rises and falls more
 * slowly to the same height, so the lower jump still leaves as long a moment
 * to clear a cactus.
 */
const JUMP_PACE = 0.85;
/**
 * px/s² pulling the mascot back to the ledge, and its take-off speed. Both
 * grow by `LIFT_SCALE`, so a jump peaks about 1.5 times Kai's height, and
 * `JUMP_PACE` stretches it to about 0.52 s; the bugs come at the same speeds.
 */
export let GAME_GRAVITY = 0;
export let GAME_JUMP_SPEED = 0;
/** How high a jump takes the mascot's feet, in px. */
export let GAME_JUMP_PEAK = 0;
/**
 * The pet's height the game was tuned at (Normal before 2026-11-11: 43 px × 1.3). At any other
 * size the bugs come faster or slower in proportion (`speedScale`), so a bigger pet, which takes
 * longer to clear in px, is not left a shorter moment to jump: at the Extra large default
 * (2026-11-11) unscaled speeds left about 90 ms where the game was tuned for about 250.
 */
const TUNED_SIZE = 56;
/** How fast the bugs come at the start, the most they reach, and how fast they get there (px/s per second played); all scaled with the pet. */
export let GAME_START_SPEED = 150;
export let GAME_MAX_SPEED = 300;
export let GAME_SPEEDUP = 4;
/** Seconds of running between two bugs at the current speed: at least the first, plus up to the second. */
const GAP_MIN_S = 0.9;
const GAP_SPREAD_S = 1.3;
/** The first bug arrives after this share of the ledge has gone by. */
const FIRST_GAP_SHARE = 0.6;
/** How often a coin hangs over a bug, worth the jump anyway. */
const COIN_CHANCE = 0.35;
/** A coin's centre above the ledge: over Kai's head, so only a jump takes it. */
export let GAME_COIN_HEIGHT = 0;
// Recomputed with the runner's sizes whenever the owner changes the pet size
// (`composerRunner.ts` `applyPetSize`), so the jump fits the pet drawn now.
onRunnerSize(() => {
  GAME_GRAVITY = 1800 * LIFT_SCALE * JUMP_PACE ** 2;
  GAME_JUMP_SPEED = 400 * LIFT_SCALE * JUMP_PACE;
  GAME_JUMP_PEAK = (GAME_JUMP_SPEED * GAME_JUMP_SPEED) / (2 * GAME_GRAVITY);
  GAME_COIN_HEIGHT = 34 * LIFT_SCALE;
  const speedScale = RUNNER_SIZE / TUNED_SIZE;
  GAME_START_SPEED = 150 * speedScale;
  GAME_MAX_SPEED = 300 * speedScale;
  GAME_SPEEDUP = 4 * speedScale;
});
export const COIN_POINTS = 25;
/** One point for each this many px run. */
const PX_PER_POINT = 10;
/** Longest frame the game steps at once: a stalled tab doesn't teleport the bugs through the mascot. */
const MAX_STEP_MS = 48;
/** After a crash a jump restarts only once this has passed, so the tap that was a jump doesn't restart at once. */
export const RESTART_AFTER_MS = 450;
/** Where the mascot stands: this share of the ledge from the left, kept between the two bounds. */
const STAND_SHARE = 0.18;
const STAND_MIN = 36;
const STAND_MAX = 120;

export const BEST_KEY = "watchman.runnerGame.best";

export type BugKind = "beetle" | "cactus";

/** One bug. `x` is the left of its drawn square, `size` that square; it hits with `width` × `height` at its foot. */
export type Bug = { id: number; kind: BugKind; x: number; size: number; width: number; height: number };

/** A coin hanging over a bug. `x` is its centre, `height` its centre above the ledge. */
export type GameCoin = { id: number; x: number; height: number; taken: boolean };

export type RunnerGame = {
  /** The mascot's centre on the ledge; it stays here. */
  x: number;
  /** Feet height above the ledge, and upward speed in px/s. */
  y: number;
  vy: number;
  speed: number;
  ran: number;
  coins: number;
  bugs: Bug[];
  pickups: GameCoin[];
  nextBugIn: number;
  nextId: number;
  playedMs: number;
  over: boolean;
  overForMs: number;
};

const BUG_SHAPES: Record<BugKind, { size: number; width: number; height: number; rows: string[] }> = {
  beetle: {
    size: 12,
    width: 10,
    height: 8,
    rows: ["........", "........", "..#..#..", "...##...", ".######.", "########", ".######.", "#.#..#.#"],
  },
  cactus: {
    size: 16,
    width: 10,
    height: 15,
    rows: ["...##...", "...##...", "#..##..#", "#..##..#", "########", "...##...", "...##...", "...##..."],
  },
};

export const BUG_PATHS: Record<BugKind, string> = {
  beetle: mascotPath(BUG_SHAPES.beetle.rows),
  cactus: mascotPath(BUG_SHAPES.cactus.rows),
};

export function standX(trackWidth: number): number {
  return Math.min(STAND_MAX, Math.max(STAND_MIN, trackWidth * STAND_SHARE));
}

export function newGame(trackWidth: number): RunnerGame {
  return {
    x: standX(trackWidth),
    y: 0,
    vy: 0,
    speed: GAME_START_SPEED,
    ran: 0,
    coins: 0,
    bugs: [],
    pickups: [],
    nextBugIn: trackWidth * FIRST_GAP_SHARE,
    nextId: 0,
    playedMs: 0,
    over: false,
    overForMs: 0,
  };
}

export function gameScore(game: RunnerGame): number {
  return Math.floor(game.ran / PX_PER_POINT) + game.coins * COIN_POINTS;
}

/** Takes off from the ledge; a mascot already in the air keeps its jump. Whether it took off. */
export function jump(game: RunnerGame): boolean {
  if (game.over || game.y > 0.5) return false;
  game.vy = GAME_JUMP_SPEED;
  return true;
}

export function canRestart(game: RunnerGame): boolean {
  return game.over && game.overForMs >= RESTART_AFTER_MS;
}

/**
 * The mascot's hitbox: left, right, bottom and top, in ledge coordinates. Its
 * sprite less `RUNNER_HIT_INSET` on each side (`composerRunner.ts`): a graze is a clear.
 */
export function mascotBox(game: RunnerGame) {
  return {
    left: game.x - RUNNER_HALF,
    right: game.x + RUNNER_HALF,
    bottom: game.y,
    top: game.y + RUNNER_SIZE - RUNNER_HIT_INSET,
  };
}

export function hitsBug(game: RunnerGame, bug: Bug): boolean {
  const me = mascotBox(game);
  const left = bug.x + (bug.size - bug.width) / 2;
  return me.right > left && me.left < left + bug.width && me.bottom < bug.height;
}

/** A coin is taken when it touches the hitbox: Kai's whole width reaches for it, not just his middle. */
function takesCoin(game: RunnerGame, coin: GameCoin): boolean {
  if (coin.taken || Math.abs(coin.x - game.x) > RUNNER_HALF + COIN_SIZE / 2) return false;
  const me = mascotBox(game);
  return me.top >= coin.height - COIN_SIZE / 2 && me.bottom <= coin.height + COIN_SIZE / 2;
}

function spawn(game: RunnerGame, trackWidth: number, random: () => number) {
  const kind: BugKind = random() < 0.5 ? "beetle" : "cactus";
  const shape = BUG_SHAPES[kind];
  const bug: Bug = { id: ++game.nextId, kind, x: trackWidth, size: shape.size, width: shape.width, height: shape.height };
  game.bugs.push(bug);
  if (random() < COIN_CHANCE) {
    game.pickups.push({ id: ++game.nextId, x: bug.x + bug.size / 2, height: GAME_COIN_HEIGHT, taken: false });
  }
  game.nextBugIn = game.speed * (GAP_MIN_S + random() * GAP_SPREAD_S);
}

export type StepResult = { crashed: boolean; took: number };

/** Moves the game on by `dtMs`: the jump, the bugs and coins, a crash, coins taken. */
export function stepGame(
  game: RunnerGame,
  dtMs: number,
  trackWidth: number,
  random: () => number = Math.random,
): StepResult {
  const ms = Math.min(Math.max(0, dtMs), MAX_STEP_MS);
  if (game.over) {
    game.overForMs += ms;
    return { crashed: false, took: 0 };
  }
  const dt = ms / 1000;
  game.playedMs += ms;
  game.speed = Math.min(GAME_MAX_SPEED, GAME_START_SPEED + GAME_SPEEDUP * (game.playedMs / 1000));

  game.vy -= GAME_GRAVITY * dt;
  game.y += game.vy * dt;
  if (game.y <= 0) {
    game.y = 0;
    game.vy = 0;
  }

  const move = game.speed * dt;
  game.ran += move;
  for (const bug of game.bugs) bug.x -= move;
  for (const coin of game.pickups) coin.x -= move;
  game.bugs = game.bugs.filter((bug) => bug.x + bug.size > 0);
  game.pickups = game.pickups.filter((coin) => !coin.taken && coin.x + COIN_SIZE > 0);

  game.nextBugIn -= move;
  if (game.nextBugIn <= 0) spawn(game, trackWidth, random);

  let took = 0;
  for (const coin of game.pickups) {
    if (takesCoin(game, coin)) {
      coin.taken = true;
      game.coins += 1;
      took += 1;
    }
  }
  if (game.bugs.some((bug) => hitsBug(game, bug))) {
    game.over = true;
    game.overForMs = 0;
    return { crashed: true, took };
  }
  return { crashed: false, took };
}

export function loadBest(): number {
  try {
    const best = Number(localStorage.getItem(BEST_KEY));
    return Number.isFinite(best) && best > 0 ? Math.floor(best) : 0;
  } catch {
    return 0;
  }
}

/** Keeps `score` as the best when it beats the one kept; the best either way. */
export function saveBest(score: number): number {
  const best = loadBest();
  if (score <= best) return best;
  try {
    localStorage.setItem(BEST_KEY, String(score));
  } catch {
    // A browser that keeps nothing still shows this run's best until reload.
  }
  return score;
}
