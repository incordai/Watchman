// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { modelsFor } from "../../../../features/sessions/model/models";
import { textDefault } from "../../../../features/providers/model/subagentPrefs";
import {
  chatCodexServers,
  killChild,
  resolveCodexBinary,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../core/child";
import { chatHttpServers, codexChatOverrides } from "../../../../features/chat/model/chatServers";
import { loadMcpSources } from "../../../../features/plugins/model/mcpSources";
import { appLog } from "../../../../shared/appLog";
import {
  asRecord,
  buildThreadStartParams,
  buildTurnStartParams,
  isRecoverableThreadResumeError,
  mapCodexNotification,
  stringField,
} from "./codexProtocol";
import type { HarnessEvent } from "../../core/types";
import { JsonRpcClient, type JsonRpcId } from "../../core/jsonRpc";
import type { Attachment, TurnIntent } from "../../../../features/sessions/model/session";

import { mergeStream, streamTextDelta } from "../../core/streamText";

const TEXT_CHILD_ID = "watchman-codex-text";
const INIT_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 45_000;
const TEXT_RUNTIME_MODE = "supervised" as const;

type LiveText = {
  rpc: JsonRpcClient;
  cwd: string;
  providerAccountId?: string;
  threadId: string;
  model: string;
  effort: string;
  serviceTier?: string;
  /** The thread was opened with live web search. */
  research: boolean;
  /** A Chat page reply's process: its MCP servers are the chat's set alone (`chatServers.ts`). */
  chat: boolean;
  /** That set holds Watchman Whiteboard: its turns may draw (`buildTurnStartParams` drawing). */
  drawing: boolean;
  /** Design Studio MCP server is mounted for this process. */
  studio: boolean;
  collecting: boolean;
  output: string;
  closed: boolean;
  turnDone: (() => void) | null;
  turnFailed: ((error: Error) => void) | null;
  onEvent?: (event: HarnessEvent) => void;
};

let live: LiveText | null = null;
let turns: Promise<void> = Promise.resolve();

/**
 * The model a Codex text run (a title, a commit message, a side question) uses: the one asked
 * for, else the text tier's model for Codex (`watchman.subagent_defaults.text.codex` in
 * memory-engine.json, read through `textDefault`: the newest Luna of Codex's list), else the
 * first model of Codex's own list. The research tier (`readOnlyDefault`) is a different
 * entry and stays at high effort. Called by `ensureLive` and `startLive` below.
 */
export function pickTextModel(requested?: string): string {
  const selected = requested?.trim();
  if (selected) return selected;
  const tier = textDefault("codex").model;
  return tier || (modelsFor("codex")[0]?.nativeId ?? "");
}

/**
 * The reasoning effort a Codex text run uses: the one asked for when the model offers it,
 * else the text tier's effort for Codex (`textDefault`: low, the owner, 2026-11-10: short jobs
 * use low) when it offers that, else the model's own default, else its first level. Called by
 * `ensureLive` and `startLive` below.
 */
export function pickTextEffort(
  modelId: string,
  modelSettings?: Record<string, string>,
): string {
  const requested =
    modelSettings?.reasoningEffort?.trim() || modelSettings?.effort?.trim();
  const model = modelsFor("codex").find((entry) => entry.nativeId === modelId);
  const setting = model?.settings?.find(
    (entry) => entry.id === "reasoningEffort",
  );
  const options = setting?.options?.map((option) => option.value) ?? [];
  if (requested && (options.length === 0 || options.includes(requested))) {
    return requested;
  }
  const tier = textDefault("codex").effort;
  if (tier && (options.length === 0 || options.includes(tier))) return tier;
  if (setting?.value && options.includes(setting.value)) return setting.value;
  return options[0] ?? tier;
}

function pickTextServiceTier(
  modelSettings?: Record<string, string>,
): string | undefined {
  const value = modelSettings?.serviceTier?.trim();
  return value || undefined;
}

export async function stopCodexTextPrompt(): Promise<void> {
  await dropLive();
}

/** Start the shared Codex app-server in the background so the first prompt is fast. */
export function warmupCodexText(cwd: string): Promise<void> {
  if (!cwd || cwd === "~") return Promise.resolve();
  const run = turns
    .catch(() => undefined)
    .then(async () => {
      await ensureLive({ cwd });
    });
  turns = run.then(
    () => undefined,
    () => undefined,
  );
  return run.catch(() => undefined);
}

/** Codex app-server turn that reuses a warm process, like Cursor text generation. */
export async function runCodexTextPrompt(input: {
  cwd: string;
  providerAccountId?: string;
  model?: string;
  modelSettings?: Record<string, string>;
  threadId?: string;
  onThreadId?: (threadId: string) => void;
  intent?: TurnIntent;
  research?: boolean;
  /** A Chat page reply: Codex runs with the chat's MCP set alone (`chatServers.ts` codexChatOverrides). */
  explain?: boolean;
  studio?: boolean;
  prompt: string;
  /** Images sent with the prompt (Chat: `chat/model/chatFiles.ts`). */
  attachments?: Attachment[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: HarnessEvent) => void;
}): Promise<string> {
  if (input.model !== undefined && !input.model.trim()) {
    throw new Error("The selected Codex model is unavailable.");
  }
  const run = turns.catch(() => undefined).then(() => promptOnLive(input));
  turns = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function promptOnLive(input: {
  cwd: string;
  providerAccountId?: string;
  model?: string;
  modelSettings?: Record<string, string>;
  threadId?: string;
  onThreadId?: (threadId: string) => void;
  intent?: TurnIntent;
  research?: boolean;
  explain?: boolean;
  prompt: string;
  attachments?: Attachment[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: HarnessEvent) => void;
}): Promise<string> {
  input.signal?.throwIfAborted();
  const session = await ensureLive(input);
  input.signal?.throwIfAborted();
  session.output = "";
  session.collecting = true;
  session.onEvent = input.onEvent;
  const timeoutMs = input.timeoutMs ?? REQUEST_TIMEOUT_MS;
  let abortHandler: (() => void) | undefined;
  const abortPromise = input.signal
    ? new Promise<void>((_, reject) => {
        abortHandler = () => {
          void session.rpc
            .request("turn/interrupt", { threadId: session.threadId })
            .catch(() => undefined);
          reject(new Error("By-the-way request cancelled"));
        };
        input.signal!.addEventListener("abort", abortHandler, { once: true });
        if (input.signal!.aborted) abortHandler();
      })
    : null;

  try {
    const turnPromise = new Promise<void>((resolve, reject) => {
      session.turnDone = resolve;
      session.turnFailed = reject;
    });

    const turnStart = session.rpc.request(
      "turn/start",
      buildTurnStartParams({
        threadId: session.threadId,
        runtimeMode: TEXT_RUNTIME_MODE,
        prompt: input.prompt,
        attachments: input.attachments,
        model: session.model || undefined,
        effort: session.effort,
        serviceTier: session.serviceTier,
        intent: input.intent,
        drawing: session.drawing,
      }),
      timeoutMs,
    );
    await Promise.race([turnStart, ...(abortPromise ? [abortPromise] : [])]);

    await Promise.race([
      turnPromise,
      new Promise<void>((_, reject) => {
        setTimeout(
          () => reject(new Error("Codex text generation timed out")),
          timeoutMs,
        );
      }),
      ...(abortPromise ? [abortPromise] : []),
    ]);

    return session.output;
  } catch (error) {
    await session.rpc
      .request("turn/interrupt", { threadId: session.threadId })
      .catch(() => undefined);
    if (session.closed) await dropLive();
    throw error;
  } finally {
    if (abortHandler && input.signal) {
      input.signal.removeEventListener("abort", abortHandler);
    }
    session.collecting = false;
    session.turnDone = null;
    session.turnFailed = null;
    await dropLive();
  }
}
async function ensureLive(input: {
  cwd: string;
  providerAccountId?: string;
  model?: string;
  modelSettings?: Record<string, string>;
  threadId?: string;
  onThreadId?: (threadId: string) => void;
  research?: boolean;
  explain?: boolean;
  studio?: boolean;
}): Promise<LiveText> {
  const model = pickTextModel(input.model);
  const effort = pickTextEffort(model, input.modelSettings);
  const serviceTier = pickTextServiceTier(input.modelSettings);
  const research = input.research === true;
  const chat = input.explain === true;
  const studio = input.studio === true;
  const requestedThreadId = input.threadId?.trim() || undefined;
  if (live && !live.closed) {
    if (
      live.cwd === input.cwd &&
      live.model === model &&
      live.effort === effort &&
      live.serviceTier === serviceTier &&
      live.research === research &&
      live.chat === chat &&
      live.studio === studio &&
      live.providerAccountId === input.providerAccountId &&
      (!requestedThreadId || live.threadId === requestedThreadId)
    ) {
      input.onThreadId?.(live.threadId);
      return live;
    }
    // Another account, or a chat's MCP set the process was not started with (or the other way): a new process.
    if (live.providerAccountId !== input.providerAccountId || live.chat !== chat || live.studio !== studio) {
      await dropLive();
      const started = await startLive(
        input.cwd,
        input.providerAccountId,
        model,
        effort,
        serviceTier,
        requestedThreadId,
        research,
        chat,
        studio,
      );
      input.onThreadId?.(started.threadId);
      return started;
    }
    try {
      live.model = model;
      live.effort = effort;
      live.serviceTier = serviceTier;
      live.research = research;
      await openThread(live, input.cwd, requestedThreadId);
      input.onThreadId?.(live.threadId);
      return live;
    } catch (error) {
      await dropLive();
      throw error;
    }
  }
  const started = await startLive(
    input.cwd,
    input.providerAccountId,
    model,
    effort,
    serviceTier,
    requestedThreadId,
    research,
    chat,
    studio,
  );
  input.onThreadId?.(started.threadId);
  return started;
}

/**
 * The `-c` overrides that leave a Chat page Codex reply the chat's MCP set alone (`chatServers.ts`), from what
 * Codex itself says it has for this account and folder, and whether the board is among them (then its turns may
 * draw: `buildTurnStartParams` drawing). When Codex cannot be asked, none: the reply runs with Codex's own setup,
 * and the log says so.
 */
export async function codexChatArgs(
  path: string,
  cwd: string,
  account: { provider: "codex"; id: string },
  research: boolean,
  studio = false,
): Promise<{ args: string[]; board: boolean }> {
  try {
    const found = await chatCodexServers(path, cwd, account);
    const set = codexChatOverrides(found, chatHttpServers(research, loadMcpSources(), studio));
    appLog("chat.codex_mcp", `servers=${set.servers.join(",")}${found.board ? "" : " board=none"}`);
    if (set.unswitchable.length) appLog("chat.codex_mcp_unswitchable", set.unswitchable.join(","));
    return { args: set.args, board: found.board };
  } catch (reason) {
    appLog("chat.codex_mcp_failed", String(reason));
    return { args: [], board: false };
  }
}

async function startLive(
  cwd: string,
  providerAccountId?: string,
  model = pickTextModel(),
  effort = pickTextEffort(model),
  serviceTier?: string,
  requestedThreadId?: string,
  research = false,
  chat = false,
  studio = false,
): Promise<LiveText> {
  await dropLive();
  const { path } = await resolveCodexBinary();
  const account = { provider: "codex" as const, id: providerAccountId ?? "default" };
  const chatMcp = chat ? await codexChatArgs(path, cwd, account, research, studio) : { args: [], board: false };
  try {
    return await spawnAndInitLive({
      path,
      cwd,
      account,
      providerAccountId,
      model,
      effort,
      serviceTier,
      requestedThreadId,
      research,
      chat,
      studio,
      chatMcp,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (chatMcp.args.length > 0 && /invalid transport in [`'"]?mcp_servers\./i.test(msg)) {
      appLog("chat.codex_mcp_retry_plain", msg);
      return spawnAndInitLive({
        path,
        cwd,
        account,
        providerAccountId,
        model,
        effort,
        serviceTier,
        requestedThreadId,
        research,
        chat,
        studio,
        chatMcp: { args: [], board: false },
      });
    }
    throw error;
  }
}

async function spawnAndInitLive(opts: {
  path: string;
  cwd: string;
  account: { provider: "codex"; id: string };
  providerAccountId?: string;
  model: string;
  effort: string;
  serviceTier?: string;
  requestedThreadId?: string;
  research: boolean;
  chat: boolean;
  studio: boolean;
  chatMcp: { args: string[]; board: boolean };
}): Promise<LiveText> {
  const {
    path,
    cwd,
    account,
    providerAccountId,
    model,
    effort,
    serviceTier,
    requestedThreadId,
    research,
    chat,
    studio,
    chatMcp,
  } = opts;
  const sessionRef: { session: LiveText | null } = { session: null };
  const rpc = new JsonRpcClient(
    TEXT_CHILD_ID,
    {
      onNotification: (method, params) => {
        handleNotification(sessionRef.session, method, params);
      },
      onRequest: (id, method, params) => {
        void handleServerRequest(rpc, id, method, params);
      },
    },
    { includeJsonrpc: false, label: "codex-text" },
  );

  const session: LiveText = {
    rpc,
    cwd,
    providerAccountId,
    threadId: "",
    model,
    effort,
    serviceTier,
    research,
    chat,
    drawing: chatMcp.board,
    studio,
    collecting: false,
    output: "",
    closed: false,
    turnDone: null,
    turnFailed: null,
  };

  sessionRef.session = session;

  // What Codex says on stderr, kept so a process that dies at once says why (it was dropped before: the owner saw
  // "No reply" with nothing to act on, and the log had no line, 2026-11-20).
  const stderr: string[] = [];
  const exited = (code: number | null) => {
    const said = stderr.slice(-3).join(" ").trim();
    return new Error(`Codex exited (${code ?? "no code"}) before it answered${said ? `: ${said}` : "."}`);
  };
  watchChild(
    TEXT_CHILD_ID,
    (line) => rpc.pushLine(line),
    (code) => {
      const failure = exited(code);
      session.closed = true;
      if (live === session) live = null;
      session.turnFailed?.(failure);
      session.turnDone = null;
      session.turnFailed = null;
      rpc.close(failure);
    },
    (line) => {
      if (line.trim()) stderr.push(line.trim());
      if (stderr.length > 20) stderr.shift();
    },
  );

  try {
    await spawnChild(
      TEXT_CHILD_ID,
      path,
      // The overrides come before the subcommand, as a session's do (`codex.ts`: `[...codexSubagentArgs, "app-server"]`):
      // a flag of the program itself is not for `app-server` to accept.
      [...chatMcp.args, "app-server"],
      cwd,
      account,
      "codex",
    );
    await rpc.request(
      "initialize",
      {
        clientInfo: {
          name: "watchman-text",
          title: "Watchman",
          version: "0.1.0",
        },
        capabilities: { experimentalApi: true },
      },
      INIT_TIMEOUT_MS,
    );
    await rpc.notify("initialized", undefined);
    await openThread(session, cwd, requestedThreadId);
    live = session;
    return session;
  } catch (error) {
    session.closed = true;
    rpc.close(error instanceof Error ? error : new Error(String(error)));
    unwatchChild(TEXT_CHILD_ID);
    await killChild(TEXT_CHILD_ID).catch(() => undefined);
    throw error;
  }
}

async function openThread(
  session: LiveText,
  cwd: string,
  requestedThreadId?: string,
): Promise<void> {
  let opened: { thread?: { id?: string } } | undefined;
  if (requestedThreadId) {
    try {
      opened = await session.rpc.request<{ thread?: { id?: string } }>(
        "thread/resume",
        {
          threadId: requestedThreadId,
          ...buildThreadStartParams({
            cwd,
            runtimeMode: TEXT_RUNTIME_MODE,
            model: session.model || undefined,
            serviceTier: session.serviceTier,
            webSearch: session.research,
          }),
        },
        INIT_TIMEOUT_MS,
      );
    } catch (error) {
      if (!isRecoverableThreadResumeError(error)) throw error;
      opened = undefined;
    }
    if (!opened?.thread?.id?.trim()) opened = undefined;
  }
  if (!opened) {
    opened = await session.rpc.request<{ thread?: { id?: string } }>(
      "thread/start",
      buildThreadStartParams({
        cwd,
        runtimeMode: TEXT_RUNTIME_MODE,
        model: session.model || undefined,
        serviceTier: session.serviceTier,
        webSearch: session.research,
      }),
      INIT_TIMEOUT_MS,
    );
  }
  const threadId = opened.thread?.id?.trim();
  if (!threadId) throw new Error("Codex did not return a thread id");
  session.cwd = cwd;
  session.threadId = threadId;
}
async function dropLive(): Promise<void> {
  const current = live;
  live = null;
  if (current) {
    current.closed = true;
    current.rpc.close();
  }
  unwatchChild(TEXT_CHILD_ID);
  await killChild(TEXT_CHILD_ID).catch(() => undefined);
}

function handleNotification(
  session: LiveText | null,
  method: string,
  params: unknown,
): void {
  if (!session || !session.collecting) {
    if (session && method === "turn/completed") {
      session.turnDone?.();
      session.turnDone = null;
      session.turnFailed = null;
    }
    return;
  }

  const mapped = mapCodexNotification(method, params);
  for (const event of mapped.events) {
    session.onEvent?.(event);
  }

  if (method === "item/agentMessage/delta") {
    const delta = streamTextDelta(asRecord(params)?.delta);
    if (delta) session.output = mergeStream(session.output, delta);
    return;
  }

  if (method === "turn/completed") {
    const turn = asRecord(asRecord(params)?.turn);
    const status = stringField(turn, "status") ?? "completed";
    if (status === "failed") {
      const message =
        stringField(asRecord(turn?.error), "message") ?? "Codex turn failed";
      session.turnFailed?.(new Error(message));
    } else {
      session.turnDone?.();
    }
    session.turnDone = null;
    session.turnFailed = null;
  }
}

async function handleServerRequest(
  rpc: JsonRpcClient,
  id: JsonRpcId,
  method: string,
  _params: unknown,
): Promise<void> {
  // app-server asks for the clock while a thread starts, as in `codex.ts`.
  if (method === "currentTime/read") {
    await rpc
      .respond(id, { currentTimeAt: Math.floor(Date.now() / 1000) })
      .catch(() => undefined);
    return;
  }
  if (
    method === "item/commandExecution/requestApproval" ||
    method === "item/fileChange/requestApproval"
  ) {
    await rpc.respond(id, { decision: "decline" }).catch(() => undefined);
    return;
  }
  if (method === "item/permissions/requestApproval") {
    await rpc.respond(id, { permissions: {} }).catch(() => undefined);
    return;
  }
  // An empty success would approve a request this text call never read.
  await rpc
    .respondError(id, { code: -32601, message: `Method not found: ${method}` })
    .catch(() => undefined);
}
