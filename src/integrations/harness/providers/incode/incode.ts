// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke, isTauri } from "@tauri-apps/api/core";
import { clearApiRouteError, noteApiRouteError } from "../../../../features/providers/model/incordCredits";
import { promptBlocks } from "../../../../features/sessions/model/attachments";
import { modelsFor, nativeModelId } from "../../../../features/sessions/model/models";
import type { RuntimeMode } from "../../../../features/sessions/model/session";
import {
  questionPromptTitle,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";
import { AcpClient, type AcpHandlers } from "../../core/acp";
import { homeDir } from "../../../../platform/tauri/fs";
import { expandHomeCwd, needsHomeDir } from "../../../../shared/lib/paths";
import { AcpSubagents } from "../../core/acpSubagents";
import {
  killChild,
  resolveIncodeBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../core/child";
import {
  askQuestionResponse,
  askQuestionsFromAcp,
  eventsFromAcpUpdate,
  permissionOptionId,
  permissionRequestFromAcp,
  pickAutoOption,
} from "../grok/grokProtocol";
import {
  asRecord,
  incodeAgentAndModel,
  incodeConfigChanges,
  servedEntry,
  incodeCurrentModeId,
  incodePermissionMode,
  incodeSessionId,
  incodeSpawnArgs,
  incodeStartupError,
  readIncodeConfigOptions,
  type IncodeConfigOption,
} from "./incodeProtocol";
import { noteDecidedBy, takeDecidedBy } from "../../core/decidedBy";
import type {
  ApprovalDecider,
  ApprovalDecision,
  HarnessEvent,
  HarnessSessionInput,
  PromptPart,
  SendTurnInput,
  SteerTurnInput,
} from "../../core/types";

type Live = {
  subagents: AcpSubagents;
  acp: AcpClient;
  acpSessionId: string;
  cwd: string;
  currentModelId: string;
  modeId: string;
  configOptions: IncodeConfigOption[];
  muteUpdates: boolean;
  cancelled: boolean;
  runtimeMode: RuntimeMode;
  planning: boolean;
  controlsAgents: boolean;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, (decision: ApprovalDecision) => void>;
  questions: Map<number, (reply: UserQuestionReply) => void>;
  turns: Promise<void>;
};

type Resume = { acpSessionId: string; cwd: string };

const INIT_TIMEOUT_MS = 20_000;
// session/new builds the agent chain and reads the workspace; it took ~22s
// in a live probe, so the budget is well above that.
const SESSION_TIMEOUT_MS = 90_000;
const CONTROL_TIMEOUT_MS = 20_000;
/** How long a cancelled prompt gets to answer `cancelled` before it is dropped. */
const CANCEL_GRACE_MS = 5_000;

const CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
};

const liveByThread = new Map<string, Live>();
const resumeByThread = new Map<string, Resume>();
const cancelledThreads = new Set<string>();

/** Live Incord Code adapter. Spawns `incode --acp -p <mode>` over standard ACP. */
export async function sendIncodeTurn(input: SendTurnInput): Promise<void> {
  let live: Live;
  try {
    live = await ensureLive(input);
  } catch (error) {
    cancelledThreads.delete(input.sessionId);
    throw error;
  }
  if (cancelledThreads.delete(input.sessionId)) return;

  live.onEvent = input.onEvent;
  live.currentModelId = input.model;
  live.runtimeMode = input.runtimeMode;
  live.planning = input.intent === "plan";
  live.controlsAgents = Boolean(input.controlsAgents);
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      live.cancelled = false;
      live.muteUpdates = false;
      try {
        await applyConfigSelection(live, input);
        if (live.cancelled) return;
        await applyRuntimeMode(live, input.runtimeMode, live.planning);
        if (live.cancelled) return;
        await prompt(live, input);
      } catch (error) {
        if (live.cancelled) return;
        throw error;
      }
    });

  try {
    await live.turns;
  } catch (error) {
    if (liveByThread.get(input.sessionId) === live) {
      await stopIncodeSession(input.sessionId);
    }
    throw error;
  }
}

async function readSessionEnv(sessionId: string): Promise<Record<string, string | null> | undefined> {
  if (!isTauri()) return undefined;
  return invoke<Record<string, string | null>>("control_session_env", { sessionId }).catch(() => undefined);
}

/**
 * Topic: runtime session grant synchronisation
 * Push updated Watchman control/app/scratch env vars to a live `incode --acp` process immediately
 * (for example when an orchestration run finishes and revokes `WATCHMAN_CONTROL_TOKEN`).
 */
