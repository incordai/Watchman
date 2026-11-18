// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  BROWSER_TAB_TITLE,
  firstLeafId,
  focusedFileTab,
  isCommitTab,
  isFilesystemTab,
  isTerminalTab,
  leafIds,
  previewWorkspaceFile,
  removePane,
  siblingLeafId,
  type EditorPane,
  type FilePaneTab,
  type WorkspaceTab,
} from "../features/workspace/model/layout";
import { displayPath, projectName } from "../shared/lib/paths";
import { isBlankSession } from "../features/projects/model/projectReturn";
import {
  sessionDisplayTitle,
  sessionNeedsInput,
  type HarnessId,
  type Session,
} from "../features/sessions/model/session";
import { releaseNotesTitle } from "./model/releaseNotes";
import { terminalTabLabel } from "../features/terminal/model/terminalTab";
import { basename, type GitFileDiffKind } from "../platform/tauri/fs";
import type { Tab as TitleTab } from "./shell/TitleBar";

/*
 * What the workspace (`App.tsx` Workspace) reads off its tabs: the title
 * bar's view of a tab (`toTitleTab`), which change or commit a tab shows, a
 * session's provider sign-in key, and a tab with deleted files dropped.
 */

export function conversationTitle(session: Session): string {
  const title = sessionDisplayTitle(session.title, session.harness);
  return title === "New session" ? "" : title;
}

export function lastUserBlockId(session: Session): string | undefined {
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    if (session.blocks[i]?.role === "user") return session.blocks[i]?.id;
  }
  return undefined;
}

export function providerSignInRequestKey(session: Session): string {
  const lastBlockId = session.blocks[session.blocks.length - 1]?.id;
  return `${session.id}:${lastUserBlockId(session) ?? lastBlockId ?? "auth"}`;
}

export function selectedChangePath(
  tab: WorkspaceTab,
  gitCwd?: string,
): string | undefined {
  const file = focusedFileTab(tab);
  if (!file || !isFilesystemTab(file) || !file.review) return undefined;
  return displayPath(file.path, gitCwd || file.cwd);
}

export function selectedChangeKind(tab: WorkspaceTab): GitFileDiffKind | undefined {
  const file = focusedFileTab(tab);
  return file?.review ? file.changeKind : undefined;
}

export function selectedCommitSha(tab: WorkspaceTab): string | undefined {
  const focused = focusedFileTab(tab);
  if (focused && isCommitTab(focused)) return focused.commit.sha;
  for (const pane of tab.editorPanes) {
    const file = pane.files.find((entry) => entry.id === pane.activeFileId);
    if (file && isCommitTab(file)) return file.commit.sha;
  }
}

export function isBlankWorkspaceTab(tab: WorkspaceTab, sessions: Session[]): boolean {
  if (tab.editorPanes.some((pane) => pane.files.length > 0)) return false;
  if ((tab.terminalPanes ?? []).some((pane) => pane.files.length > 0))
    return false;
  const ids = leafIds(tab.layout);
  if (ids.length !== 1) return false;
  return isBlankSession(sessions.find((entry) => entry.id === ids[0]));
}

/** The tab's agents, focused first: each once, then those working and those finished unseen. */
function tabHarnesses(ordered: Session[], unseenFinishedIds: ReadonlySet<string>) {
  const seen = new Set<HarnessId>();
  const harnesses: HarnessId[] = [];
  const busySeen = new Set<HarnessId>();
  const busyHarnesses: HarnessId[] = [];
  const doneSeen = new Set<HarnessId>();
  const doneHarnesses: HarnessId[] = [];
  for (const session of ordered) {
    if (session.busy && !sessionNeedsInput(session) && !busySeen.has(session.harness)) {
      busySeen.add(session.harness);
      busyHarnesses.push(session.harness);
    }
    if (unseenFinishedIds.has(session.id) && !doneSeen.has(session.harness)) {
      doneSeen.add(session.harness);
      doneHarnesses.push(session.harness);
    }
    if (seen.has(session.harness)) continue;
    seen.add(session.harness);
    harnesses.push(session.harness);
  }
  return { harnesses, busyHarnesses, doneHarnesses };
}

function fileTabLabel(file: FilePaneTab): string {
  if (file.plan?.title?.trim()) return file.plan.title.trim();
  if (file.releaseNotes) return releaseNotesTitle(file.releaseNotes.version);
  // A browser tab's page title (`layout.ts` updateBrowserTab), not a file name.
  if (file.browser) return file.path.trim() || BROWSER_TAB_TITLE;
  return file.terminal ? terminalTabLabel(file) : basename(file.path);
}

function fileTabKey(file: FilePaneTab): string {
  if (file.terminal) return `terminal:${file.id}`;
  if (file.plan) return `plan:${file.plan.blockId}`;
  return file.releaseNotes ? `release-notes:${file.releaseNotes.version}` : file.path;
}

