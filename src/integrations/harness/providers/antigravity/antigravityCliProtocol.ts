// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { attachmentPathText, promptText } from "../../../../features/sessions/model/attachments";
import { nativeModelId } from "../../../../features/sessions/model/models";
import type { Attachment, RuntimeMode, TurnIntent } from "../../../../features/sessions/model/session";
import type { HarnessEvent } from "../../core/types";
import { asRecord, eventsFromAcpUpdate } from "./antigravityProtocol";
import { agyModelArg, readAgyLine } from "./antigravityText";

/*
 * Antigravity through the `agy` CLI's stream-json mode — the agentic backend
 * where the ACP server does not exist (always so on Windows). Ported from the
 * Incord dashboard (`agyClient.ts`, `agent.rs`), checked against agy 1.2.13:
 *  - one process holds the conversation; each `{"event":"user"}` stdin line
 *    runs a turn, reported as `init` (first turn), `step_update`s and a
 *    `result`;
 *  - model, mode and folder are fixed when the process starts, so a change
 *    respawns it with `--conversation <id>`;
 *  - there are no approval prompts for Watchman to answer, and no cancel
 *    message — only a kill;
 *  - an unknown `--conversation` only warns on stderr and starts a new one;
 *  - a slash command ended the stream-json session on 1.2.13, so a typed one is
 *    refused; on 1.5.4 `/compact` was measured to keep it (2026-11-10), and
 *    Watchman sends that one itself (`antigravityCli.ts` `compactAgyCliContext`).
 */

/** A conversation id is passed as its own argument; anything flag-shaped is refused. */
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export const AGY_SLASH_REFUSAL =
  "Antigravity cannot run slash commands in this mode — send it as plain text.";

export type AgyCliConfig = {
  cwd: string;
  /** `--model`, already validated (effort lives in the model id). */
  modelArgs: string[];
  /** Permission and mode flags for the runtime mode and intent. */
  modeArgs: string[];
  /** Isolated Antigravity account profile id (defaults to `"default"`). */
  providerAccountId: string;
  /**
   * An orchestration worker's working turn in Supervised or Auto, run inside our sandbox's run pool, which confines its
   * writes to its worktree and agy's own folders (`src-tauri/src/sandbox_pool.rs`; harness.rs `agent_command`).
   */
  sandboxed: boolean;
  /**
   * The owner's own session (a plain session, the orchestrator's lead) in a mode that supervises agents: never
   * supervised itself, agy works as the owner tells it, its edits accepted, as in its own CLI (`sendAgyCliTurn`).
   */
  ownerDirected: boolean;
  /**
   * Whether this session currently holds an orchestration control grant (`WATCHMAN_CONTROL_TOKEN`).
   * A flip respawns `agy` with `--conversation` so the child inherits the newly granted/revoked env.
   */
  controlsAgents: boolean;
};

/**
 * Why a turn can't run in this mode through the CLI, or null when it can.
 * PLANNING RUNS (the owner's Mac, 2026-11-25: the orchestrator stopped on agy with
 * "edits files even when asked only to plan"): that refusal was measured on agy
 * 1.2.13; agy 1.5 plans with `--mode plan` inside its own `--sandbox` without
 * changing files, as the owner checked in chat ([`agyCliModeArgs`]). A planning
 * run therefore starts in EVERY mode (the owner's Mac, 2026-11-25: the orchestrator's
 * lead, sent as a plan by `useSubmitSession.ts`, was still refused in Supervised):
 * nothing in it can edit, so there is no edit to ask about. A working turn in
 * Supervised or Auto still promises to ask before an edit, which agy never does,
 * so it is refused rather than silently broken.
 */
export function agyCliRefusal(runtimeMode: RuntimeMode, planning: boolean): string | null {
  if (planning) return null;
  if (runtimeMode === "supervised" || runtimeMode === "auto") {
    return "Antigravity runs here through the agy CLI, which cannot ask before it edits — in this mode it would change files without your approval. Choose Auto-accept edits or Full access to use Antigravity, or another provider for supervised work.";
  }
  return null;
}

export function agyCliModeArgs(runtimeMode: RuntimeMode, planning: boolean): string[] {
  // Planning: agy's plan mode inside its own sandbox (terminal restrictions on), so a plan changes nothing.
  if (planning) return ["--mode", "plan", "--sandbox"];
  if (runtimeMode === "full-access") return ["--dangerously-skip-permissions"];
  if (runtimeMode === "auto-accept-edits") return ["--mode", "accept-edits"];
  // Supervised and Auto never get here: agyCliRefusal stops them first.
  return [];
}

