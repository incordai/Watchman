// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { OrchestrationProposal } from "../model/orchestrationPlan";
import { openEngineProposal, proposalFromEngine, ratedSettings, taskFromEngine } from "./engineProposal";
import type { OrchEngine } from "./orchEngine";

/*
 * The engine's ratings on Watchman's card (the owner, 2026-11-23: every task to the cheapest model that can do it). The
 * engine rates the catalog from its live model table and says what changed since the last plan; the card takes both.
 */

const draft: OrchestrationProposal = {
  version: 1,
  leadId: "lead",
  cwd: "/repo",
  request: "Build settings",
  author: { harness: "claude", model: "claude:test", name: "Lead" },
  settings: {
    choices: [
      { harness: "codex", model: "codex:mid", name: "Mid", nearLimit: true },
      { harness: "claude", model: "claude:grand", name: "Grand" },
    ],
    roles: { builder: { harness: "claude", model: "claude:grand", name: "Grand", effort: "high" } },
    maxWorkers: 2,
  },
  status: "planning",
  title: "Orchestration plan",
  summary: "",
  tasks: [],
};

/** The rated settings as the engine sends them (`model.rs` Settings, `model_table.rs` Rating). */
const engineSettings = {
  choices: [
    {
      harness: "codex",
      model: "codex:mid",
      name: "Mid",
      nearLimit: true,
      rating: {
        tier: "middle",
        index: 57.3,
        effort: "max",
        efforts: [
          { effort: "medium", index: 52.7 },
          { effort: "max", index: 57.3 },
        ],
        priceIn: 2,
        priceOut: 10,
        basis: "rated",
        source: "https://bench.test",
        date: "2026-11-23",
      },
    },
    { harness: "claude", model: "claude:grand", name: "Grand", rating: { tier: "strong", index: 59.1, priceIn: 4, priceOut: 20, basis: "rated", deprecated: true } },
  ],
  bars: { simple: 25, standard: 50, hard: 58 },
};

describe("the engine's ratings on the card", () => {
  // Fails if the card shows no prices, loses Watchman's own fields (the near-limit mark, a role's effort), or takes a
  // rating the engine never gave.
  it("takes each choice's and role's rating and the bars, keeping Watchman's own fields", () => {
    const settings = ratedSettings(draft.settings, engineSettings);
    expect(settings.bars).toEqual({ simple: 25, standard: 50, hard: 58 });
    expect(settings.choices[0]).toMatchObject({ nearLimit: true, rating: { index: 57.3, effort: "max", priceIn: 2, basis: "rated", date: "2026-11-23" } });
    expect(settings.choices[0].rating?.efforts).toEqual([
      { effort: "medium", index: 52.7 },
      { effort: "max", index: 57.3 },
    ]);
    expect(settings.choices[1].rating?.deprecated).toBe(true);
    expect(settings.roles?.builder).toMatchObject({ effort: "high", rating: { index: 59.1, tier: "strong" } });
    const unrated = ratedSettings(draft.settings, { choices: [], bars: null });
    expect(unrated.choices.every((c) => c.rating === undefined) && unrated.bars === undefined).toBe(true);
    expect(ratedSettings(draft.settings, undefined)).toBe(draft.settings);
  });

  // Fails if a newly opened card loses the engine's ratings or the changes since the last plan, so the card shows neither.
  it("opens the card with the engine's ratings and what changed since the last plan", async () => {
    const propose = vi.fn(async () => ({
      proposal_id: "p1",
      prompt: "PLAN",
      problems: [],
      settings: engineSettings,
      rating_changes: ["codex codex:mid: index 55 -> 57.3 (The Bench)"],
    }));
    const opened = await openEngineProposal(draft, "Build", { propose } as unknown as OrchEngine);
    expect(propose.mock.calls[0][0]).toMatchObject({ settings: { choices: draft.settings.choices } });
    expect(opened.proposal.settings.choices[1].rating?.index).toBe(59.1);
    expect(opened.proposal.ratingChanges).toEqual(["codex codex:mid: index 55 -> 57.3 (The Bench)"]);
  });

  // Fails if a ready card from the engine drops its tasks' difficulty or its rated catalog.
  it("reads a ready card's difficulty per task and its rated catalog", () => {
    const card = proposalFromEngine(draft, {
      proposal_id: "p1",
      status: "ready",
      title: "Settings",
      summary: "s",
      settings: engineSettings,
      rating_changes: ["claude claude:grand: price in $5 -> $4 (The Bench)"],
      tasks: [{ id: "ui", title: "UI", prompt: "Build", harness: "claude", model: "claude:grand", files: ["src"], depends_on: [], estimate: 250000, difficulty: "hard" }],
    });
    expect(card.tasks[0].difficulty).toBe("hard");
    expect(card.settings.choices[1].rating?.priceIn).toBe(4);
    expect(card.ratingChanges).toEqual(["claude claude:grand: price in $5 -> $4 (The Bench)"]);
    expect(taskFromEngine({ id: "x", difficulty: "impossible" }).difficulty).toBeUndefined();
  });
});
