// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Dispatch, SetStateAction } from "react";
import type { Session } from "../../features/sessions/model/session";
import {
  answerByMessage,
  questionReplyText,
  sameRequestId,
  type UserQuestionReply,
} from "../../features/sessions/model/userQuestion";
import {
  closeMessageCard,
  closePendingQuestion,
} from "../../integrations/harness/core/apply";

/**
 * Topic: question card reply fallback
 * A reply to a session's question card: from the owner (`useTurnControls.ts`
 * onQuestionReply) or from an orchestration lead for its worker
 * (`useOrchestrationHost.ts` answerQuestion). A card answered by message
 * (Codex's async questions) closes here (`apply.ts` closeMessageCard) and an
 * answer goes as the session's next turn through `send`; any other card tries
 * the live harness first (`respond`), and if the turn has already ended or the
 * app restarted (`respond() === false`), closes the orphaned card and sends
 * the owner's answer as the next message so Send never fails silently.
 */
export function replyToQuestion(
  session: Session,
  requestId: number,
  reply: UserQuestionReply,
  io: {
    setSessions: Dispatch<SetStateAction<Session[]>>;
    send: (text: string) => void;
    respond: () => boolean | void;
  },
): void {
  const close = () =>
    io.setSessions((prev) =>
      prev.map((entry) =>
        entry.id === session.id ? closeMessageCard(entry, reply.kind) : entry,
      ),
    );
  if (answerByMessage(session.pendingQuestion, requestId, reply, close, io.send)) return;
  if (io.respond() !== false) return;
  const prompt = session.pendingQuestion;
  if (!prompt || !sameRequestId(prompt.requestId, requestId)) return;
  io.setSessions((prev) =>
    prev.map((entry) =>
      entry.id === session.id ? closePendingQuestion(entry, reply.kind) : entry,
    ),
  );
  const text = questionReplyText(prompt.questions, reply);
  if (text) io.send(text);
}
