// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import type { OrchestrationRun, OrchestrationTask } from "../../orchestration/model/orchestrationState";
import { newSession, type Block, type Session } from "./session";
import {
  needsStopChoice,
  stopPicked,
  workingAgents,
  type StopDeps,
  type WorkingAgent,
} from "./workingAgents";

/*
 * Who Stop asks about (the owner, 2026-11-13). Each case names what breaks it:
 * one agent must stop with no question, two or more must ask, picking one must
 * stop only that one, and an agent with no stop of its own must be shown but
 * never stopped alone (it would take the lead with it).
 */

const claudeCanStopTask = (harness: string) => harness === "claude";
const noneCanStopTask = () => false;

function subagent(callId: string, name: string, status = "in_progress", startedAt = 1_000): Block {
  return {
    id: `block-${callId}`,
    role: "tool",
    text: `Agent: ${name}`,
    streaming: status === "in_progress",
    tool: { callId, kind: "agent", title: `Agent: ${name}`, status, startedAt },
    agentRun: { name, steps: [{ id: "s1", kind: "tool", text: "Read src/a.ts" }] },
  };
}

function chat(harness: "claude" | "codex", blocks: Block[], busy = true): Session {
  const session = newSession(harness, "/work/shop");
  return {
    ...session,
    busy,
    blocks: [{ id: "u1", role: "user", text: "Review it", startedAt: 500 }, ...blocks],
  };
}

function task(sessionId: string, patch: Partial<OrchestrationTask> = {}): OrchestrationTask {
  return {
    id: `task-${sessionId}`,
    sessionId,
    title: `Worker ${sessionId}`,
    harness: "codex",
    model: "m",
    prompt: "Write the parser\nand its tests",
    files: [],
    scopes: [],
    dependsOn: [],
    status: "running",
    accepted: false,
    result: "",
    delivered: false,
    activeDispatchId: `d-${sessionId}`,
    ...patch,
  };
}

function run(leadId: string, tasks: OrchestrationTask[]): OrchestrationRun {
  return {
    version: 2,
    leadId,
    cwd: "/work/shop",
    status: "active",
    allowedHarnesses: ["codex"],
    maxWorkers: 2,
    cli: "x",
    tasks,
    dispatches: tasks.map((entry) => ({
      id: entry.activeDispatchId ?? "none",
      taskId: entry.id,
      sessionId: entry.sessionId,
      state: "running",
      stage: "running",
      startedAt: 2_000,
      updatedAt: 2_000,
    })),
    continuations: 0,
  } as unknown as OrchestrationRun;
}

function deps(): StopDeps & {
  stopWorker: ReturnType<typeof vi.fn>;
  stopSubagent: ReturnType<typeof vi.fn>;
} {
  return {
    stopWorker: vi.fn(async () => undefined),
    stopSubagent: vi.fn(async () => ({ stopped: true as const })),
  };
}

describe("who is working in a chat", () => {
  // Fails if an idle chat lists agents, or one agent working shows a choice.
  it("lists nobody when idle and only the lead when it works alone", () => {
    expect(workingAgents(chat("claude", [], false), undefined, claudeCanStopTask)).toEqual([]);
    const agents = workingAgents(chat("claude", []), undefined, claudeCanStopTask);
    expect(agents.map((agent) => agent.kind)).toEqual(["lead"]);
    expect(needsStopChoice(agents)).toBe(false);
  });

  // Fails if a running subagent is missed, or a finished one is still listed.
  it("adds the subagents still running inside the lead's process, with their CLI, work and start", () => {
    const session = chat("claude", [
      subagent("c1", "Correctness review"),
      subagent("c2", "Security review", "completed"),
    ]);
    const agents = workingAgents(session, undefined, claudeCanStopTask);
    expect(agents.map((agent) => agent.id)).toEqual(["lead", "subagent:c1"]);
    const sub = agents[1];
    expect(sub).toMatchObject({
      kind: "subagent",
      name: "Correctness review",
      harness: "claude",
      doing: "Read src/a.ts",
      startedAt: 1_000,
      callId: "c1",
      sessionId: session.id,
    });
    expect(needsStopChoice(agents)).toBe(true);
  });

  // Fails if a CLI with no stop for one task is offered a single stop, or Claude loses it.
  it("offers a subagent alone only where its CLI can stop one task", () => {
    const blocks = [subagent("c1", "Review")];
    expect(workingAgents(chat("claude", blocks), undefined, claudeCanStopTask)[1].alone).toBe(true);
    expect(workingAgents(chat("codex", blocks), undefined, noneCanStopTask)[1].alone).toBe(false);
  });

  // Fails if the lead could ever be picked alone.
  it("never offers the lead alone", () => {
    const agents = workingAgents(chat("claude", [subagent("c1", "Review")]), undefined, claudeCanStopTask);
    expect(agents.find((agent) => agent.kind === "lead")?.alone).toBe(false);
  });

  // Fails if orchestration workers are missed, a stopped one is listed, or another run's workers leak in.
  it("lists an orchestration run's running workers as separate processes that can be stopped alone", () => {
    const session = chat("claude", []);
    const tasks = [
      task("w1"),
      task("w2"),
      task("w3", { status: "completed" }),
      task("w4", { status: "cancelled" }),
    ];
    const agents = workingAgents(session, run(session.id, tasks), claudeCanStopTask);
    expect(agents.map((agent) => agent.id)).toEqual(["lead", "worker:w1", "worker:w2"]);
    expect(agents[1]).toMatchObject({
      kind: "worker",
      name: "Worker w1",
      harness: "codex",
      doing: "Write the parser",
      startedAt: 2_000,
      alone: true,
      sessionId: "w1",
    });
    // A run led from another chat is not this chat's.
    expect(workingAgents(session, run("someone-else", tasks), claudeCanStopTask).map((a) => a.id)).toEqual(["lead"]);
  });
});

