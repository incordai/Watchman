// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useMemo, type MutableRefObject } from "react";
import { useWorktreeRemoval } from "../hooks/useWorktreeRemoval";
import { useSessionWorkingCopy } from "../hooks/useSessionWorkingCopy";
import { useProjectActions } from "../hooks/useProjectActions";
import { useTabClosing } from "../hooks/useTabClosing";
import { useSessionOpening } from "../hooks/useSessionOpening";
import { useTerminalDock } from "../hooks/useTerminalDock";
import { useTabNavigation } from "../hooks/useTabNavigation";
import { useFileTabs } from "../hooks/useFileTabs";
import { useInboxCards } from "../hooks/useInboxCards";
import { usePanePlacement } from "../hooks/usePanePlacement";
import { useSessionTitles } from "../hooks/useSessionTitles";
import { useHistorySessionActions } from "../hooks/useHistorySessionActions";
import type { WorktreeFocus } from "../../features/source-control/model/worktreeFocus";
import {
  leafIds,
  neighborLeafId,
  setSplitRatio,
  type FocusDir,
} from "../../features/workspace/model/layout";
import { pathKey } from "../../shared/lib/paths";
import {
  filterTabsForProject,
  planWorkspaceTabClose,
  sharedBarTabs,
} from "../../features/workspace/model/workspaceTabGroups";
import { useSessionReminders } from "../../features/notifications/hooks/useSessionReminders";
import { markLinkedSessionUpdateSeen } from "../../features/inbox/model/linkedSessionSeen";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";
import type { WorkspacePinAndNav } from "./useWorkspacePinAndNav";
import type { WorkspaceActiveAndStatus } from "./useWorkspaceActiveAndStatus";
import type { WorkspaceBridgeAndPersistence } from "./useWorkspaceBridgeAndPersistence";

function buildViewSetters(core: WorkspaceCoreState) {
  return {
    setSearchViewOpen: core.setSearchViewOpen,
    setInboxViewOpen: core.setInboxViewOpen,
    setNotesViewOpen: core.setNotesViewOpen,
    setAutomationsViewOpen: core.setAutomationsViewOpen,
    setMemoryViewOpen: core.setMemoryViewOpen,
    setNetworkViewOpen: core.setNetworkViewOpen,
    setChatViewOpen: core.setChatViewOpen,
    setDesignViewOpen: core.setDesignViewOpen,
    setSpaceSelection: core.setSpaceSelection,
  };
}

