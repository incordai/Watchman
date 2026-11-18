// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/**
 * One line in Watchman's own log (`watchman.log` in app data, written by
 * `src-tauri/src/app_log.rs`): what the app did, so a problem is read
 * afterwards rather than guessed (the owner, 2026-10-25). A log that cannot be
 * written is dropped: logging never breaks the app.
 */
export function appLog(event: string, detail = ""): void {
  try {
    void Promise.resolve(invoke("app_log", { event, detail })).catch(() => undefined);
  } catch {
    // No app to write to (a test, or a page outside Watchman).
  }
}
