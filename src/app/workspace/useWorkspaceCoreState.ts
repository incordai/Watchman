// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ScheduledFlush } from "../model/harnessFlush";
import type { NewProjectAsk } from "../model/newProjectHost";
import { onOrchestratorClosed } from "../../features/sessions/model/orchestratorClosed";
import { withOrchestratorClosed } from "../../features/sessions/model/handoff";
import { orchestrator } from "../../features/orchestration/model/orchestrator";
import { isPhoneMode } from "../mobile/phoneLayout";
import type { ResumeLog } from "../../features/sessions/model/agentWatch";
import type { MemoryHandoffWrite } from "../../features/sessions/model/memoryHandoff";
import { lastUserBlockId, providerSignInRequestKey } from "../workspaceTabModel";
import {
  loadQuestionPopups,
  subscribeAgentSettings,
} from "../../features/settings/model/agentSettings";
import type { LinkedWorkItemPanelState } from "../hooks/useHistorySessionActions";
import type { Submit } from "../workspaceSubmit";
import {
  loadProjectRailOpen,
  loadSessionSidebarOpen,
} from "../../features/settings/model/appearance";
import { newTab, type WorkspaceTab } from "../../features/workspace/model/layout";
import {
  findProjectTerminal,
  type DockSide,
  type ProjectTerminalDock as ProjectTerminal,
} from "../../features/projects/model/projectTerminal";
import {
  NO_CHAT_BROWSER,
  type ChatBrowser,
} from "../../features/browser/model/chatBrowserTabs";
import {
  latestTurnNeedsHarnessLogin,
  stopHarnessTextPrompts,
  type HarnessEvent,
} from "../../integrations/harness";
import { supportsHarnessLogin } from "../../integrations/harness/core/authSupport";
import { createEditedResendCoordinator } from "../../features/sessions/model/editLastTurn";
import type { EditorNavigationTarget } from "../../features/search/model/search";
import type { synchronizeProjectLocation } from "../../features/projects/model/projectLocation";
import {
  lastProjectPath,
  loadRecents,
  looksLikeProject,
  normalizeProjectPath,
  rememberProject,
} from "../../features/projects/model/recents";
import {
  newDefaultSession,
  type Session,
  type UsageLimit,
} from "../../features/sessions/model/session";
import {
  persistFingerprint,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import { TranscriptPool } from "../../features/sessions/ui/TranscriptPool";
import { emptyTabVisitHistory } from "../../features/workspace/model/tabVisitHistory";
import type { SettingsAnchor } from "../../features/settings/ui/SettingsView";
import type { InboxSessionPortal } from "../../features/inbox/ui/InboxDiscussionPanel";
import { MemoryPriming } from "../../features/sessions/model/memoryPriming";
import type { SpaceSelection } from "../../features/spaces/model/spaces";
import type { LinkedSessionUpdate } from "../../features/inbox/model/linkedSessionUpdates";
import {
  loadAutoWorktree,
  loadCollapsedProjectRailMode,
  loadLiveAgentsEnabled,
  loadNotesEnabled,
  loadSettingsSection,
  subscribeAutoWorktree,
  subscribeLiveAgentsEnabled,
  subscribeNotesEnabled,
  type CollapsedProjectRailMode,
  type SettingsSectionId,
} from "../../features/settings/model/settings";
import type { ProjectReturnMemory } from "../../features/projects/model/projectReturn";
import type {
  AdminAskState,
  AppProps,
  ProviderSignInRequestState,
  RefusedFolderState,
  SessionDeleteDialogState,
  WorkerDetailRequestState,
} from "./workspaceTypes";

function initialComposerFocused(props: AppProps): boolean {
  if (props.windowTransfer) return true;
  if (!props.resumed) return false;
  const tab =
    props.resumed.tabs.find((entry) => entry.id === props.resumed!.activeTabId) ??
    props.resumed.tabs[0];
  return Boolean(
    tab && props.resumed.sessions.some((session) => session.id === tab.focusedId),
  );
}

function useSurfaceViewStates(notesEnabled: boolean) {
  const [filesSearchOpen, setFilesSearchOpen] = useState(false);
  const [searchFocusToken, setSearchFocusToken] = useState(0);
  const [searchViewOpen, setSearchViewOpen] = useState(false);
  const [searchViewFocusToken, setSearchViewFocusToken] = useState(0);
  const [inboxViewOpen, setInboxViewOpen] = useState(false);
  const [inboxAskPortal, setInboxAskPortal] = useState<InboxSessionPortal | null>(null);
  const [notesViewOpen, setNotesViewOpen] = useState(false);
  const [automationsViewOpen, setAutomationsViewOpen] = useState(false);
  const [memoryViewOpen, setMemoryViewOpen] = useState(false);
  const [networkViewOpen, setNetworkViewOpen] = useState(false);
  const [chatViewOpen, setChatViewOpen] = useState(false);
  const [designViewOpen, setDesignViewOpen] = useState(false);
  const [spaceSelection, setSpaceSelection] = useState<SpaceSelection | null>(null);
  const [keptSpace, setKeptSpace] = useState<SpaceSelection | null>(null);
  if (spaceSelection && spaceSelection !== keptSpace) setKeptSpace(spaceSelection);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    if (!notesEnabled) setNotesViewOpen(false);
  }, [notesEnabled]);

  const searchViewOpenRef = useRef(searchViewOpen);
  searchViewOpenRef.current = searchViewOpen;
  const inboxViewOpenRef = useRef(inboxViewOpen);
  inboxViewOpenRef.current = inboxViewOpen;
  const notesViewOpenRef = useRef(notesViewOpen);
  notesViewOpenRef.current = notesViewOpen;
  const automationsViewOpenRef = useRef(automationsViewOpen);
  automationsViewOpenRef.current = automationsViewOpen;
  const memoryViewOpenRef = useRef(memoryViewOpen);
  memoryViewOpenRef.current = memoryViewOpen;
  const networkViewOpenRef = useRef(networkViewOpen);
  networkViewOpenRef.current = networkViewOpen;
  const chatViewOpenRef = useRef(chatViewOpen);
  chatViewOpenRef.current = chatViewOpen;
  const designViewOpenRef = useRef(designViewOpen);
  designViewOpenRef.current = designViewOpen;
  const spaceViewOpen = spaceSelection !== null;
  const spaceViewOpenRef = useRef(spaceViewOpen);
  spaceViewOpenRef.current = spaceViewOpen;
  const spaceSelectionRef = useRef(spaceSelection);
  spaceSelectionRef.current = spaceSelection;
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;

  const foregroundSurfaceRef = useRef<{ workspaceVisible: boolean; inboxSessionId?: string }>({
    workspaceVisible: true,
  });
  foregroundSurfaceRef.current = {
    workspaceVisible:
      !searchViewOpen && !inboxViewOpen && !notesViewOpen && !automationsViewOpen && !settingsOpen,
    inboxSessionId: inboxViewOpen ? inboxAskPortal?.sessionId : undefined,
  };
  const settingsReturnViewRef = useRef({
    search: false, inbox: false, notes: false, automations: false,
    memory: false, network: false, chat: false, design: false,
    space: null as SpaceSelection | null,
  });

  return {
    filesSearchOpen, setFilesSearchOpen, searchFocusToken, setSearchFocusToken,
    searchViewOpen, setSearchViewOpen, searchViewOpenRef,
    searchViewFocusToken, setSearchViewFocusToken,
    inboxViewOpen, setInboxViewOpen, inboxViewOpenRef,
    inboxAskPortal, setInboxAskPortal,
    notesViewOpen, setNotesViewOpen, notesViewOpenRef,
    automationsViewOpen, setAutomationsViewOpen, automationsViewOpenRef,
    memoryViewOpen, setMemoryViewOpen, memoryViewOpenRef,
    networkViewOpen, setNetworkViewOpen, networkViewOpenRef,
    chatViewOpen, setChatViewOpen, chatViewOpenRef,
    designViewOpen, setDesignViewOpen, designViewOpenRef,
    spaceSelection, setSpaceSelection, spaceSelectionRef,
    spaceViewOpen, spaceViewOpenRef, keptSpace,
    settingsOpen, setSettingsOpen, settingsOpenRef,
    foregroundSurfaceRef, settingsReturnViewRef,
  };
}

