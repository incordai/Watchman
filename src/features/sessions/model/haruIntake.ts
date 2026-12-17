// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { engineJson } from "../../memory/model/memoryEngine";
import type { Session } from "./session";

export const INTAKE_JSON_MARKER = "<incord_intake_json>";
export const INTAKE_JSON_END = "</incord_intake_json>";
export const MAX_INLINE_INTAKE_BYTES = 3_600;
const INTAKE_TIMEOUT_MS = 6_000;
const STATE_SYNC_TIMEOUT_MS = 250;

export type IntakeRoute =
  | "passthrough"
  | "answer_directly"
  | "code_locate"
  | "memory_delta"
  | "research_links";

export interface IntakePacket {
  route: IntakeRoute;
  original_message: string;
  rewritten_request: string;
  topic: string;
  compact_state: string;
  topics: Array<{ id: string; label: string; summary?: string }>;
  memory: Array<{ kind: string; text: string }>;
  files: Array<{ path: string; lines?: string | null; source?: string }>;
  code: Array<{ symbol?: string; path: string; line?: number | null }>;
  links: Array<{ url: string; excerpt: string }>;
  research: Array<{ title: string; source: string; url?: string; summary: string }>;
  secrets?: string[];
  project_profile?: Record<string, unknown>;
}

export interface IntakePackResponse {
  ok: boolean;
  route: IntakeRoute;
  skipped?: string;
  original_message: string;
  rewritten_request: string;
  topic?: string;
  compact_state?: string;
  direct_answer?: string | null;
  can_escalate?: boolean;
  packet?: IntakePacket;
  model?: string;
  elapsed_ms?: number;
}

const QUESTION_STARTERS = new Set([
  "where",
  "what",
  "which",
  "why",
  "how",
  "explain",
  "summarize",
]);

/** Fast client-side check matching inmem's passthrough rule so trivial replies take 0 ms. */
export function isLocalPassthroughPrompt(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (!trimmed) return true;
  if (trimmed.includes("?") || /https?:\/\//i.test(trimmed) || /(?:^|\s)@[\w./\\-]+/.test(trimmed)) {
    return false;
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length <= 4) {
    const first = (words[0] ?? "").toLowerCase();
    return !QUESTION_STARTERS.has(first);
  }
  return false;
}

/**
 * Strictly budget the inline JSON packet to <= `maxBytes` while ALWAYS preserving
 * `original_message` verbatim, `rewritten_request`, `route`, `topic`, and `files`.
 */
export function formatIntakeEnvelope(
  packet: IntakePacket,
  maxBytes = MAX_INLINE_INTAKE_BYTES,
): string {
  const clone: IntakePacket = {
    route: packet.route,
    original_message: packet.original_message,
    rewritten_request: packet.rewritten_request,
    topic: packet.topic,
    compact_state: packet.compact_state,
    topics: [...(packet.topics ?? [])],
    memory: [...(packet.memory ?? [])],
    files: [...(packet.files ?? [])],
    code: [...(packet.code ?? [])],
    links: [...(packet.links ?? [])],
    research: [...(packet.research ?? [])],
    ...(packet.secrets && packet.secrets.length > 0 ? { secrets: [...packet.secrets] } : {}),
    ...(packet.project_profile ? { project_profile: packet.project_profile } : {}),
  };

  const serialize = () => JSON.stringify(clone);
  const trimOrder: Array<keyof Pick<IntakePacket, "research" | "links" | "memory" | "topics" | "code">> = [
    "research",
    "links",
    "memory",
    "topics",
    "code",
  ];
  for (const key of trimOrder) {
    while (serialize().length > maxBytes && clone[key].length > 0) {
      clone[key].pop();
    }
  }
  if (serialize().length > maxBytes && clone.compact_state.length > 120) {
    clone.compact_state = `${clone.compact_state.slice(0, 119)}…`;
  }

  const surgicalRule =
    /\b(edit|fix|update|change|revise|tweak|correct|section|panel|paragraph)\b/i.test(
      packet.original_message,
    ) &&
    /\b(doc|document|page|note|markdown|readme|report|spec|proposal|widget|explainer|\.md|\.html)\b/i.test(
      packet.original_message,
    ) &&
    !/\b(entire|whole|full\s+doc|from\s+scratch)\b/i.test(packet.original_message)
      ? "// Surgical Doc Edit Guard (Haru): Edit ONLY the requested section/part via minimal Edit/diff hunks; NEVER rewrite or re-emit untouched sections."
      : "";

  return [
    "",
    INTAKE_JSON_MARKER,
    "// Pre-processed by Watchman/Haru intake. `original_message` is authoritative if it ever differs from `rewritten_request`.",
    "// Option A/B/C Disambiguation Rule: If >= 2 valid targets/paths exist and guessing risks picking the wrong one, ask with crisp Option A / Option B [/ Option C] choices so the user can answer effortlessly by voice or text.",
    ...(surgicalRule ? [surgicalRule] : []),
    serialize(),
    INTAKE_JSON_END,
  ].join("\n");
}

