// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { PageShownContext } from "../shell/KeptOpen";
import { isPhoneMode } from "./phoneLayout";

/**
 * A desktop page with a list beside its detail (Inbox, Notes, Automations,
 * Memory, Chat) shows only the detail on a phone AND a tablet; its list slides
 * in from the left, opened by the menu button in the page's top bar
 * (`app/shell/TitleBarControls.tsx`, through `usePhoneListOpener`) and
 * closed by picking an item or tapping outside it. Desktop layouts are
 * untouched: both classes are empty there. The page's own selection is left
 * alone; this only tracks whether the list is out.
 *
 * A tablet once kept the list docked beside the detail; the owner,
 * 2026-11-01: on the iPad every page's side menu is behind the menu button,
 * as the session list and Settings already were (`Sidebar.tsx`, `App.tsx`
 * `useRegisterPhoneList`), so each page has the whole width.
 *
 * `startOpen`: the list is out on arrival, for a page that has nothing to
 * show until something is picked.
 */
export function usePhoneSplit(startOpen = false) {
  // The phone app, phone or tablet alike: the list is the drawer.
  const phone = isPhoneMode();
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
    /** The list sits beside the detail (desktop), not in the phone app's drawer. */
    beside: !phone,
    /** For the list pane: a slide-in drawer in the phone app, out of sight until opened. */
    listClass: phone ? (open ? "phone-list-drawer" : "hidden") : "",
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
