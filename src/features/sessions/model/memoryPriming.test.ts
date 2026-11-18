// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { MemoryPriming } from "./memoryPriming";

describe("when a session's agent is given the project's memory", () => {
  it("once when it starts, and again after a switch to another agent", () => {
    const priming = new MemoryPriming();
    expect(priming.needs("s1", "claude")).toBe(true);
    priming.mark("s1", "claude");
    expect(priming.needs("s1", "claude")).toBe(false);
    expect(priming.needs("s1", "codex")).toBe(true);
    // Another session is its own.
    expect(priming.needs("s2", "claude")).toBe(true);
  });

  it("again after the agent's context is compacted, and not after an ordinary measurement", () => {
    const priming = new MemoryPriming();
    priming.mark("s1", "codex");
    priming.observe("s1", { type: "context", used: 120_000, window: 200_000 });
    priming.observe("s1", { type: "status", text: "Compacting context…" });
    expect(priming.needs("s1", "codex")).toBe(false);
    // Another session's compaction is not this one's.
    priming.observe("s2", { type: "context", compacted: true, window: 200_000 });
    expect(priming.needs("s1", "codex")).toBe(false);
    priming.observe("s1", { type: "context", compacted: true, window: 200_000 });
    expect(priming.needs("s1", "codex")).toBe(true);
  });

  it("again on the next turn when the agent never got it", () => {
    const priming = new MemoryPriming();
    priming.mark("s1", "claude");
    priming.forget("s1");
    expect(priming.needs("s1", "claude")).toBe(true);
  });
});
