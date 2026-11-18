// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  boardPlacement,
  chatViewAfterOpening,
  findBoardTab,
  isBoardLink,
  sameBoardPage,
  withBoardFileShown,
  withBoardLook,
} from "./boardLook";
import { newBrowserFile, newEditorWorkspaceTab, newFileTab, type WorkspaceTab } from "../../workspace/model/layout";

/*
 * WHERE THE BOARD OPENS (the owner, 2026-11-17: it opened as a standalone page, in no project and not in the Chat
 * page). An agent outside a Watchman chat (a terminal) asks the runtime's browser.openLocal with its working folder;
 * the board opens in the tabs of the project that folder belongs to, else in the Chat page's tabs. A request with no
 * folder (an older board) opens where it did before.
 */
describe("where the board opens", () => {
  const projects = ["D:/Projects/app", "D:/Projects/app/sub", "/Users/o/site"];

  it("opens in the project the agent's folder belongs to, the nearest one, worktrees included", () => {
    expect(boardPlacement("D:/Projects/app/src", projects)).toEqual({ kind: "project", projectCwd: "D:/Projects/app" });
    expect(boardPlacement("D:\\Projects\\app\\sub\\x", projects)).toEqual({ kind: "project", projectCwd: "D:/Projects/app/sub" });
    expect(boardPlacement("/Users/o/site", projects)).toEqual({ kind: "project", projectCwd: "/Users/o/site" });
    expect(boardPlacement("D:/Projects/app-worktrees/fix-1", projects)).toEqual({ kind: "project", projectCwd: "D:/Projects/app" });
  });

  it("opens in the Chat page's tabs for a folder in no project, never as a standalone page", () => {
    expect(boardPlacement("C:/Users/o/AppData/Roaming/ai.incord.watchman/chat-workspace", projects)).toEqual({ kind: "chat" });
    expect(boardPlacement("D:/Projects/application", projects)).toEqual({ kind: "chat" });
  });

  it("with no folder, opens where it did before", () => {
    expect(boardPlacement(null, projects)).toEqual({ kind: "here" });
    expect(boardPlacement("  ", projects)).toEqual({ kind: "here" });
    // A session with no project ("~") or any folder that is not absolute names no place.
    expect(boardPlacement("~", projects)).toEqual({ kind: "here" });
    expect(boardPlacement("relative/dir", projects)).toEqual({ kind: "here" });
  });

  // The owner, 2026-11-17: the board must never sit hidden under the Chat page. FAILS if the board's workspace tab
  // is shown while the Chat page stays over it, or an opening in the Chat page's tabs leaves that page closed.
  it("shows the page the board is on, so it is never hidden under the Chat page", () => {
    const project = { kind: "project", projectCwd: "D:/Projects/app" } as const;
    // The one board is in a workspace tab: the Chat page steps aside, wherever the opening was placed.
    expect(chatViewAfterOpening({ place: { kind: "chat" }, went: "workspace", board: true, chatOpen: true })).toBe(false);
    expect(chatViewAfterOpening({ place: { kind: "here" }, went: "workspace", board: true, chatOpen: true })).toBe(false);
    expect(chatViewAfterOpening({ place: project, went: "workspace", board: false, chatOpen: true })).toBe(false);
    // In the Chat page's tabs: the Chat page is shown.
    expect(chatViewAfterOpening({ place: { kind: "chat" }, went: "chat", board: true, chatOpen: false })).toBe(true);
    // Any other page an agent opens in its session's workspace leaves the owner where they are (as before).
    expect(chatViewAfterOpening({ place: { kind: "here" }, went: "workspace", board: false, chatOpen: true })).toBe(true);
    expect(chatViewAfterOpening({ place: { kind: "here" }, went: "workspace", board: false, chatOpen: false })).toBe(false);
  });
});

/*
 * ONE BOARD, ONE WATCHMAN TAB (the owner, 2026-11-17): every agent's open_board, and every draw that brings the
 * board up, asks Watchman to show the board; Watchman finds the tab already showing the board's origin and shows
 * it again, reloading it only for a link that differs (open=, a new token), never a second tab.
 */
