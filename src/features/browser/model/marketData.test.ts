// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { demoMarket, ema, macd, rsi, sentimentWord } from "./marketData";

/* THE FINANCE PANEL'S INDICATORS (marketData.ts). Each test names what fails it. */

describe("the indicators", () => {
  // Fails if the EMA's smoothing is not 2 / (period + 1) from the first value.
  it("ema smooths by 2/(n+1) from the first value", () => {
    expect(ema([10, 20], 3)).toEqual([10, 15]);
    expect(ema([], 5)).toEqual([]);
  });

  // Fails if RSI is not Wilder's: nothing before 14 changes; all gains read 100; all losses 0; flat 50.
  it("rsi is Wilder's over 14 changes", () => {
    const up = Array.from({ length: 20 }, (_, i) => 100 + i);
    const down = Array.from({ length: 20 }, (_, i) => 100 - i);
    const flat = Array.from({ length: 20 }, () => 100);
    expect(rsi(up).slice(0, 14).every((v) => v === null)).toBe(true);
    expect(rsi(up)[14]).toBe(100);
    expect(rsi(down)[19]).toBe(0);
    expect(rsi(flat)[19]).toBe(50);
    // Equal gains and losses alternate: the average gain equals the average loss, so 50.
    const zigzag = Array.from({ length: 30 }, (_, i) => (i % 2 ? 101 : 100));
    expect(rsi(zigzag)[14]).toBeCloseTo(50, 5);
  });

  // Fails if MACD is not EMA12 - EMA26 with a 9-EMA signal and their difference as the histogram.
  it("macd is ema12 - ema26, its 9-ema signal, and the histogram between them", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 50 + Math.sin(i / 4) * 5 + i * 0.3);
    const m = macd(closes);
    const e12 = ema(closes, 12);
    const e26 = ema(closes, 26);
    expect(m.macd[40]).toBeCloseTo(e12[40]! - e26[40]!, 10);
    expect(m.signal).toEqual(ema(m.macd, 9));
    expect(m.histogram[40]).toBeCloseTo(m.macd[40]! - m.signal[40]!, 10);
    // A steady rise keeps the fast average above the slow one.
    expect(m.macd[59]).toBeGreaterThan(0);
  });

  // Fails if the sentiment words do not follow the score.
  it("names the sentiment by its score", () => {
    expect(sentimentWord(38)).toBe("Bullish");
    expect(sentimentWord(0)).toBe("Neutral");
    expect(sentimentWord(-40)).toBe("Bearish");
  });

  // Fails if the demo market changes between runs or is not marked as a demo.
  it("makes the same demo market every time, marked demo", () => {
    const a = demoMarket();
    expect(a.demo).toBe(true);
    expect(a.prices).toHaveLength(120);
    expect(demoMarket().prices).toEqual(a.prices);
    expect(a.rsi[119]).not.toBeNull();
  });
});
