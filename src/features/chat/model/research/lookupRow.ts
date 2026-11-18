// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { cleanText, count, safeUrl, TITLE_CHARS } from "./text";

/*
 * One row of research as the memory engine answers it (`POST /v1/memory/research`, the same shape for `watchman
 * app research`, agentResearch.ts, and Chat research, sources/engine.ts): a title, an address, a summary and a
 * date, with stars, downloads, the version and the licence where the source has them, and a discussion source's
 * counts, place and text. `row` checks an answered row again on this side (plain text, an http(s) address, an
 * ISO date), so a row carries plain text only; it reaches an agent or a model as data.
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
  /** What it links to (a Hacker News story's own address, a paper's code), so the same story found elsewhere joins it. */
  link?: string;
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
