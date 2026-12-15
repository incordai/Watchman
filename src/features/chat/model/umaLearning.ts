// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * UMA AGENT DATA: TOPIC-INDEXED MISTAKES, LESSONS & CALENDAR-SYNCED TODOS
 * Wires Uma's Personal Assistant into the exact same topic-indexed, proactive-push
 * self-improvement loop that coding projects use — data is GIVEN to Uma automatically
 * whenever a user prompt matches a topic (never relying on the agent to remember to search):
 *
 * WRITE PATH (all 3 stores kept in sync with an explicit `topic`, e.g. "paint job"):
 * 1. Agent DNA (`POST /v1/memory/dna/ai/refine`): merges avoid_rules & do_rules under
 *    `id: uma_topic_<topic-slug>` and `category: topic:<topic-slug>` (visible in
 *    Settings › DNA › Agent DNA and retrieved by `POST /v1/memory/dna/ai/query`).
 * 2. Inmem AI KB Tantivy + Topic Index (`POST /v1/memory/dna/ai/kb/ingest`): indexes a
 *    structured card (`source: uma_mistake | uma_lesson | uma_todo`, `topic`, `tags`,
 *    `topic_links`) into Tantivy BM25 for sub-20ms topic retrieval.
 * 3. Personal DNA Identity (`PUT /v1/memory/dna/entry/dna_identity/uma.<kind>:<topic>:<slug>`):
 *    stores `[topic:<topic>] ...` entries for instant deterministic matching + Calendar todos.
 *
 * READ / PROACTIVE PUSH PATH (`buildProactiveUmaTopicContext`):
 * Runs automatically on EVERY Personal Chat turn in `chatReply.ts` BEFORE the LLM
 * responds. Matches the turn's message against the topic index (Agent DNA + AI KB +
 * Personal DNA `[topic:...]` entries + due-soon todos) and injects matching mistakes,
 * lessons, and open todos directly into Uma's instructions so she NEVER repeats a mistake.
 */

import { invoke } from "@tauri-apps/api/core";
import { ENGINE_API } from "../../../config/engineApi";
import { engineJson } from "../../memory/model/memoryEngine";
import {
  fetchDnaSnapshot,
  queryAiKb,
  refineAiDna,
  type AiDnaExemplar,
  type AiKbMatch,
  type DnaIdentityEntry,
} from "../../dna/model/dnaEngine";
import { listUmaReversals } from "./incuClient";
import { normalizeAccentText } from "./accentNormalizer";

const TOPIC_STOPWORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "to",
  "of",
  "in",
  "on",
  "at",
  "for",
  "with",
  "by",
  "from",
  "as",
  "is",
  "was",
  "are",
  "were",
  "be",
  "been",
  "being",
  "do",
  "did",
  "does",
  "done",
  "not",
  "no",
  "never",
  "always",
  "please",
  "can",
  "could",
  "would",
  "should",
  "will",
  "just",
  "this",
  "that",
  "these",
  "those",
  "my",
  "your",
  "our",
  "his",
  "her",
  "its",
  "me",
  "you",
  "we",
  "they",
  "it",
  "i",
  "about",
  "into",
  "onto",
  "over",
  "under",
  "when",
  "while",
  "how",
  "what",
  "why",
  "where",
  "who",
  "made",
  "make",
  "making",
  "create",
  "created",
  "creating",
  "used",
  "using",
  "tried",
  "trying",
  "gave",
  "give",
  "went",
  "failed",
  "messy",
  "poor",
  "bad",
  "good",
  "wrong",
  "mistake",
  "lesson",
  "todo",
  "remember",
  "remind",
  "again",
  "next",
  "time",
  "same",
  "user",
  "agent",
  "uma",
]);

function slugPart(text: string, maxLen = 32): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen);
}

/** Extract meaningful lowercase tokens (>= 3 chars, stopwords removed, multi-accent normalized) for topic matching. */
export function extractTopicTokens(text: string): string[] {
  const raw = normalizeAccentText(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !TOPIC_STOPWORDS.has(w));
  return Array.from(new Set(raw));
}

