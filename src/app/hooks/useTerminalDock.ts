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
};

export function useTerminalDock(input: TerminalDockInput) {
  const {
    sessionsRef,
    setSessions,
    lastPersisted,
    tabsRef,
    setTabs,
    activeTab,
    activeTabIdRef,
    setActiveTabId,
    appendTab,
    projectCwd,
    projectCwdRef,
    sidebarCwd,
    gitCwd,
    projectTerminalsRef,
    setProjectTerminals,
    lastDockSideRef,
    setLastDockSide,
    setProjectTerminalFocused,
    setComposerFocused,
    setTerminalAgentDialogOpen,
  } = input;

  const focusProjectTerminal = useCallback(() => {
    setProjectTerminalFocused(true);
    setComposerFocused(false);
  }, []);

  const openProjectTerminal = useCallback(
    (cwd: string, agent?: TerminalAgentChoice) => {
      const workdir = cwd || projectCwdRef.current;
      const projectPath = projectCwdRef.current;
      if (!looksLikeProject(projectPath)) return false;
      setProjectTerminals((prev) => {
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
            createProjectTerminal(
              projectPath,
              file,
              lastDockSideRef.current ?? "bottom",
            ),
          ];
        }
        return mapProjectTerminal(prev, projectPath, (dock) =>
          addTerminalToDock(dock, file),
        );
      });
      focusProjectTerminal();
      return true;
    },
    [focusProjectTerminal],
  );

  const onOpenTerminal = useCallback(
    (
      cwd: string,
      asWorkspaceTab = false,
      occupySessionId?: string,
      agent?: TerminalAgentChoice,
    ) => {
      const workdir = cwd || gitCwd;
      if (!asWorkspaceTab && !occupySessionId && openProjectTerminal(workdir, agent)) {
        return;
      }

      if (asWorkspaceTab || !activeTab) {
        const file = newTerminalFile(workdir, undefined, sidebarCwd, agent);
        const tab = newTerminalWorkspaceTab(file);
        appendTab(tab, sidebarCwd);
        setActiveTabId(tab.id);
        setComposerFocused(false);
        return;
      }

      const occupying = sessionsRef.current.find(
        (session) => session.id === (occupySessionId ?? activeTab.focusedId),
      );
      const occupyPaneId =
        occupying && isBlankSession(occupying) ? occupying.id : undefined;
      if (occupyPaneId && occupying) {
        lastPersisted.current.delete(occupyPaneId);
        void forgetHarnessSession(occupying.harness, occupyPaneId);
        setSessions((prev) =>
          prev.filter((session) => session.id !== occupyPaneId),
        );
      }

      const file = newTerminalFile(
        workdir,
        nextTerminalTitle(activeTab, workdir),
        sidebarCwd,
        agent,
      );
      setTabs((prev) =>
        prev.map((tab) =>
          tab.id === activeTab.id
            ? openTerminalTab(tab, file, occupyPaneId)
            : tab,
        ),
      );
      setComposerFocused(false);
    },
    [gitCwd, activeTab, appendTab, openProjectTerminal, sidebarCwd],
  );

  const onNewTerminal = useCallback(() => {
    onOpenTerminal(gitCwd);
  }, [gitCwd, onOpenTerminal]);

  const onNewAgentTerminal = useCallback(
    (agent: TerminalAgentChoice) => {
      setTerminalAgentDialogOpen(false);
      onOpenTerminal(gitCwd, false, undefined, agent);
    },
    [gitCwd, onOpenTerminal],
  );
  // A page with no workspace of its own asks for one (`openAgentTerminal.ts`):
  // Settings › Accounts opens Antigravity to sign in.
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
      const session = sessionsRef.current.find(
        (entry) => entry.id === sessionId,
      );
      if (session?.worktreeRemoved) return;
      onOpenTerminal(
        session ? sessionWorkCwd(session) : projectCwd,
        false,
        sessionId,
      );
    },
    [onOpenTerminal, projectCwd],
  );

  const onToggleProjectTerminal = useCallback(() => {
    if (!looksLikeProject(projectCwd)) return;
    const dock = findProjectTerminal(projectTerminalsRef.current, projectCwd);
    if (!dock) {
      openProjectTerminal(gitCwd);
      return;
    }
    const nextOpen = !dock.open;
    setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwd, (entry) =>
        withDockOpen(entry, nextOpen),
      ),
    );
    if (nextOpen) focusProjectTerminal();
    else setProjectTerminalFocused(false);
  }, [gitCwd, focusProjectTerminal, openProjectTerminal, projectCwd]);

  const onHideProjectTerminal = useCallback(() => {
    setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwdRef.current, (dock) =>
        withDockOpen(dock, false),
      ),
    );
    setProjectTerminalFocused(false);
  }, []);

  const onProjectTerminalSide = useCallback((side: DockSide) => {
    setLastDockSide(side);
    setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwdRef.current, (dock) =>
        withDockSide(dock, side, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      ),
    );
  }, []);

  const onProjectTerminalSize = useCallback((size: number) => {
    setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwdRef.current, (dock) =>
        withDockSize(dock, size, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      ),
    );
  }, []);

  const onSelectProjectTerminal = useCallback(
    (fileId: string) => {
      setProjectTerminals((prev) =>
        mapProjectTerminal(prev, projectCwdRef.current, (dock) =>
          selectDockTerminal(dock, fileId),
        ),
      );
      focusProjectTerminal();
    },
    [focusProjectTerminal],
  );

  const onReorderProjectTerminals = useCallback((ids: string[]) => {
    setProjectTerminals((prev) =>
      mapProjectTerminal(prev, projectCwdRef.current, (dock) =>
        reorderDockTerminals(dock, orderByIds(dock.pane.files, ids)),
      ),
    );
  }, []);

  /**
   * A terminal tab's close in the project's terminal panel
   * (`ProjectTerminalDock.tsx` onCloseTerminal). Closes it after
   * `confirmCloseTerminal`, the panel's last one too, and the panel goes with
   * it (the owner, 2026-11-04: the X kept the terminal open "no matter what",
   * since it only hid the panel). The panel's Hide button is what keeps a shell.
   */
  const onCloseProjectTerminal = useCallback((fileId: string) => {
    const dock = findProjectTerminal(
      projectTerminalsRef.current,
      projectCwdRef.current,
    );
    const file = dock?.pane.files.find((entry) => entry.id === fileId);
    if (!dock || !file) return;
    const projectPath = projectCwdRef.current;
    const finishClose = () => {
      setProjectTerminals((prev) =>
        mapProjectTerminal(prev, projectPath, (entry) =>
          closeTerminalInDock(entry, fileId),
        ),
      );
    };
    const last = dock.pane.files.length === 1;
    void confirmCloseTerminal(file).then((ok) => {
      if (!ok) return;
      finishClose();
      if (last) setProjectTerminalFocused(false);
    });
  }, []);

  const onCloseOtherProjectTerminals = useCallback((fileId: string) => {
    const projectPath = projectCwdRef.current;
    const dock = findProjectTerminal(projectTerminalsRef.current, projectPath);
    if (!dock?.pane.files.some((file) => file.id === fileId)) return;
    const closingFiles = dock.pane.files.filter((file) => file.id !== fileId);
    if (closingFiles.length === 0) return;
    const closingIds = new Set(closingFiles.map((file) => file.id));

    const finishClose = () => {
      setProjectTerminals((prev) =>
        mapProjectTerminal(prev, projectPath, (entry) => {
          if (!entry.pane.files.some((file) => file.id === fileId)) {
            return entry;
          }
          const files = entry.pane.files.filter(
            (file) => !closingIds.has(file.id),
          );
          return {
            ...entry,
            pane: { ...entry.pane, files, activeFileId: fileId },
          };
        }),
      );
    };

    void confirmCloseTerminals(closingFiles).then((ok) => ok && finishClose());
  }, []);

  const onTerminalMetaChange = useCallback(
    (fileId: string, patch: TerminalMetaPatch) => {
      setProjectTerminals((prev) => patchProjectTerminals(prev, fileId, patch));
      setTabs((prev) =>
        prev.map((tab) =>
          updateBrowserTab(updateTerminalTab(tab, fileId, patch), fileId, patch),
        ),
      );
    },
    [],
  );

  const onToggleRunningTerminal = useCallback(
    (fileId: string) => {
      const dock = projectTerminalsRef.current.find((entry) =>
        entry.pane.files.some((file) => file.id === fileId),
      );
      if (dock) {
        if (dock.open) {
          setProjectTerminals((prev) =>
            mapProjectTerminal(prev, dock.projectPath, (entry) =>
              withDockOpen(entry, false),
            ),
          );
          setProjectTerminalFocused(false);
          return;
        }
        setProjectTerminals((prev) =>
          mapProjectTerminal(prev, dock.projectPath, (entry) =>
            withDockOpen(selectDockTerminal(entry, fileId), true),
          ),
        );
        focusProjectTerminal();
        return;
      }
      for (const tab of tabsRef.current) {
        for (const pane of tab.terminalPanes ?? []) {
          if (!pane.files.some((file) => file.id === fileId)) continue;
          const showing =
            activeTabIdRef.current === tab.id &&
            tab.focusedId === pane.id &&
            pane.activeFileId === fileId;
          if (showing) {
            setComposerFocused(true);
            setProjectTerminalFocused(false);
            return;
          }
          setActiveTabId(tab.id);
          setTabs((prev) =>
            prev.map((entry) => {
              if (entry.id !== tab.id) return entry;
              return withSurfacePanes(
                { ...entry, focusedId: pane.id },
                "terminal",
                (entry.terminalPanes ?? []).map((item) =>
                  item.id === pane.id
                    ? { ...item, activeFileId: fileId }
                    : item,
                ),
              );
            }),
          );
          setProjectTerminalFocused(false);
          setComposerFocused(false);
          return;
        }
      }
    },
    [focusProjectTerminal],
  );

  const takeDockTerminal = useCallback(
    (fileId?: string) => {
      const projectPath = projectCwdRef.current;
      const dock = findProjectTerminal(projectTerminalsRef.current, projectPath);
      if (!dock) return null;
      const targetId = fileId ?? dock.pane.activeFileId;
      const file = dock.pane.files.find((entry) => entry.id === targetId);
      if (!file) return null;
      setProjectTerminals((prev) =>
        mapProjectTerminal(prev, projectPath, (entry) =>
          closeTerminalInDock(entry, file.id),
        ),
      );
      setProjectTerminalFocused(false);
      return file;
    },
    [],
  );

  const onNewTerminalTab = useCallback(() => {
    onOpenTerminal(gitCwd, true);
  }, [gitCwd, onOpenTerminal]);

  const onOpenTerminalInTopBar = useCallback(
    (fileId?: string) => {
      const existing = takeDockTerminal(fileId);
      if (!existing) {
        onOpenTerminal(gitCwd, true);
        return;
      }
      const tab = newTerminalWorkspaceTab(existing);
      appendTab(tab, sidebarCwd);
      setActiveTabId(tab.id);
      setComposerFocused(false);
    },
    [appendTab, gitCwd, onOpenTerminal, sidebarCwd, takeDockTerminal],
  );

  const onOpenTerminalBesideSession = useCallback(
    (fileId?: string) => {
      const existing = takeDockTerminal(fileId);
      if (!activeTab) {
        if (existing) {
          const tab = newTerminalWorkspaceTab(existing);
          appendTab(tab, sidebarCwd);
          setActiveTabId(tab.id);
          setComposerFocused(false);
          return;
        }
        onOpenTerminal(gitCwd, true);
        return;
      }
      const workdir = existing?.cwd || gitCwd;
      const file =
        existing ??
        newTerminalFile(
          workdir,
          nextTerminalTitle(activeTab, workdir),
          sidebarCwd,
        );
      setTabs((prev) =>
        prev.map((tab) =>
          tab.id === activeTab.id
            ? openTerminalTab(tab, file, undefined, "right")
            : tab,
        ),
      );
      setProjectTerminalFocused(false);
      setComposerFocused(false);
    },
    [
      activeTab,
      appendTab,
      gitCwd,
      onOpenTerminal,
      sidebarCwd,
      takeDockTerminal,
    ],
  );

  return {
    focusProjectTerminal,
    onOpenTerminal,
    onNewTerminal,
    onNewAgentTerminal,
    onNewTerminalInSession,
    onToggleProjectTerminal,
    onHideProjectTerminal,
    onProjectTerminalSide,
    onProjectTerminalSize,
    onSelectProjectTerminal,
    onReorderProjectTerminals,
    onCloseProjectTerminal,
    onCloseOtherProjectTerminals,
    onTerminalMetaChange,
    onToggleRunningTerminal,
    onNewTerminalTab,
    onOpenTerminalInTopBar,
    onOpenTerminalBesideSession,
  };
}
