// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type {
  Attachment,
  Block,
  HarnessId,
  RuntimeMode,
  TaskListMeta,
  TurnIntent,
} from "../../../features/sessions/model/session";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { transferProviderSession } from "./child";
import type { GeneratedSessionTitle } from "../../../features/sessions/model/sessionTitle";
import type { PrContent } from "../../../features/source-control/model/gitText";
import { hasLiveCatalog, type AgentModel } from "../../../features/sessions/model/models";
import type { UserQuestionReply } from "../../../features/sessions/model/userQuestion";
import type { NativeCommandProvider } from "./nativeCommands";
import type {
  ApprovalDecider,
  ApprovalDecision,
  CompactContextInput,
  HarnessEvent,
  RewindLastTurnInput,
  RewindLastTurnResult,
  SendTurnInput,
  SteerTurnInput,
  StopTaskResult,
} from "./types";

export type TitleInput = {
  sessionId: string;
  cwd: string;
  message: string;
  providerAccountId?: string;
  /** The provider's own model id to title with; the harness's quick model when absent (`textHarness.ts` pickBackgroundText). */
  model?: string;
  /** The model settings carrying the effort to title at (`backgroundEffort.ts` backgroundModelSettings). */
  modelSettings?: Record<string, string>;
};

/** One turn of a conversation sent as it is (`TextPromptInput.messages`). */
export type PlainTurn = { role: "system" | "user" | "assistant"; content: string };

/** One-shot, isolated text generation shared by titles and side questions. */
export type TextPromptInput = {
  cwd: string;
  providerAccountId?: string;
  model?: string;
  modelSettings?: Record<string, string>;
  threadId?: string;
  onThreadId?: (threadId: string) => void;
  intent?: TurnIntent;
  /**
   * The reply may look things up on the web (Chat). Read-only either way: a
   * harness that honours it allows only its web tools, never edits.
   */
  research?: boolean;
  /** With research: the project's files can be read too (a /btw). */
  readFiles?: boolean;
  /**
   * A Chat page reply, which may answer with the engine's `explain` tool (`features/explain`) and draw on Watchman
   * Whiteboard. Every agent then runs with the same MCP set alone (`chat/model/chatServers.ts`): the board, the
   * engine's memory and, with research, the enabled news sources. Claude by its strict list (`claudeText.ts`),
   * Codex by switching off the rest (`codexText.ts` codexChatArgs), agy in a home of its own (`antigravityText.ts`).
   */
  explain?: boolean;
  /** A Design page reply: mounts the engine's Studio MCP server (`/v1/memory/studio/mcp`) for media creation. */
  studio?: boolean;
  /**
   * Assistant chat tools mode: lets direct API models (Z.AI, OpenAI, Anthropic,
   * OpenRouter, etc.) run through Incode's native tool-calling runtime with safe
   * read/web/memory/plugin tools (`personal.*`, `whiteboard.*`, `inbrowse.*`,
   * `trendkia.*`) while strictly blocking shell/file mutations.
   */
  assistantTools?: boolean;
  prompt: string;
  /**
   * The conversation as plain turns, for a provider that takes them as they
   * are (the local model, `providers/local/localText.ts`). Set by the Chat
   * window (`chat/ui/ChatPage.tsx`) in place of a built prompt; providers that
   * read only `prompt` ignore it.
   */
  messages?: readonly PlainTurn[];
  /**
   * Images sent with the prompt, for a provider that can see them (Claude,
   * Codex: `chat/model/chatFiles.ts`). Providers that read only `prompt` ignore it.
   */
  attachments?: Attachment[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: HarnessEvent) => void;
};

/**
 * Lifecycle contract for a live harness adapter.
 * App.tsx dispatches through the registry instead of harness-specific branches.
 */
