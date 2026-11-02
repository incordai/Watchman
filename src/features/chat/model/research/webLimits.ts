import type { WebProviderId } from "./webProviders";

/*
 * Each paid web search provider's limits, kept so the user never hits one by
 * surprise (Settings › Research › Web search shows them in words), and the
 * three ways they are enforced, all by the web API adapter
 * (sources/webApi.ts) before Rust is asked to search:
 *   - the window is cut to how far back the provider can search
 *     (`coveredDays`), with a note in the findings when it is;
 *   - calls are paced under the provider's rate limit (`Pacer`);
 *   - a local usage counter per provider (per day, month, or ever) stops
 *     before the free quota runs out, unless the user allowed paid use past
 *     it (`quotaRefusal`, `recordUse`).
 * Figures are from each provider's own docs (links beside each), read
 * 2026-11-02. Where a doc gives no figure, the entry says so and Watchman
 * uses its own cautious one.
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
  // figure is published, so Watchman paces at 60 a minute.
  google: {
    maxDays: null,
    filtersByDate: true,
    rate: { requests: 60, perSeconds: 60, fromDocs: false },
    free: { searches: 100, per: "day" },
    paidBeyond: true,
    words: "100 free searches a day, then $5 per 1,000 (up to 10,000 a day). Watchman paces it at 60 a minute.",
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

/** The days the provider is asked for: the window, cut to how far back it can reach. */
export function coveredDays(limits: ProviderLimits, windowDays: number): number {
  return limits.maxDays === null ? windowDays : Math.min(windowDays, limits.maxDays);
}

/** What the findings say when the provider cannot cover the window as set, or null when it can. */
export function coverageNote(name: string, limits: ProviderLimits, windowDays: number): string | null {
  if (!limits.filtersByDate) return `${name} cannot search by date: its results were filtered to the last ${windowDays} days after`;
  const days = coveredDays(limits, windowDays);
  return days < windowDays ? `${name} searches back ${days} days at most, so the web covered ${days} of the ${windowDays} days` : null;
}

// ---- usage, per provider, in this browser's storage ----

export const USAGE_KEY = "watchman.research.webUsage";

type Usage = { day: string; dayCount: number; month: string; monthCount: number; total: number };
type UsageStore = Pick<Storage, "getItem" | "setItem">;

const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);
const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7);

function defaultStore(): UsageStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readAll(store: UsageStore | null): Partial<Record<WebProviderId, Usage>> {
  try {
    const raw = store?.getItem(USAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Partial<Record<WebProviderId, Usage>>) : {};
  } catch {
    return {};
  }
}

/** The provider's usage now: counts from an earlier day or month start again at zero. */
export function usageOf(id: WebProviderId, now: number, store: UsageStore | null = defaultStore()): Usage {
  const saved = readAll(store)[id];
  const day = dayOf(now);
  const month = monthOf(now);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  return {
    day,
    dayCount: saved?.day === day ? n(saved.dayCount) : 0,
    month,
    monthCount: saved?.month === month ? n(saved.monthCount) : 0,
    total: n(saved?.total),
  };
}

/** How many searches of the free quota's period have been used. */
export function usedInPeriod(usage: Usage, per: QuotaPeriod): number {
  return per === "day" ? usage.dayCount : per === "month" ? usage.monthCount : usage.total;
}

/** One search made: counted for today, this month and ever. */
export function recordUse(id: WebProviderId, now: number, store: UsageStore | null = defaultStore()): void {
  if (!store) return;
  const usage = usageOf(id, now, store);
  const all = readAll(store);
  all[id] = { ...usage, dayCount: usage.dayCount + 1, monthCount: usage.monthCount + 1, total: usage.total + 1 };
  try {
    store.setItem(USAGE_KEY, JSON.stringify(all));
  } catch {
    // Storage refused: the count is lost for this search, never the search itself.
  }
}

const PERIOD_WORDS: Record<QuotaPeriod, string> = { day: "today", month: "this month", once: "so far" };

/**
 * Why the next search must not be made, or null when it may: the free quota
 * is used up and the user has not allowed paid use past it (for a provider
 * that doesn't bill past its plan, allowing it means "I have a paid plan").
 */
export function quotaRefusal(
  name: string,
  limits: ProviderLimits,
  usage: Usage,
  allowPaid: boolean,
): string | null {
  if (allowPaid) return null;
  const used = usedInPeriod(usage, limits.free.per);
  if (used < limits.free.searches) return null;
  if (limits.free.searches === 0) return `${name} has no free searches; allow paid use in Settings › Research to search with it`;
  const how = limits.paidBeyond
    ? "allow paid use in Settings › Research to go on"
    : "on a paid plan, allow paid use in Settings › Research; otherwise it starts again when the plan renews";
  return `${name}: the ${limits.free.searches} free searches ${PERIOD_WORDS[limits.free.per]} are used (${used}); ${how}`;
}

// ---- pacing under the rate limit ----

/**
 * Keeps calls under `requests` per `perSeconds`: a call that would go over
 * waits until the oldest call in the window has left it. One per provider,
 * for this app's run (sources/webApi.ts `pacerFor`).
 */
export class Pacer {
  private calls: number[] = [];

  constructor(
    private readonly requests: number,
    private readonly perMs: number,
    private readonly clock: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  /** How long the next call must wait, in ms (0: it may go now). */
  waitFor(): number {
    const now = this.clock();
    this.calls = this.calls.filter((at) => now - at < this.perMs);
    return this.calls.length < this.requests ? 0 : this.calls[0]! + this.perMs - now;
  }

  /** Waits its turn, then counts the call. */
  async take(): Promise<void> {
    for (let wait = this.waitFor(); wait > 0; wait = this.waitFor()) await this.sleep(wait);
    this.calls.push(this.clock());
  }
}
