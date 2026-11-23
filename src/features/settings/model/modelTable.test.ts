// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { EngineModelRow, EngineModelTable } from "../../orchestration/engine/orchEngine";
import { correctionOf, draftOf, readingLine, rowView, sortedRows } from "./modelTable";

/*
 * Settings › Agents › Orchestrator › the model table (the owner, 2026-11-23: Settings shows the table, score, price, source
 * and date, and lets the owner correct a row). Test names are no real model's.
 */

const row = (over: Partial<EngineModelRow> = {}): EngineModelRow => ({
  agent: "codex",
  spec: "newest:mid",
  model: "gpt-9.2-mid",
  tier: "middle",
  slug: "gpt-9-2-mid",
  index: 57.3,
  effort: "max",
  index_source: "https://bench.test",
  index_date: "2026-11-23",
  price_in: 2,
  price_out: 10,
  price_source: "https://codex.test/pricing",
  price_date: "2026-11-17",
  origin: "seed",
  owner: false,
  ...over,
});

const table = (over: Partial<EngineModelTable> = {}): EngineModelTable => ({
  bars: { simple: 40, standard: 52, hard: 58 },
  benchmark: "The Bench",
  refresh_days: 7,
  key_saved: true,
  key_hint: null,
  refreshed_ms: Date.UTC(2026, 10, 20),
  refresh_error: null,
  refresh_note: "9 models read",
  rows: [],
  changes: [],
  problems: [],
  ...over,
});

describe("the model table in Settings", () => {
  // Fails if a row hides where or when a value was read, shows an index for an unrated model, or says the owner's values
  // are the benchmark's.
  it("words each row with its score, price, sources and dates, and whose values they are", () => {
    expect(rowView(row())).toEqual({
      key: "codex/gpt-9.2-mid",
      agent: "Codex",
      model: "gpt-9.2-mid (newest:mid)",
      tier: "middle",
      index: "57.3 at max",
      price: "$2 / $10",
      source: "https://bench.test, 2026-11-23 · https://codex.test/pricing, 2026-11-17",
      origin: "shipped",
    });
    const listed = rowView(row({ agent: "agy", spec: "", index: null, effort: null, index_source: "", index_date: "", price_in: null, price_out: null, price_source: "", price_date: "", origin: "listed", tier: "" }));
    expect(listed).toMatchObject({ agent: "Antigravity", model: "gpt-9.2-mid", index: "unrated", price: "not known", source: "none yet", origin: "new, unrated", tier: "no tier" });
    expect(rowView(row({ owner: true, origin: "benchmark" })).origin).toBe("your correction");
  });

  // Fails if the strongest models are not listed first.
  it("lists the strongest tier first, then the higher index", () => {
    const rows = [row({ model: "small", tier: "small", index: 30 }), row({ model: "none", tier: "", index: null }), row({ model: "a", tier: "strong", index: 59 }), row({ model: "b", tier: "strong", index: 62 })];
    expect(sortedRows(rows).map((r) => r.model)).toEqual(["b", "a", "small", "none"]);
  });

  // Fails if a machine with no key is not told how to add one, or a failed or old reading reads as fine.
  it("says how the benchmark was last read, and how to add a key when none is saved", () => {
    const now = Date.UTC(2026, 10, 23);
    expect(readingLine(table({ key_saved: false, key_hint: "Save one in Watchman Settings › Research." }), now)).toContain("Settings › Research");
    expect(readingLine(table({ refresh_error: "the benchmark answered 500" }), now)).toBe("The last reading failed: the benchmark answered 500");
    expect(readingLine(table({ refreshed_ms: null }), now)).toBe("The benchmark has not been read yet.");
    expect(readingLine(table(), now)).toBe("Read 3 days ago: 9 models read. Read again every 7 days and when an agent lists a new model.");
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
