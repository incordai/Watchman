// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Which game each session's empty pane is playing right now, for display only.
 * Written by the strip (`ui/TerminalGridBackground.tsx`) as play starts and
 * stops; read by the tab bar (`app/shell/TitleBar.tsx`), which names the game
 * in that session's tab. Nothing here is saved: the session keeps its title.
 */
export type PlayingGame = { id: string; label: string };

const playing = new Map<string, PlayingGame>();
const listeners = new Set<() => void>();

/** Marks `sessionId` as playing `game`, or as not playing when `game` is null. */
export function setPlayingGame(sessionId: string, game: PlayingGame | null): void {
  const current = playing.get(sessionId);
  if (game ? current?.id === game.id && current.label === game.label : !current) return;
  if (game) playing.set(sessionId, { id: game.id, label: game.label });
  else playing.delete(sessionId);
  for (const listener of listeners) listener();
}

/**
 * The game played in the first of `sessionIds` that is playing one. The same
 * object comes back until that changes, so it is a stable store snapshot.
 */
export function playingGameIn(sessionIds: readonly string[] | undefined): PlayingGame | null {
  for (const id of sessionIds ?? []) {
    const game = playing.get(id);
    if (game) return game;
  }
  return null;
}

export function subscribePlayingGames(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
