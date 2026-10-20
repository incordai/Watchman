import { invoke } from "@tauri-apps/api/core";
import { IS_WIN } from "../../../platform/tauri/platform";

/*
 * The floating bar Watchman minimizes to (src-tauri/src/minibar.rs). A
 * workspace window going to the bar: `hooks/useMinimizeToBar.ts`. The bar's
 * own page: `ui/MiniBar.tsx`. The setting: Settings › General.
 */

const ENABLED_KEY = "watchman.minimizeToBar";
const POSITION_KEY = "watchman.minibarPosition";
export const MINIMIZE_TO_BAR_CHANGE_EVENT = "watchman:minimize-to-bar-change";

/** The workspace window's status for the bar, and the bar asking for it on load. */
export const MINIBAR_STATUS_EVENT = "minibar:status";
export const MINIBAR_HELLO_EVENT = "minibar:hello";

export type MinibarStatus = {
  /** Sessions with a turn running. */
  working: number;
  /** A question or an approval is waiting on the owner. */
  attention: boolean;
};

/** On by default where it is built (Windows); elsewhere a minimized window behaves as the system does. */
export function loadMinimizeToBar(): boolean {
  if (!IS_WIN) return false;
  try {
    const raw = localStorage.getItem(ENABLED_KEY);
    return raw == null ? true : raw === "1";
  } catch {
    return true;
  }
}

export function saveMinimizeToBar(value: boolean) {
  try {
    localStorage.setItem(ENABLED_KEY, value ? "1" : "0");
  } catch {
    // Storage unavailable: the choice lasts for this run only.
  }
  window.dispatchEvent(new Event(MINIMIZE_TO_BAR_CHANGE_EVENT));
}

/** Where the owner last left the bar, in physical px; null until they move it. */
export function loadBarPosition(): { x: number; y: number } | null {
  try {
    const raw = JSON.parse(localStorage.getItem(POSITION_KEY) ?? "null") as { x?: unknown; y?: unknown } | null;
    return raw && Number.isFinite(raw.x) && Number.isFinite(raw.y) ? { x: Number(raw.x), y: Number(raw.y) } : null;
  } catch {
    return null;
  }
}

export function saveBarPosition(x: number, y: number) {
  try {
    localStorage.setItem(POSITION_KEY, JSON.stringify({ x: Math.round(x), y: Math.round(y) }));
  } catch {
    // Storage unavailable: the bar opens at its default place next time.
  }
}

/** Hides the calling workspace window and shows the bar where it was left. */
export function goToBar(): Promise<void> {
  const at = loadBarPosition();
  return invoke("minibar_show", { x: at?.x ?? null, y: at?.y ?? null });
}

/** Brings the workspace back and closes the bar. */
export function restoreFromBar(): Promise<void> {
  return invoke("minibar_restore");
}
