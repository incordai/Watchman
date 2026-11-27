// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { modelsFor } from "../../../../features/sessions/model/models";
import { textDefault } from "../../../../features/providers/model/subagentPrefs";
import { resolveSpecModel } from "../../core/modelNewest";
import {
  killChild,
  resolveClaudeBinary,
  spawnChild,
  unwatchChild,
  watchChild,
  writeChild,
} from "../../core/child";
import { isAgentToolName } from "../../core/preview";
import {
  assistantTextBlocks,
  buildClaudeSpawnArgs,
  buildClaudeUserMessage,
  inputJsonDeltaFromEvent,
  isClaudeUltracodeEffort,
  normalizeClaudeCliEffort,
  parseJsonLine,
  previewFromTool,
  resolveClaudeApiModelId,
  streamDeltaFromEvent,
  stringField,
  summarizeToolRequest,
  toolKindFromName,
  toolStartFromEvent,
  toolTitle,
  tryParseJsonRecord,
  turnMetricsFromResult,
  turnStatusFromResult,
  type ClaudeMcpServer,
} from "./claudeProtocol";
import { invoke } from "@tauri-apps/api/core";
import type { Attachment, TurnIntent } from "../../../../features/sessions/model/session";
import type { HarnessEvent } from "../../core/types";
import { mergeStream } from "../../core/streamText";
import { explainField } from "../../../../features/explain/model/explainTool";
import { MEMORY_ENGINE_ORIGIN } from "../../../../features/memory/model/memoryEngine";
import { ENGINE_API } from "../../../../config/engineApi";
import { loadMcpSources, mcpServerName, type McpSource } from "../../../../features/plugins/model/mcpSources";

const TEXT_CHILD_ID = "watchman-claude-text";
const INIT_TIMEOUT_MS = 8_000;
const REQUEST_TIMEOUT_MS = 45_000;
/**
 * A research reply looks up, then reads, then answers: each step is a turn.
 * One turn (a plain reply) ended at `error_max_turns` with no text as soon as
 * Claude reached for a web tool; eight took a search-and-read reply to the end.
 */
const RESEARCH_MAX_TURNS = 8;
/**
 * The only tools a research reply has, pre-approved because an isolated spawn
 * can't answer a permission prompt. Read-only by construction: no edit, write
 * or shell tool exists in the session. Plan mode is not used here — its
 * instructions made Claude refuse to search at all ("I can only read and plan").
 */
const RESEARCH_TOOLS = ["WebSearch", "WebFetch"] as const;
/** What a side question reads the project with; none of them can change anything. */
const READ_TOOLS = ["Read", "Glob", "Grep"] as const;

/**
 * The owner's news sources switched on (Settings › Plugins › MCP sources,
 * `mcpSources.ts` loadMcpSources), as the MCP servers a research reply has and
 * the tools it may run without a prompt (`mcp__<source id>__*`). The isolated
 * spawn has no MCP server of its own (`--strict-mcp-config`), so without them
 * Claude only had the web (the owner, 2026-10-30: "trendkia is still not used
 * by any AI model in chat").
 */
export function newsSourceTools(sources: readonly McpSource[]): {
  servers: Record<string, { type: "http"; url: string }>;
  allowed: string[];
} {
  const servers: Record<string, { type: "http"; url: string }> = {};
  for (const source of sources) {
    const name = mcpServerName(source.id);
    if (source.enabled && name && source.url.trim()) servers[name] = { type: "http", url: source.url.trim() };
  }
  return { servers, allowed: Object.keys(servers).map((name) => `mcp__${name}__*`) };
}

type TextSettings = {
  key: string;
  launchModel: string;
  effort?: string;
  promptEffort?: string;
  settings: Record<string, boolean>;
  permissionMode?: "plan";
  maxTurns?: number;
  tools?: readonly string[];
  allowedTools?: readonly string[];
  mcpServers?: Record<string, ClaudeMcpServer>;
};

/** Watchman Whiteboard's stdio server, as the engine gave it to every agent (src-tauri memory_engine/chat_board.rs). */
export type ChatBoardServer = Extract<ClaudeMcpServer, { type: "stdio" }>;

