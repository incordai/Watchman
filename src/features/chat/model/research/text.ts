// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Making untrusted web text safe to carry: every adapter (sources/*.ts) runs
 * titles, bodies and comments through `cleanText`, and every address through
 * `safeUrl`, before an item leaves it. What survives is plain text of bounded
 * size; it reaches the answering model as data (findings.ts) and is never put
 * into the page as HTML.
 */

/** A title is cut here. */
export const TITLE_CHARS = 200;
/** A body or snippet is cut here. */
export const TEXT_CHARS = 600;
/** One comment is cut here. */
export const COMMENT_CHARS = 280;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

/** Control characters, zero-width marks and line/paragraph separators: never part of readable text. */
const INVISIBLE = new RegExp(
  `[${[
    [0x00, 0x1f],
    [0x7f, 0x9f],
    [0x200b, 0x200f],
    [0x2028, 0x2029],
  ]
    .map(([from, to]) => `${hex(from!)}-${hex(to!)}`)
    .join("")}]`,
  "g",
);

function hex(n: number): string {
  return `\\u${n.toString(16).padStart(4, "0")}`;
}

/** HTML character references turned back into characters. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*|#39);/gi, (whole, name: string) => {
    const lower = name.toLowerCase();
    if (lower.startsWith("#x")) return codePoint(parseInt(lower.slice(2), 16)) ?? whole;
    if (lower.startsWith("#")) return codePoint(parseInt(lower.slice(1), 10)) ?? whole;
    return ENTITIES[lower] ?? whole;
  });
}

function codePoint(n: number): string | undefined {
  return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : undefined;
}

/**
 * Plain text from untrusted markup or text: tags dropped (block tags become
 * spaces), references decoded, control characters and runs of space folded,
 * any angle bracket left turned into a look-alike so nothing reads as a tag
 * or closes a prompt's own `<research_findings>` fence, and cut to `max`.
 */
export function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== "string" || !raw) return "";
  const text = decodeEntities(raw.slice(0, max * 20).replace(/<[^>]*>/g, " "))
    .replace(INVISIBLE, " ")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** `raw` as an absolute http(s) address, or null for anything else. */
export function safeUrl(raw: unknown, base?: string): string | null {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2_048) return null;
  try {
    const url = new URL(raw.trim(), base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** A finite, non-negative count, or undefined. */
export function count(raw: unknown): number | undefined {
  const n = typeof raw === "string" ? Number(raw.replace(/,/g, "")) : raw;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
}
