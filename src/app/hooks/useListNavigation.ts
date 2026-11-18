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
import type { Session } from "../../features/sessions/model/session";
import type { WorkspaceTab } from "../../features/workspace/model/layout";
import { switchSessionInTab } from "../../features/workspace/model/workspaceTabGroups";
import { adjacentItemId } from "../../features/workspace/model/tabKeys";
import {
  loadRecents,
  normalizeProjectPath,
  projectRailItems,
  sameProjectPath,
} from "../../features/projects/model/recents";
import {
  drawnRailOrder,
  loadRailLayout,
  moveProjectOnRail,
} from "../../features/projects/model/projectRailMove";
import type { LinkedSessionUpdate } from "../../features/inbox/model/linkedSessionUpdates";
import type { useSessionOpening } from "./useSessionOpening";
import type { useProjectActions } from "./useProjectActions";

/*
 * STEPPING THROUGH THE LISTS (`App.tsx` Workspace): the next or previous
 * session in the session list's own order (reported by the list through
 * `onSessionNavigationOrder`), opened in its own tab or swapped into the
 * current one (`switchSessionInTab`), and the next or previous project on
 * the rail in its drawn order (`projectRailMove.ts`), or the current project
 * moved along it. Reached from the keyboard actions in App.
 */

type SessionOpening = ReturnType<typeof useSessionOpening>;

export type ListNavigationInput = {
  sessionNavigationIdsRef: MutableRefObject<readonly string[]>;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  activeTabIdRef: MutableRefObject<string>;
  sessionsRef: MutableRefObject<Session[]>;
  linkedSessionUpdatesRef: {
    readonly current: ReadonlyMap<string, LinkedSessionUpdate>;
  };
  projectCwdRef: MutableRefObject<string>;
  ensureOpenSession: SessionOpening["ensureOpenSession"];
  onPrefetchHistorySession: SessionOpening["onPrefetchHistorySession"];
  onSelectHistorySession: SessionOpening["onSelectHistorySession"];
  revealLinkedSessionUpdate: SessionOpening["revealLinkedSessionUpdate"];
  onSelectProject: ReturnType<typeof useProjectActions>["onSelectProject"];
  setComposerFocused: Dispatch<SetStateAction<boolean>>;
};

export function useListNavigation(input: ListNavigationInput) {
  const {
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
  } = input;

  const onSessionNavigationOrder = useCallback((ids: readonly string[]) => {
    sessionNavigationIdsRef.current = ids;
  }, []);

  const onNavigateSessionList = useCallback(
    (delta: number, inCurrentTab = false) => {
      const activeWorkspace = tabsRef.current.find(
        (entry) => entry.id === activeTabIdRef.current,
      );
      if (!activeWorkspace || activeWorkspace.diffFocused) return;
      const current = sessionsRef.current.find(
        (session) => session.id === activeWorkspace.focusedId,
      );
      if (!current) return;

      const next = adjacentItemId(
        sessionNavigationIdsRef.current,
        current.id,
        delta,
      );
      if (!next || next === current.id) return;
      // Stepping gives no hover to warm the transcript, so load the one a
      // further step away once this switch has its own session.
      const prefetchAhead = () => {
        const ahead = adjacentItemId(
          sessionNavigationIdsRef.current,
          next,
          delta,
        );
        if (ahead && ahead !== current.id) onPrefetchHistorySession(ahead);
      };
      if (!inCurrentTab) {
        void onSelectHistorySession(next).then(prefetchAhead);
        return;
      }
      const activeTabId = activeWorkspace.id;
      const focusedId = current.id;
      void ensureOpenSession(next).then((session) => {
        prefetchAhead();
        if (!session || session.inboxAsk) return;
        if (activeTabIdRef.current !== activeTabId) return;
        const currentTab = tabsRef.current.find((tab) => tab.id === activeTabId);
        if (currentTab?.focusedId !== focusedId) return;
        setTabs((prev) =>
          switchSessionInTab(prev, activeTabId, focusedId, next) ?? prev,
        );
        setComposerFocused(true);
        const linkedUpdate = linkedSessionUpdatesRef.current.get(next);
        if (linkedUpdate) revealLinkedSessionUpdate(next, linkedUpdate);
      });
    },
    [
      ensureOpenSession,
      onPrefetchHistorySession,
      onSelectHistorySession,
      revealLinkedSessionUpdate,
    ],
  );

  /**
   * Project: Previous / Next — the neighbour in the order the rail draws
   * (Pinned, the groups, Others: `drawnRailOrder`). Called by
   * `useWorkspaceKeys.ts`; calls `projectRailItems`, `drawnRailOrder`,
   * `loadRailLayout`, `adjacentItemId` and `onSelectProject`.
   */
  const onNavigateProjectList = useCallback(
    (delta: number) => {
      const current = normalizeProjectPath(projectCwdRef.current);
      const ids = drawnRailOrder(
        loadRailLayout(
          projectRailItems(loadRecents(), current).map((project) => project.path),
        ),
      );
      const next = adjacentItemId(ids, current, delta);
      if (!next || sameProjectPath(next, current)) return;
      onSelectProject(next);
    },
    [onSelectProject],
  );

  /**
   * Project: Move Up / Down — the current project one place along its rail
   * section. Called by `useWorkspaceKeys.ts`; calls `moveProjectOnRail`.
   */
  const onMoveCurrentProject = useCallback((delta: number) => {
    const current = normalizeProjectPath(projectCwdRef.current);
    if (current) moveProjectOnRail(current, delta < 0 ? "up" : "down");
  }, []);

  return {
    onSessionNavigationOrder,
    onNavigateSessionList,
    onNavigateProjectList,
    onMoveCurrentProject,
  };
}
