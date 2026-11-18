// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatSessionTitle } from "../../features/sessions/model/session";
import { formatReminderTime } from "../../features/sessions/model/sessionReminders";
import { Sidebar } from "./Sidebar";
import { saveProjectRailOrder } from "../../features/projects/model/recents";
import { loadSessionFolders } from "../../features/sessions/model/sessionFolders";
import { useProjectDiffStats } from "../../features/source-control/hooks/useProjectDiffStats";
import { copyText } from "../../platform/tauri/clipboard";

// Keep native services out of these menu/input interaction tests.
vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: vi.fn(() => null),
}));
vi.mock("../../features/source-control/hooks/useGitFileStatuses", () => ({
  useGitFileStatuses: () => ({ files: new Map(), dirs: new Map() }),
}));
vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));
vi.mock("../../features/files/ui/FileTree", () => ({ FileTree: () => null }));
vi.mock("../../platform/tauri/clipboard", () => ({
  copyText: vi.fn().mockResolvedValue(undefined),
}));

let container: HTMLDivElement;
let root: Root;
let props: ComponentProps<typeof Sidebar>;

function render() {
  root.render(createElement(Sidebar, props));
}

function card(): HTMLElement {
  return container.querySelector('[data-session-card="session-1"]')!;
}

function renameInput(): HTMLInputElement {
  return container.querySelector("input:not([placeholder])")!;
}

function projectSearchInput(): HTMLInputElement | null {
  return document.querySelector('input[placeholder="Search projects..."]');
}

function pressKey(target: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  act(() => target.dispatchEvent(event));
  return event;
}

