// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * PURE-HTTP WHITEBOARD FOR THE CHAT PAGE (zero stdio MCP overhead):
 * Instead of spawning a Node stdio MCP server for every chat reply, Watchman
 * detects when a turn needs drawing/teaching (or has Whiteboard mode toggled
 * on) and lets ANY model emit a lightweight ```whiteboard``` JSON-lines block.
 * Watchman then executes each call directly against `inmem`'s pooled HTTP API
 * (`POST /v1/memory/tools/incord_call` with `name: "whiteboard.<tool>"`).
 *
 * Works identically across Claude, Codex, Antigravity, direct API models, and
 * local models with zero per-chat MCP subprocesses and zero schema bloat on
 * ordinary text chats.
 */

import { engineJson } from "../../memory/model/memoryEngine";
import { appLog } from "../../../shared/appLog";

/** Maximum board tool calls executed for a single chat reply (runaway guard). */
export const MAX_WHITEBOARD_CALLS = 24;

/** Timeout per individual whiteboard HTTP tool call. */
const CALL_TIMEOUT_MS = 30_000;

/** One parsed Whiteboard tool call emitted by the answering model. */
export interface WhiteboardToolCall {
  tool: string;
  args: Record<string, unknown>;
}

/** Result of executing a turn's extracted Whiteboard HTTP calls. */
export interface WhiteboardRunResult {
  executed: string[];
  failed: { tool: string; error: string }[];
}

