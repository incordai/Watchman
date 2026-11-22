// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * Whether one of Watchman's own overlays covers a native view, which the app's
 * HTML can never draw over: a child webview sits above the whole app
 * (Watchman Browser's page, `features/browser/ui/BrowserTabView.tsx`, the one
 * user today). The native view moves aside for it (`pageRoom`), and hides only
 * for a modal or when too little of it would be left.
 *
 * One query finds every open overlay, by what each kind already carries:
 * `Modal.tsx` (`role="dialog"`, `aria-modal`), `Popover.tsx` frames
 * (`data-popover-side`), `ExplorerMenu.tsx` and other menus (`role="menu"`),
 * listboxes and the shared `NoticeStack` that clips the notice cards.
 * An overlay counts only where it overlaps the view's
 * box, and nothing inside the view's own host (its bar's status text, say)
 * counts.
 *
 * Global tooltips use a click-through native popup over a Browser tab, so a
 * hover leaves its page at the same size.
 *
 * AND ANYTHING ELSE DRAWN OVER IT ([`drawnPanels`]): the chat panel and popups
 * that carry none of these marks went behind the page ("chat and popups go
 * behind the browser tab"), so the box is also probed point by point for
 * whatever the app draws on top of it.
 */
export const OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  '[role="menu"]',
  '[role="listbox"]',
  "[data-popover-side]",
  "[data-notice-stack]",
  "[data-notice-tone]",
].join(",");

/**
 * The native views drawn now, as the boxes they cover: what a tooltip keeps out of, since it cannot be drawn over one
 * and, left on one, is hidden behind the page (the owner, 2026-11-20: "the terminal's tooltips render behind the
 * browser"). A view registers while it is shown ([`registerNativeView`], `BrowserTabView.tsx`); `Popover.tsx` with
 * `avoidNative` asks for the boxes ([`nativeViewBoxes`]) when it places a tooltip.
 */
const nativeViews = new Set<() => Box | null>();

/** Registers a native view, `box` giving where it is now (null: nowhere); the returned function removes it. */
export function registerNativeView(box: () => Box | null): () => void {
  nativeViews.add(box);
  return () => void nativeViews.delete(box);
}

/**
 * Registers the native view that lies over `ref`'s element, less the `insets` it keeps clear of overlays, while `active`
 * (shown). Called by `features/browser/ui/BrowserTabView.tsx`.
 */
export function useRegisteredNativeView(ref: RefObject<Element | null>, insets: Box | null, active: boolean): void {
  const insetsNow = useRef(insets);
  insetsNow.current = insets;
  useEffect(() => {
    if (!active) return;
    return registerNativeView(() => {
      const rect = ref.current?.getBoundingClientRect();
      if (!rect) return null;
      const inset = insetsNow.current ?? NO_INSETS;
      return { left: rect.left + inset.left, top: rect.top + inset.top, right: rect.right - inset.right, bottom: rect.bottom - inset.bottom };
    });
  }, [ref, active]);
}

/** The boxes the native views shown now cover, in viewport coordinates. */
export function nativeViewBoxes(): Box[] {
  const boxes: Box[] = [];
  for (const where of nativeViews) {
    const box = where();
    if (box && box.right > box.left && box.bottom > box.top) boxes.push(box);
  }
  return boxes;
}

/** Tooltips never reserve space in a native Browser tab. */
const NEVER_COVERS = '[role="tooltip"]';
const NOTICE_STACK = "[data-notice-stack]";
// Native notice popups share the Browser's window without taking room from its page.
const NATIVE_NOTICES = "[data-native-notices]";

/** Points across `box`, a 5 by 5 grid inset from its edges. */
export function probePoints(box: Box): [number, number][] {
  const points: [number, number][] = [];
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  if (width <= 4 || height <= 4) return points;
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      points.push([box.left + 2 + ((width - 4) * i) / 4, box.top + 2 + ((height - 4) * j) / 4]);
    }
  }
  return points;
}