function typeTitle(input: HTMLInputElement, title: string) {
  // Use the native setter so React sees a user change, not its own value write.
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  act(() => {
    setter.call(input, title);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function startRename() {
  act(() => {
    card().dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
  });
  const rename = Array.from(
    document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
  ).find((item) => item.textContent?.startsWith("Rename"))!;
  expect(rename.disabled).toBe(false);
  act(() => rename.click());
  return renameInput();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(copyText).mockReset().mockResolvedValue(undefined);
  vi.mocked(useProjectDiffStats).mockReturnValue(null);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  props = {
    cwd: "/workspace/project",
    open: true,
    sessions: [
      {
        id: "session-1",
        cwd: "/workspace/project",
        harness: "codex",
        model: "",
        runtimeMode: "supervised",
        title: formatSessionTitle("codex", "Original conversation"),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
    busySessionIds: new Set(["session-1"]),
    approvalSessionIds: new Set(),
    activeSessionId: "session-1",
    status: "idle",
    pending: false,
    tab: "sessions",
    filesSearchOpen: false,
    onSelectSession: vi.fn(),
    onRenameSession: vi.fn((id: string, title: string) => {
      props = {
        ...props,
        sessions: props.sessions.map((session) =>
          session.id === id
            ? { ...session, title: formatSessionTitle(session.harness, title) }
            : session,
        ),
      };
      render();
    }),
    onOpenFile: vi.fn(),
    onTabChange: vi.fn(),
    onFilesSearchOpenChange: vi.fn(),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the phone drawer's top", () => {
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
  const named = (text: string) => buttons().find((b) => b.textContent?.trim().startsWith(text));
  const back = () => buttons().find((b) => (b.getAttribute("aria-label") ?? "").startsWith("Back"));

  function drawer(phone: boolean) {
    props = {
      ...props,
      phone,
      recents: [{ path: "/workspace/project", openedAt: Date.now() }],
      projectRailOpen: false,
      compactProjectRail: false,
      onSelectProject: vi.fn(),
      onOpenProject: vi.fn(),
      onToggleProjectRail: vi.fn(),
      onSearch: vi.fn(),
      liveAgents: [
        {
          id: "session-1",
          cwd: "/workspace/project",
          title: "Fix the quote check",
          harness: "codex",
          activity: "Editing rules.rs",
          needsApproval: false,
          done: false,
        },
      ],
      onSelectAgent: vi.fn(),
      onOpenSpace: vi.fn(),
    };
    act(() => render());
  }

  it("on a phone has the Project, Agent and Company menus and no row that opens the rail as a second drawer", () => {
    drawer(true);
    expect(back()).toBeUndefined();
    expect(named("Agent")).toBeDefined();
    expect(named("Company")).toBeDefined();
    // Agent ▾ lists your agents, as the desktop rail's Agents section does; the
    // sessions at work are the footer's Workers (`app/mobile/PhoneWorkers.tsx`),
    // not this menu (the owner, 2026-10-28).
    act(() => named("Agent")!.click());
    const menu = document.querySelector('[aria-label="Agents"]')!.textContent ?? "";
    expect(menu).toContain("Agents");
    expect(menu).not.toContain("Fix the quote check");
  });

  it("on a phone slides the drawer away once a session is picked, even the one already open", () => {
    drawer(true);
    const onDismissPhoneDrawer = vi.fn();
    props = { ...props, onDismissPhoneDrawer };
    act(() => render());
    act(() => card().click());
    expect(props.onSelectSession).toHaveBeenCalledWith("session-1");
    expect(onDismissPhoneDrawer).toHaveBeenCalledTimes(1);
  });

  it("on the desktop keeps its back/forward row and no phone menus", () => {
    drawer(false);
    expect(back()).toBeDefined();
    expect(named("Agent")).toBeUndefined();
  });
});

describe("project rail visibility", () => {
  it("keeps the mounted rail and its scroll state when collapsed", async () => {
    props = {
      ...props,
      recents: [{ path: "/workspace/project", openedAt: Date.now() }],
      projectRailOpen: true,
      compactProjectRail: false,
      onSelectProject: vi.fn(),
      onOpenProject: vi.fn(),
    };
    await act(async () => render());
    const rail = container.querySelector<HTMLElement>('nav[aria-label="Projects"]');
    expect(rail).not.toBeNull();
    rail!.scrollTop = 37;

    props = { ...props, projectRailOpen: false };
    await act(async () => render());
    expect(rail?.classList.contains("hidden")).toBe(true);

    props = { ...props, projectRailOpen: true };
    await act(async () => render());
    expect(container.querySelector('nav[aria-label="Projects"]')).toBe(rail);
    expect(rail?.scrollTop).toBe(37);
  });
});

describe("project swipe navigation", () => {
  // Opened most recently first, but the rail keeps the owner's own order.
  const paths = ["/workspace/project", "/workspace/other", "/workspace/last"];

  function swipeOver(target: Element, deltaX: number) {
    const event = new WheelEvent("wheel", {
      deltaX,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      target.dispatchEvent(event);
    });
    return event;
  }

  beforeEach(() => {
    saveProjectRailOrder(paths);
    props = {
      ...props,
      recents: [
        { path: paths[0], openedAt: 3 },
        { path: paths[2], openedAt: 2 },
        { path: paths[1], openedAt: 1 },
      ],
      onSelectProject: vi.fn((cwd: string) => {
        props = { ...props, cwd };
        render();
      }),
    };
  });

  it("steps to the next project in the rail's order, once per swipe", () => {
    act(render);
    const sidebar = container.querySelector("aside")!;
    expect(swipeOver(sidebar, 80).defaultPrevented).toBe(true);
    swipeOver(sidebar, 80);
    expect(props.onSelectProject).toHaveBeenCalledExactlyOnceWith(paths[1]);
  });

  it("leaves a sideways scroll over the conversation search to the field", () => {
    act(render);
    const search = container.querySelector<HTMLInputElement>(
      'input[placeholder="Search conversations..."]',
    )!;
    expect(swipeOver(search, 80).defaultPrevented).toBe(false);
    expect(props.onSelectProject).not.toHaveBeenCalled();
  });

  it("does nothing without a way to switch projects", () => {
    props = { ...props, onSelectProject: undefined };
    act(render);
    expect(
      swipeOver(container.querySelector("aside")!, 80).defaultPrevented,
    ).toBe(false);
  });
});

describe("sidebar session multiselection", () => {
  it.each(["ctrlKey", "metaKey"] as const)(
    "resets the %s anchor after acting on another session's context menu",
    (modifier) => {
      props.sessions = [1, 2, 3, 4].map((n) => ({
        ...props.sessions[0],
        id: `session-${n}`,
        updatedAt: 100 - n,
      }));
      props.onPinSession = vi.fn();
      act(() => render());
      act(() =>
        container
          .querySelector('[data-session-card="session-3"]')!
          .dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              [modifier]: true,
            }),
          ),
      );
      act(() =>
        container
          .querySelector('[data-session-card="session-2"]')!
          .dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
            }),
          ),
      );
      const pin = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((item) => item.textContent === "Pin")!;
      act(() => pin.click());
      expect(props.onPinSession).toHaveBeenCalledWith("session-2", true);
      expect(
        container.querySelectorAll('[data-session-selected="true"]'),
      ).toHaveLength(0);

      act(() =>
        container
          .querySelector('[data-session-card="session-4"]')!
          .dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              shiftKey: true,
            }),
          ),
      );
      expect(
        Array.from(
          container.querySelectorAll('[data-session-selected="true"]'),
          (el) => el.getAttribute("data-session-card"),
        ),
      ).toEqual(["session-1", "session-2", "session-3", "session-4"]);
      expect(props.onSelectSession).not.toHaveBeenCalled();
    },
  );

  it("starts a range at the active session when pagination hides the anchor", () => {
    props.sessions = Array.from({ length: 80 }, (_, index) => ({
      ...props.sessions[0],
      id: `session-${index + 1}`,
      updatedAt: 100 - index,
    }));
    props.activeSessionId = "session-80";
    act(() => render());
    act(() =>
      container
        .querySelector<HTMLElement>('[data-session-card="session-40"]')!
        .click(),
    );

    // Switching panes does not discard the last plain-click anchor.
    props.activeSessionId = "session-1";
    act(() => render());
    const search = container.querySelector<HTMLInputElement>(
      'input[placeholder="Search conversations..."]',
    )!;
    // All sessions still match, but the list returns to its first page.
    typeTitle(search, "Original conversation");
    expect(
      container.querySelector('[data-session-card="session-40"]'),
    ).toBeNull();
    expect(container.querySelectorAll("[data-session-card]")).toHaveLength(32);

    act(() =>
      container.querySelector('[data-session-card="session-3"]')!.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          shiftKey: true,
        }),
      ),
    );
    expect(
      Array.from(
        container.querySelectorAll('[data-session-selected="true"]'),
        (el) => el.getAttribute("data-session-card"),
      ),
    ).toEqual(["session-1", "session-2", "session-3"]);
    expect(props.onSelectSession).toHaveBeenCalledTimes(1);
    expect(props.onSelectSession).toHaveBeenCalledWith("session-40");
  });

  it.each(["ctrlKey", "metaKey"] as const)(
    "starts the next range at the active session after %s clears the last selection",
    (modifier) => {
      props.sessions = [1, 2, 3, 4].map((n) => ({
        ...props.sessions[0],
        id: `session-${n}`,
        updatedAt: 100 - n,
      }));
      act(() => render());
      const thirdCard = container.querySelector<HTMLElement>(
        '[data-session-card="session-3"]',
      )!;
      for (let click = 0; click < 2; click++) {
        act(() =>
          thirdCard.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              [modifier]: true,
            }),
          ),
        );
        expect(
          container.querySelectorAll('[data-session-selected="true"]'),
        ).toHaveLength(click === 0 ? 1 : 0);
      }
      act(() =>
        container
          .querySelector('[data-session-card="session-4"]')!
          .dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              shiftKey: true,
            }),
          ),
      );
      expect(
        Array.from(
          container.querySelectorAll('[data-session-selected="true"]'),
          (el) => el.getAttribute("data-session-card"),
        ),
      ).toEqual(["session-1", "session-2", "session-3", "session-4"]);
      expect(props.onSelectSession).not.toHaveBeenCalled();
    },
  );

  it("clears the previous session focus when Ctrl-clicking another session", () => {
    props.sessions = [1, 2].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
    props.onDeleteSession = vi.fn();
    act(() => render());
    const firstTitle = card().querySelector<HTMLElement>(
      "[data-session-select]",
    )!;
    const secondTitle = container.querySelector<HTMLElement>(
      '[data-session-select="session-2"]',
    )!;
    act(() => firstTitle.focus());
    act(() => {
      secondTitle.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          ctrlKey: true,
        }),
      );
      secondTitle.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          ctrlKey: true,
        }),
      );
    });
    expect(card().getAttribute("data-session-selected")).toBeNull();
    expect(
      secondTitle
        .closest("[data-session-card]")!
        .getAttribute("data-session-selected"),
    ).toBe("true");
    expect(props.onSelectSession).not.toHaveBeenCalled();
    pressKey(document.activeElement as HTMLElement, "Delete");
    expect(props.onDeleteSession).not.toHaveBeenCalled();
    pressKey(document.activeElement as HTMLElement, "F2");
    expect(renameInput()).toBeNull();
    expect(document.activeElement).not.toBe(firstTitle);
    expect(document.activeElement).not.toBe(secondTitle);
  });

  it("keeps Shift-click selection free of title focus while preserving keyboard focus", () => {
    act(() => render());
    const title = card().querySelector<HTMLElement>("[data-session-select]")!;
    act(() => title.focus());
    expect(document.activeElement).toBe(title);
    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      shiftKey: true,
      button: 0,
    });
    act(() => title.dispatchEvent(mouseDown));
    expect(mouseDown.defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(title);
    act(() =>
      title.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          shiftKey: true,
        }),
      ),
    );
    expect(card().getAttribute("data-session-selected")).toBe("true");
    expect(props.onSelectSession).not.toHaveBeenCalled();
    act(() => title.focus());
    expect(document.activeElement).toBe(title);
    pressKey(title, "Enter");
    expect(props.onSelectSession).toHaveBeenCalledWith("session-1");
  });

  it("selects the visible range from a plain click with Shift-click", () => {
    props.sessions = [1, 2, 3, 4].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
    act(() => render());
    act(() => card().click());
    act(() =>
      container
        .querySelector('[data-session-card="session-3"]')!
        .dispatchEvent(
          new MouseEvent("click", { bubbles: true, shiftKey: true }),
        ),
    );
    expect(
      Array.from(
        container.querySelectorAll('[data-session-selected="true"]'),
        (el) => el.getAttribute("data-session-card"),
      ),
    ).toEqual(["session-1", "session-2", "session-3"]);
    expect(props.onSelectSession).toHaveBeenCalledTimes(1);
  });

  it("creates a folder containing the Ctrl-clicked sessions without opening them", () => {
    props.sessions = [1, 2, 3].map((n) => ({
      ...props.sessions[0],
      id: `session-${n}`,
      updatedAt: 100 - n,
    }));
    act(() => render());
    for (const id of ["session-1", "session-3"]) {
      act(() =>
        container
          .querySelector(`[data-session-card="${id}"]`)!
          .dispatchEvent(
            new MouseEvent("click", { bubbles: true, ctrlKey: true }),
          ),
      );
    }
    expect(props.onSelectSession).not.toHaveBeenCalled();
    expect(
      container.querySelectorAll('[data-session-selected="true"]'),
    ).toHaveLength(2);
    act(() =>
      card().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    );
    const newFolder = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "New folder")!;
    act(() => newFolder.click());
    expect(loadSessionFolders(props.cwd)[0].sessionIds).toEqual([
      "session-1",
      "session-3",
    ]);
  });
});

