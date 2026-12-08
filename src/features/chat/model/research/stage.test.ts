// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { DEFAULT_RESEARCH_SETTINGS } from "./researchSettings";
import { effectiveStageSettings, INVEDA_SOURCES, runCommunityStage } from "./stage";

describe("Research stage Inveda-first Normal & All-Inveda Deep wiring", () => {
  it("keeps Normal Research settings lean while Deep Research enables all Inveda verticals + standard sources", () => {
    const normal = effectiveStageSettings({ ...DEFAULT_RESEARCH_SETTINGS, depth: "default" });
    expect(normal.sources.news).toBe(true);
    expect(normal.sources.markets).toBe(false);
    expect(normal.sources.crypto).toBe(false);

    const deep = effectiveStageSettings({ ...DEFAULT_RESEARCH_SETTINGS, depth: "deep" });
    for (const id of INVEDA_SOURCES) {
      expect(deep.sources[id], id).toBe(true);
    }
    expect(deep.sources.web).toBe(true);
    expect(deep.sources.reddit).toBe(true);
    expect(deep.sources.hackernews).toBe(true);
  });

  it("places embedded Inveda context findings FIRST ahead of community findings", async () => {
    const calledSources: string[] = [];
    const { findings } = await runCommunityStage({
      stage: {
        settings: { ...DEFAULT_RESEARCH_SETTINGS, depth: "default" },
        engine: async (req) => {
          calledSources.push(req.source);
          return { source: req.source, query: req.query, rows: [], note: "" };
        },
        invedaContext: async (req) => ({
          ok: true,
          category: "crypto",
          query: req.query ?? "",
          window: "24h",
          max_age_hours: 24,
          cached: false,
          budget_ms: 6000,
          elapsed_ms: 120,
          fetched_at: "2026-12-08T17:30:00Z",
          sections: {},
          rows: [
            {
              title: "BTC Spot Quote",
              url: "https://www.binance.com/en/trade/BTC_USDT",
              summary: "BTC trading around $95,400 (+2.1% 24h)",
              date: "2026-12-08T17:29:00Z",
              source: "crypto/spot",
            },
          ],
          sources_used: ["crypto/spot", "inbrowse/web"],
          warnings: [],
          note: "",
        }),
      },
      question: "Bitcoin price and market outlook today",
      plannedTopic: "Bitcoin",
    });

    expect(findings.length).toBeGreaterThanOrEqual(1);
    expect(findings[0]!.task).toContain("Inveda live context");
    expect(findings[0]!.text).toContain("BTC Spot Quote");
    expect(calledSources).toContain("news");
  });
});
