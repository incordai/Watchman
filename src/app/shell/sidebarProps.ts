// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { WorktreeFocus } from "../../features/source-control/model/worktreeFocus";
import type { EngineLinkedSession, EngineSessionRecord } from "../../features/sessions/data/engineSessions";
import type { SidebarTabId } from "../../features/settings/model/appearance";
import type { GitFileDiffKind, GitHistoryCommit } from "../../platform/tauri/fs";
import type { OpenFileFn } from "../../features/search/model/search";
import type { PaneEdge } from "../../features/workspace/model/layout";
import type { HarnessId, LinkedWorkItem } from "../../features/sessions/model/session";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import type { WorktreeActions, WorktreeAgent } from "../../features/source-control/model/worktreeActivity";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type { CloseStage } from "../../features/sessions/model/closeSession";
import type { SettingsSectionId } from "../../features/settings/model/settings";
import type { InstalledUpdate } from "../model/updateNotice";
import type { RecentProject } from "../../features/projects/model/recents";
import type { SessionReminder } from "../../features/sessions/model/sessionReminders";
import type { SpaceSelection } from "../../features/spaces/model/spaces";

/*
 * What App.tsx gives the session sidebar (`Sidebar.tsx`), and through it the
 * Sessions tab (`SidebarSessionsTab.tsx`) and the project rails.
 */

export type SidebarTab = SidebarTabId;

