// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { forgetHarnessSession } from "../../integrations/harness";
import { sessionWorkCwd, type Session } from "../../features/sessions/model/session";
import { isBlankSession } from "../../features/projects/model/projectReturn";
import { looksLikeProject } from "../../features/projects/model/recents";
import {
  newTerminalFile,
  newTerminalWorkspaceTab,
  nextTerminalTitle,
  openTerminalTab,
  updateBrowserTab,
  updateTerminalTab,
  withSurfacePanes,
  type TerminalAgentChoice,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import type { resolveActiveTab } from "../../features/workspace/model/workspaceTabGroups";
import {
  addTerminalToDock,
  closeTerminalInDock,
  createProjectTerminal,
  findProjectTerminal,
  mapProjectTerminal,
  nextDockTerminalTitle,
  patchProjectTerminals,
  reorderDockTerminals,
  selectDockTerminal,
  withDockOpen,
  withDockSide,
  withDockSize,
  type DockSide,
  type ProjectTerminalDock as ProjectTerminal,
} from "../../features/projects/model/projectTerminal";
import {
  confirmCloseTerminal,
  confirmCloseTerminals,
} from "../../features/terminal/model/terminalClose";
import type { TerminalMetaPatch } from "../../features/terminal/model/terminalTab";
import { OPEN_AGENT_TERMINAL_EVENT } from "../../features/terminal/model/openAgentTerminal";
import { orderByIds } from "../../shared/lib/reorder";

/*
 * TERMINALS (`App.tsx` Workspace): the project's terminal dock (opened,
 * hidden, docked to a side, sized, its terminals selected, reordered and
 * closed) and terminals in workspace tabs (a new terminal tab, or one taking
 * a blank session's pane). A terminal opens in the dock whenever the current
 * folder is a project; an agent terminal (`openAgentTerminal.ts`) the same
 * way. Closing the dock's last terminal closes it and the dock; its Hide button
 * keeps the shell. The running-terminals list toggles one into view.
 */

type SetFlag = Dispatch<SetStateAction<boolean>>;

export type TerminalDockInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  lastPersisted: MutableRefObject<Map<string, string>>;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  activeTab: ReturnType<typeof resolveActiveTab>;
  activeTabIdRef: MutableRefObject<string>;
  setActiveTabId: (id: string) => void;
  appendTab: (tab: WorkspaceTab, cwd?: string) => void;
  projectCwd: string;
  projectCwdRef: MutableRefObject<string>;
  sidebarCwd: string;
  gitCwd: string;
  projectTerminalsRef: MutableRefObject<ProjectTerminal[]>;
  setProjectTerminals: Dispatch<SetStateAction<ProjectTerminal[]>>;
  lastDockSideRef: MutableRefObject<DockSide | null>;
  setLastDockSide: Dispatch<SetStateAction<DockSide | null>>;
  setProjectTerminalFocused: SetFlag;
  setComposerFocused: SetFlag;
  setTerminalAgentDialogOpen: SetFlag;
  /** Redirects the window back to the main workspace (closing Settings/Chat/etc.) when an AI login terminal opens. */
  onRevealWorkspace?: () => void;
};

function openDockTerminalInProject(
  input: TerminalDockInput,
  focusProjectTerminal: () => void,
  cwd: string,
  agent?: TerminalAgentChoice,
): boolean {
  const workdir = cwd || input.projectCwdRef.current;
  const projectPath = input.projectCwdRef.current;
  if (!looksLikeProject(projectPath)) return false;
  input.setProjectTerminals((prev) => {
    const existing = findProjectTerminal(prev, projectPath);
    const file = newTerminalFile(
      workdir,
      existing ? nextDockTerminalTitle(existing, workdir) : undefined,
      projectPath,
      agent,
    );
    if (!existing) {
      return [
        ...prev,
        createProjectTerminal(projectPath, file, input.lastDockSideRef.current ?? "bottom"),
      ];
    }
    return mapProjectTerminal(prev, projectPath, (dock) => addTerminalToDock(dock, file));
  });
  focusProjectTerminal();
  return true;
}

