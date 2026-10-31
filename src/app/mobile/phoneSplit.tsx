import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { PageShownContext } from "../shell/KeptOpen";
import { isPhoneMode, useTabletMode } from "./phoneLayout";

/**
 * A desktop page with a list beside its detail (Inbox, Notes, Automations,
 * Memory, Chat) shows only the detail on a phone; its list slides in from
 * the left, opened by the menu button in the page's top bar
 * (`app/shell/TitleBar.tsx` `OverlayNav`, through `usePhoneListOpener`) and
 * closed by picking an item or tapping outside it. Desktop layouts are
 * untouched: both classes are empty there. The page's own selection is left
 * alone; this only tracks whether the list is out.
 *
 * `startOpen`: the list is out on arrival, for a page that has nothing to
 * show until something is picked.
 */
export function usePhoneSplit(startOpen = false) {
  // A tablet keeps the list docked beside the detail: nothing slides or hides.
  // Read live, so turning the screen past the line docks or slides it in place.
  const tablet = useTabletMode();
  const phone = isPhoneMode() && !tablet;
  const [open, setOpen] = useState(startOpen);
  const showDetail = () => setOpen(false);

  // The top bar's menu button opens this page's list while it is SHOWING. A
  // page kept open (`shell/KeptOpen.tsx`) stays mounted while hidden; tied to
  // mounting, the chat never took the button back after Notes had held and
  // released it, and the phone's chat lost its menu button (2026-10-28).
  const shown = useContext(PageShownContext);
  useEffect(() => {
    if (!phone || !shown) return;
    return registerListOpener(() => setOpen(true));
  }, [phone, shown]);

  return {
    /** Puts the list away: an item was picked, or a new one started. */
    showDetail,
    /** Brings the list out: the open item is gone (deleted, say). */
    showList: () => setOpen(true),
    /** The list sits beside the detail (desktop, tablet), not in a phone's drawer. */
    beside: !phone,
    /** For the list pane: a slide-in drawer on a phone, out of sight until opened; docked on a tablet. */
    listClass: phone ? (open ? "phone-list-drawer" : "hidden") : tablet ? "phone-list-docked" : "",
    /** The tap-outside-to-close layer behind the open list. */
    scrim:
      phone && open ? (
        <button type="button" aria-label="Close list" className="phone-drawer-scrim" onClick={showDetail} />
      ) : null,
  };
}

// The mounted page's "open the list" (one page shows at a time on a phone).
let opener: (() => void) | null = null;
const listeners = new Set<() => void>();

function registerListOpener(open: () => void) {
  opener = open;
  for (const listener of listeners) listener();
  return () => {
    if (opener !== open) return;
    opener = null;
    for (const listener of listeners) listener();
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const currentOpener = () => opener;

/**
 * A page whose list is the app's own drawer rather than part of the page
 * (the workspace's session sidebar, Settings' sections; `App.tsx`) hands
 * the top bar's menu button its opener here while it is showing. `open` must
 * be stable (a useCallback), or it re-registers on every render.
 */
export function useRegisterPhoneList(open: (() => void) | null) {
  useEffect(() => (open ? registerListOpener(open) : undefined), [open]);
}

/** The current page's "open the list", or null when it has none. */
export function usePhoneListOpener(): (() => void) | null {
  return useSyncExternalStore(subscribe, currentOpener, currentOpener);
}
