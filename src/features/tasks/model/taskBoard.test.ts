// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  engineJson: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("../../memory/model/memoryEngine", async (actual) => ({
  ...(await actual<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: mocks.engineJson,
}));

import { ENGINE_API } from "../../../config/engineApi";
import { freshThreadHandoff } from "../../sessions/model/memoryHandoff";
import {
  activeTaskIdForProject,
  appendTaskScratchpad,
  formatTaskBlackboardBlock,
  getTask,
  listTasks,
  logTaskTrace,
  openTask,
  recordTaskTestResult,
  refreshTaskRepoMap,
  runTaskGate,
  setActiveTaskIdForProject,
  submitTaskReview,
  subscribeActiveTask,
  updateTaskState,
  writeTaskHandoff,
  type TaskSnapshot,
} from "./taskBoard";

const SAMPLE_SNAPSHOT: TaskSnapshot = {
  state: {
    task_id: "task-42",
    title: "Multi-agent blackboard",
    goal: "Wire Watchman to .incord/tasks",
    stage: "review",
    status: "active",
    iteration: 2,
    max_iterations: 8,
    cost_usd: 0.42,
    max_cost_usd: 5,
    repeated_failures: 1,
    active_agent: "codex",
    active_account: "work",
  },
  plan: "1. Add API client\n2. Add UI drawer",
  scratchpad_tail: [
    {
      id: "s1",
      agent: "claude",
      account: "default",
      kind: "fact",
      body: "API contract frozen",
      refs: ["src/config/engineApi.ts"],
    },
    {
      id: "s2",
      agent: "codex",
      account: "work",
      kind: "decision",
      body: "Use right-anchored drawer from UsageFooter",
    },
  ],
  handoffs: [
    {
      id: "h1",
      from_agent: "claude",
      from_account: "default",
      to_agent: "codex",
      to_account: "work",
      facts: ["Client created"],
      evidence: ["vitest 10/10 passed"],
      files_touched: ["src/features/tasks/model/taskBoard.ts"],
      uncertainties: ["Verify empty-state copy"],
      requested_next_action: "Finish drawer tests",
    },
  ],
  latest_handoff: {
    id: "h1",
    from_agent: "claude",
    from_account: "default",
    to_agent: "codex",
    to_account: "work",
    facts: ["Client created"],
    evidence: ["vitest 10/10 passed"],
    files_touched: ["src/features/tasks/model/taskBoard.ts"],
    uncertainties: ["Verify empty-state copy"],
    requested_next_action: "Finish drawer tests",
  },
  reviews: [
    {
      id: "r1",
      reviewer_agent: "antigravity",
      reviewer_account: "marjorie",
      verdict: "changes_requested",
      score: 78,
      blocking_issues: ["Handle 404 when engine is older"],
      non_blocking_issues: ["Add keyboard shortcut"],
      evidence_checked: ["taskBoard.ts"],
      recommended_next_step: "Guard 404 responses",
    },
  ],
  latest_review: {
    id: "r1",
    reviewer_agent: "antigravity",
    reviewer_account: "marjorie",
    verdict: "changes_requested",
    score: 78,
    blocking_issues: ["Handle 404 when engine is older"],
    non_blocking_issues: ["Add keyboard shortcut"],
    evidence_checked: ["taskBoard.ts"],
    recommended_next_step: "Guard 404 responses",
  },
  recent_trace: [
    {
      ts: 1_700_000_000_000,
      event: "provider_fallback",
      agent: "codex",
      account: "work",
      model: "codex:gpt-5.6-sol",
      latency_ms: 420,
      cost_usd: 0.015,
    },
  ],
  gates: [
    {
      id: "g1",
      agent: "codex",
      account: "work",
      passed: true,
      observed_test_count: 24,
      violations: [],
      summary: "All tests green",
    },
  ],
  real_tests: [
    {
      id: "rt-1",
      title: "Account fallback A -> B",
      target_component: "useCliFallback",
      command: "npx vitest run --configLoader native src/app/hooks/useCliFallback.test.ts",
      expected_behavior: "Switches to Account B with pendingSwitch and never ping-pongs",
      input_params: { accounts: ["default", "acct-b"] },
    },
    {
      id: "rt-2",
      title: "Live quota probe",
      target_component: "rateLimitsFetch",
      command: "npx vitest run --configLoader native src/features/providers/model/rateLimitsFetchAntigravity.test.ts",
      expected_behavior: "Passes account profile id to agy child spawn",
    },
  ],
  test_results: [
    {
      test_id: "rt-1",
      command: "npx vitest run --configLoader native src/app/hooks/useCliFallback.test.ts",
      exit_code: 0,
      passed: true,
      observed_output: "20 passed (20)",
      tested_by_agent: "codex",
      tested_by_account: "work",
      ran_at: 1_700_000_005_000,
    },
  ],
  repo_map_exists: true,
  next_step: "Address review blocking issue",
};

