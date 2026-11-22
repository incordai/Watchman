// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { appLog } from "../../../shared/appLog";

/*
 * EACH NOTIFICATION APPEARS IN EXACTLY ONE PLACE (the owner, 2026-11-22: some showed twice at once, in the
 * Watchman window and as a popup). Every notice has one id and its place is decided once, here:
 *
 *   - the window is in view (visible and focused, or minimized to the floating bar, which shows the card in
 *     full): the notice is in the window, and no popup is raised;
 *   - the window is hidden, minimized or not focused, and a popup can be raised (the owner turned banners on and
 *     the OS allows them): the notice is the popup, and the in-window card waits, hidden, until the window
 *     is back in view, when it shows and the popup is not raised again;
 *   - a popup cannot be raised: the notice stays in the window, where the owner finds it on return.
 *
 * The native notice window over the Browser (`app/shell/useNativeNotices.ts`) is the window's own overlay for
 * the in-window stack, not a second place: it follows the stack and shows only while the window is in view.
 * Answering a notice anywhere retires its id (`retireNotice`): the card goes, and a banner that has not been
 * raised yet is never raised. Each decision is one line in the app log: `notify.place id=... where=window|popup`.
 */

export type NoticeWhere = "window" | "popup";

let focused = typeof document !== "undefined" ? document.hasFocus() : true;
let onBar = false;

/** Tracked from Tauri's focus event: `document.hasFocus()` stays true in WKWebView after the window drops back. */
export function setWindowFocus(value: boolean): void {
  focused = value;
  // Back in the window: the floating bar has closed.
  if (value) onBar = false;
  windowChanged();
}

/** The window is minimized to the floating bar (`minibar/hooks/useMinimizeToBar.ts`), which shows each card in full. */
export function setWindowOnBar(value: boolean): void {
  onBar = value;
  windowChanged();
}

export type WindowState = { focused: boolean; onBar: boolean; hidden: boolean };

export function windowState(): WindowState {
  return { focused, onBar, hidden: typeof document !== "undefined" && document.visibilityState === "hidden" };
}

/** Whether the owner is looking at Watchman right now: a notice in the window is seen. */
export function windowInView(): boolean {
  const now = windowState();
  return now.onBar || (now.focused && !now.hidden);
}

const places = new Map<string, NoticeWhere>();
/** Answered notices, so a late raise of one is refused; bounded, since an id is never used twice. */
const retired = new Set<string>();
const RETIRED_KEPT = 1000;
let version = 0;
const listeners = new Set<() => void>();

const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};

const log = (id: string, where: NoticeWhere) => appLog("notify.place", `id=${id.replace(/\s+/g, "_")} where=${where}`);

/**
 * Decides where notice `id` is shown, once: the first decision stands until the window comes back into view.
 * `popupAllowed` is whether a popup can be raised at all (banners on, OS permission). Returns `gone` for a
 * notice already answered.
 */
export function placeNotice(id: string, { popupAllowed }: { popupAllowed: boolean }): NoticeWhere | "gone" {
  if (retired.has(id)) return "gone";
  const known = places.get(id);
  if (known) return known;
  const where: NoticeWhere = !windowInView() && popupAllowed ? "popup" : "window";
  places.set(id, where);
  log(id, where);
  changed();
  return where;
}

/** The in-window card of `id` waits while its notice is the popup. */
export function shownInWindow(id: string | undefined): boolean {
  return !id || places.get(id) !== "popup";
}

/** The notice was answered or dismissed, in the window or from its popup: it is gone from both. */
export function retireNotice(id: string): void {
  const had = places.delete(id);
  if (retired.size >= RETIRED_KEPT) retired.clear();
  retired.add(id);
  if (had) changed();
}

/** The window came back into view: every notice that was the popup is now in the window, once. */
function windowChanged(): void {
  if (windowInView()) {
    for (const [id, where] of places) {
      if (where !== "popup") continue;
      places.set(id, "window");
      log(id, "window");
    }
  }
  // Whoever shows the window's notices (the stack, the native overlay) looks again.
  changed();
}

export function subscribeNoticePlaces(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const noticePlacesVersion = (): number => version;

/** For tests only: forget every placement and answer. */
export function resetNoticePlacesForTests(): void {
  places.clear();
  retired.clear();
  focused = true;
  onBar = false;
  changed();
}
