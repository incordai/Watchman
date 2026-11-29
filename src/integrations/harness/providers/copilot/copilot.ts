// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { nativeModelId } from "../../../../features/sessions/model/models";
import type { RuntimeMode } from "../../../../features/sessions/model/session";
import { AcpClient, type AcpHandlers } from "../../core/acp";
import { AcpSubagents } from "../../core/acpSubagents";
import { killChild, resolveCopilotBinary, spawnChild, unwatchChild, watchChild } from "../../core/child";
import {
  COPILOT_AUTH_HELP,
  copilotArgs,
  copilotEffortArg,
  copilotModeId,
  copilotModes,
  copilotPromptBlocks,
  copilotSessionId,
  copilotStartupError,
  copilotStderrAuthError,
} from "./copilotProtocol";
import { eventsFromAcpUpdate, permissionOptionId, permissionRequestFromAcp, pickAutoOption } from "../grok/grokProtocol";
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

/*
 * GitHub Copilot CLI as a live agent (the owner, 2026-11-19: "add Copilot in every place Claude is"), over ACP
 * (`copilot --acp`, Copilot CLI 1.0.114). The shape is Hermes' (`providers/hermes/hermes.ts`): one CLI process per
 * conversation, its turns in order, approvals asked of the owner or answered by the access level, and a conversation
 * resumed through `session/load`. Copilot's own differences (`copilotProtocol.ts`): the model and the effort are given
 * when it starts, so a change of either starts it again on the same session; its modes are agent and plan.
 */

type Live = {
  subagents: AcpSubagents;
  acp: AcpClient;
  acpSessionId: string;
  cwd: string;
  /** What the CLI was started with: a turn asking for another model or effort starts it again. */
  model: string;
  effort: string | null;
  /** The modes this session advertises (`copilotModes`), and the one set now. */
  modes: string[];
  modeId: string;
  muteUpdates: boolean;
  cancelled: boolean;
  runtimeMode: RuntimeMode;
  planning: boolean;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, (decision: ApprovalDecision) => void>;
  turns: Promise<void>;
};

type Resume = { acpSessionId: string; cwd: string };

const INIT_TIMEOUT_MS = 20_000;
const SESSION_TIMEOUT_MS = 45_000;
const CONTROL_TIMEOUT_MS = 20_000;

const CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
};

const liveByThread = new Map<string, Live>();
const resumeByThread = new Map<string, Resume>();
const cancelledThreads = new Set<string>();

/** Sends one turn to the conversation's Copilot, starting it (or starting it again on a new model or effort) first. */
export async function sendCopilotTurn(input: SendTurnInput): Promise<void> {
  let live: Live;
  try {
    live = await ensureLive(input);
  } catch (error) {
    cancelledThreads.delete(input.sessionId);
    throw error;
  }
  if (cancelledThreads.delete(input.sessionId)) return;

  live.onEvent = input.onEvent;
  live.runtimeMode = input.runtimeMode;
  live.planning = input.intent === "plan";
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      live.cancelled = false;
      live.muteUpdates = false;
      try {
        await applyMode(live, live.planning);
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
    if (liveByThread.get(input.sessionId) === live) await stopCopilotSession(input.sessionId);
    throw error;
  }
}

/** A prompt sent while a turn runs: Copilot takes it into the turn under way. */
export async function steerCopilotTurn(input: SteerTurnInput): Promise<void> {
  const live = liveByThread.get(input.sessionId);
  if (!live) throw new Error("No active GitHub Copilot session");
  const blocks = copilotPromptBlocks(input.text, input.attachments);
  if (blocks.length === 0) return;
  await live.acp.request(
    "session/prompt",
    { sessionId: live.acpSessionId, prompt: blocks },
    CONTROL_TIMEOUT_MS,
    // Who wrote the words goes to the session event log with the write (`session_events.rs`).
    input.promptParts,
  );
}

/**
 * Topic: live approval and question responder status
 * Reports whether a live pending Copilot approval existed to receive the decision.
 */
