// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore, type CSSProperties } from "react";

/**
 * Where the app's floating notices render: one stack, at the bottom right of
 * the window on the desktop and across the bottom of the screen on a phone or
 * tablet, kept above the message box and the footer (`NoticeStack.tsx`, which
 * App.tsx mounts once and which registers itself here). Before, each notice
 * placed itself: the approvals at the top right, the decision cards at the
 * bottom right, the errors at the bottom left, and on a phone all of them in a
 * tray behind the footer's bell (Ravi, 2026-11-02: all of them together at the
 * bottom, floating over any page, seen without opening anything).
 *
 * Used by every notice that floats: `ErrorToasts.tsx`, `IncordCardToasts.tsx`
 * (notifications), `ApprovalToasts.tsx`, `ReminderNotices.tsx` (sessions),
 * `HarnessUpdateNotice.tsx` (providers) and `app/web/WebUnsupportedNotice.tsx`.
 * Each portals one group into the stack (`noticeGroup`), marks its items with
 * `data-notice`, and takes its place in the stack's order by kind.
 */
let stack: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** Called by the stack as it mounts (with its element) and unmounts (null). */
export function setNoticeStack(element: HTMLElement | null) {
  if (stack === element) return;
  stack = element;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const currentStack = () => stack;

/**
 * The element a notice portals into, or null until the stack has mounted; a
 * notice renders nothing then, and appears once it is there.
 */
export function useNoticeLayer(): HTMLElement | null {
  return useSyncExternalStore(subscribe, currentStack, currentStack);
}

/**
 * The stack's order, top to bottom: what can wait at the top, what an agent is
 * waiting on nearest the corner, the decision cards last as they always were.
 */
export const NOTICE_ORDER = {
  update: 1,
  reminder: 2,
  unsupported: 3,
  error: 4,
  approval: 5,
  decision: 6,
} as const;

export type NoticeKind = keyof typeof NOTICE_ORDER;

/**
 * The props of a notice's group in the stack: its place in the order, and no
 * box of its own that catches the pointer (its cards do). The stack lays the
 * groups out and scrolls them; a group never positions or scrolls itself.
 */
export function noticeGroup(kind: NoticeKind): {
  "data-notice-group": NoticeKind;
  className: string;
  style: CSSProperties;
} {
  return {
    "data-notice-group": kind,
    className: "pointer-events-none flex shrink-0 flex-col gap-2",
    style: { order: NOTICE_ORDER[kind] },
  };
}
