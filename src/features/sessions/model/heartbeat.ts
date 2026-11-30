// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { engineJson, record } from "../../memory/model/memoryEngine";
import type { OwnerCard } from "../../memory/model/ownerConsole";
import { engineContinues, type TurnEndAnswer } from "../../projects/model/roadmapFlow";
import type { EngineAwaitingLead } from "../../orchestration/engine/orchEngine";
import { canTakePrompt, leadAtWork, leadOwedFor, noteLeadWoken, progressMark } from "./agentWatch";
import { wasTurnInterrupted } from "./inFlight";
import { HARNESS_TITLE, sessionDisplayTitle, type Block, type HarnessId, type Session } from "./session";

/*
 * THE AGENT HEARTBEAT (the owner, 2026-11-15). Every N minutes (Settings › Agents, default 10,
 * `settings/model/agentSettings.ts`) Watchman looks at each live session. An idle one with work left
 * gets ONE automated nudge that says exactly what to go on with:
 *
 *   - a background job it left finished and it has not said a word since: "read its result and
 *     continue". The jobs are the rows the harness adapters open for work the agent left running
 *     when it yielded (`Block.tool.background`, opened by `claude.ts` showBackgroundRows from the
 *     CLI's task_started / task_notification / background_tasks_changed records,
 *     `claudeProtocol.ts`): a Bash run in the background, a Monitor, a test run or a CI watch;
 *   - a job of its last turn still running while it sits idle: check on it;
 *   - an owner card answered after the agent stopped waiting on it (and that no other path
 *     delivers: late approvals and reply asks hand over their own, `app/model/lateApprovals.ts`,
 *     `app/model/replyAsks.ts`);
 *   - the project's roadmap is open: the engine's own reason ("Roadmap not done: continue with
 *     milestone mN ..."), from the same `turn_end` ask the turn end makes (`roadmapFlow.ts`), so the
 *     engine's loop guard counts it. Never for an agent the engine's Stop hook continues (Claude
 *     Code, Codex, Antigravity), never right behind a roadmap continue Watchman just sent, and never with roadmap
 *     continuation off;
 *   - it is an orchestration lead and its run's work waits on it (the owner's Mac, 2026-11-23, run
 *     01M84VSKTN6R1WG1X1TPNQ4KZ5: two results completed, the lead's turn ended without reviewing them, and nothing
 *     woke it, so the run waited forever): the engine's own words (`awaitingLead` of the run, read fresh by
 *     `EngineOrchestrator.awaitingLead`), for EVERY harness, the Stop-hook ones included, since the roadmap's reason is
 *     never a lead's. Only once the lead has sat idle LEAD_IDLE_MS with the same work (the engine's own reminder comes
 *     at once when its turn ends), and one wake per state shared with the idle watch (`agentWatch.ts` leadOwedFor).
 *
 * The nudge is written by Watchman (origin `automated:heartbeat`), never as the owner's words. Each
 * reason is nudged once. A session with work left that shows no progress over two beats raises ONE
 * owner card saying what is blocking it; a running turn with nothing new over two beats does too.
 * A session the owner stopped is left alone until they speak to it again.
 *
 * Driven by `app/hooks/useHeartbeat.ts`. Sibling: `agentWatch.ts`, the proxy brief's idle watch.
 */

export const HEARTBEAT_ORIGIN = "automated:heartbeat" as const;

/**
 * WHOSE BACKGROUND JOBS THE HEARTBEAT SEES (the owner, 2026-11-15: every agent, through what its
 * harness already reports, and a gap named, never guessed):
 *   - Claude Code: its CLI's task records (`claude.ts` showBackgroundRows);
 *   - Codex: a command still running with its own process when the turn ends, settled when Codex says
 *     the process exited (`codex/codexBackgroundJobs.ts`);
 *   - Hermes Agent hands its background work back itself (`hermes.ts` waitForBackground), so there is
 *     nothing left for a nudge.
 * The rest are NOT COVERED: their harnesses report no work left running once a turn ends (Cursor's
 * background agents are settled by its adapter at the turn's end, `cursor.ts`).
 */
export const BACKGROUND_JOBS_SEEN: readonly HarnessId[] = ["claude", "codex"];
export const BACKGROUND_JOBS_HANDED_BACK: readonly HarnessId[] = ["hermes"];
export const BACKGROUND_JOBS_NOT_COVERED: readonly HarnessId[] = ["cursor", "grok", "opencode", "pi", "omp", "fx", "antigravity", "incode", "copilot"];

