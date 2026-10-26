// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { savePetSize } from "../../terminal/arcade/pets";
import * as runner from "./composerRunner";
import * as game from "./runnerGame";

afterEach(() => {
  savePetSize("normal");
});

/**
 * A NEW PET SIZE REACHES THE RUNNER WITHOUT A RESTART. Its sizes were read
 * once when the app loaded, so a size picked in Settings changed every other
 * pet at once but the runner and its jump game only after a restart (the owner,
 * 2026-10-22). Picking a size now resizes the runner, its hitbox and the jump.
 */
it("resizes the runner and its jump game as soon as the pet size changes", () => {
  // Normal draws the runner at 56 px, the size Large used to (2026-10-26).
  savePetSize("normal");
  expect(runner.RUNNER_SIZE).toBe(Math.round(43 * 1.3));
  const normalHalf = runner.RUNNER_HALF;
  const normalPeak = game.GAME_JUMP_PEAK;

  savePetSize("extra-large");
  expect(runner.RUNNER_SIZE).toBe(Math.round(43 * 2));
  expect(runner.RUNNER_HALF).toBeGreaterThan(normalHalf);
  expect(game.GAME_JUMP_PEAK).toBeGreaterThan(normalPeak);

  savePetSize("normal");
  expect(runner.RUNNER_SIZE).toBe(Math.round(43 * 1.3));
  expect(game.GAME_JUMP_PEAK).toBeCloseTo(normalPeak);
});