/** The tab's file names, each once: the focused pane's active file first, then the other panes' active ones, then the rest. */
function tabFiles(tab: WorkspaceTab): string[] {
  const files: string[] = [];
  const seenKeys = new Set<string>();
  const pushFile = (file: FilePaneTab) => {
    const key = fileTabKey(file);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    files.push(fileTabLabel(file));
  };
  const focusedPane =
    tab.editorPanes.find((pane) => pane.id === tab.focusedId) ??
    (tab.terminalPanes ?? []).find((pane) => pane.id === tab.focusedId);
  const otherPanes = [
    ...tab.editorPanes.filter((pane) => pane.id !== focusedPane?.id),
    ...(tab.terminalPanes ?? []).filter((pane) => pane.id !== focusedPane?.id),
  ];
  const panes = focusedPane ? [focusedPane, ...otherPanes] : otherPanes;
  for (const pane of panes) {
    const active = pane.files.find((file) => file.id === pane.activeFileId);
    if (active) pushFile(active);
  }
  for (const pane of panes) {
    for (const file of pane.files) pushFile(file);
  }
  return files;
}

function tabProject(focused: Session | undefined, tab: WorkspaceTab): string {
  if (focused) return projectName(focused.cwd);
  const focusedFile = focusedFileTab(tab);
  return focusedFile ? projectName(focusedFile.projectCwd ?? focusedFile.cwd) : "~";
}

/** A workspace tab as the title bar shows it (`TitleBar.tsx` Tab). */
export function toTitleTab(
  tab: WorkspaceTab,
  sessions: Session[],
  dirtyFiles: Set<string>,
  unseenFinishedIds: ReadonlySet<string>,
): TitleTab {
  const paneIds = leafIds(tab.layout);
  const tabSessions = paneIds
    .map((id) => sessions.find((session) => session.id === id))
    .filter((session): session is Session => session != null);
  const sessionFocused = tabSessions.some((session) => session.id === tab.focusedId);
  const fileFocused =
    !sessionFocused &&
    (tab.editorPanes.some((pane) => pane.id === tab.focusedId) ||
      (tab.terminalPanes ?? []).some((pane) => pane.id === tab.focusedId));
  const focused = sessions.find((session) => session.id === tab.focusedId) ?? tabSessions[0];
  const ordered = focused
    ? [focused, ...tabSessions.filter((session) => session.id !== focused.id)]
    : tabSessions;
  const agents = tabHarnesses(ordered, unseenFinishedIds);
  const hasTerminal = (tab.terminalPanes ?? []).some((pane) => pane.files.some(isTerminalTab));

  return {
    id: tab.id,
    project: tabProject(focused, tab),
    title: focused ? conversationTitle(focused) : "",
    more: tabSessions.filter((session) => session.id !== focused?.id).map(conversationTitle).filter(Boolean),
    sessionCount: tabSessions.length,
    sessionIds: ordered.map((session) => session.id),
    ...agents,
    files: tabFiles(tab),
    multiPane: paneIds.length > 1,
    fileFocused,
    blank: isBlankWorkspaceTab(tab, sessions),
    dirty: tab.editorPanes.some((pane) =>
      pane.files.some((file) => isFilesystemTab(file) && dirtyFiles.has(file.id)),
    ),
    terminal: hasTerminal && agents.harnesses.length === 0,
    browser: focusedFileTab(tab)?.browser ? true : undefined,
    browserUrl: focusedFileTab(tab)?.browser?.url,
    previewFileId: previewWorkspaceFile(tab)?.id,
    groupId: tab.groupId,
  };
}

/** The tab without the files `shouldDrop` names; a pane left empty closes, its focus going to a sibling. */
export function dropOpenFiles(
  tab: WorkspaceTab,
  shouldDrop: (path: string) => boolean,
): WorkspaceTab {
  let layout = tab.layout;
  let focusedId = tab.focusedId;
  const editorPanes: EditorPane[] = [];
  for (const pane of tab.editorPanes) {
    const files = pane.files.filter(
      (file) => !isFilesystemTab(file) || !shouldDrop(file.path),
    );
    if (files.length === 0) {
      const sibling = siblingLeafId(layout, pane.id);
      const withoutPane = removePane(layout, pane.id);
      if (withoutPane) {
        layout = withoutPane;
        if (focusedId === pane.id)
          focusedId = sibling ?? firstLeafId(withoutPane);
      }
      continue;
    }
    editorPanes.push({
      ...pane,
      files,
      activeFileId: files.some((file) => file.id === pane.activeFileId)
        ? pane.activeFileId
        : files[0].id,
    });
  }
  return { ...tab, layout, focusedId, editorPanes };
}

export function sameSettings(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
): boolean {
  const left = a ?? {};
  const right = b ?? {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (left[key] !== right[key]) return false;
  }
  return true;
}
