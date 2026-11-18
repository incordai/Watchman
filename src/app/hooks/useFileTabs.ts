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
import { flushSync } from "react-dom";
import { sessionWorkCwd, type Session } from "../../features/sessions/model/session";
import { planTitle } from "../../features/sessions/model/plan";
import {
  findSurfacePane,
  newEditorWorkspaceTab,
  newFileTab,
  newPlanTab,
  openEditorTab,
  openWorkspaceFile,
  pinEditorFile,
  surfacePanes,
  withSurfacePanes,
  type WorkspaceTab,
} from "../../features/workspace/model/layout";
import {
  rememberOpenedFile,
  resolveFileOpenRequest,
} from "../../features/files/model/fileIndex";
import { loadFileTabMode } from "../../features/settings/model/settings";
import type {
  EditorNavigationTarget,
  OpenFileFn,
} from "../../features/search/model/search";

/*
 * FILES IN THE WORKSPACE (`App.tsx` Workspace): opening a file (in its own
 * workspace tab or beside the active session, per the file-tab setting;
 * an unpinned open is a preview the next one replaces), opening a plan as a
 * tab, pinning, and the dirty and error state an editor reports.
 */

type SetFlag = Dispatch<SetStateAction<boolean>>;

export type FileTabsInput = {
  tabsRef: MutableRefObject<WorkspaceTab[]>;
  setTabs: Dispatch<SetStateAction<WorkspaceTab[]>>;
  activeTabId: string;
  activeTabIdRef: MutableRefObject<string>;
  activateTab: (id: string, paneId?: string, reason?: "session" | "workspace") => void;
  setActiveTabId: (id: string) => void;
  insertBesideActive: (
    prev: WorkspaceTab[],
    tab: WorkspaceTab,
    cwd?: string,
  ) => WorkspaceTab[];
  sessionsRef: MutableRefObject<Session[]>;
  gitCwdRef: { readonly current: string };
  sidebarCwdRef: { readonly current: string };
  editorNavigationToken: MutableRefObject<number>;
  setEditorNavigation: Dispatch<SetStateAction<EditorNavigationTarget | null>>;
  setDirtyFiles: Dispatch<SetStateAction<Set<string>>>;
  setFileErrorCounts: Dispatch<SetStateAction<Map<string, number>>>;
  setProjectTerminalFocused: SetFlag;
  setComposerFocused: SetFlag;
};

