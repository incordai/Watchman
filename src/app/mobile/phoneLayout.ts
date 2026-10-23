// Whether the web client runs in phone mode: the same desktop app (`App.tsx`)
// with its rails as slide-over drawers, one pane at a time and a footer menu
// (`PhoneFooter.tsx`). Decided once per page load (`isPhoneMode`); the
// desktop window never asks, it is always the desktop layout.

import { isWebClient } from "../../platform/web/mode";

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
    window.matchMedia(PHONE_QUERY).matches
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
  tabletMode ??=
    isPhoneMode() && typeof window.matchMedia === "function" && window.matchMedia(TABLET_QUERY).matches;
  return tabletMode;
}

let tabletMode: boolean | null = null;

/**
 * Reloads into the other layout when the screen crosses the line, as a
 * browser window resized past it does; a hand-picked layout stays put.
 * Called once by `main.tsx` for the web client.
 */
export function followLayoutChanges(phone: boolean) {
  if (chosenLayout() || typeof window.matchMedia !== "function") return;
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener("change", () => {
    if (query.matches !== phone && !chosenLayout()) location.reload();
  });
  // A tablet turned past the line (or a split screen resized) docks or slides its lists.
  if (!phone) return;
  const tablet = window.matchMedia(TABLET_QUERY);
  const docked = tablet.matches;
  tablet.addEventListener("change", () => {
    if (tablet.matches !== docked) location.reload();
  });
}