/** Normalize an explicit topic or auto-derive a concise 2-4 word topic from fallback text (accent-tolerant). */
export function normalizeUmaTopic(
  rawTopic?: string,
  fallbackText?: string,
): { label: string; slug: string; tokens: string[] } {
  const cleaned = normalizeAccentText(rawTopic || "")
    .replace(/^topic\s*:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  if (cleaned) {
    const slug = slugPart(cleaned, 36) || "general";
    const tokens = extractTopicTokens(cleaned);
    return {
      label: cleaned.toLowerCase(),
      slug,
      tokens: tokens.length ? tokens : [slug],
    };
  }
  const derivedTokens = extractTopicTokens(fallbackText || "").slice(0, 4);
  if (derivedTokens.length > 0) {
    const label = derivedTokens.join(" ");
    return {
      label,
      slug: slugPart(label, 36) || "general",
      tokens: derivedTokens,
    };
  }
  return { label: "general", slug: "general", tokens: ["general"] };
}

function topicEntryId(prefix: string, topicSlug: string, text: string): string {
  const item = slugPart(text, 28) || Date.now().toString(36);
  return `${prefix}:${topicSlug}:${item}`;
}

function parseTopicTag(value: string, fieldId: string): { topic: string; body: string } {
  const m = value.match(/^\[topic:([^\]]+)\]\s*([\s\S]*)$/i);
  if (m) {
    return { topic: m[1]!.trim().toLowerCase(), body: m[2]!.trim() };
  }
  // Fallback: extract topic slug from `uma.<kind>:<topic-slug>:<item-slug>`
  const parts = fieldId.split(":");
  if (parts.length >= 3 && parts[1]) {
    return { topic: parts[1].replace(/-/g, " "), body: value.trim() };
  }
  return { topic: "general", body: value.trim() };
}

function tokensOverlap(queryTokens: readonly string[], candidateTokens: readonly string[]): number {
  if (!queryTokens.length || !candidateTokens.length) return 0;
  let hits = 0;
  for (const qt of queryTokens) {
    const matched = candidateTokens.some((ct) => {
      if (ct === qt) return true;
      // Prefix / stem match for words >= 4 chars (e.g. "paint" <-> "painting", "sketch" <-> "sketching")
      if (qt.length >= 4 && ct.length >= 4 && (ct.startsWith(qt) || qt.startsWith(ct))) {
        return true;
      }
      return false;
    });
    if (matched) hits += 1;
  }
  return hits;
}

async function putPersonalDnaEntry(
  fieldId: string,
  group: string,
  value: string,
  signal?: AbortSignal,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await engineJson(`/v1/memory/dna/entry/dna_identity/${encodeURIComponent(fieldId)}?owner_override=true`, {
    method: "PUT",
    json: {
      field_id: fieldId,
      group,
      value: value.slice(0, 600),
      confidence: 0.98,
      locked_by_owner: false,
      sources: [{ kind: "assistant_chat", ref: "uma_agent_memory", at: nowIso }],
      created_at: nowIso,
      updated_at: nowIso,
      owner_override: true,
    },
    signal,
    timeoutMs: 6_000,
  });
}

