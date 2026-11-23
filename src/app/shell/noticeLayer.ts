// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useSyncExternalStore } from "react";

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
 * `HarnessUpdateNotice.tsx` (providers), `AgentMailDraftCards.tsx` (spaces: an
 * agent's email reply waiting for the owner) and `app/web/WebUnsupportedNotice.tsx`.
 * Each portals one group into the stack (`noticeGroup`) and marks its direct
 * child cards with `data-notice`. The stack orders cards across all groups.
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

export type NoticeKind = "update" | "reminder" | "unsupported" | "error" | "approval" | "decision";

/**
 * Groups identify the source of a card. Their children share one layout.
 */
export function noticeGroup(kind: NoticeKind): {
  "data-notice-group": NoticeKind;
  className: string;
} {
  return {
    "data-notice-group": kind,
    className: "contents pointer-events-none",
  };
}
