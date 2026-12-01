// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { AcpClient } from "../../core/acp";
import { killChild, resolveCopilotBinary, spawnChild, unwatchChild, watchChild } from "../../core/child";
import { abortTextPromptRace } from "../../core/abortTextPrompt";
import { mergeStream } from "../../core/streamText";
import type { HarnessEvent } from "../../core/types";
import { copilotEffortArg, copilotSessionId, copilotStartupError, copilotTextArgs } from "./copilotProtocol";

/*
 * Copilot's one-shot text (the owner, 2026-11-20: "research should work with every agent"; Copilot everywhere
 * Claude is): titles and other background text, Chat replies, and Research's planning (`chat/model/research.ts`).
 * Copilot over ACP (`copilot --acp`, as `copilot.ts` runs a session), one process per prompt since the model and the
 * effort are start-up flags (`copilotArgs`). Every tool request is refused, so a text prompt never edits a file or runs
 * a command. Copilot has no web search of its own (its model is given `web_fetch` only, measured 2026-11-20 on Copilot
 * CLI 1.0.114), so Research on Copilot searches and reads with this machine's web reader and Copilot only plans
 * (`research.ts` `searchesItself`). Prompts run one after another. Registered by `copilotAdapter.ts`; the sibling for
 * Grok is `grok/grokText.ts`.
 */

const TEXT_CHILD_ID = "watchman-copilot-text";
const INIT_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 60_000;
const CLIENT_CAPABILITIES = { fs: { readTextFile: false, writeTextFile: false }, terminal: false };

let turns: Promise<unknown> = Promise.resolve();

export type CopilotTextInput = {
  cwd: string;
  model?: string;
  modelSettings?: Record<string, string>;
  prompt: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: HarnessEvent) => void;
};

/** One prompt's reply, after any prompt already running. */
export function runCopilotTextPrompt(input: CopilotTextInput): Promise<string> {
  const run = turns.catch(() => undefined).then(() => promptOnce(input));
  turns = run.catch(() => undefined);
  return run;
}

/** Stops the text prompt's process, if one is running. */
export async function stopCopilotTextPrompt(): Promise<void> {
  unwatchChild(TEXT_CHILD_ID);
  await killChild(TEXT_CHILD_ID).catch(() => undefined);
}

async function promptOnce(input: CopilotTextInput): Promise<string> {
  input.signal?.throwIfAborted();
  const { path } = await resolveCopilotBinary();
  const collector = createCopilotTextCollector();
  let collecting = false;
  const acp = new AcpClient(TEXT_CHILD_ID, {
    onNotification: (method, params) => {
      if (method !== "session/update" || !collecting) return;
      const delta = applyCopilotTextUpdate(collector, params);
      if (delta) input.onEvent?.({ type: "message.delta", text: delta });
    },
    onRequest: (id, method, params) => {
      void refuse(acp, id, method, params);
    },
  });
  // What Copilot says on stderr, so a process that dies at once says why instead of "exited".
  const stderr: string[] = [];
  watchChild(
    TEXT_CHILD_ID,
    (line) => acp.pushLine(line),
    (code) => {
      const said = stderr.slice(-3).join(" ").trim();
      acp.close(new Error(`Copilot exited (${code ?? "no code"}) before it answered${said ? `: ${said}` : "."}`));
    },
    (line) => {
      if (line.trim()) stderr.push(line.trim());
      if (stderr.length > 20) stderr.shift();
    },
  );
  let sessionId = "";
  const abort = abortTextPromptRace(input.signal, () => acp.notify("session/cancel", { sessionId }));
  try {
    await spawnChild(
      TEXT_CHILD_ID,
      path,
      copilotTextArgs(input.model?.trim() ?? "", copilotEffortArg(input.modelSettings)),
      input.cwd,
      undefined,
      "copilot",
    );
    try {
      await acp.request(
        "initialize",
        { protocolVersion: 1, clientCapabilities: CLIENT_CAPABILITIES, clientInfo: { name: "watchman-text", version: "0.1.0" } },
        INIT_TIMEOUT_MS,
      );
    } catch (error) {
      throw copilotStartupError(error);
    }
    sessionId = copilotSessionId(await acp.request("session/new", { cwd: input.cwd, mcpServers: [] }, REQUEST_TIMEOUT_MS)) ?? "";
    if (!sessionId) throw new Error("Copilot did not return a session id");
    collecting = true;
    await Promise.race([
      acp.request("session/prompt", { sessionId, prompt: [{ type: "text", text: input.prompt }] }, input.timeoutMs ?? REQUEST_TIMEOUT_MS),
      ...(abort.promise ? [abort.promise] : []),
    ]);
    const finalOutput = finalizeCopilotText(collector);
    const failed = copilotFailure(finalOutput);
    if (failed) throw new Error(`Copilot: ${failed}`);
    return finalOutput;
  } finally {
    abort.detach();
    collecting = false;
    acp.close();
    await stopCopilotTextPrompt();
  }
}

