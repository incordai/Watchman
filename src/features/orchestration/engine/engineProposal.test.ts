// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrchestrationProposal } from "../model/orchestrationPlan";
import {
  completeEngineProposal,
  openEngineProposal,
  proposalFromEngine,
  requireEnginePlanning,
} from "./engineProposal";
import type { OrchEngine } from "./orchEngine";

const draft: OrchestrationProposal = {
  version: 1,
  leadId: "lead",
  cwd: "/repo",
  checkoutCwd: "/repo-wt",
  request: "Build settings",
  author: { harness: "claude", model: "claude:test", name: "Lead" },
  settings: { choices: [{ harness: "codex", model: "codex:test", name: "Test" }], maxWorkers: 2 },
  status: "planning",
  title: "Orchestration plan",
  summary: "",
  tasks: [],
};
const task = {
  id: "ui",
  title: "Settings UI",
  prompt: "Build the view",
  harness: "codex",
  model: "codex:test",
  files: ["src/settings"],
  dependsOn: [],
};

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("planning with the engine", () => {
  // The engine is the one orchestrator (the owner, 2026-11-18): no setting, and no local planner to fall back to.
  it("plans with the engine for a project folder, and says why not on the card otherwise", async () => {
    await expect(requireEnginePlanning("/repo", async () => true)).resolves.toBeUndefined();
    await expect(requireEnginePlanning("/elsewhere", async () => false)).rejects.toThrow(
      "/elsewhere is in no Incord project",
    );
    await expect(requireEnginePlanning("/repo", async () => Promise.reject(new Error("down")))).rejects.toThrow(
      "could not be reached to plan this (down)",
    );
  });

  it("sends the owner's builder and reader with the catalog", async () => {
    const propose = vi.fn(async () => ({ proposal_id: "p1", prompt: "P", problems: [] }));
    const builder = { harness: "codex" as const, model: "codex:test", name: "Test" };
    await openEngineProposal({ ...draft, settings: { ...draft.settings, roles: { builder } } }, "Build", {
      propose,
    } as unknown as OrchEngine);
    expect(propose.mock.calls[0][0]).toMatchObject({ settings: { roles: { builder } } });
  });

  it("reads the engine's tasks by name: its dependencies, model settings, test and estimate", () => {
    const card = proposalFromEngine(draft, {
      proposal_id: "p1",
      status: "ready",
      title: "Settings",
      summary: "s",
      explanation: "First the view.",
      tasks: [
        {
          id: "ui",
          title: "Settings UI",
          prompt: "Build the view",
          harness: "codex",
          model: "codex:test",
          model_settings: { reasoningEffort: "high" },
          files: ["src/settings"],
          depends_on: ["types"],
          test: "npm test -- settings: green",
          estimate: 40000,
        },
      ],
    });
    expect(card.explanation).toBe("First the view.");
    expect(card.tasks[0]).toEqual({
      ...task,
      modelSettings: { reasoningEffort: "high" },
      dependsOn: ["types"],
      test: "npm test -- settings: green",
      estimate: 40000,
    });
  });

  it("opens the engine's card with the lead, the catalog and the checkout, and plans from its prompt", async () => {
    const propose = vi.fn(async () => ({ proposal_id: "p1", prompt: "PLAN FROM MEMORY", problems: ["topics: 400"] }));
    const opened = await openEngineProposal(draft, "Build settings", { propose } as unknown as OrchEngine);
    expect(propose).toHaveBeenCalledWith({
      cwd: "/repo",
      lead_session_id: "lead",
      request: "Build settings",
      author: draft.author,
      settings: { max_workers: 2, choices: draft.settings.choices },
      checkout_cwd: "/repo-wt",
    });
    expect(opened.prompt).toBe("PLAN FROM MEMORY");
    expect(opened.problems).toEqual(["topics: 400"]);
    expect(opened.proposal.engine).toEqual({ proposalId: "p1", project: "/repo" });
  });

  it("hands the lead's answer to the engine, runs guided repairs until ready, and shows its card", async () => {
    const respond = vi
      .fn()
      .mockResolvedValueOnce({ proposal: { proposal_id: "p1", status: "planning" }, repair_prompt: "FIX THE JSON" })
      .mockResolvedValueOnce({ proposal: { proposal_id: "p1", status: "planning" }, repair_prompt: "FIX THE TEST" })
      .mockResolvedValueOnce({
        proposal: { proposal_id: "p1", status: "ready", title: "Settings", summary: "One worker", tasks: [task] },
      });
    const repair = vi
      .fn()
      .mockResolvedValueOnce("<watchman_proposal>{partial}</watchman_proposal>")
      .mockResolvedValueOnce("<watchman_proposal>{fixed}</watchman_proposal>");
    const engine = { respond } as unknown as OrchEngine;
    const planned = { ...draft, engine: { proposalId: "p1", project: "/repo" } };
    const card = await completeEngineProposal(planned, "not json", repair, () => true, engine);
    expect(respond.mock.calls[0]).toEqual(["p1", { cwd: "/repo", can_repair: true, text: "not json" }]);
    expect(repair).toHaveBeenNthCalledWith(1, "FIX THE JSON");
    expect(respond.mock.calls[1]).toEqual([
      "p1",
      { cwd: "/repo", can_repair: true, text: "<watchman_proposal>{partial}</watchman_proposal>" },
    ]);
    expect(repair).toHaveBeenNthCalledWith(2, "FIX THE TEST");
    expect(respond.mock.calls[2]).toEqual([
      "p1",
      { cwd: "/repo", can_repair: true, text: "<watchman_proposal>{fixed}</watchman_proposal>" },
    ]);
    expect(card).toMatchObject({ status: "ready", title: "Settings", tasks: [task], engine: planned.engine });
  });

  it("ends the engine's card with an error, not a repair, when the turn may not go on", async () => {
    const respond = vi
      .fn()
      .mockResolvedValueOnce({ proposal: { proposal_id: "p1", status: "planning" }, repair_prompt: "FIX" })
      .mockResolvedValueOnce({ proposal: { proposal_id: "p1", status: "invalid", error: "The repair turn was cancelled." } });
    const repair = vi.fn();
    let first = true;
    const card = await completeEngineProposal(
      { ...draft, engine: { proposalId: "p1", project: "/repo" } },
      "not json",
      repair,
      () => {
        const go = first;
        first = false;
        return go;
      },
      { respond } as unknown as OrchEngine,
    );
    expect(repair).not.toHaveBeenCalled();
    expect(respond.mock.calls[1][1]).toEqual({ cwd: "/repo", can_repair: false, error: "The repair turn was cancelled." });
    expect(card).toMatchObject({ status: "invalid", error: "The repair turn was cancelled." });
  });
});