export async function syncIncodeSessionEnv(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live) return;
  const env = await readSessionEnv(sessionId);
  if (!env) return;
  await live.acp.notify("_incord/session_env", { sessionId: live.acpSessionId, env }).catch(() => undefined);
}

export async function steerIncodeTurn(input: SteerTurnInput): Promise<void> {
  const live = liveByThread.get(input.sessionId);
  if (!live) throw new Error("No active turn to steer");
  const blocks = promptBlocks(input.text, input.attachments ?? []);
  if (blocks.length === 0) return;
  const sessionEnv = await readSessionEnv(input.sessionId);
  await live.acp.notify(
    "_incord/steer",
    {
      sessionId: live.acpSessionId,
      prompt: blocks,
      ...(sessionEnv ? { _meta: { env: sessionEnv } } : {}),
    },
    input.promptParts,
  );
}

/**
 * Topic: live approval and question responder status
 * Returns true when a live pending request accepted the owner's decision, or false when the turn already ended.
 */
export function respondIncodeApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
  decidedBy?: ApprovalDecider,
): boolean {
  const live = liveByThread.get(sessionId);
  const resolve = live?.approvals.get(requestId);
  if (!live || !resolve) return false;
  noteDecidedBy(live, requestId, decidedBy);
  resolve(decision);
  return true;
}

/**
 * Topic: live approval and question responder status
 * Returns true when a live pending question accepted the owner's reply, or false when orphaned so Watchman falls back to sending a message.
 */
export function respondIncodeQuestion(
  sessionId: string,
  requestId: number,
  reply: UserQuestionReply,
  decidedBy?: ApprovalDecider,
): boolean {
  const live = liveByThread.get(sessionId);
  const resolve = live?.questions.get(requestId);
  if (!live || !resolve) return false;
  noteDecidedBy(live, requestId, decidedBy);
  resolve(reply);
  return true;
}

export async function cancelIncodeTurn(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live) {
    cancelledThreads.add(sessionId);
    return;
  }
  live.cancelled = true;
  live.muteUpdates = true;
  resolveApprovals(live);
  await live.acp
    .notify("session/cancel", { sessionId: live.acpSessionId })
    .catch(() => undefined);
  // incode answers the pending prompt `cancelled` once its turn stops. Waiting
  // for that keeps the next prompt from meeting "a prompt is already running";
  // a turn that never answers is dropped after the grace period.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    live.turns.then(
      () => true,
      () => true,
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), CANCEL_GRACE_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!settled) live.acp.rejectPending(new Error("cancelled"));
}

export async function stopIncodeSession(sessionId: string): Promise<void> {
  cancelledThreads.delete(sessionId);
  const live = liveByThread.get(sessionId);
  liveByThread.delete(sessionId);
  if (live) {
    live.muteUpdates = true;
    live.cancelled = true;
    resolveApprovals(live);
  }
  live?.acp.close();
  unwatchChild(sessionId);
  await killChild(sessionId).catch(() => undefined);
}

export async function forgetIncodeSession(sessionId: string): Promise<void> {
  resumeByThread.delete(sessionId);
  await stopIncodeSession(sessionId);
}

export function bindIncodeSession(
  threadId: string,
  acpSessionId: string,
  cwd: string,
): void {
  const sessionId = acpSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  resumeByThread.set(threadId, { acpSessionId: sessionId, cwd });
}

function attachIncodeChild(
  sessionId: string,
  acp: AcpClient,
  handlers: AcpHandlers,
  liveRef: { current: Live | null },
  muteGate: { current: boolean },
  onInitialEvent: (event: HarnessEvent) => void,
) {
  handlers.onNotification = (method, params) => {
    if (muteGate.current) return;
    const live = liveRef.current;
    if (!live) return;
    handleNotification(live, method, params);
  };
  handlers.onRequest = (id, method, params) => {
    const live = liveRef.current;
    if (!live) {
      void acp
        .respondError(id, {
          code: -32601,
          message: `Method not found: ${method}`,
        })
        .catch(() => undefined);
      return;
    }
    void handleRequest(live, id, method, params);
  };

  const emit = (event: HarnessEvent) => {
    (liveRef.current?.onEvent ?? onInitialEvent)(event);
  };
  watchChild(
    sessionId,
    (line) => acp.pushLine(line),
    (code) => {
      const live = liveRef.current;
      if (live) live.cancelled = true;
      acp.close(new Error("Incord Code exited"));
      liveByThread.delete(sessionId);
      emit({ type: "session.ended", code });
    },
    (line) => {
      console.debug("[watchman] incode stderr", line);
    },
  );
}