describe("the board's one tab", () => {
  const asked = "http://127.0.0.1:47830/#t=TOK&wm=1";
  const shown = "http://127.0.0.1:47830/#t=TOK&wm=1&theme=dark&glass=1";

  it("is the browser tab on the board's origin, in any workspace tab and any pane", () => {
    const site = newEditorWorkspaceTab(newBrowserFile("https://example.com/", "/p"));
    const boardFile = newBrowserFile(shown, "/p");
    const board: WorkspaceTab = newEditorWorkspaceTab(newFileTab("/p/readme.md", "/p"));
    board.editorPanes = [...board.editorPanes, { ...board.editorPanes[0], id: "pane-board", files: [boardFile], activeFileId: boardFile.id }];
    expect(findBoardTab(asked, [site, board])).toEqual({ tabId: board.id, paneId: "pane-board", fileId: boardFile.id, url: shown });
    expect(findBoardTab(asked, [site])).toBeNull();
    // A board link only: another local page never takes the board's tab, nor the board another page's.
    expect(findBoardTab("http://127.0.0.1:47830/#t=TOK", [board])).toBeNull();
    expect(findBoardTab("http://127.0.0.1:5173/#wm=1", [board])).toBeNull();
  });

  it("is shown as it is for the same board page, and reloaded for a fresh or different link", () => {
    expect(sameBoardPage(shown, asked)).toBe(true);
    expect(sameBoardPage(shown, `${asked}&open=123`)).toBe(false);
    expect(sameBoardPage(shown, "http://127.0.0.1:47830/#t=OTHER&wm=1")).toBe(false);
  });

  it("is made the shown file of its pane", () => {
    const first = newBrowserFile("https://example.com/", "/p");
    const boardFile = newBrowserFile(shown, "/p");
    const tab = newEditorWorkspaceTab(first);
    tab.editorPanes = [{ ...tab.editorPanes[0], files: [first, boardFile], activeFileId: first.id }];
    const paneId = tab.editorPanes[0].id;
    expect(withBoardFileShown(tab, paneId, boardFile.id).editorPanes[0].activeFileId).toBe(boardFile.id);
    expect(withBoardFileShown(tab, paneId, boardFile.id).editorPanes[0].files).toHaveLength(2);
  });
});

/*
 * Watchman Whiteboard follows Watchman's look (the owner, 2026-11-17: "when the app is dark it's dark, with the
 * same transparency as Watchman's main app"). The board asks Watchman to show its link with `wm=1` in the hash
 * (resources/whiteboard .../lib/watchman-tab.js watchmanLink); Watchman adds its theme and whether the tab shows
 * what is behind it, and the board page applies both (page/look.mjs).
 */
describe("the board link", () => {
  it("is a page on this computer whose hash says wm=1", () => {
    expect(isBoardLink("http://127.0.0.1:47830/#t=TOK&wm=1")).toBe(true);
    expect(isBoardLink("http://localhost:47830/#wm=1")).toBe(true);
    expect(isBoardLink("http://[::1]:47830/#t=x&wm=1")).toBe(true);
    expect(isBoardLink("http://127.0.0.1:47830/#t=TOK")).toBe(false);
    expect(isBoardLink("https://example.com/#wm=1")).toBe(false);
    expect(isBoardLink("http://192.168.1.4:47830/#wm=1")).toBe(false);
    expect(isBoardLink("not a link")).toBe(false);
  });

  it("gets Watchman's theme and see-through flag, replacing any it had, keeping the token", () => {
    expect(withBoardLook("http://127.0.0.1:47830/#t=TOK&wm=1", "dark", true)).toBe(
      "http://127.0.0.1:47830/#t=TOK&wm=1&theme=dark&glass=1",
    );
    expect(withBoardLook("http://127.0.0.1:47830/#t=TOK&wm=1&theme=dark&glass=1", "light", false)).toBe(
      "http://127.0.0.1:47830/#t=TOK&wm=1&theme=light&glass=0",
    );
  });

  it("leaves every other link as it is", () => {
    expect(withBoardLook("https://example.com/#a=1", "dark", true)).toBe("https://example.com/#a=1");
    expect(withBoardLook("http://127.0.0.1:5173/", "dark", true)).toBe("http://127.0.0.1:5173/");
  });
});

/*
 * Every tab page is built see-through (src-tauri/src/browser/tabs.rs), so the board shows the app behind it. The
 * start script `opaque_pages.js` gives every OTHER page the browser's normal background, first in the page, so a
 * site's own background still wins and no site is ever see-through.
 */
describe("the tab page's start script", () => {
  const script = readFileSync(join(__dirname, "../../../../src-tauri/src/browser/opaque_pages.js"), "utf8");
  const run = (href: string) => {
    for (const old of document.querySelectorAll("style[data-watchman-opaque]")) old.remove();
    const location = new URL(href);
    // The script reads `location`; jsdom's can't change origin, so it gets a stand-in.
    new Function("location", "window", "document", script)(location, window, document);
    return document.querySelector("style[data-watchman-opaque]");
  };

  it("gives a site the normal background, first in the page", () => {
    const style = run("https://example.com/");
    expect(style?.textContent).toBe(":root{background:Canvas}");
    expect(document.documentElement.firstChild).toBe(style);
  });

  it("leaves the board see-through when Watchman's tab shows what's behind it", () => {
    expect(run("http://127.0.0.1:47830/#t=TOK&wm=1&theme=dark&glass=1")).toBeNull();
  });

  it("keeps the normal background for the board without glass, and for a local page that is not the board", () => {
    expect(run("http://127.0.0.1:47830/#t=TOK&wm=1&theme=dark&glass=0")).not.toBeNull();
    expect(run("http://127.0.0.1:5173/#glass=1")).not.toBeNull();
  });
});
