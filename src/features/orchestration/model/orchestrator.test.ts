// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type { EngineOrchestrator } from "../engine/engineOrchestrator";
import type { OrchestrationProposal } from "./orchestrationPlan";
import type { OrchestrationRun } from "./orchestrationState";
import { OrchestratorRouter } from "./orchestrator";

// The one orchestrator is the engine's (the owner, 2026-11-18): the router sends every call there. Replaces the tests
// of the router between Watchman's own orchestrator and the engine's, removed with the former.

const run = (leadId: string) =>
  ({ leadId, status: "active", tasks: [{ id: "t", sessionId: `${leadId}-worker` }], engine: { runId: "r", project: "/repo", envelope: "" } }) as unknown as OrchestrationRun;

function engine(runs: OrchestrationRun[]) {
  let listener = () => {};
  return {
    runs,
    subscribe: vi.fn((next: () => void) => {
      listener = next;
      return () => {};
    }),
    snapshot: () => runs,
    run: (id: string) => runs.find((r) => r.leadId === id),
    forSession: (id: string) => runs.find((r) => r.leadId === id || r.tasks.some((t) => t.sessionId === id)),
    changed: () => listener(),
    startApproved: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    handle: vi.fn(async () => "handled"),
    cancelTask: vi.fn(async () => {}),
    submissionError: vi.fn((): string | null => null),
  };
}

describe("the one orchestrator, the engine's", () => {
  it("sends every call to the engine, a worker's included, and resumes with the engine's resume", async () => {
    const e = engine([run("lead")]);
    const router = new OrchestratorRouter(e as unknown as EngineOrchestrator);
    expect(await router.handle("lead", "q", "list", {})).toBe("handled");
    await router.cancelTask("lead-worker", "t");
    expect(e.cancelTask).toHaveBeenCalledWith("lead-worker", "t");
    await router.start("lead", 2);
    expect(e.resume).toHaveBeenCalledWith("lead", 2, undefined);
    await router.resume("lead", 2, { allowCurrentTurn: true });
    expect(e.resume).toHaveBeenCalledWith("lead", 2, { allowCurrentTurn: true });
  });

  it("starts only a card the engine planned, and delegates resume validation to the engine", async () => {
    const e = engine([]);
    const router = new OrchestratorRouter(e as unknown as EngineOrchestrator);
    const card = { status: "ready" } as OrchestrationProposal;
    await expect(router.startApproved("lead", card)).rejects.toThrow("not planned by the memory engine");
    const planned = { ...card, engine: { proposalId: "p1", project: "/repo" } };
    await router.startApproved("lead", planned);
    expect(e.startApproved).toHaveBeenCalledWith("lead", planned);
    e.resume.mockRejectedValueOnce(new Error("This orchestration isn't run by the memory engine"));
    await expect(router.start("nobody", 2)).rejects.toThrow("isn't run by the memory engine");
    expect(e.resume).toHaveBeenCalledWith("nobody", 2, undefined);
  });

  it("shows the engine's runs, and tells a listener when they change", () => {
    const e = engine([run("a")]);
    const router = new OrchestratorRouter(e as unknown as EngineOrchestrator);
    expect(router.snapshot().map((r) => r.leadId)).toEqual(["a"]);
    const heard = vi.fn();
    router.subscribe(heard);
    e.runs.push(run("b"));
    e.changed();
    expect(heard).toHaveBeenCalledOnce();
    expect(router.snapshot().map((r) => r.leadId)).toEqual(["a", "b"]);
  });

  it("asks the engine whether a checkout is taken", () => {
    const e = engine([]);
    e.submissionError.mockReturnValueOnce("This checkout has an active orchestrator.");
    const router = new OrchestratorRouter(e as unknown as EngineOrchestrator);
    expect(router.submissionError("other")).toBe("This checkout has an active orchestrator.");
  });
});