function openTerminalInWorkspace(
  input: TerminalDockInput,
  openProjectTerminal: (cwd: string, agent?: TerminalAgentChoice) => boolean,
  cwd: string,
  asWorkspaceTab = false,
  occupySessionId?: string,
  agent?: TerminalAgentChoice,
): void {
  const workdir = cwd || input.gitCwd;
  if (!asWorkspaceTab && !occupySessionId && openProjectTerminal(workdir, agent)) {
    return;
  }
  const activeTab = input.activeTab;
  if (asWorkspaceTab || !activeTab) {
    const file = newTerminalFile(workdir, undefined, input.sidebarCwd, agent);
    const tab = newTerminalWorkspaceTab(file);
    input.appendTab(tab, input.sidebarCwd);
    input.setActiveTabId(tab.id);
    input.setComposerFocused(false);
    return;
  }
  const occupying = input.sessionsRef.current.find(
    (session) => session.id === (occupySessionId ?? activeTab.focusedId),
  );
  const occupyPaneId = occupying && isBlankSession(occupying) ? occupying.id : undefined;
  if (occupyPaneId && occupying) {
    input.lastPersisted.current.delete(occupyPaneId);
    void forgetHarnessSession(occupying.harness, occupyPaneId);
    input.setSessions((prev) => prev.filter((session) => session.id !== occupyPaneId));
  }
  const file = newTerminalFile(
    workdir,
    nextTerminalTitle(activeTab, workdir),
    input.sidebarCwd,
    agent,
  );
  input.setTabs((prev) =>
    prev.map((tab) =>
      tab.id === activeTab.id ? openTerminalTab(tab, file, occupyPaneId) : tab,
    ),
  );
  input.setComposerFocused(false);
}

function closeOtherDockTerminals(input: TerminalDockInput, fileId: string): void {
  const projectPath = input.projectCwdRef.current;
  const dock = findProjectTerminal(input.projectTerminalsRef.current, projectPath);
  if (!dock?.pane.files.some((file) => file.id === fileId)) return;
  const closingFiles = dock.pane.files.filter((file) => file.id !== fileId);
  if (closingFiles.length === 0) return;
  const closingIds = new Set(closingFiles.map((file) => file.id));
  const finishClose = () => {
    input.setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectPath, (entry) => {
        if (!entry.pane.files.some((file) => file.id === fileId)) return entry;
        const files = entry.pane.files.filter((file) => !closingIds.has(file.id));
        return { ...entry, pane: { ...entry.pane, files, activeFileId: fileId } };
      }),
    );
  };
  void confirmCloseTerminals(closingFiles).then((ok) => ok && finishClose());
}

function toggleRunningTabTerminal(input: TerminalDockInput, fileId: string): void {
  for (const tab of input.tabsRef.current) {
    for (const pane of tab.terminalPanes ?? []) {
      if (!pane.files.some((file) => file.id === fileId)) continue;
      const showing =
        input.activeTabIdRef.current === tab.id &&
        tab.focusedId === pane.id &&
        pane.activeFileId === fileId;
      if (showing) {
        input.setComposerFocused(true);
        input.setProjectTerminalFocused(false);
        return;
      }
      input.setActiveTabId(tab.id);
      input.setTabs((prev) =>
        prev.map((entry) => {
          if (entry.id !== tab.id) return entry;
          return withSurfacePanes(
            { ...entry, focusedId: pane.id },
            "terminal",
            (entry.terminalPanes ?? []).map((item) =>
              item.id === pane.id ? { ...item, activeFileId: fileId } : item,
            ),
          );
        }),
      );
      input.setProjectTerminalFocused(false);
      input.setComposerFocused(false);
      return;
    }
  }
}

function toggleRunningTerminal(
  input: TerminalDockInput,
  focusProjectTerminal: () => void,
  fileId: string,
): void {
  const dock = input.projectTerminalsRef.current.find((entry) =>
    entry.pane.files.some((file) => file.id === fileId),
  );
  if (!dock) {
    toggleRunningTabTerminal(input, fileId);
    return;
  }
  if (dock.open) {
    input.setProjectTerminals((prev) =>
      mapProjectTerminal(prev, dock.projectPath, (entry) => withDockOpen(entry, false)),
    );
    input.setProjectTerminalFocused(false);
    return;
  }
  input.setProjectTerminals((prev) =>
    mapProjectTerminal(prev, dock.projectPath, (entry) =>
      withDockOpen(selectDockTerminal(entry, fileId), true),
    ),
  );
  focusProjectTerminal();
}

function takeDockTerminalFile(input: TerminalDockInput, fileId?: string) {
  const projectPath = input.projectCwdRef.current;
  const dock = findProjectTerminal(input.projectTerminalsRef.current, projectPath);
  if (!dock) return null;
  const targetId = fileId ?? dock.pane.activeFileId;
  const file = dock.pane.files.find((entry) => entry.id === targetId);
  if (!file) return null;
  input.setProjectTerminals((prev) =>
    mapProjectTerminal(prev, projectPath, (entry) => closeTerminalInDock(entry, file.id)),
  );
  input.setProjectTerminalFocused(false);
  return file;
}