function useDialogsAndSettingsState(props: AppProps, sessions: Session[]) {
  const [sessionDeleteDialog, setSessionDeleteDialog] = useState<SessionDeleteDialogState>();
  const [inspectedWorkerId, setInspectedWorkerId] = useState<string | null>(null);
  const [workerDetailRequest, setWorkerDetailRequest] = useState<WorkerDetailRequestState | null>(null);
  const [collapsedProjectRailMode, setCollapsedProjectRailMode] =
    useState<CollapsedProjectRailMode>(loadCollapsedProjectRailMode);
  const [updateNotice, setUpdateNotice] = useState(props.installedUpdate ?? null);
  const [whatsNewVersion, setWhatsNewVersion] = useState<string | null>(null);
  const whatsNewVersionRef = useRef(whatsNewVersion);
  whatsNewVersionRef.current = whatsNewVersion;
  const [providerSignInRequest, setProviderSignInRequest] =
    useState<ProviderSignInRequestState | null>(null);
  const seenProviderSignInRequestsRef = useRef<Set<string> | null>(null);
  const seenProviderSignInRequests =
    seenProviderSignInRequestsRef.current ??
    (seenProviderSignInRequestsRef.current = new Set(
      sessions.flatMap((s) =>
        supportsHarnessLogin(s.harness) && latestTurnNeedsHarnessLogin(s.blocks)
          ? [providerSignInRequestKey(s)]
          : [],
      ),
    ));
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>(loadSettingsSection);
  const [settingsAnchor, setSettingsAnchor] = useState<SettingsAnchor | null>(null);
  const [notificationProjectPath, setNotificationProjectPath] = useState<string | null>(null);
  const [notificationSettingsRequest, setNotificationSettingsRequest] = useState(0);
  const [editorNavigation, setEditorNavigation] = useState<EditorNavigationTarget | null>(null);
  const editorNavigationToken = useRef(0);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const filePickerOpenRef = useRef(filePickerOpen);
  filePickerOpenRef.current = filePickerOpen;
  const [terminalAgentDialogOpen, setTerminalAgentDialogOpen] = useState(false);
  const openTerminalAgentDialog = useCallback(() => setTerminalAgentDialogOpen(true), []);
  const [filePickerInitialQuery, setFilePickerInitialQuery] = useState("");
  const [filePickerResetToken, setFilePickerResetToken] = useState(0);
  const [adminAsk, setAdminAsk] = useState<AdminAskState | null>(null);
  const adminAskPending = useRef(false);
  const [newProjectAsk, setNewProjectAsk] = useState<NewProjectAsk | null>(null);
  const newProjectAskPending = useRef(false);
  const [refusedFolder, setRefusedFolder] = useState<RefusedFolderState | null>(null);
  const onRefusedFolder = useCallback(
    (folder: string, place: string) => setRefusedFolder({ folder, place }),
    [],
  );

  return {
    sessionDeleteDialog, setSessionDeleteDialog,
    inspectedWorkerId, setInspectedWorkerId,
    workerDetailRequest, setWorkerDetailRequest,
    collapsedProjectRailMode, setCollapsedProjectRailMode,
    updateNotice, setUpdateNotice,
    whatsNewVersion, setWhatsNewVersion, whatsNewVersionRef,
    providerSignInRequest, setProviderSignInRequest, seenProviderSignInRequests,
    settingsSection, setSettingsSection, settingsAnchor, setSettingsAnchor,
    notificationProjectPath, setNotificationProjectPath,
    notificationSettingsRequest, setNotificationSettingsRequest,
    editorNavigation, setEditorNavigation, editorNavigationToken,
    filePickerOpen, setFilePickerOpen, filePickerOpenRef,
    terminalAgentDialogOpen, setTerminalAgentDialogOpen, openTerminalAgentDialog,
    filePickerInitialQuery, setFilePickerInitialQuery,
    filePickerResetToken, setFilePickerResetToken,
    adminAsk, setAdminAsk, adminAskPending,
    newProjectAsk, setNewProjectAsk, newProjectAskPending,
    refusedFolder, setRefusedFolder, onRefusedFolder,
  };
}

