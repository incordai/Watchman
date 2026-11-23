// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  blendedPrice,
  effortFor,
  formatUsd,
  planCost,
  ratingLabel,
  taskCost,
  taskModelLine,
  validateOrchestrationSettings,
  type OrchestrationChoice,
  type ProposedTask,
} from "./orchestrationPlan";

// The lowest effort that meets the bar (the owner, 2026-11-23: a higher effort spends more tokens). Fails if a task is shown
// at a dearer effort than its bar needs, at one under its bar, or a deprecated model or a near-limit provider goes unsaid.
describe("the effort a task runs at", () => {
  const mid: OrchestrationChoice = {
    harness: "codex",
    model: "codex:mid",
    name: "Mid",
    rating: {
      basis: "rated",
      index: 57.3,
      effort: "max",
      efforts: [
        { effort: "low", index: 40.6 },
        { effort: "medium", index: 52.7 },
        { effort: "max", index: 57.3 },
      ],
      priceIn: 2,
      priceOut: 10,
    },
  };

  it("is the lowest measured effort whose index meets the task's bar", () => {
    expect(effortFor(mid.rating, 50)).toEqual({ effort: "medium", index: 52.7 });
    expect(effortFor(mid.rating, 25)).toEqual({ effort: "low", index: 40.6 });
    expect(effortFor(mid.rating, 58)).toBeUndefined();
    expect(effortFor({ basis: "rated", index: 31, effort: "high" }, 25)).toEqual({ effort: "high", index: 31 });
  });

  it("is said on the card with its price and any mark", () => {
    const bars = { simple: 25, standard: 50, hard: 58 };
    const task: ProposedTask = { id: "t", title: "T", prompt: "Build", harness: "codex", model: "codex:mid", files: ["src"], dependsOn: [], difficulty: "standard" };
    expect(taskModelLine(task, mid, bars)).toBe("index 52.7 at medium, the lowest effort over the standard bar of 50 · $2/$10");
    const marked = { ...mid, nearLimit: true, rating: { ...mid.rating!, deprecated: true } };
    expect(taskModelLine(task, marked, bars)).toBe("index 52.7 at medium, the lowest effort over the standard bar of 50 · $2/$10 · deprecated · near its usage limit");
    expect(taskModelLine({ ...task, difficulty: undefined }, mid, bars)).toBe("index 57.3 at max · $2/$10");
    expect(taskModelLine(task, undefined, bars)).toBe("");
  });
});

/*
 * The card's prices (the owner, 2026-11-23: every task to the cheapest model that can do it; the card shows the estimated
 * cost per task and in total). The ratings are the engine's; these test names are no real model's.
 */

const choices: OrchestrationChoice[] = [
  { harness: "codex", model: "codex:mid", name: "Mid", rating: { basis: "rated", tier: "middle", index: 57.3, effort: "max", priceIn: 2, priceOut: 10 } },
  { harness: "claude", model: "claude:grand", name: "Grand", rating: { basis: "rated", tier: "strong", index: 59.1, priceIn: 4, priceOut: 20 } },
  { harness: "copilot", model: "copilot:auto", name: "Auto", rating: { basis: "unrated" } },
];

const task = (model: string, estimate?: number): ProposedTask => ({
  id: model,
  title: model,
  prompt: "Build",
  harness: model.split(":")[0] as ProposedTask["harness"],
  model,
  files: ["src"],
  dependsOn: [],
  ...(estimate === undefined ? {} : { estimate }),
});

describe("the card's estimated cost", () => {
  // Fails if the blend is not the engine's (three in to one out), so the card and the planner rank models differently.
  it("blends a model's prices three input tokens to one output, as the engine ranks them", () => {
    expect(blendedPrice(choices[0].rating)).toBe(4);
    expect(blendedPrice(choices[1].rating)).toBe(8);
    expect(blendedPrice(choices[2].rating)).toBeUndefined();
    expect(blendedPrice(undefined)).toBeUndefined();
  });

  // Fails if a module's cost is not its estimate at its own model's price, or a module with no estimate or an unpriced
  // model is given a cost.
  it("prices each module at its own model, and none it cannot price", () => {
    expect(taskCost(task("codex:mid", 500_000), choices)).toBeCloseTo(2, 9);
    expect(taskCost(task("claude:grand", 250_000), choices)).toBeCloseTo(2, 9);
    expect(taskCost(task("codex:mid"), choices)).toBeUndefined();
    expect(taskCost(task("copilot:auto", 100_000), choices)).toBeUndefined();
    expect(taskCost(task("codex:gone", 100_000), choices)).toBeUndefined();
  });

  // Fails if the total hides modules it could not price, so a partial sum reads as the whole.
  it("sums the plan and counts the modules it could not price", () => {
    const tasks = [task("codex:mid", 500_000), task("claude:grand", 250_000), task("copilot:auto", 100_000), task("codex:mid")];
    const { total, missing } = planCost(tasks, choices);
    expect(total).toBeCloseTo(4, 9);
    expect(missing).toBe(2);
  });

  // Fails if a cost reads as free, or is shown with more than cents.
  it("shows a cost in dollars and cents, and a tiny one as under a cent", () => {
    expect(formatUsd(4)).toBe("$4.00");
    expect(formatUsd(0.004)).toBe("<$0.01");
    expect(formatUsd(0)).toBe("$0.00");
  });

  // Fails if an unrated model shows an index, or a family-judged one reads as measured.
  it("says a model's index and price in a few words, and when it is unrated or judged by family", () => {
    expect(ratingLabel(choices[0].rating)).toBe("index 57.3 · $2/$10");
    expect(ratingLabel(choices[2].rating)).toBe("unrated");
    expect(ratingLabel({ basis: "family", index: 54, priceIn: 1, priceOut: 5 })).toBe("index 54 (by family) · $1/$5");
    expect(ratingLabel(undefined)).toBe("");
  });
});

describe("the catalog Watchman sends", () => {
  // Fails if Watchman could send the engine a rating (the engine's alone), or drops the near-limit mark it must send.
  it("keeps the near-limit mark and never a rating of its own", () => {
    const settings = validateOrchestrationSettings({
      maxWorkers: 1,
      choices: [
        { harness: "codex", model: "codex:mid", name: "Mid", nearLimit: true, rating: { basis: "rated", index: 99 } },
        { harness: "claude", model: "claude:grand", name: "Grand", nearLimit: "yes" },
      ],
    });
    expect(settings.choices[0]).toEqual({ harness: "codex", model: "codex:mid", name: "Mid", nearLimit: true });
    expect(settings.choices[1]).toEqual({ harness: "claude", model: "claude:grand", name: "Grand" });
  });
});