/**
 * What the app draws of its own over `host`'s box: at some point of the box the
 * topmost element is neither the host, inside it, nor one of its ancestors
 * (which shows through where the host draws nothing), and is not a tooltip. It
 * gives the whole panel that holds such an element, not the word under the
 * point. Elements that take no pointer (`pointer-events: none`) are passed over,
 * as `elementFromPoint` does.
 */
export function drawnPanels(doc: Document, host: Element, box: Box): Set<Element> {
  const panels = new Set<Element>();
  if (typeof doc.elementFromPoint !== "function") return panels;
  for (const [x, y] of probePoints(box)) {
    const top = doc.elementFromPoint(x, y);
    if (!top || host.contains(top) || top.contains(host) || top.closest(NEVER_COVERS) || top.closest(NATIVE_NOTICES)) continue;
    let panel = top;
    while (panel.parentElement && !panel.parentElement.contains(host)) panel = panel.parentElement;
    panels.add(panel);
  }
  return panels;
}

type Box = { left: number; top: number; right: number; bottom: number };

/** True when the two boxes share any area (touching edges do not). */
export function boxesOverlap(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * A tooltip, or what holds one: `Popover.tsx` puts `data-popover-side` on its
 * frame, with the tooltip's role on what is inside it (`GlobalTooltip.tsx`), so
 * the frame alone looked like an overlay and a hover hid the page.
 */
const isTooltip = (element: Element) => !!element.closest(NEVER_COVERS) || !!element.querySelector(NEVER_COVERS);

/** The open overlays in `doc`, outside `host`, that overlap `box`. */
export function coveringOverlays(doc: Document, host: Element, box: Box): Element[] {
  return [...doc.querySelectorAll(OVERLAY_SELECTOR)].filter((element) => {
    // Measure the whole visible stack once. Individual cards can be scrolled
    // out of its clip or missed by the sampling grid.
    const stack = element.closest(NOTICE_STACK);
    if (host.contains(element) || element.closest(NATIVE_NOTICES) || (stack && stack !== element)) return false;
    if (isTooltip(element)) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && boxesOverlap(rect, box);
  });
}

/** Space left between the page and an overlay it moved aside for. */
const ROOM_GAP_PX = 8;
/** With less than this share of its box left, the page hides rather than show a sliver. */
const LEAST_ROOM = 0.35;

const areaOf = (box: Box) => Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top);

/**
 * What is left of `box` once it keeps clear of `overlays`: for each one it gives
 * up the side that costs it least. Null when too little is left to be of use.
 */
export function roomBeside(box: Box, overlays: readonly Box[]): Box | null {
  // A DOMRect exposes its edges through getters. Copy them explicitly so the
  // first spread below preserves all four edges and can measure the free room.
  const { left, top, right, bottom } = box;
  let room = { left, top, right, bottom };
  for (const overlay of overlays) {
    if (!boxesOverlap(overlay, room)) continue;
    const choices: Box[] = [
      { ...room, right: overlay.left - ROOM_GAP_PX },
      { ...room, left: overlay.right + ROOM_GAP_PX },
      { ...room, bottom: overlay.top - ROOM_GAP_PX },
      { ...room, top: overlay.bottom + ROOM_GAP_PX },
    ];
    room = choices.reduce((best, next) => (areaOf(next) > areaOf(best) ? next : best));
  }
  return areaOf(room) >= areaOf(box) * LEAST_ROOM ? room : null;
}

/** A real modal: it asks for the whole window. A popover's or notice's role doesn't make it one. */
const isModal = (element: Element) =>
  element.matches('[aria-modal="true"], [role="dialog"], [role="alertdialog"]') &&
  !element.closest("[data-popover-side], [data-notice-stack]");

/** Less of a panel than this over the page, either way, is a line or an edge, not something to read. */
const LEAST_PANEL_PX = 12;

