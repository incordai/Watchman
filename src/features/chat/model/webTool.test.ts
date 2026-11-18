// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { MetricsMeter, readingSavings, sumMetrics, usageTotal } from "./chatUsage";
import { mayBeSearchRequest, searchRequests, MAX_SEARCHES } from "./webTool";

describe("web search requests in a plain chat reply", () => {
  it("reads a reply made only of search lines as a request", () => {
    expect(searchRequests("SEARCH: python 3.14 release notes\nsearch: node lts end of life")).toEqual([
      "python 3.14 release notes",
      "node lts end of life",
    ]);
    expect(searchRequests("`SEARCH: rust install windows`")).toEqual(["rust install windows"]);
  });

  it("treats anything else as the answer itself", () => {
    expect(searchRequests("Python 3.14 added templates.\nSEARCH: more")).toBeNull();
    expect(searchRequests("Hello! How can I help?")).toBeNull();
    expect(searchRequests("")).toBeNull();
  });

  it("asks for at most the cap", () => {
    const many = Array.from({ length: 6 }, (_, i) => `SEARCH: q${i}`).join("\n");
    expect(searchRequests(many)).toHaveLength(MAX_SEARCHES);
  });

  it("holds back a streaming reply only while it can still become a request", () => {
    expect(mayBeSearchRequest("")).toBe(true);
    expect(mayBeSearchRequest("SEA")).toBe(true);
    expect(mayBeSearchRequest("SEARCH: py")).toBe(true);
    expect(mayBeSearchRequest("Sure")).toBe(false);
    expect(mayBeSearchRequest("Python 3.14")).toBe(false);
  });
});

describe("what the web reader saved a reply", () => {
  it("prices the page text the model did not read at the reply's own answer rate", () => {
    // 40,000 chars read, 8,000 sent: 8,000 tokens saved; the answer cost $0.10 for 50,000 tokens.
    const saved = readingSavings({
      read: { pageChars: 40_000, sentChars: 8_000 },
      answer: { inputTokens: 50_000, costUsd: 0.1 },
    });
    expect(saved!.tokens).toBe(8_000);
    expect(saved!.usd).toBeCloseTo(0.016);
  });

  it("adds Research's worker calls it did not make, at what the planning call cost", () => {
    const saved = readingSavings({
      read: { pageChars: 4_000, sentChars: 4_000 },
      answer: { inputTokens: 1_000, costUsd: 0.01 },
      calls: 3,
      perCall: { inputTokens: 20_000, outputTokens: 500, costUsd: 0.02 },
    });
    expect(saved!.tokens).toBe(3 * 20_500);
    expect(saved!.usd).toBeCloseTo(0.06);
  });

  it("says nothing when nothing was saved, and tokens only when no price is known", () => {
    expect(readingSavings({ read: { pageChars: 0, sentChars: 0 } })).toBeUndefined();
    expect(readingSavings({ read: { pageChars: 4_000, sentChars: 0 } })).toEqual({ tokens: 1_000 });
  });
});

describe("chat usage", () => {
  it("adds up every call a reply made, and tells cache share from the totals", () => {
    const meter = new MetricsMeter();
    meter.onEvent({ type: "turn.metrics", inputTokens: 10, outputTokens: 5, cacheReadTokens: 90, costUsd: 0.01 });
    meter.onEvent({ type: "message.delta", text: "x" });
    meter.onEvent({ type: "turn.metrics", inputTokens: 20, outputTokens: 15, costUsd: 0.02 });
    expect(meter.total).toEqual({
      inputTokens: 30,
      outputTokens: 20,
      cacheReadTokens: 90,
      costUsd: 0.03,
      cacheHitPercent: 75,
    });
    expect(new MetricsMeter().total).toBeUndefined();
  });

  it("totals a reply's steps, skipping the ones that used no model", () => {
    const total = usageTotal({
      startedAt: 0,
      durationMs: 1,
      parts: [
        { label: "Planning", metrics: { inputTokens: 100, costUsd: 0.001 } },
        { label: "Reading the web", note: "0 tokens" },
        { label: "Answer", metrics: { inputTokens: 900, outputTokens: 50, costUsd: 0.009 } },
      ],
    });
    expect(total).toMatchObject({ inputTokens: 1000, outputTokens: 50 });
    expect(total!.costUsd).toBeCloseTo(0.01);
    expect(sumMetrics([undefined])).toBeUndefined();
  });
});
