// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import { INAGENT_ORIGIN } from "../../chat/model/inagentClient";
import { fetchEngine, list, record } from "../../memory/model/memoryEngine";

/*
 * Typed HTTP client for Inmem's Personal Assistant User DNA (`dna.redb`),
 * behavioral AI DNA (`ai_dna.redb`), Data Protection Protocol grants/audit log,
 * and passive observer pass (`/v1/memory/dna/*`).
 *
 * Every function returns a typed `DnaResult<T>` so offline engines, 404s (e.g.
 * an older engine binary), and guided policy errors never crash the Settings › DNA UI.
 */

export type DnaTableName =
  | "dna_identity"
  | "dna_platform_voice"
  | "dna_relationships"
  | "dna_interests_holdings"
  | "dna_learning_map"
  | "dna_events_episodic"
  | "dna_access_grants";

export const DNA_TABLES: readonly DnaTableName[] = [
  "dna_identity",
  "dna_platform_voice",
  "dna_relationships",
  "dna_interests_holdings",
  "dna_learning_map",
  "dna_events_episodic",
  "dna_access_grants",
];

export interface DnaSourceRef {
  kind: string;
  ref: string;
  at: string;
}

export interface DnaIdentityEntry {
  field_id: string;
  group: string;
  value: string;
  confidence: number;
  locked_by_owner: boolean;
  sources: DnaSourceRef[];
  superseded_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DnaSampleUtterance {
  text: string;
  at: string;
  engagement?: string | null;
}

export interface DnaPlatformVoice {
  platform: string;
  handle?: string | null;
  avg_chars: number;
  languages: string[];
  formality: number;
  directness: number;
  emoji_rate: number;
  punctuation_style: string;
  typical_openers: string[];
  typical_topics: string[];
  taboo_patterns: string[];
  posting_windows_local: string[];
  sample_utterances: DnaSampleUtterance[];
  observed_count: number;
  locked_by_owner: boolean;
  updated_at: string;
}

export interface DnaRelationship {
  contact_id: string;
  display_name: string;
  relation: string;
  tier: string;
  channels: Record<string, string>;
  language: string;
  tone_notes: string;
  recent_context: string[];
  may_book: boolean;
  reply_policy: string;
  owner_only: boolean;
  last_interaction_at?: string | null;
  locked_by_owner: boolean;
  updated_at: string;
}

export interface WatchRules {
  pct_move_1h?: number | null;
  pct_move_24h?: number | null;
  price_below_usd?: number | null;
  price_above_usd?: number | null;
  breaking_news_alerts: boolean;
}

export interface DnaInterestHolding {
  id: string;
  kind: string;
  symbol: string;
  name: string;
  status: string;
  quantity?: number | null;
  avg_entry_usd?: number | null;
  watch_rules: WatchRules;
  notify_channels: string[];
  cooldown_minutes: number;
  last_alert_at?: string | null;
  source: string;
  locked_by_owner: boolean;
  updated_at: string;
}

export interface DnaLearningTopic {
  topic_id: string;
  domain: string;
  level: string;
  goal: string;
  teaching_style: string;
  completed_milestones: string[];
  struggle_points: string[];
  next_review_at?: string | null;
  locked_by_owner: boolean;
  updated_at: string;
}

export interface DnaEpisodicEvent {
  event_id: string;
  ts: string;
  platform: string;
  action_kind: string;
  contact_id?: string | null;
  distilled_signal: string;
  style_features: Record<string, unknown>;
  raw_hash: string;
}

export interface DnaAccessGrant {
  grantee: string;
  allowed_tables: string[];
  denied_fields: string[];
  max_rows_per_query: number;
  require_owner_approval_to_expand: boolean;
  granted_by: string;
  granted_at: string;
}

export interface DnaAuditEntry {
  id: string;
  ts: string;
  grantee: string;
  session_id: string;
  query: string;
  tables_touched: string[];
  row_ids_returned: string[];
  denied_reason?: string | null;
}

export interface DnaSnapshot {
  dna_identity: DnaIdentityEntry[];
  dna_identity_archived: DnaIdentityEntry[];
  dna_platform_voice: DnaPlatformVoice[];
  dna_relationships: DnaRelationship[];
  dna_interests_holdings: DnaInterestHolding[];
  dna_learning_map: DnaLearningTopic[];
  dna_events_episodic: DnaEpisodicEvent[];
  dna_access_grants: DnaAccessGrant[];
  counts: Record<string, number>;
  completion_pct: number;
}

export interface DnaSnapshotResponse {
  scope_id: string;
  snapshot: DnaSnapshot;
}

export interface AiDnaExemplar {
  id: string;
  category: string;
  situation: string;
  mood_cue: string;
  relationship_tier: string;
  channel: string;
  persona_role: string;
  do_rules: string[];
  avoid_rules: string[];
  example_responses: string[];
  source: string;
  version: number;
  updated_at: string;
}

export interface AiDnaResponse {
  count: number;
  pack_version: string;
  exemplars: AiDnaExemplar[];
}

export interface RefineAiDnaRequest {
  id?: string;
  category?: string;
  situation?: string;
  mood_cue?: string;
  relationship_tier?: string;
  channel?: string;
  persona_role?: string;
  add_do_rules?: string[];
  add_avoid_rules?: string[];
  add_example_responses?: string[];
  do_rules?: string[];
  avoid_rules?: string[];
  example_responses?: string[];
}

export interface ObserveRunReport {
  scope_id?: string;
  scanned?: number;
  accepted_owner_turns?: number;
  skipped_non_owner?: number;
  identity_updates?: number;
  holding_updates?: number;
  holdings_updates?: number;
  voice_updates?: number;
  relationship_updates?: number;
  learning_updates?: number;
  episodic_recorded?: number;
  locked_skipped?: number;
  secrets_scrubbed?: number;
  watermark_ms?: number;
  ran_at?: string;
  note?: string;
  [key: string]: unknown;
}

export interface DnaApiError {
  status: number;
  code?: string;
  error: string;
  guide?: string;
  next_step?: string;
  message: string;
}

export type DnaResult<T> = { ok: true; data: T } | { ok: false; error: DnaApiError };

export const EMPTY_DNA_SNAPSHOT: DnaSnapshot = {
  dna_identity: [],
  dna_identity_archived: [],
  dna_platform_voice: [],
  dna_relationships: [],
  dna_interests_holdings: [],
  dna_learning_map: [],
  dna_events_episodic: [],
  dna_access_grants: [],
  counts: {},
  completion_pct: 0,
};

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function formatErrorMessage(error: string, guide?: string, nextStep?: string): string {
  const parts = [error];
  if (guide && !error.toLowerCase().includes(guide.toLowerCase())) parts.push(guide);
  if (nextStep && !parts.some((p) => p.toLowerCase().includes(nextStep.toLowerCase()))) {
    parts.push(`Next step: ${nextStep}`);
  }
  return parts.join(" — ");
}

function parseErrorBody(status: number, text: string, fallbackGuide: string, fallbackNextStep: string): DnaApiError {
  let code: string | undefined;
  let error = "";
  let guide = "";
  let nextStep = "";
  if (text.trim()) {
    try {
      const parsed = record(JSON.parse(text));
      if (typeof parsed.code === "string" && parsed.code.trim()) code = parsed.code.trim();
      error = str(parsed.error).trim();
      guide = str(parsed.guide).trim();
      nextStep = str(parsed.next_step).trim();
    } catch {
      error = text.trim().slice(0, 240);
    }
  }
  if (!error) {
    error = status === 404 ? "DNA endpoint not available on this memory engine" : `Memory engine answered ${status}`;
  }
  if (!guide) guide = fallbackGuide;
  if (!nextStep) nextStep = fallbackNextStep;
  return {
    status,
    ...(code ? { code } : {}),
    error,
    guide,
    next_step: nextStep,
    message: formatErrorMessage(error, guide, nextStep),
  };
}

export async function dnaRequest<T>(
  path: string,
  options: {
    method?: string;
    json?: unknown;
    signal?: AbortSignal;
    fallbackGuide?: string;
    fallbackNextStep?: string;
    parse: (body: unknown) => T | null;
  },
): Promise<DnaResult<T>> {
  const method = options.method ?? (options.json === undefined ? "GET" : "POST");
  const fallbackGuide =
    options.fallbackGuide ?? "The local memory engine could not complete this DNA request.";
  const fallbackNextStep =
    options.fallbackNextStep ?? "Ensure Inmem is running and up to date, then retry.";

  let response: Response;
  try {
    response = await fetchEngine(path, {
      method,
      signal: options.signal,
      ...(options.json === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(options.json),
          }),
    });
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const error = raw || "Could not reach the local memory engine";
    return {
      ok: false,
      error: {
        status: 0,
        code: "engine_offline",
        error,
        guide: fallbackGuide,
        next_step: fallbackNextStep,
        message: formatErrorMessage(error, fallbackGuide, fallbackNextStep),
      },
    };
  }

