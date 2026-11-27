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
import { invoke } from "@tauri-apps/api/core";
import {
  bindHarnessSession,
  forgetHarnessSession,
  isLiveHarness,
} from "../../integrations/harness";
import {
  newDefaultSession,
  newSession,
  sessionWorkCwd,
  type Session,
} from "../../features/sessions/model/session";
import {
  applySessionRepair,
  deleteSession,
  persistFingerprint,
  readSession,
  repairSession,
  upsertSession,
} from "../../features/sessions/data/sessionStore";
import { rememberLoadedSession } from "../../features/sessions/data/sessionCache";
import { sessionChildHarnesses } from "../../features/sessions/model/handoff";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { isBlankSession } from "../../features/projects/model/projectReturn";
import {
  looksLikeProject,
  normalizeProjectPath,
  rememberProject,
} from "../../features/projects/model/recents";
import {
  leafIds,
  newTab,
  replaceLeafId,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import { findOpenSessionTab } from "../../features/workspace/model/workspaceTabGroups";
import { reasonText, reportError } from "../../features/notifications/model/errorNotices";
import {
  githubWorkItemThread,
  type InboxItem,
} from "../../features/inbox/model/githubTasks";
import {
  completeLinkedWorkItemUpdateCard,
  failLinkedWorkItemUpdateCard,
  pendingLinkedWorkItemUpdateCard,
  type LinkedWorkItemUpdateCard,
} from "../../features/inbox/model/linkedWorkItemActivity";
import type { LinkedSessionUpdate } from "../../features/inbox/model/linkedSessionUpdates";
import { inboxAskKey } from "../../features/inbox/model/inboxAsk";
import { inboxTrackerDescription } from "../../features/inbox/model/inboxContext";
import { gitlabWorkItemDetails, peekGitlabWorkItemDetails } from "../../features/inbox/model/gitlab";
import {
  azureDevOpsWorkItemDetails,
  peekAzureDevOpsWorkItemDetails,
} from "../../features/inbox/model/azureDevOps";
import type { InboxSessionPortal } from "../../features/inbox/ui/InboxDiscussionPanel";
import type { SidebarTabId } from "../../features/settings/model/appearance";
import type { SpaceSelection } from "../../features/spaces/model/spaces";
import type { useWorkspaceNavigation } from "./useWorkspaceNavigation";

/*
 * OPENING SESSIONS (`App.tsx` Workspace): focusing an open session's tab,
 * loading a saved one (one read in flight per session, an epoch so a removed
 * session's late read is dropped, provider log repairs applied after it shows),
 * prefetching on hover, putting a session in a blank pane or a new tab, an
 * orchestration worker's lead opening instead, a linked work item's latest
 * update, the Inbox's "Ask" sessions, and the reminders' sessions.
 * `invalidateLoadedSession` is also called by the removal and project hooks.
 */

type SetFlag = Dispatch<SetStateAction<boolean>>;
type Recents = ReturnType<typeof rememberProject>;

export type SessionOpeningInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  activeTabIdRef: MutableRefObject<string>;
  setActiveTabId: (id: string) => void;
  appendTab: (tab: WorkspaceTab, cwd?: string) => void;
  setComposerFocused: SetFlag;
  loadedSessionCache: MutableRefObject<Map<string, Session>>;
  sessionLoads: MutableRefObject<Map<string, Promise<Session | null>>>;
  sessionLoadEpochs: MutableRefObject<Map<string, number>>;
  openingSessionIds: MutableRefObject<Set<string>>;
  activeSessionPrefetch: MutableRefObject<Promise<Session | null> | null>;
  removingSessionIds: MutableRefObject<Set<string>>;
  lastPersisted: MutableRefObject<Map<string, string>>;
  stopSessionForRemoval: (sessionId: string) => Promise<Session | undefined>;
  refreshHistory: (cwd: string) => Promise<void>;
  sidebarCwd: string;
  setProjectCwd: Dispatch<SetStateAction<string>>;
  setRecents: Dispatch<SetStateAction<Recents>>;
  setSidebarTab: (tab: SidebarTabId, project?: string) => void;
  workspaceNavigation: ReturnType<typeof useWorkspaceNavigation>;
  setInspectedWorkerId: Dispatch<SetStateAction<string | null>>;
  linkedSessionUpdatesRef: { readonly current: ReadonlyMap<string, LinkedSessionUpdate> };
  linkedWorkItemActivityFetches: MutableRefObject<Map<string, number>>;
  setLinkedWorkItemUpdateCard: (
    sessionId: string,
    update: (
      card: LinkedWorkItemUpdateCard | undefined,
    ) => LinkedWorkItemUpdateCard | undefined,
  ) => void;
  openingInboxSessions: MutableRefObject<Map<string, Promise<string>>>;
  inboxAskPortal: InboxSessionPortal | null;
  setInboxAskPortal: Dispatch<SetStateAction<InboxSessionPortal | null>>;
  inboxViewOpen: boolean;
  views: {
    setSearchViewOpen: SetFlag;
    setInboxViewOpen: SetFlag;
    setNotesViewOpen: SetFlag;
    setAutomationsViewOpen: SetFlag;
    setMemoryViewOpen: SetFlag;
    setNetworkViewOpen: SetFlag;
    setChatViewOpen: SetFlag;
    setDesignViewOpen?: SetFlag;
    setSpaceSelection: Dispatch<SetStateAction<SpaceSelection | null>>;
    setSettingsOpen: SetFlag;
    setFilePickerOpen: SetFlag;
  };
};