function openTerminalBesideActiveSession(
  input: TerminalDockInput,
  takeDockTerminal: (fileId?: string) => ReturnType<typeof takeDockTerminalFile>,
  onOpenTerminal: (cwd: string, asWorkspaceTab?: boolean) => void,
  fileId?: string,
): void {
  const existing = takeDockTerminal(fileId);
  const activeTab = input.activeTab;
  if (!activeTab) {
    if (existing) {
      const tab = newTerminalWorkspaceTab(existing);
      input.appendTab(tab, input.sidebarCwd);
      input.setActiveTabId(tab.id);
      input.setComposerFocused(false);
      return;
    }
    onOpenTerminal(input.gitCwd, true);
    return;
  }
  const workdir = existing?.cwd || input.gitCwd;
  const file =
    existing ??
    newTerminalFile(workdir, nextTerminalTitle(activeTab, workdir), input.sidebarCwd);
  input.setTabs((prev) =>
    prev.map((tab) =>
      tab.id === activeTab.id ? openTerminalTab(tab, file, undefined, "right") : tab,
    ),
  );
  input.setProjectTerminalFocused(false);
  input.setComposerFocused(false);
}

function closeSingleDockTerminal(input: TerminalDockInput, fileId: string): void {
  const projectPath = input.projectCwdRef.current;
  const dock = findProjectTerminal(input.projectTerminalsRef.current, projectPath);
  const file = dock?.pane.files.find((entry) => entry.id === fileId);
  if (!dock || !file) return;
  const last = dock.pane.files.length === 1;
  void confirmCloseTerminal(file).then((ok) => {
    if (!ok) return;
    input.setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectPath, (entry) => closeTerminalInDock(entry, fileId)),
    );
    if (last) input.setProjectTerminalFocused(false);
  });
}

function useDockPanelControls(
  input: TerminalDockInput,
  focusProjectTerminal: () => void,
  openProjectTerminal: (cwd: string, agent?: TerminalAgentChoice) => boolean,
) {
  const { projectCwd, gitCwd } = input;
  const onToggleProjectTerminal = useCallback(() => {
    if (!looksLikeProject(projectCwd)) return;
    const dock = findProjectTerminal(input.projectTerminalsRef.current, projectCwd);
    if (!dock) {
      openProjectTerminal(gitCwd);
      return;
    }
    const nextOpen = !dock.open;
    input.setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwd, (entry) => withDockOpen(entry, nextOpen)),
    );
    if (nextOpen) focusProjectTerminal();
    else input.setProjectTerminalFocused(false);
  }, [gitCwd, focusProjectTerminal, openProjectTerminal, projectCwd]);

  const onHideProjectTerminal = useCallback(() => {
    input.setProjectTerminals((prev) =>
      mapProjectTerminal(prev, input.projectCwdRef.current, (dock) =>
        withDockOpen(dock, false),
      ),
    );
    input.setProjectTerminalFocused(false);
  }, []);

  const onProjectTerminalSide = useCallback((side: DockSide) => {
    input.setLastDockSide(side);
    input.setProjectTerminals((prev) =>
      mapProjectTerminal(prev, input.projectCwdRef.current, (dock) =>
        withDockSide(dock, side, { width: window.innerWidth, height: window.innerHeight }),
      ),
    );
  }, []);

  const onProjectTerminalSize = useCallback((size: number) => {
    input.setProjectTerminals((prev) =>
      mapProjectTerminal(prev, input.projectCwdRef.current, (dock) =>
        withDockSize(dock, size, { width: window.innerWidth, height: window.innerHeight }),
      ),
    );
  }, []);

  const onSelectProjectTerminal = useCallback(
    (fileId: string) => {
      input.setProjectTerminals((prev) =>
        mapProjectTerminal(prev, input.projectCwdRef.current, (dock) =>
          selectDockTerminal(dock, fileId),
        ),
      );
      focusProjectTerminal();
    },
    [focusProjectTerminal],
  );

  const onReorderProjectTerminals = useCallback((ids: string[]) => {
    input.setProjectTerminals((prev) =>
      mapProjectTerminal(prev, input.projectCwdRef.current, (dock) =>
        reorderDockTerminals(dock, orderByIds(dock.pane.files, ids)),
      ),
    );
  }, []);

  const onCloseProjectTerminal = useCallback(
    (fileId: string) => closeSingleDockTerminal(input, fileId),
    [],
  );

  const onCloseOtherProjectTerminals = useCallback(
    (fileId: string) => closeOtherDockTerminals(input, fileId),
    [],
  );

  const onTerminalMetaChange = useCallback((fileId: string, patch: TerminalMetaPatch) => {
    input.setProjectTerminals((prev) => patchProjectTerminals(prev, fileId, patch));
    input.setTabs((prev) =>
      prev.map((tab) =>
        updateBrowserTab(updateTerminalTab(tab, fileId, patch), fileId, patch),
      ),
    );
  }, []);

  return {
    onToggleProjectTerminal,
    onHideProjectTerminal,
    onProjectTerminalSide,
    onProjectTerminalSize,
    onSelectProjectTerminal,
    onReorderProjectTerminals,
    onCloseProjectTerminal,
    onCloseOtherProjectTerminals,
    onTerminalMetaChange,
  };
}

