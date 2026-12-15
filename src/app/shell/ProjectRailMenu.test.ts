// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectRail } from "./ProjectRail";
import { RAIL_LIST_ROWS } from "./RailSection";
import { loadRailMenuFolded } from "../../features/settings/model/settings";

vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const project = (n: number) => ({ path: `/work/p${n}`, openedAt: n });

function render(patch: Partial<ComponentProps<typeof ProjectRail>> = {}) {
  const props: ComponentProps<typeof ProjectRail> = {
    cwd: "",
    recents: [],
    onSelectProject: () => {},
    onOpenProject: () => {},
    onSearch: () => {},
    onOpenInbox: () => {},
    onOpenAutomations: () => {},
    onOpenMemory: () => {},
    onOpenNetwork: () => {},
    onOpenChat: () => {},
    onOpenSettings: () => {},
    phone: false,
    ...patch,
  };
  act(() => root.render(createElement(ProjectRail, props)));
}

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
/** The menu's rows and its folded icon row: each sits in its own sliding wrapper. */
const wrappers = () => [...host.querySelectorAll<HTMLElement>("nav .grid")].filter((el) => el.className.includes("grid-rows-"));

it("folds the menu to one row of icons, keeps it folded on the next launch, and unfolds it", () => {
  render();
  const [rows, icons] = wrappers();
  expect(rows!.hasAttribute("inert")).toBe(false);
  expect(icons!.hasAttribute("inert")).toBe(true);

  act(() => button("Hide").click());
  expect(rows!.hasAttribute("inert")).toBe(true);
  expect(icons!.hasAttribute("inert")).toBe(false);
  // Search and each page are still one click away, as icons on a single line that never wraps,
  // in the unfolded menu's own order, Search first; Show sits beside the logo, where Hide was.
  const line = icons!.firstElementChild as HTMLElement;
  expect(line.className).not.toContain("flex-wrap");
  const names = (el: Element) => [...el.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
  const folded = names(line);
  expect(folded).toEqual(names(rows!));
  expect(folded[0]).toMatch(/^Search/);
  expect(host.querySelector('svg[role="img"][aria-label="Incord"]')).not.toBeNull();
  // Each shrinks with the rail, and carries its name to slide out on hover.
  for (const b of line.querySelectorAll("button")) {
    expect(b.className).toContain("min-w-0");
    expect(b.textContent).not.toBe("");
  }

  act(() => root.unmount());
  root = createRoot(host);
  render();
  expect(wrappers()[1]!.hasAttribute("inert")).toBe(false);

  act(() => button("Show").click());
  expect(wrappers()[0]!.hasAttribute("inert")).toBe(false);
});

it("folds the menu when a project is opened, and still opens the project", () => {
  const opened: string[] = [];
  render({ recents: [project(1)], onSelectProject: (path) => opened.push(path) });
  // The project's row (its button is named after the project; the click lands on the row around it).
  const row = [...host.querySelectorAll<HTMLButtonElement>("nav button")].find((b) => b.getAttribute("aria-label")?.startsWith("p1"))!;
  act(() => row.click());
  expect(opened).toEqual(["/work/p1"]);
  expect(wrappers()[0]!.hasAttribute("inert")).toBe(true);
  expect(loadRailMenuFolded()).toBe(true);
});

it("keeps Inbox's new-items dot on its folded icon", () => {
  localStorage.setItem("watchman.railMenuFolded", "1");
  render({ inboxUnseen: true });
  const inbox = wrappers()[1]!.querySelector('button[aria-label="Inbox, new items"]');
  expect(inbox?.querySelector("span.rounded-full")).not.toBeNull();
});

describe.each([
  ["unfolded row", false],
  ["folded icon", true],
])("the menu's Inbox %s", (_, folded) => {
  it.each(["mouse", "ContextMenu", "Shift+F10"])(
    "opens the Inbox menu via %s and returns focus to Inbox when it closes",
    (input) => {
      if (folded) localStorage.setItem("watchman.railMenuFolded", "1");
      const onOpenInbox = vi.fn();
      const onOpenNotificationSettings = vi.fn();
      render({ onOpenInbox, onOpenNotificationSettings });
      const inbox = wrappers()[folded ? 1 : 0]!.querySelector<HTMLButtonElement>(
        'button[aria-label="Inbox"]',
      )!;
      // Focus starts elsewhere, as it does before a right-click.
      act(() => button("Open project").focus());
      act(() => {
        inbox.dispatchEvent(
          input === "mouse"
            ? new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
            : new KeyboardEvent("keydown", {
                bubbles: true,
                cancelable: true,
                key: input === "Shift+F10" ? "F10" : input,
                shiftKey: input === "Shift+F10",
              }),
        );
      });
      const menu = document.querySelector('[role="menu"][aria-label="Inbox actions"]');
      expect(menu).not.toBeNull();
      const settings = [...menu!.querySelectorAll("button")].find((b) =>
        b.textContent?.startsWith("Notification settings"),
      )!;
      act(() => settings.click());
      expect(onOpenNotificationSettings).toHaveBeenCalledOnce();
      expect(onOpenInbox).not.toHaveBeenCalled();
      expect(document.querySelector('[role="menu"][aria-label="Inbox actions"]')).toBeNull();
      expect(document.activeElement).toBe(inbox);
    },
  );
});

// The owner, 2026-10-29: "make it draggable so the user can drag to see more
// items; the minimum is 5". The list holds `rows` rows (happy-dom lays nothing
// out, so its full height is given).
function holdRows(rows: number) {
  return vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-rail-rows") ? rows * 33 - 1 : 0;
  });
}

