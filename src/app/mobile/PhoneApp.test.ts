// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneApp } from "./PhoneApp";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
// The terminal's arcade draws on a canvas, which the test DOM doesn't have.
vi.mock("../../features/terminal/ui/TerminalGridBackground", () => ({
  TerminalGridBackground: () => null,
}));

let container: HTMLDivElement;
let root: Root;
const now = Date.now();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    switch (command) {
      case "session_list_projects":
        return [{ cwd: "/work/app", sessions: 1, updatedAt: now }];
      case "session_list_by_project":
        return [
          {
            id: "s-1", cwd: "/work/app", harness: "claude", model: "claude:opus",
            runtimeMode: "supervised", title: "Fix login", createdAt: now, updatedAt: now,
          },
        ];
      case "session_get":
        return {
          id: "s-1", cwd: "/work/app", harness: "claude", model: "claude:opus",
          modelSettings: {}, runtimeMode: "supervised", title: "Fix login",
          blocks: [{ id: "b1", role: "user", text: "Login fails" }],
          createdAt: now, updatedAt: now,
        };
      case "notes_list":
        return [];
      case "automations_list":
        return [
          {
            id: "a-1", name: "Morning summary", prompt: "Summarise", harness: "claude",
            model: "claude:opus", cwd: "/work/app", workspaceMode: "current",
            reuseSession: false, runtimeMode: "supervised", triggerKind: "time",
            triggerEvent: "", scheduleKind: "daily", minute: 0, time: "09:00",
            dayOfWeek: 1, missedRunGraceMinutes: 60, enabled: true,
            nextRunAt: now + 3_600_000, createdAt: now, updatedAt: now,
          },
        ];
      default:
        throw new Error(`not carried by the web bridge: ${command}`);
    }
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function dock(): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll("nav button"));
}

function tab(label: string): HTMLButtonElement {
  const found = dock().find((button) => button.textContent === label);
  if (!found) throw new Error(`no dock tab ${label}`);
  return found;
}

function menuItems(): string[] {
  return Array.from(container.querySelectorAll('[role="menuitem"]')).map(
    (item) => item.querySelector("span span")?.textContent ?? "",
  );
}

function where(): string {
  return container.querySelector("header")?.textContent ?? "";
}

function tap(text: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (item) => item.getAttribute("aria-label") === text || item.textContent?.includes(text),
  );
  if (!button) throw new Error(`nothing to tap: "${text}"`);
  act(() => button.click());
}

describe("phone app", () => {
  it("has a dock of the desktop's areas, each popping up its pages", async () => {
    await act(async () => root.render(createElement(PhoneApp)));
    expect(dock().map((button) => button.textContent)).toEqual([
      "AGENTS",
      "WORK",
      "CODE",
      "MEMORY",
      "MORE",
    ]);
    expect(where()).toContain("Agents · Sessions");
    expect(menuItems()).toEqual([]);

    act(() => tab("WORK").click());
    expect(menuItems()).toEqual(["Inbox", "Automations"]);
    expect(tab("WORK").getAttribute("aria-current")).toBe("page");

    tap("Automations");
    await settle();
    expect(menuItems()).toEqual([]);
    expect(where()).toContain("Work · Automations");
    expect(container.textContent).toContain("Morning summary");
    expect(container.textContent).toContain("Daily at");

    // Tapping the tab you are on shows its pages again, and again hides them.
    act(() => tab("WORK").click());
    expect(menuItems()).toEqual(["Inbox", "Automations"]);
    act(() => tab("WORK").click());
    expect(menuItems()).toEqual([]);

    // One page only: no sub-menu.
    act(() => tab("MORE").click());
    expect(menuItems()).toEqual([]);
    expect(where()).toContain("More · Settings");
  });

  it("opens on the page it was left on, and each tab returns to its last page", async () => {
    await act(async () => root.render(createElement(PhoneApp)));
    act(() => tab("MEMORY").click());
    tap("Notes");
    act(() => tab("WORK").click());
    tap("Automations");
    await settle();
    act(() => root.unmount());

    root = createRoot(container);
    await act(async () => root.render(createElement(PhoneApp)));
    expect(where()).toContain("Work · Automations");
    act(() => tab("MEMORY").click());
    expect(where()).toContain("Memory · Notes");
  });

  it("trades the dock for a chat box in a conversation, and brings it back from the menu button", async () => {
    await act(async () => root.render(createElement(PhoneApp)));
    await settle();
    tap("/work/app");
    await settle();
    tap("Fix login");
    await settle();
    expect(container.textContent).toContain("Login fails");
    expect(dock()).toEqual([]);
    expect(container.querySelector('input[aria-label="Message"]')).not.toBeNull();

    tap("Open menu");
    expect(dock().map((button) => button.textContent)).toContain("AGENTS");
    tap("Close menu");
    expect(dock()).toEqual([]);

    // Elsewhere the dock is back; the conversation keeps its place.
    tap("Open menu");
    act(() => tab("MORE").click());
    expect(dock().length).toBe(5);
    act(() => tab("AGENTS").click());
    tap("Sessions");
    expect(dock()).toEqual([]);
    expect(container.textContent).toContain("Login fails");
  });
});
