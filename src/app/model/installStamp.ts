import { invoke } from "@tauri-apps/api/core";

/**
 * The window's saved state (recent projects, tabs, settings) lives in the
 * webview's storage, outside the app data folder, so removing the app data and
 * reinstalling left the old state behind: recents pointing at projects the new
 * install never saw, and a wrong window title. The app data folder holds a stamp
 * (`src-tauri/src/install_stamp.rs`); the window keeps a copy of it, and when the
 * two differ the stored state belongs to an install whose data is gone and is
 * dropped. No uninstaller has to run, which macOS does not have.
 */
export const INSTALL_STAMP_KEY = "watchman.installStamp";

export type StampOutcome = "first" | "same" | "cleared";

type StampStore = Pick<Storage, "getItem" | "setItem" | "clear">;

/**
 * Compares the folder's `stamp` with the copy in `store` and keeps the copy up to
 * date. A store with no copy is one from before stamps (or a first start): it
 * is adopted, never cleared, so an update does not lose anyone's state.
 */
export function reconcileStamp(stamp: string, store: StampStore): StampOutcome {
  const known = store.getItem(INSTALL_STAMP_KEY);
  if (known === stamp) return "same";
  if (known === null) {
    store.setItem(INSTALL_STAMP_KEY, stamp);
    return "first";
  }
  store.clear();
  store.setItem(INSTALL_STAMP_KEY, stamp);
  return "cleared";
}

/**
 * Run once, first, in the main window: true when old state was dropped and the
 * page is reloading so every part of the app starts from the clean store. Any
 * failure (no stamp, no storage) leaves the state as it is.
 */
export async function settleInstallStamp(): Promise<boolean> {
  try {
    const stamp = await invoke<string>("install_stamp");
    if (!stamp) return false;
    const outcome = reconcileStamp(stamp, window.localStorage);
    if (outcome !== "cleared") return false;
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}
