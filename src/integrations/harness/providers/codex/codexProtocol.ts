// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type {
  Attachment,
  RuntimeMode,
  TaskListItem,
  ToolPreview,
  TurnIntent,
  TurnMetrics,
} from "../../../../features/sessions/model/session";
import {
  attachmentPath,
  attachmentPathText,
  attachmentReadText,
  isVisionImage,
  normalizeImageMime,
  promptText,
} from "../../../../features/sessions/model/attachments";
import { displayPath } from "../../../../shared/lib/paths";
import { CODEX_COMPACT_PROMPT } from "../../core/compactPrompt";
import { normalizeTaskListStatus } from "../../../../features/sessions/model/taskList";
import {
  composeToolTitle,
  extractToolPreview,
  formatAgentType,
} from "../../core/preview";
import { formatShellIntent, inferShellIntent } from "../../core/shellIntent";
import { streamTextDelta } from "../../core/streamText";
import type { HarnessEvent } from "../../core/types";
import { explainField } from "../../../../features/explain/model/explainTool";

/** Codex approval / sandbox settings for thread/start and turn/start. */
export type CodexThreadConfig = {
  approvalPolicy: "untrusted" | "on-request" | "never";
  sandbox: "read-only" | "workspace-write" | "danger-full-access";
  approvalsReviewer: "user" | "auto_review";
  sandboxPolicy:
    | { type: "readOnly"; networkAccess?: boolean }
    | { type: "workspaceWrite"; networkAccess?: boolean }
    | { type: "dangerFullAccess" };
};

/**
 * `readOnly` and `workspaceWrite` both default to networkAccess: false, which
 * blocks loopback too. An orchestration lead or a /operator-enabled thread
 * needs the local CLI socket, so its turns enable network access.
 */
function withNetwork(
  config: CodexThreadConfig,
  controlsAgents?: boolean,
): CodexThreadConfig {
  if (!controlsAgents || config.sandboxPolicy.type === "dangerFullAccess")
    return config;
  return {
    ...config,
    sandboxPolicy: { ...config.sandboxPolicy, networkAccess: true },
  };
}

export function runtimeModeToCodexConfig(
  mode: RuntimeMode,
  controlsAgents?: boolean,
): CodexThreadConfig {
  return withNetwork(baseCodexConfig(mode), controlsAgents);
}

function baseCodexConfig(mode: RuntimeMode): CodexThreadConfig {
  switch (mode) {
    case "supervised":
      return {
        approvalPolicy: "untrusted",
        sandbox: "read-only",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "readOnly" },
      };
    case "auto-accept-edits":
      return {
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "workspaceWrite" },
      };
    // Auto is reviewed by the Incord proxy, not Codex's `auto_review`: requests
    // come to Watchman as they do for the user, and the proxy answers them.
    case "auto":
      return {
        approvalPolicy: "on-request",
        sandbox: "workspace-write",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "workspaceWrite" },
      };
    case "full-access":
      return {
        // Explicit escalations still need an approval round-trip. "never"
        // rejects them before the client's full-access handler can allow them.
        approvalPolicy: "on-request",
        sandbox: "danger-full-access",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "dangerFullAccess" },
      };
  }
}

export function buildThreadStartParams(input: {
  cwd: string;
  runtimeMode: RuntimeMode;
  controlsAgents?: boolean;
  model?: string;
  serviceTier?: string;
  /**
   * Live web search for this thread. Codex 0.145 takes it as a config
   * override on `thread/start` (`disabled|cached|indexed|live`; anything else
   * is refused). The search runs on OpenAI's side, so the sandbox stays as is.
   */
  webSearch?: boolean;
}): Record<string, unknown> {
  const config = runtimeModeToCodexConfig(
    input.runtimeMode,
    input.controlsAgents,
  );
  return {
    cwd: input.cwd,
    approvalPolicy: config.approvalPolicy,
    sandbox: config.sandbox,
    sandboxPolicy: config.sandboxPolicy,
    approvalsReviewer: config.approvalsReviewer,
    ...(input.model ? { model: input.model } : {}),
    ...(input.serviceTier && input.serviceTier !== "default"
      ? { serviceTier: input.serviceTier }
      : {}),
    // A per-thread override, so the user's own config.toml is left alone.
    config: {
      compact_prompt: CODEX_COMPACT_PROMPT,
      ...(input.webSearch ? { web_search: "live" } : {}),
    },
  };
}

export function buildTurnSteerParams(input: {
  threadId: string;
  expectedTurnId: string;
  prompt?: string;
  attachments?: Attachment[];
}): Record<string, unknown> {
  return {
    threadId: input.threadId,
    expectedTurnId: input.expectedTurnId,
    input: codexInput(input.prompt, input.attachments),
  };
}

