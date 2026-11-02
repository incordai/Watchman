import { hostOf, obj } from "../fetcher";
import { cleanText, decodeEntities, TITLE_CHARS } from "../text";
import type { ResearchItem, SourceAdapter } from "../types";
import { inWindow } from "../window";
import { countWord, log1p, logScale, words } from "./rating";
import { COMMENTS_SHOWN, ENRICH_SLOTS, parseRedditComments, redditCommentsUrl, type Comment } from "./redditComments";

/*
 * Reddit without a key. Its `search.json` answers 403 to keyless clients (seen
 * live from this machine through the reader and over plain HTTP), so this
 * reads the server-rendered search fragment Reddit's own site loads
 * (`/svc/shreddit/search/`), whose post units carry the title, permalink,
 * time, votes and comment count. Enrichment reads the best threads' comments
 * (redditComments.ts). One `SourceAdapter` (types.ts) run by pipeline.ts.
 */

const BASE = "https://www.reddit.com";
/** Engagement reference: ~log1p(2000) upvotes is very high. */
const REF = 7.6;
const QUALITY = 0.6;

/** Reddit's own time filter that covers the window; posts are then cut to the window by date. */
export function redditTimeFilter(days: number): "week" | "month" | "year" {
  return days <= 7 ? "week" : days <= 30 ? "month" : "year";
}

export function redditSearchUrl(query: string, days: number): string {
  const params = new URLSearchParams({ q: query, type: "posts", t: redditTimeFilter(days), sort: "relevance" });
  return `${BASE}/svc/shreddit/search/?${params}`;
}

const TRACKER = /<search-telemetry-tracker\b[^>]*?\bdata-faceplate-tracking-context="([^"]*)"/g;
const TITLE_HREF = /<a\b[^>]*?data-testid="post-title"[^>]*?\bhref="([^"]*)"|<a\b[^>]*?\bhref="([^"]*)"[^>]*?data-testid="post-title"/;
const TIMEAGO = /<faceplate-timeago\b[^>]*?\bts="([^"]+)"/;
const COUNTER = /<faceplate-number\b[^>]*?\bnumber="(\d+)"[^>]*>\s*<\/faceplate-number>\s*(vote|comment)/g;
/** Markers of a real result page, with or without results. */
const RESULT_MARKERS = ['view-events="search/view/post"', 'view-events="search/view/no_results"', "search-telemetry-tracker"];

type Unit = { at: number; id: string; title: string; subreddit: string };

function postUnits(html: string): Unit[] {
  const units: Unit[] = [];
  for (const match of html.matchAll(TRACKER)) {
    let context: Record<string, unknown>;
    try {
      context = obj(JSON.parse(decodeEntities(match[1]!)));
    } catch {
      continue;
    }
    const post = obj(context.post);
    if (obj(context.action_info).type !== "post" || typeof post.id !== "string") continue;
    const id = post.id.replace(/^t3_/, "");
    if (!/^[a-z0-9]+$/i.test(id)) continue;
    units.push({ at: match.index ?? 0, id, title: String(post.title ?? ""), subreddit: String(obj(context.subreddit).name ?? "") });
  }
  return units;
}

/** A thread's rating: votes, comments, and its best comment when read. */
function rate(item: ResearchItem, comments: Comment[] = []): ResearchItem {
  const { score, comments: count } = item.engagement;
  const raw = 0.5 * log1p(score) + 0.35 * log1p(count) + 0.15 * log1p(comments[0]?.score);
  return {
    ...item,
    audience: logScale(raw, REF),
    stats: words(countWord(score, "upvotes"), countWord(count, "comments")),
    ...(comments.length
      ? { extras: [{ label: "Top comments", lines: comments.slice(0, COMMENTS_SHOWN).map((c) => `"${c.text}" (${c.score} points)`) }] }
      : {}),
  };
}

/** Posts from one search fragment, inside the window only, each once. */
export function parseRedditSearch(html: string, query: string, now: number, days: number): ResearchItem[] {
  if (!RESULT_MARKERS.some((marker) => html.includes(marker))) {
    throw new Error("reddit.com answered with a page that holds no search results (blocked or changed)");
  }
  const units = postUnits(html);
  const items: ResearchItem[] = [];
  const seen = new Set<string>();
  units.forEach((unit, i) => {
    if (seen.has(unit.id)) return;
    seen.add(unit.id);
    const chunk = html.slice(unit.at, units[i + 1]?.at ?? html.length);
    const href = TITLE_HREF.exec(chunk);
    const path = decodeEntities(href?.[1] ?? href?.[2] ?? "").split("?")[0]!;
    const sub = /^[A-Za-z0-9_]{2,32}$/.test(unit.subreddit) ? unit.subreddit : "";
    const permalink =
      path.startsWith("/r/") && path.includes(`/comments/${unit.id}/`) ? path : sub ? `/r/${sub}/comments/${unit.id}/` : "";
    const date = TIMEAGO.exec(chunk)?.[1] ?? null;
    const title = cleanText(unit.title, TITLE_CHARS);
    if (!permalink || !title || !inWindow(date, now, days)) return;
    const counts: Record<string, number> = {};
    for (const [, n, label] of chunk.matchAll(COUNTER)) counts[label!] ??= Number(n);
    items.push(
      rate({
        source: "reddit",
        url: `${BASE}${permalink}`,
        title,
        text: "",
        date,
        engagement: { score: counts.vote ?? 0, comments: counts.comment ?? 0 },
        audience: null,
        quality: QUALITY,
        thread: true,
        stats: "",
        where: sub ? `r/${sub}` : undefined,
        native: unit.id,
        query,
        rank: items.length,
      }),
    );
  });
  return items;
}

export const redditAdapter: SourceAdapter = {
  id: "reddit",
  followUps: true,
  async search(query, ctx) {
    const url = redditSearchUrl(query, ctx.sinceDays);
    const html = await ctx.fetchRaw(url, ctx.signal);
    if (!html.trim()) throw new Error(`${hostOf(url)} answered with nothing`);
    return parseRedditSearch(html, query, ctx.now, ctx.sinceDays).slice(0, ctx.limit);
  },
  identity(url) {
    const m = /^https?:\/\/(?:[a-z]+\.)?reddit\.com\/(?:r\/[^/]+\/)?comments\/([a-z0-9]+)/i.exec(url);
    return m ? `reddit.com/comments/${m[1]!.toLowerCase()}` : null;
  },
  enrichSlots: ENRICH_SLOTS,
  /** The threads' best comments; a thread with none, or that can't be read, keeps what search gave it. */
  async enrich(items, ctx) {
    const read = await Promise.all(
      items.map(async (item) => {
        if (!(item.engagement.comments ?? 0)) return item;
        const url = item.native ? redditCommentsUrl(item.where?.replace(/^r\//, "") ?? "", item.native) : null;
        if (!url) return item;
        try {
          const comments = parseRedditComments(await ctx.fetchRaw(url, ctx.signal));
          return comments.length ? rate(item, comments) : item;
        } catch {
          return item;
        }
      }),
    );
    return { items: read };
  },
};