function usePersistenceTrackingRefs(props: AppProps) {
  const lastPersisted = useRef(new Map<string, string>());
  const lastBoundProvider = useRef(new Map<string, string>());
  const lastPersistedUserBlock = useRef(new Map<string, string>());
  const inFlightSyncKey = useRef<string | null>(null);
  const sawInFlight = useRef(false);
  const workspaceSyncKey = useRef<string | null>(null);
  const observedSessions = useRef(new Map<string, Session>());
  const pendingPersist = useRef(new Map<string, Session>());
  const removingSessionIds = useRef(new Set<string>());
  const loadedSessionCache = useRef(new Map<string, Session>());
  const sessionLoads = useRef(new Map<string, Promise<Session | null>>());
  const sessionLoadEpochs = useRef(new Map<string, number>());
  const openingSessionIds = useRef(new Set<string>());
  const activeSessionPrefetch = useRef<Promise<Session | null> | null>(null);
  const importedSessionsApplied = useRef(false);

  useEffect(() => {
    if (importedSessionsApplied.current) return;
    const imported = props.windowTransfer?.sessions ?? props.resumed?.sessions;
    if (!imported?.length) return;
    importedSessionsApplied.current = true;
    for (const session of imported) {
      observedSessions.current.set(session.id, session);
      lastPersisted.current.set(session.id, persistFingerprint(session));
      const userId = lastUserBlockId(session);
      if (userId) lastPersistedUserBlock.current.set(session.id, userId);
      if (session.providerSessionId) lastBoundProvider.current.set(session.id, session.providerSessionId);
    }
  }, [props.windowTransfer, props.resumed]);

  return {
    lastPersisted, lastBoundProvider, lastPersistedUserBlock,
    inFlightSyncKey, sawInFlight, workspaceSyncKey,
    observedSessions, pendingPersist, removingSessionIds,
    loadedSessionCache, sessionLoads, sessionLoadEpochs, openingSessionIds, activeSessionPrefetch,
  };
}

