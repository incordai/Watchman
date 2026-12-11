// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import type { ApprovalDecision } from "../../../integrations/harness";
import type { OwnerCard } from "../../memory/model/ownerConsole";

/*
 * SINGLE-SOURCE INLINE CARD REGISTRY (the owner, 2026-12-10):
 * Prevents duplicate popups across open terminal/session panes, open ProxyChat,
 * and the floating NoticeStack:
 *   - While a desktop SessionPane is visible on screen, it claims its `sessionId`
 *     and renders its pending tool approval, question, and matching guard/proxy
 *     DecisionCards inline above its composer; NoticeStack suppresses those same
 *     cards while claimed so they never duplicate.
 *   - While ProxyChat's `ProxyWaitingSection` is mounted, it claims its visible
 *     card tokens so IncordCardToasts never floats a duplicate over ProxyChat.
 *   - When the session is closed, switched away, or Watchman is minimized to the
 *     MiniBar, the claim drops and the card shows once in the floating popup (plus
 *     mobile notification).
 */

export interface InlineDecisionEntry {
  card: OwnerCard;
  proxyWatching: boolean;
  onDone: () => void;
  onExpired: () => void;
}

type ApprovalHandler = (sessionId: string, requestId: number, decision: ApprovalDecision) => void;

const tokenOwners = new Map<string, Set<string>>();
const sessionOwners = new Map<string, string>();
let decisionEntries: readonly InlineDecisionEntry[] = [];
let approvalHandler: ApprovalHandler | null = null;
let version = 0;
const listeners = new Set<() => void>();

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeInlineClaims(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function inlineClaimsVersion(): number {
  return version;
}

/** Claim a set of OwnerCard tokens as currently rendered inline by `ownerId`. */
export function claimInlineTokens(ownerId: string, tokens: readonly string[]): void {
  const next = new Set(tokens);
  const prev = tokenOwners.get(ownerId);
  if (prev && prev.size === next.size && [...prev].every((t) => next.has(t))) return;
  if (next.size === 0) {
    if (!tokenOwners.delete(ownerId)) return;
  } else {
    tokenOwners.set(ownerId, next);
  }
  notify();
}

/** Release all inline card token claims held by `ownerId`. */
export function releaseInlineTokens(ownerId: string): void {
  if (tokenOwners.delete(ownerId)) notify();
}

/** Whether `token` is currently rendered inline by any mounted view (e.g. ProxyChat or SessionPane). */
export function isTokenClaimedInline(token: string): boolean {
  for (const set of tokenOwners.values()) {
    if (set.has(token)) return true;
  }
  return false;
}

/** Claim `sessionId` as currently open & visible inline on desktop by `ownerId`. */
export function claimInlineSession(ownerId: string, sessionId: string): void {
  if (sessionOwners.get(ownerId) === sessionId) return;
  sessionOwners.set(ownerId, sessionId);
  notify();
}

/** Release `ownerId`'s inline session claim. */
export function releaseInlineSession(ownerId: string): void {
  if (sessionOwners.delete(ownerId)) notify();
}

/** Whether `sessionId` is currently open & visible inline on desktop. */
export function isSessionClaimedInline(sessionId: string): boolean {
  for (const claimed of sessionOwners.values()) {
    if (claimed === sessionId) return true;
  }
  return false;
}

/** Publish the live pending decision cards owned by `IncordCardToasts` so open sessions can render theirs inline. */
export function publishInlineDecisionCards(entries: readonly InlineDecisionEntry[]): void {
  const same =
    entries.length === decisionEntries.length &&
    entries.every(
      (e, i) =>
        e.card.token === decisionEntries[i]?.card.token &&
        e.proxyWatching === decisionEntries[i]?.proxyWatching &&
        e.card.proxyNote === decisionEntries[i]?.card.proxyNote &&
        e.card.proxyReviewed === decisionEntries[i]?.card.proxyReviewed,
    );
  if (same) return;
  decisionEntries = entries;
  notify();
}

/** Pending decision cards belonging to `providerSessionId`. */
export function useSessionDecisionCards(providerSessionId: string | undefined): readonly InlineDecisionEntry[] {
  useSyncExternalStore(subscribeInlineClaims, inlineClaimsVersion, inlineClaimsVersion);
  if (!providerSessionId) return EMPTY_ENTRIES;
  const matched = decisionEntries.filter((e) => e.card.sessionId === providerSessionId);
  return matched.length > 0 ? matched : EMPTY_ENTRIES;
}

const EMPTY_ENTRIES: readonly InlineDecisionEntry[] = [];

/** Wire the workspace's approval handler so inline session approval cards answer directly. */
export function setInlineApprovalHandler(handler: ApprovalHandler | null): void {
  approvalHandler = handler;
}

export function answerInlineApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
): void {
  approvalHandler?.(sessionId, requestId, decision);
}

/** For unit tests only. */
export function resetInlineClaimsForTests(): void {
  tokenOwners.clear();
  sessionOwners.clear();
  decisionEntries = [];
  approvalHandler = null;
  notify();
}
