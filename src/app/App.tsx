// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useWorkspaceNavigation } from "./hooks/useWorkspaceNavigation";
import { useIdleSessionDetach } from "./hooks/useIdleSessionDetach";
import type { ScheduledFlush } from "./model/harnessFlush";
import {
  chooseSessionAccount,
  updateSessionState,
} from "./model/sessionState";
import { adminCard, type AdminRequest } from "../features/agent-app/model/agentTools";
import { ConfirmDialog } from "../features/team/ui/parts";
import { NewProjectDialog, OpenProjectDialog, RefusedFolderDialog } from "../features/projects/ui/NewProjectDialog";
import type { NewProjectAsk } from "./model/newProjectHost";
import { isBlankSession } from "../features/projects/model/projectReturn";
import { useAgentMemoryWatch } from "../features/sessions/model/agentMemory";
import { onOrchestratorClosed } from "../features/sessions/model/orchestratorClosed";
import { withOrchestratorClosed } from "../features/sessions/model/handoff";
import { ciRepairSessions } from "../features/inbox/model/ciRepairSessions";
import { invoke } from "@tauri-apps/api/core";
import { orchestrator } from "../features/orchestration/model/orchestrator";
import {
  OrchestrationActions,
  OrchestrationWorkers,
  type OrchestrationWorkerDetail,
} from "../features/orchestration/ui/OrchestrationActions";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message } from "@tauri-apps/plugin-dialog";
import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Sidebar } from "./shell/Sidebar";
import { DotGridBackdrop } from "./shell/DotGridBackdrop";
import { ApprovalToasts } from "../features/sessions/ui/ApprovalToasts";
import { HarnessUpdateNotice } from "../features/providers/ui/HarnessUpdateNotice";
import { WhatsNewDialog } from "./shell/WhatsNewDialog";
import { ProviderSignInDialog } from "../features/sessions/ui/ProviderSignInDialog";
import { SandboxSetupCard } from "../features/orchestration/ui/SandboxSetupCard";
import { TitleBar, type Tab as TitleTab } from "./shell/TitleBar";
import { isPhoneMode } from "./mobile/phoneLayout";
import {
  desktopCopyToShow,
  mayTakeDesktopCopy,
  watchDesktopSessions,
} from "./mobile/desktopSessions";
import {
  useDesktopLiveSessions,
  usePublishLiveSessions,
  withDesktopLive,
} from "./mobile/liveSessions";
import { mergeStreamed, readStreamed, useReceiveStream, useStreamTurns, type StreamedTurn } from "./mobile/sessionStream";
import type { ResumeLog } from "../features/sessions/model/agentWatch";
import type { MemoryHandoffWrite } from "../features/sessions/model/memoryHandoff";
import {
  setsEqual,
  titleTabsEqual,
} from "./workspaceSessionModel";
import {
  lastUserBlockId,
  providerSignInRequestKey,
  selectedChangeKind,
  selectedChangePath,
  selectedCommitSha,
  toTitleTab,
} from "./workspaceTabModel";
import { useCacheGuard } from "./hooks/useCacheGuard";
import { useIdleWatch } from "./hooks/useIdleWatch";
import { useHeartbeat } from "./hooks/useHeartbeat";
import { loadQuestionPopups, subscribeAgentSettings } from "../features/settings/model/agentSettings";
import { useSessionLaunch } from "./hooks/useSessionLaunch";
import { useSubmitSession } from "./hooks/useSubmitSession";
import { useOrchestrationHost } from "./hooks/useOrchestrationHost";
import { useProjectSiteHost } from "./hooks/useProjectSiteHost";
import { useWorkspaceKeys } from "./hooks/useWorkspaceKeys";
import { useBtwThreads } from "./hooks/useBtwThreads";
import { useWorktreeRemoval } from "./hooks/useWorktreeRemoval";
import { useSessionWorkingCopy } from "./hooks/useSessionWorkingCopy";
import { useProjectActions } from "./hooks/useProjectActions";
import { useTabClosing } from "./hooks/useTabClosing";
import { useSessionOpening } from "./hooks/useSessionOpening";
import { useHandoffAndCompact } from "./hooks/useHandoffAndCompact";
import { useUsageLimitResume } from "./hooks/useUsageLimitResume";
import { useCliFallback } from "./hooks/useCliFallback";
import { useOpenBeside } from "./hooks/useOpenBeside";
import { useTerminalDock } from "./hooks/useTerminalDock";
import { useTabNavigation } from "./hooks/useTabNavigation";
import { useFileTabs } from "./hooks/useFileTabs";
import { useModelAndDrafts } from "./hooks/useModelAndDrafts";
import { useRailHistory } from "./hooks/useRailHistory";
import { useListNavigation } from "./hooks/useListNavigation";
import { useInboxCards } from "./hooks/useInboxCards";
import { usePanePlacement } from "./hooks/usePanePlacement";
import { useSessionTitles } from "./hooks/useSessionTitles";
import { usePageNavigation } from "./hooks/usePageNavigation";
import { useQueuedTurns } from "./hooks/useQueuedTurns";
import { useBackgroundTick } from "./hooks/useBackgroundTick";
import { usePlanActions } from "./hooks/usePlanActions";
import { useTurnControls } from "./hooks/useTurnControls";
import { useHarnessPipeline } from "./hooks/useHarnessPipeline";
import { useSessionPersistence } from "./hooks/useSessionPersistence";
import {
  useHistorySessionActions,
  type LinkedWorkItemPanelState,
} from "./hooks/useHistorySessionActions";
import type { Submit } from "./workspaceSubmit";
import { registerAllAccountFolders } from "../features/providers/model/accountFolders";
import { syncResearchAtStart } from "../features/chat/model/research/researchEngineSync";
import { syncIncodeKeysAtStart } from "../features/providers/model/providerKeys";
import { loadResearchSettings } from "../features/chat/model/research/researchSettings";
import {
  OLDER_BLOCKS_LOADED,
  type OlderBlocksLoaded,
} from "../features/sessions/ui/OlderBlocks";
import { PhoneFooter } from "./mobile/PhoneFooter";
import { NoticeStack } from "./shell/NoticeStack";
import { useRegisterPhoneList } from "./mobile/phoneSplit";
import { FilePicker } from "../features/files/ui/FilePicker";
import {
  DeleteSessionDialog,
  type SessionDeleteChoice,
} from "../features/sessions/ui/DeleteSessionDialog";
import type { CloseConfirmation } from "../features/sessions/model/closeSession";
import {
  type WorktreeFocus,
  useWorktreeFocus,
} from "../features/source-control/model/worktreeFocus";
import { useProjectTheme } from "../features/projects/hooks/useProjectTheme";
import { UsageFooter } from "./shell/UsageFooter";
import { usageProvidersFor } from "../features/providers/model/usageProviders";
import { useProjectBranches } from "../features/source-control/hooks/useProjectBranches";
import { useInboxActivity } from "../features/inbox/hooks/useInboxUnseen";
import {
  loadProjectRailOpen,
  loadSessionSidebarOpen,
  type SidebarTabId,
} from "../features/settings/model/appearance";
import {
  loadProjectSidebarTab,
  saveProjectSidebarTab,
} from "../features/settings/model/projectSidebarTab";
import { HAS_NATIVE_GLASS, IS_MAC } from "../platform/tauri/platform";
import {
  prefetchProjectFiles,
} from "../features/files/model/fileIndex";
import {
  focusedFileTab,
  isolateTerminalPanes,
  isFilesystemTab,
  leafIds,
  neighborLeafId,
  newTab,
  newBrowserFile,
  newEditorWorkspaceTab,
  setSplitRatio,
  splitPane,
  type FilePaneTab,
  type FocusDir,
  type SplitDir,
  type WorkspaceTab,
} from "../features/workspace/model/layout";
import {
  releaseNotesForVersion,
} from "./model/releaseNotes";
import {
  applyDockGridStyle,
  findProjectTerminal,
  type DockSide,
  type ProjectTerminalDock as ProjectTerminal,
} from "../features/projects/model/projectTerminal";
import { insertTabBesideActive } from "../features/workspace/model/tabGroups";
import { type WindowTransferPayload } from "./model/windowTransfer";
import { listRunningTerminals, type TerminalMetaPatch } from "../features/terminal/model/terminalTab";
import {
  closeChatTab,
  NO_CHAT_BROWSER,
  openInChat,
  opensInChat,
  patchChatTab,
  selectChatTab,
  type ChatBrowser,
} from "../features/browser/model/chatBrowserTabs";
import { ChatBrowserPanel } from "../features/browser/ui/ChatBrowserPanel";
import {
  bindHarnessSession,
  isLiveHarness,
  latestTurnNeedsHarnessLogin,
  refreshHarnessCatalogs,
  registerBuiltinHarnesses,
  stopHarnessTextPrompts,
  pickTextHarness,
  type HarnessEvent,
} from "../integrations/harness";
import { supportsHarnessLogin } from "../integrations/harness/core/authSupport";
import { IncordCardToasts } from "../features/notifications/ui/IncordCardToasts";
import { AgentMailDraftCards } from "../features/spaces/ui/AgentMailDraftCards";
import { ErrorToasts } from "../features/notifications/ui/ErrorToasts";
import { GlobalTooltip } from "../shared/ui/GlobalTooltip";
import { WebUnsupportedNotice } from "./web/WebUnsupportedNotice";
import { PhoneSetup } from "./web/PhoneSetup";
import { PermissionSetup } from "../features/permissions/ui/PermissionSetup";
import { isWebClient } from "../platform/web/mode";
import { whereItWorks } from "../platform/web/surface";
import { unlessServing } from "../platform/tauri/serving";
import { newWorkspaceSession } from "./model/newWorkspaceSession";
import { createEditedResendCoordinator } from "../features/sessions/model/editLastTurn";
import {
  type EditorNavigationTarget,
} from "../features/search/model/search";

import { pathKey, projectName } from "../shared/lib/paths";
import { appLog } from "../shared/appLog";
import {
  rememberProjectLocation,
  synchronizeProjectLocation,
} from "../features/projects/model/projectLocation";
import {
  lastProjectPath,
  loadArchivedProjects,
  loadRecents,
  knownProjectPaths,
  looksLikeProject,
  normalizeProjectPath,
  rememberProject,
  sameProjectPath,
  subscribeArchivedProjects,
} from "../features/projects/model/recents";
import {
  fetchEngineProjectFolders,
  loadCachedEngineFolders,
  mergeEngineProjects,
  subscribeEngineProjects,
} from "../features/projects/model/engineProjects";
import { clearError, reasonText, reportError } from "../features/notifications/model/errorNotices";
import { onceEngineSettled } from "../features/account/model/engineHost";
import { reportPastCrashes } from "../features/notifications/model/crashLog";
import {
  filterTabsForProject,
  planWorkspaceTabClose,
  sharedBarTabs,
  resolveActiveTab,
  workspaceTabCwd,
  workspaceTabWorktree,
  focusedWorkspaceTabCwd,
} from "../features/workspace/model/workspaceTabGroups";
import { applyAddToChatRequest, openSessionForBrowserItem } from "../features/sessions/model/addChatToWorkspace";
import {
  ADD_TO_CHAT_EVENT,
  requestAddToChat,
  textWithImagePaths,
  type AddToChatRequest,
} from "../features/sessions/model/quoteDraft";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  DESIGN_CAPTURE_EVENT,
  designCaptureForChat,
  type DesignCapture,
} from "../features/browser/model/designCapture";
import {
  findWaitingBrowserTab,
  focusBrowserAddress,
  linkPlace,
  noteOpenedBrowserTab,
  openingOrigin,
  OPEN_BROWSER_TAB_EVENT,
  tabAddress,
  type OpenBrowserTab,
} from "../features/browser/model/browserTabs";
import {
  boardPlacement,
  chatViewAfterOpening,
  findBoardTab,
  isBoardLink,
  onBoardOrigin,
  sameBoardPage,
  withBoardFileShown,
} from "../features/browser/model/boardLook";
import { TerminalAgentDialog } from "../features/terminal/ui/TerminalAgentDialog";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  type ProviderAccountProvider,
} from "../features/providers/model/providerAccounts";
import {
  sessionNeedsInput,
  newDefaultSession,
  newSession,
  sessionWorkCwd,
  type HarnessId,
  type Session,
  type UsageLimit,
} from "../features/sessions/model/session";

import {
  readSession,
  keepLoadedOlder,
  withOlderBlocks,
  listLinkedSessions,
  listSessionsByProject,
  persistFingerprint,
  shouldPersistSession,
  type SessionSummary,
} from "../features/sessions/data/sessionStore";
import {
  TranscriptPool,
  TranscriptPoolOutlet,
} from "../features/sessions/ui/TranscriptPool";
import { syncDockBadge } from "../features/notifications/model/dockBadge";
import { liveAgentsFromSessions } from "../features/sessions/model/liveAgents";
import {
  mainCheckoutInUse,
  worktreeAgentsFromSessions,
} from "../features/source-control/model/worktreeActivity";
import { approvalNotices } from "../features/notifications/model/approvalToast";
import { useSessionReminders } from "../features/notifications/hooks/useSessionReminders";
import { ReminderNotices } from "../features/sessions/ui/ReminderNotices";
import { useUnseenFinishedSessions } from "../features/sessions/hooks/useUnseenFinishedSessions";
import {
  loadNotificationsEnabled,
  probeNotificationPermission,
  setWindowFocused,
} from "../features/notifications/model/notifications";
import { useInputNotifications } from "../features/notifications/hooks/useInputNotifications";
import {
  canTabVisitBack,
  canTabVisitForward,
  emptyTabVisitHistory,
  pruneTabVisitHistory,
  recordTabVisit,
  type TabVisitHistory,
} from "../features/workspace/model/tabVisitHistory";
import { warmNativeSkills } from "../features/skills/model/skills";
import { nativeSkillContextForSession } from "../features/sessions/model/sessionSkills";
import { loadNotes } from "../features/notes";

import { PaneTree } from "../features/workspace/ui/PaneTree";
import { SessionPane } from "../features/sessions/ui/SessionPane";
import { SessionSurface } from "../features/sessions/ui/SessionSurface";
import { ProjectTerminalDock } from "../features/terminal/ui/ProjectTerminalDock";
import { lazySurface } from "../shared/ui/lazySurface";
import { preloadNavigationWhenIdle } from "./model/preloadNavigation";
import { requestTranscriptJump } from "../features/sessions/model/transcriptJump";
import type { SettingsAnchor } from "../features/settings/ui/SettingsView";
import type { InboxSessionPortal } from "../features/inbox/ui/InboxDiscussionPanel";
import { MemoryView } from "../features/memory/ui/MemoryView";
import { NetworkView } from "../features/network/ui/NetworkView";
import { ChatView } from "../features/chat/ui/ChatView";
import { DesignView } from "../features/design/ui/DesignView";
import { KeptOpen } from "./shell/KeptOpen";
import { MemoryPriming } from "../features/sessions/model/memoryPriming";
import { SpacesView } from "../features/spaces/ui/SpacesView";
import { VoiceHelpBlob } from "../features/voice-help/ui/VoiceHelpBlob";
import type { SpaceSelection } from "../features/spaces/model/spaces";
import type { LinkedSessionUpdate } from "../features/inbox/model/linkedSessionUpdates";
import { markLinkedSessionUpdateSeen } from "../features/inbox/model/linkedSessionSeen";
import {
  loadCloseToTray,
  loadCollapsedProjectRailMode,
  loadLiveAgentsEnabled,
  loadAutoWorktree,
  loadNotesEnabled,
  loadSettingsSection,
  subscribeLiveAgentsEnabled,
  subscribeAutoWorktree,
  subscribeNotesEnabled,
  type CollapsedProjectRailMode,
  type SettingsSectionId,
} from "../features/settings/model/settings";

import {
  replaceProjectHistory,
  historyWithLiveSessions,
  summaryFromSession,
} from "../features/sessions/data/sessionHistory";
import {
  reconcileProjectReturn,
  type ProjectReturnMemory,
} from "../features/projects/model/projectReturn";
import type { InstalledUpdate } from "./model/updateNotice";
import { startBoardVoice } from "../features/whiteboard/model/voiceOnBoard";
import {
  closeBusyWindow,
  closeCurrentWindow,
  hasInFlightSessions,
  hideCurrentWindow,
  persistLiveTranscripts,
  persistQuitState,
  setQuitWorkspace,
  type ResumedWorkspace,
} from "./model/appLifecycle";

const SearchView = lazySurface(
  async () => {
    const module = await import("../features/search/ui/SearchView");
    return { default: module.SearchView };
  },
  { suspense: false },
);
const SettingsView = lazySurface(
  async () => {
    const module = await import("../features/settings/ui/SettingsView");
    return { default: module.SettingsView };
  },
  { suspense: false },
);
const InboxView = lazySurface(
  async () => {
    const module = await import("../features/inbox/ui/InboxView");
    return { default: module.InboxView };
  },
  { suspense: false },
);
const LinkedWorkItemPanel = lazySurface(async () => {
  const module = await import("../features/inbox/ui/InboxView");
  return { default: module.LinkedWorkItemPanel };
});
const NotesView = lazySurface(
  async () => {
    const module = await import("../features/notes/ui/NotesView");
    return { default: module.NotesView };
  },
  { suspense: false },
);
const AutomationsView = lazySurface(
  async () => {
    const module = await import("../features/automations/ui/AutomationsView");
    return { default: module.AutomationsView };
  },
  { suspense: false },
);



// The workspace's pure session and tab helpers live in workspaceSessionModel.ts;
// `modelChangeRunners` stays importable from here.
export { modelChangeRunners } from "./workspaceSessionModel";

// Register capabilities before composer hooks choose their discovery strategy.
registerBuiltinHarnesses();

type AppProps = {
  windowTransfer?: WindowTransferPayload | null;
  resumed?: ResumedWorkspace | null;
  installedUpdate?: InstalledUpdate | null;
  history?: SessionSummary[];
  historyCwd?: string | null;
};

export default function App(props: AppProps) {
  return (
    <Suspense fallback={null}>
      <Workspace {...props} />
    </Suspense>
  );
}

