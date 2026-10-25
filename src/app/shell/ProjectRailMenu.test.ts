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

it("shows five project rows before the list scrolls, and lists everything in the phone's drawer", () => {
  const recents = Array.from({ length: 9 }, (_, i) => project(i));
  render({ recents });
  const list = host.querySelector<HTMLElement>("nav .overflow-y-auto .overflow-y-auto")!;
  expect(list.style.maxHeight).toBe(`${RAIL_LIST_ROWS * 33}px`);
  render({ recents, phone: true });
  expect(host.querySelector<HTMLElement>("nav .overflow-y-auto .overflow-y-auto")!.style.maxHeight).toBe("");
});