/** The board's tools as Claude names them (its server is `whiteboard` in every agent, Inmem providers::whiteboard). */
const BOARD_TOOLS = "mcp__whiteboard__*";
/** Design Studio media tools (`studio` HTTP MCP server on the local engine). */
const STUDIO_TOOLS = "mcp__studio__*";

/**
 * The board for a Chat page reply: this install's board as the engine wired it into Claude, or null when there is
 * none (no board shipped, not wired yet, no Node, or not in the app). Asked for each reply: the entry can change.
 */
export async function chatBoardServer(): Promise<ChatBoardServer | null> {
  try {
    const server = await invoke<ChatBoardServer | null>("chat_whiteboard_server");
    return server && server.type === "stdio" && server.command && Array.isArray(server.args) ? server : null;
  } catch {
    return null;
  }
}

type InFlightTool = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  partialJson: string;
  title: string;
};

type LiveText = {
  cwd: string;
  providerAccountId?: string;
  model: string;
  settingsKey: string;
  collecting: boolean;
  output: string;
  /**
   * Where the current assistant message's text starts in `output`. Claude resends each message's full text when the
   * message ends (an `assistant` record), and that copy holds THIS message only: a reply that used a tool is two
   * messages, so the copy of the second is reconciled with the second's text, never with the whole reply (which
   * appended it twice: the owner saw a Chat reply with its last paragraph doubled, Mac, 2026-11-18).
   */
  messageStart: number;
  closed: boolean;
  ready: boolean;
  turnDone: (() => void) | null;
  turnFailed: ((error: Error) => void) | null;
  readyDone: (() => void) | null;
  onEvent?: (event: HarnessEvent) => void;
  toolsByIndex: Map<number, InFlightTool>;
  toolsById: Map<string, InFlightTool>;
  /** The MCP servers the process started with that did not connect (`mcpServerProblems`), from its init. */
  mcpProblems: string[];
};

/**
 * The MCP servers a Claude process's init line reports as anything but
 * connected, as "<name> (<status>)". The chat process is given the news
 * sources and nothing else (`--strict-mcp-config`): one that did not connect
 * leaves Claude with no news tools, and without this it only said so by
 * claiming it had no access.
 */
export function mcpServerProblems(init: Record<string, unknown>): string[] {
  const servers = init.mcp_servers;
  if (!Array.isArray(servers)) return [];
  const problems: string[] = [];
  for (const server of servers) {
    const name = stringField(server as Record<string, unknown>, "name");
    const status = stringField(server as Record<string, unknown>, "status");
    if (name && status && status !== "connected") problems.push(`${name} (${status})`);
  }
  return problems;
}

let live: LiveText | null = null;
let turns: Promise<void> = Promise.resolve();

export function textSettings(
  model: string,
  modelSettings?: Record<string, string>,
  intent?: TurnIntent,
  research = false,
  /** Watchman's own helpers (titles, commit messages): text only, no tool can touch the project. */
  noTools = false,
  /** The owner's MCP sources; a research reply gets the ones switched on. */
  sources: readonly McpSource[] = research ? loadMcpSources() : [],
  /** With research: the project's files can be read too (a /btw). */
  readFiles = false,
  /** A Chat page reply: it may answer with the engine's `explain` tool (`EXPLAIN_TOOL`). */
  explain = false,
  /** With `explain` (a Chat page reply): Watchman Whiteboard's server, its tools pre-approved (`chatBoardServer`). */
  board: ChatBoardServer | null = null,
  /** A Design page reply: mounts the Studio MCP server and pre-approves `mcp__studio__*`. */
  studio = false,
): TextSettings {
  const withExplain = explain && !noTools;
  const withBoard = withExplain ? board : null;
  const withStudio = studio && !noTools;
  const news = research ? newsSourceTools(sources) : { servers: {}, allowed: [] };
  const effort = modelSettings?.effort?.trim() || undefined;
  const context = modelSettings?.context?.trim() || undefined;
  const thinking = modelSettings?.thinking === "true";
  const fast = modelSettings?.fast === "true";
  const readOnly = intent === "plan";
  const settings: Record<string, boolean> = {};
  if (thinking) settings.alwaysThinkingEnabled = true;
  if (fast) settings.fastMode = true;
  if (isClaudeUltracodeEffort(effort)) settings.ultracode = true;
  const base = textTools(research, readFiles, readOnly, noTools, news);
  const tools = withBoard || withStudio ? drawingTools(base) : base;
  return {
    key: JSON.stringify({
      effort,
      context,
      thinking,
      fast,
      readOnly,
      research,
      readFiles,
      noTools,
      news: news.servers,
      explain: withExplain,
      board: withBoard,
      studio: withStudio,
    }),
    launchModel: resolveClaudeApiModelId(model, context),
    effort: normalizeClaudeCliEffort(effort, model),
    promptEffort: effort,
    settings,
    ...tools,
    // The engine's memory server with its explain tool alone pre-approved, Watchman Whiteboard, and on the Design
    // page the Studio MCP server (`mcp__studio__*`).
    ...(withExplain || withStudio
      ? {
          allowedTools: [
            ...(tools.allowedTools ?? []),
            ...(withExplain ? [EXPLAIN_TOOL] : []),
            ...(withBoard ? [BOARD_TOOLS] : []),
            ...(withStudio ? [STUDIO_TOOLS] : []),
          ],
          mcpServers: {
            ...tools.mcpServers,
            ...(withExplain ? { memory: { type: "http" as const, url: `${MEMORY_ENGINE_ORIGIN}${ENGINE_API.account.mcp}` } } : {}),
            ...(withBoard ? { whiteboard: withBoard } : {}),
            ...(withStudio ? { studio: { type: "http" as const, url: `${MEMORY_ENGINE_ORIGIN}${ENGINE_API.studio.mcp}` } } : {}),
          },
        }
      : {}),
  };
}

