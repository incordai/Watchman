// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const mocks = vi.hoisted(() => ({
  engineJson: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("../../memory/model/memoryEngine", async (actual) => ({
  ...(await actual<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: mocks.engineJson,
}));

import { ENGINE_API } from "../../../config/engineApi";
import type { TaskSnapshot } from "../model/taskBoard";
import { TaskBoardDrawer } from "./TaskBoardDrawer";

function makeSnapshot(overrides: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    state: {
      task_id: "task-1",
      title: "Ship Blackboard UI",
      goal: "Build multi-agent blackboard drawer",
      stage: "approval",
      status: "waiting_approval",
      iteration: 3,
      max_iterations: 6,
      cost_usd: 1.25,
      max_cost_usd: 5,
      repeated_failures: 2,
      active_agent: "claude",
      active_account: "work",
    },
    plan: "Step 1: client\nStep 2: drawer",
    scratchpad_tail: [
      {
        id: "pad-1",
        ts: 1_700_000_000_000,
        agent: "claude",
        account: "work",
        kind: "fact",
        body: "Routes wired in engineApi.ts",
        refs: ["src/config/engineApi.ts"],
      },
    ],
    handoffs: [
      {
        id: "ho-1",
        ts: 1_700_000_001_000,
        from_agent: "claude",
        from_account: "work",
        to_agent: "codex",
        to_account: "default",
        facts: ["Client ready"],
        evidence: ["tsc clean"],
        files_touched: ["src/features/tasks/model/taskBoard.ts"],
        uncertainties: ["Double-check trace timestamps"],
        requested_next_action: "Verify drawer interaction",
      },
    ],
    latest_handoff: null,
    reviews: [
      {
        id: "rev-1",
        ts: 1_700_000_002_000,
        reviewer_agent: "antigravity",
        reviewer_account: "marjorie",
        verdict: "approve",
        score: 94,
        blocking_issues: [],
        non_blocking_issues: ["Consider keyboard shortcut"],
        evidence_checked: ["TaskBoardDrawer.tsx"],
        recommended_next_step: "Await owner approval",
      },
    ],
    latest_review: null,
    recent_trace: [
      {
        ts: 1_700_000_003_000,
        event: "account_fallback",
        agent: "claude",
        account: "work",
        model: "claude:opus",
        latency_ms: 180,
        cost_usd: 0.04,
      },
    ],
    gates: [
      {
        id: "gate-1",
        agent: "codex",
        account: "default",
        passed: false,
        observed_test_count: 12,
        violations: ["Test count dropped from 14 to 12"],
        summary: "Anti-test-gaming check failed",
      },
    ],
    real_tests: [
      {
        id: "rt-pass",
        title: "Render account usage meters",
        target_component: "ModelFlyoutAccountBar",
        command: "npx vitest run src/features/sessions/ui/ModelPicker.test.tsx",
        expected_behavior: "Displays 5h and 7d bars for active accounts",
      },
      {
        id: "rt-pending",
        title: "Verify live login watch",
        target_component: "antigravityLoginWatch",
        command: "npx vitest run src/features/providers/model/antigravityLoginWatch.test.ts",
        expected_behavior: "Force-refreshes quota after /login",
      },
    ],
    test_results: [
      {
        test_id: "rt-pass",
        command: "npx vitest run src/features/sessions/ui/ModelPicker.test.tsx",
        exit_code: 0,
        passed: true,
        observed_output: "4 passed (4)",
        tested_by_agent: "codex",
        tested_by_account: "default",
        ran_at: 1_700_000_004_000,
      },
    ],
    repo_map_exists: true,
    next_step: "Approve task",
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  mocks.engineJson.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
});