describe("sidebar session IDs", () => {
  function openCopyIdMenu(sessionId: string) {
    act(() => {
      container
        .querySelector(`[data-session-card="${sessionId}"]`)!
        .dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
    });
    const trigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Copy session ID")!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    act(() => trigger.click());
    return document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Copy session ID"]',
    )!;
  }

  it("copies either ID from the right-clicked session", async () => {
    props.sessions = [
      { ...props.sessions[0], providerSessionId: "harness-session-1" },
      {
        ...props.sessions[0],
        id: "session-2",
        providerSessionId: "harness-session-2",
        updatedAt: props.sessions[0].updatedAt - 1,
      },
    ];
    act(() => render());
    const harnessMenu = openCopyIdMenu("session-2");
    const copyHarnessId = Array.from(
      harnessMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Harness session ID")!;
    expect(copyHarnessId.disabled).toBe(false);
    await act(async () => copyHarnessId.click());
    expect(copyText).toHaveBeenNthCalledWith(1, "harness-session-2");

    const watchmanMenu = openCopyIdMenu("session-2");
    const copyWatchmanId = Array.from(
      watchmanMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Watchman session ID")!;
    expect(copyWatchmanId.disabled).toBe(false);
    await act(async () => copyWatchmanId.click());
    expect(copyText).toHaveBeenNthCalledWith(2, "session-2");
  });

  it("keeps the Watchman ID available before the harness supplies an ID", async () => {
    act(() => render());
    const copyMenu = openCopyIdMenu("session-1");
    const copyHarnessId = Array.from(
      copyMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Harness session ID")!;
    const copyWatchmanId = Array.from(
      copyMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Watchman session ID")!;
    expect(copyHarnessId.disabled).toBe(true);
    expect(copyWatchmanId.disabled).toBe(false);
    await act(async () => copyWatchmanId.click());
    expect(copyText).toHaveBeenCalledExactlyOnceWith("session-1");
  });
});

describe("sidebar session rename", () => {
  it.each(["idle", "working", "needs approval"])(
    "renames from the menu and restores navigation (status=%s)",
    (status) => {
      if (status === "idle") props.busySessionIds = new Set();
      if (status === "needs approval") {
        props.approvalSessionIds = new Set(["session-1"]);
      }
      act(() => render());
      const input = startRename();

      expect(input.disabled).toBe(false);
      expect(document.activeElement === input).toBe(true);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(input.value.length);
      typeTitle(input, "  Renamed conversation  ");
      expect(pressKey(input, "Enter").defaultPrevented).toBe(true);

      expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith(
        "session-1",
        "Renamed conversation",
      );
      expect(renameInput()).toBeNull();
      expect(card().textContent).toContain("Renamed conversation");
      act(() => card().click());
      expect(props.onSelectSession).toHaveBeenCalledWith("session-1");
    },
  );

  it("allows F2 to rename a working conversation", () => {
    act(() => render());
    pressKey(card().querySelector("[data-session-select]")!, "F2");
    const input = renameInput();
    expect(input.disabled).toBe(false);
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "Keyboard rename");
    pressKey(input, "Enter");
    expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith(
      "session-1",
      "Keyboard rename",
    );
  });

  it("prefetches after a deliberate hover and immediately on press", () => {
    vi.useFakeTimers();
    props.onPrefetchSession = vi.fn();
    act(() => render());

    act(() => {
      card().dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(119);
    });
    expect(props.onPrefetchSession).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(1));
    expect(props.onPrefetchSession).toHaveBeenCalledExactlyOnceWith(
      "session-1",
    );

    act(() => {
      card().dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      card().dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
      vi.advanceTimersByTime(120);
    });
    expect(props.onPrefetchSession).toHaveBeenCalledTimes(1);

    act(() => {
      card().dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
    });
    expect(props.onPrefetchSession).toHaveBeenCalledTimes(2);
  });

  it("cancels with Escape while the agent is working", () => {
    act(() => render());
    const input = startRename();
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "Discard this name");
    expect(pressKey(input, "Escape").defaultPrevented).toBe(true);
    expect(props.onRenameSession).not.toHaveBeenCalled();
    expect(renameInput()).toBeNull();
    expect(card().textContent).toContain("Original conversation");
  });

  it("commits once on blur while the agent is working", () => {
    act(() => render());
    const input = startRename();
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "  Saved on blur  ");
    act(() => input.blur());
    expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith(
      "session-1",
      "Saved on blur",
    );
    expect(renameInput()).toBeNull();
  });

  it("cancels an empty name without trapping the conversation in the editor", () => {
    act(() => render());
    const input = startRename();
    expect(document.activeElement === input).toBe(true);
    typeTitle(input, "   ");
    pressKey(input, "Enter");
    expect(props.onRenameSession).not.toHaveBeenCalled();
    expect(renameInput()).toBeNull();
    expect(card().textContent).toContain("Original conversation");
  });

  it("keeps an in-progress rename editable when a turn starts", () => {
    props.busySessionIds = new Set();
    act(() => render());
    const input = startRename();
    typeTitle(input, "My draft title");

    props = { ...props, busySessionIds: new Set(["session-1"]) };
    act(() => render());
    expect(renameInput()).toBe(input);
    expect(input.disabled).toBe(false);
    expect(document.activeElement === input).toBe(true);
    expect(input.value).toBe("My draft title");
    pressKey(input, "Enter");
    expect(props.onRenameSession).toHaveBeenCalledExactlyOnceWith(
      "session-1",
      "My draft title",
    );
  });
});

describe("sidebar project picker", () => {
  it("focuses the project search input when opened", async () => {
    // Hold animation frames so the deferred focus retry runs on demand.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    props.onSelectProject = vi.fn();
    await act(async () => render());

    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label^="Switch project"]',
    )!;
    act(() => trigger.click());

    const input = projectSearchInput();
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);

    // Focus lost before the next frame is restored by the retry.
    act(() => input!.blur());
    expect(document.activeElement).not.toBe(input);
    expect(frames).toHaveLength(1);
    act(() => frames.forEach((frame) => frame(0)));
    expect(document.activeElement).toBe(input);
  });
});

describe("sidebar reorder affordances", () => {
  it("keeps the default cursor on reorderable tabs and folders", () => {
    props.sessions = [
      props.sessions[0],
      {
        ...props.sessions[0],
        id: "session-2",
        title: formatSessionTitle("codex", "Second conversation"),
      },
    ];
    localStorage.setItem(
      "watchman.sessionFolders",
      JSON.stringify({
        "/workspace/project": [
          {
            id: "folder-1",
            name: "Folder one",
            sessionIds: ["session-1"],
            collapsed: false,
          },
          {
            id: "folder-2",
            name: "Folder two",
            sessionIds: ["session-2"],
            collapsed: false,
          },
        ],
      }),
    );

    act(() => render());

    const tabs = container.querySelectorAll<HTMLElement>('[role="tab"]');
    expect(tabs).toHaveLength(3);
    for (const tab of tabs) {
      expect(tab.className).not.toContain("cursor-grab");
      expect(tab.parentElement?.className).not.toContain("cursor-grab");
    }
    for (const name of ["Folder one", "Folder two"]) {
      expect(
        container.querySelector<HTMLButtonElement>(`button[title="${name}"]`)!
          .className,
      ).not.toContain("cursor-grab");
    }
  });
});

