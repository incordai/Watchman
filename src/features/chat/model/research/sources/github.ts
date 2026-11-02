import { arr, fetchJson, obj } from "../fetcher";
import { cleanText, count, safeUrl, TEXT_CHARS, TITLE_CHARS } from "../text";
import type { ResearchItem, SourceAdapter } from "../types";
import { inWindow, windowStart } from "../window";
import { countWord, log1p, logScale, words } from "./rating";

/*
 * GitHub's public issue search (no token; ten searches a minute): issues and
 * pull requests opened in the window, most reacted first, as what developers
 * are raising about the subject. One `SourceAdapter` (types.ts) run by
 * pipeline.ts.
 */

const API = "https://api.github.com/search/issues";
/** Engagement reference: ~100 reactions lands near 50. */
const REF = 9.2;
const QUALITY = 0.75;

export function githubSearchUrl(query: string, now: number, days: number, limit: number): string {
  const since = new Date(windowStart(now, days)).toISOString().slice(0, 10);
  const params = new URLSearchParams({
    q: `${query} created:>=${since}`,
    sort: "reactions",
    order: "desc",
    per_page: String(limit),
  });
  return `${API}?${params}`;
}

/** Issues and pull requests from one search answer, inside the window only. */
export function parseGitHub(json: unknown, query: string, now: number, days: number): ResearchItem[] {
  const answer = obj(json);
  if (typeof answer.message === "string" && !Array.isArray(answer.items)) {
    throw new Error(`api.github.com: ${cleanText(answer.message, 120)}`);
  }
  const items: ResearchItem[] = [];
  for (const raw of arr(answer.items)) {
    const issue = obj(raw);
    const url = safeUrl(issue.html_url);
    const date = typeof issue.created_at === "string" ? issue.created_at : null;
    const title = cleanText(issue.title, TITLE_CHARS);
    if (!url || !url.startsWith("https://github.com/") || !title || !inWindow(date, now, days)) continue;
    const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\//.exec(url)?.[1];
    const comments = count(issue.comments);
    const reactions = count(obj(issue.reactions).total_count);
    items.push({
      source: "github",
      url,
      title,
      text: cleanText(issue.body, TEXT_CHARS),
      date,
      engagement: { comments, reactions },
      audience: logScale(0.6 * log1p(reactions) + 0.4 * log1p(comments), REF),
      quality: QUALITY,
      thread: false,
      stats: words(countWord(reactions, "reactions"), countWord(comments, "comments")),
      where: repo ? cleanText(repo, 100) : undefined,
      query,
      rank: items.length,
    });
  }
  return items;
}

export const githubAdapter: SourceAdapter = {
  id: "github",
  followUps: false,
  async search(query, ctx) {
    const json = await fetchJson(ctx.fetchRaw, githubSearchUrl(query, ctx.now, ctx.sinceDays, ctx.limit), ctx.signal);
    return parseGitHub(json, query, ctx.now, ctx.sinceDays);
  },
};
