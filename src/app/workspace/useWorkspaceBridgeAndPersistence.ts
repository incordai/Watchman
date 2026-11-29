// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, type MutableRefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useIdleSessionDetach } from "../hooks/useIdleSessionDetach";
import { useSessionPersistence } from "../hooks/useSessionPersistence";
import {
  desktopCopyToShow,
  mayTakeDesktopCopy,
  watchDesktopSessions,
} from "../mobile/desktopSessions";
import {
  useDesktopLiveSessions,
  usePublishLiveSessions,
  withDesktopLive,
} from "../mobile/liveSessions";
import {
  mergeStreamed,
  readStreamed,
  useReceiveStream,
  useStreamTurns,
  type StreamedTurn,
} from "../mobile/sessionStream";
import {
  OLDER_BLOCKS_LOADED,
  type OlderBlocksLoaded,
} from "../../features/sessions/ui/OlderBlocks";
import { prefetchProjectFiles } from "../../features/files/model/fileIndex";
import {
  bindHarnessSession,
  isLiveHarness,
} from "../../integrations/harness";
import { isWebClient } from "../../platform/web/mode";
import {
  normalizeProjectPath,
  sameProjectPath,
} from "../../features/projects/model/recents";
import { sessionWorkCwd } from "../../features/sessions/model/session";
import {
  keepLoadedOlder,
  listLinkedSessions,
  listSessionsByProject,
  persistFingerprint,
  readSession,
  shouldPersistSession,
  withOlderBlocks,
} from "../../features/sessions/data/sessionStore";
import { replaceProjectHistory } from "../../features/sessions/data/sessionHistory";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";
import type { WorkspacePinAndNav } from "./useWorkspacePinAndNav";
import type { WorkspaceActiveAndStatus } from "./useWorkspaceActiveAndStatus";

async function refreshOpenDesktopSession(core: WorkspaceCoreState, sessionId: string) {
  core.loadedSessionCache.current.delete(sessionId);
  const guarded = () =>
    core.removingSessionIds.current.has(sessionId) ||
    core.switchingWorktrees.current.has(sessionId);
  const before = core.sessionsRef.current.find((s) => s.id === sessionId);
  if (
    !before ||
    !shouldPersistSession(before) ||
    guarded() ||
    !mayTakeDesktopCopy(
      before,
      core.lastPersisted.current.get(sessionId),
      core.pendingPersist.current.has(sessionId),
    )
  ) {
    return;
  }
  const stored = await readSession(sessionId).catch(() => null);
  const copy = desktopCopyToShow({
    before,
    current: core.sessionsRef.current.find((s) => s.id === sessionId),
    stored,
    savedFingerprint: core.lastPersisted.current.get(sessionId),
    saving: core.pendingPersist.current.has(sessionId),
  });
  if (!copy || guarded()) return;
  const next = keepLoadedOlder(before, copy);
  const shouldBind =
    !next.worktreeRemoved &&
    Boolean(next.providerSessionId) &&
    next.providerSessionId !== before.providerSessionId &&
    isLiveHarness(next.harness);
  if (shouldBind && next.providerSessionId) {
    bindHarnessSession(
      next.harness,
      next.id,
      next.providerSessionId,
      sessionWorkCwd(next),
      next.providerAccountId,
      next.blocks,
    );
  }
  core.lastPersisted.current.set(sessionId, persistFingerprint(next));
  const updated = core.sessionsRef.current.map((s) => (s.id === sessionId ? next : s));
  core.sessionsRef.current = updated;
  core.setSessions(updated);
}

function useBridgeLiveSync(opts: {
  core: WorkspaceCoreState;
  sidebarCwdRef: MutableRefObject<string>;
  desktopFoldersRef: MutableRefObject<string[]>;
  loadDesktopFolders: () => Promise<void>;
  refreshHistory: (cwd: string) => Promise<void>;
}) {
  const { core, sidebarCwdRef, desktopFoldersRef, loadDesktopFolders, refreshHistory } = opts;

  const applyStreamedTurn = useCallback(
    ({ sessionId, blocks, cacheUsedAt }: StreamedTurn) => {
      const current = core.sessionsRef.current.find((s) => s.id === sessionId);
      if (!current) return;
      const merged = mergeStreamed(current, blocks);
      const newerCache = cacheUsedAt !== undefined && cacheUsedAt > (merged.cacheUsedAt ?? -Infinity);
      const next = newerCache ? { ...merged, cacheUsedAt } : merged;
      if (next === current) return;
      if (core.lastPersisted.current.get(sessionId) === persistFingerprint(current)) {
        core.lastPersisted.current.set(sessionId, persistFingerprint(next));
      }
      const updated = core.sessionsRef.current.map((s) => (s.id === sessionId ? next : s));
      core.sessionsRef.current = updated;
      core.setSessions(updated);
    },
    [core.lastPersisted, core.sessionsRef, core.setSessions],
  );

  useEffect(() => {
    if (!isWebClient()) return;
    return watchDesktopSessions({
      refreshList: async (cwd) => {
        const shown = sidebarCwdRef.current;
        if (!cwd || sameProjectPath(cwd, shown)) await refreshHistory(shown);
      },
      refreshProjects: async (cwd) => {
        const known = Boolean(cwd && desktopFoldersRef.current.some((k) => sameProjectPath(k, cwd)));
        if (!known) await loadDesktopFolders();
      },
      refreshOpen: async (sessionId) => {
        if (sessionId) return refreshOpenDesktopSession(core, sessionId);
        core.loadedSessionCache.current.clear();
        await Promise.all(core.sessionsRef.current.map((s) => refreshOpenDesktopSession(core, s.id)));
      },
      refreshStreams: async () => {
        const tails = await invoke<unknown>("session_stream_tails");
        for (const raw of Array.isArray(tails) ? tails : []) {
          const turn = readStreamed(raw);
          if (turn) applyStreamedTurn(turn);
        }
      },
    });
  }, [applyStreamedTurn, core, desktopFoldersRef, loadDesktopFolders, refreshHistory, sidebarCwdRef]);

  usePublishLiveSessions(core.sessions, !isWebClient());
  const desktopLive = useDesktopLiveSessions(isWebClient());
  useStreamTurns(core.sessions, !isWebClient());
  useReceiveStream(isWebClient(), applyStreamedTurn);
  return useMemo(() => withDesktopLive(core.sessions, desktopLive), [core.sessions, desktopLive]);
}