async function openOrLoadIncodeSession(
  sessionId: string,
  acp: AcpClient,
  cwd: string,
  canLoad: boolean,
  resume: { acpSessionId: string; cwd: string } | undefined,
  muteGate: { current: boolean },
): Promise<{ setup: unknown; acpSessionId: string; didLoad: boolean }> {
  try {
    await acp.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: CLIENT_CAPABILITIES,
        clientInfo: { name: "watchman", version: "0.1.0" },
      },
      INIT_TIMEOUT_MS,
    );
  } catch (error) {
    throw incodeStartupError(error);
  }

  const sessionEnv = await readSessionEnv(sessionId);
  const metaEnv = sessionEnv ? { _meta: { env: sessionEnv } } : {};

  let setup: unknown;
  let acpSessionId: string | undefined;
  let didLoad = false;
  if (canLoad && resume) {
    muteGate.current = true;
    try {
      setup = await acp.request(
        "session/load",
        { sessionId: resume.acpSessionId, cwd, mcpServers: [], ...metaEnv },
        SESSION_TIMEOUT_MS,
      );
      acpSessionId = incodeSessionId(setup) ?? resume.acpSessionId;
      didLoad = true;
    } catch {
      setup = undefined;
      acpSessionId = undefined;
    } finally {
      muteGate.current = false;
    }
  }

  if (!acpSessionId) {
    try {
      setup = await acp.request(
        "session/new",
        { cwd, mcpServers: [], ...metaEnv },
        SESSION_TIMEOUT_MS,
      );
    } catch (error) {
      throw incodeStartupError(error);
    }
    acpSessionId = incodeSessionId(setup);
  }
  if (!acpSessionId) throw new Error("Incord Code did not return a session id");
  return { setup, acpSessionId, didLoad };
}

async function ensureLive(input: HarnessSessionInput): Promise<Live> {
  const existing = liveByThread.get(input.sessionId);
  if (existing && existing.cwd === input.cwd) {
    existing.onEvent = input.onEvent;
    existing.runtimeMode = input.runtimeMode;
    existing.planning = input.intent === "plan";
    existing.controlsAgents = Boolean(input.controlsAgents);
    return existing;
  }
  if (existing) {
    resumeByThread.delete(input.sessionId);
    await stopIncodeSession(input.sessionId);
  }

  const resume = resumeByThread.get(input.sessionId);
  const canLoad = resume != null && resume.cwd === input.cwd;
  if (resume && resume.cwd !== input.cwd) resumeByThread.delete(input.sessionId);

  const { path } = await resolveIncodeBinary();
  const handlers: AcpHandlers = {};
  const acp = new AcpClient(input.sessionId, handlers);
  const liveRef: { current: Live | null } = { current: null };
  const muteGate = { current: false };
  attachIncodeChild(input.sessionId, acp, handlers, liveRef, muteGate, input.onEvent);

  const planning = input.intent === "plan";
  const cwd = needsHomeDir(input.cwd) ? expandHomeCwd(input.cwd, await homeDir()) : input.cwd.trim();
  await spawnChild(
    input.sessionId,
    path,
    incodeSpawnArgs(incodePermissionMode(input.runtimeMode, planning)),
    cwd,
    undefined,
    "incode",
    {
      eventLog: {
        agent: "incode",
        ...(canLoad && resume ? { providerSessionId: resume.acpSessionId } : {}),
      },
    },
  );

  try {
    const { setup, acpSessionId, didLoad } = await openOrLoadIncodeSession(
      input.sessionId,
      acp,
      cwd,
      canLoad,
      resume,
      muteGate,
    );
    const live: Live = {
      subagents: new AcpSubagents(),
      acp,
      acpSessionId,
      cwd: input.cwd,
      currentModelId: input.model,
      modeId: incodeCurrentModeId(setup) ?? incodePermissionMode(input.runtimeMode, planning),
      configOptions: readIncodeConfigOptions(asRecord(setup)?.configOptions),
      muteUpdates: didLoad,
      cancelled: false,
      runtimeMode: input.runtimeMode,
      planning,
      controlsAgents: Boolean(input.controlsAgents),
      onEvent: input.onEvent,
      approvals: new Map(),
      questions: new Map(),
      turns: Promise.resolve(),
    };
    liveRef.current = live;
    liveByThread.set(input.sessionId, live);
    resumeByThread.set(input.sessionId, { acpSessionId, cwd: input.cwd });
    live.onEvent({ type: "session.providerBound", providerSessionId: acpSessionId });
    live.onEvent({ type: "session.started" });
    return live;
  } catch (error) {
    acp.close(error instanceof Error ? error : new Error(String(error)));
    await stopIncodeSession(input.sessionId);
    throw error;
  }
}

