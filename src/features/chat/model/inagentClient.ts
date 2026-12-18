// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/*
 * Typed client for the local Inagent Personal Assistant HTTP service
 * (`http://127.0.0.1:9186`). Calls the desktop Tauri bridge `inagent_http`
 * first and falls back to browser `fetch` in web/test environments.
 *
 * Every function degrades gracefully when Inagent is offline or returns an
 * error — no unhandled rejections escape into the Chat UI.
 */

export const INAGENT_ORIGIN = "http://127.0.0.1:9186";
const DEFAULT_TIMEOUT_MS = 5_000;

export type PersonalAssistantMode = "plain" | "assistant" | "guide" | "friend";

export interface InagentHttpResponse {
  status: number;
  ok: boolean;
  body: string;
}

export type InagentResult<T> =
  | { ok: true; status: number; data: T; source: "inagent" | "local_fallback" }
  | { ok: false; status: number; error: string; offline: boolean };

export interface TurnClassification {
  mode: PersonalAssistantMode;
  focus: string;
  confidence: number;
  reason: string;
  connector?: string | null;
  needs_approval?: boolean;
  source: "inagent" | "local_fallback";
}

export type ActivityCardKind = "receipt" | "draft" | "watch" | "trend" | "calendar";

export type ActivityCardStatus =
  | "sent"
  | "scheduled_undo"
  | "undone"
  | "pending_approval"
  | "approved"
  | "rejected"
  | "open"
  | "dismissed"
  | (string & {});

export interface ActivityCard {
  id: string;
  kind: ActivityCardKind;
  connector: string;
  status: ActivityCardStatus;
  title: string;
  body: string;
  summary?: string | null;
  recipient?: string | null;
  contact_key?: string | null;
  timestamp?: string | null;
  created_at_unix?: number | null;
  /** Numeric approval queue id used by `POST /v1/personal/approvals/{id}/decide`. */
  card_id?: number | null;
  /** Canonical payload SHA-256 hash bound to the approval card. */
  payload_sha256?: string | null;
  /** Outbound action id used by `POST /v1/personal/actions/{id}/undo`. */
  action_id?: string | null;
  /** Unix epoch seconds until which Undo remains available. */
  undo_until_unix?: number | null;
  /** Optional deep link / source URL or calendar event reference. */
  url?: string | null;
  meta?: Record<string, unknown>;
}

export interface EarnedAutonomySuggestion {
  id: string;
  connector: string;
  contact_key: string;
  contact_name: string;
  clean_approvals: number;
  required_approvals: number;
  current_policy?: string;
  suggested_policy?: string;
  reason?: string;
}

export interface DailyFeedResponse {
  date: string;
  cards: ActivityCard[];
  earned_autonomy: EarnedAutonomySuggestion[];
}

export interface OutboundDispatchFeedback {
  connector: string;
  dispatched: boolean;
  external_id?: string | null;
  note?: string;
}

export interface ApprovalDecisionResponse {
  card_id: number;
  decision: "approve" | "reject";
  status: ActivityCardStatus;
  action_id?: string | null;
  undo_until_unix?: number | null;
  message?: string;
  dispatch_result?: OutboundDispatchFeedback | null;
}

export interface DraftSocialActionRequest {
  platform: "x" | "whatsapp" | "email" | "linkedin" | "reddit" | "github" | "telegram";
  owner_prompt: string;
  is_reply?: boolean;
  target?: string;
  subject?: string;
  contact_name?: string;
  draft_text?: string;
}

export interface LiveWeatherHourPoint {
  label: string;
  temp: number;
  rain: number;
}

export interface LiveSystemWeather {
  location?: string;
  local_time?: string;
  temp_c: string;
  feels_like_c: string;
  condition: string;
  humidity_pct: string;
  wind_kmph: string;
  hi_c?: string;
  lo_c?: string;
  uv_index?: number;
  hourly?: LiveWeatherHourPoint[];
}

export interface LiveSystemContext {
  unix_now: number;
  utc_date: string;
  day_of_week: string;
  weather: LiveSystemWeather | null;
  research_sources: string[];
  calendar_supported: boolean;
}

export interface SystemCalendarEvent {
  id: string;
  title: string;
  startIso: string;
  endIso: string;
  calendarName: string;
  location?: string | null;
  source?: string;
}

export interface UndoActionResponse {
  action_id: string;
  undone: boolean;
  status: ActivityCardStatus;
  message?: string;
}

export interface WatchCollectRunResponse {
  ok: boolean;
  collected: number;
  cards_created: number;
  dna_signals?: number;
  ran_at: string;
  summary?: string;
}

export interface ConnectorContactRule {
  contact_key: string;
  contact_name?: string;
  policy: string;
  clean_approvals: number;
  required_approvals?: number;
  eligible_for_auto?: boolean;
}

export interface ConnectorPermission {
  connector: string;
  enabled: boolean;
  default_policy: string;
  undo_window_seconds?: number;
  contacts: ConnectorContactRule[];
}

export interface ConnectorPermissionsResponse {
  connectors: ConnectorPermission[];
  earned_autonomy: EarnedAutonomySuggestion[];
}

