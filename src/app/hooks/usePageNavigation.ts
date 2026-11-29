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

function closeAllPageViews(
  input: PageNavigationInput,
  setDesignViewOpen: SetFlag,
  closeOverlays = false,
): void {
  if (closeOverlays) {
    input.setFilePickerOpen(false);
    input.setSettingsOpen(false);
  }
  input.setSearchViewOpen(false);
  input.setInboxViewOpen(false);
  input.setNotesViewOpen(false);
  input.setAutomationsViewOpen(false);
  input.setMemoryViewOpen(false);
  input.setNetworkViewOpen(false);
  input.setChatViewOpen(false);
  setDesignViewOpen(false);
  input.setSpaceSelection(null);
}

async function runCiRepairChecks(
  input: PageNavigationInput,
  item: InboxItem,
  request: CiRepairRequest,
  sessionId?: string,
): Promise<void> {
  const cwd = item.projectPath;
  if (!cwd) throw new Error("Choose a local project for this PR first.");
  let session = sessionId ? await input.ensureOpenSession(sessionId) : undefined;
  const invalidExisting =
    sessionId &&
    (!session ||
      session.inboxAsk ||
      session.orchestrationLeadId ||
      !sameProjectPath(session.cwd, cwd));
  if (invalidExisting) throw new Error("Choose a chat from this project.");
  if (session && (session.busy || session.pendingSwitch || isPreparingHandoff(session))) {
    throw new Error("This chat is busy. Choose another chat or start a new one.");
  }
  if (!session) {
    session = {
      ...newDefaultSession(cwd, input.sessionDefaults?.runtimeMode),
      title: `Fix CI #${item.number}: ${item.title}`,
      linkedWorkItem: linkedWorkItemFromInboxItem(item) ?? undefined,
    };
    const next = [...input.sessionsRef.current, session];
    input.sessionsRef.current = next;
    input.setSessions(next);
  }
  const repairSessionId = session.id;
  trackCiRepair(cwd, request, repairSessionId, (settle) =>
    input.onSubmit(repairSessionId, request.text, [], {
      ciRepair: request,
      noteCard: undefined,
      handoffCard: undefined,
      onSettled: (outcome) => settle(outcome.status),
    }),
  );
  input.setInboxViewOpen(false);
  input.setNotesViewOpen(false);
  input.setSearchViewOpen(false);
  input.setSidebarTab("sessions", cwd);
  await input.onSelectHistorySession(session.id);
}

