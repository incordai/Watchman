// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { engineResearch, ROWS_NOTE, RESEARCH_LIMIT_MAX, type EngineResearch } from "../agentResearch";
import { row, type ResearchRow } from "../lookupRow";
import { cleanText, COMMENT_CHARS, safeUrl, TEXT_CHARS } from "../text";
import type { Engagement, ResearchItem, SourceAdapter, SourceContext, SourceId } from "../types";
import { inWindow, windowToken } from "../window";
import { countWord, log1p, logScale, money, words } from "./rating";

/*
 * Chat Research's sources, read through the memory engine (the owner, 2026-11-17: one research for Insi, every
 * agent and Watchman). Each source is one `SourceAdapter` (types.ts) that asks `POST /v1/memory/research` (Inmem
 * `agents/research`, the same rows the memory tool `research` gives every agent) for its rows, then rates them on
 * the source's own scale here: what Research weighs is Chat's, what the source said is the engine's. The engine
 * reads every source (the web through its free search or the paid one chosen in Settings › Research, Reddit and
 * YouTube through its own Inbrowse, Hacker News, GitHub, Polymarket, and X through the X connector's access Settings
 * › Research saved in it, `src-tauri/src/research_engine.rs`), keeps each source's pace for every caller at once,
 * and cuts each to the window asked. Reddit and GitHub are read on the engine's public routes, GitHub with the
 * connector's token Settings › Research saved there; a Reddit connector is not used by the engine.
 *
 * Enrichment asks the engine too: a Reddit thread's best comments (`reddit-comments`, by the thread's address) and
 * a video's words (`youtube-transcript`, by its address).
 */

/** How one source's items are worth and worded, as its own adapter rated them before the engine read them. */
type Scale = {
  quality: number;
  /** A discussion thread: may be an engagement keeper (scoring.ts markKeepers). */
  thread: boolean;
  followUps: boolean;
  audience(e: Engagement): number | null;
  stats(e: Engagement): string;
  identity?(url: string): string | null;
};

/** Reddit: ~log1p(2000) upvotes is very high; its best comment counts a little once read. */
const REDDIT_REF = 7.6;
const redditAudience = (e: Engagement, topComment?: number) =>
  logScale(0.5 * log1p(e.score) + 0.35 * log1p(e.comments) + 0.15 * log1p(topComment), REDDIT_REF);

export const SCALES: Record<SourceId, Scale> = {
  web: { quality: 0.75, thread: false, followUps: true, audience: () => null, stats: () => "" },
  news: { quality: 0.85, thread: false, followUps: true, audience: () => null, stats: () => "" },
  markets: { quality: 0.9, thread: false, followUps: false, audience: () => null, stats: () => "" },
  crypto: { quality: 0.9, thread: false, followUps: false, audience: () => null, stats: () => "" },
  edgar: { quality: 0.95, thread: false, followUps: false, audience: () => null, stats: () => "" },
  docs: { quality: 0.9, thread: false, followUps: false, audience: () => null, stats: () => "" },
  reddit: {
    quality: 0.6,
    thread: true,
    followUps: true,
    audience: (e) => redditAudience(e),
    stats: (e) => words(countWord(e.score, "upvotes"), countWord(e.comments, "comments")),
    identity(url) {
      const m = /^https?:\/\/(?:[a-z]+\.)?reddit\.com\/(?:r\/[^/]+\/)?comments\/([a-z0-9]+)/i.exec(url);
      return m ? `reddit.com/comments/${m[1]!.toLowerCase()}` : null;
    },
  },
  hackernews: {
    quality: 0.8,
    thread: true,
    followUps: true,
    // ~log1p(500) of points and comments mixed is very high.
    audience: (e) => logScale(0.55 * log1p(e.score) + 0.45 * log1p(e.comments), 6.2),
    stats: (e) => words(countWord(e.score, "points"), countWord(e.comments, "comments")),
    identity(url) {
      const id = /^https?:\/\/news\.ycombinator\.com\/item\?id=(\d+)/.exec(url)?.[1];
      return id ? `news.ycombinator.com/item?id=${id}` : null;
    },
  },
  youtube: {
    quality: 0.8,
    thread: false,
    followUps: false,
    // Views run from ~1k (barely seen) to ~1M (very high).
    audience: (e) => (e.views === undefined ? null : logScale(log1p(e.views), Math.log1p(1_000_000), Math.log1p(1_000))),
    stats: (e) => countWord(e.views, "views"),
    identity(url) {
      const m = /^https?:\/\/(?:(?:www|m)\.)?(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/)([\w-]{11})/.exec(url);
      return m ? `youtube.com/watch?v=${m[1]}` : null;
    },
  },
  polymarket: {
    quality: 0.5,
    thread: false,
    followUps: false,
    // $9M volume and $1.2M liquidity, weighted 0.6/0.4, is very high.
    audience: (e) => logScale(0.6 * log1p(e.volume) + 0.4 * log1p(e.liquidity), 15.2),
    stats: (e) => words(money(e.volume, "traded"), money(e.liquidity, "liquidity")),
  },
  github: {
    quality: 0.75,
    thread: false,
    followUps: false,
    // ~100 reactions lands near 50.
    audience: (e) => logScale(0.6 * log1p(e.reactions) + 0.4 * log1p(e.comments), 9.2),
    stats: (e) => words(countWord(e.reactions, "reactions"), countWord(e.comments, "comments")),
  },
  x: {
    quality: 0.6,
    thread: true,
    followUps: true,
    audience: (e) => logScale(0.6 * log1p((e.score ?? 0) + (e.reactions ?? 0)) + 0.4 * log1p(e.comments), 9.2),
    stats: (e) =>
      words(countWord(e.score, "likes"), countWord(e.reactions, "reactions"), countWord(e.comments, "replies"), countWord(e.views, "views")),
  },
};

