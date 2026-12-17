// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { cancelHarnessTurn, forgetHarnessSession } from "../../integrations/harness";
import { newDefaultSession, type Session } from "../../features/sessions/model/session";
import {
  rebaseProjectSessions,
  shouldPersistSession,
  type SessionSummary,
} from "../../features/sessions/data/sessionStore";
import { rememberLoadedSession } from "../../features/sessions/data/sessionCache";
import { sessionChildHarnesses } from "../../features/sessions/model/handoff";
import {
  loadSessionFolders,
  placeSessionInFolder,
  saveSessionFolders,
  type SessionFolderTarget,
} from "../../features/sessions/model/sessionFolders";
import {
  planProjectOpenRun,
  type ProjectOpenStep,
} from "../../features/projects/model/projectOpenRun";
import type { ProjectReturnMemory } from "../../features/projects/model/projectReturn";
import { addNotice, sortPicked } from "../../features/projects/model/startNotice";
import { reportInfo } from "../../features/notifications/model/errorNotices";
import {
  archiveProject,
  forgetProject,
  looksLikeProject,
  normalizeProjectPath,
  rememberProject,
  replaceProjectPath,
  sameProjectPath,
} from "../../features/projects/model/recents";
import { forgetProjectLocation } from "../../features/projects/model/projectLocation";
import { rebaseProjectData, removeProjectData } from "../../features/projects/model/projectData";
import { removeEngineProjectAutomations } from "../../features/projects/model/engineProjects";
import { forgetProjectBuiltinSetups } from "../../features/automations/model/builtinSetups";
import type { ProjectTerminalDock as ProjectTerminal } from "../../features/projects/model/projectTerminal";
import { loadProjectSidebarTab } from "../../features/settings/model/projectSidebarTab";
import type { SidebarTabId } from "../../features/settings/model/appearance";
import { filterTabsForProject } from "../../features/workspace/model/workspaceTabGroups";
import {
  isFilesystemTab,
  newTab,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import { invalidateProjectFiles } from "../../features/files/model/fileIndex";
import { notifyDirsChanged } from "../../features/files/model/fileTree";
import { rebaseCiRepairs } from "../../features/inbox/model/ciRepairTracking";
import type { SpaceSelection } from "../../features/spaces/model/spaces";
import { pickFolders } from "../../platform/tauri/fs";
import { isWebClient } from "../../platform/web/mode";
import { isEqualOrInside, pathKey, rebasePath } from "../../shared/lib/paths";
import { firstProject } from "../mobile/firstProject";
import { dropOpenFiles } from "../workspaceTabModel";
import type { useWorkspaceNavigation } from "./useWorkspaceNavigation";

/*
 * PROJECTS (`App.tsx` Workspace): opening one or several folders as projects
 * (planned from one snapshot, `projectOpenRun.ts`), picking them, placing a
 * session in a sidebar folder, removing a project (archived, or purged with
 * its data) and restoring it, following a project or file that moved on
 * disk (`applyProjectLocationChange`, also used by `useSubmitSession.ts`
 * after a renamed project resolves), and closing tabs of a deleted file.
 * A phone with no project yet opens the desktop's most recent one, once.
 */

type Recents = ReturnType<typeof rememberProject>;
type SetFlag = Dispatch<SetStateAction<boolean>>;

export type ProjectActionsInput = {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  persistSession: (session: Session | undefined) => void;
  invalidateLoadedSession: (sessionId: string) => void;
  loadedSessionCache: MutableRefObject<Map<string, Session>>;
  sessionLoads: MutableRefObject<Map<string, Promise<Session | null>>>;
  pendingPersist: MutableRefObject<Map<string, Session>>;
  lastPersisted: MutableRefObject<Map<string, string>>;
  turnGen: MutableRefObject<Map<string, number>>;
  setHistory: Dispatch<SetStateAction<SessionSummary[]>>;
  setStoredLinkedSessions: Dispatch<SetStateAction<SessionSummary[]>>;
  setLoadedProjects: Dispatch<SetStateAction<ReadonlySet<string>>>;
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  insertBeside: (
    prev: WorkspaceTab[],
    tab: WorkspaceTab,
    anchorId: string | undefined,
    cwd?: string,
  ) => WorkspaceTab[];
  activeTabId: string;
  activeTabIdRef: MutableRefObject<string>;
  setActiveTabId: (id: string) => void;
  activateTab: (id: string, paneId?: string, reason?: "session" | "workspace") => void;
  setComposerFocused: SetFlag;
  setDirtyFiles: Dispatch<SetStateAction<Set<string>>>;
  projectCwd: string;
  projectCwdRef: MutableRefObject<string>;
  setProjectCwd: Dispatch<SetStateAction<string>>;
  sidebarCwdRef: { readonly current: string };
  setRecents: Dispatch<SetStateAction<Recents>>;
  readProjectReturnMemory: () => ProjectReturnMemory;
  setSidebarTabSelection: Dispatch<
    SetStateAction<{ project: string; tab: SidebarTabId }>
  >;
  projectTerminalsRef: MutableRefObject<ProjectTerminal[]>;
  setProjectTerminals: Dispatch<SetStateAction<ProjectTerminal[]>>;
  desktopFolders: string[];
  workspaceNavigation: ReturnType<typeof useWorkspaceNavigation>;
  onCwdChange: (sessionId: string, cwd: string) => void;
  /** A folder the owner picked that can never be a project, and why (`NewProjectDialog.tsx`). */
  onRefusedFolder: (folder: string, place: string) => void;
  views: {
    setSearchViewOpen: SetFlag;
    setInboxViewOpen: SetFlag;
    setNotesViewOpen: SetFlag;
    setAutomationsViewOpen: SetFlag;
    setMemoryViewOpen: SetFlag;
    setNetworkViewOpen: SetFlag;
    setChatViewOpen: SetFlag;
    setDesignViewOpen?: SetFlag;
    setSpaceSelection: Dispatch<SetStateAction<SpaceSelection | null>>;
  };
};

export function useProjectActions(input: ProjectActionsInput) {
  const {
    sessionsRef,
    setSessions,
    persistSession,
    invalidateLoadedSession,
    loadedSessionCache,
    sessionLoads,
    pendingPersist,
    lastPersisted,
    turnGen,
    setHistory,
    setStoredLinkedSessions,
    setLoadedProjects,
    tabsRef,
    setTabs,
    insertBeside,
    activeTabId,
    activeTabIdRef,
    setActiveTabId,
    activateTab,
    setComposerFocused,
    setDirtyFiles,
    projectCwd,
    projectCwdRef,
    setProjectCwd,
    sidebarCwdRef,
    setRecents,
    readProjectReturnMemory,
    setSidebarTabSelection,
    projectTerminalsRef,
    setProjectTerminals,
    desktopFolders,
    workspaceNavigation,
    onCwdChange,
    onRefusedFolder,
    views: {
      setSearchViewOpen,
      setInboxViewOpen,
      setNotesViewOpen,
      setAutomationsViewOpen,
      setMemoryViewOpen,
      setNetworkViewOpen,
      setChatViewOpen,
      setDesignViewOpen,
      setSpaceSelection,
    },
  } = input;

  /**
   * Open a run of folders from one snapshot, committed in a single transition.
   *
   * Planning per folder from refs would read state React has not rendered yet,
   * so the whole run is planned first and applied here in selection order.
   */
  const openProjects = useCallback(
    (paths: readonly string[]) => {
      const steps = planProjectOpenRun({
        memory: readProjectReturnMemory(),
        tabs: tabsRef.current,
        sessions: sessionsRef.current,
        activeTabId: activeTabIdRef.current,
        paths,
      });
      const last = steps[steps.length - 1];
      if (!last) return;

      // After the early return, not before it. `pickFolders` hands back an
      // empty list when the picker is dismissed, and every path failing
      // `looksLikeProject` comes out the same way — so closing these first
      // meant cancelling a folder picker shut whatever the user had open.
      // Nothing below opens a project without also leaving one of these views.
      setSearchViewOpen(false);
      setInboxViewOpen(false);
      setNotesViewOpen(false);
      setAutomationsViewOpen(false);
      setMemoryViewOpen(false);
      setNetworkViewOpen(false);
      setChatViewOpen(false);
      setDesignViewOpen?.(false);
      setSpaceSelection(null);

      // At most one folder can take the blank session, and it keeps the
      // retargeting rules `onCwdChange` already owns.
      const blank = steps.find(
        (step): step is Extract<ProjectOpenStep, { action: "reuse-blank" }> =>
          step.action === "reuse-blank",
      );
      if (blank) onCwdChange(blank.sessionId, blank.path);

      const created = steps.filter(
        (step): step is Extract<ProjectOpenStep, { action: "create" }> =>
          step.action === "create",
      );
      if (created.length > 0) {
        setSessions((prev) => [...prev, ...created.map((step) => step.session)]);
        // Each tab sits beside the one before it in the run, so the folders keep
        // their selection order.
        setTabs((prev) =>
          created.reduce(
            (tabs, step) =>
              insertBeside(tabs, step.tab, step.besideTabId, step.path),
            prev,
          ),
        );
      }

      // The folder chosen last ends up focused.
      switch (last.action) {
        case "create":
          setProjectCwd(last.path);
          setActiveTabId(last.tab.id);
          setComposerFocused(true);
          break;
        case "activate":
          setProjectCwd(last.path);
          activateTab(last.tabId, last.paneId);
          break;
        case "keep":
          setProjectCwd(last.path);
          break;
        case "reuse-blank":
          // `onCwdChange` already moved to it.
          break;
      }
      // Every project opened is remembered, the one chosen last most recently.
      for (const step of steps) setRecents(rememberProject(step.path));
    },
    [activateTab, insertBeside, onCwdChange, readProjectReturnMemory],
  );

  const onSelectProject = useCallback(
    (path: string) => {
      workspaceNavigation.cancel();
      openProjects([path]);
      workspaceNavigation.selectProject(path);
    },
    [
      openProjects,
      workspaceNavigation.cancel,
      workspaceNavigation.selectProject,
    ],
  );

  // A PHONE WITH NO PROJECT YET opens the desktop's most recently used one, as
  // a tap in the Projects panel would (`mobile/firstProject.ts`): a newly
  // paired phone otherwise opened on that panel instead of a session. Once.
  const firstProjectPicked = useRef(false);
  useEffect(() => {
    if (!isWebClient() || firstProjectPicked.current || desktopFolders.length === 0) return;
    firstProjectPicked.current = true;
    const first = firstProject([projectCwd, sidebarCwdRef.current], desktopFolders);
    if (first) onSelectProject(first);
  }, [desktopFolders, onSelectProject, projectCwd]);

  const pickInto = useCallback(
    async (startAt?: string) => {
      // Several folders can be taken at once; each opens as its own project, and
      // the last one selected ends up focused. A folder that can never be added
      // as a project (the Desktop, the home folder, a drive's top:
      // `projectPlaces.ts`) is not opened; the owner is told why, and offered a
      // session there or a folder inside it. The others say what they are: a new
      // project (no code yet) or an existing one (`startNotice.ts`).
      const { accepted, refused } = await sortPicked(await pickFolders(undefined, startAt));
      if (accepted.length > 0) openProjects(accepted.map((item) => item.folder));
      for (const { folder, kind } of accepted) {
        const notice = kind ? addNotice(kind, folder) : null;
        if (notice) reportInfo(`project-add:${pathKey(folder)}`, notice.title, notice.detail);
      }
      if (refused[0]) onRefusedFolder(refused[0].folder, refused[0].why);
    },
    [openProjects, onRefusedFolder],
  );
  const pickProject = useCallback(() => pickInto(), [pickInto]);
  /** The picker opened inside `folder`: the way on from a folder that can't be a project. */
  const pickSubfolder = useCallback((folder: string) => pickInto(folder), [pickInto]);

  const onPlaceSessionInFolder = useCallback(
    (sessionId: string, target: SessionFolderTarget) => {
      const source = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      if (!source || !looksLikeProject(source.cwd)) return;
      const folders = loadSessionFolders(source.cwd);
      if (
        target.kind === "existing" &&
        !folders.some((folder) => folder.id === target.folderId)
      ) {
        return;
      }
      saveSessionFolders(
        source.cwd,
        placeSessionInFolder(folders, sessionId, target),
      );
    },
    [],
  );

  const onRemoveProject = useCallback(
    (path: string, options: { purgeData: boolean }) => {
      const normalized = normalizeProjectPath(path);
      const wasCurrent = sameProjectPath(projectCwdRef.current, normalized);
      const remaining = options.purgeData
        ? forgetProject(normalized)
        : archiveProject(normalized);
      if (options.purgeData) {
        forgetProjectLocation(normalized);
        setSidebarTabSelection((current) =>
          sameProjectPath(current.project, normalized)
            ? { project: "~", tab: loadProjectSidebarTab("~") }
            : current,
        );
      }
      setRecents(remaining);

      const tabs = tabsRef.current;
      const sessions = sessionsRef.current;
      const projectTabs = filterTabsForProject(tabs, sessions, normalized);
      const projectTabIds = new Set(projectTabs.map((tab) => tab.id));
      const projectSessions = sessions.filter((session) =>
        sameProjectPath(session.cwd, normalized),
      );
      const projectSessionIds = new Set(
        projectSessions.map((session) => session.id),
      );

      if (options.purgeData) {
        const cachedOrLoading = new Set([
          ...loadedSessionCache.current.keys(),
          ...sessionLoads.current.keys(),
        ]);
        for (const sessionId of cachedOrLoading) {
          invalidateLoadedSession(sessionId);
        }
        for (const session of projectSessions) {
          pendingPersist.current.delete(session.id);
          if (session.busy) {
            turnGen.current.set(
              session.id,
              (turnGen.current.get(session.id) ?? 0) + 1,
            );
            for (const id of sessionChildHarnesses(session)) {
              void cancelHarnessTurn(id, session.id);
            }
          }
          for (const id of sessionChildHarnesses(session)) {
            void forgetHarnessSession(id, session.id);
          }
          lastPersisted.current.delete(session.id);
        }
        void removeProjectData(normalized);
      } else {
        for (const session of projectSessions) {
          if (session.busy) continue;
          if (shouldPersistSession(session)) {
            rememberLoadedSession(loadedSessionCache.current, session);
          }
          persistSession(session);
          pendingPersist.current.delete(session.id);
          for (const id of sessionChildHarnesses(session)) {
            void forgetHarnessSession(id, session.id);
          }
        }
        // Even on sidebar Remove (Archive), close & strip this project's Proxy and Auditor automations
        // in Inmem immediately so removed projects never leave orphan Proxy/Auditor entries running!
        forgetProjectBuiltinSetups(normalized);
        void removeEngineProjectAutomations(normalized)
          .catch(() => undefined)
          .finally(() => forgetProjectBuiltinSetups(normalized));
      }

      let nextTabs = tabs.filter((tab) => !projectTabIds.has(tab.id));
      let nextSessions = sessions.filter((session) => {
        if (!projectSessionIds.has(session.id)) return true;
        return !options.purgeData && session.busy;
      });
      let nextActiveTabId = activeTabIdRef.current;

      if (nextTabs.length === 0) {
        const fallback = nextSessions[0];
        const session = newDefaultSession("~", fallback?.runtimeMode);
        const tab = newTab(session.id);
        nextSessions = [...nextSessions, session];
        nextTabs = [tab];
        nextActiveTabId = tab.id;
      } else if (projectTabIds.has(nextActiveTabId)) {
        nextActiveTabId = nextTabs[0]?.id ?? nextActiveTabId;
      }

      sessionsRef.current = nextSessions;
      tabsRef.current = nextTabs;
      activeTabIdRef.current = nextActiveTabId;
      setSessions(nextSessions);
      setTabs(nextTabs);
      if (nextActiveTabId !== activeTabId) {
        setActiveTabId(nextActiveTabId);
      }
      setDirtyFiles((prev) => {
        const updated = new Set(prev);
        for (const tab of projectTabs) {
          for (const file of [
            ...tab.editorPanes.flatMap((pane) => pane.files),
            ...(tab.terminalPanes ?? []).flatMap((pane) => pane.files),
          ]) {
            updated.delete(file.id);
          }
        }
        return updated;
      });
      setProjectTerminals((prev) =>
        prev.filter((dock) => !sameProjectPath(dock.projectPath, normalized)),
      );

      if (wasCurrent) {
        const next = remaining.find((item) => looksLikeProject(item.path));
        if (next) {
          onSelectProject(next.path);
          setProjectCwd(next.path);
        } else {
          setProjectCwd("~");
          setComposerFocused(true);
        }
      }
    },
    [activeTabId, invalidateLoadedSession, onSelectProject, persistSession],
  );

  const onRestoreProject = useCallback(
    (path: string) => {
      setRecents(rememberProject(path));
      onSelectProject(path);
    },
    [onSelectProject],
  );

  const onFileMoved = useCallback((from: string, to: string) => {
    invalidateProjectFiles();
    setTabs((prev) =>
      prev.map((tab) => {
        return {
          ...tab,
          editorPanes: tab.editorPanes.map((pane) => ({
            ...pane,
            files: pane.files.map((file) =>
              isFilesystemTab(file)
                ? { ...file, path: rebasePath(file.path, from, to) }
                : file,
            ),
          })),
        };
      }),
    );
  }, []);

  const applyProjectLocationChange = useCallback(
    async (from: string, to: string) => {
      await rebaseProjectSessions(from, to);
      rebaseCiRepairs(from, to);

      const nextSessions = sessionsRef.current.map((session) =>
        sameProjectPath(session.cwd, from) ? { ...session, cwd: to } : session,
      );
      sessionsRef.current = nextSessions;
      setSessions(nextSessions);
      for (const [id, session] of loadedSessionCache.current) {
        if (sameProjectPath(session.cwd, from)) {
          loadedSessionCache.current.set(id, { ...session, cwd: to });
        }
      }
      for (const [id, session] of pendingPersist.current) {
        if (sameProjectPath(session.cwd, from)) {
          pendingPersist.current.set(id, { ...session, cwd: to });
        }
      }
      setHistory((current) =>
        current.map((session) =>
          sameProjectPath(session.cwd, from)
            ? { ...session, cwd: to }
            : session,
        ),
      );
      setStoredLinkedSessions((current) =>
        current.map((session) =>
          sameProjectPath(session.cwd, from)
            ? { ...session, cwd: to }
            : session,
        ),
      );
      setLoadedProjects((current) => {
        const next = new Set(current);
        next.delete(normalizeProjectPath(from));
        next.add(normalizeProjectPath(to));
        return next;
      });

      if (sameProjectPath(projectCwdRef.current, from)) {
        projectCwdRef.current = to;
        setProjectCwd(to);
      }
      const nextDocks = projectTerminalsRef.current.map((dock) =>
        sameProjectPath(dock.projectPath, from)
          ? { ...dock, projectPath: to }
          : dock,
      );
      projectTerminalsRef.current = nextDocks;
      setProjectTerminals(nextDocks);
      rebaseProjectData(from, to);
      setSidebarTabSelection((current) =>
        sameProjectPath(current.project, from)
          ? { ...current, project: pathKey(to) }
          : current,
      );
      setRecents(replaceProjectPath(from, to));
      onFileMoved(from, to);
      notifyDirsChanged();
    },
    [onFileMoved],
  );

  const onFileDeleted = useCallback((path: string) => {
    invalidateProjectFiles();
    const dropped = new Set<string>();
    for (const tab of tabsRef.current) {
      for (const pane of tab.editorPanes) {
        for (const file of pane.files) {
          if (isFilesystemTab(file) && isEqualOrInside(file.path, path)) {
            dropped.add(file.id);
          }
        }
      }
    }
    setTabs((prev) =>
      prev.map((tab) =>
        dropOpenFiles(tab, (filePath) => isEqualOrInside(filePath, path)),
      ),
    );
    if (dropped.size === 0) return;
    setDirtyFiles((prev) => {
      const next = new Set(prev);
      for (const id of dropped) next.delete(id);
      return next;
    });
  }, []);

  return {
    onSelectProject,
    pickProject,
    pickSubfolder,
    onPlaceSessionInFolder,
    onRemoveProject,
    onRestoreProject,
    onFileMoved,
    applyProjectLocationChange,
    onFileDeleted,
  };
}
