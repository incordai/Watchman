import { arr, fetchJson, obj } from "../fetcher";
import { cleanText, count, safeUrl, TEXT_CHARS, TITLE_CHARS } from "../text";
import type { ResearchItem, SourceAdapter } from "../types";
import { inWindow, windowStart } from "../window";
import { countWord, log1p, logScale, words } from "./rating";

/*
 * Hacker News through Algolia's public search API (no key): stories in the
 * window, best match first. One `SourceAdapter` (types.ts) run by
 * pipeline.ts. The evidence address is the HN discussion; what the story
 * links to is kept as `link` so fusion.ts can join it with the same story
 * found on the web.
 */

const API = "https://hn.algolia.com/api/v1/search";
/** Engagement reference: ~log1p(500) points/comments mix is very high. */
const REF = 6.2;
const QUALITY = 0.8;

export function hackerNewsUrl(query: string, now: number, days: number, limit: number): string {
  const since = Math.floor(windowStart(now, days) / 1000);
  const params = new URLSearchParams({
    query,
    tags: "story",
    numericFilters: `created_at_i>${since}`,
    hitsPerPage: String(limit),
  });
  return `${API}?${params}`;
}

/** Stories from one Algolia answer, inside the window only. */
export function parseHackerNews(json: unknown, query: string, now: number, days: number): ResearchItem[] {
  const items: ResearchItem[] = [];
  for (const raw of arr(obj(json).hits)) {
    const hit = obj(raw);
    const id = typeof hit.objectID === "string" && /^\d+$/.test(hit.objectID) ? hit.objectID : null;
    const date = typeof hit.created_at === "string" ? hit.created_at : null;
    const title = cleanText(hit.title, TITLE_CHARS);
    if (!id || !title || !inWindow(date, now, days)) continue;
    const points = count(hit.points);
    const comments = count(hit.num_comments);
    items.push({
      source: "hackernews",
      url: `https://news.ycombinator.com/item?id=${id}`,
      title,
      text: cleanText(hit.story_text, TEXT_CHARS),
      date,
      engagement: { score: points, comments },
      audience: logScale(0.55 * log1p(points) + 0.45 * log1p(comments), REF),
      quality: QUALITY,
      thread: true,
      stats: words(countWord(points, "points"), countWord(comments, "comments")),
      link: safeUrl(hit.url) ?? undefined,
      query,
      rank: items.length,
    });
  }
  return items;
}

export const hackerNewsAdapter: SourceAdapter = {
  id: "hackernews",
  followUps: true,
  async search(query, ctx) {
    const json = await fetchJson(ctx.fetchRaw, hackerNewsUrl(query, ctx.now, ctx.sinceDays, ctx.limit), ctx.signal);
    return parseHackerNews(json, query, ctx.now, ctx.sinceDays);
  },
  identity(url) {
    const id = /^https?:\/\/news\.ycombinator\.com\/item\?id=(\d+)/.exec(url)?.[1];
    return id ? `news.ycombinator.com/item?id=${id}` : null;
  },
};
