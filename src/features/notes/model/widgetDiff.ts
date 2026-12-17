// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Topic: PenEcho-inspired Unified-Diff Incremental Widget Refinement
 *
 * Applies standard unified diffs (`@@ -a,b +c,d @@`) directly to sandboxed HTML
 * widgets inside Watchman Notes/Pages so AI agents or users refine widgets in place
 * without regenerating the whole block from scratch.
 */

export interface WidgetBlock {
  id: string;
  title: string;
  html: string;
  start: number;
  end: number;
}

export interface DiffApplyResult {
  ok: boolean;
  text: string;
  hunksApplied: number;
  error?: string;
}

/**
 * Extract fenced ```widget or ```html-widget blocks from a note body.
 * Optional first-line title syntax: ```widget title="Latency Calculator"
 */
export function extractWidgetBlocks(markdown: string): WidgetBlock[] {
  const blocks: WidgetBlock[] = [];
  const re = /```(?:widget|html-widget)([^\n]*)\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = re.exec(markdown))) {
    const header = (match[1] ?? "").trim();
    const titleMatch = /title=["']([^"']+)["']/i.exec(header);
    const title = titleMatch?.[1]?.trim() || `Interactive Widget #${idx + 1}`;
    blocks.push({
      id: `widget-${idx + 1}`,
      title,
      html: match[2] ?? "",
      start: match.index,
      end: match.index + match[0].length,
    });
    idx++;
  }
  return blocks;
}

/** Replace one widget block's HTML inside the parent Markdown document cleanly. */
export function replaceWidgetBlockHtml(
  markdown: string,
  widgetIndex: number,
  nextHtml: string,
): string {
  const blocks = extractWidgetBlocks(markdown);
  const target = blocks[widgetIndex];
  if (!target) return markdown;
  const normalized = nextHtml.endsWith("\n") ? nextHtml : `${nextHtml}\n`;
  const fenced = `\`\`\`widget title="${target.title.replace(/"/g, "'")}"\n${normalized}\`\`\``;
  return markdown.slice(0, target.start) + fenced + markdown.slice(target.end);
}

interface Hunk {
  oldStart: number;
  lines: string[];
}

function parseUnifiedDiff(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  const rawLines = patch.replace(/\r\n?/g, "\n").split("\n");
  let current: Hunk | null = null;
  for (const line of rawLines) {
    const hdr = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
    if (hdr) {
      current = { oldStart: Math.max(1, Number(hdr[1])), lines: [] };
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("\\ No newline")) continue;
    if (line.startsWith(" ") || line.startsWith("+") || line.startsWith("-")) {
      current.lines.push(line);
    }
  }
  return hunks;
}

/**
 * Apply a standard unified diff patch to `original` text.
 * Supports exact line placement plus bounded fuzzy search (±25 lines) when line numbers drift.
 */
export function applyUnifiedDiff(original: string, patch: string): DiffApplyResult {
  const hunks = parseUnifiedDiff(patch);
  if (hunks.length === 0) {
    return { ok: false, text: original, hunksApplied: 0, error: "No valid @@ unified-diff hunks found." };
  }

  let lines = original.replace(/\r\n?/g, "\n").split("\n");
  let offset = 0;
  let applied = 0;

  for (const hunk of hunks) {
    const expectedOld: string[] = [];
    const replacement: string[] = [];
    for (const l of hunk.lines) {
      if (l.startsWith(" ")) {
        expectedOld.push(l.slice(1));
        replacement.push(l.slice(1));
      } else if (l.startsWith("-")) {
        expectedOld.push(l.slice(1));
      } else if (l.startsWith("+")) {
        replacement.push(l.slice(1));
      }
    }

    const baseIdx = Math.max(0, hunk.oldStart - 1 + offset);
    const matchesAt = (pos: number): boolean => {
      if (pos < 0 || pos + expectedOld.length > lines.length) return false;
      for (let i = 0; i < expectedOld.length; i++) {
        if (lines[pos + i] !== expectedOld[i]) return false;
      }
      return true;
    };

    let matchPos = -1;
    if (expectedOld.length === 0) {
      matchPos = Math.min(baseIdx, lines.length);
    } else if (matchesAt(baseIdx)) {
      matchPos = baseIdx;
    } else {
      for (let delta = 1; delta <= 25; delta++) {
        if (matchesAt(baseIdx + delta)) {
          matchPos = baseIdx + delta;
          break;
        }
        if (matchesAt(baseIdx - delta)) {
          matchPos = baseIdx - delta;
          break;
        }
      }
    }

    if (matchPos < 0) {
      return {
        ok: false,
        text: original,
        hunksApplied: applied,
        error: `Hunk at line ${hunk.oldStart} did not match current widget HTML.`,
      };
    }

    lines = [
      ...lines.slice(0, matchPos),
      ...replacement,
      ...lines.slice(matchPos + expectedOld.length),
    ];
    offset += replacement.length - expectedOld.length;
    applied++;
  }

  return { ok: true, text: lines.join("\n"), hunksApplied: applied };
}
