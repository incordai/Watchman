// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Block, Session } from "../../sessions/model/session";
import { toolCallLabel } from "../../sessions/model/transcriptActivity";
import { displayPath } from "../../../shared/lib/paths";

/**
 * What a tool waiting on an approval is about, for the line under its name on
 * the cards: the file it touches (relative to the project), the search or
 * command it runs, then the tool's own detail, each once. Read by the in-app
 * card (`sessions/ui/ApprovalToasts.tsx`) and the floating bar's
 * (`minibar/hooks/useMinimizeToBar.ts` barAsks). The approval event carries
 * the file in its preview (`harness/core/apply.ts` attachApproval merges it),
 * while the tool's `detail` may not have arrived yet: the cards showed only
 * "Edit" (Ravi, 2026-11-02), since an Edit's label never names its file
 * (`harness/core/preview.ts` composeToolTitle).
 */
export function approvalSubject(block: Block | undefined, cwd?: string): string | undefined {
  const preview = block?.tool?.preview;
  const lines: string[] = [];
  const add = (line: string | undefined) => {
    const text = line?.trim();
    if (text && !lines.includes(text)) lines.push(text);
  };
  add(preview?.path ? displayPath(preview.path, cwd) : preview?.fileName);
  add(preview?.query);
  add(block?.tool?.detail);
  return lines.length > 0 ? lines.join("\n") : undefined;
}

export type PendingApprovalNotice = {
  sessionId: string;
  requestId: number;
  label: string;
  kind: "approval" | "question";
  block?: Block;
};

/** The session's parked clarifying question, if any. */
function pendingQuestionNotice(session: Session): PendingApprovalNotice | null {
  if (!session.pendingQuestion) return null;
  return {
    sessionId: session.id,
    requestId: session.pendingQuestion.requestId,
    label:
      session.pendingQuestion.title ||
      session.pendingQuestion.questions[0]?.prompt ||
      "Question",
    kind: "question",
  };
}

/** The latest tool call in the session still waiting for an allow or deny, if any. */
function pendingToolApproval(session: Session): PendingApprovalNotice | null {
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i];
    if (!block.approval || block.approval.decided) continue;
    return {
      sessionId: session.id,
      requestId: block.approval.requestId,
      label: toolCallLabel(block, session.cwd),
      kind: "approval",
      block,
    };
  }
  return null;
}

/**
 * Latest undecided approval or clarifying question in a session, if any.
 * Read by the orchestrators to tell a lead what its worker waits on
 * (`orchestration/model/orchestration.ts` pendingInput,
 * `orchestration/engine/engineOrchestrator.ts`).
 */
export function pendingApprovalForSession(
  session: Session,
): PendingApprovalNotice | null {
  return pendingQuestionNotice(session) ?? pendingToolApproval(session);
}

/**
 * The cards `sessions/ui/ApprovalToasts.tsx` shows, computed in `App.tsx`.
 *
 * A tool approval is always a card, whichever session asks and wherever it
 * is on screen: the card is the only place it is answered, since the
 * transcript shows the request read-only (`SessionPane.tsx` hands the
 * transcript no approval handler). It leaves when the request is decided —
 * from the card, by the proxy (`sessions/model/proxyReviewer.ts`), or from
 * another device — as each of those lands as `approval.resolved`
 * (`integrations/harness/core/apply.ts`). A session whose worktree was
 * removed can no longer act on an answer, so it gets none.
 *
 * A clarifying question, from any agent's question tool, is a card too, with
 * its options and a way to type an answer (`ApprovalToasts.tsx` holds the same
 * form as the transcript's `QuestionForm.tsx`), wherever the owner is: the
 * owner, 2026-11-14, "every question the agent asks should be in a popup
 * notification with multiple choice". Both read the session's one parked
 * question, so answering either closes the other. (It was a pointer only, and
 * only while that conversation was not the one being typed in.)
 *
 * An orchestrated worker answers to its lead, never to the user directly.
 *
 * With `questionPopups` off (Settings › Agents, "Agent questions as popup
 * cards") a question is answered in its transcript only; approvals stay cards.
 */
export function approvalNotices(
  sessions: Session[],
  options: { questionPopups?: boolean } = {},
): Array<PendingApprovalNotice & { session: Session }> {
  const questionPopups = options.questionPopups ?? true;
  const notices: Array<PendingApprovalNotice & { session: Session }> = [];
  for (const session of sessions) {
    if (session.orchestrationLeadId) continue;
    const question = questionPopups ? pendingQuestionNotice(session) : null;
    if (question && !session.inboxAsk) notices.push({ ...question, session });
    const approval = session.worktreeRemoved
      ? null
      : pendingToolApproval(session);
    if (approval) notices.push({ ...approval, session });
  }
  return notices;
}