beforeEach(() => {
  localStorage.clear();
  mocks.engineJson.mockReset();
});

afterEach(() => {
  localStorage.clear();
});

describe("taskBoard API client & graceful error handling", () => {
  it("calls the frozen Inmem task blackboard endpoints with expected payloads", async () => {
    mocks.engineJson.mockResolvedValueOnce({
      tasks: [{ task_id: "task-42", title: "Blackboard", stage: "plan", status: "active" }],
      count: 1,
      root: "/repo/.incord/tasks",
      next_step: "implement",
    });
    const listed = await listTasks("/repo/app");
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.tasks("/repo/app"),
    );
    expect(listed.tasks).toHaveLength(1);
    expect(listed.count).toBe(1);

    mocks.engineJson.mockResolvedValueOnce({
      state: SAMPLE_SNAPSHOT.state,
      plan: "Plan text",
      root: "/repo/.incord/tasks/task-42",
      next_step: "implement",
    });
    const opened = await openTask({
      cwd: "/repo/app",
      title: "Multi-agent blackboard",
      goal: "Wire UI",
    });
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.tasks(),
      {
        json: {
          cwd: "/repo/app",
          title: "Multi-agent blackboard",
          goal: "Wire UI",
        },
      },
    );
    expect(opened.ok).toBe(true);
    expect(opened.state?.task_id).toBe("task-42");

    mocks.engineJson.mockResolvedValueOnce(SAMPLE_SNAPSHOT);
    const snap = await getTask("/repo/app", "task-42");
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.task("task-42", "/repo/app"),
    );
    expect(snap?.state.task_id).toBe("task-42");

    mocks.engineJson.mockResolvedValueOnce({
      ok: true,
      entry: SAMPLE_SNAPSHOT.scratchpad_tail[0],
      next_step: "continue",
    });
    const pad = await appendTaskScratchpad("task-42", {
      cwd: "/repo/app",
      agent: "owner",
      kind: "note",
      body: "Ship cleanly",
    });
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.taskScratchpad("task-42"),
      { json: { cwd: "/repo/app", agent: "owner", kind: "note", body: "Ship cleanly" } },
    );
    expect(pad.ok).toBe(true);

    mocks.engineJson.mockResolvedValueOnce({
      ok: true,
      handoff: SAMPLE_SNAPSHOT.latest_handoff,
      state: SAMPLE_SNAPSHOT.state,
    });
    const ho = await writeTaskHandoff("task-42", {
      cwd: "/repo/app",
      from_agent: "claude",
      to_agent: "codex",
      requested_next_action: "Continue",
    });
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.taskHandoff("task-42"),
      {
        json: {
          cwd: "/repo/app",
          from_agent: "claude",
          to_agent: "codex",
          requested_next_action: "Continue",
        },
      },
    );
    expect(ho.ok).toBe(true);

    mocks.engineJson.mockResolvedValueOnce({
      ok: true,
      review: SAMPLE_SNAPSHOT.latest_review,
      state: SAMPLE_SNAPSHOT.state,
    });
    const rev = await submitTaskReview("task-42", {
      cwd: "/repo/app",
      reviewer_agent: "antigravity",
      verdict: "approve",
      score: 95,
    });
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.taskReview("task-42"),
      {
        json: {
          cwd: "/repo/app",
          reviewer_agent: "antigravity",
          verdict: "approve",
          score: 95,
        },
      },
    );
    expect(rev.ok).toBe(true);

    mocks.engineJson.mockResolvedValueOnce({
      ok: true,
      passed: true,
      violations: [],
      state: SAMPLE_SNAPSHOT.state,
    });
    const gate = await runTaskGate("task-42", {
      cwd: "/repo/app",
      checks_passed: true,
      observed_test_count: 24,
    });
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.taskGate("task-42"),
      { json: { cwd: "/repo/app", checks_passed: true, observed_test_count: 24 } },
    );
    expect(gate.passed).toBe(true);

    mocks.engineJson.mockResolvedValueOnce({
      ok: true,
      result: SAMPLE_SNAPSHOT.test_results[0],
      pending_real_tests: ["rt-2"],
      next_step: "Run remaining real test rt-2",
    });
    const recorded = await recordTaskTestResult("task-42", {
      cwd: "/repo/app",
      test_id: "rt-1",
      command: "npx vitest run --configLoader native src/app/hooks/useCliFallback.test.ts",
      exit_code: 0,
      passed: true,
      observed_output: "20 passed (20)",
      tested_by_agent: "codex",
      tested_by_account: "work",
    });
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.taskTests("task-42"),
      {
        json: {
          cwd: "/repo/app",
          test_id: "rt-1",
          command: "npx vitest run --configLoader native src/app/hooks/useCliFallback.test.ts",
          exit_code: 0,
          passed: true,
          observed_output: "20 passed (20)",
          tested_by_agent: "codex",
          tested_by_account: "work",
        },
      },
    );
    expect(recorded.ok).toBe(true);
    expect(recorded.pending_real_tests).toEqual(["rt-2"]);

    mocks.engineJson.mockResolvedValueOnce({
      ok: true,
      trace: SAMPLE_SNAPSHOT.recent_trace[0],
    });
    const tr = await logTaskTrace("task-42", {
      cwd: "/repo/app",
      event: "account_fallback",
      agent: "claude",
      account: "work",
    });
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.taskTrace("task-42"),
      {
        json: {
          cwd: "/repo/app",
          event: "account_fallback",
          agent: "claude",
          account: "work",
        },
      },
    );
    expect(tr.ok).toBe(true);

    mocks.engineJson.mockResolvedValueOnce({
      ok: true,
      state: { ...SAMPLE_SNAPSHOT.state, stage: "done", status: "done" },
    });
    const updated = await updateTaskState("task-42", {
      cwd: "/repo/app",
      action: "approve",
    });
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.taskState("task-42"),
      { json: { cwd: "/repo/app", action: "approve" } },
    );
    expect(updated.state?.status).toBe("done");

    mocks.engineJson.mockResolvedValueOnce({
      path: ".incord/repo-map.md",
      content: "# map",
      lines: 42,
      next_step: "ok",
    });
    const map = await refreshTaskRepoMap("/repo/app");
    expect(mocks.engineJson).toHaveBeenLastCalledWith(
      ENGINE_API.memory.taskRepoMap,
      { json: { cwd: "/repo/app" } },
    );
    expect(map.ok).toBe(true);
    expect(map.lines).toBe(42);
  });

  it("handles 404, offline engine, and empty responses gracefully without throwing", async () => {
    mocks.engineJson.mockRejectedValue(new Error("memory engine answered 404"));
    const listed = await listTasks("/repo/app");
    expect(listed.tasks).toEqual([]);
    expect(listed.error).toContain("404");
    expect(listed.next_step).toContain("create a new task blackboard");

    // Engine error carrying explicit guide / next_step is preserved verbatim.
    const refused = Object.assign(
      new Error(
        "memory engine answered 409: pending real tests — Next step: Run rt-2 first",
      ),
      { status: 409, guide: "Run rt-2 first" },
    );
    mocks.engineJson.mockRejectedValueOnce(refused);
    await expect(
      updateTaskState("task-42", { cwd: "/repo/app", action: "approve" }),
    ).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("pending real tests"),
      next_step: "Run rt-2 first",
    });

    await expect(getTask("/repo/app", "task-missing")).resolves.toBeNull();
    await expect(
      appendTaskScratchpad("task-missing", {
        cwd: "/repo/app",
        agent: "owner",
        kind: "note",
        body: "hi",
      }),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      writeTaskHandoff("task-missing", {
        cwd: "/repo/app",
        from_agent: "claude",
        to_agent: "codex",
        requested_next_action: "go",
      }),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      logTaskTrace("task-missing", { cwd: "/repo/app", event: "test" }),
    ).resolves.toMatchObject({ ok: false });

    // Empty / malformed body returns null cleanly.
    mocks.engineJson.mockResolvedValueOnce({});
    await expect(getTask("/repo/app", "task-empty")).resolves.toBeNull();
  });
});

