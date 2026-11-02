import { ask } from "@tauri-apps/plugin-dialog";
import type { FilePaneTab } from "../../workspace/model/layout";
import { getPtyStatus, writePty } from "../../../platform/tauri/pty";
import { terminalTabLabel } from "./terminalTab";

type RunningTerminal = {
  file: FilePaneTab;
  process: string;
};

async function runningTerminals(files: FilePaneTab[]): Promise<RunningTerminal[]> {
  const running: RunningTerminal[] = [];
  for (const file of files) {
    if (!file.terminal) continue;
    try {
      const { foreground } = await getPtyStatus(file.id);
      const process = foreground?.trim();
      if (process) running.push({ file, process });
    } catch {
      // PTY already gone — nothing to confirm.
    }
  }
  return running;
}

/**
 * What closing the terminal panel's last terminal does. Its shell is kept
 * and the panel hides ("hide"), so the toggle brings the same terminal back;
 * a program still running in it is stopped first if the owner agrees
 * ("stop"), or nothing happens ("cancel"). A terminal whose shell is already
 * gone has nothing to keep and closes as any other ("close"). Called by
 * `useTerminalDock` onCloseProjectTerminal; reads `getPtyStatus` and asks
 * through the dialog plugin.
 */
export async function lastTerminalCloseAction(
  file: FilePaneTab,
): Promise<"hide" | "stop" | "close" | "cancel"> {
  let process: string | undefined;
  try {
    process = (await getPtyStatus(file.id)).foreground?.trim() || undefined;
  } catch {
    return "close";
  }
  if (!process) return "hide";
  const stop = await ask(
    `"${process}" is still running in ${terminalTabLabel(file)}. Stop it and hide the terminal panel?`,
    { title: "Watchman", kind: "warning", okLabel: "Stop", cancelLabel: "Cancel" },
  );
  return stop ? "stop" : "cancel";
}

/** Ctrl+C: the terminal's own interrupt, which every shell and OS (a ConPTY on Windows too) passes to the program in front. */
const INTERRUPT = "\u0003";

/**
 * Stop the program running in a terminal and leave its shell at the prompt,
 * by sending the interrupt a person would type. Called by `useTerminalDock`
 * when the owner agrees to stop it (`lastTerminalCloseAction` "stop"); calls
 * `writePty`.
 */
export function stopForegroundProgram(file: FilePaneTab): Promise<void> {
  return writePty(file.id, INTERRUPT);
}

/** Confirm closing one terminal when its foreground process is not the shell. */
export async function confirmCloseTerminal(file: FilePaneTab): Promise<boolean> {
  const running = await runningTerminals([file]);
  if (running.length === 0) return true;
  const { process } = running[0];
  const label = terminalTabLabel(file);
  return ask(
    `"${process}" is still running in ${label}. Close this terminal anyway?`,
    { title: "Watchman", kind: "warning" },
  );
}

/** Confirm closing terminals that still have a foreground process. */
export async function confirmCloseTerminals(files: FilePaneTab[]): Promise<boolean> {
  const running = await runningTerminals(files);
  if (running.length === 0) return true;
  if (running.length === 1) {
    const { file, process } = running[0];
    return ask(
      `"${process}" is still running in ${terminalTabLabel(file)}. Close this terminal anyway?`,
      { title: "Watchman", kind: "warning" },
    );
  }
  const lines = running
    .map(({ file, process }) => `• ${terminalTabLabel(file)} (${process})`)
    .join("\n");
  return ask(
    `These terminals are still running:\n${lines}\n\nClose them anyway?`,
    { title: "Watchman", kind: "warning" },
  );
}
