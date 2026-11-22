// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (command: string, _args?: Record<string, unknown>): Promise<unknown> => {
    if (command === "browser_capability") return { tabs: true, note: null };
    if (command === "browser_tab_capture") return { data: "cG5n", pointer: null };
    if (command === "write_attachment") return "/stage/Browser screenshot.png";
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

import { deviceSize, focusBrowserAddress, lastDeviceView, turned } from "../model/browserTabs";
import { BrowserTabView } from "./BrowserTabView";
import { ADD_TO_CHAT_EVENT, type AddToChatRequest } from "../../sessions/model/quoteDraft";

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
  // The camera and shortcut attach only this tab's picture, without draft text.
  it("stages the visible screenshot when the camera or this tab's shortcut is used", async () => {
    await render();
    const heard: AddToChatRequest[] = [];
    const attach = (event: Event) => heard.push((event as CustomEvent<AddToChatRequest>).detail);
    window.addEventListener(ADD_TO_CHAT_EVENT, attach);
    try {
      await act(async () => button("Attach page screenshot").click());
      const shortcut = events.get("browser-screenshot-shortcut")!;
      await act(async () => shortcut({ payload: "other-tab" }));
      expect(calls("browser_tab_capture")).toEqual([{ id: "tab-1" }]);
      await act(async () => shortcut({ payload: "tab-1" }));
      await act(async () => shortcut({ payload: null }));
      // An inert workspace under another page must never capture.
      host.setAttribute("inert", "");
      await act(async () => shortcut({ payload: "tab-1" }));
      expect(calls("write_attachment")).toEqual([
        { name: "Browser screenshot.png", data: "cG5n" },
        { name: "Browser screenshot.png", data: "cG5n" },
        { name: "Browser screenshot.png", data: "cG5n" },
      ]);
      expect(heard).toEqual(Array.from({ length: 3 }, () => ({
        text: "", mode: "plain", imagePaths: ["/stage/Browser screenshot.png"], browserTabId: "tab-1",
      })));
    } finally {
      window.removeEventListener(ADD_TO_CHAT_EVENT, attach);
    }
  });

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

  // The title-bar icon makes a tab with no address: with nothing focused and
  // an empty box it looked as if the click had done nothing.
  // SPEC CHANGED (the owner, 2026-11-22): a new tab shows the Incord X search page, and its search box takes the cursor.
  it("shows the Incord X search page in a tab made with no address, with the cursor in its search box", async () => {
    await render("");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search or enter an address"]')!;
    expect(document.activeElement).toBe(search);
    expect(host.querySelector("[data-browser-empty][data-search-home]")).not.toBeNull();
    expect(calls("browser_tab_open")).toEqual([]);
  });

  it("brings the cursor back to the search box when the icon is pressed again, for this tab only", async () => {
    await render("");
    const address = host.querySelector<HTMLInputElement>('input[aria-label="Search or enter an address"]')!;
    const wait = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    await wait();
    address.blur();
    expect(document.activeElement).not.toBe(address);

    focusBrowserAddress("another-tab");
    await wait();
    expect(document.activeElement).not.toBe(address);

    focusBrowserAddress("tab-1");
    await wait();
    expect(document.activeElement).toBe(address);
  });

  it("leaves the cursor alone in a tab that has an address", async () => {
    await render("http://localhost:5173/");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(document.activeElement).not.toBe(host.querySelector('input[aria-label="Address"]'));
    expect(host.querySelector("[data-browser-empty]")).toBeNull();
  });

  // A link's page that would not open in the tab is not a dead end.
  it("offers the system browser when its page would not open, and sends the address there", async () => {
    const original = mocks.invoke.getMockImplementation();
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "browser_capability") return { tabs: true, note: null };
      if (command === "browser_tab_open") throw "could not open the page";
      return undefined;
    });
    try {
      await render("https://news.example.com/story?token=x");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      const offer = host.querySelector<HTMLButtonElement>("button[data-open-in-system]");
      expect(offer).not.toBeNull();
      expect(host.textContent).toContain("could not open the page");
      await act(async () => offer!.click());
      expect(calls("plugin:opener|open_url")).toEqual([{ url: "https://news.example.com/story?token=x" }]);
    } finally {
      if (original) mocks.invoke.mockImplementation(original);
    }
  });

  it("offers nothing when the page opened", async () => {
    await render("https://news.example.com/story");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(host.querySelector("button[data-open-in-system]")).toBeNull();
  });

  // The owner, 2026-11-20: the page went blank whenever a notification appeared. A page an overlay hides is drawn first
  // and the box shows that picture, which the overlay can draw over; it goes back to the page when the overlay is gone.
  it("shows the page's picture, never a blank box, while a dialog hides it", async () => {
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top }) as DOMRect;
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.hasAttribute("data-test-dialog")) return rect(0, 0, 1000, 700);
      if (this.matches("[data-browser-tab] > .relative")) return rect(0, 40, 800, 600);
      return rect(0, 0, 0, 0);
    };
    const implementation = mocks.invoke.getMockImplementation();
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "browser_capability") return { tabs: true, note: null };
      if (command === "browser_tab_picture") return "AAAA";
      return undefined;
    });
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
    const lastPlace = () => calls("browser_tab_place").at(-1);
    try {
      await render();
      await settle();
      expect(lastPlace()).toMatchObject({ visible: true });
      expect(host.querySelector("[data-browser-frozen]")).toBeNull();

      const dialog = document.body.appendChild(document.createElement("div"));
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("data-test-dialog", "");
      await settle();
      expect(calls("browser_tab_picture")).toEqual([{ id: "tab-1" }]);
      expect(host.querySelector("[data-browser-frozen] img")?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
      expect(lastPlace()).toMatchObject({ visible: false });

      dialog.remove();
      await settle();
      expect(host.querySelector("[data-browser-frozen]")).toBeNull();
      expect(lastPlace()).toMatchObject({ visible: true });
    } finally {
      Element.prototype.getBoundingClientRect = original;
      if (implementation) mocks.invoke.mockImplementation(implementation);
      document.body.querySelectorAll("[data-test-dialog]").forEach((node) => node.remove());
    }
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
