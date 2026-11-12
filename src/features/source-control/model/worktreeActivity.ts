import { isBlankSession } from "../../projects/model/projectReturn";
import { liveAgentFromSession } from "../../sessions/model/liveAgents";
import {
  sessionDisplayTitle,
  sessionNeedsInput,
  sessionWorkCwd,
  type Block,
  type HarnessId,
  type Session,
} from "../../sessions/model/session";
import {
  isSubagentBlock,
  subagentBrief,
  subagentModelName,
  subagentName,
  toolCallState,
} from "../../sessions/model/transcriptActivity";
import { isEqualOrInside, pathKey } from "../../../shared/lib/paths";
import type { MergeJudgeStatus } from "./mergeJudge";
import type { MergeReview } from "./worktrees";

/** What an agent in a worktree is doing: waiting on the user, working, or done with its turn. */
export type WorktreeAgentState = "waiting" | "running" | "idle";

export type WorktreeAgent = {
  sessionId: string;
  /** The working copy the agent edits. */
  workCwd: string;
  title: string;
  harness: HarnessId;
  state: WorktreeAgentState;
  /** What it is doing right now, e.g. "Editing game.js" (empty when idle). */
  activity?: string;
  /** When its current turn began (ms), for the elapsed time. */
  startedAt?: number;
  /** The project the conversation belongs to (its main checkout's folder). */
  projectCwd: string;
  /** The branch it works on, when known. */
  branch?: string;
  /** Files it has written in its current or last turn, oldest first. */
  files: string[];
  /** The file it is writing right now, while it works. */
  editing?: string;
  /** Subagents it has running in its current turn, oldest first; absent when none. */
  subagents?: WorktreeSubagent[];
};

/** A subagent at work for an agent: the delegated run its transcript shows a row for. */
export type WorktreeSubagent = {
  /** The tool call that spawned it. */
  callId: string;
  /** Its row name, the one the transcript shows (`subagentName`). */
  name: string;
  /** The whole brief it was given, for the tooltip. */
  brief: string;
  /** Its model, when the provider reported one for it. */
  model?: string;
  /** Its latest step, e.g. "Edit page.rs". */
  activity?: string;
};

/**
 * The subagents still running in a conversation, in the order they were
 * spawned: the same delegated-run blocks the transcript draws as subagent rows
 * (Claude's Agent/Task calls, other providers' subagent calls), each in flight
 * until its provider reports it done. Called by `worktreeAgentsFromSessions`.
 */
export function runningSubagents(blocks: readonly Block[]): WorktreeSubagent[] {
  const out: WorktreeSubagent[] = [];
  for (const block of blocks) {
    if (!isSubagentBlock(block) || toolCallState(block) !== "pending") continue;
    const model = subagentModelName(block);
    const steps = block.agentRun?.steps ?? [];
    let activity: string | undefined;
    for (let i = steps.length - 1; i >= 0; i--) {
      if (steps[i]!.kind !== "tool") continue;
      activity = steps[i]!.text.trim() || undefined;
      break;
    }
    out.push({
      callId: block.tool?.callId ?? block.id,
      name: subagentName(block),
      brief: subagentBrief(block),
      ...(model ? { model } : {}),
      ...(activity ? { activity } : {}),
    });
  }
  return out;
}

/** Every agent in the list, each running subagent counted as one. Called by `WorktreeCard`. */
export function worktreeAgentCount(agents: readonly WorktreeAgent[]): number {
  return agents.reduce((n, agent) => n + 1 + (agent.subagents?.length ?? 0), 0);
}

/**
 * The agents at work: each one in a turn or waiting on the user, and every
 * subagent it has running. Called by `WorktreesSection` for "N working".
 */
export function workingAgentCount(agents: readonly WorktreeAgent[]): number {
  return agents.reduce(
    (n, agent) => (agent.state === "idle" ? n : n + 1 + (agent.subagents?.length ?? 0)),
    0,
  );
}

/**
 * The seed of an agent row's pixel mascot. A subagent's is its name, the seed
 * its transcript row hashes (`AgentTranscript.tsx` SubagentMascot), so it wears
 * the same face in both places; the main agent's is its conversation, which
 * stays put when the title is renamed. Called by `WorktreesSection` AgentRow.
 */
export function agentMascotSeed(
  agent: Pick<WorktreeAgent, "sessionId">,
  subagent?: Pick<WorktreeSubagent, "name">,
): string {
  return subagent ? subagent.name : agent.sessionId;
}

/** The icon that marks an agent row's state. */
export type AgentStateMark =
  | { kind: "working"; harness: HarnessId }
  | { kind: "waiting" }
  | { kind: "done" };

/**
 * What marks an agent row's state: its provider's icon, turning, while it
 * works; an alert while it waits on the user; a check once done. Called by
 * `WorktreesSection` AgentStateIcon.
 */
export function agentStateMark(state: WorktreeAgentState, harness: HarnessId): AgentStateMark {
  if (state === "waiting") return { kind: "waiting" };
  if (state === "running") return { kind: "working", harness };
  return { kind: "done" };
}

/** At most this many files are listed per agent; the newest are kept. */
const FILES_PER_AGENT = 8;

/**
 * The files an agent wrote in its latest turn, from its own edit steps, and
 * the one it is on now: while it works, the file of its latest write step.
 */
