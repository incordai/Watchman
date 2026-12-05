// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";
import { readFlag, writeFlag } from "./storageFlags";

const SHOW_REMAINING_USAGE_KEY = "watchman.showRemainingUsage";
// Fresh key so existing installs that previously saved "0" when masking defaulted off
// start with privacy masking ON by default across the entire app.
export const MASK_EMAILS_KEY = "watchman.maskPrivate";

export const SHOW_REMAINING_USAGE_DEFAULT = false;
export const MASK_EMAILS_DEFAULT = true;

/** Fired on `window` whenever the usage meter direction flips (detail: boolean). */
export const SHOW_REMAINING_USAGE_CHANGE_EVENT =
  "watchman:showremainingusagechange";
/** Fired on `window` whenever email masking flips (detail: boolean). */
export const MASK_EMAILS_CHANGE_EVENT = "watchman:maskemailschange";

function flagStore(key: string, fallback: boolean, event: string) {
  // Holds a saved value only while storage failed to keep it, so the switch
  // still flips for this window when localStorage is unavailable.
  let unsaved: boolean | null = null;
  const load = () => unsaved ?? readFlag(key) ?? fallback;
  const save = (value: boolean) => {
    writeFlag(key, value);
    unsaved = readFlag(key) === value ? null : value;
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent<boolean>(event, { detail: value }));
  };
  const subscribe = (onStoreChange: () => void) => {
    if (typeof window === "undefined") return () => {};
    // Other windows write the same localStorage; `storage` reports their saves.
    const onStorage = (storage: StorageEvent) => {
      if (storage.key !== key && storage.key !== null) return;
      unsaved = null;
      onStoreChange();
    };
    window.addEventListener(event, onStoreChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(event, onStoreChange);
      window.removeEventListener("storage", onStorage);
    };
  };
  const useFlag = () => useSyncExternalStore(subscribe, load, () => fallback);
  return { load, save, subscribe, useFlag };
}

const showRemainingUsage = flagStore(
  SHOW_REMAINING_USAGE_KEY,
  SHOW_REMAINING_USAGE_DEFAULT,
  SHOW_REMAINING_USAGE_CHANGE_EVENT,
);
const maskEmails = flagStore(
  MASK_EMAILS_KEY,
  MASK_EMAILS_DEFAULT,
  MASK_EMAILS_CHANGE_EVENT,
);

/** Usage meters fill with what is left instead of what is used. */
export const loadShowRemainingUsage = showRemainingUsage.load;
export const saveShowRemainingUsage = showRemainingUsage.save;
export const subscribeShowRemainingUsage = showRemainingUsage.subscribe;
export const useShowRemainingUsage = showRemainingUsage.useFlag;

/** Streaming replies are let out a word at a time (off: shown as received). */
export const PACED_REVEAL_KEY = "watchman.pacedReveal";
export const PACED_REVEAL_CHANGE_EVENT = "watchman:pacedrevealchange";
const pacedReveal = flagStore(PACED_REVEAL_KEY, true, PACED_REVEAL_CHANGE_EVENT);
/** Read by features/sessions/ui/AgentMarkdown.tsx; toggled in Settings, Chat. */
export const loadPacedReveal = pacedReveal.load;
export const savePacedReveal = pacedReveal.save;
export const usePacedReveal = pacedReveal.useFlag;

/**
 * Attachments are read on this computer before a turn is sent (the owner,
 * 2026-11-03: documents, images, video and audio decoded locally so the AI is
 * cheap): the agent is handed their text, not the file. Read by
 * `sessions/model/attachments.ts` prepareAttachments; toggled in Settings,
 * Chat. Off: files go to the agent as they are.
 */
export const READ_ATTACHMENTS_LOCALLY_KEY = "watchman.readAttachmentsLocally";
export const READ_ATTACHMENTS_LOCALLY_CHANGE_EVENT = "watchman:readattachmentslocallychange";
const readAttachmentsLocally = flagStore(READ_ATTACHMENTS_LOCALLY_KEY, true, READ_ATTACHMENTS_LOCALLY_CHANGE_EVENT);
export const loadReadAttachmentsLocally = readAttachmentsLocally.load;
export const saveReadAttachmentsLocally = readAttachmentsLocally.save;
export const useReadAttachmentsLocally = readAttachmentsLocally.useFlag;

/**
 * Web links clicked in a chat or a session open in Watchman Browser (on) or
 * the system browser (off). Read by `features/browser/model/openLink.ts`
 * `openLink`; toggled in Settings, Chat ("Open links in", `SettingsView.tsx`
 * ChatPage). The phone has no Watchman Browser, so it never reads this.
 */
export const OPEN_LINKS_IN_WATCHMAN_KEY = "watchman.openLinksInWatchmanBrowser";
export const OPEN_LINKS_IN_WATCHMAN_CHANGE_EVENT = "watchman:openlinksinwatchmanchange";
const openLinksInWatchman = flagStore(
  OPEN_LINKS_IN_WATCHMAN_KEY,
  true,
  OPEN_LINKS_IN_WATCHMAN_CHANGE_EVENT,
);
export const loadOpenLinksInWatchman = openLinksInWatchman.load;
export const saveOpenLinksInWatchman = openLinksInWatchman.save;
export const useOpenLinksInWatchman = openLinksInWatchman.useFlag;

/** Account emails stay blurred until clicked. */
export const loadMaskEmails = maskEmails.load;
export const saveMaskEmails = maskEmails.save;
export const subscribeMaskEmails = maskEmails.subscribe;
export const useMaskEmails = maskEmails.useFlag;
