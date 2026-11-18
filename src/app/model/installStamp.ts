// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { appLog } from "../../shared/appLog";

/**
 * The window keeps state about THIS install's projects and sessions (the recents,
 * the project rail, tab groups, per-project themes) in the webview's storage,
 * outside the app data folder. Removing the app data and reinstalling therefore
 * left it behind: recents pointing at projects the new install never saw, and a
 * wrong window title. The app data folder holds a stamp
 * (`src-tauri/src/install_stamp.rs`); the window keeps a copy of it, and when the
 * two are both stamps and differ, the state listed in [`STALE_KEYS`] goes. Nothing
 * else does: settings, the voice phrases a person taught, chats and every other key
 * stay. No uninstaller has to run, which macOS does not have.
 */
export const INSTALL_STAMP_KEY = "watchman.installStamp";

/**
 * The keys that name this install's projects, sessions and folders, and go stale
 * with its app data (each is a key the app writes; `installStamp.test.ts` finds
 * every one in the source). A project's colours and tab-group labels are here
 * because they are keyed by project paths and point at images kept in app data.
 */
export const STALE_KEYS: readonly string[] = [
  "watchman.recentProjects",
  "watchman.archivedProjects",
  "watchman.projectRailOrder",
  "watchman.projectRailPinned",
  "watchman.projectLocations",
  "watchman.projectGroups",
  "watchman.projectGroupAssignments",
  "watchman.sessionFolders",
  "watchman.engineProjects.v1",
  "watchman.quickComposerProject",
  "watchman.notificationProjects.v2",
  "watchman.projectNotifications.v1",
  "watchman.projectProviderSettings.v1",
  "watchman.projectSidebarTabs.v1",
  "watchman.orchestrationHostId",
  "watchman.linkedSessionSeen",
  "watchman.inboxSeen",
  "watchman.inboxSeenAt",
  "watchman.ciRepairs.v1",
  "watchman.automation-inbox-retries.v1",
  "watchman:project-themes",
  "watchman:project-chat-backgrounds",
  "watchman:tab-group:colors",
  "watchman:tab-group:custom-colors",
  "watchman:tab-group:labels",
  "watchman:tab-group:logos",
  "watchman:tab-group:mascots",
  "watchman:tab-groups:collapsed",
];

/** Keys made one per item, as `ciRepairTracking.ts` keeps each repair. */
export const STALE_PREFIXES: readonly string[] = ["watchman.ciRepairs.v1."];

const STAMP = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A stamp is a UUID, as `install_stamp.rs` writes it; anything else is not one. */
export function isStamp(value: unknown): value is string {
  return typeof value === "string" && STAMP.test(value);
}

export type StampStore = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key"> & { readonly length: number };

export type StampResult =
  | { outcome: "unreadable" }
  | { outcome: "same" }
  | { outcome: "first" }
  | { outcome: "adopted" }
  | { outcome: "cleared"; keys: number };

function isStale(key: string): boolean {
  return STALE_KEYS.includes(key) || STALE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Compares the folder's `stamp` with the copy in `store`. It clears only for a
 * proven mismatch: both are stamps and they differ.
 * - `stamp` is not a stamp (the folder's could not be read): nothing is read or
 *   written, so nothing can be cleared by a failure.
 * - No copy yet (a first start, or a store from before stamps): the stamp is
 *   adopted and nothing is cleared, so an update never loses state.
 * - A copy that is not a stamp: replaced, nothing cleared.
 * The new copy is written after the clearing and read back, so one mismatch is
 * cleared once.
 */
export function reconcileStamp(stamp: unknown, store: StampStore): StampResult {
  if (!isStamp(stamp)) return { outcome: "unreadable" };
  const known = store.getItem(INSTALL_STAMP_KEY);
  if (known === stamp) return { outcome: "same" };
  if (known === null) {
    store.setItem(INSTALL_STAMP_KEY, stamp);
    return { outcome: "first" };
  }
  if (!isStamp(known)) {
    store.setItem(INSTALL_STAMP_KEY, stamp);
    return { outcome: "adopted" };
  }
  const stale: string[] = [];
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index);
    if (key !== null && isStale(key)) stale.push(key);
  }
  for (const key of stale) store.removeItem(key);
  store.setItem(INSTALL_STAMP_KEY, stamp);
  if (store.getItem(INSTALL_STAMP_KEY) !== stamp) throw new Error("the stamp was not kept");
  return { outcome: "cleared", keys: stale.length };
}

type Settle = {
  ask: () => Promise<unknown>;
  store: StampStore;
  reload: () => void;
  log: (event: string, detail?: string) => void;
};

/**
 * Run once, first, in the main window: true when stale state was dropped and the
 * page is reloading, so every part of the app starts from the clean store. Any
 * failure (no stamp, no storage) leaves the state as it is. One line in the app
 * log whenever it clears, with the reason and the number of keys, never their values.
 */
export async function settleInstallStamp(deps: Partial<Settle> = {}): Promise<boolean> {
  const log = deps.log ?? appLog;
  try {
    const stamp = await (deps.ask ?? (() => invoke<string>("install_stamp")))();
    const result = reconcileStamp(stamp, deps.store ?? window.localStorage);
    if (result.outcome === "unreadable") {
      log("install.stamp_unreadable", "no stamp could be read from app data; saved state left as it is");
      return false;
    }
    if (result.outcome !== "cleared") return false;
    log("install.stale_state_cleared", `reason=stamp-mismatch keys=${result.keys}`);
    if (result.keys === 0) return false;
    (deps.reload ?? (() => window.location.reload()))();
    return true;
  } catch (reason) {
    log("install.stamp_failed", `saved state left as it is: ${String(reason)}`);
    return false;
  }
}
