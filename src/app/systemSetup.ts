// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";
import {
  requestNotificationPermission,
  saveNotificationsEnabled,
} from "../features/notifications/model/notifications";

/*
 * What an installed Watchman asks of the system, once, the first time it
 * opens (main.tsx `bootDesktop`, the main window only):
 * - start with the computer (src-tauri/src/autostart.rs), so agents, reminders
 *   and the phone link are there after a restart;
 * - notifications on, and the system's permission for them (macOS asks;
 *   Windows only lets the owner block them);
 * The microphone and the other system permissions are not asked here: the
 * first-run sheet lists each with its own Allow button, so the system's prompt
 * comes after a line saying what it is for
 * (`features/permissions/ui/PermissionSetup.tsx`; macOS used to ask for the
 * microphone from here, with no word before it).
 * Each is a default the owner changes in Settings › General; a choice already
 * made (notifications switched off before) is left as it is.
 *
 * Starting with the computer is not part of the once: it is tried at every
 * launch until it has held (AUTOSTART_KEY). A refusal — a developer's build,
 * which shares this storage with the installed app — used to spend the one
 * attempt, so the installed Watchman never registered itself.
 */

const DONE_KEY = "watchman.systemSetup";
const NOTIFICATIONS_KEY = "watchman.notifications";
/** "on" or "off": registered by the setup, or the owner's own switch in Settings › General. */
const AUTOSTART_KEY = "watchman.autostart";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Records whether Watchman starts with the computer once it truly does (or the owner said no). */
export function saveAutostartChoice(on: boolean): void {
  try {
    localStorage.setItem(AUTOSTART_KEY, on ? "on" : "off");
  } catch {
    // Storage unavailable: the setup tries again next launch, which is harmless.
  }
}

async function startWithComputer(): Promise<void> {
  if (read(AUTOSTART_KEY)) return;
  try {
    if (!(await invoke<boolean>("autostart_enabled"))) await invoke("autostart_set", { on: true });
    saveAutostartChoice(true);
  } catch (error) {
    // A developer's build refuses; the next launch of the installed app tries again.
    console.warn("Watchman could not start with the computer:", error);
  }
}

export async function runSystemSetup(): Promise<void> {
  await startWithComputer();
  if (read(DONE_KEY)) return;
  try {
    localStorage.setItem(DONE_KEY, String(Date.now()));
  } catch {
    // Storage unavailable: nothing is remembered, so nothing is asked either.
    return;
  }

  if (read(NOTIFICATIONS_KEY) == null) {
    saveNotificationsEnabled(true);
    await requestNotificationPermission();
  }
}

const SETUP_ERROR_KEY = "engine:setup";

/**
 * Says when the engine's setup left an agent unconnected. Watchman runs that
 * setup on every launch, an install or update included
 * (src-tauri/src/memory_engine/host.rs `ensure`, memory-engine.json
 * `commands.setup`): every agent's hooks, and Claude Code's Incord mod as the
 * default. One error card names each failed step, and a later pass with none
 * clears it; the full list stays in Settings › Account. From the main window
 * only (main.tsx), so the card is raised once.
 */
export async function watchEngineSetup(): Promise<void> {
  const [{ fetchEngineHostStatus, onEngineHostStatus, setupFailures }, { clearError, reportError }] = await Promise.all([
    import("../features/account/model/engineHost"),
    import("../features/notifications/model/errorNotices"),
  ]);
  const show = (status: Parameters<typeof setupFailures>[0]) => {
    // Only a finished pass: the steps of one still running are partial.
    if (status.stage !== "ready") return;
    const failed = setupFailures(status);
    if (failed.length === 0) {
      clearError(SETUP_ERROR_KEY);
      return;
    }
    reportError(
      SETUP_ERROR_KEY,
      failed.length === 1 ? "An agent was not fully connected to Incord" : `${failed.length} agent setup steps failed`,
      {
        say: "Some of your coding agents are not set up to work with Incord yet. Open Settings, then Account, to see each step and fix it.",
        details: failed.map((s) => `${s.label || s.step}: ${s.detail}`).join("\n"),
      },
    );
  };
  void onEngineHostStatus(show).catch(() => undefined);
  fetchEngineHostStatus().then(
    (status) => status && show(status),
    () => undefined,
  );
}