  const text = await response.text().catch(() => "");
  if (!response.ok) {
    return {
      ok: false,
      error: parseErrorBody(response.status, text, fallbackGuide, fallbackNextStep),
    };
  }

  if (!text.trim()) {
    return {
      ok: false,
      error: {
        status: response.status,
        code: "empty_response",
        error: "Memory engine returned an empty response",
        guide: fallbackGuide,
        next_step: fallbackNextStep,
        message: formatErrorMessage("Memory engine returned an empty response", fallbackGuide, fallbackNextStep),
      },
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    return {
      ok: false,
      error: {
        status: response.status,
        code: "invalid_json",
        error: "Memory engine returned unreadable JSON",
        guide: fallbackGuide,
        next_step: fallbackNextStep,
        message: formatErrorMessage("Memory engine returned unreadable JSON", fallbackGuide, fallbackNextStep),
      },
    };
  }

  const data = options.parse(parsedJson);
  if (data === null) {
    return {
      ok: false,
      error: {
        status: 404,
        code: "unexpected_payload",
        error: "DNA store response did not match the expected format",
        guide: fallbackGuide,
        next_step: fallbackNextStep,
        message: formatErrorMessage(
          "DNA store response did not match the expected format",
          fallbackGuide,
          fallbackNextStep,
        ),
      },
    };
  }
  return { ok: true, data };
}

function normalizeSnapshot(raw: unknown): DnaSnapshot | null {
  const obj = record(raw);
  const hasAnyTable =
    Array.isArray(obj.dna_identity) ||
    Array.isArray(obj.dna_platform_voice) ||
    Array.isArray(obj.dna_relationships) ||
    Array.isArray(obj.dna_interests_holdings) ||
    Array.isArray(obj.dna_learning_map) ||
    Array.isArray(obj.dna_events_episodic) ||
    Array.isArray(obj.dna_access_grants);
  if (!hasAnyTable && typeof obj.completion_pct !== "number") return null;
  const countsRaw = record(obj.counts);
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(countsRaw)) {
    if (typeof v === "number") counts[k] = v;
  }
  return {
    dna_identity: list(obj.dna_identity) as DnaIdentityEntry[],
    dna_identity_archived: list(obj.dna_identity_archived) as DnaIdentityEntry[],
    dna_platform_voice: list(obj.dna_platform_voice) as DnaPlatformVoice[],
    dna_relationships: list(obj.dna_relationships) as DnaRelationship[],
    dna_interests_holdings: list(obj.dna_interests_holdings) as DnaInterestHolding[],
    dna_learning_map: list(obj.dna_learning_map) as DnaLearningTopic[],
    dna_events_episodic: list(obj.dna_events_episodic) as DnaEpisodicEvent[],
    dna_access_grants: list(obj.dna_access_grants) as DnaAccessGrant[],
    counts,
    completion_pct: num(obj.completion_pct, 0),
  };
}

