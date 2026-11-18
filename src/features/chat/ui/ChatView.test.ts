// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The chat itself is not under test here, only the window chrome around it: a stand-in page with
// a chat list, drawing whatever browser panel it is handed where the real one does.
vi.mock("./ChatPage", async () => {
  const react = await import("react");
  const { ChatBrowserPage } = await import("./chatTopBar");
  return {
    ChatPage: () =>
      react.createElement(
        "div",
        { "data-fake-chat-page": "" },
        react.createElement("nav", { "aria-label": "Chat history" }),
        react.useContext(ChatBrowserPage),
      ),
  };
});
// The minimize/maximize/close buttons call the Tauri window, absent here.
vi.mock("../../../app/shell/WindowControls", () => ({ WindowControls: () => null }));
const { ChatView } = await import("./ChatView");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("the chat window's top bar", () => {
  // The owner, 2026-10-28: the session window's Notes, Browser, Terminal and
  // Search icons in the chat's top bar too; 2026-10-29: there while the rail is
  // minimised, as a session's title bar holds them.
  it("carries the session window's icons, each running its action", () => {
    const actions = { onOpenNotes: vi.fn(), onOpenBrowser: vi.fn(), onNewAgentTerminal: vi.fn(), onSearch: vi.fn() };
    act(() =>
      root.render(createElement(ChatView, { besideRail: true, compactRail: true, onClose: () => {}, titleActions: actions })),
    );
    const bar = host.querySelector('[data-app-chat] > div')!;
    const press = (label: string) => act(() => bar.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!.click());
    press("Notes");
    press("Open Browser");
    press("New Agent Terminal");
    press("Go to File");
    expect(actions.onOpenNotes).toHaveBeenCalledTimes(1);
    expect(actions.onOpenBrowser).toHaveBeenCalledTimes(1);
    expect(actions.onNewAgentTerminal).toHaveBeenCalledTimes(1);
    expect(actions.onSearch).toHaveBeenCalledTimes(1);
  });

  it("shows only the icons that work where it runs", () => {
    act(() =>
      root.render(
        createElement(ChatView, { besideRail: true, compactRail: true, onClose: () => {}, titleActions: { onSearch: vi.fn() } }),
      ),
    );
    const bar = host.querySelector('[data-app-chat] > div')!;
    expect(bar.querySelector('button[aria-label^="Go to File"]')).not.toBeNull();
    expect(bar.querySelector('button[aria-label="Open Browser"]')).toBeNull();
  });

  // The owner, 2026-10-29: with the rail open the row heads the chat list
  // (`ChatPage.tsx`), as a session's Workspace header holds it, not this bar.
  it("leaves the icon row to the chat list while the rail is open", () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {}, titleActions: { onOpenNotes: vi.fn() } })));
    expect(host.querySelector('[data-app-chat] > div button[aria-label="Notes"]')).toBeNull();
  });
});

describe("a browser page on the chat page", () => {
  // The owner, 2026-11-10, the third report: opening a browser tab hid the whole chat page, the
  // chat list with it, and the bar's block over the list (sized from the list) shrank to nothing,
  // so the tabs slid left. The page stays; the browser takes only the conversation's place.
  it("keeps the chat page and its list shown, and hands the page the browser to draw", () => {
    const bar = { tabs: [], active: "page-1", onSelect: vi.fn(), onClose: vi.fn(), onLeave: vi.fn() };
    const browser = createElement("div", { "data-test-browser": "" });
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {}, browserBar: bar, browser })));
    const main = host.querySelector("main")!;
    expect(main.className).not.toContain("hidden");
    expect(main.querySelector('nav[aria-label="Chat history"]')).not.toBeNull();
    expect(main.querySelector("[data-fake-chat-page] [data-test-browser]")).not.toBeNull();
    expect(host.querySelectorAll("[data-test-browser]")).toHaveLength(1);
  });
});
