// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { AppProps } from "./workspaceTypes";
import { useWorkspaceCoreState } from "./useWorkspaceCoreState";
import { useWorkspaceProjectLists } from "./useWorkspaceBootEffects";
import { useWorkspacePinAndNav } from "./useWorkspacePinAndNav";
import { useWorkspaceActiveAndStatus } from "./useWorkspaceActiveAndStatus";
import { useWorkspaceWindowLifecycle } from "./useWorkspaceWindowLifecycle";
import { useWorkspaceBridgeAndPersistence } from "./useWorkspaceBridgeAndPersistence";
import { useWorkspaceBrowserAndCapture } from "./useWorkspaceBrowserAndCapture";
import { useWorkspaceSessionCreators } from "./useWorkspaceSessionCreators";
import { useWorkspaceTabAndSessionHooks } from "./useWorkspaceTabAndSessionHooks";
import { useWorkspaceTurnAndAgentHooks } from "./useWorkspaceTurnAndAgentHooks";
import { useWorkspacePageAndKeyHooks } from "./useWorkspacePageAndKeyHooks";

export function useWorkspaceController(props: AppProps) {
  const core = useWorkspaceCoreState(props);
  const projectLists = useWorkspaceProjectLists({
    projectCwd: core.projectCwd,
    setProjectCwd: core.setProjectCwd,
    recents: core.recents,
    setRecents: core.setRecents,
    setSessions: core.setSessions,
    notesEnabled: core.notesEnabled,
  });
  const nav = useWorkspacePinAndNav(core);
  const derived = useWorkspaceActiveAndStatus(core, nav);
  useWorkspaceWindowLifecycle(core, nav, derived.flushHarnessEvents);
  const bridge = useWorkspaceBridgeAndPersistence({
    core,
    nav,
    derived,
    desktopFoldersRef: projectLists.desktopFoldersRef,
    loadDesktopFolders: projectLists.loadDesktopFolders,
  });
  const browser = useWorkspaceBrowserAndCapture(core, nav, derived.sessionDefaults);
  const creators = useWorkspaceSessionCreators({
    core,
    nav,
    active: derived.active,
    activeTab: derived.activeTab,
    sessionDefaults: derived.sessionDefaults,
    sidebarCwd: derived.sidebarCwd,
  });
  const tabAndSession = useWorkspaceTabAndSessionHooks({
    core,
    nav,
    derived,
    bridge,
    desktopFolders: projectLists.desktopFolders,
    openedProjects: projectLists.openedProjects,
    openedProjectsRef: projectLists.openedProjectsRef,
  });
  const turnAndAgent = useWorkspaceTurnAndAgentHooks({
    core,
    nav,
    derived,
    bridge,
    tabAndSession,
  });
  const pageAndKeys = useWorkspacePageAndKeyHooks({
    core,
    nav,
    derived,
    creators,
    tabAndSession,
    turnAndAgent,
  });

  return {
    core,
    projectLists,
    nav,
    derived,
    bridge,
    browser,
    creators,
    tabAndSession,
    turnAndAgent,
    pageAndKeys,
  };
}

export type WorkspaceModel = ReturnType<typeof useWorkspaceController>;