/** `GET /v1/memory/dna/snapshot` — full owner User DNA across all 7 tables. */
export function fetchDnaSnapshot(signal?: AbortSignal): Promise<DnaResult<DnaSnapshotResponse>> {
  return dnaRequest(ENGINE_API.dna.snapshot, {
    signal,
    fallbackGuide: "Your User DNA store could not be read from the memory engine.",
    fallbackNextStep: "Make sure Inmem is running with DNA endpoints enabled, then click Refresh.",
    parse: (body) => {
      const obj = record(body);
      const snapshot = normalizeSnapshot(obj.snapshot);
      if (!snapshot) return null;
      return {
        scope_id: str(obj.scope_id, "personal"),
        snapshot,
      };
    },
  });
}

/** `PUT /v1/memory/dna/entry/{table}/{id}` — upsert an entry (`owner_override=true` for owner edits). */
export function putDnaEntry<T = Record<string, unknown>>(
  table: DnaTableName,
  id: string,
  payload: Record<string, unknown>,
  ownerOverride = true,
): Promise<DnaResult<{ table: string; id: string; entry: T }>> {
  return dnaRequest(ENGINE_API.dna.entry(table, id, ownerOverride), {
    method: "PUT",
    json: { ...payload, owner_override: ownerOverride },
    fallbackGuide: `Could not save '${id}' in ${table}.`,
    fallbackNextStep: "Check that the value is valid and the memory engine is running, then retry.",
    parse: (body) => {
      const obj = record(body);
      if (!("entry" in obj)) return null;
      return {
        table: str(obj.table, table),
        id: str(obj.id, id),
        entry: obj.entry as T,
      };
    },
  });
}

