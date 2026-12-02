// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import type { ControlOutcome, OrchestrationHost } from "../model/orchestration";
import type { OrchestrationProposal } from "../model/orchestrationPlan";
import { workspaceIdentity, type OrchestrationRun } from "../model/orchestrationState";
import { EngineOrchestrator, type EngineStore } from "./engineOrchestrator";
import type { EngineRunView, EngineTaskView, Fact, Intent, IntentBody, IntentOutcome, OrchEngine } from "./orchEngine";

const TOKEN = "ab".repeat(32);
const ENVELOPE = "\n\n<watchman_orchestration>\nUse the control CLI.\n</watchman_orchestration>";

function taskView(over: Partial<EngineTaskView> = {}): EngineTaskView {
  return {
    taskId: "t1",
    sessionId: "w1",
    title: "Settings UI",
    harness: "codex",
    model: "codex:test",
    files: ["src/settings"],
    dependsOn: [],
    status: "queued",
    accepted: false,
    result: "",
    delivered: true,
    ...over,
  };
}

function runView(over: Partial<EngineRunView> = {}): EngineRunView {
  return {
    runId: "r1",
    status: "active",
    leadSessionId: "lead",
    checkout: "/repo",
    maxWorkers: 2,
    allowedHarnesses: ["codex"],
    continuations: 0,
    tasks: [taskView()],
    ...over,
  };
}

/**
 * The engine's side of the contract, scripted: a test pushes the intents the
 * engine would send and changes the run it shows; everything Watchman sends
 * back (acks, facts, actions) is recorded.
 */
function fakeEngine() {
  const intents: Intent[] = [];
  const done: { intentId: string; cwd: string; outcome: IntentOutcome }[] = [];
  const facts: Fact[] = [];
  let seq = 0;
  let view = runView();
  let rev = 1;
  // A held /wait wakes on any change of the run; a held /intents poll only
  // on a new intent, as the engine's do.
  const waiters = { view: () => {}, intents: () => {} };
  const wakeUp = (kind: keyof typeof waiters) => {
    const w = waiters[kind];
    waiters[kind] = () => {};
    w();
  };
  const changed = () => wakeUp("view");
  const held = (signal?: AbortSignal, kind: keyof typeof waiters = "view") =>
    new Promise<void>((resolve) => {
      const previous = waiters[kind];
      waiters[kind] = () => {
        previous();
        resolve();
      };
      signal?.addEventListener("abort", () => resolve(), { once: true });
    });
  const engine = {
    planContext: vi.fn(),
    runs: vi.fn(async (_cwd: string) => ({ runs: [] })),
    propose: vi.fn(),
    respond: vi.fn(),
    edit: vi.fn(async () => ({ proposal: { proposal_id: "p1", status: "ready" as const } })),
    approve: vi.fn(async () => ({ run_id: "r1", run_token: TOKEN, lead_prompt: `Confirmed.${ENVELOPE}` })),
    run: vi.fn(async () => ({ run: view, rev })),
    wait: vi.fn(async (_id: string, _cwd: string, after: number, signal?: AbortSignal) => {
      if (rev === after) await held(signal);
      return { run: view, rev };
    }),
    remove: vi.fn(async () => ({ ok: true })),
    action: vi.fn(),
    pause: vi.fn(async () => {
      view = { ...view, status: "paused" };
      rev++;
      changed();
      return { ok: true };
    }),
    resume: vi.fn(async () => ({ ok: true })),
    stop: vi.fn(async () => {
      view = { ...view, status: "stopped" };
      rev++;
      changed();
      return { ok: true };
    }),
    intents: vi.fn(async (_id: string, _cwd: string, _host: string, after: number, timeoutS: number, signal?: AbortSignal) => {
      const open = () => intents.filter((i) => i.seq > after && !done.some((d) => d.intentId === i.intent_id));
      if (!open().length && timeoutS > 0) await held(signal, "intents");
      return { intents: open() };
    }),
    done: vi.fn(async (intentId: string, cwd: string, outcome: IntentOutcome) => {
      done.push({ intentId, cwd, outcome });
      return { ok: true };
    }),
    fact: vi.fn(async (_id: string, _cwd: string, fact: Fact) => {
      facts.push(fact);
      return { ok: true };
    }),
  } satisfies OrchEngine;
  return {
    engine,
    done,
    facts,
    push(body: IntentBody) {
      const intent = { ...body, intent_id: `i${++seq}`, seq, created_ms: 0 } as Intent;
      intents.push(intent);
      wakeUp("intents");
      changed();
      return intent.intent_id;
    },
    show(next: EngineRunView) {
      view = next;
      rev++;
      changed();
    },
  };
}

