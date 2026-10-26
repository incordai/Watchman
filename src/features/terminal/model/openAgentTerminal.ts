import type { TerminalAgentChoice } from "../../workspace/model/layout";

/**
 * Ask the workspace to open a terminal tab running an agent's own CLI
 * (`terminal_agents.rs` CATALOG), from a page that has no workspace of its own:
 * Settings › Accounts opens Antigravity this way so the owner signs in with its
 * `/login`, which it offers nowhere else. App.tsx listens and opens it as the
 * New agent terminal dialog does.
 */
export const OPEN_AGENT_TERMINAL_EVENT = "watchman-open-agent-terminal";

export function requestAgentTerminal(agent: TerminalAgentChoice): void {
  window.dispatchEvent(new CustomEvent<TerminalAgentChoice>(OPEN_AGENT_TERMINAL_EVENT, { detail: agent }));
}