describe("sidebar pinned sessions", () => {
  it("renders them as a collapsible folder-style group without a divider", () => {
    props.sessions = [
      { ...props.sessions[0], pinned: true },
      {
        ...props.sessions[0],
        id: "session-2",
        title: formatSessionTitle("codex", "Unpinned conversation"),
        updatedAt: props.sessions[0].updatedAt - 1,
      },
    ];
    act(() => render());

    const group = container.querySelector<HTMLElement>(
      "[data-pinned-sessions]",
    )!;
    const toggle = group.querySelector<HTMLButtonElement>(
      'button[title="Pinned"]',
    )!;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      group.querySelector('[data-session-card="session-1"]'),
    ).not.toBeNull();
    expect(container.querySelector("li[aria-hidden]")).toBeNull();

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(group.querySelector('[data-session-card="session-1"]')).toBeNull();
    expect(
      JSON.parse(
        localStorage.getItem("watchman.pinnedSessionsCollapsed") ?? "{}",
      ),
    ).toEqual({ "/workspace/project": true });
  });
});

describe("sidebar orchestration card", () => {
  it.each([false, true])(
    "keeps agents inside a distinct lead card (pinned=%s)",
    (pinned) => {
      props.onArchiveSession = vi.fn();
      props.linkedSessionUpdateIds = new Set(["session-1"]);
      const lead = {
        ...props.sessions[0],
        model: "codex:gpt-5.6-sol",
        pinned,
        linkedWorkItem: {
          kind: "pr" as const,
          repo: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        },
        orchestration: {
          status: "active" as const,
          live: true,
          tasks: [
            {
              sessionId: "worker-a",
              title: "Build settings",
              harness: "codex" as const,
              model: "codex:worker-a",
              status: "running" as const,
            },
            {
              sessionId: "worker-b",
              title: "Review changes",
              harness: "claude" as const,
              model: "claude:worker-b",
              status: "running" as const,
              needsInput: true,
            },
            {
              sessionId: "worker-c",
              title: "Check types",
              harness: "codex" as const,
              model: "codex:worker-c",
              status: "completed" as const,
            },
          ],
        },
      };
      props.sessions = [
        lead,
        { ...props.sessions[0], id: "unrelated" },
        {
          ...props.sessions[0],
          id: "worker-a",
          orchestrationLeadId: lead.id,
        },
      ];
      act(() => render());
      expect(container.querySelectorAll("[data-session-card]")).toHaveLength(2);
      expect(card().dataset.orchestrationCard).toBe("true");
      // The lead card carries the sidebar's ordinary active treatment.
      expect(card().className).toContain("bg-selection");
      // The lead names its own model, like every agent row beneath it.
      expect(card().textContent).toContain("GPT-5.6-Sol");
      expect(card().textContent).not.toContain("Orchestrator");
      const orchestrationIcon = card().querySelector<HTMLButtonElement>(
        "[data-orchestration-icon]",
      );
      expect(orchestrationIcon).not.toBeNull();
      expect(orchestrationIcon?.tagName).toBe("BUTTON");
      expect(orchestrationIcon?.classList.contains("opacity-0")).toBe(false);
      expect(
        orchestrationIcon?.querySelector("svg")?.classList.contains("size-3"),
      ).toBe(true);
      expect(orchestrationIcon?.hasAttribute("title")).toBe(false);
      expect(
        card().querySelector("[data-session-select] [data-orchestration-icon]"),
      ).toBeNull();
      expect(card().textContent).toContain("3 agents");
      expect(card().textContent).toContain("1/3 done");
      expect(card().textContent).toContain("Build settings");
      expect(card().textContent).toContain("Needs input");
      expect(
        card().querySelector('[aria-label="Linked work item updated"]'),
      ).not.toBeNull();
      const archive = card().querySelector<HTMLButtonElement>(
        '[aria-label^="Archive "]',
      )!;
      const pullRequest = card().querySelector('[aria-label="Open PR #42"]');
      expect(card().querySelectorAll('[aria-label^="Archive "]')).toHaveLength(
        1,
      );
      expect(card().lastElementChild?.contains(orchestrationIcon)).toBe(true);
      expect(card().lastElementChild?.contains(pullRequest)).toBe(true);
      expect(archive.nextElementSibling).toBe(pullRequest);
      expect(orchestrationIcon?.parentElement?.lastElementChild).toBe(
        orchestrationIcon,
      );
      act(() => archive.click());
      expect(props.onArchiveSession).toHaveBeenCalledExactlyOnceWith(
        lead.id,
        true,
      );
      expect(props.onSelectSession).not.toHaveBeenCalled();
      // A collapsed row stays one line; the model rides along in the tooltip.
      expect(
        card()
          .querySelector('[data-orchestration-agent="worker-a"] button')
          ?.getAttribute("title"),
      ).toContain("codex:worker-a");
      expect(
        card().querySelectorAll("[data-orchestration-agent]"),
      ).toHaveLength(3);
      const normal = container.querySelector<HTMLElement>(
        '[data-session-card="unrelated"]',
      )!;
      expect(normal.hasAttribute("data-orchestration-card")).toBe(false);
      expect(normal.querySelector("[data-orchestration-agent]")).toBeNull();
      // Working the agents list is not a request to open the lead's tab: the
      // row expands in place and the card stays where it is.
      const agentRow = card().querySelector<HTMLButtonElement>(
        '[data-orchestration-agent="worker-a"] button',
      )!;
      expect(card().hasAttribute("role")).toBe(false);
      for (const action of card().querySelectorAll('button, [role="button"]')) {
        expect(
          action.parentElement?.closest('button, [role="button"]'),
        ).toBeNull();
      }
      const selection = card().querySelector<HTMLElement>(
        "[data-session-select]",
      )!;
      act(() => selection.focus());
      expect(document.activeElement).toBe(selection);
      expect(pressKey(selection, "Enter").defaultPrevented).toBe(true);
      expect(props.onSelectSession).toHaveBeenCalledWith(lead.id);
      vi.mocked(props.onSelectSession).mockClear();
      expect(pressKey(agentRow, "Enter").defaultPrevented).toBe(false);
      expect(props.onSelectSession).not.toHaveBeenCalled();
      const wasOpen = agentRow.getAttribute("aria-expanded");
      act(() => agentRow.click());
      expect(props.onSelectSession).not.toHaveBeenCalled();
      expect(
        card()
          .querySelector('[data-orchestration-agent="worker-a"] button')
          ?.getAttribute("aria-expanded"),
      ).not.toBe(wasOpen);
      // A blocked agent stays expanded while it needs the lead's attention.
      expect(
        card()
          .querySelector('[data-orchestration-agent="worker-b"] button')
          ?.getAttribute("aria-expanded"),
      ).toBe("true");
      props.approvalSessionIds = new Set([lead.id]);
      act(() => render());
      expect(card().className).toContain("border-dashed");
      expect(card().textContent).toContain("Needs input");
    },
  );

  it("matches an ordinary card at rest and expands when opened or working", () => {
    props.sessions = [
      {
        ...props.sessions[0],
        orchestration: {
          status: "active",
          tasks: [
            {
              sessionId: "worker",
              title: "Review changes",
              harness: "codex",
              model: "codex:test",
              status: "completed",
            },
          ],
        },
      },
    ];
    props.activeSessionId = "another-session";
    props.busySessionIds = new Set();
    act(() => render());

    expect(card().classList.contains("py-2")).toBe(true);
    expect(card().classList.contains("py-2.5")).toBe(false);
    expect(card().classList.contains("bg-content/5")).toBe(false);
    expect(card().querySelector("[data-orchestration-icon]")).not.toBeNull();
    expect(card().querySelector("[data-orchestration-agent]")).toBeNull();

    props.activeSessionId = "session-1";
    act(() => render());
    expect(card().classList.contains("pt-2")).toBe(true);
    expect(card().classList.contains("pb-2.5")).toBe(true);
    expect(card().classList.contains("py-2.5")).toBe(false);
    expect(
      card().querySelector('[data-orchestration-agent="worker"]'),
    ).not.toBeNull();

    props.activeSessionId = "another-session";
    props.busySessionIds = new Set(["session-1"]);
    act(() => render());
    expect(card().classList.contains("pt-2")).toBe(true);
    expect(card().classList.contains("pb-2.5")).toBe(true);
    expect(
      card().querySelector('[data-orchestration-agent="worker"]'),
    ).not.toBeNull();
  });

  it("opens the custom subagent tooltip immediately on hover", () => {
    props.busySessionIds = new Set();
    props.sessions[0].orchestration = {
      status: "active",
      live: true,
      tasks: [
        {
          sessionId: "worker-a",
          title: "Review changes",
          harness: "codex",
          model: "codex:test",
          status: "running",
        },
        {
          sessionId: "worker-b",
          title: "Check types",
          harness: "claude",
          model: "claude:test",
          status: "completed",
        },
      ],
    };
    act(() => render());
    const trigger = card().querySelector<HTMLButtonElement>(
      "[data-orchestration-icon]",
    )!;

    act(() =>
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
    );

    const tooltip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(tooltip).not.toBeNull();
    expect(tooltip.classList.contains("popover-open")).toBe(true);
    expect(tooltip.textContent).toContain("1/2 done");
    expect(tooltip.textContent).toContain("Review changes");
    expect(tooltip.textContent).toContain("Working");
    expect(tooltip.textContent).toContain("Check types");
    expect(tooltip.textContent).toContain("Done");

    act(() =>
      trigger.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })),
    );
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  // Worker status lanes (the owner, 2026-11-15). Fails if a lane loses who has it, its state or its last step.
  it("shows one live lane per to-do: who has it, its state and its last step", () => {
    props.busySessionIds = new Set();
    props.sessions[0].orchestration = {
      status: "active",
      live: true,
      tasks: [
        {
          sessionId: "worker-a",
          title: "Review changes",
          harness: "codex",
          model: "codex:test",
          status: "running",
          lane: { state: "testing", lastStep: "cargo test --lib" },
        },
        {
          sessionId: "worker-b",
          title: "Check types",
          harness: "claude",
          model: "claude:test",
          status: "running",
          needsInput: true,
          lane: { state: "blocked", lastStep: "Waiting for your answer" },
        },
      ],
    };
    act(() => render());
    const trigger = card().querySelector<HTMLButtonElement>("[data-orchestration-icon]")!;
    act(() => trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    const lane = (id: string) => document.querySelector<HTMLElement>(`[role="tooltip"] [data-worker-lane="${id}"]`)!;
    expect(lane("worker-a").textContent).toContain("Waiting on a test");
    expect(lane("worker-a").textContent).toContain("codex:test · cargo test --lib");
    expect(lane("worker-b").textContent).toContain("Needs input");
    expect(lane("worker-b").textContent).toContain("Waiting for your answer");
    act(() => trigger.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })));
  });

  it("renders saved worker details without claiming the workers are running", () => {
    props.busySessionIds = new Set();
    props.sessions[0].orchestration = {
      status: "active",
      tasks: [
        {
          sessionId: "worker",
          title: "Saved task",
          harness: "codex",
          model: "codex:test",
          status: "running",
        },
      ],
    };
    act(() => render());
    expect(card().textContent).toContain("Saved task");
    expect(card().textContent).toContain("Saved");
    expect(card().textContent).not.toContain("Working");
    expect(card().querySelector(".motion-safe\\:animate-pulse")).toBeNull();
  });
});

