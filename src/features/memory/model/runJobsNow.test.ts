// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const engine = vi.hoisted(() => ({ answer: null as Error | null }));

vi.mock("./memoryEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./memoryEngine")>();
  return {
    ...actual,
    engineJson: async () => {
      if (engine.answer) throw engine.answer;
      return { ok: true };
    },
  };
});

const { runJobsNow } = await import("./backgroundAgents");

beforeEach(() => {
  engine.answer = null;
});

describe("running the title job now", () => {
  it("starts a run the engine accepted", async () => {
    expect(await runJobsNow()).toEqual({ started: true });
  });

  it("hands back the engine's reason for not running, as the engine's own refusals", async () => {
    engine.answer = new Error(
      "memory engine answered 429: this hour's 30 model calls are used — it can run again in 42 min, or raise Model calls per hour",
    );
    expect(await runJobsNow()).toEqual({
      started: false,
      reason: "This hour's 30 model calls are used — it can run again in 42 min, or raise Model calls per hour",
    });
    engine.answer = new Error("memory engine answered 409: a run is already going");
    expect(await runJobsNow()).toEqual({ started: false, reason: "A run is already going" });
  });

  it("throws what is not a refusal: an engine that is away or broke", async () => {
    engine.answer = new Error("memory engine answered 500: settings join: panicked");
    await expect(runJobsNow()).rejects.toThrow("500");
    engine.answer = new TypeError("Failed to fetch");
    await expect(runJobsNow()).rejects.toThrow("Failed to fetch");
  });
});
