// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { nativeModelId } from "../../../../features/sessions/model/models";
import { appLog } from "../../../../shared/appLog";
import { sameProviderAccountId } from "../../../../features/providers/model/providerAccounts";
import { claudeSubagentSettings, loadSubagentPref } from "../../../../features/providers/model/subagentPrefs";
import type {
  TaskListItem,
  TaskListMeta,
} from "../../../../features/sessions/model/session";
import { loadClaudeHooks } from "../../../../features/settings/model/settings";
import {
  killChild,
  resolveClaudeBinary,
  spawnChild,
  spawnWasCancelled,
  unwatchChild,
  watchChild,
  writeChild,
} from "../../core/child";
import {
  askUserQuestionAllowInput,
  assistantModel,
  assistantTextBlocks,
  assistantToolUses,
  compactionFromSystem,
  contextFromResult,
  contextUsedFromAssistant,
  turnMetricsFromResult,
  buildClaudeSpawnArgs,
  buildClaudeUserMessage,
  buildControlError,
  buildControlRequest,
  buildControlResponse,
  claudeSettingsKey,
  extractAskUserQuestionTitle,
  extractExitPlanModePlan,
  inputJsonDeltaFromEvent,
  isClaudeUltracodeEffort,
  isReplayedTaskNotificationResult,
  isSubagentMessage,
  isTodoTool,
  applyClaudeTaskTool,
  isUsageLimitResult,
  normalizeClaudeCliEffort,
  parseControlCancelId,
  parseControlRequest,
  parseControlResponse,
  parseJsonLine,
  taskListFromTodos,
  previewFromTool,
  resolveClaudeApiModelId,
  runtimeModeToPermission,
  sessionIdFromMessage,
  statusTextFromSystem,
  streamDeltaFromEvent,
  stringField,
  summarizeToolRequest,
  toClaudePermissionResult,
  toolKindFromName,
  toolResultsFromUserMessage,
  toolStartFromEvent,
  toolTitle,
  tryParseJsonRecord,
  turnStatusFromResult,
  usageLimitFromRateLimitEvent,
  type ClaudeCliSettings,
  type ClaudeControlRequest,
} from "./claudeProtocol";
import {
  clearAwaitingResume,
  finishActiveTurn,
  handleAgentLifecycle,
  handleToolProgress,
  isBackgroundedAgentTool,
  maybeFinishTurn,
  noteClaudeTurnStarted,
  noteSubagentNarration,
  noteSubagentResults,
  noteSubagentTool,
  settleInlineAgentTask,
  settlePendingTurn,
  showBackgroundRows,
  syncBackgroundWait,
} from "./claudeAgentLifecycle";
import {
  CLAUDE_TASKS_KEY,
  type ApprovalOutcome,
  type InFlightTool,
  type Live,
  type Resume,
} from "./claudeLiveTypes";
import { isAgentToolName } from "../../core/preview";
import { COMPACT_KEEP_DROP } from "../../core/compactPrompt";
import { joinStreamText, snapshotRemainder } from "../../core/streamText";
import { explainField } from "../../../../features/explain/model/explainTool";
import {
  questionPromptTitle,
  questionsFromUnknown,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";
import type {
  ApprovalDecision,
  CompactContextInput,
  HarnessEvent,
  ApprovalDecider,
  HarnessSessionInput,
  PromptPart,
  SendTurnInput,
  SteerTurnInput,
  StopTaskResult,
} from "../../core/types";

const INIT_TIMEOUT_MS = 8_000;

const liveByThread = new Map<string, Live>();
const resumeByThread = new Map<string, Resume>();
/**
 * Claude task lists outlive a Live: a restart that resumes the conversation
 * keeps its task ids, so later TaskUpdate calls must find earlier tasks. Task
 * ids belong to one Claude conversation, so each map records which one.
 */
const tasksByThread = new Map<
  string,
  { providerSessionId: string; tasks: Map<string, TaskListItem> }
>();

// Claude reports an unknown `--resume` target on stderr and exits. Spotting it
// is the only way to tell a poisoned session id from an ordinary crash.
const RESUME_MISSING = /no conversation found/i;
const cancelledThreads = new Set<string>();

// Stopping a turn and stopping the session are different intents, and they need
// different channels: cancelledThreads says "don't serve this turn" and is
// consumed by whoever serves it, while this counter says "this thread's startup
// has been superseded" and is only ever compared against a snapshot. A startup
// that sees the number move while it was awaiting has been called off. Nothing
// consumes it, so it cannot leak into a later turn the way a stale marker would.
const stopEpochs = new Map<string, number>();

function stopEpoch(sessionId: string): number {
  return stopEpochs.get(sessionId) ?? 0;
}

/** A session stop overtook a startup that was still in flight. */
class StartupStopped extends Error {
  constructor() {
    super("Claude Code startup was stopped");
  }
}

let resolveClaudeBinaryImpl: () => Promise<{ path: string }> =
  resolveClaudeBinary;

/** Test seam. */
export function setClaudeBinaryResolver(
  fn: () => Promise<{ path: string }>,
): void {
  resolveClaudeBinaryImpl = fn;
}

export async function sendClaudeTurn(input: SendTurnInput): Promise<void> {
  // Snapshotted before anything is awaited, and re-read after each wait below.
  // `cancelledThreads` alone cannot answer this: a stop tears the session down,
  // and the teardown clears that set — so a stop landing while startup was
  // finishing left nothing behind for the checks after it to find.
  const epoch = stopEpoch(input.sessionId);
  const stopped = () => stopEpoch(input.sessionId) !== epoch;
  let live: Live;
  try {
    live = await ensureLive(input);
  } catch (error) {
    cancelledThreads.delete(input.sessionId);
    if (error instanceof StartupStopped) return;
    throw error;
  }
  if (cancelledThreads.delete(input.sessionId)) return;
  // The window `ensureLive` cannot cover: the stop arrived after it had a
  // working child and before the prompt went out. Sending now would run a turn
  // the user had already called off.
  if (stopped()) return;

  live.onEvent = input.onEvent;
  live.runtimeMode = input.runtimeMode;
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      // Again here, because this may have waited behind an earlier turn — and
      // because the reset below clears `cancelled`, which is the only other
      // record that a stop happened.
      if (stopped()) return;
      live.cancelled = false;
      live.muteUpdates = false;
      try {
        await runTurn(live, input);
      } catch (error) {
        if (live.cancelled) return;
        throw error;
      }
    });
  await live.turns;
}

/** How long a `/compact` is waited for after a turn ended without its boundary (a 160k context took 72 s on the Mac). */
export const COMPACT_CONFIRM_MS = 180_000;
/** How often that wait looks. */
const COMPACT_CONFIRM_POLL_MS = 250;
/** The wait used, `COMPACT_CONFIRM_MS` but in tests (`__setClaudeCompactWaitForTests`). */
let compactConfirmWait = COMPACT_CONFIRM_MS;

