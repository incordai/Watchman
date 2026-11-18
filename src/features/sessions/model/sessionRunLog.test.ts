// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { Block } from "./session";
import { blocksOfLastTurn, runEventsOf } from "./sessionRunLog";

const block = (id: string, role: Block["role"], text: string, more: Partial<Block> = {}): Block => ({ id, role, text, ...more });

/** A messy turn, the way any agent's events leave it in a session. */
const turn: Block[] = [
  block("old", "user", "an earlier request"),
  block("old-a", "assistant", "an earlier answer"),
  block("u", "user", "fix the login bug", { startedAt: 5_000 }),
  block("r", "reasoning", "Maybe the token."),
  block("a1", "assistant", "Let me look."),
  block("t1", "tool", "", { tool: { callId: "1", kind: "read", title: "Read a.rs", status: "completed", preview: { kind: "read", path: "src/a.rs" } } }),
  block("t2", "tool", "", { tool: { callId: "2", kind: "edit", title: "Edit a.rs", status: "completed", preview: { kind: "write", path: "src/a.rs" } } }),
  block("t3", "tool", "", { tool: { callId: "3", kind: "execute", title: "cargo test", status: "failed", preview: { kind: "shell", title: "cargo test login", output: "test result: FAILED" } } }),
  block("t4", "tool", "", { tool: { callId: "4", kind: "search", title: "Search", status: "completed", preview: { kind: "search", query: "token" } } }),
  block("t5", "tool", "", { tool: { callId: "5", kind: "Agent", title: "Agent", status: "completed" } }),
  block("p", "approval", "Run cargo test?", { approval: { requestId: 1, decided: "allow" } }),
  block("p2", "approval", "Still open?", { approval: { requestId: 2 } }),
  block("s", "system", "Rate limited, retrying"),
  block("a2", "assistant", "The login bug is fixed."),
  block("a3", "assistant", "cut off mid", { streaming: true }),
];

describe("runEventsOf", () => {
  it("keeps what was said and run in order, from the last turn only", () => {
    expect(runEventsOf(turn, 10_000)).toEqual([
      { k: "request", id: "u", at: 5, text: "fix the login bug" },
      { k: "said", id: "a1", at: 10, text: "Let me look." },
      { k: "read", file: "src/a.rs" },
      { k: "command", at: 10, command: "cargo test login", failed: true, output: "test result: FAILED" },
      { k: "agent", at: 10, task: "Agent", conv: "" },
      { k: "decision", id: "p", at: 10, question: "Run cargo test?", answer: "The owner chose: allow" },
      { k: "said", id: "a2", at: 10, text: "The login bug is fixed." },
    ]);
  });

  it("sends no edit, whichever agent made it: the engine reads what changed from the disk", () => {
    expect(JSON.stringify(runEventsOf(turn, 10_000))).not.toContain("Edit a.rs");
  });

  it("sends only the tail of a long output, where a runner says how it ended", () => {
    const long = `${"x".repeat(9_000)}test result: FAILED`;
    const events = runEventsOf([block("u", "user", "go"), block("t", "tool", "", { tool: { kind: "execute", status: "completed", preview: { kind: "shell", title: "cargo test", output: long } } })], 0);
    const command = events.find((event) => event.k === "command");
    expect(command?.k === "command" && command.output.length).toBe(4_000);
    expect(command?.k === "command" && command.output.endsWith("FAILED")).toBe(true);
  });
});

describe("blocksOfLastTurn", () => {
  it("skips a draft, which was never sent", () => {
    const blocks = [block("u", "user", "sent"), block("a", "assistant", "ok"), block("d", "user", "not sent", { draft: true })];
    expect(blocksOfLastTurn(blocks).map((b) => b.id)).toEqual(["u", "a", "d"]);
  });

  it("gives everything when no request is there", () => {
    expect(blocksOfLastTurn([block("a", "assistant", "hello")]).length).toBe(1);
  });
});
