// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { extractNewsFromCard, isRawXHashtagNoise } from "./chatCardsData";
import type { ActivityCard } from "./inagentClient";

describe("X trending hashtag filter for Morning & Market cards", () => {
  it("blocks raw X Niche Radar hashtag cards and CJK hashtag spam while keeping real X posts", () => {
    expect(
      isRawXHashtagNoise(
        "X Niche Radar · 3 trending #hashtags",
        "#vivi国宝級イケメンランキング trending in your niche — Trending on X: #ViVi国宝級イケメンランキング",
        "xgrowth-1797334348-1",
      ),
    ).toBe(true);
    expect(isRawXHashtagNoise("#IRIAMメンテ中のフォロー祭り", "Trending on X: #IRIAMメンテ中のフォロー祭り")).toBe(true);
    expect(isRawXHashtagNoise("#YesSirJASPERmv", "")).toBe(true);

    // Real verified X post about finance/tech stays visible!
    expect(
      isRawXHashtagNoise(
        "@VitalikButerin: Ethereum rollup scaling update cuts L2 fees by 40%",
        "Verified founder post with concrete protocol metrics",
        "x-post-123",
      ),
    ).toBe(false);
  });

  it("strips raw hashtag entries from briefing meta.x_trends while keeping real X posts", () => {
    const card: ActivityCard = {
      id: "morning-brief-1",
      date: "2026-12-15",
      connector: "briefing:morning",
      kind: "watch",
      title: "Good Morning · Uma",
      summary: "Markets & verified X posts",
      body: "",
      status: "open",
      created_at_unix: 1797357624,
      meta: {
        x_trends: [
          {
            id: "xgrowth-1",
            title: "X Niche Radar · 5 trending #hashtags",
            summary: "#vivi国宝級イケメンランキング trending in your niche — Trending on X: #ViVi国宝級イケメンランキング",
            source: "X",
          },
          {
            id: "x-real-1",
            title: "@sama: Shipping faster reasoning models this week",
            summary: "Verified CEO update on upcoming model release",
            source: "X",
            url: "https://x.com/sama/status/12345",
          },
        ],
      },
    };
    const news = extractNewsFromCard(card);
    expect(news).toHaveLength(1);
    expect(news[0]?.title).toContain("@sama");
  });
});