function setup() {
  const fake = fakeEngine();
  const saved = new Map<string, OrchestrationRun>();
  const store = {
    save: vi.fn(async (run: OrchestrationRun) => {
      saved.set(run.leadId, structuredClone(run));
    }),
    load: vi.fn(async (id: string) => saved.get(id) ?? null),
    unfinished: vi.fn(async (): Promise<string[]> => []),
    enable: vi.fn(async () => "/Apps/Watch man/watchman"),
    disable: vi.fn(async () => {}),
    saveToken: vi.fn(async () => {}),
    forgetToken: vi.fn(async () => {}),
    action: vi.fn(),
  } satisfies EngineStore;
  const lead: Session = { ...newSession("claude", "/repo"), id: "lead", busy: false };
  const sessions: Session[] = [lead];
  const turns = new Map<string, (outcome: ControlOutcome) => void>();
  const host = {
    session: (id: string) => sessions.find((session) => session.id === id),
    sessions: () => sessions,
    choices: () => [{ harness: "codex" as const, models: [{ id: "codex:test", name: "Test" }] }],
    createWorker: vi.fn(async (_run, task) => ({
      scratchDir: `/tmp/scratch-${task.sessionId}`,
      workspace: workspaceIdentity("/repo", `/wt/${task.id}`, `mc/orch-${task.id}`),
    })),
    integrateWorker: vi.fn(async () => ({ files: ["src/settings/a.ts"], alreadyApplied: 0 })),
    cleanupWorker: vi.fn(async () => true),
    submit: vi.fn((id: string, _text: string, settle: (outcome: ControlOutcome) => void) => {
      turns.set(id, settle);
    }),
    stop: vi.fn(async () => {}),
    steer: vi.fn(async () => {}),
    respondApproval: vi.fn(),
    answerQuestion: vi.fn(),
    clearWorkers: vi.fn(async () => {}),
  } satisfies OrchestrationHost;
  const projects = vi.fn(async (): Promise<string[]> => []);
  const manager = new EngineOrchestrator(fake.engine, store, "desk-1", projects);
  manager.bind(host);
  return { fake, store, saved, host, manager, lead, sessions, turns, projects };
}

const proposal: OrchestrationProposal = {
  version: 1,
  leadId: "lead",
  cwd: "/repo",
  request: "Build settings",
  author: { harness: "claude", model: "claude:test", name: "Lead" },
  settings: { choices: [{ harness: "codex", model: "codex:test", name: "Test" }], maxWorkers: 2 },
  status: "ready",
  title: "Settings",
  summary: "One worker",
  tasks: [
    {
      id: "ui",
      title: "Settings UI (edited)",
      prompt: "Build the view",
      harness: "codex",
      model: "codex:test",
      files: ["src/settings"],
      dependsOn: [],
    },
  ],
  engine: { proposalId: "p1", project: "/repo" },
};

let current: EngineOrchestrator | undefined;
afterEach(() => current?.close());

async function started() {
  const f = setup();
  current = f.manager;
  await f.manager.startApproved("lead", proposal);
  return f;
}

/**
 * A WORKER'S BASE TRAVELS TO THE ENGINE AND BACK (the engine's fourth review, 2026-11-24, H): the commit a worker's worktree was
 * made from is recorded in the run, and the engine's review judges the worker's whole change from it. Fails if it is lost on
 * the way.
 */