export type HarnessAdapter = {
  id: HarnessId;
  /** True when this adapter can run live turns. */
  live: boolean;
  /** False when the harness cannot accept a follow-up while a turn is running. Default: same as live. */
  canSteer?: boolean;
  commands?: NativeCommandProvider;
  sendTurn(input: SendTurnInput): Promise<void>;
  /** Trigger provider-owned compaction outside Watchman's normal user-turn path. */
  compactContext?(input: CompactContextInput): Promise<void>;
  /** Rewind provider state so the last user turn can be replaced. */
  rewindLastTurn?(input: RewindLastTurnInput): Promise<RewindLastTurnResult>;
  steerTurn(input: SteerTurnInput): Promise<void>;
  cancelTurn(sessionId: string): Promise<void>;
  /**
   * Stop ONE subagent (the Agent tool call `callId`), leaving the lead and the
   * other subagents running. Only an agent CLI whose protocol has a stop for a
   * single task has it (Claude Code's `stop_task`); the others run a subagent
   * inside the lead's one process and can only stop it with the lead. Says
   * whether the CLI accepted the stop, or why not (never "stopped" on a guess).
   */
  stopTask?(sessionId: string, callId: string): Promise<StopTaskResult>;
  respondApproval(
    sessionId: string,
    requestId: number,
    decision: ApprovalDecision,
    decidedBy?: ApprovalDecider,
  ): boolean | void;
  respondQuestion?(
    sessionId: string,
    requestId: number,
    reply: UserQuestionReply,
    decidedBy?: ApprovalDecider,
  ): boolean | void;
  /** Keep a timed question open once the user starts answering it. */
  keepQuestionOpen?(sessionId: string, requestId: number): void;
  /** Kill the child but keep resume state for later rebind. */
  stopSession(sessionId: string): Promise<void>;
  /** Drop resume state and kill the child (delete, harness switch, idle detach). */
  forgetSession(sessionId: string): Promise<void>;
  /** Seed resume state from a restored Watchman session. */
  bindSession(
    threadId: string,
    providerSessionId: string,
    cwd: string,
    providerAccountId?: string,
  ): void;
  /** Seed provider task state from a restored session's persisted panels. */
  restoreTaskLists?(threadId: string, lists: TaskListMeta[]): void;
  /** Refresh the model catalog overlay when supported. */
  refreshCatalog?(): Promise<void>;
  /** Optional LLM tab title for the first turn. */
  generateTitle?(input: TitleInput): Promise<GeneratedSessionTitle | null>;
  /** Optional LLM commit message from staged changes, on `model` at `modelSettings`' effort when given. */
  generateCommitMessage?(
    cwd: string,
    signal?: AbortSignal,
    model?: string,
    modelSettings?: Record<string, string>,
  ): Promise<string>;
  /** Optional LLM pull request title/body from branch diff context, on `model` at `modelSettings`' effort when given. */
  generatePrContent?(
    cwd: string,
    model?: string,
    modelSettings?: Record<string, string>,
  ): Promise<(PrContent & { base: string; head: string }) | null>;
  /** Optional LLM branch name from a user message, on `model` at `modelSettings`' effort when given. */
  generateBranchName?(
    cwd: string,
    message: string,
    model?: string,
    modelSettings?: Record<string, string>,
  ): Promise<string | null>;
  /** Optional warmup for text-generation backends. */
  warmupText?(cwd: string): Promise<void>;
  /** Run an isolated, read-only prompt without mutating the main session. */
  runTextPrompt?(input: TextPromptInput): Promise<string>;
  /** Stop an isolated text-generation backend. */
  stopTextPrompt?(): Promise<void>;
  /**
   * The welcome scene this provider shows when `model` is picked ("opus"), or null for none.
   * Asked of every provider by `modelWelcomeKind`.
   */
  modelWelcome?(model: AgentModel): string | null;
  /**
   * Why this provider would refuse a WORKING turn (one that edits) in `runtimeMode`, or null when it runs it. Left out:
   * it never refuses. Asked by `workRefusalOf` for the orchestrator's worker list (`orchestrationCatalog.ts`), so the lead
   * never hands an editing task to a provider that cannot run it in the session's mode (the owner, 2026-11-25).
   */
  workRefusal?(runtimeMode: RuntimeMode): Promise<string | null>;
};

const adapters = new Map<HarnessId, HarnessAdapter>();

/**
 * After a turn settles, keep the child warm for follow-ups, then park it.
 * Resume state stays, so the next prompt respawns instead of starting over.
 */
export const HARNESS_IDLE_PARK_MS = 5 * 60_000;
const idleParkTimers = new Map<string, ReturnType<typeof setTimeout>>();
const sessionOperationTails = new Map<string, Promise<void>>();
const sessionSteerTails = new Map<string, Promise<void>>();
const activeTurnSessions = new Set<string>();