/**
 * The picked agent and model (the entry's native id, `incodeProtocol.ts` `incodeAgentAndModel`) and role (a model
 * setting), when advertised.
 */
async function applyConfigSelection(
  live: Live,
  input: HarnessSessionInput,
): Promise<void> {
  const { agent, model } = incodeAgentAndModel(nativeModelId(input.model));
  const changes = incodeConfigChanges(live.configOptions, {
    agent,
    model,
    role: input.modelSettings?.role,
    effort: input.modelSettings?.effort,
  });
  for (const { configId, value } of changes) {
    const result = await live.acp.request<unknown>(
      "session/set_config_option",
      { sessionId: live.acpSessionId, configId, value },
      CONTROL_TIMEOUT_MS,
    );
    const options = asRecord(result)?.configOptions;
    live.configOptions = Array.isArray(options)
      ? readIncodeConfigOptions(options)
      : live.configOptions.map((option) =>
          option.id === configId ? { ...option, currentValue: value } : option,
        );
  }
}

async function applyRuntimeMode(
  live: Live,
  runtimeMode: RuntimeMode,
  planning: boolean,
): Promise<void> {
  const modeId = incodePermissionMode(runtimeMode, planning);
  if (modeId === live.modeId) return;
  // Fail closed: a rejected change must not leave a wider mode in place.
  await live.acp.request(
    "session/set_mode",
    { sessionId: live.acpSessionId, modeId },
    CONTROL_TIMEOUT_MS,
  );
  live.modeId = modeId;
}

/**
 * Topic: passive API route failure tracking
 * Sends one ACP `session/prompt` turn to a live `incode` process and passively records or clears upstream API route errors.
 */
async function prompt(live: Live, input: SendTurnInput): Promise<void> {
  try {
    const blocks = promptBlocks(input.text, input.attachments ?? []);
    if (blocks.length === 0) return;
    const sessionEnv = isTauri()
      ? await invoke<Record<string, string | null>>("control_session_env", {
          sessionId: input.sessionId,
        }).catch(() => undefined)
      : undefined;
    const result = await live.acp.request(
      "session/prompt",
      {
        sessionId: live.acpSessionId,
        prompt: blocks,
        ...(sessionEnv ? { _meta: { env: sessionEnv } } : {}),
      },
      0,
      // Who wrote the prompt goes to the session event log with the write.
      input.promptParts,
    );
    const stopReason = asRecord(result)?.stopReason;
    if (live.cancelled || stopReason === "cancelled") return;
    if (stopReason != null && stopReason !== "end_turn") {
      live.onEvent({
        type: "session.error",
        message: `Incord Code ended the turn (${String(stopReason)}).`,
      });
      return;
    }
    const completedAgent = incodeAgentAndModel(nativeModelId(live.currentModelId)).agent;
    if (completedAgent) clearApiRouteError(completedAgent);
    live.onEvent({ type: "message.completed" });
    live.onEvent({ type: "reasoning.completed" });
  } catch (error) {
    if (live.cancelled) return;
    const detail = error instanceof Error ? error.message : String(error);
    const failedAgent = incodeAgentAndModel(nativeModelId(live.currentModelId)).agent;
    if (failedAgent) noteApiRouteError(failedAgent, detail);
    live.onEvent({ type: "session.error", message: detail });
    throw error;
  }
}

