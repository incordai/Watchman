// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { invoke } from "@tauri-apps/api/core";

/*
 * Research without a model reading the web: the headless browser on this
 * machine (src-tauri/src/web_reader.rs) searches and reads pages, and only the
 * paragraphs that bear on the task reach the answering model. Used by
 * research.ts (`research`, its `reader` option) when ChatPage.tsx finds a
 * reader installed; otherwise research's web-tool worker models do this job.
 * `readTask` also serves a plain reply's own searches (webTool.ts
 * `runSearches`). Research's last-30-days stage (research/stage.ts) does not
 * use it: the memory engine reads those sources with its own Inbrowse
 * (research/sources/engine.ts).
 */

export type WebResult = { title: string; url: string; snippet: string };

/** What the reader read for one reply: the pages' full text, and the part of it the model was given. */
export type ReadTally = { pageChars: number; sentChars: number };

export const newTally = (): ReadTally => ({ pageChars: 0, sentChars: 0 });

/** How status lines and usage footers name the reader doing the web work. */
export const LOCAL_READER_NAME = "the local web reader";

/** One search (web_reader.rs `SearchOutcome`): which engine answered, and why the primary did not when it was the fallback. */
export type WebSearch = { engine: string; note?: string | null; results: WebResult[] };

export interface WebReader {
  search: (query: string) => Promise<WebSearch>;
  page: (url: string) => Promise<string>;
}

/** Pages read per research task: the top results, side by side. */
export const PAGES_PER_TASK = 3;
/** How much of one page's text reaches the answer. */
export const PAGE_CHARS = 2_500;
/** Lines shorter than this are not prose: menus, buttons — or a command under a line of prose. */
const MIN_PASSAGE_CHARS = 40;
/** A short line kept under the prose before it is at most this long… */
const MAX_FOLLOWING_LINE = 200;
/** …and at most this many of them: a longer run of short lines is a menu or sidebar. */
const MAX_FOLLOWING_LINES = 3;
/** Extra weight for a matching line that ends "…:" and the command or value under it. */
const INTRODUCES_BONUS = 2;
const STOP_WORDS = new Set(
  "the and for with that this from what how why when where which who are was were has have does did can will you your into about over than then them they their its our use using".split(
    " ",
  ),
);

export const localWebReader: WebReader = {
  search: (query) => invoke<WebSearch>("web_search", { query }),
  page: (url) => invoke<string>("web_page_text", { url }),
};

/** Whether this machine has a web reader; false off the desktop app too. */
export async function webReaderAvailable(): Promise<boolean> {
  try {
    return (await invoke<{ available: boolean }>("web_reader_status")).available;
  } catch {
    return false;
  }
}

function terms(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu) ?? [])]
    .map((word) => word.replace(/[.-]+$/, ""))
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word));
}

/**
 * The page's passages that bear on `query`, best first by how many of its
 * words they hold, then put back in page order, within `budget` characters.
 * A passage is a line of prose with the short lines right after it — the
 * command or value it introduces ("run this:" then `python -m venv .venv`);
 * short lines anywhere else are menus and buttons, and are dropped.
 * A page sharing no word with the query gives its opening prose instead.
 */
export function relevantPassages(text: string, query: string, budget = PAGE_CHARS): string {
  const passages: { lines: string[]; following: number }[] = [];
  for (const raw of text.split(/\n+/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    const last = passages[passages.length - 1];
    if (!line) continue;
    if (line.length >= MIN_PASSAGE_CHARS) passages.push({ lines: [line], following: 0 });
    else if (last && last.following < MAX_FOLLOWING_LINES && line.length <= MAX_FOLLOWING_LINE) {
      last.lines.push(line);
      last.following += 1;
    }
  }
  const wanted = terms(query);
  const scored = passages.map(({ lines }, index) => {
    const passage = lines.join("\n");
    const lower = passage.toLowerCase();
    const matched = wanted.filter((word) => lower.includes(word)).length;
    // "Run this command:" and what follows it is the answer itself, not talk around it.
    const introduces = matched > 0 && lines.length > 1 && lines[0]!.endsWith(":");
    return { passage, index, score: matched + (introduces ? INTRODUCES_BONUS : 0) };
  });
  const ranked = scored.some((p) => p.score > 0)
    ? scored.filter((p) => p.score > 0).sort((a, b) => b.score - a.score || a.index - b.index)
    : scored;
  const kept: typeof scored = [];
  let used = 0;
  for (const p of ranked) {
    if (used + p.passage.length > budget) {
      if (!kept.length) kept.push({ ...p, passage: p.passage.slice(0, budget) });
      continue;
    }
    kept.push(p);
    used += p.passage.length + 1;
  }
  return kept
    .sort((a, b) => a.index - b.index)
    .map((p) => p.passage)
    .join("\n");
}

/**
 * One research task done by the reader: search it, read the top pages, keep
 * what bears on it. Each source is named with its address so the answer can
 * cite it. A page that will not load is skipped; with no page read at all,
 * the search results' own summaries are what is found.
 *
 * The finding opens with how it was found — the engine, and every page that
 * could not be read and why — so a poor answer names its own cause, to the
 * answering model and to whoever reads the finding in memory.
 */
export async function readTask(
  task: string,
  question: string,
  reader: WebReader,
  /** Counts the pages' full text and what of it was kept: what the reply saved (chatUsage.ts). */
  tally?: ReadTally,
): Promise<string> {
  const { engine, note, results } = await reader.search(task);
  if (!results.length) throw new Error(`Nothing found on the web for "${task}"`);
  const top = results.slice(0, PAGES_PER_TASK);
  const pages = await Promise.allSettled(top.map((result) => reader.page(result.url)));
  const query = `${task} ${question}`;
  const unread: string[] = [];
  const read = top.flatMap((result, i) => {
    const page = pages[i]!;
    if (page.status === "rejected") {
      unread.push(`${result.url} (${reasonOf(page.reason)})`);
      return [];
    }
    const text = relevantPassages(page.value, query);
    if (tally) {
      tally.pageChars += page.value.length;
      tally.sentChars += text.length;
    }
    if (!text) unread.push(`${result.url} (no readable text)`);
    return text ? [`Source: ${result.title} (${result.url})\n${text}`] : [];
  });
  const how = [
    `Searched with ${engine}${note ? ` because ${note}` : ""}.`,
    unread.length ? `Could not read: ${unread.join("; ")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const body = read.length
    ? read.join("\n\n")
    : results.map((r) => `Source: ${r.title} (${r.url})\n${r.snippet}`).join("\n\n");
  return `${how}\n\n${body}`;
}

function reasonOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
