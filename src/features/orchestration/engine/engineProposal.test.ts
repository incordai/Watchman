// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrchestrationProposal } from "../model/orchestrationPlan";
import {
  completeEngineProposal,
  openEngineProposal,
  plansWithEngine,
  setOrchestrationByEngine,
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
  it("plans with the engine only when the setting is on and the folder is one of its projects", async () => {
    const knows = vi.fn(async () => true);
    expect(await plansWithEngine("/repo", knows)).toBe(false);
    expect(knows).not.toHaveBeenCalled();
    setOrchestrationByEngine(true);
    expect(await plansWithEngine("/repo", knows)).toBe(true);
    expect(await plansWithEngine("/elsewhere", async () => false)).toBe(false);
    // A failed check plans locally, as before the setting.
    expect(await plansWithEngine("/repo", async () => Promise.reject(new Error("down")))).toBe(false);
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

  it("hands the lead's answer to the engine, runs the one repair it asks for, and shows its card", async () => {
    const respond = vi
      .fn()
      .mockResolvedValueOnce({ proposal: { proposal_id: "p1", status: "planning" }, repair_prompt: "FIX THE JSON" })
      .mockResolvedValueOnce({
        proposal: { proposal_id: "p1", status: "ready", title: "Settings", summary: "One worker", tasks: [task] },
      });
    const repair = vi.fn(async () => "<watchman_proposal>{fixed}</watchman_proposal>");
    const engine = { respond } as unknown as OrchEngine;
    const planned = { ...draft, engine: { proposalId: "p1", project: "/repo" } };
    const card = await completeEngineProposal(planned, "not json", repair, () => true, engine);
    expect(respond.mock.calls[0]).toEqual(["p1", { cwd: "/repo", can_repair: true, text: "not json" }]);
    expect(repair).toHaveBeenCalledWith("FIX THE JSON");
    expect(respond.mock.calls[1]).toEqual([
      "p1",
      { cwd: "/repo", can_repair: false, text: "<watchman_proposal>{fixed}</watchman_proposal>" },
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
