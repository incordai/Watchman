// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as { path: string; json: unknown }[]);
const answers = vi.hoisted(() => ({ next: [] as unknown[] }));
vi.mock("../../memory/model/memoryEngine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../memory/model/memoryEngine")>()),
  engineJson: async (path: string, init?: { json?: unknown }) => {
    calls.push({ path, json: init?.json });
    const answer = answers.next.shift();
    if (answer instanceof Error) throw answer;
    return answer ?? {};
  },
}));

const { fetchRoadmapContinuation, saveRoadmapContinuationOnEngine } = await import("./roadmapContinuation");
const { loadRoadmapContinuation, saveRoadmapContinuation } = await import("./agentSettings");

/*
 * The roadmap's continuation on Settings › Agents (the owner, 2026-11-15): the engine's switch, on by
 * default, read from and saved to the engine, which obeys it at every end of a turn. The desktop's own flag
 * follows what the engine holds. Each case names what breaks it.
 */

beforeEach(() => {
  calls.length = 0;
  answers.next = [];
  localStorage.clear();
});

describe("the roadmap's continuation", () => {
  // Fails if the page reads another route, misreads the switch, or the desktop's flag does not follow it.
  it("is read from the engine, and the desktop follows it", async () => {
    answers.next = [{ on: false, off_projects: [] }];
    expect(await fetchRoadmapContinuation()).toBe(false);
    expect(calls).toEqual([{ path: "/v1/memory/settings/roadmap", json: undefined }]);
    expect(loadRoadmapContinuation()).toBe(false);
  });

  // Fails if an engine that says nothing reads as off: on is the default.
  it("is on when the engine does not say", async () => {
    answers.next = [{}];
    expect(await fetchRoadmapContinuation()).toBe(true);
  });

  // Fails if a save does not go to the engine as `{on}` for every project, or a refusal changes the desktop's flag.
  it("is saved on the engine for every project, and a refusal leaves the desktop as it was", async () => {
    answers.next = [{ on: false, off_projects: [] }];
    expect(await saveRoadmapContinuationOnEngine(false)).toBe(false);
    expect(calls).toEqual([{ path: "/v1/memory/settings/roadmap", json: { on: false } }]);
    expect(loadRoadmapContinuation()).toBe(false);
    saveRoadmapContinuation(true);
    answers.next = [new Error("the memory engine did not answer")];
    await expect(saveRoadmapContinuationOnEngine(false)).rejects.toThrow("did not answer");
    expect(loadRoadmapContinuation()).toBe(true);
  });
});
