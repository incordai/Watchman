// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import {
  killChild,
  resolveAgyCliBinary,
  spawnChild,
  unwatchChild,
  watchChild,
  writeChild,
} from "../../core/child";
import type { CompactContextInput, HarnessEvent, SendTurnInput } from "../../core/types";
import { sandboxPoolAvailable } from "../../core/sandboxPool";
import { antigravitySpawnOptions } from "./antigravity";
import {
  AgyCliTranslator,
  agyCliArgs,
  agyCliConfig,
  agyCliPromptText,
  agyCliRefusal,
  isAgyConversationId,
  sameAgyCliConfig,
  type AgyCliConfig,
  type AgyCliOutcome,
} from "./antigravityCliProtocol";
import { agyUserLine } from "./antigravityText";
import { agyUsageLimited, noteAgyErrorLine, parseAgyErrorLine } from "./antigravityUsageLimit";

/*
 * Project sessions through the `agy` CLI, for machines without the ACP server
 * (see antigravityCliProtocol.ts for what agy can and cannot do). One
 * long-lived process per Watchman session runs one turn at a time; its
 * conversation id is the provider session id, so a respawn — after a config
 * change, a cancel, an idle park or a restart — continues the conversation
 * with `--conversation`.
 */

type TurnEnd = AgyCliOutcome | { kind: "exited" } | { kind: "aborted" };

type Turn = { settle: (end: TurnEnd) => void };

type CliLive = {
  threadId: string;
  /** Generation-scoped child id: a replaced process never feeds its successor. */
  childKey: string;
  config: AgyCliConfig;
  translator: AgyCliTranslator;
  onEvent: (event: HarnessEvent) => void;
  /** Spawned with `--conversation` this id; confirmed once agy names it. */
  resumedFrom?: string;
  conversationId?: string;
  turn: Turn | null;
  /** Gone or being torn down: nothing more is written, read or reported. */
  closed: boolean;
  stderr: string[];
  /** The last turn's spent quota is already raised (`raiseUsageLimit`). */
  limitRaised: boolean;
  /** Orchestration control env changed since spawn; respawn before the next turn. */
  staleEnv: boolean;
};

/**
 * A spent quota (`antigravityUsageLimit.ts`) as Watchman's usage limit, once a turn: agy says it in the
 * result's error and on stderr, and the stderr line can come after the result.
 */
function raiseUsageLimit(live: CliLive): void {
  if (live.limitRaised) return;
  live.limitRaised = true;
  live.onEvent({ type: "usage.limited" });
}

// Turns have no wall-clock timeout: an agent working or waiting on a build or
// approval runs until its turn ends, the process exits, or the owner stops it.
const STDERR_TAIL = 20;

const liveByThread = new Map<string, CliLive>();
/** The conversation each thread continues, kept across respawns and restarts (scoped to its account). */
const resumeByThread = new Map<string, { conversationId: string; providerAccountId: string }>();
// Bumped by every cancel/stop/forget: work captured before it retires quietly.
const cancelEpoch = new Map<string, number>();
let childSeq = 0;

export async function sendAgyCliTurn(input: SendTurnInput): Promise<void> {
  // SUPERVISED IS FOR THE AGENTS, NOT FOR THE OWNER (the owner, 2026-11-27: "hi" was refused on a chat and on the
  // whiteboard; "supervised is for the agents, not for me: I can test anything, so it should always listen to me, add
  // new tasks to the roadmap and pass them to the subagents; the orchestrator is not supervised by anyone; with the
  // orchestrator off it works the same as the CLI: I tell it what to do and it does it"). agy cannot ask before an
  // edit (`agyCliRefusal`), so:
  //  · an orchestration worker, which the mode does supervise, works inside our sandbox's run pool when this machine
  //    has it, its edits kept inside its worktree (the owner, 2026-11-25), and is refused without it;
  //  · the owner's own session (a plain session, the orchestrator's lead) is never refused: agy works as the owner
  //    tells it, its edits accepted, as in its own CLI.
  const refusal = agyCliRefusal(input.runtimeMode, input.intent === "plan");
  const worker = input.orchestrationWorker === true;
  const sandboxed = refusal != null && worker && (await sandboxPoolAvailable());
  if (refusal && worker && !sandboxed) throw new Error(refusal);
  const ownerDirected = refusal != null && !worker;
  const text = agyCliPromptText(input.text, input.attachments);
  if (!text.trim()) return;
  await runAgyCliLine(input, text, sandboxed, ownerDirected);
}

/** The one slash command Watchman sends agy itself (typed ones are refused, `agyCliPromptText`). */
const AGY_COMPACT = "/compact";