function useTabBarAndDeckNavigation(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  bridge: WorkspaceBridgeAndPersistence;
  openedProjects: string[];
  openedProjectsRef: MutableRefObject<string[]>;
}) {
  const { core, nav, derived, bridge, openedProjects, openedProjectsRef } = opts;
  const tabClosing = useTabClosing({
    tabs: core.tabs, tabsRef: core.tabsRef, setTabs: core.setTabs,
    activeTab: derived.activeTab, activeTabId: core.activeTabId, activeTabIdRef: core.activeTabIdRef,
    activateTab: nav.activateTab, openedProjectsRef, tabCloseScope: core.tabCloseScope,
    tabWorktreeOf: nav.tabWorktreeOf, tabWorkspace: nav.tabWorkspace,
    sessionsRef: core.sessionsRef, setSessions: core.setSessions, persistSession: bridge.persistSession,
    dirtyFilesRef: core.dirtyFilesRef, setDirtyFiles: core.setDirtyFiles,
    projectCwd: core.projectCwd, sidebarCwd: derived.sidebarCwd,
    refreshHistory: bridge.refreshHistory, setComposerFocused: core.setComposerFocused,
  });

  const onCloseTitleTab = useCallback(
    (id: string) => {
      const closePlan = planWorkspaceTabClose({
        tabs: core.tabsRef.current, sessions: core.sessionsRef.current,
        closingTabId: id, scope: core.tabCloseScope, worktreeOf: nav.tabWorktreeOf,
      });
      if (closePlan.action === "keep" && id === core.activeTabIdRef.current) {
        tabClosing.onClosePane();
        return;
      }
      tabClosing.onCloseTab(id);
    },
    [core.activeTabIdRef, core.sessionsRef, core.tabCloseScope, core.tabsRef, nav.tabWorktreeOf, tabClosing],
  );

  const worktreeTabStats = useMemo(() => {
    const stats = new Map<string, { tabs: number; busy: boolean }>();
    if (!derived.sidebarCwd || derived.sidebarCwd === "~") return stats;
    for (const tab of filterTabsForProject(core.tabs, core.sessions, derived.sidebarCwd)) {
      const workspace = nav.tabWorkspace(tab, core.sessions) ?? derived.sidebarCwd;
      const key = pathKey(workspace);
      const entry = stats.get(key) ?? { tabs: 0, busy: false };
      entry.tabs += 1;
      entry.busy ||= leafIds(tab.layout).some((id) => core.sessions.find((s) => s.id === id)?.busy);
      stats.set(key, entry);
    }
    return stats;
  }, [core.sessions, core.tabs, derived.sidebarCwd, nav.tabWorkspace, nav.workspaceNavigation.revision]);

  const deckProjectTabs = useMemo(
    () => sharedBarTabs(core.tabs, core.sessions, openedProjects, core.activeTabId),
    [core.activeTabId, core.sessions, core.tabs, nav.workspaceNavigation.revision, openedProjects],
  );

  const tabNav = useTabNavigation({
    deckProjectTabs, activeTabId: core.activeTabId, activeTabIdRef: core.activeTabIdRef,
    activateTab: nav.activateTab, tabsRef: core.tabsRef, setTabs: core.setTabs,
    sessionsRef: core.sessionsRef, tabVisitRef: core.tabVisitRef,
    tabVisitFromHistoryRef: core.tabVisitFromHistoryRef, commitTabVisit: nav.commitTabVisit,
    workspaceNavigation: nav.workspaceNavigation, inboxAskPortal: core.inboxAskPortal,
    gitCwdRef: derived.gitCwdRef, sidebarCwdRef: derived.sidebarCwdRef,
    setSidebarTab: derived.setSidebarTab, projectOfTab: core.projectOfTab,
    setProjectTerminalFocused: core.setProjectTerminalFocused, setComposerFocused: core.setComposerFocused,
  });

  return { ...tabClosing, onCloseTitleTab, worktreeTabStats, deckProjectTabs, ...tabNav };
}

function useSessionOpeningAndReminders(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  bridge: WorkspaceBridgeAndPersistence;
  inboxCards: ReturnType<typeof useInboxCards>;
}) {
  const { core, nav, derived, bridge, inboxCards } = opts;
  const sessionOpening = useSessionOpening({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    tabsRef: core.tabsRef, setTabs: core.setTabs,
    activeTabIdRef: core.activeTabIdRef, setActiveTabId: nav.setActiveTabId,
    appendTab: nav.appendTab, setComposerFocused: core.setComposerFocused,
    loadedSessionCache: core.loadedSessionCache, sessionLoads: core.sessionLoads,
    sessionLoadEpochs: core.sessionLoadEpochs, openingSessionIds: core.openingSessionIds,
    activeSessionPrefetch: core.activeSessionPrefetch, removingSessionIds: core.removingSessionIds,
    lastPersisted: core.lastPersisted, stopSessionForRemoval: derived.stopSessionForRemoval,
    refreshHistory: bridge.refreshHistory, sidebarCwd: derived.sidebarCwd,
    setProjectCwd: core.setProjectCwd, setRecents: core.setRecents,
    setSidebarTab: derived.setSidebarTab, workspaceNavigation: nav.workspaceNavigation,
    setInspectedWorkerId: core.setInspectedWorkerId,
    linkedSessionUpdatesRef: core.linkedSessionUpdatesRef,
    linkedWorkItemActivityFetches: core.linkedWorkItemActivityFetches,
    setLinkedWorkItemUpdateCard: inboxCards.setLinkedWorkItemUpdateCard,
    openingInboxSessions: core.openingInboxSessions,
    inboxAskPortal: core.inboxAskPortal, setInboxAskPortal: core.setInboxAskPortal,
    inboxViewOpen: core.inboxViewOpen,
    views: { ...buildViewSetters(core), setSettingsOpen: core.setSettingsOpen, setFilePickerOpen: core.setFilePickerOpen },
  });

  const reminderIds = useMemo(() => core.sessions.filter((s) => !s.inboxAsk).map((s) => s.id), [core.sessions]);
  const sessionReminders = useSessionReminders(
    sessionOpening.openReminderSession,
    sessionOpening.ensureReminderSessionsSaved,
    reminderIds,
  );

  const dismissNoticesForContinuedSession = useCallback(
    (sessionId: string) => {
      void sessionReminders.dismissDue(sessionId);
      const updatedAt = core.sessionsRef.current.find((s) => s.id === sessionId)?.linkedWorkItemUpdateCard?.updatedAt;
      if (updatedAt == null) return;
      markLinkedSessionUpdateSeen(sessionId, updatedAt);
      inboxCards.setLinkedWorkItemUpdateCard(sessionId, (card) => (card?.updatedAt === updatedAt ? undefined : card));
    },
    [core.sessionsRef, inboxCards.setLinkedWorkItemUpdateCard, sessionReminders.dismissDue],
  );

  return { ...sessionOpening, sessionReminders, dismissNoticesForContinuedSession };
}