it("drags a list taller to show more rows, never under five nor past its rows, and keeps the height", () => {
  const held = holdRows(9);
  try {
    render({ recents: Array.from({ length: 9 }, (_, i) => project(i)) });
    const list = () => host.querySelector<HTMLElement>('[data-rail-section="projects"] [data-rail-rows]')!;
    const edge = host.querySelector<HTMLElement>('[data-rail-section="projects"] [role="separator"]')!;
    expect(edge.getAttribute("aria-label")).toBe("Resize Projects");
    expect(list().dataset.railRows).toBe("5");

    act(() => {
      edge.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientY: 100 }));
      edge.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientY: 166 }));
      edge.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, clientY: 166 }));
    });
    expect(list().dataset.railRows).toBe("7");
    expect(list().style.maxHeight).toBe(`${7 * 33}px`);
    expect(localStorage.getItem("watchman.railSectionRows.projects")).toBe("7");

    act(() => {
      edge.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 2, clientY: 100 }));
      edge.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 2, clientY: 600 }));
      edge.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 2, clientY: 600 }));
    });
    expect(list().dataset.railRows).toBe("9");

    for (let i = 0; i < 8; i++) {
      act(() => edge.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" })));
    }
    expect(list().dataset.railRows).toBe("5");

    act(() => edge.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })));
    act(() => root.unmount());
    root = createRoot(host);
    render({ recents: Array.from({ length: 9 }, (_, i) => project(i)) });
    expect(list().dataset.railRows).toBe("6");
  } finally {
    held.mockRestore();
  }
});

it("has no resize edge on a list that fits in five rows", () => {
  const held = holdRows(3);
  try {
    render({ recents: Array.from({ length: 3 }, (_, i) => project(i)) });
    expect(host.querySelector('[data-rail-section="projects"] [role="separator"]')).toBeNull();
  } finally {
    held.mockRestore();
  }
});

// Agents and Company now live in the top menu (like Design) and open their
// full-page Studio views when clicked, with no inline + or settings icons.
it("opens Agents and Company studio pages from the rail menu without inline + or settings buttons", () => {
  const opened: unknown[] = [];
  render({ recents: [project(1)], onOpenSpace: (sel) => opened.push(sel) });
  act(() => button("Agents").click());
  act(() => button("Company").click());
  expect(opened).toEqual([{ kind: "agents-studio" }, { kind: "company-studio" }]);
  expect(host.querySelector('button[aria-label="New agent"]')).toBeNull();
  expect(host.querySelector('button[aria-label="Manage companies"]')).toBeNull();
  expect(host.querySelector('[data-rail-section="agents"]')).toBeNull();
  expect(host.querySelector('[data-rail-section="companies"]')).toBeNull();
});

it("shows five project rows before the list scrolls, and lists everything in the phone's drawer", () => {
  const recents = Array.from({ length: 9 }, (_, i) => project(i));
  render({ recents });
  const list = host.querySelector<HTMLElement>("nav .overflow-y-auto .overflow-y-auto")!;
  expect(list.style.maxHeight).toBe(`${RAIL_LIST_ROWS * 33}px`);
  render({ recents, phone: true });
  expect(host.querySelector<HTMLElement>("nav .overflow-y-auto .overflow-y-auto")!.style.maxHeight).toBe("");
});
