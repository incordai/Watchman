// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { EngineModelRow, EngineModelTable } from "../../orchestration/engine/orchEngine";
import { agentTitle } from "./modelTable";

/*
 * Settings › Agents › Models as charts (the owner, 2026-11-27: "show all those figures as graphs instead of text and number
 * blobs ... a price chart for every model in the list"). The figures are the engine's model table (`orchEngine.ts`
 * modelTable); this file only orders them, picks the axis ticks and places the difficulty bars' labels. Drawn by
 * `ui/ModelCharts.tsx`.
 */

/** A price per 1,000,000 tokens as the charts write it: `$0.075`, `$2`, `$12.5`. */
export function formatPrice(n: number): string {
  return `$${Number(n.toFixed(n < 1 ? 3 : 2))}`;
}

/** An index as the charts write it. */
export const formatIndex = (n: number) => String(Number(n.toFixed(1)));

/** The companies in the table, each once, in the order the table first lists them. */
export function companiesOf(rows: readonly EngineModelRow[]): { value: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const row of rows) if (!seen.has(row.agent)) seen.set(row.agent, agentTitle(row.agent));
  return [...seen].map(([value, label]) => ({ value, label }));
}

/** The rows of one company, or every row for `"all"`. */
export const rowsOf = (rows: readonly EngineModelRow[], company: string) =>
  company === "all" ? [...rows] : rows.filter((row) => row.agent === company);

const known = (n: number | null): n is number => n !== null && Number.isFinite(n);

/**
 * The rows with a known price, cheapest first (output price, then input price, then name): the order the orchestrator
 * prefers them in. A row with only one price known is kept; the other is drawn as not known.
 */
export function pricedRows(rows: readonly EngineModelRow[]): EngineModelRow[] {
  const big = Number.POSITIVE_INFINITY;
  return rows
    .filter((row) => known(row.price_in) || known(row.price_out))
    .sort(
      (a, b) =>
        (a.price_out ?? big) - (b.price_out ?? big) ||
        (a.price_in ?? big) - (b.price_in ?? big) ||
        a.model.localeCompare(b.model),
    );
}

/** The rows with a benchmark index, highest first. */
export function ratedRows(rows: readonly EngineModelRow[]): EngineModelRow[] {
  return rows.filter((row) => known(row.index)).sort((a, b) => (b.index ?? 0) - (a.index ?? 0) || a.model.localeCompare(b.model));
}

/** Every effort measured for `row`, or its one index when none is listed. */
export function effortPoints(row: EngineModelRow): { effort: string; index: number }[] {
  if (row.efforts?.length) return row.efforts;
  return known(row.index) ? [{ effort: row.effort ?? "", index: row.index }] : [];
}

/** The lowest effort whose index meets `bar` (the efforts are listed lowest index first), or null when none does. */
export function lowestEffortMeeting(row: EngineModelRow, bar: number): string | null {
  const meets = effortPoints(row).find((point) => point.index >= bar);
  return meets ? meets.effort || "its one effort" : null;
}

export type Difficulty = "simple" | "standard" | "hard";
export const DIFFICULTIES: readonly Difficulty[] = ["simple", "standard", "hard"];

/** For each difficulty `row` can take, the lowest effort that meets its bar; hardest first. */
export function difficultyReach(row: EngineModelRow, bars: EngineModelTable["bars"]): { difficulty: Difficulty; effort: string }[] {
  if (!bars) return [];
  return [...DIFFICULTIES]
    .reverse()
    .flatMap((difficulty) => {
      const effort = lowestEffortMeeting(row, bars[difficulty]);
      return effort === null ? [] : [{ difficulty, effort }];
    });
}

/**
 * Round axis ticks from 0 to at least `max`: 3 to 6 steps of 1, 2, 2.5 or 5 times a power of ten, the ones whose last tick
 * wastes the least room past `max`, and of those the ones nearest 4 steps.
 */
export function niceTicks(max: number): number[] {
  if (!(max > 0)) return [0, 1];
  const candidates = [3, 4, 5, 6].map((count) => {
    const raw = max / count;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const n = raw / magnitude;
    const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * magnitude;
    const steps = Math.ceil(max / step - 1e-9);
    return { step, steps, top: steps * step };
  });
  const best = candidates.sort((a, b) => a.top - b.top || Math.abs(a.steps - 4) - Math.abs(b.steps - 4))[0]!;
  return Array.from({ length: best.steps + 1 }, (_, i) => Number((i * best.step).toFixed(6)));
}

/** Where one reference line's label goes: on which line of the header, and on which side of its line. */
export type PlacedLabel = { key: string; x: number; line: number; anchor: "start" | "end" };

/**
 * Places the labels of vertical reference lines so none overlaps another: each label sits just left of its line (ending at
 * it) or, when that does not fit, just right of it, on the first header line where it is clear; `width` is the plot's
 * width and `charWidth` the width of one character.
 */
export function placeLineLabels(
  labels: readonly { key: string; text: string; x: number }[],
  width: number,
  charWidth = 6,
): PlacedLabel[] {
  const pad = 4;
  const gap = 6;
  const taken: [number, number][][] = [];
  const free = (line: number, from: number, to: number) =>
    from >= 0 && to <= width && !(taken[line] ?? []).some(([a, b]) => from < b + gap && to > a - gap);
  return [...labels]
    .sort((a, b) => a.x - b.x)
    .map((label) => {
      const w = label.text.length * charWidth;
      for (let line = 0; ; line += 1) {
        const spans: [PlacedLabel["anchor"], number, number][] = [
          ["end", label.x - pad - w, label.x - pad],
          ["start", label.x + pad, label.x + pad + w],
        ];
        const fit = spans.find(([, from, to]) => free(line, from, to));
        // Past three lines, the label goes left of its line on the next line whatever it touches.
        if (fit || line >= 3) {
          const [anchor, from, to] = fit ?? spans[0]!;
          (taken[line] ??= []).push([from, to]);
          return { key: label.key, x: label.x, line, anchor };
        }
      }
    });
}