/** A tool request is refused (a text prompt never edits or runs anything); anything else is not a method we serve. */
async function refuse(acp: AcpClient, id: number, method: string, params: unknown): Promise<void> {
  if (method === "session/request_permission") {
    const ids = permissionOptionIds(params);
    const optionId = ids.find((value) => /reject|deny|cancel/i.test(value)) ?? "reject-once";
    await acp.respond(id, { outcome: { outcome: "selected", optionId } }).catch(() => undefined);
    return;
  }
  await acp.respondError(id, { code: -32601, message: `Method not found: ${method}` }).catch(() => undefined);
}

function permissionOptionIds(params: unknown): string[] {
  const options = (asRecord(params)?.options ?? []) as unknown[];
  if (!Array.isArray(options)) return [];
  return options.flatMap((item) => {
    const id = asRecord(item)?.optionId;
    return typeof id === "string" ? [id] : [];
  });
}

/**
 * Copilot's own failure, which it sends as the reply's text and ends the turn normally (measured 2026-11-20, Copilot CLI
 * 1.0.114: `--model mai-code-2-flash` on an account whose only model is reached through Auto answered
 * `Error: Execution failed: Model "mai-code-2-flash" is not available.`). The reason, or null for a real reply.
 */
export function copilotFailure(reply: string): string | null {
  const match = reply.trim().match(/^Error: Execution failed: ([\s\S]+)$/);
  return match ? match[1]!.trim() : null;
}

export type CopilotTextCollector = {
  /** Completed assistant message segments before tool calls. */
  segments: string[];
  /** The active assistant message segment currently streaming. */
  current: string;
  /** True once a tool call fired after `current` had text, so the next message starts a new segment. */
  sawTool: boolean;
  /** Total text already emitted via `message.delta`. */
  streamed: string;
};

export function createCopilotTextCollector(): CopilotTextCollector {
  return { segments: [], current: "", sawTool: false, streamed: "" };
}

function updateKind(params: unknown): string {
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  if (!update) return "";
  return String(update.sessionUpdate ?? update.session_update ?? update.type ?? "");
}

const TOPIC_LINE = /^\s*Topic:\s*\S/i;

/**
 * Applies one ACP `session/update` to `collector` and returns any new text delta to stream.
 * Tracks tool-call boundaries so a post-tool second turn is never glued onto the previous sentence
 * without separation, and a repeated full `Topic:` reply after a tool call replaces instead of doubling.
 */
export function applyCopilotTextUpdate(collector: CopilotTextCollector, params: unknown): string {
  const kind = updateKind(params);
  if (kind === "tool_call" || kind === "tool_call_update") {
    if (collector.current.trim()) collector.sawTool = true;
    return "";
  }
  const chunk = copilotTextFromUpdate(params);
  if (!chunk) return "";

  if (collector.sawTool) {
    collector.segments.push(collector.current);
    collector.current = "";
    collector.sawTool = false;
  }

  const prevCurrent = collector.current;
  collector.current = mergeStream(prevCurrent, chunk);
  const delta = collector.current.slice(prevCurrent.length);
  if (!delta) return "";

  // If an earlier segment already produced a full `Topic:` answer, hold streaming a post-tool
  // second turn so voice/UI doesn't speak a duplicate; `finalizeCopilotText` picks the clean reply.
  if (collector.segments.length > 0 && collector.segments.some((s) => TOPIC_LINE.test(s))) {
    return "";
  }

  const prefix = collector.segments.length > 0 && prevCurrent === "" && collector.streamed.length > 0 && !collector.streamed.endsWith("\n\n")
    ? "\n\n"
    : "";
  const emitted = `${prefix}${delta}`;
  collector.streamed += emitted;
  return emitted;
}

/**
 * Produces the final reply text from `collector`.
 * If Copilot wrote a full `Topic:` answer, ran a tool, and then wrote a second full `Topic:` answer,
 * keeps only the final clean answer instead of concatenating both replies back-to-back.
 */
export function finalizeCopilotText(collector: CopilotTextCollector): string {
  const parts = [...collector.segments, collector.current].map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) return collector.current || parts[0] || "";
  const last = parts[parts.length - 1]!;
  if (TOPIC_LINE.test(last) && parts.slice(0, -1).some((p) => TOPIC_LINE.test(p))) {
    return last;
  }
  return parts.join("\n\n");
}

/** The reply text in one ACP `session/update`: an agent message chunk's text, else "". */
export function copilotTextFromUpdate(params: unknown): string {
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  if (!update) return "";
  const kind = String(update.sessionUpdate ?? update.session_update ?? update.type ?? "");
  if (kind !== "agent_message_chunk" && kind !== "agent_message") return "";
  return textFrom(update.content ?? update.text);
}

function textFrom(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textFrom).join("");
  const rec = asRecord(content);
  if (!rec) return "";
  if (typeof rec.text === "string") return rec.text;
  return rec.content != null ? textFrom(rec.content) : "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
