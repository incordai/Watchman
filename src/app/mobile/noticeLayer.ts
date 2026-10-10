import { useSyncExternalStore } from "react";
import { isPhoneMode } from "./phoneLayout";

/**
 * Where the app's floating notices render: over the page on the desktop,
 * inside the footer's notifications tray on a phone, so nothing covers the
 * page there (`PhoneFooter.tsx` mounts the tray and registers it here).
 *
 * Used by every notice that would float: `ErrorToasts.tsx`,
 * `IncordCardToasts.tsx` (notifications), `ApprovalToasts.tsx`,
 * `ReminderNotices.tsx` (sessions), `HarnessUpdateNotice.tsx` (providers)
 * and `app/web/WebUnsupportedNotice.tsx`. Each one marks its items with
 * `data-notice`, which is what the tray counts for its badge.
 */
let tray: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** Called by the tray as it mounts (with its element) and unmounts (null). */
export function setNoticeTray(element: HTMLElement | null) {
  tray = element;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const currentTray = () => tray;

/**
 * The element a notice portals into: `document.body` on the desktop, the
 * tray on a phone. Null on a phone until the tray has mounted; a notice
 * renders nothing then, and appears in the tray once it is there.
 */
export function useNoticeLayer(): HTMLElement | null {
  const phoneTray = useSyncExternalStore(subscribe, currentTray, currentTray);
  return isPhoneMode() ? phoneTray : document.body;
}