function useSidebarAndPickerNavigation(
  input: PageNavigationInput,
  setDesignViewOpen: SetFlag,
) {
  const { setProjectRailOpen, setSessionSidebarOpen, setSidebarTab } = input;
  const toggleRail = () => {
    setProjectRailOpen((open) => {
      const next = !open;
      if (!isPhoneMode()) saveProjectRailOpen(next);
      return next;
    });
  };
  const onToggleSidebar = useCallback(toggleRail, []);
  const onToggleProjectRail = useCallback(toggleRail, []);
  const onToggleSessionSidebar = useCallback(() => {
    setSessionSidebarOpen((open) => {
      const next = !open;
      if (!isPhoneMode()) saveSessionSidebarOpen(next);
      return next;
    });
  }, []);
  const openPicker = (query: string) => {
    closeAllPageViews(input, setDesignViewOpen);
    input.setFilePickerInitialQuery(query);
    input.setFilePickerResetToken((token) => token + 1);
    input.setFilePickerOpen(true);
  };
  const onGoToFile = useCallback(() => openPicker(""), []);
  const onOpenCommandPalette = useCallback(() => openPicker(">"), []);
  const onReload = useCallback(() => {
    void (async () => {
      if (!(await confirmReload(input.dirtyFilesRef.current.size > 0))) return;
      window.location.reload();
    })();
  }, []);
  const onFindInProject = useCallback(() => {
    closeAllPageViews(input, setDesignViewOpen);
    setSidebarTab("files");
    input.setFilesSearchOpen(true);
    input.setSearchFocusToken((token) => token + 1);
  }, []);
  const showWorkspace = useCallback(() => {
    closeAllPageViews(input, setDesignViewOpen, true);
  }, []);
  const showProjectsDrawer = useCallback(() => {
    setSessionSidebarOpen(false);
    setProjectRailOpen(true);
  }, []);
  const showWorkspaceDrawer = useCallback(
    (tab: SidebarTabId) => {
      showWorkspace();
      if (!looksLikeProject(input.sidebarCwdRef.current)) {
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
    showWorkspace,
    showProjectsDrawer,
    showWorkspaceDrawer,
  };
}

function usePrimarySurfaceNavigation(
  input: PageNavigationInput,
  setDesignViewOpen: SetFlag,
  designViewOpenRef: { readonly current: boolean },
) {
  const [notesFromChat, setNotesFromChat] = useState(false);

  const onOpenSearch = useCallback(() => {
    input.workspaceNavigation.cancel();
    startTransition(() => {
      closeAllPageViews(input, setDesignViewOpen, true);
      input.setSearchViewOpen(true);
      input.setSearchViewFocusToken((token) => token + 1);
    });
  }, []);
  const onLeaveSearch = useCallback(() => input.setSearchViewOpen(false), []);

  const onOpenInbox = useCallback(() => {
    input.workspaceNavigation.cancel();
    startTransition(() => {
      closeAllPageViews(input, setDesignViewOpen, true);
      input.setInboxViewOpen(true);
    });
  }, []);
  const onLeaveInbox = useCallback(() => input.setInboxViewOpen(false), []);

  const onOpenNotes = useCallback(() => {
    input.workspaceNavigation.cancel();
    if (!loadNotesEnabled()) return;
    // Read before the Chat/Design tab closes below: a note made now is kept in its group.
    const fromChat = input.chatViewOpenRef.current || designViewOpenRef.current;
    startTransition(() => {
      setNotesFromChat(fromChat);
      closeAllPageViews(input, setDesignViewOpen, true);
      input.setNotesViewOpen(true);
    });
  }, []);
  const onLeaveNotes = useCallback(() => input.setNotesViewOpen(false), []);

  const onOpenAutomations = useCallback(() => {
    input.workspaceNavigation.cancel();
    startTransition(() => {
      closeAllPageViews(input, setDesignViewOpen, true);
      input.setAutomationsViewOpen(true);
    });
  }, []);
  const onLeaveAutomations = useCallback(() => input.setAutomationsViewOpen(false), []);

  return {
    onOpenSearch,
    onLeaveSearch,
    onOpenInbox,
    onLeaveInbox,
    onOpenNotes,
    onLeaveNotes,
    notesFromChat,
    onOpenAutomations,
    onLeaveAutomations,
  };
}

function useSecondarySurfaceNavigation(
  input: PageNavigationInput,
  setDesignViewOpen: SetFlag,
) {
  const onOpenMemory = useCallback(() => {
    closeAllPageViews(input, setDesignViewOpen, true);
    input.setMemoryViewOpen(true);
  }, []);
  const onLeaveMemory = useCallback(() => input.setMemoryViewOpen(false), []);

  const onOpenNetwork = useCallback(() => {
    closeAllPageViews(input, setDesignViewOpen, true);
    input.setNetworkViewOpen(true);
  }, []);
  const onLeaveNetwork = useCallback(() => input.setNetworkViewOpen(false), []);

  const onOpenChat = useCallback(() => {
    closeAllPageViews(input, setDesignViewOpen, true);
    input.setChatViewOpen(true);
  }, []);
  const onLeaveChat = useCallback(() => input.setChatViewOpen(false), []);

  const onOpenDesign = useCallback(() => {
    closeAllPageViews(input, setDesignViewOpen, true);
    setDesignViewOpen(true);
  }, []);
  const onLeaveDesign = useCallback(() => setDesignViewOpen(false), []);

  const onOpenSpace = useCallback((selection: SpaceSelection) => {
    closeAllPageViews(input, setDesignViewOpen, true);
    input.setSpaceSelection(selection);
  }, []);
  const onLeaveSpace = useCallback(() => input.setSpaceSelection(null), []);

  return {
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
  };
}

function useInboxSessionNavigation(
  input: PageNavigationInput,
  setDesignViewOpen: SetFlag,
) {
  const { history, onSelectHistorySession, sidebarCwd } = input;

  const onOpenLinkedWorkItem = useCallback(
    (item: LinkedWorkItem, sessionId: string) => {
      const request = input.linkedWorkItemPanelRequest.current + 1;
      input.linkedWorkItemPanelRequest.current = request;
      closeAllPageViews(input, setDesignViewOpen, true);
      const cwd =
        input.sessionsRef.current.find((session) => session.id === sessionId)?.cwd ??
        history.find((session) => session.id === sessionId)?.cwd ??
        sidebarCwd;
      void onSelectHistorySession(sessionId).then(() => {
        if (input.linkedWorkItemPanelRequest.current !== request) return;
        if (!input.sessionsRef.current.some((session) => session.id === sessionId)) return;
        input.setLinkedWorkItemPanels((current) => {
          const next = new Map(current);
          next.delete(sessionId);
          next.set(sessionId, { item, sessionId, cwd });
          return next;
        });
      });
    },
    [history, onSelectHistorySession, sidebarCwd],
  );

  const onOpenInboxSession = useCallback(
    (sessionId: string) => {
      input.setInboxViewOpen(false);
      const cwd =
        input.sessionsRef.current.find((session) => session.id === sessionId)?.cwd ??
        history.find((session) => session.id === sessionId)?.cwd;
      input.setSidebarTab("sessions", cwd);
      void onSelectHistorySession(sessionId);
    },
    [history, onSelectHistorySession],
  );

  const onRepairChecks = useCallback(
    (item: InboxItem, request: CiRepairRequest, sessionId?: string) =>
      runCiRepairChecks(input, item, request, sessionId),
    [
      input.ensureOpenSession,
      input.onSubmit,
      onSelectHistorySession,
      input.sessionDefaults?.runtimeMode,
    ],
  );

  return { onOpenLinkedWorkItem, onOpenInboxSession, onRepairChecks };
}

function useSettingsNavigation(
  input: PageNavigationInput,
  setDesignViewOpen: SetFlag,
  designViewOpenRef: { readonly current: boolean },
) {
  const openSettings = useCallback(
    (section?: SettingsSectionId, anchor?: SettingsAnchor) => {
      input.workspaceNavigation.cancel();
      if (!input.settingsOpenRef.current) {
        input.settingsReturnViewRef.current = {
          search: input.searchViewOpenRef.current,
          inbox: input.inboxViewOpenRef.current,
          notes: input.notesViewOpenRef.current,
          automations: input.automationsViewOpenRef.current,
          memory: input.memoryViewOpenRef.current,
          network: input.networkViewOpenRef.current,
          chat: input.chatViewOpenRef.current,
          design: designViewOpenRef.current,
          space: input.spaceSelectionRef.current,
        };
      }
      startTransition(() => {
        input.setFilePickerOpen(false);
        closeAllPageViews(input, setDesignViewOpen);
        if (section) {
          input.setSettingsSection(section);
          saveSettingsSection(section);
        }
        input.setSettingsAnchor(anchor ?? null);
        input.setNotificationProjectPath(null);
        input.setSettingsOpen(true);
      });
    },
    [],
  );

  const onOpenSettings = useCallback(() => openSettings(), [openSettings]);
  const onManageCompanies = useCallback(() => openSettings("companies"), [openSettings]);
  const onOpenConnectors = useCallback(() => openSettings("connectors"), [openSettings]);
  const onOpenNotificationSettings = useCallback(
    (path?: string) => {
      openSettings("inbox", "project-notifications");
      input.setNotificationProjectPath(path ?? null);
      input.setNotificationSettingsRequest((request) => request + 1);
    },
    [openSettings],
  );
  const onOpenInboxIntegrations = useCallback(
    (source: ConnectableInboxSource) => openSettings("inbox", source),
    [openSettings],
  );
  const onCloseSettings = useCallback(() => {
    const returnView = input.settingsReturnViewRef.current;
    input.setSearchViewOpen(returnView.search);
    input.setInboxViewOpen(returnView.inbox);
    input.setNotesViewOpen(returnView.notes && loadNotesEnabled());
    input.setAutomationsViewOpen(returnView.automations);
    input.setMemoryViewOpen(returnView.memory);
    input.setNetworkViewOpen(returnView.network);
    input.setChatViewOpen(returnView.chat);
    setDesignViewOpen(Boolean(returnView.design));
    input.setSpaceSelection(returnView.space);
    input.setSettingsOpen(false);
    if (isPhoneMode()) {
      input.setProjectRailOpen(false);
      input.setSessionSidebarOpen(false);
    }
  }, []);
  const onSelectSettingsSection = useCallback((section: SettingsSectionId) => {
    input.setSettingsSection(section);
    saveSettingsSection(section);
  }, []);

  return {
    openSettings,
    onOpenSettings,
    onManageCompanies,
    onOpenConnectors,
    onOpenNotificationSettings,
    onOpenInboxIntegrations,
    onCloseSettings,
    onSelectSettingsSection,
  };
}

export function usePageNavigation(input: PageNavigationInput) {
  const [localDesignViewOpen, setLocalDesignViewOpen] = useState(false);
  const localDesignViewOpenRef = useRef(localDesignViewOpen);
  localDesignViewOpenRef.current = localDesignViewOpen;
  const setDesignViewOpen = input.setDesignViewOpen ?? setLocalDesignViewOpen;
  const designViewOpenRef = input.designViewOpenRef ?? localDesignViewOpenRef;

  const sidebarAndPicker = useSidebarAndPickerNavigation(input, setDesignViewOpen);
  const primarySurfaces = usePrimarySurfaceNavigation(
    input,
    setDesignViewOpen,
    designViewOpenRef,
  );
  const secondarySurfaces = useSecondarySurfaceNavigation(input, setDesignViewOpen);
  const inboxNav = useInboxSessionNavigation(input, setDesignViewOpen);
  const settingsNav = useSettingsNavigation(
    input,
    setDesignViewOpen,
    designViewOpenRef,
  );

  return {
    ...sidebarAndPicker,
    ...primarySurfaces,
    ...secondarySurfaces,
    ...inboxNav,
    ...settingsNav,
    designViewOpen: designViewOpenRef.current,
  };
}
