// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ApprovalDecision, HarnessEvent } from "../../../integrations/harness/core/types";
import {
  awaitProxyVerdict,
  raiseProxyCard,
  requestDetail,
  settleProxyCard,
  usesProxyReview,
  verdictDecision,
  watchOwnerConsole,
} from "../../memory/model/proxyReview";
import type { HarnessId, RuntimeMode } from "./session";

type Requested = Extract<HarnessEvent, { type: "approval.requested" }>;
type Resolved = Extract<HarnessEvent, { type: "approval.resolved" }>;

interface ReviewedSession {
  harness: HarnessId;
  runtimeMode: RuntimeMode;
  cwd: string;
}

interface Review {
  token: string | null;
  /** The request was answered (by the proxy, the owner, or a cancel) — stop waiting. */
  closed: boolean;
  answeredByProxy: boolean;
}

export interface ProxyReviewerDeps {
  getSession: (sessionId: string) => ReviewedSession | null;
  respond: (sessionId: string, requestId: number, decision: ApprovalDecision) => void;
  raise?: typeof raiseProxyCard;
  wait?: typeof awaitProxyVerdict;
  settle?: typeof settleProxyCard;
  watch?: () => void;
  /**
   * The request is the owner's after all: the proxy escalated it (`why` is its
   * reason), or the engine declined the card or could not be reached.
   */
  onOwnerDecides?: (sessionId: string, event: Requested, why?: string) => void;
}

/**
 * Hands the permission requests of Auto sessions on Claude, Codex and
 * Antigravity to the Incord proxy, and answers them with its verdict. The
 * owner's own prompt stays up the whole time: an escalated card, a verdict the
 * CLI cannot act on, or an engine that cannot be reached all leave the request
 * for the owner, and nothing is ever allowed by default.
 */
export function createProxyReviewer(deps: ProxyReviewerDeps) {
  const raise = deps.raise ?? raiseProxyCard;
  const wait = deps.wait ?? awaitProxyVerdict;
  const settle = deps.settle ?? settleProxyCard;
  const watch = deps.watch ?? watchOwnerConsole;
  const reviews = new Map<string, Review>();
  const key = (sessionId: string, requestId: number) => `${sessionId}:${requestId}`;

  const review = async (sessionId: string, event: Requested, entry: Review, session: ReviewedSession) => {
    const toOwner = (why?: string) => {
      if (!entry.closed) deps.onOwnerDecides?.(sessionId, event, why);
    };
    try {
      const token = await raise({
        title: event.title,
        detail: requestDetail(event.title, event.kind, event.preview),
        project: session.cwd,
      });
      if (!token) return toOwner();
      if (entry.closed) return;
      entry.token = token;
      while (!entry.closed) {
        const verdict = await wait(token);
        if (entry.closed) return;
        if (!verdict) continue;
        const decision = verdictDecision(verdict.verb);
        if (!decision) return toOwner(verdict.reason || verdict.note || undefined);
        entry.answeredByProxy = true;
        deps.respond(sessionId, event.requestId, decision);
        return;
      }
    } catch {
      // The engine could not be reached or the card expired: the owner's prompt answers it.
      toOwner();
    }
  };

  return {
    onRequested(sessionId: string, event: Requested) {
      const session = deps.getSession(sessionId);
      if (!session || !usesProxyReview(session.harness, session.runtimeMode)) return;
      watch();
      const entry: Review = { token: null, closed: false, answeredByProxy: false };
      reviews.set(key(sessionId, event.requestId), entry);
      void review(sessionId, event, entry, session);
    },
    onResolved(sessionId: string, event: Resolved) {
      const k = key(sessionId, event.requestId);
      const entry = reviews.get(k);
      if (!entry) return;
      reviews.delete(k);
      entry.closed = true;
      // The owner answered first: close the card too, so the console does not keep asking.
      if (!entry.answeredByProxy && entry.token && event.decision !== "cancelled") {
        void settle(entry.token, event.decision).catch(() => undefined);
      }
    },
  };
}
