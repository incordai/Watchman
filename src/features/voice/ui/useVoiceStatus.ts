// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { unlessServing } from "../../../platform/tauri/serving";
import { reasonText } from "../../notifications/model/errorNotices";
import { isUnderWay, isWaiting } from "../model/modelDownloads";
import { fetchVoiceStatus, NO_VOICE, type VoiceStatus } from "../model/voiceEngine";

/*
 * Whether the engine can take dictation, kept once for every chat box (a
 * session's, the Chat page's, a side sheet's: each has a VoiceButton.tsx).
 *
 * An engine that couldn't be asked is asked again, sooner first and then
 * every RETRY_MAX_MS, for as long as a chat box is open: the engine restarts
 * on an update or a swap, and a box that opened in that gap would otherwise
 * say "Couldn't reach the Incord engine" until it was closed. A press of a
 * voice button asks again at once (`recheckVoiceStatus`). The Voice page
 * (`VoicePage.tsx`) asks again after a model changes (`announceVoiceStatus`).
 */

/** The first re-ask after the engine couldn't be reached; each after doubles, up to the cap. */
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 30_000;

let known: VoiceStatus | null = null;
const watchers = new Set<(status: VoiceStatus) => void>();
let asking: Promise<VoiceStatus> | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let retryMs = RETRY_FIRST_MS;

function cancelRetry() {
  if (retry !== null) clearTimeout(retry);
  retry = null;
}

function scheduleRetry(fixedMs?: number) {
  cancelRetry();
  if (watchers.size === 0) return;
  retry = setTimeout(() => {
    retry = null;
    void recheckVoiceStatus();
  }, fixedMs ?? retryMs);
  if (fixedMs === undefined) retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
}

/**
 * While the engine is still downloading the speech model, ask again so the
 * microphone turns on the moment it lands, with no restart: soon while it is
 * coming, rarely while the engine is waiting to try again.
 */
const DOWNLOAD_CHECK_MS = 5_000;
const DOWNLOAD_WAIT_CHECK_MS = 60_000;

export function nextDownloadCheck(status: VoiceStatus): number | null {
  if (!status.available || status.installed || !status.download) return null;
  if (isUnderWay(status.download)) return DOWNLOAD_CHECK_MS;
  if (isWaiting(status.download)) return DOWNLOAD_WAIT_CHECK_MS;
  return null;
}

/** Asks the engine now (one question at a time, shared), and tells every chat box. */
export function recheckVoiceStatus(): Promise<VoiceStatus> {
  if (asking) return asking;
  cancelRetry();
  asking = fetchVoiceStatus()
    // Keep the reason: "no voice" and "couldn't ask" need different fixes.
    .catch((reason: unknown): VoiceStatus => ({ ...NO_VOICE, unreachable: reasonText(reason) || "no answer" }))
    .then((next) => {
      asking = null;
      known = next;
      for (const watcher of watchers) watcher(next);
      if (next.unreachable) scheduleRetry();
      else {
        retryMs = RETRY_FIRST_MS;
        const soon = nextDownloadCheck(next);
        if (soon !== null) scheduleRetry(soon);
      }
      return next;
    });
  return asking;
}

/** Tells every chat box to re-read voice status, after a download or a removal. */
export const announceVoiceStatus = () => void recheckVoiceStatus();

/** Voice is there to use: the engine has the routes and a model. */
export const voiceReady = (status: VoiceStatus | null): boolean =>
  status?.available === true && status.installed;

/**
 * Whether the engine can take dictation; null while it is being asked. A
 * server's hidden window never asks (`serving.ts`): nobody dictates there.
 */
export function useVoiceStatus(): VoiceStatus | null {
  const [status, setStatus] = useState<VoiceStatus | null>(known);
  useEffect(
    () =>
      unlessServing(() => {
        watchers.add(setStatus);
        if (known) setStatus(known);
        // A box opening asks afresh; the answer reaches every box.
        void recheckVoiceStatus();
        return () => {
          watchers.delete(setStatus);
          if (watchers.size === 0) cancelRetry();
        };
      }),
    [],
  );
  return status;
}

/** For tests: forget what was asked. */
export function resetVoiceStatusForTests() {
  cancelRetry();
  known = null;
  asking = null;
  retryMs = RETRY_FIRST_MS;
  watchers.clear();
}
