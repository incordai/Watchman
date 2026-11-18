// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { WebProviderId } from "./webProviders";

/*
 * Each paid web search provider's limits, in words for Settings › Research ›
 * Web search, so the owner never hits one by surprise. The memory engine makes
 * the searches now and enforces the same figures (Inmem `agents/research`, the
 * owner, 2026-11-17): it cuts the window to how far back a provider reaches,
 * paces calls under its rate limit, and counts each search, stopping at the
 * free quota unless paid use is allowed (researchEngineSync.ts sends that
 * choice and reads its counts). Figures are from each provider's own docs
 * (links beside each), read 2026-11-02. Where a doc gives no figure, the entry
 * says so and a cautious one is used.
 */

export type QuotaPeriod = "day" | "month" | "once";

export type ProviderLimits = {
  /** How many days back its date filter reaches; null when any window can be asked for. */
  maxDays: number | null;
  /** Whether it can be asked for a date range at all (when not, results are filtered by date after). */
  filtersByDate: boolean;
  /** The rate limit: at most `requests` calls in any `perSeconds`. */
  rate: { requests: number; perSeconds: number; fromDocs: boolean };
  /** Searches free per period (0 when every search is paid). */
  free: { searches: number; per: QuotaPeriod };
  /** Whether searches past the free quota are billed (pay as you go) rather than refused. */
  paidBeyond: boolean;
  /** The figures in plain words, for Settings. */
  words: string;
};

export const PROVIDER_LIMITS: Record<WebProviderId, ProviderLimits> = {
  // docs.perplexity.ai/guides/rate-limits-usage-tiers: Search API 50 query units/s, all tiers.
  // docs.perplexity.ai/getting-started/pricing: $5 per 1,000 requests; no free quota named.
  perplexity: {
    maxDays: null,
    filtersByDate: true,
    rate: { requests: 50, perSeconds: 1, fromDocs: true },
    // No free searches: nothing is sent until paid use is allowed.
    free: { searches: 0, per: "month" },
    paidBeyond: true,
    words: "Every search is paid ($5 per 1,000), so it runs only with paid use allowed. Up to 50 searches a second.",
  },
  // docs.exa.ai/reference/rate-limits: /search 10 QPS; $10 of credits each month.
  // exa.ai/pricing: auto search $7 per 1,000, so $10 buys about 1,428 a month.
  exa: {
    maxDays: null,
    filtersByDate: true,
    rate: { requests: 10, perSeconds: 1, fromDocs: true },
    free: { searches: 1_428, per: "month" },
    paidBeyond: true,
    words: "About 1,400 free searches a month ($10 of credits), then $7 per 1,000. Up to 10 a second.",
  },
  // developers.google.com/custom-search/v1/overview: 100 free queries a day, then $5 per
  // 1,000 up to 10,000 a day; closed to new customers, ends January 1, 2027. No per-minute
  // figure is published, so it is paced at 60 a minute.
  google: {
    maxDays: null,
    filtersByDate: true,
    rate: { requests: 60, perSeconds: 60, fromDocs: false },
    free: { searches: 100, per: "day" },
    paidBeyond: true,
    words: "100 free searches a day, then $5 per 1,000 (up to 10,000 a day). Paced at 60 a minute.",
  },
  // brave.com/search/api: Search plan $5 of free credits every month at $5 per 1,000
  // (about 1,000 searches), 50 queries a second.
  brave: {
    maxDays: null,
    filtersByDate: true,
    rate: { requests: 50, perSeconds: 1, fromDocs: true },
    free: { searches: 1_000, per: "month" },
    paidBeyond: true,
    words: "About 1,000 free searches a month ($5 of credits), then $5 per 1,000. Up to 50 a second.",
  },
  // docs.tavily.com/documentation/api-credits: 1,000 free credits a month, a basic search
  // costs 1; pay as you go past the plan at $0.008 a credit.
  // docs.tavily.com/documentation/rate-limits: development keys 100 a minute.
  tavily: {
    maxDays: null,
    filtersByDate: true,
    rate: { requests: 100, perSeconds: 60, fromDocs: true },
    free: { searches: 1_000, per: "month" },
    paidBeyond: true,
    words: "1,000 free searches a month, then pay as you go ($0.008 each) if enabled. Up to 100 a minute.",
  },
  // serpapi.com/pricing: free plan 250 searches a month, 50 an hour. Its time filter
  // (Google's qdr) reaches a year back at most.
  serpapi: {
    maxDays: 365,
    filtersByDate: true,
    rate: { requests: 50, perSeconds: 3_600, fromDocs: true },
    free: { searches: 250, per: "month" },
    paidBeyond: false,
    words: "250 free searches a month, 50 an hour; paid plans add searches, they don't bill past the plan.",
  },
  // jina.ai/reader: a new key has 10M free tokens once; each s.jina.ai search costs from
  // 10,000 tokens (so about 1,000 searches); 100 a minute. It has no date filter.
  jina: {
    maxDays: null,
    filtersByDate: false,
    rate: { requests: 100, perSeconds: 60, fromDocs: true },
    free: { searches: 1_000, per: "once" },
    paidBeyond: true,
    words: "About 1,000 free searches once (10M tokens), then paid tokens. Up to 100 a minute. Can't search by date.",
  },
};
