// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { openLink } from "../../browser/model/openLink";

/**
 * Clickable links in the terminal (`ui/TerminalView.tsx`): plain http(s)
 * addresses a program prints, found here, and OSC 8 hyperlinks, which xterm
 * finds itself and hands to the same `openTerminalLink`. A click that presses
 * and releases on a link opens it through `browser/model/openLink.ts`
 * (Watchman Browser, or the system browser per Settings); a drag still
 * selects text. Any other scheme (file:, javascript:, ...) does nothing.
 *
 * From upstream MonoCode e6f58da1 (Open terminal links on click), which
 * brought its native terminal to what its web terminal did with the xterm
 * web-links addon (upstream 22050808). Watchman finds the addresses itself
 * rather than adding that dependency.
 */

/** One terminal cell, as xterm's buffer gives it: its text and its width (2 for a wide character, 0 for the cell a wide one covers). */
export type TerminalCell = { chars: string; width: number };

/** A link on one terminal row: its first and last cell, 1-based and inclusive, as xterm's link ranges count them. */
export type TerminalLink = { url: string; startColumn: number; endColumn: number };

const URL_PATTERN = /https?:\/\/[^\s"'<>`]+/gi;
/** Left off the end of an address: what ends a sentence around it. */
const TRAILING = /[.,;:!?]+$/;
const PAIRS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/** True for an address the terminal may open: http or https only. */
export function isOpenableTerminalLink(uri: string): boolean {
  return /^https?:\/\/[^\s/]/i.test(uri.trim());
}

/** Opens an http(s) link through `openLink`; anything else, or a failure to open, is ignored. */
export function openTerminalLink(uri: string): void {
  if (!isOpenableTerminalLink(uri)) return;
  void openLink(uri.trim()).catch(() => undefined);
}

/**
 * The http(s) addresses on one terminal row. Trailing sentence punctuation
 * and a closing bracket with no opening one inside the address (`(see
 * https://x.dev/a)`) are left off. Columns count cells, so a wide character
 * before an address does not shift its range.
 */
export function terminalLinks(cells: readonly TerminalCell[]): TerminalLink[] {
  let text = "";
  const columnOf: number[] = [];
  cells.forEach((cell, index) => {
    if (cell.width === 0) return;
    const chars = cell.chars || " ";
    for (let i = 0; i < chars.length; i += 1) columnOf.push(index + 1);
    text += chars;
  });
  const links: TerminalLink[] = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = trimAddress(match[0]);
    if (!isOpenableTerminalLink(url)) continue;
    const start = match.index ?? 0;
    const end = start + url.length - 1;
    links.push({
      url,
      startColumn: columnOf[start]!,
      endColumn: columnOf[end]!,
    });
  }
  return links;
}

function trimAddress(raw: string): string {
  let url = raw;
  for (;;) {
    const before = url;
    url = url.replace(TRAILING, "");
    const last = url.slice(-1);
    const open = last ? PAIRS[last] : undefined;
    if (open && count(url, last!) > count(url, open)) url = url.slice(0, -1);
    if (url === before) return url;
  }
}

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}
