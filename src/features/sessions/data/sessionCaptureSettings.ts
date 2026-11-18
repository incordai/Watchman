// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/*
 * THE TWO SETTINGS OF THE SESSION LOG'S SENDER (`src-tauri/src/session_capture.rs`). They live
 * in the desktop's database and are read by the sender there, so they hold with no window open;
 * this window only shows and changes them.
 */

export type SessionCaptureSettings = {
  /** Whether the full session log is sent to the memory engine. On by default. */
  send: boolean;
  /**
   * How many days a chat may sit idle before Watchman deletes its own log rows, once the engine
   * holds them embedded and complete. Seven by default, as the engine's.
   */
  keepDays: number;
};

export const DEFAULT_SESSION_CAPTURE: SessionCaptureSettings = { send: true, keepDays: 7 };

/** The keep periods offered, in days. */
export const KEEP_DAY_CHOICES: readonly number[] = [1, 3, 7, 14, 30, 90];

/** An answer that is not the two settings (no desktop, or a stub) is not trusted. */
function valid(value: unknown): value is SessionCaptureSettings {
  const settings = value as Partial<SessionCaptureSettings> | null | undefined;
  return typeof settings?.send === "boolean" && typeof settings.keepDays === "number";
}

/** The saved settings; the defaults on a device without the desktop's database. Never throws. */
export async function loadSessionCaptureSettings(): Promise<SessionCaptureSettings> {
  try {
    const loaded = await invoke<unknown>("session_capture_settings_get");
    return valid(loaded) ? loaded : DEFAULT_SESSION_CAPTURE;
  } catch {
    return DEFAULT_SESSION_CAPTURE;
  }
}

/** Saves the settings and returns what the desktop kept (the keep period is bounded there). */
export async function saveSessionCaptureSettings(settings: SessionCaptureSettings): Promise<SessionCaptureSettings> {
  try {
    const saved = await invoke<unknown>("session_capture_settings_set", { settings });
    return valid(saved) ? saved : settings;
  } catch {
    return settings;
  }
}