function Workspace({
  windowTransfer = null,
  resumed = null,
  installedUpdate = null,
  history: bootHistory = [],
  historyCwd: bootHistoryCwd = null,
}: AppProps) {
  const [projectCwd, setProjectCwd] = useState(
    () =>
      windowTransfer?.projectCwd ??
      resumed?.projectCwd ??
      lastProjectPath() ??
      "~",
  );
  const [recents, setRecents] = useState(() =>
    resumed?.projectCwd && looksLikeProject(resumed.projectCwd)
      ? rememberProject(resumed.projectCwd)
      : loadRecents(),
  );
  // The sidebar lists every project the engine knows, not only those opened
  // here (engineProjects.ts). The last list is cached so it is whole at start.
  const [engineFolders, setEngineFolders] = useState(loadCachedEngineFolders);
  const [archivedPaths, setArchivedPaths] = useState(() =>
    loadArchivedProjects().map((item) => item.path),
  );
  useEffect(
    () =>
      subscribeArchivedProjects(() =>
        setArchivedPaths(loadArchivedProjects().map((item) => item.path)),
      ),
    [],
  );
  // Read once the desktop has the engine up (it may be starting or replacing
  // it as the window opens); until then the cached list stands. A server's
  // hidden window has no sidebar to fill (`serving.ts`).
  useEffect(
    () =>
      unlessServing(() =>
        onceEngineSettled(() => {
          fetchEngineProjectFolders().then(
            (folders) => {
              setEngineFolders(folders);
              clearError("projects:engine-list");
            },
            (reason: unknown) =>
              reportError(
                "projects:engine-list",
                "Couldn't read the engine's projects",
                {
                  say: "The sidebar shows only the projects you opened in this window. Check that Incord is running.",
                  details: reasonText(reason),
                },
              ),
          );
        }),
      ),
    [],
  );
  // A project the engine registers while the window is open (an agent's first
  // write in a new folder, a setup, another window) is listed at once, not at
  // the next start (the live test, 2026-11-18).
  useEffect(
    () =>
      unlessServing(() =>
        subscribeEngineProjects(() => {
          fetchEngineProjectFolders().then(
            (folders) => {
              setEngineFolders(folders);
              clearError("projects:engine-list");
            },
            (reason: unknown) =>
              reportError(
                "projects:engine-list",
                "Couldn't read the engine's projects",
                {
                  say: "A new project may not show in the sidebar until you restart Watchman.",
                  details: reasonText(reason),
                },
              ),
          );
        }),
      ),
    [],
  );
  // In a browser on the bridge the desktop's projects come from its runtime
  // (`projects.list`: the folders that have sessions): the window's own
  // recents live in the desktop window's storage, which a browser never sees.
  const [desktopFolders, setDesktopFolders] = useState<string[]>([]);
  const desktopFoldersRef = useRef<string[]>([]);
  // Read again when the desktop saves a chat in a project it had not listed
  // (`mobile/desktopSessions.ts`, wired below refreshHistory).
  const loadDesktopFolders = useCallback(
    () =>
      invoke<{ cwd: string }[]>("session_list_projects").then(
        (projects) => {
          const folders = projects.map((project) => project.cwd);
          desktopFoldersRef.current = folders;
          setDesktopFolders(folders);
          clearError("projects:desktop-list");
        },
        (reason: unknown) =>
          reportError(
            "projects:desktop-list",
            "Couldn't read the desktop's projects",
            {
              say: "The project list could not be loaded from your computer. Try again in a moment.",
              details: reasonText(reason),
            },
          ),
      ),
    [],
  );
  useEffect(() => {
    if (!isWebClient()) return;
    void loadDesktopFolders();
  }, [loadDesktopFolders]);
  useEffect(() => {
    // The desktop window reports its own crashes; reading them here would
    // mark them seen before it could (`crash_log_unseen` takes them).
    if (isWebClient()) return;
    void reportPastCrashes();
  }, []);
  // Whiteboard mode: hands-free's voice character shows on the board while it speaks (whiteboard/model/voiceOnBoard.ts).
  // The desktop window only: the board is a page on this computer.
  useEffect(() => (isWebClient() ? undefined : startBoardVoice()), []);
  useEffect(() => {
    // Every named account's own folder gets Incord (`accountFolders.ts`): the
    // accounts added before this existed, and any whose folder was set up by an
    // older engine. Desktop only; the engine finds a done folder and leaves it.
    if (isWebClient()) return;
    void registerAllAccountFolders();
  }, []);
  useEffect(() => {
    // The memory engine runs research for every agent and Insi, with Watchman open or not: it gets Settings ›
    // Research's choices, keys and connector access now, so an X log-in renewed since is there too
    // (`researchEngineSync.ts`, `research_engine.rs`). Desktop only: the keys are this machine's.
    if (isWebClient()) return;
    syncResearchAtStart(loadResearchSettings);
    // Incode's API keys too, so the jobs run on Z.ai, OpenRouter, the Anthropic API or Manthan through Incode have them.
    syncIncodeKeysAtStart();
  }, []);
  const sidebarProjects = useMemo(
    () => mergeEngineProjects(recents, [...engineFolders, ...desktopFolders], archivedPaths),
    [recents, engineFolders, desktopFolders, archivedPaths],
  );
  const [seed] = useState(() => {
    const cwd = lastProjectPath() ?? "~";
    const session = newDefaultSession(cwd);
    const tab = newTab(session.id);
    return { session, tab };
  });
  const [sessions, setSessions] = useState<Session[]>(
    () => windowTransfer?.sessions ?? resumed?.sessions ?? [seed.session],
  );
  const [sessionDeleteDialog, setSessionDeleteDialog] = useState<{
    title: string;
    unusedWorktree?: string;
    close?: CloseConfirmation;
    resolve: (choice: SessionDeleteChoice) => void;
  }>();
  const switchingWorktrees = useRef(new Map<string, string>());
  const removingWorktreePaths = useRef(new Set<string>());
  const deleteConfirmationPending = useRef(false);
  const [tabs, setTabs] = useState<WorkspaceTab[]>(
    () => windowTransfer?.tabs ?? resumed?.tabs ?? [seed.tab],
  );
  const [projectTerminals, setProjectTerminals] = useState<ProjectTerminal[]>(
    () => windowTransfer?.projectTerminals ?? resumed?.projectTerminals ?? [],
  );
  /** Dock side a brand-new project's terminal starts with, persisted in the workspace snapshot. */
  const [lastDockSide, setLastDockSide] = useState<DockSide | null>(
    () => resumed?.lastDockSide ?? null,
  );
  const lastDockSideRef = useRef(lastDockSide);
  lastDockSideRef.current = lastDockSide;
  const [projectTerminalFocused, setProjectTerminalFocused] = useState(false);
  const [activeTabId, setActiveTabIdState] = useState(
    () => windowTransfer?.activeTabId ?? resumed?.activeTabId ?? seed.tab.id,
  );
  const [composerFocused, setComposerFocused] = useState(() => {
    if (windowTransfer) return true;
    if (!resumed) return false;
    const tab =
      resumed.tabs.find((entry) => entry.id === resumed.activeTabId) ??
      resumed.tabs[0];
    return (
      !!tab && resumed.sessions.some((session) => session.id === tab.focusedId)
    );
  });
  const [composerFocusToken, setComposerFocusToken] = useState(0);
  /** Tab id -> project name, kept in sync with the rendered title tabs. */
  const tabProjectsRef = useRef(new Map<string, string>());
  const projectOfTab = useCallback(
    (id: string) => tabProjectsRef.current.get(id),
    [],
  );
  // On a phone the rails are slide-over drawers, closed until asked for, and
  // their state is not saved over the desktop's (`app/mobile/phoneLayout.ts`).
  const [projectRailOpen, setProjectRailOpen] = useState(
    () => !isPhoneMode() && loadProjectRailOpen(),
  );
  const [sessionSidebarOpen, setSessionSidebarOpen] = useState(
    () => !isPhoneMode() && loadSessionSidebarOpen(),
  );
  // The shared bar's scope (`deckProjectTabs`): any tab closes, a project's
  // last one too, and the neighbour in the bar takes over, whatever its project.
  const tabCloseScope = "workspace" as const;
  // The projects opened in this window, in the order they were opened: their
  // tabs make up the shared bar (`deckProjectTabs`, kept current further down).
  const [openedProjects, setOpenedProjects] = useState<string[]>(() =>
    projectCwd && projectCwd !== "~" ? [projectCwd] : [],
  );
  const openedProjectsRef = useRef(openedProjects);
  openedProjectsRef.current = openedProjects;
  const currentProjectDock = findProjectTerminal(projectTerminals, projectCwd);
  const dockVisible = !!currentProjectDock?.open;
  const [filesSearchOpen, setFilesSearchOpen] = useState(false);
  const [searchFocusToken, setSearchFocusToken] = useState(0);
  const [searchViewOpen, setSearchViewOpen] = useState(false);
  const [searchViewFocusToken, setSearchViewFocusToken] = useState(0);
  const [inboxViewOpen, setInboxViewOpen] = useState(false);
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
  const [inboxAskPortal, setInboxAskPortal] =
    useState<InboxSessionPortal | null>(null);
  const openingInboxSessions = useRef(new Map<string, Promise<string>>());
  const [notesViewOpen, setNotesViewOpen] = useState(false);
  const [automationsViewOpen, setAutomationsViewOpen] = useState(false);
  const [memoryViewOpen, setMemoryViewOpen] = useState(false);
  const [networkViewOpen, setNetworkViewOpen] = useState(false);
  const [chatViewOpen, setChatViewOpen] = useState(false);
  const [designViewOpen, setDesignViewOpen] = useState(false);
  // The Chat page's own Watchman Browser tabs, shown beside the chat (`ChatBrowserPanel`).
  // A link clicked while the Chat page is shown opens here, not in a project's workspace
  // under it; the ref is the latest state for `openBrowserTab`, called from event handlers
  // (whether the Chat page is shown is `chatViewOpenRef`, below).
  const [chatBrowser, setChatBrowser] = useState<ChatBrowser>(NO_CHAT_BROWSER);
  const chatBrowserRef = useRef<ChatBrowser>(NO_CHAT_BROWSER);
  const updateChatBrowser = useCallback((change: (state: ChatBrowser) => ChatBrowser) => {
    const next = change(chatBrowserRef.current);
    if (next === chatBrowserRef.current) return;
    chatBrowserRef.current = next;
    setChatBrowser(next);
  }, []);
  // The agent, company or department whose chat fills the main pane, if any.
  const [spaceSelection, setSpaceSelection] = useState<SpaceSelection | null>(
    null,
  );
  const spaceViewOpen = spaceSelection !== null;
  // The last agent/company chat stays mounted, hidden while another page shows
  // (`shell/KeptOpen.tsx`), so a reply there is not aborted by leaving.
  const [keptSpace, setKeptSpace] = useState<SpaceSelection | null>(null);
  if (spaceSelection && spaceSelection !== keptSpace) setKeptSpace(spaceSelection);
  const [inspectedWorkerId, setInspectedWorkerId] = useState<string | null>(
    null,
  );
  // Set while the lead's tab is still opening; the agent tab lands on the
  // commit that brings it in.
  const [workerDetailRequest, setWorkerDetailRequest] = useState<{
    leadId: string;
    workers: OrchestrationWorkerDetail[];
  } | null>(null);
  const orchestrationRuns = useSyncExternalStore(
    orchestrator.subscribe,
    orchestrator.snapshot,
    orchestrator.snapshot,
  );
  const notesEnabled = useSyncExternalStore(
    subscribeNotesEnabled,
    loadNotesEnabled,
    () => true,
  );
  const liveAgentsEnabled = useSyncExternalStore(
    subscribeLiveAgentsEnabled,
    loadLiveAgentsEnabled,
    () => true,
  );
  const autoWorktree = useSyncExternalStore(
    subscribeAutoWorktree,
    loadAutoWorktree,
    () => true,
  );
  /** Drafts whose user picked the current checkout: the automatic worktree stays off for them. */
  const currentCheckoutChosen = useRef(new Set<string>());
  const [collapsedProjectRailMode, setCollapsedProjectRailMode] =
    useState<CollapsedProjectRailMode>(loadCollapsedProjectRailMode);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsReturnViewRef = useRef({
    search: false,
    inbox: false,
    notes: false,
    automations: false,
    memory: false,
    network: false,
    chat: false,
    design: false,
    space: null as SpaceSelection | null,
  });
  const [updateNotice, setUpdateNotice] = useState(installedUpdate);
  const [whatsNewVersion, setWhatsNewVersion] = useState<string | null>(null);
  const [providerSignInRequest, setProviderSignInRequest] = useState<{
    key: string;
    sessionId: string;
    harness: HarnessId;
  } | null>(null);
  const seenProviderSignInRequestsRef = useRef<Set<string> | null>(null);
  const seenProviderSignInRequests =
    seenProviderSignInRequestsRef.current ??
    (seenProviderSignInRequestsRef.current = new Set(
      sessions.flatMap((session) => {
        if (
          !supportsHarnessLogin(session.harness) ||
          !latestTurnNeedsHarnessLogin(session.blocks)
        ) {
          return [];
        }
        return [providerSignInRequestKey(session)];
      }),
    ));
  const [settingsSection, setSettingsSection] =
    useState<SettingsSectionId>(loadSettingsSection);
  const [settingsAnchor, setSettingsAnchor] = useState<SettingsAnchor | null>(
    null,
  );
  const [notificationProjectPath, setNotificationProjectPath] = useState<
    string | null
  >(null);
  const [notificationSettingsRequest, setNotificationSettingsRequest] =
    useState(0);
  const [editorNavigation, setEditorNavigation] =
    useState<EditorNavigationTarget | null>(null);
  const editorNavigationToken = useRef(0);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [terminalAgentDialogOpen, setTerminalAgentDialogOpen] = useState(false);
  const openTerminalAgentDialog = useCallback(() => setTerminalAgentDialogOpen(true), []);
  const [filePickerInitialQuery, setFilePickerInitialQuery] = useState("");
  const [filePickerResetToken, setFilePickerResetToken] = useState(0);
  const [dirtyFiles, setDirtyFiles] = useState<Set<string>>(
    () => new Set(windowTransfer?.dirtyFileIds ?? []),
  );
  // Not carried across a window transfer the way dirty state is: the editor
  // re-lints whatever it mounts, so the counts rebuild themselves.
  const [fileErrorCounts, setFileErrorCounts] = useState<Map<string, number>>(
    () => new Map(),
  );
  const [history, setHistory] = useState<SessionSummary[]>(() => bootHistory);
  const [storedLinkedSessions, setStoredLinkedSessions] = useState<
    SessionSummary[]
  >(() => bootHistory.filter((session) => session.linkedWorkItem));
  /**
   * Projects whose rows are already in `history`. This has to be state, not a
   * ref: `sidebarCwd` is derived during render, so the frame that first shows
   * a new project must already know the listing has not arrived yet.
   */
  const btwRequestsRef = useRef(
    new Map<string, { sessionId: string; controller: AbortController }>(),
  );
  const [loadedProjects, setLoadedProjects] = useState<ReadonlySet<string>>(
    () =>
      bootHistoryCwd
        ? new Set([normalizeProjectPath(bootHistoryCwd)])
        : new Set(),
  );
  const loadedProjectsRef = useRef(loadedProjects);
  loadedProjectsRef.current = loadedProjects;
  /** Project whose listing failed, so the error cannot leak to another one. */
  const [historyErrorCwd, setHistoryErrorCwd] = useState<string | null>(null);

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  // THE ORCHESTRATOR CLOSED (the owner, 2026-11-25): a chat that ran as it hands off and starts fresh on the same agent
  // with its next message (`handoff.ts` withOrchestratorClosed), so the agent continues as a normal one with the packet.
  useEffect(
    () =>
      onOrchestratorClosed((sessionId) =>
        setSessions((prev) => prev.map((s) => (s.id === sessionId ? withOrchestratorClosed(s) : s))),
      ),
    [],
  );
  const linkedSessionUpdatesRef = useRef<
    ReadonlyMap<string, LinkedSessionUpdate>
  >(new Map());
  const linkedWorkItemActivityFetches = useRef(new Map<string, number>());
  const queueDispatchingRef = useRef(new Set<string>());
  const usageResumingRef = useRef(new Set<string>());
  const usageResetLookups = useRef(new WeakSet<UsageLimit>());
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const dirtyFilesRef = useRef(dirtyFiles);
  dirtyFilesRef.current = dirtyFiles;
  const projectTerminalsRef = useRef(projectTerminals);
  projectTerminalsRef.current = projectTerminals;
  const projectTerminalFocusedRef = useRef(projectTerminalFocused);
  projectTerminalFocusedRef.current = projectTerminalFocused;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  const projectWorktree = useWorktreeFocus(projectCwd);
  // The open project's own theme colours, else the app's (`projectTheme.ts`).
  useProjectTheme(projectCwd);
  /** Tab or session id -> the workspace it was opened or moved in. A tab
   * belongs to the workspace it was opened in, whatever worktree it runs in:
   * opening a session, or moving one from its composer, never switches the
   * workspace. Unpinned tabs (restored ones) group by their own worktree. */
  // Only the default workspace's tabs were saved, so every restored tab
  // belongs to it, including one its composer moved to a worktree.
  const [restoredPins] = useState(
    () =>
      new Map(
        tabs.flatMap((tab) => {
          const project = workspaceTabCwd(tab, sessions);
          return project
            ? [[tab.id, project] as const]
            : [];
        }),
      ),
  );
  const workspacePins = useRef(restoredPins);
  const tabWorkspace = useCallback(
    (tab: WorkspaceTab, list: readonly Session[]) => {
      const pinnedTab = workspacePins.current.get(tab.id);
      if (pinnedTab) return pinnedTab;
      for (const id of leafIds(tab.layout)) {
        const pinned = workspacePins.current.get(id);
        if (pinned) return pinned;
      }
      return workspaceTabWorktree(tab, list);
    },
    [],
  );
  const tabWorktreeOf = useCallback(
    (tab: WorkspaceTab) => tabWorkspace(tab, sessionsRef.current),
    [tabWorkspace],
  );
  /** Saved tabs: the app reopens on each project's default workspace, so
   * tabs from other worktrees close with it instead of piling up. */
  const keepWorkspaceTab = useCallback(
    (tab: WorkspaceTab) => {
      const project = workspaceTabCwd(tab, sessionsRef.current);
      if (!project) return true;
      const workspace = tabWorkspace(tab, sessionsRef.current);
      return !workspace || sameProjectPath(workspace, project);
    },
    [tabWorkspace],
  );

  const workspaceNavigation = useWorkspaceNavigation({
    project: projectCwd,
    activeTabId,
    tabs,
    sessions,
    pins: workspacePins.current,
    tabWorkspace,
    moveSession: (id, tree, isCurrent) =>
      onWorktreeChange(id, tree, false, isCurrent),
    activateTab: (id) => {
      if (tabsRef.current.some((tab) => tab.id === id)) {
        activateTab(id, undefined, "workspace");
      } else {
        // A newly created tab has not rendered into tabsRef yet.
        setActiveTabIdState(id);
        setComposerFocused(true);
      }
    },
    createTab: (project, focus) => createWorkspaceTab(project, focus),
  });
  // Every ordinary tab activation supersedes an unfinished workspace request,
  // including opening a session in the same tab or selecting a project.
  const setActiveTabId = useCallback(
    (id: string) => {
      workspaceNavigation.cancel();
      setActiveTabIdState(id);
    },
    [workspaceNavigation.cancel],
  );

  const projectCwdRef = useRef(projectCwd);
  projectCwdRef.current = projectCwd;
  const searchViewOpenRef = useRef(searchViewOpen);
  searchViewOpenRef.current = searchViewOpen;
  const inboxViewOpenRef = useRef(inboxViewOpen);
  inboxViewOpenRef.current = inboxViewOpen;
  const foregroundSurfaceRef = useRef<{
    workspaceVisible: boolean;
    inboxSessionId?: string;
  }>({ workspaceVisible: true });
  foregroundSurfaceRef.current = {
    workspaceVisible:
      !searchViewOpen &&
      !inboxViewOpen &&
      !notesViewOpen &&
      !automationsViewOpen &&
      !settingsOpen,
    inboxSessionId: inboxViewOpen ? inboxAskPortal?.sessionId : undefined,
  };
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
  const spaceViewOpenRef = useRef(spaceSelection !== null);
  spaceViewOpenRef.current = spaceSelection !== null;
  const spaceSelectionRef = useRef(spaceSelection);
  spaceSelectionRef.current = spaceSelection;
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;
  const sessionNavigationIdsRef = useRef<readonly string[]>([]);
  const filePickerOpenRef = useRef(filePickerOpen);
  filePickerOpenRef.current = filePickerOpen;
  const whatsNewVersionRef = useRef(whatsNewVersion);
  whatsNewVersionRef.current = whatsNewVersion;
  useEffect(() => {
    const liveSessionIds = new Set(sessions.map((session) => session.id));
    for (const [key, request] of btwRequestsRef.current) {
      if (liveSessionIds.has(request.sessionId)) continue;
      request.controller.abort();
      btwRequestsRef.current.delete(key);
    }
  }, [sessions]);

  useEffect(
    () => () => {
      for (const request of btwRequestsRef.current.values()) {
        request.controller.abort();
      }
      btwRequestsRef.current.clear();
      void stopHarnessTextPrompts();
    },
    [],
  );

  useEffect(() => {
    if (!notesEnabled) setNotesViewOpen(false);
  }, [notesEnabled]);

  useEffect(
    () =>
      preloadNavigationWhenIdle([
        InboxView.preload,
        AutomationsView.preload,
        ...(notesEnabled ? [NotesView.preload, loadNotes] : []),
      ]),
    [notesEnabled],
  );

  const projectReturnRef = useRef<ProjectReturnMemory>(
    resumed?.projectReturnMemory ?? new Map(),
  );
  const readProjectReturnMemory = useCallback(() => {
    projectReturnRef.current = reconcileProjectReturn({
      memory: projectReturnRef.current,
      tabs: tabsRef.current,
      sessions: sessionsRef.current,
      activeTabId: activeTabIdRef.current,
    });
    return projectReturnRef.current;
  }, []);
  useEffect(() => {
    readProjectReturnMemory();
  }, [activeTabId, tabs, sessions, readProjectReturnMemory]);

  const tabVisitRef = useRef(emptyTabVisitHistory(activeTabId));
  const tabVisitFromHistoryRef = useRef(false);
  const [tabVisitNav, setTabVisitNav] = useState({
    canBack: false,
    canForward: false,
  });
  const turnGen = useRef(new Map<string, number>());
  /** The idle watch's resumes of dead agents, and the resume itself (set after onSubmit). */
  const agentResumes = useRef<ResumeLog>(new Map());
  const deadAgentResume = useRef<(sessionId: string, reason: string) => void>(() => undefined);
  /**
   * When a session's agent is given the project's memory (`sessionMemory.ts`):
   * when it starts in this run of Watchman, after a switch to another agent
   * and after a compaction (`memoryPriming.ts`).
   */
  const memoryPrimed = useRef(new MemoryPriming());
  /**
   * When a session's agent is told about Watchman's terminal and browser
   * (`agentTools.ts` watchmanToolsInstructions): on the same schedule as the
   * memory above, since a switch or a compaction loses it the same way.
   */
  const toolsPrimed = useRef(new MemoryPriming());
  /**
   * The memory handoff a session opened from another one's turn waits for
   * (`onHandoff`): the source agent's write, by the new session's id. Its first
   * turn awaits it before reading the handoff from memory (`submitSession`),
   * so it never reads the project's older one while the new one is being
   * written (the owner, 2026-10-24: "ONE system").
   */
  const handoffWrites = useRef(new Map<string, Promise<MemoryHandoffWrite>>());
  /** The admin request the owner is being asked about (`terminal.run_admin`). */
  const [adminAsk, setAdminAsk] = useState<{
    request: AdminRequest;
    answer: (allowed: boolean) => void;
  } | null>(null);
  const adminAskPending = useRef(false);
  /** The new project the owner is asked about (`project.create`, `NewProjectDialog.tsx`). */
  const [newProjectAsk, setNewProjectAsk] = useState<NewProjectAsk | null>(null);
  const newProjectAskPending = useRef(false);
  /** A folder the owner picked that can never be a project, and why. */
  const [refusedFolder, setRefusedFolder] = useState<{ folder: string; place: string } | null>(null);
  const onRefusedFolder = useCallback(
    (folder: string, place: string) => setRefusedFolder({ folder, place }),
    [],
  );
  const editedResends = useRef(createEditedResendCoordinator()).current;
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
  const [transcriptPool] = useState(() => new TranscriptPool());
  // Tokens arrive many times per frame; apply them once so React/markdown aren't
  // recomputed for every delta.
  const harnessQueued = useRef(new Map<string, HarnessEvent[]>());
  const harnessFlush = useRef<ScheduledFlush | null>(null);
  const skipForgetSessionIds = useRef(new Set<string>());
  const importedSessionsApplied = useRef(false);
  const projectLocationSyncs = useRef(
    new Map<string, ReturnType<typeof synchronizeProjectLocation>>(),
  );
  const submitAfterProjectSyncRef = useRef<Submit>(() => false);

  useEffect(() => {
    for (const project of recents) {
      void rememberProjectLocation(project.path).catch(() => undefined);
    }
  }, [recents]);

  useEffect(() => {
    if (importedSessionsApplied.current) return;
    const imported = windowTransfer?.sessions ?? resumed?.sessions;
    if (!imported?.length) return;
    importedSessionsApplied.current = true;
    for (const session of imported) {
      observedSessions.current.set(session.id, session);
      lastPersisted.current.set(session.id, persistFingerprint(session));
      const userId = lastUserBlockId(session);
      if (userId) lastPersistedUserBlock.current.set(session.id, userId);
      if (session.providerSessionId) {
        lastBoundProvider.current.set(session.id, session.providerSessionId);
      }
    }
  }, [windowTransfer, resumed]);

  // THE AGENTS' EVENTS COMING IN (`hooks/useHarnessPipeline.ts`): batching,
  // approvals and the proxy reviewer, stopping a session before removal, the
  // harness bridge with the window's reap, and the harness catalogs.
  const { flushHarnessEvents, stopSessionForRemoval, enqueueHarnessEvent } =
    useHarnessPipeline({
      sessionsRef,
      setSessions,
      harnessQueued,
      harnessFlush,
      turnGen,
      memoryPrimed,
      toolsPrimed,
      // A getter: `activeSessionIdRef` is declared further down.
      getActiveSessionId: () => activeSessionIdRef.current,
      tabsRef,
      activeTabIdRef,
      foregroundSurfaceRef,
      projectCwdRef,
      projectTerminalsRef,
      lastDockSideRef,
      readProjectReturnMemory,
      resumed,
    });

  const activeTab = resolveActiveTab(tabs, sessions, activeTabId, projectCwd);
  const active =
    sessions.find((session) => session.id === activeTab?.focusedId) ??
    sessions.find(
      (session) => activeTab && leafIds(activeTab.layout).includes(session.id),
    );
  const activeTabSessionIds = activeTab ? leafIds(activeTab.layout) : [];
  // The session the owner last worked in, in any tab of this window. An element picked or a page snapped in a Browser tab of
  // its own goes there instead of opening a new session (the owner, 2026-11-22). Read by `openSessionForAddToChat` below.
  const lastWorkedSessionIdRef = useRef<string | undefined>(undefined);
  if (active?.id) lastWorkedSessionIdRef.current = active.id;
  // The memory of the sessions on screen, every few seconds while they are (`agentMemory.ts`).
  useAgentMemoryWatch("panes", activeTabSessionIds);
  const activeLinkedWorkItemPanel = activeTab
    ? (linkedWorkItemPanels.get(activeTab.focusedId) ??
      [...linkedWorkItemPanels.values()]
        .reverse()
        .find((panel) => activeTabSessionIds.includes(panel.sessionId)) ??
      null)
    : null;

  // Panels are tab-local UI. Keep mounted panels alive while their tab is in
  // the workspace so switching away preserves the fetched issue and its UI
  // state, then discard them when their session leaves every open tab.
  useEffect(() => {
    const openSessionIds = new Set(tabs.flatMap((tab) => leafIds(tab.layout)));
    setLinkedWorkItemPanels((current) => {
      if ([...current.keys()].every((id) => openSessionIds.has(id))) {
        return current;
      }
      return new Map([...current].filter(([id]) => openSessionIds.has(id)));
    });
  }, [tabs]);

  const sessionDefaults = active ?? sessions[0];
  // A Browser-only workspace has to mount its new composer before it can
  // receive the screenshot attachment.
  const pendingBrowserAttachments = useRef<Array<{ sessionId: string; paths: string[] }>>([]);
  useEffect(() => {
    const pending = pendingBrowserAttachments.current.splice(0);
    for (const { sessionId, paths } of pending) {
      requestAddToChat("", "plain", paths, { sessionId });
    }
  }, [sessions]);

  // An element picked in Watchman Browser goes to this window's chat, the way
  // "Add to chat" does (Open Browser… opens a tab: `openBrowserTab`).
  // Scoped to this window: a global `listen` hears events sent to every
  // window (see main.tsx).
  useEffect(() => {
    let disposed = false;
    const stops: Array<() => void> = [];
    const webview = getCurrentWebviewWindow();
    const keep = (pending: Promise<() => void>) =>
      void pending.then((unlisten) => {
        if (disposed) unlisten();
        else stops.push(unlisten);
      });
    keep(
      webview.listen<DesignCapture>(DESIGN_CAPTURE_EVENT, (event) => {
        // The pick's text, and a picture of the element beside it when one was taken.
        const { text, imagePaths } = designCaptureForChat(event.payload);
        requestAddToChat(text, "plain", imagePaths);
      }),
    );
    keep(webview.listen("new_agent_terminal", () => setTerminalAgentDialogOpen(true)));
    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, []);

  useEffect(() => {
    const openSessionForAddToChat = (event: Event) => {
      const detail = (event as CustomEvent<AddToChatRequest>).detail;
      if (!detail || detail.sessionId || (!detail.text && !detail.imagePaths?.length)) return;

      // Match the originating Browser tab even if capture finished after a
      // tab switch. The Chat page owns its own Browser tabs.
      const sourceTab = detail.browserTabId
        ? tabsRef.current.find((tab) => tab.editorPanes.some((pane) =>
            pane.files.some((file) => file.id === detail.browserTabId && file.browser)))
        : undefined;
      if (detail.browserTabId && !sourceTab) return;
      const paths = detail.imagePaths ?? [];
      // The existing focused session in the source workspace takes the image.
      if (sourceTab) {
        const ids = leafIds(sourceTab.layout);
        const recipient = sessionsRef.current.find((session) => session.id === sourceTab.focusedId)
          ?? sessionsRef.current.find((session) => ids.includes(session.id));
        if (recipient) {
          requestAddToChat(detail.text, detail.mode, paths, { sessionId: recipient.id });
          return;
        }
      }
      // No session in the tab it came from (a Browser tab of its own, or an element pick, which names no tab, made while
      // such a tab is on screen): the session already open that the owner last worked in takes it, never a new session
      // (the owner, 2026-11-22). Every tab stays mounted (hidden), so that session's pane hears it. A tab that shows a
      // session is left alone: its pane takes the request itself (`SessionPane.tsx` addToChatTarget).
      const openSession = openSessionForBrowserItem({
        targetTab: sourceTab ?? tabsRef.current.find((tab) => tab.id === activeTabIdRef.current),
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        lastWorkedSessionId: lastWorkedSessionIdRef.current,
      });
      if (openSession) {
        requestAddToChat(detail.text, detail.mode, paths, { sessionId: openSession });
        return;
      }

      const result = applyAddToChatRequest({
        sessions: sessionsRef.current,
        tabs: tabsRef.current,
        activeTabId: sourceTab?.id ?? activeTabIdRef.current,
        projectCwd: projectCwdRef.current,
        fallbackCwd: sessionDefaults?.cwd,
        defaultRuntimeMode: sessionDefaults?.runtimeMode,
        // Element picks retain their text fallback. A screenshot is queued
        // as a file until the newly opened workspace composer mounts.
        text: sourceTab ? detail.text : textWithImagePaths(detail.text, paths),
        hasAttachment: !!sourceTab && paths.length > 0,
        mode: detail.mode,
      });
      if (!result) return;

      // Deliver after the new session pane has mounted its add-to-chat listener.
      if (sourceTab && paths.length > 0) {
        pendingBrowserAttachments.current.push({ sessionId: result.sessionId, paths });
      }
      sessionsRef.current = result.sessions;
      tabsRef.current = result.tabs;
      setSessions(result.sessions);
      setTabs(result.tabs);
      // Keep the current UI if the owner switched away while capturing.
      if (!sourceTab || sourceTab.id === activeTabIdRef.current) {
        setActiveTabId(result.activeTabId);
        setProjectTerminalFocused(false);
        setComposerFocused(true);
      }
    };

    window.addEventListener(ADD_TO_CHAT_EVENT, openSessionForAddToChat);
    return () =>
      window.removeEventListener(ADD_TO_CHAT_EVENT, openSessionForAddToChat);
  }, [sessionDefaults?.cwd, sessionDefaults?.runtimeMode]);

  const activeSkillContext = active
    ? nativeSkillContextForSession(active)
    : null;
  const activeSkillCwd = activeSkillContext?.cwd;

  useEffect(() => {
    if (!activeSkillContext || !activeSkillCwd) return;
    warmNativeSkills(activeSkillContext);
  }, [activeSkillCwd, active?.id, active?.harness]);

  const activeFile = activeTab ? focusedFileTab(activeTab) : undefined;
  const sidebarCwd =
    activeFile?.projectCwd ?? activeFile?.cwd ?? active?.cwd ?? projectCwd;
  const sidebarCwdRef = useRef(sidebarCwd);
  sidebarCwdRef.current = sidebarCwd;
  const [sidebarTabSelection, setSidebarTabSelection] = useState<{
    project: string;
    tab: SidebarTabId;
  }>(() => ({
    project: pathKey(sidebarCwd),
    tab: loadProjectSidebarTab(sidebarCwd),
  }));
  const sidebarTab =
    sidebarTabSelection.project === pathKey(sidebarCwd)
      ? sidebarTabSelection.tab
      : loadProjectSidebarTab(sidebarCwd);
  const setSidebarTab = useCallback((tab: SidebarTabId, project?: string) => {
    const cwd = project ?? sidebarCwdRef.current;
    saveProjectSidebarTab(cwd, tab);
    setSidebarTabSelection({
      project: pathKey(cwd),
      tab: tab === "inbox" ? "sessions" : tab,
    });
  }, []);
  const sidebarCwdKey =
    sidebarCwd && sidebarCwd !== "~" ? normalizeProjectPath(sidebarCwd) : null;
  const historyFailed =
    sidebarCwdKey != null && historyErrorCwd === sidebarCwdKey;
  // True from the very first frame that shows a project we have never listed,
  // so the sidebar can stay blank instead of flashing "No sessions yet".
  const historyPending =
    sidebarCwdKey != null &&
    !loadedProjects.has(sidebarCwdKey) &&
    !historyFailed;
  const gitCwd =
    activeFile?.cwd ?? (active ? sessionWorkCwd(active) : sidebarCwd);
  const gitCwdBranches = useProjectBranches(
    gitCwd,
    Boolean(gitCwd) && gitCwd !== "~",
  );
  const explorerRootLabel =
    active?.worktreeCwd && sameProjectPath(gitCwd, sessionWorkCwd(active))
      ? active.branch || gitCwdBranches?.current || undefined
      : undefined;
  const gitCwdRef = useRef(gitCwd);
  gitCwdRef.current = gitCwd;
  const projectBranches = useProjectBranches(
    sidebarCwd,
    Boolean(sidebarCwd) && sidebarCwd !== "~",
  );

  const nextBusySessionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const session of sessions) {
      if (session.busy) {
        ids.add(session.id);
        if (session.orchestrationLeadId) ids.add(session.orchestrationLeadId);
      }
    }
    return ids;
  }, [sessions]);
  const busySessionIdsRef = useRef(nextBusySessionIds);
  if (!setsEqual(busySessionIdsRef.current, nextBusySessionIds)) {
    busySessionIdsRef.current = nextBusySessionIds;
  }
  const busySessionIds = busySessionIdsRef.current;

  /** Probe the active session's harness for its live model catalog whenever
   * the active harness changes. Catalogs load lazily (probing spawns a CLI
   * process) and the boot refresh runs before restored sessions land, so a
   * fresh session would otherwise show only the built-in fallback model
   * until the picker happened to be opened. Idempotent: refreshHarnessCatalogs
   * dedupes via hasLiveCatalog and its inflight map. */
  const activeHarness = active?.harness;
  useEffect(() => {
    if (!activeHarness || !isLiveHarness(activeHarness)) return;
    void refreshHarnessCatalogs([activeHarness]);
  }, [activeHarness]);

  // The CLI's own usage, and for an Incord Code session its agent's CLI's.
  const usageProviders = useMemo(
    () => usageProvidersFor(active?.harness, active?.model),
    [active?.harness, active?.model],
  );
  const usageSession = useMemo(() => {
    if (!active) return undefined;
    return {
      id: active.id,
      harness: active.harness,
      model: active.model,
      authRequired: latestTurnNeedsHarnessLogin(active.blocks),
      providerAccountId:
        active.providerAccountId ??
        (active.blocks.some((block) => block.role === "user")
          ? DEFAULT_PROVIDER_ACCOUNT_ID
          : undefined),
    };
  }, [active?.id, active?.harness, active?.model, active?.blocks, active?.providerAccountId]);
  const activeProviderSignInRequest = useMemo(() => {
    if (
      !active ||
      !supportsHarnessLogin(active.harness) ||
      !latestTurnNeedsHarnessLogin(active.blocks)
    ) {
      return null;
    }
    return {
      key: providerSignInRequestKey(active),
      sessionId: active.id,
      harness: active.harness,
    };
  }, [active]);
  useEffect(() => {
    if (!activeProviderSignInRequest) return;
    if (seenProviderSignInRequests.has(activeProviderSignInRequest.key)) {
      return;
    }
    seenProviderSignInRequests.add(activeProviderSignInRequest.key);
    setProviderSignInRequest(activeProviderSignInRequest);
  }, [activeProviderSignInRequest, seenProviderSignInRequests]);
  useEffect(() => {
    if (
      providerSignInRequest &&
      active?.id !== providerSignInRequest.sessionId
    ) {
      setProviderSignInRequest(null);
    }
  }, [active?.id, providerSignInRequest]);
  const runningTerminals = useMemo(() => {
    const files: FilePaneTab[] = [];
    const dock = findProjectTerminal(projectTerminals, projectCwd);
    if (dock) files.push(...dock.pane.files);
    for (const tab of tabs) {
      for (const pane of tab.terminalPanes ?? []) {
        files.push(...pane.files);
      }
    }
    return listRunningTerminals(files);
  }, [projectCwd, projectTerminals, tabs]);
  const runningTerminalOpen = useMemo(() => {
    const ids = new Set(runningTerminals.map((terminal) => terminal.id));
    if (
      currentProjectDock?.open &&
      currentProjectDock.pane.files.some((file) => ids.has(file.id))
    ) {
      return true;
    }
    const focused = activeTab ? focusedFileTab(activeTab) : undefined;
    return !!focused && ids.has(focused.id);
  }, [activeTab, currentProjectDock, runningTerminals]);

  const nextApprovalSessionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const session of sessions) {
      if (sessionNeedsInput(session)) {
        ids.add(session.id);
        if (session.orchestrationLeadId) ids.add(session.orchestrationLeadId);
      }
    }
    return ids;
  }, [sessions]);
  const approvalSessionIdsRef = useRef(nextApprovalSessionIds);
  if (!setsEqual(approvalSessionIdsRef.current, nextApprovalSessionIds)) {
    approvalSessionIdsRef.current = nextApprovalSessionIds;
  }
  const approvalSessionIds = approvalSessionIdsRef.current;

  const activeSessionId = inboxViewOpen
    ? inboxAskPortal?.sessionId
    : active?.id;
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;

  useInputNotifications(sessions, activeSessionId);

  // Cache the OS decision so a turn ending later can skip a denied banner.
  useEffect(() => {
    if (loadNotificationsEnabled()) void probeNotificationPermission();
  }, []);
  const unseenFinishedIds = useUnseenFinishedSessions(
    sessions,
    busySessionIds,
    activeSessionId,
  );

  const liveAgents = useMemo(
    () =>
      liveAgentsEnabled
        ? liveAgentsFromSessions(sessions, unseenFinishedIds)
        : [],
    [liveAgentsEnabled, sessions, unseenFinishedIds],
  );
  const worktreeAgents = useMemo(
    () => worktreeAgentsFromSessions(sessions),
    [sessions],
  );

  // Every session's permission request is answered on its card, never in the
  // transcript (`SessionPane.tsx` passes the transcript no approval handler),
  // and every question an agent asks with its tool has a card with its options,
  // unless the owner turned those popups off (Settings › Agents).
  const questionPopups = useSyncExternalStore(subscribeAgentSettings, loadQuestionPopups);
  const approvalToasts = useMemo(
    () => approvalNotices(sessions, { questionPopups }),
    [sessions, questionPopups],
  );

  useEffect(() => {
    syncDockBadge(sessions);
  }, [sessions]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onFocusChanged(({ payload: focused }) => {
        setWindowFocused(focused);
        if (focused) {
          flushHarnessEvents();
          syncDockBadge(sessionsRef.current);
          if (
            document.activeElement === document.body &&
            !projectTerminalFocusedRef.current &&
            !searchViewOpenRef.current &&
            !inboxViewOpenRef.current &&
            !notesViewOpenRef.current &&
            !automationsViewOpenRef.current &&
            !memoryViewOpenRef.current &&
            !networkViewOpenRef.current &&
            !chatViewOpenRef.current &&
            !designViewOpenRef.current &&
            !spaceViewOpenRef.current &&
            !settingsOpenRef.current
          ) {
            setComposerFocused(true);
            setComposerFocusToken((token) => token + 1);
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      unlisten?.();
    };
  }, [flushHarnessEvents]);

  useEffect(() => {
    const onVisible = () => {
      // Flush on hiding too: WebKit can suspend a pending animation frame,
      // leaving the last output stranded until another event or activation.
      flushHarnessEvents();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [flushHarnessEvents]);

  useLayoutEffect(() => {
    // A newly selected chat catches up before paint, even if its output was
    // waiting on the background cadence. Draft/composer input stays immediate.
    flushHarnessEvents();
  }, [
    activeTabId,
    inboxViewOpen,
    inboxAskPortal?.sessionId,
    searchViewOpen,
    notesViewOpen,
    automationsViewOpen,
    settingsOpen,
    flushHarnessEvents,
  ]);

  useEffect(() => {
    let unlistenClose: (() => void) | undefined;
    const releaseQuit = setQuitWorkspace(
      () => sessionsRef.current,
      () => tabsRef.current,
      () => activeTabIdRef.current,
      () => projectCwdRef.current,
      () => projectTerminalsRef.current,
      readProjectReturnMemory,
      flushHarnessEvents,
      () => lastDockSideRef.current,
      keepWorkspaceTab,
    );
    void getCurrentWindow()
      .onCloseRequested((event) => {
        // Listening here makes close our job. Letting the default path run
        // calls JS `window.destroy`, which Tauri denies without a permission.
        event.preventDefault();
        const toTray = loadCloseToTray();
        if (hasInFlightSessions(sessionsRef.current)) {
          flushHarnessEvents();
          if (!toTray && !IS_MAC) {
            void closeBusyWindow();
            return;
          }
          // Not `persistQuitState`: that marks the live turns interrupted.
          void persistLiveTranscripts(sessionsRef.current);
          void hideCurrentWindow();
          return;
        }
        void persistQuitState(
          sessionsRef.current,
          tabsRef.current,
          activeTabIdRef.current,
          projectCwdRef.current,
          readProjectReturnMemory(),
          "unload",
          projectTerminalsRef.current,
          lastDockSideRef.current ?? undefined,
          keepWorkspaceTab,
        ).finally(() => {
          void (toTray ? hideCurrentWindow() : closeCurrentWindow());
        });
      })
      .then((fn) => {
        unlistenClose = fn;
      });
    return () => {
      releaseQuit();
      unlistenClose?.();
    };
  }, [flushHarnessEvents, keepWorkspaceTab, readProjectReturnMemory]);

  const refreshHistory = useCallback(async (cwd: string) => {
    if (!cwd || cwd === "~") return;
    // `history` holds every visited project's rows and the sidebar filters it
    // by cwd, so a project loaded once paints from cache on the way back and
    // revalidates quietly underneath the cards already on screen. Whether the
    // first load is still pending is derived from `loadedProjects`, not
    // tracked here — a status set from this effect lands a render too late to
    // suppress the empty state.
    const key = normalizeProjectPath(cwd);
    setHistoryErrorCwd((prev) => (prev === key ? null : prev));
    try {
      const rows = await listSessionsByProject(cwd);
      if (cwd !== sidebarCwdRef.current) return;
      setHistory((current) => replaceProjectHistory(current, cwd, rows));
      setLoadedProjects((prev) =>
        prev.has(key) ? prev : new Set(prev).add(key),
      );
    } catch {
      if (cwd !== sidebarCwdRef.current) return;
      // A failed revalidate keeps the cached cards rather than replacing a
      // good list with an error.
      if (!loadedProjectsRef.current.has(key)) setHistoryErrorCwd(key);
    }
  }, []);

  useEffect(() => {
    void refreshHistory(sidebarCwd);
  }, [sidebarCwd, refreshHistory]);

  // A running turn's newest blocks, merged into the session the phone has open
  // and marked saved so they are never sent back (`mobile/sessionStream.ts`):
  // from each live event, and from the tails read after a resync.
  const applyStreamedTurn = useCallback(({ sessionId, blocks, cacheUsedAt }: StreamedTurn) => {
    const current = sessionsRef.current.find((s) => s.id === sessionId);
    if (!current) return;
    const merged = mergeStreamed(current, blocks);
    // The desktop's last request time, so the cache circle reads the same here.
    const next =
      cacheUsedAt !== undefined && cacheUsedAt > (merged.cacheUsedAt ?? -Infinity) ? { ...merged, cacheUsedAt } : merged;
    if (next === current) return;
    if (lastPersisted.current.get(sessionId) === persistFingerprint(current)) {
      lastPersisted.current.set(sessionId, persistFingerprint(next));
    }
    const updated = sessionsRef.current.map((s) => (s.id === sessionId ? next : s));
    sessionsRef.current = updated;
    setSessions(updated);
  }, []);

  // A browser on the bridge (the phone app) follows the desktop's sessions as
  // they change there: the list on screen, the desktop's projects, and the
  // sessions open here (`mobile/desktopSessions.ts`). The desktop window keeps
  // its own state and needs none of this.
  useEffect(() => {
    if (!isWebClient()) return;
    const refreshOpen = async (sessionId: string) => {
      // A closed session reopens from the desktop's copy, not a stale one.
      loadedSessionCache.current.delete(sessionId);
      const guarded = () =>
        removingSessionIds.current.has(sessionId) ||
        switchingWorktrees.current.has(sessionId);
      const before = sessionsRef.current.find((s) => s.id === sessionId);
      if (
        !before ||
        !shouldPersistSession(before) ||
        guarded() ||
        !mayTakeDesktopCopy(
          before,
          lastPersisted.current.get(sessionId),
          pendingPersist.current.has(sessionId),
        )
      )
        return;
      const stored = await readSession(sessionId).catch(() => null);
      const copy = desktopCopyToShow({
        before,
        current: sessionsRef.current.find((s) => s.id === sessionId),
        stored,
        savedFingerprint: lastPersisted.current.get(sessionId),
        saving: pendingPersist.current.has(sessionId),
      });
      if (!copy || guarded()) return;
      // The copy is the newest part again; keep the older pages loaded here.
      const next = keepLoadedOlder(before, copy);
      if (
        !next.worktreeRemoved &&
        next.providerSessionId &&
        next.providerSessionId !== before.providerSessionId &&
        isLiveHarness(next.harness)
      ) {
        bindHarnessSession(
          next.harness,
          next.id,
          next.providerSessionId,
          sessionWorkCwd(next),
          next.providerAccountId,
          next.blocks,
        );
      }
      // Already saved, as the desktop's own copy: the phone must not save it back.
      lastPersisted.current.set(sessionId, persistFingerprint(next));
      const updated = sessionsRef.current.map((s) =>
        s.id === sessionId ? next : s,
      );
      sessionsRef.current = updated;
      setSessions(updated);
    };
    return watchDesktopSessions({
      refreshList: async (cwd) => {
        const shown = sidebarCwdRef.current;
        if (cwd && !sameProjectPath(cwd, shown)) return;
        await refreshHistory(shown);
      },
      refreshProjects: async (cwd) => {
        if (cwd && desktopFoldersRef.current.some((known) => sameProjectPath(known, cwd))) return;
        await loadDesktopFolders();
      },
      refreshOpen: async (sessionId) => {
        if (sessionId) return refreshOpen(sessionId);
        loadedSessionCache.current.clear();
        await Promise.all(sessionsRef.current.map((s) => refreshOpen(s.id)));
      },
      refreshStreams: async () => {
        const tails = await invoke<unknown>("session_stream_tails");
        for (const raw of Array.isArray(tails) ? tails : []) {
          const turn = readStreamed(raw);
          if (turn) applyStreamedTurn(turn);
        }
      },
    });
  }, [refreshHistory, loadDesktopFolders, applyStreamedTurn]);

  // The window reports its running turns; the phone draws them as running
  // (`mobile/liveSessions.ts`). Only the panes get the shown copy: the state the
  // phone saves and refreshes from stays as the desktop stored it.
  usePublishLiveSessions(sessions, !isWebClient());
  const desktopLive = useDesktopLiveSessions(isWebClient());
  // And the running turn itself, live (`mobile/sessionStream.ts`): the window
  // streams its newest blocks, the phone merges them into the session it has
  // open, marked saved so they are never sent back.
  useStreamTurns(sessions, !isWebClient());
  useReceiveStream(isWebClient(), applyStreamedTurn);
  const paneSessions = useMemo(
    () => withDesktopLive(sessions, desktopLive),
    [sessions, desktopLive],
  );

  // The phone's "Show older" (`OlderBlocks.tsx`): the older page goes in front
  // of the session it was asked for, unless the session moved on meanwhile.
  // Already the desktop's, so it is marked saved: nothing to send back.
  useEffect(() => {
    const onLoaded = (event: Event) => {
      const { sessionId, before, page } = (event as CustomEvent<OlderBlocksLoaded>).detail;
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      if (!current || current.olderBlocks !== before) return;
      const next = withOlderBlocks(current, page);
      if (lastPersisted.current.get(sessionId) === persistFingerprint(current)) {
        lastPersisted.current.set(sessionId, persistFingerprint(next));
      }
      const updated = sessionsRef.current.map((s) => (s.id === sessionId ? next : s));
      sessionsRef.current = updated;
      setSessions(updated);
    };
    window.addEventListener(OLDER_BLOCKS_LOADED, onLoaded);
    return () => window.removeEventListener(OLDER_BLOCKS_LOADED, onLoaded);
  }, []);

  useEffect(() => {
    if (!inboxViewOpen) return;
    let cancelled = false;
    void listLinkedSessions()
      .then((rows) => {
        if (!cancelled) setStoredLinkedSessions(rows);
      })
      .catch(() => {
        // Already-loaded and live sessions still provide a useful fallback.
      });
    return () => {
      cancelled = true;
    };
  }, [inboxViewOpen]);

  useEffect(() => {
    prefetchProjectFiles(gitCwd);
  }, [gitCwd]);

  // SAVING SESSIONS AND THE WORKSPACE (`hooks/useSessionPersistence.ts`): one
  // session now, changed sessions once settled, the running turns' snapshot,
  // and the workspace snapshot the next start restores.
  const { persistSession } = useSessionPersistence({
    sessions,
    tabs,
    tabsRef,
    activeTabId,
    projectCwd,
    projectTerminals,
    lastDockSide,
    windowTransfer,
    projectWorktree,
    workspaceNavigation,
    keepWorkspaceTab,
    projectReturnRef,
    sidebarCwdRef,
    setHistory,
    removingSessionIds,
    switchingWorktrees,
    observedSessions,
    pendingPersist,
    lastPersisted,
    lastBoundProvider,
    lastPersistedUserBlock,
    sawInFlight,
    inFlightSyncKey,
    workspaceSyncKey,
  });

  useEffect(() => {
    if (lastProjectPath()) return;
    void invoke<string>("default_cwd")
      .then((cwd) => {
        if (!looksLikeProject(cwd)) return;
        setProjectCwd(cwd);
        setRecents((prev) => (prev.length > 0 ? prev : rememberProject(cwd)));
        setSessions((prev) =>
          prev.map((s) => (s.cwd === "~" ? { ...s, cwd } : s)),
        );
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setTabs((prev) => {
      let changed = false;
      const next = prev.map((tab) => {
        const isolated = isolateTerminalPanes(tab);
        if (isolated !== tab) changed = true;
        return isolated;
      });
      return changed ? next : prev;
    });
  }, [tabs]);

  // Tabs are views. Hidden idle sessions drop their child. A visible session
  // keeps its child for a few minutes after a turn so follow-ups stay instant,
  // then parks it and resumes on the next prompt.
  useIdleSessionDetach({
    sessions,
    sessionsRef,
    tabs,
    tabsRef,
    orchestrationRuns,
    liveAgentsEnabled,
    unseenFinishedIds,
    openingSessionIds,
    loadedSessionCache,
    skipForgetSessionIds,
    persistSession,
    setSessions,
  });

  const activateTab = useCallback(
    (
      id: string,
      paneId?: string,
      reason: "session" | "workspace" = "session",
    ) => {
      const tab = tabsRef.current.find((entry) => entry.id === id);
      const nextFocusedId =
        tab &&
        paneId &&
        (leafIds(tab.layout).includes(paneId) ||
          tab.editorPanes.some((entry) => entry.id === paneId) ||
          (tab.terminalPanes ?? []).some((entry) => entry.id === paneId))
          ? paneId
          : tab?.focusedId;

      if (reason === "workspace") setActiveTabIdState(id);
      else setActiveTabId(id);
      if (tab && nextFocusedId && nextFocusedId !== tab.focusedId) {
        setTabs((prev) =>
          prev.map((entry) =>
            entry.id === id
              ? { ...entry, focusedId: nextFocusedId, diffFocused: false }
              : entry,
          ),
        );
      }

      if (tab) {
        const focusedTab = nextFocusedId
          ? { ...tab, focusedId: nextFocusedId }
          : tab;
        const cwd = focusedWorkspaceTabCwd(focusedTab, sessionsRef.current);
        if (cwd && looksLikeProject(cwd)) {
          const normalized = normalizeProjectPath(cwd);
          if (!sameProjectPath(normalized, projectCwdRef.current)) {
            setProjectCwd(normalized);
            setRecents(rememberProject(normalized));
          }
        }
      }
      setComposerFocused(
        !!nextFocusedId &&
          sessionsRef.current.some((session) => session.id === nextFocusedId),
      );
    },
    [],
  );

  const commitTabVisit = useCallback((history: TabVisitHistory) => {
    tabVisitRef.current = history;
    const canBack = canTabVisitBack(history);
    const canForward = canTabVisitForward(history);
    setTabVisitNav((prev) =>
      prev.canBack === canBack && prev.canForward === canForward
        ? prev
        : { canBack, canForward },
    );
  }, []);

  useEffect(() => {
    const openIds = new Set(tabs.map((tab) => tab.id));
    let next = pruneTabVisitHistory(tabVisitRef.current, openIds, activeTabId);
    if (tabVisitFromHistoryRef.current) {
      tabVisitFromHistoryRef.current = false;
    } else if (next.current !== activeTabId) {
      next = recordTabVisit(next, activeTabId);
    }
    commitTabVisit(pruneTabVisitHistory(next, openIds, activeTabId));
  }, [activeTabId, commitTabVisit, tabs]);

  /** `cwd` scopes group inheritance: a tab from another project starts alone. */
  const insertBeside = useCallback(
    (
      prev: WorkspaceTab[],
      tab: WorkspaceTab,
      anchorId: string | undefined,
      cwd?: string,
    ) =>
      insertTabBesideActive(prev, tab, anchorId, (id) =>
        id === tab.id ? (cwd ? projectName(cwd) : undefined) : projectOfTab(id),
      ),
    [projectOfTab],
  );

  const insertBesideActive = useCallback(
    (prev: WorkspaceTab[], tab: WorkspaceTab, cwd?: string) =>
      insertBeside(prev, tab, activeTabIdRef.current, cwd),
    [insertBeside],
  );

  const appendTab = useCallback(
    (tab: WorkspaceTab, cwd?: string) => {
      setTabs((prev) => insertBesideActive(prev, tab, cwd));
    },
    [insertBesideActive],
  );

  /**
   * Loads the board link `url` into the board's one tab `tabId` (boardLook.ts): a board with no live page asked to
   * be shown, and its tab reloads instead of a second tab opening. A tab not yet on screen loads its page when shown.
   */
  const reloadBoardTab = (tabId: string, url: string) => {
    void invoke("browser_agent_navigate", { id: tabId, url: tabAddress(url) }).catch((reason: unknown) =>
      appLog("browser.board_reload_failed", `${tabId} ${String(reason)}`),
    );
  };

  /**
   * Opens `url` (empty: a new tab waiting for an address) in a Watchman
   * Browser tab of its own, beside the active tab and in its project, or
   * shows the active tab when it is a browser tab already on that address.
   * Watchman Whiteboard's link shows the board's one tab instead, wherever it is (boardLook.ts findBoardTab).
   * Callers: the Open Browser menu item, palette entry and title-bar button
   * (`openBrowserDialog`), and `browser_open` (`browser.rs`: links clicked in
   * chats and sessions through `openLink.ts`, the agent's `browser.open`),
   * which sends OPEN_BROWSER_TAB_EVENT. `request`, when that opening asks, is
   * told which tab it became (`browserTabs.ts` openInBrowserTab).
   */
  const openBrowserTab = useCallback(
    (url: string, request?: string | null, askerCwd?: string | null) => {
      try {
        // WHERE THE OWNER IS LOOKING. While the Chat page is shown, a link clicked in a chat
        // and the Open Browser icon open a tab in the Chat page's own browser; the workspace
        // tabs are under the Chat page, so a tab opened there could not be seen (the owner,
        // 2026-11-06). An agent's `browser.open` is its session's, and stays in the workspace.
        const site = url ? linkPlace(url) : "(no address)";
        // WHERE THE ASKER BELONGS (the owner, 2026-11-17: the board opened as a standalone page). An opening
        // that names its folder (`browser.openLocal`: the program's own; an agent's `browser.open`: its
        // session's) goes into that folder's project, else into the Chat page's tabs (boardLook.ts
        // boardPlacement). A session with no project ("~") names no place and opens as before.
        const place = boardPlacement(askerCwd, knownProjectPaths());
        // The page the tab is on is shown, so the board never sits hidden under the Chat page (boardLook.ts).
        const showPage = (went: "chat" | "workspace") => {
          const chatOpen = chatViewOpenRef.current;
          const open = chatViewAfterOpening({ place, went, board: Boolean(url) && isBoardLink(url), chatOpen });
          if (open !== chatOpen) {
            setChatViewOpen(open);
            appLog("link.view", `${site} chat=${open}`);
          }
        };
        const toChat =
          place.kind === "chat" ||
          (place.kind === "here" && opensInChat(chatViewOpenRef.current, request ? openingOrigin(request) : null, Boolean(request)));
        // ONE BOARD, ONE TAB (the owner, 2026-11-17; boardLook.ts): Watchman Whiteboard asked for again shows the
        // tab already on the board, wherever it is, and never opens a second. It is reloaded only for a link that
        // differs from its page's (open= from a board with no live page, or a new token). The Chat page's own board
        // tab, when it has one and the opening goes there, is openInChat's to show.
        const chatHasBoard =
          toChat && Boolean(url) && chatBrowserRef.current.tabs.some((tab) => tab.browser?.url && onBoardOrigin(tab.browser.url, url));
        const board = url && !chatHasBoard ? findBoardTab(url, tabsRef.current) : null;
        if (board) {
          setTabs((prev) =>
            prev.map((tab) => (tab.id === board.tabId ? withBoardFileShown(tab, board.paneId, board.fileId) : tab)),
          );
          activateTab(board.tabId, board.paneId, "workspace");
          showPage("workspace");
          const reload = !sameBoardPage(board.url, url);
          if (reload) reloadBoardTab(board.fileId, url);
          appLog("link.placed", `${site} in=project board tab=${board.fileId} reload=${reload}`);
          if (request) noteOpenedBrowserTab(request, board.fileId);
          return;
        }
        if (toChat) {
          const opening = openInChat(chatBrowserRef.current, url, () => newBrowserFile(url, projectCwdRef.current));
          updateChatBrowser(() => opening.state);
          showPage("chat");
          appLog("link.placed", `${site} in=chat ${opening.how} tab=${opening.id}`);
          if (opening.how === "waiting") focusBrowserAddress(opening.id);
          if (opening.reload) reloadBoardTab(opening.id, url);
          if (request) noteOpenedBrowserTab(request, opening.id);
          return;
        }
        const active = tabsRef.current.find((tab) => tab.id === activeTabIdRef.current);
        const shown = active && focusedFileTab(active);
        if (url && shown?.browser?.url === url) {
          showPage("workspace");
          appLog("link.placed", `${site} in=project shown tab=${shown.id}`);
          appLog("browser.tab_shown", `${shown.id} ${linkPlace(url)}`);
          if (request) noteOpenedBrowserTab(request, shown.id);
          return;
        }
        // Asked again for a tab with no address while one is still waiting for it,
        // wherever it is: switch to that tab and its Address box, not a second
        // empty tab.
        const waiting = url ? null : findWaitingBrowserTab(tabsRef.current, activeTabIdRef.current);
        if (waiting) {
          appLog("link.placed", `${site} in=project waiting tab=${waiting.fileId}`);
          appLog("browser.tab_waiting", waiting.fileId);
          if (waiting.tabId !== activeTabIdRef.current) {
            activateTab(waiting.tabId, waiting.paneId, "workspace");
          }
          focusBrowserAddress(waiting.fileId);
          return;
        }
        const cwd = place.kind === "project" ? place.projectCwd : projectCwdRef.current;
        const file = newBrowserFile(url, cwd);
        const created = newEditorWorkspaceTab(file);
        appendTab(created, cwd === "~" ? undefined : cwd);
        activateTab(created.id, created.focusedId, "workspace");
        showPage("workspace");
        appLog("link.placed", `${site} in=project new tab=${file.id}`);
        appLog("browser.tab_new", `${file.id} ${url ? linkPlace(url) : "(no address: waiting for one)"}`);
        if (request) noteOpenedBrowserTab(request, file.id);
      } catch (reason) {
        appLog("browser.tab_failed", `${url ? linkPlace(url) : "(no address)"} ${String(reason)}`);
        throw reason;
      }
    },
    [appendTab, activateTab, updateChatBrowser, setChatViewOpen],
  );
  // The Chat page's browser tabs: shown, closed, and named by their pages.
  const onSelectChatBrowserTab = useCallback(
    (id: string) => updateChatBrowser((state) => selectChatTab(state, id)),
    [updateChatBrowser],
  );
  const onCloseChatBrowserTab = useCallback(
    (id: string) => updateChatBrowser((state) => closeChatTab(state, id)),
    [updateChatBrowser],
  );
  // A chat tab was picked: the chat fills the view again, and the browser pages stay open.
  const onLeaveChatBrowser = useCallback(
    () => updateChatBrowser((state) => (state.active === null ? state : { ...state, active: null })),
    [updateChatBrowser],
  );
  const onChatBrowserTabMeta = useCallback(
    (id: string, patch: TerminalMetaPatch) => updateChatBrowser((state) => patchChatTab(state, id, patch)),
    [updateChatBrowser],
  );
  // The title-bar icon, menu item and palette entry. The log line is written
  // before the tab opens, so a click that reached this handler is always in
  // the log, and one that is not there never got this far.
  const openBrowserDialog = useCallback(() => {
    appLog("browser.icon_clicked");
    openBrowserTab("");
  }, [openBrowserTab]);

  // Listened to ONCE, calling the latest `openBrowserTab`: it used to listen again each time
  // that callback changed, and a listener is added and removed through async calls, so a link
  // clicked in between (the event is sent once) met no listener and opened nothing.
  const openBrowserTabRef = useRef(openBrowserTab);
  openBrowserTabRef.current = openBrowserTab;
  useEffect(() => {
    if (isWebClient()) return;
    const webview = getCurrentWebviewWindow();
    const stops = [
      webview.listen("open_browser", () => openBrowserTabRef.current("")),
      webview.listen<OpenBrowserTab>(OPEN_BROWSER_TAB_EVENT, ({ payload }) => {
        appLog("browser.open_event", payload.url ? linkPlace(payload.url) : "(no address)");
        openBrowserTabRef.current(payload.url, payload.request, payload.cwd);
      }),
    ];
    return () => stops.forEach((stop) => void stop.then((unlisten) => unlisten()));
  }, []);

  // Set once `onUsageLimitAccountChange` is defined further down.
  const usageLimitAccountChangeRef = useRef<
    ((sessionId: string, accountId: string) => Promise<void>) | null
  >(null);
  const onSelectProviderAccount = useCallback(
    (provider: ProviderAccountProvider, accountId: string) => {
      // The latest snapshot, not the render's: a stream may have changed the
      // session since this callback was created.
      const current = sessionsRef.current.find(
        (session) => session.id === active?.id,
      );
      if (!current || current.harness !== provider) return;
      const currentId = current.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
      if (currentId === accountId) return;

      // A limited session continues in place under the selected account.
      if (current.usageLimit && !current.busy) {
        void usageLimitAccountChangeRef.current?.(current.id, accountId);
        return;
      }

      if (current.blocks.length === 0 && !current.busy) {
        chooseSessionAccount(sessionsRef, setSessions, current.id, accountId);
        return;
      }

      // Provider thread ids are account-owned. Keep the current conversation
      // pinned to its account and open a clean one for the selected profile.
      const session = {
        ...newSession(
          current.harness,
          current.cwd,
          current.model,
          current.runtimeMode,
          current.modelSettings,
        ),
        providerAccountId: accountId,
      };
      const tab = newTab(session.id);
      updateSessionState(sessionsRef, setSessions, (sessions) => [
        ...sessions,
        session,
      ]);
      appendTab(tab, current.cwd);
      setActiveTabId(tab.id);
      setComposerFocused(true);
    },
    [active?.id, appendTab],
  );

  const onOpenWhatsNew = useCallback((version: string) => {
    const document = releaseNotesForVersion(version);
    if (!document) {
      void message(
        "Release notes for this version are not available in this build.",
        { title: "Watchman" },
      );
      return;
    }
    setWhatsNewVersion(document.source.version);
  }, []);

  const createWorkspaceTab = useCallback(
    (cwd: string, focus?: WorktreeFocus) => {
      const session = {
        ...newDefaultSession(cwd, sessionDefaults?.runtimeMode),
        ...(focus && !sameProjectPath(focus.path, cwd)
          ? { worktreeCwd: focus.path, branch: focus.branch ?? undefined }
          : {}),
      };
      const tab = newTab(session.id);
      setSessions((prev) => [...prev, session]);
      appendTab(tab, cwd);
      return tab.id;
    },
    [appendTab, sessionDefaults?.runtimeMode],
  );

  const onNew = useCallback(() => {
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setMemoryViewOpen(false);
    setNetworkViewOpen(false);
    setChatViewOpen(false);
    setDesignViewOpen(false);
    setSpaceSelection(null);
    // The project the sidebar shows, not the last active session's or a
    // default's, which may be another project's (`newWorkspaceSession.ts`).
    const cwd = sidebarCwd;
    const session = newWorkspaceSession(cwd, sessionDefaults?.runtimeMode);
    const tab = newTab(session.id);
    setSessions((prev) => [...prev, session]);
    appendTab(tab, cwd);
    setActiveTabId(tab.id);
    setComposerFocused(true);
    return session.id;
  }, [appendTab, sessionDefaults?.runtimeMode, sidebarCwd]);

  /**
   * NEW PROJECT (the owner, 2026-11-12): a session with no project folder,
   * where the agent asks what to build and proposes a name, and on the
   * owner's yes Watchman makes the folder and the chat carries on in it
   * (`newProject.ts`). A blank one that is already open is shown, not a second.
   */
  const startSessionIn = useCallback(
    (cwd: string) => {
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setMemoryViewOpen(false);
      setNetworkViewOpen(false);
      setChatViewOpen(false);
      setDesignViewOpen(false);
      setSpaceSelection(null);
      const blank = sessionsRef.current.find(
        (session) => sameProjectPath(session.cwd, cwd) && isBlankSession(session),
      );
      const open = blank
        ? tabsRef.current.find((tab) => leafIds(tab.layout).includes(blank.id))
        : undefined;
      if (blank && open) {
        activateTab(open.id, blank.id);
        setComposerFocused(true);
        return;
      }
      const session = newDefaultSession(cwd, sessionDefaults?.runtimeMode);
      const tab = newTab(session.id);
      setSessions((prev) => [...prev, session]);
      appendTab(tab);
      setActiveTabId(tab.id);
      setComposerFocused(true);
    },
    [activateTab, appendTab, sessionDefaults?.runtimeMode],
  );
  /** A session with no project folder. */
  const onNewProject = useCallback(() => startSessionIn("~"), [startSessionIn]);

  // WORK BROUGHT INTO A CHAT (`hooks/useInboxCards.ts`): sessions started from
  // an inbox item or a note, and dismissing the cards over the composer.
  const {
    onStartInboxItem,
    onInboxCardDismiss,
    setLinkedWorkItemUpdateCard,
    onLinkedWorkItemUpdateCardDismiss,
    onNoteCardDismiss,
    onHandoffCardDismiss,
  } = useInboxCards({
    sessionsRef,
    setSessions,
    active,
    sessionDefaults,
    projectCwd,
    setSidebarTab,
    appendTab,
    setActiveTabId,
    setComposerFocused,
    setSearchViewOpen,
    setInboxViewOpen,
    setNotesViewOpen,
    setAutomationsViewOpen,
    setMemoryViewOpen,
    setNetworkViewOpen,
    setChatViewOpen,
    setDesignViewOpen,
    setSpaceSelection,
  });

  const onSplit = useCallback(
    (dir: SplitDir) => {
      if (!activeTab) return;
      const session = newDefaultSession(
        sessionDefaults?.cwd ?? projectCwd,
        sessionDefaults?.runtimeMode,
      );
      setSessions((prev) => [...prev, session]);
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== activeTab.id) return t;
          return {
            ...t,
            layout: splitPane(t.layout, t.focusedId, dir, session.id),
            focusedId: session.id,
          };
        }),
      );
      setComposerFocused(true);
    },
    [activeTab, projectCwd, sessionDefaults?.cwd, sessionDefaults?.runtimeMode],
  );

  // TERMINALS (`hooks/useTerminalDock.ts`): the project's terminal dock and
  // terminals in workspace tabs.
  const {
    focusProjectTerminal,
    onOpenTerminal,
    onNewTerminal,
    onNewAgentTerminal,
    onNewTerminalInSession,
    onToggleProjectTerminal,
    onHideProjectTerminal,
    onProjectTerminalSide,
    onProjectTerminalSize,
    onSelectProjectTerminal,
    onReorderProjectTerminals,
    onCloseProjectTerminal,
    onCloseOtherProjectTerminals,
    onTerminalMetaChange,
    onToggleRunningTerminal,
    onNewTerminalTab,
    onOpenTerminalInTopBar,
    onOpenTerminalBesideSession,
  } = useTerminalDock({
    sessionsRef,
    setSessions,
    lastPersisted,
    tabsRef,
    setTabs,
    activeTab,
    activeTabIdRef,
    setActiveTabId,
    appendTab,
    projectCwd,
    projectCwdRef,
    sidebarCwd,
    gitCwd,
    projectTerminalsRef,
    setProjectTerminals,
    lastDockSideRef,
    setLastDockSide,
    setProjectTerminalFocused,
    setComposerFocused,
    setTerminalAgentDialogOpen,
  });

  // CLOSING TABS, FILES AND PANES (`hooks/useTabClosing.ts`): every close
  // and clear, confirming unsaved files and running terminals first.
  const {
    onCloseTab,
    onCloseTabs,
    onCloseOtherTabs,
    onCloseFile,
    onCloseOtherFiles,
    onCloseEveryTab,
    onCloseAllTabs,
    onClosePane,
  } = useTabClosing({
    tabs,
    tabsRef,
    setTabs,
    activeTab,
    activeTabId,
    activeTabIdRef,
    activateTab,
    openedProjectsRef,
    tabCloseScope,
    tabWorktreeOf,
    tabWorkspace,
    sessionsRef,
    setSessions,
    persistSession,
    dirtyFilesRef,
    setDirtyFiles,
    projectCwd,
    sidebarCwd,
    refreshHistory,
    setComposerFocused,
  });

  const onCloseTitleTab = useCallback(
    (id: string) => {
      const closePlan = planWorkspaceTabClose({
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        closingTabId: id,
        scope: tabCloseScope,
        worktreeOf: tabWorktreeOf,
      });
      if (closePlan.action === "keep" && id === activeTabIdRef.current) {
        onClosePane();
        return;
      }
      onCloseTab(id);
    },
    [onClosePane, onCloseTab, tabCloseScope],
  );

  /** Open tabs per workspace in the sidebar's project, keyed by worktree
   * path, so the switcher can show what each worktree still has open. */
  const worktreeTabStats = useMemo(() => {
    const stats = new Map<string, { tabs: number; busy: boolean }>();
    if (!sidebarCwd || sidebarCwd === "~") return stats;
    for (const tab of filterTabsForProject(tabs, sessions, sidebarCwd)) {
      const workspace = tabWorkspace(tab, sessions) ?? sidebarCwd;
      const key = pathKey(workspace);
      const entry = stats.get(key) ?? { tabs: 0, busy: false };
      entry.tabs += 1;
      entry.busy ||= leafIds(tab.layout).some(
        (id) => sessions.find((session) => session.id === id)?.busy,
      );
      stats.set(key, entry);
    }
    return stats;
  }, [tabs, sessions, sidebarCwd, tabWorkspace, workspaceNavigation.revision]);
  // ONE BAR FOR THE PROJECTS OPENED IN THIS WINDOW (the owner, 2026-10-26:
  // opening Betting from incord-code "opens a separate page, not the same").
  // A project joins when it becomes the current one; one never opened here
  // keeps its tabs open but out of the bar (`sharedBarTabs`). Closing uses the
  // bar's own scope (`tabCloseScope` "workspace"), so a project's last tab
  // closes too — what the first attempt, showing every tab, could not do.
  useEffect(() => {
    if (!projectCwd || projectCwd === "~") return;
    setOpenedProjects((prev) =>
      prev.some((path) => sameProjectPath(path, projectCwd)) ? prev : [...prev, projectCwd],
    );
  }, [projectCwd]);
  const deckProjectTabs = useMemo(
    () => sharedBarTabs(tabs, sessions, openedProjects, activeTabId),
    [tabs, sessions, openedProjects, activeTabId, workspaceNavigation.revision],
  );

  // MOVING AROUND TABS (`hooks/useTabNavigation.ts`): next, previous, back,
  // forward, focus, diffs and commits, and reordering tabs, files and panes.
  const {
    onNext,
    onPrev,
    onVisitBack,
    onVisitForward,
    onActivate,
    onFocusPane,
    onOpenDiff,
    onOpenWorkingTreeDiff,
    onOpenAllChanges,
    onOpenCommit,
    onReorderTabs,
    onReorderFiles,
    onMovePane,
    onDetachPane,
  } = useTabNavigation({
    deckProjectTabs,
    activeTabId,
    activeTabIdRef,
    activateTab,
    tabsRef,
    setTabs,
    sessionsRef,
    tabVisitRef,
    tabVisitFromHistoryRef,
    commitTabVisit,
    workspaceNavigation,
    inboxAskPortal,
    gitCwdRef,
    sidebarCwdRef,
    setSidebarTab,
    projectOfTab,
    setProjectTerminalFocused,
    setComposerFocused,
  });

  // OPENING SESSIONS (`hooks/useSessionOpening.ts`): focusing, loading and
  // placing sessions, linked work-item updates, Inbox asks and reminders.
  const {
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
  } = useSessionOpening({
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
  });

  const sessionReminders = useSessionReminders(
    openReminderSession,
    ensureReminderSessionsSaved,
    sessions
      .filter((session) => !session.inboxAsk)
      .map((session) => session.id),
  );

  const dismissNoticesForContinuedSession = useCallback(
    (sessionId: string) => {
      void sessionReminders.dismissDue(sessionId);
      const updatedAt = sessionsRef.current.find(
        (session) => session.id === sessionId,
      )?.linkedWorkItemUpdateCard?.updatedAt;
      if (updatedAt == null) return;
      markLinkedSessionUpdateSeen(sessionId, updatedAt);
      setLinkedWorkItemUpdateCard(sessionId, (card) =>
        card?.updatedAt === updatedAt ? undefined : card,
      );
    },
    [sessionReminders.dismissDue, setLinkedWorkItemUpdateCard],
  );

  // DROPPING ONTO A PANE (`hooks/usePanePlacement.ts`): a session or a whole
  // tab placed beside a pane, replacing a blank one.
  const { onPlaceSessionOnPane, onPlaceTabOnPane } = usePanePlacement({
    tabsRef,
    setTabs,
    sessionsRef,
    setSessions,
    setActiveTabId,
    ensureOpenSession,
    lastPersisted,
    tabCloseScope,
    projectCwdRef,
    setProjectTerminalFocused,
    setComposerFocused,
  });

  // A SESSION'S TITLE (`hooks/useSessionTitles.ts`): the owner renaming one,
  // and the engine's titles taking over Watchman's placeholders.
  const { onRenameHistorySession, onEngineSessions } = useSessionTitles({
    sessionsRef,
    setSessions,
    history,
    sidebarCwd,
    invalidateLoadedSession,
    loadedSessionCache,
    lastPersisted,
    persistSession,
    refreshHistory,
  });

  // REMOVING WORKTREES (`hooks/useWorktreeRemoval.ts`): deleting one, the
  // card's merge and discard, and the sweep of finished agent worktrees.
  const { checkOpenWorktreeFiles, onCheckWorktreeRemoval, onRemoveWorktree, worktreeActions } =
    useWorktreeRemoval({
      sessionsRef,
      setSessions,
      tabsRef,
      projectTerminalsRef,
      removingWorktreePaths,
      switchingWorktrees,
      removingSessionIds,
      pendingPersist,
      lastPersisted,
      invalidateLoadedSession,
      stopSessionForRemoval,
      projectCwdRef,
      setProjectCwd,
      recents,
      setRecents,
      setHistory,
      setStoredLinkedSessions,
    });

  // SAVED-SESSION ACTIONS (`hooks/useHistorySessionActions.ts`): archiving,
  // deleting and pinning conversations, and linking one to a work item.
  const {
    onArchiveHistorySession,
    onArchiveFocusedSession,
    onPinHistorySession,
    onSetHistorySessionLinkedWorkItem,
    onArchiveHistorySessions,
    onPinHistorySessions,
    onDeleteWorktreeSessions,
    onDeleteHistorySession,
    onCloseHistorySession,
    canCloseHistorySession,
    closeStages,
    onDeleteHistorySessions,
    onArchiveTitleTab,
    onDeleteTitleTab,
  } = useHistorySessionActions({
    sessionsRef,
    setSessions,
    history,
    setHistory,
    setStoredLinkedSessions,
    tabsRef,
    setTabs,
    activeTabIdRef,
    activateTab,
    setComposerFocused,
    dirtyFilesRef,
    setDirtyFiles,
    removingSessionIds,
    switchingWorktrees,
    deleteConfirmationPending,
    setSessionDeleteDialog,
    pendingPersist,
    lastPersisted,
    loadedSessionCache,
    sessionLoads,
    invalidateLoadedSession,
    stopSessionForRemoval,
    onRemoveWorktree,
    onCheckWorktreeRemoval,
    refreshHistory,
    tabCloseScope,
    sidebarCwd,
    setLinkedWorkItemPanels,
    projectTerminalFocusedRef,
    searchViewOpenRef,
    inboxViewOpenRef,
    notesViewOpenRef,
    automationsViewOpenRef,
    memoryViewOpenRef,
    networkViewOpenRef,
    chatViewOpenRef,
    designViewOpenRef,
    spaceViewOpenRef,
    settingsOpenRef,
    filePickerOpenRef,
    whatsNewVersionRef,
  });

  const onFocusDir = useCallback(
    (dir: FocusDir) => {
      if (!activeTab) return;
      const next = neighborLeafId(activeTab.layout, activeTab.focusedId, dir);
      if (next) onFocusPane(next);
    },
    [activeTab, onFocusPane],
  );

  const onRatio = useCallback(
    (tabId: string, splitId: string, index: number, ratio: number) => {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? { ...t, layout: setSplitRatio(t.layout, splitId, index, ratio) }
            : t,
        ),
      );
    },
    [],
  );

  // A SESSION'S WORKING COPY (`hooks/useSessionWorkingCopy.ts`): its
  // project, branch, worktree mode and base, and switching its worktree.
  const {
    onCwdChange,
    onBranchChange,
    onWorkspaceModeChange,
    onWorktreeBaseChange,
    onWorktreeChange,
    onComposerWorktreeChange,
  } = useSessionWorkingCopy({
    sessionsRef,
    setSessions,
    persistSession,
    invalidateLoadedSession,
    setProjectCwd,
    setRecents,
    refreshHistory,
    setTabs,
    appendTab,
    setActiveTabId,
    setComposerFocused,
    projectOfTab,
    currentCheckoutChosen,
    removingSessionIds,
    removingWorktreePaths,
    switchingWorktrees,
    pendingPersist,
    workspacePins,
  });

  const onSelectWorkspace = useCallback(
    (focus?: WorktreeFocus) => {
      setProjectCwd(sidebarCwdRef.current);
      workspaceNavigation.selectWorkspace(sidebarCwdRef.current, focus);
    },
    [workspaceNavigation.selectWorkspace],
  );

  // PROJECTS (`hooks/useProjectActions.ts`): opening, picking, removing and
  // restoring projects, and following a project or file moved on disk.
  const {
    onSelectProject,
    pickProject,
    pickSubfolder,
    onPlaceSessionInFolder,
    onRemoveProject,
    onRestoreProject,
    onFileMoved,
    applyProjectLocationChange,
    onFileDeleted,
  } = useProjectActions({
    sessionsRef,
    setSessions,
    persistSession,
    invalidateLoadedSession,
    loadedSessionCache,
    sessionLoads,
    pendingPersist,
    lastPersisted,
    turnGen,
    setHistory,
    setStoredLinkedSessions,
    setLoadedProjects,
    tabsRef,
    setTabs,
    insertBeside,
    activeTabId,
    activeTabIdRef,
    setActiveTabId,
    activateTab,
    setComposerFocused,
    setDirtyFiles,
    projectCwd,
    projectCwdRef,
    setProjectCwd,
    sidebarCwdRef,
    setRecents,
    readProjectReturnMemory,
    setSidebarTabSelection,
    projectTerminalsRef,
    setProjectTerminals,
    desktopFolders,
    workspaceNavigation,
    onCwdChange,
    onRefusedFolder,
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
    },
  });

  // FILES (`hooks/useFileTabs.ts`): opening files and plans, pinning, and an
  // editor's dirty and error state.
  const {
    onOpenFile,
    onOpenPlan,
    onPinFile,
    onFileDirtyChange,
    onFileErrorCountChange,
    onSelectFileSurface,
  } = useFileTabs({
    tabsRef,
    setTabs,
    activeTabId,
    activeTabIdRef,
    activateTab,
    setActiveTabId,
    insertBesideActive,
    sessionsRef,
    gitCwdRef,
    sidebarCwdRef,
    editorNavigationToken,
    setEditorNavigation,
    setDirtyFiles,
    setFileErrorCounts,
    setProjectTerminalFocused,
    setComposerFocused,
  });

  // Defined further down; a model change reaches them through these.
  const compactRef = useRef<(sessionId: string) => boolean>(() => false);
  const handoffAndClearRef = useRef<(sessionId: string) => void>(() => {});

  // A SESSION'S MODEL AND DRAFTS (`hooks/useModelAndDrafts.ts`): changing the
  // agent or model, model settings, runtime mode, and the queued draft turn.
  const {
    onModelChange,
    onModelSettingsChange,
    onRuntimeModeChange,
    onSaveDraft,
    onRemoveDraft,
  } = useModelAndDrafts({
    sessionsRef,
    setSessions,
    compactRef,
    handoffAndClearRef,
    pendingPersist,
    lastPersisted,
    lastPersistedUserBlock,
    invalidateLoadedSession,
    setHistory,
    setStoredLinkedSessions,
  });

  // SENDING A TURN (`hooks/useSubmitSession.ts`): the user turn, the agent
  // switch and handoff, memory priming, and the provider turn itself.
  const submitSession = useSubmitSession({
    sessionsRef,
    setSessions,
    activeSessionIdRef,
    agentResumes,
    deadAgentResume,
    turnGen,
    memoryPrimed,
    toolsPrimed,
    handoffWrites,
    editedResends,
    projectLocationSyncs,
    removingSessionIds,
    removingWorktreePaths,
    switchingWorktrees,
    workspacePins,
    submitAfterProjectSyncRef,
    workspaceNavigation,
    enqueueHarnessEvent,
    flushHarnessEvents,
    dismissNoticesForContinuedSession,
    applyProjectLocationChange,
  });
  submitAfterProjectSyncRef.current = submitSession;
  // Interactive callers use the immediate result to clear their composer. The
  // queued-launch receiver uses submitSession to await the actual acceptance.
  // STARTING WORK (`hooks/useSessionLaunch.ts`): the owner's message (with the
  // cold-cache restart), quick launches, and the engine's
  // late approvals and reply asks.
  const {
    onSubmit,
    launchQuickSessionRef,
    submitSessionRef,
    saveDraftRef,
    ensureOpenSessionRef,
  } = useSessionLaunch({
    sessionsRef,
    setSessions,
    tabsRef,
    setTabs,
    setActiveTabId,
    setComposerFocused,
    setProjectCwd,
    setRecents,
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
    },
    setSidebarTab,
    appendTab,
    focusOpenSession,
    ensureOpenSession,
    submitSession,
    onSaveDraft,
    workspaceNavigation,
  });

  const appReceipts = useRef(
    new Map<string, { signature: string; promise: Promise<unknown> }>(),
  );

  // THE BACKGROUND TICK (`hooks/useBackgroundTick.ts`): plugin repair and MCP news checks.
  useBackgroundTick();

  // A PLAN IN THE TRANSCRIPT (`hooks/usePlanActions.ts`): editing a ready plan
  // and building an approved one.
  const { onUpdatePlan, onBuildPlan } = usePlanActions({
    sessionsRef,
    setSessions,
    onSubmit,
  });

  // TURNS WAITING TO BE SENT (`hooks/useQueuedTurns.ts`): sending the queue's
  // head when a turn ends, the queue behind a busy turn, and a turn a usage
  // limit stopped.
  const {
    onDeleteQueuedMessage,
    onQueuedMessageEditingChange,
    onEditQueuedMessage,
    onSteerQueuedMessage,
    onResumeQueue,
    onUsageLimitDismiss,
    onUsageLimitResumeAtReset,
    onUsageLimitResume,
  } = useQueuedTurns({
    sessions,
    sessionsRef,
    setSessions,
    queueDispatchingRef,
    enqueueHarnessEvent,
    flushHarnessEvents,
    onSubmit,
  });

  // THE IDLE WATCH (`hooks/useIdleWatch.ts`): a dead agent resumed a bounded
  // number of times, and a silent turn said, in projects whose brief has it on.
  useIdleWatch({ sessionsRef, deadAgentResume, agentResumes, enqueueHarnessEvent, flushHarnessEvents, onSubmit });

  // THE AGENT HEARTBEAT (`hooks/useHeartbeat.ts`): every N minutes (Settings ›
  // Agents) an idle live session with work left gets one automated nudge, and
  // one that has not moved over two beats raises an owner card.
  useHeartbeat({ sessionsRef, onSubmit });

  // USAGE LIMITS (`hooks/useUsageLimitResume.ts`): another account for a
  // usage-limited session, resuming at reset, and asking when it resets.
  const onUsageLimitAccountChange = useUsageLimitResume({
    sessions,
    sessionsRef,
    setSessions,
    onUsageLimitResume,
    usageResumingRef,
    usageResetLookups,
  });
  usageLimitAccountChangeRef.current = onUsageLimitAccountChange;

  // ANY REASON AN AGENT CANNOT GO ON (`hooks/useCliFallback.ts`; the owner, 2026-11-22, binding): a session that a limit, a
  // sign-in, a missing or crashing CLI stopped goes on with the agent's next model or the next agent, through the project's
  // handoff, with one plain line; when every agent is out, one card.
  useCliFallback({ sessions, sessionsRef, setSessions, enqueueHarnessEvent, flushHarnessEvents, onSubmit });

  // OPENING BESIDE (`hooks/useOpenBeside.ts`): a session split beside its
  // source, and a second opinion opened that way.
  const { openSessionBeside, onSecondOpinion } = useOpenBeside({
    sessionsRef,
    setSessions,
    tabsRef,
    setTabs,
    activeTabIdRef,
    setActiveTabId,
    appendTab,
    setProjectTerminalFocused,
    setComposerFocused,
    onSubmit,
  });
  // SIDE QUESTIONS (`hooks/useBtwThreads.ts`): a question beside a finished
  // turn, answered apart from the session's thread and saved on its turn.
  const { onBtwSubmit, onBtwModelChange, onBtwDelete, onBtwStop, onBtwRetry } =
    useBtwThreads({ sessionsRef, setSessions, persistSession, btwRequestsRef });

  // HANDOFF AND COMPACTION (`hooks/useHandoffAndCompact.ts`): a turn handed
  // to another agent, a reloaded turn continued, and saving then compacting.
  const { onHandoff, onCompactContext } = useHandoffAndCompact({
    sessions,
    sessionsRef,
    setSessions,
    turnGen,
    handoffWrites,
    enqueueHarnessEvent,
    flushHarnessEvents,
    openSessionBeside,
    onSubmit,
  });
  compactRef.current = onCompactContext;

  // THE CACHE GUARD (`hooks/useCacheGuard.ts`): before an idle session's
  // cache expires, a handoff to memory and a clear, or a compaction. Its
  // handoff-and-clear is also the model change's (`modelChangeRunners`).
  handoffAndClearRef.current = useCacheGuard({
    sessionsRef,
    setSessions,
    turnGen,
    memoryPrimed,
    toolsPrimed,
    enqueueHarnessEvent,
    flushHarnessEvents,
    onCompactContext,
  });

  // STOPPING A TURN AND ANSWERING ITS ASKS (`hooks/useTurnControls.ts`): stop
  // (Escape included), approvals and question replies (the floating bar's
  // too), and opening the session an approval belongs to.
  const {
    onStop,
    onApproval,
    onQuestionReply,
    onQuestionInteraction,
    onOpenApprovalSession,
  } = useTurnControls({
    sessions,
    sessionsRef,
    setSessions,
    turnGen,
    flushHarnessEvents,
    tabsRef,
    activeTabIdRef,
    projectTerminalFocusedRef,
    setInspectedWorkerId,
    focusOpenSession,
    onSelectHistorySession,
    onSubmit,
  });

  // A NEW PROJECT'S FOLDER IS MADE (`project.create`, `newProjectHost.ts`): the
  // session moves into it and it joins the rail. Read through a ref, since the
  // agents' request listener (`useOrchestrationHost.ts`) never re-binds.
  const onCwdChangeRef = useRef(onCwdChange);
  onCwdChangeRef.current = onCwdChange;
  const onProjectCreated = useCallback((sessionId: string, path: string) => {
    onCwdChangeRef.current(sessionId, path);
    // The agent's next turn is a fresh thread in the new folder (a thread is
    // tied to its folder: `claude.ts` startLive), so it is given the new
    // project's memory and Watchman's tools again, as any fresh thread is.
    memoryPrimed.current.forget(sessionId);
    toolsPrimed.current.forget(sessionId);
  }, []);

  // THE ORCHESTRATION HOST (`hooks/useOrchestrationHost.ts`): the host the
  // orchestrator runs workers through, the agents' app and admin requests,
  // and the worker panes and card actions the lead's pane shows.
  // The project sites panel's terminal, files and browser (`hooks/useProjectSiteHost.ts`).
  useProjectSiteHost({ setProjectTerminals, lastDockSideRef });
  const { orchestrationWorkers, orchestrationActions } = useOrchestrationHost({
    sessions,
    sessionsRef,
    setSessions,
    tabs,
    tabsRef,
    setTabs,
    activeTabId,
    setActiveTabId,
    setComposerFocused,
    setHistory,
    setStoredLinkedSessions,
    projectCwdRef,
    projectTerminalsRef,
    setProjectTerminals,
    lastDockSideRef,
    orchestrationRuns,
    inspectedWorkerId,
    setInspectedWorkerId,
    workerDetailRequest,
    setWorkerDetailRequest,
    adminAskPending,
    setAdminAsk,
    newProjectAskPending,
    setNewProjectAsk,
    onProjectCreated,
    appReceipts,
    enqueueHarnessEvent,
    flushHarnessEvents,
    checkOpenWorktreeFiles,
    focusOpenSession,
    ensureOpenSession,
    onSelectHistorySession,
    onOpenApprovalSession,
    onStop,
    submitSession,
    onSubmit,
    submitSessionRef,
    saveDraftRef,
    ensureOpenSessionRef,
    launchQuickSessionRef,
  });

  const onSelectLiveAgent = useCallback(
    (sessionId: string) => {
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setMemoryViewOpen(false);
      setNetworkViewOpen(false);
      setChatViewOpen(false);
      setDesignViewOpen(false);
      setSpaceSelection(null);
      onOpenApprovalSession(sessionId);
    },
    [onOpenApprovalSession],
  );

  const nextTitleTabs: TitleTab[] = deckProjectTabs.map((tab) =>
    toTitleTab(tab, sessions, dirtyFiles, unseenFinishedIds),
  );
  tabProjectsRef.current = new Map(
    nextTitleTabs.map((tab) => [tab.id, tab.project]),
  );
  const titleTabsRef = useRef(nextTitleTabs);
  if (!titleTabsEqual(titleTabsRef.current, nextTitleTabs)) {
    titleTabsRef.current = nextTitleTabs;
  }
  const titleTabs = titleTabsRef.current;

  // `history` now spans every visited project; consumers that expect the
  // current project only get this slice.
  const projectHistory = useMemo(
    () => history.filter((entry) => sameProjectPath(entry.cwd, sidebarCwd)),
    [history, sidebarCwd],
  );

  const sidebarHistory = useMemo(
    () =>
      historyWithLiveSessions(
        history,
        sessions,
        sidebarCwd,
        {
          ...(projectBranches?.current
            ? { branch: projectBranches.current }
            : {}),
          ...(sidebarCwd && sidebarCwd !== "~"
            ? { repo: projectName(sidebarCwd) }
            : {}),
        },
        orchestrationRuns,
      ),
    [history, projectBranches, sessions, sidebarCwd, orchestrationRuns],
  );
  const {
    unseen: inboxUnseen,
    linkedSessionUpdateIds,
    linkedSessionUpdates,
  } = useInboxActivity(recents, sidebarCwd, sidebarHistory);
  linkedSessionUpdatesRef.current = linkedSessionUpdates;
  const inboxRelatedSessions = useMemo(() => {
    const byId = new Map<string, SessionSummary>();
    for (const session of storedLinkedSessions) byId.set(session.id, session);
    for (const session of history) {
      if (session.linkedWorkItem) byId.set(session.id, session);
    }
    for (const session of sessions) {
      if (session.inboxAsk || !session.linkedWorkItem) continue;
      const current = byId.get(session.id);
      const summary = summaryFromSession(session);
      byId.set(
        session.id,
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
    return [...byId.values()].sort(
      (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
    );
  }, [history, sessions, storedLinkedSessions]);
  const repairSessions = useMemo(
    () => ciRepairSessions(history, sessions),
    [history, sessions],
  );
  const openProjectSessions = useMemo(
    () =>
      sessions
        .filter(
          (session) =>
            !session.inboxAsk &&
            !session.orchestrationLeadId &&
            sameProjectPath(session.cwd, sidebarCwd),
        )
        .map((session) =>
          summaryFromSession(session, {
            ...(projectBranches?.current
              ? { branch: projectBranches.current }
              : {}),
            ...(sidebarCwd && sidebarCwd !== "~"
              ? { repo: projectName(sidebarCwd) }
              : {}),
          }),
        ),
    [projectBranches, sessions, sidebarCwd],
  );

  // MOVING BETWEEN PAGES (`hooks/usePageNavigation.ts`): the toggles, the
  // file picker, opening and leaving each page and Settings, the phone
  // drawers, and opening a session from a page.
  const {
    onToggleSidebar,
    onToggleSessionSidebar,
    onToggleProjectRail,
    onGoToFile,
    onOpenCommandPalette,
    onReload,
    onFindInProject,
    onOpenSearch,
    onLeaveSearch,
    onOpenInbox,
    onOpenLinkedWorkItem,
    onLeaveInbox,
    onOpenInboxSession,
    onRepairChecks,
    onOpenNotes,
    onLeaveNotes,
    notesFromChat,
    onOpenAutomations,
    onLeaveAutomations,
    onOpenMemory,
    onLeaveMemory,
    onOpenNetwork,
    onLeaveNetwork,
    onOpenChat,
    onLeaveChat,
    onOpenDesign,
    onLeaveDesign,
    onOpenSpace,
    onLeaveSpace,
    openSettings,
    onOpenSettings,
    onManageCompanies,
    onOpenConnectors,
    onOpenNotificationSettings,
    onOpenInboxIntegrations,
    onCloseSettings,
    onSelectSettingsSection,
    showWorkspace,
    showProjectsDrawer,
    showWorkspaceDrawer,
  } = usePageNavigation({
    workspaceNavigation,
    sessionsRef,
    setSessions,
    history,
    sessionDefaults,
    sidebarCwd,
    sidebarCwdRef,
    setSidebarTab,
    ensureOpenSession,
    onSelectHistorySession,
    onSubmit,
    dirtyFilesRef,
    setProjectRailOpen,
    setSessionSidebarOpen,
    setFilePickerOpen,
    setFilePickerInitialQuery,
    setFilePickerResetToken,
    setFilesSearchOpen,
    setSearchFocusToken,
    setSearchViewFocusToken,
    linkedWorkItemPanelRequest,
    setLinkedWorkItemPanels,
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
    setSettingsSection,
    setSettingsAnchor,
    setNotificationProjectPath,
    setNotificationSettingsRequest,
    settingsReturnViewRef,
    settingsOpenRef,
    searchViewOpenRef,
    inboxViewOpenRef,
    notesViewOpenRef,
    automationsViewOpenRef,
    memoryViewOpenRef,
    networkViewOpenRef,
    chatViewOpenRef,
    designViewOpenRef,
    spaceSelectionRef,
  });

  // THE RAIL'S BACK AND FORWARD (`hooks/useRailHistory.ts`): closing the open
  // page before stepping through visited tabs, and the phone drawers.
  const { closePhoneDrawers, onOpenArchivedSession, onRailBack, onRailForward } =
    useRailHistory({
      setProjectRailOpen,
      setSessionSidebarOpen,
      settingsOpen,
      setSettingsOpen,
      onCloseSettings,
      onSelectHistorySession,
      searchViewOpen,
      setSearchViewOpen,
      inboxViewOpen,
      setInboxViewOpen,
      notesViewOpen,
      setNotesViewOpen,
      automationsViewOpen,
      setAutomationsViewOpen,
      memoryViewOpen,
      setMemoryViewOpen,
      networkViewOpen,
      setNetworkViewOpen,
      chatViewOpen,
      setChatViewOpen,
      designViewOpen,
      setDesignViewOpen,
      spaceSelection,
      setSpaceSelection,
      onVisitBack,
      onVisitForward,
    });

  useEffect(() => {
    if (sidebarTab === "inbox") setSidebarTab("sessions");
  }, [sidebarTab]);

  useEffect(() => {
    if (!dockVisible) setProjectTerminalFocused(false);
  }, [dockVisible]);

  const openFilePaths = useMemo(() => {
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const tab of tabs) {
      for (const pane of tab.editorPanes) {
        for (const file of pane.files) {
          if (!isFilesystemTab(file) || seen.has(file.path)) continue;
          seen.add(file.path);
          paths.push(file.path);
        }
      }
    }
    return paths;
  }, [tabs]);

  useEffect(() => {
    void invoke("set_traffic_lights_visible", { visible: true }).catch(
      () => {},
    );
  }, []);

  // STEPPING THROUGH THE LISTS (`hooks/useListNavigation.ts`): the next or
  // previous session in the session list, and project on the rail.
  const {
    onSessionNavigationOrder,
    onNavigateSessionList,
    onNavigateProjectList,
    onMoveCurrentProject,
  } =
    useListNavigation({
      sessionNavigationIdsRef,
      tabsRef,
      setTabs,
      activeTabIdRef,
      sessionsRef,
      linkedSessionUpdatesRef,
      projectCwdRef,
      ensureOpenSession,
      onPrefetchHistorySession,
      onSelectHistorySession,
      revealLinkedSessionUpdate,
      onSelectProject,
      setComposerFocused,
    });

  const actions = useRef({
    onNew,
    onArchiveFocusedSession,
    onCloseOtherTabs,
    onCloseAllTabs,
    onClosePane,
    onNext,
    onPrev,
    onVisitBack,
    onVisitForward,
    onActivate,
    onSplit,
    onFocusDir,
    onToggleSidebar,
    onToggleSessionSidebar,
    onGoToFile,
    onOpenCommandPalette,
    onReload,
    onFindInProject,
    onOpenSearch,
    onOpenInbox,
    onOpenNotes,
    pickProject,
    onNewTerminal,
    onNewTerminalTab,
    onToggleProjectTerminal,
    onNavigateSessionList,
    onNavigateProjectList,
    onMoveCurrentProject,
    openSettings,
    onOpenApprovalSession,
  });
  actions.current = {
    onNew,
    onArchiveFocusedSession,
    onCloseOtherTabs,
    onCloseAllTabs,
    onClosePane,
    onNext,
    onPrev,
    onVisitBack,
    onVisitForward,
    onActivate,
    onSplit,
    onFocusDir,
    onToggleSidebar,
    onToggleSessionSidebar,
    onGoToFile,
    onOpenCommandPalette,
    onReload,
    onFindInProject,
    onOpenSearch,
    onOpenInbox,
    onOpenNotes,
    pickProject,
    onNewTerminal,
    onNewTerminalTab,
    onToggleProjectTerminal,
    onNavigateSessionList,
    onNavigateProjectList,
    onMoveCurrentProject,
    openSettings,
    onOpenApprovalSession,
  };

  // THE KEYS AND MENUS (`hooks/useWorkspaceKeys.ts`): the window's keydown
  // handler and the native menu's events, each calling into `actions`.
  useWorkspaceKeys({
    actions,
    sessionsRef,
    searchViewOpenRef,
    inboxViewOpenRef,
    notesViewOpenRef,
    automationsViewOpenRef,
    memoryViewOpenRef,
    networkViewOpenRef,
    chatViewOpenRef,
    designViewOpenRef,
    spaceViewOpenRef,
    settingsOpenRef,
    filePickerOpenRef,
    whatsNewVersionRef,
  });

  const dockGridRef = useRef<HTMLDivElement>(null);
  const dockDragSize = useRef<number | null>(null);
  const paintDockSize = useCallback((size: number) => {
    const dock = findProjectTerminal(
      projectTerminalsRef.current,
      projectCwdRef.current,
    );
    const el = dockGridRef.current;
    if (!dock || !el) return;
    dockDragSize.current = size;
    applyDockGridStyle(el, dock.side, size);
  }, []);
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
    applyDockGridStyle(
      el,
      dockVisible && currentProjectDock ? currentProjectDock.side : null,
      currentProjectDock?.size ?? 0,
    );
  }, [currentProjectDock, dockVisible]);

  const sessionPaneProps = {
    workspaceSwitchingSessionId: workspaceNavigation.pending
      ? active?.id
      : undefined,
    recents,
    hideProjectPicker: true,
    onFocus: onFocusPane,
    onClose: onClosePane,
    onCwdChange,
    onBranchChange,
    onWorktreeChange: onComposerWorktreeChange,
    onWorkspaceModeChange,
    onWorktreeBaseChange,
    // Only a second agent gets a worktree: one working alone edits the
    // project folder directly.
    autoWorktreeFor: (session: Session) =>
      autoWorktree &&
      !currentCheckoutChosen.current.has(session.id) &&
      mainCheckoutInUse(sessions, session),
    onManageWorktrees: () => openSettings("worktrees"),
    onModelChange,
    onModelSettingsChange,
    onRuntimeModeChange,
    onSaveDraft,
    onRemoveDraft,
    onSubmit,
    onStop,
    onCompactContext,
    onPlaceSessionInFolder,
    onDeleteQueuedMessage,
    onEditQueuedMessage,
    onQueuedMessageEditingChange,
    onSteerQueuedMessage,
    onResumeQueue,
    onUsageLimitResume,
    onUsageLimitResumeAtReset,
    onUsageLimitDismiss,
    onUsageLimitAccountChange,
    onInboxCardDismiss,
    onLinkedWorkItemUpdateCardDismiss,
    onNoteCardDismiss,
    onHandoffCardDismiss,
    onOpenLinkedWorkItem,
    onArchiveSession: onArchiveHistorySession,
    onDeleteSession: onDeleteHistorySession,
    onQuestionReply,
    onQuestionInteraction,
    onOpenFile,
    onOpenDiff,
    onOpenPlan,
    onBuildPlan,
    onSecondOpinion,
    onHandoff,
    onBtwSubmit,
    onBtwRetry,
    onBtwDelete,
    onBtwStop,
    onBtwModelChange,
    onNewTerminal: onNewTerminalInSession,
  };

  const chromeSurfaceOpen =
    searchViewOpen ||
    settingsOpen ||
    inboxViewOpen ||
    notesViewOpen ||
    automationsViewOpen ||
    memoryViewOpen ||
    networkViewOpen ||
    chatViewOpen ||
    designViewOpen ||
    spaceViewOpen;
  const phone = isPhoneMode();
  // A phone has no width for the 48px rail; its footer menu takes that role.
  const compactProjectRail = !phone && collapsedProjectRailMode === "compact";
  /** The page a phone's footer marks as current. */
  const phoneSurface = chatViewOpen
    ? "chat"
    : designViewOpen
      ? "design"
      : inboxViewOpen
      ? "inbox"
      : automationsViewOpen
        ? "automations"
        : memoryViewOpen
          ? "memory"
          : notesViewOpen
            ? "notes"
            : networkViewOpen
              ? "network"
              : searchViewOpen
                ? "search"
                : settingsOpen
                  ? "settings"
                  : "workspace";
  // On a phone the drawers step aside once they have done their job: a page
  // opened from the rail, a session or tab picked, a settings section chosen.
  useEffect(() => {
    if (phone && phoneSurface !== "workspace") closePhoneDrawers();
  }, [closePhoneDrawers, phone, phoneSurface]);
  useEffect(() => {
    if (phone) closePhoneDrawers();
  }, [activeTabId, closePhoneDrawers, phone, settingsSection]);
  // A project picked in the rail: show its sessions.
  const phoneProjectRef = useRef(sidebarCwd);
  useEffect(() => {
    if (!phone || phoneProjectRef.current === sidebarCwd) return;
    phoneProjectRef.current = sidebarCwd;
    if (projectRailOpen && looksLikeProject(sidebarCwd)) {
      setProjectRailOpen(false);
      setSessionSidebarOpen(true);
    }
  }, [phone, projectRailOpen, sidebarCwd]);
  // A phone's top-bar menu button (`TitleBar.tsx` OverlayNav) opens the
  // showing page's list: the session sidebar on the workspace, the sections
  // in Settings. The other pages register their own (`phoneSplit.tsx`).
  const openPhoneSessions = useCallback(
    () => showWorkspaceDrawer("sessions"),
    [showWorkspaceDrawer],
  );
  useRegisterPhoneList(
    !phone
      ? null
      : phoneSurface === "workspace"
        ? openPhoneSessions
        : phoneSurface === "settings"
          ? showProjectsDrawer
          : null,
  );
  const compactRailActive = compactProjectRail && !projectRailOpen;
  const compactTitleBar = IS_MAC && compactRailActive && !chromeSurfaceOpen;
  const workspaceTitleBar = (
    <TitleBar
      tabs={titleTabs}
      activeId={activeTabId}
      cwd={sidebarCwd}
      projectRailOpen={projectRailOpen}
      sessionSidebarOpen={sessionSidebarOpen}
      compactRail={compactTitleBar}
      canGoBack={tabVisitNav.canBack}
      canGoForward={tabVisitNav.canForward}
      onGoBack={onRailBack}
      onGoForward={onRailForward}
      onToggleSidebar={onToggleSidebar}
      onToggleSessionSidebar={onToggleSessionSidebar}
      onSelect={activateTab}
      onNew={onNew}
      onNewTerminal={whereItWorks("workspace:new-terminal", onNewTerminal)}
      onOpenSettings={onOpenSettings}
      onOpenInbox={onOpenInbox}
      onOpenNotes={notesEnabled ? onOpenNotes : undefined}
      notesActive={notesViewOpen}
      onOpenBrowser={whereItWorks("workspace:browser", openBrowserDialog)}
      onNewAgentTerminal={whereItWorks("workspace:agent-terminal", openTerminalAgentDialog)}
      onClose={onCloseTitleTab}
      onCloseMany={onCloseTabs}
      onCloseAll={onCloseEveryTab}
      onArchiveTab={onArchiveTitleTab}
      onDeleteTab={onDeleteTitleTab}
      onReorder={onReorderTabs}
      onPlaceOnPane={onPlaceTabOnPane}
      onGoToFile={onGoToFile}
      onPinFile={onPinFile}
      recents={recents}
      onSelectProject={onSelectProject}
    />
  );

  return (
    <OrchestrationActions.Provider value={orchestrationActions}>
      <OrchestrationWorkers.Provider value={orchestrationWorkers}>
        {/* `isolate`: the dot backdrop (z-index -1) sits above this shell's
            own background but behind every panel in it. It also makes the
            shell the stacking context of every drawer, scrim and footer in
            it, so a layer that must sit among them portals in here
            (`data-app-shell`, `ComposerRunner.tsx` runnerHost). */}
        <div
          data-app-shell=""
          className={`isolate flex h-full flex-col text-content ${
            HAS_NATIVE_GLASS ? "bg-background-base/40" : "bg-background-base"
          }`}
        >
          <DotGridBackdrop />
          {compactTitleBar ? workspaceTitleBar : null}
          <div className="flex min-h-0 min-w-0 flex-1">
            <Sidebar
              cwd={sidebarCwd}
              gitCwd={gitCwd}
              worktreeTabStats={worktreeTabStats}
              onSelectWorkspace={onSelectWorkspace}
              workspaceSwitchPending={
                workspaceNavigation.pending?.project === sidebarCwd
              }
              workspaceSwitchError={
                workspaceNavigation.error?.project === sidebarCwd
                  ? workspaceNavigation.error.message
                  : undefined
              }
              explorerRootLabel={explorerRootLabel}
              open={sessionSidebarOpen}
              tab={sidebarTab}
              onTabChange={setSidebarTab}
              filesSearchOpen={filesSearchOpen}
              onFilesSearchOpenChange={setFilesSearchOpen}
              onOpenFilesSearch={whereItWorks("files:find-in-project", onFindInProject)}
              searchFocusToken={searchFocusToken}
              sessions={sidebarHistory}
              busySessionIds={busySessionIds}
              approvalSessionIds={approvalSessionIds}
              activeSessionId={active?.id}
              status={historyFailed ? "error" : "idle"}
              pending={historyPending}
              onSelectSession={onSelectHistorySession}
              onPrefetchSession={onPrefetchHistorySession}
              onSessionNavigationOrder={onSessionNavigationOrder}
              onPlaceSessionOnPane={onPlaceSessionOnPane}
              onRenameSession={onRenameHistorySession}
              onArchiveSession={onArchiveHistorySession}
              onArchiveSessions={onArchiveHistorySessions}
              onPinSession={onPinHistorySession}
              onPinSessions={onPinHistorySessions}
              onSetSessionLinkedWorkItem={onSetHistorySessionLinkedWorkItem}
              reminders={sessionReminders.reminders}
              onSetReminders={sessionReminders.schedule}
              onCancelReminders={sessionReminders.cancel}
              onDeleteSession={onDeleteHistorySession}
              onCloseSession={onCloseHistorySession}
              canCloseSession={canCloseHistorySession}
              closeStages={closeStages}
              onDeleteSessions={onDeleteHistorySessions}
              onOpenFile={onOpenFile}
              onOpenTerminal={whereItWorks("files:open-terminal", onOpenTerminal)}
              onFileMoved={onFileMoved}
              onFileDeleted={onFileDeleted}
              canGoBack={
                tabVisitNav.canBack ||
                searchViewOpen ||
                settingsOpen ||
                inboxViewOpen ||
                notesViewOpen ||
                automationsViewOpen ||
                memoryViewOpen ||
                networkViewOpen ||
                chatViewOpen ||
                designViewOpen ||
                spaceViewOpen
              }
              canGoForward={tabVisitNav.canForward}
              onGoBack={onRailBack}
              onGoForward={onRailForward}
              onOpenDiff={onOpenWorkingTreeDiff}
              onOpenAllChanges={onOpenAllChanges}
              onOpenCommit={onOpenCommit}
              selectedDiffPath={
                activeTab ? selectedChangePath(activeTab, gitCwd) : undefined
              }
              selectedDiffKind={
                activeTab ? selectedChangeKind(activeTab) : undefined
              }
              selectedCommitSha={
                activeTab ? selectedCommitSha(activeTab) : undefined
              }
              textHarness={pickTextHarness(active?.harness) ?? undefined}
              recents={sidebarProjects}
              busyProjectPaths={sessions.flatMap((session) =>
                session.busy && session.cwd ? [session.cwd] : [],
              )}
              liveAgents={liveAgents}
              worktreeAgents={worktreeAgents}
              worktreeActions={worktreeActions}
              onSelectAgent={onSelectLiveAgent}
              onSelectProject={onSelectProject}
              onOpenProject={pickProject}
              onNewProject={isWebClient() ? undefined : onNewProject}
              onRemoveProject={onRemoveProject}
              onNew={onNew}
              openSessions={openProjectSessions}
              linkedSessions={sessions}
              onEngineSessions={onEngineSessions}
              onNewTerminal={whereItWorks("workspace:new-terminal", onNewTerminal)}
              onSearch={whereItWorks("footer:search", onOpenSearch)}
              onOpenInbox={onOpenInbox}
              onOpenInboxItem={onOpenLinkedWorkItem}
              onOpenNotes={notesEnabled ? onOpenNotes : undefined}
              onOpenAutomations={onOpenAutomations}
              onOpenMemory={onOpenMemory}
              onOpenNetwork={onOpenNetwork}
              onOpenChat={onOpenChat}
              onOpenDesign={onOpenDesign}
              onOpenBrowser={whereItWorks("workspace:browser", openBrowserDialog)}
              onNewAgentTerminal={whereItWorks("workspace:agent-terminal", openTerminalAgentDialog)}
              onGoToFile={onGoToFile}
              searchActive={searchViewOpen}
              inboxActive={inboxViewOpen}
              notesActive={notesViewOpen}
              automationsActive={automationsViewOpen}
              memoryActive={memoryViewOpen}
              networkActive={networkViewOpen}
              chatActive={chatViewOpen}
              designActive={designViewOpen}
              spaceSelection={spaceSelection}
              onOpenSpace={onOpenSpace}
              onManageCompanies={onManageCompanies}
              onOpenConnectors={onOpenConnectors}
              notesEnabled={notesEnabled}
              projectRailOpen={projectRailOpen}
              compactProjectRail={compactProjectRail}
              titleBarAbove={compactTitleBar}
              onToggleProjectRail={onToggleProjectRail}
              unseenFinishedIds={unseenFinishedIds}
              inboxUnseen={inboxUnseen}
              linkedSessionUpdateIds={linkedSessionUpdateIds}
              settingsOpen={settingsOpen}
              settingsSection={settingsSection}
              onOpenSettings={onOpenSettings}
              onOpenNotificationSettings={onOpenNotificationSettings}
              onSelectSettingsSection={onSelectSettingsSection}
              onCloseSettings={onCloseSettings}
              updateNotice={updateNotice}
              onOpenWhatsNew={onOpenWhatsNew}
              onDismissUpdate={() => setUpdateNotice(null)}
              phone={phone}
              onDismissPhoneDrawer={closePhoneDrawers}
            />

            <div className="body-glass flex min-h-0 min-w-0 flex-1 flex-col">
              <div
                className={
                  searchViewOpen ||
                  settingsOpen ||
                  inboxViewOpen ||
                  notesViewOpen ||
                  automationsViewOpen ||
                  memoryViewOpen ||
                  networkViewOpen ||
                  chatViewOpen ||
                  designViewOpen ||
                  spaceViewOpen
                    ? "hidden"
                    : "flex min-h-0 min-w-0 flex-1 flex-col"
                }
                aria-hidden={
                  searchViewOpen ||
                  settingsOpen ||
                  inboxViewOpen ||
                  notesViewOpen ||
                  automationsViewOpen ||
                  memoryViewOpen ||
                  networkViewOpen ||
                  chatViewOpen ||
                  designViewOpen ||
                  spaceViewOpen
                }
                inert={
                  searchViewOpen ||
                  settingsOpen ||
                  inboxViewOpen ||
                  notesViewOpen ||
                  automationsViewOpen ||
                  memoryViewOpen ||
                  networkViewOpen ||
                  chatViewOpen ||
                  designViewOpen ||
                  spaceViewOpen ||
                  undefined
                }
              >
                {/* No Alt-key menu bar on Windows (owner, 2026-10-22): a stray Alt
                    popped a second bar over the tabs. Its items live elsewhere —
                    shortcuts, the rail's Browser and Agent Terminal, Settings'
                    Autosave and Check for updates. */}
                {compactTitleBar ? null : workspaceTitleBar}

                <main className="relative flex min-h-0 min-w-0 flex-1">
                  <div
                    ref={dockGridRef}
                    className="grid h-full min-h-0 min-w-0 flex-1"
                  >
                    {projectTerminals.map((dock) => {
                      const show =
                        dock.open &&
                        sameProjectPath(dock.projectPath, projectCwd);
                      return (
                        <div
                          key={dock.projectPath}
                          className={
                            show
                              ? "h-full min-h-0 min-w-0 w-full overflow-hidden"
                              : "hidden"
                          }
                          style={show ? { gridArea: "dock" } : undefined}
                          aria-hidden={!show}
                        >
                          <ProjectTerminalDock
                            dock={dock}
                            focused={show && projectTerminalFocused}
                            onFocus={focusProjectTerminal}
                            onHide={onHideProjectTerminal}
                            onSideChange={onProjectTerminalSide}
                            onSizePaint={paintDockSize}
                            onSizeCommit={commitDockSize}
                            onAddTerminal={onNewTerminal}
                            onSelectTerminal={onSelectProjectTerminal}
                            onCloseTerminal={onCloseProjectTerminal}
                            onCloseOtherTerminals={onCloseOtherProjectTerminals}
                            onReorderTerminals={onReorderProjectTerminals}
                            onOpenInTopBar={onOpenTerminalInTopBar}
                            onOpenBesideSession={onOpenTerminalBesideSession}
                            onTerminalMetaChange={onTerminalMetaChange}
                          />
                        </div>
                      );
                    })}
                    <div
                      className="relative flex min-h-0 min-w-0 flex-row"
                      style={{ gridArea: "main" }}
                    >
                      <div className="relative min-h-0 min-w-0 flex-1">
                        {tabs.map((tab) => (
                          <div
                            key={tab.id}
                            aria-hidden={tab.id !== activeTabId}
                            className={
                              tab.id === activeTabId
                                ? "absolute inset-0 flex h-full min-h-0 flex-col"
                                : "hidden"
                            }
                          >
                            <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
                              <PaneTree
                                {...sessionPaneProps}
                                visible={
                                  tab.id === activeTabId && !inboxViewOpen
                                }
                                layout={tab.layout}
                                sessions={paneSessions}
                                editorPanes={[
                                  ...tab.editorPanes,
                                  ...(tab.terminalPanes ?? []),
                                ]}
                                dirtyFileIds={dirtyFiles}
                                fileErrorCounts={fileErrorCounts}
                                focusedId={
                                  tab.id === activeTabId &&
                                  !inboxViewOpen &&
                                  !tab.diffFocused &&
                                  !projectTerminalFocused
                                    ? tab.focusedId
                                    : ""
                                }
                                addToChatSessionId={
                                  tab.id === activeTabId
                                    ? active?.id
                                    : undefined
                                }
                                composerFocused={
                                  composerFocused && !projectTerminalFocused
                                }
                                composerFocusToken={composerFocusToken}
                                onSelectFile={onSelectFileSurface}
                                onCloseFile={onCloseFile}
                                onCloseOtherFiles={onCloseOtherFiles}
                                onPinFile={onPinFile}
                                onReorderFiles={onReorderFiles}
                                onFileDirtyChange={onFileDirtyChange}
                                onFileErrorCountChange={onFileErrorCountChange}
                                transcriptPool={transcriptPool}
                                onRatio={(splitId, index, ratio) =>
                                  onRatio(tab.id, splitId, index, ratio)
                                }
                                editorNavigation={editorNavigation}
                                onUpdatePlan={onUpdatePlan}
                                onMovePane={onMovePane}
                                onDetachPane={onDetachPane}
                                onTerminalMetaChange={onTerminalMetaChange}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                  {[...linkedWorkItemPanels.values()].map((panel) => (
                    <LinkedWorkItemPanel
                      repairSessions={repairSessions}
                      onRepairChecks={onRepairChecks}
                      onOpenSession={(sessionId) => {
                        closeLinkedWorkItemPanel(panel.sessionId);
                        onOpenInboxSession(sessionId);
                      }}
                      key={panel.sessionId}
                      target={panel.item}
                      cwd={panel.cwd}
                      recents={recents}
                      visible={
                        !searchViewOpen &&
                        !settingsOpen &&
                        !inboxViewOpen &&
                        !notesViewOpen &&
                        !automationsViewOpen &&
                        !memoryViewOpen &&
                        !networkViewOpen &&
                        !chatViewOpen &&
                        !designViewOpen &&
                        !spaceViewOpen &&
                        activeLinkedWorkItemPanel?.sessionId === panel.sessionId
                      }
                      onClose={() => closeLinkedWorkItemPanel(panel.sessionId)}
                    />
                  ))}
                </main>
              </div>
              {searchViewOpen ? (
                <SearchView
                  open
                  cwd={gitCwd}
                  recents={recents}
                  history={projectHistory}
                  sessions={sessions.filter((session) => !session.inboxAsk)}
                  focusToken={searchViewFocusToken}
                  besideRail={!phone && (projectRailOpen || compactProjectRail)}
                  compactRail={compactRailActive}
                  onClose={onLeaveSearch}
                  onToggleSidebar={onToggleSidebar}
                  onOpenFile={onOpenFile}
                  onOpenSession={(sessionId, blockId, query) => {
                    if (blockId) requestTranscriptJump(sessionId, blockId, query);
                    void onSelectHistorySession(sessionId);
                  }}
                  onOpenProject={onSelectProject}
                />
              ) : null}
              <div className="hidden" aria-hidden>
                {sessions
                  .filter((session) => session.inboxAsk)
                  .map((session) => {
                    const visible =
                      inboxViewOpen && inboxAskPortal?.sessionId === session.id;
                    return (
                      <SessionSurface
                        key={session.id}
                        host={visible ? inboxAskPortal.host : undefined}
                      >
                        <SessionPane
                          {...sessionPaneProps}
                          session={session}
                          visible={visible}
                          focused={visible}
                          inSplit={false}
                          composerFocused={composerFocused}
                          composerFocusToken={composerFocusToken}
                        />
                      </SessionSurface>
                    );
                  })}
              </div>
              {inboxViewOpen ? (
                <InboxView
                  cwd={sidebarCwd}
                  recents={recents}
                  besideRail={!phone && (projectRailOpen || compactProjectRail)}
                  compactRail={compactRailActive}
                  onClose={onLeaveInbox}
                  onToggleSidebar={onToggleSidebar}
                  onStart={onStartInboxItem}
                  onAsk={onAskInboxItem}
                  onAskRestart={onRestartInboxAsk}
                  onAskMount={setInboxAskPortal}
                  sessions={inboxRelatedSessions}
                  repairSessions={repairSessions}
                  onRepairChecks={onRepairChecks}
                  onOpenSession={onOpenInboxSession}
                  onOpenIntegrations={onOpenInboxIntegrations}
                />
              ) : null}
              {notesViewOpen ? (
                <NotesView
                  besideRail={!phone && (projectRailOpen || compactProjectRail)}
                  compactRail={compactRailActive}
                  cwd={projectCwd}
                  fromChat={notesFromChat}
                  recents={recents}
                  onClose={onLeaveNotes}
                  onToggleSidebar={onToggleSidebar}
                />
              ) : null}
              {automationsViewOpen ? (
                <AutomationsView
                  besideRail={!phone && (projectRailOpen || compactProjectRail)}
                  compactRail={compactRailActive}
                  cwd={projectCwd}
                  recents={recents}
                  onClose={onLeaveAutomations}
                  onToggleSidebar={onToggleSidebar}
                />
              ) : null}
              {memoryViewOpen ? (
                <MemoryView
                  besideRail={!phone && (projectRailOpen || compactProjectRail)}
                  compactRail={compactRailActive}
                  onClose={onLeaveMemory}
                  onToggleSidebar={onToggleSidebar}
                />
              ) : null}
              {networkViewOpen ? (
                <NetworkView
                  besideRail={!phone && (projectRailOpen || compactProjectRail)}
                  compactRail={compactRailActive}
                  onClose={onLeaveNetwork}
                  onToggleSidebar={onToggleSidebar}
                />
              ) : null}
              {/* Once opened, the chats stay mounted and are only hidden on
                  other pages (`shell/KeptOpen.tsx`): a reply keeps going. */}
              <KeptOpen name="chat" open={chatViewOpen}>
                <ChatView
                  besideRail={!phone && (projectRailOpen || compactProjectRail)}
                  compactRail={compactRailActive}
                  onClose={onLeaveChat}
                  onToggleSidebar={onToggleSidebar}
                  // No terminal here: one is not opened from a chat (the owner, 2026-11-06).
                  titleActions={{
                    onOpenNotes: notesEnabled ? onOpenNotes : undefined,
                    onOpenBrowser: whereItWorks("workspace:browser", openBrowserDialog),
                    onSearch: whereItWorks("footer:search", onOpenSearch),
                  }}
                  browser={
                    <ChatBrowserPanel
                      tabs={chatBrowser.tabs}
                      active={chatBrowser.active}
                      visible={chatViewOpen}
                      onMetaChange={onChatBrowserTabMeta}
                    />
                  }
                  browserBar={{
                    tabs: chatBrowser.tabs,
                    active: chatBrowser.active,
                    onSelect: onSelectChatBrowserTab,
                    onClose: onCloseChatBrowserTab,
                    onLeave: onLeaveChatBrowser,
                  }}
                />
              </KeptOpen>
              <KeptOpen name="design" open={designViewOpen}>
                <DesignView
                  besideRail={!phone && (projectRailOpen || compactProjectRail)}
                  compactRail={compactRailActive}
                  cwd={projectCwd}
                  onClose={onLeaveDesign}
                  onToggleSidebar={onToggleSidebar}
                  onOpenProvidersSettings={() => openSettings("providers")}
                  onOpenDesignSettings={() => openSettings("design")}
                  titleActions={{
                    onOpenNotes: notesEnabled ? onOpenNotes : undefined,
                    onOpenBrowser: whereItWorks("workspace:browser", openBrowserDialog),
                    onSearch: whereItWorks("footer:search", onOpenSearch),
                  }}
                />
              </KeptOpen>
              <KeptOpen name="space" open={spaceSelection !== null}>
                {keptSpace ? (
                  <SpacesView
                    selection={keptSpace}
                    besideRail={!phone && (projectRailOpen || compactProjectRail)}
                    compactRail={compactRailActive}
                    onClose={onLeaveSpace}
                    onToggleSidebar={onToggleSidebar}
                    onOpenConnectors={onOpenConnectors}
                  />
                ) : null}
              </KeptOpen>
              {settingsOpen ? (
                <SettingsView
                  section={settingsSection}
                  anchor={settingsAnchor}
                  notificationProjectPath={notificationProjectPath}
                  notificationSettingsRequest={notificationSettingsRequest}
                  recents={recents}
                  cwd={sidebarCwd}
                  sessions={sidebarHistory}
                  liveSessions={sessions}
                  onRemoveWorktree={onRemoveWorktree}
                  onCheckWorktreeRemoval={onCheckWorktreeRemoval}
                  onDeleteWorktreeSessions={onDeleteWorktreeSessions}
                  besideRail
                  onClose={onCloseSettings}
                  onSelectSection={onSelectSettingsSection}
                  onOpenSession={onOpenArchivedSession}
                  onArchiveSession={onArchiveHistorySession}
                  onDeleteSession={onDeleteHistorySession}
                  onRestoreProject={onRestoreProject}
                  onDeleteProject={(path) =>
                    onRemoveProject(path, { purgeData: true })
                  }
                  onOpenWhatsNew={onOpenWhatsNew}
                  collapsedProjectRailMode={collapsedProjectRailMode}
                  onCollapsedProjectRailModeChange={setCollapsedProjectRailMode}
                />
              ) : null}
              {!settingsOpen &&
              (searchViewOpen ||
                inboxViewOpen ||
                notesViewOpen ||
                automationsViewOpen ||
                memoryViewOpen ||
                networkViewOpen) ? (
                <VoiceHelpBlob
                  pageId={
                    searchViewOpen
                      ? "search"
                      : inboxViewOpen
                        ? "inbox"
                        : notesViewOpen
                          ? "notes"
                          : automationsViewOpen
                            ? "automations"
                            : memoryViewOpen
                              ? "memory"
                              : "network"
                  }
                  variant="floating"
                />
              ) : null}
            </div>
          </div>
          {/* On every page, as on sessions, across the whole window under the
              sidebar too: the footer also holds the minimized notification
              chips (`decisionFooterSlot.ts`), which otherwise float over a
              page's message box (Chat, a Proxy). Terminals belong to a
              project's sessions, so only the sessions' footer offers them. */}
          {phone ? null : (
            <UsageFooter
              providers={usageProviders}
              session={usageSession}
              project={active?.cwd ?? projectCwd}
              onSelectAccount={onSelectProviderAccount}
              onManageAccounts={() =>
                openSettings("providers", "provider-accounts")
              }
              {...(searchViewOpen ||
              inboxViewOpen ||
              notesViewOpen ||
              automationsViewOpen ||
              memoryViewOpen ||
              networkViewOpen ||
              chatViewOpen ||
              designViewOpen ||
              spaceViewOpen ||
              settingsOpen
                ? {}
                : {
                    terminals: runningTerminals,
                    terminalOpen: runningTerminalOpen,
                    onToggleTerminal: onToggleRunningTerminal,
                    onNewTerminal: looksLikeProject(projectCwd)
                      ? onNewTerminal
                      : undefined,
                    onToggleProjectTerminal: looksLikeProject(projectCwd)
                      ? onToggleProjectTerminal
                      : undefined,
                    projectTerminalActive:
                      !!currentProjectDock &&
                      currentProjectDock.pane.files.length > 0,
                    projectTerminalOpen: !!currentProjectDock?.open,
                  })}
            />
          )}
          {phone ? (
            <PhoneFooter
              active={phoneSurface}
              inboxUnseen={inboxUnseen}
              notesEnabled={notesEnabled}
              onShowSessions={showWorkspace}
              onShowProjects={() => {
                // From any page: in Settings the same drawer holds its sections.
                showWorkspace();
                showProjectsDrawer();
              }}
              onNewSession={() => {
                showWorkspace();
                onNew();
              }}
              onOpenChat={onOpenChat}
              onOpenDesign={onOpenDesign}
              onOpenInbox={onOpenInbox}
              onOpenAutomations={onOpenAutomations}
              onShowFiles={() => showWorkspaceDrawer("files")}
              onShowChanges={() => showWorkspaceDrawer("changes")}
              onToggleTerminal={() => {
                showWorkspace();
                onToggleProjectTerminal();
              }}
              onOpenMemory={onOpenMemory}
              onOpenNotes={onOpenNotes}
              onOpenNetwork={onOpenNetwork}
              onOpenSearch={onOpenSearch}
              onOpenSettings={onOpenSettings}
              liveAgents={liveAgents}
              activeSessionId={active?.id}
              onSelectAgent={(id) => {
                showWorkspace();
                onSelectLiveAgent(id);
              }}
            />
          ) : null}

          {filePickerOpen ? (
            <FilePicker
              key={filePickerResetToken}
              open
              cwd={gitCwd}
              openPaths={openFilePaths}
              initialQuery={filePickerInitialQuery}
              onOpenFile={onOpenFile}
              onRunAction={(id) => {
                if (id === "reload") actions.current.onReload();
                else if (id === "open_browser") openBrowserDialog();
                else if (id === "new_agent_terminal") openTerminalAgentDialog();
              }}
              onClose={() => setFilePickerOpen(false)}
            />
          ) : null}


          {/* An agent's terminal.run_admin, after the guard allowed it
              (`agentTools.ts`): the owner sees the exact command and its
              SHA-256, which `agent_tools.rs` checks again before elevating.
              Closing the card is a Deny; no answer in 2 minutes is too.
              Security review, 2026-10-24: `adminCard` orders it (the agent's
              reason as a labelled quote, the canonical folder, the plain
              warning, the SHA-256 above the command with its line and byte
              counts), and its text was refused earlier if it held bidi,
              zero-width or control characters. */}
          {/* An agent's project.create (`agentTools.ts`): the owner's yes to a
              new project, with its name and place to change. Closing is a No. */}
          {newProjectAsk?.kind === "new" ? (
            <NewProjectDialog request={newProjectAsk.request} onAnswer={newProjectAsk.answer} />
          ) : null}
          {/* An agent's project.open: the owner's yes to a project that exists in a subfolder. */}
          {newProjectAsk?.kind === "open" ? (
            <OpenProjectDialog request={newProjectAsk.request} onAnswer={newProjectAsk.answer} />
          ) : null}
          {/* A folder picked as a project that never can be one (the Desktop...):
              start a session there, or pick a folder inside it. */}
          {refusedFolder ? (
            <RefusedFolderDialog
              folder={refusedFolder.folder}
              place={refusedFolder.place}
              onStartHere={() => {
                setRefusedFolder(null);
                startSessionIn(refusedFolder.folder);
              }}
              onPickSubfolder={() => {
                setRefusedFolder(null);
                void pickSubfolder(refusedFolder.folder);
              }}
              onClose={() => setRefusedFolder(null)}
            />
          ) : null}

          {adminAsk ? (() => {
            const [intro, ...parts] = adminCard(adminAsk.request);
            return (
              <ConfirmDialog
                title="Run as administrator?"
                body={intro.text}
                confirmLabel="Allow"
                cancelLabel="Deny"
                danger
                onConfirm={() => adminAsk.answer(true)}
                onCancel={() => adminAsk.answer(false)}
              >
                {parts.map((part, index) =>
                  part.kind === "quote" ? (
                    <div key={index} className="space-y-1">
                      <div className="text-[11.5px] font-medium text-content/55">{part.label}</div>
                      <blockquote className="whitespace-pre-wrap break-words border-l-2 border-content/20 pl-3 text-[12.5px] italic leading-relaxed text-content/80">
                        {part.text}
                      </blockquote>
                    </div>
                  ) : part.kind === "warning" ? (
                    <p key={index} className="rounded-md bg-amber-400/10 px-3 py-2 text-[12px] leading-relaxed text-amber-700 dark:text-amber-300">
                      {part.text}
                    </p>
                  ) : part.kind === "code" ? (
                    <div key={index} className="space-y-1">
                      <div className="text-[11.5px] font-medium text-content/55">{part.label}</div>
                      <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md bg-content/5 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-content/85">
                        {part.text}
                      </pre>
                    </div>
                  ) : (
                    <p key={index} className="break-all text-[12.5px] leading-relaxed text-content/65">
                      {part.text}
                    </p>
                  ),
                )}
              </ConfirmDialog>
            );
          })() : null}

          {terminalAgentDialogOpen ? (
            <TerminalAgentDialog
              onPick={onNewAgentTerminal}
              onClose={() => setTerminalAgentDialogOpen(false)}
            />
          ) : null}

          {sessionDeleteDialog && (
            <DeleteSessionDialog
              title={sessionDeleteDialog.title}
              unusedWorktree={sessionDeleteDialog.unusedWorktree}
              close={sessionDeleteDialog.close}
              onClose={(choice) => {
                sessionDeleteDialog.resolve(choice);
                setSessionDeleteDialog(undefined);
              }}
            />
          )}
          {/* The one stack every floating notice below renders in
              (`shell/noticeLayer.ts`), on the desktop and on a phone alike. */}
          <NoticeStack />
          <HarnessUpdateNotice />
          <ApprovalToasts
            notices={approvalToasts}
            onFocusSession={onOpenApprovalSession}
            onApproval={onApproval}
            onQuestionReply={onQuestionReply}
            onQuestionInteraction={onQuestionInteraction}
          />
          <IncordCardToasts sessions={sessions} onOpenSession={onOpenApprovalSession} />
          <AgentMailDraftCards />
          <ErrorToasts />
          <GlobalTooltip />
          <WebUnsupportedNotice />
          <PhoneSetup />
          <PermissionSetup />
          <ReminderNotices
            reminders={sessionReminders.due}
            error={sessionReminders.error}
            onOpen={sessionReminders.open}
            onSnooze={sessionReminders.schedule}
            onDismiss={sessionReminders.cancel}
            onRetry={sessionReminders.refresh}
            onOpenSettings={() => openSettings("general", "notifications")}
          />
          {whatsNewVersion ? (
            <WhatsNewDialog
              version={whatsNewVersion}
              onClose={() => setWhatsNewVersion(null)}
            />
          ) : null}
          {providerSignInRequest ? (
            <ProviderSignInDialog
              key={providerSignInRequest.key}
              harness={providerSignInRequest.harness}
              onClose={() => setProviderSignInRequest(null)}
            />
          ) : null}
          <SandboxSetupCard />
        </div>
        <TranscriptPoolOutlet pool={transcriptPool} />
      </OrchestrationWorkers.Provider>
    </OrchestrationActions.Provider>
  );
}
