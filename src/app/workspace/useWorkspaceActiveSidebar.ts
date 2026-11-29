// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useRef, useState } from "react";
import { useAgentMemoryWatch } from "../../features/sessions/model/agentMemory";
import { useProjectBranches } from "../../features/source-control/hooks/useProjectBranches";
import type { SidebarTabId } from "../../features/settings/model/appearance";
import {
  loadProjectSidebarTab,
  saveProjectSidebarTab,
} from "../../features/settings/model/projectSidebarTab";
import {
  focusedFileTab,
  leafIds,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import { pathKey } from "../../shared/lib/paths";
import {
  normalizeProjectPath,
  sameProjectPath,
} from "../../features/projects/model/recents";
import { resolveActiveTab } from "../../features/workspace/model/workspaceTabGroups";
import {
  sessionWorkCwd,
  type Session,
} from "../../features/sessions/model/session";
import { warmNativeSkills } from "../../features/skills/model/skills";
import { nativeSkillContextForSession } from "../../features/sessions/model/sessionSkills";
import type { WorkspaceCoreState } from "./useWorkspaceCoreState";

function findActiveSession(activeTab: WorkspaceTab | undefined, sessions: Session[]) {
  if (!activeTab) return undefined;
  const focused = sessions.find((s) => s.id === activeTab.focusedId);
  if (focused) return focused;
  const ids = leafIds(activeTab.layout);
  return sessions.find((s) => ids.includes(s.id));
}

function findActiveLinkedPanel(
  core: WorkspaceCoreState,
  activeTab: WorkspaceTab | undefined,
  activeTabSessionIds: string[],
) {
  if (!activeTab) return null;
  const direct = core.linkedWorkItemPanels.get(activeTab.focusedId);
  if (direct) return direct;
  return (
    [...core.linkedWorkItemPanels.values()]
      .reverse()
      .find((panel) => activeTabSessionIds.includes(panel.sessionId)) ?? null
  );
}

function resolveExplorerRootLabel(
  active: Session | undefined,
  gitCwd: string,
  currentBranch: string | null | undefined,
): string | undefined {
  if (!active?.worktreeCwd || !sameProjectPath(gitCwd, sessionWorkCwd(active))) {
    return undefined;
  }
  return active.branch || currentBranch || undefined;
}

function deriveSidebarAndGitCwds(
  core: WorkspaceCoreState,
  activeTab: WorkspaceTab | undefined,
  active: Session | undefined,
) {
  const activeFile = activeTab ? focusedFileTab(activeTab) : undefined;
  const sidebarCwd = activeFile?.projectCwd ?? activeFile?.cwd ?? active?.cwd ?? core.projectCwd;
  const sidebarCwdKey =
    sidebarCwd && sidebarCwd !== "~" ? normalizeProjectPath(sidebarCwd) : null;
  const historyFailed = sidebarCwdKey != null && core.historyErrorCwd === sidebarCwdKey;
  const historyPending =
    sidebarCwdKey != null && !core.loadedProjects.has(sidebarCwdKey) && !historyFailed;
  const gitCwd = activeFile?.cwd ?? (active ? sessionWorkCwd(active) : sidebarCwd);
  return { sidebarCwd, historyFailed, historyPending, gitCwd };
}

export function useWorkspaceActiveSidebar(core: WorkspaceCoreState) {
  const activeTab = resolveActiveTab(core.tabs, core.sessions, core.activeTabId, core.projectCwd);
  const active = findActiveSession(activeTab, core.sessions);
  const activeTabSessionIds = activeTab ? leafIds(activeTab.layout) : [];
  if (active?.id) core.lastWorkedSessionIdRef.current = active.id;
  useAgentMemoryWatch("panes", activeTabSessionIds);

  const activeLinkedWorkItemPanel = findActiveLinkedPanel(core, activeTab, activeTabSessionIds);

  useEffect(() => {
    const openIds = new Set(core.tabs.flatMap((tab) => leafIds(tab.layout)));
    core.setLinkedWorkItemPanels((current) => {
      if ([...current.keys()].every((id) => openIds.has(id))) return current;
      return new Map([...current].filter(([id]) => openIds.has(id)));
    });
  }, [core.setLinkedWorkItemPanels, core.tabs]);

  const sessionDefaults = active ?? core.sessions[0];
  const activeSkillContext = active ? nativeSkillContextForSession(active) : null;
  const activeSkillCwd = activeSkillContext?.cwd;
  useEffect(() => {
    if (activeSkillContext && activeSkillCwd) warmNativeSkills(activeSkillContext);
  }, [activeSkillCwd, active?.id, active?.harness]);

  const { sidebarCwd, historyFailed, historyPending, gitCwd } = deriveSidebarAndGitCwds(
    core,
    activeTab,
    active,
  );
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

  const gitCwdRef = useRef(gitCwd);
  gitCwdRef.current = gitCwd;
  const gitCwdBranches = useProjectBranches(gitCwd, Boolean(gitCwd && gitCwd !== "~"));
  const explorerRootLabel = resolveExplorerRootLabel(active, gitCwd, gitCwdBranches?.current);
  const projectBranches = useProjectBranches(sidebarCwd, Boolean(sidebarCwd && sidebarCwd !== "~"));

  return {
    activeTab,
    active,
    activeLinkedWorkItemPanel,
    sessionDefaults,
    sidebarCwd,
    sidebarCwdRef,
    sidebarTab,
    setSidebarTab,
    setSidebarTabSelection,
    historyFailed,
    historyPending,
    gitCwd,
    gitCwdRef,
    explorerRootLabel,
    projectBranches,
  };
}