/** `PATCH /v1/memory/dna/entry/{table}/{id}` — patch fields or toggle `locked_by_owner`. */
export function patchDnaEntry<T = Record<string, unknown>>(
  table: DnaTableName,
  id: string,
  patch: Record<string, unknown>,
): Promise<DnaResult<{ table: string; id: string; entry: T }>> {
  return dnaRequest(ENGINE_API.dna.entry(table, id), {
    method: "PATCH",
    json: patch,
    fallbackGuide: `Could not update '${id}' in ${table}.`,
    fallbackNextStep: "Save the entry first if it does not exist in DNA storage yet, then retry.",
    parse: (body) => {
      const obj = record(body);
      if (!("entry" in obj)) return null;
      return {
        table: str(obj.table, table),
        id: str(obj.id, id),
        entry: obj.entry as T,
      };
    },
  });
}

/** `DELETE /v1/memory/dna/entry/{table}/{id}` — right-to-forget delete. */
export function deleteDnaEntry(
  table: DnaTableName,
  id: string,
): Promise<DnaResult<{ table: string; id: string; deleted: number }>> {
  return dnaRequest(ENGINE_API.dna.entry(table, id), {
    method: "DELETE",
    fallbackGuide: `Could not delete '${id}' from ${table}.`,
    fallbackNextStep: "Refresh the DNA view to confirm whether the entry was already removed.",
    parse: (body) => {
      const obj = record(body);
      return {
        table: str(obj.table, table),
        id: str(obj.id, id),
        deleted: num(obj.deleted, 0),
      };
    },
  });
}

/** `GET /v1/memory/dna/grants` — list Data Protection Protocol grants. */
export function fetchDnaGrants(
  signal?: AbortSignal,
): Promise<DnaResult<{ count: number; grants: DnaAccessGrant[] }>> {
  return dnaRequest(ENGINE_API.dna.grants, {
    signal,
    fallbackGuide: "Could not read DNA privacy grants from the memory engine.",
    fallbackNextStep: "Ensure Inmem is running and refresh Privacy & Audit.",
    parse: (body) => {
      const obj = record(body);
      if (!Array.isArray(obj.grants)) return null;
      const grants = obj.grants as DnaAccessGrant[];
      return { count: num(obj.count, grants.length), grants };
    },
  });
}

