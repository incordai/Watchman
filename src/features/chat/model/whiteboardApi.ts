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
  /\b(?:whiteboard\b|on the board\b|on a board\b|draw(?:\s+me|\s+a|\s+an|\s+the)?\b|sketch(?:\s+me|\s+a|\s+an)?\b|(?:create|make|build|generate|show|render)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:[a-z0-9_-]+\s+){0,3}(?:graph|chart|plot|diagram|flowchart|timeline|mind\s*map)\b|diagram(?:\s+of|\s+for|\s+how)?\b|flowchart\b|flow\s*chart\b|mind\s*map\b|venn\s*diagram\b|block\s*diagram\b|sequence\s*diagram\b|architecture\s*diagram\b|er\s*diagram\b|org\s*chart\b|gantt\b|plot\s+(?:y\s*=|f\(|the\s+(?:graph|curve|function)\b|a\s+(?:graph|chart|plot)\b)|graph\s+(?:of\b|the\s+function\b|y\s*=|f\()|visualize\b|visualise\b|illustrate(?:\s+this|\s+how|\s+the)?\b|3d\s+(?:chart|plot|graph|surface)\b|circuit\b|molecular\s+structure\b|molecule\b|geometry\b|timeline\b|hist(?:ory|ry)\s+(?:of|timeline)\b|water\s+cycle\b|carbon\s+cycle\b|life\s+cycle\b|photosynthesis\b|mitosis\b|meiosis\b|anatomy\b|parts\s+of\s+(?:a|an|the)\b|map\s+of\b|musical\s+(?:scale|chord|notes?|staff)\b|f[ao]rmul[ae]s?\b|equation\b|equations\b|theorem\b|derivation\b|derive\b|quadratic\b|trigonomet\w*\b|algebra\w*\b|calculus\b|multip[li]+c\w*\b|fraction\w*\b|pythagor\w*\b|derivative\s+of\b|integral\s+of\b|integrate\b|differentiate\b|science\s+(?:diagram|cycle|experiment|process|concept)\b|physics\s+(?:f[ao]rmul|law|concept|problem)\b|chemistry\s+(?:f[ao]rmul|reaction|equation|structure)\b)/i;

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
    "Exact JSON schemas (pass `\"fresh\":true` on the first drawing of a new topic so old board items are archived first):",
    "```whiteboard",
    '{"tool":"open_board","args":{}}',
    '{"tool":"draw_chart","args":{"kind":"line","fresh":true,"title":"Bitcoin Price (USD)","xLabel":"Date","yLabel":"USD","categories":["Day 1","Day 2","Day 3"],"series":[{"name":"BTC","values":[92000,95500,97200]}],"explain":"BTC rose over the period.","say":["Here is the Bitcoin price chart."]}}',
    '{"tool":"draw_plot","args":{"fresh":true,"title":"y = x^2","functions":[{"expr":"x^2","label":"y = x^2"}],"x":[-5,5],"say":["Plotting y equals x squared."]}}',
    '{"tool":"draw_math","args":{"fresh":true,"steps":[{"tex":"a^2 + b^2 = c^2","note":"Pythagorean theorem"}],"say":["Here is the formula."]}}',
    '{"tool":"draw_mermaid","args":{"fresh":true,"source":"flowchart LR\\n  A[Start] --> B[End]","say":["Start here.","Finish at the end."]}}',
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

/** Drawing tools whose schema accepts `"fresh": true` (archives previous board to Library, then clears). */
const SUPPORTS_FRESH_TOOL = new Set([
  "draw_chart",
  "draw_plot",
  "draw_math",
  "draw_mermaid",
  "draw_table",
  "draw_geometry",
  "draw_molecule",
  "draw_chart3d",
  "draw_timeline",
  "draw_cycle",
  "draw_parts",
  "draw_circuit",
  "draw_map",
  "draw_music",
]);

function normalizeSay(raw: unknown): string[] | undefined {
  if (typeof raw === "string") {
    const s = raw.trim().slice(0, 200);
    return s ? [s] : undefined;
  }
  if (Array.isArray(raw)) {
    const arr = raw
      .map((item) => (typeof item === "string" ? item.trim().slice(0, 200) : ""))
      .filter(Boolean)
      .slice(0, 20);
    return arr.length ? arr : undefined;
  }
  return undefined;
}

function toFiniteNumbers(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((v) => (typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[$,%\s,]/g, "")) : NaN))
    .filter((n) => Number.isFinite(n));
}

function toStringLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((v) => String(v ?? "").trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 40);
}

function copyAllowed(src: Record<string, unknown>, allowed: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of allowed) {
    if (src[key] !== undefined) out[key] = src[key];
  }
  return out;
}

/**
 * Normalizes common model-emitted field aliases (`labels`/`datasets`/`type`, `latex`, `fn`, `code`, string `say`)
 * into the strict `additionalProperties: false` schema enforced by the Whiteboard MCP server.
 */
export function normalizeWhiteboardArgs(
  tool: string,
  rawArgs: Record<string, unknown>,
  isFirstDraw: boolean,
): Record<string, unknown> {
  const args: Record<string, unknown> = { ...rawArgs };
  const say = normalizeSay(args.say);
  if (say) args.say = say;
  else delete args.say;

  if (isFirstDraw && SUPPORTS_FRESH_TOOL.has(tool) && args.fresh === undefined && !args.replace) {
    args.fresh = true;
  }

  if (tool === "draw_chart") {
    const rawKind = String(args.kind ?? args.type ?? args.chartType ?? args.chart_type ?? "")
      .trim()
      .toLowerCase();
    const validKinds = new Set(["bar", "line", "scatter", "histogram", "box"]);
    let kind = validKinds.has(rawKind)
      ? rawKind
      : rawKind.includes("bar") || rawKind.includes("column")
        ? "bar"
        : rawKind.includes("scatter")
          ? "scatter"
          : rawKind.includes("hist")
            ? "histogram"
            : rawKind.includes("box")
              ? "box"
              : "line";

    const title = typeof args.title === "string" ? args.title.trim().slice(0, 120) : undefined;
    const xLabel = String(args.xLabel ?? args.x_label ?? args.xlabel ?? "").trim().slice(0, 60) || undefined;
    const yLabel = String(args.yLabel ?? args.y_label ?? args.ylabel ?? "").trim().slice(0, 60) || undefined;
    const explain =
      String(args.explain ?? args.explanation ?? args.summary ?? args.description ?? args.caption ?? "")
        .trim()
        .slice(0, 1200) || undefined;

    let categories = toStringLabels(args.categories ?? args.labels ?? args.xLabels ?? args.x_labels ?? args.xAxis ?? args.dates);
    const rawSeries = Array.isArray(args.series)
      ? args.series
      : Array.isArray(args.datasets)
        ? args.datasets
        : undefined;
    let series: { name?: string; values: number[]; color?: string }[] | undefined;

    if (rawSeries) {
      series = rawSeries
        .map((entry) => {
          if (!entry || typeof entry !== "object") return null;
          const rec = entry as Record<string, unknown>;
          const values = toFiniteNumbers(rec.values ?? rec.data ?? rec.y).slice(0, 40);
          if (!values.length) return null;
          const name = String(rec.name ?? rec.label ?? rec.title ?? "").trim().slice(0, 40) || undefined;
          const color = String(rec.color ?? rec.borderColor ?? rec.backgroundColor ?? "").trim().slice(0, 20) || undefined;
          return { ...(name ? { name } : {}), values, ...(color ? { color } : {}) };
        })
        .filter((s): s is { name?: string; values: number[]; color?: string } => s !== null)
        .slice(0, 6);
      if (!series.length) series = undefined;
    }

    // Handle `data: [{ x/label/date/name, y/value/price/close }]` point arrays cleanly as line/bar series.
    if (!series && Array.isArray(args.data) && args.data.length > 0 && typeof args.data[0] === "object" && args.data[0] !== null) {
      const pts = args.data as Record<string, unknown>[];
      const extractedLabels: string[] = [];
      const extractedValues: number[] = [];
      for (const p of pts.slice(0, 40)) {
        const lbl = String(p.label ?? p.x ?? p.date ?? p.time ?? p.name ?? p.category ?? "").trim().slice(0, 40);
        const val = Number(String(p.y ?? p.value ?? p.price ?? p.close ?? p.amount ?? "").replace(/[$,%\s,]/g, ""));
        if (lbl && Number.isFinite(val)) {
          extractedLabels.push(lbl);
          extractedValues.push(val);
        }
      }
      if (extractedValues.length >= 2) {
        if (!categories.length) categories = extractedLabels;
        series = [{ name: (title || "Series").slice(0, 40), values: extractedValues }];
        if (kind !== "bar") kind = "line";
      }
    }

    // Handle top-level `values` array paired with `categories`/`labels`.
    if (!series) {
      const topVals = toFiniteNumbers(args.values ?? (categories.length ? args.y : undefined)).slice(0, 40);
      if (topVals.length) {
        series = [{ name: (title || "Series").slice(0, 40), values: topVals }];
      }
    }

    // If `kind` is line/bar and `series` exists without `categories`, synthesize clean point labels.
    if ((kind === "line" || kind === "bar") && series?.length && !categories.length) {
      categories = series[0]!.values.map((_, i) => `${i + 1}`);
    }

    const out = copyAllowed(args, ["at", "bins", "color", "fit", "fresh", "groups", "prefix", "replace", "say"]);
    out.kind = kind;
    if (title) out.title = title;
    if (xLabel) out.xLabel = xLabel;
    if (yLabel) out.yLabel = yLabel;
    if (explain) out.explain = explain;
    if (categories.length && (kind === "line" || kind === "bar")) out.categories = categories;
    if (series?.length && (kind === "line" || kind === "bar")) out.series = series;
    if (kind === "scatter") {
      const x = toFiniteNumbers(args.x).slice(0, 300);
      const y = toFiniteNumbers(args.y).slice(0, 300);
      if (x.length >= 2 && y.length >= 2) {
        out.x = x;
        out.y = y;
      }
    }
    if (kind === "histogram") {
      const data = toFiniteNumbers(args.data).slice(0, 10_000);
      if (data.length >= 2) out.data = data;
    }
    return out;
  }

  if (tool === "draw_plot") {
    const rawFns = Array.isArray(args.functions)
      ? args.functions
      : Array.isArray(args.expressions)
        ? args.expressions
        : Array.isArray(args.curves)
          ? args.curves
          : typeof args.fn === "string" || typeof args.expr === "string" || typeof args.equation === "string"
            ? [{ expr: String(args.fn ?? args.expr ?? args.equation) }]
            : undefined;
    const out = copyAllowed(args, [
      "at",
      "equalAxes",
      "fresh",
      "grid",
      "points",
      "prefix",
      "replace",
      "say",
      "title",
      "x",
      "xLabel",
      "y",
      "yLabel",
    ]);
    if (rawFns) {
      const normalizedFns = rawFns
        .map((entry) => {
          if (typeof entry === "string") return { expr: entry.trim().slice(0, 500) };
          if (!entry || typeof entry !== "object") return null;
          const rec = entry as Record<string, unknown>;
          const mapped = copyAllowed(rec, ["color", "expr", "label", "r", "t", "x", "y"]);
          if (!mapped.expr && typeof (rec.fn ?? rec.formula ?? rec.equation) === "string") {
            mapped.expr = String(rec.fn ?? rec.formula ?? rec.equation).trim().slice(0, 500);
          }
          return Object.keys(mapped).length ? mapped : null;
        })
        .filter((f): f is Record<string, unknown> => f !== null)
        .slice(0, 8);
      if (normalizedFns.length) out.functions = normalizedFns;
    }
    if (!out.x && Array.isArray(args.xRange ?? args.x_range ?? args.domain)) {
      const xr = toFiniteNumbers(args.xRange ?? args.x_range ?? args.domain);
      if (xr.length === 2) out.x = xr;
    }
    if (!out.y && Array.isArray(args.yRange ?? args.y_range ?? args.range)) {
      const yr = toFiniteNumbers(args.yRange ?? args.y_range ?? args.range);
      if (yr.length === 2) out.y = yr;
    }
    return out;
  }

  if (tool === "draw_math") {
    const rawSteps = Array.isArray(args.steps)
      ? args.steps
      : Array.isArray(args.lines)
        ? args.lines
        : Array.isArray(args.equations)
          ? args.equations
          : typeof args.latex === "string" || typeof args.tex === "string" || typeof args.equation === "string"
            ? [{ tex: String(args.latex ?? args.tex ?? args.equation) }]
            : undefined;
    const out = copyAllowed(args, ["at", "fresh", "prefix", "replace", "say"]);
    if (rawSteps) {
      const steps = rawSteps
        .map((entry) => {
          if (typeof entry === "string") return { tex: entry.trim().slice(0, 2000) };
          if (!entry || typeof entry !== "object") return null;
          const rec = entry as Record<string, unknown>;
          const tex = String(rec.tex ?? rec.latex ?? rec.equation ?? rec.formula ?? "").trim().slice(0, 2000);
          if (!tex) return null;
          const note = String(rec.note ?? rec.explanation ?? rec.text ?? "").trim().slice(0, 300) || undefined;
          return { tex, ...(note ? { note } : {}) };
        })
        .filter((s): s is { tex: string; note?: string } => s !== null)
        .slice(0, 30);
      if (steps.length) out.steps = steps;
    }
    return out;
  }

  if (tool === "draw_mermaid") {
    const out = copyAllowed(args, ["at", "block", "file", "fresh", "heading", "say", "source", "stripStyles"]);
    if (!out.source && typeof (args.code ?? args.diagram ?? args.mermaid) === "string") {
      out.source = String(args.code ?? args.diagram ?? args.mermaid).trim().slice(0, 20_000);
    }
    return out;
  }

  return args;
}

