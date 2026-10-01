import { isBlankSession } from "../../projects/model/projectReturn";
import {
  sessionDisplayTitle,
  sessionNeedsInput,
  sessionWorkCwd,
  type HarnessId,
  type Session,
} from "../../sessions/model/session";
import { isEqualOrInside, pathKey } from "../../../shared/lib/paths";

/** What an agent in a worktree is doing: waiting on the user, working, or done with its turn. */
export type WorktreeAgentState = "waiting" | "running" | "idle";

export type WorktreeAgent = {
  sessionId: string;
  /** The working copy the agent edits. */
  workCwd: string;
  title: string;
  harness: HarnessId;
  state: WorktreeAgentState;
};

/** What the Changes panel needs to show the agents in each worktree and jump to one. */
export type WorktreeActivity = {
  agents: readonly WorktreeAgent[];
  activeSessionId?: string;
  onSelectAgent?: (sessionId: string) => void;
};

const STATE_ORDER: Record<WorktreeAgentState, number> = { waiting: 0, running: 1, idle: 2 };

/**
 * Every conversation that has started, with the working copy it edits. A
 * draft nobody has sent yet is not an agent; a session whose worktree was
 * deleted edits nothing.
 */
export function worktreeAgentsFromSessions(sessions: readonly Session[]): WorktreeAgent[] {
  return sessions
    .filter((s) => !s.worktreeRemoved && !s.inboxAsk && !isBlankSession(s))
    .map((s) => ({
      sessionId: s.id,
      workCwd: sessionWorkCwd(s),
      title: sessionDisplayTitle(s.title, s.harness),
      harness: s.harness,
      state: sessionNeedsInput(s) ? "waiting" : s.busy ? "running" : "idle",
    }));
}

/**
 * The agents in each worktree, keyed by `pathKey` of the worktree. An agent
 * belongs to the deepest worktree holding its working copy, so a worktree
 * kept inside the main checkout does not also count under the main one.
 * Within a worktree, agents waiting on the user come first, then working ones.
 */
export function agentsByWorktree(
  trees: readonly { path: string }[],
  agents: readonly WorktreeAgent[],
): Map<string, WorktreeAgent[]> {
  const out = new Map<string, WorktreeAgent[]>();
  for (const agent of agents) {
    let home: string | undefined;
    for (const tree of trees) {
      if (!isEqualOrInside(agent.workCwd, tree.path)) continue;
      const key = pathKey(tree.path);
      if (!home || key.length > home.length) home = key;
    }
    if (!home) continue;
    out.set(home, [...(out.get(home) ?? []), agent]);
  }
  for (const list of out.values()) list.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
  return out;
}