function useOlderBlocksAndInboxSync(core: WorkspaceCoreState, gitCwd: string) {
  useEffect(() => {
    const onLoaded = (event: Event) => {
      const { sessionId, before, page } = (event as CustomEvent<OlderBlocksLoaded>).detail;
      const current = core.sessionsRef.current.find((s) => s.id === sessionId);
      if (!current || current.olderBlocks !== before) return;
      const next = withOlderBlocks(current, page);
      if (core.lastPersisted.current.get(sessionId) === persistFingerprint(current)) {
        core.lastPersisted.current.set(sessionId, persistFingerprint(next));
      }
      const updated = core.sessionsRef.current.map((s) => (s.id === sessionId ? next : s));
      core.sessionsRef.current = updated;
      core.setSessions(updated);
    };
    window.addEventListener(OLDER_BLOCKS_LOADED, onLoaded);
    return () => window.removeEventListener(OLDER_BLOCKS_LOADED, onLoaded);
  }, [core.lastPersisted, core.sessionsRef, core.setSessions]);

  useEffect(() => {
    if (!core.inboxViewOpen) return;
    let cancelled = false;
    void listLinkedSessions()
      .then((rows) => {
        if (!cancelled) core.setStoredLinkedSessions(rows);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [core.inboxViewOpen, core.setStoredLinkedSessions]);

  useEffect(() => {
    prefetchProjectFiles(gitCwd);
  }, [gitCwd]);
}

export function useWorkspaceBridgeAndPersistence(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  desktopFoldersRef: MutableRefObject<string[]>;
  loadDesktopFolders: () => Promise<void>;
}) {
  const { core, nav, derived, desktopFoldersRef, loadDesktopFolders } = opts;

  const refreshHistory = useCallback(
    async (cwd: string) => {
      if (!cwd || cwd === "~") return;
      const key = normalizeProjectPath(cwd);
      core.setHistoryErrorCwd((prev) => (prev === key ? null : prev));
      try {
        const rows = await listSessionsByProject(cwd);
        if (cwd !== derived.sidebarCwdRef.current) return;
        core.setHistory((current) => replaceProjectHistory(current, cwd, rows));
        core.setLoadedProjects((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
      } catch {
        if (cwd === derived.sidebarCwdRef.current && !core.loadedProjectsRef.current.has(key)) {
          core.setHistoryErrorCwd(key);
        }
      }
    },
    [core.loadedProjectsRef, core.setHistory, core.setHistoryErrorCwd, core.setLoadedProjects, derived.sidebarCwdRef],
  );

  useEffect(() => {
    void refreshHistory(derived.sidebarCwd);
  }, [derived.sidebarCwd, refreshHistory]);

  const paneSessions = useBridgeLiveSync({
    core,
    sidebarCwdRef: derived.sidebarCwdRef,
    desktopFoldersRef,
    loadDesktopFolders,
    refreshHistory,
  });

  useOlderBlocksAndInboxSync(core, derived.gitCwd);

  const { persistSession } = useSessionPersistence({
    sessions: core.sessions,
    tabs: core.tabs,
    tabsRef: core.tabsRef,
    activeTabId: core.activeTabId,
    projectCwd: core.projectCwd,
    projectTerminals: core.projectTerminals,
    lastDockSide: core.lastDockSide,
    windowTransfer: core.windowTransfer,
    projectWorktree: nav.projectWorktree,
    workspaceNavigation: nav.workspaceNavigation,
    keepWorkspaceTab: nav.keepWorkspaceTab,
    projectReturnRef: core.projectReturnRef,
    sidebarCwdRef: derived.sidebarCwdRef,
    setHistory: core.setHistory,
    removingSessionIds: core.removingSessionIds,
    switchingWorktrees: core.switchingWorktrees,
    observedSessions: core.observedSessions,
    pendingPersist: core.pendingPersist,
    lastPersisted: core.lastPersisted,
    lastBoundProvider: core.lastBoundProvider,
    lastPersistedUserBlock: core.lastPersistedUserBlock,
    sawInFlight: core.sawInFlight,
    inFlightSyncKey: core.inFlightSyncKey,
    workspaceSyncKey: core.workspaceSyncKey,
  });

  useIdleSessionDetach({
    sessions: core.sessions,
    sessionsRef: core.sessionsRef,
    tabs: core.tabs,
    tabsRef: core.tabsRef,
    orchestrationRuns: core.orchestrationRuns,
    liveAgentsEnabled: core.liveAgentsEnabled,
    unseenFinishedIds: derived.unseenFinishedIds,
    openingSessionIds: core.openingSessionIds,
    loadedSessionCache: core.loadedSessionCache,
    skipForgetSessionIds: core.skipForgetSessionIds,
    persistSession,
    setSessions: core.setSessions,
  });

  return { refreshHistory, paneSessions, persistSession };
}

export type WorkspaceBridgeAndPersistence = ReturnType<typeof useWorkspaceBridgeAndPersistence>;