describe("sidebar automation card", () => {
  it("shows a bolt on sessions started by an automation", () => {
    props.busySessionIds = new Set();
    props.sessions[0].automationId = "automation-1";
    act(() => render());
    const icon = card().querySelector("[data-automation-icon]");
    expect(icon).not.toBeNull();
    expect(icon?.tagName).toBe("SPAN");
    expect(icon?.getAttribute("aria-label")).toBe("Started by an automation");
    expect(card().querySelector("[data-orchestration-icon]")).toBeNull();
    expect(
      card().querySelector("[data-session-select] [data-automation-icon]"),
    ).toBeNull();
  });
});

describe("sidebar linked work item updates", () => {
  it("opens a linked item beside the session that owns it", () => {
    props.busySessionIds = new Set();
    props.onOpenInboxItem = vi.fn();
    const linkedWorkItem = {
      kind: "pr" as const,
      repo: "acme/app",
      number: 42,
      url: "https://github.com/acme/app/pull/42",
    };
    props.sessions = [{ ...props.sessions[0], linkedWorkItem }];
    act(() => render());

    const pullRequest = card().querySelector<HTMLButtonElement>(
      '[aria-label="Open PR #42"]',
    )!;
    expect(pullRequest.title).toContain("beside this session");
    act(() => pullRequest.click());
    expect(props.onOpenInboxItem).toHaveBeenCalledExactlyOnceWith(
      linkedWorkItem,
      "session-1",
    );
    expect(props.onSelectSession).not.toHaveBeenCalled();
  });

  it("uses the footer for the linked issue or PR instead of a second harness icon", () => {
    props.busySessionIds = new Set();
    props.onArchiveSession = vi.fn();
    props.sessions = [
      {
        ...props.sessions[0],
        branch: "feature/session-card",
        repo: "acme/app",
        linkedWorkItem: {
          kind: "pr",
          repo: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        },
      },
    ];
    act(() => render());

    const rows = card().children;
    const archive = card().querySelector('[aria-label^="Archive "]');
    const pullRequest = card().querySelector('[aria-label="Open PR #42"]');
    expect(card().querySelectorAll('img[alt=""]')).toHaveLength(1);
    expect(rows.item(rows.length - 1)?.contains(pullRequest)).toBe(true);
    expect(archive?.parentElement).toBe(pullRequest?.parentElement);
    expect(archive?.nextElementSibling).toBe(pullRequest);
  });

  it("renders an unread dot without changing session order", () => {
    props.busySessionIds = new Set();
    props.activeSessionId = undefined;
    props.sessions = [
      {
        ...props.sessions[0],
        id: "session-2",
        title: formatSessionTitle("codex", "Newer conversation"),
        updatedAt: 200,
      },
      {
        ...props.sessions[0],
        id: "session-1",
        title: formatSessionTitle("codex", "Updated PR conversation"),
        updatedAt: 100,
        linkedWorkItem: {
          kind: "pr",
          repo: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        },
      },
    ];
    props.linkedSessionUpdateIds = new Set(["session-1"]);
    act(() => render());

    expect(
      Array.from(
        container.querySelectorAll<HTMLElement>("[data-session-card]"),
      ).map((row) => row.dataset.sessionCard),
    ).toEqual(["session-2", "session-1"]);
    expect(
      card().querySelector('[aria-label="Linked work item updated"]'),
    ).not.toBeNull();
  });
});

