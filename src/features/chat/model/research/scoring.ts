// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Candidate } from "./fusion";
import type { TopicPlan } from "./topic";
import type { ResearchItem } from "./types";
import { ageDays, ageHours } from "./window";

/*
 * Ranking the fused candidates (fusion.ts) for pipeline.ts, with no model:
 * how well an item matches the topic (relevance), how much its audience
 * responded (`audience`, each adapter's own 0–100 scale), how recent it is
 * inside the window (recency), and whether it names the primary entity at
 * all (grounding). Source-agnostic: it reads only the normalized fields an
 * adapter fills (types.ts). Weights follow last30days-skill's keyless
 * fallback scoring (see types.ts).
 */

/** Taken off the local score of an item that never names the entity… */
export const ENTITY_MISS_PENALTY = 25;
/** …and again off its final score, so engagement cannot carry it back up. */
export const ENTITY_MISS_FINAL_PENALTY = 20;
/** Recency of an undated item (web results without a date): low, never zero. */
export const UNDATED_RECENCY = 25;
/** An engagement keeper must match the topic at least this well… */
export const KEEPER_FLOOR = 0.25;
/** …or this well when the entity's head word is generic ("ai", "new"). */
export const GENERIC_KEEPER_FLOOR = 0.5;
/** Top discussed threads per stream that may become keepers. */
export const KEEPERS_PER_STREAM = 3;
/** Ranked slots reserved for keepers, by depth. */
export const KEEPER_SLOTS = { quick: 2, default: 3, deep: 4 } as const;

/** Head words too generic to tell an item is on the entity. */
export const LOW_SIGNAL_HEADS = new Set(
  "ai new best top how what why the app apps tool tools free open good news use using latest my your".split(" "),
);
const STOP = new Set("the and for with that this from what how why when are was does can you your its into about".split(" "));
const GROUNDING_MIN_TOKENS = 4;
const ANCHOR_MIN_LENGTH = 6;

export type Scored = Candidate & {
  relevance: number;
  recency: number;
  /** true: names the entity; false: never does (demoted); null: can't be told (no penalty). */
  grounded: boolean | null;
  score: number;
  keeper: boolean;
};

