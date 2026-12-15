// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ChatBrowserPanel } from "../../features/browser/ui/ChatBrowserPanel";
import { whereItWorks } from "../../platform/web/surface";
import { requestTranscriptJump } from "../../features/sessions/model/transcriptJump";
import { MemoryView } from "../../features/memory/ui/MemoryView";
import { NetworkView } from "../../features/network/ui/NetworkView";
import { ChatView } from "../../features/chat/ui/ChatView";
import { DesignView } from "../../features/design/ui/DesignView";
import { KeptOpen } from "../shell/KeptOpen";
import { SpacesView } from "../../features/spaces/ui/SpacesView";
import { VoiceHelpBlob } from "../../features/voice-help/ui/VoiceHelpBlob";
import {
  AutomationsView,
  InboxView,
  NotesView,
  SearchView,
  SettingsView,
} from "./WorkspaceLazySurfaces";
import { WorkspaceInboxAskPortals } from "./WorkspaceMainStage";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";
import type { WorkspaceModel } from "./useWorkspaceController";

function resolveVoiceHelpPageId(core: WorkspaceCoreState) {
  if (core.settingsOpen) return null;
  const ordered = [
    [core.searchViewOpen, "search"],
    [core.inboxViewOpen, "inbox"],
    [core.notesViewOpen, "notes"],
    [core.automationsViewOpen, "automations"],
    [core.memoryViewOpen, "memory"],
    [core.networkViewOpen, "network"],
  ] as const;
  return ordered.find(([open]) => open)?.[1] ?? null;
}

function WorkspaceTransientViews({ model }: { model: WorkspaceModel }) {
  const { core, derived, tabAndSession, pageAndKeys } = model;
  const besideRail = !pageAndKeys.phone && (core.projectRailOpen || pageAndKeys.compactProjectRail);
  return (
    <>
      {core.searchViewOpen ? (
        <SearchView
          open
          cwd={derived.gitCwd}
          recents={core.recents}
          history={pageAndKeys.projectHistory}
          sessions={core.sessions.filter((s) => !s.inboxAsk)}
          focusToken={core.searchViewFocusToken}
          besideRail={besideRail}
          compactRail={pageAndKeys.compactRailActive}
          onClose={pageAndKeys.onLeaveSearch}
          onToggleSidebar={pageAndKeys.onToggleSidebar}
          onOpenFile={tabAndSession.onOpenFile}
          onOpenSession={(sessionId, blockId, query) => {
            if (blockId) requestTranscriptJump(sessionId, blockId, query);
            void tabAndSession.onSelectHistorySession(sessionId);
          }}
          onOpenProject={tabAndSession.onSelectProject}
        />
      ) : null}
      <WorkspaceInboxAskPortals model={model} />
      {core.inboxViewOpen ? (
        <InboxView
          cwd={derived.sidebarCwd}
          recents={core.recents}
          besideRail={besideRail}
          compactRail={pageAndKeys.compactRailActive}
          onClose={pageAndKeys.onLeaveInbox}
          onToggleSidebar={pageAndKeys.onToggleSidebar}
          onStart={tabAndSession.onStartInboxItem}
          onAsk={tabAndSession.onAskInboxItem}
          onAskRestart={tabAndSession.onRestartInboxAsk}
          onAskMount={core.setInboxAskPortal}
          sessions={pageAndKeys.inboxRelatedSessions}
          repairSessions={pageAndKeys.repairSessions}
          onRepairChecks={pageAndKeys.onRepairChecks}
          onOpenSession={pageAndKeys.onOpenInboxSession}
          onOpenIntegrations={pageAndKeys.onOpenInboxIntegrations}
        />
      ) : null}
      {core.notesViewOpen ? (
        <NotesView
          besideRail={besideRail}
          compactRail={pageAndKeys.compactRailActive}
          cwd={core.projectCwd}
          fromChat={pageAndKeys.notesFromChat}
          recents={core.recents}
          onClose={pageAndKeys.onLeaveNotes}
          onToggleSidebar={pageAndKeys.onToggleSidebar}
        />
      ) : null}
      {core.automationsViewOpen ? (
        <AutomationsView
          besideRail={besideRail}
          compactRail={pageAndKeys.compactRailActive}
          cwd={core.projectCwd}
          recents={core.recents}
          onClose={pageAndKeys.onLeaveAutomations}
          onToggleSidebar={pageAndKeys.onToggleSidebar}
        />
      ) : null}
      {core.memoryViewOpen ? (
        <MemoryView
          besideRail={besideRail}
          compactRail={pageAndKeys.compactRailActive}
          onClose={pageAndKeys.onLeaveMemory}
          onToggleSidebar={pageAndKeys.onToggleSidebar}
        />
      ) : null}
      {core.networkViewOpen ? (
        <NetworkView
          besideRail={besideRail}
          compactRail={pageAndKeys.compactRailActive}
          onClose={pageAndKeys.onLeaveNetwork}
          onToggleSidebar={pageAndKeys.onToggleSidebar}
        />
      ) : null}
    </>
  );
}

