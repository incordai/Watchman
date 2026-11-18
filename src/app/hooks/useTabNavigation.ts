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
import {
  findSurfacePane,
  leafIds,
  movePane,
  newFileTab,
  openChangesTab,
  openCommitTab,
  openEditorTab,
  openSessionChangesTab,
  surfacePanes,
  withSurfacePanes,
  type PaneEdge,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import { applyDetachPaneToTab } from "../../features/workspace/model/workspaceTabGroups";
import { applyGroupedReorder } from "../../features/workspace/model/tabGroups";
import {
  pruneTabVisitHistory,
  tabVisitBack,
  tabVisitForward,
  type TabVisitHistory,
} from "../../features/workspace/model/tabVisitHistory";
import {
  rememberOpenedFile,
  resolveOpenablePath,
} from "../../features/files/model/fileIndex";
import { loadDiffViewer } from "../../features/settings/model/settings";
import type { SidebarTabId } from "../../features/settings/model/appearance";
import type { InboxSessionPortal } from "../../features/inbox/ui/InboxDiscussionPanel";
import type { GitFileDiffKind, GitHistoryCommit } from "../../platform/tauri/fs";
import { mergeOrderedSubset, orderByIds } from "../../shared/lib/reorder";
import type { useWorkspaceNavigation } from "./useWorkspaceNavigation";

/*
 * MOVING AROUND THE WORKSPACE'S TABS (`App.tsx` Workspace): next and previous
 * tab in the shared bar (`deckProjectTabs`), back and forward through visited
 * tabs (`tabVisitHistory.ts`), a numbered tab, focusing a pane, opening a
 * diff, every change of a section or a commit in the active tab, and
 * reordering tabs, files and panes or detaching a pane into another tab.
 */

type SetFlag = Dispatch<SetStateAction<boolean>>;

export type TabNavigationInput = {
  deckProjectTabs: WorkspaceTab[];
  activeTabId: string;
  activeTabIdRef: MutableRefObject<string>;
  activateTab: (id: string, paneId?: string, reason?: "session" | "workspace") => void;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  sessionsRef: MutableRefObject<Session[]>;
  tabVisitRef: MutableRefObject<TabVisitHistory>;
  tabVisitFromHistoryRef: MutableRefObject<boolean>;
  commitTabVisit: (history: TabVisitHistory) => void;
  workspaceNavigation: ReturnType<typeof useWorkspaceNavigation>;
  inboxAskPortal: InboxSessionPortal | null;
  gitCwdRef: { readonly current: string };
  sidebarCwdRef: { readonly current: string };
  setSidebarTab: (tab: SidebarTabId, project?: string) => void;
  projectOfTab: Parameters<typeof applyGroupedReorder>[3];
  setProjectTerminalFocused: SetFlag;
  setComposerFocused: SetFlag;
};

export function useTabNavigation(input: TabNavigationInput) {
  const {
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
  } = input;

  const onNext = useCallback(() => {
    const index = deckProjectTabs.findIndex((t) => t.id === activeTabId);
    if (index >= 0)
      activateTab(deckProjectTabs[(index + 1) % deckProjectTabs.length].id);
  }, [activateTab, activeTabId, deckProjectTabs]);

  const onPrev = useCallback(() => {
    const index = deckProjectTabs.findIndex((t) => t.id === activeTabId);
    if (index >= 0) {
      activateTab(
        deckProjectTabs[
          (index - 1 + deckProjectTabs.length) % deckProjectTabs.length
        ].id,
      );
    }
  }, [activateTab, activeTabId, deckProjectTabs]);

  const onVisitBack = useCallback(() => {
    const openIds = new Set(tabsRef.current.map((tab) => tab.id));
    const pruned = pruneTabVisitHistory(
      tabVisitRef.current,
      openIds,
      activeTabIdRef.current,
    );
    const next = tabVisitBack(pruned);
    if (!next || !openIds.has(next.current)) return;
    tabVisitFromHistoryRef.current = true;
    commitTabVisit(next);
    activateTab(next.current);
  }, [activateTab, commitTabVisit]);

  const onVisitForward = useCallback(() => {
    const openIds = new Set(tabsRef.current.map((tab) => tab.id));
    const pruned = pruneTabVisitHistory(
      tabVisitRef.current,
      openIds,
      activeTabIdRef.current,
    );
    const next = tabVisitForward(pruned);
    if (!next || !openIds.has(next.current)) return;
    tabVisitFromHistoryRef.current = true;
    commitTabVisit(next);
    activateTab(next.current);
  }, [activateTab, commitTabVisit]);

  const onActivate = useCallback(
    (slot: number) => {
      const tab =
        slot < 0
          ? deckProjectTabs[deckProjectTabs.length - 1]
          : deckProjectTabs[slot];
      if (tab) activateTab(tab.id);
    },
    [activateTab, deckProjectTabs],
  );

  const onFocusPane = useCallback(
    (paneId: string) => {
      if (
        tabsRef.current.find((tab) => tab.id === activeTabIdRef.current)
          ?.focusedId !== paneId
      )
        workspaceNavigation.cancel();
      setProjectTerminalFocused(false);
      if (inboxAskPortal?.sessionId === paneId) {
        setComposerFocused(true);
        return;
      }
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTabId
            ? { ...t, focusedId: paneId, diffFocused: false }
            : t,
        ),
      );
      setComposerFocused(
        sessionsRef.current.some((session) => session.id === paneId),
      );
    },
    [activeTabId, inboxAskPortal],
  );

  const onOpenDiff = useCallback(
    (
      path?: string,
      session?: { sessionId: string; cwd: string },
      changeKind?: GitFileDiffKind,
      pin = false,
    ) => {
      void (async () => {
        const diffCwd = session?.cwd ?? gitCwdRef.current;
        const diffProjectCwd = session
          ? sessionsRef.current.find((entry) => entry.id === session.sessionId)
              ?.cwd
          : sidebarCwdRef.current;
        const resolved = path
          ? ((await resolveOpenablePath(diffCwd, path)) ?? path)
          : undefined;
        if (resolved) rememberOpenedFile(diffCwd, resolved);
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.id !== activeTabId) return tab;
            if (session) {
              return openSessionChangesTab(
                tab,
                session.cwd,
                session.sessionId,
                resolved,
                diffProjectCwd,
                pin,
              );
            }
            if (loadDiffViewer() === "unified") {
              return openChangesTab(
                tab,
                diffCwd,
                resolved,
                changeKind,
                diffProjectCwd,
              );
            }
            if (!resolved) return tab;
            return openEditorTab(
              tab,
              newFileTab(resolved, diffCwd, true, changeKind, diffProjectCwd),
              { pin },
            );
          }),
        );
        setSidebarTab("changes", diffProjectCwd);
        setComposerFocused(false);
      })();
    },
    [activeTabId],
  );

  const onOpenWorkingTreeDiff = useCallback(
    (path: string, kind?: GitFileDiffKind, pin?: boolean) =>
      onOpenDiff(path, undefined, kind, pin),
    [onOpenDiff],
  );

  /** Stack one section's working-tree changes in one review, whatever the diff-view setting. */
  const onOpenAllChanges = useCallback((kind: GitFileDiffKind) => {
    setTabs((prev) =>
      prev.map((tab) =>
        tab.id === activeTabId
          ? openChangesTab(
              tab,
              gitCwdRef.current,
              undefined,
              kind,
              sidebarCwdRef.current,
            )
          : tab,
      ),
    );
    setComposerFocused(false);
  }, [activeTabId]);

  const onOpenCommit = useCallback(
    (commit: GitHistoryCommit, pin?: boolean) => {
      setTabs((prev) =>
        prev.map((tab) =>
          tab.id === activeTabId
            ? openCommitTab(
                tab,
                gitCwdRef.current,
                {
                  sha: commit.sha,
                  shortSha: commit.shortSha,
                  subject: commit.subject,
                },
                sidebarCwdRef.current,
                pin,
              )
            : tab,
        ),
      );
      setComposerFocused(false);
    },
    [activeTabId],
  );

  const onReorderTabs = useCallback(
    (ids: string[], movedId?: string) => {
      setTabs((prev) => {
        const visibleIds = new Set(ids);
        const visibleTabs = prev.filter((tab) => visibleIds.has(tab.id));
        if (movedId) {
          const reordered = applyGroupedReorder(
            visibleTabs,
            ids,
            movedId,
            projectOfTab,
          );
          return reordered ? mergeOrderedSubset(prev, reordered) : prev;
        }
        return mergeOrderedSubset(prev, orderByIds(visibleTabs, ids));
      });
    },
    [projectOfTab],
  );

  const onReorderFiles = useCallback((paneId: string, ids: string[]) => {
    setTabs((prev) =>
      prev.map((tab) => {
        const found = findSurfacePane(tab, paneId);
        if (!found) return tab;
        return withSurfacePanes(
          tab,
          found.kind,
          surfacePanes(tab, found.kind).map((pane) =>
            pane.id === paneId
              ? { ...pane, files: orderByIds(pane.files, ids) }
              : pane,
          ),
        );
      }),
    );
  }, []);

  const onMovePane = useCallback(
    (fromId: string, toId: string, edge: PaneEdge) => {
      setTabs((prev) =>
        prev.map((tab) => {
          return leafIds(tab.layout).includes(fromId)
            ? {
                ...tab,
                layout: movePane(tab.layout, fromId, toId, edge),
                focusedId: fromId,
              }
            : tab;
        }),
      );
    },
    [],
  );

  const onDetachPane = useCallback(
    (paneId: string, targetTabId: string, position: "before" | "after") => {
      const result = applyDetachPaneToTab({
        tabs: tabsRef.current,
        paneId,
        targetTabId,
        position,
      });
      if (!result) return;

      tabsRef.current = result.tabs;
      setTabs(result.tabs);
      setProjectTerminalFocused(false);
      activateTab(result.activeTabId, result.focusedId);
    },
    [activateTab],
  );

  return {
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
  };
}
