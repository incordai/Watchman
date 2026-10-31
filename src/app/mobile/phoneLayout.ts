// Whether the web client runs in phone mode: the same desktop app (`App.tsx`)
// with its rails as slide-over drawers, one pane at a time and a footer menu
// (`PhoneFooter.tsx`). Decided once per page load (`isPhoneMode`); the
// desktop window never asks, it is always the desktop layout.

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
 * screen or a hand-picked phone layout. Fixed until the page reloads
 * (`followLayoutChanges`), so components read it like a constant. Read by
 * `main.tsx`, `App.tsx`, `Sidebar.tsx`, `PaneTree.tsx` and `WindowControls.tsx`.
 */
export function isPhoneMode(): boolean {
  phoneMode ??= isWebClient() && wantsPhoneLayout();
  return phoneMode;
}

/**
 * The phone app on a tablet: its lists (the session sidebar, a page's list)
 * stay docked beside the page instead of sliding over it. Fixed for the page
 * load like `isPhoneMode`, reloaded with it (`followLayoutChanges`). Read by
 * `phoneSplit.tsx`, `Sidebar.tsx` and `App.tsx`.
 */
export function isTabletMode(): boolean {
  tabletMode ??= isPhoneMode() && typeof window.matchMedia === "function" && screenMatches(TABLET_QUERY);
  return tabletMode;
}

let tabletMode: boolean | null = null;

/** A page's layout: the phone app or the desktop one, and in the phone app whether its lists dock (a tablet). */
export type LoadedLayout = { phone: boolean; tablet: boolean };

/** The layout the window's own size would load now (`screenMatches`). */
function layoutNow(): LoadedLayout {
  const phone = screenMatches(PHONE_QUERY);
  return { phone, tablet: phone && screenMatches(TABLET_QUERY) };
}

/**
 * What the owner is told when the screen no longer fits the layout the page
 * loaded with, or null while it still does. A layout that has become too
 * cramped says how to make it fit again as well as offering the other one.
 */
export function layoutChangeMessage(loaded: LoadedLayout, now: LoadedLayout, touch: boolean): string | null {
  if (now.phone === loaded.phone && now.tablet === loaded.tablet) return null;
  if (!loaded.phone) {
    return "This window is too narrow for the desktop layout. Make the window wider, or tap to switch to the phone layout.";
  }
  if (!now.phone) return "Your window got wider. Tap to switch to the desktop layout.";
  if (now.tablet) return "Your screen got wider. Tap to switch to the tablet layout.";
  return touch
    ? "This screen is too narrow for the tablet layout. Turn your tablet sideways, or tap to switch to the phone layout."
    : "This window is too narrow for the tablet layout. Make the window wider, or tap to switch to the phone layout.";
}

/**
 * When the screen crosses a line (a tablet turned, a split screen or a
 * browser window resized), says so in a notice over the page as it is and
 * switches layout only when that notice is tapped (`platform/web/pageNotice.ts`);
 * crossing back takes the notice away. The owner, 2026-10-31: the app must
 * never blank the screen and reload by itself. It waits for the tap and never
 * switches on a timer: a reload the owner did not ask for is what blanked the
 * screen, and the notice stays out of the way meanwhile. A hand-picked layout
 * stays put. Judged on the window's own size (`screenMatches`), so the UI
 * scale rewriting the viewport never counts as a crossing. Called once by
 * `main.tsx` for the web client.
 */
export function followLayoutChanges(phone: boolean) {
  if (chosenLayout() || typeof window.matchMedia !== "function") return;
  const loaded: LoadedLayout = { phone, tablet: phone && isTabletMode() };
  window.addEventListener("resize", () => {
    const touch = window.matchMedia("(pointer: coarse)").matches;
    const message = chosenLayout() ? null : layoutChangeMessage(loaded, layoutNow(), touch);
    if (message) showPageNotice("layout", message);
    else hidePageNotice("layout");
  });
}