export type SidebarProps = {
  cwd: string;
  /** Working copy for Changes / explorer git. Falls back to `cwd`. */
  gitCwd?: string;
  /** Branch identity shown for a worktree whose folder has a temporary name. */
  explorerRootLabel?: string;
  /** Open tabs per worktree path key, for the worktree switcher. */
  worktreeTabStats?: ReadonlyMap<string, { tabs: number; busy: boolean }>;
  onSelectWorkspace?: (focus?: WorktreeFocus) => void;
  workspaceSwitchPending?: boolean;
  workspaceSwitchError?: string;
  open: boolean;
  sessions: SessionSummary[];
  busySessionIds: Set<string>;
  approvalSessionIds: Set<string>;
  activeSessionId?: string;
  /** Open tabs, including blank ones not yet in history. */
  openSessions?: readonly SessionSummary[];
  /**
   * The running (loaded) sessions with their memory links: a session linked to
   * Incord memory says so on its row, naming the engine session ids its work
   * is kept under (`SessionCard` memorySessions).
   */
  linkedSessions?: readonly EngineLinkedSession[];
  /** The project's engine sessions as read, for App.tsx to prefer their titles (`onEngineSessions`). */
  onEngineSessions?: (records: readonly EngineSessionRecord[]) => void;
  status: "idle" | "error";
  /** First listing for this project has not arrived yet. */
  pending: boolean;
  onSelectSession: (sessionId: string) => void;
  onSessionNavigationOrder?: (ids: readonly string[]) => void;
  onPrefetchSession?: (sessionId: string) => void;
  onPlaceSessionOnPane?: (
    sessionId: string,
    targetId: string,
    edge: PaneEdge,
  ) => void;
  onRenameSession?: (sessionId: string, title: string) => void;
  onArchiveSession?: (sessionId: string, archived: boolean) => void;
  onArchiveSessions?: (
    sessionIds: readonly string[],
    archived: boolean,
  ) => void;
  onPinSession?: (sessionId: string, pinned: boolean) => void;
  onPinSessions?: (sessionIds: readonly string[], pinned: boolean) => void;
  onSetSessionLinkedWorkItem?: (
    sessionId: string,
    item: LinkedWorkItem | undefined,
  ) => void;
  reminders?: readonly SessionReminder[];
  onSetReminders?: (sessionIds: readonly string[], dueAt: number) => void;
  onCancelReminders?: (sessionIds: readonly string[]) => void;
  onDeleteSession?: (sessionId: string) => void;
  /** The card's X: removes the chat from Watchman only (memory is never touched). */
  onCloseSession?: (sessionId: string) => void;
  /** Whether a chat is cold and saved in memory, which is when its X is drawn (`closeSession.ts`). */
  canCloseSession?: (sessionId: string) => Promise<boolean>;
  /** Where each running close is, by session id: the card says "Closing…" and has no X. */
  closeStages?: ReadonlyMap<string, CloseStage>;
  onDeleteSessions?: (sessionIds: readonly string[]) => void;
  onOpenFile: OpenFileFn;
  onOpenTerminal?: (cwd: string) => void;
  onFileMoved?: (from: string, to: string) => void;
  onFileDeleted?: (path: string) => void;
  tab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  filesSearchOpen: boolean;
  onFilesSearchOpenChange: (open: boolean) => void;
  onOpenFilesSearch?: () => void;
  searchFocusToken?: number;
  canGoBack?: boolean;
  canGoForward?: boolean;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onOpenDiff?: (path: string, kind?: GitFileDiffKind, pin?: boolean) => void;
  onOpenAllChanges?: (kind: GitFileDiffKind) => void;
  onOpenCommit?: (commit: GitHistoryCommit, pin?: boolean) => void;
  selectedDiffPath?: string;
  selectedDiffKind?: GitFileDiffKind;
  selectedCommitSha?: string;
  textHarness?: HarnessId;
  recents?: RecentProject[];
  busyProjectPaths?: Iterable<string>;
  liveAgents?: LiveAgent[];
  /** Every started agent with the working copy it edits, for the Changes panel's Worktrees section. */
  worktreeAgents?: readonly WorktreeAgent[];
  /** Merge or discard a worktree from its card. */
  worktreeActions?: WorktreeActions;
  onSelectAgent?: (sessionId: string) => void;
  onSelectProject?: (path: string) => void;
  onOpenProject?: () => void;
  /** Starts a new project: a session with no project, whose agent asks what to build (`App.tsx` onNewProject). */
  onNewProject?: () => void;
  onRemoveProject?: (path: string, options: { purgeData: boolean }) => void;
  onNew?: () => string | void;
  onNewTerminal?: () => void;
  onSearch?: () => void;
  onOpenInbox?: () => void;
  onOpenInboxItem?: (item: LinkedWorkItem, sessionId: string) => void;
  onOpenNotes?: () => void;
  onOpenAutomations?: () => void;
  onOpenMemory?: () => void;
  onOpenNetwork?: () => void;
  onOpenChat?: () => void;
  onOpenDesign?: () => void;
  /** Passed to the project rail's icon row (`ProjectRail.tsx`). */
  onOpenBrowser?: () => void;
  onNewAgentTerminal?: () => void;
  onGoToFile?: () => void;
  searchActive?: boolean;
  inboxActive?: boolean;
  notesActive?: boolean;
  automationsActive?: boolean;
  memoryActive?: boolean;
  networkActive?: boolean;
  chatActive?: boolean;
  designActive?: boolean;
  /** The agent, company or department whose chat is open, if any. */
  spaceSelection?: SpaceSelection | null;
  onOpenSpace?: (selection: SpaceSelection) => void;
  onManageCompanies?: () => void;
  onOpenConnectors?: () => void;
  notesEnabled?: boolean;
  onToggleProjectRail?: () => void;
  projectRailOpen?: boolean;
  compactProjectRail?: boolean;
  titleBarAbove?: boolean;
  unseenFinishedIds?: Set<string>;
  inboxUnseen?: boolean;
  /** Linked GitHub work changed after the session last advanced. */
  linkedSessionUpdateIds?: ReadonlySet<string>;
  settingsOpen?: boolean;
  settingsSection?: SettingsSectionId;
  onOpenSettings?: () => void;
  onOpenNotificationSettings?: (projectPath?: string) => void;
  onSelectSettingsSection?: (section: SettingsSectionId) => void;
  onCloseSettings?: () => void;
  updateNotice?: InstalledUpdate | null;
  onOpenWhatsNew?: (version: string) => void;
  onDismissUpdate?: () => void;
  /**
   * Phone mode (`app/mobile/phoneLayout.ts`): the rail and sidebar slide over
   * the page as a drawer instead of sitting beside it, and a tap outside
   * calls `onDismissPhoneDrawer`.
   */
  phone?: boolean;
  onDismissPhoneDrawer?: () => void;
};

/** A real project folder: not empty, not the home stand-in. */
export const hasProject = (cwd: string) => Boolean(cwd) && cwd !== "~";
