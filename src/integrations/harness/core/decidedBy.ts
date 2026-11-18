// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ApprovalDecider, PromptPart } from "./types";

/*
 * WHO DECIDED an approval or a question (the owner, 2026-11-12): the owner's own decision, the
 * proxy's, and one nobody named must reach the session event log
 * (`src-tauri/src/session_events.rs`) apart, because the proxy answers as the owner and memory
 * keeps both. The answer goes to the agent from the code that was waiting for it, after the
 * window's `respondApproval` / `respondQuestion` resolved the wait, so the decider is left here
 * by the one and taken by the other.
 *
 * Keyed by the provider's live record (a weak key, so a finished run leaves nothing behind) and
 * the request's id. Only a request that was pending is noted, and taking it removes it, so a
 * decision never marks another request that happens to reuse the id.
 */

const decided = new WeakMap<object, Map<number, ApprovalDecider>>();

/** Called where an answer resolves a pending request. Nobody named leaves nothing noted. */
export function noteDecidedBy(
  owner: object,
  requestId: number,
  decidedBy?: ApprovalDecider,
): void {
  if (!decidedBy) return;
  const known = decided.get(owner) ?? new Map<number, ApprovalDecider>();
  known.set(requestId, decidedBy);
  decided.set(owner, known);
}

/**
 * Called where the answer is written to the agent: the origin to send with it, or undefined
 * when nobody was named (an answer Watchman gave by its own rule, a cancelled request).
 */
export function takeDecidedBy(
  owner: object,
  requestId: number,
): PromptPart[] | undefined {
  const known = decided.get(owner);
  const who = known?.get(requestId);
  if (!who) return undefined;
  known?.delete(requestId);
  return [{ origin: who }];
}
