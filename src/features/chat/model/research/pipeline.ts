import { guardedFetcher, withTimeout } from "./fetcher";
import { clusters, fuse, type Candidate, type Identity } from "./fusion";
import { enrichmentOrder, KEEPER_SLOTS, markKeepers, scoreCandidates, selectRanked, type Scored } from "./scoring";
import { defaultAdapters } from "./sources";
import type { Transcriber } from "./sources/youtubeTranscript";
import type { Depth, TopicPlan } from "./topic";
import {
  SOURCE_IDS,
  type RawFetcher,
  type ResearchItem,
  type SourceAdapter,
  type SourceContext,
  type SourceId,
  type SourceOutcome,
} from "./types";
import type { WebSearch } from "../webReader";

/*
 * Research's last-30-days stage, start to end: every enabled source's adapter
 * (types.ts `SourceAdapter`, sources/index.ts) searched for the plan's
 * subqueries side by side, inside one wall-clock budget; a source that fails
 * or runs out of time is skipped and named, never fails the run. Then the
 * copies are fused (fusion.ts), each adapter enriches its best on-topic items
 * (Reddit comments, YouTube captions) with what is left of the budget, and
 * everything is scored, keepers placed and grouped into stories (scoring.ts).
 * Nothing here knows one source from another. Called by research/stage.ts for
 * research.ts `research`; findings.ts words the result.
 */

/** Items asked of each source per subquery, by depth. */
export const ITEMS_PER_SOURCE: Record<Depth, number> = { quick: 8, default: 15, deep: 25 };
/** Ranked candidates kept, by depth. */
export const RANKED_KEPT: Record<Depth, number> = { quick: 5, default: 8, deep: 12 };
/** The whole stage's wall-clock budget, by depth. */
export const STAGE_BUDGET_MS: Record<Depth, number> = { quick: 25_000, default: 40_000, deep: 60_000 };
/** Of the budget, the share searching may use; enrichment gets the rest. */
const SEARCH_SHARE = 0.7;
/** A candidate counts as solid evidence when it matches the topic at least this well, is dated and names the entity. */
export const SOLID_RELEVANCE = 0.2;

export type CommunitySettings = {
  sources: Record<SourceId, boolean>;
  depth: Depth;
  windowDays: number;
};

export type CommunityResult = {
  plan: TopicPlan;
  windowDays: number;
  /** Stories, best first: each led by its best candidate, its other sources beside it. */
  stories: { lead: Scored; also: Scored[] }[];
  /** How each source did, in Settings order. */
  outcomes: SourceOutcome[];
  /** Items found before fusion, and candidates demoted for never naming the entity. */
  found: number;
  demoted: number;
  /** Stories whose lead is solid evidence (SOLID_RELEVANCE, dated, on the entity). */
  solid: number;
  /** What a source could not cover of the window, and what enrichment could not read, in the adapters' words. */
  notes: string[];
};

export type CommunityOptions = {
  plan: TopicPlan;
  settings: CommunitySettings;
  fetchRaw: RawFetcher;
  /** The web search (webReader.ts `WebReader.search`); without it the web source is skipped. */
  webSearch?: (query: string) => Promise<WebSearch>;
  /** How a video becomes text (youtubeTranscript.ts); captions by default. */
  transcribe?: Transcriber;
  now?: number;
  signal?: AbortSignal;
  budgetMs?: number;
  /** Replaces sources' adapters (tests, or a source moved to an Inbrowse tool). */
  adapters?: Partial<Record<SourceId, SourceAdapter>>;
};

type Settled<T> = { ok: true; value: T } | { ok: false; reason: string };

function reasonOf(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 160);
}

/** Each promise's result, or why not: failed, or still running at `deadline`. */
async function settleBy<T>(works: Promise<T>[], deadline: number, signal?: AbortSignal): Promise<Settled<T>[]> {
  const left = Math.max(0, deadline - Date.now());
  return Promise.all(
    works.map((work) =>
      withTimeout(work, left, signal, `no answer within ${Math.round(left / 1000)} s`).then(
        (value): Settled<T> => ({ ok: true, value }),
        (e: unknown): Settled<T> => ({ ok: false, reason: reasonOf(e) }),
      ),
    ),
  );
}

