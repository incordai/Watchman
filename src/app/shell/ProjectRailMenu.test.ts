// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectRail } from "./ProjectRail";
import { RAIL_LIST_ROWS } from "./RailSection";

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

  act(() => button("Fold the menu").click());
  expect(rows!.hasAttribute("inert")).toBe(true);
  expect(icons!.hasAttribute("inert")).toBe(false);
  // Each page is still one click away, as an icon.
  expect(icons!.querySelectorAll("button[title]").length).toBeGreaterThanOrEqual(5);

  act(() => root.unmount());
  root = createRoot(host);
  render();
  expect(wrappers()[1]!.hasAttribute("inert")).toBe(false);

  act(() => button("Show the menu").click());
  expect(wrappers()[0]!.hasAttribute("inert")).toBe(false);
});

it("keeps Inbox's new-items dot on its folded icon", () => {
  localStorage.setItem("watchman.railMenuFolded", "true");
  render({ inboxUnseen: true });
  const inbox = wrappers()[1]!.querySelector('button[aria-label="Inbox, new items"]');
  expect(inbox?.querySelector("span.rounded-full")).not.toBeNull();
});

it("shows five project rows before the list scrolls, and lists everything in the phone's drawer", () => {
  const recents = Array.from({ length: 9 }, (_, i) => project(i));
  render({ recents });
  const list = host.querySelector<HTMLElement>("nav .overflow-y-auto .overflow-y-auto")!;
  expect(list.style.maxHeight).toBe(`${RAIL_LIST_ROWS * 33}px`);
  render({ recents, phone: true });
  expect(host.querySelector<HTMLElement>("nav .overflow-y-auto .overflow-y-auto")!.style.maxHeight).toBe("");
});
