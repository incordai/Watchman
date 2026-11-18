// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ColorScheme } from "../../settings/model/appearance";
import type { WorkspaceTab } from "../../workspace/model/layout";
import { isEqualOrInside } from "../../../shared/lib/paths";

/*
 * Watchman Whiteboard follows Watchman's look (the owner, 2026-11-17: "when the app is dark it's dark, with the
 * same transparency as Watchman's main app"). The board asks Watchman to show its link with `wm=1` in the hash
 * (src-tauri/resources/whiteboard/skills/talk-on-board/scripts/lib/watchman-tab.js `watchmanLink`). Watchman adds
 * `theme` (its colour scheme) and `glass` (1: the tab's page is see-through, so the board shows the app behind it:
 * its glass, or its plain colour when glass is off), and sends the link again when the scheme changes. The board
 * page reads both (page/look.mjs). A hash never reaches the board's server, and the board only gets what it asked
 * for: no link of another site is changed.
 */

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** A board link: http(s) on this computer whose hash says `wm=1`. */
export function isBoardLink(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (!LOOPBACK.has(parsed.hostname)) return false;
  return new URLSearchParams(parsed.hash.slice(1)).get("wm") === "1";
}

/** `url` with Watchman's theme and see-through flag in its hash when it is a board link; any other link as it is. */
export function withBoardLook(url: string, scheme: ColorScheme, seeThrough: boolean): string {
  if (!isBoardLink(url)) return url;
  const at = url.indexOf("#");
  const params = new URLSearchParams(url.slice(at + 1));
  params.set("theme", scheme);
  params.set("glass", seeThrough ? "1" : "0");
  return `${url.slice(0, at)}#${params.toString()}`;
}

/*
 * ONE BOARD, ONE WATCHMAN TAB (the owner, 2026-11-17). Every agent's open_board, and every draw that brings the board
 * up (watchman-tab.js showBoard), asks Watchman to show the board. Watchman shows the tab already on the board's origin
 * and never opens a second one; it reloads that tab only for a link that differs from what it shows (`open=` from a
 * board with no live page, or a new token). Used by `App.tsx` openBrowserTab (the workspace's tabs) and
 * `chatBrowserTabs.ts` openInChat (the Chat page's).
 */

/** The origin of `url` (scheme, host, port), or null when it is no address. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Whether `url` is a page on the same board as the board link `boardUrl` (its origin). */
export function onBoardOrigin(url: string, boardUrl: string): boolean {
  const origin = originOf(boardUrl);
  return isBoardLink(boardUrl) && origin !== null && originOf(url) === origin;
}

/** The link as the board reads it: its hash without Watchman's own `theme` and `glass`. */
function boardPage(url: string): string {
  const at = url.indexOf("#");
  if (at < 0) return url;
  const params = new URLSearchParams(url.slice(at + 1));
  params.delete("theme");
  params.delete("glass");
  return `${url.slice(0, at)}#${params.toString()}`;
}

/** Whether the board tab showing `shown` already shows `asked` (Watchman's own look params aside): then no reload. */
export function sameBoardPage(shown: string, asked: string): boolean {
  return boardPage(shown) === boardPage(asked);
}

/** Where the board's tab is in the workspace: the browser file on the board's origin, in any top-level tab and pane. */
export type BoardTabPlace = { tabId: string; paneId: string; fileId: string; url: string };

/** The workspace's board tab for the board link `url`, or null when it has none (or `url` is no board link). */
export function findBoardTab(url: string, tabs: readonly WorkspaceTab[]): BoardTabPlace | null {
  if (!isBoardLink(url)) return null;
  for (const tab of tabs) {
    for (const pane of tab.editorPanes) {
      for (const file of pane.files) {
        const shown = file.browser?.url;
        if (shown && onBoardOrigin(shown, url)) return { tabId: tab.id, paneId: pane.id, fileId: file.id, url: shown };
      }
    }
  }
  return null;
}

/**
 * Where an opening placed by an agent's working folder goes (the owner, 2026-11-17: the board opened as a standalone
 * page, in no project and not in the Chat page): `project`, the known project the folder is in (the nearest, or the
 * project whose `<project>-worktrees` folder holds it); `chat`, the Chat page's tabs, for a folder in no project (the
 * chat workspace, anywhere else); `here`, no folder given, or none that is absolute (a session with no project,
 * "~"): where openings went before. Used by `App.tsx` openBrowserTab for `browser.openLocal` (runtime/browser_tab.rs,
 * which carries the folder) and an agent session's `browser.open` (agentTools.ts, its session's folder).
 */
export type BoardPlace = { kind: "project"; projectCwd: string } | { kind: "chat" } | { kind: "here" };

export function boardPlacement(cwd: string | null | undefined, projects: readonly string[]): BoardPlace {
  const folder = cwd?.trim();
  if (!folder || !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(folder)) return { kind: "here" };
  let best: string | null = null;
  for (const project of projects) {
    const inside = isEqualOrInside(folder, project) || isEqualOrInside(folder, `${trimEnd(project)}-worktrees`);
    if (inside && (best === null || trimEnd(project).length > trimEnd(best).length)) best = project;
  }
  return best === null ? { kind: "chat" } : { kind: "project", projectCwd: best };
}

/**
 * Whether the Chat page is shown after an opening (the owner, 2026-11-17: the board must never sit hidden under the
 * Chat page). `went`: where the tab is, the Chat page's tabs or a workspace tab; `board`: it is Watchman Whiteboard's.
 * A tab in the Chat page's tabs shows that page; the board, or anything placed in a project, in a workspace tab puts
 * the Chat page aside; any other workspace opening leaves the view as it is. Used by `App.tsx` openBrowserTab.
 */
export function chatViewAfterOpening(opening: {
  place: BoardPlace;
  went: "chat" | "workspace";
  board: boolean;
  chatOpen: boolean;
}): boolean {
  if (opening.went === "chat") return true;
  if (opening.board || opening.place.kind === "project") return false;
  return opening.chatOpen;
}

/** `path` without a trailing separator. */
function trimEnd(path: string): string {
  return path.replace(/[\\/]+$/, "");
}

/** `tab` with the board's file `fileId` made the shown file of its pane `paneId`. */
export function withBoardFileShown(tab: WorkspaceTab, paneId: string, fileId: string): WorkspaceTab {
  return {
    ...tab,
    editorPanes: tab.editorPanes.map((pane) => (pane.id === paneId ? { ...pane, activeFileId: fileId } : pane)),
  };
}
