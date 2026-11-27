// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  startTransition,
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import {
  newDefaultSession,
  type LinkedWorkItem,
  type Session,
} from "../../features/sessions/model/session";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { isPreparingHandoff } from "../../features/sessions/model/handoff";
import { linkedWorkItemFromInboxItem } from "../../features/sessions/model/sessionWorkItem";
import type { InboxItem } from "../../features/inbox/model/githubTasks";
import type { CiRepairRequest } from "../../features/inbox/model/ciRepair";
import { trackCiRepair } from "../../features/inbox/model/ciRepairTracking";
import type { ConnectableInboxSource } from "../../features/inbox/model/inboxFilters";
import {
  looksLikeProject,
  sameProjectPath,
} from "../../features/projects/model/recents";
import {
  loadNotesEnabled,
  saveSettingsSection,
  type SettingsSectionId,
} from "../../features/settings/model/settings";
import {
  saveProjectRailOpen,
  saveSessionSidebarOpen,
  type SidebarTabId,
} from "../../features/settings/model/appearance";
import type { SettingsAnchor } from "../../features/settings/ui/SettingsView";
import type { SpaceSelection } from "../../features/spaces/model/spaces";
import { isPhoneMode } from "../mobile/phoneLayout";
import { confirmReload } from "../model/appLifecycle";
import type { LinkedWorkItemPanelState } from "./useHistorySessionActions";
import type { useSessionLaunch } from "./useSessionLaunch";
import type { useSessionOpening } from "./useSessionOpening";
import type { useWorkspaceNavigation } from "./useWorkspaceNavigation";

/*
 * MOVING BETWEEN PAGES (`App.tsx` Workspace): the sidebar, rail and session
 * list toggles; the file picker and command palette; opening and leaving each
 * page (search, inbox, notes, automations, memory, network, chat, a space)
 * so only one is open; Settings, which remembers the page it was opened over
 * (`settingsReturnViewRef`) and returns to it; the phone footer's workspace
 * and drawers (`mobile/PhoneFooter.tsx`); and opening a session from a page
 * (a linked work item, an inbox session, a CI repair).
 */

type SetFlag = Dispatch<SetStateAction<boolean>>;
type SetCount = Dispatch<SetStateAction<number>>;
type SessionOpening = ReturnType<typeof useSessionOpening>;

/** The page Settings was opened over, which closing it returns to. */
export type SettingsReturnView = {
  search: boolean;
  inbox: boolean;
  notes: boolean;
  automations: boolean;
  memory: boolean;
  network: boolean;
  chat: boolean;
  design?: boolean;
  space: SpaceSelection | null;
};

export type PageNavigationInput = {
  workspaceNavigation: ReturnType<typeof useWorkspaceNavigation>;
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  history: SessionSummary[];
  sessionDefaults: Session | undefined;
  sidebarCwd: string;
  sidebarCwdRef: { readonly current: string };
  setSidebarTab: (tab: SidebarTabId, project?: string) => void;
  ensureOpenSession: SessionOpening["ensureOpenSession"];
  onSelectHistorySession: SessionOpening["onSelectHistorySession"];
  onSubmit: ReturnType<typeof useSessionLaunch>["onSubmit"];
  dirtyFilesRef: { readonly current: Set<string> };
  setProjectRailOpen: SetFlag;
  setSessionSidebarOpen: SetFlag;
  setFilePickerOpen: SetFlag;
  setFilePickerInitialQuery: Dispatch<SetStateAction<string>>;
  setFilePickerResetToken: SetCount;
  setFilesSearchOpen: SetFlag;
  setSearchFocusToken: SetCount;
  setSearchViewFocusToken: SetCount;
  linkedWorkItemPanelRequest: MutableRefObject<number>;
  setLinkedWorkItemPanels: Dispatch<
    SetStateAction<ReadonlyMap<string, LinkedWorkItemPanelState>>
  >;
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
  setSettingsSection: Dispatch<SetStateAction<SettingsSectionId>>;
  setSettingsAnchor: Dispatch<SetStateAction<SettingsAnchor | null>>;
  setNotificationProjectPath: Dispatch<SetStateAction<string | null>>;
  setNotificationSettingsRequest: SetCount;
  settingsReturnViewRef: MutableRefObject<SettingsReturnView>;
  settingsOpenRef: { readonly current: boolean };
  searchViewOpenRef: { readonly current: boolean };
  inboxViewOpenRef: { readonly current: boolean };
  notesViewOpenRef: { readonly current: boolean };
  automationsViewOpenRef: { readonly current: boolean };
  memoryViewOpenRef: { readonly current: boolean };
  networkViewOpenRef: { readonly current: boolean };
  chatViewOpenRef: { readonly current: boolean };
  designViewOpenRef?: { readonly current: boolean };
  spaceSelectionRef: { readonly current: SpaceSelection | null };
};

