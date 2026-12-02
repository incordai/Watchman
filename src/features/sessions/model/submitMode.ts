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
  /** The default stepped aside: discussion, questions, research, or feasibility talk stay with the lead directly (no subagents). */
  | "talk"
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
 * TALK, QUESTIONS, RESEARCH & FEASIBILITY STAY WITH THE LEAD (the owner, 2026-12-01):
 * A conversational, analytical, or research request ("let's talk more", "check feasibility",
 * "why did it fail?", "research if we can do X", "explain this", "check the logs") must be
 * answered directly by the Lead in chat instead of spawning a multi-subagent proposal card.
 * Only explicit build/edit/execution requests (or an explicit `/orchestrator` / stage pick)
 * auto-trigger orchestration proposals.
 */
const EXPLICIT_NO_SUBAGENTS = /\b(do not|don't|dont|no)\s+(build|code|edit|change|start|spawn|run)\b|\b(just\s+(talk|chat|discuss|explain|check|answer|research)|talk\s+more|no\s+sub-?agents?)\b/i;

const BUILD_ACTION_VERB =
  /\b(build|implement|create|write|add|fix|refactor|migrate|update|upgrade|integrate|wire|ship|deploy|install|remove|delete|replace|rewrite|redesign|convert|generate|make\s+the\s+change|code\s+it|do\s+all|go\s+ahead\s+and\s+(?:build|fix|implement|do)|execute|run\s+workers?)\b/i;

const TALK_OR_RESEARCH_CUE =
  /\b(talk|chat|discuss|discussion|brainstorm|research|feasibility|feasible|analyze|analyse|analysis|investigate|explore|explain|describe|compare|comparison|pros?\s+and\s+cons?|trade-?offs?|opinion|thoughts?|what\s+do\s+you\s+think|tell\s+me|let'?s\s+talk|check\s+(?:the\s+)?(?:log|logs|if|whether|why|how|status)|look\s+(?:at|into)|review\s+(?:this|the)|audit|summarize|summarise|overview|elaborate|clarify|understand|how\s+does|how\s+do|how\s+can|why\s+is|why\s+did|why\s+does|what\s+is|what\s+are|what\s+work\s+is\s+left|can\s+we|could\s+we|should\s+we|would\s+it|is\s+it\s+possible)\b/i;

const SHORT_CHAT_ONLY = /^(?:hi|hello|hey|yo|ok|okay|thanks|thank you|yes|no|sure|cool|nice|got it|continue|go on|more|elaborate|why|how|what)\b[.!?]*$/i;

const LEAD_IN_TALK_OR_RESEARCH =
  /^(?:(?:please|ok|okay|hey|hi|so|now|first|before\s+we\s+\w+)\s+)*(?:let'?s\s+)?(?:talk|chat|discuss|brainstorm|research|analyze|analyse|investigate|explore|explain|describe|compare|check\s+(?:the\s+)?(?:log|logs|if|whether|why|how|status)|look\s+(?:at|into)|tell\s+me|what|why|how|can\s+we|could\s+we|should\s+we|would\s+it|is\s+it)\b/i;

export function isLeadTalkOrResearch(text: string | undefined): boolean {
  const trimmed = text?.trim() ?? "";
  if (!trimmed) return false;
  if (EXPLICIT_NO_SUBAGENTS.test(trimmed)) return true;
  if (SHORT_CHAT_ONLY.test(trimmed)) return true;
  // Leading inquiry/research/discussion intent wins even when the topic mentions a change ("research if we can remove X").
  if (LEAD_IN_TALK_OR_RESEARCH.test(trimmed) && !/\b(and\s+then\s+(?:build|implement|fix)|go\s+ahead\s+and\s+(?:build|fix|implement|do))\b/i.test(trimmed)) {
    return true;
  }
  const endsWithQuestion = trimmed.endsWith("?");
  const hasTalkCue = TALK_OR_RESEARCH_CUE.test(trimmed) || endsWithQuestion;
  if (!hasTalkCue) return false;
  // If the owner asked to talk/research/question WITHOUT asking to build/edit code, keep it on the Lead.
  return !BUILD_ACTION_VERB.test(trimmed);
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
  /** Raw text typed by the owner (used in default mode to keep talk/research on the Lead). */
  text?: string;
  /** Explicit orchestration stage button chosen by the owner (e.g. "build", "plan"). */
  stage?: string;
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
  // Talk, questions, research, and feasibility discussions belong directly to the Lead — not subagents.
  if (!input.stage && isLeadTalkOrResearch(input.text)) {
    return { intent: "default", reason: "talk" };
  }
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