/** Threads whose comments are read, by depth, and comments kept per thread. */
export const ENRICH_SLOTS = { quick: 3, default: 5, deep: 8 } as const;
export const COMMENTS_SHOWN = 3;
/** Videos whose words are read, by depth, and how much of a transcript a finding shows. */
export const TRANSCRIPT_SLOTS = { quick: 2, default: 3, deep: 5 } as const;
export const TRANSCRIPT_SHOWN = 800;

/** A place ("r/sub", a channel) is cut here. */
const WHERE_CHARS = 100;
const COUNTS: (keyof Engagement)[] = ["score", "comments", "views", "reactions", "volume", "liquidity"];

/** A row's counts: finite, non-negative numbers only. */
function engagementOf(row: ResearchRow): Engagement {
  const raw = row.engagement ?? {};
  const out: Engagement = {};
  for (const key of COUNTS) {
    const n = raw[key];
    if (typeof n === "number" && Number.isFinite(n) && n >= 0) out[key] = n;
  }
  return out;
}

/** The engine's rows as `source`'s items: rated on its scale, dated rows outside the window dropped. */
export function itemsOf(source: SourceId, rows: ResearchRow[], query: string, ctx: Pick<SourceContext, "now" | "sinceDays">): ResearchItem[] {
  const scale = SCALES[source];
  const items: ResearchItem[] = [];
  for (const answered of rows) {
    // Checked again here: plain text, an http(s) address, an ISO date or none.
    const checked = row({ title: answered.title, url: answered.url, summary: answered.summary, date: answered.date });
    if (!checked) continue;
    const { date } = checked;
    if (date !== null && !inWindow(date, ctx.now, ctx.sinceDays)) continue;
    // Only the web and official docs may be undated; a post/article without a date is not evidence.
    if (date === null && source !== "web" && source !== "docs") continue;
    const engagement = engagementOf(answered);
    const where = cleanText(answered.where, WHERE_CHARS);
    // What it links to (a Hacker News story's own address): fusion.ts joins it with the same story found elsewhere.
    const link = safeUrl(answered.link);
    const usesSummaryAsText =
      source === "web" || source === "news" || source === "markets" || source === "crypto" || source === "edgar" || source === "docs";
    items.push({
      ...(link ? { link } : {}),
      source,
      url: checked.url,
      title: checked.title,
      // The web and live-data feeds carry their snippet in summary; discussion threads put counts in summary.
      text: cleanText(answered.text ?? (usesSummaryAsText ? answered.summary : ""), TEXT_CHARS),
      date,
      engagement,
      audience: scale.audience(engagement),
      quality: scale.quality,
      thread: scale.thread,
      stats: scale.stats(engagement),
      where: where || undefined,
      query,
      rank: items.length,
    });
  }
  return items;
}