/** Runs the stage; resolves even when every source fails (then with nothing found and each named). */
export async function researchCommunity(opts: CommunityOptions): Promise<CommunityResult> {
  const { plan, settings } = opts;
  const started = Date.now();
  const budget = opts.budgetMs ?? STAGE_BUDGET_MS[settings.depth];
  const adapters = { ...defaultAdapters({ webSearch: opts.webSearch, transcribe: opts.transcribe }), ...opts.adapters };
  const ctx: SourceContext = {
    fetchRaw: guardedFetcher(opts.fetchRaw),
    now: opts.now ?? Date.now(),
    sinceDays: settings.windowDays,
    depth: settings.depth,
    limit: ITEMS_PER_SOURCE[settings.depth],
    signal: opts.signal,
  };

  const outcomes: SourceOutcome[] = [];
  const active: SourceAdapter[] = [];
  const runs: { source: SourceId; work: Promise<ResearchItem[]> }[] = [];
  for (const source of SOURCE_IDS) {
    if (!settings.sources[source]) continue;
    const adapter = adapters[source];
    if (!adapter) {
      outcomes.push({ source, status: "skipped", reason: "no web search on this machine" });
      continue;
    }
    active.push(adapter);
    for (const sub of plan.subqueries) {
      if (!sub.primary && !adapter.followUps) continue;
      // Started now, settled together: one slow source never holds up the rest past the budget.
      runs.push({ source, work: Promise.resolve().then(() => adapter.search(sub.query, ctx)) });
    }
  }
  const settled = await settleBy(
    runs.map((r) => r.work),
    started + budget * SEARCH_SHARE,
    opts.signal,
  );
  if (opts.signal?.aborted) throw new Error("stopped");

  const items: ResearchItem[] = [];
  for (const adapter of active) {
    const mine = runs.flatMap((run, i) => (run.source === adapter.id ? [settled[i]!] : []));
    const failure = mine.find((result): result is { ok: false; reason: string } => !result.ok);
    if (failure && mine.every((result) => !result.ok)) {
      outcomes.push({ source: adapter.id, status: "skipped", reason: failure.reason });
      continue;
    }
    const found = mine.flatMap((result) => (result.ok ? result.value : []));
    outcomes.push({ source: adapter.id, status: "ok", items: found.length });
    items.push(...found);
  }
  outcomes.sort((a, b) => SOURCE_IDS.indexOf(a.source) - SOURCE_IDS.indexOf(b.source));

  const identities = active.flatMap((adapter): Identity[] => (adapter.identity ? [adapter.identity.bind(adapter)] : []));
  const enriched = await enrich(fuse(items, identities), active, plan, ctx, started + budget);
  const { candidates } = enriched;
  // What each source could not cover of the window, then what enrichment could not read.
  const notes = [
    ...active.flatMap((adapter) => {
      const note = adapter.coverage?.(settings.windowDays);
      return note ? [note] : [];
    }),
    ...enriched.notes,
  ];
  const scored = markKeepers(scoreCandidates(candidates, plan, ctx.now, settings.windowDays), plan);
  const ranked = selectRanked(scored, RANKED_KEPT[settings.depth], KEEPER_SLOTS[settings.depth]);
  const stories = clusters(ranked, identities);
  const solid = stories.filter(
    ({ lead }) => lead.grounded !== false && lead.relevance >= SOLID_RELEVANCE && lead.item.date !== null,
  ).length;
  return {
    plan,
    windowDays: settings.windowDays,
    stories,
    outcomes,
    found: items.length,
    demoted: scored.filter((c) => c.grounded === false).length,
    solid,
    notes,
  };
}

/**
 * Each adapter that enriches gets its best on-topic candidates (scoring.ts
 * `enrichmentOrder`, up to its slots for the depth), side by side, within
 * what is left of the budget. What comes back replaces the candidate's item;
 * an adapter that fails or runs out of time leaves its items as found.
 */
async function enrich(
  fused: Candidate[],
  adapters: SourceAdapter[],
  plan: TopicPlan,
  ctx: SourceContext,
  deadline: number,
): Promise<{ candidates: Candidate[]; notes: string[] }> {
  const jobs = adapters.flatMap((adapter) => {
    if (!adapter.enrich || !adapter.enrichSlots) return [];
    const mine = fused.map((c) => c.item).filter((item) => item.source === adapter.id);
    const chosen = enrichmentOrder(mine, plan.entities).slice(0, adapter.enrichSlots[ctx.depth]);
    return chosen.length ? [{ chosen, work: adapter.enrich(chosen, ctx) }] : [];
  });
  if (!jobs.length) return { candidates: fused, notes: [] };
  const settled = await settleBy(
    jobs.map((job) => job.work),
    deadline,
    ctx.signal,
  );
  const replaced = new Map<ResearchItem, ResearchItem>();
  const notes: string[] = [];
  jobs.forEach((job, i) => {
    const result = settled[i]!;
    if (!result.ok) return;
    job.chosen.forEach((item, k) => {
      const next = result.value.items[k];
      if (next && next.url === item.url) replaced.set(item, next);
    });
    if (result.value.note) notes.push(result.value.note);
  });
  return { candidates: fused.map((c) => ({ ...c, item: replaced.get(c.item) ?? c.item })), notes };
}
