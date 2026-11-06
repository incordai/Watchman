// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FilePaneTab } from "../../workspace/model/layout";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (command: string, _args?: Record<string, unknown>): Promise<unknown> => {
    if (command === "browser_capability") return { tabs: true, note: null };
    return undefined;
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ scaleFactor: async () => 1 }) }));

import { ChatBrowserPanel } from "./ChatBrowserPanel";

let root: Root;
let host: HTMLDivElement;

const tab = (id: string, url: string, title = "Watchman Browser"): FilePaneTab => ({ id, path: title, cwd: "~", browser: { url } });
const calls = (command: string) =>
  mocks.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args as Record<string, unknown>);

async function render(props: Partial<Parameters<typeof ChatBrowserPanel>[0]> = {}) {
  const all = {
    tabs: [tab("a", "https://a.example/", "Alpha"), tab("b", "https://b.example/", "Beta")],
    active: "a",
    visible: true,
    onSelect: vi.fn(),
    onClose: vi.fn(),
    onReorder: vi.fn(),
    onMetaChange: vi.fn(),
    ...props,
  };
  await act(async () => {
    root.render(createElement(ChatBrowserPanel, all));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  return all;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  localStorage.clear();
  mocks.invoke.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("the Chat page's browser panel", () => {
  it("shows nothing while the Chat page has no browser tab", async () => {
    await render({ tabs: [], active: null });
    expect(host.querySelector("[data-chat-browser]")).toBeNull();
  });

  it("lists the tabs by their pages' titles, the active one shown and the others kept hidden", async () => {
    await render();
    const labels = [...host.querySelectorAll('[role="tab"]')].map((node) => node.textContent);
    expect(labels).toEqual(["Alpha", "Beta"]);
    expect(host.querySelector('[data-tab-slot-id="a"] [role="tab"]')?.getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector<HTMLElement>('[data-chat-browser-page="a"]')?.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>('[data-chat-browser-page="b"]')?.hidden).toBe(true);
    // Both pages are mounted, so a tab switched away from keeps its page.
    expect(host.querySelectorAll("[data-browser-tab]")).toHaveLength(2);
  });

  it("opens each tab's page, and only the active tab's is shown", async () => {
    await render();
    const opened = calls("browser_tab_open").map((args) => [args.id, args.visible]);
    expect(opened).toContainEqual(["a", true]);
    expect(opened).toContainEqual(["b", false]);
  });

  it("hides the native page when the Chat page is left, and shows it again on return", async () => {
    await render();
    await render({ visible: false });
    const last = (id: string) => calls("browser_tab_place").filter((args) => args.id === id).at(-1);
    expect(last("a")).toMatchObject({ visible: false });
    await render({ visible: true });
    expect(last("a")).toMatchObject({ visible: true });
  });

  it("selects a tab and closes one with its own buttons", async () => {
    const props = await render();
    await act(async () => host.querySelector<HTMLElement>('[data-tab-slot-id="b"] [role="tab"]')!.click());
    expect(props.onSelect).toHaveBeenCalledWith("b");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-tab-slot-id="b"] button[aria-label^="Close"]')!.click());
    expect(props.onClose).toHaveBeenCalledWith("b");
  });

  it("closes a tab's page when the tab goes", async () => {
    await render();
    await render({ tabs: [tab("a", "https://a.example/", "Alpha")] });
    expect(calls("browser_tab_close")).toContainEqual({ id: "b" });
  });
});
