// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Window } from "@tauri-apps/api/window";
import { isWebClient } from "../../../platform/web/mode";

/**
 * The game window (`src-tauri/src/game_window.rs`, `game.html`) as the
 * workspace windows see it. The detach button in the game bar
 * (`terminal/ui/TerminalGridBackground.tsx`) opens it; while it is open the
 * empty-session strip (`sessions/ui/EmptySession.tsx`) steps aside, so one
 * game never runs in two windows against the same save.
 */
export const GAME_WINDOW_LABEL = "game";
/** Sent by Rust to every window when the game window opens or comes forward. */
export const GAME_WINDOW_OPENED = "game-window:open";
/** Sent by Rust to every window once the game window is destroyed, however it closed. */
export const GAME_WINDOW_CLOSED = "game-window:closed";
/** Sent by Rust to the game window alone: switch to the game in the payload. */
export const GAME_WINDOW_SHOW = "game-window:show";

let open = false;
let watching = false;
/** Bumped by every event, so a slower first probe never overrules one. */
let heard = 0;
const listeners = new Set<() => void>();

function setOpen(next: boolean) {
  if (open === next) return;
  open = next;
  for (const listener of listeners) listener();
}

function watch() {
  // A browser on the bridge has no windows to open; the strip stays as it is.
  if (watching || isWebClient()) return;
  watching = true;
  void listen(GAME_WINDOW_OPENED, () => {
    heard++;
    setOpen(true);
  }).catch(() => undefined);
  void listen(GAME_WINDOW_CLOSED, () => {
    heard++;
    setOpen(false);
  }).catch(() => undefined);
  // A window opened while the game window is already up hears no event for it.
  const before = heard;
  void Window.getByLabel(GAME_WINDOW_LABEL)
    .then((window) => {
      if (heard === before) setOpen(window != null);
    })
    .catch(() => undefined);
}

/** Whether the game window is open, as last heard. */
export function isGameWindowOpen(): boolean {
  return open;
}

/** Calls `listener` whenever the game window opens or closes. */
export function subscribeGameWindow(listener: () => void): () => void {
  watch();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens the game window on `game` (an id from `terminal/arcade/gridGames.ts`, or "code"). */
export function openGameWindow(game: string): Promise<void> {
  return invoke("open_game_window", { game });
}

/**
 * Closes the game window; its page saves the game as it goes
 * (`game-window/ui/GameWindow.tsx`), and the strips come back on the
 * closed event.
 */
export async function closeGameWindow(): Promise<void> {
  const window = await Window.getByLabel(GAME_WINDOW_LABEL);
  await window?.close();
}