/**
 * Compact the session's conversation: `/compact` on its agy process, as a turn.
 * Measured on agy 1.5.4 (2026-11-10): the stream-json session answers it with an
 * empty result and carries on in the same conversation. Nothing reports the
 * rebuilt level until the next turn, so the reading held is marked stale.
 * Called by `antigravityAdapter.ts` `compactContext` for a CLI-backed session.
 */
export async function compactAgyCliContext(input: CompactContextInput): Promise<void> {
  // On the process the session already has: a sandboxed worker's compaction stays in the sandbox, the owner's own there.
  const live = liveByThread.get(input.sessionId)?.config;
  const sandboxed = live?.sandboxed ?? false;
  const ownerDirected = live?.ownerDirected ?? false;
  await runAgyCliLine(
    {
      ...input,
      text: AGY_COMPACT,
      // Watchman's own command, not the owner's words (`session_events.rs`).
      promptParts: [{ origin: "automated:compaction" }],
    },
    AGY_COMPACT,
    sandboxed,
    ownerDirected,
  );
  input.onEvent({ type: "context", compacted: true });
}

/**
 * Write `text` as one turn on the session's agy process (inside the run pool when `sandboxed`; the owner's own session,
 * `ownerDirected`, with its edits accepted) and wait for it to end.
 */
async function runAgyCliLine(input: SendTurnInput, text: string, sandboxed: boolean, ownerDirected = false): Promise<void> {
  const epoch = cancelEpoch.get(input.sessionId) ?? 0;
  const cancelled = () => (cancelEpoch.get(input.sessionId) ?? 0) !== epoch;
  const live = await ensureLive(input, cancelled, sandboxed, ownerDirected);
  if (!live || cancelled()) return;
  if (live.turn) throw new Error("Antigravity is still running the previous turn.");

  live.onEvent = input.onEvent;
  live.limitRaised = false;
  live.translator.startTurn();
  let resolveEnd: (end: TurnEnd) => void = () => undefined;
  const ended = new Promise<TurnEnd>((resolve) => {
    resolveEnd = resolve;
  });
  const turn: Turn = {
    settle: (end) => {
      if (live.turn !== turn) return;
      live.turn = null;
      resolveEnd(end);
    },
  };
  live.turn = turn;
  try {
    // Who wrote the text goes to the session event log with the write; agy does not echo it.
    await writeChild(live.childKey, agyUserLine(text), input.promptParts);
  } catch (error) {
    turn.settle({ kind: "aborted" });
    if (cancelled() || live.closed) return;
    await retire(live);
    throw error;
  }
  await ended;
}

export async function cancelAgyCliTurn(sessionId: string): Promise<void> {
  // agy has no cancel message: ending the process is the only way to stop a
  // turn. The next send respawns it on the same conversation.
  await stopAgyCliSession(sessionId);
}

export async function stopAgyCliSession(sessionId: string): Promise<void> {
  cancelEpoch.set(sessionId, (cancelEpoch.get(sessionId) ?? 0) + 1);
  const live = liveByThread.get(sessionId);
  if (live) await retire(live);
}

/**
 * Refresh the OS environment of a persistent `agy` process after orchestration control
 * credentials (`WATCHMAN_CONTROL_ENDPOINT`/`WATCHMAN_CONTROL_TOKEN`) are enabled or revoked.
 * Retires immediately when idle (preserving `resumeByThread` so the next turn resumes `--conversation`),
 * or flags `staleEnv` if mid-turn so the next turn respawns cleanly without aborting the active turn.
 */
export async function refreshAgyCliControlEnv(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live || live.closed) return;
  if (!live.turn) {
    await retire(live);
  } else {
    live.staleEnv = true;
  }
}

export async function forgetAgyCliSession(sessionId: string): Promise<void> {
  resumeByThread.delete(sessionId);
  await stopAgyCliSession(sessionId);
}

export function bindAgyCliSession(
  threadId: string,
  conversationId: string,
  providerAccountId?: string,
): void {
  const id = conversationId.trim();
  if (!threadId || !isAgyConversationId(id)) return;
  resumeByThread.set(threadId, {
    conversationId: id,
    providerAccountId: providerAccountId ?? "default",
  });
}

/** Tear down exactly this generation, quietly: its exit is not reported. */
async function retire(live: CliLive): Promise<void> {
  live.closed = true;
  if (liveByThread.get(live.threadId) === live) liveByThread.delete(live.threadId);
  live.turn?.settle({ kind: "aborted" });
  unwatchChild(live.childKey);
  await killChild(live.childKey).catch(() => undefined);
}