function useHistoryAndWorktreeDomainHooks(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  bridge: WorkspaceBridgeAndPersistence;
  opening: ReturnType<typeof useSessionOpeningAndReminders>;
}) {
  const { core, nav, derived, bridge, opening } = opts;
  const panePlacement = usePanePlacement({
    tabsRef: core.tabsRef, setTabs: core.setTabs,
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    setActiveTabId: nav.setActiveTabId, ensureOpenSession: opening.ensureOpenSession,
    lastPersisted: core.lastPersisted, tabCloseScope: core.tabCloseScope,
    projectCwdRef: core.projectCwdRef, setProjectTerminalFocused: core.setProjectTerminalFocused,
    setComposerFocused: core.setComposerFocused,
  });

  const sessionTitles = useSessionTitles({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    history: core.history, sidebarCwd: derived.sidebarCwd,
    invalidateLoadedSession: opening.invalidateLoadedSession,
    loadedSessionCache: core.loadedSessionCache, lastPersisted: core.lastPersisted,
    persistSession: bridge.persistSession, refreshHistory: bridge.refreshHistory,
  });

  const worktreeRemoval = useWorktreeRemoval({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    tabsRef: core.tabsRef, projectTerminalsRef: core.projectTerminalsRef,
    removingWorktreePaths: core.removingWorktreePaths, switchingWorktrees: core.switchingWorktrees,
    removingSessionIds: core.removingSessionIds, pendingPersist: core.pendingPersist,
    lastPersisted: core.lastPersisted, invalidateLoadedSession: opening.invalidateLoadedSession,
    stopSessionForRemoval: derived.stopSessionForRemoval, projectCwdRef: core.projectCwdRef,
    setProjectCwd: core.setProjectCwd, recents: core.recents, setRecents: core.setRecents,
    setHistory: core.setHistory, setStoredLinkedSessions: core.setStoredLinkedSessions,
  });

  const historyActions = useHistorySessionActions({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    history: core.history, setHistory: core.setHistory, setStoredLinkedSessions: core.setStoredLinkedSessions,
    tabsRef: core.tabsRef, setTabs: core.setTabs, activeTabIdRef: core.activeTabIdRef,
    activateTab: nav.activateTab, setComposerFocused: core.setComposerFocused,
    dirtyFilesRef: core.dirtyFilesRef, setDirtyFiles: core.setDirtyFiles,
    removingSessionIds: core.removingSessionIds, switchingWorktrees: core.switchingWorktrees,
    deleteConfirmationPending: core.deleteConfirmationPending, setSessionDeleteDialog: core.setSessionDeleteDialog,
    pendingPersist: core.pendingPersist, lastPersisted: core.lastPersisted,
    loadedSessionCache: core.loadedSessionCache, sessionLoads: core.sessionLoads,
    invalidateLoadedSession: opening.invalidateLoadedSession, stopSessionForRemoval: derived.stopSessionForRemoval,
    onRemoveWorktree: worktreeRemoval.onRemoveWorktree, onCheckWorktreeRemoval: worktreeRemoval.onCheckWorktreeRemoval,
    refreshHistory: bridge.refreshHistory, tabCloseScope: core.tabCloseScope,
    sidebarCwd: derived.sidebarCwd, setLinkedWorkItemPanels: core.setLinkedWorkItemPanels,
    projectTerminalFocusedRef: core.projectTerminalFocusedRef, searchViewOpenRef: core.searchViewOpenRef,
    inboxViewOpenRef: core.inboxViewOpenRef, notesViewOpenRef: core.notesViewOpenRef,
    automationsViewOpenRef: core.automationsViewOpenRef, memoryViewOpenRef: core.memoryViewOpenRef,
    networkViewOpenRef: core.networkViewOpenRef, chatViewOpenRef: core.chatViewOpenRef,
    designViewOpenRef: core.designViewOpenRef, spaceViewOpenRef: core.spaceViewOpenRef,
    settingsOpenRef: core.settingsOpenRef, filePickerOpenRef: core.filePickerOpenRef,
    whatsNewVersionRef: core.whatsNewVersionRef,
  });

  return { ...panePlacement, ...sessionTitles, ...worktreeRemoval, ...historyActions };
}

