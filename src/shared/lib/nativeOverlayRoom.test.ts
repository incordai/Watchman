// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pageRoom, usePageRoom } from "./nativeOverlay";

function at(element: Element, left: number, top: number, width: number, height: number) {
  element.getBoundingClientRect = () =>
    ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top }) as DOMRect;
  return element;
}

const realElementFromPoint = document.elementFromPoint;

afterEach(() => {
  document.body.innerHTML = "";
  document.elementFromPoint = realElementFromPoint;
  vi.unstubAllGlobals();
});

const NO_ROOM_TAKEN = { left: 0, top: 0, right: 0, bottom: 0 };

/**
 * Finding 21: a browser tab in the right or lower split lost a fixed strip to the
 * 1px separator beside it, whose 6px grab area (`PaneTree.tsx` Sash) a probe finds.
 */
describe("what doesn't take room from the page", () => {
  const box = { left: 100, top: 0, right: 900, bottom: 600 };

  function page(drawn: (x: number, y: number) => Element | null) {
    const host = at(document.body.appendChild(document.createElement("div")), 100, 0, 800, 600);
    document.elementFromPoint = (x, y) => drawn(x, y) ?? host;
    return host;
  }

  it("leaves the page whole beside a split's 1px separator", () => {
    const sash = at(document.body.appendChild(document.createElement("div")), 100, 0, 1, 600);
    const host = page((x) => (x < 106 ? sash : null));
    expect(pageRoom(document, host, box)).toEqual(NO_ROOM_TAKEN);
  });

  it("leaves the page whole under a row's 1px separator", () => {
    const sash = at(document.body.appendChild(document.createElement("div")), 100, 0, 800, 1);
    const host = page((_x, y) => (y < 6 ? sash : null));
    expect(pageRoom(document, host, box)).toEqual(NO_ROOM_TAKEN);
  });

  it("leaves the page whole beside a wide panel that only touches its edge", () => {
    const beside = at(document.body.appendChild(document.createElement("div")), 0, 0, 104, 600);
    const host = page((x) => (x < 104 ? beside : null));
    expect(pageRoom(document, host, box)).toEqual(NO_ROOM_TAKEN);
  });

  it("still moves aside for a panel really drawn over it", () => {
    const panel = at(document.body.appendChild(document.createElement("div")), 700, 0, 200, 600);
    const host = page((x) => (x >= 700 ? panel : null));
    expect(pageRoom(document, host, box)).toEqual({ left: 0, top: 0, right: 208, bottom: 0 });
  });

  it("still moves aside for a marked overlay, however little it overlaps", () => {
    const menu = at(document.body.appendChild(document.createElement("div")), 890, 0, 200, 600);
    menu.setAttribute("role", "menu");
    const host = page(() => null);
    expect(pageRoom(document, host, box)).toEqual({ left: 0, top: 0, right: 18, bottom: 0 });
  });
});

/**
 * Finding 20: `check` cancelled and re-requested its frame on each mutation. A
 * loop writing a style every frame runs first in the next frame too, and so
 * cancelled the look waiting behind it, every frame, for as long as it wrote.
 */
describe("usePageRoom beside something writing every frame", () => {
  it("still looks, and moves the page aside for what opened", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames.delete(id);
    });
    const runFrame = () => {
      for (const [id, callback] of [...frames]) {
        // Asked for later in this same frame, or cancelled by what ran before it.
        if (!frames.has(id)) continue;
        frames.delete(id);
        callback(0);
      }
    };

    let insets: unknown = "not rendered";
    function Tab() {
      const ref = useRef<HTMLDivElement | null>(null);
      insets = usePageRoom(ref);
      return createElement("div", {
        ref: (node: HTMLDivElement | null) => {
          ref.current = node ? (at(node, 0, 0, 800, 600) as HTMLDivElement) : null;
        },
      });
    }
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () => root.render(createElement(Tab)));
    await act(async () => runFrame());
    expect(insets).toEqual(NO_ROOM_TAKEN);

    // The writer goes first in every frame, as a rAF loop does: it asks for its
    // next frame, then its write reaches the hook's check (by the mutation
    // observer, after the callback), behind it in the queue.
    const write = () => {
      requestAnimationFrame(write);
      window.dispatchEvent(new Event("resize"));
    };
    requestAnimationFrame(write);
    const menu = at(document.body.appendChild(document.createElement("div")), 600, 0, 200, 600);
    menu.setAttribute("role", "menu");
    window.dispatchEvent(new Event("resize"));

    for (let frame = 0; frame < 5; frame++) await act(async () => runFrame());
    expect(insets).toEqual({ left: 0, top: 0, right: 208, bottom: 0 });

    frames.clear();
    await act(async () => root.unmount());
  });
});
