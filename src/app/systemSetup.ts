import { invoke } from "@tauri-apps/api/core";
import {
  requestNotificationPermission,
  saveNotificationsEnabled,
} from "../features/notifications/model/notifications";
import { IS_MAC } from "../platform/tauri/platform";

/*
 * What an installed Watchman asks of the system, once, the first time it
 * opens (main.tsx `bootDesktop`, the main window only):
 * - start with the computer (src-tauri/src/autostart.rs), so agents, reminders
 *   and the phone link are there after a restart;
 * - notifications on, and the system's permission for them (macOS asks;
 *   Windows only lets the owner block them);
 * - on macOS, the microphone, so the first dictation is not stopped by the
 *   system's prompt. Windows asks a desktop app nothing for it.
 * Each is a default the owner changes in Settings › General; a choice already
 * made (notifications switched off before) is left as it is.
 */

const DONE_KEY = "watchman.systemSetup";
const NOTIFICATIONS_KEY = "watchman.notifications";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export async function runSystemSetup(): Promise<void> {
  if (read(DONE_KEY)) return;
  try {
    localStorage.setItem(DONE_KEY, String(Date.now()));
  } catch {
    // Storage unavailable: nothing is remembered, so nothing is asked either.
    return;
  }

  try {
    if (!(await invoke<boolean>("autostart_enabled"))) await invoke("autostart_set", { on: true });
  } catch (error) {
    // A developer's build refuses; Settings › General shows the switch either way.
    console.warn("Watchman could not start with the computer:", error);
  }

  if (read(NOTIFICATIONS_KEY) == null) {
    saveNotificationsEnabled(true);
    await requestNotificationPermission();
  }

  if (IS_MAC) await askMicrophone();
}

/**
 * Claude Code on the Incord mod by default, once (memory/model/claudeMod.ts
 * `defaultClaudeToMod`). Its own once, apart from the setup above, so a
 * Watchman installed before it still gets it. A failed switch stays on hooks
 * and is said in an error card with the engine's reason. It waits for
 * Watchman's check of its engine to settle (account/model/engineHost.ts
 * `onceEngineSettled`): the first launch after an install replaces the
 * running engine as the window opens, and a read made then fails.
 */
export async function runClaudeDeliveryDefault(): Promise<void> {
  const [{ defaultClaudeToMod }, { reasonText, reportError }, { onceEngineSettled }] = await Promise.all([
    import("../features/memory/model/claudeMod"),
    import("../features/notifications/model/errorNotices"),
    import("../features/account/model/engineHost"),
  ]);
  await new Promise<void>((settled) => onceEngineSettled(settled));
  try {
    const outcome = await defaultClaudeToMod();
    if (outcome.kind === "failed") {
      reportError(
        "providers:claude-delivery-default",
        "Claude Code stays on its settings hooks",
        `Watchman tried to switch it to the Incord mod and ${outcome.reason}. Switch in Settings › Providers.`,
      );
    }
  } catch (reason) {
    // The engine is not reachable yet: nothing was decided, and the next launch asks again.
    console.warn("Watchman could not read the Claude Code connection:", reasonText(reason));
  }
}

/** Asks for the microphone once, if the system has not been asked, and lets go of it at once. */
async function askMicrophone(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) return;
  try {
    const status = await navigator.permissions?.query({ name: "microphone" as PermissionName });
    if (status && status.state !== "prompt") return;
  } catch {
    // A webview that cannot say is asked.
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
  } catch {
    // Refused: dictation asks again when the microphone is pressed.
  }
}
