// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect } from "react";
import {
  OrchestrationActions,
  OrchestrationWorkers,
} from "../../features/orchestration/ui/OrchestrationActions";
import {
  CHAT_VOICE_SCOPE,
  OTHER_VOICE_SCOPE,
  sessionVoiceScope,
  setActiveVoiceSurface,
  type VoiceScope,
} from "../../features/voice/model/voiceSurface";
import { Sidebar } from "../shell/Sidebar";
import { DotGridBackdrop } from "../shell/DotGridBackdrop";
import { TitleBar } from "../shell/TitleBar";
import {
  selectedChangeKind,
  selectedChangePath,
  selectedCommitSha,
} from "../workspaceTabModel";
import { HAS_NATIVE_GLASS } from "../../platform/tauri/platform";
import { pickTextHarness } from "../../integrations/harness";
import { isWebClient } from "../../platform/web/mode";
import { whereItWorks } from "../../platform/web/surface";
import { TranscriptPoolOutlet } from "../../features/sessions/ui/TranscriptPool";
import { WorkspaceMainStage } from "./WorkspaceMainStage";
import { WorkspacePageSurfaces } from "./WorkspacePageSurfaces";
import { WorkspaceFooterAndDialogs } from "./WorkspaceFooterAndDialogs";
import { WorkspaceNoticesAndModals } from "./WorkspaceNoticesAndModals";
import { toggleSpatialHud } from "../../features/spatial/model/spatialHudCatalog";
import type { WorkspaceModel } from "./useWorkspaceController";

function renderWorkspaceTitleBar(model: WorkspaceModel) {
  const { core, nav, derived, browser, creators, tabAndSession, pageAndKeys } = model;
  return (
    <TitleBar
      tabs={pageAndKeys.titleTabs}
      activeId={core.activeTabId}
      cwd={derived.sidebarCwd}
      projectRailOpen={core.projectRailOpen}
      sessionSidebarOpen={core.sessionSidebarOpen}
      compactRail={pageAndKeys.compactTitleBar}
      canGoBack={core.tabVisitNav.canBack}
      canGoForward={core.tabVisitNav.canForward}
      onGoBack={pageAndKeys.onRailBack}
      onGoForward={pageAndKeys.onRailForward}
      onToggleSidebar={pageAndKeys.onToggleSidebar}
      onToggleSessionSidebar={pageAndKeys.onToggleSessionSidebar}
      onSelect={nav.activateTab}
      onNew={creators.onNew}
      onNewTerminal={whereItWorks("workspace:new-terminal", tabAndSession.onNewTerminal)}
      onOpenSettings={pageAndKeys.onOpenSettings}
      onOpenInbox={pageAndKeys.onOpenInbox}
      onOpenNotes={core.notesEnabled ? pageAndKeys.onOpenNotes : undefined}
      notesActive={core.notesViewOpen}
      onOpenBrowser={whereItWorks("workspace:browser", browser.openBrowserDialog)}
      onNewAgentTerminal={whereItWorks("workspace:agent-terminal", core.openTerminalAgentDialog)}
      onClose={tabAndSession.onCloseTitleTab}
      onCloseMany={tabAndSession.onCloseTabs}
      onCloseAll={tabAndSession.onCloseEveryTab}
      onArchiveTab={tabAndSession.onArchiveTitleTab}
      onDeleteTab={tabAndSession.onDeleteTitleTab}
      onReorder={tabAndSession.onReorderTabs}
      onPlaceOnPane={tabAndSession.onPlaceTabOnPane}
      onGoToFile={pageAndKeys.onGoToFile}
      onPinFile={tabAndSession.onPinFile}
      recents={core.recents}
      onSelectProject={tabAndSession.onSelectProject}
    />
  );
}

function buildSidebarDiffAndStatus(model: WorkspaceModel) {
  const { core, nav, derived } = model;
  const activeTab = derived.activeTab;
  const switchError =
    nav.workspaceNavigation.error?.project === derived.sidebarCwd
      ? nav.workspaceNavigation.error.message
      : undefined;
  return {
    workspaceSwitchPending: nav.workspaceNavigation.pending?.project === derived.sidebarCwd,
    workspaceSwitchError: switchError,
    status: (derived.historyFailed ? "error" : "idle") as "error" | "idle",
    selectedDiffPath: activeTab ? selectedChangePath(activeTab, derived.gitCwd) : undefined,
    selectedDiffKind: activeTab ? selectedChangeKind(activeTab) : undefined,
    selectedCommitSha: activeTab ? selectedCommitSha(activeTab) : undefined,
    textHarness: pickTextHarness(derived.active?.harness) ?? undefined,
    busyProjectPaths: core.sessions.flatMap((s) => (s.busy && s.cwd ? [s.cwd] : [])),
    onNewProject: isWebClient() ? undefined : model.creators.onNewProject,
    onOpenNotes: core.notesEnabled ? model.pageAndKeys.onOpenNotes : undefined,
  };
}

