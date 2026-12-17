// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API, ENGINE_ORIGIN } from "../../../config/engineApi";
import { appLog } from "../../../shared/appLog";

/**
 * The local Incord memory engine. Its address comes from the engine config, and
 * the webview may reach it only because `connect-src` in tauri.conf.json names
 * this exact origin; keep the two in step.
 */
export const MEMORY_ENGINE_ORIGIN = ENGINE_ORIGIN;

export interface MemoryGraphNode {
  id: string;
  kind: string;
  title: string;
  space?: string;
  space_kind?: string;
  ts?: number;
}

export interface MemoryGraphEdge {
  from: string;
  to: string;
  kind: string;
  weight: number;
}

export interface MemoryGraph {
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
}

export interface ConversationMessage {
  role: string;
  content: string;
  idx?: number;
  timestamp?: number;
  /** Set only in a team's shared log: who wrote the turn. */
  author_id?: string;
  author_node?: string;
}

/** Single source of truth for how long one engine / recall call may take before Watchman stops waiting. */
export const ENGINE_TIMEOUT_MS = 15_000;
/** HTTP header that forwards Watchman's single memory timeout setting to the engine (`Inmem`). */
export const ENGINE_TIMEOUT_HEADER = "x-incord-timeout-ms";

/** `signals` as one: aborted when the first of them is. */
function eitherSignal(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

/**
 * Every request Watchman makes to the engine goes through here (`engineJson`,
 * `teamEngine.ts` teamCall, `chatMemory.ts` chatCall, `researchMemory.ts`,
 * `spaceRegistry.ts`, `orchEngine.ts`, `voiceEngine.ts`), so none can
 * wait forever on an engine that stopped answering: it gives up after
 * `timeoutMs` (the caller's own `signal` still cancels sooner). On a phone the
 * same request is carried to the desktop's engine (`platform/web/engine.ts`).
 */
export async function fetchEngine(
  path: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<Response> {
  const { timeoutMs = ENGINE_TIMEOUT_MS, signal, ...rest } = init ?? {};
  const headers = new Headers(rest.headers);
  if (!headers.has(ENGINE_TIMEOUT_HEADER)) {
    headers.set(ENGINE_TIMEOUT_HEADER, String(timeoutMs));
  }
  const timer = new AbortController();
  const timeout = setTimeout(
    () => timer.abort(new Error(`the memory engine didn't answer within ${Math.round(timeoutMs / 1000)} s`)),
    timeoutMs,
  );
  const combined = signal ? eitherSignal([signal, timer.signal]) : timer.signal;
  try {
    return await fetch(`${MEMORY_ENGINE_ORIGIN}${path}`, { ...rest, headers, signal: combined });
  } catch (reason) {
    if (timer.signal.aborted && !signal?.aborted) throw timer.signal.reason;
    throw reason;
  } finally {
    clearTimeout(timeout);
  }
}

export type EngineError = Error & {
  status?: number;
  guide?: string;
};

/**
 * A JSON call to the local engine; `json` makes it a POST unless `method` says
 * otherwise. A refusal keeps the engine's own reason (and any actionable
 * `guide` / `next_step`) after its status, so callers and AI agents always see
 * how to recover and not only "answered 400".
 */
export async function engineJson(
  path: string,
  init?: RequestInit & { json?: unknown; timeoutMs?: number },
): Promise<unknown> {
  const { json, ...rest } = init ?? {};
  const method = rest.method ?? (json === undefined ? "GET" : "POST");
  let response: Response;
  try {
    response = await fetchEngine(path, {
      ...rest,
      ...(json === undefined
        ? {}
        : {
            method,
            // The caller's own headers kept (the owner app's key on a card's answer, `ownerConsole.ts` decideCard).
            headers: (() => {
              const merged = new Headers(rest.headers);
              merged.set("content-type", "application/json");
              return merged;
            })(),
            body: JSON.stringify(json),
          }),
    });
  } catch (error) {
    // A call the caller cancelled is not a failure; one that never reached the
    // engine is, and is the one a "Failed to fetch" card leaves nothing behind for.
    if (!init?.signal?.aborted) {
      appLog("engine.unreachable", `${method} ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    throw error;
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let said = "";
    let guide = "";
    try {
      const parsed = record(JSON.parse(text));
      said = typeof parsed.error === "string" ? parsed.error.trim() : "";
      const rawGuide =
        typeof parsed.guide === "string"
          ? parsed.guide
          : typeof parsed.next_step === "string"
            ? parsed.next_step
            : "";
      guide = rawGuide.trim();
    } catch {
      said = text.length <= 300 ? text.trim() : "";
    }
    const detail =
      guide && !said.toLowerCase().includes(guide.toLowerCase())
        ? said
          ? `${said} — Next step: ${guide}`
          : `Next step: ${guide}`
        : said;
    appLog("engine.refused", `${method} ${path}: ${response.status}${detail ? ` ${detail}` : ""}`);
    const err = new Error(
      `memory engine answered ${response.status}${detail ? `: ${detail}` : ""}`,
    ) as EngineError;
    err.status = response.status;
    if (guide) err.guide = guide;
    throw err;
  }
  return response.json();
}

export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

export const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/** `POST /v1/memory/graph/export`: the whole graph, capped at `maxNodes`. */
export async function fetchMemoryGraph(
  maxNodes: number,
  signal?: AbortSignal,
): Promise<MemoryGraph> {
  const body = record(
    await engineJson(ENGINE_API.graph.export, {
      json: { max_nodes: maxNodes },
      signal,
    }),
  );
  return {
    nodes: list(body.nodes) as MemoryGraphNode[],
    edges: list(body.edges) as MemoryGraphEdge[],
  };
}

/** This machine's member id, which marks "You" in a team conversation. */
export async function fetchMemberId(): Promise<string> {
  const body = record(await engineJson(ENGINE_API.p2p.bindings));
  return typeof body.member_id === "string" ? body.member_id : "";
}

/** Member id → email, across every team this machine belongs to. */
export async function fetchTeamMemberEmails(): Promise<Record<string, string>> {
  const teams = list(record(await engineJson(ENGINE_API.teams.list)).teams);
  const emails: Record<string, string> = {};
  for (const team of teams) {
    const id = record(team).id;
    if (typeof id !== "string") continue;
    try {
      const members = list(
        record(
          await engineJson(ENGINE_API.teams.members(id)),
        ).members,
      );
      for (const member of members) {
        const { user_id, email } = record(member);
        if (typeof user_id === "string" && typeof email === "string" && email) {
          emails[user_id] = email;
        }
      }
    } catch {
      // Not a member any more, or offline: that team simply names nobody.
    }
  }
  return emails;
}

/** The user's project names, offered as targets for moving a conversation. */
export async function fetchProjectNames(): Promise<string[]> {
  const settings = record(
    record(await engineJson(ENGINE_API.settings.projects)).settings,
  );
  return list(settings.projects)
    .map((project) => record(project).name)
    .filter((name): name is string => typeof name === "string" && name !== "");
}

const conversationId = (nodeId: string) => nodeId.replace(/^conv-/, "");

/** Every stored turn of a conversation node, following the engine's pages. */
export async function fetchConversationMessages(
  nodeId: string,
  signal?: AbortSignal,
): Promise<ConversationMessage[]> {
  const messages: ConversationMessage[] = [];
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const body: unknown = await engineJson(
      ENGINE_API.conversations.messagesPage(conversationId(nodeId), offset),
      { signal },
    );
    if (Array.isArray(body)) return body as ConversationMessage[];
    const page = record(body);
    messages.push(...(list(page.messages) as ConversationMessage[]));
    const next = page.next_offset;
    offset = typeof next === "number" && next > offset ? next : undefined;
  }
  return messages;
}

/**
 * Re-file a conversation into a project through the engine's refile route
 * (`ENGINE_API.memory.refile`, engine `api/refile_api.rs`): the conversation is
 * a captured session there, named by its id. The engine answers 200 for a
 * session it could not find or could not move, naming it in `not_found` or
 * `failed`, so that is thrown here: the caller (`GraphPage.tsx` moveTo) must
 * not report a move that did not happen.
 */
export async function moveConversation(
  nodeId: string,
  project: string,
): Promise<void> {
  const session = conversationId(nodeId);
  const body = record(
    await engineJson(ENGINE_API.memory.refile, {
      json: { sessions: [session], to_project: project },
    }),
  );
  const failed = list(body.failed).map(record).find((entry) => entry.session === session);
  if (failed) {
    throw new Error(typeof failed.error === "string" && failed.error ? failed.error : "the engine could not move it");
  }
  if (list(body.not_found).includes(session)) {
    throw new Error("memory has no conversation with this id in another project");
  }
}

export interface GraphAuditFinding {
  id: string;
  file: string;
  symbol: string;
  category: string;
  severity: number;
  status: string;
  summary: string;
}

const OPEN_FINDING_STATUSES = new Set(["open", "reaffirmed", "approved"]);

/**
 * Fetch open code-auditor findings for a project space (`ENGINE_API.audit.findings`),
 * gracefully returning `[]` when the space is not an audited project folder.
 */
export async function fetchAuditFindingsForSpace(
  spaceOrCwd: string,
  signal?: AbortSignal,
): Promise<GraphAuditFinding[]> {
  if (!spaceOrCwd) return [];
  try {
    const body = record(
      await engineJson(ENGINE_API.audit.findings(spaceOrCwd), { signal, timeoutMs: 6_000 }),
    );
    const raw = list(body.findings);
    const out: GraphAuditFinding[] = [];
    for (const item of raw) {
      const f = record(item);
      const status = typeof f.status === "string" ? f.status.toLowerCase() : "";
      if (!OPEN_FINDING_STATUSES.has(status)) continue;
      const rounds = list(f.rounds).map(record);
      const firstText = typeof rounds[0]?.text === "string" ? rounds[0].text : "";
      out.push({
        id: typeof f.id === "string" ? f.id : "",
        file: typeof f.file === "string" ? f.file : "",
        symbol: typeof f.symbol === "string" ? f.symbol : "",
        category: typeof f.category === "string" ? f.category : "bug",
        severity: typeof f.severity === "number" ? f.severity : 3,
        status,
        summary: firstText.slice(0, 260),
      });
    }
    return out;
  } catch {
    return [];
  }
}
