// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { MODEL_PRICES, priceOf, turnPriceUsd, type PriceTable } from "./turnPrice";

/*
 * COST PER TURN FOR CODEX AND AGY (parity row 25, the lead 2026-11-17): they report tokens only, so a turn's cost
 * is worked out from a price table in memory-engine.json (`watchman.model_prices`, never in code), and shown only
 * when the table has the model's price.
 */
const TABLE: PriceTable = {
  codex: {
    input_counts_cache_reads: true,
    models: { "gpt-6.1-sol": [{ input: 2, cached_input: 0.1, cache_write: 2.5, output: 10 }] },
  },
  antigravity: {
    input_counts_cache_reads: false,
    models: {
      "gemini-3.8-flash": [
        { until: "2026-12-31", input: 0.75, cached_input: 0.075, output: 3.75 },
        { input: 1.5, cached_input: 0.15, output: 7.5 },
      ],
    },
  },
};
const NOV = new Date("2026-11-17T12:00:00Z");

describe("a turn's price", () => {
  // Fails if Codex's input (which counts its cache reads) is billed whole at the input price, or a cache write
  // or the output is left out.
  it("prices a Codex turn, its cache reads taken out of its input", () => {
    const cost = turnPriceUsd(TABLE, "codex", "codex:gpt-6.1-sol", { inputTokens: 1_000_000, cacheReadTokens: 400_000, cacheWriteTokens: 100_000, outputTokens: 200_000 }, NOV);
    // 600k fresh input at $2, 400k cached at $0.10, 100k written at $2.50, 200k out at $10.
    expect(cost).toBeCloseTo(1.2 + 0.04 + 0.25 + 2, 6);
  });

  // Fails if agy's input (which does not count its cache reads) loses its cache reads, its thinking is not paid as
  // output, a model's level suffix hides its price, or the price of the turn's date is not the one used.
  it("prices an agy turn by the turn's date, its level and thinking included", () => {
    const metrics = { inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 100_000, thinkingTokens: 100_000 };
    expect(turnPriceUsd(TABLE, "antigravity", "antigravity:gemini-3.8-flash-high", metrics, NOV)).toBeCloseTo(0.75 + 0.075 + 0.75, 6);
    expect(turnPriceUsd(TABLE, "antigravity", "gemini-3.8-flash", metrics, new Date("2027-01-02T00:00:00Z"))).toBeCloseTo(1.5 + 0.15 + 1.5, 6);
  });

  // Fails if a cost is shown for a model, an agent or a turn the table has no price for.
  it("gives no price when the table has none", () => {
    expect(turnPriceUsd(TABLE, "codex", "codex:gpt-6.1-luna", { inputTokens: 10, outputTokens: 10 }, NOV)).toBeUndefined();
    expect(turnPriceUsd(TABLE, "claude", "claude:opus", { inputTokens: 10 }, NOV)).toBeUndefined();
    expect(turnPriceUsd(TABLE, "codex", "", { inputTokens: 10 }, NOV)).toBeUndefined();
    expect(turnPriceUsd(TABLE, "codex", "gpt-6.1-sol", {}, NOV)).toBeUndefined();
    // A model of another family is never priced as one whose name it starts with.
    expect(priceOf(TABLE, "antigravity", "gemini-3.8-flash-lite", NOV)).toBeUndefined();
  });

  // Fails if the shipped table is not readable, or names a price in a form the pricing cannot use.
  it("reads the shipped table from memory-engine.json", () => {
    for (const [agent, entry] of Object.entries(MODEL_PRICES)) {
      for (const [model, periods] of Object.entries(entry.models)) {
        expect(periods.length, `${agent} ${model}`).toBeGreaterThan(0);
        for (const p of periods) expect(p.input >= 0 && p.output >= 0, `${agent} ${model}`).toBe(true);
      }
    }
    expect(priceOf(MODEL_PRICES, "codex", "gpt-6.1-sol", NOV)).toBeDefined();
  });
});