/** `PUT /v1/memory/dna/grants` — upsert a Data Protection Protocol grant. */
export function putDnaGrant(
  grant: Omit<DnaAccessGrant, "granted_by" | "granted_at"> &
    Partial<Pick<DnaAccessGrant, "granted_by" | "granted_at">>,
): Promise<DnaResult<{ grant: DnaAccessGrant }>> {
  return dnaRequest(ENGINE_API.dna.grants, {
    method: "PUT",
    json: grant,
    fallbackGuide: `Could not save privacy grant for '${grant.grantee}'.`,
    fallbackNextStep: "Check that grantee name and table names are valid, then retry.",
    parse: (body) => {
      const obj = record(body);
      if (!obj.grant || typeof obj.grant !== "object") return null;
      return { grant: obj.grant as DnaAccessGrant };
    },
  });
}

/** `GET /v1/memory/dna/audit?limit=...` — list DNA read audit log entries (newest first). */
export function fetchDnaAudit(
  limit = 50,
  signal?: AbortSignal,
): Promise<DnaResult<{ count: number; entries: DnaAuditEntry[] }>> {
  return dnaRequest(ENGINE_API.dna.audit(limit), {
    signal,
    fallbackGuide: "Could not read the DNA audit log from the memory engine.",
    fallbackNextStep: "Ensure Inmem is running and refresh Privacy & Audit.",
    parse: (body) => {
      const obj = record(body);
      if (!Array.isArray(obj.entries)) return null;
      const entries = obj.entries as DnaAuditEntry[];
      return { count: num(obj.count, entries.length), entries };
    },
  });
}

/** `GET /v1/memory/dna/ai` — list behavioral AI DNA exemplars (optional category filter). */
export function fetchAiDna(category?: string, signal?: AbortSignal): Promise<DnaResult<AiDnaResponse>> {
  return dnaRequest(ENGINE_API.dna.ai(category), {
    signal,
    fallbackGuide: "Could not load behavioral AI DNA exemplars from the memory engine.",
    fallbackNextStep: "Ensure Inmem is running with AI DNA initialized, then click Refresh.",
    parse: (body) => {
      const obj = record(body);
      if (!Array.isArray(obj.exemplars)) return null;
      const exemplars = obj.exemplars as AiDnaExemplar[];
      return {
        count: num(obj.count, exemplars.length),
        pack_version: str(obj.pack_version, "unknown"),
        exemplars,
      };
    },
  });
}

/** `POST /v1/memory/dna/ai/refine` — ACE incremental rule refinement. */
export function refineAiDna(
  input: RefineAiDnaRequest,
): Promise<DnaResult<{ exemplar: AiDnaExemplar }>> {
  return dnaRequest(ENGINE_API.dna.aiRefine, {
    method: "POST",
    json: input,
    fallbackGuide: "Could not save AI DNA rule refinement.",
    fallbackNextStep: "Provide an existing exemplar id or a category + situation with at least one rule, then retry.",
    parse: (body) => {
      const obj = record(body);
      if (!obj.exemplar || typeof obj.exemplar !== "object") return null;
      return { exemplar: obj.exemplar as AiDnaExemplar };
    },
  });
}

/**
 * Trigger a live connector sync in Inagent (Gmail IMAP + WhatsApp Web + X + GitHub -> DNA)
 * followed by `POST /v1/memory/dna/observe/run` on Inmem.
 */
export async function runDnaObserver(signal?: AbortSignal): Promise<DnaResult<ObserveRunReport>> {
  // Best-effort trigger of Inagent's connector sync (Gmail, WhatsApp, X, GitHub) so clicking
  // "Run observer" pulls fresh contacts and owner messages from every connected channel.
  try {
    await fetch(`${INAGENT_ORIGIN}/v1/personal/scheduler/trigger`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal,
    });
  } catch {
    // Fail-soft when Inagent is offline; still run Inmem's local observer below.
  }
  return dnaRequest(ENGINE_API.dna.observeRun, {
    method: "POST",
    json: {},
    signal,
    fallbackGuide: "The passive DNA observer endpoint is not available yet on this memory engine build.",
    fallbackNextStep: "Rebuild or update Inmem with the Phase 2 DNA observer route (/v1/memory/dna/observe/run), then try again.",
    parse: (body) => {
      const obj = record(body);
      if (Object.keys(obj).length === 0) return null;
      return obj as ObserveRunReport;
    },
  });
}

