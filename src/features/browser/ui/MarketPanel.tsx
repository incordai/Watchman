// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useMemo, useState, type PointerEvent } from "react";
import { sentimentWord, type MarketData } from "../model/marketData";

/*
 * THE FINANCE PANEL (the owner, 2026-11-22): on top of a Finance search, the price like a market site shows it, with RSI
 * and MACD under it and the sentiment beside it. Three charts stacked, each on its own scale (never two scales on one
 * chart), one crosshair and one reading for all three as the pointer moves. Colours (validated for colour blindness and
 * contrast in light and dark): the price and the MACD line in blue, the signal in orange, the histogram in the same pair,
 * up in blue and down in orange; text stays in the ink colours. Drawn by `IncordSearchResults.tsx`.
 */

const W = 640;
const PRICE_H = 170;
const SUB_H = 70;
const PAD = 4;

/** x of the point `i` of `n` across the drawing. */
const xAt = (i: number, n: number) => PAD + (i / Math.max(1, n - 1)) * (W - PAD * 2);

function path(values: readonly (number | null)[], lo: number, hi: number, h: number): string {
  const n = values.length;
  const span = hi - lo || 1;
  let d = "";
  values.forEach((v, i) => {
    if (v === null) return;
    const y = PAD + (1 - (v - lo) / span) * (h - PAD * 2);
    d += `${d ? "L" : "M"}${xAt(i, n).toFixed(1)},${y.toFixed(1)}`;
  });
  return d;
}