function queueSessionOperation<T>(
  sessionId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = sessionOperationTails.get(sessionId) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  const settled = current.then(
    () => undefined,
    () => undefined,
  );
  sessionOperationTails.set(sessionId, settled);
  void settled.then(() => {
    if (sessionOperationTails.get(sessionId) === settled) {
      sessionOperationTails.delete(sessionId);
    }
  });
  return current;
}

function queueSteerOperation<T>(
  sessionId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previousSteer = sessionSteerTails.get(sessionId) ?? Promise.resolve();
  // A live turn must remain steerable while its long-running send is pending.
  // Other provider-state operations still form a barrier for the steer.
  const barrier = activeTurnSessions.has(sessionId)
    ? Promise.resolve()
    : (sessionOperationTails.get(sessionId) ?? Promise.resolve());
  const current = Promise.all([
    previousSteer.catch(() => undefined),
    barrier.catch(() => undefined),
  ]).then(operation);
  const settled = current.then(
    () => undefined,
    () => undefined,
  );
  sessionSteerTails.set(sessionId, settled);
  void settled.then(() => {
    if (sessionSteerTails.get(sessionId) === settled) {
      sessionSteerTails.delete(sessionId);
    }
  });
  return current;
}

function cancelIdlePark(sessionId: string): void {
  const timer = idleParkTimers.get(sessionId);
  if (timer) clearTimeout(timer);
  idleParkTimers.delete(sessionId);
}

function scheduleIdlePark(harness: HarnessId, sessionId: string): void {
  cancelIdlePark(sessionId);
  idleParkTimers.set(
    sessionId,
    setTimeout(() => {
      idleParkTimers.delete(sessionId);
      void stopHarnessSession(harness, sessionId);
    }, HARNESS_IDLE_PARK_MS),
  );
}

/** Test seam. */
export function resetHarnessIdlePark(): void {
  for (const timer of idleParkTimers.values()) clearTimeout(timer);
  idleParkTimers.clear();
}

export function registerHarness(adapter: HarnessAdapter): void {
  adapters.set(adapter.id, adapter);
}

export function getHarness(id: HarnessId): HarnessAdapter | undefined {
  return adapters.get(id);
}

/**
 * The welcome scene a model brings when it is picked, if any provider knows it: the first
 * answer of any registered adapter's `modelWelcome`. Any provider is asked, since the same
 * model can be listed by several (Claude's Opus 5.5 by OpenCode and Pi too). Null for a
 * model no provider welcomes. Called by `SessionPane.tsx` when the model is changed.
 */
export function modelWelcomeKind(model: AgentModel): string | null {
  for (const adapter of adapters.values()) {
    const kind = adapter.modelWelcome?.(model);
    if (kind) return kind;
  }
  return null;
}

/**
 * Why `id` would refuse a working turn in `runtimeMode`, as its adapter says (`HarnessAdapter.workRefusal`), or null.
 * Read by `orchestrationCatalog.ts` `discoverOrchestrationSettings`; no provider is named here.
 */
export async function workRefusalOf(id: HarnessId, runtimeMode: RuntimeMode): Promise<string | null> {
  return (await adapters.get(id)?.workRefusal?.(runtimeMode)) ?? null;
}

export function requireHarness(id: HarnessId): HarnessAdapter {
  const adapter = adapters.get(id);
  if (!adapter) {
    throw new Error(`No harness adapter registered for "${id}"`);
  }
  return adapter;
}

export function isLiveHarness(id: HarnessId): boolean {
  return adapters.get(id)?.live === true;
}

export function listHarnesses(): HarnessAdapter[] {
  return [...adapters.values()];
}

export function sendHarnessTurn(input: SendTurnInput & { harness: HarnessId }) {
  return queueSessionOperation(input.sessionId, async () => {
    const adapter = requireHarness(input.harness);
    if (!adapter.live) {
      throw new Error(`${input.harness} is not connected yet`);
    }
    cancelIdlePark(input.sessionId);
    const controlled = typeof isTauri === "function" && isTauri();
    if (controlled)
      await invoke("control_authorize_turn", {
        sessionId: input.sessionId,
        cwd: input.cwd,
        appAccess: input.appAccess === true,
      });
    activeTurnSessions.add(input.sessionId);
    try {
      await adapter.sendTurn(input);
    } finally {
      activeTurnSessions.delete(input.sessionId);
      if (controlled)
        await invoke("control_turn_finished", { sessionId: input.sessionId });
      scheduleIdlePark(input.harness, input.sessionId);
    }
  });
}