function useRuntimeRefs(props: AppProps, activeTabId: string, sessions: Session[]) {
  const switchingWorktrees = useRef(new Map<string, string>());
  const removingWorktreePaths = useRef(new Set<string>());
  const deleteConfirmationPending = useRef(false);
  const currentCheckoutChosen = useRef(new Set<string>());
  const openingInboxSessions = useRef(new Map<string, Promise<string>>());
  const btwRequestsRef = useRef(new Map<string, { sessionId: string; controller: AbortController }>());
  const linkedSessionUpdatesRef = useRef<ReadonlyMap<string, LinkedSessionUpdate>>(new Map());
  const linkedWorkItemActivityFetches = useRef(new Map<string, number>());
  const queueDispatchingRef = useRef(new Set<string>());
  const usageResumingRef = useRef(new Set<string>());
  const usageResetLookups = useRef(new WeakSet<UsageLimit>());
  const sessionNavigationIdsRef = useRef<readonly string[]>([]);
  const projectReturnRef = useRef<ProjectReturnMemory>(props.resumed?.projectReturnMemory ?? new Map());
  const tabVisitRef = useRef(emptyTabVisitHistory(activeTabId));
  const tabVisitFromHistoryRef = useRef(false);
  const [tabVisitNav, setTabVisitNav] = useState({ canBack: false, canForward: false });
  const turnGen = useRef(new Map<string, number>());
  const agentResumes = useRef<ResumeLog>(new Map());
  const deadAgentResume = useRef<(sessionId: string, reason: string) => void>(() => undefined);
  const memoryPrimed = useRef(new MemoryPriming());
  const toolsPrimed = useRef(new MemoryPriming());
  const handoffWrites = useRef(new Map<string, Promise<MemoryHandoffWrite>>());
  const editedResends = useRef(createEditedResendCoordinator()).current;
  const [transcriptPool] = useState(() => new TranscriptPool());
  const harnessQueued = useRef(new Map<string, HarnessEvent[]>());
  const harnessFlush = useRef<ScheduledFlush | null>(null);
  const skipForgetSessionIds = useRef(new Set<string>());
  const projectLocationSyncs = useRef(new Map<string, ReturnType<typeof synchronizeProjectLocation>>());
  const submitAfterProjectSyncRef = useRef<Submit>(() => false);
  const activeSessionIdRef = useRef<string | undefined>(undefined);
  const lastWorkedSessionIdRef = useRef<string | undefined>(undefined);
  const appReceipts = useRef(new Map<string, { signature: string; promise: Promise<unknown> }>());
  const compactRef = useRef<(sessionId: string) => boolean>(() => false);
  const handoffAndClearRef = useRef<(sessionId: string) => void>(() => {});
  const usageLimitAccountChangeRef = useRef<((sessionId: string, accountId: string) => Promise<void>) | null>(null);

  useEffect(() => {
    const liveIds = new Set(sessions.map((s) => s.id));
    for (const [key, req] of btwRequestsRef.current) {
      if (liveIds.has(req.sessionId)) continue;
      req.controller.abort();
      btwRequestsRef.current.delete(key);
    }
  }, [sessions]);

  useEffect(
    () => () => {
      for (const req of btwRequestsRef.current.values()) req.controller.abort();
      btwRequestsRef.current.clear();
      void stopHarnessTextPrompts();
    },
    [],
  );

  return {
    switchingWorktrees, removingWorktreePaths, deleteConfirmationPending,
    currentCheckoutChosen, openingInboxSessions, btwRequestsRef,
    linkedSessionUpdatesRef, linkedWorkItemActivityFetches,
    queueDispatchingRef, usageResumingRef, usageResetLookups,
    sessionNavigationIdsRef, projectReturnRef,
    tabVisitRef, tabVisitFromHistoryRef, tabVisitNav, setTabVisitNav,
    turnGen, agentResumes, deadAgentResume, memoryPrimed, toolsPrimed, handoffWrites,
    editedResends, transcriptPool, harnessQueued, harnessFlush, skipForgetSessionIds,
    projectLocationSyncs, submitAfterProjectSyncRef,
    activeSessionIdRef, lastWorkedSessionIdRef,
    appReceipts, compactRef, handoffAndClearRef, usageLimitAccountChangeRef,
  };
}