function handleNotification(live: Live, method: string, params: unknown): void {
  if (method !== "session/update") return;
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  // Picker and mode state stay fresh even while the transcript is muted, so
  // a stale current value never skips or repeats a set call.
  if (
    update?.sessionUpdate === "config_option_update" &&
    Array.isArray(update.configOptions)
  ) {
    const before = live.configOptions;
    live.configOptions = readIncodeConfigOptions(update.configOptions);
    // A standby took over (incode reports the agent serving after the turn): the chat box shows the model that
    // answered, not the one that failed (the owner, 2026-11-27). Watchman's own picks come back in the reply to its
    // set_config_option, never here.
    const served = servedEntry(before, live.configOptions, live.currentModelId, modelsFor("incode"));
    if (served && !live.muteUpdates) {
      live.currentModelId = served;
      live.onEvent({ type: "session.configChanged", model: served, answered: true });
    }
  }
  if (
    update?.sessionUpdate === "current_mode_update" &&
    typeof update.currentModeId === "string"
  ) {
    live.modeId = update.currentModeId;
  }
  if (live.muteUpdates) return;
  for (const event of live.subagents.route(params, eventsFromAcpUpdate(params))) {
    live.onEvent(event);
  }
}

async function handleRequest(
  live: Live,
  id: number,
  method: string,
  params: unknown,
): Promise<void> {
  if (method === "session/request_permission") {
    await handlePermission(live, id, params);
    return;
  }
  if (
    method === "_incord/ask_user_question" ||
    method === "incord/ask_user_question"
  ) {
    await handleAskQuestion(live, id, params);
    return;
  }
  await live.acp
    .respondError(id, { code: -32601, message: `Method not found: ${method}` })
    .catch(() => undefined);
}

function isLeadWatchmanControlCall(live: Live, request: ReturnType<typeof permissionRequestFromAcp>): boolean {
  if (!live.controlsAgents || request.kind !== "execute") return false;
  const lineText = request.preview?.lines?.map((l) => l.text).join("\n");
  const text = [request.title, request.preview?.title, request.preview?.query, lineText]
    .filter(Boolean)
    .join("\n");
  return /\bwatchman(?:\.exe)?["']?\s+(?:control|app)\b/i.test(text);
}

async function handlePermission(
  live: Live,
  id: number,
  params: unknown,
): Promise<void> {
  const request = permissionRequestFromAcp(params);
  if (request.callId) {
    live.onEvent({
      type: "tool.updated",
      callId: request.callId,
      title: request.title,
      kind: request.kind,
      preview: request.preview,
    });
  }

  if (live.planning) {
    const readOnly = request.kind === "read" || request.kind === "search";
    await respondPermission(
      live,
      id,
      permissionOptionId(readOnly ? "allow" : "deny", request.optionIds),
    );
    return;
  }

  if (isLeadWatchmanControlCall(live, request)) {
    await respondPermission(live, id, permissionOptionId("allow", request.optionIds));
    return;
  }

  const automatic = pickAutoOption(
    live.runtimeMode,
    request.kind,
    request.optionIds,
  );
  if (automatic) {
    await respondPermission(live, id, automatic);
    return;
  }

  live.onEvent({
    type: "approval.requested",
    requestId: id,
    title: request.title,
    kind: request.kind,
    callId: request.callId,
    preview: request.preview,
  });
  const decision = await new Promise<ApprovalDecision>((resolve) => {
    live.approvals.set(id, resolve);
  });
  live.approvals.delete(id);
  live.onEvent({ type: "approval.resolved", requestId: id, decision });
  await respondPermission(
    live,
    id,
    permissionOptionId(decision, request.optionIds),
    // Who gave the answer goes to the session event log with it.
    takeDecidedBy(live, id),
  );
}

async function respondPermission(
  live: Live,
  id: number,
  optionId: string,
  origin?: PromptPart[],
): Promise<void> {
  await live.acp.respond(
    id,
    {
      outcome: { outcome: "selected", optionId },
    },
    origin,
  );
}

async function handleAskQuestion(
  live: Live,
  id: number,
  params: unknown,
): Promise<void> {
  const questions = askQuestionsFromAcp(params);
  live.onEvent({
    type: "question.asked",
    requestId: id,
    title: questionPromptTitle(questions),
    questions,
  });

  const reply = await new Promise<UserQuestionReply>((resolve) => {
    live.questions.set(id, resolve);
  });
  live.questions.delete(id);
  live.onEvent({
    type: "question.resolved",
    requestId: id,
    decision: reply.kind,
  });

  await live.acp
    .respond(id, askQuestionResponse(reply, questions), takeDecidedBy(live, id))
    .catch(() => undefined);
}

function resolveApprovals(live: Live): void {
  for (const resolve of live.approvals.values()) resolve("deny");
  live.approvals.clear();
  for (const resolve of live.questions.values()) resolve({ kind: "skipped" });
  live.questions.clear();
}
