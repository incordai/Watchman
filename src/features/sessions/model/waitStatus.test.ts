// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Session } from "./session";
import { sessionWaitStatus } from "./waitStatus";

/*
 * THE LIVE LINE SAYS WHAT THE AGENT WAITS ON (the owner, 2026-11-11, on the Mac: a session showed
 * "running" for minutes while its agent waited for a queued `cargo test`, and nothing said so).
 */

const turn = (tools: object[], backgroundTasks?: string[]) =>
  ({
    blocks: [
      { id: "u", role: "user", text: "fix it" },
      ...tools.map((tool, i) => ({ id: `t${i}`, role: "tool", text: "", tool })),
    ],
    backgroundTasks,
  }) as unknown as Session;

const queuedAnswer =
  "PreToolUse:Bash hook error: QUEUED, not refused: the machine is busy with `cargo clippy --workspace --all-targets`, so this build waits its turn (place 2, ticket queued-1) and RUNS BY ITSELF when it comes";

describe("what the agent is waiting on", () => {
  it("says it is in the queue, its place, and what holds the machine", () => {
    expect(sessionWaitStatus(turn([{ title: "cargo test", detail: queuedAnswer, status: "failed" }]))).toBe(
      "In the queue (place 2): another agent is using the machine with `cargo clippy --workspace --all-targets`; it runs by itself when its turn comes",
    );
  });

  it("says nothing of the queue once the agent has gone on to other work", () => {
    expect(sessionWaitStatus(turn([{ detail: queuedAnswer }, { title: "Read src/lib.rs", status: "completed" }]))).toBeUndefined();
  });

  it("says it waits for its queued job while a background queue-wait runs", () => {
    const wait = { title: "inmem queue-wait --ticket queued-1", background: true, status: "in_progress" };
    expect(sessionWaitStatus(turn([{ detail: queuedAnswer }, wait]))).toBe("Waiting for its queued job to run and finish");
  });

  it("says which background job it waits for", () => {
    expect(sessionWaitStatus(turn([], ["cargo test --workspace --locked"]))).toBe("Waiting for background job: cargo test --workspace --locked");
    expect(sessionWaitStatus(turn([], ["npm test", "cargo build"]))).toBe("Waiting for 2 background jobs: npm test and more");
  });

  it("shows the clock when it is simply working", () => {
    expect(sessionWaitStatus(turn([{ title: "Edit src/lib.rs", status: "completed" }]))).toBeUndefined();
  });
});
