// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Dispatch, RefObject, SetStateAction } from "react";
import { applyHarnessEvents } from "../../integrations/harness/core/apply";
import type { HarnessEvent } from "../../integrations/harness/core/types";
import {
  defaultProviderAccountId,
  sameProviderAccountId,
  supportsProviderAccounts,
} from "../../features/providers/model/providerAccounts";
import type { Session } from "../../features/sessions/model/session";

type SessionsRef = RefObject<Session[]>;
type SetSessions = Dispatch<SetStateAction<Session[]>>;

/**
 * Publish a session change to React and the runtime's synchronous snapshot.
 * Used by the writers below and by `onSelectProviderAccount` in app/App.tsx.
 * Siblings that still write the ref and React state by hand live in App.tsx,
 * e.g. `onUsageLimitAccountChange`, which already sets both.
 */
export function updateSessionState(
  sessionsRef: SessionsRef,
  setSessions: SetSessions,
  update: (sessions: Session[]) => Session[],
): Session[] {
  const current = sessionsRef.current;
  const next = update(current);
  // Another runtime callback may run before React renders this change.
  sessionsRef.current = next;
  // Ordinary UI setters can already have changes queued ahead of this one.
  // Reapply to that state instead of replacing it with the ref's snapshot.
  setSessions((pending) => (pending === current ? next : update(pending)));
  return next;
}

/**
 * Apply streamed harness events to their sessions. Called by
 * `flushHarnessEvents` (batched output) and `applyApprovalEvent` (events that
 * skip the batch, see `deliversImmediately` in ./harnessFlush.ts), both in
 * app/App.tsx. Returns the new list, or null when no session changed.
 *
 * The events are applied as an update, never as a replacement list: an
 * account choice or any other setter queued since the last render would
 * otherwise be overwritten by the ref's older snapshot.
 */
export function applyHarnessBatches(
  sessionsRef: SessionsRef,
  setSessions: SetSessions,
  batches: ReadonlyMap<string, HarnessEvent[]>,
): Session[] | null {
  const previous = sessionsRef.current;
  const next = updateSessionState(sessionsRef, setSessions, (current) => {
    const updated = current.map((session) => {
      const events = batches.get(session.id);
      return events ? applyHarnessEvents(session, events) : session;
    });
    return updated.some((session, index) => session !== current[index])
      ? updated
      : current;
  });
  return next === previous ? null : next;
}

/**
 * Pin a provider account on one session. Called by `onSelectProviderAccount`
 * in app/App.tsx; when the session already has a live provider thread
 * (`providerSessionId`), arms `pendingSwitch` so the next turn hands off
 * cleanly to the new account (or reverts cleanly if switched back before
 * sending). A usage-limited session switches through
 * `onUsageLimitAccountChange` instead.
 */
export function chooseSessionAccount(
  sessionsRef: SessionsRef,
  setSessions: SetSessions,
  sessionId: string,
  accountId: string,
): void {
  updateSessionState(sessionsRef, setSessions, (sessions) =>
    sessions.map((session) => {
      if (session.id !== sessionId) return session;
      if (!session.providerSessionId && !session.pendingSwitch) {
        return { ...session, providerAccountId: accountId };
      }
      if (
        session.pendingSwitch &&
        session.pendingSwitch.from === session.harness &&
        sameProviderAccountId(
          session.pendingSwitch.fromProviderAccountId,
          accountId,
        )
      ) {
        return {
          ...session,
          providerAccountId: accountId,
          providerSessionId: session.pendingSwitch.fromProviderSessionId,
          pendingSwitch: undefined,
        };
      }
      const fromAccountId =
        session.providerAccountId ??
        (supportsProviderAccounts(session.harness)
          ? defaultProviderAccountId(session.harness)
          : undefined);
      return {
        ...session,
        providerAccountId: accountId,
        providerSessionId: undefined,
        pendingSwitch: session.pendingSwitch ?? {
          from: session.harness,
          fromModel: session.model,
          fromSettings: session.modelSettings,
          ...(session.providerSessionId
            ? { fromProviderSessionId: session.providerSessionId }
            : {}),
          ...(fromAccountId ? { fromProviderAccountId: fromAccountId } : {}),
        },
      };
    }),
  );
}
