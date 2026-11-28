// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { EngineModelRow, EngineModelTable } from "../../orchestration/engine/orchEngine";
import {
  difficultyReach,
  effortPoints,
  formatIndex,
  formatPrice,
  niceTicks,
  placeLineLabels,
  pricedRows,
  ratedRows,
} from "../model/modelCharts";
import { agentTitle } from "../model/modelTable";
import { InfoTooltip } from "./settingsControls";

/*
 * The charts of Settings › Agents › Models (the owner, 2026-11-27: the figures as graphs, a price for every model):
 * inline SVG, no chart library. The price chart pairs each model's input and output price per 1M tokens as two bars,
 * cheapest first; the index chart draws each model's index at every effort measured as dots on one line, the best one
 * in the series colour, with the difficulty bars as reference lines. Every value is printed at its mark and read out in
 * full on hover and focus; the table under the charts (`ModelTableSettings.tsx`) holds the same figures.
 *
 * Colours are the data-viz reference palette's first two categorical slots (blue input, orange output), each with its
 * dark-theme step; text keeps the app's content ink. The light orange sits under 3:1 on white, so every bar carries its
 * value as text.
 */

const ROW_H = 34;
const GAP = 8;
const SERIES = {
  input: { fill: "fill-[#257de0] dark:fill-[#338ced]", swatch: "bg-[#257de0] dark:bg-[#338ced]" },
  output: { fill: "fill-[#f47230] dark:fill-[#e76624]", swatch: "bg-[#f47230] dark:bg-[#e76624]" },
} as const;
/** The ring around a dot, in the surface colour, so dots stay apart where they overlap. */
const RING = { stroke: "var(--color-background-base)", strokeWidth: 2 } as const;
/** A halo in the surface colour behind a value, so a gridline or a difficulty bar never runs through its digits. */
const HALO = { stroke: "var(--color-background-base)", strokeWidth: 3, strokeLinejoin: "round", paintOrder: "stroke" } as const;

