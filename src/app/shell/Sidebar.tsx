// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { SidebarWorktreeSwitcher } from "../../features/source-control/ui/SidebarWorktreeSwitcher";
import { useEngineSessions } from "../../features/sessions/data/engineSessions";
import { Settings } from "../../shared/ui/icons";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { loadSidebarTabOrder, saveSidebarTabOrder } from "../../features/settings/model/appearance";
import type { GitFileDiffKind } from "../../platform/tauri/fs";
import { IS_MAC, MOD } from "../../platform/tauri/platform";
import type { OpenFileFn } from "../../features/search/model/search";
import { useDragResize } from "../../shared/hooks/useDragResize";
import { useGitFileStatuses } from "../../features/source-control/hooks/useGitFileStatuses";
import { useProjectDiffStats } from "../../features/source-control/hooks/useProjectDiffStats";
import { useAnimatedReorder } from "../../shared/hooks/useAnimatedReorder";
import { looksLikeProject, projectRailItems, sameProjectPath } from "../../features/projects/model/recents";
import { FileTree } from "../../features/files/ui/FileTree";
import { ProjectRail } from "./ProjectRail";
import { RailAction } from "./RailAction";
import { DevModeLabel, DevModeSlot, TabVisitNav, WorkspaceTitleActions } from "./TitleBar";
import { ProjectSearch } from "../../features/projects/ui/ProjectSearch";
import { useProjectSwipe } from "./useProjectSwipe";
import { SidebarUpdateFooter } from "./SidebarUpdate";
import { SourceControl } from "../../features/source-control/ui/SourceControl";
import { GithubStarPrompt } from "./GithubStarPrompt";
import { CompactProjectRail } from "./CompactProjectRail";
import { SidebarProjectPicker } from "./SidebarProjectPicker";
import { DiffStat } from "./SidebarSessionCard";
import { SessionsTab, SidebarMenus, useSessionsTab } from "./SidebarSessionsTab";
import { hasProject, type SidebarProps, type SidebarTab } from "./sidebarProps";

/*
 * The second panel: the project's Workspace (its worktree, Sessions,
 * Explorer and Changes), beside the project rail (`ProjectRail.tsx`) or its
 * folded strip (`CompactProjectRail.tsx`). The Sessions tab lives in
 * `SidebarSessionsTab.tsx`, its state in `useSidebarSessions.ts`, its list in
 * `SidebarSessionList.tsx`, a card in `SidebarSessionCard.tsx`; what App.tsx
 * passes in, in `sidebarProps.ts`. Rendered by App.tsx.
 */

type Props = SidebarProps;

const MIN_WIDTH = 260;
const MAX_WIDTH = 560;
const DEFAULT_WIDTH = 260;

let rememberedWidth = DEFAULT_WIDTH;

const TAB_LABELS: Record<SidebarTab, string> = {
  sessions: "Sessions",
  inbox: "Inbox",
  files: "Explorer",
  changes: "Changes",
};

function projectPathBusy(
  paths: Iterable<string> | undefined,
  cwd: string,
): boolean {
  if (!paths) return false;
  for (const path of paths) {
    if (sameProjectPath(path, cwd)) return true;
  }
  return false;
}

/** Another page is open over the workspace, or Settings: the sidebar steps aside for it. */
function anotherPageOpen(p: Props): boolean {
  const pages = [p.searchActive, p.inboxActive, p.notesActive, p.automationsActive, p.memoryActive, p.networkActive, p.chatActive, p.designActive];
  return pages.some(Boolean) || Boolean(p.spaceSelection) || Boolean(p.settingsOpen);
}

/**
 * Which panels show. Settings live in the rail slot, so they keep it visible
 * even when the project rail itself is collapsed. On a phone the rail is a
 * drawer over the page, so it opens only when asked for (the footer's
 * Settings, again). A blank session has no project to browse, so the shell
 * stands alone until one is picked — whether or not the rail is open.
 */
