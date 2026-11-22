// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * THE FINANCE PANEL'S NUMBERS (the owner, 2026-11-22: "for finance, on top, a price graph like Yahoo with all the
 * indicators, RSI, MACD, and the sentiment"). The indicators are the standard ones, computed here from closing prices:
 *   - RSI(14), Wilder's smoothing: 100 - 100 / (1 + average gain / average loss); above 70 overbought, below 30 oversold.
 *   - MACD(12, 26, 9): EMA12 - EMA26, its 9-period EMA as the signal, and their difference as the histogram.
 * Until live prices are wired (`ui/MarketPanel.tsx` takes any series), `demoMarket` makes a repeatable series, marked demo.
 */

export type PricePoint = { day: number; close: number };

/** Exponential moving average with smoothing 2 / (period + 1), started from the first value. */
export function ema(values: readonly number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out = [values[0]!];
  for (let i = 1; i < values.length; i++) out.push(values[i]! * k + out[i - 1]! * (1 - k));
  return out;
}

/**
 * RSI with Wilder's smoothing over `period`; `null` until there are `period` changes to average. Flat prices read 50, and
 * a run with no losses reads 100.
 */
export function rsi(closes: readonly number[], period = 14): (number | null)[] {
  const out: (number | null)[] = closes.map(() => null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = closes[i]! - closes[i - 1]!;
    gain += Math.max(change, 0);
    loss += Math.max(-change, 0);
  }
  gain /= period;
  loss /= period;
  const value = () => (gain === 0 && loss === 0 ? 50 : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  out[period] = value();
  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i]! - closes[i - 1]!;
    gain = (gain * (period - 1) + Math.max(change, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
    out[i] = value();
  }
  return out;
}

export type Macd = { macd: number[]; signal: number[]; histogram: number[] };

/** MACD(fast, slow, signal) over closing prices. */
export function macd(closes: readonly number[], fast = 12, slow = 26, signalPeriod = 9): Macd {
  const fastLine = ema(closes, fast);
  const slowLine = ema(closes, slow);
  const line = closes.map((_, i) => fastLine[i]! - slowLine[i]!);
  const signal = ema(line, signalPeriod);
  return { macd: line, signal, histogram: line.map((v, i) => v - signal[i]!) };
}

export type Sentiment = {
  /** -100 (all bearish) to 100 (all bullish). */
  score: number;
  bullish: number;
  neutral: number;
  bearish: number;
  /** Where it was read from, in words ("posts and news, last 24 hours"). */
  basis: string;
};

/** The word for a sentiment score. */
export function sentimentWord(score: number): "Bullish" | "Neutral" | "Bearish" {
  return score >= 15 ? "Bullish" : score <= -15 ? "Bearish" : "Neutral";
}

export type MarketData = {
  symbol: string;
  name: string;
  currency: string;
  demo: boolean;
  prices: PricePoint[];
  rsi: (number | null)[];
  macd: Macd;
  sentiment: Sentiment;
};

/** A small repeatable random walk (mulberry32), so the demo chart is the same every time. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A demo market for `symbol`: 120 trading days of a gently trending walk, its RSI, MACD and a sentiment reading. */
export function demoMarket(symbol = "NVDA", name = "NVIDIA Corporation"): MarketData {
  const random = seeded([...symbol].reduce((h, c) => h * 31 + c.charCodeAt(0), 7));
  const prices: PricePoint[] = [];
  let close = 120;
  for (let day = 0; day < 120; day++) {
    close = Math.max(5, close * (1 + (random() - 0.47) * 0.035));
    prices.push({ day, close: Math.round(close * 100) / 100 });
  }
  const closes = prices.map((p) => p.close);
  return {
    symbol,
    name,
    currency: "USD",
    demo: true,
    prices,
    rsi: rsi(closes),
    macd: macd(closes),
    sentiment: { score: 38, bullish: 58, neutral: 22, bearish: 20, basis: "Demo reading of posts and news" },
  };
}