export function useSessionOpening(input: SessionOpeningInput) {
  const {
    sessionsRef,
    setSessions,
    tabsRef,
    setTabs,
    activeTabIdRef,
    setActiveTabId,
    appendTab,
    setComposerFocused,
    loadedSessionCache,
    sessionLoads,
    sessionLoadEpochs,
    openingSessionIds,
    activeSessionPrefetch,
    removingSessionIds,
    lastPersisted,
    stopSessionForRemoval,
    refreshHistory,
    sidebarCwd,
    setProjectCwd,
    setRecents,
    setSidebarTab,
    workspaceNavigation,
    setInspectedWorkerId,
    linkedSessionUpdatesRef,
    linkedWorkItemActivityFetches,
    setLinkedWorkItemUpdateCard,
    openingInboxSessions,
    inboxAskPortal,
    setInboxAskPortal,
    inboxViewOpen,
    views: {
      setSearchViewOpen,
      setInboxViewOpen,
      setNotesViewOpen,
      setAutomationsViewOpen,
      setMemoryViewOpen,
      setNetworkViewOpen,
      setChatViewOpen,
      setDesignViewOpen,
      setSpaceSelection,
      setSettingsOpen,
      setFilePickerOpen,
    },
  } = input;

  const focusOpenSession = useCallback((sessionId: string) => {
    const tab = findOpenSessionTab(
      tabsRef.current,
      sessionsRef.current,
      sessionId,
    );
    if (!tab) return false;
    loadedSessionCache.current.delete(sessionId);
    setActiveTabId(tab.id);
    setTabs((prev) =>
      prev.map((entry) =>
        entry.id === tab.id ? { ...entry, focusedId: sessionId } : entry,
      ),
    );
    setComposerFocused(true);
    return true;
  }, []);

  const replaceBlankPaneWithSession = useCallback((session: Session) => {
    const tab =
      tabsRef.current.find((entry) => entry.id === activeTabIdRef.current) ??
      tabsRef.current[0];
    if (!tab) return false;

    const paneId = isBlankSession(
      sessionsRef.current.find((entry) => entry.id === tab.focusedId),
    )
      ? tab.focusedId
      : leafIds(tab.layout).find((id) =>
          isBlankSession(sessionsRef.current.find((entry) => entry.id === id)),
        );
    if (!paneId || paneId === session.id) return false;

    lastPersisted.current.delete(paneId);
    {
      const blank = sessionsRef.current.find((entry) => entry.id === paneId);
      if (blank) void forgetHarnessSession(blank.harness, paneId);
    }
    setSessions((prev) => {
      const next = prev.filter((entry) => entry.id !== paneId);
      return next.some((entry) => entry.id === session.id)
        ? next
        : [...next, session];
    });
    setTabs((prev) =>
      prev.map((entry) =>
        entry.id === tab.id
          ? {
              ...entry,
              layout: replaceLeafId(entry.layout, paneId, session.id),
              focusedId: session.id,
            }
          : entry,
      ),
    );
    setActiveTabId(tab.id);
    setComposerFocused(true);
    return true;
  }, []);

  const invalidateLoadedSession = useCallback((sessionId: string) => {
    openingSessionIds.current.delete(sessionId);
    loadedSessionCache.current.delete(sessionId);
    sessionLoads.current.delete(sessionId);
    sessionLoadEpochs.current.set(
      sessionId,
      (sessionLoadEpochs.current.get(sessionId) ?? 0) + 1,
    );
  }, []);

  const loadStoredSession = useCallback(
    (sessionId: string): Promise<Session | null> => {
      const cached = loadedSessionCache.current.get(sessionId);
      if (cached) {
        // The cache owns closed sessions only. Transfer this reference into
        // live state instead of retaining a stale duplicate while it changes.
        loadedSessionCache.current.delete(sessionId);
        return Promise.resolve(cached);
      }

      const pending = sessionLoads.current.get(sessionId);
      if (pending) return pending;

      const epoch = sessionLoadEpochs.current.get(sessionId) ?? 0;
      // The saved conversation only; ensureOpenSession applies the provider
      // log repairs once the tab is already showing it.
      const loading = readSession(sessionId)
        .then((loaded) => {
          if (
            !loaded ||
            removingSessionIds.current.has(sessionId) ||
            (sessionLoadEpochs.current.get(sessionId) ?? 0) !== epoch
          ) {
            return null;
          }
          return loaded;
        })
        .catch((error: unknown) => {
          // A tap that opens nothing must say why: on the phone the read
          // crosses the link and can fail (issue 35).
          reportError(`open-session:${sessionId}`, "Couldn't open this session", {
            say: "This session did not open. Check your connection and tap it again.",
            details: reasonText(error),
          });
          return null;
        });
      sessionLoads.current.set(sessionId, loading);
      void loading.then(() => {
        if (sessionLoads.current.get(sessionId) === loading) {
          sessionLoads.current.delete(sessionId);
        }
      });
      return loading;
    },
    [],
  );

  const ensureOpenSession = useCallback(
    async (sessionId: string): Promise<Session | null> => {
      const open = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (open) return open;

      openingSessionIds.current.add(sessionId);
      const restored = await loadStoredSession(sessionId);
      if (!restored || removingSessionIds.current.has(sessionId)) {
        openingSessionIds.current.delete(sessionId);
        void refreshHistory(sidebarCwd);
        return null;
      }
      loadedSessionCache.current.delete(sessionId);
      const appeared = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (appeared) return appeared;
      if (
        !restored.worktreeRemoved &&
        restored.providerSessionId &&
        isLiveHarness(restored.harness)
      ) {
        bindHarnessSession(
          restored.harness,
          restored.id,
          restored.providerSessionId,
          sessionWorkCwd(restored),
          restored.providerAccountId,
          restored.blocks,
        );
      }
      lastPersisted.current.set(restored.id, persistFingerprint(restored));
      if (!sessionsRef.current.some((session) => session.id === restored.id)) {
        const next = [...sessionsRef.current, restored];
        sessionsRef.current = next;
        setSessions(next);
        // Provider log reads (old shell labels, subagent trails, interjections)
        // must not sit between the click and the saved conversation. Apply
        // them later only if this transcript has not advanced in the meantime
        // (applySessionRepair in features/sessions/data/sessionStore.ts).
        void repairSession(restored, { persist: false })
          .then((repaired) => {
            if (repaired.blocks === restored.blocks) return;
            let changed = false;
            const updated = sessionsRef.current.map((session) => {
              if (session.id !== restored.id) return session;
              const repairedSession = applySessionRepair(
                session,
                restored,
                repaired,
              );
              changed ||= repairedSession !== session;
              return repairedSession;
            });
            if (!changed) return;
            sessionsRef.current = updated;
            setSessions(updated);
          })
          .catch(() => undefined);
      }
      return restored;
    },
    [loadStoredSession, refreshHistory, sidebarCwd],
  );

  const onPrefetchHistorySession = useCallback(
    (sessionId: string) => {
      if (
        removingSessionIds.current.has(sessionId) ||
        sessionsRef.current.some((session) => session.id === sessionId) ||
        loadedSessionCache.current.has(sessionId) ||
        sessionLoads.current.has(sessionId) ||
        activeSessionPrefetch.current
      ) {
        return;
      }
      const loading = loadStoredSession(sessionId);
      activeSessionPrefetch.current = loading;
      void loading.then((loaded) => {
        if (
          loaded &&
          !removingSessionIds.current.has(sessionId) &&
          !sessionsRef.current.some((session) => session.id === sessionId)
        ) {
          rememberLoadedSession(loadedSessionCache.current, loaded);
        }
        if (activeSessionPrefetch.current === loading) {
          activeSessionPrefetch.current = null;
        }
      });
    },
    [loadStoredSession],
  );

  const revealLinkedSessionUpdate = useCallback(
    (sessionId: string, update: LinkedSessionUpdate) => {
      const session = sessionsRef.current.find(
        (entry) => entry.id === sessionId,
      );
      if (!session?.linkedWorkItem) return;
      if (
        session.linkedWorkItemUpdateCard?.updatedAt === update.updatedAt &&
        session.linkedWorkItemUpdateCard.status !== "error"
      ) {
        return;
      }
      if (
        linkedWorkItemActivityFetches.current.get(sessionId) ===
        update.updatedAt
      ) {
        return;
      }
      const pending = pendingLinkedWorkItemUpdateCard(update);
      linkedWorkItemActivityFetches.current.set(sessionId, update.updatedAt);
      // A stale/error card should not remain visible while fresh details load.
      // The session itself is already open; this request stays fully detached
      // from the navigation path.
      setLinkedWorkItemUpdateCard(sessionId, (current) =>
        current?.updatedAt === update.updatedAt && current.status === "ready"
          ? current
          : undefined,
      );

      void githubWorkItemThread(
        session.cwd,
        session.linkedWorkItem.repo,
        session.linkedWorkItem.kind,
        session.linkedWorkItem.number,
        { force: true },
      ).then(
        (thread) => {
          if (
            linkedWorkItemActivityFetches.current.get(sessionId) !==
            pending.updatedAt
          ) {
            return;
          }
          linkedWorkItemActivityFetches.current.delete(sessionId);
          if (
            linkedSessionUpdatesRef.current.get(sessionId)?.updatedAt !==
            pending.updatedAt
          ) {
            return;
          }
          setLinkedWorkItemUpdateCard(sessionId, () =>
            completeLinkedWorkItemUpdateCard(pending, thread),
          );
        },
        () => {
          if (
            linkedWorkItemActivityFetches.current.get(sessionId) !==
            pending.updatedAt
          ) {
            return;
          }
          linkedWorkItemActivityFetches.current.delete(sessionId);
          if (
            linkedSessionUpdatesRef.current.get(sessionId)?.updatedAt !==
            pending.updatedAt
          ) {
            return;
          }
          setLinkedWorkItemUpdateCard(sessionId, () =>
            failLinkedWorkItemUpdateCard(pending),
          );
        },
      );
    },
    [setLinkedWorkItemUpdateCard],
  );

  const onAskInboxItem = useCallback(
    (item: InboxItem): Promise<string> => {
      const key = inboxAskKey(item);
      const pending = openingInboxSessions.current.get(key);
      if (pending) return pending;
      const opening = (async () => {
        let session = sessionsRef.current.find(
          (entry) => entry.inboxAsk?.key === key,
        );
        if (!session) {
          const candidate = item.projectPath || sidebarCwd;
          const cwd =
            candidate && candidate !== "~"
              ? candidate
              : await invoke<string>("default_cwd");
          const description =
            item.provider === "linear" || item.provider === "jira"
              ? await inboxTrackerDescription(item)
              : item.provider === "gitlab" &&
                  (item.kind === "issue" || item.kind === "pr")
                ? (
                    peekGitlabWorkItemDetails(
                      item.repo,
                      item.kind,
                      item.number,
                    ) ??
                    (await gitlabWorkItemDetails(
                      item.repo,
                      item.kind,
                      item.number,
                    ))
                  ).body
                : item.provider === "azuredevops" &&
                    (item.kind === "issue" || item.kind === "pr")
                  ? (
                      peekAzureDevOpsWorkItemDetails(
                        item.repo,
                        item.kind,
                        item.number,
                      ) ??
                      (await azureDevOpsWorkItemDetails(
                        item.repo,
                        item.kind,
                        item.number,
                      ))
                    ).body
                  : undefined;
          session = {
            ...newDefaultSession(cwd),
            title: `Ask · ${item.title}`,
            inboxAsk: {
              key,
              title: item.title,
              url: item.url,
              provider: item.provider,
              description,
            },
          };
          sessionsRef.current = [...sessionsRef.current, session];
          setSessions(sessionsRef.current);
        }
        return session.id;
      })();
      openingInboxSessions.current.set(key, opening);
      void opening.then(
        () => openingInboxSessions.current.delete(key),
        () => openingInboxSessions.current.delete(key),
      );
      return opening;
    },
    [sidebarCwd],
  );

  const onRestartInboxAsk = useCallback(
    async (item: InboxItem): Promise<string> => {
      const id = await onAskInboxItem(item);
      const current = sessionsRef.current.find((session) => session.id === id)!;
      removingSessionIds.current.add(id);
      try {
        await stopSessionForRemoval(id);
        const stopped =
          sessionsRef.current.find((session) => session.id === id) ?? current;
        await Promise.all(
          sessionChildHarnesses(stopped).map((harness) =>
            forgetHarnessSession(harness, id),
          ),
        );
        const imagePaths = stopped.blocks.flatMap((block) =>
          block.role === "image" && block.image ? [block.image.path] : [],
        );
        await deleteSession(id, imagePaths);
        const fresh = {
          ...newSession(
            stopped.harness,
            stopped.cwd,
            stopped.model,
            stopped.runtimeMode,
            stopped.modelSettings,
          ),
          title: stopped.title,
          inboxAsk: stopped.inboxAsk,
        };
        const next = sessionsRef.current.map((session) =>
          session.id === id ? fresh : session,
        );
        sessionsRef.current = next;
        setSessions(next);
        setInboxAskPortal((portal) =>
          portal?.sessionId === id
            ? { ...portal, sessionId: fresh.id }
            : portal,
        );
        return fresh.id;
      } finally {
        removingSessionIds.current.delete(id);
      }
    },
    [onAskInboxItem, stopSessionForRemoval],
  );

  useEffect(() => {
    if (!inboxAskPortal || !inboxViewOpen) return;
    setComposerFocused(true);
  }, [inboxAskPortal, inboxViewOpen]);

  const onSelectHistorySession = useCallback(
    async (sessionId: string) => {
      workspaceNavigation.cancel();
      let session = await ensureOpenSession(sessionId);
      if (!session || session.inboxAsk) return;
      const parentId =
        session.orchestrationLeadId ??
        orchestrator.forSession(sessionId)?.leadId;
      if (parentId && parentId !== sessionId) {
        setInspectedWorkerId(sessionId);
        session = await ensureOpenSession(parentId);
        if (!session) return;
      }
      if (looksLikeProject(session.cwd))
        setProjectCwd(normalizeProjectPath(session.cwd));
      const linkedUpdate = linkedSessionUpdatesRef.current.get(session.id);
      if (focusOpenSession(session.id)) {
        if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
        return;
      }
      if (replaceBlankPaneWithSession(session)) {
        if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
        return;
      }
      const tab = newTab(session.id);
      appendTab(tab, session.cwd);
      setActiveTabId(tab.id);
      setComposerFocused(true);
      if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
    },
    [
      appendTab,
      ensureOpenSession,
      focusOpenSession,
      replaceBlankPaneWithSession,
      revealLinkedSessionUpdate,
    ],
  );

  const openReminderSession = useCallback(
    async (sessionId: string) => {
      const session = await ensureOpenSession(sessionId);
      if (!session)
        throw new Error("This conversation is no longer available.");
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setMemoryViewOpen(false);
      setNetworkViewOpen(false);
      setChatViewOpen(false);
      setDesignViewOpen?.(false);
      setSpaceSelection(null);
      setSettingsOpen(false);
      setFilePickerOpen(false);
      setSidebarTab("sessions", session.cwd);
      setProjectCwd(session.cwd);
      setRecents(rememberProject(session.cwd));
      await onSelectHistorySession(sessionId);
    },
    [ensureOpenSession, onSelectHistorySession],
  );

  const ensureReminderSessionsSaved = useCallback(
    async (ids: readonly string[]) => {
      for (const id of ids) {
        const session = sessionsRef.current.find(
          (session) => session.id === id,
        );
        if (session && !(await upsertSession(session))) {
          throw new Error(
            "Send a message in this conversation before setting a reminder.",
          );
        }
      }
    },
    [],
  );

  return {
    focusOpenSession,
    invalidateLoadedSession,
    ensureOpenSession,
    onPrefetchHistorySession,
    revealLinkedSessionUpdate,
    onAskInboxItem,
    onRestartInboxAsk,
    onSelectHistorySession,
    openReminderSession,
    ensureReminderSessionsSaved,
  };
}