describe("a worker's workspace", () => {
  it("carries the commit its worktree was made from to the engine and back", async () => {
    const { toEngineWorkspace, fromEngineWorkspace } = await import("./engineOrchestrator");
    const workspace = workspaceIdentity("/repo", "/wt/t1", "mc/orch-t1", "a".repeat(40));
    expect(toEngineWorkspace(workspace)).toMatchObject({ kind: "worktree", base: "a".repeat(40) });
    expect(fromEngineWorkspace(toEngineWorkspace(workspace))).toEqual(workspace);
  });
});

describe("the engine's Orchestrator, executed by Watchman", () => {
  it("starts an approved card on the engine with the user's edits and keeps the run's token out of the window", async () => {
    const f = await started();
    expect(f.fake.engine.edit).toHaveBeenCalledWith("p1", {
      cwd: "/repo",
      tasks: proposal.tasks,
      max_workers: 2,
    });
    const [proposalId, body] = f.fake.engine.approve.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(proposalId).toBe("p1");
    expect(body).toMatchObject({
      cwd: "/repo",
      host_id: "desk-1",
      lead_session_id: "lead",
      lead_checkout_cwd: "/repo",
      cli: "'/Apps/Watch man/watchman' control",
    });
    expect(f.store.saveToken).toHaveBeenCalledWith("r1", TOKEN);
    const run = f.manager.run("lead")!;
    expect(run.engine).toEqual({ runId: "r1", project: "/repo", envelope: ENVELOPE });
    expect(JSON.stringify(f.saved.get("lead"))).not.toContain(TOKEN);
    // The lead's own turns carry the engine's envelope; the engine's turns already do.
    expect(f.manager.prompt("lead", "Status?")).toBe(`Status?${ENVELOPE}`);
    expect(f.manager.prompt("lead", `Confirmed.${ENVELOPE}`)).toBe(`Confirmed.${ENVELOPE}`);
  });

  it("does each intent on the desktop and tells the engine how it went", async () => {
    const f = await started();
    const start = f.fake.push({
      kind: "start_worker",
      payload: {
        task_id: "t1",
        dispatch_id: "d1",
        session_id: "w1",
        harness: "codex",
        model: "codex:test",
        files: ["src/settings"],
        workspace_policy: "isolated-child",
      },
    });
    await vi.waitFor(() => expect(f.fake.done.find((d) => d.intentId === start)).toBeTruthy());
    expect(f.host.createWorker.mock.calls[0][1]).toMatchObject({ id: "t1", sessionId: "w1", workspacePolicy: "isolated-child" });
    expect(f.fake.done.find((d) => d.intentId === start)).toEqual({
      intentId: start,
      cwd: "/repo",
      outcome: {
        ok: true,
        detail: {
          workspace: { id: "checkout:/wt/t1", project_cwd: "/repo", checkout_cwd: "/wt/t1", kind: "worktree", branch: "mc/orch-t1" },
          scratch_dir: "/tmp/scratch-w1",
        },
      },
    });

    const submit = f.fake.push({ kind: "submit", payload: { session_id: "w1", text: "Do the work", dispatch_id: "d1" } });
    await vi.waitFor(() => expect(f.fake.done.find((d) => d.intentId === submit)?.outcome).toEqual({ ok: true }));
    expect(f.host.submit.mock.calls[0].slice(0, 2)).toEqual(["w1", "Do the work"]);
    // The worker's model use in this turn goes with its settle, for the run's budget (question 7); cache reads are
    // left out, and intermediate cumulative updates within one turn are replaced rather than summed.
    f.manager.observe("w1", { type: "turn.metrics", inputTokens: 800, outputTokens: 200, cacheReadTokens: 4000 });
    f.manager.observe("w1", { type: "turn.metrics", inputTokens: 1200, outputTokens: 300, thinkingTokens: 50, cacheReadTokens: 9000 });
    f.turns.get("w1")!({ status: "completed", text: "Done: settings view" });
    await vi.waitFor(() =>
      expect(f.fake.facts).toContainEqual({
        fact: "turn_settled",
        session_id: "w1",
        dispatch_id: "d1",
        status: "completed",
        text_tail: "Done: settings view",
        used: 1550,
      }),
    );

    // The engine's view names the worker's checkout by path only; the branch
    // Watchman made is kept for integration and cleanup.
    f.fake.show(runView({ tasks: [taskView({ status: "completed", workspace: "/wt/t1", lastDispatchId: "d1" })] }));
    await vi.waitFor(() => expect(f.manager.run("lead")?.tasks[0].status).toBe("completed"));
    const integrate = f.fake.push({ kind: "integrate", payload: { task_id: "t1", dispatch_id: "d1" } });
    const cleanup = f.fake.push({ kind: "cleanup", payload: { task_id: "t1", dispatch_id: "d1", only_if_unchanged: false } });
    await vi.waitFor(() => expect(f.fake.done.find((d) => d.intentId === cleanup)).toBeTruthy());
    expect(f.host.integrateWorker.mock.calls[0][1].workspace).toMatchObject({ checkoutCwd: "/wt/t1", branch: "mc/orch-t1" });
    expect(f.host.cleanupWorker.mock.calls[0][1].workspace?.branch).toBe("mc/orch-t1");
    expect(f.host.cleanupWorker.mock.calls[0][2]).toBe(false);
    expect(f.fake.done.find((d) => d.intentId === integrate)?.outcome).toEqual({
      ok: true,
      detail: { files: ["src/settings/a.ts"], already_applied: 0 },
    });
    expect(f.fake.done.find((d) => d.intentId === cleanup)?.outcome).toEqual({ ok: true, detail: { cleaned: true } });
  });

  it("reports a failed intent as the engine's to decide on, not a crash", async () => {
    const f = await started();
    f.host.createWorker.mockRejectedValueOnce(new Error("The worktree could not be created"));
    const start = f.fake.push({
      kind: "start_worker",
      payload: { task_id: "t1", dispatch_id: "d1", session_id: "w1", harness: "codex", model: "codex:test", files: [], workspace_policy: "isolated-child" },
    });
    await vi.waitFor(() =>
      expect(f.fake.done.find((d) => d.intentId === start)?.outcome).toEqual({
        ok: false,
        error: "The worktree could not be created",
      }),
    );
  });

  it("reports the lead's own turns, a worker blocked on input, and the worker's writes", async () => {
    const f = await started();
    f.fake.show(runView({ tasks: [taskView({ status: "running", activeDispatchId: "d1" })] }));
    await vi.waitFor(() => expect(f.manager.run("lead")?.tasks[0].status).toBe("running"));

    f.lead.busy = true;
    f.manager.sync();
    f.lead.busy = false;
    f.manager.sync();

    const worker: Session = {
      ...newSession("codex", "/repo"),
      id: "w1",
      busy: true,
      blocks: [
        {
          id: "b1",
          role: "tool",
          text: "rm -rf build",
          approval: { requestId: 7, state: "pending" },
          tool: { name: "shell", detail: "rm -rf build" },
        } as unknown as Session["blocks"][number],
      ],
    };
    f.sessions.push(worker);
    f.manager.sync();
    f.manager.observe("w1", {
      type: "tool.started",
      id: "tool-1",
      preview: { kind: "write", path: "src/other/x.ts" },
    } as never);

    await vi.waitFor(() => expect(f.fake.facts.length).toBeGreaterThanOrEqual(4));
    expect(f.fake.facts[0]).toEqual({ fact: "turn_started", session_id: "lead" });
    expect(f.fake.facts[1]).toEqual({ fact: "turn_settled", session_id: "lead", status: "completed" });
    expect(f.fake.facts[2]).toMatchObject({ fact: "needs_input", session_id: "w1", request_id: 7, kind: "approval" });
    expect(f.fake.facts[3]).toEqual({
      fact: "write_observed",
      session_id: "w1",
      dispatch_id: "d1",
      path: "src/other/x.ts",
    });
  });

  it("does not report an engine-asked lead turn twice", async () => {
    const f = await started();
    const submit = f.fake.push({ kind: "submit", payload: { session_id: "lead", text: `Go.${ENVELOPE}` } });
    await vi.waitFor(() => expect(f.fake.done.find((d) => d.intentId === submit)).toBeTruthy());
    f.lead.busy = true;
    f.manager.sync();
    f.lead.busy = false;
    f.turns.get("lead")!({ status: "failed", text: "", error: "Provider unavailable" });
    f.manager.sync();
    await vi.waitFor(() => expect(f.fake.facts).toHaveLength(1));
    expect(f.fake.facts[0]).toEqual({
      fact: "turn_settled",
      session_id: "lead",
      status: "failed",
      text_tail: "",
      error: "Provider unavailable",
    });
  });

  it("passes the lead's actions on with its run, and its refusals back as errors", async () => {
    const f = await started();
    f.store.action.mockResolvedValueOnce({ ok: true, result: { tasks: [] } });
    await expect(f.manager.handle("lead", "req-1", "list", {})).resolves.toEqual({ tasks: [] });
    expect(f.store.action).toHaveBeenCalledWith("r1", { cwd: "/repo", request_id: "req-1", action: "list", input: {} });
    f.store.action.mockResolvedValueOnce({ ok: false, error: "Review all tasks before finishing" });
    await expect(f.manager.handle("lead", "req-2", "finish", {})).rejects.toThrow("Review all tasks before finishing");
  });

  it("handles watchman control resume across paused, active, and terminal runs", async () => {
    const f = await started();
    // Already active: no-op without calling engine.resume.
    await expect(f.manager.handle("lead", "req-active", "resume", {})).resolves.toEqual({
      resumed: false,
      status: "active",
    });
    expect(f.fake.engine.resume).not.toHaveBeenCalled();

    // Paused -> active: calls resume and keeps control enabled.
    f.fake.show(runView({ status: "paused", tasks: [taskView({ status: "interrupted" })] }));
    await vi.waitFor(() => expect(f.manager.run("lead")?.status).toBe("paused"));
    f.fake.engine.resume.mockImplementationOnce(async () => {
      f.fake.show(runView({ status: "active", tasks: [taskView({ status: "running" })] }));
      return { ok: true };
    });
    await expect(f.manager.handle("lead", "req-paused", "resume", {})).resolves.toEqual({
      resumed: true,
      status: "active",
    });
    expect(f.fake.engine.resume).toHaveBeenCalledTimes(1);

    // Unknown field is rejected.
    await expect(f.manager.handle("lead", "req-bad", "resume", { extra: 1 })).rejects.toThrow(
      "Unknown resume field: extra",
    );

    // Terminal status is rejected, and a session without a run is rejected.
    await f.manager.stopRun("lead");
    await expect(f.manager.handle("lead", "req-stopped", "resume", {})).rejects.toThrow(
      "Cannot resume a stopped orchestration run",
    );
    await expect(f.manager.handle("unknown-lead", "req-none", "resume", {})).rejects.toThrow(
      "No orchestration run for this session",
    );
  });

  it("pauses a run the engine still has active when Watchman restarts and keeps the lead's control grant enabled", async () => {
    const f = await started();
    current?.close();
    f.store.enable.mockClear();
    f.store.disable.mockClear();
    // Sent to the Watchman that stopped, never acknowledged, so sent again.
    const oldTurn = f.fake.push({ kind: "submit", payload: { session_id: "w1", text: "Old turn", dispatch_id: "d1" } });
    const oldStop = f.fake.push({ kind: "stop", payload: { session_id: "w1" } });
    const restarted = new EngineOrchestrator(f.fake.engine, f.store, "desk-1", f.projects);
    current = restarted;
    restarted.bind(f.host);
    expect(restarted.run("lead")).toBeUndefined();
    f.store.unfinished.mockResolvedValueOnce(["lead"]);
    await restarted.recoverUnfinished();
    expect(f.fake.engine.pause).toHaveBeenCalledWith("r1", "/repo", expect.stringContaining("Watchman stopped"));
    expect(restarted.run("lead")?.status).toBe("paused");
    expect(f.saved.get("lead")?.status).toBe("paused");
    expect(f.store.enable).toHaveBeenCalledWith("lead", "/repo");
    expect(f.store.disable).not.toHaveBeenCalledWith("lead");
    // SPEC CHANGED (the owner, 2026-11-22): a paused run never blocks its lead's composer. It said "Resume or stop orchestration
    // before sending the lead another turn" and the owner could send nothing; now the message goes, and the run's state is said
    // above the composer with Resume and Stop run (`LeadRunNotice`).
    expect(restarted.submissionError("lead")).toBeNull();
    // The old turn is not started again on the paused run; the stop is still done.
    await vi.waitFor(() => expect(f.fake.done.map((d) => d.intentId)).toEqual(expect.arrayContaining([oldTurn, oldStop])));
    expect(f.host.submit).not.toHaveBeenCalledWith("w1", "Old turn", expect.anything());
    expect(f.fake.done.find((d) => d.intentId === oldTurn)?.outcome).toEqual({
      ok: false,
      error: "Watchman restarted before it could do this; the run was paused instead.",
    });
    expect(f.host.stop).toHaveBeenCalledWith("w1");
  });

  it("disables the lead's control grant when hydrating a run that already ended on the engine", async () => {
    const f = await started();
    current?.close();
    f.store.enable.mockClear();
    f.store.disable.mockClear();
    f.fake.show(runView({ status: "finished", tasks: [taskView({ status: "completed", accepted: true })] }));
    const restarted = new EngineOrchestrator(f.fake.engine, f.store, "desk-1", f.projects);
    current = restarted;
    restarted.bind(f.host);
    f.store.unfinished.mockResolvedValueOnce(["lead"]);
    await restarted.recoverUnfinished();
    expect(restarted.run("lead")?.status).toBe("finished");
    expect(f.store.enable).not.toHaveBeenCalled();
    expect(f.store.disable).toHaveBeenCalledWith("lead");
  });

  it("keeps following a run resumed while its intents poll is still held", async () => {
    const f = await started();
    // The run pauses: the view loop sees it settle and ends; the intents loop
    // is still held in a poll that only a new intent ends.
    f.fake.show(runView({ status: "paused", tasks: [taskView({ status: "interrupted" })] }));
    await vi.waitFor(() => expect(f.manager.run("lead")?.status).toBe("paused"));
    f.fake.engine.resume.mockImplementationOnce(async () => {
      f.fake.show(runView({ status: "active", tasks: [taskView({ status: "running" })] }));
      return { ok: true };
    });
    await f.manager.resume("lead", 2);
    expect(f.manager.run("lead")?.status).toBe("active");
    // What the engine shows next still reaches the sidebar's record.
    f.fake.show(runView({ tasks: [taskView({ status: "completed", result: "Settings done" })] }));
    await vi.waitFor(() => expect(f.manager.run("lead")?.tasks[0]?.status).toBe("completed"));
    expect(f.saved.get("lead")?.tasks[0]?.result).toBe("Settings done");
  });

  // Paused runs (even those paused because Watchman stopped) must NOT silently auto-resume across
  // projects on startup: they stay paused until the owner clicks Resume in LeadRunNotice.
  it("leaves a run paused while Watchman was gone for the owner to resume instead of auto-starting", async () => {
    const f = await started();
    f.fake.show(
      runView({
        status: "paused",
        lastPauseReason: "Watchman stopped while the orchestration run was active.",
        tasks: [taskView({ status: "interrupted" })],
      }),
    );
    await vi.waitFor(() => expect(f.manager.run("lead")?.status).toBe("paused"));
    f.manager.sync();
    await new Promise((done) => setTimeout(done, 50));
    expect(f.fake.engine.resume).not.toHaveBeenCalled();
    expect(f.manager.run("lead")?.status).toBe("paused");
  });

  it("leaves a run paused for another reason to the owner", async () => {
    const f = await started();
    f.fake.show(runView({ status: "paused", lastPauseReason: "Provider unavailable", tasks: [taskView({ status: "interrupted" })] }));
    await vi.waitFor(() => expect(f.manager.run("lead")?.status).toBe("paused"));
    f.manager.sync();
    expect(f.fake.engine.resume).not.toHaveBeenCalled();
  });

  it("refuses launching a worktree worker without an allocated task and clamps maxWorkers to the subagentLimit", async () => {
    const { setCachedSubagentLimitForTest } = await import("../../settings/model/subagentLimit");
    setCachedSubagentLimitForTest(2);
    const f = await started();
    // Requesting 3 workers on resume is clamped to the default subagentLimit (2).
    f.fake.show(runView({ status: "paused", tasks: [taskView({ status: "interrupted" })] }));
    await vi.waitFor(() => expect(f.manager.run("lead")?.status).toBe("paused"));
    f.fake.engine.resume.mockImplementationOnce(async () => {
      f.fake.show(runView({ status: "active", tasks: [taskView({ status: "running" })] }));
      return { ok: true };
    });
    await f.manager.resume("lead", 3);
    expect(f.fake.engine.resume).toHaveBeenCalledWith(
      "r1",
      expect.objectContaining({ max_workers: 2 }),
    );

    // An unallocated worker start_worker intent (empty task_id) must be refused with a Next step guide.
    f.fake.push({
      kind: "start_worker",
      payload: {
        task_id: "",
        dispatch_id: "d-bad",
        session_id: "w-bad",
        harness: "codex",
        model: "codex:test",
        files: ["src/a.ts"],
        workspace_policy: "isolated-child",
      },
    });
    await vi.waitFor(() =>
      expect(f.fake.engine.done).toHaveBeenCalledWith(
        expect.any(String),
        "/repo",
        expect.objectContaining({
          ok: false,
          error: expect.stringContaining("without an allocated task"),
        }),
      ),
    );
  });

  // The owner's design, step 8: when everything matches, the sub-agents are cleared. Once, when the run turns finished.
  it("clears the workers once, when the engine reports the run finished", async () => {
    const f = await started();
    f.fake.show(runView({ tasks: [taskView({ status: "completed", result: "Settings done" })] }));
    await vi.waitFor(() => expect(f.manager.run("lead")?.tasks[0]?.status).toBe("completed"));
    expect(f.host.clearWorkers).not.toHaveBeenCalled();
    f.fake.show(runView({ status: "finished", tasks: [taskView({ status: "completed", result: "Settings done" })] }));
    await vi.waitFor(() => expect(f.host.clearWorkers).toHaveBeenCalledTimes(1));
    expect(f.host.clearWorkers.mock.calls[0][0]).toMatchObject({ leadId: "lead", status: "finished" });
    // A later view of the same finished run clears nothing again.
    f.fake.show(runView({ status: "finished", tasks: [taskView({ status: "completed", result: "Settings done" })] }));
    await new Promise((done) => setTimeout(done, 50));
    expect(f.host.clearWorkers).toHaveBeenCalledTimes(1);
  });

  // The owner's Mac, 2026-11-23, run 01M84VSKTN6R1WG1X1TPNQ4KZ5: an idle lead with two unreviewed results and nothing
  // to wake it. Fails if the heartbeat and the idle watch cannot read, fresh from the engine, what waits on a lead, or
  // read it for a session that leads no active engine run.
  it("reads fresh from the engine the work that waits on a lead, and nothing for any other session", async () => {
    const f = await started();
    const awaiting = {
      key: "t1:d1:completed:",
      prompt: "WORK WAITS ON YOU in this orchestration run.",
      tasks: [{ taskId: "t1", title: "Organization audit", status: "completed" as const }],
    };
    f.fake.show(runView({ tasks: [taskView({ status: "completed" })], awaitingLead: awaiting }));
    f.fake.engine.run.mockClear();
    expect(await f.manager.awaitingLead("lead")).toEqual(awaiting);
    expect(f.fake.engine.run).toHaveBeenCalledWith("r1", "/repo");
    f.fake.engine.run.mockClear();
    expect(await f.manager.awaitingLead("w1")).toBeNull();
    expect(f.fake.engine.run).not.toHaveBeenCalled();
    f.fake.show(runView({ tasks: [taskView({ status: "completed", accepted: true })], awaitingLead: null }));
    expect(await f.manager.awaitingLead("lead")).toBeNull();
    await f.manager.stopRun("lead");
    f.fake.engine.run.mockClear();
    expect(await f.manager.awaitingLead("lead")).toBeNull();
    expect(f.fake.engine.run).not.toHaveBeenCalled();
  });

  it("lists each project's runs at startup, so the engine writes what a stop left unwritten", async () => {
    const f = setup();
    current = f.manager;
    f.projects.mockResolvedValueOnce(["/repo", "/other"]);
    await f.manager.recoverUnfinished();
    expect(f.fake.engine.runs.mock.calls.map(([cwd]) => cwd)).toEqual(["/repo", "/other"]);
  });

  it("still recovers saved runs when a project's runs, or the projects, can't be listed", async () => {
    const f = await started();
    current?.close();
    const restarted = new EngineOrchestrator(f.fake.engine, f.store, "desk-1", f.projects);
    current = restarted;
    restarted.bind(f.host);
    f.store.unfinished.mockResolvedValueOnce(["lead"]);
    f.projects.mockResolvedValueOnce(["/repo", "/other"]);
    f.fake.engine.runs.mockRejectedValueOnce(new Error("The memory engine answered 500: store busy"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await restarted.recoverUnfinished();
    expect(restarted.run("lead")?.status).toBe("paused");
    expect(f.fake.engine.runs).toHaveBeenCalledWith("/other");
    expect(errors).toHaveBeenCalledWith("Could not list the orchestration runs of", "/repo", expect.any(Error));
    f.projects.mockRejectedValueOnce(new Error("engine not running"));
    await expect(restarted.recoverUnfinished()).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledWith("Could not list the memory engine's projects", expect.any(Error));
    errors.mockRestore();
  });

  it("rebinds a paused run onto a replacement lead session on resume and scopes activeRun to live runs", async () => {
    const f = await started();
    f.fake.show(runView({ status: "paused", tasks: [taskView({ status: "interrupted" })] }));
    await vi.waitFor(() => expect(f.manager.run("lead")?.status).toBe("paused"));
    expect(f.manager.activeRun("lead")?.status).toBe("paused");

    const rotated: Session = { ...newSession("incode", "/repo"), id: "lead-rotated", busy: false };
    f.sessions.push(rotated);
    expect(f.manager.pausedInCheckout("/repo")?.leadId).toBe("lead");
    expect(f.manager.submissionError("lead-rotated", false, "orchestrate")).toBeNull();
    expect(f.manager.submissionError("lead-rotated", false, "default")).toContain("paused orchestration run");

    f.fake.engine.resume.mockImplementationOnce(async () => {
      f.fake.show(runView({ status: "active", leadSessionId: "lead-rotated", tasks: [taskView({ status: "running" })] }));
      return { ok: true };
    });
    await f.manager.resume("lead-rotated", 2, { allowCurrentTurn: true });
    expect(f.store.enable).toHaveBeenCalledWith("lead-rotated", "/repo", "lead");
    expect(f.manager.run("lead-rotated")?.status).toBe("active");
    expect(f.manager.run("lead")).toBeUndefined();
    expect(f.saved.get("lead")?.status).toBe("stopped");

    f.fake.show(runView({ status: "finished", leadSessionId: "lead-rotated", tasks: [taskView({ status: "completed", accepted: true })] }));
    await vi.waitFor(() => expect(f.manager.run("lead-rotated")?.status).toBe("finished"));
    expect(f.manager.activeRun("lead-rotated")).toBeUndefined();
  });

  it("refreshes the run snapshot when start_worker arrives before /wait adopts a dynamically delegated task", async () => {
    const f = await started();
    const delegated = taskView({ taskId: "t-dyn", sessionId: "w-dyn", title: "Fix M0 watch checks", files: ["src"] });
    // Simulate `/intents` winning the race ahead of `/wait`: `engine.run` already knows `t-dyn`,
    // while `manager.run("lead")` still only has `t1`.
    f.fake.engine.run.mockResolvedValueOnce({
      run: runView({ tasks: [taskView(), delegated] }),
      rev: 99,
    });
    f.fake.push({
      kind: "start_worker",
      payload: {
        task_id: "t-dyn",
        session_id: "w-dyn",
        harness: "codex",
        model: "codex:test",
        files: ["src"],
        workspace_policy: "worktree",
      },
    });
    await vi.waitFor(() =>
      expect(f.fake.done.some((entry) => entry.outcome.ok && f.host.createWorker.mock.calls.some(([, t]) => t.id === "t-dyn"))).toBe(true),
    );
    expect(f.manager.run("lead")?.tasks.some((t) => t.id === "t-dyn")).toBe(true);
  });
});
