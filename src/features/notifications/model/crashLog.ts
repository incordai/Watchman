// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import { reasonText, reportError } from "./errorNotices";

/** One of Watchman's own panics, as `crash_log.rs` kept it. */
export interface CrashRecord {
  atMs: number;
  version: string;
  thread: string;
  message: string;
  location: string | null;
}

const takeUnseen = () => invoke<CrashRecord[]>("crash_log_unseen");

/**
 * Says, once, each crash since a window last asked. The backend marks them
 * shown as it hands them over, so a second window says nothing more.
 */
export async function reportPastCrashes(take: () => Promise<CrashRecord[]> = takeUnseen): Promise<void> {
  let crashes: CrashRecord[];
  try {
    crashes = await take();
  } catch (reason) {
    reportError("crash-log", "Couldn't read Watchman's crash log", {
      say: "Watchman could not check whether it crashed last time. Nothing else is affected.",
      details: reasonText(reason),
    });
    return;
  }
  for (const crash of crashes) {
    const where = crash.location ? ` at ${crash.location}` : "";
    const when = new Date(crash.atMs).toLocaleString();
    reportError(
      `crash-log:${crash.atMs}:${crash.thread}`,
      "Watchman hit an internal error",
      {
        say: "Watchman stopped unexpectedly last time and has started again. If it keeps happening, send the report from Show details.",
        details:
          `${crash.message}${where} (${when}, version ${crash.version}, thread ${crash.thread}). ` +
          "The full report, with a backtrace, is in crash-log.json in Watchman's app data.",
      },
    );
  }
}