describe("stopping some of them", () => {
  const session = chat("claude", [subagent("c1", "Review"), subagent("c2", "Tests")]);
  const withWorkers = () => workingAgents(session, run(session.id, [task("w1"), task("w2")]), claudeCanStopTask);

  // Fails if picking one worker stops the other, a subagent or the lead.
  it("stops only the picked worker and leaves everything else running", async () => {
    const calls = deps();
    const outcome = await stopPicked(withWorkers(), ["worker:w1"], calls);
    expect(calls.stopWorker).toHaveBeenCalledTimes(1);
    expect(calls.stopWorker).toHaveBeenCalledWith("w1");
    expect(calls.stopSubagent).not.toHaveBeenCalled();
    expect(outcome).toEqual({ stopped: ["worker:w1"], failed: [] });
  });

  // Fails if picking one subagent stops its sibling or the lead's turn.
  it("stops only the picked subagent, by its own call, in the lead's session", async () => {
    const calls = deps();
    const outcome = await stopPicked(withWorkers(), ["subagent:c2"], calls);
    expect(calls.stopSubagent).toHaveBeenCalledTimes(1);
    expect(calls.stopSubagent).toHaveBeenCalledWith("claude", session.id, "c2");
    expect(calls.stopWorker).not.toHaveBeenCalled();
    expect(outcome.stopped).toEqual(["subagent:c2"]);
  });

  // Fails if two picks stop more or fewer than those two.
  it("stops exactly the several that are picked", async () => {
    const calls = deps();
    const outcome = await stopPicked(withWorkers(), ["worker:w2", "subagent:c1", "worker:w2"], calls);
    expect(calls.stopWorker.mock.calls).toEqual([["w2"]]);
    expect(calls.stopSubagent.mock.calls).toEqual([["claude", session.id, "c1"]]);
    expect([...outcome.stopped].sort()).toEqual(["subagent:c1", "worker:w2"]);
  });

  // Fails if an agent with no stop of its own, or the lead, is "stopped" by any call (that would take the lead).
  it("refuses the lead and an agent that cannot be stopped alone, calling nothing", async () => {
    const codex = chat("codex", [subagent("c1", "Review")]);
    const agents = workingAgents(codex, undefined, noneCanStopTask);
    const calls = deps();
    const outcome = await stopPicked(agents, ["subagent:c1", "lead"], calls);
    expect(calls.stopWorker).not.toHaveBeenCalled();
    expect(calls.stopSubagent).not.toHaveBeenCalled();
    expect(outcome.stopped).toEqual([]);
    expect(outcome.failed.map((entry) => entry.id)).toEqual(["subagent:c1", "lead"]);
    expect(outcome.failed[0].reason).toMatch(/stops with its lead/);
  });

  // Fails if a stop the CLI refused is reported as done, loses the CLI's own words, or stops the others being tried.
  it("reports a subagent whose stop the CLI refused, in its words, and keeps going with the others", async () => {
    const calls = deps();
    calls.stopSubagent.mockResolvedValueOnce({
      stopped: false,
      reason: "Claude Code refused to stop it: task is not stoppable",
    });
    const outcome = await stopPicked(withWorkers(), ["subagent:c1", "worker:w1"], calls);
    expect(outcome.failed).toEqual([
      {
        id: "subagent:c1",
        name: "Review",
        reason: "Claude Code refused to stop it: task is not stoppable",
      },
    ]);
    expect(outcome.stopped).toEqual(["worker:w1"]);
  });

  // Fails if a worker that throws on stop hides behind success, or stops the others being tried.
  it("reports a stop that throws", async () => {
    const calls = deps();
    calls.stopWorker.mockRejectedValueOnce(new Error("run store is busy"));
    const outcome = await stopPicked(withWorkers(), ["worker:w1", "worker:w2"], calls);
    expect(outcome.failed).toEqual([{ id: "worker:w1", name: "Worker w1", reason: "run store is busy" }]);
    expect(outcome.stopped).toEqual(["worker:w2"]);
  });

  // Fails if an agent that finished by itself while the choice was open is an error or is stopped again.
  it("counts an agent that already finished as stopped without calling anything", async () => {
    const calls = deps();
    const outcome = await stopPicked(withWorkers(), ["worker:gone"], calls);
    expect(calls.stopWorker).not.toHaveBeenCalled();
    expect(outcome).toEqual({ stopped: ["worker:gone"], failed: [] });
  });
});

describe("the choice", () => {
  const agent = (id: string): WorkingAgent => ({
    id,
    kind: "worker",
    name: id,
    harness: "codex",
    doing: "",
    alone: true,
    sessionId: id,
  });

  // Fails if one agent asks a question, or two or more do not.
  it("opens for two or more agents and never for one", () => {
    expect(needsStopChoice([])).toBe(false);
    expect(needsStopChoice([agent("a")])).toBe(false);
    expect(needsStopChoice([agent("a"), agent("b")])).toBe(true);
    expect(needsStopChoice([agent("a"), agent("b"), agent("c")])).toBe(true);
  });
});