/** `text`'s words, lowercased; a joined word ("rust+tauri", "tauri/cef") also gives its parts. */
function words(text: string): string[] {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#./-]*/gu) ?? [];
  return tokens.flatMap((token) => {
    const word = token.replace(/[./-]+$/, "");
    const parts = word.split(/[+#./-]+/).filter(Boolean);
    return parts.length > 1 ? [word, ...parts] : [word];
  });
}

/** Every text surface a reader would see: title, body, and what enrichment read. */
export function haystack(item: ResearchItem): string {
  return [item.title, item.text, ...(item.extras ?? []).flatMap((extra) => extra.lines)].join(" ").toLowerCase();
}

/**
 * Whether `text` names `entity`, keyed on its head word: trailing words are
 * usually descriptors ("Stripe payments"), so requiring them would bury
 * on-entity items. A short or generic head ("Go", "AI tools") can't be
 * tested safely: null, never a demotion, unless a long topic offers a strong
 * later word to anchor on.
 */
export function groundingVerdict(text: string, entity: string): boolean | null {
  const tokens = words(entity);
  const head = tokens[0];
  if (!head) return null;
  const lower = text.toLowerCase();
  if (head.length > 3 && !LOW_SIGNAL_HEADS.has(head)) return lower.includes(head);
  if (tokens.length < GROUNDING_MIN_TOKENS) return null;
  const anchors = tokens.slice(1).filter((t) => t.length >= ANCHOR_MIN_LENGTH && !STOP.has(t) && !LOW_SIGNAL_HEADS.has(t));
  if (!anchors.length) return null;
  return anchors.some((anchor) => new RegExp(`(^|[^\\p{L}\\p{N}])${anchor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u").test(lower));
}

/** Grounding over every entity the plan accepts (each side of a comparison): any naming one is on topic. */
export function grounding(item: ResearchItem, entities: readonly string[]): boolean | null {
  const text = haystack(item);
  if (!text.trim()) return null;
  const verdicts = entities.map((entity) => groundingVerdict(text, entity));
  if (verdicts.some((v) => v === true)) return true;
  return verdicts.some((v) => v === false) ? false : null;
}

/** The topic's own words that show an item is about it. */
export function topicTerms(plan: TopicPlan): string[] {
  return [...new Set(words(plan.topic))].filter((w) => w.length >= 2 && !STOP.has(w));
}

/** 0–1: the share of the topic's words in the title (most of the weight) and in the rest of its text. */
export function relevance(item: ResearchItem, terms: readonly string[]): number {
  if (!terms.length) return 0.5;
  const title = new Set(words(item.title));
  const body = haystack(item);
  const inTitle = terms.filter((t) => title.has(t)).length / terms.length;
  const inBody = terms.filter((t) => body.includes(t)).length / terms.length;
  return 0.7 * inTitle + 0.3 * inBody;
}

/** 0–100: newest highest, falling to 10 at the window's edge; undated items get UNDATED_RECENCY. */
export function recency(date: string | null, now: number, days: number): number {
  if (!date || !Number.isFinite(Date.parse(date))) return UNDATED_RECENCY;
  const ratio = days <= 1 ? ageHours(date, now) / Math.max(1, days * 24) : ageDays(date, now) / days;
  const fresh = 100 * Math.max(0, 1 - ratio);
  return 0.8 * fresh + 10;
}

/** Scores every candidate; fusion's rank evidence is scaled to 0–100 against the best. */
export function scoreCandidates(candidates: Candidate[], plan: TopicPlan, now: number, days: number): Scored[] {
  const terms = topicTerms(plan);
  const maxRrf = Math.max(...candidates.map((c) => c.rrf), Number.EPSILON);
  return candidates.map((candidate) => {
    const item = candidate.item;
    const rel = relevance(item, terms);
    const grounded = grounding(item, plan.entities);
    const miss = grounded === false;
    const local = Math.max(0, 70 * rel + 10 * item.quality - (miss ? ENTITY_MISS_PENALTY : 0));
    const fresh = recency(item.date, now, days);
    const base =
      0.6 * local +
      0.2 * ((100 * candidate.rrf) / maxRrf) +
      0.1 * fresh +
      0.05 * item.quality * 100 +
      0.15 * (item.audience ?? 0);
    const score = Math.max(0, base - (miss ? ENTITY_MISS_FINAL_PENALTY : 0));
    return { ...candidate, relevance: rel, recency: fresh, grounded, score, keeper: false };
  });
}

/** Whether the plan's entity head is too generic to trust a weak title match. */
function genericHead(plan: TopicPlan): boolean {
  const head = words(plan.entity)[0] ?? "";
  return head.length <= 3 || LOW_SIGNAL_HEADS.has(head);
}

/**
 * Marks the engagement keepers: discussion threads (`thread`) that clear the
 * relevance floor, positively name the entity, and are among the top
 * KEEPERS_PER_STREAM of their stream (source and subquery) by audience. They
 * keep reserved slots in `selectRanked`, so the window's most discussed
 * on-topic threads are cited even when their titles match weakly.
 */
export function markKeepers(scored: Scored[], plan: TopicPlan): Scored[] {
  const floor = genericHead(plan) ? GENERIC_KEEPER_FLOOR : KEEPER_FLOOR;
  const streams = new Map<string, Scored[]>();
  for (const c of scored) {
    if (!c.item.thread || c.grounded !== true || c.relevance < floor) continue;
    for (const copy of c.copies) {
      const key = `${copy.source}\u0000${copy.query}`;
      streams.set(key, [...(streams.get(key) ?? []), c]);
    }
  }
  const keep = new Set<Scored>();
  for (const stream of streams.values()) {
    stream
      .sort((a, b) => (b.item.audience ?? 0) - (a.item.audience ?? 0))
      .slice(0, KEEPERS_PER_STREAM)
      .forEach((c) => keep.add(c));
  }
  return scored.map((c) => (keep.has(c) ? { ...c, keeper: true } : c));
}

/** The best `limit` by score, with up to `reserved` keepers guaranteed a place; best first. */
export function selectRanked(scored: Scored[], limit: number, reserved: number): Scored[] {
  const ranked = [...scored].sort((a, b) => b.score - a.score);
  const chosen = ranked.slice(0, limit);
  const missing = ranked.slice(limit).filter((c) => c.keeper);
  const placed = chosen.filter((c) => c.keeper).length;
  for (const keeper of missing.slice(0, Math.max(0, reserved - placed))) {
    const weakest = chosen
      .map((c, i) => ({ c, i }))
      .reverse()
      .find(({ c }) => !c.keeper);
    if (!weakest) break;
    chosen[weakest.i] = keeper;
  }
  return chosen.sort((a, b) => b.score - a.score);
}

/**
 * The order to spend an adapter's enrichment slots in: items naming the
 * entity first, then those that can't be told, each tier by audience.
 * Off-entity items are never handed over: the few slots go where final
 * ranking will keep the result.
 */
export function enrichmentOrder(items: ResearchItem[], entities: readonly string[]): ResearchItem[] {
  const tier = (item: ResearchItem) => {
    const verdict = grounding(item, entities);
    return verdict === true ? 0 : verdict === null ? 1 : 2;
  };
  return items
    .filter((item) => tier(item) < 2)
    .sort((a, b) => tier(a) - tier(b) || (b.audience ?? 0) - (a.audience ?? 0));
}