/** Extract an MCP-level error message returned inside an HTTP 200 `/incord_call` response, if any. */
export function extractWhiteboardError(result: unknown): string | null {
  if (typeof result === "string") {
    const trimmed = result.trim();
    if (/^(?:InvalidArguments|InvalidParams|ToolError|NotFound|Error)\b|\bnext:\s*fix that argument/i.test(trimmed)) {
      return trimmed.slice(0, 320);
    }
    return null;
  }
  if (!result || typeof result !== "object") return null;
  const rec = result as Record<string, unknown>;
  const contentText = (val: unknown): string => {
    if (!Array.isArray(val)) return "";
    return val
      .map((item) => (item && typeof item === "object" && typeof (item as Record<string, unknown>).text === "string"
        ? ((item as Record<string, unknown>).text as string).trim()
        : ""))
      .filter(Boolean)
      .join(" ");
  };
  if (rec.isError === true) {
    return contentText(rec.content) || String(rec.error ?? rec.message ?? "Whiteboard tool rejected arguments");
  }
  if (rec.ok === false) {
    return String(rec.error ?? rec.message ?? (contentText(rec.content) || "Whiteboard tool failed"));
  }
  if (typeof rec.error === "string" && rec.error.trim()) {
    return rec.error.trim();
  }
  if (rec.result && typeof rec.result === "object") {
    return extractWhiteboardError(rec.result);
  }
  return null;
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
  const result = await engineJson("/v1/memory/tools/incord_call", {
    json: {
      name: `whiteboard.${cleanTool}`,
      arguments: args,
    },
    signal,
    timeoutMs: CALL_TIMEOUT_MS,
  });
  const toolErr = extractWhiteboardError(result);
  if (toolErr) {
    throw new Error(toolErr);
  }
  return result;
}

/**
 * Executes extracted Whiteboard calls sequentially via `inmem`'s HTTP API.
 * Automatically inserts `open_board` before the first drawing call if the
 * model omitted it, normalizes common argument aliases into the strict
 * Whiteboard schema, and starts a fresh canvas (`fresh: true`) on the first
 * new drawing unless `fresh: false` or `replace` was explicitly passed.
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
  let firstDrawPending = true;

  for (const call of queue) {
    opts.signal?.throwIfAborted();
    const qualified = `whiteboard.${call.tool}`;
    opts.onTool?.(qualified);
    const isDraw = /^draw_/.test(call.tool);
    const normalizedArgs = normalizeWhiteboardArgs(call.tool, call.args, isDraw && firstDrawPending);
    if (isDraw) firstDrawPending = false;
    try {
      const result = await executor(call.tool, normalizedArgs, opts.signal);
      const toolErr = extractWhiteboardError(result);
      if (toolErr) {
        throw new Error(toolErr);
      }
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
