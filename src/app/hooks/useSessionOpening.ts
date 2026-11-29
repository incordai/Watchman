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

function focusOpenSessionInTabs(
  input: SessionOpeningInput,
  sessionId: string,
): boolean {
  const tab = findOpenSessionTab(input.tabsRef.current, input.sessionsRef.current, sessionId);
  if (!tab) return false;
  input.loadedSessionCache.current.delete(sessionId);
  input.setActiveTabId(tab.id);
  input.setTabs((prev) =>
    prev.map((entry) => (entry.id === tab.id ? { ...entry, focusedId: sessionId } : entry)),
  );
  input.setComposerFocused(true);
  return true;
}

function replaceBlankPaneInTabs(
  input: SessionOpeningInput,
  session: Session,
): boolean {
  const tab =
    input.tabsRef.current.find((entry) => entry.id === input.activeTabIdRef.current) ??
    input.tabsRef.current[0];
  if (!tab) return false;
  const sessions = input.sessionsRef.current;
  const paneId = isBlankSession(sessions.find((entry) => entry.id === tab.focusedId))
    ? tab.focusedId
    : leafIds(tab.layout).find((id) =>
        isBlankSession(sessions.find((entry) => entry.id === id)),
      );
  if (!paneId || paneId === session.id) return false;

  input.lastPersisted.current.delete(paneId);
  const blank = sessions.find((entry) => entry.id === paneId);
  if (blank) void forgetHarnessSession(blank.harness, paneId);
  input.setSessions((prev) => {
    const next = prev.filter((entry) => entry.id !== paneId);
    return next.some((entry) => entry.id === session.id) ? next : [...next, session];
  });
  input.setTabs((prev) =>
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
  input.setActiveTabId(tab.id);
  input.setComposerFocused(true);
  return true;
}

function loadStoredSessionOnce(
  input: SessionOpeningInput,
  sessionId: string,
): Promise<Session | null> {
  const cached = input.loadedSessionCache.current.get(sessionId);
  if (cached) {
    input.loadedSessionCache.current.delete(sessionId);
    return Promise.resolve(cached);
  }
  const pending = input.sessionLoads.current.get(sessionId);
  if (pending) return pending;

  const epoch = input.sessionLoadEpochs.current.get(sessionId) ?? 0;
  const loading = readSession(sessionId)
    .then((loaded) => {
      if (
        !loaded ||
        input.removingSessionIds.current.has(sessionId) ||
        (input.sessionLoadEpochs.current.get(sessionId) ?? 0) !== epoch
      ) {
        return null;
      }
      return loaded;
    })
    .catch((error: unknown) => {
      reportError(`open-session:${sessionId}`, "Couldn't open this session", {
        say: "This session did not open. Check your connection and tap it again.",
        details: reasonText(error),
      });
      return null;
    });
  input.sessionLoads.current.set(sessionId, loading);
  void loading.then(() => {
    if (input.sessionLoads.current.get(sessionId) === loading) {
      input.sessionLoads.current.delete(sessionId);
    }
  });
  return loading;
}

function scheduleSessionRepair(input: SessionOpeningInput, restored: Session): void {
  void repairSession(restored, { persist: false })
    .then((repaired) => {
      if (repaired.blocks === restored.blocks) return;
      let changed = false;
      const updated = input.sessionsRef.current.map((session) => {
        if (session.id !== restored.id) return session;
        const repairedSession = applySessionRepair(session, restored, repaired);
        changed ||= repairedSession !== session;
        return repairedSession;
      });
      if (!changed) return;
      input.sessionsRef.current = updated;
      input.setSessions(updated);
    })
    .catch(() => undefined);
}

async function ensureSessionIsOpen(
  input: SessionOpeningInput,
  loadStoredSession: (sessionId: string) => Promise<Session | null>,
  sessionId: string,
): Promise<Session | null> {
  const open = input.sessionsRef.current.find((session) => session.id === sessionId);
  if (open) return open;

  input.openingSessionIds.current.add(sessionId);
  const restored = await loadStoredSession(sessionId);
  if (!restored || input.removingSessionIds.current.has(sessionId)) {
    input.openingSessionIds.current.delete(sessionId);
    void input.refreshHistory(input.sidebarCwd);
    return null;
  }
  input.loadedSessionCache.current.delete(sessionId);
  const appeared = input.sessionsRef.current.find((session) => session.id === sessionId);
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
  input.lastPersisted.current.set(restored.id, persistFingerprint(restored));
  if (!input.sessionsRef.current.some((session) => session.id === restored.id)) {
    const next = [...input.sessionsRef.current, restored];
    input.sessionsRef.current = next;
    input.setSessions(next);
    scheduleSessionRepair(input, restored);
  }
  return restored;
}

function prefetchStoredSession(
  input: SessionOpeningInput,
  loadStoredSession: (sessionId: string) => Promise<Session | null>,
  sessionId: string,
): void {
  if (
    input.removingSessionIds.current.has(sessionId) ||
    input.sessionsRef.current.some((session) => session.id === sessionId) ||
    input.loadedSessionCache.current.has(sessionId) ||
    input.sessionLoads.current.has(sessionId) ||
    input.activeSessionPrefetch.current
  ) {
    return;
  }
  const loading = loadStoredSession(sessionId);
  input.activeSessionPrefetch.current = loading;
  void loading.then((loaded) => {
    if (
      loaded &&
      !input.removingSessionIds.current.has(sessionId) &&
      !input.sessionsRef.current.some((session) => session.id === sessionId)
    ) {
      rememberLoadedSession(input.loadedSessionCache.current, loaded);
    }
    if (input.activeSessionPrefetch.current === loading) {
      input.activeSessionPrefetch.current = null;
    }
  });
}

function fetchLinkedSessionUpdate(
  input: SessionOpeningInput,
  sessionId: string,
  update: LinkedSessionUpdate,
): void {
  const session = input.sessionsRef.current.find((entry) => entry.id === sessionId);
  if (!session?.linkedWorkItem) return;
  if (
    session.linkedWorkItemUpdateCard?.updatedAt === update.updatedAt &&
    session.linkedWorkItemUpdateCard.status !== "error"
  ) {
    return;
  }
  if (input.linkedWorkItemActivityFetches.current.get(sessionId) === update.updatedAt) {
    return;
  }
  const pending = pendingLinkedWorkItemUpdateCard(update);
  input.linkedWorkItemActivityFetches.current.set(sessionId, update.updatedAt);
  input.setLinkedWorkItemUpdateCard(sessionId, (current) =>
    current?.updatedAt === update.updatedAt && current.status === "ready"
      ? current
      : undefined,
  );

  const settle = (card: LinkedWorkItemUpdateCard) => {
    if (input.linkedWorkItemActivityFetches.current.get(sessionId) !== pending.updatedAt) {
      return;
    }
    input.linkedWorkItemActivityFetches.current.delete(sessionId);
    if (input.linkedSessionUpdatesRef.current.get(sessionId)?.updatedAt !== pending.updatedAt) {
      return;
    }
    input.setLinkedWorkItemUpdateCard(sessionId, () => card);
  };

  void githubWorkItemThread(
    session.cwd,
    session.linkedWorkItem.repo,
    session.linkedWorkItem.kind,
    session.linkedWorkItem.number,
    { force: true },
  ).then(
    (thread) => settle(completeLinkedWorkItemUpdateCard(pending, thread)),
    () => settle(failLinkedWorkItemUpdateCard(pending)),
  );
}

async function resolveInboxItemDescription(item: InboxItem): Promise<string | undefined> {
  if (item.provider === "linear" || item.provider === "jira") {
    return inboxTrackerDescription(item);
  }
  if (item.provider === "gitlab" && (item.kind === "issue" || item.kind === "pr")) {
    const details =
      peekGitlabWorkItemDetails(item.repo, item.kind, item.number) ??
      (await gitlabWorkItemDetails(item.repo, item.kind, item.number));
    return details.body;
  }
  if (item.provider === "azuredevops" && (item.kind === "issue" || item.kind === "pr")) {
    const details =
      peekAzureDevOpsWorkItemDetails(item.repo, item.kind, item.number) ??
      (await azureDevOpsWorkItemDetails(item.repo, item.kind, item.number));
    return details.body;
  }
  return undefined;
}

function openInboxAskSession(
  input: SessionOpeningInput,
  item: InboxItem,
): Promise<string> {
  const key = inboxAskKey(item);
  const pending = input.openingInboxSessions.current.get(key);
  if (pending) return pending;
  const opening = (async () => {
    let session = input.sessionsRef.current.find((entry) => entry.inboxAsk?.key === key);
    if (!session) {
      const candidate = item.projectPath || input.sidebarCwd;
      const cwd =
        candidate && candidate !== "~"
          ? candidate
          : await invoke<string>("default_cwd");
      const description = await resolveInboxItemDescription(item);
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
      input.sessionsRef.current = [...input.sessionsRef.current, session];
      input.setSessions(input.sessionsRef.current);
    }
    return session.id;
  })();
  input.openingInboxSessions.current.set(key, opening);
  void opening.then(
    () => input.openingInboxSessions.current.delete(key),
    () => input.openingInboxSessions.current.delete(key),
  );
  return opening;
}

async function restartInboxAskSession(
  input: SessionOpeningInput,
  onAskInboxItem: (item: InboxItem) => Promise<string>,
  item: InboxItem,
): Promise<string> {
  const id = await onAskInboxItem(item);
  const current = input.sessionsRef.current.find((session) => session.id === id)!;
  input.removingSessionIds.current.add(id);
  try {
    await input.stopSessionForRemoval(id);
    const stopped = input.sessionsRef.current.find((session) => session.id === id) ?? current;
    await Promise.all(
      sessionChildHarnesses(stopped).map((harness) => forgetHarnessSession(harness, id)),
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
    const next = input.sessionsRef.current.map((session) =>
      session.id === id ? fresh : session,
    );
    input.sessionsRef.current = next;
    input.setSessions(next);
    input.setInboxAskPortal((portal) =>
      portal?.sessionId === id ? { ...portal, sessionId: fresh.id } : portal,
    );
    return fresh.id;
  } finally {
    input.removingSessionIds.current.delete(id);
  }
}

async function selectHistorySessionInWorkspace(params: {
  input: SessionOpeningInput;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  focusOpenSession: (sessionId: string) => boolean;
  replaceBlankPaneWithSession: (session: Session) => boolean;
  revealLinkedSessionUpdate: (sessionId: string, update: LinkedSessionUpdate) => void;
  sessionId: string;
}): Promise<void> {
  const {
    input,
    ensureOpenSession,
    focusOpenSession,
    replaceBlankPaneWithSession,
    revealLinkedSessionUpdate,
    sessionId,
  } = params;
  input.workspaceNavigation.cancel();
  let session = await ensureOpenSession(sessionId);
  if (!session || session.inboxAsk) return;
  const parentId =
    session.orchestrationLeadId ?? orchestrator.forSession(sessionId)?.leadId;
  if (parentId && parentId !== sessionId) {
    input.setInspectedWorkerId(sessionId);
    session = await ensureOpenSession(parentId);
    if (!session) return;
  }
  if (looksLikeProject(session.cwd)) {
    input.setProjectCwd(normalizeProjectPath(session.cwd));
  }
  const linkedUpdate = input.linkedSessionUpdatesRef.current.get(session.id);
  if (focusOpenSession(session.id) || replaceBlankPaneWithSession(session)) {
    if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
    return;
  }
  const tab = newTab(session.id);
  input.appendTab(tab, session.cwd);
  input.setActiveTabId(tab.id);
  input.setComposerFocused(true);
  if (linkedUpdate) revealLinkedSessionUpdate(session.id, linkedUpdate);
}

function closeViewsForReminder(views: SessionOpeningInput["views"]): void {
  views.setSearchViewOpen(false);
  views.setInboxViewOpen(false);
  views.setNotesViewOpen(false);
  views.setAutomationsViewOpen(false);
  views.setMemoryViewOpen(false);
  views.setNetworkViewOpen(false);
  views.setChatViewOpen(false);
  views.setDesignViewOpen?.(false);
  views.setSpaceSelection(null);
  views.setSettingsOpen(false);
  views.setFilePickerOpen(false);
}

function useInboxAskOpening(input: SessionOpeningInput) {
  const onAskInboxItem = useCallback(
    (item: InboxItem) => openInboxAskSession(input, item),
    [input.sidebarCwd],
  );
  const onRestartInboxAsk = useCallback(
    (item: InboxItem) => restartInboxAskSession(input, onAskInboxItem, item),
    [onAskInboxItem, input.stopSessionForRemoval],
  );
  useEffect(() => {
    if (!input.inboxAskPortal || !input.inboxViewOpen) return;
    input.setComposerFocused(true);
  }, [input.inboxAskPortal, input.inboxViewOpen]);
  return { onAskInboxItem, onRestartInboxAsk };
}

export function useSessionOpening(input: SessionOpeningInput) {
  const focusOpenSession = useCallback(
    (sessionId: string) => focusOpenSessionInTabs(input, sessionId),
    [],
  );
  const replaceBlankPaneWithSession = useCallback(
    (session: Session) => replaceBlankPaneInTabs(input, session),
    [],
  );
  const invalidateLoadedSession = useCallback((sessionId: string) => {
    input.openingSessionIds.current.delete(sessionId);
    input.loadedSessionCache.current.delete(sessionId);
    input.sessionLoads.current.delete(sessionId);
    input.sessionLoadEpochs.current.set(
      sessionId,
      (input.sessionLoadEpochs.current.get(sessionId) ?? 0) + 1,
    );
  }, []);
  const loadStoredSession = useCallback(
    (sessionId: string) => loadStoredSessionOnce(input, sessionId),
    [],
  );
  const ensureOpenSession = useCallback(
    (sessionId: string) => ensureSessionIsOpen(input, loadStoredSession, sessionId),
    [loadStoredSession, input.refreshHistory, input.sidebarCwd],
  );
  const onPrefetchHistorySession = useCallback(
    (sessionId: string) => prefetchStoredSession(input, loadStoredSession, sessionId),
    [loadStoredSession],
  );
  const revealLinkedSessionUpdate = useCallback(
    (sessionId: string, update: LinkedSessionUpdate) =>
      fetchLinkedSessionUpdate(input, sessionId, update),
    [input.setLinkedWorkItemUpdateCard],
  );
  const { onAskInboxItem, onRestartInboxAsk } = useInboxAskOpening(input);
  const onSelectHistorySession = useCallback(
    (sessionId: string) =>
      selectHistorySessionInWorkspace({
        input,
        ensureOpenSession,
        focusOpenSession,
        replaceBlankPaneWithSession,
        revealLinkedSessionUpdate,
        sessionId,
      }),
    [
      input.appendTab,
      ensureOpenSession,
      focusOpenSession,
      replaceBlankPaneWithSession,
      revealLinkedSessionUpdate,
    ],
  );
  const openReminderSession = useCallback(
    async (sessionId: string) => {
      const session = await ensureOpenSession(sessionId);
      if (!session) throw new Error("This conversation is no longer available.");
      closeViewsForReminder(input.views);
      input.setSidebarTab("sessions", session.cwd);
      input.setProjectCwd(session.cwd);
      input.setRecents(rememberProject(session.cwd));
      await onSelectHistorySession(sessionId);
    },
    [ensureOpenSession, onSelectHistorySession],
  );
  const ensureReminderSessionsSaved = useCallback(async (ids: readonly string[]) => {
    for (const id of ids) {
      const session = input.sessionsRef.current.find((entry) => entry.id === id);
      if (session && !(await upsertSession(session))) {
        throw new Error("Send a message in this conversation before setting a reminder.");
      }
    }
  }, []);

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