describe("active task per project persistence", () => {
  it("persists active task per project, notifies listeners, and supports clearing", () => {
    const listener = vi.fn();
    const unsub = subscribeActiveTask(listener);
    try {
      expect(activeTaskIdForProject("/repo/one")).toBeNull();
      setActiveTaskIdForProject("/repo/one", "task-42");
      expect(activeTaskIdForProject("/repo/one")).toBe("task-42");
      expect(activeTaskIdForProject("/repo/two")).toBeNull();
      expect(listener).toHaveBeenCalledTimes(1);

      setActiveTaskIdForProject("/repo/one", null);
      expect(activeTaskIdForProject("/repo/one")).toBeNull();
      expect(listener).toHaveBeenCalledTimes(2);

      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "watchman.activeTaskByProject.v1",
        }),
      );
      expect(listener).toHaveBeenCalledTimes(3);
    } finally {
      unsub();
    }
  });
});

describe("structured <task_blackboard> handoff integration", () => {
  it("formats stage, latest handoff, review blockers, and last 5 scratchpad entries", () => {
    const block = formatTaskBlackboardBlock(SAMPLE_SNAPSHOT);
    expect(block).toContain('<task_blackboard task_id="task-42">');
    expect(block).toContain("path: .incord/tasks/task-42/");
    expect(block).toContain("stage: review | status: active | iteration: 2/8");
    expect(block).toContain("latest_handoff: claude (default) -> codex (work)");
    expect(block).toContain("requested_next_action: Finish drawer tests");
    expect(block).toContain("vitest 10/10 passed");
    expect(block).toContain("src/features/tasks/model/taskBoard.ts");
    expect(block).toContain("Handle 404 when engine is older");
    expect(block).toContain(
      "REAL FUNCTIONAL TESTS (lead-authored — do NOT substitute cargo check/clippy):",
    );
    expect(block).toContain("[PASS] rt-1 (useCliFallback): Account fallback A -> B");
    expect(block).toContain("observed: 20 passed (20)");
    expect(block).toContain("[PENDING] rt-2 (rateLimitsFetch): Live quota probe");
    expect(block).toContain("[fact] claude (default): API contract frozen");
    expect(block).toContain("</task_blackboard>");
  });

  it("injects <task_blackboard> into freshThreadHandoff when the project has an active task", async () => {
    setActiveTaskIdForProject("/repo/app", "task-42");
    mocks.engineJson.mockResolvedValueOnce(SAMPLE_SNAPSHOT);

    const handed = await freshThreadHandoff({
      cwd: "/repo/app",
      from: "Claude Code",
      read: async () => ({
        text: "HANDOFF: base session packet",
        sessionId: "s-1",
        project: "app",
        record: true,
        handoff: true,
      }),
    });

    expect(handed.text).toContain("HANDOFF: base session packet");
    expect(handed.text).toContain('<task_blackboard task_id="task-42">');
    expect(handed.text).toContain("Finish drawer tests");
  });

  it("includes project identity, lead identity, orchestrator run, and timestamps in handoff block", () => {
    const block = formatTaskBlackboardBlock({
      ...SAMPLE_SNAPSHOT,
      state: {
        ...SAMPLE_SNAPSHOT.state,
        project_id: "watchman-4chw2e",
        project_root: "/repo/watchman",
        lead_agent: "claude",
        lead_account: "pro-a",
        lead_session_id: "sess-lead-1",
        orchestrator_run_id: "orch-run-77",
        created_at: "2026-11-30T18:00:00Z",
        updated_at: "2026-11-30T18:05:00Z",
      },
      latest_handoff: {
        ...SAMPLE_SNAPSHOT.latest_handoff!,
        ts: "2026-11-30T18:04:00Z",
        worktree_path: "/repo/watchman-wt",
      },
      scratchpad_tail: [
        {
          ...SAMPLE_SNAPSHOT.scratchpad_tail[0]!,
          ts: "2026-11-30T18:03:00Z",
        },
      ],
    });
    expect(block).toContain("project: watchman-4chw2e (/repo/watchman)");
    expect(block).toContain(
      "lead: claude (pro-a) [session=sess-lead-1] | orchestrator_run: orch-run-77",
    );
    expect(block).toContain(
      "timestamps: created=2026-11-30T18:00:00Z | updated=2026-11-30T18:05:00Z",
    );
    expect(block).toContain("@ 2026-11-30T18:04:00Z [cwd=/repo/watchman-wt]");
    expect(block).toContain("[2026-11-30T18:03:00Z] [fact] claude (default)");
  });
});
