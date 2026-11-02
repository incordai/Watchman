import { cleanText, safeUrl, TEXT_CHARS, TITLE_CHARS } from "../text";
import type { ResearchItem, SourceAdapter } from "../types";
import { inWindow, relativeDate } from "../window";
import type { WebSearch } from "../../webReader";

/*
 * The web, through the same search Research's planned tasks use
 * (webReader.ts `WebReader.search`, web_reader.rs `web_search`: DuckDuckGo,
 * then Bing). Search results carry no date field, so a date at the head of
 * the snippet ("Oct 28, 2026 — …", as both engines print one) is read: a
 * result dated outside the window is dropped, and one with no date is kept
 * but marked undated, which scoring.ts ranks lower and findings.ts says.
 * One `SourceAdapter` (types.ts) run by pipeline.ts.
 */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const LEADING_DATE = /^\s*([A-Z][a-z]{2,8})\.?\s+(\d{1,2}),\s+(\d{4})\b/;
const LEADING_ISO = /^\s*(\d{4})-(\d{2})-(\d{2})\b/;
const QUALITY = 0.75;

/** The date a snippet opens with, as ISO, or null. */
export function snippetDate(snippet: string): string | null {
  const iso = LEADING_ISO.exec(snippet);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}T00:00:00.000Z`;
  const named = LEADING_DATE.exec(snippet);
  if (!named) return null;
  const month = MONTHS.indexOf(named[1]!.slice(0, 3).toLowerCase());
  if (month < 0) return null;
  const at = Date.UTC(Number(named[3]), month, Number(named[2]));
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** One web search hit, before it is checked: any engine's, built-in or paid (webApi.ts). */
export type WebHit = { title: unknown; url: unknown; snippet: unknown; date?: string | null };

/** A date as an engine gives it ("2026-10-28", ISO, "Oct 28, 2026"), as ISO, or null. */
export function hitDate(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const named = snippetDate(raw);
  if (named) return named;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** Results from one search: dated ones inside the window, and undated ones. */
export function parseWebResults(found: WebSearch, query: string, now: number, days: number): ResearchItem[] {
  return webItems(found.results, query, now, days);
}

/**
 * Hits as items: the engine's own date when it gives one, else a date at the
 * head of the snippet; dated hits outside the window dropped, undated kept.
 */
export function webItems(hits: readonly WebHit[], query: string, now: number, days: number): ResearchItem[] {
  const items: ResearchItem[] = [];
  for (const result of hits) {
    const url = safeUrl(result.url);
    const title = cleanText(result.title, TITLE_CHARS);
    const date =
      hitDate(result.date) ??
      relativeDate(result.date ?? "", now) ??
      snippetDate(typeof result.snippet === "string" ? result.snippet : "");
    if (!url || !title || (date !== null && !inWindow(date, now, days))) continue;
    items.push({
      source: "web",
      url,
      title,
      text: cleanText(result.snippet, TEXT_CHARS),
      date,
      engagement: {},
      audience: null,
      quality: QUALITY,
      thread: false,
      stats: "",
      query,
      rank: items.length,
    });
  }
  return items;
}

/** The web adapter, over whichever search it is given. */
export function webAdapter(search: (query: string) => Promise<WebSearch>): SourceAdapter {
  return {
    id: "web",
    followUps: true,
    async search(query, ctx) {
      return parseWebResults(await search(query), query, ctx.now, ctx.sinceDays).slice(0, ctx.limit);
    },
  };
}
