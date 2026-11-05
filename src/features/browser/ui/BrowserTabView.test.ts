// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (command: string, _args?: Record<string, unknown>): Promise<unknown> => {
    if (command === "browser_capability") return { tabs: true, note: null };
    return undefined;
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
const events = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    events.set(name, handler);
    return () => events.delete(name);
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ scaleFactor: async () => 1 }),
}));

import { deviceSize, lastDeviceView, turned } from "../model/browserTabs";
import { BrowserTabView } from "./BrowserTabView";

let root: Root;
let host: HTMLDivElement;

const calls = (command: string) =>
  mocks.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!;

async function render(url = "http://localhost:5173/") {
  await act(async () => {
    root.render(createElement(BrowserTabView, { id: "tab-1", url, visible: true }));
  });
  await act(async () => {
    await Promise.resolve();
  });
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

describe("device views", () => {
  it("are the owner's sizes, and the iPad turns", () => {
    expect(deviceSize("phone")).toEqual({ width: 390, height: 844 });
    expect(deviceSize("ipad")).toEqual({ width: 820, height: 1180 });
    expect(deviceSize("ipad-landscape")).toEqual({ width: 1180, height: 820 });
    expect(deviceSize("desktop")).toBeNull();
    expect(turned("ipad")).toBe("ipad-landscape");
    expect(turned("ipad-landscape")).toBe("ipad");
    expect(turned("phone")).toBe("phone");
  });

  it("switch the page's view, offer the turn only for the iPad, and are remembered", async () => {
    await render();
    expect(calls("browser_tab_open")[0]).toMatchObject({ id: "tab-1", url: "http://localhost:5173/", view: "desktop" });
    expect(button("Turn the iPad")).toBeNull();

    await act(async () => button("Phone").click());
    expect(calls("browser_tab_view").at(-1)).toEqual({ id: "tab-1", view: "phone" });
    expect(lastDeviceView()).toBe("phone");

    await act(async () => button("iPad").click());
    await act(async () => button("Turn the iPad").click());
    expect(calls("browser_tab_view").at(-1)).toEqual({ id: "tab-1", view: "ipad-landscape" });
    expect(lastDeviceView()).toBe("ipad-landscape");

    // A new tab starts in the view the last one used.
    act(() => root.unmount());
    root = createRoot(host);
    mocks.invoke.mockClear();
    await render("https://example.com/");
    expect(calls("browser_tab_open")[0]).toMatchObject({ view: "ipad-landscape" });
  });
});

describe("a view the page could not change to", () => {
  // Finding 6: `tabs.rs` replace_page leaves the page as it was, so the bar must
  // not stay on a view the page isn't in.
  it("takes the bar back, and says why", async () => {
    await render();
    await act(async () => button("iPad").click());
    expect(button("Turn the iPad")).not.toBeNull();
    mocks.invoke.mockImplementationOnce(async () => {
      throw "could not open the page";
    });
    await act(async () => button("Phone").click());
    await act(async () => {
      await Promise.resolve();
    });
    expect(button("Turn the iPad")).not.toBeNull();
    expect(host.textContent).toContain("could not open the page");
  });
});

describe("the page over the tab", () => {
  it("is hidden while an overlay covers it, and closed with the tab", async () => {
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 1));
    await render();
    const box = host.querySelector("[data-browser-tab] > div:last-child")!;
    box.getBoundingClientRect = () =>
      ({ left: 0, top: 36, width: 800, height: 600, right: 800, bottom: 636, x: 0, y: 36 }) as DOMRect;
    expect(calls("browser_tab_place").at(-1)).toMatchObject({ id: "tab-1", visible: true });

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.getBoundingClientRect = () =>
      ({ left: 200, top: 200, width: 300, height: 200, right: 500, bottom: 400, x: 200, y: 200 }) as DOMRect;
    await act(async () => {
      document.body.append(dialog);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(calls("browser_tab_place").at(-1)).toMatchObject({ id: "tab-1", visible: false });

    await act(async () => {
      dialog.remove();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(calls("browser_tab_place").at(-1)).toMatchObject({ id: "tab-1", visible: true });

    act(() => root.unmount());
    expect(calls("browser_tab_close")).toEqual([{ id: "tab-1" }]);
    root = createRoot(host);
  });

  it("shows a minimised picker as its icon in the bar, which reopens it", async () => {
    await render();
    const send = (payload: object) =>
      act(() => events.get("browser-picker-state")!({ payload: { id: "tab-1", ...payload } }));
    const icon = () => host.querySelector<HTMLButtonElement>('button[aria-label="Show the element picker"]');
    expect(icon()).toBeNull();

    send({ minimised: true, picking: false });
    expect(icon()).not.toBeNull();
    expect(icon()!.querySelector("[data-picker-minimised]")).not.toBeNull();
    await act(async () => icon()!.click());
    expect(calls("browser_tab_go").at(-1)).toEqual({ id: "tab-1", action: "picker-open" });

    // Shown again and picking: the icon says so, and another tab's news is not this one's.
    send({ minimised: false, picking: true });
    const picking = button("Stop picking");
    expect(picking.getAttribute("aria-pressed")).toBe("true");
    expect(picking.querySelector("[data-picker-minimised]")).toBeNull();
    act(() => events.get("browser-picker-state")!({ payload: { id: "other", minimised: true, picking: false } }));
    expect(icon()).toBeNull();
  });

  it("runs the bar's buttons in the page", async () => {
    await render();
    await act(async () => button("Back").click());
    await act(async () => button("Pick element").click());
    expect(calls("browser_tab_go")).toEqual([
      { id: "tab-1", action: "back" },
      { id: "tab-1", action: "pick" },
    ]);
  });
});
