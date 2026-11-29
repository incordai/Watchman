// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { nativeModelId } from "../../../../features/sessions/model/models";
import { sameProviderAccountId } from "../../../../features/providers/model/providerAccounts";
import { codexSubagentArgs, loadSubagentPref } from "../../../../features/providers/model/subagentPrefs";
import {
  exhaustedWindowResetAt,
  parseCodexRateLimits,
} from "../../../../features/providers/model/rateLimits";
import type { RuntimeMode } from "../../../../features/sessions/model/session";
import {
  questionPromptTitle,
  type UserQuestion,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";
import {
  killChild,
  resolveCodexBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../core/child";
import {
  addCodexTurnUsage,
  asRecord,
  buildThreadStartParams,
  buildTurnStartParams,
  buildTurnSteerParams,
  childTurnChange,
  isRecoverableThreadResumeError,
  mapApprovalRequest,
  codexSubagentStates,
  codexSubagentThreadIds,
  mapCodexNotification,
  mapCodexSubagentSteps,
  stringField,
  toCodexApprovalDecision,
  type CodexApprovalKind,
  type CodexTurnUsage,
} from "./codexProtocol";
import { JsonRpcClient, type JsonRpcId } from "../../core/jsonRpc";
import { deleteGeneratedImages, saveGeneratedImage } from "../../../../platform/tauri/fs";
import {
  codexAsyncQuestions,
  codexQuestions,
  codexQuestionResponse,
} from "./codexQuestions";
import { codexMcpConfirmation } from "./codexElicitation";
import { backgroundCommandRows, noteCommandItem, type OpenCommands } from "./codexBackgroundJobs";
import { snapshotRemainder } from "../../core/streamText";
import { noteDecidedBy, takeDecidedBy } from "../../core/decidedBy";
import type {
  ApprovalDecider,
  ApprovalDecision,
  CompactContextInput,
  HarnessEvent,
  HarnessSessionInput,
  RewindLastTurnInput,
  RewindLastTurnResult,
  SendTurnInput,
  SteerTurnInput,
  StopTaskResult,
} from "../../core/types";

type ApprovalOutcome = ApprovalDecision | "cancelled";

type PendingApproval = {
  rpcId: JsonRpcId;
  threadId: string;
  kind: CodexApprovalKind;
  resolve: (decision: ApprovalOutcome) => void;
};

type PendingQuestion = {
  rpcId: JsonRpcId;
  threadId: string;
  event: Extract<HarnessEvent, { type: "question.asked" }>;
  isBlocking: boolean;
  timer?: ReturnType<typeof setTimeout>;
  resolve: (reply: UserQuestionReply | "cancelled") => void;
};

// Match Codex's non-blocking question policy: a minute of grace, then a
// minute of countdown. Interaction keeps the question open for the user.
const QUESTION_AUTO_RESOLVE_MS = 120_000;

type Live = {
  rpc: JsonRpcClient;
  threadId: string;
  cwd: string;
  providerAccountId?: string;
  /** Thread-level network policy used when this app-server opened the thread. */
  controlsAgents: boolean;
  runtimeMode: RuntimeMode;
  planning: boolean;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, PendingApproval>;
  questions: Map<number, PendingQuestion>;
  visibleQuestionId: number | null;
  nextApprovalUiId: number;
  cancelled: boolean;
  muteUpdates: boolean;
  activeTurnId: string | null;
  turns: Promise<void>;
  /** Resolves when the current turn completes (or is cancelled). */
  turnDone: (() => void) | null;
  turnFailed: ((error: Error) => void) | null;
  /** turn/completed arrived before runTurn registered turnDone. */
  turnEndPending: boolean;
  /** Completed snapshots describe one item, not all text in the turn. */
  emittedAssistantByItem: Map<string, string>;
  emittedReasoningByItem: Map<string, string>;
  emittedGeneratedImages: Set<string>;
  /** agentMessage items whose async questions already raised a card this turn. */
  askedItems: Set<string>;
  turnGeneration: number;
  notificationQueue: Promise<void> | null;
  /** Child thread id -> the agent tool row that spawned it. */
  subagentThreads: Map<string, string>;
  /** Child thread id -> its turn running now (its own `turn/started`), which `stopCodexTask` interrupts. */
  subagentTurns: Map<string, string>;
  /** Child notifications that arrived before their row was known. */
  pendingSubagent: Map<string, Array<{ method: string; params: unknown }>>;
  /** Agent rows still running, by call id, with the name to settle them under. */
  openAgentRows: Map<string, string>;
  /** Commands still running with a process of their own: background jobs once the turn ends (`codexBackgroundJobs.ts`). */
  openCommands: OpenCommands;
  /** Latest rate-limit windows by limit id, merged from sparse updates. */
  rateLimits: Map<string, Record<string, unknown>>;
  /** The active turn failed on a spent usage limit. */
  usageLimited: boolean;
  turnUsage: CodexTurnUsage;
};

function trackNotificationQueue(
  live: Live,
  queued: Promise<void>,
): void {
  live.notificationQueue = queued;
  void queued.then(() => {
    if (live.notificationQueue === queued) live.notificationQueue = null;
  });
}

type Resume = {
  threadId: string;
  cwd: string;
  providerAccountId?: string;
};

const liveByThread = new Map<string, Live>();
const resumeByThread = new Map<string, Resume>();
const cancelledThreads = new Set<string>();

let resolveCodexBinaryImpl: () => Promise<{ path: string }> =
  resolveCodexBinary;

/** Test seam. */
export function setCodexBinaryResolver(
  fn: () => Promise<{ path: string }>,
): void {
  resolveCodexBinaryImpl = fn;
}

export async function sendCodexTurn(input: SendTurnInput): Promise<void> {
  let live: Live;
  try {
    live = await ensureLive(input);
  } catch (error) {
    cancelledThreads.delete(input.sessionId);
    throw error;
  }
  if (cancelledThreads.delete(input.sessionId)) return;

  live.onEvent = input.onEvent;
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      live.runtimeMode = input.runtimeMode;
      live.planning = input.intent === "plan";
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

export async function compactCodexContext(
  input: CompactContextInput,
): Promise<void> {
  let live: Live;
  try {
    live = await ensureLive(input);
  } catch (error) {
    cancelledThreads.delete(input.sessionId);
    throw error;
  }
  if (cancelledThreads.delete(input.sessionId)) return;

  live.onEvent = input.onEvent;
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      live.cancelled = false;
      live.muteUpdates = false;
      try {
        await runCompaction(live);
      } catch (error) {
        if (live.cancelled) return;
        throw error;
      }
    });
  await live.turns;
}

export async function rewindCodexLastTurn(
  input: RewindLastTurnInput,
): Promise<RewindLastTurnResult> {
  let live: Live;
  try {
    live = await ensureLive(input);
  } catch (error) {
    cancelledThreads.delete(input.sessionId);
    throw error;
  }
  if (cancelledThreads.delete(input.sessionId)) return { submitted: false };

  live.onEvent = input.onEvent;
  await live.turns;
  if (live.activeTurnId) {
    throw new Error("Stop the current turn before editing the last message");
  }

  const beforeTurnId = await lastUserTurnId(live, input.providerTurnId);
  await live.rpc.request("thread/revert", {
    threadId: live.threadId,
    beforeTurnId,
  });
  return { submitted: false };
}

async function lastUserTurnId(
  live: Live,
  providerTurnId?: string,
): Promise<string> {
  const exact = providerTurnId?.trim();
  if (exact) return exact;

  const page = await live.rpc.request<{ data?: unknown[] }>(
    "thread/turns/list",
    {
      threadId: live.threadId,
      limit: 100,
      sortDirection: "desc",
      itemsView: "summary",
    },
  );
  const turns = Array.isArray(page.data) ? page.data : [];
  const userTurn = turns.find((candidate) => {
    const turn = asRecord(candidate);
    return (
      Array.isArray(turn?.items) &&
      turn.items.some(
        (item) => stringField(asRecord(item), "type") === "userMessage",
      )
    );
  });
  const latest = asRecord(userTurn);
  const turnId = stringField(latest, "id");
  if (!turnId) throw new Error("Codex did not expose a user turn id to edit");
  return turnId;
}

export async function steerCodexTurn(input: SteerTurnInput): Promise<void> {
  const live = liveByThread.get(input.sessionId);
  if (!live) throw new Error("No active Codex session");
  const turnId = live.activeTurnId;
  if (!turnId) throw new Error("No active turn to steer");

  const params = buildTurnSteerParams({
    threadId: live.threadId,
    expectedTurnId: turnId,
    prompt: input.text.trim() || undefined,
    attachments: input.attachments,
  });
  if (
    !params.input ||
    (Array.isArray(params.input) && params.input.length === 0)
  ) {
    return;
  }

  await live.rpc.request("turn/steer", params, 0, input.promptParts);
  live.onEvent({ type: "turn.started", providerTurnId: turnId });
}

/**
 * Topic: live approval and question responder status
 * Reports whether a live pending Codex approval existed to receive the decision.
 */
export function respondCodexApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
  decidedBy?: ApprovalDecider,
): boolean {
  const live = liveByThread.get(sessionId);
  const pending = live?.approvals.get(requestId);
  if (!live || !pending) return false;
  noteDecidedBy(live, requestId, decidedBy);
  pending.resolve(decision);
  return true;
}

