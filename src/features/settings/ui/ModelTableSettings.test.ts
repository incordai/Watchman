// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineModelRow, EngineModelTable } from "../../orchestration/engine/orchEngine";

/*
 * Settings › Agents › Models (the owner, 2026-11-27: the model table's figures as charts; Read now, the company filter and
 * each row's correction keep working). The engine is mocked; test names are no real model's.
 */

const engine = vi.hoisted(() => ({
  modelTable: vi.fn(),
  refreshModels: vi.fn(),
  correctModel: vi.fn(),
}));
vi.mock("../../orchestration/engine/orchEngine", () => ({ orchEngine: engine }));

const { ModelTableSettings } = await import("./ModelTableSettings");

const row = (over: Partial<EngineModelRow> = {}): EngineModelRow => ({
  agent: "codex",
  spec: "",
  model: "m",
  tier: "middle",
  slug: "m",
  index: 50,
  effort: "high",
  efforts: [],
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

const table = (over: Partial<EngineModelTable> = {}): EngineModelTable => ({
  bars: { simple: 25, standard: 50, hard: 58 },
  benchmark: "The Bench",
  price_list: "The List",
  refresh_days: 7,
  refreshed_ms: Date.now(),
  sources: [{ name: "The Bench", url: "https://bench.test", ok: true, read: 12, at_ms: 1, error: null }],
  rows: [row({ model: "gpt-a", agent: "codex", index: 60 }), row({ model: "claude-b", agent: "claude", index: 40, price_out: 2 })],
  changes: [],
  problems: [],
  ...over,
});

let container: HTMLDivElement;
let root: Root;
const render = async () => {
  await act(async () => root.render(createElement(ModelTableSettings)));
  await act(async () => {});
};
const button = (name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name);
const priceOrder = () => [...container.querySelectorAll("[data-chart=price] [role=listitem]")].map((i) => i.getAttribute("data-model"));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  engine.modelTable.mockReset();
  engine.refreshModels.mockReset();
  engine.correctModel.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("Settings › Agents › Models", () => {
  it("draws the engine's table as charts and a table, and filters them to one company", async () => {
    engine.modelTable.mockResolvedValue(table());
    await render();
    expect(priceOrder()).toEqual(["claude-b", "gpt-a"]);
    expect(container.querySelectorAll("[data-chart=index] [role=listitem]")).toHaveLength(2);
    expect(container.querySelectorAll("[data-chart=table] tbody tr")).toHaveLength(2);
    expect(container.textContent).toContain("The Bench: 12 models");
    const codex = [...container.querySelectorAll<HTMLButtonElement>("[role=radio]")].find((b) => b.textContent === "Codex")!;
    await act(async () => codex.click());
    expect(priceOrder()).toEqual(["gpt-a"]);
    expect(container.querySelectorAll("[data-chart=table] tbody tr")).toHaveLength(1);
  });

  // Fails if Read now or a row's correction stops reaching the engine.
  it("keeps Read now and each row's correction", async () => {
    engine.modelTable.mockResolvedValue(table());
    engine.refreshModels.mockResolvedValue({ outcome: { refreshed: false, why: "offline" }, table: table() });
    engine.correctModel.mockResolvedValue({ row: row() });
    await render();
    await act(async () => button("Read now")!.click());
    expect(engine.refreshModels).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Not read: offline.");
    await act(async () => button("Correct")!.click());
    const index = container.querySelector<HTMLInputElement>("input[aria-label^='Index for']")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(index, "70");
      index.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save")!.click());
    expect(engine.correctModel).toHaveBeenCalledWith(expect.objectContaining({ index: 70 }));
  });

  // Fails if a failed read or an empty table leaves the tab blank instead of saying what is missing.
  it("says plainly when the table cannot be read, or lists no model", async () => {
    engine.modelTable.mockRejectedValueOnce(new Error("engine down")).mockResolvedValue(table({ rows: [] }));
    await render();
    expect(container.textContent).toContain("The engine's model table could not be read: engine down");
    await act(async () => button("Try again")!.click());
    await act(async () => {});
    expect(container.textContent).toContain("The engine's table lists no model yet.");
    expect(container.querySelector("[data-chart]")).toBeNull();
  });
});