export interface PromoteAutonomyResponse {
  connector: string;
  contact_key: string;
  accepted: boolean;
  new_policy: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeUnixSeconds(value: unknown): number | null {
  const n = asNumber(value);
  if (n === null || n <= 0) return null;
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

function isValidMode(value: unknown): value is PersonalAssistantMode {
  return value === "plain" || value === "assistant" || value === "guide" || value === "friend";
}

function normalizeCardKind(raw: unknown): ActivityCardKind {
  const s = asString(raw).trim().toLowerCase();
  if (s === "receipt" || s === "sent" || s === "action") return "receipt";
  if (s === "draft" || s === "approval" || s === "pending_approval") return "draft";
  if (s === "watch" || s === "contact_post" || s === "post") return "watch";
  if (s === "trend" || s === "radar") return "trend";
  if (s === "calendar" || s === "event" || s === "meeting") return "calendar";
  return "watch";
}

function normalizeActivityCard(raw: unknown, idx: number): ActivityCard | null {
  const obj = asRecord(raw);
  if (Object.keys(obj).length === 0) return null;

  const kind = normalizeCardKind(obj.kind ?? obj.type);
  const cardId = asNumber(obj.card_id ?? obj.approval_id ?? (kind === "draft" ? obj.id : null));
  const actionId = asString(obj.action_id ?? (kind === "receipt" ? obj.id : "")).trim() || null;
  const rawId = obj.id ?? obj.action_id ?? obj.card_id ?? `${kind}-${idx}`;
  const id = String(rawId);
  const connector = asString(obj.connector ?? obj.platform ?? obj.channel, "email").trim() || "email";
  const status =
    asString(obj.status).trim() ||
    (kind === "draft" ? "pending_approval" : kind === "receipt" ? "sent" : "open");
  const title = asString(obj.title ?? obj.headline ?? obj.summary_title).trim() || `${connector} ${kind}`;
  const summary = asString(obj.summary).trim() || null;
  const body = asString(obj.body ?? obj.message ?? obj.draft_body ?? obj.text ?? obj.summary).trim();

  return {
    id,
    kind,
    connector,
    status,
    title,
    body,
    summary,
    recipient: asString(obj.recipient ?? obj.contact_name ?? obj.to).trim() || null,
    contact_key: asString(obj.contact_key ?? obj.contact_id).trim() || null,
    timestamp: asString(obj.timestamp ?? obj.created_at ?? obj.ts).trim() || null,
    created_at_unix: normalizeUnixSeconds(obj.created_at_unix ?? obj.ts_unix),
    card_id: cardId,
    payload_sha256: asString(obj.payload_sha256 ?? obj.payload_hash).trim() || null,
    action_id: actionId,
    undo_until_unix: normalizeUnixSeconds(obj.undo_until_unix ?? obj.undo_deadline_unix),
    url: asString(obj.url ?? obj.link).trim() || null,
    meta: asRecord(obj.meta),
  };
}

function normalizeEarnedAutonomy(raw: unknown, idx: number): EarnedAutonomySuggestion | null {
  const obj = asRecord(raw);
  const connector = asString(obj.connector ?? obj.platform).trim();
  const contactKey = asString(obj.contact_key ?? obj.contact_id).trim();
  if (!connector || !contactKey) return null;
  const cleanApprovals = asNumber(obj.clean_approvals ?? obj.approvals ?? obj.streak) ?? 5;
  const requiredApprovals = asNumber(obj.required_approvals ?? obj.threshold) ?? 5;
  return {
    id: asString(obj.id).trim() || `${connector}:${contactKey}:${idx}`,
    connector,
    contact_key: contactKey,
    contact_name: asString(obj.contact_name ?? obj.display_name, contactKey).trim() || contactKey,
    clean_approvals: Math.max(0, Math.round(cleanApprovals)),
    required_approvals: Math.max(1, Math.round(requiredApprovals)),
    current_policy: asString(obj.current_policy).trim() || undefined,
    suggested_policy: asString(obj.suggested_policy).trim() || undefined,
    reason: asString(obj.reason).trim() || undefined,
  };
}

function isInagentHttpResponse(value: unknown): value is InagentHttpResponse {
  if (!value || typeof value !== "object") return false;
  const obj = value as Partial<InagentHttpResponse>;
  return typeof obj.status === "number" && typeof obj.body === "string";
}

function combineSignals(callerSignal?: AbortSignal, timeoutMs = DEFAULT_TIMEOUT_MS): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Inagent request timed out")), timeoutMs);
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

/**
 * Low-level HTTP transport for Inagent (`127.0.0.1:9186`).
 * Tries Tauri `invoke("inagent_http", ...)` first, then falls back to `fetch`.
 */
export async function inagentHttp(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  payload?: unknown,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<InagentResult<unknown>> {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const bodyText =
    payload !== undefined && method !== "GET"
      ? typeof payload === "string"
        ? payload
        : JSON.stringify(payload)
      : null;

  // 1. Try desktop Tauri command `inagent_http` first.
  if (!signal?.aborted) {
    try {
      const invoked = await invoke<InagentHttpResponse>("inagent_http", {
        method,
        path: normalizedPath,
        body: bodyText,
      });
      if (isInagentHttpResponse(invoked)) {
        return parseTransportResponse(invoked.status, invoked.ok ?? (invoked.status >= 200 && invoked.status < 300), invoked.body);
      }
    } catch {
      // Fall through to browser fetch (e.g. non-Tauri runtime or unit tests).
    }
  }

  // 2. Browser / test fallback via direct localhost fetch.
  if (typeof fetch !== "function") {
    return { ok: false, status: 0, error: "Inagent service unreachable", offline: true };
  }

  const { signal: combinedSignal, cleanup } = combineSignals(signal, timeoutMs);
  try {
    const response = await fetch(`${INAGENT_ORIGIN}${normalizedPath}`, {
      method,
      headers:
        bodyText !== null
          ? { "Content-Type": "application/json", Accept: "application/json" }
          : { Accept: "application/json" },
      body: bodyText ?? undefined,
      signal: combinedSignal,
    });
    const text = await response.text();
    return parseTransportResponse(response.status, response.ok, text);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 0,
      error: message || "Inagent service unreachable",
      offline: true,
    };
  } finally {
    cleanup();
  }
}

function parseTransportResponse(status: number, ok: boolean, rawBody: string): InagentResult<unknown> {
  let parsed: unknown = {};
  if (rawBody.trim().length > 0) {
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      parsed = { raw: rawBody };
    }
  }
  if (!ok) {
    const obj = asRecord(parsed);
    const baseErr =
      asString(obj.error).trim() ||
      asString(obj.message).trim() ||
      rawBody.trim() ||
      `Inagent returned HTTP ${status}`;
    const guide = asString(obj.guide).trim();
    const nextStep = asString(obj.next_step).trim();
    const hint = [guide, nextStep].filter(Boolean).join(" ");
    const errText = hint && !baseErr.includes(guide) ? `${baseErr} — ${hint}` : baseErr;
    return { ok: false, status, error: errText, offline: status === 0 };
  }
  return { ok: true, status, data: parsed, source: "inagent" };
}

/* ── Deterministic Local Turn Classifier (mirrors Inagent /v1/personal/classify) ── */

const CONNECTOR_PATTERNS: readonly { connector: string; pattern: RegExp }[] = [
  { connector: "whatsapp", pattern: /\b(whatsapp|wa\b)/i },
  { connector: "gmail", pattern: /\bgmail\b/i },
  { connector: "email", pattern: /\b(e-?mail|inbox|mail)\b/i },
  { connector: "telegram", pattern: /\btelegram\b/i },
  { connector: "linkedin", pattern: /\blinkedin\b/i },
  { connector: "github", pattern: /\b(github|pull request|\bpr\b)\b/i },
  { connector: "x", pattern: /\b(tweet|twitter|post on x|on x\b)\b/i },
  { connector: "calendar", pattern: /\b(calendar|meeting|schedule|book a slot|reschedule|appointment|invite)\b/i },
];

const OUTBOUND_OR_OPERATOR_RE =
  /\b(reply|respond|send|draft|message|dm|post|tweet|email|mail|whatsapp|telegram|linkedin|calendar|schedule|book|reschedule|meeting|remind|reminder|approve|reject|undo|sync|collect|watch|inbox|unread|follow[- ]?up|brief|digest|trend|todo|to-do|task|check my|summarize my)\b/i;

const GUIDE_LEARNING_RE =
  /\b(teach me|explain|how does|how do i|why does|walk me through|tutorial|lesson|quiz me|flashcard|spaced repetition|debug|debugging|stack ?trace|compiler|borrow checker|lifetime|async\/await|\bpin\b|unpin|algorithm|big[- ]?o|data structure|regex|refactor|optimize|typescript|javascript|rust|python|golang|sql|react|vitest|cargo|unit test|code review|architecture|design pattern|difference between|learn|study|practice|implement)\b/i;

const CODE_SNIPPET_RE = /```|\b(fn\s+\w+|function\s+\w+|const\s+\w+\s*=|SELECT\s+.+\s+FROM)\b/;

const FRIEND_COMPANION_RE =
  /^\s*(?:hi+|hello+|hey+|hola|yo|namaste|good\s+(?:morning|afternoon|evening|night)|how are you|how's it going|what's up|sup|kya haal(?: hai)?)(?:[\s.,!?]*)$/i;

const FRIEND_PERSONAL_RE =
  /\b(feeling|feel (?:tired|stressed|anxious|happy|sad|down|great|burnt out|exhausted|lonely|excited)|had a (?:rough|long|great|bad) day|just venting|want to chat|chat with me|movie|movies|watch tonight|weekend plans|recommend a movie|cheer me up|tired today|stressed out)\b/i;

function detectConnector(text: string, channel?: string): string | null {
  const normalizedChannel = channel?.trim().toLowerCase();
  if (normalizedChannel && normalizedChannel !== "watchman_chat" && normalizedChannel !== "chat") {
    return normalizedChannel;
  }
  for (const entry of CONNECTOR_PATTERNS) {
    if (entry.pattern.test(text)) return entry.connector;
  }
  return null;
}

/** Deterministic offline/instant turn classifier matching Inagent's personal router. */
export function classifyTurnLocally(text: string, channel?: string): TurnClassification {
  const trimmed = text.trim();
  const connector = detectConnector(trimmed, channel);

  if (!trimmed) {
    return {
      mode: "assistant",
      focus: "general",
      confidence: 0.6,
      reason: "Default autonomous personal assistant context",
      connector,
      needs_approval: false,
      source: "local_fallback",
    };
  }

  // 1. Outbound communication, scheduling, or operator tasks always route to Assistant (with guards).
  if (connector || OUTBOUND_OR_OPERATOR_RE.test(trimmed)) {
    const focus =
      connector === "calendar" || /\b(schedule|meeting|book|reschedule|calendar|remind)\b/i.test(trimmed)
        ? "planning"
        : connector
          ? "communication"
          : "operator";
    const needsApproval = /\b(send|reply|post|tweet|book|schedule|dm|email|message)\b/i.test(trimmed);
    return {
      mode: "assistant",
      focus,
      confidence: 0.9,
      reason: connector ? `Detected ${connector} workflow` : "Detected personal operator task",
      connector,
      needs_approval: needsApproval,
      source: "local_fallback",
    };
  }

  // 2. Learning, coding, debugging, and technical explanations route to Guide.
  if (GUIDE_LEARNING_RE.test(trimmed) || CODE_SNIPPET_RE.test(trimmed)) {
    return {
      mode: "guide",
      focus: "learning",
      confidence: 0.88,
      reason: "Detected learning, coding, or debugging prompt",
      connector: null,
      needs_approval: false,
      source: "local_fallback",
    };
  }

  // 3. Personal check-ins, feelings, and casual conversation route to Friend (zero outbound).
  if (FRIEND_COMPANION_RE.test(trimmed) || FRIEND_PERSONAL_RE.test(trimmed)) {
    return {
      mode: "friend",
      focus: "companion",
      confidence: 0.85,
      reason: "Detected casual or personal companion turn",
      connector: null,
      needs_approval: false,
      source: "local_fallback",
    };
  }

  // 4. Default to Assistant so full scoped DNA & guards stay active.
  return {
    mode: "assistant",
    focus: "general",
    confidence: 0.65,
    reason: "Default autonomous personal assistant context",
    connector: null,
    needs_approval: false,
    source: "local_fallback",
  };
}

/* ── Public API Methods ───────────────────────────────────────────────────── */

/**
 * `POST /v1/personal/classify` — classifies a user turn for automatic assistant routing.
 * Always resolves to a valid `TurnClassification` via deterministic local fallback when offline.
 */
export async function classifyTurn(
  text: string,
  channel?: string,
  signal?: AbortSignal,
): Promise<TurnClassification> {
  const local = classifyTurnLocally(text, channel);
  const res = await inagentHttp(
    "POST",
    "/v1/personal/classify",
    { text, ...(channel ? { channel } : {}) },
    signal,
  );
  if (!res.ok) return local;

  const obj = asRecord(res.data);
  const rawMode = obj.mode ?? obj.assistant_mode ?? obj.route;
  const mode: PersonalAssistantMode = isValidMode(rawMode) ? rawMode : local.mode;
  const focus = asString(obj.focus ?? obj.intent ?? obj.category, local.focus).trim() || local.focus;
  const confidence = asNumber(obj.confidence) ?? local.confidence;
  const reason = asString(obj.reason, local.reason).trim() || local.reason;
  const connector = asString(obj.connector ?? obj.channel).trim() || local.connector || null;
  const needsApproval =
    typeof obj.needs_approval === "boolean" ? obj.needs_approval : local.needs_approval;

  return {
    mode,
    focus,
    confidence: Math.max(0, Math.min(1, confidence)),
    reason,
    connector,
    needs_approval: needsApproval,
    source: "inagent",
  };
}

/** `GET /v1/personal/feed?date=YYYY-MM-DD` — fetch today's activity, receipt, approval, watch & trend cards. */
export async function fetchDailyFeed(
  date: string,
  signal?: AbortSignal,
): Promise<InagentResult<DailyFeedResponse>> {
  const encoded = encodeURIComponent(date);
  const res = await inagentHttp("GET", `/v1/personal/feed?date=${encoded}`, undefined, signal);
  if (!res.ok) return res;

  const obj = asRecord(res.data);
  const rawCards = Array.isArray(obj.cards)
    ? obj.cards
    : Array.isArray(obj.items)
      ? obj.items
      : Array.isArray(obj.activity_cards)
        ? obj.activity_cards
        : [];
  const rawAutonomy = Array.isArray(obj.earned_autonomy)
    ? obj.earned_autonomy
    : Array.isArray(obj.autonomy_suggestions)
      ? obj.autonomy_suggestions
      : [];

  const cards = rawCards
    .map((item, idx) => normalizeActivityCard(item, idx))
    .filter((card): card is ActivityCard => card !== null);
  const earned_autonomy = rawAutonomy
    .map((item, idx) => normalizeEarnedAutonomy(item, idx))
    .filter((item): item is EarnedAutonomySuggestion => item !== null);

  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      date: asString(obj.date, date) || date,
      cards,
      earned_autonomy,
    },
  };
}

/** `POST /v1/personal/approvals/{id}/decide` — approve (optionally with edited body) or reject a draft card. */
export async function decideApprovalCard(
  cardId: number,
  decision: "approve" | "reject",
  payloadSha256?: string,
  editedBody?: string,
  signal?: AbortSignal,
): Promise<InagentResult<ApprovalDecisionResponse>> {
  const payload: Record<string, unknown> = { decision };
  if (payloadSha256) payload.payload_sha256 = payloadSha256;
  if (editedBody !== undefined) payload.edited_body = editedBody;

  const res = await inagentHttp(
    "POST",
    `/v1/personal/approvals/${encodeURIComponent(String(cardId))}/decide`,
    payload,
    signal,
  );
  if (!res.ok) return res;

  const obj = asRecord(res.data);
  const status =
    asString(obj.status).trim() ||
    (decision === "approve" ? "scheduled_undo" : "rejected");
  const rawDispatch = obj.dispatch_result && typeof obj.dispatch_result === "object"
    ? asRecord(obj.dispatch_result)
    : null;
  const dispatch_result: OutboundDispatchFeedback | null = rawDispatch
    ? {
        connector: asString(rawDispatch.connector).trim(),
        dispatched: Boolean(rawDispatch.dispatched),
        external_id: asString(rawDispatch.external_id).trim() || null,
        note: asString(rawDispatch.note).trim() || undefined,
      }
    : null;

  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      card_id: asNumber(obj.card_id ?? obj.id) ?? cardId,
      decision,
      status,
      action_id: asString(obj.action_id).trim() || null,
      undo_until_unix: normalizeUnixSeconds(obj.undo_until_unix),
      message: asString(obj.message).trim() || undefined,
      dispatch_result,
    },
  };
}

export interface DraftSocialActionResponse {
  ok: boolean;
  outcome: string;
  draft_text?: string;
  card_id?: number | null;
  activity_id?: string | null;
}

/** `GET /v1/personal/context/live` — fetch live weather (owner location or optional city), date/day, and research capabilities. */
export async function fetchLiveSystemContext(
  signal?: AbortSignal,
  location?: string,
): Promise<InagentResult<LiveSystemContext>> {
  const cleanLoc = location?.trim();
  const path = cleanLoc
    ? `/v1/personal/context/live?location=${encodeURIComponent(cleanLoc)}`
    : "/v1/personal/context/live";
  const res = await inagentHttp("GET", path, undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  const w = obj.weather && typeof obj.weather === "object" ? asRecord(obj.weather) : null;
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      unix_now: asNumber(obj.unix_now) ?? Math.floor(Date.now() / 1000),
      utc_date: asString(obj.utc_date),
      day_of_week: asString(obj.day_of_week),
      weather: w
        ? {
            location: asString(w.location) || undefined,
            local_time: asString(w.local_time) || undefined,
            temp_c: asString(w.temp_c),
            feels_like_c: asString(w.feels_like_c),
            condition: asString(w.condition),
            humidity_pct: asString(w.humidity_pct),
            wind_kmph: asString(w.wind_kmph),
            hi_c: asString(w.hi_c) || undefined,
            lo_c: asString(w.lo_c) || undefined,
            uv_index: asNumber(w.uv_index) ?? undefined,
            hourly: Array.isArray(w.hourly)
              ? w.hourly
                  .map((pt): LiveWeatherHourPoint | null => {
                    const r = asRecord(pt);
                    const temp = asNumber(r.temp);
                    if (temp === null) return null;
                    return {
                      label: asString(r.label) || "--",
                      temp,
                      rain: asNumber(r.rain) ?? 0,
                    };
                  })
                  .filter((pt): pt is LiveWeatherHourPoint => pt !== null)
              : undefined,
          }
        : null,
      research_sources: Array.isArray(obj.research_sources)
        ? obj.research_sources.filter((s): s is string => typeof s === "string")
        : ["web", "x", "reddit"],
      calendar_supported: Boolean(obj.calendar_supported),
    },
  };
}

/** Read upcoming events from the native macOS Apple Calendar via Watchman's JXA bridge. */
export async function fetchSystemCalendarEvents(days = 7): Promise<SystemCalendarEvent[]> {
  try {
    const raw = await invoke<unknown>("calendar_list_events", { days });
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item): SystemCalendarEvent | null => {
        const rec = asRecord(item);
        const title = asString(rec.title).trim();
        if (!title) return null;
        return {
          id: asString(rec.id),
          title,
          startIso: asString(rec.startIso ?? rec.start_iso),
          endIso: asString(rec.endIso ?? rec.end_iso),
          calendarName: asString(rec.calendarName ?? rec.calendar_name, "Calendar"),
          location: asString(rec.location).trim() || null,
          source: asString(rec.source, "apple_calendar"),
        };
      })
      .filter((e): e is SystemCalendarEvent => e !== null);
  } catch {
    return [];
  }
}
export async function draftSocialAction(
  payload: DraftSocialActionRequest,
  signal?: AbortSignal,
): Promise<InagentResult<DraftSocialActionResponse>> {
  const res = await inagentHttp(
    "POST",
    "/v1/personal/draft/social",
    { commanded_by_owner: true, ...payload },
    signal,
  );
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      ok: Boolean(obj.ok ?? true),
      outcome: asString(obj.outcome, "ready_for_card"),
      draft_text: asString(obj.draft_text).trim() || undefined,
      card_id: asNumber(obj.card_id),
      activity_id: asString(obj.activity_id).trim() || null,
    },
  };
}

/** `POST /v1/personal/actions/{id}/undo` — cancel/undo a scheduled outbound action within its undo window. */
export async function undoActionCard(
  actionId: string,
  signal?: AbortSignal,
): Promise<InagentResult<UndoActionResponse>> {
  const res = await inagentHttp(
    "POST",
    `/v1/personal/actions/${encodeURIComponent(actionId)}/undo`,
    {},
    signal,
  );
  if (!res.ok) return res;

  const obj = asRecord(res.data);
  const status = asString(obj.status, "undone").trim() || "undone";
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      action_id: asString(obj.action_id, actionId) || actionId,
      undone: typeof obj.undone === "boolean" ? obj.undone : status === "undone",
      status,
      message: asString(obj.message).trim() || undefined,
    },
  };
}

/** `POST /v1/personal/collect/run` — trigger a live watch, connector, and DNA collection pass. */
export async function triggerWatchCollect(
  payload?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<InagentResult<WatchCollectRunResponse>> {
  const res = await inagentHttp("POST", "/v1/personal/collect/run", payload ?? {}, signal);
  if (!res.ok) return res;

  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      ok: typeof obj.ok === "boolean" ? obj.ok : true,
      collected: asNumber(obj.collected ?? obj.items_collected) ?? 0,
      cards_created: asNumber(obj.cards_created ?? obj.new_cards) ?? 0,
      dna_signals: asNumber(obj.dna_signals) ?? undefined,
      ran_at: asString(obj.ran_at, new Date().toISOString()),
      summary: asString(obj.summary).trim() || undefined,
    },
  };
}

/** `GET /v1/personal/connectors/permissions` — inspect per-connector policies and earned autonomy status. */
export async function fetchConnectorPermissions(
  signal?: AbortSignal,
): Promise<InagentResult<ConnectorPermissionsResponse>> {
  const res = await inagentHttp("GET", "/v1/personal/connectors/permissions", undefined, signal);
  if (!res.ok) return res;

  const obj = asRecord(res.data);
  const rawConnectors = Array.isArray(obj.connectors) ? obj.connectors : [];
  const connectors: ConnectorPermission[] = rawConnectors
    .map((item): ConnectorPermission | null => {
      const c = asRecord(item);
      const connector = asString(c.connector ?? c.platform).trim();
      if (!connector) return null;
      const rawContacts = Array.isArray(c.contacts) ? c.contacts : [];
      const contacts: ConnectorContactRule[] = rawContacts
        .map((r): ConnectorContactRule | null => {
          const rule = asRecord(r);
          const contactKey = asString(rule.contact_key ?? rule.contact_id).trim();
          if (!contactKey) return null;
          return {
            contact_key: contactKey,
            contact_name: asString(rule.contact_name ?? rule.display_name).trim() || undefined,
            policy: asString(rule.policy, "draft_always").trim() || "draft_always",
            clean_approvals: asNumber(rule.clean_approvals) ?? 0,
            required_approvals: asNumber(rule.required_approvals) ?? undefined,
            eligible_for_auto: typeof rule.eligible_for_auto === "boolean" ? rule.eligible_for_auto : undefined,
          };
        })
        .filter((r): r is ConnectorContactRule => r !== null);
      return {
        connector,
        enabled: typeof c.enabled === "boolean" ? c.enabled : true,
        default_policy: asString(c.default_policy, "draft_always").trim() || "draft_always",
        undo_window_seconds: asNumber(c.undo_window_seconds) ?? undefined,
        contacts,
      };
    })
    .filter((c): c is ConnectorPermission => c !== null);

  const rawAutonomy = Array.isArray(obj.earned_autonomy) ? obj.earned_autonomy : [];
  const earned_autonomy = rawAutonomy
    .map((item, idx) => normalizeEarnedAutonomy(item, idx))
    .filter((item): item is EarnedAutonomySuggestion => item !== null);

  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: { connectors, earned_autonomy },
  };
}

/** `POST /v1/personal/connectors/permissions/promote` — accept or decline an earned autonomy promotion. */
export async function promoteEarnedAutonomy(
  connector: string,
  contactKey: string,
  accept: boolean,
  signal?: AbortSignal,
): Promise<InagentResult<PromoteAutonomyResponse>> {
  const res = await inagentHttp(
    "POST",
    "/v1/personal/connectors/permissions/promote",
    { connector, contact_key: contactKey, accept },
    signal,
  );
  if (!res.ok) return res;

  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      connector: asString(obj.connector, connector) || connector,
      contact_key: asString(obj.contact_key, contactKey) || contactKey,
      accepted: typeof obj.accepted === "boolean" ? obj.accepted : accept,
      new_policy:
        asString(obj.new_policy ?? obj.policy).trim() ||
        (accept ? "auto_reply_with_undo" : "draft_always"),
    },
  };
}

export interface ResearchTemplateItem {
  id: string;
  kind: string;
  topic: string;
  query: string;
  source: string;
  last_checked_unix?: number | null;
  last_finding?: string | null;
  last_finding_url?: string | null;
}

export interface ResearchTemplateState {
  interval_hours: number;
  last_run_unix?: number | null;
  chat_signals: string[];
  items: ResearchTemplateItem[];
}

export interface ConnectedAppBadge {
  id: string;
  label: string;
  connected: boolean;
}

/** `GET /v1/personal/research/template` — inspect the auto-built Personal Research Template. */
export async function fetchResearchTemplate(
  signal?: AbortSignal,
): Promise<InagentResult<ResearchTemplateState>> {
  const res = await inagentHttp("GET", "/v1/personal/research/template", undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  const tpl = asRecord(obj.template);
  const items = Array.isArray(tpl.items)
    ? (tpl.items as ResearchTemplateItem[])
    : [];
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      interval_hours: asNumber(tpl.interval_hours) ?? 4,
      last_run_unix: normalizeUnixSeconds(tpl.last_run_unix),
      chat_signals: Array.isArray(tpl.chat_signals) ? (tpl.chat_signals as string[]) : [],
      items,
    },
  };
}

/** `POST /v1/personal/research/template/run` — run a live Research Radar sweep immediately. */
export async function runResearchTemplateNow(
  chatSignals: readonly string[] = [],
  signal?: AbortSignal,
): Promise<InagentResult<{ cards_created: number; template: ResearchTemplateState }>> {
  const res = await inagentHttp(
    "POST",
    "/v1/personal/research/template/run",
    { force: true, chat_signals: [...chatSignals] },
    signal,
  );
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  const tpl = asRecord(obj.template);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      cards_created: asNumber(obj.cards_created) ?? 0,
      template: {
        interval_hours: asNumber(tpl.interval_hours) ?? 4,
        last_run_unix: normalizeUnixSeconds(tpl.last_run_unix),
        chat_signals: Array.isArray(tpl.chat_signals) ? (tpl.chat_signals as string[]) : [],
        items: Array.isArray(tpl.items) ? (tpl.items as ResearchTemplateItem[]) : [],
      },
    },
  };
}

/** `POST /v1/personal/research/template/signals` — share chat community/URL mentions with Research Radar. */
export async function pushResearchChatSignals(
  signals: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  if (signals.length === 0) return;
  await inagentHttp("POST", "/v1/personal/research/template/signals", { signals: [...signals] }, signal);
}

/** `POST /v1/personal/briefing/daily` — generate one of the 4 fixed daily greetings (morning/afternoon/evening/night). */
export async function triggerDailyBriefing(
  kind: "morning" | "afternoon" | "evening" | "night",
  date: string,
  force = false,
  signal?: AbortSignal,
): Promise<InagentResult<{ created: boolean; kind: string }>> {
  const res = await inagentHttp(
    "POST",
    "/v1/personal/briefing/daily",
    { kind, date, force },
    signal,
    45_000,
  );
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      created: Boolean(obj.created),
      kind: asString(obj.kind, kind),
    },
  };
}

export interface ConnectedAccountStatus {
  connector: string;
  connected: boolean;
  account?: string | null;
  auth?: string;
  mode?: string;
}

export interface LiveGitHubRepoItem {
  full_name: string;
  private: boolean;
  open_issues_count: number;
  pushed_at?: string | null;
  html_url: string;
}

export interface LiveGitHubIssueItem {
  id: string;
  repo: string;
  number: number;
  is_pr: boolean;
  title: string;
  author: string;
  state: string;
  updated_at?: string | null;
  html_url: string;
}

export interface LiveGitHubNotificationItem {
  id: string;
  repo: string;
  kind: string;
  reason: string;
  title: string;
  unread: boolean;
  updated_at?: string | null;
  html_url: string;
}

export interface LiveXContextItem {
  id: string;
  kind: string;
  author_handle: string;
  author_name: string;
  text: string;
  url?: string | null;
  created_at?: string | null;
}

export interface XTrendItem {
  name: string;
  query: string;
  category?: string | null;
  tweet_volume?: number | null;
  is_new: boolean;
  is_niche_match: boolean;
  why_trending?: string | null;
  url: string;
}

export interface XTrendingHashtag {
  tag: string;
  mentions: number;
  engagement_score: number;
  is_new: boolean;
  niche_match: boolean;
  sample_topic: string;
}

export interface XTopicStats {
  post_count: number;
  duplicates_collapsed: number;
  velocity_per_hour?: number | null;
  total_likes: number;
  median_likes: number;
  total_replies: number;
  total_reposts: number;
  total_views?: number | null;
  verified_share_pct: number;
  sentiment_label: string;
  sentiment_score: number;
  top_voices: Array<{ handle: string; posts: number; score: number }>;
  top_domains: Array<{ domain: string; count: number }>;
}

export interface XOwnPostPerformance {
  id: string;
  text: string;
  url: string;
  created_at?: string | null;
  likes: number;
  replies: number;
  retweets: number;
  quotes: number;
  bookmarks: number;
  views?: number | null;
  engagement_score: number;
  delta_likes: number;
  delta_replies: number;
  delta_reposts: number;
  delta_views: number;
  status_note: string;
}

export interface XAccountHealth {
  posts_tracked: number;
  posts_last_7d: number;
  hours_since_last_post?: number | null;
  avg_engagement_score: number;
  unanswered_mentions: number;
  best_post_url?: string | null;
}

export interface XReplyOpportunity {
  tweet_id: string;
  author_handle: string;
  author_verified: boolean;
  text: string;
  url: string;
  engagement_score: number;
  relevance_score: number;
  hashtags: string[];
  why_reply: string;
}

export interface XDraftSuggestion {
  style: string;
  hook_topic: string;
  hashtags: string[];
  draft_text: string;
  char_count: number;
  policy_ok: boolean;
  reply_to_url?: string | null;
  why_it_works: string;
}

export interface XGrowthSnapshot {
  generated_at_unix: number;
  account?: string | null;
  auth_mode: string;
  niche_topics: string[];
  monitored_accounts: string[];
  trends: XTrendItem[];
  trending_hashtags: XTrendingHashtag[];
  niche_stats: XTopicStats;
  my_posts: XOwnPostPerformance[];
  account_health: XAccountHealth;
  post_changes: string[];
  reply_opportunities: XReplyOpportunity[];
  draft_suggestions: XDraftSuggestion[];
  growth_recommendations: string[];
  warnings: string[];
}

export interface XGrowthConfig {
  niche_topics: string[];
  monitored_accounts: string[];
  semantic_criteria: string[];
  location_woeid: number;
  interval_secs: number;
  reddit_username?: string | null;
  youtube_channel?: string | null;
  linkedin_handle?: string | null;
}

export interface CrossPlatformOwnPost {
  platform: string;
  id: string;
  community?: string | null;
  title: string;
  url: string;
  created_at_unix?: number | null;
  likes_or_score: number;
  comments_or_replies: number;
  reposts_or_shares: number;
  views?: number | null;
  delta_likes_or_score: number;
  delta_comments_or_replies: number;
  delta_views: number;
  status_note: string;
}

export interface DailyActivityCell {
  date: string;
  total_posts: number;
  total_engagement: number;
  by_platform: Record<string, number>;
  level: number;
}

export interface ScheduledSocialPost {
  id: string;
  platform: string;
  body: string;
  target: string;
  target_community?: string | null;
  reply_to_id?: string | null;
  scheduled_at_unix: number;
  created_at_unix: number;
  status: string;
  assisted_submit_required: boolean;
  approved: boolean;
  activity_id?: string | null;
  note?: string | null;
  title?: string | null;
  media_url?: string | null;
  timezone?: string | null;
  slot_reason?: string | null;
}

export interface ScheduleSocialPostRequest {
  platform: string;
  body: string;
  scheduled_at_unix: number;
  target?: string;
  target_community?: string;
  reply_to_id?: string;
  approved?: boolean;
  title?: string;
  media_url?: string;
  timezone?: string;
  slot_reason?: string;
}

export interface BestTimeSlot {
  platform: string;
  scheduled_at_unix: number;
  local_date: string;
  local_time: string;
  weekday: string;
  score: number;
  reason: string;
}

export interface SocialPlatformOpportunity {
  platform: string;
  community_or_handle: string;
  title: string;
  summary: string;
  url: string;
  engagement_score: number;
  relevance_score: number;
  hashtags_or_tags: string[];
  why_engage: string;
}

export interface CrossPlatformTrend {
  topic: string;
  platforms: string[];
  signal_count: number;
  total_engagement: number;
  why_trending: string;
}

export interface MultiPlatformDraft {
  platform: string;
  style: string;
  hook_topic: string;
  draft_text: string;
  char_count: number;
  policy_ok: boolean;
  assisted_submit_required: boolean;
  target_url?: string | null;
  target_community?: string | null;
  why_it_works: string;
}

export interface SocialGrowthSnapshot {
  generated_at_unix: number;
  niche_topics: string[];
  platforms_covered: string[];
  platform_pulses: Array<{
    platform: string;
    items_scanned: number;
    opportunities_found: number;
    top_signal?: string | null;
  }>;
  cross_platform_trends: CrossPlatformTrend[];
  opportunities: SocialPlatformOpportunity[];
  cross_platform_drafts: MultiPlatformDraft[];
  own_posts?: CrossPlatformOwnPost[];
  own_post_changes?: string[];
  activity_heatmap?: DailyActivityCell[];
  current_streak_days?: number;
  longest_streak_days?: number;
  scheduled_posts?: ScheduledSocialPost[];
  growth_playbook: string[];
}

export interface LiveSocialMessageItem {
  id: string;
  sender: string;
  text: string;
  unread: boolean;
  url?: string | null;
}

export interface LiveConnectorsContext {
  scope: string;
  connected_accounts: ConnectedAccountStatus[];
  github?: {
    connected: boolean;
    auth_source?: string | null;
    login?: string | null;
    orgs?: string[];
    repos?: LiveGitHubRepoItem[];
    open_issues_and_prs?: LiveGitHubIssueItem[];
    notifications?: LiveGitHubNotificationItem[];
    warning?: string | null;
  };
  x?: {
    connected: boolean;
    has_session_cookie: boolean;
    account?: string | null;
    items?: LiveXContextItem[];
    warning?: string | null;
    growth?: XGrowthSnapshot | null;
  };
  linkedin?: {
    connected: boolean;
    has_session_cookie: boolean;
    account?: string | null;
    messages?: LiveSocialMessageItem[];
    warning?: string | null;
  };
  reddit?: {
    connected: boolean;
    has_session_cookie: boolean;
    account?: string | null;
    messages?: LiveSocialMessageItem[];
    warning?: string | null;
  };
  social_growth?: SocialGrowthSnapshot | null;
}

/** `GET /v1/personal/connectors/context?scope=...` — live GitHub, X, LinkedIn, Reddit & connected accounts snapshot. */
export async function fetchLiveConnectorsContext(
  scope: string = "all",
  signal?: AbortSignal,
): Promise<LiveConnectorsContext | null> {
  const qs = scope.trim() ? `?scope=${encodeURIComponent(scope.trim())}` : "";
  const res = await inagentHttp("GET", `/v1/personal/connectors/context${qs}`, undefined, signal);
  if (!res.ok) return null;
  const obj = asRecord(res.data);
  return {
    scope: asString(obj.scope, scope),
    connected_accounts: Array.isArray(obj.connected_accounts)
      ? (obj.connected_accounts as ConnectedAccountStatus[])
      : [],
    github: obj.github && typeof obj.github === "object" ? (obj.github as LiveConnectorsContext["github"]) : undefined,
    x: obj.x && typeof obj.x === "object" ? (obj.x as LiveConnectorsContext["x"]) : undefined,
    linkedin:
      obj.linkedin && typeof obj.linkedin === "object"
        ? (obj.linkedin as LiveConnectorsContext["linkedin"])
        : undefined,
    reddit:
      obj.reddit && typeof obj.reddit === "object"
        ? (obj.reddit as LiveConnectorsContext["reddit"])
        : undefined,
    social_growth:
      obj.social_growth && typeof obj.social_growth === "object"
        ? (obj.social_growth as SocialGrowthSnapshot)
        : undefined,
  };
}

/** `GET /v1/personal/social/growth` — cross-platform Social Growth Copilot (X, Reddit, LinkedIn, YouTube, HN; pure HTTP, 0 MCP). */
export async function fetchSocialGrowthSnapshot(
  signal?: AbortSignal,
): Promise<InagentResult<{ config: XGrowthConfig; x_growth: XGrowthSnapshot; social_growth: SocialGrowthSnapshot }>> {
  const res = await inagentHttp("GET", "/v1/personal/social/growth", undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      config: obj.config as XGrowthConfig,
      x_growth: obj.x_growth as XGrowthSnapshot,
      social_growth: obj.social_growth as SocialGrowthSnapshot,
    },
  };
}

/** `POST /v1/personal/social/growth/refresh` — force live multi-platform Social Growth sweep. */
export async function refreshSocialGrowthSnapshot(
  signal?: AbortSignal,
): Promise<InagentResult<{ cards_created: number; social_growth: SocialGrowthSnapshot }>> {
  const res = await inagentHttp("POST", "/v1/personal/social/growth/refresh", {}, signal, 60_000);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      cards_created: asNumber(obj.cards_created) ?? 0,
      social_growth: obj.social_growth as SocialGrowthSnapshot,
    },
  };
}

/** `PUT /v1/personal/social/growth/config` — save cross-platform niche topics, handles, monitored accounts & semantic watch rules. */
export async function updateSocialGrowthConfig(
  patch: Partial<XGrowthConfig>,
  signal?: AbortSignal,
): Promise<InagentResult<XGrowthConfig>> {
  const res = await inagentHttp("PUT", "/v1/personal/social/growth/config", patch, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: obj.config as XGrowthConfig,
  };
}

/** `GET /v1/personal/social/schedule` — list all scheduled social posts. */
export async function fetchScheduledSocialPosts(
  signal?: AbortSignal,
): Promise<InagentResult<ScheduledSocialPost[]>> {
  const res = await inagentHttp("GET", "/v1/personal/social/schedule", undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: Array.isArray(obj.scheduled_posts) ? (obj.scheduled_posts as ScheduledSocialPost[]) : [],
  };
}

/** `POST /v1/personal/social/schedule` — schedule a policy-checked post for a future timestamp. */
export async function scheduleSocialPost(
  req: ScheduleSocialPostRequest,
  signal?: AbortSignal,
): Promise<InagentResult<ScheduledSocialPost>> {
  const res = await inagentHttp("POST", "/v1/personal/social/schedule", req, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: obj.post as ScheduledSocialPost,
  };
}

/** `PUT /v1/personal/social/schedule/{id}` — edit/reschedule a pending scheduled post. */
export async function updateScheduledSocialPost(
  id: string,
  patch: {
    body?: string;
    scheduled_at_unix?: number;
    title?: string;
    media_url?: string;
    timezone?: string;
    slot_reason?: string;
  },
  signal?: AbortSignal,
): Promise<InagentResult<ScheduledSocialPost>> {
  const res = await inagentHttp(
    "PUT",
    `/v1/personal/social/schedule/${encodeURIComponent(id)}`,
    patch,
    signal,
  );
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return { ok: true, status: res.status, source: "inagent", data: obj.post as ScheduledSocialPost };
}

/** `GET /v1/personal/social/best-times` — Postiz-style peak-view slots in user's local timezone. */
export async function fetchSocialBestTimes(
  platform: string,
  utcOffsetMinutes: number,
  days = 7,
  signal?: AbortSignal,
): Promise<InagentResult<BestTimeSlot[]>> {
  const qs = `platform=${encodeURIComponent(platform)}&utc_offset_minutes=${encodeURIComponent(String(utcOffsetMinutes))}&days=${encodeURIComponent(String(days))}`;
  const res = await inagentHttp("GET", `/v1/personal/social/best-times?${qs}`, undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: Array.isArray(obj.slots) ? (obj.slots as BestTimeSlot[]) : [],
  };
}

/** `DELETE /v1/personal/social/schedule/{id}` — cancel a scheduled post before it fires. */
export async function cancelScheduledSocialPost(
  id: string,
  signal?: AbortSignal,
): Promise<InagentResult<ScheduledSocialPost>> {
  const res = await inagentHttp(
    "DELETE",
    `/v1/personal/social/schedule/${encodeURIComponent(id)}`,
    undefined,
    signal,
  );
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: obj.post as ScheduledSocialPost,
  };
}

/** `POST /v1/personal/social/schedule/flush` — flush any due scheduled posts now. */
export async function flushScheduledSocialPosts(
  signal?: AbortSignal,
): Promise<InagentResult<{ processed_count: number; processed: ScheduledSocialPost[] }>> {
  const res = await inagentHttp("POST", "/v1/personal/social/schedule/flush", {}, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      processed_count: asNumber(obj.processed_count) ?? 0,
      processed: Array.isArray(obj.processed) ? (obj.processed as ScheduledSocialPost[]) : [],
    },
  };
}

/** `GET /v1/personal/x/growth` — live X niche trends, hashtags, own-post performance, reply opportunities & visibility drafts (pure HTTP, 0 MCP). */
export async function fetchXGrowthSnapshot(
  signal?: AbortSignal,
): Promise<InagentResult<{ config: XGrowthConfig; growth: XGrowthSnapshot }>> {
  const res = await inagentHttp("GET", "/v1/personal/x/growth", undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      config: obj.config as XGrowthConfig,
      growth: obj.growth as XGrowthSnapshot,
    },
  };
}

/** `POST /v1/personal/x/growth/refresh` — force live X niche growth & own-post sweep now. */
export async function refreshXGrowthSnapshot(
  signal?: AbortSignal,
): Promise<InagentResult<{ cards_created: number; growth: XGrowthSnapshot }>> {
  const res = await inagentHttp("POST", "/v1/personal/x/growth/refresh", {}, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      cards_created: asNumber(obj.cards_created) ?? 0,
      growth: obj.growth as XGrowthSnapshot,
    },
  };
}

/** `PUT /v1/personal/x/growth/config` — customize niche topics, monitored X accounts, semantic criteria, or trend location WOEID. */
export async function updateXGrowthConfig(
  patch: Partial<XGrowthConfig>,
  signal?: AbortSignal,
): Promise<InagentResult<XGrowthConfig>> {
  const res = await inagentHttp("PUT", "/v1/personal/x/growth/config", patch, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: obj.config as XGrowthConfig,
  };
}

/** Fetch live connected personal apps (Gmail, Calendar, WhatsApp, GitHub, X, LinkedIn, Reddit) for onboarding chips. */
export async function fetchConnectedAppsSummary(
  signal?: AbortSignal,
): Promise<ConnectedAppBadge[]> {
  const [oauthRes, waRes, liveRes] = await Promise.all([
    inagentHttp("GET", "/v1/personal/oauth/status", undefined, signal),
    inagentHttp("GET", "/v1/personal/whatsapp/status", undefined, signal),
    inagentHttp("GET", "/v1/personal/connectors/live/status", undefined, signal),
  ]);
  const badges: ConnectedAppBadge[] = [];
  if (oauthRes.ok) {
    const providers = asRecord(asRecord(oauthRes.data).providers);
    if (asRecord(providers.gmail).connected) {
      badges.push({ id: "gmail", label: "Gmail", connected: true });
    }
    if (asRecord(providers.calendar).connected) {
      badges.push({ id: "google_calendar", label: "Calendar", connected: true });
    }
    if (asRecord(providers.github).connected) {
      badges.push({ id: "github", label: "GitHub", connected: true });
    }
  }
  if (waRes.ok) {
    const wa = asRecord(asRecord(waRes.data).whatsapp);
    if (wa.connected || wa.paired) {
      badges.push({ id: "whatsapp", label: "WhatsApp", connected: true });
    }
  }
  if (liveRes.ok) {
    const conns = asRecord(asRecord(liveRes.data).connectors);
    if (asRecord(conns.x).configured && !asRecord(conns.x).needs_login) {
      badges.push({ id: "x", label: "X", connected: true });
    }
    if (asRecord(conns.linkedin).configured && !asRecord(conns.linkedin).needs_login) {
      badges.push({ id: "linkedin", label: "LinkedIn", connected: true });
    }
    if (asRecord(conns.reddit).configured && !asRecord(conns.reddit).needs_login) {
      badges.push({ id: "reddit", label: "Reddit", connected: true });
    }
  }
  return badges;
}

// ─── Email Access Audit, Inbrowse Full Surface & Multi-Channel Outreach ─────

export interface EmailAccountSummary {
  provider: string;
  address: string;
  can_read: boolean;
  can_draft: boolean;
  can_send: boolean;
}

export interface EmailAccessCheckResult {
  can_read: boolean;
  can_draft: boolean;
  can_send: boolean;
  active_send_route?: string | null;
  account?: string | null;
  read_routes: string[];
  send_routes: string[];
  accounts?: EmailAccountSummary[];
  next_step?: string | null;
}

export interface UnifiedEmailItem {
  id: string;
  folder: "incoming" | "draft" | "sent" | string;
  provider: string;
  account: string;
  from: string;
  to: string;
  subject: string;
  snippet: string;
  body?: string | null;
  timestamp_unix: number;
  card_id?: number | null;
  status?: string | null;
  lead_id?: string | null;
  attachments?: string[];
}

export interface EmailMailboxResponse {
  access: EmailAccessCheckResult;
  incoming: UnifiedEmailItem[];
  drafts: UnifiedEmailItem[];
  sent: UnifiedEmailItem[];
  warnings: string[];
}

export interface OutreachAttachment {
  kind: "post_link" | "video" | "doc" | "calendar_link" | string;
  label: string;
  url: string;
}

export interface OutreachInteraction {
  id: string;
  parent_id?: string | null;
  graph_node_id?: string | null;
  direction: "outbound" | "inbound" | string;
  channel: string;
  subject?: string | null;
  body: string;
  attachments?: string[];
  outcome: string;
  timestamp_unix: number;
}

export interface OutreachProspectItem {
  id: string;
  name: string;
  role?: string | null;
  company?: string | null;
  company_domain?: string | null;
  website_url?: string | null;
  email?: string | null;
  email_confidence?: string | null;
  linkedin_url?: string | null;
  x_handle?: string | null;
  github_url?: string | null;
  source: string;
  signal_reason: string;
  fit_score: number;
  preferred_channel: string;
  status: string;
  draft_subject?: string | null;
  draft_body?: string | null;
  card_id?: number | null;
  created_at_unix: number;
  updated_at_unix: number;
  sent_at_unix?: number | null;
  touch_count?: number;
  next_eligible_at_unix?: number | null;
  last_reply_at_unix?: number | null;
  last_reply_text?: string | null;
  last_reply_channel?: string | null;
  timezone?: string | null;
  meeting_requested?: boolean;
  proposed_slots?: string[];
  attached_assets?: OutreachAttachment[];
  dna_synced?: boolean;
  graph_node_id?: string | null;
  interactions?: OutreachInteraction[];
}

export interface OutreachDnaSnapshot {
  generated_at_unix: number;
  config: {
    background_prospecting_enabled: boolean;
    interval_secs: number;
    offer_summary: string;
    cta_url?: string | null;
    auto_send: boolean;
    linkedin_auto_send: boolean;
    daily_cap_email: number;
    daily_cap_x_dm: number;
    daily_cap_linkedin_dm: number;
    undo_window_secs: number;
    min_cooldown_hours?: number;
    max_touches?: number;
    booking_link?: string | null;
    owner_timezone?: string | null;
    default_attachments?: OutreachAttachment[];
  };
  daily_counts: {
    date_ymd: string;
    email_sent: number;
    x_dm_sent: number;
    linkedin_dm_sent: number;
  };
  last_sweep_unix?: number | null;
  last_reply_heartbeat_unix?: number | null;
  email_access: EmailAccessCheckResult;
  stats: {
    total_leads: number;
    sent_count: number;
    pending_drafts: number;
    replied_count: number;
    meetings_drafted: number;
    suppressed_count: number;
  };
  prospects: OutreachProspectItem[];
  suppressed: string[];
}

export interface InbrowseCapabilitiesResult {
  running: boolean;
  origin: string;
  tools: string[];
  supports_stealth_fetch: boolean;
  supports_social_search: boolean;
  supports_document_extract: boolean;
  supports_ocr: boolean;
  supports_media_extract: boolean;
  supports_cookies: boolean;
  error?: string | null;
}

export interface InbrowsePageResult {
  url: string;
  title: string;
  description: string;
  content: string;
  links: string[];
  via_inbrowse: boolean;
  captcha_detected: boolean;
}

export interface DorkSearchHitItem {
  url: string;
  title: string;
  snippet: string;
  kind: string;
  inferred_name?: string | null;
  inferred_role?: string | null;
  inferred_company?: string | null;
  engine: string;
}

export interface DorkSearchResult {
  query: string;
  engine_used: string;
  via_inbrowse: boolean;
  captcha_blocked: boolean;
  hits: DorkSearchHitItem[];
  warnings: string[];
}

export interface CompanySiteScrapeResult {
  domain: string;
  root_url: string;
  org_name?: string | null;
  via_inbrowse: boolean;
  pages_crawled: string[];
  emails: { email: string; confidence: string; pattern?: string | null; source_url?: string | null }[];
  detected_pattern?: string | null;
  has_mx_record?: boolean | null;
  mx_provider?: string | null;
  linkedin_urls: string[];
  x_handles: string[];
  github_urls: string[];
  people_names: string[];
  warnings: string[];
}

/** `GET /v1/personal/email/access` — explicit read/draft/send capability check for Email agent. */
export async function fetchEmailAccessCheck(
  signal?: AbortSignal,
): Promise<InagentResult<EmailAccessCheckResult>> {
  const res = await inagentHttp("GET", "/v1/personal/email/access", undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return { ok: true, status: res.status, source: "inagent", data: obj.email as EmailAccessCheckResult };
}

/** `GET /v1/personal/inbrowse/capabilities` — list all live Inbrowse (:9187) tools & readiness. */
export async function fetchInbrowseCapabilities(
  signal?: AbortSignal,
): Promise<InagentResult<InbrowseCapabilitiesResult>> {
  const res = await inagentHttp("GET", "/v1/personal/inbrowse/capabilities", undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return { ok: true, status: res.status, source: "inagent", data: obj.inbrowse as InbrowseCapabilitiesResult };
}

/** `POST /v1/personal/inbrowse/fetch` — stealth JS-rendered fetch + Markdown/links extraction. */
export async function inbrowseFetchPage(
  url: string,
  maxChars = 12_000,
  signal?: AbortSignal,
): Promise<InagentResult<InbrowsePageResult>> {
  const res = await inagentHttp("POST", "/v1/personal/inbrowse/fetch", { url, max_chars: maxChars }, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return { ok: true, status: res.status, source: "inagent", data: obj.page as InbrowsePageResult };
}

/** `POST /v1/personal/inbrowse/extract` — extract PDF/document, media, OCR image, or DOM via Inbrowse. */
export async function inbrowseExtractResource(
  kind: string,
  target: string,
  signal?: AbortSignal,
): Promise<InagentResult<unknown>> {
  const res = await inagentHttp("POST", "/v1/personal/inbrowse/extract", { kind, target }, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return { ok: true, status: res.status, source: "inagent", data: obj.data };
}

/** `POST /v1/personal/inbrowse/dork` — headless web-dork search (e.g. `site:linkedin.com/in/ "CTO" "AI infrastructure"`). */
export async function inbrowseDorkSearch(
  query: string,
  limit = 15,
  signal?: AbortSignal,
): Promise<InagentResult<DorkSearchResult>> {
  const res = await inagentHttp("POST", "/v1/personal/inbrowse/dork", { query, limit }, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return { ok: true, status: res.status, source: "inagent", data: obj.search as DorkSearchResult };
}

/** `POST /v1/personal/inbrowse/scrape-emails` — scrape company website via Inbrowse for emails, MX & social links. */
export async function inbrowseScrapeCompanyEmails(
  url: string,
  personName?: string,
  signal?: AbortSignal,
): Promise<InagentResult<CompanySiteScrapeResult>> {
  const res = await inagentHttp(
    "POST",
    "/v1/personal/inbrowse/scrape-emails",
    { url, ...(personName ? { person_name: personName } : {}) },
    signal,
  );
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return { ok: true, status: res.status, source: "inagent", data: obj.scrape as CompanySiteScrapeResult };
}

/** `POST /v1/personal/inbrowse/tool` — direct pass-through to any Inbrowse REST tool (`social_search`, `browser_evaluate`, etc.). */
export async function inbrowseCallTool(
  tool: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<InagentResult<unknown>> {
  const res = await inagentHttp("POST", "/v1/personal/inbrowse/tool", { tool, args }, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return { ok: true, status: res.status, source: "inagent", data: obj.result };
}

/** `GET /v1/personal/outreach/status` — multi-channel outreach pipeline status, daily caps & leads. */
export async function fetchOutreachStatus(signal?: AbortSignal): Promise<InagentResult<Record<string, unknown>>> {
  const res = await inagentHttp("GET", "/v1/personal/outreach/status", undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return { ok: true, status: res.status, source: "inagent", data: asRecord(obj.outreach) };
}

/** `POST /v1/personal/outreach/config` — update outreach campaign settings (auto_send, linkedin_auto_send, queries, daily caps). */
export async function updateOutreachConfig(
  patch: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<InagentResult<Record<string, unknown>>> {
  const res = await inagentHttp("POST", "/v1/personal/outreach/config", patch, signal);
  if (!res.ok) return res;
  return { ok: true, status: res.status, source: "inagent", data: asRecord(asRecord(res.data).config) };
}

/** `POST /v1/personal/outreach/prospect` — discover developers/CTOs/companies across LinkedIn dorks, X GraphQL & GitHub/HN/Reddit. */
export async function runOutreachProspect(
  req: {
    sources?: string[];
    queries?: string[];
    limit_per_query?: number;
    auto_enrich?: boolean;
    auto_draft?: boolean;
  },
  signal?: AbortSignal,
): Promise<InagentResult<Record<string, unknown>>> {
  const res = await inagentHttp("POST", "/v1/personal/outreach/prospect", req, signal);
  if (!res.ok) return res;
  return { ok: true, status: res.status, source: "inagent", data: asRecord(asRecord(res.data).result) };
}

/** `POST /v1/personal/outreach/enrich` — enrich one prospect by scraping their company website via Inbrowse. */
export async function enrichOutreachProspect(
  prospectId: string,
  websiteUrl?: string,
  signal?: AbortSignal,
): Promise<InagentResult<Record<string, unknown>>> {
  const res = await inagentHttp(
    "POST",
    "/v1/personal/outreach/enrich",
    { prospect_id: prospectId, ...(websiteUrl ? { website_url: websiteUrl } : {}) },
    signal,
  );
  if (!res.ok) return res;
  return { ok: true, status: res.status, source: "inagent", data: asRecord(res.data) };
}

/** `POST /v1/personal/outreach/draft` — draft personalized Pro-credits invite (Approval Card by default, 30s Undo when auto_send enabled). */
export async function draftOutreachProspect(
  req: {
    prospect_id: string;
    channel?: string;
    subject?: string;
    body?: string;
    send_now?: boolean;
  },
  signal?: AbortSignal,
): Promise<InagentResult<Record<string, unknown>>> {
  const res = await inagentHttp("POST", "/v1/personal/outreach/draft", req, signal);
  if (!res.ok) return res;
  return { ok: true, status: res.status, source: "inagent", data: asRecord(res.data) };
}

/** `POST /v1/personal/outreach/suppress` — opt out an email, handle, LinkedIn URL, or domain permanently. */
export async function suppressOutreachTarget(
  value: string,
  signal?: AbortSignal,
): Promise<InagentResult<Record<string, unknown>>> {
  const res = await inagentHttp("POST", "/v1/personal/outreach/suppress", { value }, signal);
  if (!res.ok) return res;
  return { ok: true, status: res.status, source: "inagent", data: asRecord(res.data) };
}

/** `GET /v1/personal/email/mailbox` — unified Incoming / Drafts / Sent email mailbox across Resend + Gmail + IMAP/SMTP. */
export async function fetchEmailMailbox(
  folder: "all" | "incoming" | "drafts" | "sent" = "all",
  account?: string,
  signal?: AbortSignal,
): Promise<InagentResult<EmailMailboxResponse>> {
  const qs = `folder=${encodeURIComponent(folder)}${account ? `&account=${encodeURIComponent(account)}` : ""}`;
  const res = await inagentHttp("GET", `/v1/personal/email/mailbox?${qs}`, undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      access: obj.access as EmailAccessCheckResult,
      incoming: Array.isArray(obj.incoming) ? (obj.incoming as UnifiedEmailItem[]) : [],
      drafts: Array.isArray(obj.drafts) ? (obj.drafts as UnifiedEmailItem[]) : [],
      sent: Array.isArray(obj.sent) ? (obj.sent as UnifiedEmailItem[]) : [],
      warnings: Array.isArray(obj.warnings) ? (obj.warnings as string[]) : [],
    },
  };
}

/** `GET /v1/personal/email/message` — fetch full plain-text body for a Resend incoming or sent email on open. */
export async function fetchEmailMessageBody(
  id: string,
  folder: "incoming" | "draft" | "sent" | string,
  signal?: AbortSignal,
): Promise<InagentResult<{ id: string; from: string; subject: string; body: string }>> {
  const qs = `id=${encodeURIComponent(id)}&folder=${encodeURIComponent(folder)}`;
  const res = await inagentHttp("GET", `/v1/personal/email/message?${qs}`, undefined, signal);
  if (!res.ok) return res;
  const obj = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      id: typeof obj.id === "string" ? obj.id : id,
      from: typeof obj.from === "string" ? obj.from : "",
      subject: typeof obj.subject === "string" ? obj.subject : "",
      body: typeof obj.body === "string" ? obj.body : "",
    },
  };
}

/** `POST /v1/personal/email/draft` — create an email draft or send via Resend/Gmail/SMTP (with optional booking link & video/post attachments). */
export async function createEmailDraft(
  req: {
    to: string;
    from?: string;
    subject: string;
    body: string;
    provider?: string;
    attachments?: string[];
    include_booking_link?: boolean;
    send_now?: boolean;
  },
  signal?: AbortSignal,
): Promise<InagentResult<Record<string, unknown>>> {
  const res = await inagentHttp("POST", "/v1/personal/email/draft", req, signal);
  if (!res.ok) return res;
  return { ok: true, status: res.status, source: "inagent", data: asRecord(res.data) };
}

/** `GET /v1/personal/outreach/dna` — structured Agent Outreach DNA snapshot (leads, touch history, replies, booking slots, anti-spam status). */
export async function fetchOutreachDnaSnapshot(
  signal?: AbortSignal,
): Promise<InagentResult<OutreachDnaSnapshot>> {
  const res = await inagentHttp("GET", "/v1/personal/outreach/dna", undefined, signal);
  if (!res.ok) return res;
  return { ok: true, status: res.status, source: "inagent", data: res.data as OutreachDnaSnapshot };
}

export interface CentralHeartbeatSchedulerStatus {
  enabled?: boolean;
  interval_secs?: number;
  run_count?: number;
  last_run_unix?: number | null;
  last_observed_count?: number;
  last_trend_count?: number;
  last_dna_forwarded?: boolean;
  last_important_emails?: number;
  last_promo_skipped?: number;
  last_contacts_synced?: number;
  last_drafts_created?: number;
  last_outreach_replies?: number;
  last_outreach_meeting_drafts?: number;
  last_outreach_added?: number;
  last_warnings?: string[];
}

/**
 * `POST /v1/personal/scheduler/trigger` — the single centralized Inagent heartbeat tick
 * (Inbox triage, DNA sync, Outreach reply check + timezone meeting drafts, scheduled social post flush,
 * and Reply-Quality Judge). Driven automatically by Watchman's centralized `useHeartbeat` timer.
 */
export async function triggerCentralHeartbeat(
  signal?: AbortSignal,
): Promise<InagentResult<{ ok?: boolean; scheduler?: CentralHeartbeatSchedulerStatus }>> {
  const res = await inagentHttp("POST", "/v1/personal/scheduler/trigger", undefined, signal);
  if (!res.ok) return res;
  const raw = asRecord(res.data);
  return {
    ok: true,
    status: res.status,
    source: "inagent",
    data: {
      ok: Boolean(raw.ok ?? true),
      scheduler: raw.scheduler as CentralHeartbeatSchedulerStatus | undefined,
    },
  };
}
