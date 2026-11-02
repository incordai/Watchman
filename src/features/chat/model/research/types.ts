import type { Depth } from "./topic";

/*
 * The shapes Research's last-30-days stage passes between its parts.
 *
 * THE SEAM: every source is one `SourceAdapter` (sources/*.ts). Its input is
 * a query plus the window (`sinceDays`) and depth; its output is normalized
 * `ResearchItem`s. Fetching, parsing, the source's own engagement scale, its
 * address identity and any enrichment (Reddit comments, YouTube captions)
 * all live inside the adapter. Everything after it — planning (topic.ts),
 * fusion (fusion.ts), grounding, scoring and keepers (scoring.ts),
 * clustering, findings (findings.ts) — reads only the normalized fields and
 * never names a source. Moving a source into Inbrowse as an MCP tool later
 * means replacing that one adapter.
 *
 * The method — a planner's primary entity, keyless community sources limited
 * to a recent window, fusion by URL, entity grounding, engagement keepers —
 * follows last30days-skill by Matt Van Horn (github.com/mvanhorn/last30days-skill,
 * MIT). This is Watchman's own TypeScript, written from that project's design
 * notes; none of its code is used.
 */

/** The keyless sources, in the order the Settings page lists them. */
export const SOURCE_IDS = ["web", "reddit", "hackernews", "youtube", "polymarket", "github", "x"] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

/** How each source is named to the user and to the answering model. */
export const SOURCE_NAMES: Record<SourceId, string> = {
  web: "Web",
  reddit: "Reddit",
  hackernews: "Hacker News",
  youtube: "YouTube",
  polymarket: "Polymarket",
  github: "GitHub",
  x: "X",
};

/** The audience counts a source reports, in its own units; absent when it reports none. */
export type Engagement = {
  score?: number;
  comments?: number;
  views?: number;
  reactions?: number;
  volume?: number;
  liquidity?: number;
};

/** One piece of evidence from one source, normalized. Every text field is already clamped and tag-free. */
export type ResearchItem = {
  source: SourceId;
  /** The evidence's own address (the thread, the video, the market): http(s) only. */
  url: string;
  title: string;
  /** Its body or snippet. */
  text: string;
  /** When it was posted (ISO), or null when the source does not say (web results). */
  date: string | null;
  /** Raw counts, in the source's units. */
  engagement: Engagement;
  /** The audience's response on 0–100, on the adapter's own log scale; null when the source has none. */
  audience: number | null;
  /** How much the source's items are worth as evidence, 0–1. */
  quality: number;
  /** A discussion thread: may be an engagement keeper (scoring.ts markKeepers). */
  thread: boolean;
  /** The counts in words, for findings: "155 upvotes, 97 comments". */
  stats: string;
  /** Where it was posted: `r/sub`, a channel, a repository. */
  where?: string;
  /** What it links to, so it can join the same story found elsewhere (fusion.ts sameStory). */
  link?: string;
  /** What enrichment read (top comments, a transcript), each with a label; counted for grounding. */
  extras?: { label: string; lines: string[] }[];
  /** The adapter's own id for the item (Reddit's post id), opaque to everything else. */
  native?: string;
  /** The subquery that found it, and its place in that source's list (0 = first). */
  query: string;
  rank: number;
};

/** What an adapter is handed: the fetch path, the clock, the window and depth. */
export type SourceContext = {
  fetchRaw: RawFetcher;
  /** The run's "now", in ms. */
  now: number;
  /** How far back evidence may be (Settings › Research; window.ts WINDOW_CHOICES). */
  sinceDays: number;
  depth: Depth;
  /** How many items to ask for. */
  limit: number;
  signal?: AbortSignal;
};

/** One source. Only pipeline.ts calls it; nothing else knows which source an item came from beyond its name. */
export interface SourceAdapter {
  id: SourceId;
  /** Items for one query inside the window. Throws when the source can't be read (named, then skipped). */
  search(query: string, ctx: SourceContext): Promise<ResearchItem[]>;
  /** Also asked for the plan's follow-up subqueries, not only the primary one. */
  followUps: boolean;
  /** A note for the findings when it cannot cover the window as set (a provider that reaches less far back). */
  coverage?(sinceDays: number): string | null;
  /** The canonical identity of an address this source knows (a thread under any of its spellings), or null. */
  identity?(url: string): string | null;
  /** Items it may enrich per run, by depth. */
  enrichSlots?: Record<Depth, number>;
  /**
   * Reads more for its best items (handed best first, already chosen as on
   * topic): returns them with what was read, and a note on what could not be.
   */
  enrich?(items: ResearchItem[], ctx: SourceContext): Promise<{ items: ResearchItem[]; note?: string }>;
}

/**
 * Fetches one public http(s) address and returns its body as sent. The
 * default is this machine's web reader (fetcher.ts `readerFetcher`); tests
 * pass recorded responses.
 */
export type RawFetcher = (url: string, signal?: AbortSignal) => Promise<string>;

/** How one source did in a run: what it found, or why it was skipped. */
export type SourceOutcome =
  | { source: SourceId; status: "ok"; items: number }
  | { source: SourceId; status: "skipped"; reason: string };
