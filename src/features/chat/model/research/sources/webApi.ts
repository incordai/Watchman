import { invoke } from "@tauri-apps/api/core";
import { arr, obj } from "../fetcher";
import type { SourceAdapter } from "../types";
import {
  coverageNote,
  coveredDays,
  Pacer,
  PROVIDER_LIMITS,
  quotaRefusal,
  recordUse,
  usageOf,
  type ProviderLimits,
} from "../webLimits";
import { WEB_PROVIDERS, type WebProviderId } from "../webProviders";
import { webItems, type WebHit } from "./web";

/*
 * The web source through a paid search API (Settings › Research › Web
 * search): one `SourceAdapter` (types.ts) per provider, the same "web" items
 * as the built-in search (web.ts), so nothing after the adapter changes. The
 * request is made by src-tauri/src/web_search_api.rs with the key saved for
 * the provider; this side gets only the answer's body and reads it here. A
 * refusal (bad key, no credits, rate limit) arrives as a notice naming the
 * provider, and the source is skipped with it (pipeline.ts).
 *
 * Shapes read, from each provider's API reference (2026-11-02):
 * Perplexity `results[] {title,url,snippet,date}`; Exa `results[]
 * {title,url,publishedDate,highlights[],text}`; Google `items[]
 * {title,link,snippet,pagemap.metatags[]}`; Brave `web.results[]
 * {title,url,description,page_age}`; Tavily `results[]
 * {title,url,content,published_date}`; SerpApi `organic_results[]
 * {title,link,snippet,date}` (or `{error}`); Jina `data[]
 * {title,url,description,content}`.
 */

/** Asks Rust to run one search: the answer's body, never the key. */
export type WebApiCall = (provider: WebProviderId, query: string, sinceDays: number, limit: number) => Promise<string>;

export const rustWebSearch: WebApiCall = (provider, query, sinceDays, limit) =>
  invoke<string>("web_search_api", { provider, query, sinceDays, limit });

/** Meta tags Google's pagemap carries a page's own date in. */
const DATE_TAGS = ["article:published_time", "og:updated_time", "date", "dc.date", "pubdate"];

function firstString(...values: unknown[]): string {
  return (values.find((v) => typeof v === "string" && v.trim()) as string | undefined) ?? "";
}

/** One provider's answer as hits. Throws when the body is not that provider's answer. */
export function webApiHits(provider: WebProviderId, body: string): WebHit[] {
  let json: Record<string, unknown>;
  try {
    json = obj(JSON.parse(body));
  } catch {
    throw new Error(`${WEB_PROVIDERS[provider].name} did not answer with data`);
  }
  switch (provider) {
    case "perplexity":
      return arr(json.results).map(obj).map((r) => ({ title: r.title, url: r.url, snippet: r.snippet, date: firstString(r.date) || null }));
    case "exa":
      return arr(json.results)
        .map(obj)
        .map((r) => ({
          title: r.title,
          url: r.url,
          snippet: firstString(arr(r.highlights).join(" "), r.summary, r.text),
          date: firstString(r.publishedDate) || null,
        }));
    case "google":
      return arr(json.items)
        .map(obj)
        .map((r) => {
          const tags = obj(arr(obj(r.pagemap).metatags)[0]);
          return { title: r.title, url: r.link, snippet: r.snippet, date: firstString(...DATE_TAGS.map((t) => tags[t])) || null };
        });
    case "brave":
      return arr(obj(json.web).results)
        .map(obj)
        .map((r) => ({ title: r.title, url: r.url, snippet: r.description, date: firstString(r.page_age) || null }));
    case "tavily":
      return arr(json.results)
        .map(obj)
        .map((r) => ({ title: r.title, url: r.url, snippet: r.content, date: firstString(r.published_date) || null }));
    case "serpapi":
      // "Google hasn't returned any results for this query." comes as `error` with no results.
      if (typeof json.error === "string" && !Array.isArray(json.organic_results)) return [];
      return arr(json.organic_results)
        .map(obj)
        .map((r) => ({ title: r.title, url: r.link, snippet: r.snippet, date: firstString(r.date) || null }));
    case "jina":
      return arr(json.data)
        .map(obj)
        .map((r) => ({
          title: r.title,
          url: r.url,
          snippet: firstString(r.description, r.content),
          date: firstString(r.publishedTime, r.date) || null,
        }));
  }
}

const pacers = new Map<WebProviderId, Pacer>();

/** The provider's pacer for this app's run, made from its rate limit (webLimits.ts). */
export function pacerFor(provider: WebProviderId): Pacer {
  let pacer = pacers.get(provider);
  if (!pacer) {
    const { requests, perSeconds } = PROVIDER_LIMITS[provider].rate;
    pacer = new Pacer(requests, perSeconds * 1000);
    pacers.set(provider, pacer);
  }
  return pacer;
}

export type WebApiOptions = {
  call?: WebApiCall;
  /** Settings › Research: go past the free quota (webLimits.ts quotaRefusal). */
  allowPaid?: boolean;
  /** Where usage is counted (tests); this browser's storage by default. */
  store?: Pick<Storage, "getItem" | "setItem"> | null;
  pacer?: Pacer;
  /** Replaces the limits table entry (tests). */
  limits?: ProviderLimits;
};

/**
 * The web adapter over `provider`'s API, inside its limits: the window cut to
 * what it can search (and said so), calls paced under its rate limit, and no
 * call once the free quota is used unless paid use is allowed. Only a search
 * that answered is counted.
 */
export function webApiAdapter(provider: WebProviderId, options: WebApiOptions = {}): SourceAdapter {
  const call = options.call ?? rustWebSearch;
  const limits = options.limits ?? PROVIDER_LIMITS[provider];
  const name = WEB_PROVIDERS[provider].name;
  return {
    id: "web",
    followUps: true,
    coverage: (sinceDays) => coverageNote(name, limits, sinceDays),
    async search(query, ctx) {
      const refusal = quotaRefusal(name, limits, usageOf(provider, ctx.now, options.store), options.allowPaid === true);
      if (refusal) throw new Error(refusal);
      await (options.pacer ?? pacerFor(provider)).take();
      const body = await call(provider, query, coveredDays(limits, ctx.sinceDays), ctx.limit);
      recordUse(provider, ctx.now, options.store);
      return webItems(webApiHits(provider, body), query, ctx.now, ctx.sinceDays).slice(0, ctx.limit);
    },
  };
}
