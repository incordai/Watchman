// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { sessionCostUsd, type Session, type TurnMetrics } from "../../../features/sessions/model/session";
import { formatUsd } from "../../../features/sessions/ui/AgentTranscript";
import { turnCost } from "./apply";

/** Just what turnCost reads: the transcript's blocks. */
const session = (turns: (TurnMetrics | undefined)[]) =>
  ({
    blocks: turns.flatMap((turnMetrics, i) => [
      { id: `u${i}`, role: "user", text: "q", turnMetrics },
      { id: `a${i}`, role: "assistant", text: "a" },
    ]),
  }) as unknown as Session;
const userIndex = (turn: number) => turn * 2;

describe("turnCost", () => {
  it("is the first total on a session's first turn", () => {
    expect(turnCost(session([undefined]), 0, { costTotalUsd: 0.0182, costSessionId: "s1" })).toEqual({
      costUsd: 0.0182,
      costTotalUsd: 0.0182,
      costSessionId: "s1",
    });
  });

  it("is the increase over the previous turn of the same provider session", () => {
    const s = session([{ costTotalUsd: 0.0182, costSessionId: "s1", costUsd: 0.0182 }, undefined]);
    const next = turnCost(s, userIndex(1), { costTotalUsd: 0.0213, costSessionId: "s1" });
    expect(next.costUsd).toBeCloseTo(0.0031, 6);
  });

  it("does not count the earlier history again after a resume carries the total over", () => {
    // Claude 2.1.285: a resumed session reported 0.0213719 after 0.0182655.
    const s = session([{ costTotalUsd: 0.0182655, costSessionId: "s1" }, undefined, undefined]);
    const resumed = turnCost(s, userIndex(2), { costTotalUsd: 0.0213719, costSessionId: "s1" });
    expect(resumed.costUsd).toBeCloseTo(0.0031064, 7);
  });

  it("starts over for a new provider session or a total that went down", () => {
    const s = session([{ costTotalUsd: 0.5, costSessionId: "old" }, undefined]);
    expect(turnCost(s, userIndex(1), { costTotalUsd: 0.02, costSessionId: "new" }).costUsd).toBe(0.02);
    expect(turnCost(s, userIndex(1), { costTotalUsd: 0.1, costSessionId: "old" }).costUsd).toBe(0.1);
  });

  it("counts a turn once when it reports several results", () => {
    const s = session([{ costTotalUsd: 0.01, costSessionId: "s1" }, { costTotalUsd: 0.015, costSessionId: "s1" }]);
    // The second result of the same turn: measured from the previous turn, not the first result.
    expect(turnCost(s, userIndex(1), { costTotalUsd: 0.02, costSessionId: "s1" }).costUsd).toBeCloseTo(0.01, 6);
  });

  it("passes a provider's own per-turn cost through, and nothing without one", () => {
    expect(turnCost(session([undefined]), 0, { costUsd: 0.07 })).toEqual({ costUsd: 0.07 });
    expect(turnCost(session([undefined]), 0, {})).toEqual({});
  });
});

describe("sessionCostUsd", () => {
  it("sums what the turns cost, and is unknown when no turn reported one", () => {
    expect(sessionCostUsd([{ turnMetrics: { costUsd: 0.01 } }, {}, { turnMetrics: { costUsd: 0.02 } }])).toBeCloseTo(0.03, 9);
    expect(sessionCostUsd([{ turnMetrics: { inputTokens: 5 } }, {}])).toBeUndefined();
  });
});

describe("formatUsd", () => {
  it("shows a small turn to the cent's fraction and a larger one to the cent", () => {
    expect(formatUsd(0.0031)).toBe("$0.0031");
    expect(formatUsd(1.2449)).toBe("$1.24");
    expect(formatUsd(0)).toBe("$0.00");
  });
});