/**
 * Topic: live approval and question responder status
 * Reports whether a live pending Codex question existed to receive the reply.
 */
export function respondCodexQuestion(
  sessionId: string,
  requestId: number,
  reply: UserQuestionReply,
  decidedBy?: ApprovalDecider,
): boolean {
  const live = liveByThread.get(sessionId);
  const pending = live?.questions.get(requestId);
  if (!live || !pending) return false;
  noteDecidedBy(live, requestId, decidedBy);
  pending.resolve(reply);
  return true;
}

export function keepCodexQuestionOpen(
  sessionId: string,
  requestId: number,
): void {
  const live = liveByThread.get(sessionId);
  const pending = live?.questions.get(requestId);
  if (!live || !pending || pending.timer === undefined) return;
  clearTimeout(pending.timer);
  pending.timer = undefined;
  live.onEvent({ type: "question.updated", requestId });
}

function clearServerRequests(live: Live): void {
  for (const pending of live.approvals.values()) pending.resolve("cancelled");
  for (const pending of live.questions.values()) {
    clearTimeout(pending.timer);
    pending.resolve("cancelled");
  }
  live.approvals.clear();
  live.questions.clear();
  live.visibleQuestionId = null;
}

function showNextQuestion(live: Live): void {
  if (
    live.visibleQuestionId !== null &&
    live.questions.has(live.visibleQuestionId)
  )
    return;
  const next = live.questions.entries().next().value;
  live.visibleQuestionId = next?.[0] ?? null;
  if (next) {
    const pending = next[1];
    if (!pending.isBlocking) {
      pending.event.autoResolveAt = Date.now() + QUESTION_AUTO_RESOLVE_MS;
      pending.timer = setTimeout(
        () => pending.resolve({ kind: "skipped" }),
        QUESTION_AUTO_RESOLVE_MS,
      );
    }
    live.onEvent(pending.event);
  }
}

export async function cancelCodexTurn(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live) {
    cancelledThreads.add(sessionId);
    return;
  }
  live.cancelled = true;
  live.muteUpdates = true;
  clearServerRequests(live);
  const turnId = live.activeTurnId;
  if (turnId) {
    await live.rpc
      .request("turn/interrupt", {
        threadId: live.threadId,
        turnId,
      })
      .catch(() => undefined);
  }
  finishActiveTurn(live, [
    { type: "message.completed" },
    { type: "reasoning.completed" },
  ]);
}

/**
 * Stops ONE subagent of the turn, its lead going on (parity row 23): `turn/interrupt` on the child thread's own
 * running turn, for each child thread the agent row `callId` spawned. Probed on codex-cli 0.167: the child's turn
 * ends `interrupted`; the lead's own `wait` on it did not return within 290 s in that probe, so the lead may sit
 * waiting until its own wait gives up or the owner stops the lead.
 */
