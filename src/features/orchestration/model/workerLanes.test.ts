// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Session } from "../../sessions/model/session";
import type { OrchestrationRun } from "./orchestration";
import { laneLabel, summarizeOrchestration } from "./orchestrationSummary";
import { isTestCommand, laneOf, lastStep, LANE_LABEL } from "./workerLanes";

/*
 * Worker status lanes (the owner, 2026-11-15): while a lead runs sub-agents, one live lane per to-do
 * says who has it, its state (working, waiting on a test, blocked, done) and its last step, from what
 * the orchestrator and the worker's own session already hold. Each case names what breaks it.
 */

type Block = Session["blocks"][number];
const tool = (title: string, status = "in_progress", extra: Partial<NonNullable<Block["tool"]>> = {}): Block =>
  ({ id: `t-${title}`, role: "tool", text: "", tool: { title, status, ...extra } }) as Block;
const said = (text: string): Block => ({ id: `a-${text}`, role: "assistant", text }) as Block;
const asked = (text: string): Block => ({ id: `u-${text}`, role: "user", text }) as Block;
const worker = (blocks: Block[]) => ({ blocks }) as Pick<Session, "blocks">;

/** A long random-looking value, as a secret in a command would be (not any real kind of token). */
const OPAQUE = "9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddcc";

describe("a lane's state", () => {
  // Fails if a finished, stopped or stuck task is shown as working, or a running one as anything else.
  it("follows the task's status, and an answer it waits on blocks it", () => {
    expect(laneOf({ status: "completed" }, undefined).state).toBe("done");
    expect(laneOf({ status: "cancelled" }, undefined).state).toBe("stopped");
    expect(laneOf({ status: "queued" }, undefined).state).toBe("queued");
    for (const status of ["failed", "blocked", "interrupted"] as const) {
      expect(laneOf({ status }, undefined).state, status).toBe("blocked");
    }
    expect(laneOf({ status: "running", needsInput: true }, worker([tool("Edit src/a.ts")]))).toEqual({
      state: "blocked",
      lastStep: "Waiting for your answer",
    });
    expect(laneOf({ status: "running" }, worker([tool("Edit src/a.ts")])).state).toBe("working");
    expect(laneOf({ status: "cancelling" }, undefined).state).toBe("working");
  });

  // Fails if a running test is not seen as one, or a finished one keeps the lane waiting.
  it("is waiting on a test while a test command runs in the worker's turn, a background one too", () => {
    const running = worker([asked("go"), tool("Bash: npm test -- --run")]);
    expect(laneOf({ status: "running" }, running).state).toBe("testing");
    const background = worker([asked("go"), tool("cargo test -j 2 --lib", "in_progress", { background: true }), said("waiting on the suite")]);
    expect(laneOf({ status: "running" }, background).state).toBe("testing");
    const finished = worker([asked("go"), tool("npx vitest run", "completed"), said("all green")]);
    expect(laneOf({ status: "running" }, finished).state).toBe("working");
    // A test from an earlier turn is not this turn's.
    const earlier = worker([tool("pytest -q"), asked("next"), tool("Edit a.py")]);
    expect(laneOf({ status: "running" }, earlier).state).toBe("working");
  });

  it("knows a test command from any common runner, and not other commands", () => {
    for (const command of [
      "npm test",
      "npm run test:unit",
      "pnpm test",
      "yarn test --watch=false",
      "bun test",
      "npx vitest run src",
      "jest --ci",
      "cargo test -p engine",
      "cargo nextest run",
      "pytest -q tests/",
      "python -m pytest",
      "go test ./...",
      "mvn test",
      "./gradlew test",
      "npx playwright test",
      "dotnet test",
    ]) {
      expect(isTestCommand(command), command).toBe(true);
    }
    for (const command of ["npm run build", "cargo build", "Edit tests/a.test.ts", "Read src/test-utils.ts", "git commit -m 'add test'", "npx tsc"]) {
      expect(isTestCommand(command), command).toBe(false);
    }
  });
});

describe("a lane's last step", () => {
  it("is the worker's last tool call, else its last words, on one short line", () => {
    expect(lastStep([asked("go"), tool("Edit src/app.ts"), said("")])).toBe("Edit src/app.ts");
    expect(lastStep([asked("go"), said("Reading the router\nthen the tests")])).toBe("Reading the router");
    expect(lastStep([asked("go")])).toBeUndefined();
    expect(lastStep([])).toBeUndefined();
    const long = lastStep([tool(`Bash: ${"x ".repeat(200)}`)]);
    expect(long!.length).toBeLessThanOrEqual(90);
    expect(long!.endsWith("…")).toBe(true);
  });

  // Fails if a long token-like string in a command reaches the lane.
  it("never shows a long token-like string", () => {
    const step = lastStep([tool(`curl -H 'X-Key: ${OPAQUE}' api.test`)]);
    expect(step).not.toContain(OPAQUE);
    expect(step).toContain("…");
  });
});

describe("the lanes of a run", () => {
  const run = {
    leadId: "lead",
    status: "running",
    tasks: [
      { sessionId: "w1", title: "API routes", harness: "codex", model: "codex:m", status: "running" },
      { sessionId: "w2", title: "Client", harness: "claude", model: "claude:m", status: "running" },
      { sessionId: "w3", title: "Schema", harness: "claude", model: "claude:m", status: "completed" },
    ],
  } as unknown as OrchestrationRun;
  const sessions = [
    { id: "w1", blocks: [asked("go"), tool("cargo test --lib")] },
    { id: "w2", blocks: [asked("go"), tool("Edit src/client.ts")] },
    { id: "w3", blocks: [asked("go"), said("Schema written.")] },
  ] as unknown as Session[];

  // Fails if the summary stops carrying each to-do's lane, or the label hides a running test.
  it("are in the run's summary, one per to-do, with who has it", () => {
    const summary = summarizeOrchestration(run, sessions);
    expect(summary.tasks.map((task) => [task.sessionId, task.harness, task.lane])).toEqual([
      ["w1", "codex", { state: "testing", lastStep: "cargo test --lib" }],
      ["w2", "claude", { state: "working", lastStep: "Edit src/client.ts" }],
      ["w3", "claude", { state: "done", lastStep: "Schema written." }],
    ]);
    expect(summary.tasks.map((task) => laneLabel(task, summary))).toEqual(["Waiting on a test", "Working", "Done"]);
    expect(LANE_LABEL.testing).toBe("Waiting on a test");
  });

  it("are not claimed for a saved run: its labels stay as they were saved", () => {
    const saved = { ...summarizeOrchestration(run, sessions), live: false };
    expect(laneLabel(saved.tasks[0]!, saved)).toBe("Saved");
  });
});
