// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { EngineModelRow } from "../../orchestration/engine/orchEngine";
import {
  companiesOf,
  difficultyReach,
  formatPrice,
  lowestEffortMeeting,
  niceTicks,
  placeLineLabels,
  pricedRows,
  ratedRows,
  rowsOf,
} from "./modelCharts";

/*
 * Settings › Agents › Models as charts (the owner, 2026-11-27: the figures as graphs, a price for every model). Test names
 * are no real model's.
 */

const row = (over: Partial<EngineModelRow> = {}): EngineModelRow => ({
  agent: "codex",
  spec: "",
  model: "m",
  tier: "middle",
  slug: "m",
  index: 50,
  effort: "high",
  efforts: [
    { effort: "low", index: 30 },
    { effort: "medium", index: 52 },
    { effort: "high", index: 59 },
  ],
  deprecated: false,
  index_source: "The Bench",
  index_date: "2026-11-23",
  price_in: 1,
  price_out: 5,
  price_source: "The List",
  price_date: "2026-11-22",
  origin: "benchmark",
  owner: false,
  ...over,
});

describe("the model charts' figures", () => {
  // Fails if the price chart is not cheapest first, or drops a model with one price known, or keeps one with none.
  it("orders the priced models cheapest first and leaves out a model with no price", () => {
    const rows = [
      row({ model: "dear", price_in: 5, price_out: 25 }),
      row({ model: "free", price_in: 0, price_out: 0 }),
      row({ model: "half", price_in: 2, price_out: null }),
      row({ model: "none", price_in: null, price_out: null }),
      row({ model: "mid-b", price_in: 2, price_out: 10 }),
      row({ model: "mid-a", price_in: 1, price_out: 10 }),
    ];
    expect(pricedRows(rows).map((r) => r.model)).toEqual(["free", "mid-a", "mid-b", "dear", "half"]);
  });

  // Fails if the index chart is not highest first, or shows an unrated model.
  it("orders the rated models highest first and leaves out an unrated one", () => {
    const rows = [row({ model: "a", index: 40 }), row({ model: "b", index: null }), row({ model: "c", index: 62 })];
    expect(ratedRows(rows).map((r) => r.model)).toEqual(["c", "a"]);
  });

  // Fails if the tooltip names an effort higher than the lowest that meets a bar, or claims a bar the model never meets.
  it("finds the lowest effort that meets each difficulty's bar", () => {
    expect(lowestEffortMeeting(row(), 50)).toBe("medium");
    expect(lowestEffortMeeting(row(), 60)).toBeNull();
    expect(difficultyReach(row(), { simple: 25, standard: 50, hard: 58 })).toEqual([
      { difficulty: "hard", effort: "high" },
      { difficulty: "standard", effort: "medium" },
      { difficulty: "simple", effort: "low" },
    ]);
    expect(difficultyReach(row(), null)).toEqual([]);
  });

  it("lists each company once and filters the rows to one", () => {
    const rows = [row({ agent: "claude" }), row({ agent: "agy" }), row({ agent: "claude", model: "n" })];
    expect(companiesOf(rows)).toEqual([
      { value: "claude", label: "Claude" },
      { value: "agy", label: "Antigravity" },
    ]);
    expect(rowsOf(rows, "claude")).toHaveLength(2);
    expect(rowsOf(rows, "all")).toHaveLength(3);
  });

  it("picks round ticks that reach the largest value, and writes prices short", () => {
    expect(niceTicks(62.1)).toEqual([0, 25, 50, 75]);
    expect(niceTicks(40)).toEqual([0, 10, 20, 30, 40]);
    expect(niceTicks(0.5)).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5]);
    expect(niceTicks(0)).toEqual([0, 1]);
    expect([formatPrice(0), formatPrice(0.075), formatPrice(2), formatPrice(12.5)]).toEqual(["$0", "$0.075", "$2", "$12.5"]);
  });

  // Fails if two difficulty labels are drawn over each other.
  it("places the difficulty bars' labels so none overlaps another", () => {
    const placed = placeLineLabels(
      [
        { key: "simple", text: "Simple 25", x: 100 },
        { key: "standard", text: "Standard 50", x: 200 },
        { key: "hard", text: "Hard 58", x: 232 },
      ],
      400,
    );
    const span = (p: (typeof placed)[number], text: string) =>
      p.anchor === "end" ? [p.x - 4 - text.length * 6, p.x - 4] : [p.x + 4, p.x + 4 + text.length * 6];
    const texts: Record<string, string> = { simple: "Simple 25", standard: "Standard 50", hard: "Hard 58" };
    for (const a of placed)
      for (const b of placed) {
        if (a === b || a.line !== b.line) continue;
        const [a0, a1] = span(a, texts[a.key]!);
        const [b0, b1] = span(b, texts[b.key]!);
        expect(a1 <= b0 || b1 <= a0).toBe(true);
      }
    expect(placed.find((p) => p.key === "hard")).toMatchObject({ line: 0, anchor: "start" });
  });
});
