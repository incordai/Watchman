// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Depth } from "./topic";

/*
 * The shapes Research's last-30-days stage passes between its parts.
 *
 * THE SEAM: every source is one `SourceAdapter` (sources/engine.ts). Its
 * input is a query plus the window (`sinceDays`) and depth; its output is
 * normalized `ResearchItem`s. The memory engine fetches and parses every
 * source (`POST /v1/memory/research`); the adapter keeps the source's own
 * engagement scale, its address identity and its enrichment (Reddit
 * comments, YouTube transcripts, both asked of the engine). Everything after
 * it — planning (topic.ts), fusion (fusion.ts), grounding, scoring and
 * keepers (scoring.ts), clustering, findings (findings.ts) — reads only the
 * normalized fields and never names a source.
 *
 * The method — a planner's primary entity, keyless community sources limited
 * to a recent window, fusion by URL, entity grounding, engagement keepers —
 * follows last30days-skill by Matt Van Horn (github.com/mvanhorn/last30days-skill,
 * MIT). This is Watchman's own TypeScript, written from that project's design
 * notes; none of its code is used.
 */

/** The keyless sources, in the order the Settings page lists them. */
export const SOURCE_IDS = [
  "web",
  "news",
  "markets",
  "crypto",
  "edgar",
  "docs",
  "reddit",
  "hackernews",
  "youtube",
  "polymarket",
  "github",
  "x",
] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

/** How each source is named to the user and to the answering model. */
export const SOURCE_NAMES: Record<SourceId, string> = {
  web: "Web",
  news: "News",
  markets: "Markets",
  crypto: "Crypto",
  edgar: "SEC Filings",
  docs: "Official Docs",
  reddit: "Reddit",
  hackernews: "Hacker News",
  youtube: "YouTube",
  polymarket: "Polymarket",
  github: "GitHub",
  x: "X",
};

/** Strictly isolated news categories matching Inveda's RSS verticals (never cross-mixed). */
export const NEWS_CATEGORY_CHOICES = [
  "auto",
  "news",
  "finance",
  "tech",
  "crypto",
  "geopolitics",
  "central_bank",
  "science",
  "health",
  "environment",
  "politics",
  "entertainment",
  "sports",
  "automotive",
  "real_estate",
  "all",
] as const;
export type NewsCategoryChoice = (typeof NEWS_CATEGORY_CHOICES)[number];

export const NEWS_CATEGORY_LABELS: Record<NewsCategoryChoice, string> = {
  auto: "Auto (isolated by topic)",
  news: "World & General News",
  finance: "Finance & Markets",
  tech: "Tech & AI",
  crypto: "Crypto & Web3",
  geopolitics: "Geopolitics",
  central_bank: "Central Banks & Macro",
  science: "Science & Space",
  health: "Health & Biotech",
  environment: "Climate & Environment",
  politics: "Politics & Policy",
  entertainment: "Entertainment & Media",
  sports: "Sports",
  automotive: "Automotive & EVs",
  real_estate: "Real Estate & Housing",
  all: "All Categories",
};

/** The audience counts a source reports, in its own units; absent when it reports none. */
export type Engagement = {
  score?: number;
  comments?: number;
  views?: number;
  reactions?: number;
  volume?: number;
  liquidity?: number;
};

/** One piece of evidence from one source, normalized. Every text field is already clamped and tag-free. */
export type ResearchItem = {
  source: SourceId;
  /** The evidence's own address (the thread, the video, the market): http(s) only. */
  url: string;
  title: string;
  /** Its body or snippet. */
  text: string;
  /** When it was posted (ISO), or null when the source does not say (web results). */
  date: string | null;
  /** Raw counts, in the source's units. */
  engagement: Engagement;
  /** The audience's response on 0–100, on the adapter's own log scale; null when the source has none. */
  audience: number | null;
  /** How much the source's items are worth as evidence, 0–1. */
  quality: number;
  /** A discussion thread: may be an engagement keeper (scoring.ts markKeepers). */
  thread: boolean;
  /** The counts in words, for findings: "155 upvotes, 97 comments". */
  stats: string;
  /** Where it was posted: `r/sub`, a channel, a repository. */
  where?: string;
  /** What it links to, so it can join the same story found elsewhere (fusion.ts sameStory). */
  link?: string;
  /** What enrichment read (top comments, a transcript), each with a label; counted for grounding. */
  extras?: { label: string; lines: string[] }[];
  /** The adapter's own id for the item (Reddit's post id), opaque to everything else. */
  native?: string;
  /** The subquery that found it, and its place in that source's list (0 = first). */
  query: string;
  rank: number;
};

/** What an adapter is handed: the clock, the window and depth (every source is read by the engine). */
export type SourceContext = {
  /** The run's "now", in ms. */
  now: number;
  /** How far back evidence may be (Settings › Research; window.ts WINDOW_CHOICES, fractional for 4h/12h). */
  sinceDays: number;
  /** Optional strict news category (Settings › Research; never mixes verticals). */
  newsCategory?: NewsCategoryChoice;
  depth: Depth;
  /** How many items to ask for. */
  limit: number;
  signal?: AbortSignal;
};

/** One source. Only pipeline.ts calls it; nothing else knows which source an item came from beyond its name. */
export interface SourceAdapter {
  id: SourceId;
  /** Items for one query inside the window. Throws when the source can't be read (named, then skipped). */
  search(query: string, ctx: SourceContext): Promise<ResearchItem[]>;
  /** Also asked for the plan's follow-up subqueries, not only the primary one. */
  followUps: boolean;
  /** A note for the findings when it cannot cover the window as set (a provider that reaches less far back). */
  coverage?(sinceDays: number): string | null;
  /** The canonical identity of an address this source knows (a thread under any of its spellings), or null. */
  identity?(url: string): string | null;
  /** Items it may enrich per run, by depth. */
  enrichSlots?: Record<Depth, number>;
  /**
   * Reads more for its best items (handed best first, already chosen as on
   * topic): returns them with what was read, and a note on what could not be.
   */
  enrich?(items: ResearchItem[], ctx: SourceContext): Promise<{ items: ResearchItem[]; note?: string }>;
}

/** How one source did in a run: what it found, or why it was skipped. */
export type SourceOutcome =
  | { source: SourceId; status: "ok"; items: number }
  | { source: SourceId; status: "skipped"; reason: string };
