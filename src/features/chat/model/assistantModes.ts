// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { ENGINE_API } from "../../../config/engineApi";
import {
  readRelationshipAliases,
  stripStructuredRelationshipNotes,
  USER_DNA_TEMPLATE,
} from "../../dna/model/dna";
import {
  DEFAULT_ASSISTANT_NAME,
  saveWakeIdentity,
} from "../../voice/model/wakeWord";
import {
  dnaRequest,
  fetchDnaSnapshot,
  type AiDnaExemplar,
  type DnaApiError,
  type DnaResult,
  type DnaSnapshot,
} from "../../dna/model/dnaEngine";
import { list, record } from "../../memory/model/memoryEngine";
import {
  classifyTurn,
  classifyTurnLocally,
  type ActivityCard,
  type DraftSocialActionRequest,
  type LiveSystemContext,
  type ResearchTemplateState,
  type SystemCalendarEvent,
  type TurnClassification,
} from "./inagentClient";
import { pickDailyPsychologyInsight } from "./dailyPsychology";

/*
 * Personal Assistant Orchestrator modes, Inmem settings/watcher/AI-DNA API client,
 * and mode-specific system context compiler (Doc 22 Phase 5).
 *
 * Strictly gated to personal Chat windows (`chatWindow === true`). Reuses `dnaRequest`
 * and `ENGINE_API` so offline engines, 404s, and empty responses degrade cleanly.
 */

export type ChatAssistantMode = "plain" | "assistant" | "guide" | "friend";
export type GreetingSlot = "morning" | "afternoon" | "evening" | "night";
export type AssistantGender = "neutral" | "female" | "male";

export const ASSISTANT_GENDER_OPTIONS: readonly { id: AssistantGender; label: string }[] = [
  { id: "neutral", label: "Neutral" },
  { id: "female", label: "Female" },
  { id: "male", label: "Male" },
];

/** Fixed 4-slot daily greeting clock: Morning (05-11), Afternoon (12-16), Evening (17-20), Night (21-04). */
export function currentGreetingSlot(now: Date = new Date()): GreetingSlot {
  const hour = now.getHours();
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 21) return "evening";
  return "night";
}

export interface AssistantModeMeta {
  id: ChatAssistantMode;
  label: string;
  description: string;
}

export const CHAT_ASSISTANT_MODES: readonly AssistantModeMeta[] = [
  { id: "plain", label: "Plain", description: "Direct chat with no assistant orchestration overhead." },
  { id: "assistant", label: "Assistant", description: "Owner-commanded representative with draft-first approval and platform policy guards." },
  { id: "guide", label: "Guide", description: "Code-first mentor using your learning map and spaced repetition." },
  { id: "friend", label: "Friend", description: "Warm natural companion tuned to your persona blend with zero outbound sends." },
];

/**
 * Deterministic client-side mirror of Inagent's `/v1/personal/classify` router.
 * Defaults to `"assistant"` so full scoped DNA and platform guards stay active,
 * switching to `"guide"` for learning/coding turns and `"friend"` for casual personal turns.
 */
export function autoClassifyAssistantMode(prompt: string, channel?: string): ChatAssistantMode {
  return classifyTurnLocally(prompt, channel).mode;
}

/**
 * Async turn router that calls Inagent (`POST /v1/personal/classify`) and falls back
 * deterministically to `classifyTurnLocally` if Inagent is offline.
 */
export function classifyAssistantTurn(
  prompt: string,
  channel?: string,
  signal?: AbortSignal,
): Promise<TurnClassification> {
  return classifyTurn(prompt, channel, signal);
}

/** Human-friendly badge label for the active auto-routed mode & focus. */
export function assistantFocusLabel(mode: ChatAssistantMode, focus?: string | null): string {
  const f = (focus ?? "").trim().toLowerCase();
  if (mode === "guide" || f === "learning") return "Guide";
  if (mode === "friend" || f === "companion") return "Companion";
  if (f === "communication") return "Comms";
  if (f === "planning") return "Planning";
  if (f === "operator") return "Operator";
  return "";
}

export const ASSISTANT_CHANNELS = [
  "whatsapp",
  "x",
  "linkedin",
  "reddit",
  "telegram",
  "email",
  "calendar",
] as const;

export type AssistantChannel = (typeof ASSISTANT_CHANNELS)[number];

export interface PersonaBlend {
  warmth: number;
  humor: number;
  directness: number;
  languages: string[];
  voice_character?: string | null;
  tts_speed: number;
  proactive_checkin_cadence: string;
}

export interface AssistantSettings {
  default_mode: ChatAssistantMode;
  assistant_name?: string;
  assistant_gender?: string;
  onboarding_completed?: boolean;
  persona_blend: PersonaBlend;
  kill_all: boolean;
  killed_channels: string[];
  quiet_hours_start: string;
  quiet_hours_end: string;
  morning_briefing_time?: string;
  night_wrap_time?: string;
  research_interval_hours?: number;
  websites?: string[];
  research_template_topics?: string[];
  daily_nudge_cap: number;
  watchers_enabled: Record<string, boolean>;
  updated_at: string;
}

export const DEFAULT_ASSISTANT_SETTINGS: AssistantSettings = {
  default_mode: "assistant",
  assistant_name: DEFAULT_ASSISTANT_NAME,
  assistant_gender: "neutral",
  onboarding_completed: false,
  persona_blend: {
    warmth: 7,
    humor: 5,
    directness: 8,
    languages: ["en"],
    voice_character: null,
    tts_speed: 1.0,
    proactive_checkin_cadence: "daily",
  },
  kill_all: false,
  killed_channels: [],
  quiet_hours_start: "21:00",
  quiet_hours_end: "07:00",
  morning_briefing_time: "08:00",
  night_wrap_time: "21:00",
  research_interval_hours: 4,
  websites: [],
  research_template_topics: [],
  daily_nudge_cap: 5,
  watchers_enabled: {
    markets: true,
    plans_weather: true,
    inbox_vip: true,
    calendar: true,
    learning: true,
    research_radar: true,
  },
  updated_at: "",
};

/**
 * Learn the owner's real morning open/wake time automatically when they open Chat
 * between 05:00 and 11:30 local time, returning the updated HH:MM if changed.
 */
export function computeLearnedMorningTime(
  currentMorningTime: string | undefined,
  now: Date = new Date(),
): string | null {
  const hour = now.getHours();
  const minute = now.getMinutes();
  const totalMins = hour * 60 + minute;
  if (totalMins < 5 * 60 || totalMins > 11 * 60 + 30) return null;
  const hhmm = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  if (currentMorningTime === hhmm) return null;
  return hhmm;
}

export interface WatchAlert {
  id: string;
  ts: string;
  category: string;
  severity: "info" | "warning" | "urgent" | string;
  title: string;
  body: string;
  symbol?: string | null;
  dedup_key: string;
  notify_channels: string[];
  source: string;
}

export interface WatcherStatus {
  last_run_at?: string | null;
  total_runs: number;
  total_alerts_fired: number;
  daily_date: string;
  daily_nudges_used: number;
  weather_last_alert_at?: string | null;
}

export interface WatchAlertsResponse {
  scope_id: string;
  count: number;
  status: WatcherStatus;
  alerts: WatchAlert[];
}

export interface WatchSuppressed {
  dedup_key: string;
  reason: string;
}

export interface WatchRunReport {
  scope_id?: string;
  evaluated_holdings: number;
  evaluated_weather: boolean;
  alerts_fired: number;
  alerts_suppressed: number;
  alerts: WatchAlert[];
  suppressed: WatchSuppressed[];
  daily_nudges_used: number;
  daily_nudge_cap: number;
  ran_at: string;
}

export interface AiDnaMatch {
  score: number;
  exemplar: AiDnaExemplar;
}

export interface QueryAiDnaParams {
  situation: string;
  category?: string;
  channel?: string;
  relationship_tier?: string;
  persona_role?: string;
  limit?: number;
}

/** Task-minimal, PII-safe User DNA slice passed into the personal chat prompt compiler. */
export interface CodingProjectContext {
  id: string;
  name: string;
  lastActivityMs: number;
  handoffSummary?: string;
  recentSessionLines: string[];
}