/** The width of the element, followed as it changes; `fallback` until it is measured (and where it cannot be). */
function useWidth(fallback = 560) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const next = element.getBoundingClientRect().width;
      if (next > 0) setWidth(Math.round(next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** The chart body's side padding (`px-4`). */
const PAD = 16;

/**
 * The plot's geometry for a chart body `width` (padding included): the label column, the plot, and room after the longest
 * mark for its value.
 */
function frame(width: number, tipRoom: number) {
  const inner = width - PAD * 2;
  const label = inner < 420 ? 112 : 176;
  const plot = Math.max(80, inner - label - GAP - tipRoom);
  return { label, plot, svg: plot + tipRoom };
}

/** A horizontal bar from the baseline at 0, its far end rounded 4px and its baseline end square. */
function barPath(y: number, w: number, h: number) {
  if (w <= 0) return "";
  const r = Math.min(4, w, h / 2);
  return `M0,${y}H${w - r}A${r},${r} 0 0 1 ${w},${y + r}V${y + h - r}A${r},${r} 0 0 1 ${w - r},${y + h}H0Z`;
}

/** A chart's title line: its name, what it shows in a tooltip, and its legend. */
export function ChartHeader({ title, about, legend }: { title: string; about: string; legend?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-4 pb-2 pt-3.5">
      <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-content">
        <span>{title}</span>
        <InfoTooltip text={about} />
      </div>
      {legend ? <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-content/55">{legend}</div> : null}
    </div>
  );
}

/** One legend entry: a key that mirrors the mark, and its name in the text ink. */
export function LegendKey({ mark, label }: { mark: ReactNode; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {mark}
      {label}
    </span>
  );
}

/** What a chart cannot draw, said plainly under it without dumping large router model lists. */
function Footnote({ children }: { children: ReactNode }) {
  return <p className="px-4 pb-3 pt-1 text-[11px] leading-relaxed text-content/45">{children}</p>;
}

const CHART_CAP = 30;
const missingSummary = (prefix: string, models: readonly string[]) =>
  models.length <= 5 ? `${prefix}: ${models.join(", ")}.` : `${prefix} for ${models.length} models.`;

function useCappedRows(rows: readonly EngineModelRow[]) {
  const [all, setAll] = useState(false);
  const shown = !all && rows.length > CHART_CAP ? rows.slice(0, CHART_CAP) : rows;
  const toggle =
    rows.length > CHART_CAP ? (
      <button type="button" className="btn btn-sm" onClick={() => setAll((v) => !v)}>
        {all ? `Top ${CHART_CAP}` : `Show all ${rows.length}`}
      </button>
    ) : null;
  return { shown, toggle };
}

/** The model's name and its company, in the label column. */
function ModelLabel({ row, width, extra }: { row: EngineModelRow; width: number; extra?: string }) {
  return (
    <div className="flex shrink-0 flex-col justify-center pr-2" style={{ width }}>
      <span className="truncate text-[12px] leading-tight text-content" title={row.model}>
        {row.model}
      </span>
      <span className="truncate text-[10.5px] leading-tight text-content/45">
        {[agentTitle(row.agent), row.tier, extra].filter(Boolean).join(" · ")}
      </span>
    </div>
  );
}

/** The hover and focus card: the value first, strong; what it is, after. */
function Tooltip({ top, left, children }: { top: number; left: number; children: ReactNode }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute z-10 w-56 rounded-lg border border-content/10 bg-background-base/95 px-3 py-2 text-[11px] leading-relaxed text-content/60 shadow-lg backdrop-blur"
      style={{ top, left }}
    >
      {children}
    </div>
  );
}

/** The vertical gridlines at each tick, as hairlines one step off the surface, and the baseline a step stronger. */
function Grid({ ticks, x, height }: { ticks: number[]; x: (v: number) => number; height: number }) {
  return (
    <g aria-hidden>
      {ticks.map((tick) => (
        <line
          key={tick}
          x1={x(tick) + 0.5}
          x2={x(tick) + 0.5}
          y1={0}
          y2={height}
          className={tick === 0 ? "stroke-content/25" : "stroke-content/8"}
          strokeWidth={1}
        />
      ))}
    </g>
  );
}

/** The tick values under a plot. */
function Axis({ ticks, x, label, width, format }: { ticks: number[]; x: (v: number) => number; label: number; width: number; format: (v: number) => string }) {
  return (
    <div className="flex" aria-hidden>
      <div style={{ width: label + GAP }} />
      <svg width={width} height={18} className="overflow-visible">
        {ticks.map((tick, i) => (
          <text
            key={tick}
            x={x(tick)}
            y={12}
            textAnchor={i === 0 ? "start" : "middle"}
            className="fill-current text-[10px] text-content/45 tabular-nums"
          >
            {format(tick)}
          </text>
        ))}
      </svg>
    </div>
  );
}

/** Where a row's tooltip goes: under the row, near its mark, kept inside the chart. */
const tooltipAt = (index: number, top: number, markX: number, width: number, labelW: number) => ({
  top: top + (index + 1) * ROW_H + 2,
  left: Math.max(0, Math.min(PAD + labelW + GAP + markX - 24, width - 232)),
});

function PriceChartRow({
  model,
  active,
  geo,
  ticks,
  x,
  y0,
  bar,
  onActivate,
  onClear,
}: {
  model: EngineModelRow;
  active: boolean;
  geo: ReturnType<typeof frame>;
  ticks: number[];
  x: (v: number) => number;
  y0: number;
  bar: number;
  onActivate: () => void;
  onClear: () => void;
}) {
  const inWords = model.price_in === null ? "not known" : formatPrice(model.price_in);
  const outWords = model.price_out === null ? "not known" : formatPrice(model.price_out);
  const words = `${model.model}, ${agentTitle(model.agent)}: input ${inWords}, output ${outWords} per 1M tokens`;
  return (
    <div
      role="listitem"
      tabIndex={0}
      aria-label={words}
      data-model={model.model}
      onMouseEnter={onActivate}
      onFocus={onActivate}
      onBlur={onClear}
      className={`flex rounded-md outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent/60 ${active ? "bg-content/5" : ""}`}
      style={{ height: ROW_H }}
    >
      <ModelLabel row={model} width={geo.label} />
      <svg width={geo.svg} height={ROW_H} className="ml-2 shrink-0 overflow-visible" aria-hidden>
        <Grid ticks={ticks} x={x} height={ROW_H} />
        {(
          [
            ["input", model.price_in, y0],
            ["output", model.price_out, y0 + bar + 2],
          ] as const
        ).map(([series, value, y]) => (
          <g key={series}>
            {value !== null ? <path d={barPath(y, x(value), bar)} className={SERIES[series].fill} /> : null}
            <text
              x={(value === null ? 0 : x(value)) + 4}
              y={y + bar / 2}
              dominantBaseline="central"
              className="fill-current text-[10.5px] text-content/60 tabular-nums"
              {...HALO}
            >
              {value === null ? "not known" : formatPrice(value)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function PriceChartTooltip({
  row,
  index,
  width,
  labelW,
  x,
}: {
  row: EngineModelRow;
  index: number;
  width: number;
  labelW: number;
  x: (v: number) => number;
}) {
  const sourceText = row.owner
    ? "Your correction"
    : row.price_source
      ? `From ${row.price_source}${row.price_date ? `, confirmed ${row.price_date}` : ""}`
      : "Shipped with Watchman";
  return (
    <Tooltip {...tooltipAt(index, 0, x(Math.max(row.price_in ?? 0, row.price_out ?? 0)), width, labelW)}>
      <div className="text-[13px] font-semibold text-content tabular-nums">
        {row.price_in === null ? "not known" : formatPrice(row.price_in)} in · {row.price_out === null ? "not known" : formatPrice(row.price_out)} out
      </div>
      <div>per 1M tokens · {row.model}</div>
      <div>{sourceText}</div>
    </Tooltip>
  );
}

/** Each listed model's price per 1M tokens, input and output as two bars, cheapest first. */
export function PriceChart({ rows }: { rows: readonly EngineModelRow[] }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const allPriced = pricedRows(rows);
  const unknown = rows.filter((row) => !allPriced.includes(row)).map((row) => row.model);
  const { shown: priced, toggle } = useCappedRows(allPriced);
  const max = Math.max(0, ...priced.flatMap((row) => [row.price_in ?? 0, row.price_out ?? 0]));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1]!;
  const geo = frame(width, 52);
  const x = (v: number) => (v / top) * geo.plot;
  const bar = 10;
  const y0 = (ROW_H - bar * 2 - 2) / 2;
  const legend = (
    <>
      <LegendKey mark={<span className={`size-2.5 rounded-[2px] ${SERIES.input.swatch}`} />} label="Input" />
      <LegendKey mark={<span className={`size-2.5 rounded-[2px] ${SERIES.output.swatch}`} />} label="Output" />
      {toggle}
    </>
  );
  const row = active === null ? undefined : priced[active];
  return (
    <div data-chart="price">
      <ChartHeader
        title="Price per 1M tokens"
        about="What each model costs per 1,000,000 tokens, read in (input) and written out (output), in US dollars. Cheapest first: the orchestrator gives each task the cheapest model whose index meets the task's bar."
        legend={priced.length ? legend : undefined}
      />
      {priced.length ? (
        <div ref={ref} className="relative px-4 pb-3" onMouseLeave={() => setActive(null)}>
          <div role="list" aria-label="Price per 1M tokens, cheapest first">
            {priced.map((model, i) => (
              <PriceChartRow
                key={`${model.agent}/${model.model}`}
                model={model}
                active={active === i}
                geo={geo}
                ticks={ticks}
                x={x}
                y0={y0}
                bar={bar}
                onActivate={() => setActive(i)}
                onClear={() => setActive(null)}
              />
            ))}
          </div>
          <Axis ticks={ticks} x={x} label={geo.label} width={geo.svg} format={formatPrice} />
          {row ? <PriceChartTooltip row={row} index={active!} width={width} labelW={geo.label} x={x} /> : null}
        </div>
      ) : (
        <Footnote>No model in this list has a known price yet. Prices show once the price list is read, or once you correct a row below.</Footnote>
      )}
      {priced.length && unknown.length ? <Footnote>{missingSummary("Price not known", unknown)}</Footnote> : null}
    </div>
  );
}

const DIFFICULTY_TITLE = { simple: "Simple", standard: "Standard", hard: "Hard" } as const;

type RefLine = { key: "simple" | "standard" | "hard"; text: string; x: number };

function IndexChartBarLabels({
  placed,
  refLines,
  geo,
  headerH,
}: {
  placed: ReturnType<typeof placeLineLabels>;
  refLines: readonly RefLine[];
  geo: ReturnType<typeof frame>;
  headerH: number;
}) {
  return (
    <div className="flex" aria-hidden>
      <div style={{ width: geo.label + GAP }} />
      <svg width={geo.svg} height={headerH} className="overflow-visible">
        {placed.map((label) => {
          const line = refLines.find((ref) => ref.key === label.key)!;
          const y = label.line * 14 + 10;
          return (
            <g key={label.key} data-bar={label.key}>
              <line x1={line.x + 0.5} x2={line.x + 0.5} y1={y - 8} y2={headerH} className="stroke-content/30" strokeWidth={1} />
              <text
                x={label.anchor === "end" ? line.x - 4 : line.x + 4}
                y={y}
                textAnchor={label.anchor}
                className="fill-current text-[10.5px] text-content/55"
              >
                {line.text}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function IndexChartRow({
  model,
  active,
  geo,
  ticks,
  refLines,
  x,
  onActivate,
  onClear,
}: {
  model: EngineModelRow;
  active: boolean;
  geo: ReturnType<typeof frame>;
  ticks: number[];
  refLines: readonly RefLine[];
  x: (v: number) => number;
  onActivate: () => void;
  onClear: () => void;
}) {
  const efforts = effortPoints(model);
  const lo = Math.min(...efforts.map((p) => p.index));
  const hi = Math.max(...efforts.map((p) => p.index), model.index ?? 0);
  const best = model.index ?? hi;
  const cy = ROW_H / 2;
  const extraEfforts = efforts.length > 1 ? `; ${efforts.map((p) => `${p.effort || "?"} ${formatIndex(p.index)}`).join(", ")}` : "";
  const words = `${model.model}, ${agentTitle(model.agent)}: index ${formatIndex(best)}${model.effort ? ` at ${model.effort}` : ""}${extraEfforts}${model.deprecated ? "; deprecated" : ""}`;
  return (
    <div
      role="listitem"
      tabIndex={0}
      aria-label={words}
      data-model={model.model}
      onMouseEnter={onActivate}
      onFocus={onActivate}
      onBlur={onClear}
      className={`flex rounded-md outline-none transition-colors focus-visible:ring-1 focus-visible:ring-accent/60 ${active ? "bg-content/5" : ""}`}
      style={{ height: ROW_H }}
    >
      <ModelLabel row={model} width={geo.label} extra={model.deprecated ? "deprecated" : undefined} />
      <svg width={geo.svg} height={ROW_H} className="ml-2 shrink-0 overflow-visible" aria-hidden>
        <Grid ticks={ticks} x={x} height={ROW_H} />
        <g aria-hidden>
          {refLines.map((line) => (
            <line key={line.key} x1={line.x + 0.5} x2={line.x + 0.5} y1={0} y2={ROW_H} className="stroke-content/30" strokeWidth={1} />
          ))}
        </g>
        {efforts.length > 1 ? <line x1={x(lo)} x2={x(hi)} y1={cy} y2={cy} className="stroke-content/20" strokeWidth={2} strokeLinecap="round" /> : null}
        {efforts
          .filter((p) => p.index !== best)
          .map((p, k) => (
            <circle key={`${p.effort}-${k}`} cx={x(p.index)} cy={cy} r={4} className="fill-content/35" {...RING} />
          ))}
        <circle cx={x(best)} cy={cy} r={5.5} className="fill-[#257de0] dark:fill-[#338ced]" {...RING} />
        <text x={x(hi) + 10} y={cy} dominantBaseline="central" className="fill-current text-[10.5px] text-content/60 tabular-nums" {...HALO}>
          {formatIndex(best)}
          {model.effort ? <tspan className="text-content/40"> {model.effort}</tspan> : null}
        </text>
      </svg>
    </div>
  );
}

function IndexChartTooltip({
  row,
  index,
  headerH,
  width,
  labelW,
  bars,
  x,
}: {
  row: EngineModelRow;
  index: number;
  headerH: number;
  width: number;
  labelW: number;
  bars: EngineModelTable["bars"];
  x: (v: number) => number;
}) {
  const efforts = effortPoints(row);
  const origin = row.owner
    ? "Your correction"
    : row.index_source
      ? `From ${row.index_source}${row.index_date ? `, confirmed ${row.index_date}` : ""}`
      : "Shipped with Watchman";
  return (
    <Tooltip {...tooltipAt(index, headerH, x(row.index ?? 0), width, labelW)}>
      <div className="text-[13px] font-semibold text-content tabular-nums">
        {formatIndex(row.index ?? 0)}
        {row.effort ? <span className="font-normal text-content/60"> at {row.effort}</span> : null}
      </div>
      {efforts.length > 1 ? <div className="tabular-nums">{efforts.map((p) => `${p.effort || "?"} ${formatIndex(p.index)}`).join(" · ")}</div> : null}
      {bars ? (
        <div>
          {difficultyReach(row, bars)
            .map((reach) => `${DIFFICULTY_TITLE[reach.difficulty]} from ${reach.effort}`)
            .join(" · ") || "Below the simple bar"}
        </div>
      ) : null}
      <div>
        {origin}
        {row.deprecated ? " · deprecated by the benchmark, kept while its agent lists it" : ""}
      </div>
    </Tooltip>
  );
}

/** Each rated model's benchmark index at every effort measured, highest first, against the bars each difficulty needs. */
export function IndexChart({ rows, bars, benchmark }: { rows: readonly EngineModelRow[]; bars: EngineModelTable["bars"]; benchmark: string }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const allRated = ratedRows(rows);
  const unrated = rows.filter((row) => !allRated.includes(row)).map((row) => row.model);
  const { shown: rated, toggle } = useCappedRows(allRated);
  const points = rated.flatMap((row) => effortPoints(row).map((p) => p.index));
  const max = Math.max(0, ...points, bars?.hard ?? 0);
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1]!;
  const geo = frame(width, 72);
  const x = (v: number) => (v / top) * geo.plot;
  const refLines: RefLine[] = bars
    ? (["simple", "standard", "hard"] as const).map((key) => ({ key, text: `${DIFFICULTY_TITLE[key]} ${formatIndex(bars[key])}`, x: x(bars[key]) }))
    : [];
  const placed = placeLineLabels(refLines, geo.svg);
  const headerLines = placed.length ? Math.max(...placed.map((p) => p.line)) + 1 : 0;
  const headerH = headerLines ? headerLines * 14 + 6 : 0;
  const benchName = benchmark || "Benchmark";
  const legend = (
    <>
      <LegendKey mark={<span className="size-2.5 rounded-full bg-[#257de0] dark:bg-[#338ced]" />} label="Best effort" />
      <LegendKey mark={<span className="size-2 rounded-full bg-content/35" />} label="Other efforts" />
      {bars ? <LegendKey mark={<span className="h-3 w-px bg-content/45" />} label="Difficulty bar" /> : null}
      {toggle}
    </>
  );
  const row = active === null ? undefined : rated[active];
  return (
    <div data-chart="index">
      <ChartHeader
        title={`${benchName} index`}
        about={`Each model's score on the ${benchmark || "benchmark"} at every effort it was measured at; the larger blue dot is its best. A task the lead rates simple, standard or hard goes to a model whose index reaches that bar, at the lowest effort that reaches it. Highest first.`}
        legend={rated.length ? legend : undefined}
      />
      {rated.length ? (
        <div ref={ref} className="relative px-4 pb-3" onMouseLeave={() => setActive(null)}>
          {headerH ? <IndexChartBarLabels placed={placed} refLines={refLines} geo={geo} headerH={headerH} /> : null}
          <div role="list" aria-label={`${benchName} index, highest first`}>
            {rated.map((model, i) => (
              <IndexChartRow
                key={`${model.agent}/${model.model}`}
                model={model}
                active={active === i}
                geo={geo}
                ticks={ticks}
                refLines={refLines}
                x={x}
                onActivate={() => setActive(i)}
                onClear={() => setActive(null)}
              />
            ))}
          </div>
          <Axis ticks={ticks} x={x} label={geo.label} width={geo.svg} format={formatIndex} />
          {row ? <IndexChartTooltip row={row} index={active!} headerH={headerH} width={width} labelW={geo.label} bars={bars} x={x} /> : null}
        </div>
      ) : (
        <Footnote>No model in this list has a benchmark index yet. Scores show once the benchmark is read, or once you correct a row below.</Footnote>
      )}
      {rated.length && unrated.length ? <Footnote>{missingSummary("Not rated yet", unrated)}</Footnote> : null}
    </div>
  );
}