/** The heartbeat's coverage in words, for its row in Settings › Agents. */
export function backgroundJobCoverage(): string {
  const names = (ids: readonly HarnessId[]) => ids.map((id) => HARNESS_TITLE[id]).join(", ");
  return `Background jobs are seen for ${names(BACKGROUND_JOBS_SEEN)}; ${names(BACKGROUND_JOBS_HANDED_BACK)} hands its own back. Not covered: ${names(BACKGROUND_JOBS_NOT_COVERED)}, whose harness does not report work left running when a turn ends.`;
}

/** Beats with no progress before the owner is asked what is blocking the session. */
export const STALL_BEATS = 2;

/** The card's source on the owner's console. */
export const HEARTBEAT_CARD_SOURCE = "heartbeat";
export const HEARTBEAT_COMMIT_CARD_SOURCE = "heartbeat-commit";

/**
 * Minimum changed lines across real source code files before heartbeat considers uncommitted work
 * "sufficient" to ask the owner whether to commit (never a trivial 1-line tweak or log/lockfile).
 */
export const MIN_UNCOMMITTED_CODE_LINES = 5;

const IGNORED_PATH_PARTS = [
  "/.incord/",
  "/node_modules/",
  "/target/",
  "/dist/",
  "/build/",
  "/.git/",
  "/.backups/",
];

const IGNORED_BASENAMES = new Set([
  "package-lock.json",
  "cargo.lock",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
]);

const CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".rs", ".py", ".go", ".java", ".kt", ".swift",
  ".c", ".cc", ".cpp", ".h", ".hpp", ".cs",
  ".rb", ".php", ".vue", ".svelte", ".sql", ".sh",
  ".css", ".scss", ".html", ".toml", ".yaml", ".yml", ".json",
]);

/** True when `filePath` is a real code/config source file (excluding lockfiles, docs, logs, and build artifacts). */
export function isCodeFilePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  const padded = normalized.startsWith("/") ? normalized : `/${normalized}`;
  if (IGNORED_PATH_PARTS.some((part) => padded.includes(part))) return false;
  const base = normalized.split("/").pop() ?? normalized;
  if (!base || IGNORED_BASENAMES.has(base)) return false;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return false;
  return CODE_EXTENSIONS.has(base.slice(dot));
}

export type UncommittedCodeSummary = {
  codeFiles: number;
  codeLines: number;
  sampleFiles: string[];
};

export function summarizeUncommittedCode(
  diff: { files?: readonly { relative?: string; path: string; additions: number; deletions: number }[] } | null | undefined,
): UncommittedCodeSummary {
  const files = diff?.files ?? [];
  let codeFiles = 0;
  let codeLines = 0;
  const sampleFiles: string[] = [];
  for (const file of files) {
    const rel = file.relative || file.path;
    if (!isCodeFilePath(rel)) continue;
    codeFiles += 1;
    codeLines += Math.max(0, file.additions) + Math.max(0, file.deletions);
    if (sampleFiles.length < 4) sampleFiles.push(rel);
  }
  return { codeFiles, codeLines, sampleFiles };
}

export function hasSufficientUncommittedCode(summary: UncommittedCodeSummary | null | undefined): boolean {
  return Boolean(summary && summary.codeFiles > 0 && summary.codeLines >= MIN_UNCOMMITTED_CODE_LINES);
}

/** Owner card asking whether to commit sufficient uncommitted code changes (`Commit` / `No`). */
export function commitPromptCard(
  session: Pick<Session, "id" | "title" | "harness" | "cwd" | "providerSessionId">,
  summary: UncommittedCodeSummary,
): StallCard {
  const name = sessionDisplayTitle(session.title, session.harness);
  const files = summary.sampleFiles.join(", ");
  return {
    title: `Commit ${summary.codeFiles} changed code file${summary.codeFiles === 1 ? "" : "s"} in "${name}"?`,
    detail: [
      `project: ${session.cwd}`,
      `Uncommitted code changes are ready (${summary.codeLines} changed lines across ${summary.codeFiles} code file${summary.codeFiles === 1 ? "" : "s"}${files ? `: ${files}` : ""}).`,
      "Approve (Commit) to ask the agent to commit these changes, or Reject (No) to leave them uncommitted.",
    ].join("\n"),
    severity: 2,
    source: HEARTBEAT_COMMIT_CARD_SOURCE,
    project: session.cwd,
    cwd: session.cwd,
    session_id: session.providerSessionId ?? "",
    dedup_key: `heartbeat-commit:${session.id}:${summary.codeFiles}:${summary.codeLines}`,
  };
}

