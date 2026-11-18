// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ask } from "@tauri-apps/plugin-dialog";
import type { FilePaneTab } from "../../workspace/model/layout";
import { getPtyBusy, getPtyStatus } from "../../../platform/tauri/pty";
import { terminalTabLabel } from "./terminalTab";

type RunningTerminal = {
  file: FilePaneTab;
  /** The program's name, or null where the OS only says one runs (Windows). */
  process: string | null;
};

/**
 * The terminals with a program running. `getPtyStatus` names it where it can;
 * on Windows it names only an agent, so a `npm run dev` there is known only from
 * `getPtyBusy` (`pty.rs` pty_shell_state: the shell has a child process). Asking
 * the second covers both, and an idle shell answers no to both.
 */
async function runningTerminals(files: FilePaneTab[]): Promise<RunningTerminal[]> {
  const running: RunningTerminal[] = [];
  for (const file of files) {
    if (!file.terminal) continue;
    try {
      const { foreground } = await getPtyStatus(file.id);
      const process = foreground?.trim();
      if (process) running.push({ file, process });
      else if (await getPtyBusy(file.id)) running.push({ file, process: null });
    } catch {
      // PTY already gone — nothing to confirm.
    }
  }
  return running;
}

function oneRunning({ file, process }: RunningTerminal): Promise<boolean> {
  const who = process ? `"${process}"` : "A program";
  return ask(
    `${who} is still running in ${terminalTabLabel(file)}. Close this terminal anyway?`,
    { title: "Watchman", kind: "warning" },
  );
}

/**
 * Confirm closing one terminal when a program is running in it; an idle shell
 * closes at once. Called by `useTerminalDock.ts` onCloseProjectTerminal (the
 * panel's X) and `useTabClosing.ts` (the workspace's terminal tabs).
 */
export async function confirmCloseTerminal(file: FilePaneTab): Promise<boolean> {
  const running = await runningTerminals([file]);
  if (running.length === 0) return true;
  return oneRunning(running[0]);
}

/** Confirm closing terminals that still have a program running. */
export async function confirmCloseTerminals(files: FilePaneTab[]): Promise<boolean> {
  const running = await runningTerminals(files);
  if (running.length === 0) return true;
  if (running.length === 1) return oneRunning(running[0]);
  const lines = running
    .map(({ file, process }) => `• ${terminalTabLabel(file)} (${process ?? "a program"})`)
    .join("\n");
  return ask(
    `These terminals are still running:\n${lines}\n\nClose them anyway?`,
    { title: "Watchman", kind: "warning" },
  );
}
