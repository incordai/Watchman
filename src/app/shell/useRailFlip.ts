// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { subscribeProjectPathsChanged } from "../../features/projects/model/recents";

/**
 * Moves between the project rail's sections glide instead of jumping.
 *
 * Called by `ProjectRail` (ProjectRail.tsx) for its one scrolling list of
 * projects (RailSection.tsx `RailList`), which holds Pinned, Groups and the
 * rest. Each section reorders its own rows (`useAnimatedReorder`), but a
 * project that is pinned, unpinned or put in a group leaves one section and
 * is drawn anew in another, and the section labels come and go with it.
 *
 * Pins, groups and group assignments all announce themselves through
 * `subscribeProjectPathsChanged` before the rail redraws, so the positions of
 * the list's rows are recorded then. When `layoutKey` (which project sits in
 * which section) changes in the next commit, every row that moved slides from
 * where it was to where it now is (FLIP: first, last, invert, play), a label
 * that appears fades in, one that goes fades out where it stood, and the list
 * eases to its new height. A commit that leaves `layoutKey` alone (a drag
 * reorder, a rename, a colour) drops the recording and animates nothing, so
 * `useAnimatedReorder`'s own motion is untouched.
 *
 * A project that changed section is kept in view inside the list (the list
 * scrolls, not the window) before positions are taken, so the scroll is part
 * of the same glide. Under reduced motion everything lands at once.
 */

/** How long a row takes to reach its new place. */
export const RAIL_FLIP_DURATION_MS = 420;
/** Fast at first, then a long, soft landing. */
export const RAIL_FLIP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

/** The rows that move, by the attribute that names each one uniquely. */
const FLIP_ITEMS: ReadonlyArray<readonly [attribute: string, kind: string]> = [
  ["data-project-path", "project"],
  ["data-project-group", "group"],
  ["data-rail-worktrees", "worktrees"],
  ["data-rail-label", "label"],
];
const FLIP_SELECTOR = FLIP_ITEMS.map(([attribute]) => `[${attribute}]`).join(",");
/** What a project row sits in: a group, or the Pinned or ungrouped list. */
const SECTION_SELECTOR = "[data-project-group],[data-rail-section]";

type Box = { top: number; left: number; width: number; height: number };

type Snapshot = {
  boxes: Map<string, Box>;
  /** The section each project row sat in, by path. */
  sections: Map<string, string>;
  /** Copies of the labels, to fade out in place if they go. */
  labels: Map<string, HTMLElement>;
  listHeight: number;
};

type Running = { animation: Animation; done: () => void };

function flipKey(element: Element): string | null {
  for (const [attribute, kind] of FLIP_ITEMS) {
    const value = element.getAttribute(attribute);
    if (value !== null) return `${kind}:${value}`;
  }
  return null;
}

function sectionOf(element: Element): string | null {
  const section = element.closest(SECTION_SELECTOR);
  if (!section) return null;
  const group = section.getAttribute("data-project-group");
  return group !== null ? `group:${group}` : `list:${section.getAttribute("data-rail-section")}`;
}

function boxOf(element: Element): Box {
  const { top, left, width, height } = element.getBoundingClientRect();
  return { top, left, width, height };
}

function items(list: HTMLElement): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>(FLIP_SELECTOR)];
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