const fmt = (n: number, digits = 2) => n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function MarketPanel({ market }: { market: MarketData }) {
  const closes = market.prices.map((p) => p.close);
  const n = closes.length;
  const [hover, setHover] = useState<number | null>(null);
  const at = hover ?? n - 1;
  const last = closes[n - 1] ?? 0;
  const first = closes[0] ?? last;
  const change = last - first;
  const lo = Math.min(...closes);
  const hi = Math.max(...closes);
  const priceLine = useMemo(() => path(closes, lo, hi, PRICE_H), [closes, lo, hi]);
  const priceArea = `${priceLine}L${xAt(n - 1, n)},${PRICE_H}L${xAt(0, n)},${PRICE_H}Z`;
  const rsiLine = useMemo(() => path(market.rsi, 0, 100, SUB_H), [market.rsi]);
  const m = market.macd;
  const macdRange = Math.max(...m.macd.map(Math.abs), ...m.signal.map(Math.abs), ...m.histogram.map(Math.abs), 0.0001);
  const macdLine = useMemo(() => path(m.macd, -macdRange, macdRange, SUB_H), [m.macd, macdRange]);
  const signalLine = useMemo(() => path(m.signal, -macdRange, macdRange, SUB_H), [m.signal, macdRange]);
  const yRsi = (v: number) => PAD + (1 - v / 100) * (SUB_H - PAD * 2);
  const zero = SUB_H / 2;
  const barW = Math.max(1, (W - PAD * 2) / n - 1.5);
  const onMove = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const i = Math.round(((event.clientX - box.left) / box.width) * (n - 1));
    setHover(Math.min(n - 1, Math.max(0, i)));
  };
  const crosshair = (h: number) =>
    hover !== null ? <line x1={xAt(hover, n)} x2={xAt(hover, n)} y1={0} y2={h} className="mkt-cross" /> : null;
  const sentiment = market.sentiment;
  const rsiNow = market.rsi[at];
  return (
    <section className="mkt" aria-label={`${market.name} market`} data-market-panel>
      <header className="mkt-head">
        <div>
          <p className="mkt-name">
            {market.name} <span className="mkt-symbol">{market.symbol}</span>
            {market.demo ? <span className="mkt-demo">Demo data</span> : null}
          </p>
          <p className="mkt-price">
            {fmt(closes[at] ?? last)} <span className="mkt-ccy">{market.currency}</span>
            <span className={change >= 0 ? "mkt-up" : "mkt-down"}>
              {change >= 0 ? "▲" : "▼"} {fmt(Math.abs(change))} ({fmt((change / first) * 100)}%)
            </span>
          </p>
        </div>
        <p className="mkt-reading" aria-live="polite" data-market-reading>
          Day {at + 1} · RSI {rsiNow === null || rsiNow === undefined ? "—" : fmt(rsiNow, 1)} · MACD {fmt(m.macd[at] ?? 0, 3)} · Signal{" "}
          {fmt(m.signal[at] ?? 0, 3)}
        </p>
      </header>
      <div className="mkt-body">
        <div className="mkt-charts" onPointerLeave={() => setHover(null)}>
          <div className="mkt-scaled">
            <span className="mkt-tick mkt-tick-top">{fmt(hi)}</span>
            <span className="mkt-tick mkt-tick-bottom">{fmt(lo)}</span>
          <svg viewBox={`0 0 ${W} ${PRICE_H}`} preserveAspectRatio="none" className="mkt-chart mkt-chart-price" onPointerMove={onMove} role="img" aria-label="Price">
            <defs>
              <linearGradient id="mkt-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" className="mkt-fill-top" />
                <stop offset="1" className="mkt-fill-bottom" />
              </linearGradient>
            </defs>
            {[0.25, 0.5, 0.75].map((f) => (
              <line key={f} x1={0} x2={W} y1={PRICE_H * f} y2={PRICE_H * f} className="mkt-grid" />
            ))}
            <path d={priceArea} fill="url(#mkt-fill)" />
            <path d={priceLine} className="mkt-line mkt-line-price" />
            {crosshair(PRICE_H)}
          </svg>
          </div>
          <p className="mkt-label">RSI 14</p>
          <div className="mkt-scaled">
            <span className="mkt-tick" style={{ top: `${(yRsi(70) / SUB_H) * 100}%` }}>70</span>
            <span className="mkt-tick" style={{ top: `${(yRsi(30) / SUB_H) * 100}%` }}>30</span>
          <svg viewBox={`0 0 ${W} ${SUB_H}`} preserveAspectRatio="none" className="mkt-chart" onPointerMove={onMove} role="img" aria-label="RSI">
            <rect x={0} y={yRsi(70)} width={W} height={yRsi(30) - yRsi(70)} className="mkt-band" />
            <line x1={0} x2={W} y1={yRsi(70)} y2={yRsi(70)} className="mkt-ref" />
            <line x1={0} x2={W} y1={yRsi(30)} y2={yRsi(30)} className="mkt-ref" />
            <path d={rsiLine} className="mkt-line mkt-line-rsi" />
            {crosshair(SUB_H)}
          </svg>
          </div>
          <p className="mkt-label">
            MACD 12, 26, 9
            <span className="mkt-legend">
              <i className="mkt-key mkt-key-macd" /> MACD <i className="mkt-key mkt-key-signal" /> Signal
            </span>
          </p>
          <div className="mkt-scaled">
            <span className="mkt-tick" style={{ top: "50%" }}>0</span>
          <svg viewBox={`0 0 ${W} ${SUB_H}`} preserveAspectRatio="none" className="mkt-chart" onPointerMove={onMove} role="img" aria-label="MACD">
            <line x1={0} x2={W} y1={zero} y2={zero} className="mkt-ref" />
            {m.histogram.map((v, i) => {
              const h = (Math.abs(v) / macdRange) * (SUB_H / 2 - PAD);
              return (
                <rect
                  key={i}
                  x={xAt(i, n) - barW / 2}
                  y={v >= 0 ? zero - h : zero}
                  width={barW}
                  height={Math.max(0.5, h)}
                  className={v >= 0 ? "mkt-bar-up" : "mkt-bar-down"}
                />
              );
            })}
            <path d={macdLine} className="mkt-line mkt-line-macd" />
            <path d={signalLine} className="mkt-line mkt-line-signal" />
            {crosshair(SUB_H)}
          </svg>
          </div>
        </div>
        <aside className="mkt-sentiment" aria-label="Sentiment" data-market-sentiment>
          <p className="mkt-label">Sentiment</p>
          <p className="mkt-score">{sentimentWord(sentiment.score)}</p>
          <p className="mkt-score-n">
            {sentiment.score > 0 ? "+" : ""}
            {sentiment.score} <span>of ±100</span>
          </p>
          <div className="mkt-split" role="img" aria-label={`${sentiment.bullish}% bullish, ${sentiment.neutral}% neutral, ${sentiment.bearish}% bearish`}>
            <span className="mkt-split-bull" style={{ flexGrow: sentiment.bullish }} />
            <span className="mkt-split-neutral" style={{ flexGrow: sentiment.neutral }} />
            <span className="mkt-split-bear" style={{ flexGrow: sentiment.bearish }} />
          </div>
          <ul className="mkt-split-keys">
            <li><i className="mkt-key mkt-key-bull" /> Bullish {sentiment.bullish}%</li>
            <li><i className="mkt-key mkt-key-neutral" /> Neutral {sentiment.neutral}%</li>
            <li><i className="mkt-key mkt-key-bear" /> Bearish {sentiment.bearish}%</li>
          </ul>
          <p className="mkt-basis">{sentiment.basis}</p>
        </aside>
      </div>
    </section>
  );
}
