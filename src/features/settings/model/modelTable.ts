// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { EngineModelRow, EngineModelTable, ModelCorrection } from "../../orchestration/engine/orchEngine";

/*
 * Settings › Agents › Orchestrator, the MODEL TABLE (the owner, 2026-11-23: the orchestrator picks the cheapest model that can
 * do each task; Settings shows the table, its scores, prices, sources and dates, and lets the owner correct a row). The table
 * is the engine's (Inmem `orchestration/model_table_job.rs`); this file only words it and checks a correction before it is
 * sent. Rendered by `ui/ModelTableSettings.tsx`.
 */

const AGENT_TITLE: Record<string, string> = { claude: "Claude", codex: "Codex", agy: "Antigravity", copilot: "Copilot" };

/** One row as the table shows it. */
export type RowView = {
  key: string;
  agent: string;
  model: string;
  tier: string;
  index: string;
  price: string;
  source: string;
  /** Whose values these are: the settings file's, the benchmark's, only listed by a CLI, or the owner's. */
  origin: string;
};

const num = (n: number) => String(Number(n.toFixed(3)));

/** `row` worded for the table. */
export function rowView(row: EngineModelRow): RowView {
  const index = row.index === null ? "unrated" : `${num(row.index)}${row.effort ? ` at ${row.effort}` : ""}`;
  const price = row.price_in === null || row.price_out === null ? "not known" : `$${num(row.price_in)} / $${num(row.price_out)}`;
  const said = (source: string, date: string) => (source ? `${source}${date ? `, ${date}` : ""}` : "");
  const sources = [...new Set([said(row.index_source, row.index_date), said(row.price_source, row.price_date)].filter(Boolean))];
  return {
    key: `${row.agent}/${row.model}`,
    agent: AGENT_TITLE[row.agent] ?? row.agent,
    model: row.spec ? `${row.model} (${row.spec})` : row.model,
    tier: row.tier || "no tier",
    index,
    price,
    source: sources.join(" · ") || "none yet",
    origin: row.owner ? "your correction" : row.origin === "benchmark" ? "benchmark" : row.origin === "listed" ? "new, unrated" : "shipped",
  };
}

/** The table's rows, strongest tier first, then by index. */
export function sortedRows(rows: readonly EngineModelRow[]): EngineModelRow[] {
  const rank = (tier: string) => ({ strong: 0, middle: 1, small: 2 })[tier] ?? 3;
  return [...rows].sort((a, b) => rank(a.tier) - rank(b.tier) || (b.index ?? -1) - (a.index ?? -1) || a.model.localeCompare(b.model));
}

/** The state of the benchmark's reading, in a sentence. */
export function readingLine(table: EngineModelTable, now = Date.now()): string {
  if (!table.key_saved) return table.key_hint ?? "No benchmark key is saved, so the table keeps the values Watchman ships.";
  if (table.refresh_error) return `The last reading failed: ${table.refresh_error}`;
  if (table.refreshed_ms === null) return "The benchmark has not been read yet.";
  const days = Math.floor((now - table.refreshed_ms) / 86_400_000);
  const when = days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  return `Read ${when}${table.refresh_note ? `: ${table.refresh_note}` : ""}. Read again every ${table.refresh_days} days and when an agent lists a new model.`;
}

/** What the owner typed for one row: each field as text, empty for "no value". */
export type CorrectionDraft = { index: string; priceIn: string; priceOut: string };

/** The draft a row starts from: its values as they are. */
export function draftOf(row: EngineModelRow): CorrectionDraft {
  const text = (n: number | null) => (n === null ? "" : String(n));
  return { index: text(row.index), priceIn: text(row.price_in), priceOut: text(row.price_out) };
}

/**
 * The owner's correction of `row`, or why it cannot be sent: each value a number of at least 0, or empty to clear it; only
 * the values that changed are sent.
 */
export function correctionOf(row: EngineModelRow, draft: CorrectionDraft): ModelCorrection | string {
  const read = (text: string, label: string): number | null | string => {
    if (!text.trim()) return null;
    const n = Number(text.trim());
    return Number.isFinite(n) && n >= 0 ? n : `${label} must be a number of at least 0, or empty`;
  };
  const index = read(draft.index, "The index");
  const priceIn = read(draft.priceIn, "The price in");
  const priceOut = read(draft.priceOut, "The price out");
  for (const value of [index, priceIn, priceOut]) if (typeof value === "string") return value;
  const out: ModelCorrection = { agent: row.agent, model: row.model };
  if (index !== row.index) out.index = index as number | null;
  if (priceIn !== row.price_in) out.price_in = priceIn as number | null;
  if (priceOut !== row.price_out) out.price_out = priceOut as number | null;
  return Object.keys(out).length > 2 ? out : "Nothing changed";
}
