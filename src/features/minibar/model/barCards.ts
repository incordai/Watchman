// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { BarCard, BarReply, MinibarAnswer } from "./minibar";

/*
 * Incord's decision cards and the proxy's replies as the workspace window
 * shows them, kept for the floating bar. Published by
 * `notifications/ui/IncordCardToasts.tsx`, which owns them (loading, the
 * owner's per-project switches, the proxy's setup); read by
 * `hooks/useMinimizeToBar.ts`, which sends them to the bar with the sessions'
 * own asks, and hands back what the bar did with them (`applyBarCardAnswer`).
 * A plain store rather than React state, so a change reaches the bar without
 * rendering the whole workspace.
 */

export type BarCards = { cards: BarCard[]; replies: BarReply[] };

/** What the cards' owner does when the bar answered a card or dismissed a reply. */
export type BarCardHandlers = {
  onCardDone: (token: string) => void;
  onReplyDismissed: (id: string) => void;
};

const EMPTY: BarCards = { cards: [], replies: [] };

let shown: BarCards = EMPTY;
let shownKey = JSON.stringify(EMPTY);
let handlers: BarCardHandlers | null = null;
const listeners = new Set<() => void>();

export function barCards(): BarCards {
  return shown;
}

/** Replaces what the bar shows; listeners hear only a real change. */
export function publishBarCards(next: BarCards) {
  const key = JSON.stringify(next);
  if (key === shownKey) return;
  shown = next;
  shownKey = key;
  for (const listener of listeners) listener();
}

export function subscribeBarCards(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Set by the cards' owner while it is mounted; null when it goes. */
export function setBarCardHandlers(next: BarCardHandlers | null) {
  handlers = next;
}

/** Applies the bar's answer to a card or a reply. */
export function applyBarCardAnswer(answer: Extract<MinibarAnswer, { kind: "card-done" | "reply-dismissed" }>) {
  if (answer.kind === "card-done") handlers?.onCardDone(answer.token);
  else handlers?.onReplyDismissed(answer.id);
}
