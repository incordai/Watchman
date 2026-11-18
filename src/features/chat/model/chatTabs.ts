// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * The chat page's open conversations as tabs in its top bar, like the session
 * window's (the owner, 2026-10-28). A tab is a chat id, or `null` for the new
 * chat not yet sent (`ChatPage.tsx` shows it while `activeChatId` is null).
 * Pure: `ChatPage.tsx` keeps the list and draws it (`ui/ChatTabs.tsx`).
 */
export type ChatTab = string | null;

/** The first tab list: the new chat. */
export const START_TABS: readonly ChatTab[] = [null];

/**
 * The tabs once `next` is shown, coming from `previous`. A chat already open
 * just becomes the shown one. The new-chat tab becomes the chat it turned
 * into (its first message gave it an id). Otherwise `next` opens beside the
 * tab it was opened from.
 */
export function showInTabs(tabs: readonly ChatTab[], previous: ChatTab, next: ChatTab): ChatTab[] {
  if (tabs.includes(next)) return [...tabs];
  if (previous === null && next !== null && tabs.includes(null)) {
    return tabs.map((tab) => (tab === null ? next : tab));
  }
  return openBeside(tabs, previous, next);
}

/**
 * `tab` opened right of `from` (at the end when `from` is not open), or the
 * tabs as they are when it already is. Never in place of the new chat: the
 * proxy's and the team's tabs (`chatTarget.ts` targetTab) open this way.
 */
export function openBeside(tabs: readonly ChatTab[], from: ChatTab, tab: ChatTab): ChatTab[] {
  if (tabs.includes(tab)) return [...tabs];
  const at = tabs.indexOf(from);
  const copy = [...tabs];
  copy.splice(at < 0 ? copy.length : at + 1, 0, tab);
  return copy;
}

/** A new chat tab, or the one already open (there is one new chat at a time). */
export function withNewTab(tabs: readonly ChatTab[]): ChatTab[] {
  return tabs.includes(null) ? [...tabs] : [...tabs, null];
}

/**
 * Close `tab`. When it was the one shown, its right neighbour shows next, else
 * its left; closing the last tab leaves a new chat, as an empty page would.
 */
export function closeTab(
  tabs: readonly ChatTab[],
  tab: ChatTab,
  shown: ChatTab,
): { tabs: ChatTab[]; shown: ChatTab } {
  const at = tabs.indexOf(tab);
  if (at < 0) return { tabs: [...tabs], shown };
  const rest = tabs.filter((t) => t !== tab);
  if (rest.length === 0) return { tabs: [null], shown: null };
  if (tab !== shown) return { tabs: rest, shown };
  return { tabs: rest, shown: rest[Math.min(at, rest.length - 1)]! };
}