export function agentFiles(
  blocks: readonly Pick<Block, "role" | "tool">[],
  working: boolean,
): { files: string[]; editing?: string } {
  let start = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i]!.role === "user") {
      start = i + 1;
      break;
    }
  }
  const files: string[] = [];
  let lastTool: Pick<Block, "role" | "tool"> | undefined;
  for (const block of blocks.slice(start)) {
    if (block.role !== "tool") continue;
    lastTool = block;
    const preview = block.tool?.preview;
    if (preview?.kind !== "write" || !preview.path) continue;
    const at = files.indexOf(preview.path);
    if (at >= 0) files.splice(at, 1);
    files.push(preview.path);
  }
  const current = lastTool?.tool?.preview;
  return {
    files: files.slice(-FILES_PER_AGENT),
    ...(working && current?.kind === "write" && current.path ? { editing: current.path } : {}),
  };
}

/** Where a merge stands while it is being judged and done. */
export type MergeProgress =
  | MergeJudgeStatus
  | { kind: "declined"; by: string; reason: string }
  | { kind: "merging" };

/** What a card gives a merge: its progress to show, and the owner to ask. */
export type MergeUi = {
  onProgress: (progress: MergeProgress | null) => void;
  /** Asks the owner in the app: when no proxy answered (and `why`), or to overrule its no. */
  confirm: (review: MergeReview, why?: string) => Promise<boolean>;
  /** The owner merges although the proxy said no. */
  overrule?: boolean;
  signal?: AbortSignal;
};

/**
 * Finishing a worktree from its card, given the project and the worktree's
 * path: merge its work into the main checkout's branch once the owner's
 * proxy (or the owner) agrees, or throw it away. Either removes the
 * worktree; its branch and conversations are kept.
 */
export type WorktreeActions = {
  merge: (cwd: string, path: string, ui: MergeUi) => Promise<void>;
  discard: (cwd: string, path: string) => Promise<void>;
};

/** What the Changes panel needs to show the agents in each worktree and jump to one. */
export type WorktreeActivity = {
  agents: readonly WorktreeAgent[];
  activeSessionId?: string;
  onSelectAgent?: (sessionId: string) => void;
  actions?: WorktreeActions;
};

/**
 * The commit message for a worktree's uncommitted work when it is merged:
 * the titles of the conversations that worked there, else its branch.
 */
export function worktreeCommitMessage(
  branch: string,
  sessions: readonly Pick<Session, "title" | "harness">[],
): string {
  const titles = [...new Set(sessions.map((s) => sessionDisplayTitle(s.title, s.harness)))];
  if (!titles.length) return `Work from ${branch}`;
  return titles.length === 1 ? titles[0]! : `${titles[0]}\n\n${titles.map((t) => `- ${t}`).join("\n")}`;
}

/**
 * Whether another agent is at work (in a turn, or waiting on the user) in the
 * project's main checkout, so a new agent there needs a worktree of its own to
 * keep out of its files. A lone agent edits the project folder directly; one
 * working in its own worktree touches nothing in the main checkout.
 * Called by App.tsx `autoWorktreeFor`, which feeds the composer's automatic
 * worktree choice (sessions/ui/Composer.tsx).
 */
export function mainCheckoutInUse(
  sessions: readonly Session[],
  session: Pick<Session, "id" | "cwd">,
): boolean {
  const project = pathKey(session.cwd);
  return sessions.some(
    (other) =>
      other.id !== session.id &&
      !other.inboxAsk &&
      !other.worktreeRemoved &&
      !other.worktreeCwd &&
      !other.worktreePreparing &&
      pathKey(other.cwd) === project &&
      (!!other.busy || sessionNeedsInput(other)),
  );
}

const STATE_ORDER: Record<WorktreeAgentState, number> = { waiting: 0, running: 1, idle: 2 };

/**
 * Every conversation that has started, with the working copy it edits. A
 * draft nobody has sent yet is not an agent; a session whose worktree was
 * deleted edits nothing.
 */
export function worktreeAgentsFromSessions(sessions: readonly Session[]): WorktreeAgent[] {
  return sessions
    .filter((s) => !s.worktreeRemoved && !s.inboxAsk && !isBlankSession(s))
    .map((s) => {
      const state: WorktreeAgentState = sessionNeedsInput(s) ? "waiting" : s.busy ? "running" : "idle";
      const live = state === "idle" ? undefined : liveAgentFromSession(s);
      const workCwd = sessionWorkCwd(s);
      // Only the project's files: an agent's own scratch files elsewhere
      // (its home folder, a temp dir) are not the work, nor anyone's business here.
      const written = agentFiles(s.blocks, state === "running");
      const inside = (file: string) => isEqualOrInside(file, workCwd);
      // Its subagents work in the same folder; only a live turn has any running.
      const subagents = state === "idle" ? [] : runningSubagents(s.blocks);
      return {
        sessionId: s.id,
        workCwd,
        projectCwd: s.cwd,
        ...(s.branch ? { branch: s.branch } : {}),
        title: sessionDisplayTitle(s.title, s.harness),
        harness: s.harness,
        state,
        ...(live ? { activity: live.activity, startedAt: live.startedAt } : {}),
        files: written.files.filter(inside),
        ...(written.editing && inside(written.editing) ? { editing: written.editing } : {}),
        ...(subagents.length ? { subagents } : {}),
      };
    });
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