export function useFileTabs(input: FileTabsInput) {
  const {
    tabsRef,
    setTabs,
    activeTabId,
    activeTabIdRef,
    activateTab,
    setActiveTabId,
    insertBesideActive,
    sessionsRef,
    gitCwdRef,
    sidebarCwdRef,
    editorNavigationToken,
    setEditorNavigation,
    setDirtyFiles,
    setFileErrorCounts,
    setProjectTerminalFocused,
    setComposerFocused,
  } = input;

  const onOpenFile = useCallback<OpenFileFn>(
    (path, navigation, options) => {
      void (async () => {
        const fileCwd = gitCwdRef.current;
        const fileProjectCwd = sidebarCwdRef.current;
        const resolved = await resolveFileOpenRequest(fileCwd, path, options);
        rememberOpenedFile(fileCwd, resolved);
        const tab = tabsRef.current.find(
          (entry) => entry.id === activeTabIdRef.current,
        );
        if (!tab) return;
        const file = newFileTab(
          resolved,
          fileCwd,
          false,
          undefined,
          fileProjectCwd,
        );
        const pin = !!options?.pin;
        if (loadFileTabMode() === "workspace") {
          // Built once: the updater may run twice in StrictMode.
          const created = newEditorWorkspaceTab(
            pin ? file : { ...file, preview: true },
          );
          let target: { tabId: string; paneId?: string } | undefined;
          // Select inside the updater, not from `tabsRef`: two opens resuming
          // before a render would otherwise both miss the preview and append
          // twice. flushSync runs the updater now so `target` is set below.
          flushSync(() => {
            setTabs((prev) => {
              const result = openWorkspaceFile(
                prev,
                file,
                created,
                (tabs, tab) => insertBesideActive(tabs, tab, fileProjectCwd),
                pin,
              );
              target = result;
              return result.tabs;
            });
          });
          if (target?.paneId) activateTab(target.tabId, target.paneId);
          else if (target) setActiveTabId(target.tabId);
          setProjectTerminalFocused(false);
          setComposerFocused(false);
          if (navigation) {
            editorNavigationToken.current += 1;
            setEditorNavigation({
              path: resolved,
              ...navigation,
              token: editorNavigationToken.current,
            });
          }
          return;
        }
        setTabs((prev) =>
          prev.map((entry) => {
            if (entry.id !== tab.id) return entry;
            const focusedSession = sessionsRef.current.find(
              (session) => session.id === entry.focusedId,
            );
            return openEditorTab(entry, file, {
              split: focusedSession?.blocks.length === 0 ? "left" : "right",
              pin,
            });
          }),
        );
        if (navigation) {
          editorNavigationToken.current += 1;
          setEditorNavigation({
            path: resolved,
            ...navigation,
            token: editorNavigationToken.current,
          });
        }
        setComposerFocused(false);
      })();
    },
    [activateTab, insertBesideActive],
  );

  const onOpenPlan = useCallback(
    (sessionId: string, blockId: string) => {
      const tab = tabsRef.current.find((entry) => entry.id === activeTabId);
      const session = sessionsRef.current.find(
        (entry) => entry.id === sessionId,
      );
      const block = session?.blocks.find((entry) => entry.id === blockId);
      if (!tab || !session || !block) return;
      const file = {
        ...newPlanTab(
          session.id,
          block.id,
          planTitle(block.text),
          sessionWorkCwd(session),
        ),
        ...(session.worktreeCwd ? { projectCwd: session.cwd } : {}),
      };
      setTabs((prev) =>
        prev.map((entry) =>
          entry.id === tab.id ? openEditorTab(entry, file) : entry,
        ),
      );
      setComposerFocused(false);
    },
    [activeTabId],
  );

  const onPinFile = useCallback((fileId: string) => {
    setTabs((prev) => {
      const next = prev.map((tab) => pinEditorFile(tab, fileId));
      return next.some((tab, index) => tab !== prev[index]) ? next : prev;
    });
  }, []);

  const onFileDirtyChange = useCallback(
    (fileId: string, dirty: boolean) => {
      // An edited preview must not be replaced by the next click.
      if (dirty) onPinFile(fileId);
      setDirtyFiles((prev) => {
        if (prev.has(fileId) === dirty) return prev;
        const next = new Set(prev);
        if (dirty) next.add(fileId);
        else next.delete(fileId);
        return next;
      });
    },
    [onPinFile],
  );

  /** The editor reports 0 as it unmounts, so closed tabs drop out on their own. */
  const onFileErrorCountChange = useCallback(
    (fileId: string, count: number) => {
      setFileErrorCounts((prev) => {
        if ((prev.get(fileId) ?? 0) === count) return prev;
        const next = new Map(prev);
        if (count > 0) next.set(fileId, count);
        else next.delete(fileId);
        return next;
      });
    },
    [],
  );

  const onSelectFileSurface = useCallback((paneId: string, fileId: string) => {
    setTabs((prev) =>
      prev.map((tab) => {
        const found = findSurfacePane(tab, paneId);
        if (!found) return tab;
        return withSurfacePanes(
          { ...tab, focusedId: paneId },
          found.kind,
          surfacePanes(tab, found.kind).map((pane) =>
            pane.id === paneId ? { ...pane, activeFileId: fileId } : pane,
          ),
        );
      }),
    );
    setComposerFocused(false);
  }, []);

  return {
    onOpenFile,
    onOpenPlan,
    onPinFile,
    onFileDirtyChange,
    onFileErrorCountChange,
    onSelectFileSurface,
  };
}
