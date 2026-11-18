// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { TerminalMetaPatch } from "../../terminal/model/terminalTab";
import type { FilePaneTab } from "../../workspace/model/layout";
import { onBoardOrigin, sameBoardPage } from "./boardLook";

/**
 * The Watchman Browser tabs of the Chat page. A project's browser tabs live in
 * its workspace, which the Chat page covers: a link clicked in a chat opened a
 * tab nobody could see (the owner, 2026-11-06: the browser "only opens in the
 * project window"). These tabs are the Chat page's own: not in any session's tab
 * list, and a session's are not in these. Each is the same `FilePaneTab` with a
 * `browser` address that the workspace uses, shown by the same `BrowserTabView`.
 */
export type ChatBrowser = { tabs: FilePaneTab[]; active: string | null };

export const NO_CHAT_BROWSER: ChatBrowser = { tabs: [], active: null };

/**
 * Whether an address opens in the Chat page's browser rather than the workspace's:
 * while the Chat page is shown, for what the owner does (a link clicked, the Open
 * Browser icon or menu, which ask with no request) and for a link; not for an agent's
 * `browser.open`, which belongs to its session, nor when another page is shown.
 */
export function opensInChat(chatShown: boolean, origin: "link" | "agent" | null, hasRequest: boolean): boolean {
  return chatShown && (!hasRequest || origin === "link");
}

/** What opening an address in the Chat page came to. */
export type ChatOpening = {
  state: ChatBrowser;
  /** The tab that shows the address, or that is waiting for one. */
  id: string;
  /** `new` made a tab; `shown` found the active tab already on the address; `waiting` went back to the empty tab already open. */
  how: "new" | "shown" | "waiting";
  /** The board's one tab was shown with a link that differs from its page's: the caller loads the link in it. */
  reload?: boolean;
};

/**
 * The same rules as `App.tsx` `openBrowserTab` has for the workspace: the active tab
 * already on `url` is just shown; an empty address goes back to the empty tab
 * already open, never a second one; anything else is a new tab, made by `make`.
 */
export function openInChat(state: ChatBrowser, url: string, make: () => FilePaneTab): ChatOpening {
  // One board, one tab (boardLook.ts): the board's tab is shown again, reloaded only for a link that differs.
  const board = state.tabs.find((tab) => tab.browser?.url && onBoardOrigin(tab.browser.url, url));
  if (board?.browser) {
    return { state: { ...state, active: board.id }, id: board.id, how: "shown", reload: !sameBoardPage(board.browser.url, url) };
  }
  const active = state.tabs.find((tab) => tab.id === state.active);
  if (url && active?.browser?.url === url) return { state, id: active.id, how: "shown" };
  if (!url) {
    const waiting = state.tabs.find((tab) => tab.browser && !tab.browser.url);
    if (waiting) return { state: { ...state, active: waiting.id }, id: waiting.id, how: "waiting" };
  }
  const tab = make();
  return { state: { tabs: [...state.tabs, tab], active: tab.id }, id: tab.id, how: "new" };
}

/** Shows tab `id`; the state as it was when there is none. */
export function selectChatTab(state: ChatBrowser, id: string): ChatBrowser {
  return state.tabs.some((tab) => tab.id === id) && state.active !== id ? { ...state, active: id } : state;
}

/** Closes tab `id`; when it was the active one the next tab (else the one before) is. */
export function closeChatTab(state: ChatBrowser, id: string): ChatBrowser {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  const active = state.active === id ? (tabs[index] ?? tabs[index - 1] ?? null)?.id ?? null : state.active;
  return { tabs, active };
}

/** A page's title (the tab's label) and address, as it reports them (`BrowserTabView` `onMetaChange`). */
export function patchChatTab(state: ChatBrowser, id: string, patch: Pick<TerminalMetaPatch, "title" | "url">): ChatBrowser {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.id !== id || !tab.browser) return tab;
    const path = patch.title?.trim() || tab.path;
    const url = patch.url ?? tab.browser.url;
    if (path === tab.path && url === tab.browser.url) return tab;
    changed = true;
    return { ...tab, path, browser: { url } };
  });
  return changed ? { ...state, tabs } : state;
}
