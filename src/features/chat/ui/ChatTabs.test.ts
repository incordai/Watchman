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
        createElement(ChatTabs, { tabs: ["a", "b", null], shown: "b", titleOf: (id: string) => titles[id]!, onShow, onClose: vi.fn(), onNew: vi.fn() }),
      ),
    );
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual(["Hindi news plan", "Trip ideas", "New chat"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    act(() => tabs[0]!.click());
    expect(onShow).toHaveBeenCalledWith("a");
  });

  it("closes a tab from its × and opens a new chat from +", () => {
    const onClose = vi.fn();
    const onNew = vi.fn();
    act(() => root.render(createElement(ChatTabs, { tabs: ["a"], shown: "a", titleOf: (id: string) => titles[id]!, onShow: vi.fn(), onClose, onNew })));
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Close Hindi news plan"]')!.click());
    expect(onClose).toHaveBeenCalledWith("a");
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="New chat tab"]')!.click());
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  // The owner, 2026-10-28: + and search on the chat's top bar, like the session window's.
  it("searches the chats from the bar", () => {
    const onSearch = vi.fn();
    act(() => root.render(createElement(ChatTabs, { tabs: [null], shown: null, titleOf: () => "", onShow: vi.fn(), onClose: vi.fn(), onNew: vi.fn(), onSearch })));
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Search chats"]')!.click());
    expect(onSearch).toHaveBeenCalledTimes(1);
  });
});