function useSidebarLayout(p: Props) {
  const phone = p.phone ?? false;
  const showProjectRail = Boolean(p.onSelectProject && p.onOpenProject);
  const railVisible = showProjectRail && ((p.projectRailOpen ?? true) || (Boolean(p.settingsOpen) && !phone));
  // Keep the full rail mounted after its first reveal so reopening does not
  // recreate every project row and restart their Git-stat subscriptions.
  const railMounted = useRef(railVisible);
  if (railVisible) railMounted.current = true;
  const compactRailVisible = (p.compactProjectRail ?? true) && showProjectRail && !railVisible;
  const sidebarVisible = p.open && !anotherPageOpen(p) && looksLikeProject(p.cwd);
  const anyVisible = railVisible || compactRailVisible || sidebarVisible;
  // The phone app, on a tablet too, keeps the session list and the rail in a
  // drawer that slides over the page from the menu button: the terminal gets
  // the whole width (the owner, 2026-10-31; a tablet docked the list beside it).
  return { phone, railVisible, railMounted: railMounted.current, compactRailVisible, sidebarVisible, anyVisible, drawer: phone };
}

/**
 * The panel's width, dragged and remembered for the session, and a sideways
 * two-finger swipe over it stepping to the neighbouring project, in the rail's
 * order: the same order App.tsx `onNavigateProjectList` steps through from the
 * keyboard (`useProjectSwipe.ts`).
 */
function useSidebarFrame(p: Props) {
  const resize = useDragResize({
    min: MIN_WIDTH,
    max: () => Math.min(MAX_WIDTH, Math.floor(window.innerWidth * 0.5)),
    defaultWidth: DEFAULT_WIDTH,
    initial: rememberedWidth,
    onCommit: (next) => {
      rememberedWidth = next;
    },
  });
  const recents = p.recents ?? [];
  const projectSwipeRef = useProjectSwipe(Boolean(p.onSelectProject), {
    cwd: p.cwd,
    projects: () => projectRailItems(recents, p.cwd).map((item) => item.path),
    onSelectProject: p.onSelectProject,
  });
  const setRef = useCallback(
    (el: HTMLElement | null) => {
      resize.setPaneRef(el);
      projectSwipeRef(el);
    },
    [resize.setPaneRef, projectSwipeRef],
  );
  return { resize, setRef };
}

/**
 * THE ENGINE'S TITLES (the owner, 2026-10-24: "ONE system"): the project's
 * engine session records, read again when Watchman's own list changes, only
 * so App.tsx `onEngineSessions` can give a Watchman session the engine's
 * title. Records of sessions Watchman did not open are not listed (the owner,
 * 2026-10-25: they cannot be used).
 */
function useEngineTitles(p: Props) {
  const refresh = `${p.sessions.length}:${p.sessions.reduce((latest, session) => Math.max(latest, session.updatedAt), 0)}`;
  const records = useEngineSessions(p.cwd, p.open && p.tab === "sessions", refresh);
  const { onEngineSessions } = p;
  useEffect(() => {
    if (records) onEngineSessions?.(records);
  }, [records, onEngineSessions]);
}

/** The Workspace tabs, in the owner's order (dragged, and kept); Inbox is a page of its own. */
function useWorkspaceTabOrder() {
  const [order, setOrder] = useState<SidebarTab[]>(loadSidebarTabOrder);
  const visible = order.filter((itemId) => itemId !== "inbox");
  const sortable = useAnimatedReorder(visible, (ids) => {
    let index = 0;
    const next = order.map((itemId) => (itemId === "inbox" ? itemId : ids[index++]));
    setOrder(next);
    saveSidebarTabOrder(next);
  });
  return { visible, sortable };
}

function changesLabel(additions: number, deletions: number): string {
  if (additions <= 0 && deletions <= 0) return "Changes";
  return ["Changes", additions > 0 ? `+${additions}` : "", deletions > 0 ? `-${deletions}` : ""].filter(Boolean).join(" ");
}