export type Reason =
  | { kind: "job-finished"; key: string; title: string; failed: boolean }
  | { kind: "job-running"; key: string; title: string }
  | { kind: "card-answered"; key: string; title: string; answer: string; by: string }
  | { kind: "roadmap"; key: string; prompt: string; milestone: string | null }
  | { kind: "lead"; key: string; prompt: string; tasks: string[] };

const FINISHED = new Set(["completed", "success", "failed", "error"]);
const FAILED = new Set(["failed", "error"]);
const RUNNING = new Set(["", "in_progress", "pending", "running"]);

/** The blocks of the session's last turn: everything after its last user message. */
function lastTurn(blocks: readonly Block[]): { block: Block; index: number }[] {
  let start = 0;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    if (blocks[index].role === "user") {
      start = index + 1;
      break;
    }
  }
  return blocks.slice(start).map((block, offset) => ({ block, index: start + offset }));
}

/**
 * The background jobs of the last turn the agent has not dealt with: each finished one it has said
 * nothing after, and each still running.
 */
export function backgroundJobReasons(session: Pick<Session, "blocks">): Reason[] {
  const turn = lastTurn(session.blocks);
  let lastWords = -1;
  for (const { block, index } of turn) {
    if (block.role === "assistant" && block.text.trim()) lastWords = index;
  }
  const reasons: Reason[] = [];
  for (const { block, index } of turn) {
    const tool = block.tool;
    if (!tool?.background) continue;
    const status = (tool.status ?? "").toLowerCase();
    const title = (tool.title ?? "").trim() || "a background job";
    const id = tool.callId ?? block.id;
    if (FINISHED.has(status)) {
      if (index > lastWords) reasons.push({ kind: "job-finished", key: `job:${id}:done`, title, failed: FAILED.has(status) });
    } else if (RUNNING.has(status)) {
      reasons.push({ kind: "job-running", key: `job:${id}:running`, title });
    }
  }
  return reasons;
}

/** What the owner's answer says, as the agent is told it; null for a card that holds no answer to act on. */
function cardAnswer(verb: string): string | null {
  if (verb === "approve") return "approved";
  if (verb.startsWith("change:")) {
    const said = verb.slice("change:".length).trim();
    return said ? `"${said}"` : null;
  }
  if (verb === "info") return "asked you for more information";
  return null;
}

/**
 * The owner's cards for this session answered since `sinceSecs`, after the agent had stopped waiting
 * for them, that nothing has handed over yet. Guard and allow-always cards are the late approvals'
 * (`lateApprovals.ts`), and an answer already sent under its card's request id is skipped.
 */
export function answeredCardReasons(
  session: Pick<Session, "providerSessionId" | "blocks">,
  cards: readonly OwnerCard[],
  sinceSecs: number,
): Reason[] {
  const agent = session.providerSessionId;
  if (!agent) return [];
  const sent = new Set(session.blocks.map((block) => block.appRequestId).filter(Boolean));
  const reasons: Reason[] = [];
  for (const card of cards) {
    if (card.sessionId !== agent || !card.token) continue;
    if (card.source === "guard" || card.source === "standing") continue;
    if (card.decidedAt < sinceSecs || card.deliveredAt > 0) continue;
    // Only an answer that came after the agent's own wait: a waiting agent got it itself.
    if (card.waitUntil === null || card.waitUntil <= 0 || card.waitUntil >= card.decidedAt) continue;
    if (sent.has(`reply-ask:${card.token}`) || sent.has(`late-approval:${card.token}`)) continue;
    const answer = cardAnswer(card.verb);
    if (!answer) continue;
    reasons.push({
      kind: "card-answered",
      key: `card:${card.token}`,
      title: card.title.trim() || "your question",
      answer,
      by: card.decidedBy,
    });
  }
  return reasons;
}