/**
 * Whether a panel found by a probe is really drawn over `box`, and not a line
 * beside it: a split's 1px separator (`PaneTree.tsx` Sash), whose grab area its
 * probe finds, or a neighbour that only touches the edge took a strip off the
 * page for good. Too thin itself, or too little of it inside, does not count.
 */
function reachesInto(panel: Box, box: Box): boolean {
  const across = Math.min(panel.right, box.right) - Math.max(panel.left, box.left);
  const down = Math.min(panel.bottom, box.bottom) - Math.max(panel.top, box.top);
  return across >= LEAST_PANEL_PX && down >= LEAST_PANEL_PX;
}

/**
 * How far in from each edge of `box` the native view must stay to show beside
 * what the app draws over it; null when it must hide: a modal is open, or too
 * little would be left. All zero with nothing over it.
 * Called by `usePageRoom`; calls `coveringOverlays`, `drawnPanels`, `roomBeside`.
 */
export function pageRoom(doc: Document, host: Element, box: Box): Box | null {
  const marked = coveringOverlays(doc, host, box);
  if (marked.some(isModal)) return null;
  const drawn = [...drawnPanels(doc, host, box)].filter((panel) => reachesInto(panel.getBoundingClientRect(), box));
  const panels = new Set<Element>([...marked, ...drawn]);
  const room = roomBeside(box, [...panels].map((panel) => panel.getBoundingClientRect()));
  if (!room) return null;
  return {
    left: room.left - box.left,
    top: room.top - box.top,
    right: box.right - room.right,
    bottom: box.bottom - room.bottom,
  };
}

const NO_INSETS: Box = { left: 0, top: 0, right: 0, bottom: 0 };
const sameInsets = (a: Box | null, b: Box | null) =>
  a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom);

/**
 * Tracks `pageRoom` for the element `ref` points at: checked when the DOM
 * changes (an overlay opens, moves or closes) and when the window resizes.
 * Called by features/browser/ui/BrowserTabView.tsx, which moves the page aside
 * by these insets, or hides it on null, so a notice no longer blanks the page
 * (the owner, 2026-11-04).
 */
export function usePageRoom(ref: RefObject<Element | null>, enabled = true): Box | null {
  const [insets, setInsets] = useState<Box | null>(NO_INSETS);
  useEffect(() => {
    const host = ref.current;
    if (!enabled || !host || typeof MutationObserver === "undefined") {
      setInsets(NO_INSETS);
      return;
    }
    let frame = 0;
    let backup = 0;
    let waiting = false;
    // One look per frame, and a look already waiting stays: something writing a
    // style every frame must not keep pushing it back, or the page never moves.
    const check = () => {
      if (waiting) return;
      waiting = true;
      // WebKit pauses animation frames while its app layer is behind the
      // native Browser view. A timer still lets that layer make room.
      const measure = () => {
        cancelAnimationFrame(frame);
        window.clearTimeout(backup);
        waiting = false;
        const next = pageRoom(document, host, host.getBoundingClientRect());
        setInsets((current) => (sameInsets(current, next) ? current : next));
      };
      frame = requestAnimationFrame(measure);
      backup = window.setTimeout(measure, 50);
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "role", "aria-modal", "data-popover-side", "data-notice-tone", "data-native-notices", "hidden"],
    });
    window.addEventListener("resize", check);
    // A panel that slides in changes no attribute once its move has begun:
    // look again when a move ends, where it then sits.
    document.addEventListener("transitionend", check, true);
    document.addEventListener("animationend", check, true);
    // Scrolling can move a positioned overlay without changing the DOM.
    document.addEventListener("scroll", check, true);
    check();
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(backup);
      observer.disconnect();
      window.removeEventListener("resize", check);
      document.removeEventListener("transitionend", check, true);
      document.removeEventListener("animationend", check, true);
      document.removeEventListener("scroll", check, true);
    };
  }, [ref, enabled]);
  return insets;
}
