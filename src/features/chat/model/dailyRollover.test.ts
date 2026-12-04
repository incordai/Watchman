// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type { ChatThread } from "./chatStore";
import {
  chatDateKey,
  dailyChatTitle,
  ensureTodayAssistantChat,
  isDailyAssistantChat,
  localDateKey,
  previousDateKey,
} from "./dailyRollover";

function makeChat(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: overrides.id ?? "wchat-1",
    workspaceId: overrides.workspaceId ?? "ws-home",
    title: overrides.title ?? "Existing chat",
    createdAt: overrides.createdAt ?? new Date(2026, 11, 1, 9, 0, 0).getTime(),
    updatedAt: overrides.updatedAt ?? new Date(2026, 11, 1, 9, 0, 0).getTime(),
    messages: overrides.messages ?? [],
    ...(overrides.dailyDate ? { dailyDate: overrides.dailyDate } : {}),
  };
}

describe("dailyRollover", () => {
  it("formats localDateKey, previousDateKey, and dailyChatTitle consistently", () => {
    const dec1 = new Date(2026, 11, 1, 14, 30, 0);
    expect(localDateKey(dec1)).toBe("2026-12-01");
    expect(previousDateKey("2026-12-01")).toBe("2026-11-30");
    expect(previousDateKey("2026-01-01")).toBe("2025-12-31");
    expect(dailyChatTitle("2026-12-01")).toBe("Dec 1, 2026 — Daily Assistant");
    expect(dailyChatTitle("2026-01-05")).toBe("Jan 5, 2026 — Daily Assistant");
  });

  it("creates a fresh dated chat when today has none and reports yesterday carryOverDate", () => {
    const dec1 = new Date(2026, 11, 1, 8, 15, 0);
    const yesterdayChat = makeChat({
      id: "wchat-nov30",
      title: dailyChatTitle("2026-11-30"),
      dailyDate: "2026-11-30",
      createdAt: new Date(2026, 10, 30, 10, 0, 0).getTime(),
      updatedAt: new Date(2026, 10, 30, 21, 0, 0).getTime(),
    });

    const createChat = vi.fn((dateKey: string, title: string, now: Date) =>
      makeChat({
        id: `wchat-${dateKey}`,
        title,
        dailyDate: dateKey,
        createdAt: now.getTime(),
        updatedAt: now.getTime(),
      }),
    );

    const result = ensureTodayAssistantChat([yesterdayChat], createChat, dec1);
    expect(result.created).toBe(true);
    expect(result.dateKey).toBe("2026-12-01");
    expect(result.carryOverDate).toBe("2026-11-30");
    expect(result.chat.title).toBe("Dec 1, 2026 — Daily Assistant");
    expect(result.chat.dailyDate).toBe("2026-12-01");
    expect(createChat).toHaveBeenCalledTimes(1);
    expect(createChat).toHaveBeenCalledWith("2026-12-01", "Dec 1, 2026 — Daily Assistant", dec1);
  });

  it("reuses today's chat by dailyDate or matching title without creating duplicates", () => {
    const dec1 = new Date(2026, 11, 1, 18, 0, 0);
    const todayByDate = makeChat({
      id: "wchat-today",
      title: "Custom Renamed Today",
      dailyDate: "2026-12-01",
    });
    const createChat = vi.fn();

    const byDate = ensureTodayAssistantChat([todayByDate], createChat, dec1);
    expect(byDate.created).toBe(false);
    expect(byDate.chat.id).toBe("wchat-today");
    expect(byDate.carryOverDate).toBeNull();
    expect(createChat).not.toHaveBeenCalled();

    const todayByTitle = makeChat({
      id: "wchat-title-match",
      title: "Dec 1, 2026 — Daily Assistant",
    });
    const byTitle = ensureTodayAssistantChat([todayByTitle], createChat, dec1);
    expect(byTitle.created).toBe(false);
    expect(byTitle.chat.id).toBe("wchat-title-match");
    expect(createChat).not.toHaveBeenCalled();
  });

  it("rolls over cleanly across midnight to a new dated thread", () => {
    const beforeMidnight = new Date(2026, 11, 1, 23, 59, 30);
    const afterMidnight = new Date(2026, 11, 2, 0, 0, 30);
    const chats: ChatThread[] = [];
    const createChat = (dateKey: string, title: string, now: Date) => {
      const created = makeChat({
        id: `wchat-${dateKey}`,
        title,
        dailyDate: dateKey,
        createdAt: now.getTime(),
        updatedAt: now.getTime(),
      });
      chats.unshift(created);
      return created;
    };

    const day1 = ensureTodayAssistantChat(chats, createChat, beforeMidnight);
    expect(day1.created).toBe(true);
    expect(day1.dateKey).toBe("2026-12-01");
    expect(day1.carryOverDate).toBeNull();

    const day2 = ensureTodayAssistantChat(chats, createChat, afterMidnight);
    expect(day2.created).toBe(true);
    expect(day2.dateKey).toBe("2026-12-02");
    expect(day2.chat.title).toBe("Dec 2, 2026 — Daily Assistant");
    expect(day2.carryOverDate).toBe("2026-12-01");
    expect(chats).toHaveLength(2);
  });

  it("derives chatDateKey from dailyDate first, else timestamp, else fallback date", () => {
    const fallback = new Date(2026, 11, 1, 12, 0, 0);
    expect(chatDateKey(makeChat({ dailyDate: "2026-11-28" }), fallback)).toBe("2026-11-28");
    expect(
      chatDateKey(
        makeChat({
          dailyDate: undefined,
          createdAt: new Date(2026, 10, 29, 10, 0, 0).getTime(),
          updatedAt: new Date(2026, 10, 29, 11, 0, 0).getTime(),
        }),
        fallback,
      ),
    ).toBe("2026-11-29");
    expect(chatDateKey(null, fallback)).toBe("2026-12-01");
  });

  it("identifies Daily Assistant history chats so notifications never attach to blank or unrelated chats", () => {
    expect(isDailyAssistantChat(null)).toBe(false);
    expect(isDailyAssistantChat(undefined)).toBe(false);
    expect(isDailyAssistantChat(makeChat({ title: "Random coding chat", dailyDate: undefined }))).toBe(false);
    expect(isDailyAssistantChat(makeChat({ title: "Custom title", dailyDate: "2026-12-03" }))).toBe(true);
    expect(isDailyAssistantChat(makeChat({ title: "Dec 3, 2026 — Daily Assistant", dailyDate: undefined }))).toBe(true);
  });
});