export async function stopCodexTask(sessionId: string, callId: string): Promise<StopTaskResult> {
  const live = liveByThread.get(sessionId);
  if (!live) return { stopped: false, reason: "That chat is not running in Codex any more." };
  const running = [...live.subagentThreads]
    .filter(([, owner]) => owner === callId)
    .map(([threadId]) => ({ threadId, turnId: live.subagentTurns.get(threadId) }))
    .filter((child): child is { threadId: string; turnId: string } => !!child.turnId);
  if (!running.length) return { stopped: false, reason: "That agent is not running any more." };
  try {
    await Promise.all(running.map((child) => live.rpc.request("turn/interrupt", child)));
  } catch (error) {
    return { stopped: false, reason: `Codex refused to stop it: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { stopped: true };
}

export async function stopCodexSession(sessionId: string): Promise<void> {
  cancelledThreads.delete(sessionId);
  const live = liveByThread.get(sessionId);
  liveByThread.delete(sessionId);
  if (live) {
    live.muteUpdates = true;
    live.turnGeneration += 1;
    clearServerRequests(live);
    live.turnDone?.();
    live.turnDone = null;
    live.turnFailed = null;
    live.rpc.close();
  }
  unwatchChild(sessionId);
  await killChild(sessionId).catch(() => undefined);
}

export async function forgetCodexSession(sessionId: string): Promise<void> {
  resumeByThread.delete(sessionId);
  await stopCodexSession(sessionId);
}

export function bindCodexSession(
  threadId: string,
  providerSessionId: string,
  cwd: string,
  providerAccountId?: string,
): void {
  const providerThreadId = providerSessionId.trim();
  if (!threadId || !providerThreadId || !cwd.trim()) return;
  resumeByThread.set(threadId, {
    threadId: providerThreadId,
    cwd,
    providerAccountId,
  });
}

async function reuseOrStopExistingLive(
  input: HarnessSessionInput,
  controlsAgents: boolean,
): Promise<Live | null> {
  const existing = liveByThread.get(input.sessionId);
  if (!existing) return null;
  const sameScope =
    existing.cwd === input.cwd &&
    sameProviderAccountId(existing.providerAccountId, input.providerAccountId);
  if (sameScope && existing.controlsAgents === controlsAgents) {
    existing.onEvent = input.onEvent;
    return existing;
  }
  // Codex may retain the thread's sandbox network policy across turns.
  // Switch it when this session gains /operator access or loses agent
  // control, so its local CLI socket matches the current policy.
  if (!sameScope) {
    resumeByThread.delete(input.sessionId);
  }
  await stopCodexSession(input.sessionId);
  return null;
}

function takeValidResume(input: HarnessSessionInput): {
  threadId: string;
  cwd: string;
  providerAccountId?: string;
} | null {
  const resume = resumeByThread.get(input.sessionId);
  if (!resume) return null;
  const valid =
    resume.cwd === input.cwd &&
    sameProviderAccountId(resume.providerAccountId, input.providerAccountId);
  if (!valid) {
    resumeByThread.delete(input.sessionId);
    return null;
  }
  return resume;
}

function dispatchRpcNotification(
  liveRef: { current: Live | null },
  method: string,
  params: unknown,
): void {
  const live = liveRef.current;
  if (!live || live.muteUpdates) return;
  if (live.notificationQueue) {
    const turnGeneration = live.turnGeneration;
    const queued = live.notificationQueue
      .catch(() => undefined)
      .then(() => {
        if (
          live.muteUpdates ||
          live.cancelled ||
          turnGeneration !== live.turnGeneration
        ) {
          return;
        }
        return handleNotification(live, method, params);
      });
    trackNotificationQueue(live, queued.catch(() => undefined));
    return;
  }
  const result = handleNotification(live, method, params);
  if (!result) return;
  trackNotificationQueue(live, result.catch(() => undefined));
}

function dispatchRpcRequest(
  rpc: JsonRpcClient,
  input: HarnessSessionInput,
  liveRef: { current: Live | null },
  id: JsonRpcId,
  method: string,
  params: unknown,
): void {
  const live = liveRef.current;
  const turn = live?.turnDone;
  // The external clock can be requested before thread/start or resume
  // returns, so it must not depend on the live session being bound.
  const response =
    method === "currentTime/read"
      ? rpc.respond(id, { currentTimeAt: Math.floor(Date.now() / 1000) })
      : live
        ? handleServerRequest(live, id, method, params)
        : // Unanswered, app-server would wait on this request forever.
          rpc.respondError(id, {
            code: -32601,
            message: `Unsupported method: ${method}`,
          });
  void response?.catch((error: unknown) => {
    if (live?.muteUpdates || (live && live.turnDone !== turn)) return;
    const failure = error instanceof Error ? error : new Error(String(error));
    if (live?.turnFailed) {
      live.turnFailed(failure);
    } else {
      (live?.onEvent ?? input.onEvent)({
        type: "session.error",
        message: failure.message,
      });
    }
  });
}

function attachCodexChildWatcher(
  input: HarnessSessionInput,
  rpc: JsonRpcClient,
  liveRef: { current: Live | null },
): void {
  watchChild(
    input.sessionId,
    (line) => rpc.pushLine(line),
    (code) => {
      rpc.close(new Error("Codex app-server exited"));
      liveByThread.delete(input.sessionId);
      const live = liveRef.current;
      if (!live?.muteUpdates) {
        (live?.onEvent ?? input.onEvent)({ type: "session.ended", code });
      }
      live?.turnFailed?.(new Error("Codex app-server exited"));
      if (live) {
        clearServerRequests(live);
        live.turnDone = null;
        live.turnFailed = null;
      }
    },
  );
}

async function initializeAndOpenCodexThread(
  rpc: JsonRpcClient,
  input: HarnessSessionInput,
  resumeThreadId: string | undefined,
): Promise<{ threadId: string; didResume: boolean }> {
  await rpc.request("initialize", {
    clientInfo: { name: "watchman", title: "Watchman", version: "0.1.0" },
    capabilities: {
      // Required by collaborationMode (including Plan); currentTime/read is
      // handled above even while the thread is starting or resuming.
      experimentalApi: true,
    },
  });
  await rpc.notify("initialized", undefined);

  const startParams = buildThreadStartParams({
    cwd: input.cwd,
    runtimeMode: input.runtimeMode,
    controlsAgents: input.controlsAgents,
    model: nativeModelId(input.model),
    serviceTier: input.modelSettings?.serviceTier,
  });

  if (resumeThreadId) {
    try {
      const opened = await rpc.request<{ thread?: { id?: string } }>(
        "thread/resume",
        { threadId: resumeThreadId, ...startParams },
      );
      return {
        threadId: opened.thread?.id ?? resumeThreadId,
        didResume: true,
      };
    } catch (error) {
      if (!isRecoverableThreadResumeError(error)) throw error;
    }
  }

  const opened = await rpc.request<{ thread?: { id?: string } }>(
    "thread/start",
    startParams,
  );
  const threadId = opened.thread?.id?.trim();
  if (!threadId) throw new Error("Codex did not return a thread id");
  return { threadId, didResume: false };
}

function createLiveCodexState(
  rpc: JsonRpcClient,
  input: HarnessSessionInput,
  threadId: string,
  didResume: boolean,
  controlsAgents: boolean,
): Live {
  return {
    rpc,
    threadId,
    cwd: input.cwd,
    providerAccountId: input.providerAccountId,
    controlsAgents,
    runtimeMode: input.runtimeMode,
    planning: input.intent === "plan",
    onEvent: input.onEvent,
    approvals: new Map(),
    questions: new Map(),
    visibleQuestionId: null,
    nextApprovalUiId: 1,
    cancelled: false,
    muteUpdates: didResume,
    activeTurnId: null,
    turns: Promise.resolve(),
    turnDone: null,
    turnFailed: null,
    turnEndPending: false,
    emittedAssistantByItem: new Map(),
    emittedReasoningByItem: new Map(),
    emittedGeneratedImages: new Set(),
    askedItems: new Set(),
    turnGeneration: 0,
    notificationQueue: null,
    subagentThreads: new Map(),
    subagentTurns: new Map(),
    pendingSubagent: new Map(),
    openAgentRows: new Map(),
    openCommands: new Map(),
    rateLimits: new Map(),
    usageLimited: false,
    turnUsage: { turn: {} },
  };
}

async function ensureLive(input: HarnessSessionInput): Promise<Live> {
  const controlsAgents = input.controlsAgents === true;
  const reused = await reuseOrStopExistingLive(input, controlsAgents);
  if (reused) return reused;

  const resume = takeValidResume(input);
  const { path } = await resolveCodexBinaryImpl();
  const liveRef: { current: Live | null } = { current: null };

  const rpc: JsonRpcClient = new JsonRpcClient(
    input.sessionId,
    {
      onNotification: (method, params) =>
        dispatchRpcNotification(liveRef, method, params),
      onRequest: (id, method, params) =>
        dispatchRpcRequest(rpc, input, liveRef, id, method, params),
    },
    { includeJsonrpc: false, label: "codex" },
  );

  attachCodexChildWatcher(input, rpc, liveRef);

  await spawnChild(
    input.sessionId,
    path,
    // Settings › Providers › Subagents, as Codex's own overrides.
    [...codexSubagentArgs(loadSubagentPref("codex")), "app-server"],
    input.cwd,
    { provider: "codex", id: input.providerAccountId ?? "default" },
    "codex",
    // The chat's whole stream goes to the session event log where the desktop reads it
    // (`session_events.rs`). The thread id is learned from the answer to thread/start or
    // thread/resume, so only a resumed thread is named now.
    {
      eventLog: {
        agent: "codex",
        ...(resume ? { providerSessionId: resume.threadId } : {}),
      },
    },
  );

  try {
    const { threadId, didResume } = await initializeAndOpenCodexThread(
      rpc,
      input,
      resume?.threadId,
    );
    const live = createLiveCodexState(
      rpc,
      input,
      threadId,
      didResume,
      controlsAgents,
    );
    liveRef.current = live;
    liveByThread.set(input.sessionId, live);
    resumeByThread.set(input.sessionId, {
      threadId,
      cwd: input.cwd,
      providerAccountId: input.providerAccountId,
    });
    live.onEvent({
      type: "session.providerBound",
      providerSessionId: threadId,
    });
    live.onEvent({ type: "session.started" });
    return live;
  } catch (error) {
    rpc.close(error instanceof Error ? error : new Error(String(error)));
    await stopCodexSession(input.sessionId);
    throw error;
  }
}

async function runTurn(live: Live, input: SendTurnInput): Promise<void> {
  const model = nativeModelId(input.model);
  const effort = input.modelSettings?.reasoningEffort;
  const serviceTier = input.modelSettings?.serviceTier;

  const params = buildTurnStartParams({
    threadId: live.threadId,
    runtimeMode: input.runtimeMode,
    controlsAgents: input.controlsAgents,
    prompt: input.text.trim() || undefined,
    attachments: input.attachments,
    model,
    effort,
    serviceTier,
    intent: input.intent,
  });

  if (Array.isArray(params.input) && params.input.length === 0) {
    return;
  }

  live.emittedAssistantByItem.clear();
  live.emittedReasoningByItem.clear();
  live.emittedGeneratedImages.clear();
  live.askedItems.clear();
  live.turnUsage.turn = {};
  live.turnGeneration += 1;

  const turnPromise = new Promise<void>((resolve, reject) => {
    live.turnDone = resolve;
    live.turnFailed = reject;
  });
  settlePendingTurn(live);

  try {
    // Who wrote the prompt goes to the session event log with the write
    // (`session_events.rs`); Codex does not echo it as a prompt.
    const response = await live.rpc.request<{ turn?: { id?: string } }>(
      "turn/start",
      params,
      0,
      input.promptParts,
    );
    input.onAccepted?.();
    const turnId = response.turn?.id ?? live.activeTurnId;
    // turn/completed can arrive before turn/start returns; don't resurrect a
    // finished turn's id after finishActiveTurn cleared activeTurnId.
    if (turnId && live.turnDone) {
      live.activeTurnId = live.activeTurnId ?? turnId;
      live.onEvent({ type: "turn.started", providerTurnId: turnId });
    }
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

async function runCompaction(live: Live): Promise<void> {
  live.emittedAssistantByItem.clear();
  live.emittedReasoningByItem.clear();
  live.emittedGeneratedImages.clear();
  live.turnUsage.turn = {};
  const turnPromise = new Promise<void>((resolve, reject) => {
    live.turnDone = resolve;
    live.turnFailed = reject;
  });
  settlePendingTurn(live);

  try {
    await live.rpc.request(
      "thread/compact/start",
      {
        threadId: live.threadId,
      },
      0,
      // Watchman's own command, not the owner's words (`session_events.rs`).
      [{ origin: "automated:compaction" }],
    );
    // Marked here, once the compaction is confirmed under way but before the
    // turn is awaited: the reading we hold describes the thread as it was
    // before the summary, and a token-usage update that arrives during the turn
    // may already describe the rebuilt history. Emitting after the turn would
    // overwrite exactly that, so a later reading has to be able to clear this.
    live.onEvent({ type: "context", compacted: true });
    settlePendingTurn(live);
    await turnPromise;
  } finally {
    live.turnDone = null;
    live.turnFailed = null;
  }
}

function resolveServerRequestNotification(
  live: Live,
  rec: Record<string, unknown> | null,
): void {
  for (const pending of live.approvals.values()) {
    if (
      pending.rpcId === rec?.requestId &&
      pending.threadId === rec?.threadId
    ) {
      pending.resolve("cancelled");
    }
  }
  for (const pending of live.questions.values()) {
    if (
      pending.rpcId === rec?.requestId &&
      pending.threadId === rec?.threadId
    ) {
      pending.resolve("cancelled");
    }
  }
}

function notificationThreadId(
  method: string,
  rec: Record<string, unknown> | null,
): string | undefined {
  return (
    stringField(rec, "threadId") ??
    (method === "thread/started"
      ? stringField(asRecord(rec?.thread), "id")
      : undefined)
  );
}

function dispatchChildThreadNotification(
  live: Live,
  threadId: string,
  method: string,
  params: unknown,
): void | Promise<void> {
  // The child's own turn, for stopping that one agent (`stopCodexTask`).
  const childTurn = childTurnChange(method, params);
  if (childTurn?.turnId) live.subagentTurns.set(threadId, childTurn.turnId);
  else if (childTurn) live.subagentTurns.delete(threadId);
  return handleSubagentNotification(live, threadId, method, params);
}

function emitMappedNotificationEvents(
  live: Live,
  events: readonly HarnessEvent[],
  options: {
    duplicate: boolean;
    asked: boolean;
    snapshot: boolean;
    itemId: string | undefined;
  },
): Promise<void> | undefined {
  let pending: Promise<void> | undefined;
  for (const event of events) {
    if (options.duplicate && duplicateAgentRow(event)) continue;
    if (options.asked && event.type === "message.delta") continue;
    if (event.type === "image.generated") {
      pending = emitGeneratedImageEvent(live, event, pending);
      continue;
    }
    trackAgentRow(live, event);
    if (event.type === "message.delta") {
      publishCodexText(live, "assistant", event.text, options.snapshot, options.itemId);
    } else if (event.type === "reasoning.delta") {
      publishCodexText(live, "reasoning", event.text, options.snapshot, options.itemId);
    } else {
      live.onEvent(event);
    }
  }
  return pending;
}

function emitGeneratedImageEvent(
  live: Live,
  event: Extract<HarnessEvent, { type: "image.generated" }>,
  pending: Promise<void> | undefined,
): Promise<void> | undefined {
  if (live.emittedGeneratedImages.has(event.itemId)) return pending;
  live.emittedGeneratedImages.add(event.itemId);
  if ("data" in event) {
    const save = () => materializeGeneratedImage(live, event);
    return pending ? pending.then(save) : save();
  }
  live.onEvent(event);
  return pending;
}

function maybeEmitTurnTokenUsage(
  live: Live,
  method: string,
  params: unknown,
  rec: Record<string, unknown> | null,
): void {
  if (method !== "thread/tokenUsage/updated") return;
  // A resumed thread can replay an earlier turn's reading; count only this turn's.
  const usageTurnId = stringField(rec, "turnId");
  if (usageTurnId && usageTurnId !== live.activeTurnId) return;
  const metrics = addCodexTurnUsage(live.turnUsage, params);
  if (metrics) live.onEvent({ type: "turn.metrics", ...metrics });
}

function replaySubagentBacklog(
  live: Live,
  rec: Record<string, unknown> | null,
): Promise<void> | undefined {
  // Metadata and steps can arrive before the spawn. Create its row first.
  let replay: Promise<void> | undefined;
  for (const childId of codexSubagentThreadIds(asRecord(rec?.item) ?? {})) {
    const owner = live.subagentThreads.get(childId);
    if (!owner) continue;
    const backlog = live.pendingSubagent.get(childId) ?? [];
    live.pendingSubagent.delete(childId);
    for (const pendingStep of backlog) {
      const emit = () =>
        emitSubagentSteps(live, owner, pendingStep.method, pendingStep.params);
      if (replay) {
        replay = replay.then(emit);
      } else {
        const result = emit();
        if (result) replay = result;
      }
    }
  }
  return replay;
}

function settleNotificationTurnState(
  live: Live,
  rec: Record<string, unknown> | null,
  mapped: ReturnType<typeof mapCodexNotification>,
): void {
  settleSubagentRows(live, rec);
  if (mapped.rateLimits) noteRateLimits(live, mapped.rateLimits);
  if (mapped.usageLimited) live.usageLimited = true;
  if (mapped.activeTurnId !== undefined) {
    live.activeTurnId = mapped.activeTurnId;
  }
  if (!mapped.turnCompleted) return;
  // Report the limit before the turn settles so queued follow-ups hold.
  if (live.usageLimited && !live.cancelled) {
    const resetsAt = usageLimitResetAt(live);
    live.onEvent({
      type: "usage.limited",
      ...(resetsAt != null ? { resetsAt } : {}),
    });
  }
  live.usageLimited = false;
  // What the agent left running is a background job now: its later completion settles it.
  for (const row of backgroundCommandRows(live.openCommands)) live.onEvent(row);
  finishActiveTurn(live);
}

function handleNotification(
  live: Live,
  method: string,
  params: unknown,
): void | Promise<void> {
  if (live.muteUpdates || live.cancelled) return;
  const rec = asRecord(params);
  if (method === "serverRequest/resolved") {
    resolveServerRequestNotification(live, rec);
    return;
  }
  // Child threads share this connection. Their lifecycle must not touch the
  // parent's turn or clear its approvals, but what they do is the inside of a
  // subagent — mirror it onto the row that spawned them.
  const threadId = notificationThreadId(method, rec);
  if (threadId && threadId !== live.threadId) {
    return dispatchChildThreadNotification(live, threadId, method, params);
  }
  // A Codex turn is a sequence of items. Completing an agentMessage does not
  // mean the turn is over — more tools and messages can still arrive. Only
  // turn/completed (and turn/aborted) settle sendCodexTurn, which is what the
  // UI uses for busy / stop / "Working for".
  const mapped = mapCodexNotification(method, params);
  if (mapped.diagnostic) {
    console.debug(
      `[watchman] codex ${live.threadId} ${method}`,
      mapped.diagnostic,
    );
  }
  // Codex describes one spawned agent through more than one item type. The
  // first row to name a child thread owns it; a later item for the same thread
  // would otherwise stand up a second agent that never does anything.
  const duplicate = bindSubagentThreads(live, method, rec);
  // A command still running with its own process, for the heartbeat once the turn ends.
  noteCommandItem(live.openCommands, method, params, mapped.events);
  const snapshot = method === "item/completed";
  const itemRec = asRecord(rec?.item);
  const itemId = snapshot
    ? stringField(itemRec, "id")
    : stringField(rec, "itemId");
  // Codex 0.167+ asks with request_user_input_async: the questions ride on the
  // agentMessage item and the card stands for its text. Unusable ones stay text.
  const asked =
    method === "item/started" || method === "item/completed"
      ? codexAsyncQuestions(rec?.item)
      : null;
  if (asked) raiseAsyncQuestion(live, stringField(itemRec, "id"), asked);
  const pending = emitMappedNotificationEvents(live, mapped.events, {
    duplicate,
    asked: Boolean(asked),
    snapshot,
    itemId,
  });
  maybeEmitTurnTokenUsage(live, method, params, rec);
  const replay = replaySubagentBacklog(live, rec);
  const afterImages = () => {
    if (live.muteUpdates || live.cancelled) return;
    const finish = () => settleNotificationTurnState(live, rec, mapped);
    if (replay) return replay.then(finish);
    finish();
  };
  return pending ? pending.then(afterImages) : afterImages();
}

/**
 * One card per item (item/started and item/completed both carry the questions).
 * The tool call has already returned to the model and the turn ends, so nothing
 * waits here: the answer is the owner's next message (`answerByMessage`).
 */
function raiseAsyncQuestion(
  live: Live,
  itemId: string | undefined,
  questions: UserQuestion[],
): void {
  const key = itemId ?? "";
  if (live.askedItems.has(key)) return;
  live.askedItems.add(key);
  live.onEvent({
    type: "question.asked",
    requestId: live.nextApprovalUiId++,
    title: questionPromptTitle(questions),
    questions,
    ...(itemId ? { callId: itemId } : {}),
    answerAsMessage: true,
  });
}

async function materializeGeneratedImage(
  live: Live,
  event: Extract<HarnessEvent, { type: "image.generated"; data: string }>,
): Promise<void> {
  const turnGeneration = live.turnGeneration;
  try {
    const asset = await saveGeneratedImage({
      data: event.data,
      name: event.name,
    });
    if (
      live.cancelled ||
      live.muteUpdates ||
      turnGeneration !== live.turnGeneration
    ) {
      void deleteGeneratedImages([asset.path]).catch(() => undefined);
      return;
    }
    live.onEvent({
      type: "image.generated",
      itemId: event.itemId,
      path: asset.path,
      name: event.name,
      mimeType: asset.mimeType,
      size: asset.size,
      ...(event.alt ? { alt: event.alt } : {}),
    });
  } catch (cause) {
    if (
      live.cancelled ||
      live.muteUpdates ||
      turnGeneration !== live.turnGeneration
    ) {
      return;
    }
    live.onEvent({
      type: "session.error",
      message: `Could not save generated image: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    });
  }
}

