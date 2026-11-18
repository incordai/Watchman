// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { OwnerCard } from "../../memory/model/ownerConsole";
import { sessionDisplayTitle, type Session } from "../../sessions/model/session";

/**
 * Where a decision card came from, for the line on it and the click on its title (the owner,
 * 2026-11-14: a question's card says which session and project it is from, and its title opens the
 * chat).
 */
export type CardOrigin = {
  /** The Watchman session's own id, for opening its chat. */
  sessionId: string;
  /** What the sidebar calls it. */
  title: string;
};

/**
 * The Watchman session a card belongs to, by the agent CLI's session id the engine kept on it (a
 * session's `providerSessionId`: guard cards and the cards of a reply's question carry it).
 * Undefined for a card with none, or from an agent that is not a Watchman session here.
 */
export function cardOrigin(card: Pick<OwnerCard, "sessionId">, sessions: readonly Session[]): CardOrigin | undefined {
  if (!card.sessionId) return undefined;
  const session = sessions.find((candidate) => candidate.providerSessionId === card.sessionId);
  return session ? { sessionId: session.id, title: sessionDisplayTitle(session.title, session.harness) } : undefined;
}
