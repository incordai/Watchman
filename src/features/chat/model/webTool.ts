// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * Web search in a plain Chat reply (Research off), when this machine has a web
 * reader (webReader.ts): the answering model may ask for searches instead of
 * answering; ChatPage.tsx runs them with the reader, for no model tokens, and
 * asks again with what was found. A reply that needs no web costs one call,
 * as before. Research mode plans its own searches instead (research.ts).
 */

import type { Finding } from "./research";
import { readTask, type ReadTally, type WebReader } from "./webReader";

/**
 * Runs a reply's searches with the reader, side by side: each search's
 * findings, or why it failed. `onDone` hears each one finish (the status line).
 */
export async function runSearches(
  queries: readonly string[],
  question: string,
  reader: WebReader,
  onDone: (done: number) => void = () => {},
  tally?: ReadTally,
): Promise<Finding[]> {
  let done = 0;
  return Promise.all(
    queries.map(async (task): Promise<Finding> => {
      try {
        return { task, text: await readTask(task, question, reader, tally) };
      } catch (reason) {
        return { task, text: reason instanceof Error ? reason.message : String(reason), failed: true };
      } finally {
        onDone((done += 1));
      }
    }),
  );
}

/** The most searches one request may ask for. */
export const MAX_SEARCHES = 3;

/** Put in the prompt by chatPrompt.ts (`tools`). */
export const WEB_TOOL_RULES =
  "You can look things up on the web. When a good answer needs current or specific facts you are not " +
  "sure of (news, recent releases, versions, prices, schedules, documentation details), reply with ONLY " +
  `1 to ${MAX_SEARCHES} lines of the form \`SEARCH: <search words>\` and nothing else; the results come back ` +
  "to you and you answer then. If you can answer well without the web, answer directly. Never mention this " +
  "mechanism to the user.";

const REQUEST_LINE = /^SEARCH:\s*(.+)$/i;
const REQUEST_START = "SEARCH:";

/**
 * The searches a reply asks for: every non-empty line a `SEARCH:` line, at
 * most `MAX_SEARCHES` used. Null for an ordinary answer.
 */
export function searchRequests(reply: string): string[] | null {
  const lines = reply
    .split("\n")
    .map((line) => line.replace(/^[`*\s]+|[`*\s]+$/g, ""))
    .filter(Boolean);
  if (!lines.length) return null;
  const queries: string[] = [];
  for (const line of lines) {
    const match = REQUEST_LINE.exec(line);
    if (!match) return null;
    const query = match[1]!.trim();
    if (query) queries.push(query);
  }
  return queries.length ? queries.slice(0, MAX_SEARCHES) : null;
}

/** A reply still streaming in that may yet turn out to be a search request: not shown meanwhile. */
export function mayBeSearchRequest(partial: string): boolean {
  const start = partial.replace(/^[`*\s]+/, "").slice(0, REQUEST_START.length).toUpperCase();
  return REQUEST_START.startsWith(start);
}