function isValidIntakeRoute(raw: unknown): raw is IntakeRoute {
  return (
    raw === "passthrough" ||
    raw === "answer_directly" ||
    raw === "code_locate" ||
    raw === "memory_delta" ||
    raw === "research_links"
  );
}

/**
 * Dispatch-time Haru intake call (`POST /v1/memory/intake/pack`, pure HTTP / 0 MCP).
 * Always fail-soft: returns `null` if Inmem is offline, slow, or returns a non-intake response.
 */
export async function requestHaruIntake(params: {
  sessionId: string;
  cwd: string;
  prompt: string;
  mentionedFiles?: string[];
  forceCoder?: boolean;
  signal?: AbortSignal;
}): Promise<IntakePackResponse | null> {
  const cleanPrompt = params.prompt.trim();
  if (!cleanPrompt || isLocalPassthroughPrompt(cleanPrompt)) {
    return null;
  }
  try {
    const raw = (await engineJson("/v1/memory/intake/pack", {
      json: {
        session_id: params.sessionId,
        cwd: params.cwd,
        prompt: cleanPrompt,
        force_coder: Boolean(params.forceCoder),
        mentioned_files: params.mentionedFiles ?? [],
      },
      signal: params.signal,
      timeoutMs: INTAKE_TIMEOUT_MS,
    })) as Partial<IntakePackResponse> | null;
    if (!raw || raw.ok !== true || !isValidIntakeRoute(raw.route)) {
      return null;
    }
    return raw as IntakePackResponse;
  } catch {
    return null;
  }
}

/** Extract recently touched file paths from the last turn's blocks for rolling RAM state sync. */
export function extractRecentFilesFromSession(session: Session): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  const tail = session.blocks.slice(-24);
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const b = tail[i];
    if (!b || b.role !== "tool") continue;
    const rawPath =
      (typeof (b as { filePath?: unknown }).filePath === "string"
        ? (b as { filePath?: string }).filePath
        : undefined) ??
      (typeof (b as { path?: unknown }).path === "string"
        ? (b as { path?: string }).path
        : undefined);
    if (rawPath && rawPath.trim() && !seen.has(rawPath.trim())) {
      seen.add(rawPath.trim());
      files.push(rawPath.trim());
      if (files.length >= 8) break;
    }
  }
  return files;
}

/**
 * Overwrite the session's rolling last-compact state in Inmem RAM right as a turn settles
 * so the next queued turn sees freshly edited files and the latest 1-line summary.
 */
