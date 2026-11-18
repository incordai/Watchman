// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { Engagement, ResearchItem } from "./types";

/*
 * Fusion: every copy of one item, across subqueries and sources, merged into
 * one candidate by its address's identity, keeping the richer copy (the one
 * enrichment read more for, or with more text) and the best counts; and
 * clustering: candidates that are the same story (a post and the page it
 * links to, or near-identical titles) grouped so the story is cited once with
 * its other sources beside it. Called by pipeline.ts between the adapters
 * (sources/*.ts) and scoring.ts. Source-agnostic: an address's identity on a
 * site (a Reddit thread under any of its spellings) comes from that source's
 * adapter (`SourceAdapter.identity`), handed in as `identities`.
 */

/** RRF's damping constant: a first place counts 1/61, a tenth 1/70. */
export const RRF_K = 60;

/** Site-specific identities of an address (adapters' `identity`), tried before the generic rules. */
export type Identity = (url: string) => string | null;

export type Candidate = {
  item: ResearchItem;
  /** Normalized address: its identity across streams. */
  key: string;
  /** Every stream that found it: source, subquery, place. */
  copies: { source: ResearchItem["source"]; query: string; rank: number }[];
  /** Reciprocal-rank fusion of its places in every stream. */
  rrf: number;
};

const TRACKING = /^(utm_[a-z]+|fbclid|gclid|ref|ref_src|si|feature|share_id)$/i;
const HOST_PREFIX = /^(www|m|mobile)\./;

/**
 * One identity per thing: a source's own identity when it knows the address,
 * else the address with scheme, host prefix, tracking parameters, fragment
 * and trailing slash left out.
 */
export function normalizeUrl(raw: string, identities: readonly Identity[] = []): string {
  for (const identity of identities) {
    const known = identity(raw);
    if (known) return known;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw.trim().toLowerCase();
  }
  const host = url.hostname.toLowerCase().replace(HOST_PREFIX, "");
  const params = [...url.searchParams.entries()]
    .filter(([name]) => !TRACKING.test(name))
    .sort(([a], [b]) => a.localeCompare(b));
  const query = params.length ? `?${new URLSearchParams(params)}` : "";
  return `${host}${url.pathname.replace(/\/+$/, "")}${query}`;
}

/** How much a copy carries: what enrichment read first, then text, a date, and counts. */
function richness(item: ResearchItem): number {
  const counts = Object.values(item.engagement).reduce<number>((sum, n) => sum + Math.log1p(n ?? 0), 0);
  const extras = (item.extras ?? []).reduce((sum, extra) => sum + extra.lines.length, 0);
  return extras * 10_000 + item.text.length * 2 + (item.date ? 100 : 0) + counts;
}

function bestCounts(a: Engagement, b: Engagement): Engagement {
  const merged: Engagement = { ...a };
  for (const [field, value] of Object.entries(b) as [keyof Engagement, number | undefined][]) {
    if (value !== undefined && (merged[field] === undefined || value > merged[field]!)) merged[field] = value;
  }
  return merged;
}

/** All copies merged by identity; first-seen order kept. */
export function fuse(items: ResearchItem[], identities: readonly Identity[] = []): Candidate[] {
  const byKey = new Map<string, Candidate>();
  for (const item of items) {
    const key = normalizeUrl(item.url, identities);
    const copy = { source: item.source, query: item.query, rank: item.rank };
    const found = byKey.get(key);
    if (!found) {
      byKey.set(key, { item, key, copies: [copy], rrf: 1 / (RRF_K + item.rank + 1) });
      continue;
    }
    const richer = richness(item) > richness(found.item) ? item : found.item;
    const audience = Math.max(found.item.audience ?? -1, item.audience ?? -1);
    found.item = {
      ...richer,
      engagement: bestCounts(found.item.engagement, item.engagement),
      audience: audience < 0 ? null : audience,
    };
    found.copies.push(copy);
    found.rrf += 1 / (RRF_K + item.rank + 1);
  }
  return [...byKey.values()];
}

function titleWords(title: string): Set<string> {
  return new Set(title.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
}

/** Whether two candidates are one story: one links to the other, or their titles are near the same. */
export function sameStory(a: Candidate, b: Candidate, identities: readonly Identity[] = []): boolean {
  const link = (c: Candidate) => (c.item.link ? normalizeUrl(c.item.link, identities) : null);
  const [la, lb] = [link(a), link(b)];
  if (la && (la === b.key || la === lb)) return true;
  if (lb && lb === a.key) return true;
  const x = titleWords(a.item.title);
  const y = titleWords(b.item.title);
  if (x.size < 4 || y.size < 4) return false;
  const shared = [...x].filter((word) => y.has(word)).length;
  return shared / (x.size + y.size - shared) >= 0.7;
}

/**
 * Candidates (best first) grouped into stories: each group led by its best
 * candidate, the rest of the group beside it, in the order given.
 */
export function clusters<T extends Candidate>(ranked: T[], identities: readonly Identity[] = []): { lead: T; also: T[] }[] {
  const groups: { lead: T; also: T[] }[] = [];
  for (const candidate of ranked) {
    const group = groups.find(
      (g) => sameStory(g.lead, candidate, identities) || g.also.some((c) => sameStory(c, candidate, identities)),
    );
    if (group) group.also.push(candidate);
    else groups.push({ lead: candidate, also: [] });
  }
  return groups;
}