/** Rate-limit updates are sparse: a missing window keeps its last reading. */
function noteRateLimits(live: Live, update: Record<string, unknown>): void {
  const id = stringField(update, "limitId") ?? "";
  const current = live.rateLimits.get(id) ?? {};
  live.rateLimits.set(id, {
    primary: update.primary ?? current.primary,
    secondary: update.secondary ?? current.secondary,
  });
}

function usageLimitResetAt(live: Live): number | null {
  let latest: number | null = null;
  for (const windows of live.rateLimits.values()) {
    const resetsAt = exhaustedWindowResetAt(parseCodexRateLimits(windows));
    if (resetsAt != null) latest = Math.max(latest ?? 0, resetsAt);
  }
  return latest;
}

/**
 * How many notifications a not-yet-identified child thread may bank. Codex can
 * stream a subagent's first calls before the spawn item reports which thread it
 * created, and those calls are the most interesting ones — but an unrecognised
 * thread must not be able to grow this without bound.
 */
const MAX_PENDING_SUBAGENT = 64;

/**
 * Learns which agent row a child thread belongs to.
 * Returns true when every thread this item names already belongs to another
 * row, which makes the item a second description of an agent we already show.
 */
function bindSubagentThreads(
  live: Live,
  method: string,
  rec: Record<string, unknown> | null,
): boolean {
  if (method !== "item/started" && method !== "item/completed") return false;
  const item = asRecord(rec?.item);
  if (!item) return false;
  const itemType = stringField(item, "type") ?? "";
  if (itemType !== "subAgentActivity" && itemType !== "collabAgentToolCall") {
    return false;
  }
  const callId = stringField(item, "id");
  if (!callId) return false;
  const children = codexSubagentThreadIds(item).filter(
    (childId) => childId !== live.threadId,
  );
  let claimed = 0;
  for (const childId of children) {
    const owner = live.subagentThreads.get(childId);
    if (owner) {
      const model = stringField(item, "model");
      if (model && item.tool === "spawnAgent")
        live.onEvent({
          type: "tool.updated",
          callId: owner,
          kind: "agent",
          agentModel: model,
        });
      if (owner !== callId) claimed += 1;
      continue;
    }
    live.subagentThreads.set(childId, callId);
  }
  return children.length > 0 && claimed === children.length;
}

