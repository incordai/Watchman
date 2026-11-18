// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatSessionTitle } from "../../features/sessions/model/session";

// The owner, 2026-10-31: on the iPad the side menu was docked beside the
// terminal and squeezed it. The tablet now keeps it behind the menu button
// like the phone: hidden at first, slid in over the terminal when opened,
// put away when something is picked or the page outside it is tapped, so the
// terminal keeps the whole width. A phone is unchanged.
vi.mock("../../platform/web/mode", () => ({ isWebClient: () => true }));
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({ useProjectDiffStats: () => null }));
vi.mock("../../features/source-control/hooks/useGitFileStatuses", () => ({
  useGitFileStatuses: () => ({ files: new Map(), dirs: new Map() }),
}));
vi.mock("../shell/SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));
vi.mock("../../features/files/ui/FileTree", () => ({ FileTree: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Loaded once, up front: the side menu's module graph is large. Tablet mode
// is read as the screen is now (`phoneLayout.ts` isTabletMode), so each case
// sets the screen and renders.
const { Sidebar } = await import("../shell/Sidebar");
const { isTabletMode } = await import("./phoneLayout");

let tablet: boolean;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // A touch screen in the phone app; wide enough for a tablet when `tablet`.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width: 768px") ? tablet : true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/** The workspace's side menu in the phone app, open or put away, as `App.tsx` renders it. */
function sideMenu(open: boolean, onDismissPhoneDrawer = vi.fn()) {
  expect(isTabletMode()).toBe(tablet);
  const props: ComponentProps<typeof Sidebar> = {
    phone: true,
    onDismissPhoneDrawer,
    cwd: "/workspace/project",
    open,
    sessions: [
      {
        id: "session-1",
        cwd: "/workspace/project",
        harness: "codex",
        model: "",
        runtimeMode: "supervised",
        title: formatSessionTitle("codex", "A session"),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
    busySessionIds: new Set(),
    approvalSessionIds: new Set(),
    activeSessionId: "session-1",
    status: "idle",
    pending: false,
    tab: "sessions",
    filesSearchOpen: false,
    onSelectSession: vi.fn(),
    onRenameSession: vi.fn(),
    onOpenFile: vi.fn(),
    onTabChange: vi.fn(),
    onFilesSearchOpenChange: vi.fn(),
  };
  act(() => root.render(createElement(Sidebar, props)));
  const holder = container.firstElementChild?.matches("button")
    ? container.children[1]!
    : container.firstElementChild!;
  return {
    classes: holder.className.split(/\s+/).filter(Boolean),
    drawer: holder.getAttribute("data-phone-drawer"),
    scrim: container.querySelector<HTMLButtonElement>('button[aria-label="Close menu"]'),
    onDismissPhoneDrawer,
  };
}

const phoneCss = readFileSync(join(process.cwd(), "src/app/mobile/phone.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("the side menu on a tablet is the phone's drawer (the owner, 2026-10-31)", () => {
  it("is hidden at first", () => {
    tablet = true;
    const menu = sideMenu(false);
    expect(menu.classes).toContain("hidden");
    expect(menu.scrim).toBeNull();
  });

  it("slides in over the terminal when the menu button opens it, and goes when the page outside is tapped", () => {
    tablet = true;
    const menu = sideMenu(true);
    expect(menu.classes).toContain("phone-drawer");
    expect(menu.classes).not.toContain("phone-docked");
    expect(menu.drawer).toBe("true");
    act(() => menu.scrim!.click());
    expect(menu.onDismissPhoneDrawer).toHaveBeenCalledTimes(1);
  });

  it("leaves the terminal the whole width: the drawer floats over the page and nothing docks beside it", () => {
    const drawer = /\.phone-drawer\s*\{([^}]*)\}/.exec(phoneCss)?.[1] ?? "";
    expect(drawer).toMatch(/position:\s*fixed/);
    expect(phoneCss).not.toMatch(/\.phone-docked/);
  });

  it("is the same on a phone, which is unchanged", () => {
    tablet = true;
    const onTablet = sideMenu(true);
    act(() => root.unmount());
    root = createRoot(container);
    tablet = false;
    const onPhone = sideMenu(true);
    expect(onPhone.classes).toEqual(onTablet.classes);
    expect(onPhone.drawer).toBe("true");
    expect(onPhone.scrim).not.toBeNull();
  });
});
