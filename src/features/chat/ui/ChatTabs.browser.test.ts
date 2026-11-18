// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../sessions/model/linkPreview", () => ({ siteIcon: () => Promise.resolve(null) }));

import type { FilePaneTab } from "../../workspace/model/layout";
import { ChatTabs } from "./ChatTabs";
import { ChatBrowserBar, type ChatBrowserBarState } from "./chatTopBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

const page = (id: string, path: string) => ({ id, path, browser: { url: `https://${id}.example/` } }) as unknown as FilePaneTab;

async function render(active: string | null) {
  const bar: ChatBrowserBarState = {
    tabs: [page("a", "Alpha"), page("b", "Beta")],
    active,
    onSelect: vi.fn(),
    onClose: vi.fn(),
    onLeave: vi.fn(),
  };
  const onShow = vi.fn();
  const tabs = createElement(ChatTabs, { tabs: ["c1", null], shown: "c1", titleOf: () => "My chat", harnessOf: () => "claude", onShow, onClose: vi.fn() });
  await act(async () => {
    root.render(createElement(ChatBrowserBar.Provider, { value: bar }, tabs));
  });
  return { bar, onShow };
}

const tabNamed = (name: string) => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === name)!;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

// The owner, 2026-11-06: a browser page opens as a tab on the top bar, not in a second window, and
// every tab is one size, a new chat's too.
describe("the Chat page's top bar", () => {
  it("lists the chats and then the browser pages in one bar", async () => {
    await render(null);
    expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(["My chat", "New chat", "Alpha", "Beta"]);
    expect(host.querySelectorAll('[role="tablist"]')).toHaveLength(1);
  });

  it("makes every tab the same size, a new chat's and a page's too", async () => {
    await render(null);
    const shapes = [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.parentElement!.className.split(" ").filter((name) => /^(h-|w-|min-w-|shrink)/.test(name)).join(" "));
    expect(new Set(shapes).size).toBe(1);
    expect(shapes[0]).toContain("w-56");
  });

  it("shows the AI's icon on a chat tab, as a session tab does, and none on the proxy's", async () => {
    await render(null);
    expect(tabNamed("My chat").querySelector("svg, img")).not.toBeNull();
    await act(async () => {
      root.render(createElement(ChatTabs, { tabs: ["c1"], shown: "c1", titleOf: () => "Proxy", harnessOf: () => null, onShow: vi.fn(), onClose: vi.fn() }));
    });
    expect(tabNamed("Proxy").querySelector("svg, img")).toBeNull();
  });

  it("marks one tab: the page while a page is shown, else the chat", async () => {
    await render("b");
    expect(tabNamed("Beta").getAttribute("aria-selected")).toBe("true");
    expect(tabNamed("My chat").getAttribute("aria-selected")).toBe("false");
    await render(null);
    expect(tabNamed("Beta").getAttribute("aria-selected")).toBe("false");
    expect(tabNamed("My chat").getAttribute("aria-selected")).toBe("true");
  });

  it("opens a page from its tab, and going to a chat leaves the page open behind it", async () => {
    const { bar, onShow } = await render("b");
    await act(async () => tabNamed("Alpha").click());
    expect(bar.onSelect).toHaveBeenCalledWith("a");
    await act(async () => tabNamed("My chat").click());
    expect(bar.onLeave).toHaveBeenCalled();
    expect(onShow).toHaveBeenCalledWith("c1");
    expect(bar.onClose).not.toHaveBeenCalled();
  });

  it("closes a page with its own ×", async () => {
    const { bar } = await render("a");
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Close Beta"]')!.click());
    expect(bar.onClose).toHaveBeenCalledWith("b");
  });
});