// ── Permanent AI Soul & Hybrid Conversational RAG Knowledge Base ────────────

export interface PermanentSoul {
  name: string;
  gender: string;
  archetype: string;
  core_identity: string;
  worldview: string;
  core_values: string[];
  boundaries: string[];
  voice_style: string;
  core_locked: boolean;
  learned_traits: string[];
  shared_interests: string[];
  communication_notes: string[];
  conversation_count: number;
  last_reflected_at?: string | null;
  version: number;
  updated_at: string;
}

export interface SoulMoodSnapshot {
  mood: string;
  intensity: number;
  strategy: string;
  trigger: string;
  timestamp: string;
}

export interface SoulEmotionalState {
  current_mood: string;
  intensity: number;
  active_strategy: string;
  trust_score: number;
  attachment_level: number;
  baseline_mood: string;
  mood_history: SoulMoodSnapshot[];
  last_updated: string;
}

export interface AiSoulResponse {
  soul: PermanentSoul;
  emotion: SoulEmotionalState;
  anchor_block: string;
}

export interface UpdateAiSoulRequest {
  name?: string;
  gender?: string;
  archetype?: string;
  core_identity?: string;
  worldview?: string;
  core_values?: string[];
  boundaries?: string[];
  voice_style?: string;
  core_locked?: boolean;
  reason?: string;
}

export interface AiKbStatus {
  pack_version: string;
  total_cards: number;
  embedded_cards: number;
  embed_coverage_pct: number;
  tantivy_ready: boolean;
  by_source: Record<string, number>;
  by_topic: Record<string, number>;
}

export interface AiKbCard {
  id: string;
  source: string;
  topic: string;
  emotion: string;
  strategy: string;
  situation: string;
  guidance: string;
  example_reply: string;
  tags: string[];
}

export interface AiKbMatch {
  score: number;
  bm25_score: number;
  semantic_score: number;
  card: AiKbCard;
}

export interface AiKbQueryResponse {
  classification: {
    topic: string;
    emotion: string;
    strategy: string;
    classifier: string;
  };
  count: number;
  matches: AiKbMatch[];
  prompt_block: string;
  soul_anchor_block: string;
  emotion?: SoulEmotionalState | null;
}

/** `GET /v1/memory/dna/ai/soul` — load Permanent AI Soul & living emotional posture. */
export function fetchAiSoul(signal?: AbortSignal): Promise<DnaResult<AiSoulResponse>> {
  return dnaRequest(ENGINE_API.dna.aiSoul, {
    signal,
    fallbackGuide: "Could not load Permanent AI Soul from the memory engine.",
    fallbackNextStep: "Ensure Inmem is updated with the Permanent AI Soul route.",
    parse: (body) => {
      const obj = record(body);
      if (!obj.soul || typeof obj.soul !== "object") return null;
      return {
        soul: obj.soul as PermanentSoul,
        emotion: (obj.emotion ?? {}) as SoulEmotionalState,
        anchor_block: str(obj.anchor_block),
      };
    },
  });
}

/** `PUT /v1/memory/dna/ai/soul` — owner-explicit update of the Permanent AI Soul. */
export function saveAiSoul(input: UpdateAiSoulRequest): Promise<DnaResult<AiSoulResponse>> {
  return dnaRequest(ENGINE_API.dna.aiSoul, {
    method: "PUT",
    json: input,
    fallbackGuide: "Could not save Permanent AI Soul update.",
    fallbackNextStep: "Ensure Inmem is running and try saving again.",
    parse: (body) => {
      const obj = record(body);
      if (!obj.soul || typeof obj.soul !== "object") return null;
      return {
        soul: obj.soul as PermanentSoul,
        emotion: (obj.emotion ?? {}) as SoulEmotionalState,
        anchor_block: str(obj.anchor_block),
      };
    },
  });
}

