// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, type Dispatch, type SetStateAction } from "react";
import { isPhoneMode } from "../mobile/phoneLayout";
import type { SpaceSelection } from "../../features/spaces/model/spaces";
import type { useSessionOpening } from "./useSessionOpening";
import type { useTabNavigation } from "./useTabNavigation";

/*
 * THE RAIL'S BACK AND FORWARD (`App.tsx` Workspace): back closes the open
 * page (settings, search, inbox, notes, automations, memory, network, chat,
 * a space) before stepping back through visited tabs; forward closes them all
 * and steps forward (`useTabNavigation.ts` onVisitBack / onVisitForward).
 * Also the phone drawers and opening an archived session from settings.
 */

type SetFlag = Dispatch<SetStateAction<boolean>>;
type TabNavigation = ReturnType<typeof useTabNavigation>;

export type RailHistoryInput = {
  setProjectRailOpen: SetFlag;
  setSessionSidebarOpen: SetFlag;
  settingsOpen: boolean;
  setSettingsOpen: SetFlag;
  onCloseSettings: () => void;
  onSelectHistorySession: ReturnType<
    typeof useSessionOpening
  >["onSelectHistorySession"];
  searchViewOpen: boolean;
  setSearchViewOpen: SetFlag;
  inboxViewOpen: boolean;
  setInboxViewOpen: SetFlag;
  notesViewOpen: boolean;
  setNotesViewOpen: SetFlag;
  automationsViewOpen: boolean;
  setAutomationsViewOpen: SetFlag;
  memoryViewOpen: boolean;
  setMemoryViewOpen: SetFlag;
  networkViewOpen: boolean;
  setNetworkViewOpen: SetFlag;
  chatViewOpen: boolean;
  setChatViewOpen: SetFlag;
  designViewOpen?: boolean;
  setDesignViewOpen?: SetFlag;
  spaceSelection: SpaceSelection | null;
  setSpaceSelection: Dispatch<SetStateAction<SpaceSelection | null>>;
  onVisitBack: TabNavigation["onVisitBack"];
  onVisitForward: TabNavigation["onVisitForward"];
};

export function useRailHistory(input: RailHistoryInput) {
  const {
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
    designViewOpen = false,
    setDesignViewOpen,
    spaceSelection,
    setSpaceSelection,
    onVisitBack,
    onVisitForward,
  } = input;

  const closePhoneDrawers = useCallback(() => {
    setProjectRailOpen(false);
    setSessionSidebarOpen(false);
  }, []);

  const onOpenArchivedSession = useCallback(
    (sessionId: string) => {
      setSettingsOpen(false);
      void onSelectHistorySession(sessionId);
    },
    [onSelectHistorySession],
  );

  const onRailBack = useCallback(() => {
    // On a phone, back leaves the page with only its footer menu. The drawer
    // the back was pressed in stayed open: the close-on-page-change effect
    // below only closes it on the way away from the workspace, not back to it.
    if (isPhoneMode()) closePhoneDrawers();
    if (settingsOpen) {
      onCloseSettings();
      return;
    }
    if (searchViewOpen) {
      setSearchViewOpen(false);
      return;
    }
    if (inboxViewOpen) {
      setInboxViewOpen(false);
      return;
    }
    if (notesViewOpen) {
      setNotesViewOpen(false);
      return;
    }
    if (automationsViewOpen) {
      setAutomationsViewOpen(false);
      return;
    }
    if (memoryViewOpen) {
      setMemoryViewOpen(false);
      return;
    }
    if (networkViewOpen) {
      setNetworkViewOpen(false);
      return;
    }
    if (chatViewOpen) {
      setChatViewOpen(false);
      return;
    }
    if (designViewOpen) {
      setDesignViewOpen?.(false);
      return;
    }
    if (spaceSelection) {
      setSpaceSelection(null);
      return;
    }
    onVisitBack();
  }, [
    closePhoneDrawers,
    onCloseSettings,
    onVisitBack,
    searchViewOpen,
    settingsOpen,
    inboxViewOpen,
    notesViewOpen,
    automationsViewOpen,
    memoryViewOpen,
    networkViewOpen,
    chatViewOpen,
    designViewOpen,
    setDesignViewOpen,
    spaceSelection,
  ]);

  const onRailForward = useCallback(() => {
    setSearchViewOpen(false);
    setSettingsOpen(false);
    setInboxViewOpen(false);
    setNotesViewOpen(false);
    setAutomationsViewOpen(false);
    setMemoryViewOpen(false);
    setNetworkViewOpen(false);
    setChatViewOpen(false);
    setDesignViewOpen?.(false);
    setSpaceSelection(null);
    onVisitForward();
  }, [onVisitForward, setDesignViewOpen]);

  return { closePhoneDrawers, onOpenArchivedSession, onRailBack, onRailForward };
}