/** The turns a research chat that draws on the board may take: a step-by-step drawing is one call per step. */
const BOARD_MAX_TURNS = 40;

/**
 * A Chat page reply with Watchman Whiteboard (the lead, 2026-11-17: plan mode must not hold the board's draws, nor
 * the research chat's 8 turns cut a drawing short): no plan mode, and no built-in tool but the web ones a research
 * reply has, so only the pre-approved tools (the web, news, explain, the board) exist to act; more turns for research.
 */
function drawingTools(tools: ReturnType<typeof textTools>): ReturnType<typeof textTools> {
  return {
    ...tools,
    permissionMode: undefined,
    tools: tools.tools ?? [],
    maxTurns: tools.maxTurns === undefined ? undefined : Math.max(tools.maxTurns, BOARD_MAX_TURNS),
  };
}

/** The engine's explain tool as Claude names it (`features/explain/model/explainTool.ts`). */
const EXPLAIN_TOOL = "mcp__memory__explain";

/**
 * What a text run may use. A read-only side question may read files and search to answer, so it gets no turn
 * limit: one turn ended it before any tool's answer came back. A /btw (useBtwThreads.ts, `readFiles`) has the
 * web and the project's files, all pre-approved, no plan mode: plan mode's instructions make Claude refuse to
 * search (`RESEARCH_TOOLS`). Still no edit or shell tool.
 */
function textTools(
  research: boolean,
  readFiles: boolean,
  readOnly: boolean,
  noTools: boolean,
  news: ReturnType<typeof newsSourceTools>,
): Pick<TextSettings, "tools" | "allowedTools" | "mcpServers" | "maxTurns" | "permissionMode"> {
  if (research && readFiles) {
    return {
      tools: [...RESEARCH_TOOLS, ...READ_TOOLS],
      allowedTools: [...RESEARCH_TOOLS, ...READ_TOOLS, ...news.allowed],
      mcpServers: news.servers,
    };
  }
  if (research) {
    return {
      maxTurns: RESEARCH_MAX_TURNS,
      tools: RESEARCH_TOOLS,
      allowedTools: [...RESEARCH_TOOLS, ...news.allowed],
      mcpServers: news.servers,
    };
  }
  if (readOnly) return { permissionMode: "plan" };
  return noTools ? { tools: [] } : {};
}

/**
 * The model a Claude text run uses: the one asked for, else the text tier's model for Claude
 * (`textDefault("claude")`, `watchman.subagent_defaults.text.claude` in memory-engine.json: a family
 * alias, which the CLI resolves to the newest of that family itself), else "" (the CLI's own
 * default). No model or family is written in code. Called by `promptOnLive`.
 */
export function pickTextModel(requested?: string): string {
  const selected = requested?.trim();
  if (selected) return selected;
  return textDefault("claude").model;
}

