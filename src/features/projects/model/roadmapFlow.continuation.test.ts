// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
const answers = vi.hoisted(() => ({ next: [] as unknown[] }));
vi.mock("../../memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: async (path: string) => {
    calls.push(path);
    return answers.next.shift() ?? {};
  },
}));

const { continueRoadmap, roadmapContinuedAt } = await import("./roadmapFlow");
const { saveRoadmapContinuation } = await import("../../settings/model/agentSettings");

/*
 * Roadmap continuation (Settings › Agents, the owner 2026-11-15): turned off, Watchman sends no agent on
 * through the roadmap; on, each continue it sends is noted so the heartbeat never sends a second one right
 * behind it. Each case names what breaks it.
 */

const REASON = "Roadmap not done: continue with milestone m4 (Pages): write the pages.";

beforeEach(() => {
  calls.length = 0;
  answers.next = [];
});
afterEach(() => localStorage.clear());

describe("roadmap continuation", () => {
  // Fails if the switch is ignored: the engine is asked and the agent sent on with it off.
  it("sends nothing and asks nothing while off", async () => {
    saveRoadmapContinuation(false);
    const raised: string[] = [];
    answers.next = [{ action: "continue", reason: REASON, milestone: "m4" }];
    expect(await continueRoadmap({ id: "off-1", harness: "cursor" }, "/work/shop", "done", (_id, prompt) => raised.push(prompt))).toBeNull();
    expect([calls, raised]).toEqual([[], []]);
  });

  // Fails if a continue sent is not noted for the heartbeat, or an "allow" is noted as one.
  it("notes each continue it sends, and nothing else", async () => {
    answers.next = [{ action: "continue", reason: REASON, milestone: "m4" }, { action: "allow", reason: "done", milestone: null }];
    await continueRoadmap({ id: "on-1", harness: "cursor" }, "/work/shop", "done", () => undefined);
    await continueRoadmap({ id: "on-2", harness: "cursor" }, "/work/shop", "done", () => undefined);
    expect(roadmapContinuedAt("on-1")).toBeTypeOf("number");
    expect(roadmapContinuedAt("on-2")).toBeUndefined();
  });
});