/**
 * The launch config. `sandboxed`: a worker's working turn that `agyCliRefusal` would stop runs inside the run pool,
 * where agy accepts its edits on its own and the sandbox, not agy, keeps them inside the worktree.
 */
export function agyCliConfig(
  input: {
    cwd: string;
    model: string;
    modelSettings?: Record<string, string>;
    providerAccountId?: string;
    runtimeMode: RuntimeMode;
    intent?: TurnIntent;
    controlsAgents?: boolean;
  },
  sandboxed = false,
  ownerDirected = false,
): AgyCliConfig {
  const model = agyModelArg(nativeModelId(input.model), input.modelSettings);
  const planning = input.intent === "plan";
  const owners = ownerDirected && !planning && !sandboxed;
  return {
    cwd: input.cwd,
    modelArgs: model ? ["--model", model] : [],
    modeArgs: (sandboxed || owners) && !planning ? ["--mode", "accept-edits"] : agyCliModeArgs(input.runtimeMode, planning),
    providerAccountId: input.providerAccountId ?? "default",
    sandboxed: sandboxed && !planning,
    ownerDirected: owners,
    controlsAgents: Boolean(input.controlsAgents),
  };
}

export function sameAgyCliConfig(a: AgyCliConfig, b: AgyCliConfig): boolean {
  const flags = (config: AgyCliConfig) => [...config.modelArgs, ...config.modeArgs].join("\n");
  return (
    a.cwd === b.cwd &&
    a.providerAccountId === b.providerAccountId &&
    a.sandboxed === b.sandboxed &&
    a.ownerDirected === b.ownerDirected &&
    a.controlsAgents === b.controlsAgents &&
    flags(a) === flags(b)
  );
}

export function isAgyConversationId(id: string | undefined): id is string {
  return id != null && CONVERSATION_ID.test(id);
}

/**
 * The launch argv. Without `--add-dir` agy works in a folder of its own and
 * never finds the project's files; `--conversation` resumes after a respawn.
 */
export function agyCliArgs(config: AgyCliConfig, conversationId?: string): string[] {
  return [
    "--input-format=stream-json",
    "--output-format=stream-json",
    "--add-dir",
    config.cwd,
    ...config.modelArgs,
    ...config.modeArgs,
    ...(isAgyConversationId(conversationId) ? ["--conversation", conversationId] : []),
  ];
}

/** The turn's stdin text: agy reads text only, so attachments travel as paths. */
export function agyCliPromptText(text: string, attachments: Attachment[] = []): string {
  if (text.trimStart().startsWith("/")) throw new Error(AGY_SLASH_REFUSAL);
  return [promptText(text, attachments), ...attachments.map(attachmentPathText)]
    .filter(Boolean)
    .join("\n\n");
}

type AgyToolInfo = {
  name?: string;
  parameters?: Record<string, unknown>;
  output?: string;
  error?: string | { message?: string };
};

type AgyStep = {
  step_index?: number;
  state?: string;
  step_type?: string;
  tool_name?: string;
  text_delta?: string;
  usage?: unknown;
  tool_info?: AgyToolInfo;
  subagent_info?: {
    subagents?: { type_name?: string; role?: string; conversation_id?: string; log_uri?: string }[];
  };
};

/** agy's tool names, as the ACP tool kinds Watchman draws. */
export function agyToolKind(name: string): string {
  if (/^(view_file|read_|list_dir)/.test(name)) return "read";
  if (/(replace_file_content|write_to_file|edit|create_file)/.test(name)) return "edit";
  if (/(delete|remove)_/.test(name)) return "delete";
  if (/^run_command|command_status|send_command_input/.test(name)) return "execute";
  if (/(search|grep|find_by_name|codebase)/.test(name)) return "search";
  if (/(read_url|search_web|browser_)/.test(name)) return "fetch";
  return "other";
}

/** The file paths a tool call names. */
function pathsOf(params: Record<string, unknown> | undefined): string[] {
  if (!params) return [];
  return Object.entries(params)
    .filter(([key, value]) => typeof value === "string" && value.length > 0 && /(path|file|dir)/i.test(key))
    .map(([, value]) => value as string);
}