/**
 * An agent row for a child thread another row already owns. A failure still
 * gets its row — the reason a run died is the one thing worth a line of its
 * own — but a duplicate "running" or "done" is just noise.
 */
function duplicateAgentRow(event: HarnessEvent): boolean {
  if (event.type !== "tool.started" && event.type !== "tool.updated") {
    return false;
  }
  return event.kind === "agent" && event.status !== "failed";
}

/**
 * A child thread's notification. Until the spawn item says which row the thread
 * belongs to, keep it: dropping it loses the opening moves of the run.
 */
function handleSubagentNotification(
  live: Live,
  threadId: string,
  method: string,
  params: unknown,
): void | Promise<void> {
  const callId = live.subagentThreads.get(threadId);
  if (callId) {
    return emitSubagentSteps(live, callId, method, params);
  }
  if (!live.activeTurnId) return;
  if (
    method !== "item/started" &&
    method !== "item/completed" &&
    method !== "thread/started"
  )
    return;
  const backlog = live.pendingSubagent.get(threadId) ?? [];
  if (backlog.length >= MAX_PENDING_SUBAGENT) return;
  backlog.push({ method, params });
  live.pendingSubagent.set(threadId, backlog);
}

function emitSubagentSteps(
  live: Live,
  callId: string,
  method: string,
  params: unknown,
): void | Promise<void> {
  const image = mapCodexNotification(method, params).events.find(
    (event): event is Extract<HarnessEvent, { type: "image.generated" }> =>
      event.type === "image.generated",
  );
  if (image) {
    if (live.emittedGeneratedImages.has(image.itemId)) return;
    live.emittedGeneratedImages.add(image.itemId);
    if ("data" in image) return materializeGeneratedImage(live, image);
    live.onEvent(image);
    return;
  }
  for (const event of mapCodexSubagentSteps(callId, method, params)) {
    live.onEvent(event);
  }
}

