// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { GridArcade } from "./gridArcade";

/*
 * The grid games' saved play, kept on this machine so a game left with Escape,
 * "back to work", another session or a closed window carries on where it was.
 * One save per game (`GridGame.id` in `gridGames.ts`); what goes in it is the
 * game's own `GridArcade.snapshot` (`gridArcade.ts`), tagged with this file's
 * version so a save from an incompatible build is dropped, never misread.
 *
 * Written and read by `ui/TerminalGridBackground.tsx`: saved while playing and
 * on leaving, read on taking control, cleared by Restart and by a game over.
 */

const KEY_PREFIX = "watchman.arcadeSave.";
/** Bump when the saved envelope changes shape; older saves are then ignored. */
const SAVE_VERSION = 1;

export type ArcadeSave = {
  /** The game's snapshot, as it gave it. */
  state: unknown;
  score: number;
  lives: number;
  mode: string;
  savedAt: number;
};

function key(gameId: string): string {
  return `${KEY_PREFIX}${gameId}`;
}

/** The game's save, or null when there is none, it is unreadable, or from another version. */
export function loadArcadeSave(gameId: string): ArcadeSave | null {
  try {
    const raw = localStorage.getItem(key(gameId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const save = parsed as Record<string, unknown>;
    if (save.version !== SAVE_VERSION || save.state == null) return null;
    return {
      state: save.state,
      score: typeof save.score === "number" ? save.score : 0,
      lives: typeof save.lives === "number" ? save.lives : 0,
      mode: typeof save.mode === "string" ? save.mode : "mid",
      savedAt: typeof save.savedAt === "number" ? save.savedAt : 0,
    };
  } catch {
    return null;
  }
}

/** Keeps the game's play; a full or blocked storage leaves the previous save as it was. */
export function saveArcadeGame(gameId: string, save: Omit<ArcadeSave, "savedAt">, now = Date.now()): void {
  try {
    localStorage.setItem(key(gameId), JSON.stringify({ version: SAVE_VERSION, ...save, savedAt: now }));
  } catch {
    // Private mode or a full quota: the game simply isn't kept.
  }
}

/** Forgets the game's save (Restart, or the game ended). Other games' saves stay. */
export function clearArcadeSave(gameId: string): void {
  try {
    localStorage.removeItem(key(gameId));
  } catch {
    // Nothing to clear where storage is blocked.
  }
}

/**
 * Keeps the game being played: a game that ended loses its save, so the next
 * visit starts fresh; an idle board, or a game with no snapshot to give, keeps
 * whatever was saved before.
 */
export function keepArcadeGame(gameId: string, arcade: GridArcade): void {
  if (!arcade.controlled()) return;
  if (arcade.gameOver()) {
    clearArcadeSave(gameId);
    return;
  }
  const state = arcade.snapshot?.();
  if (state == null) return;
  saveArcadeGame(gameId, { state, score: arcade.score(), lives: arcade.lives(), mode: arcade.mode() });
}

/**
 * Puts `save` back into a game that has just taken control. True when it
 * resumed; a save the game cannot take is dropped, so it is not offered again.
 */
export function resumeArcadeGame(gameId: string, arcade: GridArcade, save: ArcadeSave | null): boolean {
  if (!save) return false;
  if (arcade.restore?.(save.state)) return true;
  clearArcadeSave(gameId);
  return false;
}
