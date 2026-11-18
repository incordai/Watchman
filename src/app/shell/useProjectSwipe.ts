// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useLayoutEffect, useRef } from "react";
import { sameProjectPath } from "../../features/projects/model/recents";

type ProjectSwipeOptions = {
  cwd: string;
  /**
   * The projects in the order a swipe steps through. Read once per sideways
   * gesture, so a reorder or pin in the rail (`ProjectRail.tsx`) counts at once.
   */
  projects: () => readonly string[];
  onSelectProject?: (path: string) => void;
};

/** A pause this long ends a gesture, momentum tail included. */
const GESTURE_IDLE_MS = 220;
/** Horizontal travel, in pixels, that switches project. */
const SWIPE_DISTANCE = 30;

/**
 * Controls that use a sideways wheel themselves: text fields, sliders, the
 * sidebar's resize handle and anything that scrolls horizontally.
 */
function reservedTarget(root: HTMLElement, target: EventTarget | null) {
  let node = target instanceof Element ? target : null;
  while (node && node !== root) {
    if (
      node.matches(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="separator"]',
      )
    )
      return true;
    // Reserve horizontal scrollers for the entire gesture, even at an edge.
    if (
      node instanceof HTMLElement &&
      node.scrollWidth > node.clientWidth + 1 &&
      /auto|scroll|overlay/.test(getComputedStyle(node).overflowX)
    )
      return true;
    node = node.parentElement;
  }
  return false;
}

/**
 * A two-finger sideways swipe over `root` steps to the next or previous
 * project, once per gesture, without wrapping at either end. Attached once,
 * so switching projects cannot reset the momentum guard; `current` supplies
 * the latest options on every wheel event.
 */
export function attachProjectSwipe(
  root: HTMLElement,
  current: () => ProjectSwipeOptions,
): () => void {
  let lastEvent = -Infinity;
  let x = 0;
  let y = 0;
  let axis: "pending" | "horizontal" | "reserved" = "pending";
  let consumed = false;
  let projects: readonly string[] | null = null;
  const onWheel = (event: WheelEvent) => {
    const now = performance.now();
    if (now - lastEvent > GESTURE_IDLE_MS) {
      x = y = 0;
      consumed = false;
      projects = null;
      axis = reservedTarget(root, event.target) ? "reserved" : "pending";
    }
    lastEvent = now;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      axis = "reserved";
    }
    const options = current();
    if (axis === "reserved" || !options.onSelectProject) return;
    const scale =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? root.clientWidth : 1;
    x += event.deltaX * scale;
    y += event.deltaY * scale;
    if (axis === "pending") {
      if (Math.max(Math.abs(x), Math.abs(y)) < 10) return;
      axis = Math.abs(x) > Math.abs(y) * 1.5 ? "horizontal" : "reserved";
      if (axis === "reserved") return;
    }
    // Only a sideways gesture reads the order; with nothing to switch to,
    // the wheel is left alone.
    projects ??= options.projects();
    if (projects.length < 2) return;
    // Also cancel momentum at a project boundary to avoid native navigation.
    event.preventDefault();
    event.stopPropagation();
    if (consumed || Math.abs(x) < SWIPE_DISTANCE) return;
    consumed = true;
    const index = projects.findIndex((path) =>
      sameProjectPath(path, options.cwd),
    );
    if (index < 0) return;
    const next = projects[index + (x > 0 ? 1 : -1)];
    if (next) options.onSelectProject(next);
  };
  root.addEventListener("wheel", onWheel, { passive: false, capture: true });
  return () => root.removeEventListener("wheel", onWheel, true);
}

/**
 * The project swipe as a callback ref, for the session sidebar's `<aside>`
 * (`Sidebar.tsx`). The listener stays attached across project switches and
 * reads the options of the last committed render, never of a render React
 * started and then threw away.
 */
export function useProjectSwipe(
  enabled: boolean,
  options: ProjectSwipeOptions,
) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const detach = useRef<(() => void) | null>(null);
  return useCallback(
    (root: HTMLElement | null) => {
      detach.current?.();
      detach.current =
        enabled && root ? attachProjectSwipe(root, () => latest.current) : null;
    },
    [enabled],
  );
}