/**
 * The listed model a Claude text run's `model` stands for: an id as itself, a family alias as the
 * newest of that family in Claude's live list (`resolveSpecModel`, the same reading the settings'
 * `newest:` entries get). Called by `textRunSettings`, for the levels that model offers.
 */
function listedTextModel(model: string) {
  return resolveSpecModel("claude", model, modelsFor("claude"));
}

/**
 * The settings a Claude text run uses. Watchman's own helpers (`noTools`: a title from
 * `claudeTitle.ts`, a commit message, PR text or branch name from `claudeGit.ts`) that ask for no
 * effort run at the text tier's effort for Claude (`textDefault("claude")`, `watchman.subagent_defaults.text`
 * in memory-engine.json: low, the owner, 2026-11-11: titles never at medium or high) when `model`
 * offers that level in Claude's model list (`claudeCatalog.ts` `effortSetting`); a model with no
 * effort setting gets none, as before. Any other run, or one that names an effort, is passed as given.
 * Sibling: Codex's `pickTextEffort` (`providers/codex/codexText.ts`). Called by `promptOnLive` below.
 */
export function textRunSettings(
  model: string,
  modelSettings: Record<string, string> | undefined,
  noTools: boolean | undefined,
): Record<string, string> | undefined {
  if (!noTools || modelSettings?.effort?.trim()) return modelSettings;
  const tier = textDefault("claude").effort;
  if (!tier) return modelSettings;
  // A title names a family alias (`title_model_default.fallback`): its levels are the newest of that family's.
  const row = listedTextModel(model);
  const options = row?.settings?.find((entry) => entry.id === "effort")?.options?.map((option) => option.value) ?? [];
  if (!options.includes(tier)) return modelSettings;
  return { ...modelSettings, effort: tier };
}

export async function stopClaudeTextPrompt(): Promise<void> {
  await dropLive();
}

export function warmupClaudeText(cwd: string): Promise<void> {
  if (!cwd || cwd === "~") return Promise.resolve();
  const run = turns
    .catch(() => undefined)
    .then(async () => {
      await ensureLive(cwd);
    });
  turns = run.then(
    () => undefined,
    () => undefined,
  );
  return run.catch(() => undefined);
}

