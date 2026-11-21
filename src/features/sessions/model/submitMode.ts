// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Session, TurnIntent } from "./session";

/*
 * Orchestrator is every session's default mode (the owner, 2026-11-20: "every session, old and new,
 * starts in orchestrator mode"). The session composer (`ui/Composer.tsx`) shows its pill selected and
 * sends a message with no other mode chosen as `intent: "orchestrate"` with `modeDefault: true`
 * (`ComposerTurnOptions`). `useSubmitSession.ts` asks `resolveSubmitMode` what that message becomes,
 * because only it knows whether the session is already inside an orchestration run or waiting on an
 * answer; there the default steps aside and the message goes as it did before, a plain turn.
 */

/** Why a message went the way it did: the last field of the `session.submit` log line. */
export type SubmitReason =
  /** Nothing chosen: the Orchestrator default applied. */
  | "default"
  /** The owner chose the mode (a plain agent, plan, operator, /orchestrator typed, build). */
  | "chosen"
  /** The default stepped aside: the session leads or works in an orchestration run. */
  | "in-run"
  /** The default stepped aside: the message answers a pending question, proposal, plan or Inbox ask. */
  | "answer"
  /** The default stepped aside: the agent is mid-turn, so the message steers or queues behind that turn. */
  | "busy"
  /** A /btw side question: it never starts a turn of the session (`BtwSheet.tsx`). */
  | "btw"
  /** Watchman sent it on its own (a continue, a queued turn, a heartbeat): the default is the owner's. */
  | "auto";

export type SubmitMode = { intent: TurnIntent; reason: SubmitReason };

/**
 * Whether the session's last turn is waiting on the owner: a question card (`pendingQuestion`), a
 * reply that ends by asking (`replyQuestion.ts`, the card `replyAsks.ts` raises), an orchestration
 * proposal not yet approved, or a plan not yet built. A message typed then is the answer.
 */
export function awaitsOwnerAnswer(
  session: Pick<Session, "busy" | "blocks" | "pendingQuestion">,
  replyAsked: boolean,
): boolean {
  if (session.pendingQuestion != null || replyAsked) return true;
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i]!;
    // The owner already wrote since: whatever stood open was answered or left behind.
    if (block.role === "user") return false;
    const proposal = block.orchestration?.status;
    if (proposal === "planning" || proposal === "ready" || proposal === "starting") return true;
    if (block.role === "plan" && block.plan?.status === "ready") return true;
  }
  return false;
}

/**
 * What a submitted message becomes. `requested` is the intent the caller asked for; `modeDefault` is
 * set only by the session composer when the owner chose no mode of the message. Called by
 * `useSubmitSession.ts` for every submit; the sibling rules it keeps live there (an explicit
 * `/orchestrator` inside a run is refused, `/operator` outside a run only).
 */
export function resolveSubmitMode(input: {
  requested: TurnIntent;
  modeDefault: boolean;
  /** Left out for a turn Watchman sent on its own. */
  fromOwner: boolean;
  session: Pick<Session, "busy" | "blocks" | "pendingQuestion" | "orchestrationLeadId" | "inboxAsk">;
  /** The session leads a run that is active or paused, or works a task of one. */
  inRun: boolean;
  /** `pendingReplyQuestion(session)` found a question ending the last reply. */
  replyAsked: boolean;
}): SubmitMode {
  const { requested, modeDefault, fromOwner, session } = input;
  if (!modeDefault) {
    if (!fromOwner) return { intent: requested, reason: "auto" };
    if (session.inboxAsk) return { intent: requested, reason: "answer" };
    if (session.orchestrationLeadId || input.inRun) return { intent: requested, reason: "in-run" };
    return { intent: requested, reason: "chosen" };
  }
  if (session.inboxAsk) return { intent: "default", reason: "answer" };
  if (session.orchestrationLeadId || input.inRun) return { intent: "default", reason: "in-run" };
  if (awaitsOwnerAnswer(session, input.replyAsked)) return { intent: "default", reason: "answer" };
  // A word to the agent that is working (steer, or queued behind its turn) is not a new request to plan.
  if (session.busy) return { intent: "default", reason: "busy" };
  return { intent: "orchestrate", reason: "default" };
}

/** The same line for a /btw side question, which `useBtwThreads.ts` sends and never starts a run or a turn. */
export function btwLogLine(sessionId: string): { event: string; detail: string } {
  return { event: "session.submit", detail: `session=${sessionId} mode=btw reason=btw` };
}

/** The `session.submit` line `useSubmitSession.ts` writes once per submit (`shared/appLog.ts`). */
export function submitLogLine(sessionId: string, mode: SubmitMode, stage?: string): { event: string; detail: string } {
  return {
    event: "session.submit",
    // `stage=` only when the owner picked an Orchestrator stage for this message (`orchestrationStage.ts`).
    detail: `session=${sessionId} mode=${mode.intent} reason=${mode.reason}${stage ? ` stage=${stage}` : ""}`,
  };
}
