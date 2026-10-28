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

  if (IS_MAC) await askMicrophone();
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
      `${failed.map((s) => `${s.label || s.step}: ${s.detail}`).join(" · ")}. Settings › Account lists every step.`,
    );
  };
  void onEngineHostStatus(show).catch(() => undefined);
  fetchEngineHostStatus().then(
    (status) => status && show(status),
    () => undefined,
  );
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