export async function runClaudeTextPrompt(input: {
  cwd: string;
  providerAccountId?: string;
  model?: string;
  modelSettings?: Record<string, string>;
  intent?: TurnIntent;
  research?: boolean;
  /** With research: the project's files can be read too (a /btw). */
  readFiles?: boolean;
  /** Text only: no built-in tools (Watchman's own titles and git helpers). */
  noTools?: boolean;
  /** A Chat page reply, which may explain with the engine's `explain` tool. */
  explain?: boolean;
  studio?: boolean;
  prompt: string;
  /** Images sent with the prompt (Chat: `chat/model/chatFiles.ts`). */
  attachments?: Attachment[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: HarnessEvent) => void;
}): Promise<string> {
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
  intent?: TurnIntent;
  research?: boolean;
  readFiles?: boolean;
  noTools?: boolean;
  explain?: boolean;
  studio?: boolean;
  prompt: string;
  attachments?: Attachment[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: HarnessEvent) => void;
}): Promise<string> {
  input.signal?.throwIfAborted();
  const model = pickTextModel(input.model);
  const board = input.explain && !input.noTools ? await chatBoardServer() : null;
  input.signal?.throwIfAborted();
  const settings = textSettings(
    model,
    textRunSettings(model, input.modelSettings, input.noTools),
    input.intent,
    input.research,
    input.noTools,
    undefined,
    input.readFiles,
    input.explain,
    board,
    input.studio,
  );
  const session = await ensureLive(
    input.cwd,
    input.providerAccountId,
    model,
    settings,
  );
  input.signal?.throwIfAborted();
  session.output = "";
  session.messageStart = 0;
  session.collecting = true;
  session.onEvent = input.onEvent;
  for (const problem of session.mcpProblems) {
    input.onEvent?.({ type: "status", text: `The news source ${problem} did not connect`, key: "mcp-source" });
  }
  session.toolsByIndex = new Map();
  session.toolsById = new Map();
  const timeoutMs = input.timeoutMs ?? REQUEST_TIMEOUT_MS;
  let abortHandler: (() => void) | undefined;
  const abortPromise = input.signal
    ? new Promise<never>((_, reject) => {
        const cancel = () => {
          session.turnFailed?.(new Error("By-the-way request cancelled"));
          reject(new Error("By-the-way request cancelled"));
        };
        abortHandler = cancel;
        input.signal!.addEventListener("abort", cancel, { once: true });
        if (input.signal!.aborted) cancel();
      })
    : null;

  try {
    const turnPromise = new Promise<void>((resolve, reject) => {
      session.turnDone = resolve;
      session.turnFailed = reject;
    });

    await writeChild(
      TEXT_CHILD_ID,
      JSON.stringify(
        buildClaudeUserMessage({
          text: input.prompt,
          attachments: input.attachments,
          effort: settings.promptEffort,
        }),
      ),
    );

    await Promise.race([
      turnPromise,
      new Promise<void>((_, reject) => {
        setTimeout(
          () => reject(new Error("Claude text generation timed out")),
          timeoutMs,
        );
      }),
      ...(abortPromise ? [abortPromise] : []),
    ]);

    const output = session.output.trim();
    if (!output) throw new Error("Claude returned empty output.");
    return output;
  } catch (error) {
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

async function ensureLive(
  cwd: string,
  providerAccountId?: string,
  requestedModel?: string,
  requestedSettings?: TextSettings,
): Promise<LiveText> {
  const model = pickTextModel(requestedModel);
  const settings = requestedSettings ?? textSettings(model);
  if (
    live &&
    !live.closed &&
    live.cwd === cwd &&
    live.providerAccountId === providerAccountId &&
    live.model === model &&
    live.settingsKey === settings.key
  ) {
    return live;
  }
  await dropLive();
  return startLive(cwd, providerAccountId, model, settings);
}

async function startLive(
  cwd: string,
  providerAccountId?: string,
  model = pickTextModel(),
  settings = textSettings(model),
): Promise<LiveText> {
  const { path } = await resolveClaudeBinary();
  const session: LiveText = {
    cwd,
    providerAccountId,
    model,
    settingsKey: settings.key,
    collecting: false,
    output: "",
    messageStart: 0,
    closed: false,
    ready: false,
    turnDone: null,
    turnFailed: null,
    readyDone: null,
    toolsByIndex: new Map(),
    toolsById: new Map(),
    mcpProblems: [],
  };

  watchChild(
    TEXT_CHILD_ID,
    (line) => handleLine(session, line),
    () => {
      session.closed = true;
      if (live === session) live = null;
      session.turnFailed?.(new Error("Claude text generator exited"));
      session.readyDone?.();
      session.turnDone = null;
      session.turnFailed = null;
      session.readyDone = null;
    },
  );

  try {
    await spawnChild(
      TEXT_CHILD_ID,
      path,
      buildClaudeSpawnArgs({
        isolated: true,
        model: settings.launchModel,
        effort: settings.effort,
        settings: settings.settings,
        permissionMode: settings.permissionMode,
        maxTurns: settings.maxTurns,
        tools: settings.tools,
        allowedTools: settings.allowedTools,
        mcpServers: settings.mcpServers,
      }),
      cwd,
      { provider: "claude", id: providerAccountId ?? "default" },
      "claude",
    );
    live = session;
    await waitForReady(session, INIT_TIMEOUT_MS);
    return session;
  } catch (error) {
    session.closed = true;
    unwatchChild(TEXT_CHILD_ID);
    await killChild(TEXT_CHILD_ID).catch(() => undefined);
    throw error;
  }
}

async function dropLive(): Promise<void> {
  const current = live;
  live = null;
  if (current) {
    current.closed = true;
    current.readyDone?.();
    current.turnFailed?.(new Error("Claude text generator stopped"));
    current.turnDone = null;
    current.turnFailed = null;
    current.readyDone = null;
  }
  unwatchChild(TEXT_CHILD_ID);
  await killChild(TEXT_CHILD_ID).catch(() => undefined);
}

/**
 * The reply with one assistant message's full text (`snapshot`) put in place of what streamed for that message: the
 * text before `messageStart` (earlier messages, ended by a tool call) is kept as it is, and only this message's part is
 * reconciled with the copy. The next message's text starts after it. Called by [`handleLine`].
 */
export function withMessageSnapshot(session: { output: string; messageStart: number }, snapshot: string): string {
  const before = session.output.slice(0, session.messageStart);
  const merged = before + mergeStream(session.output.slice(session.messageStart), snapshot);
  session.messageStart = merged.length;
  return merged;
}

function handleLine(session: LiveText, line: string): void {
  const rec = parseJsonLine(line);
  if (!rec) return;
  const type = stringField(rec, "type");
  if (
    type === "system" &&
    (stringField(rec, "subtype") === "init" ||
      stringField(rec, "subtype") === "initialized")
  ) {
    session.ready = true;
    session.mcpProblems = mcpServerProblems(rec);
    session.readyDone?.();
    session.readyDone = null;
  }
  if (!session.collecting) return;
  if (type === "assistant") {
    const snapshot = assistantTextBlocks(rec).join("");
    if (snapshot) session.output = withMessageSnapshot(session, snapshot);
    return;
  }
  if (type === "stream_event") {
    handleStreamEvent(session, rec);
    return;
  }
  if (type === "result") {
    // What the call cost, as a coding session's turn reports it (claude.ts
    // `handleResult`). Each prompt runs in a process of its own (`promptOnLive`
    // drops it after), so the running total is this call's cost.
    const metrics = turnMetricsFromResult(rec);
    if (metrics) {
      session.onEvent?.({
        type: "turn.metrics",
        ...metrics,
        ...(metrics.costTotalUsd != null ? { costUsd: metrics.costTotalUsd } : {}),
      });
    }
    const result = turnStatusFromResult(rec);
    if (result.status === "failed") {
      session.turnFailed?.(new Error(result.error ?? "Claude turn failed"));
    } else {
      session.turnDone?.();
    }
    session.turnDone = null;
    session.turnFailed = null;
  }
}

function handleStreamEvent(
  session: LiveText,
  rec: Record<string, unknown>,
): void {
  const delta = streamDeltaFromEvent(rec);
  if (delta) {
    if (delta.kind === "assistant") {
      session.output = mergeStream(session.output, delta.text);
      session.onEvent?.({ type: "message.delta", text: delta.text });
    } else {
      session.onEvent?.({ type: "reasoning.delta", text: delta.text });
    }
    return;
  }

  const started = toolStartFromEvent(rec);
  if (started) {
    const tool: InFlightTool = {
      id: started.id,
      name: started.name,
      input: started.input,
      partialJson: "",
      title: toolTitle(started.name, started.input),
    };
    if (started.index >= 0) session.toolsByIndex.set(started.index, tool);
    session.toolsById.set(started.id, tool);
    session.onEvent?.({
      type: "tool.started",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      ...(isAgentToolName(tool.name) && stringField(tool.input, "model")
        ? { agentModel: stringField(tool.input, "model") }
        : {}),
      status: isAgentToolName(tool.name) ? "in_progress" : "pending",
      preview: previewFromTool(tool.name, tool.input),
      ...explainField(tool.name, tool.input),
    });
    return;
  }

  const jsonDelta = inputJsonDeltaFromEvent(rec);
  if (!jsonDelta) return;
  const tool = session.toolsByIndex.get(jsonDelta.index);
  if (!tool) return;
  tool.partialJson += jsonDelta.partial;
  const parsed = tryParseJsonRecord(tool.partialJson);
  if (!parsed) return;
  tool.input = parsed;
  tool.title = toolTitle(tool.name, parsed);
  session.onEvent?.({
    type: "tool.updated",
    callId: tool.id,
    title: tool.title,
    kind: toolKindFromName(tool.name),
    ...(isAgentToolName(tool.name) && stringField(tool.input, "model")
      ? { agentModel: stringField(tool.input, "model") }
      : {}),
    status: "pending",
    detail: summarizeToolRequest(tool.name, parsed),
    preview: previewFromTool(tool.name, parsed),
    ...explainField(tool.name, parsed),
  });
}

function waitForReady(session: LiveText, timeoutMs: number): Promise<void> {
  if (session.ready) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      session.readyDone = null;
      resolve();
    }, timeoutMs);
    session.readyDone = () => {
      clearTimeout(timer);
      if (session.closed) {
        reject(new Error("Claude text generator exited"));
        return;
      }
      resolve();
    };
  });
}
