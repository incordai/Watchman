import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BEST_KEY,
  COIN_POINTS,
  GAME_MAX_SPEED,
  GAME_START_SPEED,
  RESTART_AFTER_MS,
  canRestart,
  gameScore,
  hitsBug,
  jump,
  loadBest,
  newGame,
  saveBest,
  stepGame,
  type RunnerGame,
} from "./runnerGame";
import { RUNNER_SIZE } from "./composerRunner";

const WIDTH = 600;
const FRAME = 16;
/** Always a cactus (the taller bug), never a coin. */
const cactusOnly = () => 0.9;

function run(game: RunnerGame, ms: number, random = cactusOnly, each?: () => void) {
  for (let t = 0; t < ms && !game.over; t += FRAME) {
    each?.();
    stepGame(game, FRAME, WIDTH, random);
  }
}

/** The gap between the mascot's hitbox and the nearest bug's, or Infinity with no bug ahead. */
function gapToBug(game: RunnerGame): number {
  const ahead = game.bugs.filter((bug) => bug.x + bug.size > game.x);
  if (!ahead.length) return Infinity;
  const bug = ahead[0];
  return bug.x + (bug.size - bug.width) / 2 - (game.x + RUNNER_SIZE / 2 - 3);
}

describe("the jump game", () => {
  it("ends when a bug reaches a mascot that doesn't jump", () => {
    const game = newGame(WIDTH);
    run(game, 20_000);
    expect(game.over).toBe(true);
    expect(game.bugs.some((bug) => hitsBug(game, bug))).toBe(true);
    expect(gameScore(game)).toBeGreaterThan(0);
  });

  it("clears every bug with a jump timed as it comes close", () => {
    const game = newGame(WIDTH);
    run(game, 15_000, cactusOnly, () => {
      if (gapToBug(game) <= 25) jump(game);
    });
    expect(game.over).toBe(false);
    expect(game.ran).toBeGreaterThan(WIDTH * 3);
  });

  it("stays possible at full speed", () => {
    const game = newGame(WIDTH);
    game.playedMs = 600_000;
    run(game, 15_000, cactusOnly, () => {
      if (gapToBug(game) <= 25) jump(game);
    });
    expect(game.speed).toBe(GAME_MAX_SPEED);
    expect(game.over).toBe(false);
  });

  it("takes no second jump in the air", () => {
    const game = newGame(WIDTH);
    expect(jump(game)).toBe(true);
    stepGame(game, FRAME, WIDTH, cactusOnly);
    const climbing = game.vy;
    expect(jump(game)).toBe(false);
    expect(game.vy).toBe(climbing);
  });

  it("scores a coin hanging over a bug when the jump takes it", () => {
    const game = newGame(WIDTH);
    // Every bug a cactus with a coin over it.
    const withCoins = () => 0.1;
    let tookAny = false;
    for (let t = 0; t < 15_000 && !game.over && !tookAny; t += FRAME) {
      if (gapToBug(game) <= 25) jump(game);
      tookAny = stepGame(game, FRAME, WIDTH, withCoins).took > 0;
    }
    expect(tookAny).toBe(true);
    expect(game.coins).toBe(1);
    expect(gameScore(game)).toBe(Math.floor(game.ran / 10) + COIN_POINTS);
  });

  it("waits a moment after a crash before a jump restarts it", () => {
    const game = newGame(WIDTH);
    run(game, 20_000);
    expect(game.over).toBe(true);
    expect(canRestart(game)).toBe(false);
    stepGame(game, RESTART_AFTER_MS / 2, WIDTH);
    expect(canRestart(game)).toBe(false);
    for (let t = 0; t < RESTART_AFTER_MS; t += FRAME) stepGame(game, FRAME, WIDTH);
    expect(canRestart(game)).toBe(true);
  });

  it("speeds up as it goes, up to a cap", () => {
    const game = newGame(WIDTH);
    expect(game.speed).toBe(GAME_START_SPEED);
    // Without bugs: push the next one beyond reach.
    for (let t = 0; t < 120_000; t += FRAME) {
      game.nextBugIn = Infinity;
      stepGame(game, FRAME, WIDTH);
    }
    expect(game.speed).toBe(GAME_MAX_SPEED);
  });
});

describe("the best score", () => {
  let kept: Map<string, string>;
  beforeEach(() => {
    kept = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the highest score on this device", () => {
    expect(loadBest()).toBe(0);
    expect(saveBest(120)).toBe(120);
    expect(saveBest(80)).toBe(120);
    expect(kept.get(BEST_KEY)).toBe("120");
    expect(saveBest(300)).toBe(300);
    expect(loadBest()).toBe(300);
  });

  it("reads a broken value as no best", () => {
    kept.set(BEST_KEY, "lots");
    expect(loadBest()).toBe(0);
  });
});
