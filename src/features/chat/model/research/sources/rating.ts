// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Helpers the source adapters (sources/*.ts) share to rate and word their own
 * items: each adapter places its audience counts on a 0–100 log scale whose
 * reference is "a very high count on that platform", so a 250-upvote thread
 * and a 380-point story land near each other (the scales follow
 * last30days-skill's per-source log references; see types.ts).
 */

/** 0–100: `raw` (a weighted sum of log1p counts) between `floor` and `ref`. */
export function logScale(raw: number, ref: number, floor = 0): number {
  return Math.round(100 * Math.max(0, Math.min(1, (raw - floor) / (ref - floor))));
}

export function log1p(n: number | undefined): number {
  return Math.log1p(Math.max(0, n ?? 0));
}

/** "155 upvotes", "1 upvote": `word` is the plural; one drops its final "s". */
export function countWord(n: number | undefined, word: string): string {
  if (n === undefined) return "";
  const rounded = Math.round(n);
  return `${rounded.toLocaleString("en-US")} ${rounded === 1 ? word.replace(/s$/, "") : word}`;
}

export function money(n: number | undefined, word: string): string {
  if (!n) return "";
  const amount = n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}k` : `$${Math.round(n)}`;
  return `${amount} ${word}`;
}

/** Non-empty parts joined: "155 upvotes, 97 comments". */
export function words(...parts: string[]): string {
  return parts.filter(Boolean).join(", ");
}