function WorkspaceTabs({
  tabs,
  tab,
  onTabChange,
  changes,
  className,
}: {
  tabs: ReturnType<typeof useWorkspaceTabOrder>;
  tab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  changes: { additions: number; deletions: number };
  className: string;
}) {
  const { additions, deletions } = changes;
  const hasStats = additions > 0 || deletions > 0;
  return (
    <div role="tablist" aria-label="Workspace" className={className}>
      {tabs.visible.map((itemId) => {
        const isChanges = itemId === "changes";
        return (
          <div
            key={itemId}
            ref={(el) => tabs.sortable.setItemRef(itemId, el)}
            className="reorder-item workspace-tab relative flex min-w-0 flex-1 touch-none items-stretch"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              tabs.sortable.onItemPointerDown(itemId, event);
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === itemId}
              aria-label={isChanges ? changesLabel(additions, deletions) : undefined}
              data-tauri-drag-region="false"
              onClick={() => {
                if (tabs.sortable.consumeClick()) return;
                onTabChange(itemId);
              }}
              className={`flex h-6 min-w-0 flex-1 items-center justify-center self-center rounded-md px-2 text-[12px] leading-none ${
                tab === itemId ? "bg-selection text-content" : "text-content/50"
              }`}
            >
              {isChanges && hasStats ? (
                <DiffStat additions={additions} deletions={deletions} />
              ) : (
                <span className="block truncate leading-label">{TAB_LABELS[itemId]}</span>
              )}
            </button>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The workspace's title: the project's worktree and its dropdown, or
 * "Workspace". Heads the panel with the rail open (`RailHeader`) and folded
 * (`SidebarVisitBar`; the owner, 2026-10-29: it was hidden when minimised).
 */
function WorkspaceTitle({ p }: { p: Props }) {
  return (
    <div className="flex min-w-0 flex-1 items-center">
      {hasProject(p.cwd) ? (
        <SidebarWorktreeSwitcher
          cwd={p.cwd}
          tabStats={p.worktreeTabStats}
          onSelect={p.onSelectWorkspace}
          pending={p.workspaceSwitchPending}
          switchError={p.workspaceSwitchError}
        />
      ) : (
        <span className="min-w-0 truncate text-sm font-medium leading-tight">Workspace</span>
      )}
    </div>
  );
}

/** Beside the open rail: the project's worktree (or "Workspace") and the workspace's buttons. */
function RailHeader({ p }: { p: Props }) {
  return (
    <div className="flex h-10 shrink-0 select-none items-center gap-1 border-b border-stroke pl-3 pr-1.5" data-tauri-drag-region="deep">
      <WorkspaceTitle p={p} />
      <WorkspaceTitleActions
        onOpenNotes={(p.notesEnabled ?? true) ? p.onOpenNotes : undefined}
        notesActive={p.notesActive ?? false}
        onOpenBrowser={p.onOpenBrowser}
        onNewAgentTerminal={p.onNewAgentTerminal}
        onSearch={p.onGoToFile}
        onNew={p.onNew}
      />
    </div>
  );
}

/**
 * The visit arrows without the open rail: not under the title bar, nor on a
 * phone, whose panel button opened the rail as a second drawer beside this one.
 * Beside the folded strip (`compact`) the workspace's title leads it, as it
 * leads `RailHeader`; under a title bar that holds the arrows, it stands alone.
 * The workspace's buttons go to the title bar then (`TitleBar.tsx` TitleBarTrailing).
 */
function SidebarVisitBar({ p, compact }: { p: Props; compact: boolean }) {
  if (p.phone) return null;
  const title = compact ? <WorkspaceTitle p={p} /> : null;
  if (p.titleBarAbove) {
    return title ? (
      <div data-workspace-title className="flex h-10 shrink-0 select-none items-center border-b border-stroke pl-3 pr-1.5" data-tauri-drag-region="deep">
        {title}
      </div>
    ) : null;
  }
  return (
    <div
      data-workspace-title={title ? "" : undefined}
      className={`flex h-10 shrink-0 select-none items-center border-b border-stroke pr-1.5${title ? " gap-1 pl-3" : ""}`}
      data-tauri-drag-region="deep"
    >
      {IS_MAC ? <div className="w-[78px] shrink-0" /> : null}
      {title ?? <DevModeSlot />}
      {title ? <DevModeLabel /> : null}
      <TabVisitNav
        canGoBack={p.canGoBack ?? false}
        canGoForward={p.canGoForward ?? false}
        onGoBack={p.onGoBack}
        onGoForward={p.onGoForward}
        onTogglePanel={(p.compactProjectRail ?? true) ? undefined : p.onToggleProjectRail}
      />
    </div>
  );
}

/**
 * On a phone, the agents and companies menus go under the project picker. The
 * sessions at work are the footer's Workers (`app/mobile/PhoneWorkers.tsx`).
 */
function phoneMenus(p: Props) {
  if (!p.phone) return undefined;
  return {
    spaceSelection: p.spaceSelection ?? null,
    onOpenSpace: p.onOpenSpace,
    onManageCompanies: p.onManageCompanies,
    onOpenConnectors: p.onOpenConnectors,
  };
}

/** The project picker and the pages, while neither rail is shown beside the panel. */
function ProjectPickerSlot({ p, onSelectProject }: { p: Props; onSelectProject: (path: string) => void }) {
  return (
    <SidebarProjectPicker
      cwd={p.cwd}
      recents={p.recents ?? []}
      busy={projectPathBusy(p.busyProjectPaths, p.cwd)}
      onSelectProject={onSelectProject}
      onOpenProject={p.onOpenProject}
      onNewProject={p.onNewProject}
      onRemoveProject={p.onRemoveProject}
      onNew={p.onNew}
      onSearch={p.onSearch}
      onOpenInbox={p.onOpenInbox}
      onOpenNotificationSettings={p.onOpenNotificationSettings}
      onOpenNotes={(p.notesEnabled ?? true) ? p.onOpenNotes : undefined}
      onOpenAutomations={p.onOpenAutomations}
      onOpenMemory={p.onOpenMemory}
      onOpenNetwork={p.onOpenNetwork}
      onOpenChat={p.onOpenChat}
      onOpenDesign={p.onOpenDesign}
      onOpenAgents={!p.phone && p.onOpenSpace ? () => p.onOpenSpace?.({ kind: "agents-studio" }) : undefined}
      onOpenCompany={!p.phone && p.onOpenSpace ? () => p.onOpenSpace?.({ kind: "company-studio" }) : undefined}
      searchActive={p.searchActive ?? false}
      inboxActive={p.inboxActive ?? false}
      notesActive={p.notesActive ?? false}
      automationsActive={p.automationsActive ?? false}
      memoryActive={p.memoryActive ?? false}
      networkActive={p.networkActive ?? false}
      chatActive={p.chatActive ?? false}
      designActive={p.designActive ?? false}
      agentsActive={p.spaceSelection?.kind === "agents-studio" || p.spaceSelection?.kind === "agent"}
      companyActive={p.spaceSelection?.kind === "company-studio" || p.spaceSelection?.kind === "company"}
      inboxUnseen={p.inboxUnseen ?? false}
      phoneMenus={phoneMenus(p)}
    />
  );
}

/** Explorer: the project's files, or a search through them. */
function FilesPanel({
  p,
  gitRoot,
  gitStatuses,
  openFile,
  shown,
}: {
  p: Props;
  gitRoot: string;
  gitStatuses: ReturnType<typeof useGitFileStatuses>;
  openFile: OpenFileFn;
  shown: boolean;
}) {
  let body;
  if (p.filesSearchOpen) {
    body = (
      <ProjectSearch
        cwd={gitRoot}
        focusToken={p.searchFocusToken ?? 0}
        onOpenFile={openFile}
        onClose={() => p.onFilesSearchOpenChange(false)}
      />
    );
  } else if (hasProject(p.cwd)) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col">
        <FileTree
          key={gitRoot}
          cwd={gitRoot}
          rootLabel={p.explorerRootLabel}
          onOpenFile={openFile}
          onOpenTerminal={p.onOpenTerminal}
          onFileMoved={p.onFileMoved}
          onFileDeleted={p.onFileDeleted}
          onSearch={p.onOpenFilesSearch}
          gitStatuses={gitStatuses}
        />
      </div>
    );
  } else {
    body = <p className="px-3 py-2 text-[12px] text-content/50">No project folder</p>;
  }
  return <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${shown ? "" : "hidden"}`}>{body}</div>;
}

/**
 * Under the panels while the rail is closed. No "Working" list on the desktop
 * (the owner, 2026-10-26): running sessions are tabs in the title bar, every
 * project's (`App.tsx` `deckProjectTabs`). The phone keeps its agents menu
 * (`SidebarProjectPicker` phoneMenus).
 */
function SidebarFooter({ p }: { p: Props }) {
  return (
    <>
      <SidebarUpdateFooter update={p.updateNotice ?? null} onOpenWhatsNew={p.onOpenWhatsNew} onDismissUpdate={p.onDismissUpdate} />
      <div className="flex shrink-0 flex-col gap-px p-2 empty:hidden">
        <GithubStarPrompt />
        {(p.compactProjectRail ?? true) ? null : (
          <RailAction label="Settings" icon={Settings} onClick={p.onOpenSettings} shortcut={`${MOD},`} ariaLabel={`Settings (${MOD},)`} />
        )}
      </div>
    </>
  );
}

function SidebarResizeHandle({ resize }: { resize: ReturnType<typeof useDragResize> }) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={resize.width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      className={`absolute inset-y-0 -right-px z-10 w-1.5 cursor-col-resize touch-none ${
        resize.dragging ? "bg-content/15" : "hover:bg-content/10"
      }`}
      onPointerDown={resize.onPointerDown}
      onDoubleClick={resize.onDoubleClick}
    />
  );
}

/**
 * On a phone the drawer steps aside once it has opened something: a file
 * from Explorer or search, a change from Changes. Opening a file keeps the
 * tab, so App's tab-change close (App.tsx `closePhoneDrawers`) never fires.
 */
function usePhoneAwareOpeners(p: Props) {
  const { phone = false, onDismissPhoneDrawer, onOpenFile, onOpenDiff } = p;
  const openFile = useCallback<OpenFileFn>(
    (path, navigation, options) => {
      if (phone) onDismissPhoneDrawer?.();
      onOpenFile(path, navigation, options);
    },
    [onDismissPhoneDrawer, onOpenFile, phone],
  );
  const openChange = useCallback(
    (path: string, kind?: GitFileDiffKind, pin?: boolean) => {
      if (phone) onDismissPhoneDrawer?.();
      if (onOpenDiff) onOpenDiff(path, kind, pin);
      else onOpenFile(path, undefined, { exact: true });
    },
    [onDismissPhoneDrawer, onOpenDiff, onOpenFile, phone],
  );
  return { openFile, openChange };
}

/**
 * What the panel keeps whether or not it is shown: its width, the tab order,
 * the Sessions tab's state (search, selection, folders, paging, and the list's
 * keyboard order App.tsx walks), the Git counts and the engine's titles. A
 * panel hidden by another page or toggled off comes back as it was.
 */
function useSidebarState(p: Props) {
  const gitRoot = p.gitCwd || p.cwd;
  const frame = useSidebarFrame(p);
  const tabs = useWorkspaceTabOrder();
  const sessions = useSessionsTab(p);
  const openers = usePhoneAwareOpeners(p);
  const changeStats = useProjectDiffStats(gitRoot, p.open);
  const gitStatuses = useGitFileStatuses(gitRoot, p.open && p.tab === "files");
  useEngineTitles(p);
  return {
    gitRoot,
    frame,
    tabs,
    sessions,
    openers,
    gitStatuses,
    changes: { additions: changeStats?.additions ?? 0, deletions: changeStats?.deletions ?? 0 },
  };
}

type SidebarState = ReturnType<typeof useSidebarState>;

/** The panel's top: beside the open rail its header and tabs; otherwise the visit bar, picker and tabs. */
function PanelHeader({
  p,
  state,
  railVisible,
  compactRailVisible,
}: {
  p: Props;
  state: SidebarState;
  railVisible: boolean;
  compactRailVisible: boolean;
}) {
  const tabBar = (className: string) => (
    <WorkspaceTabs tabs={state.tabs} tab={p.tab} onTabChange={p.onTabChange} changes={state.changes} className={className} />
  );
  if (railVisible) {
    return (
      <>
        <RailHeader p={p} />
        {tabBar("flex h-9 shrink-0 items-center gap-px border-b border-stroke px-2")}
      </>
    );
  }
  return (
    <>
      <SidebarVisitBar p={p} compact={compactRailVisible} />
      {p.onSelectProject && !compactRailVisible ? <ProjectPickerSlot p={p} onSelectProject={p.onSelectProject} /> : null}
      {compactRailVisible ? null : tabBar("flex h-9 shrink-0 items-center gap-px overflow-visible border-b border-stroke px-2")}
    </>
  );
}

/** The panel itself: header and tabs, Explorer, Sessions, Changes, footer, menus and its resize edge. */
function SidebarPanel(props: { p: Props; state: SidebarState; railVisible: boolean; compactRailVisible: boolean }) {
  const { p, state } = props;
  const { gitRoot, frame, sessions } = state;
  return (
    <aside ref={frame.setRef} className="body-glass relative flex h-full min-h-0 shrink-0 flex-col border-r border-stroke">
      <PanelHeader {...props} />
      <FilesPanel p={p} gitRoot={gitRoot} gitStatuses={state.gitStatuses} openFile={state.openers.openFile} shown={p.tab === "files"} />
      <SessionsTab p={p} s={sessions} gitRoot={gitRoot} />
      {p.tab === "changes" ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <SourceControl
            cwd={gitRoot}
            enabled={p.open}
            textHarness={p.textHarness}
            selectedPath={p.selectedDiffPath}
            selectedKind={p.selectedDiffKind}
            selectedSha={p.selectedCommitSha}
            onOpenFile={state.openers.openChange}
            onOpenAllChanges={p.onOpenAllChanges ?? (() => {})}
            onOpenCommit={p.onOpenCommit ?? (() => {})}
          />
        </div>
      ) : null}
      {(p.projectRailOpen ?? true) ? null : <SidebarFooter p={p} />}
      <SidebarMenus p={p} s={sessions} />
      <SidebarResizeHandle resize={frame.resize} />
    </aside>
  );
}

/** The folded strip, given the sidebar's pages. */
function CompactRailSlot({ p }: { p: Props }) {
  return (
    <CompactProjectRail
      cwd={p.cwd}
      recents={p.recents ?? []}
      inboxUnseen={p.inboxUnseen ?? false}
      onSearch={p.onSearch}
      searchActive={p.searchActive ?? false}
      onOpenInbox={p.onOpenInbox}
      inboxActive={p.inboxActive ?? false}
      onOpenNotificationSettings={p.onOpenNotificationSettings}
      onOpenNotes={(p.notesEnabled ?? true) ? p.onOpenNotes : undefined}
      notesActive={p.notesActive ?? false}
      onOpenAutomations={p.onOpenAutomations}
      automationsActive={p.automationsActive ?? false}
      onOpenMemory={p.onOpenMemory}
      memoryActive={p.memoryActive ?? false}
      onOpenNetwork={p.onOpenNetwork}
      networkActive={p.networkActive ?? false}
      onOpenChat={p.onOpenChat}
      chatActive={p.chatActive ?? false}
      onOpenDesign={p.onOpenDesign}
      designActive={p.designActive ?? false}
      onOpenAgents={p.onOpenSpace ? () => p.onOpenSpace?.({ kind: "agents-studio" }) : undefined}
      agentsActive={p.spaceSelection?.kind === "agents-studio" || p.spaceSelection?.kind === "agent"}
      onOpenCompany={p.onOpenSpace ? () => p.onOpenSpace?.({ kind: "company-studio" }) : undefined}
      companyActive={p.spaceSelection?.kind === "company-studio" || p.spaceSelection?.kind === "company"}
      onOpenSettings={p.onOpenSettings}
      onTogglePanel={p.onToggleProjectRail}
      onLeaveActive={p.onGoBack}
      titleBarAbove={p.titleBarAbove ?? false}
    />
  );
}

/** The full project rail, given the sidebar's pages, projects and Settings. */
function ProjectRailSlot({
  p,
  visible,
  phone,
  onSelectProject,
  onOpenProject,
}: {
  p: Props;
  visible: boolean;
  phone: boolean;
  onSelectProject: (path: string) => void;
  onOpenProject: () => void;
}) {
  return (
    <ProjectRail
      visible={visible}
      cwd={p.cwd}
      recents={p.recents ?? []}
      inboxUnseen={p.inboxUnseen ?? false}
      busyPaths={p.busyProjectPaths}
      worktreeAgents={p.worktreeAgents}
      activeSessionId={p.activeSessionId}
      onSelectAgent={p.onSelectAgent}
      canGoBack={p.canGoBack ?? false}
      canGoForward={p.canGoForward ?? false}
      onGoBack={p.onGoBack}
      onGoForward={p.onGoForward}
      onSearch={p.onSearch}
      searchActive={p.searchActive ?? false}
      onOpenInbox={p.onOpenInbox}
      inboxActive={p.inboxActive ?? false}
      notesActive={p.notesActive ?? false}
      onOpenAutomations={p.onOpenAutomations}
      automationsActive={p.automationsActive ?? false}
      onOpenMemory={p.onOpenMemory}
      memoryActive={p.memoryActive ?? false}
      onOpenNetwork={p.onOpenNetwork}
      networkActive={p.networkActive ?? false}
      onOpenChat={p.onOpenChat}
      chatActive={p.chatActive ?? false}
      onOpenDesign={p.onOpenDesign}
      designActive={p.designActive ?? false}
      spaceSelection={p.spaceSelection ?? null}
      onOpenSpace={p.onOpenSpace}
      onManageCompanies={p.onManageCompanies}
      onOpenConnectors={p.onOpenConnectors}
      onTogglePanel={p.onToggleProjectRail}
      onSelectProject={onSelectProject}
      onOpenProject={onOpenProject}
      onNewProject={p.onNewProject}
      onRemoveProject={p.onRemoveProject}
      settingsOpen={p.settingsOpen ?? false}
      settingsSection={p.settingsSection ?? "general"}
      onOpenSettings={p.onOpenSettings}
      onOpenNotificationSettings={p.onOpenNotificationSettings}
      onSelectSettingsSection={p.onSelectSettingsSection}
      onCloseSettings={p.onCloseSettings}
      updateNotice={p.updateNotice ?? null}
      onOpenWhatsNew={p.onOpenWhatsNew}
      onDismissUpdate={p.onDismissUpdate}
      phone={phone}
    />
  );
}

function SidebarComponent(p: Props) {
  const layout = useSidebarLayout(p);
  const state = useSidebarState(p);
  const { onSelectProject, onOpenProject } = p;
  return (
    <>
      {layout.drawer && layout.anyVisible ? (
        <button type="button" aria-label="Close menu" className="phone-drawer-scrim" onClick={p.onDismissPhoneDrawer} />
      ) : null}
      <div
        data-phone-drawer={layout.drawer || undefined}
        className={`flex h-full shrink-0 ${layout.anyVisible ? "" : "hidden"} ${layout.drawer ? "phone-drawer" : ""}`}
      >
        {layout.compactRailVisible ? <CompactRailSlot p={p} /> : null}
        {layout.railMounted && onSelectProject && onOpenProject ? (
          <ProjectRailSlot
            p={p}
            visible={layout.railVisible}
            phone={layout.phone}
            onSelectProject={onSelectProject}
            onOpenProject={onOpenProject}
          />
        ) : null}
        {layout.sidebarVisible ? (
          <SidebarPanel
            p={p}
            state={state}
            railVisible={layout.railVisible}
            compactRailVisible={layout.compactRailVisible}
          />
        ) : null}
      </div>
    </>
  );
}

export const Sidebar = memo(SidebarComponent);