/**
 * Waits until `live` has seen its compaction boundary (`compactionConfirmed`, set by
 * `handleLine` from `compactionFromSystem`), it is cancelled, or `limitMs` passes.
 * Called by `compactClaudeContext`.
 */
export async function compactionConfirmed(
  live: { compactionConfirmed: boolean; cancelled: boolean },
  limitMs: number,
  pollMs = COMPACT_CONFIRM_POLL_MS,
): Promise<boolean> {
  const until = Date.now() + limitMs;
  while (!live.compactionConfirmed && !live.cancelled && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return live.compactionConfirmed;
}

export async function compactClaudeContext(
  input: CompactContextInput,
): Promise<void> {
  const settingsKey = settingsKeyFor(input);
  let live = liveByThread.get(input.sessionId);
  if (!live || live.cwd !== input.cwd || live.settingsKey !== settingsKey) {
    try {
      live = await ensureLive(input);
    } catch (error) {
      if (error instanceof StartupStopped) return;
      throw error;
    }
  }
  if (cancelledThreads.delete(input.sessionId)) return;

  live.onEvent = input.onEvent;
  live.runtimeMode = input.runtimeMode;
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      live.cancelled = false;
      live.muteUpdates = false;
      live.manualCompaction = true;
      live.compactionConfirmed = false;
      try {
        await runTurn(live, {
          ...input,
          modelSettings: undefined,
          // Claude's own summary already sheds most raw tool output; this says
          // what must survive it (measured: same size, and the task was
          // remembered afterwards where a plain /compact lost it).
          text: `/compact ${COMPACT_KEEP_DROP}`,
          attachments: [],
          // Watchman's own command, not the owner's words (`session_events.rs`).
          promptParts: [{ origin: "automated:compaction" }],
        });
        // The turn that ended may be one still running when `/compact` was written, not the
        // compaction (the Mac, 2026-11-11: "did not confirm" at 20:22:03, Claude compacted at
        // 20:23:04, and believing it failed Watchman compacted again 4 minutes later for
        // nothing). Its boundary is waited for before it counts as failed.
        if (!live.compactionConfirmed) await compactionConfirmed(live, compactConfirmWait);
        if (!live.compactionConfirmed && !live.cancelled) {
          throw new Error("Claude Code did not confirm context compaction");
        }
      } catch (error) {
        if (live.cancelled) return;
        throw error;
      } finally {
        live.manualCompaction = false;
      }
    });
  await live.turns;
}

export async function steerClaudeTurn(input: SteerTurnInput): Promise<void> {
  const live = liveByThread.get(input.sessionId);
  if (!live?.activeTurn) throw new Error("No active turn to steer");

  const message = buildClaudeUserMessage({
    text: input.text,
    attachments: input.attachments,
    effort: input.modelSettings?.effort,
  });
  const content = (message.message as { content: unknown[] }).content;
  if (content.length === 0) return;

  await writeJson(input.sessionId, message, input.promptParts);
}

/**
 * Topic: live approval and question responder status
 * Reports whether a live pending Claude approval existed to receive the decision.
 */
export function respondClaudeApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
  decidedBy?: ApprovalDecider,
): boolean {
  const live = liveByThread.get(sessionId);
  const pending = live?.approvals.get(requestId);
  if (!pending) return false;
  pending.decidedBy = decidedBy;
  pending.resolve(decision);
  return true;
}

/**
 * Topic: live approval and question responder status
 * Reports whether a live pending Claude question existed to receive the reply.
 */
export function respondClaudeQuestion(
  sessionId: string,
  requestId: number,
  reply: UserQuestionReply,
  decidedBy?: ApprovalDecider,
): boolean {
  const live = liveByThread.get(sessionId);
  const pending = live?.questions.get(requestId);
  if (!pending) return false;
  pending.decidedBy = decidedBy;
  pending.resolve(reply);
  return true;
}

export async function cancelClaudeTurn(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live) {
    cancelledThreads.add(sessionId);
    return;
  }
  live.cancelled = true;
  live.muteUpdates = true;
  for (const [, pending] of live.approvals) pending.resolve("deny");
  live.approvals.clear();
  for (const [, pending] of live.questions)
    pending.resolve({ kind: "skipped" });
  live.questions.clear();
  // Stop means the whole run, including what Claude left going in the
  // background. Otherwise it finishes later and wakes Claude up again.
  for (const taskId of live.backgroundTasks.keys()) {
    await writeJson(
      sessionId,
      buildControlRequest(nextControlId(live), {
        subtype: "stop_task",
        task_id: taskId,
      }),
    ).catch(() => undefined);
  }
  await writeJson(
    sessionId,
    buildControlRequest(nextControlId(live), { subtype: "interrupt" }),
  ).catch(() => undefined);
  finishActiveTurn(live, [
    { type: "message.completed" },
    { type: "reasoning.completed" },
  ]);
}

/** How long a stop of one subagent waits for Claude Code to answer it. */
const STOP_TASK_ANSWER_MS = 5000;

/**
 * Stops ONE subagent (the Agent tool call `callId`) and leaves the lead and its
 * other subagents running: the CLI's own `stop_task` control request, the same
 * one a Stop sends for each background task, but for the task that call
 * started. It waits for the CLI's own answer to the request and says what it
 * was: stopped only when the CLI answered success; the CLI's error text when it
 * refused; and a plain "no answer" if it never replies. Nothing is called
 * stopped on the strength of the request having been written. The row settles
 * from the CLI's task update, as it does for any task that ends
 * (`handleAgentLifecycle`). Called by `registry.ts` stopHarnessTask, from the
 * composer's "which agents to stop" choice (`sessions/ui/StopAgentsDialog.tsx`).
 */
