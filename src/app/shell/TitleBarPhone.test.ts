// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ on: true, openList: vi.fn() }));
vi.mock("./WindowControls", () => ({ WindowControls: () => null }));
// A phone's browser is neither a Mac nor Windows: the case that showed the window title.
vi.mock("../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/tauri/platform")>()),
  IS_MAC: false,
  IS_WIN: false,
}));
vi.mock("../mobile/phoneLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mobile/phoneLayout")>()),
  isPhoneMode: () => phone.on,
}));
vi.mock("../mobile/phoneSplit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mobile/phoneSplit")>()),
  usePhoneListOpener: () => phone.openList,
}));

import { TitleBar, type Tab } from "./TitleBar";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  phone.on = true;
  phone.openList.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function tab(id: string): Tab {
  return { id, project: "incord-code", title: id, more: [], sessionCount: 1, harnesses: [], busyHarnesses: [], files: [] };
}

const onClose = vi.fn();

function bar(onSelect = vi.fn()) {
  onClose.mockReset();
  act(() =>
    root.render(
      createElement(TitleBar, {
        tabs: [tab("first"), tab("second"), tab("third")],
        activeId: "first",
        cwd: "/project",
        onToggleSidebar: vi.fn(),
        onNew: vi.fn(),
        onSelect,
        onClose,
        onCloseMany: vi.fn(),
        onReorder: vi.fn(),
      }),
    ),
  );
  return onSelect;
}

const tabButton = (id: string) => container.querySelector<HTMLElement>(`[data-title-tab-id="${id}"] button`)!;

describe("the title bar on a phone", () => {
  it("lets the tabs fill the bar — at least half each, the rest a swipe away — with no second title beside them", () => {
    bar();
    const slot = container.querySelector(`[data-title-tab-id="first"]`)!;
    expect(slot.className).toContain("flex-1");
    expect(slot.className).toContain("min-w-[calc(50%-2px)]");
    // The window title, which repeated the open tab's name and took half the bar.
    expect(container.querySelector(".justify-center.px-4")).toBeNull();
  });

  it("lets a finger on a tab swipe the strip sideways", () => {
    bar();
    const item = tabButton("second").parentElement!;
    expect(item.className).toContain("touch-pan-x");
    expect(item.className).not.toContain("touch-none");
  });

  it("switches on a tap of any tab, the open one too, and never opens the side menu", () => {
    const onSelect = bar();
    // A real touch: the press, then the tap. A tab drag starting on the press swallowed the tap.
    act(() => {
      container
        .querySelector(`[data-title-tab-id="first"] > div`)!
        .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "touch" }));
      tabButton("first").click();
    });
    act(() => tabButton("second").click());
    expect(onSelect.mock.calls).toEqual([["first"], ["second"]]);
    expect(phone.openList).not.toHaveBeenCalled();
  });

  it("shows every tab's close button without a hover, big enough for a finger, and closes that tab", () => {
    bar();
    const close = container.querySelector<HTMLButtonElement>(`[data-title-tab-id="second"] button[title="Close Tab"]`)!;
    expect(close.className).toContain("opacity-100");
    expect(close.className).not.toContain("opacity-0");
    expect(close.className).toContain("size-7");
    act(() => close.click());
    expect(onClose).toHaveBeenCalledWith("second");
  });

  it("leaves the desktop's tabs as they were", () => {
    phone.on = false;
    const onSelect = bar();
    expect(container.querySelector(`[data-title-tab-id="first"]`)!.className).toContain("w-56");
    expect(container.querySelector(".justify-center.px-4")).not.toBeNull();
    expect(tabButton("first").parentElement!.className).toContain("touch-none");
    expect(
      container.querySelector(`[data-title-tab-id="second"] button[title="Close Tab"]`)!.className,
    ).toContain("group-hover:opacity-100");
    act(() => tabButton("first").click());
    expect(phone.openList).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith("first");
  });
});
