// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { formatSessionTitle, type Session } from "../../features/sessions/model/session";
import { engineTitleUpdate } from "../../features/sessions/model/sessionTitle";
import {
  getSession,
  persistFingerprint,
  upsertSession,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import { rememberLoadedSession } from "../../features/sessions/data/sessionCache";
import {
  engineIdsOf,
  type EngineLinkedSession,
  type EngineSessionRecord,
} from "../../features/sessions/data/engineSessions";

/*
 * A SESSION'S TITLE (`App.tsx` Workspace): the owner renaming one, open or
 * only stored (their name then stands over any engine title), and the engine's
 * titles taking over Watchman's placeholders (`onEngineSessions`, which the
 * sidebar calls with the project's engine sessions).
 */

export type SessionTitlesInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  history: SessionSummary[];
  sidebarCwd: string;
  invalidateLoadedSession: (sessionId: string) => void;
  loadedSessionCache: MutableRefObject<Map<string, Session>>;
  lastPersisted: MutableRefObject<Map<string, string>>;
  persistSession: (session: Session | undefined) => void;
  refreshHistory: (cwd: string) => Promise<void>;
};

export function useSessionTitles(input: SessionTitlesInput) {
  const {
    sessionsRef,
    setSessions,
    history,
    sidebarCwd,
    invalidateLoadedSession,
    loadedSessionCache,
    lastPersisted,
    persistSession,
    refreshHistory,
  } = input;

  const onRenameHistorySession = useCallback(
    async (sessionId: string, displayTitle: string) => {
      const trimmed = displayTitle.trim();
      if (!trimmed) return;
      invalidateLoadedSession(sessionId);

      const open = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      // The owner's name stands: no engine title replaces it
      // (`sessionTitle.ts` engineTitleUpdate, the memory link's `ownerTitle`).
      const ownerNamed = (session: Session): Session =>
        session.memoryLink
          ? { ...session, memoryLink: { ...session.memoryLink, ownerTitle: true } }
          : session;
      if (open) {
        const title = formatSessionTitle(open.harness, trimmed);
        const updated = ownerNamed({ ...open, title });
        setSessions((prev) =>
          prev.map((session) => (session.id === sessionId ? updated : session)),
        );
        loadedSessionCache.current.delete(sessionId);
        persistSession(updated);
      } else {
        const restored = await getSession(sessionId).catch(() => null);
        if (!restored) {
          void refreshHistory(sidebarCwd);
          return;
        }
        const updated = ownerNamed({
          ...restored,
          title: formatSessionTitle(restored.harness, trimmed),
        });
        const saved = await upsertSession(updated).catch(() => null);
        if (saved) {
          rememberLoadedSession(loadedSessionCache.current, updated);
          lastPersisted.current.set(sessionId, persistFingerprint(updated));
        }
      }
      void refreshHistory(sidebarCwd);
    },
    [invalidateLoadedSession, persistSession, refreshHistory, sidebarCwd],
  );

  // THE ENGINE'S TITLES (the owner, 2026-10-24: "ONE system"): the sidebar
  // reads the project's engine sessions (`engineSessions.ts`); each one that
  // is a Watchman session and has an engine title takes it over Watchman's
  // placeholder (`sessionTitle.ts` engineTitleUpdate), in the open session or
  // its stored copy. Each (session, title) pair is looked at once a run, so a
  // stored session is not reloaded on every refresh.
  const engineTitlesSeen = useRef(new Set<string>());
  const onEngineSessions = useCallback(
    (records: readonly EngineSessionRecord[]) => {
      const titled = records.filter(
        (entry) => entry.title && !engineTitlesSeen.current.has(`${entry.id}\n${entry.title}`),
      );
      if (!titled.length) return;
      const recordFor = (session: EngineLinkedSession) =>
        titled.find((entry) => engineIdsOf(session).includes(entry.id));
      const changed: Session[] = [];
      const next = sessionsRef.current.map((session) => {
        const found = recordFor(session);
        const update = found ? engineTitleUpdate(session, found.title) : null;
        if (!update) return session;
        const updated = { ...session, ...update };
        changed.push(updated);
        return updated;
      });
      if (changed.length) {
        sessionsRef.current = next;
        setSessions(next);
        for (const session of changed) {
          loadedSessionCache.current.delete(session.id);
          persistSession(session);
        }
      }
      const open = new Set(sessionsRef.current.map((session) => session.id));
      const stored = history.filter((summary) => !open.has(summary.id) && recordFor(summary));
      for (const entry of titled) engineTitlesSeen.current.add(`${entry.id}\n${entry.title}`);
      if (!stored.length) return;
      void (async () => {
        let renamed = false;
        for (const summary of stored) {
          const found = recordFor(summary);
          const restored = found ? await getSession(summary.id).catch(() => null) : null;
          const update = restored && found ? engineTitleUpdate(restored, found.title) : null;
          if (!restored || !update) continue;
          const updated = { ...restored, ...update };
          if (await upsertSession(updated).catch(() => null)) {
            rememberLoadedSession(loadedSessionCache.current, updated);
            lastPersisted.current.set(updated.id, persistFingerprint(updated));
            renamed = true;
          }
        }
        if (renamed) void refreshHistory(sidebarCwd);
      })();
    },
    [history, persistSession, refreshHistory, sidebarCwd],
  );

  return { onRenameHistorySession, onEngineSessions };
}
