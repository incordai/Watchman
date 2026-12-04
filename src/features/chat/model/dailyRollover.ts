// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { ChatThread } from "./chatStore";

/*
 * Daily auto-rollover for the standalone Personal Chat window.
 *
 * Each local calendar day gets its own fresh dated personal assistant chat
 * (e.g. "Dec 1, 2026 — Daily Assistant") so days never mix, while yesterday's
 * chat stays accessible in the sidebar and can be referenced as carry-over.
 */

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Formats `now` as `"YYYY-MM-DD"` in the user's local timezone. */
export function localDateKey(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** Returns the previous local calendar day's `"YYYY-MM-DD"` key. */
export function previousDateKey(dateKey: string): string {
  const match = DATE_KEY_RE.exec(dateKey.trim());
  if (!match) {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    return localDateKey(yesterday);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const prev = new Date(year, month - 1, day - 1);
  return localDateKey(prev);
}

/** Formats a `"YYYY-MM-DD"` key into a clean dated title, e.g. `"Dec 1, 2026 — Daily Assistant"`. */
export function dailyChatTitle(dateKey: string): string {
  const match = DATE_KEY_RE.exec(dateKey.trim());
  if (!match) return `${dateKey} — Daily Assistant`;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  const monthName = SHORT_MONTHS[monthIndex];
  if (!monthName || day < 1 || day > 31) return `${dateKey} — Daily Assistant`;
  return `${monthName} ${day}, ${year} — Daily Assistant`;
}

/** True when `chat` is a dated Daily Assistant history thread (eligible to host assistant notifications). */
export function isDailyAssistantChat(
  chat: Pick<ChatThread, "dailyDate" | "title"> | null | undefined,
): boolean {
  if (!chat) return false;
  if (chat.dailyDate && DATE_KEY_RE.test(chat.dailyDate.trim())) return true;
  return /\s—\sDaily Assistant$/i.test(chat.title.trim());
}

/** Derives the `"YYYY-MM-DD"` local date key associated with a chat thread (or today when absent). */
export function chatDateKey(
  chat: Pick<ChatThread, "dailyDate" | "createdAt" | "updatedAt"> | null | undefined,
  fallbackNow: Date = new Date(),
): string {
  if (chat?.dailyDate && DATE_KEY_RE.test(chat.dailyDate.trim())) {
    return chat.dailyDate.trim();
  }
  const ts = chat?.updatedAt || chat?.createdAt;
  if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) {
    return localDateKey(new Date(ts));
  }
  return localDateKey(fallbackNow);
}

export interface DailyRolloverResult {
  chat: ChatThread;
  dateKey: string;
  created: boolean;
  /** Yesterday's `"YYYY-MM-DD"` key if a chat existed for yesterday, else `null`. */
  carryOverDate: string | null;
}

/**
 * Ensures a Personal Chat thread exists for today's local date (`YYYY-MM-DD`).
 *
 * Checks existing `chats` for `dailyDate === todayKey` or matching `dailyChatTitle(todayKey)`.
 * If none exists, calls `createChat(todayKey, todayTitle, now)` to create a fresh daily thread
 * so conversations from different days never mix.
 */
export function ensureTodayAssistantChat(
  chats: readonly ChatThread[],
  createChat: (dateKey: string, title: string, now: Date) => ChatThread,
  now: Date = new Date(),
): DailyRolloverResult {
  const todayKey = localDateKey(now);
  const todayTitle = dailyChatTitle(todayKey);
  const yesterdayKey = previousDateKey(todayKey);
  const yesterdayTitle = dailyChatTitle(yesterdayKey);

  const hasYesterdayChat = chats.some(
    (c) =>
      c.dailyDate === yesterdayKey ||
      c.title === yesterdayTitle ||
      (c.updatedAt > 0 && localDateKey(new Date(c.updatedAt)) === yesterdayKey),
  );
  const carryOverDate = hasYesterdayChat ? yesterdayKey : null;

  const existing = chats.find((c) => c.dailyDate === todayKey || c.title === todayTitle);
  if (existing) {
    return {
      chat: existing,
      dateKey: todayKey,
      created: false,
      carryOverDate,
    };
  }

  const created = createChat(todayKey, todayTitle, now);
  return {
    chat: created,
    dateKey: todayKey,
    created: true,
    carryOverDate,
  };
}