/** Remembers an agent row while it runs, so the turn can close it out. */
function trackAgentRow(live: Live, event: HarnessEvent): void {
  if (event.type !== "tool.started" && event.type !== "tool.updated") return;
  if (event.kind !== "agent") return;
  if (event.status === "in_progress" || event.status === "pending") {
    live.openAgentRows.set(event.callId, event.title ?? "Subagent");
    return;
  }
  live.openAgentRows.delete(event.callId);
}

/**
 * Settles spawned agents from the per-agent state a collab item reports. The
 * spawn call returns immediately; this is the first word on whether the agent
 * it started actually finished.
 */
function settleSubagentRows(
  live: Live,
  rec: Record<string, unknown> | null,
): void {
  const item = asRecord(rec?.item);
  if (!item) return;
  for (const state of codexSubagentStates(item)) {
    const callId = live.subagentThreads.get(state.threadId);
    const title = callId ? live.openAgentRows.get(callId) : undefined;
    if (!callId || !title) continue;
    live.openAgentRows.delete(callId);
    live.onEvent({
      type: "tool.updated",
      callId,
      title,
      kind: "agent",
      status: state.status,
      ...(state.message ? { detail: state.message } : {}),
    });
  }
}

/**
 * A turn cannot end with an agent still working. Codex does not always report
 * a closing state for every child, and a row left running would hop forever.
 */