export interface ReflectAiSoulRequest {
  user_emotion?: string;
  topic?: string;
  add_learned_traits?: string[];
  add_shared_interests?: string[];
  add_communication_notes?: string[];
  positive_interaction?: boolean;
  trigger?: string;
}

/** `POST /v1/memory/dna/ai/soul/reflect` — record owner communication & behavior preferences into the evolving AI Soul. */
export function reflectAiSoul(input: ReflectAiSoulRequest): Promise<DnaResult<AiSoulResponse>> {
  return dnaRequest(ENGINE_API.dna.aiSoulReflect, {
    method: "POST",
    json: input,
    fallbackGuide: "Could not save AI behavior preferences to your local AI Soul.",
    fallbackNextStep: "Ensure Inmem is running and try again.",
    parse: (body) => {
      const obj = record(body);
      if (!obj.soul || typeof obj.soul !== "object") return null;
      return {
        soul: obj.soul as PermanentSoul,
        emotion: (obj.emotion ?? {}) as SoulEmotionalState,
        anchor_block: str(obj.anchor_block),
      };
    },
  });
}

/** `GET /v1/memory/dna/ai/kb/status` — inspect 5-dataset Conversational KB counts & Tantivy/vector status. */
export function fetchAiKbStatus(signal?: AbortSignal): Promise<DnaResult<AiKbStatus>> {
  return dnaRequest(ENGINE_API.dna.aiKbStatus, {
    signal,
    fallbackGuide: "Could not load Conversational KB status.",
    fallbackNextStep: "Ensure Inmem is running with the AI KB store enabled.",
    parse: (body) => {
      const obj = record(body);
      if (!obj.status || typeof obj.status !== "object") return null;
      return obj.status as AiKbStatus;
    },
  });
}

/** `POST /v1/memory/dna/ai/kb/query` — Hybrid RAG query (Haru + Tantivy BM25 + Embedder). */
export function queryAiKb(
  message: string,
  options: {
    topic?: string;
    top_k?: number;
    use_haru?: boolean;
    live_chat?: boolean;
    domain_only?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<DnaResult<AiKbQueryResponse>> {
  return dnaRequest(ENGINE_API.dna.aiKbQuery, {
    method: "POST",
    json: {
      message,
      ...(options.topic ? { topic: options.topic } : {}),
      top_k: options.top_k ?? 3,
      use_haru: options.use_haru ?? true,
      ...(options.live_chat ? { live_chat: true } : {}),
      ...(options.domain_only ? { domain_only: true } : {}),
    },
    signal: options.signal,
    fallbackGuide: "Could not query Conversational KB.",
    fallbackNextStep: "Ensure Inmem is running with the AI KB store enabled.",
    parse: (body) => {
      const obj = record(body);
      if (!Array.isArray(obj.matches)) return null;
      return {
        classification: (obj.classification ?? {
          topic: "life_coaching",
          emotion: "calm",
          strategy: "connect",
          classifier: "fast_rules",
        }) as AiKbQueryResponse["classification"],
        count: num(obj.count, obj.matches.length),
        matches: obj.matches as AiKbMatch[],
        prompt_block: str(obj.prompt_block),
        soul_anchor_block: str(obj.soul_anchor_block),
        emotion: (obj.emotion as SoulEmotionalState | undefined) ?? null,
      };
    },
  });
}

/** `GET /v1/memory/dna/ai/kb/joke` — fetch a clean JokeGPT card for greetings or humor turns. */
export function fetchAiKbJoke(seed?: string, signal?: AbortSignal): Promise<DnaResult<AiKbCard | null>> {
  return dnaRequest(ENGINE_API.dna.aiKbJoke(seed), {
    signal,
    fallbackGuide: "Could not fetch a joke from the local AI KB.",
    fallbackNextStep: "Ensure Inmem is running.",
    parse: (body) => {
      const obj = record(body);
      return (obj.joke as AiKbCard | null) ?? null;
    },
  });
}