async function ensureLive(
  input: SendTurnInput,
  cancelled: () => boolean,
  sandboxed: boolean,
  ownerDirected = false,
): Promise<CliLive | null> {
  const config = agyCliConfig(input, sandboxed, ownerDirected);
  const existing = liveByThread.get(input.sessionId);
  if (existing && !existing.closed && !existing.staleEnv && sameAgyCliConfig(existing.config, config)) {
    return existing;
  }
  // Model, mode, account and folder are fixed at launch: a change respawns the
  // process, which continues the conversation from `resumeByThread` when the
  // account stayed the same.
  if (existing) {
    if (existing.config.providerAccountId !== config.providerAccountId) {
      resumeByThread.delete(input.sessionId);
    }
    await retire(existing);
  }
  const { path } = await resolveAgyCliBinary();
  if (cancelled()) return null;
  return startLive(input, config, path, cancelled);
}

function handleAgyStdout(live: CliLive, line: string) {
  if (live.closed) return;
  const read = live.translator.read(line);
  if (read.conversationId && read.conversationId !== live.conversationId) {
    const first = live.conversationId == null;
    live.conversationId = read.conversationId;
    resumeByThread.set(live.threadId, {
      conversationId: read.conversationId,
      providerAccountId: live.config.providerAccountId,
    });
    live.onEvent({ type: "session.providerBound", providerSessionId: read.conversationId });
    // An unknown `--conversation` is not an error to agy: it warns on
    // stderr and starts a new one (live, agy 1.2.13), so say so here.
    if (first && live.resumedFrom && live.resumedFrom !== read.conversationId) {
      live.onEvent({
        type: "status",
        text: "Antigravity could not restore the previous conversation — starting a new session.",
      });
    }
  }
  if (!live.turn) return;
  for (const event of read.events) live.onEvent(event);
  if (read.outcome?.kind === "failed" && agyUsageLimited(read.outcome.message)) raiseUsageLimit(live);
  if (read.outcome) live.turn?.settle(read.outcome);
}

function handleAgyExit(live: CliLive, code: number | null) {
  unwatchChild(live.childKey);
  if (live.closed) return;
  live.closed = true;
  if (liveByThread.get(live.threadId) === live) liveByThread.delete(live.threadId);
  if (live.turn) {
    const said = live.stderr.slice(-3).join(" ").trim();
    live.onEvent({
      type: "session.error",
      message: `Antigravity exited (${code ?? "no code"}) before finishing the turn${said ? `: ${said}` : "."}`,
    });
    live.turn.settle({ kind: "exited" });
  }
  live.onEvent({ type: "session.ended", code });
}

function handleAgyStderr(live: CliLive, line: string) {
  console.debug("[watchman] agy stderr", line);
  if (!line.trim()) return;
  live.stderr.push(line.trim());
  if (live.stderr.length > STDERR_TAIL) live.stderr.shift();
  const agyError = parseAgyErrorLine(line);
  if (!agyError || live.closed) return;
  noteAgyErrorLine(line);
  if (agyUsageLimited(agyError)) raiseUsageLimit(live);
}

async function startLive(
  input: SendTurnInput,
  config: AgyCliConfig,
  path: string,
  cancelled: () => boolean,
): Promise<CliLive | null> {
  const resume = resumeByThread.get(input.sessionId);
  const resumedFrom =
    resume && resume.providerAccountId === config.providerAccountId
      ? resume.conversationId
      : undefined;
  if (resume && !resumedFrom) resumeByThread.delete(input.sessionId);
  const live: CliLive = {
    threadId: input.sessionId,
    childKey: `${input.sessionId}#agy${childSeq++}`,
    config,
    translator: new AgyCliTranslator(),
    onEvent: input.onEvent,
    ...(resumedFrom ? { resumedFrom } : {}),
    turn: null,
    closed: false,
    stderr: [],
    limitRaised: false,
    staleEnv: false,
  };

  watchChild(
    live.childKey,
    (line) => handleAgyStdout(live, line),
    (code) => handleAgyExit(live, code),
    (line) => handleAgyStderr(live, line),
  );
  // Published before the spawn resolves, so a cancel mid-launch can kill it.
  liveByThread.set(input.sessionId, live);
  try {
    // Settings › Providers › Subagents: off rides on the process (`subagentPrefs.ts`).
    // The chat's whole stream goes to the session event log where the desktop reads it, under
    // the Watchman session and not this generation's key (`session_events.rs`).
    await spawnChild(
      live.childKey,
      path,
      agyCliArgs(config, resumedFrom),
      input.cwd,
      { provider: "antigravity", id: config.providerAccountId },
      "agy",
      // A sandboxed worker: harness.rs starts this same agy through insbx, or refuses.
      { ...antigravitySpawnOptions(input.sessionId, resumedFrom), ...(config.sandboxed ? { sandboxed: true } : {}) },
    );
  } catch (error) {
    const retiredByUser = live.closed || cancelled();
    await retire(live);
    if (retiredByUser) return null;
    throw error;
  }
  if (live.closed || cancelled()) {
    await retire(live);
    return null;
  }
  // The provider session id is bound once agy names its conversation (`init`).
  live.onEvent({ type: "session.started" });
  return live;
}