describe("sidebar session GitHub links", () => {
  function openLinkDialog() {
    act(() =>
      card().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    );
    const link = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Link GitHub issue or PR…")!;
    expect(link).toBeDefined();
    act(() => link.click());
    return document.querySelector<HTMLInputElement>(
      'input[aria-label="GitHub issue or pull request URL"]',
    )!;
  }

  it("manually links a session from its context menu", () => {
    props.onSetSessionLinkedWorkItem = vi.fn();
    act(() => render());
    const input = openLinkDialog();
    typeTitle(
      input,
      "https://github.com/acme/widgets/issues/27?notification=1",
    );
    const submit = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Link",
    )!;
    act(() => submit.click());

    expect(props.onSetSessionLinkedWorkItem).toHaveBeenCalledWith("session-1", {
      kind: "issue",
      repo: "acme/widgets",
      number: 27,
      url: "https://github.com/acme/widgets/issues/27",
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps the dialog open when the URL is not a GitHub work item", () => {
    props.onSetSessionLinkedWorkItem = vi.fn();
    act(() => render());
    const input = openLinkDialog();
    typeTitle(input, "https://example.com/issues/27");
    const submit = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Link",
    )!;
    act(() => submit.click());

    expect(props.onSetSessionLinkedWorkItem).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "valid GitHub issue or pull request URL",
    );
  });

  it("edits or removes an existing link", () => {
    props.sessions[0] = {
      ...props.sessions[0],
      linkedWorkItem: {
        kind: "pr",
        repo: "acme/widgets",
        number: 42,
        url: "https://github.com/acme/widgets/pull/42",
      },
    };
    props.onSetSessionLinkedWorkItem = vi.fn();
    act(() => render());
    act(() =>
      card().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    );
    const edit = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Edit GitHub issue or PR link…")!;
    act(() => edit.click());

    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="GitHub issue or pull request URL"]',
      )?.value,
    ).toBe("https://github.com/acme/widgets/pull/42");
    const remove = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Remove link",
    )!;
    act(() => remove.click());
    expect(props.onSetSessionLinkedWorkItem).toHaveBeenCalledWith(
      "session-1",
      undefined,
    );
  });
});