function WorkspaceKeptViews({ model }: { model: WorkspaceModel }) {
  const { core, browser, pageAndKeys } = model;
  const besideRail = !pageAndKeys.phone && (core.projectRailOpen || pageAndKeys.compactProjectRail);
  const titleActions = {
    onOpenNotes: core.notesEnabled ? pageAndKeys.onOpenNotes : undefined,
    onOpenBrowser: whereItWorks("workspace:browser", browser.openBrowserDialog),
    onSearch: whereItWorks("footer:search", pageAndKeys.onOpenSearch),
  };
  return (
    <>
      <KeptOpen name="chat" open={core.chatViewOpen}>
        <ChatView
          besideRail={besideRail}
          compactRail={pageAndKeys.compactRailActive}
          onClose={pageAndKeys.onLeaveChat}
          onToggleSidebar={pageAndKeys.onToggleSidebar}
          titleActions={titleActions}
          browser={
            <ChatBrowserPanel
              tabs={core.chatBrowser.tabs}
              active={core.chatBrowser.active}
              visible={core.chatViewOpen}
              onMetaChange={browser.onChatBrowserTabMeta}
            />
          }
          browserBar={{
            tabs: core.chatBrowser.tabs,
            active: core.chatBrowser.active,
            onSelect: browser.onSelectChatBrowserTab,
            onClose: browser.onCloseChatBrowserTab,
            onLeave: browser.onLeaveChatBrowser,
          }}
        />
      </KeptOpen>
      <KeptOpen name="design" open={core.designViewOpen}>
        <DesignView
          besideRail={besideRail}
          compactRail={pageAndKeys.compactRailActive}
          cwd={core.projectCwd}
          onClose={pageAndKeys.onLeaveDesign}
          onToggleSidebar={pageAndKeys.onToggleSidebar}
          onOpenProvidersSettings={() => pageAndKeys.openSettings("providers")}
          onOpenDesignSettings={() => pageAndKeys.openSettings("design")}
          titleActions={titleActions}
        />
      </KeptOpen>
      <KeptOpen name="space" open={core.spaceSelection !== null}>
        {core.keptSpace ? (
          <SpacesView
            selection={core.keptSpace}
            besideRail={besideRail}
            compactRail={pageAndKeys.compactRailActive}
            onClose={pageAndKeys.onLeaveSpace}
            onToggleSidebar={pageAndKeys.onToggleSidebar}
            onOpenConnectors={pageAndKeys.onOpenConnectors}
            titleActions={titleActions}
          />
        ) : null}
      </KeptOpen>
    </>
  );
}

export function WorkspacePageSurfaces({ model }: { model: WorkspaceModel }) {
  const { core, derived, creators, tabAndSession, pageAndKeys } = model;
  const voiceHelpPageId = resolveVoiceHelpPageId(core);
  return (
    <>
      <WorkspaceTransientViews model={model} />
      <WorkspaceKeptViews model={model} />
      {core.settingsOpen ? (
        <SettingsView
          section={core.settingsSection}
          anchor={core.settingsAnchor}
          notificationProjectPath={core.notificationProjectPath}
          notificationSettingsRequest={core.notificationSettingsRequest}
          recents={core.recents}
          cwd={derived.sidebarCwd}
          sessions={pageAndKeys.sidebarHistory}
          liveSessions={core.sessions}
          onRemoveWorktree={tabAndSession.onRemoveWorktree}
          onCheckWorktreeRemoval={tabAndSession.onCheckWorktreeRemoval}
          onDeleteWorktreeSessions={tabAndSession.onDeleteWorktreeSessions}
          besideRail
          onClose={pageAndKeys.onCloseSettings}
          onSelectSection={pageAndKeys.onSelectSettingsSection}
          onOpenSession={pageAndKeys.onOpenArchivedSession}
          onArchiveSession={tabAndSession.onArchiveHistorySession}
          onDeleteSession={tabAndSession.onDeleteHistorySession}
          onRestoreProject={tabAndSession.onRestoreProject}
          onDeleteProject={(path) => tabAndSession.onRemoveProject(path, { purgeData: true })}
          onOpenWhatsNew={creators.onOpenWhatsNew}
          collapsedProjectRailMode={core.collapsedProjectRailMode}
          onCollapsedProjectRailModeChange={core.setCollapsedProjectRailMode}
        />
      ) : null}
      {voiceHelpPageId ? <VoiceHelpBlob pageId={voiceHelpPageId} variant="floating" /> : null}
    </>
  );
}
