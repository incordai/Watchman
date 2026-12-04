// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FilePaneTab } from "../../workspace/model/layout";
import {
  closeChatTab,
  NO_CHAT_BROWSER,
  openInChat,
  opensInChat,
  patchChatTab,
  selectChatTab,
  type ChatBrowser,
} from "./chatBrowserTabs";

let made = 0;
const tab = (url: string): FilePaneTab => ({ id: `t${++made}`, path: "Watchman Browser", cwd: "~", browser: { url } });
const stateOf = (...tabs: FilePaneTab[]): ChatBrowser => ({ tabs, active: tabs.at(-1)?.id ?? null });

describe("the Chat page's browser tabs", () => {
  it("opens the first address as a tab and shows it, with no project anywhere", () => {
    const opening = openInChat(NO_CHAT_BROWSER, "https://example.com/a", () => tab("https://example.com/a"));
    expect(opening.how).toBe("new");
    expect(opening.state.tabs).toHaveLength(1);
    expect(opening.state.active).toBe(opening.id);
  });

  it("makes one tab per address, the newest shown, and shows the active tab again instead of opening it twice", () => {
    const first = openInChat(NO_CHAT_BROWSER, "https://a.example", () => tab("https://a.example"));
    const second = openInChat(first.state, "https://b.example", () => tab("https://b.example"));
    expect(second.state.tabs).toHaveLength(2);
    expect(second.state.active).toBe(second.id);
    const again = openInChat(second.state, "https://b.example", () => tab("https://b.example"));
    expect(again).toMatchObject({ how: "shown", id: second.id });
    expect(again.state.tabs).toHaveLength(2);
  });

  it("goes back to the empty tab already open instead of making another", () => {
    const first = openInChat(NO_CHAT_BROWSER, "", () => tab(""));
    const other = openInChat(first.state, "https://a.example", () => tab("https://a.example"));
    const again = openInChat(other.state, "", () => tab(""));
    expect(again).toMatchObject({ how: "waiting", id: first.id });
    expect(again.state.tabs).toHaveLength(2);
    expect(again.state.active).toBe(first.id);
  });

  // One board, one tab (the owner, 2026-11-17): the board asked for again shows its tab, wherever it is in the
  // Chat page's tabs; it reloads only for a link that differs (open=, a new token).
  it("shows the board's tab again instead of opening a second, and says when it must reload", () => {
    const board = tab("http://127.0.0.1:47830/#t=TOK&wm=1&theme=dark&glass=1");
    const other = tab("https://a.example");
    const state: ChatBrowser = { tabs: [board, other], active: other.id };
    const again = openInChat(state, "http://127.0.0.1:47830/#t=TOK&wm=1", () => tab("never"));
    expect(again).toMatchObject({ how: "shown", id: board.id, reload: false });
    expect(again.state).toEqual({ tabs: [board, other], active: board.id });
    const fresh = openInChat(state, "http://127.0.0.1:47830/#t=TOK&wm=1&open=5", () => tab("never"));
    expect(fresh).toMatchObject({ how: "shown", id: board.id, reload: true });
    expect(fresh.state.tabs).toHaveLength(2);
  });

  it("keeps its tabs when the page is left and come back to: the state is only changed by the owner's own acts", () => {
    const opened = openInChat(NO_CHAT_BROWSER, "https://a.example", () => tab("https://a.example")).state;
    expect(selectChatTab(opened, opened.active ?? "")).toBe(opened);
    expect(selectChatTab(opened, "no-such-tab")).toBe(opened);
  });

  it("closes a tab and shows its neighbour; the last close leaves nothing", () => {
    const [a, b, c] = [tab("https://a.example"), tab("https://b.example"), tab("https://c.example")];
    const all: ChatBrowser = { tabs: [a, b, c], active: b.id };
    expect(closeChatTab(all, b.id)).toEqual({ tabs: [a, c], active: c.id });
    expect(closeChatTab({ tabs: [a, b, c], active: c.id }, c.id)).toEqual({ tabs: [a, b], active: b.id });
    expect(closeChatTab(all, a.id)).toEqual({ tabs: [b, c], active: b.id });
    expect(closeChatTab(all, "no-such-tab")).toBe(all);
    expect(closeChatTab(stateOf(a), a.id)).toEqual(NO_CHAT_BROWSER);
  });

  it("takes a page's title as the tab's label and its address as the tab's", () => {
    const a = tab("https://a.example");
    const state = stateOf(a);
    const patched = patchChatTab(state, a.id, { title: "  Example  ", url: "https://a.example/next" });
    expect(patched.tabs[0]).toMatchObject({ path: "Example", browser: { url: "https://a.example/next" } });
    expect(patchChatTab(patched, a.id, { title: "Example" })).toBe(patched);
    expect(patchChatTab(patched, "no-such-tab", { title: "x" })).toBe(patched);
  });

  // The route of every opening: where the owner is looking, a link or the icon opens there.
  it("sends a link and the Open Browser icon to Chat while the Chat page is shown, and an agent's page to its session", () => {
    // A link clicked in Chat (a request, from a link): Chat. With no project open at all as well.
    expect(opensInChat(true, "link", true)).toBe(true);
    // The Open Browser icon or menu on the Chat page (no request).
    expect(opensInChat(true, null, false)).toBe(true);
    // An agent's browser.open belongs to its session even while Chat is shown.
    expect(opensInChat(true, "agent", true)).toBe(false);
    expect(opensInChat(true, null, true)).toBe(false);
    // Any other page shown (a project's workspace): a link or the icon opens there, as before.
    expect(opensInChat(false, "link", true)).toBe(false);
    expect(opensInChat(false, null, false)).toBe(false);
    expect(opensInChat(false, "agent", true)).toBe(false);
  });

  it("is wired in workspace browser hooks and surfaces: the route, the Chat tabs beside the chat, and a log line for where each opening went", () => {
    const hook = readFileSync(new URL("../../../app/workspace/useWorkspaceBrowserAndCapture.ts", import.meta.url), "utf8");
    const surfaces = readFileSync(new URL("../../../app/workspace/WorkspacePageSurfaces.tsx", import.meta.url), "utf8");
    expect(hook).toContain("opensInChat(chatViewOpen, request ? openingOrigin(request) : null, Boolean(request))");
    expect(hook).toContain("shouldOpenInChatBrowser(place, core.chatViewOpenRef.current, request)");
    expect(hook).toContain("openInChat(core.chatBrowserRef.current, url,");
    expect(hook).toContain("in=chat ${opening.how}");
    expect(hook).toContain("in=project new");
    expect(surfaces).toContain("<ChatBrowserPanel");
    expect(surfaces).toContain("visible={core.chatViewOpen}");
    const link = readFileSync(new URL("./openLink.ts", import.meta.url), "utf8");
    expect(link).toContain('askForBrowserTab(link, "link")');
  });

  it("is not a session's tab list: it holds only what Chat opened", () => {
    const sessionTab = tab("https://project.example");
    const chat = openInChat(NO_CHAT_BROWSER, "https://chat.example", () => tab("https://chat.example"));
    expect(chat.state.tabs.map((t) => t.id)).not.toContain(sessionTab.id);
  });
});
