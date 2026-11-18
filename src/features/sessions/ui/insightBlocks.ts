// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { parseMarkdownIntoBlocks } from "streamdown";

/**
 * An agent's "insight" aside, as Claude Code writes it:
 *
 *   `★ Insight ─────────────────────────────────────`
 *   - point one
 *   `─────────────────────────────────────────────────`
 *
 * The rulers are inline-code lines, so Markdown alone shows them as two code
 * chips full of dashes, and it splits the aside across blocks: the opening
 * line is a paragraph, and the closing line usually joins the list above it
 * as a lazy continuation line. Streamdown renders each block on its own
 * (`parseMarkdownIntoBlocks`), so the aside is put back together here, at
 * the block split, into one block that AgentMarkdown draws as a card.
 */

// The closing backtick is optional on both rulers: a reply that is still
// streaming may have sent only part of the line.
const OPENER = /^[ \t]*`★[ \t]*Insight\b[ \t─━]*`?[ \t\r]*$/u;
const CLOSER = /^[ \t]*`[─━]+`?[ \t\r]*$/u;
// The first character of a closing ruler, before any dash has streamed in.
const CLOSER_START = /^[ \t]*`[ \t\r]*$/;
const FENCE = /^ {0,3}(?:```|~~~)/;

/**
 * Streamdown's block split, with each insight aside joined into a single
 * block that runs from its opening line through its closing line. An aside
 * whose closing line has not arrived yet runs to the end of the text. The
 * blocks still join back into exactly `markdown`. Fenced code is never
 * searched, so a ruler quoted inside a fence stays code.
 */
export function parseInsightBlocks(markdown: string): string[] {
  const blocks = parseMarkdownIntoBlocks(markdown);
  if (!markdown.includes("★")) return blocks;

  const out: string[] = [];
  let insight: string | null = null;
  for (const block of blocks) {
    if (FENCE.test(block)) {
      if (insight === null) out.push(block);
      else insight += block;
      continue;
    }
    if (insight === null && !block.includes("★")) {
      out.push(block);
      continue;
    }
    let outside = "";
    const lines = block.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i];
      const line = i < lines.length - 1 ? `${text}\n` : text;
      if (!line) continue;
      if (insight !== null) {
        insight += line;
        if (CLOSER.test(text)) {
          out.push(insight);
          insight = null;
        }
      } else if (OPENER.test(text)) {
        if (outside) out.push(outside);
        outside = "";
        insight = line;
      } else {
        outside += line;
      }
    }
    if (outside) out.push(outside);
  }
  if (insight !== null) out.push(insight);
  return out;
}

/**
 * The aside a block from `parseInsightBlocks` holds: its body without the two
 * rulers, and whether the closing ruler has arrived. Null for any other block.
 */
export function readInsightBlock(
  block: string,
): { body: string; closed: boolean } | null {
  // Every block of every reply comes through here on each render, so only an
  // aside's block is split into lines.
  const firstLineEnd = block.indexOf("\n");
  if (!OPENER.test(firstLineEnd < 0 ? block : block.slice(0, firstLineEnd))) {
    return null;
  }
  const lines = block.split("\n");
  let end = lines.length;
  while (end > 1 && !lines[end - 1].trim()) end--;
  let closed = false;
  if (end > 1 && CLOSER.test(lines[end - 1])) {
    closed = true;
    end--;
  } else if (end > 1 && CLOSER_START.test(lines[end - 1])) {
    end--;
  }
  return { body: lines.slice(1, end).join("\n"), closed };
}
