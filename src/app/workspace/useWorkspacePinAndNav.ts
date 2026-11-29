// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspaceNavigation } from "../hooks/useWorkspaceNavigation";
import {
  useWorktreeFocus,
  type WorktreeFocus,
} from "../../features/source-control/model/worktreeFocus";
import { useProjectTheme } from "../../features/projects/hooks/useProjectTheme";
import {
  isolateTerminalPanes,
  leafIds,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import { insertTabBesideActive } from "../../features/workspace/model/tabGroups";
import { projectName } from "../../shared/lib/paths";
import {
  looksLikeProject,
  normalizeProjectPath,
  rememberProject,
  sameProjectPath,
} from "../../features/projects/model/recents";
import {
  focusedWorkspaceTabCwd,
  workspaceTabCwd,
  workspaceTabWorktree,
} from "../../features/workspace/model/workspaceTabGroups";
import type { Session } from "../../features/sessions/model/session";
import {
  canTabVisitBack,
  canTabVisitForward,
  pruneTabVisitHistory,
  recordTabVisit,
  type TabVisitHistory,
} from "../../features/workspace/model/tabVisitHistory";
import { reconcileProjectReturn } from "../../features/projects/model/projectReturn";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";

function useWorkspaceTabPins(core: WorkspaceCoreState) {
  const [restoredPins] = useState(
    () =>
      new Map(
        core.tabs.flatMap((tab) => {
          const project = workspaceTabCwd(tab, core.sessions);
          return project ? [[tab.id, project] as const] : [];
        }),
      ),
  );
  const workspacePins = useRef(restoredPins);
  const tabWorkspace = useCallback((tab: WorkspaceTab, list: readonly Session[]) => {
    const pinnedTab = workspacePins.current.get(tab.id);
    if (pinnedTab) return pinnedTab;
    for (const id of leafIds(tab.layout)) {
      const pinned = workspacePins.current.get(id);
      if (pinned) return pinned;
    }
    return workspaceTabWorktree(tab, list);
  }, []);
  const tabWorktreeOf = useCallback(
    (tab: WorkspaceTab) => tabWorkspace(tab, core.sessionsRef.current),
    [core.sessionsRef, tabWorkspace],
  );
  const keepWorkspaceTab = useCallback(
    (tab: WorkspaceTab) => {
      const project = workspaceTabCwd(tab, core.sessionsRef.current);
      if (!project) return true;
      const workspace = tabWorkspace(tab, core.sessionsRef.current);
      return !workspace || sameProjectPath(workspace, project);
    },
    [core.sessionsRef, tabWorkspace],
  );
  return { workspacePins, tabWorkspace, tabWorktreeOf, keepWorkspaceTab };
}

function resolveTabFocusedPaneId(tab: WorkspaceTab | undefined, paneId?: string): string | undefined {
  if (!tab) return undefined;
  if (!paneId) return tab.focusedId;
  const inLayout = leafIds(tab.layout).includes(paneId);
  const inEditors = tab.editorPanes.some((entry) => entry.id === paneId);
  const inTerminals = (tab.terminalPanes ?? []).some((entry) => entry.id === paneId);
  return inLayout || inEditors || inTerminals ? paneId : tab.focusedId;
}

function syncFocusedTabProject(tab: WorkspaceTab | undefined, nextFocusedId: string | undefined, core: WorkspaceCoreState) {
  if (!tab) return;
  const focusedTab = nextFocusedId ? { ...tab, focusedId: nextFocusedId } : tab;
  const cwd = focusedWorkspaceTabCwd(focusedTab, core.sessionsRef.current);
  if (!cwd || !looksLikeProject(cwd)) return;
  const normalized = normalizeProjectPath(cwd);
  if (sameProjectPath(normalized, core.projectCwdRef.current)) return;
  core.setProjectCwd(normalized);
  core.setRecents(rememberProject(normalized));
}

function useTabVisitAndInsertionHelpers(core: WorkspaceCoreState) {
  const readProjectReturnMemory = useCallback(() => {
    core.projectReturnRef.current = reconcileProjectReturn({
      memory: core.projectReturnRef.current,
      tabs: core.tabsRef.current,
      sessions: core.sessionsRef.current,
      activeTabId: core.activeTabIdRef.current,
    });
    return core.projectReturnRef.current;
  }, [core.activeTabIdRef, core.projectReturnRef, core.sessionsRef, core.tabsRef]);

  useEffect(() => {
    readProjectReturnMemory();
  }, [core.activeTabId, core.tabs, core.sessions, readProjectReturnMemory]);

  useEffect(() => {
    core.setTabs((prev) => {
      let changed = false;
      const next = prev.map((tab) => {
        const isolated = isolateTerminalPanes(tab);
        if (isolated !== tab) changed = true;
        return isolated;
      });
      return changed ? next : prev;
    });
  }, [core.setTabs, core.tabs]);

  const commitTabVisit = useCallback(
    (history: TabVisitHistory) => {
      core.tabVisitRef.current = history;
      const canBack = canTabVisitBack(history);
      const canForward = canTabVisitForward(history);
      core.setTabVisitNav((prev) =>
        prev.canBack === canBack && prev.canForward === canForward ? prev : { canBack, canForward },
      );
    },
    [core.setTabVisitNav, core.tabVisitRef],
  );

  useEffect(() => {
    const openIds = new Set(core.tabs.map((tab) => tab.id));
    let next = pruneTabVisitHistory(core.tabVisitRef.current, openIds, core.activeTabId);
    if (core.tabVisitFromHistoryRef.current) {
      core.tabVisitFromHistoryRef.current = false;
    } else if (next.current !== core.activeTabId) {
      next = recordTabVisit(next, core.activeTabId);
    }
    commitTabVisit(pruneTabVisitHistory(next, openIds, core.activeTabId));
  }, [commitTabVisit, core.activeTabId, core.tabVisitFromHistoryRef, core.tabVisitRef, core.tabs]);

  const insertBeside = useCallback(
    (prev: WorkspaceTab[], tab: WorkspaceTab, anchorId: string | undefined, cwd?: string) =>
      insertTabBesideActive(prev, tab, anchorId, (id) =>
        id === tab.id ? (cwd ? projectName(cwd) : undefined) : core.projectOfTab(id),
      ),
    [core.projectOfTab],
  );
  const insertBesideActive = useCallback(
    (prev: WorkspaceTab[], tab: WorkspaceTab, cwd?: string) =>
      insertBeside(prev, tab, core.activeTabIdRef.current, cwd),
    [core.activeTabIdRef, insertBeside],
  );
  const appendTab = useCallback(
    (tab: WorkspaceTab, cwd?: string) => {
      core.setTabs((prev) => insertBesideActive(prev, tab, cwd));
    },
    [core.setTabs, insertBesideActive],
  );

  return { readProjectReturnMemory, commitTabVisit, insertBeside, insertBesideActive, appendTab };
}

export function useWorkspacePinAndNav(core: WorkspaceCoreState) {
  const projectWorktree = useWorktreeFocus(core.projectCwd);
  useProjectTheme(core.projectCwd);
  const pins = useWorkspaceTabPins(core);

  const moveSessionRef = useRef<
    Parameters<typeof useWorkspaceNavigation>[0]["moveSession"]
  >(async () => undefined);
  const activateTabRef = useRef<(id: string, paneId?: string, reason?: "session" | "workspace") => void>(
    () => undefined,
  );
  const createTabRef = useRef<(project: string, focus?: WorktreeFocus) => string>(() => "");

  const workspaceNavigation = useWorkspaceNavigation({
    project: core.projectCwd,
    activeTabId: core.activeTabId,
    tabs: core.tabs,
    sessions: core.sessions,
    pins: pins.workspacePins.current,
    tabWorkspace: pins.tabWorkspace,
    moveSession: (id, tree, isCurrent) => moveSessionRef.current(id, tree, isCurrent),
    activateTab: (id) => {
      if (core.tabsRef.current.some((tab) => tab.id === id)) {
        activateTabRef.current(id, undefined, "workspace");
      } else {
        core.setActiveTabIdState(id);
        core.setComposerFocused(true);
      }
    },
    createTab: (project, focus) => createTabRef.current(project, focus),
  });

  const setActiveTabId = useCallback(
    (id: string) => {
      workspaceNavigation.cancel();
      core.setActiveTabIdState(id);
    },
    [core.setActiveTabIdState, workspaceNavigation.cancel],
  );

  const activateTab = useCallback(
    (id: string, paneId?: string, reason: "session" | "workspace" = "session") => {
      const tab = core.tabsRef.current.find((entry) => entry.id === id);
      const nextFocusedId = resolveTabFocusedPaneId(tab, paneId);
      if (reason === "workspace") core.setActiveTabIdState(id);
      else setActiveTabId(id);
      if (tab && nextFocusedId && nextFocusedId !== tab.focusedId) {
        core.setTabs((prev) =>
          prev.map((entry) =>
            entry.id === id ? { ...entry, focusedId: nextFocusedId, diffFocused: false } : entry,
          ),
        );
      }
      syncFocusedTabProject(tab, nextFocusedId, core);
      core.setComposerFocused(
        Boolean(nextFocusedId && core.sessionsRef.current.some((s) => s.id === nextFocusedId)),
      );
    },
    [core, setActiveTabId],
  );
  activateTabRef.current = activateTab;

  const helpers = useTabVisitAndInsertionHelpers(core);

  return {
    projectWorktree,
    ...pins,
    moveSessionRef,
    createTabRef,
    workspaceNavigation,
    setActiveTabId,
    activateTab,
    ...helpers,
  };
}

export type WorkspacePinAndNav = ReturnType<typeof useWorkspacePinAndNav>;
