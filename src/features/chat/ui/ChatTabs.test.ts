// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatTabs } from "./ChatTabs";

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

const titles: Record<string, string> = { a: "Hindi news plan", b: "Trip ideas" };

describe("the chat page's tab bar", () => {
  // The owner, 2026-10-28: open chats as tabs in the top bar like sessions,
  // with × to close and a new tab for a new chat.
  it("shows each open chat by its title, the shown one selected, and switches on a click", () => {
    const onShow = vi.fn();
    act(() =>
      root.render(
        createElement(ChatTabs, { tabs: ["a", "b", null], shown: "b", titleOf: (id: string) => titles[id]!, harnessOf: () => null, onShow, onClose: vi.fn(), onNew: vi.fn() }),
      ),
    );
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual(["Hindi news plan", "Trip ideas", "New chat"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    act(() => tabs[0]!.click());
    expect(onShow).toHaveBeenCalledWith("a");
  });

  it("closes a tab from its ×, and leaves + and search to the bar's icon row", () => {
    const onClose = vi.fn();
    act(() => root.render(createElement(ChatTabs, { tabs: ["a"], shown: "a", titleOf: (id: string) => titles[id]!, harnessOf: () => null, onShow: vi.fn(), onClose })));
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Close Hindi news plan"]')!.click());
    expect(onClose).toHaveBeenCalledWith("a");
    expect(host.querySelector('button[aria-label="Search chats"]')).toBeNull();
  });
});
