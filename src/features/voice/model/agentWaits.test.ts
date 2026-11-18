// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import { agentPhase, noteAgentEvent, resetAgentActivityForTests } from "./agentActivity";
import { allWorkingLines } from "./companion";

/*
 * THE VOICE KNOWS WHAT THE AGENT WAITS ON (the owner, 2026-11-11: "the voice agent must know
 * everything happening"): a run the engine queued is a wait, not a failed tool; a job left in the
 * background, and Watchman's compaction, are waits too, and each has lines to say.
 */

afterEach(() => resetAgentActivityForTests());

const queued =
  "QUEUED, not refused: the machine is busy with `cargo clippy`, so this build waits its turn (place 1, ticket queued-1)";

describe("what the voice knows the agent waits on", () => {
  it("a run the engine queued", () => {
    noteAgentEvent({ type: "tool.started", callId: "c1", title: "cargo test", kind: "shell" });
    expect(agentPhase()).toBe("testing");
    noteAgentEvent({ type: "tool.updated", callId: "c1", status: "failed", detail: queued });
    expect(agentPhase()).toBe("queued");
    noteAgentEvent({ type: "message.delta", text: "It is queued." });
    expect(agentPhase()).toBeNull();
  });

  it("a job left running in the background, until it is done", () => {
    noteAgentEvent({ type: "tool.started", callId: "c2", title: "npm test", kind: "shell", background: true });
    expect(agentPhase()).toBe("background");
    noteAgentEvent({ type: "background.updated", tasks: [] });
    expect(agentPhase()).toBe("testing");
  });

  it("Watchman's compaction, until it is done", () => {
    noteAgentEvent({ type: "status", text: "Compacting context in the background…" });
    expect(agentPhase()).toBe("compacting");
    noteAgentEvent({ type: "status", text: "Compacted context" });
    expect(agentPhase()).toBeNull();
  });

  it("has lines for each, none claiming a result", () => {
    const lines = allWorkingLines("Ravi");
    expect(lines.some((l) => l.includes("waiting in the queue"))).toBe(true);
    expect(lines.some((l) => l.includes("background job"))).toBe(true);
    expect(lines.some((l) => l.includes("compacting this conversation"))).toBe(true);
  });
});
