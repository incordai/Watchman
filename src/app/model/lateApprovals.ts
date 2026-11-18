// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { OwnerCard } from "../../features/memory/model/ownerConsole";
import { decidedMark, type PromptMark } from "../../features/sessions/model/promptOrigin";
import { sessionDraftBlock, type Session } from "../../features/sessions/model/session";

/*
 * Late approvals: the owner approved a guarded action after the agent's own
 * pre-tool wait (~300 s) ran out, so the agent stopped without it. The engine
 * cannot tell whether that agent's turn is over; Watchman can (`Session.busy`),
 * so Watchman hands the approval over by sending the agent one message. A
 * refusal sends nothing: the engine delivers it at the agent's next prompt.
 *
 * The approval has ONE delivery, competed for by Watchman and the agent's own
 * next prompt (`api/owner.rs` post_owner_delivered). Watchman claims it first
 * and resumes only on a won claim, so the agent is never told twice; every
 * check that could stop the resume runs BEFORE the claim, so a claim is never
 * spent on a session that cannot take the message.
 *
 * Driven by App.tsx (a poll while the app runs). Sibling path that sends a
 * prompt to an existing session for someone else: App.tsx's app-request
 * `send`, whose refusals (busy, a draft, an orchestration worker) these mirror.
 */

/**
 * The prompt that hands an approval to its agent, naming who gave it as the
 * card records it (`decided_by`): the owner (2026-10-23) was told "the owner
 * approved it" for what the proxy had decided.
 */
export function lateApprovalPrompt(card: Pick<OwnerCard, "title" | "decidedBy" | "detail">): string {
  const what = card.title.trim() || "the action you were waiting on";
  const approved =
    card.decidedBy === "owner"
      ? "The owner approved it"
      : card.decidedBy === "proxy"
        ? "Your proxy approved it"
        : "It was approved";
  const action = approvedAction(card.detail);
  if (!action) return `${approved} after you stopped waiting: ${what}. Go ahead and do it now, then carry on with the task.`;
  // The action itself (the live test, 2026-11-18): the agent may be a fresh thread that never saw the card, and
  // a title alone ("Guard blocked (Rule 12)") did not say which file or what change.
  return (
    `${approved} after you stopped waiting: ${what}.\n` +
    `The approved action, as the card showed it:\n${action}\n` +
    "If it was already done another way, or is no longer needed, say so and do nothing. Otherwise do exactly this now, then carry on with the task."
  );
}

/** The longest part of a card's detail a late approval repeats; the rest is cut and marked. */
const ACTION_CHARS = 2_000;

/**
 * The action a guard card asked about, from its detail (`command:` and the change): without the engine's own
 * `project:`, `session:` and `agent:` lines and the card's Approve/Dismiss footer, at most ACTION_CHARS. "" when
 * nothing is left.
 */
export function approvedAction(detail: string): string {
  const kept = detail
    .split("\n")
    .filter((line) => !/^(project|session|agent):\s/.test(line) && !/^Approve = /.test(line))
    .join("\n")
    .trim();
  return kept.length > ACTION_CHARS ? `${kept.slice(0, ACTION_CHARS)}\n[cut]` : kept;
}

/** The request id the resume prompt is sent under, so a second send is recognised. */
export const lateApprovalRequestId = (token: string) => `late-approval:${token}`;

/**
 * The approvals to hand over now: approved guard or allow-always cards armed
 * on this machine and not yet delivered, whose agent's own wait is over (until
 * then the waiting agent receives the verdict itself), with the agent named.
 */
export function awaitingApprovals(cards: readonly OwnerCard[], nowSecs: number): OwnerCard[] {
  return cards.filter(
    (card) =>
      (card.source === "guard" || card.source === "standing") &&
      card.verb === "approve" &&
      card.delivery === "awaiting" &&
      card.waitUntil !== null &&
      card.waitUntil < nowSecs &&
      card.sessionId !== "" &&
      card.token !== "",
  );
}

/** Why a session cannot take the message right now; null when it can. */
export function resumeBlocker(
  session: Pick<Session, "busy" | "blocks" | "worktreeRemoved" | "orchestrationLeadId">,
): string | null {
  if (session.worktreeRemoved) return "its worktree was removed";
  if (session.orchestrationLeadId) return "it is an orchestration worker";
  if (session.busy) return "it is still working";
  if (sessionDraftBlock(session)) return "it has an unsent draft";
  return null;
}

export interface LateApprovalDeps {
  fetchDecided: () => Promise<OwnerCard[]>;
  /** The Watchman session id whose agent is the card's `sessionId`, if any here. */
  findSession: (card: OwnerCard) => Promise<string | null>;
  /** Loads the session so it can be sent to (App.tsx ensureOpenSession). */
  openSession: (id: string) => Promise<Session | null>;
  /** Takes the approval's single delivery; true only when Watchman won it. */
  claim: (token: string) => Promise<boolean>;
  /** `mark` says who approved, for the session event log. */
  submit: (id: string, prompt: string, requestId: string, mark: PromptMark) => boolean | Promise<boolean>;
  /** Said to the owner when a won claim could not be sent, so the approval is not lost silently. */
  report: (problem: string) => void;
  nowSecs: () => number;
}

/**
 * One pass over the decided cards. A card whose session is busy, missing or
 * holding a draft is left for a later pass; a claim, once answered either
 * way, is final for that card (lost means the agent's prompt delivered it).
 * Overlapping passes are skipped. Returns the tokens it resumed.
 */
export function createLateApprovalResumer(deps: LateApprovalDeps) {
  const settled = new Set<string>();
  let running = false;

  return async function resumeLateApprovals(): Promise<string[]> {
    if (running) return [];
    running = true;
    const resumed: string[] = [];
    try {
      const cards = awaitingApprovals(await deps.fetchDecided(), deps.nowSecs());
      for (const card of cards) {
        if (settled.has(card.token)) continue;
        const id = await deps.findSession(card);
        if (!id) continue;
        const session = await deps.openSession(id);
        if (!session || resumeBlocker(session)) continue;
        const requestId = lateApprovalRequestId(card.token);
        if (session.blocks.some((block) => block.appRequestId === requestId)) {
          settled.add(card.token);
          continue;
        }
        const won = await deps.claim(card.token);
        settled.add(card.token);
        if (!won) continue;
        const accepted = await deps.submit(id, lateApprovalPrompt(card), requestId, decidedMark(card.decidedBy));
        if (accepted) resumed.push(card.token);
        else
          deps.report(
            `You approved "${card.title || "an action"}" after the agent stopped, but Watchman could not resume it. Tell the agent to go ahead.`,
          );
      }
    } finally {
      running = false;
    }
    return resumed;
  };
}