/** What the engine said beyond the rows note and its window notes: a source that covered less, in its words. */
export function coverageOf(note: string): string | null {
  const said = note
    .replace(ROWS_NOTE, "")
    .split(/(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter((s) => s && !/only from the last \d+ days/i.test(s) && !/a dated result only from the last/i.test(s));
  return said.length ? said.join(" ").replace(/\.$/, "") : null;
}

/** The engine's refusal in its own words, without the HTTP wrapper ("memory engine answered 400: "). */
export function refusal(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^memory engine answered \d+:\s*/, "");
}

async function ask(engine: EngineResearch, source: string, query: string, ctx: SourceContext) {
  try {
    const wholeDays = Math.max(1, Math.ceil(ctx.sinceDays));
    return await engine(
      {
        source,
        query,
        limit: Math.min(ctx.limit, RESEARCH_LIMIT_MAX),
        days: wholeDays,
        ...(ctx.sinceDays < 1 || source === "news" || source === "markets" || source === "crypto"
          ? { window: windowToken(ctx.sinceDays) }
          : {}),
        ...(source === "news" && ctx.newsCategory && ctx.newsCategory !== "auto"
          ? { news_category: ctx.newsCategory }
          : {}),
      },
      ctx.signal,
    );
  } catch (e) {
    throw new Error(refusal(e));
  }
}

/** A thread's best comments, read by the engine; the thread as found when it has none or they can't be read. */
async function withComments(engine: EngineResearch, item: ResearchItem, ctx: SourceContext): Promise<ResearchItem> {
  if (!(item.engagement.comments ?? 0)) return item;
  try {
    const answer = await engine({ source: "reddit-comments", query: item.url, limit: COMMENTS_SHOWN, days: ctx.sinceDays }, ctx.signal);
    const comments = answer.rows
      .map((comment) => ({ text: cleanText(comment.text ?? comment.summary, COMMENT_CHARS), score: engagementOf(comment).score ?? 0 }))
      .filter((c) => c.text)
      .slice(0, COMMENTS_SHOWN);
    if (!comments.length) return item;
    return {
      ...item,
      audience: redditAudience(item.engagement, comments[0]!.score),
      extras: [{ label: "Top comments", lines: comments.map((c) => `"${c.text}" (${c.score} points)`) }],
    };
  } catch {
    return item;
  }
}

/** One source's adapter over the engine. */
export function engineAdapter(source: SourceId, engine: EngineResearch = engineResearch): SourceAdapter {
  const scale = SCALES[source];
  let covered: string | null = null;
  const adapter: SourceAdapter = {
    id: source,
    followUps: scale.followUps,
    coverage: () => covered,
    async search(query, ctx) {
      const answer = await ask(engine, source, query, ctx);
      covered = coverageOf(answer.note) ?? covered;
      return itemsOf(source, answer.rows, query, ctx).slice(0, ctx.limit);
    },
  };
  if (scale.identity) adapter.identity = scale.identity;
  if (source === "reddit") {
    adapter.enrichSlots = ENRICH_SLOTS;
    adapter.enrich = async (items, ctx) => ({ items: await Promise.all(items.map((item) => withComments(engine, item, ctx))) });
  }
  if (source === "youtube") {
    adapter.enrichSlots = TRANSCRIPT_SLOTS;
    /** The videos' words; a video without readable captions is kept as found, and counted in the note. */
    adapter.enrich = async (items, ctx) => {
      const missing: string[] = [];
      const read = await Promise.all(
        items.map(async (item) => {
          try {
            const answer = await engine({ source: "youtube-transcript", query: item.url, limit: 1, days: ctx.sinceDays }, ctx.signal);
            const text = answer.rows[0]?.text ?? "";
            if (!text) throw new Error("no captions");
            const shown = text.length > TRANSCRIPT_SHOWN ? `${text.slice(0, TRANSCRIPT_SHOWN - 1)}…` : text;
            return { ...item, extras: [...(item.extras ?? []), { label: "Transcript (opening)", lines: [shown] }] };
          } catch (e) {
            missing.push(refusal(e));
            return item;
          }
        }),
      );
      const note = missing.length
        ? `YouTube transcripts: ${missing.length} of ${items.length} videos skipped (${[...new Set(missing)].join("; ")})`
        : undefined;
      return { items: read, note };
    };
  }
  return adapter;
}
