// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * THE ORCHESTRATOR INTRO (the owner, 2026-11-23): a new, empty session plays the website's Watchman Orchestrator
 * deck in its greeting spot, like a short video with its recorded voice, and it goes away for good in that session
 * the moment the user starts the chat (types in a field, opens hands-free voice, or sends). These are its rules.
 *
 * Shown by `ui/OrchestratorIntro.tsx`, placed by `sessions/ui/EmptySession.tsx`. The deck itself is
 * `decks/orchestrator.deck.json` and `decks/orchestrator.cues.json`, copied from the website's
 * `src/decks/watchman-orchestrator`, with its voice in `public/decks/watchman-orchestrator/<slide>.mp3`;
 * played by `ui/SpokenDeck.tsx`. Sibling: `ui/ExplainDeck.tsx`, the card an agent's explain call plays.
 */

/** Where the deck's recorded voice is served from (Watchman's own public folder, never the website). */
export const INTRO_VOICE_DIR = "/decks/watchman-orchestrator";

const MUTED_KEY = "watchman.orchestratorIntro.muted";

/** Sessions whose intro was dismissed, finished or overtaken by the chat: it never plays there again. */
const done = new Set<string>();

/** Who is told when a session's intro ends: `ui/OrchestratorIntro.tsx`, so a skip or a close made elsewhere hides it. */
const listeners = new Set<() => void>();

/** Whether the intro has already ended in `sessionId`. */
export const introDone = (sessionId: string): boolean => done.has(sessionId);

/**
 * The intro ended in `sessionId`: skipped, finished, the user started the chat, or the user closed the orchestrator
 * (the owner, 2026-11-25: closing it leaves the normal greeting; `sessions/ui/Composer.tsx` calls this when the
 * orchestrator is taken off). Every listener hears it.
 */
export function markIntroDone(sessionId: string): void {
  if (!sessionId || done.has(sessionId)) return;
  done.add(sessionId);
  listeners.forEach((listener) => listener());
}

/** Hear every intro that ends, for `useSyncExternalStore`; returns the unsubscribe. */
export function subscribeIntroDone(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: forget every session. */
export function resetIntroSessions(): void {
  done.clear();
}

/**
 * Whether the intro shows: a session that has not had it yet, while the user has not started the chat and
 * hands-free voice is closed (it would talk over the character).
 */
export function showsIntro(sessionId: string | undefined, facts: { started: boolean; handsFree: boolean }): boolean {
  if (!sessionId || introDone(sessionId)) return false;
  return !facts.started && !facts.handsFree;
}

/**
 * A key press that starts the chat: one typed into a text field, a text area or an editable element.
 * Keys pressed elsewhere (the deck's own controls, shortcuts on the page) leave the intro playing.
 */
export function startsTheChat(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest("textarea, input, [contenteditable='true']") !== null;
}

/** Whether the intro plays without sound, as the owner last chose (one choice for the whole app). */
export function loadIntroMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTED_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveIntroMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(MUTED_KEY, muted ? "1" : "0");
  } catch {
    // Storage refused (a private window): the choice holds for this run only.
  }
}
