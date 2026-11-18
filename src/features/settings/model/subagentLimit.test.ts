// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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

const { fetchSubagentLimit, parseSubagentLimit, saveSubagentLimit, SUBAGENT_LIMIT_WHY } = await import("./subagentLimit");

/*
 * The sub-agent limit on Settings › Agents: the engine's `subagents.max_running` (default 2, at most 3),
 * read from and saved to the engine, which stays its source of truth. Each case names what breaks it.
 */

beforeEach(() => {
  calls.length = 0;
  answers.next = [];
});

describe("the sub-agent limit", () => {
  // Fails if the page reads another route, or misreads the engine's value, range or default.
  it("is read from the engine with its range and default", async () => {
    answers.next = [{ settings: { max_running: 3 }, default: 2, min: 1, max: 3, name: "subagents.max_running" }];
    expect(await fetchSubagentLimit()).toEqual({ value: 3, min: 1, max: 3, fallback: 2 });
    expect(calls).toEqual([{ path: "/v1/memory/settings/subagents", json: undefined }]);
  });

  // Fails if a save does not go to the engine as `{max_running}`, or a refusal is swallowed.
  it("is saved on the engine, and a refusal reaches the page", async () => {
    answers.next = [{ settings: { max_running: 1 }, default: 2, min: 1, max: 3 }];
    expect((await saveSubagentLimit(1)).value).toBe(1);
    expect(calls).toEqual([{ path: "/v1/memory/settings/subagents", json: { max_running: 1 } }]);
    answers.next = [new Error("subagents.max_running is 1 to 3 (it was 4).")];
    await expect(saveSubagentLimit(4)).rejects.toThrow("1 to 3");
  });

  // Fails if an engine that says nothing, or a value past the range, shows as anything but 2 of 1 to 3.
  it("falls back to two of one to three, and holds a value to the range", () => {
    expect(parseSubagentLimit({})).toEqual({ value: 2, min: 1, max: 3, fallback: 2 });
    expect(parseSubagentLimit({ settings: { max_running: 9 }, min: 1, max: 3 }).value).toBe(3);
  });

  // Fails if the owner's reason for the limit is not the one shown beside it.
  it("gives the owner's reason", () => {
    expect(SUBAGENT_LIMIT_WHY).toBe("Each agent builds the same code in its own worktree, so more only makes everything slower.");
  });
});