async function ingestUmaTopicKbCard(
  card: {
    id: string;
    source: "uma_mistake" | "uma_lesson" | "uma_todo";
    topic: string;
    topicSlug: string;
    topicTokens: string[];
    strategy: string;
    situation: string;
    guidance: string;
    exampleReply?: string;
  },
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    await engineJson(ENGINE_API.dna.aiKbIngest, {
      method: "POST",
      json: {
        reload_pack: false,
        cards: [
          {
            id: card.id,
            source: card.source,
            topic: card.topic,
            emotion: "focused",
            strategy: card.strategy,
            situation: card.situation.slice(0, 320),
            guidance: card.guidance.slice(0, 500),
            example_reply: (card.exampleReply || "").slice(0, 300),
            tags: Array.from(new Set(["uma", card.source, card.topicSlug, ...card.topicTokens])),
            topic_links: Array.from(new Set([card.topic, card.topicSlug])),
          },
        ],
      },
      signal,
      timeoutMs: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

export async function recordUmaMistake(args: {
  mistake: string;
  topic?: string;
  avoidRule?: string;
  correctBehavior?: string;
  situation?: string;
  category?: string;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; topic: string; detail: string }> {
  const mistake = args.mistake.trim();
  if (!mistake) return { ok: false, topic: "", detail: "record_mistake requires 'mistake'." };
  const topic = normalizeUmaTopic(args.topic || args.category, `${args.situation || ""} ${mistake}`);
  const avoid = (args.avoidRule || `Never repeat: ${mistake}`).trim();
  const doRule = args.correctBehavior?.trim();
  const category = `topic:${topic.slug}`;
  const situation = `Topic: ${topic.label}. ${(args.situation || mistake).trim()}`.slice(0, 220);

  const entryText = doRule
    ? `[topic:${topic.label}] Mistake: ${mistake} | Avoid: ${avoid} | Fix: ${doRule}`
    : `[topic:${topic.label}] Mistake: ${mistake} | Avoid: ${avoid}`;
  const fieldId = topicEntryId("uma.mistake", topic.slug, mistake);

  const [refined] = await Promise.all([
    refineAiDna({
      id: `uma_topic_${topic.slug.replace(/-/g, "_")}`,
      category,
      situation,
      persona_role: "assistant",
      channel: "chat",
      add_avoid_rules: [`[${topic.label}] ${avoid}`],
      ...(doRule ? { add_do_rules: [`[${topic.label}] ${doRule}`] } : {}),
    }),
    putPersonalDnaEntry(fieldId, "agent_mistakes", entryText, args.signal).catch(() => undefined),
    ingestUmaTopicKbCard(
      {
        id: `uma-mistake-${topic.slug}-${slugPart(mistake, 24) || "item"}`,
        source: "uma_mistake",
        topic: topic.label,
        topicSlug: topic.slug,
        topicTokens: topic.tokens,
        strategy: "avoid_mistake",
        situation,
        guidance: doRule
          ? `[TOPIC: ${topic.label}] MISTAKE (NEVER REPEAT): ${avoid} | DO INSTEAD: ${doRule}`
          : `[TOPIC: ${topic.label}] MISTAKE (NEVER REPEAT): ${avoid}`,
        exampleReply: doRule || "",
      },
      args.signal,
    ),
  ]);

  if (!refined.ok) {
    return {
      ok: true,
      topic: topic.label,
      detail: `Saved mistake under topic "${topic.label}" in personal topic index (Agent DNA refine returned: ${refined.error}).`,
    };
  }
  return {
    ok: true,
    topic: topic.label,
    detail: `Indexed mistake under topic "${topic.label}" (${refined.data.exemplar.id}): avoid "${avoid}"${doRule ? `; instead "${doRule}"` : ""}.`,
  };
}

export async function recordUmaLesson(args: {
  lesson: string;
  topic?: string;
  doRule?: string;
  situation?: string;
  category?: string;
  example?: string;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; topic: string; detail: string }> {
  const lesson = args.lesson.trim();
  if (!lesson) return { ok: false, topic: "", detail: "record_lesson requires 'lesson'." };
  const topic = normalizeUmaTopic(args.topic || args.category, `${args.situation || ""} ${lesson}`);
  const doRule = (args.doRule || lesson).trim();
  const category = `topic:${topic.slug}`;
  const situation = `Topic: ${topic.label}. ${(args.situation || lesson).trim()}`.slice(0, 220);
  const example = args.example?.trim();

  const entryText = `[topic:${topic.label}] Lesson: ${doRule}`;
  const fieldId = topicEntryId("uma.lesson", topic.slug, lesson);

  const [refined] = await Promise.all([
    refineAiDna({
      id: `uma_topic_${topic.slug.replace(/-/g, "_")}`,
      category,
      situation,
      persona_role: "assistant",
      channel: "chat",
      add_do_rules: [`[${topic.label}] ${doRule}`],
      ...(example ? { add_example_responses: [example] } : {}),
    }),
    putPersonalDnaEntry(fieldId, "agent_lessons", entryText, args.signal).catch(() => undefined),
    ingestUmaTopicKbCard(
      {
        id: `uma-lesson-${topic.slug}-${slugPart(lesson, 24) || "item"}`,
        source: "uma_lesson",
        topic: topic.label,
        topicSlug: topic.slug,
        topicTokens: topic.tokens,
        strategy: "apply_lesson",
        situation,
        guidance: `[TOPIC: ${topic.label}] LESSON (FOLLOW): ${doRule}`,
        exampleReply: example || "",
      },
      args.signal,
    ),
  ]);

  if (!refined.ok) {
    return {
      ok: true,
      topic: topic.label,
      detail: `Saved lesson under topic "${topic.label}" in personal topic index (Agent DNA refine returned: ${refined.error}).`,
    };
  }
  return {
    ok: true,
    topic: topic.label,
    detail: `Indexed lesson under topic "${topic.label}" (${refined.data.exemplar.id}): "${doRule}".`,
  };
}

export async function recordUmaTodo(args: {
  title: string;
  topic?: string;
  dueIso?: string;
  remindMinutesBefore?: number;
  notes?: string;
  addToCalendar?: boolean;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; topic: string; calendarAdded: boolean; detail: string }> {
  const title = args.title.trim();
  if (!title) return { ok: false, topic: "", calendarAdded: false, detail: "record_todo requires 'title'." };
  const topic = normalizeUmaTopic(args.topic, `${title} ${args.notes || ""}`);
  const dueIso = args.dueIso?.trim() || "";
  const remindMins =
    typeof args.remindMinutesBefore === "number" && Number.isFinite(args.remindMinutesBefore)
      ? Math.max(0, Math.min(1440, Math.round(args.remindMinutesBefore)))
      : 15;
  const notes = args.notes?.trim() || "";

  const summaryValue = [
    `[topic:${topic.label}] [TODO] ${title}`,
    dueIso ? `Due: ${dueIso} (remind ${remindMins}m before)` : "",
    notes ? `Notes: ${notes}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  await Promise.all([
    putPersonalDnaEntry(topicEntryId("uma.todo", topic.slug, title), "plans", summaryValue, args.signal),
    ingestUmaTopicKbCard(
      {
        id: `uma-todo-${topic.slug}-${slugPart(title, 24) || "item"}`,
        source: "uma_todo",
        topic: topic.label,
        topicSlug: topic.slug,
        topicTokens: topic.tokens,
        strategy: "remember_todo",
        situation: `Topic: ${topic.label}. Todo: ${title}`,
        guidance: summaryValue,
        exampleReply: notes,
      },
      args.signal,
    ),
  ]);

  let calendarAdded = false;
  if (dueIso && args.addToCalendar !== false) {
    const startMs = Date.parse(dueIso);
    if (Number.isFinite(startMs)) {
      // Schedule reminder event starting `remindMins` before the due time (min 15m duration)
      // so OS Calendar & Watchman proactively alert the owner before the deadline.
      const eventStart = new Date(startMs - remindMins * 60_000).toISOString();
      const eventEnd = new Date(startMs + 15 * 60_000).toISOString();
      const calNotes = [
        `Uma Reminder [Topic: ${topic.label}] (due at ${dueIso}, ${remindMins} min early alert).`,
        notes,
      ]
        .filter(Boolean)
        .join("\n");
      try {
        await invoke("calendar_create_event", {
          title: `Reminder: ${title}`,
          startIso: eventStart,
          endIso: eventEnd,
          notes: calNotes,
        });
        calendarAdded = true;
      } catch {
        // Calendar permission/bridge unavailable: todo is still saved in Agent DNA / Personal memory.
      }
    }
  }

  return {
    ok: true,
    topic: topic.label,
    calendarAdded,
    detail: calendarAdded
      ? `Indexed todo "${title}" under topic "${topic.label}" and scheduled a Calendar reminder ${remindMins} min before ${dueIso}.`
      : `Indexed todo "${title}" under topic "${topic.label}"${dueIso ? ` (due ${dueIso})` : ""}.`,
  };
}

export interface ProactiveUmaTopicDeps {
  queryAiDna?: (situation: string, signal?: AbortSignal) => Promise<AiDnaExemplar[]>;
  queryAiKb?: (message: string, signal?: AbortSignal) => Promise<AiKbMatch[]>;
  fetchDnaIdentity?: (signal?: AbortSignal) => Promise<DnaIdentityEntry[]>;
  nowMs?: () => number;
}

async function defaultQueryAiDna(situation: string, signal?: AbortSignal): Promise<AiDnaExemplar[]> {
  try {
    const raw = await engineJson(ENGINE_API.dna.aiQuery, {
      method: "POST",
      json: { situation, limit: 5 },
      signal,
      timeoutMs: 1_500,
    });
    const body = (raw && typeof raw === "object" ? raw : null) as
      | { matches?: { score?: number; exemplar?: AiDnaExemplar }[] }
      | null;
    return (body?.matches ?? [])
      .map((m) => m.exemplar)
      .filter((ex): ex is AiDnaExemplar => Boolean(ex && typeof ex === "object"));
  } catch {
    return [];
  }
}

async function defaultQueryAiKb(message: string, signal?: AbortSignal): Promise<AiKbMatch[]> {
  try {
    const res = await queryAiKb(message, {
      top_k: 6,
      live_chat: true,
      use_haru: false,
      signal,
    });
    return res.ok ? res.data.matches : [];
  } catch {
    return [];
  }
}

async function defaultFetchDnaIdentity(signal?: AbortSignal): Promise<DnaIdentityEntry[]> {
  const snap = await fetchDnaSnapshot(signal).catch(() => null);
  return snap?.ok ? snap.data.snapshot.dna_identity : [];
}

function isDueSoonTodo(value: string, nowMs: number): boolean {
  const m = value.match(/Due:\s*([^\s·)]+)/i);
  if (!m?.[1]) return false;
  const dueMs = Date.parse(m[1]);
  if (!Number.isFinite(dueMs)) return false;
  // Surface upcoming todos due within 24h (or up to 2h overdue so user doesn't miss them)
  const delta = dueMs - nowMs;
  return delta >= -2 * 3_600_000 && delta <= 24 * 3_600_000;
}

/**
 * PROACTIVE TOPIC PUSH (GIVEN, NOT SEARCHED):
 * Automatically matches the incoming user message against Uma's topic-indexed
 * Mistakes, Lessons, and Todos across Agent DNA (`ai_dna`), AI KB (`ai_kb` Tantivy),
 * and Personal DNA (`dna_identity`), returning a compact prompt section to inject
 * BEFORE Uma acts. Returns `""` when nothing matches (zero wasted tokens).
 */
export async function buildProactiveUmaTopicContext(
  message: string,
  signal?: AbortSignal,
  deps: ProactiveUmaTopicDeps = {},
): Promise<string> {
  const cleanMsg = message.trim();
  if (cleanMsg.length < 3) return "";
  const queryTokens = extractTopicTokens(cleanMsg);
  if (queryTokens.length === 0) return "";
  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();

  const [aiDnaMatches, kbMatches, dnaRows] = await Promise.all([
    (deps.queryAiDna ?? defaultQueryAiDna)(cleanMsg, signal).catch(() => [] as AiDnaExemplar[]),
    (deps.queryAiKb ?? defaultQueryAiKb)(cleanMsg, signal).catch(() => [] as AiKbMatch[]),
    (deps.fetchDnaIdentity ?? defaultFetchDnaIdentity)(signal).catch(() => [] as DnaIdentityEntry[]),
  ]);

  const lines: string[] = [];
  const seen = new Set<string>();
  const pushLine = (line: string) => {
    const key = line.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!key || seen.has(key) || lines.length >= 10) return;
    seen.add(key);
    lines.push(line);
  };

  // 1. Topic-matched Personal DNA mistakes, lessons & todos (exact topic & stem match + due-soon todos)
  const scoredRows: { score: number; line: string }[] = [];
  for (const row of dnaRows) {
    const isMistake = row.group === "agent_mistakes" || row.field_id.startsWith("uma.mistake:");
    const isLesson = row.group === "agent_lessons" || row.field_id.startsWith("uma.lesson:");
    const isTodo = row.field_id.startsWith("uma.todo:");
    if (!isMistake && !isLesson && !isTodo) continue;

    const { topic, body } = parseTopicTag(row.value, row.field_id);
    const topicTokens = extractTopicTokens(topic);
    const bodyTokens = extractTopicTokens(body);
    const topicHits = tokensOverlap(queryTokens, topicTokens);
    const bodyHits = tokensOverlap(queryTokens, bodyTokens);
    const dueSoon = isTodo && isDueSoonTodo(row.value, nowMs);

    const score = topicHits * 4 + bodyHits + (dueSoon ? 3 : 0);
    if (score <= 0) continue;

    const tag = isMistake
      ? `TOPIC: ${topic} · MISTAKE — NEVER REPEAT`
      : isLesson
        ? `TOPIC: ${topic} · LESSON — FOLLOW`
        : dueSoon
          ? `TOPIC: ${topic} · DUE-SOON TODO`
          : `TOPIC: ${topic} · TODO`;
    scoredRows.push({ score, line: `- [${tag}] ${body}` });
  }
  scoredRows.sort((a, b) => b.score - a.score);
  for (const item of scoredRows.slice(0, 6)) {
    pushLine(item.line);
  }

  // 2. Topic-matched Agent DNA exemplars (`uma_topic_*` or `topic:*` or `owner_refined`)
  for (const ex of aiDnaMatches) {
    const isUmaTopic =
      ex.id.startsWith("uma_topic_") ||
      ex.category.startsWith("topic:") ||
      ex.source === "owner_refined";
    if (!isUmaTopic) continue;
    const topicLabel = ex.category.startsWith("topic:")
      ? ex.category.slice("topic:".length).replace(/-/g, " ")
      : ex.category;
    const exTokens = extractTopicTokens(`${topicLabel} ${ex.situation}`);
    if (tokensOverlap(queryTokens, exTokens) === 0) continue;

    for (const avoid of ex.avoid_rules ?? []) {
      pushLine(`- [TOPIC: ${topicLabel} · MISTAKE — NEVER REPEAT] ${avoid}`);
    }
    for (const rule of ex.do_rules ?? []) {
      pushLine(`- [TOPIC: ${topicLabel} · LESSON — FOLLOW] ${rule}`);
    }
  }

  // 3. Tantivy AI KB Uma mistake / lesson / todo cards
  for (const match of kbMatches) {
    const src = match.card?.source;
    if (src !== "uma_mistake" && src !== "uma_lesson" && src !== "uma_todo") continue;
    const topicLabel = match.card.topic || "general";
    const cardTokens = extractTopicTokens(
      `${topicLabel} ${match.card.situation} ${(match.card.tags ?? []).join(" ")}`,
    );
    if (tokensOverlap(queryTokens, cardTokens) === 0) continue;
    pushLine(`- ${match.card.guidance || `[TOPIC: ${topicLabel}] ${match.card.situation}`}`);
  }

  if (lines.length === 0) return "";
  return [
    "Topic-matched Uma Mistakes, Lessons & Todos (automatically provided for this task — apply BEFORE acting; NEVER repeat a recorded mistake):",
    ...lines,
  ].join("\n");
}

/** Read Uma's saved mistakes, lessons, open todos, and reversible desktop actions. */
export async function listUmaAgentMemory(signal?: AbortSignal): Promise<string> {
  const sections: string[] = [];
  const snap = await fetchDnaSnapshot(signal).catch(() => null);
  const rows = snap?.ok ? snap.data.snapshot.dna_identity : [];

  const mistakes = rows.filter((r) => r.group === "agent_mistakes" || r.field_id.startsWith("uma.mistake:"));
  const lessons = rows.filter((r) => r.group === "agent_lessons" || r.field_id.startsWith("uma.lesson:"));
  const todos = rows.filter((r) => r.field_id.startsWith("uma.todo:"));

  if (mistakes.length) {
    sections.push(
      `Uma Recorded Mistakes by Topic (NEVER repeat):\n${mistakes
        .slice(0, 12)
        .map((m) => `- ${m.value}`)
        .join("\n")}`,
    );
  }
  if (lessons.length) {
    sections.push(
      `Uma Learned Lessons by Topic (ALWAYS follow):\n${lessons
        .slice(0, 12)
        .map((l) => `- ${l.value}`)
        .join("\n")}`,
    );
  }
  if (todos.length) {
    sections.push(
      `Uma Open Todos & Commitments by Topic:\n${todos
        .slice(0, 12)
        .map((t) => `- ${t.value}`)
        .join("\n")}`,
    );
  }
  const reversals = listUmaReversals(5);
  if (reversals.length) {
    sections.push(
      `Recent Reversible Actions (can undo/close/reinstate via computer_undo):\n${reversals
        .map((r, i) => `${i + 1}. [${r.kind}] ${r.label}`)
        .join("\n")}`,
    );
  }
  return sections.length ? sections.join("\n\n") : "Uma Agent Data: no saved mistakes, lessons, todos, or reversible actions yet.";
}
