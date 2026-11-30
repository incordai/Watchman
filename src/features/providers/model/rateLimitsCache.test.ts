// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, expect, it, vi } from "vitest";
import { idleRateLimits, type ProviderRateLimits } from "./rateLimits";

const calls = vi.hoisted(() => [] as string[]);

function snapshot(provider: ProviderRateLimits["provider"], usedPercent: number): ProviderRateLimits {
  return {
    ...idleRateLimits(provider),
    status: "ok",
    updatedAt: 1,
    session: { usedPercent, windowMinutes: 300, resetsAt: null },
  };
}

vi.mock("./rateLimitsFetch", () => ({
  fetchClaudeRateLimits: async () => {
    calls.push("claude");
    return snapshot("claude", 10);
  },
  fetchCodexRateLimits: async () => {
    calls.push("codex");
    return snapshot("codex", 20);
  },
  fetchOpencodeGoRateLimits: async () => {
    calls.push("opencode");
    return snapshot("opencode", 30);
  },
  fetchAntigravityRateLimits: async (accountId = "default") => {
    calls.push(`antigravity:${accountId}`);
    return snapshot("antigravity", accountId === "account-work" ? 42 : 6);
  },
}));

import { clearCachedRateLimits, getCachedRateLimits, loadRateLimits } from "./rateLimitsCache";

afterEach(() => {
  calls.length = 0;
  clearCachedRateLimits();
});

// `loadRateLimits` picks the fetcher by provider; Antigravity used to fall
// through to the last branch, OpenCode Go's.
it("loads Antigravity's usage from its own fetcher and caches it per account", async () => {
  const loaded = await loadRateLimits("antigravity");
  expect(calls).toEqual(["antigravity:default"]);
  expect(loaded.session?.usedPercent).toBe(6);
  expect(getCachedRateLimits("antigravity").session?.usedPercent).toBe(6);
  expect(getCachedRateLimits("opencode").status).toBe("idle");

  // Cached: a second load asks nobody; a forced one asks again.
  await loadRateLimits("antigravity");
  expect(calls).toEqual(["antigravity:default"]);
  await loadRateLimits("antigravity", "default", true);
  expect(calls).toEqual(["antigravity:default", "antigravity:default"]);

  // Named account caches separately and forwards accountId.
  const work = await loadRateLimits("antigravity", "account-work");
  expect(work.session?.usedPercent).toBe(42);
  expect(getCachedRateLimits("antigravity", "account-work").session?.usedPercent).toBe(42);
  expect(getCachedRateLimits("antigravity", "default").session?.usedPercent).toBe(6);
  expect(calls).toEqual([
    "antigravity:default",
    "antigravity:default",
    "antigravity:account-work",
  ]);
});

it("still sends the others to their own fetchers", async () => {
  await loadRateLimits("opencode");
  await loadRateLimits("claude", "account-2");
  expect(calls).toEqual(["opencode", "claude"]);
});

it("an Antigravity provider that has never loaded reads as idle", () => {
  expect(getCachedRateLimits("antigravity").status).toBe("idle");
});