function useWorkingCopyProjectAndFileHooks(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  bridge: WorkspaceBridgeAndPersistence;
  invalidateLoadedSession: (id: string) => void;
  desktopFolders: string[];
}) {
  const { core, nav, derived, bridge, invalidateLoadedSession, desktopFolders } = opts;
  const workingCopy = useSessionWorkingCopy({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    persistSession: bridge.persistSession, invalidateLoadedSession,
    setProjectCwd: core.setProjectCwd, setRecents: core.setRecents,
    refreshHistory: bridge.refreshHistory, setTabs: core.setTabs,
    appendTab: nav.appendTab, setActiveTabId: nav.setActiveTabId,
    setComposerFocused: core.setComposerFocused, projectOfTab: core.projectOfTab,
    currentCheckoutChosen: core.currentCheckoutChosen, removingSessionIds: core.removingSessionIds,
    removingWorktreePaths: core.removingWorktreePaths, switchingWorktrees: core.switchingWorktrees,
    pendingPersist: core.pendingPersist, workspacePins: nav.workspacePins,
  });
  nav.moveSessionRef.current = (id, tree, isCurrent) =>
    workingCopy.onWorktreeChange(id, tree, false, isCurrent);

  const projectActions = useProjectActions({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    persistSession: bridge.persistSession, invalidateLoadedSession,
    loadedSessionCache: core.loadedSessionCache, sessionLoads: core.sessionLoads,
    pendingPersist: core.pendingPersist, lastPersisted: core.lastPersisted,
    turnGen: core.turnGen, setHistory: core.setHistory, setStoredLinkedSessions: core.setStoredLinkedSessions,
    setLoadedProjects: core.setLoadedProjects, tabsRef: core.tabsRef, setTabs: core.setTabs,
    insertBeside: nav.insertBeside, activeTabId: core.activeTabId, activeTabIdRef: core.activeTabIdRef,
    setActiveTabId: nav.setActiveTabId, activateTab: nav.activateTab,
    setComposerFocused: core.setComposerFocused, setDirtyFiles: core.setDirtyFiles,
    projectCwd: core.projectCwd, projectCwdRef: core.projectCwdRef, setProjectCwd: core.setProjectCwd,
    sidebarCwdRef: derived.sidebarCwdRef, setRecents: core.setRecents,
    readProjectReturnMemory: nav.readProjectReturnMemory, setSidebarTabSelection: derived.setSidebarTabSelection,
    projectTerminalsRef: core.projectTerminalsRef, setProjectTerminals: core.setProjectTerminals,
    desktopFolders, workspaceNavigation: nav.workspaceNavigation,
    onCwdChange: workingCopy.onCwdChange, onRefusedFolder: core.onRefusedFolder,
    views: buildViewSetters(core),
  });

  const fileTabs = useFileTabs({
    tabsRef: core.tabsRef, setTabs: core.setTabs, activeTabId: core.activeTabId,
    activeTabIdRef: core.activeTabIdRef, activateTab: nav.activateTab, setActiveTabId: nav.setActiveTabId,
    insertBesideActive: nav.insertBesideActive, sessionsRef: core.sessionsRef,
    gitCwdRef: derived.gitCwdRef, sidebarCwdRef: derived.sidebarCwdRef,
    editorNavigationToken: core.editorNavigationToken, setEditorNavigation: core.setEditorNavigation,
    setDirtyFiles: core.setDirtyFiles, setFileErrorCounts: core.setFileErrorCounts,
    setProjectTerminalFocused: core.setProjectTerminalFocused, setComposerFocused: core.setComposerFocused,
  });

  return { ...workingCopy, ...projectActions, ...fileTabs };
}

