// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { summaryFromSession } from "../../sessions/data/sessionHistory";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { isPreparingHandoff } from "../../sessions/model/handoff";
import type { Session } from "../../sessions/model/session";

export function ciRepairSessions(
  history: readonly SessionSummary[],
  sessions: readonly Session[],
): SessionSummary[] {
  const unavailable = new Set(
    sessions
      .filter(
        (session) =>
          session.busy || session.pendingSwitch || isPreparingHandoff(session),
      )
      .map((session) => session.id),
  );
  return [
    ...new Map(
      [
        ...history,
        ...sessions
          .filter((session) => !session.inboxAsk)
          .map((session) => summaryFromSession(session)),
      ].map((session) => [session.id, session]),
    ).values(),
  ].filter((session) => !unavailable.has(session.id) && !session.worktreeRemoved);
}