export function useRailFlip(
  listRef: RefObject<HTMLElement | null>,
  layoutKey: string,
): void {
  const pending = useRef<Snapshot | null>(null);
  const running = useRef<Running[]>([]);

  /** Ends every glide at once: rows at their places, faded labels removed. */
  const settle = useCallback(() => {
    const current = running.current;
    running.current = [];
    for (const { animation, done } of current) {
      animation.onfinish = null;
      animation.oncancel = null;
      animation.cancel();
      done();
    }
  }, []);

  const play = useCallback(
    (element: HTMLElement, keyframes: Keyframe[], options: KeyframeAnimationOptions, done = () => {}) => {
      const animation = element.animate(keyframes, {
        duration: RAIL_FLIP_DURATION_MS,
        easing: RAIL_FLIP_EASING,
        ...options,
      });
      // `settle` cancels a glide mid-flight on purpose, which rejects
      // `finished` with an AbortError. Browsers mark that rejection handled
      // (Web Animations: "cancel"); happy-dom does not, and five unhandled
      // rejections failed the test run (2026-10-28). The cancel is expected.
      animation.finished?.catch(() => {});
      const entry: Running = { animation, done };
      const end = () => {
        running.current = running.current.filter((item) => item !== entry);
        done();
      };
      animation.onfinish = end;
      animation.oncancel = end;
      running.current.push(entry);
    },
    [],
  );

  // Positions are read while the list still shows the old layout: the rail
  // redraws only after every listener of the change has run. Rows caught
  // mid-glide are read where they are drawn, so a second change starts there.
  useEffect(
    () =>
      subscribeProjectPathsChanged(() => {
        const list = listRef.current;
        if (!list) return;
        const snapshot: Snapshot = {
          boxes: new Map(),
          sections: new Map(),
          labels: new Map(),
          listHeight: list.getBoundingClientRect().height,
        };
        for (const element of items(list)) {
          const key = flipKey(element);
          if (!key) continue;
          snapshot.boxes.set(key, boxOf(element));
          const path = element.getAttribute("data-project-path");
          if (path !== null) {
            const section = sectionOf(element);
            if (section) snapshot.sections.set(path, section);
          }
          if (element.hasAttribute("data-rail-label")) {
            snapshot.labels.set(key, element.cloneNode(true) as HTMLElement);
          }
        }
        pending.current = snapshot;
      }),
    [listRef],
  );

  // A press on a row ends the glide first, so a drag starts from where the
  // rows really are. The pin and options buttons do not: pressing pin again
  // mid-glide continues from where the rows are drawn.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!running.current.length) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || !listRef.current?.contains(target)) return;
      if (target.closest("[data-no-drag]")) return;
      settle();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [listRef, settle]);

  useEffect(() => settle, [settle]);

  useLayoutEffect(() => {
    const snapshot = pending.current;
    pending.current = null;
    const list = listRef.current;
    if (!snapshot || !list) return;
    settle();

    const elements = items(list);
    // Keep the project that changed section in view at its new place.
    const moved = elements.filter((element) => {
      const path = element.getAttribute("data-project-path");
      if (path === null) return false;
      const before = snapshot.sections.get(path);
      return before !== undefined && before !== sectionOf(element);
    });
    if (moved.length > 0 && list.scrollHeight > list.clientHeight) {
      const box = list.getBoundingClientRect();
      const row = moved[0].getBoundingClientRect();
      if (row.top < box.top) list.scrollTop -= box.top - row.top;
      else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
    }

    if (prefersReducedMotion() || typeof list.animate !== "function") return;

    const listBox = list.getBoundingClientRect();
    const deltas = new Map<HTMLElement, { x: number; y: number } | null>();
    const seen = new Set<string>();
    for (const element of elements) {
      const key = flipKey(element);
      if (!key) continue;
      seen.add(key);
      const before = snapshot.boxes.get(key);
      const after = boxOf(element);
      deltas.set(element, before ? { x: before.left - after.left, y: before.top - after.top } : null);
    }

    const groupsLeftOpen = new Set<HTMLElement>();
    for (const element of elements) {
      if (!deltas.has(element)) continue;
      const delta = deltas.get(element) ?? null;
      const parent = element.parentElement?.closest<HTMLElement>(FLIP_SELECTOR) ?? null;
      const parentDelta = parent && list.contains(parent) ? deltas.get(parent) : undefined;
      if (!delta) {
        // New here: it fades in, unless what holds it is new too and fades for it.
        if (parentDelta === null) continue;
        const isLabel = element.hasAttribute("data-rail-label");
        const opacity = window.getComputedStyle(element).opacity || "1";
        play(
          element,
          isLabel
            ? [
                { opacity: 0, transform: "scaleY(0.5)", transformOrigin: "0 0" },
                { opacity, transform: "scaleY(1)", transformOrigin: "0 0" },
              ]
            : [{ opacity: 0 }, { opacity }],
          // Labels wait for the rows to clear their space before showing.
          { delay: isLabel ? RAIL_FLIP_DURATION_MS * 0.25 : 0, fill: "backwards" },
        );
        continue;
      }
      // A row inside a group that moves itself only travels the difference.
      const x = delta.x - (parentDelta?.x ?? 0);
      const y = delta.y - (parentDelta?.y ?? 0);
      if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) continue;
      const changedSection = moved.includes(element);
      // A group clips its rows; one travelling in or out stays visible on the way.
      const group = element.parentElement?.closest<HTMLElement>("[data-project-group]") ?? null;
      if (group && list.contains(group) && !groupsLeftOpen.has(group)) {
        groupsLeftOpen.add(group);
        group.style.overflow = "visible";
      }
      if (changedSection) element.style.zIndex = "10";
      play(
        element,
        [{ transform: `translate3d(${x}px, ${y}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
        {},
        () => {
          if (changedSection) element.style.removeProperty("z-index");
          if (group) group.style.removeProperty("overflow");
        },
      );
    }

    // A label that went fades out where it stood, over the rows, without taking room.
    for (const [key, ghost] of snapshot.labels) {
      if (seen.has(key)) continue;
      const before = snapshot.boxes.get(key);
      if (!before) continue;
      ghost.removeAttribute("data-rail-label");
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      Object.assign(ghost.style, {
        position: "absolute",
        margin: "0",
        top: `${before.top - listBox.top + list.scrollTop}px`,
        left: `${before.left - listBox.left + list.scrollLeft}px`,
        width: `${before.width}px`,
        height: `${before.height}px`,
        pointerEvents: "none",
      });
      list.append(ghost);
      play(ghost, [{ opacity: 1 }, { opacity: 0 }], { duration: RAIL_FLIP_DURATION_MS * 0.5, fill: "forwards" }, () =>
        ghost.remove(),
      );
    }

    // The list itself eases to its new height, carrying what sits below it.
    if (Math.abs(snapshot.listHeight - listBox.height) >= 0.5) {
      list.style.overflowY = "hidden";
      play(
        list,
        [{ height: `${snapshot.listHeight}px` }, { height: `${listBox.height}px` }],
        {},
        () => list.style.removeProperty("overflow-y"),
      );
    }
  }, [layoutKey, listRef, play, settle]);

  // Any other commit drops a recording it did not use, so a later layout
  // change is never measured against stale positions.
  useLayoutEffect(() => {
    pending.current = null;
  });
}