function useTerminalOpenActions(
  input: TerminalDockInput,
  focusProjectTerminal: () => void,
  openProjectTerminal: (cwd: string, agent?: TerminalAgentChoice) => boolean,
) {
  const { gitCwd, activeTab, appendTab, sidebarCwd, projectCwd } = input;
  const onOpenTerminal = useCallback(
    (
      cwd: string,
      asWorkspaceTab = false,
      occupySessionId?: string,
      agent?: TerminalAgentChoice,
    ) =>
      openTerminalInWorkspace(
        input,
        openProjectTerminal,
        cwd,
        asWorkspaceTab,
        occupySessionId,
        agent,
      ),
    [gitCwd, activeTab, appendTab, openProjectTerminal, sidebarCwd],
  );
  const onNewTerminal = useCallback(() => onOpenTerminal(gitCwd), [gitCwd, onOpenTerminal]);
  const onNewAgentTerminal = useCallback(
    (agent: TerminalAgentChoice) => {
      input.setTerminalAgentDialogOpen(false);
      // AI login terminals (Antigravity, Claude, Codex, Copilot, etc.) ALWAYS open in the top bar
      // and redirect the user straight to that terminal tab (owner, 2026-12-01).
      onOpenTerminal(gitCwd, true, undefined, agent);
      input.onRevealWorkspace?.();
    },
    [gitCwd, input.onRevealWorkspace, onOpenTerminal],
  );
  useEffect(() => {
    const open = (event: Event) => {
      const agent = (event as CustomEvent<TerminalAgentChoice>).detail;
      if (agent?.id) onNewAgentTerminal(agent);
    };
    window.addEventListener(OPEN_AGENT_TERMINAL_EVENT, open);
    return () => window.removeEventListener(OPEN_AGENT_TERMINAL_EVENT, open);
  }, [onNewAgentTerminal]);

  const onNewTerminalInSession = useCallback(
    (sessionId: string) => {
      const session = input.sessionsRef.current.find((entry) => entry.id === sessionId);
      if (session?.worktreeRemoved) return;
      onOpenTerminal(session ? sessionWorkCwd(session) : projectCwd, false, sessionId);
    },
    [onOpenTerminal, projectCwd],
  );
  const onToggleRunningTerminal = useCallback(
    (fileId: string) => toggleRunningTerminal(input, focusProjectTerminal, fileId),
    [focusProjectTerminal],
  );
  const takeDockTerminal = useCallback(
    (fileId?: string) => takeDockTerminalFile(input, fileId),
    [],
  );
  const onNewTerminalTab = useCallback(
    () => onOpenTerminal(gitCwd, true),
    [gitCwd, onOpenTerminal],
  );
  const onOpenTerminalInTopBar = useCallback(
    (fileId?: string) => {
      const existing = takeDockTerminal(fileId);
      if (!existing) {
        onOpenTerminal(gitCwd, true);
        return;
      }
      const tab = newTerminalWorkspaceTab(existing);
      appendTab(tab, sidebarCwd);
      input.setActiveTabId(tab.id);
      input.setComposerFocused(false);
    },
    [appendTab, gitCwd, onOpenTerminal, sidebarCwd, takeDockTerminal],
  );
  const onOpenTerminalBesideSession = useCallback(
    (fileId?: string) =>
      openTerminalBesideActiveSession(input, takeDockTerminal, onOpenTerminal, fileId),
    [activeTab, appendTab, gitCwd, onOpenTerminal, sidebarCwd, takeDockTerminal],
  );

  return {
    onOpenTerminal,
    onNewTerminal,
    onNewAgentTerminal,
    onNewTerminalInSession,
    onToggleRunningTerminal,
    onNewTerminalTab,
    onOpenTerminalInTopBar,
    onOpenTerminalBesideSession,
  };
}

export function useTerminalDock(input: TerminalDockInput) {
  const focusProjectTerminal = useCallback(() => {
    input.setProjectTerminalFocused(true);
    input.setComposerFocused(false);
  }, []);

  const openProjectTerminal = useCallback(
    (cwd: string, agent?: TerminalAgentChoice) =>
      openDockTerminalInProject(input, focusProjectTerminal, cwd, agent),
    [focusProjectTerminal],
  );

  const dockControls = useDockPanelControls(input, focusProjectTerminal, openProjectTerminal);
  const openActions = useTerminalOpenActions(input, focusProjectTerminal, openProjectTerminal);

  return {
    focusProjectTerminal,
    ...openActions,
    ...dockControls,
  };
}