export function canCompactHarnessContext(id: HarnessId): boolean {
  const adapter = adapters.get(id);
  return adapter?.live === true && adapter.compactContext != null;
}

export function compactHarnessContext(
  input: CompactContextInput & { harness: HarnessId },
): Promise<void> {
  return queueSessionOperation(input.sessionId, async () => {
    const adapter = requireHarness(input.harness);
    if (!adapter.live) {
      throw new Error(`${input.harness} is not connected yet`);
    }
    if (!adapter.compactContext) {
      throw new Error(`${input.harness} does not support manual compaction`);
    }
    cancelIdlePark(input.sessionId);
    try {
      await adapter.compactContext(input);
    } finally {
      scheduleIdlePark(input.harness, input.sessionId);
    }
  });
}

export function canSteerHarness(id: HarnessId): boolean {
  const adapter = adapters.get(id);
  if (!adapter?.live) return false;
  return adapter.canSteer !== false;
}

export function canRewindHarnessLastTurn(id: HarnessId): boolean {
  const adapter = adapters.get(id);
  return adapter?.live === true && adapter.rewindLastTurn != null;
}

export function rewindHarnessLastTurn(
  input: RewindLastTurnInput & { harness: HarnessId },
): Promise<RewindLastTurnResult> {
  return queueSessionOperation(input.sessionId, async () => {
    const adapter = requireHarness(input.harness);
    if (!adapter.rewindLastTurn) {
      throw new Error(
        `${input.harness} does not support editing the last message`,
      );
    }
    cancelIdlePark(input.sessionId);
    try {
      return await adapter.rewindLastTurn(input);
    } finally {
      scheduleIdlePark(input.harness, input.sessionId);
    }
  });
}

export function steerHarnessTurn(
  input: SteerTurnInput & { harness: HarnessId },
): Promise<void> {
  return queueSteerOperation(input.sessionId, async () => {
    const adapter = requireHarness(input.harness);
    if (!adapter.live) {
      throw new Error(`${input.harness} is not connected yet`);
    }
    cancelIdlePark(input.sessionId);
    await adapter.steerTurn(input);
  });
}

export async function cancelHarnessTurn(
  harness: HarnessId,
  sessionId: string,
): Promise<void> {
  const adapter = getHarness(harness);
  if (!adapter?.live) return;
  cancelIdlePark(sessionId);
  await adapter.cancelTurn(sessionId);
  scheduleIdlePark(harness, sessionId);
}

/** Whether `harness` can stop one subagent without stopping its lead (`HarnessAdapter.stopTask`). */
export function harnessCanStopTask(harness: HarnessId): boolean {
  const adapter = getHarness(harness);
  return !!adapter?.live && typeof adapter.stopTask === "function";
}

/** Stops one subagent of `sessionId`'s turn, saying plainly when it could not (no way in this harness, not running, refused). */
export async function stopHarnessTask(
  harness: HarnessId,
  sessionId: string,
  callId: string,
): Promise<StopTaskResult> {
  const adapter = getHarness(harness);
  if (!adapter?.live || !adapter.stopTask)
    return { stopped: false, reason: "This agent cannot be stopped without its lead." };
  return adapter.stopTask(sessionId, callId);
}

/**
 * Topic: live approval and question responder status
 * Forwards an approval decision to the harness and returns true only when a live pending request handled it.
 */
export function respondHarnessApproval(
  harness: HarnessId,
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
  decidedBy?: ApprovalDecider,
): boolean {
  return getHarness(harness)?.respondApproval(sessionId, requestId, decision, decidedBy) === true;
}

/**
 * Topic: live approval and question responder status
 * Forwards a question reply to the harness and returns true only when a live pending request handled it.
 */
export function respondHarnessQuestion(
  harness: HarnessId,
  sessionId: string,
  requestId: number,
  reply: UserQuestionReply,
  decidedBy?: ApprovalDecider,
): boolean {
  return getHarness(harness)?.respondQuestion?.(sessionId, requestId, reply, decidedBy) === true;
}