function useSessionTabAndTerminalState(props: AppProps) {
  const { windowTransfer = null, resumed = null } = props;
  const [projectCwd, setProjectCwd] = useState(
    () => windowTransfer?.projectCwd ?? resumed?.projectCwd ?? lastProjectPath() ?? "~",
  );
  const projectCwdRef = useRef(projectCwd);
  projectCwdRef.current = projectCwd;
  const [recents, setRecents] = useState(() =>
    resumed?.projectCwd && looksLikeProject(resumed.projectCwd)
      ? rememberProject(resumed.projectCwd)
      : loadRecents(),
  );
  const [seed] = useState(() => {
    const cwd = lastProjectPath() ?? "~";
    const session = newDefaultSession(cwd);
    return { session, tab: newTab(session.id) };
  });
  const [sessions, setSessions] = useState<Session[]>(
    () => windowTransfer?.sessions ?? resumed?.sessions ?? [seed.session],
  );
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  useEffect(
    () =>
      onOrchestratorClosed((sessionId) =>
        setSessions((prev) => prev.map((s) => (s.id === sessionId ? withOrchestratorClosed(s) : s))),
      ),
    [],
  );
  const [tabs, setTabs] = useState<WorkspaceTab[]>(
    () => windowTransfer?.tabs ?? resumed?.tabs ?? [seed.tab],
  );
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const [projectTerminals, setProjectTerminals] = useState<ProjectTerminal[]>(
    () => windowTransfer?.projectTerminals ?? resumed?.projectTerminals ?? [],
  );
  const projectTerminalsRef = useRef(projectTerminals);
  projectTerminalsRef.current = projectTerminals;
  const [lastDockSide, setLastDockSide] = useState<DockSide | null>(() => resumed?.lastDockSide ?? null);
  const lastDockSideRef = useRef(lastDockSide);
  lastDockSideRef.current = lastDockSide;
  const [projectTerminalFocused, setProjectTerminalFocused] = useState(false);
  const projectTerminalFocusedRef = useRef(projectTerminalFocused);
  projectTerminalFocusedRef.current = projectTerminalFocused;
  const [activeTabId, setActiveTabIdState] = useState(
    () => windowTransfer?.activeTabId ?? resumed?.activeTabId ?? seed.tab.id,
  );
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  return {
    projectCwd, setProjectCwd, projectCwdRef,
    recents, setRecents,
    sessions, setSessions, sessionsRef,
    tabs, setTabs, tabsRef,
    projectTerminals, setProjectTerminals, projectTerminalsRef,
    lastDockSide, setLastDockSide, lastDockSideRef,
    projectTerminalFocused, setProjectTerminalFocused, projectTerminalFocusedRef,
    activeTabId, setActiveTabIdState, activeTabIdRef,
  };
}