/** The roadmap's reason to go on, keyed to the session's state so one state is nudged once. */
export function roadmapReason(answer: TurnEndAnswer | null, mark: string): Reason | null {
  if (!answer || answer.action !== "continue" || !answer.reason.trim()) return null;
  return { kind: "roadmap", key: `roadmap:${answer.milestone ?? ""}:${mark}`, prompt: answer.reason.trim(), milestone: answer.milestone };
}

/**
 * An orchestration lead's reason to go on: the work its run waits on it for (`owed`, the engine's `awaitingLead`), with
 * the engine's own prompt, keyed to the engine's state so one state is nudged once. Called by [`heartbeatBeat`];
 * siblings: [`roadmapReason`], [`backgroundJobReasons`].
 */
export function leadReason(owed: EngineAwaitingLead): Reason {
  return { kind: "lead", key: `lead:${owed.key}`, prompt: owed.prompt.trim(), tasks: owed.tasks.map((task) => task.title) };
}

function reasonLine(reason: Reason): string {
  switch (reason.kind) {
    case "job-finished":
      return `Your background job "${reason.title}" finished${reason.failed ? " and failed" : ""}: read its result and continue.`;
    case "job-running":
      return `Your background job "${reason.title}" is still running: check its output, and continue once it is done.`;
    case "card-answered": {
      const who = reason.by === "proxy" ? "Your proxy" : "The owner";
      return `${who} answered your card "${reason.title}" after you stopped waiting: ${reason.answer}. Read the answer and continue.`;
    }
    case "roadmap":
    case "lead":
      return reason.prompt;
  }
}

/** The one prompt that nudges a session on: what to continue, reason by reason. */
export function nudgePrompt(reasons: readonly Reason[]): string {
  return ["Heartbeat check (automated, from Watchman, not the owner):", ...reasons.map(reasonLine)].join("\n");
}

function blockLine(reason: Reason): string {
  switch (reason.kind) {
    case "job-finished":
      return `its background job "${reason.title}" finished and it has not picked the result up`;
    case "job-running":
      return `its background job "${reason.title}" is still running while it sits idle`;
    case "card-answered":
      return `your answer to "${reason.title}" has not been acted on`;
    case "roadmap":
      return `the roadmap is not done${reason.milestone ? ` (next: ${reason.milestone})` : ""} and it has not moved`;
    case "lead":
      return `its orchestration run waits on it: ${reason.tasks.join(", ")}`;
  }
}

/** The owner's card for a session that did not move over two beats: what is blocking it. */
export function stallCard(
  session: Pick<Session, "id" | "title" | "harness" | "cwd" | "providerSessionId">,
  reasons: readonly Reason[],
  minutes: number,
  mark: string,
) {
  const name = sessionDisplayTitle(session.title, session.harness);
  const blocking = reasons.length
    ? `Watchman nudged it, and still: ${reasons.map(blockLine).join("; ")}.`
    : "Its turn is still running, but nothing new has arrived.";
  return {
    title: `"${name}" made no progress over ${STALL_BEATS} heartbeats`,
    detail: [
      `project: ${session.cwd}`,
      `Nothing changed in about ${minutes * STALL_BEATS} minutes. ${blocking}`,
      "What is blocking it? Answer here, or open the chat to steer or stop it.",
    ].join("\n"),
    severity: 3,
    source: HEARTBEAT_CARD_SOURCE,
    project: session.cwd,
    cwd: session.cwd,
    session_id: session.providerSessionId ?? "",
    dedup_key: `heartbeat:${session.id}:${mark}`,
  };
}

export type StallCard = ReturnType<typeof stallCard>;

/** Raises the card on the engine; its token, or the engine's reason when it declined. */
export async function raiseStallCard(card: StallCard): Promise<{ token: string } | { declined: string }> {
  const body = record(await engineJson(ENGINE_API.owner.enqueue, { json: card }));
  if (body.ok === true && typeof body.token === "string") return { token: body.token };
  const said = [body.reason, body.result, body.error].find((value) => typeof value === "string" && value);
  return { declined: typeof said === "string" ? said : "the engine declined the card" };
}

/* ── Who the heartbeat leaves alone ─────────────────────────────────────────────────────────── */

const ownerStops = new Set<string>();

/** The owner stopped this session (`useTurnControls.ts` onStop): no nudge until they speak to it again. */
export function noteOwnerStop(sessionId: string): void {
  ownerStops.add(sessionId);
}

/** The owner wrote to this session (`useSubmitSession.ts`): the heartbeat may look at it again. */
export function noteOwnerSpoke(sessionId: string): void {
  ownerStops.delete(sessionId);
}

