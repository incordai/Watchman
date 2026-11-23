// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { EngineModelRow, EngineModelTable } from "../../orchestration/engine/orchEngine";
import { correctionOf, draftOf, readingLine, rowView, sortedRows } from "./modelTable";

/*
 * Settings › Agents › Orchestrator › the model table (the owner, 2026-11-23: Settings shows the table, score, price, source
 * and the date each value was last confirmed, marks a deprecated model, and lets the owner correct a row; free public sources
 * only, no key). Test names are no real model's.
 */

const row = (over: Partial<EngineModelRow> = {}): EngineModelRow => ({
  agent: "codex",
  spec: "newest:mid",
  model: "gpt-9.2-mid",
  tier: "middle",
  slug: "gpt-9-2-mid",
  index: 57.3,
  effort: "max",
  efforts: [
    { effort: "medium", index: 52.7 },
    { effort: "max", index: 57.3 },
  ],
  deprecated: false,
  index_source: "The Bench",
  index_date: "2026-11-23",
  price_in: 2,
  price_out: 10,
  price_source: "The List",
  price_date: "2026-11-22",
  origin: "benchmark",
  owner: false,
  ...over,
});

const table = (over: Partial<EngineModelTable> = {}): EngineModelTable => ({
  bars: { simple: 25, standard: 50, hard: 58 },
  benchmark: "The Bench",
  price_list: "The List",
  refresh_days: 7,
  refreshed_ms: Date.UTC(2026, 10, 20),
  sources: [
    { name: "The Bench, leaderboard", url: "https://bench.test/leaderboards/models", ok: true, read: 203, at_ms: 1, error: null },
    { name: "The List", url: "https://list.test/api/v1/models", ok: false, read: 0, at_ms: 1, error: "could not be reached" },
  ],
  rows: [],
  changes: [],
  problems: [],
  ...over,
});

describe("the model table in Settings", () => {
  // Fails if a row hides where a value came from or when it was last confirmed, loses an effort, shows an index for an
  // unrated model, hides the deprecated mark, or says the owner's values are the sources'.
  it("words each row with its scores at each effort, price, sources and the day each was last confirmed", () => {
    expect(rowView(row())).toEqual({
      key: "codex/gpt-9.2-mid",
      agent: "Codex",
      model: "gpt-9.2-mid (newest:mid)",
      tier: "middle",
      index: "57.3 at max",
      efforts: "medium 52.7, max 57.3",
      price: "$2 / $10",
      source: "index from The Bench, confirmed 2026-11-23; price from The List, confirmed 2026-11-22",
      origin: "read from the sources",
      deprecated: false,
    });
    const listed = rowView(row({ agent: "agy", spec: "", index: null, effort: null, efforts: [], index_source: "", index_date: "", price_in: null, price_out: null, price_source: "", price_date: "", origin: "listed", tier: "" }));
    expect(listed).toMatchObject({ agent: "Antigravity", model: "gpt-9.2-mid", index: "unrated", efforts: "", price: "not known", source: "none yet", origin: "new, unrated", tier: "no tier" });
    expect(rowView(row({ owner: true })).origin).toBe("your correction");
    expect(rowView(row({ deprecated: true })).deprecated).toBe(true);
  });

  // Fails if the strongest models are not listed first.
  it("lists the strongest tier first, then the higher index", () => {
    const rows = [row({ model: "small", tier: "small", index: 30 }), row({ model: "none", tier: "", index: null }), row({ model: "a", tier: "strong", index: 59 }), row({ model: "b", tier: "strong", index: 62 })];
    expect(sortedRows(rows).map((r) => r.model)).toEqual(["b", "a", "small", "none"]);
  });

  // Fails if a source that could not be read is hidden, or reads as a failure of the table rather than values that stand.
  it("says when the public sources were read, what each gave, and which could not be read", () => {
    const now = Date.UTC(2026, 10, 23);
    const line = readingLine(table(), now);
    expect(line).toContain("Read 3 days ago from The Bench, leaderboard (203).");
    expect(line).toContain("Not read: The List: could not be reached; their values stand, with the day each was last confirmed.");
    expect(readingLine(table({ refreshed_ms: null }), now)).toContain("have not been read yet");
    expect(line).not.toMatch(/key/i);
  });

  // Fails if a correction sends a value that is no number, sends values the owner did not change, or cannot clear one.
  it("sends only the values the owner changed, each a number or cleared", () => {
    const r = row();
    expect(draftOf(r)).toEqual({ index: "57.3", priceIn: "2", priceOut: "10" });
    expect(correctionOf(r, { index: "58", priceIn: "2", priceOut: "" })).toEqual({ agent: "codex", model: "gpt-9.2-mid", index: 58, price_out: null });
    expect(correctionOf(r, { index: "high", priceIn: "2", priceOut: "10" })).toBe("The index must be a number of at least 0, or empty");
    expect(correctionOf(r, { index: "-1", priceIn: "2", priceOut: "10" })).toContain("at least 0");
    expect(correctionOf(r, draftOf(r))).toBe("Nothing changed");
  });
});