function closeOpenAgentRows(live: Live): void {
  for (const [callId, title] of live.openAgentRows) {
    live.onEvent({
      type: "tool.updated",
      callId,
      title,
      kind: "agent",
      status: "completed",
    });
  }
  live.openAgentRows.clear();
}

function publishCodexText(
  live: Live,
  role: "assistant" | "reasoning",
  text: string,
  snapshot: boolean,
  itemId: string | undefined,
): void {
  const emitted =
    role === "assistant"
      ? live.emittedAssistantByItem
      : live.emittedReasoningByItem;
  // Keep id-less notifications compatible without mixing them into known items.
  const key = itemId ?? "";
  const already = emitted.get(key) ?? "";
  const emit = snapshot ? snapshotRemainder(already, text) : text;
  if (!emit) return;
  // These are deltas (or a snapshot's missing suffix), so repeated tokens count.
  // Retain completed items until the turn ends to ignore repeated completions.
  emitted.set(key, already + emit);
  if (role === "assistant") {
    live.onEvent({ type: "message.delta", text: emit });
    return;
  }
  live.onEvent({ type: "reasoning.delta", text: emit });
}

function finishActiveTurn(live: Live, extraEvents: HarnessEvent[] = []): void {
  clearServerRequests(live);
  closeOpenAgentRows(live);
  live.turnEndPending = false;
  live.turnGeneration += 1;
  live.activeTurnId = null;
  live.emittedAssistantByItem.clear();
  live.emittedReasoningByItem.clear();
  live.emittedGeneratedImages.clear();
  live.subagentThreads.clear();
  live.subagentTurns.clear();
  live.pendingSubagent.clear();
  for (const event of extraEvents) {
    live.onEvent(event);
  }
  const done = live.turnDone;
  const failed = live.turnFailed;
  live.turnDone = null;
  live.turnFailed = null;
  if (done) {
    done();
    return;
  }
  if (!failed) {
    live.turnEndPending = true;
  }
}

function settlePendingTurn(live: Live): void {
  if (!live.turnEndPending || !live.turnDone) return;
  finishActiveTurn(live);
}

async function handleRequestUserInput(
  live: Live,
  id: JsonRpcId,
  threadId: string,
  params: unknown,
): Promise<void> {
  if (live.cancelled || live.muteUpdates) {
    await live.rpc.respond(id, { answers: {} });
    return;
  }
  let questions: UserQuestion[];
  try {
    questions = codexQuestions(params);
  } catch (error) {
    live.onEvent({
      type: "status",
      text: error instanceof Error ? error.message : String(error),
    });
    await live.rpc.respond(id, { answers: {} });
    return;
  }
  const rec = asRecord(params);
  const uiId = live.nextApprovalUiId++;
  const event: Extract<HarnessEvent, { type: "question.asked" }> = {
    type: "question.asked",
    requestId: uiId,
    title: questionPromptTitle(questions),
    questions,
    callId: stringField(rec, "itemId"),
  };
  const outcome = new Promise<UserQuestionReply | "cancelled">((resolve) => {
    live.questions.set(uiId, {
      rpcId: id,
      threadId,
      event,
      resolve,
      // Older servers omit this field and must keep their blocking behavior.
      isBlocking: rec?.isBlocking !== false,
    });
  }).finally(() => {
    clearTimeout(live.questions.get(uiId)?.timer);
    live.questions.delete(uiId);
  });
  showNextQuestion(live);
  const reply = await outcome;
  const decision =
    reply === "cancelled"
      ? "cancelled"
      : reply.kind === "answered"
        ? "answered"
        : "skipped";
  live.onEvent({ type: "question.resolved", requestId: uiId, decision });
  showNextQuestion(live);
  if (reply !== "cancelled") {
    await live.rpc.respond(
      id,
      codexQuestionResponse(questions, reply),
      takeDecidedBy(live, uiId),
    );
  }
}