export const ownerStopped = (sessionId: string): boolean => ownerStops.has(sessionId);

/**
 * A live session: one at work now, or whose last turn began after this window opened. Sessions only
 * read back from history are never nudged.
 */
export function isHeartbeatLive(session: Pick<Session, "busy" | "blocks">, openedAt: number): boolean {
  if (session.busy) return true;
  for (let index = session.blocks.length - 1; index >= 0; index -= 1) {
    const block = session.blocks[index];
    if (block.role !== "user") continue;
    const at = block.startedAt ?? block.sentAt;
    return typeof at === "number" && at >= openedAt;
  }
  return false;
}

/** True when the session's latest orchestration card has not yet been approved to run (`planning`, `ready`, or `invalid`). */
function awaitingPlanApproval(session: Pick<Session, "blocks">): boolean {
  for (let index = session.blocks.length - 1; index >= 0; index -= 1) {
    const status = session.blocks[index]?.orchestration?.status;
    if (status) return status === "planning" || status === "ready" || status === "invalid";
  }
  return false;
}

/** A session the heartbeat may act on at all. */
function watchable(session: Session): boolean {
  return (
    !!session.providerSessionId &&
    !session.inboxAsk &&
    !session.orchestrationLeadId &&
    !session.worktreeRemoved &&
    !awaitingPlanApproval(session) &&
    !ownerStopped(session.id) &&
    !wasTurnInterrupted(session)
  );
}

/** The turn's newest block is a tool call still running: it waits on a command, not on the model. */
function waitsOnACommand(session: Pick<Session, "blocks">): boolean {
  const last = session.blocks[session.blocks.length - 1];
  return !!last?.tool && RUNNING.has((last.tool.status ?? "").toLowerCase());
}

/* ── One beat ───────────────────────────────────────────────────────────────────────────────── */

/** What the heartbeat remembers between beats. */
export type BeatMemory = {
  /** `${sessionId}|${reason key}` for every reason already nudged. */
  nudged: Set<string>;
  /** Per session with work left: its progress mark, beats without a change, and whether it was carded. */
  stall: Map<string, { mark: string; beats: number; carded: boolean }>;
};

export const newBeatMemory = (): BeatMemory => ({ nudged: new Set(), stall: new Map() });

export type BeatFacts = {
  now: number;
  /** The interval, in minutes (for the card's words and "just sent"). */
  minutes: number;
  /** When this window opened (`isHeartbeatLive`). */
  openedAt: number;
  /** Decided owner cards, newest first (`fetchDecidedCards`); [] when the engine cannot be asked. */
  cards: readonly OwnerCard[];
  /** Whether roadmap continuation is on (Settings › Agents). */
  continuation: boolean;
  /** The engine's turn_end answer for an idle session, or null when it cannot be asked. */
  roadmap: (session: Session) => Promise<TurnEndAnswer | null>;
  /** When Watchman last sent this session a roadmap continue (`roadmapFlow.ts` roadmapContinuedAt). */
  continuedAt: (sessionId: string) => number | undefined;
  /**
   * What waits on this session as an orchestration lead (`EngineOrchestrator.awaitingLead`); null for a session that
   * leads no active run, a run with nothing waiting, or an engine that cannot be asked.
   */
  awaitingLead: (session: Session) => Promise<EngineAwaitingLead | null>;
  /**
   * Uncommitted code-file diff summary for this session's working copy. When present:
   * - sufficient uncommitted code changes (>= MIN_UNCOMMITTED_CODE_LINES) raise a Commit/No owner card;
   * - once committed (no sufficient uncommitted code changes) and no jobs/cards/lead work remain,
   *   heartbeat stops instead of re-nudging a finished/stopped project.
   */
  uncommitted?: (session: Session) => Promise<UncommittedCodeSummary | null>;
};

export type BeatAction =
  | { kind: "nudge"; sessionId: string; prompt: string; reasons: Reason[] }
  | { kind: "card"; sessionId: string; card: StallCard };

/** Counts a beat for a session with work left; true once it has gone STALL_BEATS beats without a change. */
function stalled(memory: BeatMemory, sessionId: string, mark: string): boolean {
  const seen = memory.stall.get(sessionId);
  if (!seen || seen.mark !== mark) {
    memory.stall.set(sessionId, { mark, beats: 0, carded: false });
    return false;
  }
  seen.beats += 1;
  if (seen.carded || seen.beats < STALL_BEATS) return false;
  seen.carded = true;
  return true;
}

