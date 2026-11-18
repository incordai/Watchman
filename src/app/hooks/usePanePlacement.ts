// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { newDefaultSession, type Session } from "../../features/sessions/model/session";
import {
  leafIds,
  type PaneEdge,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import {
  applyPlaceSessionOnPane,
  applyPlaceTabOnPane,
} from "../../features/workspace/model/workspaceTabGroups";
import { isBlankSession } from "../../features/projects/model/projectReturn";
import { forgetHarnessSession } from "../../integrations/harness";
import type { useSessionOpening } from "./useSessionOpening";

/*
 * DROPPING A SESSION OR A TAB ONTO A PANE (`App.tsx` Workspace): a session
 * dragged from the list, or a whole tab, lands beside the target pane on the
 * edge it was dropped on (`workspaceTabGroups.ts` applyPlaceSessionOnPane,
 * applyPlaceTabOnPane). A blank target session is replaced, not split, and
 * its provider session is forgotten.
 */

type SetFlag = Dispatch<SetStateAction<boolean>>;

export type PanePlacementInput = {
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  setActiveTabId: (id: string) => void;
  ensureOpenSession: ReturnType<typeof useSessionOpening>["ensureOpenSession"];
  lastPersisted: MutableRefObject<Map<string, string>>;
  tabCloseScope: Parameters<typeof applyPlaceSessionOnPane>[0]["scope"];
  projectCwdRef: MutableRefObject<string>;
  setProjectTerminalFocused: SetFlag;
  setComposerFocused: SetFlag;
};

export function usePanePlacement(input: PanePlacementInput) {
  const {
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
  } = input;

  const onPlaceSessionOnPane = useCallback(
    async (sessionId: string, targetId: string, edge: PaneEdge) => {
      if (sessionId === targetId) return;
      const targetTab = tabsRef.current.find((tab) =>
        leafIds(tab.layout).includes(targetId),
      );
      if (!targetTab) return;

      const alreadyHere = leafIds(targetTab.layout).includes(sessionId);
      if (!alreadyHere) {
        const session = await ensureOpenSession(sessionId);
        if (!session) return;
      }

      const tab = tabsRef.current.find((entry) => entry.id === targetTab.id);
      if (!tab || !leafIds(tab.layout).includes(targetId)) return;

      const replaceTarget =
        !leafIds(tab.layout).includes(sessionId) &&
        isBlankSession(
          sessionsRef.current.find((entry) => entry.id === targetId),
        );

      if (replaceTarget) {
        lastPersisted.current.delete(targetId);
        const blank = sessionsRef.current.find(
          (entry) => entry.id === targetId,
        );
        if (blank) void forgetHarnessSession(blank.harness, targetId);
      }

      const result = applyPlaceSessionOnPane({
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        sessionId,
        targetId,
        edge,
        replaceTarget,
        scope: tabCloseScope,
        createReplacement: (seed) =>
          newDefaultSession(
            seed?.cwd ?? projectCwdRef.current,
            seed?.runtimeMode,
          ),
      });
      if (!result) return;

      sessionsRef.current = result.sessions;
      tabsRef.current = result.tabs;
      setSessions(result.sessions);
      setTabs(result.tabs);
      setActiveTabId(result.activeTabId);
      setProjectTerminalFocused(false);
      setComposerFocused(true);
    },
    [ensureOpenSession, tabCloseScope],
  );

  const onPlaceTabOnPane = useCallback(
    (sourceTabId: string, targetId: string, edge: PaneEdge) => {
      const targetTab = tabsRef.current.find((tab) =>
        leafIds(tab.layout).includes(targetId),
      );
      if (!targetTab || targetTab.id === sourceTabId) return;

      const blankTarget = sessionsRef.current.find(
        (session) => session.id === targetId && isBlankSession(session),
      );
      const result = applyPlaceTabOnPane({
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        sourceTabId,
        targetId,
        edge,
        replaceTarget: blankTarget != null,
      });
      if (!result) return;

      if (blankTarget) {
        lastPersisted.current.delete(blankTarget.id);
        void forgetHarnessSession(blankTarget.harness, blankTarget.id);
      }
      sessionsRef.current = result.sessions;
      tabsRef.current = result.tabs;
      setSessions(result.sessions);
      setTabs(result.tabs);
      setActiveTabId(result.activeTabId);
      setProjectTerminalFocused(false);
      setComposerFocused(
        result.sessions.some((session) => session.id === result.focusedId),
      );
    },
    [],
  );

  return { onPlaceSessionOnPane, onPlaceTabOnPane };
}
