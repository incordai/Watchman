// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * WHICH SESSIONS THE OWNER CLOSED THE ORCHESTRATOR IN (the owner, 2026-11-25: "on by default, but when the user closes
 * it, why does it keep the mode on"). The Orchestrator is every session's default mode (`submitMode.ts`); closing it
 * (its pill's X, or its row in the + menu) holds for that session until the owner picks it again. It used to live in
 * the composer's own state, which a tab switch (`enabled` false) and every remount (the empty screen's composer
 * giving way to the docked one after the first message) set back to on. Kept here per session, and in localStorage so
 * a restart keeps it too. Read and written by `ui/Composer.tsx`.
 */

const KEY = "watchman.orchestratorClosed";

const closed = new Set<string>(load());
const listeners = new Set<() => void>();
/** Who is told WHICH session the owner just closed it in: App.tsx, which hands that chat off (`handoff.ts` withOrchestratorClosed). */
const closers = new Set<(sessionId: string) => void>();

function load(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function save(): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify([...closed]));
  } catch {
    // Storage may be unavailable (a private window, a test): the in-memory set still holds for this run.
  }
}

/** Whether the owner closed the Orchestrator in `sessionId`. */
export function isOrchestratorClosed(sessionId: string): boolean {
  return closed.has(sessionId);
}

/** Close the Orchestrator in `sessionId` (`true`) or put it back on (`false`); every listener hears it. */
export function setOrchestratorClosed(sessionId: string, value: boolean): void {
  if (!sessionId || closed.has(sessionId) === value) return;
  if (value) closed.add(sessionId);
  else closed.delete(sessionId);
  save();
  listeners.forEach((listener) => listener());
  if (value) closers.forEach((closer) => closer(sessionId));
}

/** Hear each close as it happens, with its session; returns the unsubscribe. */
export function onOrchestratorClosed(closer: (sessionId: string) => void): () => void {
  closers.add(closer);
  return () => closers.delete(closer);
}

/** Hear every change, for `useSyncExternalStore`; returns the unsubscribe. */
export function subscribeOrchestratorClosed(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: forget every session. */
export function resetOrchestratorClosed(): void {
  closed.clear();
  save();
}