/** agy names a command `CommandLine` and a file `AbsolutePath`/`TargetFile`; the previews read `command`/`path`. */
function toolInput(params: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!params) return undefined;
  const path = pathsOf(params)[0];
  return {
    ...params,
    ...(typeof params.CommandLine === "string" ? { command: params.CommandLine } : {}),
    ...(path ? { path } : {}),
  };
}

function toolLabel(name: string, params: Record<string, unknown> | undefined): string {
  if (name === "call_mcp_tool" && typeof params?.ToolName === "string") {
    return `${typeof params.ServerName === "string" ? `${params.ServerName}: ` : ""}${params.ToolName}`;
  }
  return name;
}

export type AgyCliOutcome =
  | { kind: "done" }
  | { kind: "failed"; message: string }
  | { kind: "cancelled" };

export type AgyCliRead = {
  events: HarnessEvent[];
  /** The conversation this line belongs to, when it names one. */
  conversationId?: string;
  /** Set on the `result` that ends the turn. */
  outcome?: AgyCliOutcome;
};

/** Turns agy's stdout lines into Watchman events, one turn at a time. */
export class AgyCliTranslator {
  private turn = 0;
  /** Tool calls already shown, so a DONE without its ACTIVE still opens one. */
  private opened = new Set<string>();
  private streamed = false;

  startTurn(): void {
    this.turn += 1;
    this.opened.clear();
    this.streamed = false;
  }

  read(line: string): AgyCliRead {
    let msg: Record<string, unknown> | null;
    try {
      msg = asRecord(JSON.parse(line));
    } catch {
      // agy writes only JSON on stdout; anything else is not an event.
      return { events: [] };
    }
    if (!msg) return { events: [] };
    const step = asRecord(msg.step_update);
    const result = asRecord(msg.result);
    const conversationId = [msg.conversation_id, step?.conversation_id, result?.conversation_id]
      .find((id): id is string => typeof id === "string" && isAgyConversationId(id));
    const read = (events: HarnessEvent[], outcome?: AgyCliOutcome): AgyCliRead => ({
      events,
      ...(conversationId ? { conversationId } : {}),
      ...(outcome ? { outcome } : {}),
    });
    if (msg.event === "step_update" && step) return read(this.step(step as AgyStep));
    if (msg.event !== "result") return read([]);

    const end = readAgyLine(line);
    if (end?.kind === "cancelled") return read([], { kind: "cancelled" });
    if (end?.kind === "failed") {
      return read([{ type: "session.error", message: `Antigravity: ${end.message}` }], {
        kind: "failed",
        message: end.message,
      });
    }
    const events: HarnessEvent[] = [];
    // Only the final text: agy sent no fragments this turn.
    if (!this.streamed && end?.kind === "done" && end.response.trim()) {
      events.push({ type: "message.delta", text: end.response });
    }
    const metrics = turnMetrics(asRecord(result?.usage));
    if (metrics) events.push(metrics);
    events.push({ type: "message.completed" }, { type: "reasoning.completed" });
    return read(events, { kind: "done" });
  }

  private subagentSteps(id: string, step: AgyStep): HarnessEvent[] | null {
    const subagents = step.subagent_info?.subagents ?? [];
    if (subagents.length === 0) return null;
    const status = step.state === "DONE" ? "completed" : "in_progress";
    return subagents.flatMap((sub) => {
      const subId = `agy-sub-${sub.conversation_id ?? `${id}-${sub.type_name ?? "agent"}`}`;
      const displayName = sub.role?.trim() || sub.type_name?.trim() || "Subagent";
      const brief = sub.role?.trim() || "";
      // Emit as a real subagent (`kind: "agent"`) so AgentTranscript renders it
      // inline with the pixel SubagentMascot — never dumping raw Conversation UUIDs or file log URIs.
      return this.tool(subId, {
        title: displayName,
        kind: "agent",
        status,
        rawInput: {
          subagent_type: sub.type_name ?? "agent",
          description: brief || displayName,
        },
      });
    });
  }