export function keepHarnessQuestionOpen(
  harness: HarnessId,
  sessionId: string,
  requestId: number,
): void {
  getHarness(harness)?.keepQuestionOpen?.(sessionId, requestId);
}

export async function stopHarnessSession(
  harness: HarnessId,
  sessionId: string,
): Promise<void> {
  cancelIdlePark(sessionId);
  const adapter = getHarness(harness);
  if (!adapter?.live) return;
  await adapter.stopSession(sessionId);
}

export async function forgetHarnessSession(
  harness: HarnessId,
  sessionId: string,
): Promise<void> {
  cancelIdlePark(sessionId);
  const adapter = getHarness(harness);
  if (!adapter) return;
  await adapter.forgetSession(sessionId);
}

export function bindHarnessSession(
  harness: HarnessId,
  threadId: string,
  providerSessionId: string,
  cwd: string,
  providerAccountId?: string,
  /** Restored transcript, so the adapter can reseed its task state. */
  blocks?: Block[],
): void {
  const adapter = getHarness(harness);
  adapter?.bindSession(threadId, providerSessionId, cwd, providerAccountId);
  if (!blocks || !adapter?.restoreTaskLists) return;
  const lists = blocks.flatMap((block) =>
    block.role === "tasks" && block.taskList ? [block.taskList] : [],
  );
  if (lists.length > 0) adapter.restoreTaskLists(threadId, lists);
}

/**
 * Continue a provider conversation under another account of the same provider.
 * The old process stops first so its transcript is complete, then the native
 * transcript is copied to the new account and the thread resumes from it.
 * Throws when the transcript cannot be carried, leaving the thread unbound;
 * App.tsx (`onUsageLimitAccountChange`) then continues from a handoff brief.
 */
export async function transferHarnessSessionAccount(input: {
  harness: "claude" | "codex";
  threadId: string;
  providerSessionId: string;
  cwd: string;
  fromAccountId?: string;
  toAccountId: string;
  blocks?: Block[];
}): Promise<void> {
  await forgetHarnessSession(input.harness, input.threadId);
  await transferProviderSession(
    input.harness,
    input.fromAccountId,
    input.toAccountId,
    input.providerSessionId,
  );
  bindHarnessSession(
    input.harness,
    input.threadId,
    input.providerSessionId,
    input.cwd,
    input.toAccountId,
    input.blocks,
  );
}

/**
 * Probe model lists only for the harnesses the caller actually needs.
 * Boot used to refresh every adapter; that spawned unused CLIs (Pi with
 * extensions can sit at ~1GB) even when the workspace never touched them.
 */
/**
 * `force` re-reads a catalog that already loaded, e.g. after a CLI update.
 * `maxAgeMs` re-reads one loaded longer ago than that (`ModelPicker.tsx`).
 */
export async function refreshHarnessCatalogs(
  ids: Iterable<HarnessId>,
  options?: { force?: boolean; maxAgeMs?: number },
): Promise<void> {
  const wanted = new Set(ids);
  if (wanted.size === 0) return;
  await Promise.all(
    [...adapters.values()]
      .filter((adapter) => wanted.has(adapter.id))
      .map(async (adapter) => {
        if (!adapter.refreshCatalog) return;
        if (!options?.force && hasLiveCatalog(adapter.id, options?.maxAgeMs)) return;
        await adapter.refreshCatalog().catch((error: unknown) => {
          console.debug(`[watchman] ${adapter.id} catalog`, error);
        });
      }),
  );
}

export async function generateHarnessTitle(
  harness: HarnessId,
  input: TitleInput,
): Promise<GeneratedSessionTitle | null> {
  const adapter = getHarness(harness);
  if (!adapter?.generateTitle) return null;
  return adapter.generateTitle(input);
}

/**
 * A commit message from `harness` on `model` (its quick model when absent).
 * Called by `textHarness.ts` generateCommitMessage; calls the adapter's
 * `generateCommitMessage` (`providers/<harness>/<harness>Git.ts`).
 */