/**
 * One beat over every session: the nudges to send and the cards to raise. Pure but for the engine's
 * roadmap answer, which `facts.roadmap` gives; the memory carries what was nudged and how long each
 * session has gone without moving.
 */
export async function heartbeatBeat(
  memory: BeatMemory,
  sessions: readonly Session[],
  facts: BeatFacts,
): Promise<BeatAction[]> {
  const actions: BeatAction[] = [];
  const intervalMs = facts.minutes * 60_000;
  const sinceSecs = Math.floor((facts.now - STALL_BEATS * intervalMs) / 1000);
  const present = new Set<string>();
  for (const session of sessions) {
    if (!watchable(session) || !isHeartbeatLive(session, facts.openedAt)) continue;
    present.add(session.id);
    const mark = progressMark(session);
    if (session.busy) {
      // A lead at work owes nothing yet: its idle count starts again when its turn ends.
      leadAtWork(session.id);
      // Waiting on a command or on work it left running is quiet by design; a turn that shows
      // nothing with nothing running is not.
      if (session.backgroundTasks?.length || waitsOnACommand(session)) memory.stall.delete(session.id);
      else if (stalled(memory, session.id, mark))
        actions.push({ kind: "card", sessionId: session.id, card: stallCard(session, [], facts.minutes, mark) });
      continue;
    }
    if (!canTakePrompt(session)) {
      leadAtWork(session.id);
      memory.stall.delete(session.id);
      continue;
    }
    const reasons = [...backgroundJobReasons(session), ...answeredCardReasons(session, facts.cards, sinceSecs)];
    const uncommitted = facts.uncommitted ? await facts.uncommitted(session).catch(() => null) : undefined;
    const hasSufficientCode = hasSufficientUncommittedCode(uncommitted);
    if (hasSufficientCode && uncommitted) {
      const commitKey = `${session.id}|commit:${uncommitted.codeFiles}:${uncommitted.codeLines}`;
      if (!memory.nudged.has(commitKey)) {
        memory.nudged.add(commitKey);
        actions.push({ kind: "card", sessionId: session.id, card: commitPromptCard(session, uncommitted) });
      }
    }
    // An orchestration lead whose run waits on it, whatever its harness: one wake per state, shared with the idle watch.
    const lead = leadOwedFor(session.id, await facts.awaitingLead(session), facts.now);
    const leadWoken = !!lead?.woken;
    if (lead) reasons.push(leadReason(lead.owed));
    const lastContinue = facts.continuedAt(session.id);
    const justContinued = lastContinue !== undefined && facts.now - lastContinue < intervalMs;
    // Heartbeat is only for a working agent mid-task: once uncommitted code is committed (clean checkout
    // or trivial <5-line change) and no background jobs, answered cards, or lead work remain, heartbeat stops.
    const mayContinueRoadmap =
      facts.uncommitted === undefined || uncommitted === null || hasSufficientCode || reasons.length > 0;
    if (mayContinueRoadmap && facts.continuation && !engineContinues(session.harness) && !justContinued) {
      // "ask" or "allow" gives no reason: on "ask" the engine's loop guard has raised its own card.
      const roadmap = roadmapReason(await facts.roadmap(session), mark);
      if (roadmap) reasons.push(roadmap);
    }
    if (!reasons.length) {
      memory.stall.delete(session.id);
      continue;
    }
    const fresh = reasons.filter(
      (reason) => !memory.nudged.has(`${session.id}|${reason.key}`) && !(reason.kind === "lead" && leadWoken),
    );
    if (fresh.length) {
      for (const reason of fresh) {
        memory.nudged.add(`${session.id}|${reason.key}`);
        if (reason.kind === "lead" && lead) noteLeadWoken(session.id, lead.owed.key);
      }
      actions.push({ kind: "nudge", sessionId: session.id, prompt: nudgePrompt(fresh), reasons: fresh });
    }
    if (stalled(memory, session.id, mark))
      actions.push({ kind: "card", sessionId: session.id, card: stallCard(session, reasons, facts.minutes, mark) });
  }
  for (const id of [...memory.stall.keys()]) if (!present.has(id)) memory.stall.delete(id);
  return actions;
}
