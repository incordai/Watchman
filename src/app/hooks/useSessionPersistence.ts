// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { Session } from "../../features/sessions/model/session";
import {
  persistFingerprint,
  replaceInFlightSessions,
  saveWorkspaceSnapshot,
  shouldPersistSession,
  upsertSession,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import { mergeProjectHistorySummary } from "../../features/sessions/data/sessionHistory";
import {
  inFlightRefs,
  inFlightSnapshotKey,
  shouldWriteInFlightSnapshot,
} from "../../features/sessions/model/inFlight";
import type { WorkspaceTab } from "../../features/workspace/model/layout";
import {
  collectWorkspaceSnapshot,
  workspaceSnapshotKey,
} from "../../features/workspace/model/workspaceSnapshot";
import {
  reconcileProjectReturn,
  type ProjectReturnMemory,
} from "../../features/projects/model/projectReturn";
import type {
  DockSide,
  ProjectTerminalDock,
} from "../../features/projects/model/projectTerminal";
import type { useWorktreeFocus } from "../../features/source-control/model/worktreeFocus";
import { keepSavedTerminalHistory } from "../model/appLifecycle";
import { BUSY_PERSIST_MS, busySessionsToSave } from "../model/busyPersist";
import type { WindowTransferPayload } from "../model/windowTransfer";
import { openSessionIds } from "../workspaceSessionModel";
import { lastUserBlockId } from "../workspaceTabModel";
import type { useWorkspaceNavigation } from "./useWorkspaceNavigation";

/*
 * SAVING SESSIONS AND THE WORKSPACE (`App.tsx` Workspace): one session saved
 * now (`persistSession`, skipped when its fingerprint is unchanged, so leaving
 * a session does not rewrite its whole transcript); every changed session
 * saved 650 ms after it settles (at once for a new provider binding or a new
 * user turn, and every `BUSY_PERSIST_MS` while its turn runs, `busyPersist.ts`);
 * the running turns' snapshot a crash restart reads
 * (`inFlight.ts`); and the workspace snapshot the next start restores (tabs,
 * terminals, dock side; not for a window opened by a transfer). Sessions being
 * removed or switching worktree are never saved here.
 */

type SessionMap = MutableRefObject<Map<string, Session>>;
type StringMap = MutableRefObject<Map<string, string>>;

export type SessionPersistenceInput = {
  sessions: Session[];
  tabs: WorkspaceTab[];
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  activeTabId: string;
  projectCwd: string;
  projectTerminals: ProjectTerminalDock[];
  lastDockSide: DockSide | null;
  windowTransfer: WindowTransferPayload | null;
  projectWorktree: ReturnType<typeof useWorktreeFocus>;
  /** Its revision changes when the pins change: the snapshot carries them. */
  workspaceNavigation: Pick<ReturnType<typeof useWorkspaceNavigation>, "revision">;
  keepWorkspaceTab: (tab: WorkspaceTab) => boolean;
  projectReturnRef: MutableRefObject<ProjectReturnMemory>;
  sidebarCwdRef: { readonly current: string };
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
  removingSessionIds: MutableRefObject<Set<string>>;
  switchingWorktrees: StringMap;
  observedSessions: SessionMap;
  pendingPersist: SessionMap;
  lastPersisted: StringMap;
  lastBoundProvider: StringMap;
  lastPersistedUserBlock: StringMap;
  sawInFlight: MutableRefObject<boolean>;
  inFlightSyncKey: MutableRefObject<string | null>;
  workspaceSyncKey: MutableRefObject<string | null>;
};

export function useSessionPersistence(input: SessionPersistenceInput) {
  const {
    sessions,
    tabs,
    tabsRef,
    activeTabId,
    projectCwd,
    projectTerminals,
    lastDockSide,
    windowTransfer,
    projectWorktree,
    workspaceNavigation,
    keepWorkspaceTab,
    projectReturnRef,
    sidebarCwdRef,
    setHistory,
    removingSessionIds,
    switchingWorktrees,
    observedSessions,
    pendingPersist,
    lastPersisted,
    lastBoundProvider,
    lastPersistedUserBlock,
    sawInFlight,
    inFlightSyncKey,
    workspaceSyncKey,
  } = input;

  const persistSession = useCallback((session: Session | undefined) => {
    if (
      !session ||
      !shouldPersistSession(session) ||
      removingSessionIds.current.has(session.id) ||
      switchingWorktrees.current.has(session.id)
    )
      return;
    const fingerprint = persistFingerprint(session);
    // Leaving a session flushes it. An unchanged one would still rewrite and
    // re-diff its whole transcript under the store lock, stalling the next load.
    if (lastPersisted.current.get(session.id) === fingerprint) return;
    void upsertSession(session)
      .then((summary) => {
        if (!summary) return;
        lastPersisted.current.set(session.id, fingerprint);
        if (summary.cwd === sidebarCwdRef.current) {
          setHistory((current) => mergeProjectHistorySummary(current, summary));
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const liveIds = new Set(sessions.map((session) => session.id));
    const visibleIds = openSessionIds(tabsRef.current);
    for (const session of sessions) {
      if (
        removingSessionIds.current.has(session.id) ||
        switchingWorktrees.current.has(session.id)
      )
        continue;
      if (observedSessions.current.get(session.id) === session) continue;
      observedSessions.current.set(session.id, session);
      const parked = !visibleIds.has(session.id);
      const newlyBound =
        !!session.providerSessionId &&
        lastBoundProvider.current.get(session.id) !== session.providerSessionId;
      const lastUserId = lastUserBlockId(session);
      const newUserTurn =
        !!lastUserId &&
        lastPersistedUserBlock.current.get(session.id) !== lastUserId;
      if (newlyBound && session.providerSessionId) {
        lastBoundProvider.current.set(session.id, session.providerSessionId);
      }
      if (newUserTurn && lastUserId) {
        lastPersistedUserBlock.current.set(session.id, lastUserId);
      }
      if ((newlyBound || newUserTurn) && shouldPersistSession(session)) {
        persistSession(session);
      }
      if (
        shouldPersistSession(session) &&
        (!session.busy ||
          parked ||
          newlyBound ||
          newUserTurn ||
          !lastPersisted.current.has(session.id))
      ) {
        pendingPersist.current.set(session.id, session);
      }
    }
    for (const sessionId of observedSessions.current.keys()) {
      if (liveIds.has(sessionId)) continue;
      observedSessions.current.delete(sessionId);
      pendingPersist.current.delete(sessionId);
    }
    if (pendingPersist.current.size === 0) return;

    const timer = window.setTimeout(() => {
      const dirty = [...pendingPersist.current.values()];
      pendingPersist.current.clear();
      void Promise.all(
        dirty.map(async (session) => {
          if (
            removingSessionIds.current.has(session.id) ||
            switchingWorktrees.current.has(session.id)
          )
            return;
          const fingerprint = persistFingerprint(session);
          if (lastPersisted.current.get(session.id) === fingerprint) return;
          const summary = await upsertSession(session).catch(() => null);
          if (!summary) return;
          lastPersisted.current.set(session.id, fingerprint);
          if (summary.cwd === sidebarCwdRef.current) {
            setHistory((current) =>
              mergeProjectHistorySummary(current, summary),
            );
          }
        }),
      );
    }, 650);
    return () => window.clearTimeout(timer);
  }, [persistSession, sessions]);

  // A running turn is saved on a timer, not only when it ends: the debounce above never fires
  // while a stream keeps changing the chat, and a visible busy chat is not queued for it.
  useEffect(() => {
    const timer = window.setInterval(() => {
      for (const session of busySessionsToSave(observedSessions.current.values())) {
        persistSession(session);
      }
    }, BUSY_PERSIST_MS);
    return () => window.clearInterval(timer);
  }, [persistSession]);

  useEffect(() => {
    const refs = inFlightRefs(sessions, tabs);
    if (refs.length > 0) sawInFlight.current = true;
    const key = inFlightSnapshotKey(refs);
    if (
      !shouldWriteInFlightSnapshot(
        key,
        refs,
        inFlightSyncKey.current,
        sawInFlight.current,
      )
    ) {
      return;
    }
    inFlightSyncKey.current = key;
    void replaceInFlightSessions(refs).catch(() => undefined);
  }, [sessions, tabs]);

  useEffect(() => {
    if (windowTransfer) return;
    const snapshot = collectWorkspaceSnapshot(
      tabs,
      sessions,
      activeTabId,
      projectCwd,
      reconcileProjectReturn({
        memory: projectReturnRef.current,
        tabs,
        sessions,
        activeTabId,
      }),
      projectTerminals,
      lastDockSide ?? undefined,
      keepWorkspaceTab,
    );
    const key = workspaceSnapshotKey(snapshot);
    if (workspaceSyncKey.current === key) return;
    workspaceSyncKey.current = key;
    const timer = window.setTimeout(() => {
      // Only a snapshot that was written says which terminals come back.
      void saveWorkspaceSnapshot(snapshot)
        .then(
          () => keepSavedTerminalHistory(snapshot.tabs, snapshot.projectTerminals),
          () => undefined,
        );
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    tabs,
    sessions,
    activeTabId,
    projectCwd,
    projectTerminals,
    lastDockSide,
    windowTransfer,
    keepWorkspaceTab,
    projectWorktree?.path,
    workspaceNavigation.revision,
  ]);

  return { persistSession };
}