describe("sidebar session reminders", () => {
  function openReminderMenu() {
    act(() =>
      card().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    );
    const trigger = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((item) => item.textContent === "Remind me")!;
    act(() =>
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
    );
    return document.querySelector<HTMLElement>(
      '[role="menu"][aria-label="Remind me"]',
    )!;
  }

  it("schedules the selected session from the hover submenu", () => {
    props.onSetReminders = vi.fn();
    act(() => render());
    const submenu = openReminderMenu();
    const preset = Array.from(
      submenu.querySelectorAll<HTMLButtonElement>("button"),
    ).find((item) => item.textContent?.startsWith("In 3 hours"))!;
    const before = Date.now();
    act(() => preset.click());
    const [ids, dueAt] = vi.mocked(props.onSetReminders).mock.calls[0];
    expect(ids).toEqual(["session-1"]);
    expect(dueAt).toBeGreaterThanOrEqual(before + 3 * 60 * 60 * 1000);
    expect(dueAt).toBeLessThanOrEqual(Date.now() + 3 * 60 * 60 * 1000);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it("groups reminders first without a card clock and offers cancellation first", () => {
    props.onSetReminders = vi.fn();
    props.onCancelReminders = vi.fn();
    props.reminders = [
      {
        sessionId: "session-1",
        dueAt: Date.now() + 3600_000,
        firedAt: null,
        title: "Original conversation",
        harness: "codex",
        cwd: props.cwd,
      },
    ];
    props.sessions = [
      { ...props.sessions[0], pinned: true },
      { ...props.sessions[0], id: "session-2", pinned: true },
    ];
    act(() => render());
    const group = container.querySelector<HTMLElement>(
      "[data-reminder-sessions]",
    )!;
    expect(group.parentElement!.firstElementChild).toBe(group);
    expect(group.querySelector('[data-session-card="session-1"]')).toBe(card());
    expect(
      container.querySelectorAll('[data-session-card="session-1"]'),
    ).toHaveLength(1);
    expect(group.hasAttribute("data-session-folder")).toBe(false);
    expect(
      group.querySelector('button[title="Reminders"]')!.className,
    ).not.toContain("cursor-grab");
    expect(card().querySelector('[aria-label^="Reminder:"]')).toBeNull();
    act(() =>
      card().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      ),
    );
    const cancel = document.querySelector<HTMLButtonElement>(
      '[aria-label="Session actions"] [role="menuitem"]',
    )!;
    expect(cancel.textContent).toBe(
      `Cancel reminder${formatReminderTime(props.reminders[0].dueAt)}`,
    );
    act(() => cancel.click());
    expect(props.onCancelReminders).toHaveBeenCalledExactlyOnceWith([
      "session-1",
    ]);
    expect(props.onSetReminders).not.toHaveBeenCalled();
    props.reminders = [];
    act(() => render());
    expect(container.querySelector("[data-reminder-sessions]")).toBeNull();
    expect(
      container.querySelector(
        '[data-pinned-sessions] [data-session-card="session-1"]',
      ),
    ).toBe(card());
  });
});

describe("workspace header actions", () => {
  // The owner, 2026-10-23: the rail's row of pages was crowded; Notes, Browser
  // and Agent Terminal belong beside the Workspace header's search and +.
  it("puts Notes, Browser and Agent Terminal beside search and +, not in the rail", async () => {
    props.projectRailOpen = true;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onGoToFile = vi.fn();
    props.onNew = vi.fn();
    props.onOpenNotes = vi.fn();
    props.onOpenBrowser = vi.fn();
    props.onNewAgentTerminal = vi.fn();
    await act(async () => render());

    const goToFile = container.querySelector<HTMLButtonElement>('button[aria-label^="Go to File"]')!;
    const header = goToFile.parentElement!;
    const labels = [...header.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
    expect(labels.slice(0, 3)).toEqual(["Notes", "Open Browser", "New Agent Terminal"]);
    const rail = container.querySelector('nav[aria-label="Projects"]')!;
    for (const label of ["Notes", "Open Browser", "New Agent Terminal"]) {
      expect(rail.querySelector(`button[aria-label="${label}"]`)).toBeNull();
    }

    act(() => header.querySelector<HTMLButtonElement>('button[aria-label="Notes"]')!.click());
    act(() => header.querySelector<HTMLButtonElement>('button[aria-label="Open Browser"]')!.click());
    act(() => header.querySelector<HTMLButtonElement>('button[aria-label="New Agent Terminal"]')!.click());
    expect(props.onOpenNotes).toHaveBeenCalledTimes(1);
    expect(props.onOpenBrowser).toHaveBeenCalledTimes(1);
    expect(props.onNewAgentTerminal).toHaveBeenCalledTimes(1);
  });
});

describe("the workspace title with the rail minimised", () => {
  // The owner, 2026-10-29: minimising the rail hid the workspace's title and
  // its dropdown above the session list; the open rail's header has them.
  it("keeps the working copy's title and dropdown above the session list", async () => {
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onGoBack = vi.fn();
    await act(async () => render());

    expect(container.querySelector("[data-compact-project-rail]")).not.toBeNull();
    const panel = container.querySelector("aside.body-glass")!;
    const header = panel.querySelector("[data-workspace-title]")!;
    expect(header.querySelector('button[aria-label="Switch working copy"]')).not.toBeNull();
    expect(header.querySelector('button[aria-label^="Back"]')).not.toBeNull();
  });

  it("keeps it under a title bar that holds the arrows", async () => {
    props.projectRailOpen = false;
    props.titleBarAbove = true;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    await act(async () => render());

    expect(container.querySelector("[data-compact-project-rail]")).not.toBeNull();
    const header = container.querySelector("aside.body-glass [data-workspace-title]")!;
    expect(header.querySelector('button[aria-label="Switch working copy"]')).not.toBeNull();
    expect(header.querySelector('button[aria-label^="Back"]')).toBeNull();
  });
});

describe("collapsed rail Inbox actions", () => {
  it("restores the hidden rail layout when compact mode is disabled", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onNew = vi.fn();
    props.onSearch = vi.fn();
    props.onOpenInbox = vi.fn();
    props.onOpenNotes = vi.fn();
    props.onOpenAutomations = vi.fn();
    props.onOpenSettings = vi.fn();
    props.onToggleProjectRail = vi.fn();
    await act(async () => render());

    const sidebar = container.querySelector("aside")!;
    expect(container.querySelector("[data-compact-project-rail]")).toBeNull();
    expect(
      sidebar.querySelector('button[aria-label^="Toggle Projects"]'),
    ).not.toBeNull();
    expect(
      sidebar.querySelector('button[aria-label^="Search"]'),
    ).not.toBeNull();
    expect(
      sidebar.querySelector('button[aria-label^="Settings"]'),
    ).not.toBeNull();
  });

  it("yields its local header to the full-width title bar", async () => {
    props.projectRailOpen = false;
    props.titleBarAbove = true;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onGoBack = vi.fn();
    await act(async () => render());

    const rail = container.querySelector<HTMLElement>(
      "[data-compact-project-rail]",
    )!;
    expect(
      rail.querySelector("[data-compact-rail-divider]")?.className,
    ).toContain("top-0");
    expect(
      rail.querySelector("[data-compact-rail-divider]")?.className,
    ).not.toContain("top-10");
    expect(container.textContent).not.toContain("Development");
    expect(container.querySelector('button[aria-label^="Back"]')).toBeNull();
  });

  it("keeps project shortcuts in a compact vertical rail", async () => {
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onNew = vi.fn();
    props.onSearch = vi.fn();
    props.onOpenInbox = vi.fn();
    props.onOpenNotes = vi.fn();
    props.onOpenAutomations = vi.fn();
    props.onOpenSettings = vi.fn();
    props.onToggleProjectRail = vi.fn();
    await act(async () => render());

    const rail = container.querySelector<HTMLElement>(
      "[data-compact-project-rail]",
    )!;
    expect(rail).not.toBeNull();
    expect(rail.className).toContain("w-12");
    expect(rail.className).not.toContain("border-r");
    expect(
      rail.querySelector("[data-compact-rail-divider]")?.className,
    ).toContain("top-10");
    expect(
      rail.querySelectorAll('[class*="border-b"], [class*="border-t"]'),
    ).toHaveLength(1);
    expect(rail.firstElementChild?.className).toContain("border-b");
    expect(
      rail.querySelector("[data-compact-rail-actions]")?.className,
    ).toContain("gap-1.5");
    // A short window: the icons scroll, with Settings outside them, always in view.
    const actions = rail.querySelector("[data-compact-rail-actions]")!;
    expect(actions.className).toContain("overflow-y-auto");
    expect(actions.className).toContain("min-h-0");
    expect(actions.className).not.toContain("shrink-0");
    const settings = rail.querySelector('button[aria-label^="Settings"]')!;
    expect(actions.contains(settings)).toBe(false);
    expect(settings.parentElement?.className).toContain("shrink-0");
    expect(
      Array.from(rail.querySelectorAll("button"), (button) =>
        button.getAttribute("aria-label")?.replace(/ \(.+\)$/, ""),
      ),
    ).toEqual([
      "Expand projects",
      "Search",
      "Inbox",
      "Notes",
      "Automations",
      "Projects",
      "Agents",
      "Companies",
      // Light or dark, just above Settings while folded (the owner, 2026-10-26).
      "Switch to light",
      "Settings",
    ]);
    // Projects, Agents and Companies open the full rail, where their lists are.
    for (const label of ["Projects", "Agents", "Companies"]) {
      act(() => rail.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
    }
    expect(props.onToggleProjectRail).toHaveBeenCalledTimes(3);
    vi.mocked(props.onToggleProjectRail!).mockClear();
    // Only the menu: the workspace's tabs stay in the second panel, project or no project.
    expect(rail.querySelector('[role="tablist"]')).toBeNull();
    expect(
      container.querySelector('button[aria-label="Inbox"]')?.closest("nav"),
    ).toBe(rail);
    // Incord's turbine heads the strip, as it heads the full rail; no project picker here.
    expect(rail.querySelector('[role="img"][aria-label="Incord"] svg')).not.toBeNull();
    expect(rail.querySelector('button[aria-label^="Switch project"]')).toBeNull();
    expect(
      Array.from(rail.querySelectorAll("button")).every((button) =>
        button.className.includes("size-8"),
      ),
    ).toBe(true);
    expect(
      Array.from(rail.querySelectorAll("button")).every(
        (button) => !button.className.includes("transition"),
      ),
    ).toBe(true);

    act(() =>
      rail
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Expand projects"]',
        )!
        .click(),
    );
    expect(props.onToggleProjectRail).toHaveBeenCalledOnce();
  });

  // The collapsed strip has no project picker (it mirrors the rail's menu); the header's is the one.
  it.each([["sidebar header", false]])(
    "deletes a project from the %s picker while the rail is hidden",
    async (_, compact) => {
      props.projectRailOpen = false;
      props.compactProjectRail = compact;
      props.recents = [{ path: "/workspace/other", openedAt: 1 }];
      props.onSelectProject = vi.fn();
      props.onOpenProject = vi.fn();
      props.onRemoveProject = vi.fn();
      await act(async () => render());

      act(() =>
        container
          .querySelector<HTMLButtonElement>('button[aria-label^="Switch project"]')!
          .click(),
      );
      const row = document.querySelector<HTMLButtonElement>(
        'button[title="/workspace/other"]',
      )!;
      await act(async () => {
        row.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
      });
      expect(projectSearchInput()).not.toBeNull();
      const remove = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      ).find((item) => item.textContent?.startsWith("Delete"))!;
      act(() => {
        remove.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        remove.click();
      });
      expect(projectSearchInput()).not.toBeNull();
      const dialog = document.querySelector('[aria-label="Delete other"]')!;
      const confirm = Array.from(
        dialog.querySelectorAll<HTMLButtonElement>("button"),
      ).find((button) => button.textContent === "Delete")!;
      act(() => confirm.click());
      expect(props.onRemoveProject).toHaveBeenCalledWith("/workspace/other", {
        purgeData: true,
      });
      expect(document.activeElement).toBe(projectSearchInput());
    },
  );

  it("opens the active picker project's menu from the keyboard", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = false;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onRemoveProject = vi.fn();
    await act(async () => render());

    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label^="Switch project"]')!
        .click(),
    );
    pressKey(projectSearchInput()!, "ArrowDown");
    await act(async () => {
      projectSearchInput()!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ContextMenu",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Group name"]')
        ?.value,
    ).toBe("other");
  });

  it("opens a Tab-focused picker row's menu rather than the highlighted one", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = false;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    await act(async () => render());

    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label^="Switch project"]')!
        .click(),
    );
    const row = document.querySelector<HTMLButtonElement>(
      'button[title="/workspace/other"]',
    )!;
    row.focus();
    await act(async () => {
      row.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Group name"]')
        ?.value,
    ).toBe("other");
  });

  it("shows a rename from the picker menu in the open picker", async () => {
    props.projectRailOpen = false;
    props.compactProjectRail = false;
    props.recents = [{ path: "/workspace/other", openedAt: 1 }];
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    await act(async () => render());

    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label^="Switch project"]')!
        .click(),
    );
    const row = () =>
      document.querySelector<HTMLButtonElement>('button[title="/workspace/other"]')!;
    await act(async () => {
      row().dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    });
    const name = document.querySelector<HTMLInputElement>(
      'input[aria-label="Group name"]',
    )!;
    typeTitle(name, "Client site");
    pressKey(name, "Enter");

    expect(document.querySelector('input[aria-label="Group name"]')).toBeNull();
    expect(row().textContent).toContain("Client site");
  });


  it("shows an instant tooltip for compact rail shortcuts", async () => {
    vi.mocked(useProjectDiffStats).mockReturnValue({
      files: 2,
      additions: 12,
      deletions: 4,
    });
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onSearch = vi.fn();
    props.onToggleProjectRail = vi.fn();
    await act(async () => render());

    const rail = container.querySelector<HTMLElement>(
      "[data-compact-project-rail]",
    )!;
    const tooltip = () =>
      document.querySelector<HTMLElement>("[data-rail-tooltip]");
    const hover = (target: Element) =>
      act(() => {
        target.dispatchEvent(
          new PointerEvent("pointerover", { bubbles: true }),
        );
      });
    // The rail's own tooltip replaces the delayed native one.
    expect(rail.querySelector("button[title]")).toBeNull();

    const search = rail.querySelector<HTMLButtonElement>(
      'button[aria-label^="Search ("]',
    )!;
    hover(search);
    expect(tooltip()?.getAttribute("role")).toBe("tooltip");
    expect(tooltip()?.textContent).toBe(
      `Search${search.getAttribute("aria-label")!.slice("Search (".length, -1)}`,
    );

    hover(rail.querySelector('button[aria-label="Automations"]')!);
    expect(tooltip()?.textContent).toBe("Automations");

    // A click steps the tooltip aside until the pointer moves on.
    act(() => {
      rail.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(tooltip()).toBeNull();

    hover(rail.querySelector('button[aria-label="Expand projects"]')!);
    expect(tooltip()).toBeNull();
    hover(rail.querySelector('button[aria-label="Inbox"]')!);
    expect(tooltip()?.textContent).toBe("Inbox");

    // Leaving the rail (React derives pointerleave from pointerout).
    act(() => {
      rail.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
    });
    expect(tooltip()).toBeNull();
  });

  it("uses an active compact shortcut to return to the workspace", async () => {
    props.projectRailOpen = false;
    props.onSelectProject = vi.fn();
    props.onOpenProject = vi.fn();
    props.onOpenInbox = vi.fn();
    props.onGoBack = vi.fn();
    props.inboxActive = true;
    await act(async () => render());

    const inbox = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Inbox"]',
    )!;
    expect(inbox.getAttribute("aria-pressed")).toBe("true");
    act(() => inbox.click());
    expect(props.onGoBack).toHaveBeenCalledOnce();
    expect(props.onOpenInbox).not.toHaveBeenCalled();

    props.inboxActive = false;
    act(() => render());
    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Inbox"]')!
        .click(),
    );
    expect(props.onOpenInbox).toHaveBeenCalledOnce();
  });

  it.each(["mouse", "ContextMenu", "Shift+F10"])(
    "opens the shared Inbox menu via %s",
    async (input) => {
      props.projectRailOpen = false;
      props.onSelectProject = vi.fn();
      props.onOpenProject = vi.fn();
      props.onOpenInbox = vi.fn();
      props.onOpenNotificationSettings = vi.fn();
      props.recents = [{ path: "/workspace/other", openedAt: 1 }];
      await act(async () => render());
      const inbox = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Inbox"]',
      )!;
      expect(inbox).not.toBeNull();
      await act(async () => {
        inbox.dispatchEvent(
          input === "mouse"
            ? new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: 150,
                clientY: 60,
              })
            : new KeyboardEvent("keydown", {
                bubbles: true,
                cancelable: true,
                key: input === "Shift+F10" ? "F10" : input,
                shiftKey: input === "Shift+F10",
              }),
        );
      });
      const menu = document.querySelector(
        '[role="menu"][aria-label="Inbox actions"]',
      );
      expect(menu).not.toBeNull();
      expect(menu!.textContent).toContain("Mark all as read");
      expect(menu!.textContent).toContain("Mute all projects");
      expect(menu!.textContent).toContain("Resume muted projects");
      expect(menu!.textContent).toContain("2 projects");
      const settings = [...menu!.querySelectorAll("button")].find((button) =>
        button.textContent?.startsWith("Notification settings"),
      )!;
      act(() => settings.click());
      expect(
        props.onOpenNotificationSettings,
      ).toHaveBeenCalledExactlyOnceWith();
      expect(props.onOpenInbox).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(inbox);
      expect(
        document.querySelector('[role="menu"][aria-label="Inbox actions"]'),
      ).toBeNull();
    },
  );
});