describe("TaskBoardDrawer", () => {
  it("renders stage/budget strip, switches all 4 tabs, appends scratchpad notes, and approves waiting tasks", async () => {
    let snapshot = makeSnapshot();
    const stateMutations: unknown[] = [];

    mocks.engineJson.mockImplementation(async (path: unknown, init?: unknown) => {
      const url = String(path);
      const body = (init as { json?: Record<string, unknown> } | undefined)?.json;
      if (url === ENGINE_API.memory.tasks("/repo/app") && !body) {
        return {
          tasks: [
            {
              task_id: snapshot.state.task_id,
              title: snapshot.state.title,
              stage: snapshot.state.stage,
              status: snapshot.state.status,
            },
          ],
          count: 1,
          root: "/repo/app/.incord/tasks",
          next_step: "approve",
        };
      }
      if (url === ENGINE_API.memory.task("task-1", "/repo/app")) {
        return snapshot;
      }
      if (url === ENGINE_API.memory.taskScratchpad("task-1")) {
        const entry = {
          id: "pad-2",
          agent: String(body?.agent ?? "owner"),
          kind: String(body?.kind ?? "note"),
          body: String(body?.body ?? ""),
          refs: [],
        };
        snapshot = {
          ...snapshot,
          scratchpad_tail: [...snapshot.scratchpad_tail, entry],
        };
        return { ok: true, entry };
      }
      if (url === ENGINE_API.memory.taskState("task-1")) {
        stateMutations.push(body);
        snapshot = {
          ...snapshot,
          state: { ...snapshot.state, stage: "done", status: "done" },
        };
        return { ok: true, state: snapshot.state };
      }
      if (url === ENGINE_API.memory.taskRepoMap) {
        return { path: ".incord/repo-map.md", content: "# Map", lines: 88, next_step: "ok" };
      }
      return {};
    });

    const onClose = vi.fn();
    await act(async () => {
      root.render(<TaskBoardDrawer open cwd="/repo/app" onClose={onClose} />);
    });

    // Stage & budget strip renders stage, status, agent/account, budget, path, and repeated failures.
    const strip = container.querySelector("[data-task-stage-strip]")!;
    expect(strip.textContent).toContain("approval");
    expect(strip.textContent).toContain("waiting_approval");
    expect(strip.textContent).toContain("claude · work");
    expect(strip.textContent).toContain("iter 3/6");
    expect(strip.textContent).toContain("$1.25/$5.00");
    expect(strip.textContent).toContain(".incord/tasks/task-1/");
    expect(strip.textContent).toContain("2 repeated failures");

    // Scratchpad tab shows existing entry and lets owner append a directive.
    expect(container.textContent).toContain("Routes wired in engineApi.ts");
    const noteInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Scratchpad note"]',
    )!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(noteInput, "Keep drawer compact");
      noteInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const appendBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Append",
    )!;
    await act(async () => {
      appendBtn.click();
    });
    expect(container.textContent).toContain("Keep drawer compact");

    // Switch through Handoffs, Reviews & Gates, and Trace tabs.
    const tabBtn = (prefix: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (btn) => btn.textContent?.startsWith(prefix),
      )!;

    await act(async () => tabBtn("Handoffs").click());
    expect(container.textContent).toContain("Verify drawer interaction");
    expect(container.textContent).toContain("src/features/tasks/model/taskBoard.ts");

    await act(async () => tabBtn("Reviews & Gates").click());
    expect(container.querySelector("[data-real-functional-tests]")).not.toBeNull();
    const passRow = container.querySelector('[data-real-test-row="rt-pass"]')!;
    const pendingRow = container.querySelector('[data-real-test-row="rt-pending"]')!;
    expect(passRow.textContent).toContain("PASS");
    expect(passRow.textContent).toContain("ModelFlyoutAccountBar");
    expect(passRow.textContent).toContain("4 passed (4)");
    expect(pendingRow.textContent).toContain("PENDING");
    expect(pendingRow.textContent).toContain("Force-refreshes quota after /login");
    expect(container.textContent).toContain("Test count dropped from 14 to 12");
    expect(container.textContent).toContain("score 94");

    await act(async () => tabBtn("Trace").click());
    expect(container.textContent).toContain("account_fallback");
    expect(container.textContent).toContain("180ms");

    // Approve button dispatches action: "approve" and clears the approval bar once done.
    const approveBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Approve",
    )!;
    expect(approveBtn).toBeDefined();
    await act(async () => {
      approveBtn.click();
    });
    expect(stateMutations).toEqual([{ cwd: "/repo/app", action: "approve" }]);
    expect(container.querySelector("[data-task-stage-badge]")?.textContent).toBe("done");
  });

  it("displays the actionable Next step guide when an engine action is refused (409)", async () => {
    const snapshot = makeSnapshot();
    mocks.engineJson.mockImplementation(async (path: unknown, init?: unknown) => {
      const url = String(path);
      const body = (init as { json?: Record<string, unknown> } | undefined)?.json;
      if (url === ENGINE_API.memory.tasks("/repo/app") && !body) {
        return {
          tasks: [
            {
              task_id: snapshot.state.task_id,
              title: snapshot.state.title,
              stage: snapshot.state.stage,
              status: snapshot.state.status,
            },
          ],
          count: 1,
          root: "/repo/app/.incord/tasks",
          next_step: "approve",
        };
      }
      if (url === ENGINE_API.memory.task("task-1", "/repo/app")) {
        return snapshot;
      }
      if (url === ENGINE_API.memory.taskState("task-1")) {
        throw Object.assign(
          new Error(
            "memory engine answered 409: Real test rt-pending has not passed — Next step: Run rt-pending and record its result.",
          ),
          { status: 409, guide: "Run rt-pending and record its result." },
        );
      }
      return {};
    });

    await act(async () => {
      root.render(<TaskBoardDrawer open cwd="/repo/app" onClose={() => {}} />);
    });

    const approveBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "Approve",
    )!;
    await act(async () => {
      approveBtn.click();
    });

    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("Real test rt-pending has not passed");
    expect(
      container.querySelector("[data-task-error-guide]")?.textContent,
    ).toContain("Next step: Run rt-pending and record its result.");
  });
});
