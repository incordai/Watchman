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

  it("searches the chats from the top bar: the cursor goes to the list's search box", async () => {
    act(() => root.render(createElement(ChatView, { besideRail: true, onClose: () => {} })));
    await settle();
    act(() => host.querySelector<HTMLButtonElement>('[data-chat-tab-slot] button[aria-label="Search chats"]')!.click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Search chats");
    expect(document.activeElement?.tagName).toBe("INPUT");
  });
});
