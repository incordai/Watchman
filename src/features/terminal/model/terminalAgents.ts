import { invoke } from "@tauri-apps/api/core";

/** An agent CLI Watchman can start in a terminal tab (src-tauri/src/terminal_agents.rs). */
export type TerminalAgentInfo = {
  id: string;
  label: string;
  /** What runs, as the user would type it. */
  command: string;
  installed: boolean;
};

export const listTerminalAgents = () => invoke<TerminalAgentInfo[]>("terminal_agents_list");

/** Installed agents first, each group in name order. */
export function sortTerminalAgents(agents: readonly TerminalAgentInfo[]): TerminalAgentInfo[] {
  return [...agents].sort(
    (a, b) => Number(b.installed) - Number(a.installed) || a.label.localeCompare(b.label),
  );
}
