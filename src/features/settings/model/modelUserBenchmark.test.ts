// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  buildAutoModelLeaderboard,
  buildBenchmarkSuiteMatrix,
  buildUserLeaderboard,
  classifyBenchmarkSuites,
  classifyTaskCategory,
  computeBenchmarkCostUsd,
  evaluateBenchmarkAnswer,
  summarizeAutoBenchmarks,
  type AutoTaskBenchmarkRecord,
  type BenchmarkRunOutcome,
} from "./modelUserBenchmark";

describe("modelUserBenchmark", () => {
  it("computes accurate split-cache cost without zeroing uncached tokens (W14)", () => {
    // 100k uncached input ($0.50/M = $0.05), 1M cached input ($0.05/M = $0.05), 20k output ($3/M = $0.06)
    const cost = computeBenchmarkCostUsd(100_000, 1_000_000, 20_000, 0.5, 3.0);
    expect(cost).toBeCloseTo(0.16, 6);
  });

  it("evaluates answers strictly against optional expected substring and errors", () => {
    expect(evaluateBenchmarkAnswer('{"ok":true}', null, '"ok":true')).toBe("pass");
    expect(evaluateBenchmarkAnswer("something else", null, '"ok":true')).toBe("fail");
    expect(evaluateBenchmarkAnswer("valid answer", null, "")).toBe("ungraded");
    expect(evaluateBenchmarkAnswer("valid answer", "timeout", "")).toBe("fail");
  });

  it("ranks models by verified pass rate first and lowest latency second", () => {
    const runs: BenchmarkRunOutcome[] = [
      {
        id: "1",
        createdAtMs: 1,
        taskTitle: "t1",
        prompt: "p",
        expectedContains: "x",
        agent: "agy",
        model: "gemini-4-carbon-high",
        latencyMs: 4200,
        inputTokens: 1000,
        cachedInputTokens: 2000,
        outputTokens: 300,
        estimatedCostUsd: 0.006,
        answer: "x",
        error: null,
        verdict: "pass",
      },
      {
        id: "2",
        createdAtMs: 2,
        taskTitle: "t1",
        prompt: "p",
        expectedContains: "x",
        agent: "agy",
        model: "gemini-4-neon-high",
        latencyMs: 1400,
        inputTokens: 1000,
        cachedInputTokens: 4000,
        outputTokens: 250,
        estimatedCostUsd: 0.0014,
        answer: "x",
        error: null,
        verdict: "pass",
      },
    ];
    const board = buildUserLeaderboard(runs);
    expect(board[0]?.model).toBe("gemini-4-neon-high");
    expect(board[0]?.passRate).toBe(1);
    expect(board[0]?.cacheHitRatio).toBeCloseTo(0.8, 5);
  });

  it("classifies real tasks and aggregates auto-captured success, failure, and self-correction rates by category", () => {
    expect(classifyTaskCategory("Fix failing bun sourcemap leak test", "orchestrator")).toBe("debugging");
    expect(classifyTaskCategory("Deploy nginx docker stack over ssh", "orchestrator")).toBe("terminal_ops");
    expect(classifyTaskCategory("Review diff for race conditions", "orchestrator")).toBe("review");
    expect(classifyTaskCategory("Bitcoin market outlook", "research")).toBe("research");

    const records: AutoTaskBenchmarkRecord[] = [
      {
        id: "a1",
        tsMs: 1,
        source: "orchestrator",
        category: "debugging",
        agent: "agy",
        model: "gemini-4-neon-high",
        taskLabel: "Fix bun sourcemap leak",
        outcome: "pass",
        remediations: 0,
        latencyMs: 3200,
        inputTokens: 1000,
        cachedInputTokens: 9000,
        outputTokens: 400,
        costUsd: 0.01,
        evidence: "verified integration pass",
      },
      {
        id: "a2",
        tsMs: 2,
        source: "orchestrator",
        category: "debugging",
        agent: "agy",
        model: "gemini-4-neon-high",
        taskLabel: "Fix HTML filter XSS",
        outcome: "corrected",
        remediations: 1,
        latencyMs: 4800,
        inputTokens: 1500,
        cachedInputTokens: 8500,
        outputTokens: 500,
        costUsd: 0.01,
        evidence: "integrated after remediation",
      },
      {
        id: "a3",
        tsMs: 3,
        source: "orchestrator",
        category: "debugging",
        agent: "claude",
        model: "claude-sonnet-5",
        taskLabel: "Fix flaky worker timeout",
        outcome: "rolled_back",
        remediations: 1,
        latencyMs: 9000,
        inputTokens: 3000,
        cachedInputTokens: 3000,
        outputTokens: 800,
        costUsd: 0.04,
        evidence: "timeout rollback",
      },
    ];

    const summary = summarizeAutoBenchmarks(records, null);
    expect(summary.observedTasks).toBe(3);
    expect(summary.successRate).toBeCloseTo(2 / 3, 5);
    expect(summary.failureRate).toBeCloseTo(1 / 3, 5);
    expect(summary.correctionRate).toBeCloseTo(1 / 3, 5);

    const board = buildAutoModelLeaderboard(records, null, "debugging");
    expect(board[0]?.key).toBe("agy/gemini-4-neon-high");
    expect(board[0]?.successRate).toBe(1);
    expect(board[0]?.firstPassRate).toBe(0.5);
    expect(board[0]?.correctionRate).toBe(0.5);
    expect(board[0]?.tasksPerUsd).toBe(100);
    expect(board[1]?.key).toBe("claude/claude-sonnet-5");
    expect(board[1]?.failureRate).toBe(1);

    expect(classifyBenchmarkSuites("Deploy docker build and fix failing rust test", "orchestrator", "debugging")).toEqual(
      expect.arrayContaining(["terminal-bench", "swe-bench"]),
    );
    expect(classifyBenchmarkSuites("Draw Bitcoin price chart on whiteboard", "chat", "research")).toEqual(
      expect.arrayContaining(["browsecomp", "osworld"]),
    );
    const matrix = buildBenchmarkSuiteMatrix(records);
    const swe = matrix.find((s) => s.id === "swe-bench");
    expect(swe?.tasks).toBe(3);
    expect(swe?.topModel).toBe("agy/gemini-4-neon-high");
  });
});
