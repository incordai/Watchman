// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The backend is not under test: every desktop call answers nothing.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../../app/shell/WindowControls", () => ({ WindowControls: () => null }));
// The composer listens to its window (drops, focus): a window whose every call
// is a no-op, since there is no Tauri window here.
const noWindow = () => new Proxy({}, { get: () => async () => () => {} });
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: noWindow }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: noWindow }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: noWindow }));

const { ChatView } = await import("./ChatView");
const { chatStore } = await import("../model/chatStore");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
    run(0);
    return 1;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  chatStore().reset();
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

describe("the chat page in its window", () => {
  // The owner, 2026-10-28: chats as tabs on the top bar, with + and search.
  it("puts its tabs in the top bar, starting on the new chat", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    const slot = host.querySelector("[data-chat-tab-slot]")!;
    expect(slot.querySelector('[role="tablist"]')).not.toBeNull();
    expect([...slot.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(["New chat"]);
  });

  // The owner, 2026-10-28: Search and + belong after Notes, in the session
  // window's own icon row, not beside the tabs.
  it("puts Search chats and New chat after Notes in the session window's icon row", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {}, titleActions: { onOpenNotes: () => {} } })));
    await settle();
    const bar = host.querySelector('[data-app-chat] > div')!;
    const labels = [...bar.querySelectorAll("button[aria-label]")].map((b) => b.getAttribute("aria-label"));
    const notes = labels.indexOf("Notes");
    expect(notes).toBeGreaterThanOrEqual(0);
    expect(labels.indexOf("Search chats")).toBeGreaterThan(notes);
    expect(labels.indexOf("New chat")).toBeGreaterThan(notes);
    expect(host.querySelector('[data-chat-tab-slot] button[aria-label="Search chats"]')).toBeNull();
  });

  it("searches the chats from the top bar: the cursor goes to the list's search box", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    act(() => host.querySelector<HTMLButtonElement>('[data-app-chat] > div button[aria-label="Search chats"]')!.click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Search chats");
    expect(document.activeElement?.tagName).toBe("INPUT");
  });

  // The owner, 2026-10-28: "by default open the last chat, not new chat".
  it("opens the most recent chat of the shown workspace by default", async () => {
    const chat = (id: string, workspaceId: string, title: string, updatedAt: number) => ({
      id,
      workspaceId,
      title,
      createdAt: 1,
      updatedAt,
      messages: [],
    });
    localStorage.setItem(
      chatStore().key,
      JSON.stringify({
        workspaces: [
          { id: "home", name: "Personal", createdAt: 1 },
          { id: "work", name: "Work", createdAt: 1 },
        ],
        chats: [chat("old", "home", "Older plan", 10), chat("other", "work", "Other space", 99), chat("last", "home", "Latest plan", 50)],
        activeWorkspaceId: "home",
        harness: "claude",
        model: "",
        modelSettings: {},
      }),
    );
    chatStore().reset();
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    const tabs = [...host.querySelectorAll('[data-chat-tab-slot] [role="tab"]')];
    expect(tabs.map((t) => t.textContent)).toEqual(["Latest plan"]);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
  });

  it("opens a new chat tab from the bar's +", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    act(() => host.querySelector<HTMLButtonElement>('[data-app-chat] > div button[aria-label="New chat"]')!.click());
    await settle();
    const tabs = [...host.querySelectorAll('[data-chat-tab-slot] [role="tab"]')];
    expect(tabs.at(-1)?.textContent).toBe("New chat");
    expect(tabs.at(-1)?.getAttribute("aria-selected")).toBe("true");
  });
});
