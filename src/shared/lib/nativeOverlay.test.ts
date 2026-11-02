// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boxesOverlap, overlayCovers, useCoveredByOverlay } from "./nativeOverlay";

function at(element: Element, left: number, top: number, width: number, height: number) {
  element.getBoundingClientRect = () =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
  return element;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("overlayCovers", () => {
  const view = { left: 100, top: 100, right: 600, bottom: 500 };

  it("finds a menu, dialog, popover, toast or tooltip over the view", () => {
    const host = document.body.appendChild(document.createElement("div"));
    for (const make of [
      (el: HTMLElement) => el.setAttribute("role", "menu"),
      (el: HTMLElement) => el.setAttribute("role", "dialog"),
      (el: HTMLElement) => el.setAttribute("data-popover-side", "bottom"),
      (el: HTMLElement) => el.setAttribute("data-notice-tone", "error"),
      (el: HTMLElement) => el.setAttribute("role", "tooltip"),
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

  it("treats only shared area as overlap", () => {
    expect(boxesOverlap(view, { left: 0, top: 0, right: 101, bottom: 101 })).toBe(true);
    expect(boxesOverlap(view, { left: 0, top: 0, right: 100, bottom: 100 })).toBe(false);
  });
});

describe("useCoveredByOverlay", () => {
  it("turns true when an overlay opens over the view and false when it closes", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => (run(), 1));
    const seen: boolean[] = [];
    function Probe() {
      const ref = useRef<HTMLDivElement>(null);
      seen.push(useCoveredByOverlay(ref));
      return createElement("div", { ref, id: "view" });
    }
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () => root.render(createElement(Probe)));
    at(document.getElementById("view")!, 0, 0, 800, 600);
    expect(seen.at(-1)).toBe(false);

    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    at(menu, 10, 10, 100, 100);
    await act(async () => {
      document.body.append(menu);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(seen.at(-1)).toBe(true);

    await act(async () => {
      menu.remove();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(seen.at(-1)).toBe(false);
    act(() => root.unmount());
  });
});