  private toolStep(id: string, step: AgyStep): HarnessEvent[] {
    const info = step.tool_info ?? {};
    const name = info.name ?? step.tool_name ?? "tool";
    const params = asRecord(info.parameters) ?? undefined;
    const fields = {
      title: toolLabel(name, params),
      // The tool's own name too: the ACP mapper reads the explain tool by it (`features/explain/model/explainTool.ts`).
      name,
      kind: agyToolKind(name),
      rawInput: toolInput(params),
      locations: pathsOf(params).map((path) => ({ path })),
    };
    if (step.state === "ACTIVE" || step.state == null) {
      return this.tool(id, { ...fields, status: "in_progress" });
    }
    // Settled: DONE, or ERROR with `{type, message}` (live: a view_file of a
    // missing file ended `state:"ERROR"`).
    const error = typeof info.error === "string" ? info.error : info.error?.message;
    const failed = Boolean(error) || step.state !== "DONE";
    const text = error || info.output || "";
    return this.tool(id, {
      ...fields,
      status: failed ? "failed" : "completed",
      ...(text ? { content: [{ type: "content", content: { type: "text", text } }] } : {}),
    });
  }

  private step(step: AgyStep): HarnessEvent[] {
    const id = `agy-${this.turn}-${step.step_index ?? "x"}`;
    const subEvents = this.subagentSteps(id, step);
    if (subEvents) return subEvents;

    // Every fragment counts, the DONE one included: in a live run the ACTIVE
    // fragments and the DONE "\n" together were exactly the turn's response.
    if (step.step_type === "agent_response") {
      const events: HarnessEvent[] = [];
      if (step.text_delta) {
        this.streamed = true;
        events.push({ type: "message.delta", text: step.text_delta });
      }
      const context = contextUsed(asRecord(step.usage));
      if (context != null) events.push({ type: "context", used: context });
      return events;
    }

    if (step.step_type !== "tool") return [];
    return this.toolStep(id, step);
  }

  /** Through the ACP mapper, so titles and previews match the ACP backend. */
  private tool(callId: string, update: Record<string, unknown>): HarnessEvent[] {
    const first = !this.opened.has(callId);
    this.opened.add(callId);
    return eventsFromAcpUpdate({
      update: { sessionUpdate: first ? "tool_call" : "tool_call_update", toolCallId: callId, ...update },
    }).flatMap((event): HarnessEvent[] => {
      if (!first || event.type !== "tool.updated") return [event];
      const started: HarnessEvent = {
        type: "tool.started",
        callId: event.callId,
        title: event.title || String(update.title ?? "Tool"),
        kind: event.kind,
        status: "in_progress",
        preview: event.preview,
        ...(event.agentModel ? { agentModel: event.agentModel } : {}),
        ...(event.explain ? { explain: event.explain } : {}),
      };
      // A DONE seen without its ACTIVE opens the call and settles it at once.
      return event.status === "in_progress" ? [started] : [started, event];
    });
  }
}

function tokens(usage: Record<string, unknown> | null, key: string): number | undefined {
  const value = usage?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * One model request's prompt size. agy counts cache reads apart from
 * `input_tokens` (live: input 10953 + output 394 = total 11347, with 16291
 * cache reads on top), so the prompt is the two together.
 */
function contextUsed(usage: Record<string, unknown> | null): number | undefined {
  const input = tokens(usage, "input_tokens");
  if (input == null) return undefined;
  return input + (tokens(usage, "cache_read_tokens") ?? 0);
}

function turnMetrics(usage: Record<string, unknown> | null): HarnessEvent | null {
  const inputTokens = tokens(usage, "input_tokens");
  const outputTokens = tokens(usage, "output_tokens");
  const cacheReadTokens = tokens(usage, "cache_read_tokens");
  // Reported apart from the output (live: total_tokens = input + output), billed as output (`turnPrice.ts`).
  const thinkingTokens = tokens(usage, "thinking_tokens");
  if (inputTokens == null && outputTokens == null && cacheReadTokens == null) return null;
  const cacheable = (inputTokens ?? 0) + (cacheReadTokens ?? 0);
  return {
    type: "turn.metrics",
    ...(inputTokens != null ? { inputTokens } : {}),
    ...(outputTokens != null ? { outputTokens } : {}),
    ...(thinkingTokens ? { thinkingTokens } : {}),
    ...(cacheReadTokens != null ? { cacheReadTokens } : {}),
    ...(cacheReadTokens != null && cacheable > 0
      ? { cacheHitPercent: (cacheReadTokens / cacheable) * 100 }
      : {}),
  };
}
