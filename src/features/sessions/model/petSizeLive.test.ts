// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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
  // SPEC CHANGED 2026-11-11 by the owner: every pet size 20 % bigger (Normal 1.3 → 1.56,
  // Extra large 2 → 2.4).
  savePetSize("normal");
  expect(runner.RUNNER_SIZE).toBe(Math.round(43 * 1.56));
  const normalHalf = runner.RUNNER_HALF;
  const normalPeak = game.GAME_JUMP_PEAK;

  savePetSize("extra-large");
  expect(runner.RUNNER_SIZE).toBe(Math.round(43 * 2.4));
  expect(runner.RUNNER_HALF).toBeGreaterThan(normalHalf);
  expect(game.GAME_JUMP_PEAK).toBeGreaterThan(normalPeak);

  savePetSize("normal");
  expect(runner.RUNNER_SIZE).toBe(Math.round(43 * 1.56));
  expect(game.GAME_JUMP_PEAK).toBeCloseTo(normalPeak);
});
