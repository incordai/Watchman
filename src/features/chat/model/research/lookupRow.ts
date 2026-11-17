import { cleanText, count, safeUrl, TITLE_CHARS } from "./text";
import type { ResearchItem } from "./types";

/*
 * One row of `watchman app research` (agentResearch.ts): what a coding agent
 * gets back from every source, short and in one shape: a title, an address, a
 * summary and a date, with stars, downloads, the version and the licence
 * where the source has them. Every text is cleaned and cut by text.ts first,
 * so a row carries plain text only; it reaches the agent as data.
 */

/** A row's summary is cut here. */
export const SUMMARY_CHARS = 300;
const VERSION_CHARS = 60;
const LICENCE_CHARS = 80;

export type ResearchRow = {
  title: string;
  url: string;
  summary: string;
  /** When it was published, released or last changed (ISO), or null when the source does not say. */
  date: string | null;
  stars?: number;
  downloads?: number;
  version?: string;
  licence?: string;
  /** The source it came from, on an answer that mixes several (the engine's auto and hf). */
  source?: string;
  /** The audience's counts, in the source's own units (the engine's discussion sources). */
  engagement?: { score?: number; comments?: number; views?: number; reactions?: number; volume?: number; liquidity?: number };
  /** Where it was posted: `r/sub`, a channel, a repository, `u/author`. */
  where?: string;
  /** Its body or snippet, longer than the summary (a transcript up to 1,500 characters). */
  text?: string;
};

export type RowFields = {
  title: unknown;
  url: unknown;
  summary?: unknown;
  date?: unknown;
  stars?: unknown;
  downloads?: unknown;
  version?: unknown;
  licence?: unknown;
};

/** An ISO date (a year, a month, a day or a moment) as the source wrote it, or null for anything else. */
export function isoDate(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 40 || !/^\d{4}(-\d{2}){0,2}(T|$)/.test(raw)) return null;
  return Number.isNaN(Date.parse(raw)) ? null : raw;
}

/** A row from a source's fields, or null when it has no title or no http(s) address. */
export function row(fields: RowFields): ResearchRow | null {
  const title = cleanText(fields.title, TITLE_CHARS);
  const url = safeUrl(fields.url);
  if (!title || !url) return null;
  const out: ResearchRow = { title, url, summary: cleanText(fields.summary, SUMMARY_CHARS), date: isoDate(fields.date) };
  const stars = count(fields.stars);
  const downloads = count(fields.downloads);
  const version = cleanText(fields.version, VERSION_CHARS);
  const licence = cleanText(fields.licence, LICENCE_CHARS);
  if (stars !== undefined) out.stars = Math.round(stars);
  if (downloads !== undefined) out.downloads = Math.round(downloads);
  if (version) out.version = version;
  if (licence) out.licence = licence;
  return out;
}

/** Rows from `fields`, those that are rows, at most `limit`. */
export function rows(fields: RowFields[], limit: number): ResearchRow[] {
  return fields.flatMap((f) => row(f) ?? []).slice(0, limit);
}

/** A chat research item (sources/*.ts) as a row: its counts and place lead the summary. */
export function itemRow(item: ResearchItem): ResearchRow | null {
  const lead = [item.stats, item.where].filter(Boolean).join(", ");
  return row({ title: item.title, url: item.url, summary: lead ? `${lead}. ${item.text}` : item.text, date: item.date });
}

/** The words of a query worth matching on: letters and digits, three or more long, lower case. */
export function queryWords(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu) ?? [])]
    .map((word) => word.replace(/[.-]+$/, ""))
    .filter((word) => word.length >= 3);
}