export async function updateHaruCompactState(params: {
  sessionId: string;
  cwd: string;
  topic?: string;
  compactState?: string;
  touchedFiles?: string[];
  clear?: boolean;
}): Promise<boolean> {
  if (!params.sessionId.trim()) return false;
  try {
    await engineJson("/v1/memory/intake/state", {
      json: {
        session_id: params.sessionId,
        cwd: params.cwd,
        topic: params.topic,
        compact_state: params.compactState?.slice(0, 400),
        touched_files: (params.touchedFiles ?? []).slice(0, 8),
        clear: Boolean(params.clear),
      },
      timeoutMs: STATE_SYNC_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}

export function formatDirectAnswerMessage(answer: string, modelLabel?: string): string {
  const via = modelLabel?.trim() ? `Haru (${modelLabel.trim()})` : "Haru";
  return `${answer.trim()}\n\n> *Answered directly by ${via} (read-only · saved 1 coding-model turn). Reply or re-run with Coder if you want code edits.*`;
}

export interface BusyRouteDecision {
  action: "steer" | "queue";
  reason: string;
  priority: "front" | "tail";
  orchestrator_inject?: boolean;
}

const BUSY_QUEUE_CUES = [
  "after this",
  "once done",
  "once you finish",
  "when finished",
  "when done",
  "next task",
  "now the next",
  "next let's",
  "next lets",
  "separate task",
  "afterwards",
  "afterward",
  "then commit and push",
  "then push",
];

const BUSY_STEER_CUES = [
  "remember ",
  "remeber ",
  "wait ",
  "wait,",
  "hold on",
  "don't ",
  "dont ",
  "do not ",
  "never use ",
  "make sure",
  "keep in mind",
  "instead of ",
  "not glass",
  "for this task",
  "in this task",
  "same task",
  "actually ",
  "actually,",
  "change that",
  "stop using",
  "use ghost",
];

/**
 * Zero-latency local heuristic matching `inmem`'s `classify_busy_followup_heuristic`.
 * Returns `null` when ambiguous so Haru (`POST /v1/memory/intake/busy_route`) can break the tie.
 */
export function classifyBusyFollowUpLocal(
  prompt: string,
  recentFiles: readonly string[] = [],
): BusyRouteDecision | null {
  const clean = prompt.trim();
  if (!clean) return { action: "queue", reason: "empty", priority: "tail" };
  const low = clean.toLowerCase();
  if (BUSY_QUEUE_CUES.some((cue) => low.includes(cue))) {
    return { action: "queue", reason: "next_task_cue", priority: "tail" };
  }
  if (BUSY_STEER_CUES.some((cue) => low.includes(cue))) {
    return { action: "steer", reason: "same_task_constraint", priority: "front" };
  }
  for (const path of recentFiles) {
    const base = path.split(/[/\\]/).pop()?.toLowerCase() ?? "";
    if (base.length >= 5 && low.includes(base)) {
      return { action: "steer", reason: "active_file_overlap", priority: "front" };
    }
  }
  return null;
}

/**
 * Smart Auto via Haru for busy coding sessions & active orchestrators:
 * resolves instant local cues synchronously (0 ms) or queries `POST /v1/memory/intake/busy_route`
 * with a strict 1.5s cap (fail-soft to `"queue"` so active work is never accidentally derailed).
 */
export async function requestHaruBusyRoute(params: {
  sessionId: string;
  cwd: string;
  prompt: string;
  recentFiles?: readonly string[];
  activeOrchestrator?: boolean;
}): Promise<BusyRouteDecision> {
  const local = classifyBusyFollowUpLocal(params.prompt, params.recentFiles ?? []);
  if (local) {
    return {
      ...local,
      orchestrator_inject: Boolean(params.activeOrchestrator && local.action === "steer"),
    };
  }
  try {
    const raw = (await engineJson("/v1/memory/intake/busy_route", {
      json: {
        session_id: params.sessionId,
        cwd: params.cwd,
        prompt: params.prompt.trim(),
        active_orchestrator: Boolean(params.activeOrchestrator),
      },
      timeoutMs: 1_500,
    })) as Partial<BusyRouteDecision & { ok?: boolean }> | null;
    if (raw && raw.ok === true && (raw.action === "steer" || raw.action === "queue")) {
      return {
        action: raw.action,
        reason: typeof raw.reason === "string" && raw.reason ? raw.reason : "haru_classified",
        priority: raw.action === "steer" ? "front" : "tail",
        orchestrator_inject: Boolean(raw.orchestrator_inject),
      };
    }
  } catch {
    // Fail soft to safe queue when engine is offline or timed out.
  }
  return { action: "queue", reason: "default_safe_queue", priority: "tail" };
}