/** Injectable HTTP executor (defaults to `inmem`'s `/v1/memory/tools/incord_call`). */
export type WhiteboardToolExecutor = (
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<unknown>;

/** Plain tool name check: letters, digits, underscores only (never path/server injection). */
const VALID_TOOL_NAME = /^[a-z][a-z0-9_]{1,63}$/;

/** Board tools that actually draw content (require `open_board` first if not already called). */
const DRAW_TOOL = /^(?:draw_|write_answer$|edit_items$|delete_items$)/;

/**
 * Explicit visual / drawing / teaching triggers that auto-activate Watchman
 * Whiteboard over HTTP even when the user did not manually toggle Whiteboard
 * mode. Kept focused on genuine visual/teaching intent so plain conversational
 * or coding questions pay zero prompt or board overhead.
 */
const EXPLICIT_BOARD_RE =
  /\b(?:whiteboard\b|on the board\b|on a board\b|draw(?:\s+me|\s+a|\s+an|\s+the)?\b|sketch(?:\s+me|\s+a|\s+an)?\b|diagram(?:\s+of|\s+for|\s+how)?\b|flowchart\b|flow\s*chart\b|mind\s*map\b|venn\s*diagram\b|block\s*diagram\b|sequence\s*diagram\b|architecture\s*diagram\b|er\s*diagram\b|org\s*chart\b|gantt\b|plot\s+(?:y\s*=|f\(|the\s+(?:graph|curve|function)\b|a\s+(?:graph|chart|plot)\b)|graph\s+(?:of\b|the\s+function\b|y\s*=|f\()|visualize\b|visualise\b|illustrate(?:\s+this|\s+how|\s+the)?\b|3d\s+(?:chart|plot|graph|surface)\b|circuit\b|molecular\s+structure\b|molecule\b|geometry\b|timeline\b|hist(?:ory|ry)\s+(?:of|timeline)\b|water\s+cycle\b|carbon\s+cycle\b|life\s+cycle\b|photosynthesis\b|mitosis\b|meiosis\b|anatomy\b|parts\s+of\s+(?:a|an|the)\b|map\s+of\b|musical\s+(?:scale|chord|notes?|staff)\b|f[ao]rmul[ae]s?\b|equation\b|equations\b|theorem\b|derivation\b|derive\b|quadratic\b|trigonomet\w*\b|algebra\w*\b|calculus\b|multip[li]+c\w*\b|fraction\w*\b|pythagor\w*\b|derivative\s+of\b|integral\s+of\b|integrate\b|differentiate\b|science\s+(?:diagram|cycle|experiment|process|concept)\b|physics\s+(?:f[ao]rmul|law|concept|problem)\b|chemistry\s+(?:f[ao]rmul|reaction|equation|structure)\b)/i;

const TEACH_VISUAL_RE =
  /\b(?:teach\s+me\b|explain\b.*\b(?:visually|with\s+a\s+(?:diagram|chart|graph|drawing|visual|whiteboard)|step[\s-]by[\s-]step)\b|walk\s+me\s+through\b.*\bvisually\b|show\s+me\b.*\b(?:visually|on\s+the\s+board|step[\s-]by[\s-]step\s+(?:math|equation|proof|derivation|solution))\b|solve\s+(?:for\s+[a-z]\b|[0-9a-z(][^?\n]{0,60}[=+\-*/^]|.*\b(?:step[\s-]by[\s-]step|with\s+working|graphically|visually)\b))/i;

/**
 * Returns true when `message` clearly benefits from Watchman Whiteboard
 * (drawing, diagrams, plots, charts, visual teaching, or step-by-step visual
 * math/science). Short greetings and plain code/chat messages return false.
 */
export function shouldAutoWhiteboard(message: string): boolean {
  const text = message.trim();
  if (text.length < 6) return false;
  return EXPLICIT_BOARD_RE.test(text) || TEACH_VISUAL_RE.test(text);
}

/**
 * Compact HTTP Whiteboard block format appended to prompts whenever Whiteboard
 * mode is explicitly on OR auto-detected for a drawing/teaching question.
 */
export function whiteboardApiProtocolHint(explicitMode: boolean): string {
  const opening = explicitMode
    ? "To execute Whiteboard tools (routed directly through Watchman's fast HTTP API — no MCP needed), emit one fenced ```whiteboard``` block containing one JSON object per line, followed by your short spoken summary:"
    : [
        "<watchman_whiteboard_auto>",
        "Watchman Whiteboard is available via fast local HTTP API for this turn because the user asked for a visual, diagram, plot, or teaching walkthrough.",
        "- If drawing on the board helps explain or teach this clearly, include ONE fenced ```whiteboard``` block with one JSON tool call per line (`open_board` first, then drawing tools like `draw_mermaid`, `draw_math`, `draw_plot`, `draw_chart`, `draw_geometry`, `draw_molecule`, `draw_chart3d`, `draw_table`, `draw_timeline`, `draw_cycle`, `draw_parts`, `draw_circuit`, `draw_map`, `draw_music`, `write_answer`, `edit_items`, `delete_items`).",
        "- Give each drawing a short `say` narration where supported, and keep your normal chat text clear and helpful (Watchman strips the ```whiteboard``` block automatically before displaying your reply).",
        "- If plain text is better and no board drawing is needed, simply answer normally without a ```whiteboard``` block.",
      ].join("\n");

  const example = [
    "```whiteboard",
    '{"tool":"open_board","args":{}}',
    '{"tool":"draw_mermaid","args":{"source":"flowchart LR\\n  A[Start] --> B[End]","say":["Start here.","Finish at the end."]}}',
    "```",
  ].join("\n");

  return explicitMode ? `${opening}\n${example}` : `${opening}\n${example}\n</watchman_whiteboard_auto>`;
}

const WHITEBOARD_FENCE_RE = /```whiteboard[ \t]*\r?\n([\s\S]*?)```/gi;

function parseCallObject(raw: unknown): WhiteboardToolCall | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawName = typeof rec.tool === "string" ? rec.tool : typeof rec.name === "string" ? rec.name : "";
  const normalized = rawName.trim().replace(/^whiteboard\./i, "");
  if (!VALID_TOOL_NAME.test(normalized)) return null;
  const rawArgs = rec.args ?? rec.arguments ?? {};
  const args =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};
  return { tool: normalized, args };
}

function parseBlockBody(body: string): WhiteboardToolCall[] {
  const trimmed = body.trim();
  if (!trimmed) return [];
  // Support either a JSON array, a single multi-line JSON object, or JSONL (one JSON object per line).
  try {
    const whole = JSON.parse(trimmed);
    if (Array.isArray(whole)) {
      return whole.map(parseCallObject).filter((c): c is WhiteboardToolCall => c !== null);
    }
    const single = parseCallObject(whole);
    if (single) return [single];
  } catch {
    // Fall through to JSON-lines parsing.
  }
  const calls: WhiteboardToolCall[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean) continue;
    try {
      const parsed = parseCallObject(JSON.parse(clean));
      if (parsed) calls.push(parsed);
    } catch {
      // Ignore non-JSON commentary lines inside the fence.
    }
  }
  return calls;
}

/**
 * Extracts every ```whiteboard``` HTTP tool call from `reply` and returns the
 * cleaned reply text with the fences removed.
 */
export function extractWhiteboardCalls(reply: string): {
  calls: WhiteboardToolCall[];
  cleanText: string;
} {
  const calls: WhiteboardToolCall[] = [];
  const cleanText = reply
    .replace(WHITEBOARD_FENCE_RE, (_match, body: string) => {
      for (const call of parseBlockBody(body)) {
        if (calls.length < MAX_WHITEBOARD_CALLS) calls.push(call);
      }
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { calls, cleanText };
}

/**
 * Default HTTP executor: calls `inmem`'s pooled `whiteboard.<tool>` proxy via
 * `POST /v1/memory/tools/incord_call` (zero stdio MCP mounted on the chat CLI).
 */
export async function callWhiteboardHttp(
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  const cleanTool = tool.trim().replace(/^whiteboard\./i, "");
  if (!VALID_TOOL_NAME.test(cleanTool)) {
    throw new Error(`Invalid whiteboard tool name: ${tool}`);
  }
  return engineJson("/v1/memory/tools/incord_call", {
    json: {
      name: `whiteboard.${cleanTool}`,
      arguments: args,
    },
    signal,
    timeoutMs: CALL_TIMEOUT_MS,
  });
}

/**
 * Executes extracted Whiteboard calls sequentially via `inmem`'s HTTP API.
 * Automatically inserts `open_board` before the first drawing call if the
 * model omitted it.
 */
export async function runWhiteboardCalls(
  calls: readonly WhiteboardToolCall[],
  opts: {
    signal?: AbortSignal;
    executor?: WhiteboardToolExecutor;
    onTool?: (toolName: string) => void;
  } = {},
): Promise<WhiteboardRunResult> {
  if (!calls.length) return { executed: [], failed: [] };
  const executor = opts.executor ?? callWhiteboardHttp;
  const queue: WhiteboardToolCall[] = [...calls];
  const hasOpen = queue.some((c) => c.tool === "open_board");
  const hasDraw = queue.some((c) => DRAW_TOOL.test(c.tool));
  if (!hasOpen && hasDraw) {
    queue.unshift({ tool: "open_board", args: {} });
  }

  const executed: string[] = [];
  const failed: { tool: string; error: string }[] = [];

  for (const call of queue) {
    opts.signal?.throwIfAborted();
    const qualified = `whiteboard.${call.tool}`;
    opts.onTool?.(qualified);
    try {
      await executor(call.tool, call.args, opts.signal);
      executed.push(qualified);
    } catch (reason) {
      if (opts.signal?.aborted) throw reason;
      const msg = reason instanceof Error ? reason.message : String(reason);
      appLog("chat.whiteboard_http_error", `${qualified}: ${msg}`);
      failed.push({ tool: qualified, error: msg });
    }
  }

  return { executed, failed };
}