export async function stopClaudeTask(
  sessionId: string,
  callId: string,
  waitMs = STOP_TASK_ANSWER_MS,
): Promise<StopTaskResult> {
  const live = liveByThread.get(sessionId);
  if (!live) return { stopped: false, reason: "That chat is not running in Claude Code any more." };
  const task = [...live.agentTasks.values()].find((entry) => entry.toolUseId === callId);
  if (!task) return { stopped: false, reason: "That agent is not running any more." };
  const requestId = nextControlId(live);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answered = new Promise<StopTaskResult>((resolve) => {
    live.controlWaiters.set(requestId, (answer) =>
      resolve(
        answer.ok
          ? { stopped: true }
          : { stopped: false, reason: `Claude Code refused to stop it: ${answer.error ?? "no reason given"}` },
      ),
    );
    timer = setTimeout(
      () => resolve({ stopped: false, reason: "Claude Code did not answer the request to stop it." }),
      waitMs,
    );
  });
  try {
    await writeJson(
      sessionId,
      buildControlRequest(requestId, { subtype: "stop_task", task_id: task.taskId }),
    );
  } catch (error) {
    live.controlWaiters.delete(requestId);
    clearTimeout(timer);
    return {
      stopped: false,
      reason: `Could not send the stop to Claude Code: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  try {
    return await answered;
  } finally {
    clearTimeout(timer);
    live.controlWaiters.delete(requestId);
  }
}

export async function stopClaudeSession(sessionId: string): Promise<void> {
  // An explicit stop supersedes any startup still in flight for this thread,
  // including one that has not spawned its child yet and so has nothing here
  // to tear down.
  stopEpochs.set(sessionId, stopEpoch(sessionId) + 1);
  await teardownClaudeSession(sessionId);
}

/** The teardown half of a stop, without the intent. Internal callers respawn. */
async function teardownClaudeSession(sessionId: string): Promise<void> {
  cancelledThreads.delete(sessionId);
  const live = liveByThread.get(sessionId);
  liveByThread.delete(sessionId);
  if (live) {
    live.muteUpdates = true;
    for (const [, pending] of live.approvals) pending.resolve("deny");
    live.approvals.clear();
    for (const [, pending] of live.questions)
      pending.resolve({ kind: "skipped" });
    live.questions.clear();
    live.activeTurn = false;
    live.turnDone?.();
    live.turnDone = null;
    live.turnFailed = null;
    live.initDone?.();
    live.initDone = null;
  }
  unwatchChild(sessionId);
  await killChild(sessionId).catch(() => undefined);
}

export async function forgetClaudeSession(sessionId: string): Promise<void> {
  resumeByThread.delete(sessionId);
  tasksByThread.delete(sessionId);
  await stopClaudeSession(sessionId);
}

export function bindClaudeSession(
  threadId: string,
  providerSessionId: string,
  cwd: string,
  providerAccountId?: string,
): void {
  const sessionId = providerSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  resumeByThread.set(threadId, { sessionId, cwd, providerAccountId });
  // Task ids from another conversation mean nothing in this one.
  if (tasksByThread.get(threadId)?.providerSessionId !== sessionId) {
    tasksByThread.delete(threadId);
  }
}

/**
 * Seed the task map from a restored session's persisted panel. After an app
 * restart only the transcript survives, and a resumed conversation still
 * refers to its earlier task ids.
 */
export function restoreClaudeTaskLists(
  threadId: string,
  lists: TaskListMeta[],
): void {
  if (!threadId || tasksByThread.has(threadId)) return;
  // Only a list produced by the conversation bound to this thread applies.
  const providerSessionId = resumeByThread.get(threadId)?.sessionId;
  if (!providerSessionId) return;
  let items: TaskListItem[] = [];
  for (const entry of lists) {
    if (entry.key !== CLAUDE_TASKS_KEY) continue;
    if (entry.providerSessionId !== providerSessionId) continue;
    items = entry.items.filter((item) => item.id);
  }
  if (items.length === 0) return;
  tasksByThread.set(threadId, {
    providerSessionId,
    tasks: new Map(items.map((item) => [item.id!, { ...item }])),
  });
}

function matchesLiveConfig(
  existing: Live,
  cwd: string,
  settingsKey: string,
  planning: boolean,
): boolean {
  return (
    existing.cwd === cwd &&
    existing.settingsKey === settingsKey &&
    existing.planning === planning
  );
}

function resolveResumeBinding(input: HarnessSessionInput): {
  canResume: boolean;
  claudeSessionId: string;
  claudeTasks: Map<string, TaskListItem>;
  resumeSessionId?: string;
} {
  const resume = resumeByThread.get(input.sessionId);
  const canResume =
    resume != null &&
    resume.cwd === input.cwd &&
    sameProviderAccountId(resume.providerAccountId, input.providerAccountId);
  if (resume && !canResume) resumeByThread.delete(input.sessionId);
  const claudeSessionId =
    canResume && resume ? resume.sessionId : crypto.randomUUID();
  const retained = tasksByThread.get(input.sessionId);
  const claudeTasks =
    retained?.providerSessionId === claudeSessionId
      ? retained.tasks
      : new Map<string, TaskListItem>();
  tasksByThread.set(input.sessionId, {
    providerSessionId: claudeSessionId,
    tasks: claudeTasks,
  });
  return {
    canResume,
    claudeSessionId,
    claudeTasks,
    resumeSessionId: canResume ? resume?.sessionId : undefined,
  };
}

function createLiveState(
  input: HarnessSessionInput,
  claudeSessionId: string,
  settingsKey: string,
  planning: boolean,
  claudeTasks: Map<string, TaskListItem>,
): Live {
  return {
    cwd: input.cwd,
    claudeSessionId,
    providerAccountId: input.providerAccountId,
    runtimeMode: input.runtimeMode,
    planning,
    settingsKey,
    onEvent: input.onEvent,
    approvals: new Map(),
    questions: new Map(),
    visibleQuestionId: null,
    nextApprovalUiId: 1,
    nextControlId: 1,
    toolsByIndex: new Map(),
    toolsById: new Map(),
    agentTasks: new Map(),
    controlWaiters: new Map(),
    backgroundTasks: new Map(),
    backgroundRows: new Map(),
    awaitingResume: null,
    backgroundKey: "",
    taskNotes: [],
    claudeTasks,
    turnResultSeen: false,
    usageLimit: null,
    cancelled: false,
    muteUpdates: false,
    turns: Promise.resolve(),
    turnDone: null,
    turnFailed: null,
    turnEndPending: false,
    activeTurn: false,
    initDone: null,
    initialized: false,
    emittedAssistant: "",
    emittedReasoning: "",
    pendingAssistantBoundary: false,
    manualCompaction: false,
    compactionConfirmed: false,
    compactedThisTurn: false,
  };
}

function attachClaudeChildWatchers(
  sessionId: string,
  onEventFallback: (event: HarnessEvent) => void,
  liveRef: { current: Live | null },
  childExited: { current: boolean },
  resumeMissing: { current: boolean },
): void {
  watchChild(
    sessionId,
    (line) => {
      const current = liveRef.current;
      if (!current) return;
      handleLine(sessionId, current, line);
    },
    (code) => {
      childExited.current = true;
      liveByThread.delete(sessionId);
      const current = liveRef.current;
      if (!current?.muteUpdates) {
        (current?.onEvent ?? onEventFallback)({ type: "session.ended", code });
      }
      current?.turnFailed?.(new Error("Claude Code exited"));
      current?.initDone?.();
      if (current) {
        current.turnDone = null;
        current.turnFailed = null;
        current.initDone = null;
      }
    },
    (line) => {
      if (RESUME_MISSING.test(line)) resumeMissing.current = true;
      console.debug(`[watchman] claude stderr ${sessionId}`, line);
    },
  );
}

async function spawnClaudeProcess(
  input: HarnessSessionInput,
  path: string,
  launch: ReturnType<typeof launchOptions>,
  claudeSessionId: string,
  superseded: () => boolean,
): Promise<void> {
  try {
    await spawnChild(
      input.sessionId,
      path,
      buildClaudeSpawnArgs(launch),
      input.cwd,
      { provider: "claude", id: input.providerAccountId ?? "default" },
      "claude",
      // The chat's whole stream goes to the session event log where the desktop reads
      // it, whatever this window does with the lines (`session_events.rs`).
      { eventLog: { agent: "claude", providerSessionId: claudeSessionId } },
    );
  } catch (error) {
    // The host refuses to register a child whose session was torn down while it
    // forked. That is the stop doing its job, and it reached the user as
    // "Harness start was cancelled" — an error report for something they asked
    // for. The host also cancels for a newer spawn of the same session and for
    // quit, and those are not stops: hiding them would drop the turn silently.
    if (spawnWasCancelled(error) && superseded()) throw new StartupStopped();
    throw error;
  }

  // The stop that arrived while this was forking ran its teardown against a
  // thread that had no child yet, so this one has to be killed here. Checked
  // before anything is recorded, so no id is stored for a session being torn
  // down.
  if (superseded()) {
    await teardownClaudeSession(input.sessionId);
    throw new StartupStopped();
  }
}

async function initializeClaudeHandshake(
  sessionId: string,
  live: Live,
  childExited: { current: boolean },
  superseded: () => boolean,
): Promise<void> {
  await writeJson(
    sessionId,
    buildControlRequest(nextControlId(live), { subtype: "initialize" }),
  );
  await waitForInit(live, INIT_TIMEOUT_MS);
  // waitForInit resolves on a dead child and on timeout alike. A dead child
  // means startup failed — rejected `--resume`, failed auth, a crash — and
  // handing it back would surface as "Harness process is not running" on the
  // next write. So does a newer startup having taken the thread: its lines no
  // longer reach this Live, so it could never answer. A live child that still
  // owns the thread and is merely slow (a cold npm shim, a large transcript
  // to resume) keeps going, as it always has.
  if (
    !live.initialized &&
    (childExited.current || liveByThread.get(sessionId) !== live)
  ) {
    throw new Error("Claude Code did not start");
  }
  // The last wait of the startup, and so the last chance to notice: a stop
  // that arrived while the handshake was completing would otherwise be handed
  // a working child, and the caller would send its prompt into it.
  if (superseded()) {
    await teardownClaudeSession(sessionId);
    throw new StartupStopped();
  }
  live.onEvent({
    type: "session.providerBound",
    providerSessionId: live.claudeSessionId,
  });
  live.onEvent({ type: "session.started" });
}

async function recoverFailedStartup(opts: {
  input: HarnessSessionInput;
  live: Live;
  canResume: boolean;
  resumeMissing: boolean;
  retriedWithoutResume: boolean;
  superseded: () => boolean;
  error: unknown;
}): Promise<boolean> {
  const { input, live, canResume, resumeMissing, retriedWithoutResume } = opts;
  // A cancelled turn lands either on this Live or, if the child had already
  // gone, on the pending-cancel set. The teardown clears the latter, so read
  // both before it runs.
  const cancelled = live.cancelled || cancelledThreads.has(input.sessionId);
  // Bail out only if a *different* attempt now owns the thread — not merely
  // absent, which is the ordinary case: the child's own exit handler deletes
  // this entry on the way to this same catch. Everything a teardown reaches —
  // the child, the entry, the pending approvals — is keyed by session id, so
  // running it here against a thread a newer startup has since taken over
  // would tear down that startup's live turn instead of this one's wreckage.
  const owner = liveByThread.get(input.sessionId);
  if (owner && owner !== live) {
    // Not this attempt's to touch: `resumeByThread` was already overwritten by
    // whoever owns the thread now, and clearing it here would erase a binding
    // that belongs to them, not to this attempt's wreckage.
    throw opts.error instanceof StartupStopped
      ? opts.error
      : new StartupStopped();
  }
  await teardownClaudeSession(input.sessionId);
  // A conversation that never initialized was never written to disk either,
  // so the id recorded above would poison the next spawn the same way. The
  // retry below only runs when canResume held, so this never fires on it.
  if (!canResume) resumeByThread.delete(input.sessionId);
  // The session itself was stopped while this startup was in flight. Nothing
  // may be spawned on its behalf now, and the caller asked for the stop, so
  // it is not a failure to report either.
  if (opts.superseded()) throw new StartupStopped();
  if (!resumeMissing || !canResume || retriedWithoutResume) return false;
  // Claude no longer has the conversation we asked to resume. The stored id
  // would fail the same way on every later spawn, so drop it and start a
  // fresh conversation once rather than leaving the thread wedged forever.
  resumeByThread.delete(input.sessionId);
  // The retry serves the same turn the cancel was aimed at, so carry the
  // cancel over; otherwise the replacement child is handed the prompt the
  // user already called off.
  if (cancelled) cancelledThreads.add(input.sessionId);
  // The transcript still shows the old conversation, so say plainly that
  // Claude will not remember it.
  input.onEvent({
    type: "status",
    text: "Claude no longer has this conversation, so it continues in a new one without the earlier context.",
  });
  return true;
}

async function ensureLive(
  input: HarnessSessionInput,
  retriedWithoutResume = false,
): Promise<Live> {
  const settingsKey = settingsKeyFor(input);
  const planning = input.intent === "plan";
  const epoch = stopEpoch(input.sessionId);
  const superseded = () => stopEpoch(input.sessionId) !== epoch;
  const existing = liveByThread.get(input.sessionId);
  if (existing && matchesLiveConfig(existing, input.cwd, settingsKey, planning)) {
    existing.onEvent = input.onEvent;
    existing.runtimeMode = input.runtimeMode;
    return existing;
  }
  if (existing) {
    // Model and launch-setting changes require a fresh Claude process, but
    // they must resume the same provider conversation. Only a cwd change
    // invalidates the stored session because Claude sessions are cwd-bound.
    if (existing.cwd !== input.cwd) resumeByThread.delete(input.sessionId);
    await teardownClaudeSession(input.sessionId);
  }

  const { canResume, claudeSessionId, claudeTasks, resumeSessionId } =
    resolveResumeBinding(input);
  const { path } = await resolveClaudeBinaryImpl();
  if (superseded()) throw new StartupStopped();
  const launch = launchOptions(input, resumeSessionId, claudeSessionId);
  const live = createLiveState(
    input,
    claudeSessionId,
    settingsKey,
    planning,
    claudeTasks,
  );
  const liveRef: { current: Live | null } = { current: live };
  const resumeMissing = { current: false };
  const childExited = { current: false };

  attachClaudeChildWatchers(
    input.sessionId,
    input.onEvent,
    liveRef,
    childExited,
    resumeMissing,
  );
  await spawnClaudeProcess(input, path, launch, claudeSessionId, superseded);

  liveByThread.set(input.sessionId, live);
  resumeByThread.set(input.sessionId, {
    sessionId: claudeSessionId,
    cwd: input.cwd,
    providerAccountId: input.providerAccountId,
  });

  try {
    await initializeClaudeHandshake(
      input.sessionId,
      live,
      childExited,
      superseded,
    );
    return live;
  } catch (error) {
    const shouldRetry = await recoverFailedStartup({
      input,
      live,
      canResume,
      resumeMissing: resumeMissing.current,
      retriedWithoutResume,
      superseded,
      error,
    });
    if (shouldRetry) return ensureLive(input, true);
    throw error;
  }
}

/** Agent calls remembered across turns; the oldest are forgotten past this. */
const KEPT_AGENT_CALLS = 64;

/**
 * The calls a new turn starts from: the Agent calls of the earlier ones and nothing else. A
 * subagent that was left running goes on sending messages in later turns, each naming the
 * Agent call that started it (`parent_tool_use_id`), and `subagentParent` finds that call
 * here. With every call forgotten at the start of a turn, the parent of those messages was
 * gone and each call the subagent made after that was dropped without a row: the transcript
 * showed fewer tool calls than the stream made.
 */
function keepAgentCalls(live: Live): void {
  const agents = [...live.toolsById.values()]
    .filter((tool) => isAgentToolName(tool.name))
    .slice(-KEPT_AGENT_CALLS);
  live.toolsById.clear();
  for (const tool of agents) live.toolsById.set(tool.id, tool);
}

async function runTurn(live: Live, input: SendTurnInput): Promise<void> {
  const effort = input.modelSettings?.effort;
  const message = buildClaudeUserMessage({
    text: input.text,
    attachments: input.attachments,
    effort,
  });
  const content = (message.message as { content: unknown[] }).content;
  if (content.length === 0) return;

  live.emittedAssistant = "";
  live.emittedReasoning = "";
  live.pendingAssistantBoundary = false;
  live.toolsByIndex.clear();
  keepAgentCalls(live);
  live.agentTasks.clear();
  live.backgroundTasks.clear();
  live.backgroundRows.clear();
  clearAwaitingResume(live);
  live.backgroundKey = "";
  live.taskNotes = [];
  live.turnResultSeen = false;
  live.compactedThisTurn = false;

  const turnPromise = new Promise<void>((resolve, reject) => {
    live.turnDone = resolve;
    live.turnFailed = reject;
  });
  live.activeTurn = true;
  settlePendingTurn(live);

  try {
    await writeJson(input.sessionId, message, input.promptParts);
    settlePendingTurn(live);
    await turnPromise;
  } catch (error) {
    if (live.cancelled) return;
    live.onEvent({
      type: "session.error",
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    live.turnDone = null;
    live.turnFailed = null;
  }
}

function cancelControlWaiters(live: Live, cancelId: string): void {
  for (const [uiId, pending] of live.approvals) {
    if (pending.requestId === cancelId) {
      pending.resolve("cancelled");
      live.approvals.delete(uiId);
    }
  }
  for (const [uiId, pending] of live.questions) {
    if (pending.requestId === cancelId) {
      pending.resolve("cancelled");
      live.questions.delete(uiId);
    }
  }
}

function dispatchControlRequest(
  sessionId: string,
  live: Live,
  control: ClaudeControlRequest,
): void {
  const turn = live.turnDone;
  void handleControlRequest(sessionId, live, control).catch(
    (error: unknown) => {
      if (live.muteUpdates || live.turnDone !== turn) return;
      const failure =
        error instanceof Error ? error : new Error(String(error));
      if (live.turnFailed) {
        live.turnFailed(failure);
      } else {
        live.onEvent({ type: "session.error", message: failure.message });
      }
    },
  );
}

function rebindSessionFromLine(
  sessionId: string,
  live: Live,
  sessionIdFromLine: string,
): void {
  live.claudeSessionId = sessionIdFromLine;
  // A different conversation starts with its own task ids.
  live.claudeTasks = new Map();
  tasksByThread.set(sessionId, {
    providerSessionId: sessionIdFromLine,
    tasks: live.claudeTasks,
  });
  resumeByThread.set(sessionId, {
    sessionId: sessionIdFromLine,
    cwd: live.cwd,
    providerAccountId: live.providerAccountId,
  });
  live.onEvent({
    type: "session.providerBound",
    providerSessionId: sessionIdFromLine,
  });
}

function handleSystemInit(live: Live, rec: Record<string, unknown>): void {
  const subtype = stringField(rec, "subtype");
  if (subtype !== "init" && subtype !== "initialized") return;
  markInitialized(live);
  if (subtype === "init") noteClaudeTurnStarted(live);
  // The init names the model the main loop is on, before any assistant
  // message has arrived to say so.
  if (!isSubagentMessage(rec)) {
    live.model = stringField(rec, "model") ?? live.model;
  }
}

function handleSystemEvent(live: Live, rec: Record<string, unknown>): void {
  // Read outside the text check so the boundary's token counts are used
  // (compactClaudeContext throws when compactionConfirmed stays false). A
  // subagent's own compaction sizes the child's window, not this session's.
  const compaction = isSubagentMessage(rec) ? null : compactionFromSystem(rec);
  if (compaction) {
    live.compactionConfirmed = true;
    live.compactedThisTurn = true;
    // The boundary is the one place the CLI says how much the summary left
    // behind. Publishing it drops the ring to the real figure instead of
    // blanking it, and every reading this session holds describes the
    // conversation the summary replaced.
    if (compaction.postTokens) {
      live.onEvent({ type: "context", used: compaction.postTokens });
    } else {
      // Older builds send `pre_tokens` only. Nothing sizes what survived, so
      // retire the reading rather than leave the ring at its old height.
      live.onEvent({ type: "context", compacted: true });
    }
  }
  const text = statusTextFromSystem(rec);
  if (text) live.onEvent({ type: "status", text });
}

function dispatchLiveRecord(
  live: Live,
  type: string | undefined,
  rec: Record<string, unknown>,
): void {
  if (handleAgentLifecycle(live, rec)) return;
  switch (type) {
    case "tool_progress":
      handleToolProgress(live, rec);
      return;
    case "stream_event":
      if (!isSubagentMessage(rec)) noteClaudeTurnStarted(live);
      handleStreamEvent(live, rec);
      return;
    case "assistant":
      if (!isSubagentMessage(rec)) noteClaudeTurnStarted(live);
      handleAssistant(live, rec);
      return;
    case "user":
      handleUser(live, rec);
      return;
    case "result":
      handleResult(live, rec);
      return;
    case "rate_limit_event":
      live.usageLimit = usageLimitFromRateLimitEvent(rec);
      return;
    case "system":
      handleSystemEvent(live, rec);
      return;
  }
}

function handleLine(sessionId: string, live: Live, line: string): void {
  const rec = parseJsonLine(line);
  if (!rec) return;

  const type = stringField(rec, "type");
  if (type === "keep_alive") return;

  const cancelId = parseControlCancelId(rec);
  if (cancelId) {
    cancelControlWaiters(live, cancelId);
    return;
  }

  const control = parseControlRequest(rec);
  if (control) {
    dispatchControlRequest(sessionId, live, control);
    return;
  }

  if (live.muteUpdates) return;

  const sessionIdFromLine = sessionIdFromMessage(rec);
  if (sessionIdFromLine && sessionIdFromLine !== live.claudeSessionId) {
    rebindSessionFromLine(sessionId, live, sessionIdFromLine);
  }

  if (type === "system") handleSystemInit(live, rec);

  if (type === "control_response") {
    markInitialized(live);
    const answer = parseControlResponse(rec);
    if (answer) live.controlWaiters.get(answer.requestId)?.(answer);
    return;
  }

  if (live.manualCompaction && type !== "system" && type !== "result") {
    return;
  }

  dispatchLiveRecord(live, type, rec);
}

function agentModelPatch(
  toolName: string,
  input: Record<string, unknown>,
): { agentModel?: string } {
  const model = isAgentToolName(toolName) ? stringField(input, "model") : undefined;
  return model ? { agentModel: model } : {};
}

function handleStreamEvent(live: Live, rec: Record<string, unknown>): void {
  const subagent = isSubagentMessage(rec);
  const delta = streamDeltaFromEvent(rec);
  if (delta) {
    if (subagent) return;
    if (delta.kind === "assistant") {
      closePendingAssistantMessage(live);
      live.emittedAssistant = joinStreamText(live.emittedAssistant, delta.text);
      live.onEvent({ type: "message.delta", text: delta.text });
    } else {
      live.emittedReasoning = joinStreamText(live.emittedReasoning, delta.text);
      live.onEvent({ type: "reasoning.delta", text: delta.text });
    }
    return;
  }

  const started = toolStartFromEvent(rec);
  if (started) {
    if (subagent) {
      noteSubagentTool(live, rec, started.id, started.name, started.input);
      return;
    }
    const tool: InFlightTool = {
      id: started.id,
      name: started.name,
      input: started.input,
      partialJson: "",
      title: toolTitle(started.name, started.input),
    };
    if (started.index >= 0) live.toolsByIndex.set(started.index, tool);
    live.toolsById.set(started.id, tool);
    live.onEvent({
      type: "tool.started",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      ...agentModelPatch(tool.name, tool.input),
      status: isAgentToolName(tool.name) ? "in_progress" : "pending",
      preview: previewFromTool(tool.name, tool.input),
      ...explainField(tool.name, tool.input),
    });
    emitTaskListIfNeeded(live, tool.name, tool.input);
    return;
  }

  const jsonDelta = inputJsonDeltaFromEvent(rec);
  if (jsonDelta) {
    if (subagent) return;
    const tool = live.toolsByIndex.get(jsonDelta.index);
    if (!tool) return;
    tool.partialJson += jsonDelta.partial;
    const parsed = tryParseJsonRecord(tool.partialJson);
    if (!parsed) return;
    tool.input = parsed;
    tool.title = toolTitle(tool.name, parsed);
    live.onEvent({
      type: "tool.updated",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      ...agentModelPatch(tool.name, parsed),
      status: "pending",
      detail: summarizeToolRequest(tool.name, parsed),
      preview: previewFromTool(tool.name, parsed),
      ...explainField(tool.name, parsed),
    });
    emitTaskListIfNeeded(live, tool.name, parsed);
    return;
  }
}

function emitPlanIfExitPlanMode(
  live: Live,
  toolName: string,
  input: Record<string, unknown>,
): void {
  if (toolName !== "ExitPlanMode") return;
  const plan = extractExitPlanModePlan(input);
  if (plan) live.onEvent({ type: "plan", text: plan });
}

function reconcileAssistantToolUse(
  live: Live,
  use: { id: string; name: string; input: Record<string, unknown> },
): void {
  const streamed = live.toolsById.get(use.id);
  if (streamed) {
    // content_block_start often has an empty input. The input JSON delta may
    // never form a parseable object before the complete assistant snapshot.
    // Reconcile that snapshot instead of leaving the tool labelled "Shell".
    if (JSON.stringify(streamed.input) !== JSON.stringify(use.input)) {
      streamed.input = use.input;
      streamed.title = toolTitle(use.name, use.input);
      live.onEvent({
        type: "tool.updated",
        callId: streamed.id,
        title: streamed.title,
        kind: toolKindFromName(streamed.name),
        ...agentModelPatch(streamed.name, use.input),
        status: isAgentToolName(streamed.name) ? "in_progress" : "pending",
        preview: previewFromTool(streamed.name, use.input),
        ...explainField(streamed.name, use.input),
      });
      emitTaskListIfNeeded(live, streamed.name, use.input);
    }
    emitPlanIfExitPlanMode(live, use.name, use.input);
    return;
  }
  const tool: InFlightTool = {
    id: use.id,
    name: use.name,
    input: use.input,
    partialJson: "",
    title: toolTitle(use.name, use.input),
  };
  live.toolsById.set(use.id, tool);
  live.onEvent({
    type: "tool.started",
    callId: tool.id,
    title: tool.title,
    kind: toolKindFromName(tool.name),
    ...agentModelPatch(tool.name, tool.input),
    status: isAgentToolName(tool.name) ? "in_progress" : "pending",
    preview: previewFromTool(tool.name, tool.input),
    ...explainField(tool.name, tool.input),
  });
  emitPlanIfExitPlanMode(live, use.name, use.input);
  emitTaskListIfNeeded(live, tool.name, tool.input);
}

function handleAssistant(live: Live, rec: Record<string, unknown>): void {
  if (isSubagentMessage(rec)) {
    noteSubagentNarration(live, rec);
    for (const use of assistantToolUses(rec)) {
      noteSubagentTool(live, rec, use.id, use.name, use.input);
    }
    return;
  }

  const used = contextUsedFromAssistant(rec);
  if (used !== undefined) {
    // The boundary is written once the summary is materialised, so a reading
    // taken after it came from a request sent with the rebuilt conversation.
    // That re-arms the turn: its closing result can be trusted again.
    live.compactedThisTurn = false;
    live.onEvent({ type: "context", used });
  }
  // Whatever the CLI served, refusal fallbacks included, is the window the
  // level above was measured against.
  live.model = assistantModel(rec) ?? live.model;

  const snapshot = assistantTextBlocks(rec).join("");
  if (snapshot) closePendingAssistantMessage(live);
  const extra = snapshotRemainder(live.emittedAssistant, snapshot);
  if (extra) {
    live.emittedAssistant = joinStreamText(live.emittedAssistant, extra);
    live.onEvent({ type: "message.delta", text: extra });
  }

  for (const use of assistantToolUses(rec)) {
    reconcileAssistantToolUse(live, use);
  }

  // Each assistant record is one Claude message. Wait until the next message
  // begins to close its UI block, so a backgrounded turn stays visibly live.
  live.pendingAssistantBoundary = !!(snapshot || live.emittedAssistant);
  live.emittedAssistant = "";
  live.emittedReasoning = "";
}

function closePendingAssistantMessage(live: Live): void {
  if (!live.pendingAssistantBoundary) return;
  live.pendingAssistantBoundary = false;
  live.onEvent({ type: "message.completed" });
}

function handleUser(live: Live, rec: Record<string, unknown>): void {
  if (isSubagentMessage(rec)) {
    noteSubagentResults(live, rec);
    return;
  }
  for (const result of toolResultsFromUserMessage(rec)) {
    const tool = live.toolsById.get(result.toolUseId);
    if (!tool) continue;
    if (isAgentToolName(tool.name) && isBackgroundedAgentTool(live, tool.id)) {
      continue;
    }
    live.onEvent({
      type: "tool.updated",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      status: result.isError ? "failed" : "completed",
      detail: result.text || undefined,
      preview: previewFromTool(tool.name, tool.input, result.text),
    });
    if (
      !result.isError &&
      applyClaudeTaskTool(live.claudeTasks, tool.name, tool.input, result.text)
    ) {
      live.onEvent({
        type: "tasks.updated",
        key: CLAUDE_TASKS_KEY,
        // The map is the source of truth, so a TaskUpdate subject is a rename.
        authoritative: true,
        providerSessionId: live.claudeSessionId,
        items: [...live.claudeTasks.values()],
      });
    }
    // What a subagent hands back is the last thing it said, so it closes out
    // that agent's own trail rather than sitting on the parent row as detail.
    if (isAgentToolName(tool.name) && result.text.trim() && !result.isError) {
      live.onEvent({
        type: "agent.step",
        callId: tool.id,
        stepId: `${tool.id}:report`,
        kind: "message",
        text: result.text,
      });
    }
    if (isAgentToolName(tool.name)) settleInlineAgentTask(live, tool.id);
  }
}

/**
 * The log line for a turn whose level arrived with no window, which hides the
 * composer's ring (`ContextMeter.tsx`): the main loop's model it was matched by
 * and the ledger's names, so the cause is read, not guessed (2026-10-25: an
 * Opus session showed no ring and nothing said why). Null when nothing is missing.
 */
export function contextWindowUnknownDetail(
  context: { used?: number; window?: number } | undefined,
  rec: Record<string, unknown>,
  model: string | undefined,
): string | null {
  if (!context?.used || context.window) return null;
  const ledger = rec.modelUsage && typeof rec.modelUsage === "object" ? Object.keys(rec.modelUsage) : [];
  return `model=${model ?? "-"} ledger=${JSON.stringify(ledger)} used=${context.used}`;
}

function handleResult(live: Live, rec: Record<string, unknown>): void {
  if (isSubagentMessage(rec)) return;
  if (isReplayedTaskNotificationResult(rec)) {
    // A limit reported for the replay must not carry over to the real turn.
    live.usageLimit = null;
    return;
  }
  // A /compact result reports the summarizer call's usage, not the rebuilt
  // conversation level. The next real turn will provide the fresh reading.
  if (!live.manualCompaction) {
    const context = contextFromResult(rec, { model: live.model });
    // A level with no window hides the composer's ring (`ContextMeter.tsx`).
    // Logged with what decided it, so the cause is read, not guessed
    // (2026-10-25: an Opus session showed no ring and nothing said why).
    const unknownWindow = contextWindowUnknownDetail(context, rec, live.model);
    if (unknownWindow) appLog("claude.context_window_unknown", unknownWindow);
    if (context) {
      // A turn that compacted is the same case arriving without a request from
      // us: the summary was the last thing it did, so its result sizes the
      // conversation the summary replaced. Compaction does not change the
      // model, so the window is still worth taking.
      if (live.compactedThisTurn) {
        if (context.window) {
          live.onEvent({ type: "context", window: context.window });
        }
      } else {
        live.onEvent({ type: "context", ...context });
      }
    }
  }
  const metrics = turnMetricsFromResult(rec);
  if (metrics) live.onEvent({ type: "turn.metrics", ...metrics });

  const result = turnStatusFromResult(rec);
  if (result.status === "failed" && result.error && !live.cancelled) {
    live.onEvent({ type: "session.error", message: result.error });
  }
  // A refused window can still fall back to another model, so only a turn
  // that ended in error was stopped by it.
  const turnErrored = rec.is_error === true || result.status === "failed";
  const usageLimit = live.usageLimit ?? (isUsageLimitResult(rec) ? {} : null);
  live.usageLimit = null;
  if (usageLimit && turnErrored && !live.cancelled) {
    live.onEvent({ type: "usage.limited", ...usageLimit });
  }
  live.turnResultSeen = true;
  maybeFinishTurn(live);
  showBackgroundRows(live);
  syncBackgroundWait(live);
}

async function handleAskUserQuestionControl(
  sessionId: string,
  live: Live,
  control: ClaudeControlRequest,
  input: Record<string, unknown>,
): Promise<void> {
  const questions = questionsFromUnknown(input);
  const uiId = live.nextApprovalUiId++;
  const pending = waitQuestion(live, uiId, control.requestId, {
    type: "question.asked",
    requestId: uiId,
    title:
      questionPromptTitle(questions) || extractAskUserQuestionTitle(input),
    questions,
    callId: control.toolUseId,
  });
  const askedQuestion = live.questions.get(uiId);
  showNextQuestion(live);
  const outcome = await pending;
  const decision =
    outcome === "cancelled"
      ? "cancelled"
      : outcome.kind === "answered"
        ? "answered"
        : "skipped";
  live.onEvent({ type: "question.resolved", requestId: uiId, decision });
  showNextQuestion(live);
  if (outcome === "cancelled") return;
  const response =
    outcome.kind === "answered"
      ? {
          behavior: "allow",
          updatedInput: askUserQuestionAllowInput(input, outcome),
        }
      : {
          behavior: "deny",
          message: "User cancelled tool execution.",
        };
  await writeJson(
    sessionId,
    buildControlResponse(control.requestId, response),
    // The option chosen goes to the log with who chose it (the owner, or the proxy).
    askedQuestion?.decidedBy ? [{ origin: askedQuestion.decidedBy }] : undefined,
  );
}

async function handleExitPlanModeControl(
  sessionId: string,
  live: Live,
  control: ClaudeControlRequest,
  input: Record<string, unknown>,
): Promise<void> {
  const plan = extractExitPlanModePlan(input);
  if (plan) live.onEvent({ type: "plan", text: plan });
  await writeJson(
    sessionId,
    buildControlResponse(control.requestId, {
      behavior: "deny",
      message:
        "The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.",
    }),
  );
}

async function requestInteractiveApproval(
  sessionId: string,
  live: Live,
  control: ClaudeControlRequest,
  toolName: string,
  input: Record<string, unknown>,
): Promise<void> {
  const uiId = live.nextApprovalUiId++;
  const pending = waitApproval(live, uiId, control.requestId, input);
  // The executor ran, so the entry is there; it is gone once the answer lands.
  const asked = live.approvals.get(uiId);
  live.onEvent({
    type: "approval.requested",
    requestId: uiId,
    title: toolTitle(toolName, input),
    kind: toolKindFromName(toolName),
    callId: control.toolUseId,
    preview: previewFromTool(toolName, input),
  });
  const decision = await pending;
  live.onEvent({ type: "approval.resolved", requestId: uiId, decision });
  if (decision === "cancelled") return;
  await writeJson(
    sessionId,
    buildControlResponse(
      control.requestId,
      toClaudePermissionResult(decision, input),
    ),
    // The answer goes to the session event log with who gave it: the proxy counts as the
    // owner for memory, and says so. An answer nobody named is left unmarked.
    asked?.decidedBy ? [{ origin: asked.decidedBy }] : undefined,
  );
}

async function handleControlRequest(
  sessionId: string,
  live: Live,
  control: ClaudeControlRequest,
): Promise<void> {
  if (control.subtype !== "can_use_tool" && control.subtype !== "permission") {
    // An empty success would approve a request Watchman never read.
    await writeJson(
      sessionId,
      buildControlError(
        control.requestId,
        `Unsupported control request: ${control.subtype}`,
      ),
    );
    return;
  }

  const toolName = control.toolName ?? "tool";
  const input = control.input ?? {};

  if (live.cancelled || live.muteUpdates) {
    await writeJson(
      sessionId,
      buildControlResponse(
        control.requestId,
        toClaudePermissionResult("deny", input),
      ),
    ).catch(() => undefined);
    return;
  }

  if (toolName === "AskUserQuestion") {
    await handleAskUserQuestionControl(sessionId, live, control, input);
    return;
  }
  if (toolName === "ExitPlanMode") {
    await handleExitPlanModeControl(sessionId, live, control, input);
    return;
  }

  applyKnownToolInput(live, toolName, input, control.toolUseId);

  if (live.planning) {
    const kind = toolKindFromName(toolName);
    const decision = kind === "read" || kind === "search" ? "allow" : "deny";
    await writeJson(
      sessionId,
      buildControlResponse(
        control.requestId,
        toClaudePermissionResult(decision, input),
      ),
    );
    return;
  }

  if (live.runtimeMode === "full-access") {
    await writeJson(
      sessionId,
      buildControlResponse(
        control.requestId,
        toClaudePermissionResult("allow", input),
      ),
    );
    return;
  }

  await requestInteractiveApproval(sessionId, live, control, toolName, input);
}

function applyKnownToolInput(
  live: Live,
  toolName: string,
  input: Record<string, unknown>,
  callId?: string,
): void {
  if (!callId || Object.keys(input).length === 0) return;
  const existing = live.toolsById.get(callId);
  if (existing) {
    existing.input = input;
    existing.title = toolTitle(toolName, input);
  }
  live.onEvent({
    type: "tool.updated",
    callId,
    title: toolTitle(toolName, input),
    kind: toolKindFromName(toolName),
    status: "pending",
    preview: previewFromTool(toolName, input),
  });
}

function waitApproval(
  live: Live,
  uiId: number,
  requestId: string,
  input: Record<string, unknown>,
): Promise<ApprovalOutcome> {
  return new Promise<ApprovalOutcome>((resolve) => {
    live.approvals.set(uiId, { requestId, input, resolve });
  }).finally(() => {
    live.approvals.delete(uiId);
  });
}

function waitQuestion(
  live: Live,
  uiId: number,
  requestId: string,
  event: Extract<HarnessEvent, { type: "question.asked" }>,
): Promise<UserQuestionReply | "cancelled"> {
  return new Promise<UserQuestionReply | "cancelled">((resolve) => {
    live.questions.set(uiId, { requestId, event, resolve });
  }).finally(() => {
    live.questions.delete(uiId);
  });
}

function showNextQuestion(live: Live): void {
  if (live.muteUpdates || live.cancelled) return;
  if (
    live.visibleQuestionId !== null &&
    live.questions.has(live.visibleQuestionId)
  )
    return;
  const next = live.questions.entries().next().value;
  live.visibleQuestionId = next?.[0] ?? null;
  if (next) live.onEvent(next[1].event);
}

function emitTaskListIfNeeded(
  live: Live,
  toolName: string,
  input: Record<string, unknown>,
): void {
  if (!isTodoTool(toolName)) return;
  const items = taskListFromTodos(input);
  if (items) live.onEvent({ type: "tasks.updated", items });
}

function markInitialized(live: Live): void {
  if (live.initialized) return;
  live.initialized = true;
  live.initDone?.();
  live.initDone = null;
}

function waitForInit(live: Live, timeoutMs: number): Promise<void> {
  if (live.initialized) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      live.initDone = null;
      resolve();
    }, timeoutMs);
    live.initDone = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

function nextControlId(live: Live): string {
  live.nextControlId += 1;
  return `watchman_${live.nextControlId}`;
}

function writeJson(
  sessionId: string,
  payload: Record<string, unknown>,
  origin?: PromptPart[],
): Promise<void> {
  const line = JSON.stringify(payload);
  return origin ? writeChild(sessionId, line, origin) : writeChild(sessionId, line);
}

function settingsKeyFor(input: HarnessSessionInput): string {
  return `${input.providerAccountId ?? "default"}:${claudeSettingsKey({
    model: nativeModelId(input.model),
    effort: input.modelSettings?.effort,
    fast: input.modelSettings?.fast,
    thinking: input.modelSettings?.thinking,
    context: input.modelSettings?.context,
    runtimeMode: input.runtimeMode,
    hooks: loadClaudeHooks(),
  })}`;
}

function launchOptions(
  input: HarnessSessionInput,
  resume: string | undefined,
  sessionId: string,
): {
  model?: string;
  effort?: string;
  permissionMode?: ReturnType<typeof runtimeModeToPermission>;
  resume?: string;
  sessionId?: string;
  settings?: ClaudeCliSettings;
} {
  const native = nativeModelId(input.model);
  const effortRaw = input.modelSettings?.effort;
  const context = input.modelSettings?.context;
  const settings: ClaudeCliSettings = {};
  if (input.modelSettings?.thinking === "true") {
    settings.alwaysThinkingEnabled = true;
  }
  if (input.modelSettings?.fast === "true") {
    settings.fastMode = true;
  }
  if (isClaudeUltracodeEffort(effortRaw)) {
    settings.ultracode = true;
  }
  if (!loadClaudeHooks()) {
    settings.disableAllHooks = true;
  }
  // Settings › Providers › Subagents: on or off, and their model.
  Object.assign(settings, claudeSubagentSettings(loadSubagentPref("claude")));
  return {
    model: resolveClaudeApiModelId(native, context),
    effort: normalizeClaudeCliEffort(effortRaw, native),
    permissionMode:
      input.intent === "plan"
        ? "plan"
        : runtimeModeToPermission(input.runtimeMode),
    resume,
    sessionId: resume ? undefined : sessionId,
    settings: Object.keys(settings).length > 0 ? settings : undefined,
  };
}

/** Exported for tests. */
/** Tests wait this long for a late compaction boundary instead of `COMPACT_CONFIRM_MS`. */
export function __setClaudeCompactWaitForTests(ms: number): void {
  compactConfirmWait = ms;
}

export function __claudeTestReset(): void {
  compactConfirmWait = COMPACT_CONFIRM_MS;
  liveByThread.clear();
  resumeByThread.clear();
  tasksByThread.clear();
  cancelledThreads.clear();
  stopEpochs.clear();
}
