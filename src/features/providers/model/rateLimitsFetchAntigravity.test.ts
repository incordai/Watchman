// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, expect, it, vi } from "vitest";

// A fake child: `spawnChild` records how agy was started, then prints `say`
// to the watcher and exits, as `harness_spawn` reports a real one.
const child = vi.hoisted(() => ({
  say: [] as string[],
  spawned: [] as { path: string; args: string[]; account?: unknown; binary?: string }[],
  onLine: undefined as ((line: string) => void) | undefined,
  onExit: undefined as ((code: number | null) => void) | undefined,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./providerAccounts", () => ({ providerAccountAuth: () => "subscription" }));
vi.mock("../../../platform/tauri/fs", () => ({ homeDir: async () => "/home/test" }));
vi.mock("../../../integrations/harness/core/child", () => ({
  resolveAgyCliBinary: async () => ({ path: "C:\\agy\\agy.exe" }),
  resolveCodexBinary: async () => ({ path: "/bin/codex" }),
  watchChild: (_id: string, onLine: (line: string) => void, onExit: (code: number | null) => void) => {
    child.onLine = onLine;
    child.onExit = onExit;
  },
  spawnChild: async (_id: string, path: string, args: string[], _cwd: string, account: unknown, binary?: string) => {
    child.spawned.push({ path, args, account, binary });
    for (const line of child.say) child.onLine?.(line);
    child.onExit?.(0);
  },
  unwatchChild: () => undefined,
  killChild: async () => undefined,
}));

import { fetchAntigravityRateLimits } from "./rateLimitsFetch";

beforeEach(() => {
  child.say = [];
  child.spawned = [];
});

it("reads agy's own /quota answer into five-hour and weekly windows", async () => {
  child.say = [
    "Gemini Models\tWeekly Limit Remaining\t98%\t2026-11-02T14:20:07Z",
    "Gemini Models\tFive Hour Limit Remaining\t94%\t2026-10-26T19:20:07Z",
  ];
  const limits = await fetchAntigravityRateLimits();
  expect(child.spawned).toEqual([
    {
      path: "C:\\agy\\agy.exe",
      args: ["-p", "/quota"],
      account: { provider: "antigravity", id: "default" },
      binary: "agy",
    },
  ]);
  expect(limits.status).toBe("ok");
  expect(limits.session?.usedPercent).toBe(6);
  expect(limits.weekly?.usedPercent).toBe(2);
});

it("forwards a named Antigravity account id to spawnChild", async () => {
  child.say = [
    "Gemini Models\tFive Hour Limit Remaining\t80%\t2026-10-26T19:20:07Z",
  ];
  const limits = await fetchAntigravityRateLimits("account-work");
  expect(child.spawned).toEqual([
    {
      path: "C:\\agy\\agy.exe",
      args: ["-p", "/quota"],
      account: { provider: "antigravity", id: "account-work" },
      binary: "agy",
    },
  ]);
  expect(limits.session?.usedPercent).toBe(20);
});

it("says Antigravity is signed out when agy says so", async () => {
  child.say = ["You are not logged into Antigravity."];
  const limits = await fetchAntigravityRateLimits();
  expect(limits.status).toBe("unavailable");
  expect(limits.error).toBe("Antigravity not signed in");
});

it("reports any other answer without quota as an error with agy's words", async () => {
  child.say = ["PERMISSION_DENIED (code 403): This service has been disabled in this account"];
  const limits = await fetchAntigravityRateLimits();
  expect(limits.status).toBe("error");
  expect(limits.error).toContain("PERMISSION_DENIED");
});
