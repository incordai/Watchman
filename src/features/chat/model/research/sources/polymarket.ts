import { arr, fetchJson, obj } from "../fetcher";
import { cleanText, count, TITLE_CHARS } from "../text";
import type { ResearchItem, SourceAdapter } from "../types";
import { log1p, logScale, money, words } from "./rating";

/*
 * Polymarket's public search (gamma API, no key): open prediction markets on
 * the subject, with their current odds. A market is a live snapshot, not a
 * post, so it counts as in the window when money moved on it in the window
 * (its weekly or monthly volume), and is dated the moment its odds were read.
 * One `SourceAdapter` (types.ts) run by pipeline.ts.
 */

const API = "https://gamma-api.polymarket.com/public-search";
/** Markets of one event shown with their odds. */
const MARKETS_SHOWN = 2;
/**
 * Events asked for: each arrives with all its markets (~50 KB), so 15 ran
 * past the reader's 1 MB cut live and the cut JSON could not be read.
 */
const MAX_EVENTS = 5;
/** Engagement reference: $9M volume and $1.2M liquidity, weighted 0.6/0.4, is very high. */
const REF = 15.2;
const QUALITY = 0.5;

export function polymarketUrl(query: string, limit: number): string {
  return `${API}?${new URLSearchParams({ q: query, limit_per_type: String(limit), events_status: "active" })}`;
}

/** Polymarket's own volume figure that covers the window. */
function windowVolume(event: Record<string, unknown>, days: number): number | undefined {
  return count(days <= 7 ? event.volume1wk : days <= 31 ? event.volume1mo : event.volume);
}

/** A JSON-encoded list (`outcomes`, `outcomePrices` arrive as strings), or []. */
function encodedList(raw: unknown): string[] {
  try {
    const list: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
    return arr(list).map(String);
  } catch {
    return [];
  }
}

/** "Will X? Yes 2.6% · No 97.5%" for one market. */
function odds(market: Record<string, unknown>): string {
  const outcomes = encodedList(market.outcomes);
  const prices = encodedList(market.outcomePrices).map(Number);
  const parts = outcomes
    .map((name, i) => (Number.isFinite(prices[i]) ? `${cleanText(name, 40)} ${(prices[i]! * 100).toFixed(1)}%` : ""))
    .filter(Boolean);
  const question = cleanText(market.question, 160);
  return question && parts.length ? `${question} ${parts.join(" · ")}` : "";
}

/** Open markets from one search answer that traded in the window. */
export function parsePolymarket(json: unknown, query: string, now: number, days: number): ResearchItem[] {
  const readAt = new Date(now).toISOString();
  const items: ResearchItem[] = [];
  for (const raw of arr(obj(json).events)) {
    const event = obj(raw);
    const slug = typeof event.slug === "string" && /^[a-z0-9-]+$/.test(event.slug) ? event.slug : null;
    const title = cleanText(event.title, TITLE_CHARS);
    const volume = windowVolume(event, days);
    if (!slug || !title || event.closed === true || event.active === false || !volume) continue;
    const liquidity = count(event.liquidity);
    const markets = arr(event.markets)
      .map(obj)
      .filter((m) => m.closed !== true)
      .sort((a, b) => (count(b.volume) ?? 0) - (count(a.volume) ?? 0))
      .slice(0, MARKETS_SHOWN)
      .map(odds)
      .filter(Boolean);
    items.push({
      source: "polymarket",
      url: `https://polymarket.com/event/${slug}`,
      title,
      text: markets.join(" | "),
      date: readAt,
      engagement: { volume, liquidity },
      audience: logScale(0.6 * log1p(volume) + 0.4 * log1p(liquidity), REF),
      quality: QUALITY,
      thread: false,
      stats: words(money(volume, "traded"), money(liquidity, "liquidity")),
      where: "odds as read now",
      query,
      rank: items.length,
    });
  }
  return items;
}

export const polymarketAdapter: SourceAdapter = {
  id: "polymarket",
  followUps: false,
  async search(query, ctx) {
    const json = await fetchJson(ctx.fetchRaw, polymarketUrl(query, Math.min(ctx.limit, MAX_EVENTS)), ctx.signal);
    return parsePolymarket(json, query, ctx.now, ctx.sinceDays);
  },
};
