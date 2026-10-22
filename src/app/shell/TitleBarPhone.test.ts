// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ on: true, openList: vi.fn() }));
vi.mock("./WindowControls", () => ({ WindowControls: () => null }));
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

function bar(onSelect = vi.fn()) {
  act(() =>
    root.render(
      createElement(TitleBar, {
        tabs: [tab("first"), tab("second"), tab("third")],
        activeId: "first",
        cwd: "/project",
        onToggleSidebar: vi.fn(),
        onNew: vi.fn(),
        onSelect,
        onClose: vi.fn(),
        onCloseMany: vi.fn(),
        onReorder: vi.fn(),
      }),
    ),
  );
  return onSelect;
}

const tabButton = (id: string) => container.querySelector<HTMLElement>(`[data-title-tab-id="${id}"] button`)!;

describe("the title bar on a phone", () => {
  it("gives each tab half the strip, so two fit and the rest are a swipe away", () => {
    bar();
    const slot = container.querySelector(`[data-title-tab-id="first"]`)!;
    expect(slot.className).toContain("w-[calc(50%-2px)]");
    expect(slot.className).toContain("shrink-0");
  });

  it("slides the menu in on a tap of the tab already open, and still switches on any other", () => {
    const onSelect = bar();
    act(() => tabButton("first").click());
    expect(phone.openList).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();

    act(() => tabButton("second").click());
    expect(onSelect).toHaveBeenCalledWith("second");
  });

  it("leaves the desktop's tabs as they were", () => {
    phone.on = false;
    const onSelect = bar();
    expect(container.querySelector(`[data-title-tab-id="first"]`)!.className).toContain("w-56");
    act(() => tabButton("first").click());
    expect(phone.openList).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith("first");
  });
});