function useHistoryAndChromeState(props: AppProps) {
  const { windowTransfer = null, history: bootHistory = [], historyCwd: bootHistoryCwd = null } = props;
  const [composerFocused, setComposerFocused] = useState(() => initialComposerFocused(props));
  const [composerFocusToken, setComposerFocusToken] = useState(0);
  const tabProjectsRef = useRef(new Map<string, string>());
  const projectOfTab = useCallback((id: string) => tabProjectsRef.current.get(id), []);
  const [projectRailOpen, setProjectRailOpen] = useState(() => !isPhoneMode() && loadProjectRailOpen());
  const [sessionSidebarOpen, setSessionSidebarOpen] = useState(() => !isPhoneMode() && loadSessionSidebarOpen());
  const [linkedWorkItemPanels, setLinkedWorkItemPanels] = useState<
    ReadonlyMap<string, LinkedWorkItemPanelState>
  >(() => new Map());
  const linkedWorkItemPanelRequest = useRef(0);
  const closeLinkedWorkItemPanel = useCallback((sessionId: string) => {
    linkedWorkItemPanelRequest.current += 1;
    setLinkedWorkItemPanels((current) => {
      if (!current.has(sessionId)) return current;
      const next = new Map(current);
      next.delete(sessionId);
      return next;
    });
  }, []);
  const [chatBrowser, setChatBrowser] = useState<ChatBrowser>(NO_CHAT_BROWSER);
  const chatBrowserRef = useRef<ChatBrowser>(NO_CHAT_BROWSER);
  const updateChatBrowser = useCallback((change: (state: ChatBrowser) => ChatBrowser) => {
    const next = change(chatBrowserRef.current);
    if (next === chatBrowserRef.current) return;
    chatBrowserRef.current = next;
    setChatBrowser(next);
  }, []);
  const [dirtyFiles, setDirtyFiles] = useState<Set<string>>(() => new Set(windowTransfer?.dirtyFileIds ?? []));
  const dirtyFilesRef = useRef(dirtyFiles);
  dirtyFilesRef.current = dirtyFiles;
  const [fileErrorCounts, setFileErrorCounts] = useState<Map<string, number>>(() => new Map());
  const [history, setHistory] = useState<SessionSummary[]>(() => bootHistory);
  const [storedLinkedSessions, setStoredLinkedSessions] = useState<SessionSummary[]>(
    () => bootHistory.filter((s) => s.linkedWorkItem),
  );
  const [loadedProjects, setLoadedProjects] = useState<ReadonlySet<string>>(
    () => (bootHistoryCwd ? new Set([normalizeProjectPath(bootHistoryCwd)]) : new Set()),
  );
  const loadedProjectsRef = useRef(loadedProjects);
  loadedProjectsRef.current = loadedProjects;
  const [historyErrorCwd, setHistoryErrorCwd] = useState<string | null>(null);

  return {
    composerFocused, setComposerFocused, composerFocusToken, setComposerFocusToken,
    tabProjectsRef, projectOfTab,
    projectRailOpen, setProjectRailOpen, sessionSidebarOpen, setSessionSidebarOpen,
    linkedWorkItemPanels, setLinkedWorkItemPanels, linkedWorkItemPanelRequest, closeLinkedWorkItemPanel,
    chatBrowser, chatBrowserRef, updateChatBrowser,
    dirtyFiles, setDirtyFiles, dirtyFilesRef, fileErrorCounts, setFileErrorCounts,
    history, setHistory, storedLinkedSessions, setStoredLinkedSessions,
    loadedProjects, setLoadedProjects, loadedProjectsRef, historyErrorCwd, setHistoryErrorCwd,
  };
}

export function useWorkspaceCoreState(props: AppProps) {
  const base = useSessionTabAndTerminalState(props);
  const chrome = useHistoryAndChromeState(props);
  const currentProjectDock = findProjectTerminal(base.projectTerminals, base.projectCwd);
  const dockVisible = Boolean(currentProjectDock?.open);

  const orchestrationRuns = useSyncExternalStore(orchestrator.subscribe, orchestrator.snapshot, orchestrator.snapshot);
  const notesEnabled = useSyncExternalStore(subscribeNotesEnabled, loadNotesEnabled, () => true);
  const liveAgentsEnabled = useSyncExternalStore(subscribeLiveAgentsEnabled, loadLiveAgentsEnabled, () => true);
  const autoWorktree = useSyncExternalStore(subscribeAutoWorktree, loadAutoWorktree, () => true);
  const questionPopups = useSyncExternalStore(subscribeAgentSettings, loadQuestionPopups);

  const surfaces = useSurfaceViewStates(notesEnabled);
  const dialogs = useDialogsAndSettingsState(props, base.sessions);
  const persistRefs = usePersistenceTrackingRefs(props);
  const runtimeRefs = useRuntimeRefs(props, base.activeTabId, base.sessions);

  return {
    windowTransfer: props.windowTransfer ?? null,
    resumed: props.resumed ?? null,
    tabCloseScope: "workspace" as const,
    currentProjectDock,
    dockVisible,
    orchestrationRuns,
    notesEnabled,
    liveAgentsEnabled,
    autoWorktree,
    questionPopups,
    ...base,
    ...chrome,
    ...surfaces,
    ...dialogs,
    ...persistRefs,
    ...runtimeRefs,
  };
}

export type WorkspaceCoreState = ReturnType<typeof useWorkspaceCoreState>;