export function useWorkspaceTabAndSessionHooks(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  bridge: WorkspaceBridgeAndPersistence;
  desktopFolders: string[];
  openedProjects: string[];
  openedProjectsRef: MutableRefObject<string[]>;
}) {
  const { core, nav, derived, bridge, desktopFolders, openedProjects, openedProjectsRef } = opts;

  const inboxCards = useInboxCards({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    active: derived.active, sessionDefaults: derived.sessionDefaults,
    projectCwd: core.projectCwd, setSidebarTab: derived.setSidebarTab,
    appendTab: nav.appendTab, setActiveTabId: nav.setActiveTabId,
    setComposerFocused: core.setComposerFocused,
    ...buildViewSetters(core),
  });

  const onRevealWorkspace = useCallback(() => {
    core.setSettingsOpen(false);
    core.setFilePickerOpen(false);
    core.setSearchViewOpen(false);
    core.setInboxViewOpen(false);
    core.setNotesViewOpen(false);
    core.setAutomationsViewOpen(false);
    core.setMemoryViewOpen(false);
    core.setNetworkViewOpen(false);
    core.setChatViewOpen(false);
    core.setDesignViewOpen(false);
    core.setSpaceSelection(null);
  }, [core]);

  const terminalDock = useTerminalDock({
    sessionsRef: core.sessionsRef, setSessions: core.setSessions, lastPersisted: core.lastPersisted,
    tabsRef: core.tabsRef, setTabs: core.setTabs, activeTab: derived.activeTab,
    activeTabIdRef: core.activeTabIdRef, setActiveTabId: nav.setActiveTabId,
    appendTab: nav.appendTab, projectCwd: core.projectCwd, projectCwdRef: core.projectCwdRef,
    sidebarCwd: derived.sidebarCwd, gitCwd: derived.gitCwd,
    projectTerminalsRef: core.projectTerminalsRef, setProjectTerminals: core.setProjectTerminals,
    lastDockSideRef: core.lastDockSideRef, setLastDockSide: core.setLastDockSide,
    setProjectTerminalFocused: core.setProjectTerminalFocused, setComposerFocused: core.setComposerFocused,
    setTerminalAgentDialogOpen: core.setTerminalAgentDialogOpen,
    onRevealWorkspace,
  });

  const tabBar = useTabBarAndDeckNavigation({ core, nav, derived, bridge, openedProjects, openedProjectsRef });
  const opening = useSessionOpeningAndReminders({ core, nav, derived, bridge, inboxCards });
  const historyAndWorktrees = useHistoryAndWorktreeDomainHooks({ core, nav, derived, bridge, opening });
  const projectAndFiles = useWorkingCopyProjectAndFileHooks({
    core, nav, derived, bridge, invalidateLoadedSession: opening.invalidateLoadedSession, desktopFolders,
  });

  const onFocusDir = useCallback(
    (dir: FocusDir) => {
      if (!derived.activeTab) return;
      const next = neighborLeafId(derived.activeTab.layout, derived.activeTab.focusedId, dir);
      if (next) tabBar.onFocusPane(next);
    },
    [derived.activeTab, tabBar.onFocusPane],
  );
  const onRatio = useCallback(
    (tabId: string, splitId: string, index: number, ratio: number) => {
      core.setTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, layout: setSplitRatio(t.layout, splitId, index, ratio) } : t)),
      );
    },
    [core.setTabs],
  );
  const onSelectWorkspace = useCallback(
    (focus?: WorktreeFocus) => {
      core.setProjectCwd(derived.sidebarCwdRef.current);
      nav.workspaceNavigation.selectWorkspace(derived.sidebarCwdRef.current, focus);
    },
    [core.setProjectCwd, derived.sidebarCwdRef, nav.workspaceNavigation.selectWorkspace],
  );

  return {
    ...inboxCards,
    ...terminalDock,
    ...tabBar,
    ...opening,
    ...historyAndWorktrees,
    ...projectAndFiles,
    onFocusDir,
    onRatio,
    onSelectWorkspace,
  };
}

export type WorkspaceTabAndSessionHooks = ReturnType<typeof useWorkspaceTabAndSessionHooks>;