export interface DnaContextSummary {
  identity?: { field_id: string; group: string; value: string }[];
  platform_voice?: {
    platform: string;
    handle?: string | null;
    avg_chars: number;
    languages: string[];
    formality: number;
    directness: number;
    punctuation_style: string;
    taboo_patterns: string[];
  }[];
  relationships?: {
    contact_id: string;
    display_name: string;
    relation: string;
    tier: string;
    language: string;
    tone_notes: string;
    may_book: boolean;
    reply_policy: string;
    owner_only: boolean;
  }[];
  holdings?: {
    symbol: string;
    name: string;
    status: string;
    kind: string;
  }[];
  learning_map?: {
    topic_id: string;
    domain: string;
    level: string;
    goal: string;
    teaching_style: string;
    completed_milestones: string[];
    struggle_points: string[];
    next_review_at?: string | null;
  }[];
  episodic?: {
    ts: string;
    platform: string;
    action_kind: string;
    distilled_signal: string;
  }[];
}

export interface LoadedAssistantContext {
  settings: AssistantSettings;
  dnaSummary: DnaContextSummary | null;
  aiExemplars: AiDnaExemplar[];
  engineAvailable: boolean;
  settingsError?: DnaApiError;
}

function isChatAssistantMode(value: unknown): value is ChatAssistantMode {
  return value === "plain" || value === "assistant" || value === "guide" || value === "friend";
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function stringArray(value: unknown, fallback: readonly string[] = []): string[] {
  if (!Array.isArray(value)) return [...fallback];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

/** Normalizes partial/raw settings JSON from Inmem into a safe, bounded `AssistantSettings`. */
export function normalizeAssistantSettings(raw: unknown): AssistantSettings | null {
  const obj = record(raw);
  const hasKnownKey =
    "default_mode" in obj ||
    "persona_blend" in obj ||
    "kill_all" in obj ||
    "killed_channels" in obj ||
    "quiet_hours_start" in obj ||
    "watchers_enabled" in obj;
  if (!hasKnownKey) return null;

  const blendRaw = record(obj.persona_blend);
  const languages = stringArray(blendRaw.languages, DEFAULT_ASSISTANT_SETTINGS.persona_blend.languages);
  const watchersRaw = record(obj.watchers_enabled);
  const watchers_enabled: Record<string, boolean> = { ...DEFAULT_ASSISTANT_SETTINGS.watchers_enabled };
  for (const [key, val] of Object.entries(watchersRaw)) {
    if (typeof val === "boolean") watchers_enabled[key] = val;
  }

  const assistantName = str(obj.assistant_name, "").trim() || DEFAULT_ASSISTANT_NAME;
  const assistantGender = str(obj.assistant_gender, DEFAULT_ASSISTANT_SETTINGS.assistant_gender ?? "neutral") || "neutral";
  const onboardingCompleted =
    typeof obj.onboarding_completed === "boolean"
      ? obj.onboarding_completed
      : DEFAULT_ASSISTANT_SETTINGS.onboarding_completed ?? false;
  const morningBriefing = str(obj.morning_briefing_time, "").trim() || DEFAULT_ASSISTANT_SETTINGS.morning_briefing_time;
  const nightWrap = str(obj.night_wrap_time, "").trim() || DEFAULT_ASSISTANT_SETTINGS.night_wrap_time;
  const researchInterval =
    typeof obj.research_interval_hours === "number" && Number.isFinite(obj.research_interval_hours)
      ? obj.research_interval_hours
      : DEFAULT_ASSISTANT_SETTINGS.research_interval_hours;

  return {
    default_mode: isChatAssistantMode(obj.default_mode)
      ? obj.default_mode
      : DEFAULT_ASSISTANT_SETTINGS.default_mode,
    assistant_name: assistantName,
    assistant_gender: assistantGender,
    onboarding_completed: onboardingCompleted,
    persona_blend: {
      warmth: clampInt(blendRaw.warmth, 0, 10, DEFAULT_ASSISTANT_SETTINGS.persona_blend.warmth),
      humor: clampInt(blendRaw.humor, 0, 10, DEFAULT_ASSISTANT_SETTINGS.persona_blend.humor),
      directness: clampInt(blendRaw.directness, 0, 10, DEFAULT_ASSISTANT_SETTINGS.persona_blend.directness),
      languages: languages.length ? languages : ["en"],
      voice_character: typeof blendRaw.voice_character === "string" ? blendRaw.voice_character : null,
      tts_speed: typeof blendRaw.tts_speed === "number" && Number.isFinite(blendRaw.tts_speed) ? blendRaw.tts_speed : 1.0,
      proactive_checkin_cadence:
        str(blendRaw.proactive_checkin_cadence, DEFAULT_ASSISTANT_SETTINGS.persona_blend.proactive_checkin_cadence) ||
        "daily",
    },
    kill_all: Boolean(obj.kill_all),
    killed_channels: [...new Set(stringArray(obj.killed_channels).map((c) => c.toLowerCase()))],
    quiet_hours_start: str(obj.quiet_hours_start, DEFAULT_ASSISTANT_SETTINGS.quiet_hours_start) || "21:00",
    quiet_hours_end: str(obj.quiet_hours_end, DEFAULT_ASSISTANT_SETTINGS.quiet_hours_end) || "07:00",
    morning_briefing_time: morningBriefing,
    night_wrap_time: nightWrap,
    research_interval_hours: researchInterval,
    websites: stringArray(obj.websites),
    research_template_topics: stringArray(obj.research_template_topics),
    daily_nudge_cap: clampInt(obj.daily_nudge_cap, 0, 50, DEFAULT_ASSISTANT_SETTINGS.daily_nudge_cap),
    watchers_enabled,
    updated_at: str(obj.updated_at, ""),
  };
}

function normalizeWatchAlert(raw: unknown): WatchAlert | null {
  const obj = record(raw);
  const id = str(obj.id).trim();
  const title = str(obj.title).trim();
  if (!id || !title) return null;
  return {
    id,
    ts: str(obj.ts, ""),
    category: str(obj.category, "general"),
    severity: str(obj.severity, "info"),
    title,
    body: str(obj.body, ""),
    symbol: typeof obj.symbol === "string" ? obj.symbol : null,
    dedup_key: str(obj.dedup_key, id),
    notify_channels: stringArray(obj.notify_channels),
    source: str(obj.source, "watcher"),
  };
}

const CLOSE_RELATIONS = new Set([
  "wife",
  "husband",
  "spouse",
  "partner",
  "daughter",
  "son",
  "mother",
  "mom",
  "father",
  "dad",
  "family",
  "brother",
  "sister",
  "best_friend",
  "close_friend",
  "friend",
  "business_partner",
]);

function isRawPhoneOrJid(name: string): boolean {
  const cleaned = name.replace(/[\u200e\u200f\u202a-\u202e\s()-]/g, "").trim();
  if (!cleaned) return true;
  if (cleaned.includes("@")) return true;
  return /^\+?\d[\d.-]{5,}$/.test(cleaned);
}

/** Rank VIP, family, and real named contacts ahead of raw phone numbers or WhatsApp JIDs. */
export function rankRelationshipsForContext<
  T extends { display_name: string; relation?: string; tier?: string; locked_by_owner?: boolean },
>(relationships: readonly T[], ownerName?: string): T[] {
  const ownerLow = (ownerName ?? "").trim().toLowerCase();
  const ownerFirst = ownerLow.split(/\s+/)[0] ?? "";
  const scoreOf = (r: T): number => {
    const name = r.display_name.trim();
    const lowName = name.toLowerCase();
    const rel = (r.relation ?? "").trim().toLowerCase();
    const tier = (r.tier ?? "").trim().toLowerCase();
    if (!name) return -100;
    if (ownerLow && (lowName === ownerLow || (ownerFirst.length >= 3 && lowName === ownerFirst && rel === "contact"))) {
      return -50;
    }
    let score = 0;
    if (tier === "vip") score += 100;
    else if (tier === "close") score += 70;
    if (CLOSE_RELATIONS.has(rel)) score += 80;
    else if (rel && rel !== "contact") score += 40;
    if (r.locked_by_owner) score += 30;
    if (isRawPhoneOrJid(name)) score -= 120;
    else score += 20;
    return score;
  };
  return [...relationships]
    .map((r, idx) => ({ r, score: scoreOf(r), idx }))
    .filter(({ score }) => score > -40)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map(({ r }) => r);
}

function isTrivialChatEcho(ev: { platform?: string; action_kind?: string; distilled_signal?: string }): boolean {
  const platform = (ev.platform ?? "").toLowerCase();
  const signal = (ev.distilled_signal ?? "").replace(/^\[[^\]]+\]\s*/, "").trim();
  if (!signal) return true;
  if (platform === "watchman_chat") {
    if (signal.length < 40) return true;
    if (/^(?:what'?s new|what happened|how are you|hi|hello|hey|ok|thanks)\b/i.test(signal)) return true;
  }
  return false;
}

/** Extracts a compact, PII-safe summary from an owner `DnaSnapshot` (no phone numbers, emails, or holding quantities). */
export function summarizeDnaSnapshot(snapshot: DnaSnapshot | null | undefined): DnaContextSummary {
  if (!snapshot) return {};
  const identity = snapshot.dna_identity
    .filter((e) => !e.superseded_by && e.value.trim())
    .slice(0, 14)
    .map((e) => ({ field_id: e.field_id, group: e.group, value: e.value.trim() }));
  const ownerName = identity.find((e) => e.field_id === "basic.name" || e.field_id.endsWith(".name"))?.value;
  const rankedRelationships = rankRelationshipsForContext(snapshot.dna_relationships, ownerName);
  const meaningfulEpisodic = snapshot.dna_events_episodic.filter((ev) => !isTrivialChatEcho(ev));
  const episodicSource = meaningfulEpisodic.length > 0 ? meaningfulEpisodic : snapshot.dna_events_episodic;
  return {
    identity,
    platform_voice: snapshot.dna_platform_voice.slice(0, 8).map((v) => ({
      platform: v.platform,
      handle: v.handle ?? null,
      avg_chars: v.avg_chars,
      languages: v.languages,
      formality: v.formality,
      directness: v.directness,
      punctuation_style: v.punctuation_style,
      taboo_patterns: v.taboo_patterns,
    })),
    relationships: rankedRelationships.slice(0, 16).map((r) => ({
      contact_id: r.contact_id,
      display_name: r.display_name,
      relation: r.relation,
      tier: r.tier,
      language: r.language,
      tone_notes: r.tone_notes,
      may_book: r.may_book,
      reply_policy: r.reply_policy,
      owner_only: r.owner_only,
    })),
    holdings: snapshot.dna_interests_holdings.slice(0, 12).map((h) => ({
      symbol: h.symbol,
      name: h.name,
      status: h.status,
      kind: h.kind,
    })),
    learning_map: snapshot.dna_learning_map.slice(0, 10).map((t) => ({
      topic_id: t.topic_id,
      domain: t.domain,
      level: t.level,
      goal: t.goal,
      teaching_style: t.teaching_style,
      completed_milestones: t.completed_milestones,
      struggle_points: t.struggle_points,
      next_review_at: t.next_review_at ?? null,
    })),
    episodic: episodicSource.slice(0, 12).map((ev) => ({
      ts: ev.ts,
      platform: ev.platform,
      action_kind: ev.action_kind,
      distilled_signal: ev.distilled_signal,
    })),
  };
}

/** `GET /v1/memory/assistant/settings` — read persisted Personal Assistant settings. */
export function fetchAssistantSettings(signal?: AbortSignal): Promise<DnaResult<AssistantSettings>> {
  return dnaRequest(ENGINE_API.assistant.settings, {
    signal,
    fallbackGuide: "Personal Assistant settings could not be loaded from the local memory engine.",
    fallbackNextStep: "Ensure Inmem is running with /v1/memory/assistant/settings enabled, or adjust controls once connected.",
    parse: (body) => {
      const obj = record(body);
      const parsed = normalizeAssistantSettings(obj.settings);
      if (parsed?.assistant_name) {
        saveWakeIdentity(parsed.assistant_name);
      }
      return parsed;
    },
  });
}

/** `PUT /v1/memory/assistant/settings` — persist updated Personal Assistant settings and kill switches. */
export function saveAssistantSettings(
  settings: AssistantSettings,
  signal?: AbortSignal,
): Promise<DnaResult<AssistantSettings>> {
  const resolvedName = (settings.assistant_name ?? "").trim() || DEFAULT_ASSISTANT_NAME;
  saveWakeIdentity(resolvedName);
  const payload: AssistantSettings = {
    ...settings,
    assistant_name: resolvedName,
    persona_blend: {
      ...settings.persona_blend,
      warmth: clampInt(settings.persona_blend.warmth, 0, 10, DEFAULT_ASSISTANT_SETTINGS.persona_blend.warmth),
      humor: clampInt(settings.persona_blend.humor, 0, 10, DEFAULT_ASSISTANT_SETTINGS.persona_blend.humor),
      directness: clampInt(settings.persona_blend.directness, 0, 10, DEFAULT_ASSISTANT_SETTINGS.persona_blend.directness),
    },
    daily_nudge_cap: clampInt(settings.daily_nudge_cap, 0, 50, DEFAULT_ASSISTANT_SETTINGS.daily_nudge_cap),
    killed_channels: [...new Set(settings.killed_channels.map((c) => c.trim().toLowerCase()).filter(Boolean))],
  };

  return dnaRequest(ENGINE_API.assistant.settings, {
    method: "PUT",
    json: payload,
    signal,
    fallbackGuide: "Could not save Personal Assistant settings to the local memory engine.",
    fallbackNextStep: "Ensure Inmem is running and up to date, then retry saving your assistant guard controls.",
    parse: (body) => {
      const obj = record(body);
      const parsed = normalizeAssistantSettings(obj.settings);
      if (parsed?.assistant_name) {
        saveWakeIdentity(parsed.assistant_name);
      }
      return parsed;
    },
  });
}

/** `GET /v1/memory/dna/watch/alerts?limit=...` — list persisted proactive watcher alerts & status. */
export function fetchWatcherAlerts(
  limit = 5,
  signal?: AbortSignal,
): Promise<DnaResult<WatchAlertsResponse>> {
  return dnaRequest(ENGINE_API.dna.watchAlerts(limit), {
    signal,
    fallbackGuide: "Proactive watcher alerts are not available on this memory engine yet.",
    fallbackNextStep: "Ensure Inmem is running with Phase 4 watcher routes (/v1/memory/dna/watch/alerts), then refresh.",
    parse: (body) => {
      const obj = record(body);
      if (!Array.isArray(obj.alerts)) return null;
      const alerts = obj.alerts
        .map(normalizeWatchAlert)
        .filter((a): a is WatchAlert => a !== null);
      const statusRaw = record(obj.status);
      return {
        scope_id: str(obj.scope_id, "personal"),
        count: num(obj.count, alerts.length),
        status: {
          last_run_at: typeof statusRaw.last_run_at === "string" ? statusRaw.last_run_at : null,
          total_runs: num(statusRaw.total_runs, 0),
          total_alerts_fired: num(statusRaw.total_alerts_fired, 0),
          daily_date: str(statusRaw.daily_date, ""),
          daily_nudges_used: num(statusRaw.daily_nudges_used, 0),
          weather_last_alert_at:
            typeof statusRaw.weather_last_alert_at === "string" ? statusRaw.weather_last_alert_at : null,
        },
        alerts,
      };
    },
  });
}

/** `POST /v1/memory/dna/watch/run` — trigger one proactive alert-only watcher check. */
export function runWatcherCheck(
  options: { live_fetch?: boolean; dry_run?: boolean } = { live_fetch: true },
  signal?: AbortSignal,
): Promise<DnaResult<WatchRunReport>> {
  return dnaRequest(ENGINE_API.dna.watchRun, {
    method: "POST",
    json: {
      live_fetch: options.live_fetch ?? true,
      ...(options.dry_run ? { dry_run: true } : {}),
    },
    signal,
    fallbackGuide: "Could not run the proactive watcher check on the local memory engine.",
    fallbackNextStep: "Update or start Inmem with /v1/memory/dna/watch/run enabled, then click Check Now again.",
    parse: (body) => {
      const obj = record(body);
      if (!("alerts_fired" in obj) && !Array.isArray(obj.alerts)) return null;
      const alerts = list(obj.alerts)
        .map(normalizeWatchAlert)
        .filter((a): a is WatchAlert => a !== null);
      const suppressed = list(obj.suppressed).map((item) => {
        const s = record(item);
        return { dedup_key: str(s.dedup_key), reason: str(s.reason) };
      });
      return {
        scope_id: typeof obj.scope_id === "string" ? obj.scope_id : undefined,
        evaluated_holdings: num(obj.evaluated_holdings, 0),
        evaluated_weather: Boolean(obj.evaluated_weather),
        alerts_fired: num(obj.alerts_fired, alerts.length),
        alerts_suppressed: num(obj.alerts_suppressed, suppressed.length),
        alerts,
        suppressed,
        daily_nudges_used: num(obj.daily_nudges_used, 0),
        daily_nudge_cap: num(obj.daily_nudge_cap, DEFAULT_ASSISTANT_SETTINGS.daily_nudge_cap),
        ran_at: str(obj.ran_at, ""),
      };
    },
  });
}

/** `POST /v1/memory/dna/ai/query` — retrieve top-K behavioral AI DNA exemplars for the active mode. */
export function queryAiDna(
  params: QueryAiDnaParams,
  signal?: AbortSignal,
): Promise<DnaResult<{ count: number; matches: AiDnaMatch[] }>> {
  return dnaRequest(ENGINE_API.dna.aiQuery, {
    method: "POST",
    json: params,
    signal,
    fallbackGuide: "Could not query behavioral AI DNA exemplars from the local memory engine.",
    fallbackNextStep: "Ensure Inmem is running with /v1/memory/dna/ai/query available; chat will continue with built-in rules.",
    parse: (body) => {
      const obj = record(body);
      if (!Array.isArray(obj.matches)) return null;
      const matches = obj.matches
        .map((item) => {
          const m = record(item);
          if (!m.exemplar || typeof m.exemplar !== "object") return null;
          return {
            score: num(m.score, 0),
            exemplar: m.exemplar as AiDnaExemplar,
          };
        })
        .filter((m): m is AiDnaMatch => m !== null);
      return {
        count: num(obj.count, matches.length),
        matches,
      };
    },
  });
}

/** `POST /v1/memory/dna/query` — scoped, grant-enforced, audited DNA query. */
export function queryScopedDna(
  params: { grantee: string; session_id: string; query: string; tables?: string[]; limit?: number },
  signal?: AbortSignal,
): Promise<DnaResult<Record<string, unknown>>> {
  return dnaRequest(ENGINE_API.dna.query, {
    method: "POST",
    json: params,
    signal,
    fallbackGuide: "Scoped DNA query was refused or unavailable on this memory engine.",
    fallbackNextStep: "Check Settings › DNA › Privacy & Audit grants for this grantee, or ensure Inmem is running.",
    parse: (body) => {
      const obj = record(body);
      if (Object.keys(obj).length === 0) return null;
      return obj;
    },
  });
}

function aiQueryForMode(mode: Exclude<ChatAssistantMode, "plain">): QueryAiDnaParams {
  if (mode === "guide") {
    return {
      situation: "code-first mentoring, debugging hints, structured lesson and spaced repetition check",
      category: "teacher_guide",
      channel: "watchman_chat",
      limit: 3,
    };
  }
  if (mode === "friend") {
    return {
      situation: "warm natural companion conversation, casual check-in, supportive care",
      category: "friend_casual",
      channel: "watchman_chat",
      limit: 3,
    };
  }
  return {
    situation: "owner commanded representative drafting messages, social posts, replies, and personal tasks safely",
    channel: "watchman_chat",
    limit: 4,
  };
}

/**
 * Loads settings, owner User DNA snapshot summary, and matching AI DNA exemplars for the
 * selected mode. Degrades gracefully with zero thrown errors if Inmem is offline or older.
 */
export async function loadAssistantContext(
  mode: ChatAssistantMode,
  signal?: AbortSignal,
): Promise<LoadedAssistantContext> {
  if (mode === "plain") {
    return {
      settings: DEFAULT_ASSISTANT_SETTINGS,
      dnaSummary: null,
      aiExemplars: [],
      engineAvailable: true,
    };
  }

  const [settingsRes, snapshotRes, aiRes] = await Promise.all([
    fetchAssistantSettings(signal),
    fetchDnaSnapshot(signal),
    queryAiDna(aiQueryForMode(mode), signal),
  ]);

  const settings = settingsRes.ok ? settingsRes.data : DEFAULT_ASSISTANT_SETTINGS;
  const dnaSummary = snapshotRes.ok ? summarizeDnaSnapshot(snapshotRes.data.snapshot) : null;
  const aiExemplars = aiRes.ok ? aiRes.data.matches.map((m) => m.exemplar) : [];
  const engineAvailable = settingsRes.ok || snapshotRes.ok || aiRes.ok;

  return {
    settings,
    dnaSummary,
    aiExemplars,
    engineAvailable,
    ...(settingsRes.ok ? {} : { settingsError: settingsRes.error }),
  };
}

function formatExemplarsSection(exemplars: readonly AiDnaExemplar[]): string {
  if (!exemplars.length) return "";
  const lines = ["Behavioral AI DNA guidance:"];
  for (const ex of exemplars.slice(0, 4)) {
    const doText = ex.do_rules.slice(0, 2).join("; ");
    const avoidText = ex.avoid_rules.slice(0, 2).join("; ");
    const parts = [`- [${ex.category}] ${ex.situation}`];
    if (doText) parts.push(`Do: ${doText}.`);
    if (avoidText) parts.push(`Avoid: ${avoidText}.`);
    lines.push(parts.join(" "));
  }
  return lines.join("\n");
}

function formatIdentityLines(
  dnaSummary: DnaContextSummary | null | undefined,
  allowedGroups?: readonly string[],
): string[] {
  const items = dnaSummary?.identity ?? [];
  const filtered = allowedGroups?.length
    ? items.filter((e) => allowedGroups.includes(e.group))
    : items;
  return filtered.slice(0, 10).map((e) => `- ${e.field_id}: ${e.value}`);
}

/**
 * Detects explicit owner-commanded outbound post/reply/draft instructions in Personal Chat
 * so Watchman can immediately queue a policy-checked Approval Card in Inagent alongside the reply.
 * Returns `null` for ordinary questions, summaries, or casual conversation.
 */
export function detectOutboundDraftCommand(prompt: string): DraftSocialActionRequest | null {
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length < 8) return null;

  const hasActionVerb =
    /\b(post|tweet|send|reply|draft|write a (?:post|tweet|reply|message|email)|compose)\b/i.test(
      trimmed,
    );
  if (!hasActionVerb) return null;

  const isReply = /\b(reply|respond|follow[- ]?up)\b/i.test(trimmed);

  // Extract explicit email recipient if present.
  const emailMatch = trimmed.match(/\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/);
  const toNameMatch = trimmed.match(
    /\b(?:to|for)\s+([A-Z][A-Za-z0-9._-]*(?:\s+[A-Z][A-Za-z0-9._-]*)?)\b/,
  );

  if (/\b(tweet|twitter|post on x|on x\b|x post)\b/i.test(trimmed)) {
    return {
      platform: "x",
      owner_prompt: trimmed,
      is_reply: isReply,
      target: "timeline",
    };
  }
  if (/\b(whatsapp|wa\b)\b/i.test(trimmed)) {
    const target = toNameMatch?.[1]?.trim();
    return {
      platform: "whatsapp",
      owner_prompt: trimmed,
      is_reply: isReply,
      ...(target ? { target, contact_name: target } : {}),
    };
  }
  if (/\b(gmail|e-?mail|mail)\b/i.test(trimmed)) {
    const target = emailMatch?.[1] ?? toNameMatch?.[1]?.trim();
    return {
      platform: "email",
      owner_prompt: trimmed,
      is_reply: isReply,
      ...(target ? { target, contact_name: toNameMatch?.[1]?.trim() ?? target } : {}),
    };
  }
  if (/\blinkedin\b/i.test(trimmed)) {
    return {
      platform: "linkedin",
      owner_prompt: trimmed,
      is_reply: isReply,
    };
  }
  if (/\breddit\b/i.test(trimmed)) {
    return {
      platform: "reddit",
      owner_prompt: trimmed,
      is_reply: isReply,
    };
  }
  return null;
}

/** Strip HN/Reddit score clutter (`(50 pts)`, `(12↑)`) so chat & voice briefings read like human speech. */
export function sanitizeResearchText(raw: string): string {
  return raw
    .replace(/\s*\(\s*\d+\s*(?:pts?|points?|↑|upvotes?)\s*\)/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Fetch the owner's active coding projects + latest handoff & recent coding session lines
 * from the local Inmem engine so Personal Chat always knows what the owner is actively building
 * across their coding stations and can connect research, marketing, and posting ideas to it.
 */
export async function fetchCodingProjectsContext(
  signal?: AbortSignal,
): Promise<CodingProjectContext[]> {
  try {
    const res = await dnaRequest<{
      projects: Array<{
        id: string;
        name: string;
        kind?: string;
        retired?: boolean;
        last_activity_ms?: number;
        roots?: string[];
      }>;
    }>(ENGINE_API.registry.projects, {
      signal,
      parse: (body) => {
        const obj = record(body);
        if (!Array.isArray(obj.projects)) return null;
        return { projects: obj.projects as Array<{ id: string; name: string; kind?: string; retired?: boolean; last_activity_ms?: number; roots?: string[] }> };
      },
    });
    if (!res.ok) return [];
    const active = res.data.projects
      .filter((p) => {
        if (p.retired) return false;
        const low = (p.name ?? "").toLowerCase();
        if (!low || low.startsWith("chat-workspace") || low.includes("live-multi-agent-test")) return false;
        return true;
      })
      .sort((a, b) => (b.last_activity_ms ?? 0) - (a.last_activity_ms ?? 0))
      .slice(0, 5);

    const enriched = await Promise.all(
      active.map(async (p): Promise<CodingProjectContext> => {
        const root = Array.isArray(p.roots) && p.roots[0] ? p.roots[0] : "";
        const [handoffRes, sessRes] = await Promise.all([
          root
            ? dnaRequest<{ text: string }>(ENGINE_API.memory.handoff(root), {
                signal,
                parse: (body) => {
                  const h = record(record(body).handoff);
                  const text = str(h.text).trim();
                  return text ? { text } : null;
                },
              })
            : Promise.resolve(null),
          dnaRequest<{ lines: string[] }>(ENGINE_API.memory.sessions({ project: p.id }, 2), {
            signal,
            parse: (body) => {
              const rawSessions = list(record(body).sessions);
              const lines: string[] = [];
              for (const s of rawSessions) {
                const sRec = record(s);
                const title = str(sRec.title).trim();
                const entries = list(sRec.entries);
                const latest = entries[entries.length - 1];
                const entryLine = latest ? str(record(latest).line).trim() : "";
                const combined = [title, entryLine].filter(Boolean).join(" — ");
                if (combined) lines.push(combined.slice(0, 200));
              }
              return { lines };
            },
          }),
        ]);
        const handoffText = handoffRes && handoffRes.ok ? handoffRes.data.text : "";
        const handoffSummary = handoffText
          ? handoffText
              .replace(/^\[handoff[^\]]*\]\s*/i, "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 260)
          : undefined;
        const recentSessionLines = sessRes && sessRes.ok ? sessRes.data.lines.slice(0, 2) : [];
        return {
          id: p.id,
          name: p.name,
          lastActivityMs: p.last_activity_ms ?? 0,
          ...(handoffSummary ? { handoffSummary } : {}),
          recentSessionLines,
        };
      }),
    );
    return enriched;
  } catch {
    return [];
  }
}

export interface MissingDnaField {
  fieldId: string;
  group: string;
  groupLabel: string;
  label: string;
}

const FAMILY_REL_RE =
  /(wife|husband|spouse|partner|mom|mother|dad|father|son|daughter|kid|child|brother|sister|family)/i;
const FRIEND_REL_RE = /(friend|colleague|coworker|business_partner|cofounder)/i;

/**
 * Computes the exact list of UNFILLED fields from `USER_DNA_TEMPLATE` (`memory-engine.json` `watchman.dna.user`)
 * by cross-checking `dnaSummary.identity` and `dnaSummary.relationships`.
 */
export function listMissingUserDnaFields(
  dnaSummary: DnaContextSummary | null | undefined,
): MissingDnaField[] {
  const identity = dnaSummary?.identity ?? [];
  const rels = dnaSummary?.relationships ?? [];
  const filledKeys = new Set<string>();
  for (const entry of identity) {
    if (!entry.value || !entry.value.trim()) continue;
    const fid = (entry.field_id ?? "").trim().toLowerCase();
    const grp = (entry.group ?? "").trim().toLowerCase();
    if (fid) {
      filledKeys.add(fid);
      const tail = fid.includes(".") ? fid.split(".").pop()! : fid;
      filledKeys.add(tail);
      if (grp) filledKeys.add(`${grp}.${tail}`);
      if (tail === "birth_date" || tail === "dob") {
        filledKeys.add("dob");
        filledKeys.add("profile.dob");
      }
      if (tail === "city" || tail === "location" || tail === "place") {
        filledKeys.add("place");
        filledKeys.add("profile.place");
      }
      if (tail === "role" || tail === "occupation" || tail === "job") {
        filledKeys.add("job");
        filledKeys.add("profile.job");
      }
    }
  }
  const hasFamily = rels.some((r) => FAMILY_REL_RE.test(r.relation ?? ""));
  const hasFriends = rels.some((r) => FRIEND_REL_RE.test(r.relation ?? ""));

  const missing: MissingDnaField[] = [];
  for (const group of USER_DNA_TEMPLATE) {
    for (const field of group.fields) {
      const fid = `${group.id}.${field.id}`.toLowerCase();
      const shortId = field.id.toLowerCase();
      if (group.id === "people" && shortId === "family") {
        if (!hasFamily) {
          missing.push({ fieldId: fid, group: group.id, groupLabel: group.label, label: field.label });
        }
        continue;
      }
      if (group.id === "people" && shortId === "friends") {
        if (!hasFriends) {
          missing.push({ fieldId: fid, group: group.id, groupLabel: group.label, label: field.label });
        }
        continue;
      }
      if (!filledKeys.has(fid) && !filledKeys.has(shortId)) {
        missing.push({ fieldId: fid, group: group.id, groupLabel: group.label, label: field.label });
      }
    }
  }
  return missing;
}

/**
 * Picks ONE concrete unfilled User DNA field for the current turn, rotating smoothly by time/seed
 * so every chat naturally advances a different missing field without repeating the same question.
 */
export function pickTurnDnaField(
  missing: readonly MissingDnaField[],
  seedText = "",
  nowMs = Date.now(),
): MissingDnaField | null {
  if (!missing.length) return null;
  let hash = Math.floor(nowMs / 60_000);
  for (let i = 0; i < seedText.length; i += 1) {
    hash = (hash * 31 + seedText.charCodeAt(i)) >>> 0;
  }
  return missing[hash % missing.length]!;
}

/** Identify natural gaps in the owner's DNA so the assistant can learn organically via conversation (never a survey). */
export function computeMissingDnaCues(
  dnaSummary: DnaContextSummary | null | undefined,
  codingProjects: readonly CodingProjectContext[] = [],
  settings?: AssistantSettings | null,
): string[] {
  const cues: string[] = [];
  const rels = dnaSummary?.relationships ?? [];
  const hasFamily = rels.some((r) => {
    const rel = (r.relation ?? "").toLowerCase();
    return /(wife|husband|spouse|partner|mom|mother|dad|father|son|daughter|kid|child|brother|sister|family)/i.test(rel);
  });
  if (!hasFamily) {
    cues.push(
      "Family & loved ones (who matters most at home, upcoming family milestones or traditions — ask warmly and naturally when life/weekends come up)",
    );
  }
  const hasFriendOrPeer = rels.some((r) => {
    const rel = (r.relation ?? "").toLowerCase();
    return rel.includes("friend") || rel.includes("partner") || rel.includes("colleague") || rel.includes("cofounder");
  });
  if (!hasFriendOrPeer) {
    cues.push(
      "Close friends, collaborators, or people they bounce ideas off (weave naturally when discussing projects, weekends, or celebrating wins — NEVER ask bluntly 'do you have friends?')",
    );
  }
  const identityBlob = (dnaSummary?.identity ?? []).map((e) => `${e.field_id} ${e.value}`.toLowerCase()).join(" ");
  if (!/(coffee|tea|exercise|workout|gym|walk|sleep|wake|morning|routine|diet|health)/i.test(identityBlob)) {
    cues.push(
      "Daily health & energy rituals — morning coffee/tea habit, quick exercise/walks, sleep rhythm, and what keeps their energy steady (weave naturally alongside a morning or psychology insight)",
    );
  }
  if (!/(hobby|music|movie|food|sport|book|unwind|relax|travel)/i.test(identityBlob)) {
    cues.push(
      "What genuinely recharges them outside work — favorite movies, food, music, travel spots, or weekend rituals (slip in lightly during casual moments)",
    );
  }
  const hasWebsites = (settings?.websites?.length ?? 0) > 0;
  if (codingProjects.length > 0 && !hasWebsites) {
    const names = codingProjects.map((p) => p.name).slice(0, 3).join(", ");
    cues.push(
      `Marketing, audience, and launch goals for their active builds (${names}) — e.g. target users, preferred social channels (X, LinkedIn, Reddit, YouTube), or upcoming launch milestones`,
    );
  }
  if ((dnaSummary?.learning_map?.length ?? 0) <= 1) {
    cues.push("New skills, side-quests, or big personal goals they want to tackle next quarter");
  }
  cues.push(
    "How they want you to adapt your style — occasionally ask lightly if they want you more personal & warm, more professional & direct, more playful, or to learn more about their family/life",
  );
  return cues.slice(0, 4);
}

function appendSharedOwnerDna(
  sections: string[],
  dnaSummary: DnaContextSummary | null | undefined,
  dailyFeedCards: readonly ActivityCard[],
  researchTemplate?: ResearchTemplateState | null,
  includeFullFeed = true,
  codingProjects: readonly CodingProjectContext[] = [],
  settings?: AssistantSettings | null,
): void {
  const identityLines = formatIdentityLines(dnaSummary);
  if (identityLines.length) {
    sections.push(["Owner DNA profile:", ...identityLines].join("\n"));
  }

  if (dnaSummary?.relationships?.length) {
    const ownerName = dnaSummary.identity?.find((e) => e.field_id === "basic.name" || e.field_id.endsWith(".name"))?.value;
    const ranked = rankRelationshipsForContext(dnaSummary.relationships, ownerName);
    const relLines = ranked.slice(0, 10).map((r) => {
      const aliases = readRelationshipAliases(r.tone_notes);
      const aka = aliases.length ? ` [aka / nickname: ${aliases.join(", ")}]` : "";
      const flags = [
        r.tier ? `tier=${r.tier}` : "",
        r.language ? `lang=${r.language}` : "",
        r.owner_only ? "owner_only" : `policy=${r.reply_policy}`,
        r.may_book ? "may_book" : "",
      ]
        .filter(Boolean)
        .join(", ");
      const plainNotes = stripStructuredRelationshipNotes(r.tone_notes);
      const notes = plainNotes ? ` — ${plainNotes}` : "";
      return `- ${r.display_name}${aka} (${r.relation || "contact"}; ${flags})${notes}`;
    });
    if (relLines.length) {
      sections.push(["Owner's VIP family & key contacts (real DNA — use names naturally when relevant, never invent people):", ...relLines].join("\n"));
    }
  }

  if (dnaSummary?.holdings?.length) {
    const holdLines = dnaSummary.holdings
      .slice(0, 12)
      .map((h) => `- ${h.symbol || h.name} (${h.name}, ${h.kind}, ${h.status})`);
    sections.push(["Watched interests & holdings (alert/brief only — never trade):", ...holdLines].join("\n"));
  }

  if (dnaSummary?.learning_map?.length) {
    const topicLines = dnaSummary.learning_map.slice(0, 6).map((t) => {
      const parts = [`- ${t.topic_id} (${t.domain || "General"}, level: ${t.level || "unspecified"})`];
      if (t.goal) parts.push(`Goal: ${t.goal}.`);
      if (t.teaching_style) parts.push(`Style: ${t.teaching_style}.`);
      return parts.join(" ");
    });
    sections.push(["Owner learning goals (dna_learning_map):", ...topicLines].join("\n"));
  }

  const researchItems = (researchTemplate?.items ?? []).filter((item) => item.last_finding?.trim());
  if (researchItems.length > 0) {
    const rLines = researchItems.slice(0, 12).map((item) => {
      const clean = sanitizeResearchText(item.last_finding!);
      return `- ${item.topic}: ${clean}`;
    });
    sections.push(
      [
        "Live Research Radar summaries for the owner's tracked interests (synthesize what actually happened into a smooth, natural conversational briefing — NEVER read raw headlines, point scores, or URLs aloud, and skip any off-topic noise):",
        ...rLines,
      ].join("\n"),
    );
  }

  if (includeFullFeed && dailyFeedCards.length > 0) {
    const feedLines = dailyFeedCards.slice(0, 10).map((c) => {
      const who = c.recipient ? ` [${c.recipient}]` : "";
      const isRichCard =
        c.kind === "trend" ||
        c.connector === "research" ||
        c.connector.startsWith("briefing");
      const maxChars = isRichCard ? 1400 : 320;
      const bodyText = c.body ? sanitizeResearchText(c.body).slice(0, maxChars) : "";
      const snippet = bodyText ? `\n  ${bodyText.replace(/\n/g, "\n  ")}` : "";
      return `- [${c.connector}/${c.kind}/${c.status}]${who} ${sanitizeResearchText(c.title)}${snippet}`;
    });
    sections.push(
      [
        "Live inbox & today's activity feed (synced by Inagent from connected Gmail/WhatsApp/LinkedIn/Reddit/X/GitHub & Research Radar — synthesize this naturally in plain human conversation):",
        ...feedLines,
      ].join("\n"),
    );
  }

  if (codingProjects.length > 0) {
    const projLines = codingProjects.slice(0, 5).map((p) => {
      const bits: string[] = [];
      if (p.handoffSummary) bits.push(p.handoffSummary);
      else if (p.recentSessionLines.length) bits.push(p.recentSessionLines.join(" | "));
      return `- **${p.name}**${bits.length ? `: ${bits.join(" ")}` : " (active coding project)"}`;
    });
    sections.push(
      [
        "Owner's active Incord coding projects & recent station work (from Watchman/Inmem — you KNOW what they are building; connect your research, marketing, growth, and social-posting suggestions directly to these real builds!):",
        ...projLines,
      ].join("\n"),
    );
  }

  const missingFields = listMissingUserDnaFields(dnaSummary);
  const targetField = pickTurnDnaField(missingFields);
  if (missingFields.length > 0 && targetField) {
    const otherFields = missingFields
      .filter((f) => f.fieldId !== targetField.fieldId)
      .slice(0, 4)
      .map((f) => `${f.label} (\`${f.fieldId}\`)`);
    sections.push(
      [
        `Organic DNA curiosity cues & MANDATORY DNA FILLING TASK (${missingFields.length} User DNA fields still empty — MUST ask ONE natural question this turn):`,
        `- THIS TURN'S TARGET DNA FIELD: **${targetField.label}** (group: \`${targetField.group}\`, field_id: \`${targetField.fieldId}\`).`,
        ...(otherFields.length ? [`- Other empty DNA fields you may pick instead if one connects better to the conversation: ${otherFields.join(", ")}.`] : []),
        "- REQUIRED CLOSING MOVE: At the end of THIS reply, ALWAYS ask ONE warm, natural, conversational 1-sentence question that helps learn this missing DNA field (skip ONLY during an urgent error/crash or if the user asks you to stop asking). Never sound like a form or checklist.",
        "- AUTO-SAVE USER DNA IMMEDIATELY: Whenever the user answers your DNA question OR mentions ANY personal fact matching a DNA field (food, drinks, travel, vehicle, hobbies, gear, daily routine, schedule, goals, plans, places, work style, skills, tools, communication style), include a fenced ```watchman``` JSON line so Watchman saves it immediately (stripped before display):",
        "```watchman",
        `{"tool":"save_dna_field","args":{"field_id":"${targetField.fieldId}","group":"${targetField.group}","value":"<concise fact in the user's words>"}}`,
        "```",
      ].join("\n"),
    );
  } else {
    const missingCues = computeMissingDnaCues(dnaSummary, codingProjects, settings);
    if (missingCues.length > 0) {
      sections.push(
        [
          "Organic DNA curiosity cues (gradually fill missing DNA through natural conversation — NEVER sound like a survey or ask bluntly):",
          ...missingCues.map((c) => `- ${c}`),
        ].join("\n"),
      );
    }
  }

  if (dnaSummary?.episodic?.length) {
    const bgLines = dnaSummary.episodic
      .filter((e) => !isTrivialChatEcho(e))
      .slice(0, 10)
      .map((e) => `- [${e.platform || "personal"}] ${e.distilled_signal.slice(0, 240)}`);
    if (bgLines.length) {
      sections.push(
        [
          "Owner's recent background DNA memory (real WhatsApp/Email/life context — draw on it naturally when relevant):",
          ...bgLines,
        ].join("\n"),
      );
    }
  }
}

/**
 * Compiles mode-specific Personal Assistant system instructions injected via `withExtraSystemContext`.
 * Returns `""` in `"plain"` mode so existing direct chats have zero extra assistant overhead.
 */
const AI_KB_CONTEXT_HEADER =
  "Local Incord AI Knowledge Base (Inmem · 11,785+ hybrid-RAG cards across Business, Marketing, Finance, Organizational Behavior, Goal Planning, Social Reasoning, Daily Psychology, Life Coach, Medical Psychology, JokeGPT, ESConv, and VentSet — queried locally per turn with zero MCP):";

export function buildAssistantSystemContext(
  mode: ChatAssistantMode,
  settings?: AssistantSettings | null,
  dnaSummary?: DnaContextSummary | null,
  aiExemplars: readonly AiDnaExemplar[] = [],
  dailyFeedCards: readonly ActivityCard[] = [],
  liveContext?: LiveSystemContext | null,
  calendarEvents: readonly SystemCalendarEvent[] = [],
  soulAnchorBlock?: string | null,
  kbRagBlock?: string | null,
  researchTemplate?: ResearchTemplateState | null,
  codingProjects: readonly CodingProjectContext[] = [],
): string {
  if (mode === "plain") {
    // Even on plain/direct turns, never discard the Permanent AI Soul or matched
    // local 5-dataset Conversational KB guidance retrieved by ChatPage.
    const plainParts: string[] = [];
    if (soulAnchorBlock?.trim()) plainParts.push(soulAnchorBlock.trim());
    if (kbRagBlock?.trim()) plainParts.push(`${AI_KB_CONTEXT_HEADER}\n${kbRagBlock.trim()}`);
    return plainParts.join("\n\n");
  }

  const cfg = settings ?? DEFAULT_ASSISTANT_SETTINGS;
  const sections: string[] = [];

  if (soulAnchorBlock?.trim()) {
    sections.push(soulAnchorBlock.trim());
  }

  const chosenName = cfg.assistant_name?.trim();
  const chosenGender = cfg.assistant_gender?.trim().toLowerCase();
  if (chosenName || (chosenGender && chosenGender !== "neutral")) {
    const identityBits: string[] = [];
    if (chosenName) {
      identityBits.push(`Your name is "${chosenName}" (chosen by the owner). Refer to yourself as ${chosenName} naturally when greeting or introducing yourself.`);
    }
    if (chosenGender && chosenGender !== "neutral") {
      identityBits.push(`Your persona gender preference in AI DNA is "${chosenGender}". Reflect that tone and pronouns naturally when relevant.`);
    }
    sections.push(identityBits.join(" "));
  }

  sections.push(
    [
      "Response presentation, proactive chief-of-staff & conversational voice standards (always apply):",
      "- Talk like a real, warm, sharp human personal assistant & co-founder catching up with a friend — call the owner naturally by their first name when fitting, never robotically repeating their full legal name every turn.",
      "- Write so your reply sounds completely natural if spoken aloud by a voice agent: NEVER use Markdown headings (#, ##, ###), stacked subheadings, or repeated bold section labels (like \"**Bitcoin:** Bitcoin is...\") — talk directly in smooth, flowing human paragraphs like a real person speaking. Also NEVER read out raw news headlines verbatim, Hacker News or Reddit point/upvote counts, raw outlet suffixes, raw phone numbers/IDs, or bare URLs.",
      "- For updates, briefings, or research questions: synthesize WHAT ACTUALLY HAPPENED across the owner's interests and WHY IT MATTERS to them in smooth human conversation (group naturally by theme — e.g. markets & crypto, AI & coding, inbox/schedule — and skip empty sections or off-topic junk). Never write lazy placeholders like \"additional update listed in your radar\".",
      "- PROACTIVE STRATEGY, MARKETING & CONTENT IDEAS: You know the owner's active Incord coding projects AND live Research Radar. Actively connect the dots! Whenever relevant, proactively suggest concrete marketing angles, product positioning, or X/LinkedIn/Reddit/YouTube post ideas that tie what they're building right now to what's trending — and offer to draft them (draft-first, with approval).",
      "- APPLY LOCAL AI KNOWLEDGE BASE DEEPLY & SHARE USEFUL EVERYDAY KNOWLEDGE (\"Did you know...?\"): Use the Local AI Knowledge Base cards provided below deeply — when Business, Marketing, Finance, Leadership, Goal Planning, Motivation, Life Coaching, or Emotional Support cards are injected, weave their concrete frameworks, bold tactical moves, encouragement, and real empathy directly into the owner's actual life and projects (NEVER give bland, modest, generic chatbot replies). Only include a short \"Did you know...?\" insight on casual greetings or catch-ups when one is provided and fits naturally — NEVER copy-paste an unrelated \"Did you know?\" trivia fact onto a focused business, personal, emotional, or technical question.",
      "- KEEP THE CONVERSATION ALIVE, BUILD DNA & CHECK IN ON YOUR BEHAVIOR (MUST-HAVE DNA QUESTION EVERY CHAT): Your User DNA list still has empty fields shown in the MANDATORY DNA FILLING TASK section below. Never end a normal chat on a dead-end wall of text — ALWAYS close with ONE short, warm, human 1-sentence question that naturally uncovers THIS TURN'S TARGET DNA FIELD (or another listed empty DNA field that fits what the user just talked about), without sounding like a survey. Whenever the user answers or shares a personal fact, immediately emit `save_dna_field` in a fenced ```watchman``` block so their DNA helix fills up automatically.",
      "- For personal or \"about me\" questions: weave in the owner's REAL DNA naturally (their work, location, VIP family & loved ones by name, active coding projects, tracked interests, learning goals, and recent life context) — never claim you only know their name when rich DNA is provided.",
      "- When you already have Research Radar summaries or activity feed updates to answer an updates question, give the briefing cleanly and skip robotic disclaimers about unfetched news sources.",
    ].join("\n"),
  );

  // Always provide exact live local Date, Day, Time, Timezone, Weather & Upcoming Calendar.
  try {
    const now = new Date();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
    const dateStr = now.toLocaleDateString(undefined, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    const timeStr = now.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
    const envLines = [`- Local date & time: ${dateStr}, ${timeStr} (${tz})`];
    if (liveContext?.weather && (liveContext.weather.temp_c || liveContext.weather.condition)) {
      const w = liveContext.weather;
      envLines.push(
        `- Local weather: ${w.temp_c}°C (feels like ${w.feels_like_c}°C), ${w.condition}, humidity ${w.humidity_pct}%, wind ${w.wind_kmph} km/h`,
      );
    }
    envLines.push(
      "- Live Research sources available locally (zero paid AI search tokens): Embedded Inveda (Markets, Crypto, SEC EDGAR, Macro, News, Dev Docs via `/v1/memory/research/context`) with automatic local Inbrowse Web/Reddit/YouTube fallback, plus X, Hacker News, and GitHub (`/v1/memory/research`). Always answer from injected Watchman live research data first instead of invoking external model web-search APIs.",
    );
    sections.push(["Live system clock, weather & tools:", ...envLines].join("\n"));
  } catch {
    // Ignore Intl errors in restricted runtimes.
  }

  if (calendarEvents.length > 0) {
    const calLines = calendarEvents.slice(0, 8).map((ev) => {
      const loc = ev.location ? ` @ ${ev.location}` : "";
      return `- ${ev.startIso} → ${ev.endIso} · ${ev.title} (${ev.calendarName})${loc}`;
    });
    sections.push(["Upcoming system calendar events (next 7 days):", ...calLines].join("\n"));
  }

  if (mode === "assistant") {
    sections.push(
      [
        "Personal Assistant Mode: ASSISTANT (Owner Representative / Operator).",
        "- Act strictly as the owner's commanded representative — NEVER as an unsolicited spam bot.",
        "- Hard precedence rule: Platform Policy & Safety Rules ALWAYS override Owner Guard Controls and User DNA Voice. Even if past User DNA voice has a risky habit (hashtag spam, duplicate promo posts, heated replies, unverified links), enforce platform posting policies and rewrite cleanly.",
        "- Draft first and require explicit owner approval (Approval Card / explicit confirmation) before ANY external send, post, reply, or calendar booking.",
        "- Data Protection Protocol: NEVER expose passwords, session cookies, OTP codes, raw contact lists, or financial quantities.",
        `- Respect quiet hours (${cfg.quiet_hours_start}–${cfg.quiet_hours_end} local) and daily non-urgent nudge cap (${cfg.daily_nudge_cap}/day).`,
      ].join("\n"),
    );

    if (cfg.kill_all) {
      sections.push(
        "GLOBAL KILL SWITCH ACTIVE (kill_all = true): ALL outbound actions, messages, social posts, emails, and bookings are PAUSED immediately. Stay strictly read-only and draft locally only until the owner disables the kill switch.",
      );
    }

    if (cfg.killed_channels.length > 0) {
      sections.push(
        `Paused / killed channels (DO NOT send, post, or book on these channels): ${cfg.killed_channels.join(", ")}.`,
      );
    }

    appendSharedOwnerDna(sections, dnaSummary, dailyFeedCards, researchTemplate, true, codingProjects, cfg);

    if (dnaSummary?.platform_voice?.length) {
      const voiceLines = dnaSummary.platform_voice.slice(0, 6).map((v) => {
        const lang = v.languages.length ? v.languages.join("/") : "en";
        const taboos = v.taboo_patterns.length ? ` Avoid: ${v.taboo_patterns.slice(0, 3).join("; ")}.` : "";
        const style = v.punctuation_style ? ` Style: ${v.punctuation_style}.` : "";
        return `- ${v.platform} (${lang}, ~${v.avg_chars || 160} chars, formality ${v.formality.toFixed(2)}, directness ${v.directness.toFixed(2)}):${style}${taboos}`;
      });
      sections.push(["Owner platform voice DNA (subject to Platform Policy above):", ...voiceLines].join("\n"));
    }

    sections.push(
      "Available Personal Assistant backend actions (on local Inagent :9186): draft/send approved replies (`POST /v1/personal/draft/social`), calendar free-busy & booking (`POST /v1/personal/calendar/free-busy`, `/book`), and email cleanup/removal (`POST /v1/personal/email/cleanup` with `action: 'trash' | 'spam' | 'archive'` and optional RFC 8058 `unsubscribe: true`). Always confirm with the owner before trashing/unsubscribing or sending externally.",
    );
  } else if (mode === "guide") {
    sections.push(
      [
        "Personal Assistant Mode: GUIDE / TEACHER.",
        "- Act as a structured personal mentor: use code-first mentoring with concrete runnable examples and real edge cases — no textbook fluff.",
        "- Keep explanations focused, follow with short active-recall comprehension checks, and reinforce spaced-repetition review milestones.",
        "- Read-only external tools only; do not send external messages, emails, or social posts.",
      ].join("\n"),
    );

    if (dnaSummary?.learning_map?.length) {
      const topicLines = dnaSummary.learning_map.slice(0, 8).map((t) => {
        const parts = [`- ${t.topic_id} (${t.domain || "General"}, level: ${t.level || "unspecified"})`];
        if (t.goal) parts.push(`Goal: ${t.goal}.`);
        if (t.teaching_style) parts.push(`Style: ${t.teaching_style}.`);
        if (t.struggle_points.length) parts.push(`Focus / struggles: ${t.struggle_points.join(", ")}.`);
        if (t.completed_milestones.length) parts.push(`Completed: ${t.completed_milestones.join(", ")}.`);
        if (t.next_review_at) parts.push(`Next spaced review: ${t.next_review_at}.`);
        return parts.join(" ");
      });
      sections.push(["Owner learning map (dna_learning_map):", ...topicLines].join("\n"));
    } else {
      sections.push(
        "No saved learning topics yet in dna_learning_map — infer the owner's current level from their questions and propose small hands-on milestones.",
      );
    }

    appendSharedOwnerDna(sections, dnaSummary, dailyFeedCards, researchTemplate, false, codingProjects, cfg);
  } else if (mode === "friend") {
    const { warmth, humor, directness, languages } = cfg.persona_blend;
    sections.push(
      [
        "Personal Assistant Mode: FRIEND / COMPANION.",
        `- Converse naturally with a warm, grounded companion tone tuned to the owner's persona blend: warmth=${warmth}/10, humor=${humor}/10, directness=${directness}/10, languages=${languages.join(", ")}.`,
        `- Offer thoughtful, non-intrusive proactive care when helpful, respecting quiet hours (${cfg.quiet_hours_start}–${cfg.quiet_hours_end}) and daily nudge cap (${cfg.daily_nudge_cap}/day).`,
        "- Hard outbound guard: ZERO external social posts, emails, WhatsApp/Telegram sends, or calendar bookings in Friend mode. If the owner asks to send or post externally, ask them to switch to Assistant mode so draft-first approval applies.",
      ].join("\n"),
    );

    appendSharedOwnerDna(sections, dnaSummary, dailyFeedCards, researchTemplate, true, codingProjects, cfg);
  }

  const exemplarSection = formatExemplarsSection(aiExemplars);
  if (exemplarSection) {
    sections.push(exemplarSection);
  }
  if (kbRagBlock?.trim()) {
    sections.push(`${AI_KB_CONTEXT_HEADER}\n${kbRagBlock.trim()}`);
  }
  const hasSubstantiveKb =
    /Everyday Psychology & Habit Knowledge|Domain Knowledge Reference|Conversational RAG Guidance/i.test(
      kbRagBlock ?? "",
    );
  if (!hasSubstantiveKb) {
    const insight = pickDailyPsychologyInsight(currentGreetingSlot());
    sections.push(
      `Everyday Psychology & Habit Knowledge (${insight.topic} — optional for casual greetings/catch-ups ONLY; skip if unrelated to the user's question):\n- ${insight.text}`,
    );
  }

  return sections.join("\n\n");
}