async function handleMcpElicitationRequest(
  live: Live,
  id: JsonRpcId,
  threadId: string,
  params: unknown,
): Promise<void> {
  const confirmation = codexMcpConfirmation(params);
  if (!confirmation || live.cancelled || live.muteUpdates) {
    if (!live.cancelled && !live.muteUpdates) {
      live.onEvent({
        type: "status",
        text: "This MCP server requested a form or browser sign-in that Watchman does not support yet. Complete it in the server's own interface.",
      });
    }
    await live.rpc.respond(id, { action: "cancel", content: null, _meta: null });
    return;
  }
  if (!live.planning && live.runtimeMode === "full-access") {
    await live.rpc.respond(id, {
      action: "accept",
      content: confirmation.content,
      _meta: null,
    });
    return;
  }
  const uiId = live.nextApprovalUiId++;
  const pending = waitApproval(live, uiId, id, "permissions", threadId);
  // MCP consent requires an explicit decision outside non-plan Full Access turns.
  live.onEvent({
    type: "approval.requested",
    requestId: uiId,
    kind: "other",
    title: confirmation.title,
  });
  const decision = await pending;
  live.onEvent({ type: "approval.resolved", requestId: uiId, decision });
  if (decision === "cancelled") return;
  const accepted = decision === "allow";
  await live.rpc.respond(
    id,
    {
      action: accepted ? "accept" : "decline",
      content: accepted ? confirmation.content : null,
      _meta: null,
    },
    takeDecidedBy(live, uiId),
  );
}

async function denyMutedOrPlanningApproval(
  live: Live,
  id: JsonRpcId,
  method: string,
  kind: CodexApprovalKind,
): Promise<void> {
  // Plan turns run in a non-escalating read-only sandbox. If an older
  // app-server still asks for broader access, deny it silently instead of
  // leaking a Supervised approval prompt into the user's selected mode.
  const payload =
    method === "item/permissions/requestApproval"
      ? { permissions: {} }
      : { decision: toCodexApprovalDecision("deny", kind) };
  await live.rpc.respond(id, payload).catch(() => undefined);
}

async function handlePermissionsRequestApproval(
  live: Live,
  id: JsonRpcId,
  uiId: number,
  threadId: string,
  params: unknown,
  mapped: NonNullable<ReturnType<typeof mapApprovalRequest>>,
): Promise<void> {
  const permissions = asRecord(params)?.permissions ?? {};
  // Auto-deny extra permission grants in supervised; allow in full-access.
  if (live.runtimeMode === "full-access") {
    await live.rpc.respond(id, { scope: "session", permissions });
    return;
  }
  // Auto asks too, so the Incord proxy reviews the grant rather than it being given silently.
  if (live.runtimeMode === "supervised" || live.runtimeMode === "auto") {
    const pending = waitApproval(live, uiId, id, mapped.kind, threadId);
    live.onEvent(mapped.event);
    const decision = await pending;
    live.onEvent({ type: "approval.resolved", requestId: uiId, decision });
    if (decision === "cancelled") return;
    const payload =
      decision === "allow" ? { scope: "turn", permissions } : { permissions: {} };
    await live.rpc.respond(id, payload, takeDecidedBy(live, uiId));
    return;
  }
  // auto-accept: grant requested permissions for the turn.
  await live.rpc.respond(id, { scope: "turn", permissions });
}

async function handleServerRequest(
  live: Live,
  id: JsonRpcId,
  method: string,
  params: unknown,
): Promise<void> {
  const threadId = stringField(asRecord(params), "threadId") ?? live.threadId;
  if (method === "item/tool/requestUserInput") {
    await handleRequestUserInput(live, id, threadId, params);
    return;
  }
  if (method === "mcpServer/elicitation/request") {
    await handleMcpElicitationRequest(live, id, threadId, params);
    return;
  }

  const uiId = live.nextApprovalUiId++;
  const mapped = mapApprovalRequest(method, params, uiId);
  if (!mapped) {
    // An empty success or invented denial hides protocol incompatibility.
    live.onEvent({ type: "status", text: `Unsupported Codex request: ${method}` });
    await live.rpc.respondError(id, {
      code: -32601,
      message: `Unsupported method: ${method}`,
    });
    return;
  }

  if (live.planning || live.cancelled || live.muteUpdates) {
    await denyMutedOrPlanningApproval(live, id, method, mapped.kind);
    return;
  }
  if (method === "item/permissions/requestApproval") {
    await handlePermissionsRequestApproval(live, id, uiId, threadId, params, mapped);
    return;
  }

  const auto = autoApproval(live.runtimeMode, mapped.kind);
  if (auto) {
    await live.rpc.respond(id, {
      decision: toCodexApprovalDecision(auto, mapped.kind),
    });
    return;
  }

  const pending = waitApproval(live, uiId, id, mapped.kind, threadId);
  live.onEvent(mapped.event);
  const decision = await pending;
  live.onEvent({ type: "approval.resolved", requestId: uiId, decision });
  if (decision === "cancelled") return;
  // Who gave the answer goes to the session event log with it (`session_events.rs`).
  await live.rpc.respond(
    id,
    { decision: toCodexApprovalDecision(decision, mapped.kind) },
    takeDecidedBy(live, uiId),
  );
}

function waitApproval(
  live: Live,
  uiId: number,
  rpcId: JsonRpcId,
  kind: CodexApprovalKind,
  threadId: string,
): Promise<ApprovalOutcome> {
  return new Promise<ApprovalOutcome>((resolve) => {
    live.approvals.set(uiId, { rpcId, threadId, kind, resolve });
  }).finally(() => {
    live.approvals.delete(uiId);
  });
}

function autoApproval(
  runtimeMode: RuntimeMode,
  kind: CodexApprovalKind,
): ApprovalDecision | null {
  if (runtimeMode === "supervised") return null;
  if (runtimeMode === "full-access") return "allow";
  if (runtimeMode === "auto") {
    // The Incord proxy answers it (features/sessions/model/proxyReviewer).
    return null;
  }
  // auto-accept-edits: auto file changes, ask for commands.
  if (kind === "file-change") return "allow";
  return null;
}

/** Exported for tests. */
export function __codexTestReset(): void {
  liveByThread.clear();
  resumeByThread.clear();
  cancelledThreads.clear();
}

export function __codexTestResumeMap(): Map<string, Resume> {
  return resumeByThread;
}