function buildSidebarSessionHandlers(model: WorkspaceModel) {
  const { tabAndSession, pageAndKeys } = model;
  return {
    onSelectSession: tabAndSession.onSelectHistorySession,
    onPrefetchSession: tabAndSession.onPrefetchHistorySession,
    onSessionNavigationOrder: pageAndKeys.onSessionNavigationOrder,
    onPlaceSessionOnPane: tabAndSession.onPlaceSessionOnPane,
    onRenameSession: tabAndSession.onRenameHistorySession,
    onArchiveSession: tabAndSession.onArchiveHistorySession,
    onArchiveSessions: tabAndSession.onArchiveHistorySessions,
    onPinSession: tabAndSession.onPinHistorySession,
    onPinSessions: tabAndSession.onPinHistorySessions,
    onSetSessionLinkedWorkItem: tabAndSession.onSetHistorySessionLinkedWorkItem,
    reminders: tabAndSession.sessionReminders.reminders,
    onSetReminders: tabAndSession.sessionReminders.schedule,
    onCancelReminders: tabAndSession.sessionReminders.cancel,
    onDeleteSession: tabAndSession.onDeleteHistorySession,
    onCloseSession: tabAndSession.onCloseHistorySession,
    canCloseSession: tabAndSession.canCloseHistorySession,
    closeStages: tabAndSession.closeStages,
    onDeleteSessions: tabAndSession.onDeleteHistorySessions,
  };
}

function buildSidebarNavigationAndSettingsProps(model: WorkspaceModel) {
  const { core, browser, creators, tabAndSession, pageAndKeys } = model;
  return {
    onNewTerminal: whereItWorks("workspace:new-terminal", tabAndSession.onNewTerminal),
    onSearch: whereItWorks("footer:search", pageAndKeys.onOpenSearch),
    onOpenInbox: pageAndKeys.onOpenInbox,
    onOpenInboxItem: pageAndKeys.onOpenLinkedWorkItem,
    onOpenAutomations: pageAndKeys.onOpenAutomations,
    onOpenMemory: pageAndKeys.onOpenMemory,
    onOpenNetwork: pageAndKeys.onOpenNetwork,
    onOpenChat: pageAndKeys.onOpenChat,
    onOpenDesign: pageAndKeys.onOpenDesign,
    onOpenBrowser: whereItWorks("workspace:browser", browser.openBrowserDialog),
    onNewAgentTerminal: whereItWorks("workspace:agent-terminal", core.openTerminalAgentDialog),
    onGoToFile: pageAndKeys.onGoToFile,
    searchActive: core.searchViewOpen,
    inboxActive: core.inboxViewOpen,
    notesActive: core.notesViewOpen,
    automationsActive: core.automationsViewOpen,
    memoryActive: core.memoryViewOpen,
    networkActive: core.networkViewOpen,
    chatActive: core.chatViewOpen,
    designActive: core.designViewOpen,
    spaceSelection: core.spaceSelection,
    onOpenSpace: pageAndKeys.onOpenSpace,
    onManageCompanies: pageAndKeys.onManageCompanies,
    onOpenConnectors: pageAndKeys.onOpenConnectors,
    notesEnabled: core.notesEnabled,
    projectRailOpen: core.projectRailOpen,
    compactProjectRail: pageAndKeys.compactProjectRail,
    titleBarAbove: pageAndKeys.compactTitleBar,
    onToggleProjectRail: pageAndKeys.onToggleProjectRail,
    settingsOpen: core.settingsOpen,
    settingsSection: core.settingsSection,
    onOpenSettings: pageAndKeys.onOpenSettings,
    onOpenNotificationSettings: pageAndKeys.onOpenNotificationSettings,
    onSelectSettingsSection: pageAndKeys.onSelectSettingsSection,
    onCloseSettings: pageAndKeys.onCloseSettings,
    updateNotice: core.updateNotice,
    onOpenWhatsNew: creators.onOpenWhatsNew,
    onDismissUpdate: () => core.setUpdateNotice(null),
    phone: pageAndKeys.phone,
    onDismissPhoneDrawer: pageAndKeys.closePhoneDrawers,
  };
}

