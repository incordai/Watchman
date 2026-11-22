// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boxesOverlap, coveringOverlays, drawnPanels, pageRoom, probePoints, roomBeside, usePageRoom } from "./nativeOverlay";

type Box = Parameters<typeof pageRoom>[2];
const overlayCovers = (doc: Document, host: Element, box: Box) => coveringOverlays(doc, host, box).length > 0;
const drawnOver = (doc: Document, host: Element, box: Box) => drawnPanels(doc, host, box).size > 0;

function at(element: Element, left: number, top: number, width: number, height: number) {
  element.getBoundingClientRect = () =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
  return element;
}

const realElementFromPoint = document.elementFromPoint;

afterEach(() => {
  document.body.innerHTML = "";
  document.elementFromPoint = realElementFromPoint;
  vi.unstubAllGlobals();
});

describe("overlayCovers", () => {
  const view = { left: 100, top: 100, right: 600, bottom: 500 };

  it("finds a menu, dialog, popover or toast over the view", () => {
    const host = document.body.appendChild(document.createElement("div"));
    for (const make of [
      (el: HTMLElement) => el.setAttribute("role", "menu"),
      (el: HTMLElement) => el.setAttribute("role", "dialog"),
      (el: HTMLElement) => el.setAttribute("data-popover-side", "bottom"),
      (el: HTMLElement) => el.setAttribute("data-notice-tone", "error"),
    ]) {
      document.querySelectorAll("body > :not(:first-child)").forEach((el) => el.remove());
      const overlay = document.createElement("div");
      make(overlay);
      document.body.append(at(overlay, 550, 450, 120, 80));
      expect(overlayCovers(document, host, view)).toBe(true);
    }
  });

  it("ignores overlays elsewhere, empty ones, and the view's own parts", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const beside = document.createElement("div");
    beside.setAttribute("role", "menu");
    document.body.append(at(beside, 600, 100, 100, 100)); // touches the edge only
    const closed = document.createElement("div");
    closed.setAttribute("role", "dialog");
    document.body.append(at(closed, 200, 200, 0, 0));
    const own = document.createElement("span");
    own.setAttribute("role", "tooltip");
    host.append(at(own, 200, 200, 50, 20));
    expect(overlayCovers(document, host, view)).toBe(false);
  });

  // The owner, 2026-11-03: hovering another tab hid the browser page, because
  // the tab's tooltip reached into the page's box.
  it("never hides the view for a tooltip", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const tip = document.createElement("div");
    tip.setAttribute("role", "tooltip");
    document.body.append(at(tip, 150, 90, 120, 30));
    expect(overlayCovers(document, host, view)).toBe(false);
  });

  it("keeps the Browser's full bounds while a toast has a native popup", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const stack = document.body.appendChild(at(document.createElement("div"), 450, 400, 150, 100));
    stack.setAttribute("data-notice-stack", "");
    const toast = stack.appendChild(document.createElement("article"));
    toast.setAttribute("data-notice-tone", "info");
    document.elementFromPoint = (x, y) => x > 450 && y > 400 ? toast : host;

    expect(pageRoom(document, host, view)?.bottom).toBeGreaterThan(0);
    stack.setAttribute("data-native-notices", "pending");
    expect(pageRoom(document, host, view)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
    stack.setAttribute("data-native-notices", "shown");
    expect(pageRoom(document, host, view)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });

    const modal = document.body.appendChild(at(document.createElement("div"), 125, 125, 200, 200));
    modal.setAttribute("aria-modal", "true");
    expect(pageRoom(document, host, view)).toBeNull();
  });

  it("treats only shared area as overlap", () => {
    expect(boxesOverlap(view, { left: 0, top: 0, right: 101, bottom: 101 })).toBe(true);
    expect(boxesOverlap(view, { left: 0, top: 0, right: 100, bottom: 100 })).toBe(false);
  });
});

// The owner, 2026-11-03: the chat panel and popups without a dialog, menu or
// popover mark went behind the browser page.
describe("drawnOver", () => {
  const view = { left: 100, top: 100, right: 600, bottom: 500 };

  function setup(topAt: (x: number, y: number, host: Element) => Element | null) {
    const host = document.body.appendChild(document.createElement("div"));
    document.elementFromPoint = (x: number, y: number) => topAt(x, y, host);
    return host;
  }

  it("sees an unmarked panel drawn over part of the view", () => {
    const panel = document.body.appendChild(document.createElement("aside"));
    const host = setup((x, _y, h) => (x > 450 ? panel : h));
    expect(drawnOver(document, host, view)).toBe(true);
  });

  it("is clear when only the view, its insides or its ancestors are on top", () => {
    const inner = document.createElement("span");
    const host = setup((x, _y, h) => (x > 450 ? document.body : x > 300 ? inner : h));
    host.append(inner);
    expect(drawnOver(document, host, view)).toBe(false);
  });

  it("passes over a tooltip drawn on top", () => {
    const tip = document.body.appendChild(document.createElement("div"));
    tip.setAttribute("role", "tooltip");
    const label = tip.appendChild(document.createElement("span"));
    const host = setup((x, y, h) => (x < 200 && y < 200 ? label : h));
    expect(drawnOver(document, host, view)).toBe(false);
  });

  it("probes 25 points inside the box and none for an empty one", () => {
    const points = probePoints(view);
    expect(points).toHaveLength(25);
    expect(points.every(([x, y]) => x > 100 && x < 600 && y > 100 && y < 500)).toBe(true);
    expect(probePoints({ left: 0, top: 0, right: 3, bottom: 3 })).toEqual([]);
  });
});