export function respondCopilotApproval(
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

export async function cancelCopilotTurn(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live) {
    cancelledThreads.add(sessionId);
    return;
  }
  live.cancelled = true;
  live.muteUpdates = true;
  resolveApprovals(live);
  await live.acp.notify("session/cancel", { sessionId: live.acpSessionId }).catch(() => undefined);
  live.acp.rejectPending(new Error("cancelled"));
}

export async function stopCopilotSession(sessionId: string): Promise<void> {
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

export async function forgetCopilotSession(sessionId: string): Promise<void> {
  resumeByThread.delete(sessionId);
  await stopCopilotSession(sessionId);
}

export function bindCopilotSession(threadId: string, acpSessionId: string, cwd: string): void {
  const sessionId = acpSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  resumeByThread.set(threadId, { acpSessionId: sessionId, cwd });
}

/** The model and effort a turn asks Copilot for, as its command line names them. */
function wanted(input: HarnessSessionInput): { model: string; effort: string | null } {
  return { model: nativeModelId(input.model).trim(), effort: copilotEffortArg(input.modelSettings) };
}

async function ensureLive(input: HarnessSessionInput): Promise<Live> {
  const want = wanted(input);
  const existing = liveByThread.get(input.sessionId);
  if (existing && existing.cwd === input.cwd && existing.model === want.model && existing.effort === want.effort) {
    existing.onEvent = input.onEvent;
    existing.runtimeMode = input.runtimeMode;
    existing.planning = input.intent === "plan";
    return existing;
  }
  if (existing) {
    // Another folder starts a new conversation; another model or effort carries this one on (`session/load` below).
    if (existing.cwd !== input.cwd) resumeByThread.delete(input.sessionId);
    await stopCopilotSession(input.sessionId);
  }

  const resume = resumeByThread.get(input.sessionId);
  const canLoad = resume != null && resume.cwd === input.cwd;
  if (resume && resume.cwd !== input.cwd) resumeByThread.delete(input.sessionId);

  const { path } = await resolveCopilotBinary();
  const handlers: AcpHandlers = {};
  const acp = new AcpClient(input.sessionId, handlers);
  const liveRef: { current: Live | null } = { current: null };
  const muteGate = { current: false };

  handlers.onNotification = (method, params) => {
    if (muteGate.current) return;
    const live = liveRef.current;
    if (!live || live.muteUpdates) return;
    handleNotification(live, method, params);
  };
  handlers.onRequest = (id, method, params) => {
    const live = liveRef.current;
    if (!live) {
      void acp.respondError(id, { code: -32601, message: `Method not found: ${method}` }).catch(() => undefined);
      return;
    }
    void handleRequest(live, id, method, params);
  };

  const emit = (event: HarnessEvent) => {
    (liveRef.current?.onEvent ?? input.onEvent)(event);
  };
  watchChild(
    input.sessionId,
    (line) => acp.pushLine(line),
    (code) => {
      const live = liveRef.current;
      if (live) live.cancelled = true;
      acp.close(new Error("GitHub Copilot exited"));
      liveByThread.delete(input.sessionId);
      emit({ type: "session.ended", code });
    },
    (line) => {
      console.debug("[watchman] copilot stderr", line);
      const message = copilotStderrAuthError(line);
      if (message) emit({ type: "session.error", message });
    },
  );

  await spawnChild(
    input.sessionId,
    path,
    copilotArgs(want.model, want.effort),
    input.cwd,
    undefined,
    "copilot",
    // The chat's whole stream goes to the session event log where the desktop reads it
    // (`session_events.rs`); the session id is known now only when this one is resumed.
    { eventLog: { agent: "copilot", ...(canLoad && resume ? { providerSessionId: resume.acpSessionId } : {}) } },
  );

  try {
    try {
      await acp.request(
        "initialize",
        { protocolVersion: 1, clientCapabilities: CLIENT_CAPABILITIES, clientInfo: { name: "watchman", version: "0.1.0" } },
        INIT_TIMEOUT_MS,
      );
    } catch (error) {
      throw copilotStartupError(error);
    }

    let setup: unknown;
    let acpSessionId: string | undefined;
    let didLoad = false;
    if (canLoad && resume) {
      muteGate.current = true;
      try {
        setup = await acp.request("session/load", { sessionId: resume.acpSessionId, cwd: input.cwd, mcpServers: [] }, SESSION_TIMEOUT_MS);
        acpSessionId = copilotSessionId(setup) ?? resume.acpSessionId;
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
        setup = await acp.request("session/new", { cwd: input.cwd, mcpServers: [] }, SESSION_TIMEOUT_MS);
      } catch (error) {
        throw copilotStartupError(error);
      }
      acpSessionId = copilotSessionId(setup);
    }
    if (!acpSessionId) throw new Error("GitHub Copilot did not return a session id");

    const live: Live = {
      subagents: new AcpSubagents(),
      acp,
      acpSessionId,
      cwd: input.cwd,
      model: want.model,
      effort: want.effort,
      modes: copilotModes(setup),
      modeId: "",
      muteUpdates: didLoad,
      cancelled: false,
      runtimeMode: input.runtimeMode,
      planning: input.intent === "plan",
      onEvent: input.onEvent,
      approvals: new Map(),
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
    await stopCopilotSession(input.sessionId);
    throw error;
  }
}

async function applyMode(live: Live, planning: boolean): Promise<void> {
  const modeId = copilotModeId(planning, live.modes);
  // A Copilot that advertises no such mode is left in its own; planning is still read-only (`handlePermission`).
  if (!modeId || modeId === live.modeId) return;
  await live.acp.request("session/set_mode", { sessionId: live.acpSessionId, modeId }, CONTROL_TIMEOUT_MS);
  live.modeId = modeId;
}

async function prompt(live: Live, input: SendTurnInput): Promise<void> {
  try {
    const blocks = copilotPromptBlocks(input.text, input.attachments);
    if (blocks.length === 0) return;
    // Who wrote the prompt goes to the session event log with the write (`session_events.rs`).
    await live.acp.request("session/prompt", { sessionId: live.acpSessionId, prompt: blocks }, 0, input.promptParts);
    if (live.cancelled) return;
    live.onEvent({ type: "message.completed" });
    live.onEvent({ type: "reasoning.completed" });
  } catch (error) {
    if (live.cancelled) return;
    const detail = error instanceof Error ? error.message : String(error);
    live.onEvent({
      type: "session.error",
      message: /auth|login|sign in|credential|token/i.test(detail) ? `${detail.trim()}\n\n${COPILOT_AUTH_HELP}` : detail,
    });
    throw error;
  }
}

function handleNotification(live: Live, method: string, params: unknown): void {
  if (method !== "session/update") return;
  for (const event of live.subagents.route(params, eventsFromAcpUpdate(params))) live.onEvent(event);
}

async function handleRequest(live: Live, id: number, method: string, params: unknown): Promise<void> {
  if (method === "session/request_permission") {
    await handlePermission(live, id, params);
    return;
  }
  await live.acp.respondError(id, { code: -32601, message: `Method not found: ${method}` }).catch(() => undefined);
}

async function handlePermission(live: Live, id: number, params: unknown): Promise<void> {
  const request = permissionRequestFromAcp(params);
  if (request.callId) {
    live.onEvent({ type: "tool.updated", callId: request.callId, title: request.title, kind: request.kind, preview: request.preview });
  }

  if (live.planning) {
    const readOnly = request.kind === "read" || request.kind === "search";
    await respondPermission(live, id, permissionOptionId(readOnly ? "allow" : "deny", request.optionIds));
    return;
  }

  const automatic = pickAutoOption(live.runtimeMode, request.kind, request.optionIds);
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
  // Who gave the answer goes to the session event log with it.
  await respondPermission(live, id, permissionOptionId(decision, request.optionIds), takeDecidedBy(live, id));
}

async function respondPermission(live: Live, id: number, optionId: string, origin?: PromptPart[]): Promise<void> {
  await live.acp.respond(id, { outcome: { outcome: "selected", optionId } }, origin);
}

function resolveApprovals(live: Live): void {
  for (const resolve of live.approvals.values()) resolve("deny");
  live.approvals.clear();
}