describe("sidebar working agents", () => {
  // The owner crossed the Working panel out (2026-10-26): every project's
  // agents are tabs in the one shared bar, so the sidebar draws no second list
  // of them, folded or open.
  it("draws no working-agents widget, with the project rail folded or open", () => {
    props.projectRailOpen = false;
    props.onSelectAgent = vi.fn();
    props.liveAgents = [
      {
        id: "agent-a",
        cwd: "/workspace/alpha",
        title: "Build settings",
        harness: "codex",
        activity: "Editing Settings.tsx",
        startedAt: Date.now() - 10_000,
        needsApproval: false,
        done: false,
      },
      {
        id: "agent-b",
        cwd: "/workspace/beta",
        title: "Review tests",
        harness: "claude",
        activity: "Running tests",
        startedAt: Date.now() - 5_000,
        needsApproval: false,
        done: false,
      },
    ];
    act(() => render());
    expect(container.querySelector("[data-live-agents-preview]")).toBeNull();
    expect(container.querySelector("[data-live-agent-card]")).toBeNull();

    props.projectRailOpen = true;
    act(() => render());
    expect(container.querySelector("[data-live-agents-preview]")).toBeNull();
  });
});

it("labels preserved sessions as having no branch selected", () => {
  props.sessions = [
    {
      ...props.sessions[0],
      branch: "old-feature",
      repo: "project",
      worktreeRemoved: true,
    },
  ];
  act(render);
  expect(card().textContent).toContain("No branch selected");
  expect(card().textContent).not.toContain("old-feature");
  props.sessions = [
    { ...props.sessions[0], branch: "main", worktreeRemoved: undefined },
  ];
  act(render);
  expect(card().textContent).not.toContain("No branch selected");
  expect(card().textContent).toContain("project/main");
});
