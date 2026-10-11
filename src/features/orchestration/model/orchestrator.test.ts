import { describe, expect, it, vi } from "vitest";
import type { EngineOrchestrator } from "../engine/engineOrchestrator";
import type { Orchestrator } from "./orchestration";
import type { OrchestrationProposal } from "./orchestrationPlan";
import type { OrchestrationRun } from "./orchestrationState";
import { OrchestratorRouter } from "./orchestrator";

const run = (leadId: string, engine?: boolean) =>
  ({
    leadId,
    status: "active",
    tasks: [{ id: "t", sessionId: `${leadId}-worker` }],
    ...(engine ? { engine: { runId: "r", project: "/repo", envelope: "" } } : {}),
  }) as unknown as OrchestrationRun;

function side(runs: OrchestrationRun[]) {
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
    start: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    handle: vi.fn(async () => "handled"),
    cancelTask: vi.fn(async () => {}),
    submissionError: vi.fn((): string | null => null),
  };
}

describe("one Orchestrator for local and engine runs", () => {
  it("sends each run's calls to the side that has it", async () => {
    const local = side([run("local-lead")]);
    const engine = side([run("engine-lead", true)]);
    const router = new OrchestratorRouter(local as unknown as Orchestrator, engine as unknown as EngineOrchestrator);
    await router.handle("engine-lead", "q", "list", {});
    await router.handle("local-lead", "q", "list", {});
    expect(engine.handle).toHaveBeenCalledWith("engine-lead", "q", "list", {});
    expect(local.handle).toHaveBeenCalledWith("local-lead", "q", "list", {});
    // A worker belongs to its lead's side.
    await router.cancelTask("engine-lead-worker", "t");
    expect(engine.cancelTask).toHaveBeenCalled();
    // Resume of an engine run is the engine's resume.
    await router.start("engine-lead", ["codex"], 2);
    expect(engine.resume).toHaveBeenCalledWith("engine-lead", 2);
    expect(local.start).not.toHaveBeenCalled();
  });

  it("starts a card on the side that planned it", async () => {
    const local = side([]);
    const engine = side([]);
    const router = new OrchestratorRouter(local as unknown as Orchestrator, engine as unknown as EngineOrchestrator);
    const card = { status: "ready" } as OrchestrationProposal;
    await router.startApproved("lead", "b1", card);
    expect(local.startApproved).toHaveBeenCalledWith("lead", "b1", card);
    const planned = { ...card, engine: { proposalId: "p1", project: "/repo" } };
    await router.startApproved("lead", "b2", planned);
    expect(engine.startApproved).toHaveBeenCalledWith("lead", planned);
  });

  it("shows both sides' runs as one list that changes only when a side does", () => {
    const local = side([run("a")]);
    const engine = side([run("b", true)]);
    const router = new OrchestratorRouter(local as unknown as Orchestrator, engine as unknown as EngineOrchestrator);
    const first = router.snapshot();
    expect(first.map((r) => r.leadId)).toEqual(["a", "b"]);
    expect(router.snapshot()).toBe(first);
    const heard = vi.fn();
    router.subscribe(heard);
    engine.runs.push(run("c", true));
    engine.changed();
    expect(heard).toHaveBeenCalledOnce();
    expect(router.snapshot().map((r) => r.leadId)).toEqual(["a", "b", "c"]);
  });

  it("asks both sides whether a checkout is taken", () => {
    const local = side([]);
    const engine = side([]);
    engine.submissionError.mockReturnValueOnce("This checkout has an active orchestrator.");
    const router = new OrchestratorRouter(local as unknown as Orchestrator, engine as unknown as EngineOrchestrator);
    expect(router.submissionError("other")).toBe("This checkout has an active orchestrator.");
  });
});