export async function generateHarnessCommitMessage(
  harness: HarnessId,
  cwd: string,
  signal?: AbortSignal,
  model?: string,
  modelSettings?: Record<string, string>,
): Promise<string> {
  const adapter = requireHarness(harness);
  if (!adapter.generateCommitMessage) {
    throw new Error(`${harness} does not support commit message generation`);
  }
  signal?.throwIfAborted();
  return adapter.generateCommitMessage(cwd, signal, model, modelSettings);
}

/**
 * Pull request text from `harness` on `model`. Called by `textHarness.ts`
 * generatePrContent; calls the adapter's `generatePrContent`.
 */
export async function generateHarnessPrContent(
  harness: HarnessId,
  cwd: string,
  model?: string,
  modelSettings?: Record<string, string>,
): Promise<(PrContent & { base: string; head: string }) | null> {
  const adapter = getHarness(harness);
  if (!adapter?.generatePrContent) return null;
  return adapter.generatePrContent(cwd, model, modelSettings);
}

/**
 * A branch name fragment from `harness` on `model`. Called by
 * `useSubmitSession` for a new worktree, on `textHarness.ts`
 * pickBackgroundText's agent and model; calls the adapter's `generateBranchName`.
 */
export async function generateHarnessBranchName(
  harness: HarnessId,
  cwd: string,
  message: string,
  model?: string,
  modelSettings?: Record<string, string>,
): Promise<string | null> {
  const adapter = getHarness(harness);
  if (!adapter?.generateBranchName) return null;
  return adapter.generateBranchName(cwd, message, model, modelSettings);
}

export async function warmupHarnessText(
  harness: HarnessId,
  cwd: string,
): Promise<void> {
  await getHarness(harness)?.warmupText?.(cwd);
}

export function canRunHarnessTextPrompt(harness: HarnessId): boolean {
  const adapter = getHarness(harness);
  return adapter?.live === true && adapter.runTextPrompt != null;
}

function stopTextPrompt(adapter: HarnessAdapter): Promise<void> {
  return adapter.stopTextPrompt
    ? adapter.stopTextPrompt().catch(() => undefined)
    : Promise.resolve();
}

const activeTextPromptOwners = new Map<HarnessAdapter, Set<symbol>>();

function beginTextPrompt(adapter: HarnessAdapter): symbol {
  const owner = Symbol("text-prompt");
  const owners = activeTextPromptOwners.get(adapter) ?? new Set<symbol>();
  owners.add(owner);
  activeTextPromptOwners.set(adapter, owners);
  return owner;
}

function finishTextPrompt(
  adapter: HarnessAdapter,
  owner: symbol,
  stopIfLast: boolean,
): void {
  const owners = activeTextPromptOwners.get(adapter);
  if (!owners?.delete(owner)) return;
  if (owners.size > 0) return;
  activeTextPromptOwners.delete(adapter);
  if (stopIfLast) void stopTextPrompt(adapter);
}

function cancelledTextPrompt(): Error {
  return new Error("By-the-way request cancelled");
}

export async function runHarnessTextPrompt(
  input: TextPromptInput & { harness: HarnessId },
): Promise<string> {
  const adapter = requireHarness(input.harness);
  if (!adapter.live) {
    throw new Error(`${input.harness} is not connected yet`);
  }
  if (!adapter.runTextPrompt) {
    throw new Error(`${input.harness} does not support isolated text prompts`);
  }

  const signal = input.signal;
  if (signal?.aborted) {
    throw cancelledTextPrompt();
  }

  const owner = beginTextPrompt(adapter);
  let run: Promise<string>;
  try {
    run = adapter.runTextPrompt(input);
  } catch (error) {
    finishTextPrompt(adapter, owner, false);
    throw error;
  }
  if (!signal) {
    try {
      return await run;
    } finally {
      finishTextPrompt(adapter, owner, false);
    }
  }

  let abortHandler: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    abortHandler = () => {
      finishTextPrompt(adapter, owner, false);
      reject(cancelledTextPrompt());
    };
    signal.addEventListener("abort", abortHandler, { once: true });
    if (signal.aborted) abortHandler();
  });
  try {
    return await Promise.race([run, abortPromise]);
  } finally {
    if (abortHandler) signal.removeEventListener("abort", abortHandler);
    finishTextPrompt(adapter, owner, false);
  }
}

export async function stopHarnessTextPrompts(): Promise<void> {
  await Promise.all([...adapters.values()].map(stopTextPrompt));
}