function WorkspaceSidebar({ model }: { model: WorkspaceModel }) {
  const { core, projectLists, derived, creators, tabAndSession, turnAndAgent, pageAndKeys } = model;
  const extra = buildSidebarDiffAndStatus(model);
  return (
    <Sidebar
      cwd={derived.sidebarCwd}
      gitCwd={derived.gitCwd}
      worktreeTabStats={tabAndSession.worktreeTabStats}
      onSelectWorkspace={tabAndSession.onSelectWorkspace}
      workspaceSwitchPending={extra.workspaceSwitchPending}
      workspaceSwitchError={extra.workspaceSwitchError}
      explorerRootLabel={derived.explorerRootLabel}
      open={core.sessionSidebarOpen}
      tab={derived.sidebarTab}
      onTabChange={derived.setSidebarTab}
      filesSearchOpen={core.filesSearchOpen}
      onFilesSearchOpenChange={core.setFilesSearchOpen}
      onOpenFilesSearch={whereItWorks("files:find-in-project", pageAndKeys.onFindInProject)}
      searchFocusToken={core.searchFocusToken}
      sessions={pageAndKeys.sidebarHistory}
      busySessionIds={derived.busySessionIds}
      approvalSessionIds={derived.approvalSessionIds}
      activeSessionId={derived.active?.id}
      status={extra.status}
      pending={derived.historyPending}
      {...buildSidebarSessionHandlers(model)}
      onOpenFile={tabAndSession.onOpenFile}
      onOpenTerminal={whereItWorks("files:open-terminal", tabAndSession.onOpenTerminal)}
      onFileMoved={tabAndSession.onFileMoved}
      onFileDeleted={tabAndSession.onFileDeleted}
      canGoBack={core.tabVisitNav.canBack || pageAndKeys.chromeSurfaceOpen}
      canGoForward={core.tabVisitNav.canForward}
      onGoBack={pageAndKeys.onRailBack}
      onGoForward={pageAndKeys.onRailForward}
      onOpenDiff={tabAndSession.onOpenWorkingTreeDiff}
      onOpenAllChanges={tabAndSession.onOpenAllChanges}
      onOpenCommit={tabAndSession.onOpenCommit}
      selectedDiffPath={extra.selectedDiffPath}
      selectedDiffKind={extra.selectedDiffKind}
      selectedCommitSha={extra.selectedCommitSha}
      textHarness={extra.textHarness}
      recents={projectLists.sidebarProjects}
      busyProjectPaths={extra.busyProjectPaths}
      liveAgents={derived.liveAgents}
      worktreeAgents={derived.worktreeAgents}
      worktreeActions={tabAndSession.worktreeActions}
      onSelectAgent={turnAndAgent.onSelectLiveAgent}
      onSelectProject={tabAndSession.onSelectProject}
      onOpenProject={tabAndSession.pickProject}
      onNewProject={extra.onNewProject}
      onRemoveProject={tabAndSession.onRemoveProject}
      onNew={creators.onNew}
      openSessions={pageAndKeys.openProjectSessions}
      linkedSessions={core.sessions}
      onEngineSessions={tabAndSession.onEngineSessions}
      onOpenNotes={extra.onOpenNotes}
      unseenFinishedIds={derived.unseenFinishedIds}
      inboxUnseen={pageAndKeys.inboxUnseen}
      linkedSessionUpdateIds={pageAndKeys.linkedSessionUpdateIds}
      {...buildSidebarNavigationAndSettingsProps(model)}
    />
  );
}

export function WorkspaceShell({ model }: { model: WorkspaceModel }) {
  const { core, derived, turnAndAgent, pageAndKeys } = model;
  const workspaceTitleBar = renderWorkspaceTitleBar(model);
  const bgClass = HAS_NATIVE_GLASS ? "bg-background-base/40" : "bg-background-base";

  // Keep the voice character and per-page speech queues synced to the visible page:
  // Station and Chat each keep their own audio queue (and hands-free follows between them);
  // any other page (Settings, Design, Inbox, Notes, etc.) immediately stops speaking.
  const activeVoiceSurface: VoiceScope = !pageAndKeys.chromeSurfaceOpen
    ? sessionVoiceScope(derived.active?.id)
    : !core.settingsOpen && core.chatViewOpen
      ? CHAT_VOICE_SCOPE
      : OTHER_VOICE_SCOPE;
  useEffect(() => {
    setActiveVoiceSurface(activeVoiceSurface);
  }, [activeVoiceSurface]);
  useEffect(() => () => setActiveVoiceSurface(null), []);
  useEffect(() => {
    const onSpatialShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "g") {
        e.preventDefault();
        toggleSpatialHud();
      }
    };
    window.addEventListener("keydown", onSpatialShortcut);
    return () => window.removeEventListener("keydown", onSpatialShortcut);
  }, []);

  return (
    <OrchestrationActions.Provider value={turnAndAgent.orchestrationActions}>
      <OrchestrationWorkers.Provider value={turnAndAgent.orchestrationWorkers}>
        <div data-app-shell="" className={`isolate flex h-full flex-col text-content ${bgClass}`}>
          <DotGridBackdrop />
          {pageAndKeys.compactTitleBar ? workspaceTitleBar : null}
          <div className="flex min-h-0 min-w-0 flex-1">
            <WorkspaceSidebar model={model} />
            <div className="body-glass flex min-h-0 min-w-0 flex-1 flex-col">
              <WorkspaceMainStage model={model} titleBar={workspaceTitleBar} />
              <WorkspacePageSurfaces model={model} />
            </div>
          </div>
          <WorkspaceFooterAndDialogs model={model} />
          <WorkspaceNoticesAndModals model={model} />
        </div>
        <TranscriptPoolOutlet pool={core.transcriptPool} />
      </OrchestrationWorkers.Provider>
    </OrchestrationActions.Provider>
  );
}