// The owner, 2026-11-04: a notification or a hover turned the whole browser page into a gray window.
describe("the page keeps clear of what is drawn over it", () => {
  const view = { left: 100, top: 100, right: 900, bottom: 700 };
  const host = () => document.body.appendChild(document.createElement("div"));
  const overlay = (attr: string, value: string, left: number, top: number, width: number, height: number) => {
    const element = document.createElement("div");
    element.setAttribute(attr, value);
    document.body.append(at(element, left, top, width, height));
    return element;
  };

  it("doesn't count a tooltip's popover frame as an overlay: a hover leaves the page alone", () => {
    const view2 = host();
    const frame = overlay("data-popover-side", "bottom", 150, 90, 120, 30);
    frame.appendChild(document.createElement("div")).setAttribute("role", "tooltip");
    expect(overlayCovers(document, view2, view)).toBe(false);
    expect(pageRoom(document, view2, view)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it("shortens the page above a notification in the corner, rather than hide it", () => {
    const view2 = host();
    overlay("data-notice-tone", "error", 480, 580, 408, 110);
    expect(pageRoom(document, view2, view)).toEqual({ left: 0, top: 0, right: 0, bottom: 128 });
  });

  // BrowserTabView passes getBoundingClientRect(), whose edges are getters.
  it("preserves the four edges of a real DOMRect when an overlay opens", () => {
    const browser = host();
    overlay("data-notice-stack", "", 480, 580, 408, 110);
    expect(pageRoom(document, browser, new DOMRect(100, 100, 800, 600))).toEqual({
      left: 0, top: 0, right: 0, bottom: 128,
    });
  });

  // Use the clipped area occupied by the stack, including unmarked cards.
  it("keeps the page clear of the visible notice stack and restores it on close", () => {
    const browser = host();
    const stack = overlay("data-notice-stack", "", 480, 580, 408, 110);
    const clipped = document.createElement("div");
    clipped.setAttribute("data-notice-tone", "error");
    stack.append(at(clipped, 480, 400, 408, 80));
    expect(pageRoom(document, browser, view)).toEqual({ left: 0, top: 0, right: 0, bottom: 128 });
    stack.remove();
    expect(pageRoom(document, browser, view)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it("narrows the page beside a tall stack, which costs it less", () => {
    const view2 = host();
    overlay("data-notice-tone", "error", 700, 150, 200, 500);
    expect(pageRoom(document, view2, view)).toEqual({ left: 0, top: 0, right: 208, bottom: 0 });
  });

  it("moves aside for a menu opened over it", () => {
    const view2 = host();
    overlay("role", "menu", 100, 100, 200, 300);
    expect(pageRoom(document, view2, view)).toEqual({ left: 208, top: 0, right: 0, bottom: 0 });
  });

  it("moves aside for a whole panel found by a probe, not just the word under it", () => {
    const view2 = host();
    const panel = document.body.appendChild(document.createElement("aside"));
    at(panel, 700, 100, 200, 600);
    const word = panel.appendChild(document.createElement("span"));
    document.elementFromPoint = (x: number) => (x > 720 ? word : view2);
    expect(pageRoom(document, view2, view)).toEqual({ left: 0, top: 0, right: 208, bottom: 0 });
  });

  it("hides for a modal", () => {
    const view2 = host();
    overlay("aria-modal", "true", 300, 200, 200, 100);
    expect(pageRoom(document, view2, view)).toBeNull();
  });

  it("doesn't take a popover with a dialog's role for a modal", () => {
    const view2 = host();
    const frame = overlay("data-popover-side", "bottom", 100, 100, 200, 300);
    frame.appendChild(document.createElement("div")).setAttribute("role", "dialog");
    expect(pageRoom(document, view2, view)).toEqual({ left: 208, top: 0, right: 0, bottom: 0 });
  });

  it("hides when too little would be left to be of use", () => {
    expect(roomBeside(view, [{ left: 100, top: 100, right: 900, bottom: 600 }])).toBeNull();
    expect(roomBeside(view, [{ left: 150, top: 150, right: 850, bottom: 650 }])).toBeNull();
  });

  it("leaves the box whole with nothing over it", () => {
    expect(roomBeside(view, [])).toEqual(view);
    expect(roomBeside(view, [{ left: 0, top: 0, right: 100, bottom: 100 }])).toEqual(view);
  });
});

describe("usePageRoom", () => {
  it("follows an overlay as it opens over the view and closes", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 1));
    const seen: unknown[] = [];
    function Probe() {
      const ref = useRef<HTMLDivElement>(null);
      seen.push(usePageRoom(ref));
      return createElement("div", { ref, id: "view" });
    }
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () => root.render(createElement(Probe)));
    at(document.getElementById("view")!, 0, 0, 800, 600);
    const clear = { left: 0, top: 0, right: 0, bottom: 0 };
    expect(seen.at(-1)).toEqual(clear);

    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    at(menu, 0, 0, 100, 100);
    await act(async () => {
      document.body.append(menu);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(seen.at(-1)).toEqual({ left: 108, top: 0, right: 0, bottom: 0 });

    await act(async () => {
      menu.remove();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(seen.at(-1)).toEqual(clear);
    act(() => root.unmount());
  });
});
