// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Dispatch, SetStateAction } from "react";
import type { Session } from "../../features/sessions/model/session";
import {
  answerByMessage,
  type UserQuestionReply,
} from "../../features/sessions/model/userQuestion";
import { closeMessageCard } from "../../integrations/harness/core/apply";

/**
 * A reply to a session's question card: from the owner (`useTurnControls.ts`
 * onQuestionReply) or from an orchestration lead for its worker
 * (`useOrchestrationHost.ts` answerQuestion). A card answered by message
 * (Codex's async questions) closes here (`apply.ts` closeMessageCard) and an
 * answer goes as the session's next turn through `send`, which each caller
 * points at its own send path; any other card is answered by the harness
 * through `respond` (`registry.ts` respondHarnessQuestion).
 */
export function replyToQuestion(
  session: Session,
  requestId: number,
  reply: UserQuestionReply,
  io: {
    setSessions: Dispatch<SetStateAction<Session[]>>;
    send: (text: string) => void;
    respond: () => void;
  },
): void {
  const close = () =>
    io.setSessions((prev) =>
      prev.map((entry) =>
        entry.id === session.id ? closeMessageCard(entry, reply.kind) : entry,
      ),
    );
  if (answerByMessage(session.pendingQuestion, requestId, reply, close, io.send)) return;
  io.respond();
}
