// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useRef } from "react";
import { announceSessionInput, logInputDecision, pendingInputNotifications } from "../model/notifications";
import type { Session } from "../../sessions/model/session";

export function useInputNotifications(
  sessions: Session[],
  activeSessionId: string | undefined,
) {
  const inputNotifications = useMemo(
    () => pendingInputNotifications(sessions),
    [sessions],
  );
  const notifiedInputIdsRef = useRef(new Set<string>());
  const coalescedLoggedRef = useRef(new Set<string>());
  useEffect(() => {
    const notified = notifiedInputIdsRef.current;
    const coalesced = coalescedLoggedRef.current;
    for (const key of notified) {
      if (!inputNotifications.has(key)) notified.delete(key);
    }
    for (const key of coalesced) {
      if (!inputNotifications.has(key)) coalesced.delete(key);
    }
    const notifiedSessions = new Set<string>();
    for (const [key, { session, event }] of inputNotifications) {
      if (notified.has(key)) continue;
      const visible = session.id === activeSessionId;
      // Coalesce this render's banners per session, but leave other requests
      // eligible for the next update (including resolution of the first one).
      // Logged (`announceLog.ts`): a request that waits is not lost.
      if (notifiedSessions.has(session.id)) {
        // Once per request: the effect runs on every change of the sessions.
        if (!coalesced.has(key)) logInputDecision(session, event, visible, "coalesced");
        coalesced.add(key);
        continue;
      }
      notifiedSessions.add(session.id);
      notified.add(key);
      logInputDecision(session, event, visible, "queued");
      void announceSessionInput(session, event, visible);
    }
  }, [activeSessionId, inputNotifications]);
}
