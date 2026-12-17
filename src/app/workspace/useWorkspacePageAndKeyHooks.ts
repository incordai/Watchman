// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { ciRepairSessions } from "../../features/inbox/model/ciRepairSessions";
import type { Tab as TitleTab } from "../shell/TitleBar";
import { isPhoneMode } from "../mobile/phoneLayout";
import { useRegisterPhoneList } from "../mobile/phoneSplit";
import { titleTabsEqual } from "../workspaceSessionModel";
import { toTitleTab } from "../workspaceTabModel";
import { useWorkspaceKeys } from "../hooks/useWorkspaceKeys";
import { useRailHistory } from "../hooks/useRailHistory";
import { useListNavigation } from "../hooks/useListNavigation";
import { usePageNavigation } from "../hooks/usePageNavigation";
import {
  WATCHMAN_OPERATOR_ACTIONS,
  registerWatchmanOperatorUI,
  type WatchmanOperatorSessionEntry,
} from "../../features/agent-app/model/watchmanOperatorBridge";
import {
  listSessionsByProject,
  searchSessions,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import { rememberProject } from "../../features/projects/model/recents";
import { useInboxActivity } from "../../features/inbox/hooks/useInboxUnseen";
import { IS_MAC } from "../../platform/tauri/platform";
import { isFilesystemTab } from "../../features/workspace/model/layout";
import {
  applyDockGridStyle,
  findProjectTerminal,
} from "../../features/projects/model/projectTerminal";
import { projectName } from "../../shared/lib/paths";
import {
  looksLikeProject,
  sameProjectPath,
} from "../../features/projects/model/recents";
import type { Session } from "../../features/sessions/model/session";
import { mainCheckoutInUse } from "../../features/source-control/model/worktreeActivity";
import {
  historyWithLiveSessions,
  summaryFromSession,
} from "../../features/sessions/data/sessionHistory";
import type { PhoneSurface } from "./workspaceTypes";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";
import type { WorkspacePinAndNav } from "./useWorkspacePinAndNav";
import type { WorkspaceActiveAndStatus } from "./useWorkspaceActiveAndStatus";
import type { WorkspaceSessionCreators } from "./useWorkspaceSessionCreators";
import type { WorkspaceTabAndSessionHooks } from "./useWorkspaceTabAndSessionHooks";
import type { WorkspaceTurnAndAgentHooks } from "./useWorkspaceTurnAndAgentHooks";

function buildMergedInboxSessions(
  storedLinkedSessions: SessionSummary[],
  history: SessionSummary[],
  sessions: Session[],
): SessionSummary[] {
  const byId = new Map<string, SessionSummary>();
  for (const s of storedLinkedSessions) byId.set(s.id, s);
  for (const s of history) {
    if (s.linkedWorkItem) byId.set(s.id, s);
  }
  for (const s of sessions) {
    if (s.inboxAsk || !s.linkedWorkItem) continue;
    const current = byId.get(s.id);
    const summary = summaryFromSession(s);
    byId.set(
      s.id,
      current
        ? {
            ...current,
            harness: summary.harness,
            model: summary.model,
            runtimeMode: summary.runtimeMode,
            title: summary.title,
            cwd: summary.cwd,
            linkedWorkItem: summary.linkedWorkItem,
          }
        : summary,
    );
  }
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

function resolvePhoneSurface(core: WorkspaceCoreState): PhoneSurface {
  const ordered: Array<[boolean, PhoneSurface]> = [
    [core.chatViewOpen, "chat"],
    [core.designViewOpen, "design"],
    [core.inboxViewOpen, "inbox"],
    [core.automationsViewOpen, "automations"],
    [core.memoryViewOpen, "memory"],
    [core.notesViewOpen, "notes"],
    [core.networkViewOpen, "network"],
    [core.searchViewOpen, "search"],
    [core.settingsOpen, "settings"],
  ];
  return ordered.find(([open]) => open)?.[1] ?? "workspace";
}

function isAnyChromeSurfaceOpen(core: WorkspaceCoreState): boolean {
  const flags = [
    core.searchViewOpen,
    core.settingsOpen,
    core.inboxViewOpen,
    core.notesViewOpen,
    core.automationsViewOpen,
    core.memoryViewOpen,
    core.networkViewOpen,
    core.chatViewOpen,
    core.designViewOpen,
    core.spaceViewOpen,
  ];
  return flags.some(Boolean);
}

function useHistoryAndInboxDerived(
  core: WorkspaceCoreState,
  derived: WorkspaceActiveAndStatus,
  tabAndSession: WorkspaceTabAndSessionHooks,
) {
  const nextTitleTabs: TitleTab[] = tabAndSession.deckProjectTabs.map((tab) =>
    toTitleTab(tab, core.sessions, core.dirtyFiles, derived.unseenFinishedIds),
  );
  core.tabProjectsRef.current = new Map(nextTitleTabs.map((tab) => [tab.id, tab.project]));
  const titleTabsRef = useRef(nextTitleTabs);
  if (!titleTabsEqual(titleTabsRef.current, nextTitleTabs)) {
    titleTabsRef.current = nextTitleTabs;
  }
  const titleTabs = titleTabsRef.current;

  const projectHistory = useMemo(
    () => core.history.filter((entry) => sameProjectPath(entry.cwd, derived.sidebarCwd)),
    [core.history, derived.sidebarCwd],
  );
  const branchAndRepo = useMemo(
    () => ({
      ...(derived.projectBranches?.current ? { branch: derived.projectBranches.current } : {}),
      ...(derived.sidebarCwd && derived.sidebarCwd !== "~" ? { repo: projectName(derived.sidebarCwd) } : {}),
    }),
    [derived.projectBranches?.current, derived.sidebarCwd],
  );
  const sidebarHistory = useMemo(
    () => historyWithLiveSessions(core.history, core.sessions, derived.sidebarCwd, branchAndRepo, core.orchestrationRuns),
    [branchAndRepo, core.history, core.orchestrationRuns, core.sessions, derived.sidebarCwd],
  );

  const inboxActivity = useInboxActivity(core.recents, derived.sidebarCwd, sidebarHistory);
  core.linkedSessionUpdatesRef.current = inboxActivity.linkedSessionUpdates;

  const inboxRelatedSessions = useMemo(
    () => buildMergedInboxSessions(core.storedLinkedSessions, core.history, core.sessions),
    [core.history, core.sessions, core.storedLinkedSessions],
  );
  const repairSessions = useMemo(() => ciRepairSessions(core.history, core.sessions), [core.history, core.sessions]);
  const openProjectSessions = useMemo(
    () =>
      core.sessions
        .filter((s) => !s.inboxAsk && !s.orchestrationLeadId && sameProjectPath(s.cwd, derived.sidebarCwd))
        .map((s) => summaryFromSession(s, branchAndRepo)),
    [branchAndRepo, core.sessions, derived.sidebarCwd],
  );

  return {
    titleTabs, projectHistory, sidebarHistory,
    inboxUnseen: inboxActivity.unseen,
    linkedSessionUpdateIds: inboxActivity.linkedSessionUpdateIds,
    inboxRelatedSessions, repairSessions, openProjectSessions,
  };
}

function useDockGridSizing(
  core: WorkspaceCoreState,
  derived: WorkspaceActiveAndStatus,
  onProjectTerminalSize: (size: number) => void,
) {
  useEffect(() => {
    if (derived.sidebarTab === "inbox") derived.setSidebarTab("sessions");
  }, [derived.setSidebarTab, derived.sidebarTab]);

  useEffect(() => {
    if (!core.dockVisible) core.setProjectTerminalFocused(false);
  }, [core.dockVisible, core.setProjectTerminalFocused]);

  const dockGridRef = useRef<HTMLDivElement>(null);
  const dockDragSize = useRef<number | null>(null);
  const paintDockSize = useCallback(
    (size: number) => {
      const dock = findProjectTerminal(core.projectTerminalsRef.current, core.projectCwdRef.current);
      const el = dockGridRef.current;
      if (!dock || !el) return;
      dockDragSize.current = size;
      applyDockGridStyle(el, dock.side, size);
    },
    [core.projectCwdRef, core.projectTerminalsRef],
  );
  const commitDockSize = useCallback(
    (size: number) => {
      dockDragSize.current = null;
      onProjectTerminalSize(size);
    },
    [onProjectTerminalSize],
  );
  useLayoutEffect(() => {
    if (dockDragSize.current != null) return;
    const el = dockGridRef.current;
    if (!el) return;
    const activeSide = core.dockVisible && core.currentProjectDock ? core.currentProjectDock.side : null;
    applyDockGridStyle(el, activeSide, core.currentProjectDock?.size ?? 0);
  }, [core.currentProjectDock, core.dockVisible]);

  return { dockGridRef, paintDockSize, commitDockSize };
}

function resolvePhoneListHandler(
  phone: boolean,
  phoneSurface: PhoneSurface,
  openPhoneSessions: () => void,
  showProjectsDrawer: () => void,
) {
  if (!phone) return null;
  if (phoneSurface === "workspace") return openPhoneSessions;
  if (phoneSurface === "settings") return showProjectsDrawer;
  return null;
}

function usePhoneAndChromeMode(opts: {
  core: WorkspaceCoreState;
  sidebarCwd: string;
  closePhoneDrawers: () => void;
  showWorkspaceDrawer: (tab: "sessions" | "files" | "changes") => void;
  showProjectsDrawer: () => void;
}) {
  const { core, sidebarCwd, closePhoneDrawers, showWorkspaceDrawer, showProjectsDrawer } = opts;
  const chromeSurfaceOpen = isAnyChromeSurfaceOpen(core);
  const phone = isPhoneMode();
  const compactProjectRail = Boolean(!phone && core.collapsedProjectRailMode === "compact");
  const phoneSurface = resolvePhoneSurface(core);

  useEffect(() => {
    if (phone && phoneSurface !== "workspace") closePhoneDrawers();
  }, [closePhoneDrawers, phone, phoneSurface]);
  useEffect(() => {
    if (phone) closePhoneDrawers();
  }, [closePhoneDrawers, core.activeTabId, core.settingsSection, phone]);

  const phoneProjectRef = useRef(sidebarCwd);
  useEffect(() => {
    if (!phone || phoneProjectRef.current === sidebarCwd) return;
    phoneProjectRef.current = sidebarCwd;
    if (core.projectRailOpen && looksLikeProject(sidebarCwd)) {
      core.setProjectRailOpen(false);
      core.setSessionSidebarOpen(true);
    }
  }, [core.projectRailOpen, core.setProjectRailOpen, core.setSessionSidebarOpen, phone, sidebarCwd]);

  const openPhoneSessions = useCallback(() => showWorkspaceDrawer("sessions"), [showWorkspaceDrawer]);
  useRegisterPhoneList(resolvePhoneListHandler(phone, phoneSurface, openPhoneSessions, showProjectsDrawer));

  const compactRailActive = compactProjectRail && !core.projectRailOpen;
  const compactTitleBar = Boolean(IS_MAC && compactRailActive && !chromeSurfaceOpen);

  return { chromeSurfaceOpen, phone, compactProjectRail, phoneSurface, compactRailActive, compactTitleBar };
}

function useListNavAndWorkspaceKeys(opts: {
  core: WorkspaceCoreState;
  creators: WorkspaceSessionCreators;
  tabAndSession: WorkspaceTabAndSessionHooks;
  turnAndAgent: WorkspaceTurnAndAgentHooks;
  pageNav: ReturnType<typeof usePageNavigation>;
}) {
  const { core, creators, tabAndSession, turnAndAgent, pageNav } = opts;
  const listNav = useListNavigation({
    sessionNavigationIdsRef: core.sessionNavigationIdsRef,
    tabsRef: core.tabsRef, setTabs: core.setTabs, activeTabIdRef: core.activeTabIdRef,
    sessionsRef: core.sessionsRef, linkedSessionUpdatesRef: core.linkedSessionUpdatesRef,
    projectCwdRef: core.projectCwdRef, ensureOpenSession: tabAndSession.ensureOpenSession,
    onPrefetchHistorySession: tabAndSession.onPrefetchHistorySession,
    onSelectHistorySession: tabAndSession.onSelectHistorySession,
    revealLinkedSessionUpdate: tabAndSession.revealLinkedSessionUpdate,
    onSelectProject: tabAndSession.onSelectProject, setComposerFocused: core.setComposerFocused,
  });

  const actionBundle = {
    onNew: creators.onNew, onArchiveFocusedSession: tabAndSession.onArchiveFocusedSession,
    onCloseOtherTabs: tabAndSession.onCloseOtherTabs, onCloseAllTabs: tabAndSession.onCloseAllTabs,
    onClosePane: tabAndSession.onClosePane, onNext: tabAndSession.onNext, onPrev: tabAndSession.onPrev,
    onVisitBack: tabAndSession.onVisitBack, onVisitForward: tabAndSession.onVisitForward,
    onActivate: tabAndSession.onActivate, onSplit: creators.onSplit, onFocusDir: tabAndSession.onFocusDir,
    onToggleSidebar: pageNav.onToggleSidebar, onToggleSessionSidebar: pageNav.onToggleSessionSidebar,
    onGoToFile: pageNav.onGoToFile, onOpenCommandPalette: pageNav.onOpenCommandPalette,
    onReload: pageNav.onReload, onFindInProject: pageNav.onFindInProject,
    onOpenSearch: pageNav.onOpenSearch, onOpenInbox: pageNav.onOpenInbox, onOpenNotes: pageNav.onOpenNotes,
    pickProject: tabAndSession.pickProject, onNewTerminal: tabAndSession.onNewTerminal,
    onNewTerminalTab: tabAndSession.onNewTerminalTab, onToggleProjectTerminal: tabAndSession.onToggleProjectTerminal,
    onNavigateSessionList: listNav.onNavigateSessionList, onNavigateProjectList: listNav.onNavigateProjectList,
    onMoveCurrentProject: listNav.onMoveCurrentProject, openSettings: pageNav.openSettings,
    onOpenApprovalSession: turnAndAgent.onOpenApprovalSession,
  };
  const actions = useRef(actionBundle);
  actions.current = actionBundle;

  useWorkspaceKeys({
    actions, sessionsRef: core.sessionsRef,
    searchViewOpenRef: core.searchViewOpenRef, inboxViewOpenRef: core.inboxViewOpenRef,
    notesViewOpenRef: core.notesViewOpenRef, automationsViewOpenRef: core.automationsViewOpenRef,
    memoryViewOpenRef: core.memoryViewOpenRef, networkViewOpenRef: core.networkViewOpenRef,
    chatViewOpenRef: core.chatViewOpenRef, designViewOpenRef: core.designViewOpenRef,
    spaceViewOpenRef: core.spaceViewOpenRef, settingsOpenRef: core.settingsOpenRef,
    filePickerOpenRef: core.filePickerOpenRef, whatsNewVersionRef: core.whatsNewVersionRef,
  });

  useEffect(() => {
    const activeSurfaceName = () => {
      if (core.settingsOpenRef.current) return "settings";
      if (core.notesViewOpenRef.current) return "notes";
      if (core.memoryViewOpenRef.current) return "memory";
      if (core.chatViewOpenRef.current) return "chat";
      if (core.networkViewOpenRef.current) return "network";
      if (core.inboxViewOpenRef.current) return "inbox";
      if (core.searchViewOpenRef.current) return "search";
      if (core.automationsViewOpenRef.current) return "automations";
      if (core.designViewOpenRef.current) return "design";
      return "workspace";
    };
    registerWatchmanOperatorUI({
      getState: () => ({
        activeSurface: activeSurfaceName(),
        projectCwd: core.projectCwdRef.current,
        openSessionsCount: core.sessionsRef.current.length,
        settingsOpen: core.settingsOpenRef.current,
        notesOpen: core.notesViewOpenRef.current,
        memoryOpen: core.memoryViewOpenRef.current,
        chatOpen: core.chatViewOpenRef.current,
        networkOpen: core.networkViewOpenRef.current,
        inboxOpen: core.inboxViewOpenRef.current,
        automationsOpen: core.automationsViewOpenRef.current,
        designOpen: core.designViewOpenRef.current,
        searchOpen: core.searchViewOpenRef.current,
        availableActions: WATCHMAN_OPERATOR_ACTIONS,
      }),
      openChat: pageNav.onOpenChat,
      openWorkspace: pageNav.showWorkspace,
      openNotes: pageNav.onOpenNotes,
      openMemory: pageNav.onOpenMemory,
      openNetwork: pageNav.onOpenNetwork,
      openInbox: pageNav.onOpenInbox,
      openSearch: pageNav.onOpenSearch,
      openAutomations: pageNav.onOpenAutomations,
      openDesign: pageNav.onOpenDesign,
      openSettings: pageNav.openSettings,
      toggleTerminal: tabAndSession.onToggleProjectTerminal,
      openCommandPalette: pageNav.onOpenCommandPalette,
      openSession: async (sessionId: string) => {
        const ensured = await tabAndSession.ensureOpenSession(sessionId).catch(() => undefined);
        pageNav.showWorkspace();
        if (ensured?.cwd && looksLikeProject(ensured.cwd)) {
          core.setProjectCwd(ensured.cwd);
          core.setRecents(rememberProject(ensured.cwd));
        }
        await tabAndSession.onSelectHistorySession(sessionId);
      },
      selectProject: (cwd: string) => {
        tabAndSession.onSelectProject(cwd);
      },
      listProjects: () => {
        const seen = new Set<string>();
        const out: Array<{ cwd: string; name: string }> = [];
        const add = (cwd: string | undefined) => {
          if (!cwd || !looksLikeProject(cwd)) return;
          const norm = cwd.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
          if (seen.has(norm)) return;
          seen.add(norm);
          out.push({ cwd, name: projectName(cwd) });
        };
        add(core.projectCwdRef.current);
        for (const r of core.recents) add(r.path);
        for (const s of core.sessionsRef.current) add(s.cwd);
        return out;
      },
      listProjectSessions: async (projectQuery?: string) => {
        const q = (projectQuery ?? "").trim().toLowerCase();
        const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
        const matchesQuery = (text: string) => {
          if (!q) return true;
          const lower = text.toLowerCase();
          if (lower.includes(q)) return true;
          return tokens.length > 0 && tokens.every((tok) => lower.includes(tok));
        };

        const byId = new Map<string, WatchmanOperatorSessionEntry>();
        const upsert = (entry: WatchmanOperatorSessionEntry) => {
          const prev = byId.get(entry.id);
          if (!prev || entry.open || entry.updatedAt > prev.updatedAt) {
            byId.set(entry.id, prev ? { ...prev, ...entry, open: prev.open || entry.open } : entry);
          }
        };

        // 1. Live open sessions
        for (const s of core.sessionsRef.current) {
          if (s.inboxAsk || s.orchestrationLeadId) continue;
          const proj = projectName(s.cwd);
          const hay = `${proj} ${s.cwd} ${s.title ?? ""}`;
          if (!matchesQuery(hay)) continue;
          upsert({
            id: s.id,
            title: s.title || proj,
            cwd: s.cwd,
            project: proj,
            updatedAt: Date.now(),
            open: true,
          });
        }

        // 2. Loaded in-memory history
        for (const h of core.history) {
          const proj = projectName(h.cwd);
          const hay = `${proj} ${h.cwd} ${h.title ?? ""}`;
          if (!matchesQuery(hay)) continue;
          upsert({
            id: h.id,
            title: h.title || proj,
            cwd: h.cwd,
            project: proj,
            updatedAt: h.updatedAt ?? 0,
            open: false,
          });
        }

        // 3. Saved project history on disk for all matching known projects (crucial when project isn't currently selected!)
        const projectCwds = new Set<string>();
        if (looksLikeProject(core.projectCwdRef.current)) projectCwds.add(core.projectCwdRef.current);
        for (const r of core.recents) {
          if (looksLikeProject(r.path)) projectCwds.add(r.path);
        }
        const matchingCwds = [...projectCwds].filter((cwd) => !q || matchesQuery(`${projectName(cwd)} ${cwd}`));
        const cwdsToScan = matchingCwds.length > 0 ? matchingCwds.slice(0, 8) : [...projectCwds].slice(0, 5);
        await Promise.all(
          cwdsToScan.map(async (cwd) => {
            const rows = await listSessionsByProject(cwd).catch(() => []);
            const proj = projectName(cwd);
            for (const row of rows) {
              const hay = `${proj} ${row.cwd || cwd} ${row.title ?? ""}`;
              if (!matchesQuery(hay)) continue;
              upsert({
                id: row.id,
                title: row.title || proj,
                cwd: row.cwd || cwd,
                project: proj,
                updatedAt: row.updatedAt ?? 0,
                open: false,
              });
            }
          }),
        );

        // 4. Full-text session store search fallback when user named a topic/project not in recent list
        if (byId.size === 0 && q) {
          const searched = await searchSessions({
            query: q,
            searchOwner: "watchman-operator",
            includeArchived: true,
          }).catch(() => null);
          for (const hit of (searched?.hits ?? []).slice(0, 12)) {
            const proj = projectName(hit.cwd);
            upsert({
              id: hit.sessionId,
              title: hit.title || proj,
              cwd: hit.cwd,
              project: proj,
              updatedAt: hit.updatedAt ?? 0,
              open: false,
            });
          }
        }

        return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      },
    });
    return () => registerWatchmanOperatorUI(null);
  }, [core, pageNav, tabAndSession]);

  return { ...listNav, actions };
}

function buildSessionPaneProps(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  creators: WorkspaceSessionCreators;
  tabAndSession: WorkspaceTabAndSessionHooks;
  turnAndAgent: WorkspaceTurnAndAgentHooks;
  pageNav: ReturnType<typeof usePageNavigation>;
}) {
  const { core, nav, derived, creators, tabAndSession, turnAndAgent, pageNav } = opts;
  return {
    workspaceSwitchingSessionId: nav.workspaceNavigation.pending ? derived.active?.id : undefined,
    recents: core.recents,
    hideProjectPicker: true,
    onFocus: tabAndSession.onFocusPane,
    onClose: tabAndSession.onClosePane,
    onCwdChange: tabAndSession.onCwdChange,
    onBranchChange: tabAndSession.onBranchChange,
    onWorktreeChange: tabAndSession.onComposerWorktreeChange,
    onWorkspaceModeChange: tabAndSession.onWorkspaceModeChange,
    onWorktreeBaseChange: tabAndSession.onWorktreeBaseChange,
    autoWorktreeFor: (session: Session) =>
      core.autoWorktree &&
      !core.currentCheckoutChosen.current.has(session.id) &&
      mainCheckoutInUse(core.sessions, session),
    onManageWorktrees: () => pageNav.openSettings("worktrees"),
    onModelChange: turnAndAgent.onModelChange,
    onModelSettingsChange: turnAndAgent.onModelSettingsChange,
    onRuntimeModeChange: turnAndAgent.onRuntimeModeChange,
    onSaveDraft: turnAndAgent.onSaveDraft,
    onRemoveDraft: turnAndAgent.onRemoveDraft,
    onSubmit: turnAndAgent.onSubmit,
    onStop: turnAndAgent.onStop,
    onCompactContext: turnAndAgent.onCompactContext,
    onPlaceSessionInFolder: tabAndSession.onPlaceSessionInFolder,
    onDeleteQueuedMessage: turnAndAgent.onDeleteQueuedMessage,
    onEditQueuedMessage: turnAndAgent.onEditQueuedMessage,
    onQueuedMessageEditingChange: turnAndAgent.onQueuedMessageEditingChange,
    onSteerQueuedMessage: turnAndAgent.onSteerQueuedMessage,
    onResumeQueue: turnAndAgent.onResumeQueue,
    onUsageLimitResume: turnAndAgent.onUsageLimitResume,
    onUsageLimitResumeAtReset: turnAndAgent.onUsageLimitResumeAtReset,
    onUsageLimitDismiss: turnAndAgent.onUsageLimitDismiss,
    onUsageLimitAccountChange: turnAndAgent.onUsageLimitAccountChange,
    onProviderAccountChange: creators.onSelectSessionProviderAccount,
    onInboxCardDismiss: tabAndSession.onInboxCardDismiss,
    onLinkedWorkItemUpdateCardDismiss: tabAndSession.onLinkedWorkItemUpdateCardDismiss,
    onNoteCardDismiss: tabAndSession.onNoteCardDismiss,
    onHandoffCardDismiss: tabAndSession.onHandoffCardDismiss,
    onOpenLinkedWorkItem: pageNav.onOpenLinkedWorkItem,
    onArchiveSession: tabAndSession.onArchiveHistorySession,
    onDeleteSession: tabAndSession.onDeleteHistorySession,
    onQuestionReply: turnAndAgent.onQuestionReply,
    onQuestionInteraction: turnAndAgent.onQuestionInteraction,
    onOpenFile: tabAndSession.onOpenFile,
    onOpenDiff: tabAndSession.onOpenDiff,
    onOpenPlan: tabAndSession.onOpenPlan,
    onBuildPlan: turnAndAgent.onBuildPlan,
    onSecondOpinion: turnAndAgent.onSecondOpinion,
    onHandoff: turnAndAgent.onHandoff,
    onBtwSubmit: turnAndAgent.onBtwSubmit,
    onBtwRetry: turnAndAgent.onBtwRetry,
    onBtwDelete: turnAndAgent.onBtwDelete,
    onBtwStop: turnAndAgent.onBtwStop,
    onBtwModelChange: turnAndAgent.onBtwModelChange,
    onNewTerminal: tabAndSession.onNewTerminalInSession,
  };
}

export function useWorkspacePageAndKeyHooks(opts: {
  core: WorkspaceCoreState;
  nav: WorkspacePinAndNav;
  derived: WorkspaceActiveAndStatus;
  creators: WorkspaceSessionCreators;
  tabAndSession: WorkspaceTabAndSessionHooks;
  turnAndAgent: WorkspaceTurnAndAgentHooks;
}) {
  const { core, nav, derived, creators, tabAndSession, turnAndAgent } = opts;
  const historyAndInbox = useHistoryAndInboxDerived(core, derived, tabAndSession);

  const pageNav = usePageNavigation({
    workspaceNavigation: nav.workspaceNavigation,
    sessionsRef: core.sessionsRef, setSessions: core.setSessions,
    history: core.history, sessionDefaults: derived.sessionDefaults,
    sidebarCwd: derived.sidebarCwd, sidebarCwdRef: derived.sidebarCwdRef,
    setSidebarTab: derived.setSidebarTab, ensureOpenSession: tabAndSession.ensureOpenSession,
    onSelectHistorySession: tabAndSession.onSelectHistorySession, onSubmit: turnAndAgent.onSubmit,
    dirtyFilesRef: core.dirtyFilesRef, setProjectRailOpen: core.setProjectRailOpen,
    setSessionSidebarOpen: core.setSessionSidebarOpen, setFilePickerOpen: core.setFilePickerOpen,
    setFilePickerInitialQuery: core.setFilePickerInitialQuery, setFilePickerResetToken: core.setFilePickerResetToken,
    setFilesSearchOpen: core.setFilesSearchOpen, setSearchFocusToken: core.setSearchFocusToken,
    setSearchViewFocusToken: core.setSearchViewFocusToken, linkedWorkItemPanelRequest: core.linkedWorkItemPanelRequest,
    setLinkedWorkItemPanels: core.setLinkedWorkItemPanels, setSearchViewOpen: core.setSearchViewOpen,
    setInboxViewOpen: core.setInboxViewOpen, setNotesViewOpen: core.setNotesViewOpen,
    setAutomationsViewOpen: core.setAutomationsViewOpen, setMemoryViewOpen: core.setMemoryViewOpen,
    setNetworkViewOpen: core.setNetworkViewOpen, setChatViewOpen: core.setChatViewOpen,
    setDesignViewOpen: core.setDesignViewOpen, setSpaceSelection: core.setSpaceSelection,
    setSettingsOpen: core.setSettingsOpen, setSettingsSection: core.setSettingsSection,
    setSettingsAnchor: core.setSettingsAnchor, setNotificationProjectPath: core.setNotificationProjectPath,
    setNotificationSettingsRequest: core.setNotificationSettingsRequest,
    settingsReturnViewRef: core.settingsReturnViewRef, settingsOpenRef: core.settingsOpenRef,
    searchViewOpenRef: core.searchViewOpenRef, inboxViewOpenRef: core.inboxViewOpenRef,
    notesViewOpenRef: core.notesViewOpenRef, automationsViewOpenRef: core.automationsViewOpenRef,
    memoryViewOpenRef: core.memoryViewOpenRef, networkViewOpenRef: core.networkViewOpenRef,
    chatViewOpenRef: core.chatViewOpenRef, designViewOpenRef: core.designViewOpenRef,
    spaceSelectionRef: core.spaceSelectionRef,
  });

  const railHistory = useRailHistory({
    setProjectRailOpen: core.setProjectRailOpen, setSessionSidebarOpen: core.setSessionSidebarOpen,
    settingsOpen: core.settingsOpen, setSettingsOpen: core.setSettingsOpen,
    onCloseSettings: pageNav.onCloseSettings, onSelectHistorySession: tabAndSession.onSelectHistorySession,
    searchViewOpen: core.searchViewOpen, setSearchViewOpen: core.setSearchViewOpen,
    inboxViewOpen: core.inboxViewOpen, setInboxViewOpen: core.setInboxViewOpen,
    notesViewOpen: core.notesViewOpen, setNotesViewOpen: core.setNotesViewOpen,
    automationsViewOpen: core.automationsViewOpen, setAutomationsViewOpen: core.setAutomationsViewOpen,
    memoryViewOpen: core.memoryViewOpen, setMemoryViewOpen: core.setMemoryViewOpen,
    networkViewOpen: core.networkViewOpen, setNetworkViewOpen: core.setNetworkViewOpen,
    chatViewOpen: core.chatViewOpen, setChatViewOpen: core.setChatViewOpen,
    designViewOpen: core.designViewOpen, setDesignViewOpen: core.setDesignViewOpen,
    spaceSelection: core.spaceSelection, setSpaceSelection: core.setSpaceSelection,
    onVisitBack: tabAndSession.onVisitBack, onVisitForward: tabAndSession.onVisitForward,
  });

  const openFilePaths = useMemo(() => {
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const tab of core.tabs) {
      for (const pane of tab.editorPanes) {
        for (const file of pane.files) {
          if (!isFilesystemTab(file) || seen.has(file.path)) continue;
          seen.add(file.path);
          paths.push(file.path);
        }
      }
    }
    return paths;
  }, [core.tabs]);

  const listAndKeys = useListNavAndWorkspaceKeys({ core, creators, tabAndSession, turnAndAgent, pageNav });
  const dockSizing = useDockGridSizing(core, derived, tabAndSession.onProjectTerminalSize);
  const phoneAndChrome = usePhoneAndChromeMode({
    core, sidebarCwd: derived.sidebarCwd,
    closePhoneDrawers: railHistory.closePhoneDrawers,
    showWorkspaceDrawer: pageNav.showWorkspaceDrawer,
    showProjectsDrawer: pageNav.showProjectsDrawer,
  });
  const sessionPaneProps = buildSessionPaneProps({
    core,
    nav,
    derived,
    creators,
    tabAndSession,
    turnAndAgent,
    pageNav,
  });

  return {
    ...historyAndInbox,
    ...pageNav,
    ...railHistory,
    openFilePaths,
    ...listAndKeys,
    ...dockSizing,
    ...phoneAndChrome,
    sessionPaneProps,
  };
}

export type WorkspacePageAndKeyHooks = ReturnType<typeof useWorkspacePageAndKeyHooks>;