export function usePageNavigation(input: PageNavigationInput) {
  const {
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
    setDesignViewOpen: externalSetDesignViewOpen,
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
    designViewOpenRef: externalDesignViewOpenRef,
    spaceSelectionRef,
  } = input;

  const [localDesignViewOpen, setLocalDesignViewOpen] = useState(false);
  const localDesignViewOpenRef = useRef(localDesignViewOpen);
  localDesignViewOpenRef.current = localDesignViewOpen;
  const setDesignViewOpen = externalSetDesignViewOpen ?? setLocalDesignViewOpen;
  const designViewOpenRef = externalDesignViewOpenRef ?? localDesignViewOpenRef;
  const designViewOpen = designViewOpenRef.current;

  /**
   * Whether Notes was last opened from the Chat tab: its new notes are kept
   * in the Chat window's open group, not the open project (`NotesView`
   * fromChat). Set by `onOpenNotes`.
   */
  const [notesFromChat, setNotesFromChat] = useState(false);

  const onToggleSidebar = useCallback(() => {
    setProjectRailOpen((open) => {
      const next = !open;
      if (!isPhoneMode()) saveProjectRailOpen(next);
      return next;
    });
  }, []);

  const onToggleSessionSidebar = useCallback(() => {
    setSessionSidebarOpen((open) => {
      const next = !open;
      if (!isPhoneMode()) saveSessionSidebarOpen(next);
      return next;
    });
  }, []);

  const onToggleProjectRail = useCallback(() => {
    setProjectRailOpen((open) => {
      const next = !open;
      if (!isPhoneMode()) saveProjectRailOpen(next);
      return next;
    });
  }, []);

  const onGoToFile = useCallback(() => {
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setMemoryViewOpen(false);
    setNetworkViewOpen(false);
    setChatViewOpen(false);
    setDesignViewOpen(false);
    setSpaceSelection(null);
    setFilePickerInitialQuery("");
    setFilePickerResetToken((token) => token + 1);
    setFilePickerOpen(true);
  }, []);
  const onOpenCommandPalette = useCallback(() => {
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setMemoryViewOpen(false);
    setNetworkViewOpen(false);
    setChatViewOpen(false);
    setDesignViewOpen(false);
    setSpaceSelection(null);
    setFilePickerInitialQuery(">");
    setFilePickerResetToken((token) => token + 1);
    setFilePickerOpen(true);
  }, []);
  const onReload = useCallback(() => {
    void (async () => {
      if (!(await confirmReload(dirtyFilesRef.current.size > 0))) return;
      window.location.reload();
    })();
  }, []);

  const onFindInProject = useCallback(() => {
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setMemoryViewOpen(false);
    setNetworkViewOpen(false);
    setChatViewOpen(false);
    setDesignViewOpen(false);
    setSpaceSelection(null);
    setSidebarTab("files");
    setFilesSearchOpen(true);
    setSearchFocusToken((token) => token + 1);
  }, []);

  const onOpenSearch = useCallback(() => {
    workspaceNavigation.cancel();
    startTransition(() => {
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setMemoryViewOpen(false);
      setNetworkViewOpen(false);
      setChatViewOpen(false);
      setDesignViewOpen(false);
      setSpaceSelection(null);
      setSearchViewOpen(true);
      setSearchViewFocusToken((token) => token + 1);
    });
  }, []);

  const onLeaveSearch = useCallback(() => {
    setSearchViewOpen(false);
  }, []);

  const onOpenInbox = useCallback(() => {
    workspaceNavigation.cancel();
    startTransition(() => {
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setSearchViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setMemoryViewOpen(false);
      setNetworkViewOpen(false);
      setChatViewOpen(false);
      setDesignViewOpen(false);
      setSpaceSelection(null);
      setInboxViewOpen(true);
    });
  }, []);

  const onOpenLinkedWorkItem = useCallback(
    (item: LinkedWorkItem, sessionId: string) => {
      const request = linkedWorkItemPanelRequest.current + 1;
      linkedWorkItemPanelRequest.current = request;
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setSearchViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setMemoryViewOpen(false);
      setNetworkViewOpen(false);
      setChatViewOpen(false);
      setDesignViewOpen(false);
      setSpaceSelection(null);
      setInboxViewOpen(false);
      const cwd =
        sessionsRef.current.find((session) => session.id === sessionId)?.cwd ??
        history.find((session) => session.id === sessionId)?.cwd ??
        sidebarCwd;
      void onSelectHistorySession(sessionId).then(() => {
        if (linkedWorkItemPanelRequest.current !== request) return;
        if (!sessionsRef.current.some((session) => session.id === sessionId)) {
          return;
        }
        setLinkedWorkItemPanels((current) => {
          const next = new Map(current);
          // Reinsert the panel so it wins if this workspace tab contains
          // multiple sessions with remembered panels.
          next.delete(sessionId);
          next.set(sessionId, { item, sessionId, cwd });
          return next;
        });
      });
    },
    [history, onSelectHistorySession, sidebarCwd],
  );

  const onLeaveInbox = useCallback(() => {
    setInboxViewOpen(false);
  }, []);

  const onOpenInboxSession = useCallback(
    (sessionId: string) => {
      setInboxViewOpen(false);
      const cwd =
        sessionsRef.current.find((session) => session.id === sessionId)?.cwd ??
        history.find((session) => session.id === sessionId)?.cwd;
      setSidebarTab("sessions", cwd);
      void onSelectHistorySession(sessionId);
    },
    [history, onSelectHistorySession],
  );

  const onRepairChecks = useCallback(
    async (
      item: InboxItem,
      request: CiRepairRequest,
      sessionId?: string,
    ) => {
      const cwd = item.projectPath;
      if (!cwd) throw new Error("Choose a local project for this PR first.");
      let session = sessionId ? await ensureOpenSession(sessionId) : undefined;
      if (
        sessionId &&
        (!session ||
          session.inboxAsk ||
          session.orchestrationLeadId ||
          !sameProjectPath(session.cwd, cwd))
      ) {
        throw new Error("Choose a chat from this project.");
      }
      if (
        session &&
        (session.busy || session.pendingSwitch || isPreparingHandoff(session))
      ) {
        throw new Error(
          "This chat is busy. Choose another chat or start a new one.",
        );
      }
      if (!session) {
        session = {
          ...newDefaultSession(cwd, sessionDefaults?.runtimeMode),
          title: `Fix CI #${item.number}: ${item.title}`,
          linkedWorkItem: linkedWorkItemFromInboxItem(item) ?? undefined,
        };
        const next = [...sessionsRef.current, session];
        sessionsRef.current = next;
        setSessions(next);
      }
      const repairSessionId = session.id;
      trackCiRepair(cwd, request, repairSessionId, (settle) =>
        onSubmit(repairSessionId, request.text, [], {
          ciRepair: request,
          noteCard: undefined,
          handoffCard: undefined,
          onSettled: (outcome) => settle(outcome.status),
        }),
      );
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setSearchViewOpen(false);
      setSidebarTab("sessions", cwd);
      await onSelectHistorySession(session.id);
    },
    [
      ensureOpenSession,
      onSubmit,
      onSelectHistorySession,
      sessionDefaults?.runtimeMode,
    ],
  );

  const onOpenNotes = useCallback(() => {
    workspaceNavigation.cancel();
    if (!loadNotesEnabled()) return;
    // Read before the Chat/Design tab closes below: a note made now is kept in its group.
    const fromChat = chatViewOpenRef.current || designViewOpenRef.current;
    startTransition(() => {
      setNotesFromChat(fromChat);
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setAutomationsViewOpen(false);
      setMemoryViewOpen(false);
      setNetworkViewOpen(false);
      setChatViewOpen(false);
      setDesignViewOpen(false);
      setSpaceSelection(null);
      setNotesViewOpen(true);
    });
  }, []);

  const onLeaveNotes = useCallback(() => {
    setNotesViewOpen(false);
  }, []);

  const onOpenAutomations = useCallback(() => {
    workspaceNavigation.cancel();
    startTransition(() => {
      setFilePickerOpen(false);
      setSettingsOpen(false);
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setMemoryViewOpen(false);
      setNetworkViewOpen(false);
      setChatViewOpen(false);
      setDesignViewOpen(false);
      setSpaceSelection(null);
      setAutomationsViewOpen(true);
    });
  }, []);

  const onLeaveAutomations = useCallback(() => {
    setAutomationsViewOpen(false);
  }, []);

  const onOpenMemory = useCallback(() => {
    setFilePickerOpen(false);
    setSettingsOpen(false);
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setNetworkViewOpen(false);
    setChatViewOpen(false);
    setDesignViewOpen(false);
    setSpaceSelection(null);
    setMemoryViewOpen(true);
  }, []);

  const onLeaveMemory = useCallback(() => {
    setMemoryViewOpen(false);
  }, []);

  const onOpenNetwork = useCallback(() => {
    setFilePickerOpen(false);
    setSettingsOpen(false);
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setMemoryViewOpen(false);
    setChatViewOpen(false);
    setDesignViewOpen(false);
    setSpaceSelection(null);
    setNetworkViewOpen(true);
  }, []);

  const onLeaveNetwork = useCallback(() => {
    setNetworkViewOpen(false);
  }, []);

  const onOpenChat = useCallback(() => {
    setFilePickerOpen(false);
    setSettingsOpen(false);
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setMemoryViewOpen(false);
    setNetworkViewOpen(false);
    setDesignViewOpen(false);
    setSpaceSelection(null);
    setChatViewOpen(true);
  }, []);

  const onLeaveChat = useCallback(() => {
    setChatViewOpen(false);
  }, []);

  const onOpenDesign = useCallback(() => {
    setFilePickerOpen(false);
    setSettingsOpen(false);
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setMemoryViewOpen(false);
    setNetworkViewOpen(false);
    setChatViewOpen(false);
    setSpaceSelection(null);
    setDesignViewOpen(true);
  }, []);

  const onLeaveDesign = useCallback(() => {
    setDesignViewOpen(false);
  }, []);

  const onOpenSpace = useCallback((selection: SpaceSelection) => {
    setFilePickerOpen(false);
    setSettingsOpen(false);
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setMemoryViewOpen(false);
    setNetworkViewOpen(false);
    setChatViewOpen(false);
    setDesignViewOpen(false);
    setSpaceSelection(selection);
  }, []);

  const onLeaveSpace = useCallback(() => {
    setSpaceSelection(null);
  }, []);

  const openSettings = useCallback(
    (section?: SettingsSectionId, anchor?: SettingsAnchor) => {
      workspaceNavigation.cancel();
      if (!settingsOpenRef.current) {
        settingsReturnViewRef.current = {
          search: searchViewOpenRef.current,
          inbox: inboxViewOpenRef.current,
          notes: notesViewOpenRef.current,
          automations: automationsViewOpenRef.current,
          memory: memoryViewOpenRef.current,
          network: networkViewOpenRef.current,
          chat: chatViewOpenRef.current,
          design: designViewOpenRef.current,
          space: spaceSelectionRef.current,
        };
      }
      startTransition(() => {
        setFilePickerOpen(false);
        setSearchViewOpen(false);
        setInboxViewOpen(false);
        setNotesViewOpen(false);
        setAutomationsViewOpen(false);
        setMemoryViewOpen(false);
        setNetworkViewOpen(false);
        setChatViewOpen(false);
        setDesignViewOpen(false);
        setSpaceSelection(null);
        if (section) {
          setSettingsSection(section);
          saveSettingsSection(section);
        }
        setSettingsAnchor(anchor ?? null);
        setNotificationProjectPath(null);
        setSettingsOpen(true);
      });
    },
    [],
  );

  const onOpenSettings = useCallback(() => openSettings(), [openSettings]);
  const onManageCompanies = useCallback(
    () => openSettings("companies"),
    [openSettings],
  );
  const onOpenConnectors = useCallback(
    () => openSettings("connectors"),
    [openSettings],
  );

  const onOpenNotificationSettings = useCallback(
    (path?: string) => {
      openSettings("inbox", "project-notifications");
      setNotificationProjectPath(path ?? null);
      setNotificationSettingsRequest((request) => request + 1);
    },
    [openSettings],
  );

  const onOpenInboxIntegrations = useCallback(
    (source: ConnectableInboxSource) => openSettings("inbox", source),
    [openSettings],
  );

  const onCloseSettings = useCallback(() => {
    const returnView = settingsReturnViewRef.current;
    setSearchViewOpen(returnView.search);
    setInboxViewOpen(returnView.inbox);
    setNotesViewOpen(returnView.notes && loadNotesEnabled());
    setAutomationsViewOpen(returnView.automations);
    setMemoryViewOpen(returnView.memory);
    setNetworkViewOpen(returnView.network);
    setChatViewOpen(returnView.chat);
    setDesignViewOpen(Boolean(returnView.design));
    setSpaceSelection(returnView.space);
    setSettingsOpen(false);
    // On a phone Settings is left from its drawer (ProjectRail SettingsNav's
    // back); that drawer must close with it, or the page behind comes back
    // with the project menu still over it. Only the footer menu stays.
    if (isPhoneMode()) {
      setProjectRailOpen(false);
      setSessionSidebarOpen(false);
    }
  }, []);

  const onSelectSettingsSection = useCallback((section: SettingsSectionId) => {
    setSettingsSection(section);
    saveSettingsSection(section);
  }, []);

  /** Phone footer (`mobile/PhoneFooter.tsx`): the workspace again, from any page. */
  const showWorkspace = useCallback(() => {
    setFilePickerOpen(false);
    setSettingsOpen(false);
    setSearchViewOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setMemoryViewOpen(false);
    setNetworkViewOpen(false);
    setChatViewOpen(false);
    setDesignViewOpen(false);
    setSpaceSelection(null);
  }, []);

  /** Phone footer: the project rail as a drawer (projects, or settings' sections). */
  const showProjectsDrawer = useCallback(() => {
    setSessionSidebarOpen(false);
    setProjectRailOpen(true);
  }, []);

  /**
   * Phone footer: the workspace with its sidebar drawn over it on `tab`.
   * Without a project there is no sidebar yet, so the projects come first.
   */
  const showWorkspaceDrawer = useCallback(
    (tab: SidebarTabId) => {
      showWorkspace();
      if (!looksLikeProject(sidebarCwdRef.current)) {
        showProjectsDrawer();
        return;
      }
      setSidebarTab(tab);
      setProjectRailOpen(false);
      setSessionSidebarOpen(true);
    },
    [setSidebarTab, showProjectsDrawer, showWorkspace],
  );

  return {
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
    designViewOpen,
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
  };
}
