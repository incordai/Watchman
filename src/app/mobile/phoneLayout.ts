// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// Whether the web client runs in phone mode: the same desktop app (`App.tsx`)
// with its rails as slide-over drawers, one pane at a time and a footer menu
// (`PhoneFooter.tsx`). Decided once per page load (`isPhoneMode`); the
// desktop window never asks, it is always the desktop layout.

import { useSyncExternalStore } from "react";
import { isWebClient } from "../../platform/web/mode";
import { hidePageNotice, showPageNotice } from "../../platform/web/pageNotice";

/**
 * A phone: narrower than a small tablet held upright, or a touch screen
 * whose short side is a phone's (a phone held sideways is 800px wide). And a
 * touch tablet up to an iPad Pro held sideways (1366px): the phone app, with
 * its lists docked beside the page (`isTabletMode`; the owner, 2026-10-23).
 */
export const PHONE_QUERY =
  "(max-width: 767px), (pointer: coarse) and (max-height: 500px), (pointer: coarse) and (hover: none) and (max-width: 1366px)";

/** Within the phone app, a screen wide enough to keep a list beside the page. */
export const TABLET_QUERY = "(min-width: 768px)";

/**
 * How many of the window's own pixels (at 100%) one pixel of the page's
 * viewport covers. 1 until the phone's UI scale rewrites the viewport
 * (`features/settings/model/uiScale.ts applyPhoneScale`): at its 120% default
 * an iPad Pro 11 held upright (834px) lays the page out 695px wide. Read from
 * the visual viewport, whose width times its scale is the window's width
 * however the page is scaled or pinched; the laid-out width is the root
 * element's, which pinching leaves alone.
 */
export function viewportScale(): number {
  if (typeof window === "undefined") return 1;
  const visual = window.visualViewport;
  const laidOut = document.documentElement?.clientWidth || window.innerWidth;
  if (!visual?.width || !visual.scale || !laidOut) return 1;
  const ratio = (visual.width * visual.scale) / laidOut;
  return Math.abs(ratio - 1) < 0.01 ? 1 : ratio;
}

/** `query` with its pixel sizes read at `scale`: each divided by it. */
export function atScale(query: string, scale: number): string {
  if (scale === 1) return query;
  return query.replace(/(\d+(?:\.\d+)?)px/g, (_, size: string) => `${Math.round((Number(size) / scale) * 100) / 100}px`);
}

/**
 * Whether the window, at its own size, matches `query`. The layout lines are
 * judged here and never on the viewport as the UI scale rewrites it: judged
 * there, an iPad upright crossed the tablet line the moment its 120% scale was
 * put on, reloaded (`followLayoutChanges`), came back at 100% and crossed it
 * again, a black screen reloading twice a second (the owner, 2026-10-31).
 */
function screenMatches(query: string): boolean {
  return window.matchMedia(atScale(query, viewportScale())).matches;
}

/** A layout picked by hand, which the screen size no longer decides. */
export type LayoutChoice = "phone" | "desktop";

const CHOICE_KEY = "watchman.webLayout";

/**
 * `?layout=phone` or `?layout=desktop` picks a layout and this browser
 * remembers it (the phone app on a computer's browser, or the desktop one on
 * a tablet); `?layout=auto` goes back to deciding by screen size.
 */
export function chosenLayout(): LayoutChoice | null {
  try {
    const asked = new URLSearchParams(location.search).get("layout");
    if (asked === "phone" || asked === "desktop") {
      localStorage.setItem(CHOICE_KEY, asked);
      return asked;
    }
    if (asked === "auto") {
      localStorage.removeItem(CHOICE_KEY);
      return null;
    }
    const saved = localStorage.getItem(CHOICE_KEY);
    return saved === "phone" || saved === "desktop" ? saved : null;
  } catch {
    return null;
  }
}

export function wantsPhoneLayout(): boolean {
  const choice = chosenLayout();
  if (choice) return choice === "phone";
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    screenMatches(PHONE_QUERY)
  );
}

let phoneMode: boolean | null = null;

/**
 * Phone mode for this page load: a browser on the bridge with a phone-sized
 * screen or a hand-picked phone layout. Fixed until the page reloads (a tap on
 * `followLayoutChanges`' notice), so components read it like a constant. Read by
 * `main.tsx`, `App.tsx`, `Sidebar.tsx`, `PaneTree.tsx` and `WindowControls.tsx`.
 */
export function isPhoneMode(): boolean {
  phoneMode ??= isWebClient() && wantsPhoneLayout();
  return phoneMode;
}

/**
 * The phone app on a screen wide enough for a page's list to stay docked
 * beside its detail (`phoneSplit.tsx`) instead of sliding over it. Read as the
 * screen is NOW: turning a tablet or a phone re-renders in place
 * (`useTabletMode`), with no reload (the owner, 2026-10-31: every orientation
 * gets a working layout, switched smoothly). The workspace's session list is
 * the phone's drawer on a tablet too (`Sidebar.tsx`), so the terminal keeps
 * the whole width.
 */
export function isTabletMode(): boolean {
  return isPhoneMode() && typeof window.matchMedia === "function" && screenMatches(TABLET_QUERY);
}

function onResize(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

/** `isTabletMode`, re-rendering the component when the screen turns or resizes past the line. */
export function useTabletMode(): boolean {
  return useSyncExternalStore(onResize, isTabletMode, () => false);
}

/**
 * What the owner is told when the window crosses the line between the phone
 * app and the desktop layout, or null while it has not. Only that line asks:
 * the phone app's own lines (a tablet's docked lists) switch in place. A touch
 * screen is the phone app up to an iPad Pro held sideways, so this is a
 * computer's browser window resized, or a hand-held screen past that.
 */
export function layoutChangeMessage(loadedPhone: boolean, nowPhone: boolean, touch: boolean): string | null {
  if (nowPhone === loadedPhone) return null;
  const what = touch ? "screen" : "window";
  return nowPhone
    ? `Your ${what} got narrower. Tap to switch to the phone layout.`
    : `Your ${what} got wider. Tap to switch to the desktop layout.`;
}

/**
 * When the window crosses the line between the phone app and the desktop
 * layout, says so in a notice over the page as it is and switches only when
 * that notice is tapped (`platform/web/pageNotice.ts`); crossing back takes
 * the notice away. The two are different apps on the page (the phone mode is
 * read as a constant throughout, and sets the page's viewport), so that one
 * switch is a reload, and the layout on screen keeps working until it is
 * tapped. The owner, 2026-10-31: the app must never blank the screen and
 * reload by itself, so nothing switches on a timer. A hand-picked layout stays
 * put. Judged on the window's own size (`screenMatches`), so the UI scale
 * rewriting the viewport never counts as a crossing. Called once by `main.tsx`
 * for the web client.
 */
export function followLayoutChanges(phone: boolean) {
  if (chosenLayout() || typeof window.matchMedia !== "function") return;
  window.addEventListener("resize", () => {
    const touch = window.matchMedia("(pointer: coarse)").matches;
    const message = chosenLayout() ? null : layoutChangeMessage(phone, screenMatches(PHONE_QUERY), touch);
    if (message) showPageNotice("layout", message);
    else hidePageNotice("layout");
  });
}
