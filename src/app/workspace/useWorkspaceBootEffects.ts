// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { registerAllAccountFolders } from "../../features/providers/model/accountFolders";
import { syncResearchAtStart } from "../../features/chat/model/research/researchEngineSync";
import { syncIncodeKeysAtStart } from "../../features/providers/model/providerKeys";
import { loadResearchSettings } from "../../features/chat/model/research/researchSettings";
import { isWebClient } from "../../platform/web/mode";
import { unlessServing } from "../../platform/tauri/serving";
import { rememberProjectLocation } from "../../features/projects/model/projectLocation";
import {
  lastProjectPath,
  loadArchivedProjects,
  looksLikeProject,
  rememberProject,
  sameProjectPath,
  subscribeArchivedProjects,
  type RecentProject,
} from "../../features/projects/model/recents";
import {
  fetchEngineProjectFolders,
  loadCachedEngineFolders,
  mergeEngineProjects,
  subscribeEngineProjectRemoved,
  subscribeEngineProjects,
} from "../../features/projects/model/engineProjects";
import {
  clearError,
  reasonText,
  reportError,
} from "../../features/notifications/model/errorNotices";
import { onceEngineSettled } from "../../features/account/model/engineHost";
import { reportPastCrashes } from "../../features/notifications/model/crashLog";
import { startBoardVoice } from "../../features/whiteboard/model/voiceOnBoard";
import { preloadNavigationWhenIdle } from "../model/preloadNavigation";
import { loadNotes } from "../../features/notes";
import type { Session } from "../../features/sessions/model/session";
import {
  AutomationsView,
  InboxView,
  NotesView,
} from "./WorkspaceLazySurfaces";

function refreshEngineFolders(
  setEngineFolders: Dispatch<SetStateAction<string[]>>,
  say: string,
) {
  fetchEngineProjectFolders().then(
    (folders) => {
      setEngineFolders(folders);
      clearError("projects:engine-list");
    },
    (reason: unknown) =>
      reportError("projects:engine-list", "Couldn't read the engine's projects", {
        say,
        details: reasonText(reason),
      }),
  );
}

function useEngineAndArchivedProjectSubscriptions() {
  const [engineFolders, setEngineFolders] = useState(loadCachedEngineFolders);
  const [archivedPaths, setArchivedPaths] = useState(() =>
    loadArchivedProjects().map((item) => item.path),
  );
  useEffect(
    () =>
      subscribeArchivedProjects(() =>
        setArchivedPaths(loadArchivedProjects().map((item) => item.path)),
      ),
    [],
  );
  useEffect(
    () =>
      unlessServing(() =>
        onceEngineSettled(() =>
          refreshEngineFolders(
            setEngineFolders,
            "The sidebar shows only the projects you opened in this window. Check that Incord is running.",
          ),
        ),
      ),
    [],
  );
  useEffect(
    () =>
      unlessServing(() =>
        subscribeEngineProjects(() =>
          refreshEngineFolders(
            setEngineFolders,
            "A new project may not show in the sidebar until you restart Watchman.",
          ),
        ),
      ),
    [],
  );
  useEffect(
    () =>
      subscribeEngineProjectRemoved((removed) =>
        setEngineFolders((prev) =>
          prev.filter((folder) => !sameProjectPath(folder, removed)),
        ),
      ),
    [],
  );
  return { engineFolders, archivedPaths };
}

function useDesktopStartupAndFallbackEffects(opts: {
  recents: RecentProject[];
  setProjectCwd: Dispatch<SetStateAction<string>>;
  setRecents: Dispatch<SetStateAction<RecentProject[]>>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  notesEnabled: boolean;
}) {
  const { recents, setProjectCwd, setRecents, setSessions, notesEnabled } = opts;
  useEffect(() => {
    if (isWebClient()) return;
    void reportPastCrashes();
    void registerAllAccountFolders();
    syncResearchAtStart(loadResearchSettings);
    syncIncodeKeysAtStart();
  }, []);
  useEffect(() => (isWebClient() ? undefined : startBoardVoice()), []);
  useEffect(() => {
    for (const project of recents) {
      void rememberProjectLocation(project.path).catch(() => undefined);
    }
  }, [recents]);
  useEffect(() => {
    if (lastProjectPath()) return;
    void invoke<string>("default_cwd")
      .then((cwd) => {
        if (!looksLikeProject(cwd)) return;
        setProjectCwd(cwd);
        setRecents((prev) => (prev.length > 0 ? prev : rememberProject(cwd)));
        setSessions((prev) => prev.map((s) => (s.cwd === "~" ? { ...s, cwd } : s)));
      })
      .catch(() => {});
  }, [setProjectCwd, setRecents, setSessions]);
  useEffect(
    () =>
      preloadNavigationWhenIdle([
        InboxView.preload,
        AutomationsView.preload,
        ...(notesEnabled ? [NotesView.preload, loadNotes] : []),
      ]),
    [notesEnabled],
  );
}

export function useWorkspaceProjectLists(opts: {
  projectCwd: string;
  setProjectCwd: Dispatch<SetStateAction<string>>;
  recents: RecentProject[];
  setRecents: Dispatch<SetStateAction<RecentProject[]>>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  notesEnabled: boolean;
}) {
  const { projectCwd } = opts;
  const { engineFolders, archivedPaths } = useEngineAndArchivedProjectSubscriptions();
  const [desktopFolders, setDesktopFolders] = useState<string[]>([]);
  const desktopFoldersRef: MutableRefObject<string[]> = useRef<string[]>([]);

  const loadDesktopFolders = useCallback(
    () =>
      invoke<{ cwd: string }[]>("session_list_projects").then(
        (projects) => {
          const folders = projects.map((project) => project.cwd);
          desktopFoldersRef.current = folders;
          setDesktopFolders(folders);
          clearError("projects:desktop-list");
        },
        (reason: unknown) =>
          reportError("projects:desktop-list", "Couldn't read the desktop's projects", {
            say: "The project list could not be loaded from your computer. Try again in a moment.",
            details: reasonText(reason),
          }),
      ),
    [],
  );

  useEffect(() => {
    if (!isWebClient()) return;
    void loadDesktopFolders();
  }, [loadDesktopFolders]);

  useEffect(
    () =>
      subscribeEngineProjectRemoved((removed) => {
        desktopFoldersRef.current = desktopFoldersRef.current.filter(
          (folder) => !sameProjectPath(folder, removed),
        );
        setDesktopFolders((prev) =>
          prev.filter((folder) => !sameProjectPath(folder, removed)),
        );
      }),
    [],
  );

  useDesktopStartupAndFallbackEffects(opts);

  const [openedProjects, setOpenedProjects] = useState<string[]>(() =>
    projectCwd && projectCwd !== "~" ? [projectCwd] : [],
  );
  const openedProjectsRef = useRef(openedProjects);
  openedProjectsRef.current = openedProjects;
  useEffect(() => {
    if (!projectCwd || projectCwd === "~") return;
    setOpenedProjects((prev) =>
      prev.some((path) => sameProjectPath(path, projectCwd)) ? prev : [...prev, projectCwd],
    );
  }, [projectCwd]);

  const sidebarProjects = useMemo(
    () => mergeEngineProjects(opts.recents, [...engineFolders, ...desktopFolders], archivedPaths),
    [opts.recents, engineFolders, desktopFolders, archivedPaths],
  );

  return {
    desktopFolders,
    desktopFoldersRef,
    loadDesktopFolders,
    sidebarProjects,
    openedProjects,
    openedProjectsRef,
  };
}
