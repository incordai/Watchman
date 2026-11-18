// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearArcadeSave,
  keepArcadeGame,
  loadArcadeSave,
  resumeArcadeGame,
  saveArcadeGame,
} from "./arcadeSaves";
import type { GridArcade } from "./gridArcade";

/** A game whose play is a counter: enough to save, end, and resume. */
function counterGame(opts: { restores?: boolean } = {}) {
  let player = false;
  let moves = 0;
  let over = false;
  const game = {
    takeControl() {
      if (player) return;
      player = true;
      moves = 0;
      over = false;
    },
    releaseControl() {
      player = false;
    },
    controlled: () => player,
    score: () => moves * 10,
    lives: () => 3,
    mode: () => "mid" as const,
    gameOver: () => over,
    snapshot: () => (player ? { moves } : null),
    restore(state: unknown) {
      if (opts.restores === false) return false;
      const saved = state as { moves?: unknown };
      if (typeof saved?.moves !== "number") return false;
      moves = saved.moves;
      return true;
    },
    play(n: number) {
      moves += n;
    },
    end() {
      over = true;
    },
    moves: () => moves,
  };
  return game as unknown as GridArcade & typeof game;
}

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("a game left mid-play", () => {
  it("is kept, and carries on from where it was when taken up again", () => {
    const left = counterGame();
    left.takeControl();
    left.play(7);
    keepArcadeGame("snake", left);
    left.releaseControl();

    const back = counterGame();
    back.takeControl();
    expect(resumeArcadeGame("snake", back, loadArcadeSave("snake"))).toBe(true);
    expect(back.moves()).toBe(7);
    expect(back.score()).toBe(70);
  });

  it("is not kept once it has ended, so the next visit starts fresh", () => {
    const game = counterGame();
    game.takeControl();
    game.play(3);
    keepArcadeGame("snake", game);
    game.end();
    keepArcadeGame("snake", game);
    expect(loadArcadeSave("snake")).toBeNull();
  });

  it("keeps the last save while the board is idle", () => {
    const game = counterGame();
    game.takeControl();
    game.play(4);
    keepArcadeGame("snake", game);
    game.releaseControl();
    keepArcadeGame("snake", game);
    expect(loadArcadeSave("snake")?.state).toEqual({ moves: 4 });
  });

  it("drops a save the game cannot take, so it is not offered again", () => {
    saveArcadeGame("chess", { state: { moves: 2 }, score: 20, lives: 3, mode: "mid" });
    const game = counterGame({ restores: false });
    game.takeControl();
    expect(resumeArcadeGame("chess", game, loadArcadeSave("chess"))).toBe(false);
    expect(loadArcadeSave("chess")).toBeNull();
  });
});

describe("restart", () => {
  it("drops only that game's save; every other game keeps its own", () => {
    saveArcadeGame("snake", { state: { moves: 5 }, score: 50, lives: 3, mode: "mid" });
    saveArcadeGame("chess", { state: { moves: 9 }, score: 90, lives: 3, mode: "hard" });
    clearArcadeSave("snake");
    expect(loadArcadeSave("snake")).toBeNull();
    expect(loadArcadeSave("chess")?.state).toEqual({ moves: 9 });
  });
});

describe("a save from elsewhere", () => {
  it("is ignored when it is unreadable or from another version", () => {
    localStorage.setItem("watchman.arcadeSave.snake", "{not json");
    expect(loadArcadeSave("snake")).toBeNull();
    localStorage.setItem("watchman.arcadeSave.snake", JSON.stringify({ version: 99, state: { moves: 1 } }));
    expect(loadArcadeSave("snake")).toBeNull();
  });
});