export function buildTurnStartParams(input: {
  threadId: string;
  runtimeMode: RuntimeMode;
  controlsAgents?: boolean;
  prompt?: string;
  attachments?: Attachment[];
  model?: string;
  effort?: string;
  serviceTier?: string;
  intent?: TurnIntent;
  /**
   * A Chat page reply with Watchman Whiteboard (`codexText.ts`; the lead, 2026-11-17: plan mode must not hold the
   * board's draws for any agent): a plan turn keeps its read-only sandbox and never-ask policy, but not the plan
   * collaboration mode, whose instructions keep the model from acting. Only the chat's MCP set exists there.
   */
  drawing?: boolean;
}): Record<string, unknown> {
  const runtimeConfig = runtimeModeToCodexConfig(
    input.runtimeMode,
    input.controlsAgents,
  );
  const config: CodexThreadConfig =
    input.intent === "plan"
      ? withNetwork(
          {
            approvalPolicy: "never",
            sandbox: "read-only",
            approvalsReviewer: runtimeConfig.approvalsReviewer,
            sandboxPolicy: { type: "readOnly" },
          },
          input.controlsAgents,
        )
      : runtimeConfig;
  // settings.model is a required string. Null is rejected
  // ("invalid type: null, expected a string") and omitting it is
  // "missing field `model`". Skip the override until a model is known
  // so Codex keeps the one it chose when the thread started.
  const model = input.model?.trim() ?? "";
  const collaborationMode = model
    ? {
        mode: input.intent === "plan" && !input.drawing ? "plan" : "default",
        settings: {
          model,
          reasoning_effort: input.effort ?? null,
          developer_instructions: null,
        },
      }
    : undefined;
  return {
    threadId: input.threadId,
    input: codexInput(input.prompt, input.attachments),
    approvalPolicy: config.approvalPolicy,
    approvalsReviewer: config.approvalsReviewer,
    sandboxPolicy: config.sandboxPolicy,
    ...(collaborationMode ? { collaborationMode } : {}),
    ...(model ? { model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    ...(input.serviceTier && input.serviceTier !== "default"
      ? { serviceTier: input.serviceTier }
      : {}),
  };
}

/** App-server accepts image inputs, but documents need a path in text. */
function codexInput(
  prompt: string | undefined,
  attachments: Attachment[] = [],
): Array<Record<string, unknown>> {
  const input: Array<Record<string, unknown>> = [];
  const body = promptText(prompt ?? "", attachments);
  if (body) input.push({ type: "text", text: body });
  for (const file of attachments) {
    // Read on this computer first (`prepareAttachments`): its text, not the image.
    const read = attachmentReadText(file);
    if (read) {
      input.push({ type: "text", text: read });
    } else if (isVisionImage(file.mimeType)) {
      input.push(
        file.data
          ? {
              type: "image",
              url: `data:${normalizeImageMime(file.mimeType)};base64,${file.data}`,
            }
          : { type: "localImage", path: attachmentPath(file) },
      );
    } else {
      input.push({ type: "text", text: attachmentPathText(file) });
    }
  }
  return input;
}

export function isRecoverableThreadResumeError(error: unknown): boolean {
  const message = (
    error instanceof Error ? error.message : String(error)
  ).toLowerCase();
  if (!message.includes("thread")) return false;
  return [
    "not found",
    "unknown thread",
    "no such thread",
    "does not exist",
    "missing thread",
    "thread id",
  ].some((snippet) => message.includes(snippet));
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export function stringField(
  rec: Record<string, unknown> | null | undefined,
  key: string,
): string | undefined {
  if (!rec) return undefined;
  const value = rec[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

/**
 * Where a Codex item records the commands it parsed out of a script. The live
 * app-server protocol spells it `commandActions`; older rollout files on disk
 * used `parsed_cmd`/`parsedCmd`, and an item replayed from one still carries
 * those, so every spelling is read.
 */
const PARSED_COMMAND_KEYS = ["commandActions", "parsed_cmd", "parsedCmd"] as const;

/** The action's own text. `command` is the protocol's, `cmd` the rollout files'. */
const PARSED_COMMAND_FIELDS = ["command", "cmd"] as const;

const POSIX_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const POWERSHELL_LAUNCHERS = new Set([
  "pwsh",
  "pwsh.exe",
  "powershell",
  "powershell.exe",
]);

function matchesShellCommandFlag(
  launcher: string | undefined,
  part: string,
): boolean {
  if (launcher && POSIX_SHELLS.has(launcher)) {
    return part.toLowerCase() === "--command" || /^-[A-Za-z]*c[A-Za-z]*$/.test(part);
  }
  if (launcher && POWERSHELL_LAUNCHERS.has(launcher)) {
    return /^-(?:command|c)$/i.test(part);
  }
  if (launcher === "cmd" || launcher === "cmd.exe") {
    return /^\/c$/i.test(part);
  }
  return false;
}

function unwrapArgvCommand(command: unknown[]): string | undefined {
  const parts = command.filter(
    (part): part is string => typeof part === "string" && !!part.trim(),
  );
  if (parts.length === 0) return undefined;
  // The script is one argv element that keeps its own spaces. Match command
  // flags for the launcher; other options may also contain "c".
  const launcher = parts[0]
    ?.replace(/^(['"])(.*)\1$/, "$2")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.toLowerCase();
  const powerShell = launcher != null && POWERSHELL_LAUNCHERS.has(launcher);
  for (let index = 1; index < parts.length - 1; index += 1) {
    const part = parts[index];
    if (powerShell && /^-(?:file|f)$/i.test(part)) break;
    if (matchesShellCommandFlag(launcher, part)) {
      return parts[index + 1].trim();
    }
  }
  return parts.join(" ").trim();
}

function firstParsedActionCommand(
  item: Record<string, unknown>,
): string | undefined {
  for (const key of PARSED_COMMAND_KEYS) {
    const actions = item[key];
    if (!Array.isArray(actions)) continue;
    for (const raw of actions) {
      const action = asRecord(raw);
      for (const field of PARSED_COMMAND_FIELDS) {
        const found = stringField(action, field);
        if (found) return found;
      }
    }
  }
  return undefined;
}

/**
 * The command a Codex `commandExecution` item ran. The app-server sends a plain
 * string, but a shell launcher can also reach us as argv
 * (`["/bin/zsh","-lc","rg --files"]`), which `stringField` silently drops, so
 * the argv shape is unwrapped too. The parsed actions are the last fallback.
 */
export function codexCommandText(
  item: Record<string, unknown> | null | undefined,
): string | undefined {
  if (!item) return undefined;
  const command = item.command;
  if (typeof command === "string" && command.trim()) return command.trim();
  if (Array.isArray(command)) {
    const unwrapped = unwrapArgvCommand(command);
    if (unwrapped) return unwrapped;
  }
  return firstParsedActionCommand(item);
}

function numberField(
  rec: Record<string, unknown> | null | undefined,
  key: string,
): number {
  const value = rec?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export type CodexApprovalKind = "command" | "file-change" | "permissions";

export type CodexApprovalDecisionWire =
  "accept" | "acceptForSession" | "decline" | "cancel";

export function toCodexApprovalDecision(
  decision: "allow" | "deny",
  kind: CodexApprovalKind,
): CodexApprovalDecisionWire {
  if (decision === "deny") return "decline";
  // Prefer one-shot accept; session-scoped grants can be added later.
  void kind;
  return "accept";
}

export type MappedCodexNotification = {
  events: HarnessEvent[];
  /** Provider diagnostics for debug logs, excluded from the transcript. */
  diagnostic?: string;
  /** When set, the active turn finished. */
  turnCompleted?: {
    status: "completed" | "failed" | "interrupted" | "cancelled";
    error?: string;
  };
  activeTurnId?: string | null;
  /** Codex refused the turn because the account's usage limit is spent. */
  usageLimited?: boolean;
  /** A sparse `account/rateLimits/updated` snapshot. */
  rateLimits?: Record<string, unknown>;
};

function mapDeltaNotification(
  method: string,
  rec: Record<string, unknown>,
): MappedCodexNotification | null {
  if (method === "item/agentMessage/delta") {
    const delta = streamTextDelta(rec.delta);
    return { events: delta ? [{ type: "message.delta", text: delta }] : [] };
  }
  if (
    method === "item/reasoning/summaryTextDelta" ||
    method === "item/reasoning/textDelta"
  ) {
    const delta = streamTextDelta(rec.delta);
    return { events: delta ? [{ type: "reasoning.delta", text: delta }] : [] };
  }
  if (method === "item/plan/delta") {
    const delta = streamTextDelta(rec.delta);
    if (!delta) return { events: [] };
    return {
      events: [
        {
          type: "plan",
          text: delta,
          key: stringField(rec, "itemId"),
          append: true,
          streaming: true,
        },
      ],
    };
  }
  return null;
}

function mapTurnPlanUpdated(
  rec: Record<string, unknown>,
): MappedCodexNotification {
  const plan = rec.plan;
  if (!Array.isArray(plan)) return { events: [] };
  const items = plan.flatMap((step): TaskListItem[] => {
    const row = asRecord(step);
    const body = stringField(row, "step") ?? "";
    if (!body) return [];
    return [
      {
        text: body,
        status: normalizeTaskListStatus(stringField(row, "status")),
      },
    ];
  });
  const key = stringField(rec, "turnId");
  const explanation = stringField(rec, "explanation");
  return {
    events: [
      {
        type: "tasks.updated",
        items,
        ...(key ? { key } : {}),
        ...(explanation ? { explanation } : {}),
      },
    ],
  };
}

function mapCommandOutputDelta(
  rec: Record<string, unknown>,
): MappedCodexNotification {
  const itemId = stringField(rec, "itemId") ?? "";
  const delta = streamTextDelta(rec.delta);
  if (!itemId || !delta) return { events: [] };
  return {
    events: [
      {
        type: "tool.updated",
        callId: itemId,
        kind: "execute",
        detail: delta,
        status: "in_progress",
      },
    ],
  };
}

function mapCodexErrorNotification(
  rec: Record<string, unknown>,
): MappedCodexNotification {
  const errorObj = asRecord(rec.error);
  const message =
    stringField(errorObj, "message") ??
    stringField(rec, "message") ??
    "Codex error";
  if (rec.willRetry === true) {
    // Codex owns retrying the request; a status event would persist a row
    // for every attempt and interrupt any streaming transcript block.
    return { events: [], diagnostic: message };
  }
  return {
    events: [{ type: "session.error", message }],
    ...(isUsageLimitError(errorObj) ? { usageLimited: true } : {}),
  };
}

function mapCodexWarningNotification(
  method: string,
  rec: Record<string, unknown>,
): MappedCodexNotification {
  const message =
    stringField(rec, "summary") ??
    stringField(rec, "message") ??
    stringField(rec, "details");
  if (!message) return { events: [] };
  // Runtime warnings have no structured code. Match only Codex's known
  // transport fallback notice; configuration and other warnings stay visible.
  if (
    method === "warning" &&
    /^Falling back from WebSockets to HTTPS transport(?:[.:]|$)/.test(
      message.trimStart(),
    )
  ) {
    return { events: [], diagnostic: message };
  }
  return { events: [{ type: "status", text: message }] };
}

/**
 * Translate a Codex app-server notification into Watchman HarnessEvents.
 * Unknown methods return empty events (non-fatal).
 */
export function mapCodexNotification(
  method: string,
  params: unknown,
): MappedCodexNotification {
  const rec = asRecord(params);
  if (!rec) return { events: [] };

  const deltaMapped = mapDeltaNotification(method, rec);
  if (deltaMapped) return deltaMapped;

  switch (method) {
    case "turn/plan/updated":
      return mapTurnPlanUpdated(rec);
    case "item/started":
    case "item/completed":
      return mapItemLifecycle(method, rec);
    case "item/commandExecution/outputDelta":
      return mapCommandOutputDelta(rec);
    case "item/fileChange/patchUpdated":
      return mapFileChangePatch(rec);
    case "thread/tokenUsage/updated":
      return mapTokenUsage(rec);
    case "turn/started": {
      const turnId = stringField(asRecord(rec.turn), "id");
      return { events: [], ...(turnId ? { activeTurnId: turnId } : {}) };
    }
    case "turn/completed":
    case "turn/aborted":
      return mapTurnTerminal(method, rec);
    case "error":
      return mapCodexErrorNotification(rec);
    case "account/rateLimits/updated": {
      const rateLimits = asRecord(rec.rateLimits);
      return { events: [], ...(rateLimits ? { rateLimits } : {}) };
    }
    case "configWarning":
    case "warning":
      return mapCodexWarningNotification(method, rec);
    default:
      return { events: [] };
  }
}

/** Codex thread items Watchman already renders elsewhere or that are internal metadata. */
const SILENT_ITEM_TYPES = new Set([
  "userMessage",
  "contextCompaction",
  "enteredReviewMode",
]);

/**
 * Codex reports both `last` (the most recent request) and `total` (cumulative
 * thread spend). Only `last` describes the context window — `total` keeps
 * climbing across compactions and would run past 100%.
 */
function mapTokenUsage(rec: Record<string, unknown>): MappedCodexNotification {
  const usage = asRecord(rec.tokenUsage);
  const last = asRecord(usage?.last);
  if (!last) return { events: [] };
  const used = numberField(last, "totalTokens");
  const window = numberField(usage, "modelContextWindow");
  if (!used && !window) return { events: [] };
  return {
    events: [
      {
        type: "context",
        ...(used > 0 ? { used } : {}),
        ...(window > 0 ? { window } : {}),
      },
    ],
  };
}

/** What the current Codex turn has spent, summed request by request. */
export type CodexTurnUsage = {
  /** `total.totalTokens` of the last reading, to spot a repeated one. */
  threadTotal?: number;
  turn: Record<string, number>;
};

const CODEX_USAGE_KEYS = [
  "inputTokens",
  "cachedInputTokens",
  "cacheWriteInputTokens",
  "outputTokens",
] as const;

/**
 * `last` in `thread/tokenUsage/updated` covers a single model request, and a
 * turn with tool calls makes several. Codex also re-sends an unchanged reading
 * with no new request behind it (after compaction, on a usage limit), so `last`
 * is only added when the thread's `total` has moved.
 *
 * Called by `handleNotification` in `codex.ts`, which resets `spent.turn` at
 * the start of each turn and compaction. Its turn.metrics replace the turn's
 * numbers in `mergeTurnMetrics` (`core/apply.ts`), so each one is the turn so far.
 */
export function addCodexTurnUsage(
  spent: CodexTurnUsage,
  params: unknown,
): TurnMetrics | null {
  const usage = asRecord(asRecord(params)?.tokenUsage);
  const last = asRecord(usage?.last);
  if (!last) return null;
  const threadTotal = numberField(asRecord(usage?.total), "totalTokens");
  if (threadTotal > 0 && threadTotal === spent.threadTotal) return null;
  spent.threadTotal = threadTotal;
  for (const key of CODEX_USAGE_KEYS) {
    if (key in last) {
      spent.turn[key] = (spent.turn[key] ?? 0) + numberField(last, key);
    }
  }
  const inputTokens = numberField(spent.turn, "inputTokens");
  const cacheReadTokens = numberField(spent.turn, "cachedInputTokens");
  const cacheWriteTokens = numberField(spent.turn, "cacheWriteInputTokens");
  const outputTokens = numberField(spent.turn, "outputTokens");
  const cacheReported =
    "cachedInputTokens" in spent.turn || "cacheWriteInputTokens" in spent.turn;
  const metrics: TurnMetrics = {
    ...(inputTokens ? { inputTokens } : {}),
    ...(outputTokens ? { outputTokens } : {}),
    ...(cacheReadTokens ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    ...(cacheReported && inputTokens > 0
      ? {
          cacheHitPercent:
            (cacheReadTokens / (inputTokens + cacheWriteTokens)) * 100,
        }
      : {}),
  };
  return Object.keys(metrics).length > 0 ? metrics : null;
}

function mapTurnTerminal(
  method: string,
  rec: Record<string, unknown>,
): MappedCodexNotification {
  const turn = asRecord(rec.turn);
  const statusRaw =
    stringField(turn, "status") ??
    (method === "turn/aborted" ? "interrupted" : "completed");
  const errorObj = asRecord(turn?.error);
  const error = stringField(errorObj, "message");
  const status =
    statusRaw === "failed"
      ? "failed"
      : statusRaw === "interrupted" || statusRaw === "cancelled"
        ? statusRaw === "cancelled"
          ? "cancelled"
          : "interrupted"
        : "completed";
  const events: HarnessEvent[] = [
    { type: "message.completed" },
    { type: "reasoning.completed" },
  ];
  if (status === "failed" && error) {
    events.push({ type: "session.error", message: error });
  } else if (status === "failed") {
    events.push({ type: "session.error", message: "Codex turn failed." });
  }
  return {
    events,
    turnCompleted: { status, ...(error ? { error } : {}) },
    activeTurnId: null,
    ...(status === "failed" && isUsageLimitError(errorObj)
      ? { usageLimited: true }
      : {}),
  };
}

function isUsageLimitError(error: Record<string, unknown> | null): boolean {
  return error?.codexErrorInfo === "usageLimitExceeded";
}

function mapCompletedReasoningItem(
  item: Record<string, unknown>,
): MappedCodexNotification {
  const summary = item.summary;
  if (Array.isArray(summary)) {
    const text = summary
      .map((part) => {
        if (typeof part === "string") return part;
        return stringField(asRecord(part), "text") ?? "";
      })
      .filter(Boolean)
      .join("\n");
    if (text) {
      return {
        events: [
          { type: "reasoning.delta", text },
          { type: "reasoning.completed" },
        ],
      };
    }
  }
  return { events: [{ type: "reasoning.completed" }] };
}

function mapCompletedImageItem(
  item: Record<string, unknown>,
  callId: string,
): MappedCodexNotification {
  const result = stringField(item, "result")?.trim();
  if (!result) return { events: [] };
  const prompt = stringField(item, "revisedPrompt")?.trim();
  return {
    events: [
      {
        type: "image.generated",
        itemId: callId,
        data: result,
        name: "generated-image",
        ...(prompt ? { alt: prompt } : {}),
      },
    ],
  };
}

function mapCompletedAgentMessage(
  item: Record<string, unknown>,
): MappedCodexNotification {
  // Prefer deltas; completed agent messages may carry full text for
  // non-streaming. A turn can still run after this item — Codex often
  // emits a short message, then tools, then another message — so this
  // must not be treated as turn completion.
  const text = streamTextDelta(item.text);
  return {
    events: text
      ? [{ type: "message.delta", text }, { type: "message.completed" }]
      : [],
  };
}

function mapItemLifecycle(
  method: string,
  rec: Record<string, unknown>,
): MappedCodexNotification {
  const item = asRecord(rec.item);
  const callId = stringField(item, "id") ?? "";
  if (!item || !callId) return { events: [] };
  const itemType = stringField(item, "type") ?? "";
  const completed = method === "item/completed";

  if (SILENT_ITEM_TYPES.has(itemType)) return { events: [] };

  switch (itemType) {
    case "exitedReviewMode": {
      const review = completed ? stringField(item, "review") : undefined;
      return {
        events: review
          ? [{ type: "message.delta", text: review }, { type: "message.completed" }]
          : [],
      };
    }
    case "agentMessage":
      return completed ? mapCompletedAgentMessage(item) : { events: [] };
    case "imageGeneration":
      return completed ? mapCompletedImageItem(item, callId) : { events: [] };
    case "reasoning":
      return completed ? mapCompletedReasoningItem(item) : { events: [] };
    case "plan": {
      const text = stringField(item, "text");
      return {
        events: text
          ? [{ type: "plan", text, key: callId, streaming: false }]
          : [],
      };
    }
    default: {
      const mapped = mapToolItem(item, itemType, completed);
      return mapped ? { events: [mapped] } : { events: [] };
    }
  }
}

function mapCommandExecutionItem(
  item: Record<string, unknown>,
  callId: string,
  completed: boolean,
): HarnessEvent {
  const command = codexCommandText(item) ?? "Shell";
  const status = mapItemStatus(stringField(item, "status"), completed);
  const output =
    stringField(item, "aggregatedOutput") ?? stringField(item, "output");
  const presentation = codexCommandPresentation(item, command);
  if (!completed) {
    return {
      type: "tool.started",
      callId,
      title: presentation.title,
      kind: "execute",
      status,
      preview: presentation.preview,
    };
  }
  return {
    type: "tool.updated",
    callId,
    title: presentation.title,
    kind: "execute",
    status,
    ...(output ? { detail: output } : {}),
    preview: presentation.preview,
  };
}

function mapWebSearchItem(
  item: Record<string, unknown>,
  callId: string,
  completed: boolean,
): HarnessEvent {
  const query = stringField(item, "query") ?? "Search";
  const status = mapItemStatus(stringField(item, "status"), completed);
  const title = composeToolTitle({
    kind: "search",
    title: query,
    query,
    previewKind: "search",
  });
  return {
    type: completed ? "tool.updated" : "tool.started",
    callId,
    title,
    kind: "search",
    status,
    preview: { kind: "search", query },
  };
}

function mapMcpToolCallItem(
  item: Record<string, unknown>,
  callId: string,
  completed: boolean,
): HarnessEvent {
  const server = stringField(item, "server") ?? "mcp";
  const tool = stringField(item, "tool") ?? "tool";
  const title = `${server}:${tool}`;
  const status = mapItemStatus(stringField(item, "status"), completed);
  const args = item.arguments;
  const preview =
    extractToolPreview(
      { kind: "other", title, rawInput: args },
      { kind: "other", title, rawInput: args },
    ) ?? undefined;
  // The engine's explain tool: its sentences play as the card in the reply (`features/explain`).
  const explain = explainField(title, args);
  return {
    type: completed ? "tool.updated" : "tool.started",
    callId,
    title,
    kind: "other",
    status,
    preview,
    ...explain,
  };
}

function mapToolItem(
  item: Record<string, unknown>,
  itemType: string,
  completed: boolean,
): HarnessEvent | null {
  const callId = stringField(item, "id") ?? "";
  if (!callId) return null;

  switch (itemType) {
    case "commandExecution":
      return mapCommandExecutionItem(item, callId, completed);
    case "fileChange":
      return mapFileChangeItem(item, callId, completed);
    case "webSearch":
      return mapWebSearchItem(item, callId, completed);
    case "mcpToolCall":
      return mapMcpToolCallItem(item, callId, completed);
    case "subAgentActivity":
      return mapSubAgentActivity(item, callId, completed);
    case "collabAgentToolCall":
      return mapCollabAgentToolCall(item, callId, completed);
    default:
      // Unknown item types are ignored; Codex may add new internal kinds over time.
      return null;
  }
}

/** Prefer Codex's own best-effort command parsing, then our legacy fallback. */
export function codexCommandPresentation(
  item: Record<string, unknown>,
  command: string,
): { title: string; preview?: ToolPreview } {
  const cwd = stringField(item, "cwd");
  const actions = Array.isArray(item.commandActions)
    ? item.commandActions.flatMap((value) => {
        const action = asRecord(value);
        return action ? [action] : [];
      })
    : [];

  // The last meaningful stage usually describes the pipeline's visible goal
  // (`cat file | grep term` is a Find), while unknown filters are ignored.
  for (let index = actions.length - 1; index >= 0; index -= 1) {
    const action = actions[index];
    const type = stringField(action, "type");
    const path = stringField(action, "path");
    const shownPath = path ? displayPath(path, cwd) : undefined;
    if (type === "search") {
      const query = stringField(action, "query");
      if (!query) continue;
      return {
        title: `Find ${query}`,
        preview: shellCommandPreview(command, path, query),
      };
    }
    if (type === "read" && path) {
      return {
        title: `Read ${shownPath}`,
        preview: shellCommandPreview(command, path),
      };
    }
    if (type === "listFiles") {
      // The reported "Shell" row: a path-less listing (`rg --files -g AGENTS.md`)
      // made this derive a bare "List", and `composeToolTitle` collapses that
      // weak title to "Shell" because no path is left to show. Fall through so
      // the command itself — or the intent inferred from it — becomes the label.
      if (!shownPath) continue;
      return {
        title: `List ${shownPath}`,
        preview: shellCommandPreview(command, path),
      };
    }
  }

  const inferred = inferShellIntent(command);
  if (inferred) {
    const path = inferred.path;
    const shownPath = path ? displayPath(path, cwd) : undefined;
    const title = formatShellIntent(inferred, shownPath, inferred.query);
    if (title) {
      return {
        title,
        preview: shellCommandPreview(
          command,
          path,
          inferred.query,
          inferred.startLine,
        ),
      };
    }
  }
  // `ls` with no path derives a bare "List", which the activity stack treats as
  // an empty placeholder. The command itself is the honest label.
  return {
    title: command,
    preview: shellCommandPreview(command),
  };
}

function shellCommandPreview(
  command: string,
  path?: string,
  query?: string,
  startLine?: number,
): ToolPreview {
  return {
    kind: "shell",
    title: command,
    ...(path
      ? {
          path,
          fileName: path
            .replace(/[/\\]+$/, "")
            .split(/[/\\]/)
            .pop(),
        }
      : {}),
    ...(query ? { query } : {}),
    ...(startLine ? { startLine } : {}),
  };
}

function mapSubAgentActivity(
  item: Record<string, unknown>,
  callId: string,
  completed: boolean,
): HarnessEvent {
  const kind = (stringField(item, "kind") ?? "").toLowerCase();
  const path = stringField(item, "agentPath") ?? stringField(item, "agent_path");
  const leaf = path?.split(/[/\\]/).filter(Boolean).pop();
  const title = leaf ? `${formatAgentType(leaf)} subagent` : "Subagent";
  if (kind === "interrupted") {
    return {
      type: "tool.updated",
      callId,
      title,
      kind: "agent",
      status: "failed",
      detail: "Subagent interrupted.",
    };
  }
  if (kind === "interacted") {
    return {
      type: completed ? "tool.updated" : "tool.started",
      callId,
      title,
      kind: "agent",
      status: "in_progress",
    };
  }
  // `started` items are completion-only in app-server v2: the spawn finished,
  // but the child agent is still running.
  return {
    type: "tool.started",
    callId,
    title,
    kind: "agent",
    status: "in_progress",
  };
}

const COLLAB_TOOL_TITLES: Record<string, string> = {
  spawnAgent: "Spawn subagent",
  sendInput: "Message subagent",
  resumeAgent: "Resume subagent",
  closeAgent: "Close subagent",
};

function collabAgentFallbackTitle(tool: string, receiverCount: number): string {
  if (tool === "wait") {
    return receiverCount > 1
      ? `Wait for ${receiverCount} subagents`
      : "Wait for subagent";
  }
  return COLLAB_TOOL_TITLES[tool] ?? "Subagent";
}

function receiverThreadCount(item: Record<string, unknown>): number {
  const rawReceivers = item.receiverThreadIds ?? item.receiver_thread_ids;
  if (!Array.isArray(rawReceivers)) return 0;
  return rawReceivers.filter(
    (value): value is string => typeof value === "string" && !!value,
  ).length;
}

/** Current app-server v2 representation for spawn/send/wait/close calls. */
function mapCollabAgentToolCall(
  item: Record<string, unknown>,
  callId: string,
  completed: boolean,
): HarnessEvent {
  const tool = stringField(item, "tool") ?? "";
  const fallbackTitle = collabAgentFallbackTitle(
    tool,
    receiverThreadCount(item),
  );
  // A spawn's brief is the only name the agent gets. Its first line is what
  // the model wrote the run for, so "Spawn subagent" is a last resort.
  const brief = agentBrief(item);
  const title = tool === "spawnAgent" && brief ? brief : fallbackTitle;
  const detail = collabAgentFailureDetail(item);
  const failed = stringField(item, "status") === "failed" || !!detail;
  // Spawning or resuming an agent is that agent's row. Waiting on one,
  // messaging it and closing it are bookkeeping against a row that already
  // exists — given their own agent rows they read as extra subagents that
  // never do anything.
  const spawns = tool === "spawnAgent" || tool === "resumeAgent";
  // Completing a spawn means the call returned, not that the agent it started
  // has finished — the child runs on its own thread for as long as it needs.
  // Only its reported state settles the row, so a running agent is never
  // captioned as done.
  const settled = completed && (!spawns || failed);
  const agentModel = spawns ? stringField(item, "model") : undefined;
  return {
    type: completed ? "tool.updated" : "tool.started",
    callId,
    title,
    kind: spawns ? "agent" : "other",
    ...(agentModel ? { agentModel } : {}),
    status: settled ? (failed ? "failed" : "completed") : "in_progress",
    ...(detail ? { detail } : {}),
  };
}

const TERMINAL_AGENT_STATES = new Set([
  "completed",
  "complete",
  "done",
  "finished",
  "errored",
  "error",
  "failed",
  "notfound",
  "not_found",
  "closed",
  "interrupted",
  "stopped",
  "cancelled",
  "canceled",
]);

const FAILED_AGENT_STATES = new Set([
  "errored",
  "error",
  "failed",
  "notfound",
  "not_found",
  "interrupted",
]);

/**
 * Per-agent state a collab item reports, keyed by child thread. This is what
 * actually settles a spawned agent's row: the spawn call returns long before
 * the agent it started is finished.
 */
export function codexSubagentStates(
  item: Record<string, unknown>,
): Array<{ threadId: string; status: string; message?: string }> {
  const states = asRecord(item.agentsStates) ?? asRecord(item.agents_states);
  return Object.entries(states ?? {}).flatMap(([threadId, value]) => {
    const state = asRecord(value);
    const status = (stringField(state, "status") ?? "").toLowerCase();
    if (!threadId || !TERMINAL_AGENT_STATES.has(status)) return [];
    const message = stringField(state, "message")?.trim();
    return [
      {
        threadId,
        status: FAILED_AGENT_STATES.has(status) ? "failed" : "completed",
        ...(message ? { message } : {}),
      },
    ];
  });
}

/**
 * A child thread's turn starting or ending, from its own notification: the
 * running turn's id on `turn/started`, null once it ended. Anything else is
 * no change. What `codex.ts` stopCodexTask interrupts to stop that one agent.
 */
export function childTurnChange(
  method: string,
  params: unknown,
): { turnId: string | null } | null {
  if (method === "turn/started") {
    const turnId = stringField(asRecord(asRecord(params)?.turn), "id");
    return turnId ? { turnId } : null;
  }
  return method === "turn/completed" ? { turnId: null } : null;
}

/**
 * Thread ids a collab item ties to an agent row, so the child thread's own
 * notifications can be mirrored back onto it. Codex runs each subagent as a
 * separate thread on the same connection.
 */
export function codexSubagentThreadIds(
  item: Record<string, unknown>,
): string[] {
  const ids = new Set<string>();
  for (const key of ["agentThreadId", "agent_thread_id"]) {
    const value = stringField(item, key);
    if (value) ids.add(value);
  }
  const receivers = item.receiverThreadIds ?? item.receiver_thread_ids;
  if (Array.isArray(receivers)) {
    for (const value of receivers) {
      if (typeof value === "string" && value) ids.add(value);
    }
  }
  const states = asRecord(item.agentsStates) ?? asRecord(item.agents_states);
  for (const key of Object.keys(states ?? {})) {
    if (key) ids.add(key);
  }
  return [...ids];
}

/**
 * A child thread's own notification, mirrored onto the agent row that spawned
 * it. Only settled items are mirrored: the deltas that stream inside a child
 * thread carry no item identity, so they cannot be merged onto a step without
 * stacking the same sentence up again on every chunk.
 */
export function mapCodexSubagentSteps(
  callId: string,
  method: string,
  params: unknown,
): HarnessEvent[] {
  if (method === "thread/started") {
    const model = stringField(asRecord(asRecord(params)?.thread), "model");
    return model
      ? [{ type: "tool.updated", callId, kind: "agent", agentModel: model }]
      : [];
  }
  if (method !== "item/started" && method !== "item/completed") return [];
  const rec = asRecord(params);
  const item = asRecord(rec?.item);
  const itemId = stringField(item, "id");
  if (!rec || !itemId) return [];
  return mapCodexNotification(method, params).events.flatMap(
    (event): HarnessEvent[] => {
      if (event.type === "tool.started" || event.type === "tool.updated") {
        // Only a failure earns detail: a settled result already rides in the
        // preview, and a long one would weigh the run down for nothing.
        const detail =
          event.type === "tool.updated" && event.status === "failed"
            ? event.detail
            : undefined;
        return [
          {
            type: "agent.step",
            callId,
            stepId: event.callId,
            kind: "tool",
            text: event.title ?? "",
            ...(event.kind ? { toolKind: event.kind } : {}),
            ...(event.status ? { status: event.status } : {}),
            ...(detail ? { detail } : {}),
            ...(event.preview ? { preview: event.preview } : {}),
          },
        ];
      }
      if (event.type === "message.delta") {
        return [
          {
            type: "agent.step",
            callId,
            stepId: `${itemId}:text`,
            kind: "message",
            text: event.text,
          },
        ];
      }
      if (event.type === "reasoning.delta") {
        return [
          {
            type: "agent.step",
            callId,
            stepId: `${itemId}:reasoning`,
            kind: "reasoning",
            text: event.text,
          },
        ];
      }
      return [];
    },
  );
}

/** The first line of a spawn's prompt, short enough to sit on a row. */
function agentBrief(item: Record<string, unknown>): string | undefined {
  const path =
    stringField(item, "agentPath") ?? stringField(item, "agent_path");
  const leaf = path?.split(/[/\\]/).filter(Boolean).pop();
  if (leaf) return `${formatAgentType(leaf)} subagent`;
  const prompt = stringField(item, "prompt");
  const line = prompt
    ?.split("\n")
    .map((part) => part.trim())
    .find(Boolean);
  if (!line) return undefined;
  return line.length <= 160 ? line : `${line.slice(0, 159)}\u2026`;
}

function collabAgentFailureDetail(
  item: Record<string, unknown>,
): string | undefined {
  const states = asRecord(item.agentsStates) ?? asRecord(item.agents_states);
  const errors = Object.values(states ?? {}).flatMap((value) => {
    const state = asRecord(value);
    const status = (stringField(state, "status") ?? "").toLowerCase();
    if (
      status !== "errored" &&
      status !== "notfound" &&
      status !== "not_found"
    ) {
      return [];
    }
    return [stringField(state, "message") ?? "Subagent failed."];
  });
  if (errors.length > 0) return [...new Set(errors)].join("\n");
  return stringField(item, "status") === "failed"
    ? "Subagent operation failed."
    : undefined;
}

function mapFileChangeItem(
  item: Record<string, unknown>,
  callId: string,
  completed: boolean,
): HarnessEvent {
  const changes = Array.isArray(item.changes) ? item.changes : [];
  const paths = changes
    .map((change) => stringField(asRecord(change), "path"))
    .filter((path): path is string => Boolean(path));
  const first = asRecord(changes[0]);
  const path = stringField(first, "path");
  const diff = stringField(first, "diff");
  const status = mapItemStatus(stringField(item, "status"), completed);
  const preview = buildDiffPreview(path, diff);
  const title =
    composeToolTitle({
      kind: "edit",
      title: path ? `Edit ${path}` : "Edit",
      path,
      previewKind: "write",
    }) || "Edit";
  if (!completed) {
    return {
      type: "tool.started",
      callId,
      title,
      kind: "edit",
      status,
      preview,
      ...(paths.length ? { paths } : {}),
    };
  }
  return {
    type: "tool.updated",
    callId,
    title,
    kind: "edit",
    status,
    preview,
    ...(paths.length ? { paths } : {}),
  };
}

function mapFileChangePatch(
  rec: Record<string, unknown>,
): MappedCodexNotification {
  const itemId = stringField(rec, "itemId") ?? "";
  if (!itemId) return { events: [] };
  const changes = Array.isArray(rec.changes) ? rec.changes : [];
  const paths = changes
    .map((change) => stringField(asRecord(change), "path"))
    .filter((path): path is string => Boolean(path));
  const first = asRecord(changes[0]);
  const path = stringField(first, "path");
  const diff = stringField(first, "diff") ?? stringField(rec, "diff");
  const preview = buildDiffPreview(path, diff);
  const title =
    composeToolTitle({
      kind: "edit",
      title: path ? `Edit ${path}` : "Edit",
      path,
      previewKind: "write",
    }) || "Edit";
  return {
    events: [
      {
        type: "tool.updated",
        callId: itemId,
        title,
        kind: "edit",
        status: "in_progress",
        preview,
        ...(paths.length ? { paths } : {}),
      },
    ],
  };
}

function buildDiffPreview(
  path: string | undefined,
  diff: string | undefined,
): ToolPreview | undefined {
  if (!path && !diff) return undefined;
  const fake = {
    kind: "edit",
    title: path ? `Edit ${path}` : "Edit",
    content: diff
      ? [{ type: "diff", path, patch: diff }]
      : path
        ? [{ type: "diff", path }]
        : undefined,
    locations: path ? [{ path }] : undefined,
  };
  return (
    extractToolPreview(fake, fake) ??
    (path
      ? { kind: "write", path, fileName: path.split(/[/\\]/).pop() }
      : undefined)
  );
}

function mapItemStatus(status: string | undefined, completed: boolean): string {
  if (status === "completed" || status === "failed" || status === "declined") {
    return status === "declined" ? "failed" : status;
  }
  if (status === "inProgress") return "in_progress";
  return completed ? "completed" : "in_progress";
}

export function mapApprovalRequest(
  method: string,
  params: unknown,
  requestId: number,
): {
  kind: CodexApprovalKind;
  event: Extract<HarnessEvent, { type: "approval.requested" }>;
} | null {
  const rec = asRecord(params);
  if (!rec) return null;

  if (method === "item/commandExecution/requestApproval") {
    const command = codexCommandText(rec) ?? "Shell";
    const callId = stringField(rec, "itemId");
    const reason = stringField(rec, "reason");
    const presentation = codexCommandPresentation(rec, command);
    const readable = presentation.title !== command;
    return {
      kind: "command",
      event: {
        type: "approval.requested",
        requestId,
        title: readable
          ? presentation.title
          : reason
            ? `${command} — ${reason}`
            : command,
        kind: "execute",
        callId,
        preview: presentation.preview,
      },
    };
  }

  if (method === "item/fileChange/requestApproval") {
    const callId = stringField(rec, "itemId");
    const reason = stringField(rec, "reason");
    const title = reason ?? "Approve file changes";
    return {
      kind: "file-change",
      event: {
        type: "approval.requested",
        requestId,
        title,
        kind: "edit",
        callId,
      },
    };
  }

  if (method === "item/permissions/requestApproval") {
    const callId = stringField(rec, "itemId");
    const reason = stringField(rec, "reason") ?? "Approve permissions";
    return {
      kind: "permissions",
      event: {
        type: "approval.requested",
        requestId,
        title: reason,
        kind: "other",
        callId,
      },
    };
  }

  return null;
}
