// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineModelRow } from "../../orchestration/engine/orchEngine";
import { IndexChart, PriceChart } from "./ModelCharts";

/*
 * The charts of Settings › Agents › Models (the owner, 2026-11-27: the figures as graphs, a price chart for every model).
 * Test names are no real model's.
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
    { effort: "high", index: 50 },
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

const rows = [
  row({ model: "dear", index: 61, efforts: [{ effort: "low", index: 40 }, { effort: "high", index: 61 }], price_in: 5, price_out: 25 }),
  row({ model: "cheap", agent: "claude", index: 30, efforts: [], effort: null, price_in: 0.1, price_out: 0.4 }),
  row({ model: "unrated", index: null, efforts: [], effort: null, price_in: null, price_out: null }),
  row({ model: "mid", index: 52, price_in: 2, price_out: 10 }),
];

let container: HTMLDivElement;
let root: Root;
const render = (element: ReturnType<typeof createElement>) => act(() => root.render(element));
const order = (chart: string) =>
  [...container.querySelectorAll(`[data-chart=${chart}] [role=listitem]`)].map((item) => item.getAttribute("data-model"));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("the price chart", () => {
  // Fails if a priced model is missing, the order is not cheapest first, or a bar's value is not printed at it.
  it("draws every priced model cheapest first, its input and output price at the bars, and names the unpriced one", () => {
    render(createElement(PriceChart, { rows }));
    expect(order("price")).toEqual(["cheap", "mid", "dear"]);
    const dear = container.querySelector("[data-chart=price] [data-model=dear]")!;
    expect(dear.querySelectorAll("path")).toHaveLength(2);
    expect([...dear.querySelectorAll("text")].map((t) => t.textContent)).toEqual(["$5", "$25"]);
    expect(dear.getAttribute("aria-label")).toContain("input $5, output $25 per 1M tokens");
    expect(container.textContent).toContain("Price not known: unrated.");
  });

  it("reads a model out in full on focus", () => {
    render(createElement(PriceChart, { rows }));
    const mid = container.querySelector<HTMLElement>("[data-chart=price] [data-model=mid]")!;
    act(() => mid.focus());
    expect(container.textContent).toContain("$2 in · $10 out");
    expect(container.textContent).toContain("From The List, confirmed 2026-11-22");
  });

  // Fails if an empty list draws an empty plot instead of saying what is missing.
  it("says so when no model has a price", () => {
    render(createElement(PriceChart, { rows: [rows[2]!] }));
    expect(container.querySelector("[role=list]")).toBeNull();
    expect(container.textContent).toContain("No model in this list has a known price yet.");
  });
});

describe("the index chart", () => {
  // Fails if the order is not highest first, an effort's dot is lost, or a difficulty bar is not drawn and named.
  it("draws every rated model highest first, a dot per effort, and the difficulty bars", () => {
    render(createElement(IndexChart, { rows, bars: { simple: 25, standard: 50, hard: 58 }, benchmark: "The Bench" }));
    expect(order("index")).toEqual(["dear", "mid", "cheap"]);
    expect(container.querySelectorAll("[data-chart=index] [data-model=dear] circle")).toHaveLength(2);
    expect(container.querySelectorAll("[data-chart=index] [data-model=cheap] circle")).toHaveLength(1);
    expect([...container.querySelectorAll("[data-bar]")].map((bar) => bar.textContent)).toEqual(["Simple 25", "Standard 50", "Hard 58"]);
    expect(container.textContent).toContain("Not rated yet: unrated.");
    const mid = container.querySelector<HTMLElement>("[data-chart=index] [data-model=mid]")!;
    act(() => mid.focus());
    expect(container.textContent).toContain("Simple from low");
  });

  it("says so when no model is rated", () => {
    render(createElement(IndexChart, { rows: [rows[2]!], bars: null, benchmark: "The Bench" }));
    expect(container.querySelector("[role=list]")).toBeNull();
    expect(container.textContent).toContain("No model in this list has a benchmark index yet.");
  });
});
