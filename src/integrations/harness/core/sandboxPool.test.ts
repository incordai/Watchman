// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ n: 0, answer: true as boolean | Error }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    expect(command).toBe("sandbox_pool_available");
    calls.n += 1;
    if (calls.answer instanceof Error) throw calls.answer;
    return calls.answer;
  },
}));

const { forgetSandboxPoolAnswer, sandboxPoolAvailable } = await import("./sandboxPool");

beforeEach(() => {
  calls.n = 0;
  calls.answer = true;
  forgetSandboxPoolAnswer();
});

describe("whether the sandbox run pool is here", () => {
  it("asks once a minute, not per turn", async () => {
    expect(await sandboxPoolAvailable(1_000)).toBe(true);
    expect(await sandboxPoolAvailable(30_000)).toBe(true);
    expect(calls.n).toBe(1);
    calls.answer = false;
    expect(await sandboxPoolAvailable(62_000)).toBe(false);
    expect(calls.n).toBe(2);
  });

  it("takes a failed question as no pool, so the edit stays refused", async () => {
    calls.answer = new Error("no such command");
    expect(await sandboxPoolAvailable(1_000)).toBe(false);
  });
});
