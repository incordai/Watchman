// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderRateLimits, RateLimitGroup } from "./rateLimits";

const mocks = vi.hoisted(() => ({ claude: vi.fn(), codex: vi.fn(), antigravity: vi.fn() }));
vi.mock("./rateLimitsFetch", () => ({
  fetchClaudeRateLimits: mocks.claude,
  fetchCodexRateLimits: mocks.codex,
  fetchAntigravityRateLimits: mocks.antigravity,
}));

const { usageLimitResetAt } = await import("./usageLimitReset");

/*
 * PARITY ROW 3 (2026-11-17): when a usage limit arrives without its reset time, Watchman asks the provider
 * when the spent window resets, so the session resumes then. Antigravity's comes from `agy -p /quota`
 * (`fetchAntigravityRateLimits`), whose windows are per model group; the session's own group counts.
 */

const window = (usedPercent: number, resetsAt: number) => ({ usedPercent, windowMinutes: 300, resetsAt });
const limits = (over: Partial<ProviderRateLimits>): ProviderRateLimits => ({
  provider: "antigravity",
  session: null,
  weekly: null,
  monthly: null,
  resetCredits: null,
  updatedAt: 1,
  error: null,
  status: "ok",
  ...over,
});

beforeEach(() => {
  mocks.claude.mockReset();
  mocks.codex.mockReset();
  mocks.antigravity.mockReset();
});

describe("when a usage limit resets", () => {
  // Fails if agy's spent window is not looked up, or another group's window is taken for the session's.
  it("is the spent window of the Antigravity session's own model group and account", async () => {
    const gemini: RateLimitGroup = { label: "Gemini Models", session: window(100, 5_000), weekly: window(40, 9_000) };
    const claude: RateLimitGroup = { label: "Claude and GPT models", session: window(100, 7_000), weekly: null };
    mocks.antigravity.mockResolvedValue(limits({ groups: [gemini, claude], session: claude.session, weekly: null }));
    expect(
      await usageLimitResetAt({
        harness: "antigravity",
        providerAccountId: "account-work",
        model: "antigravity:gemini-3.8-flash",
      }),
    ).toBe(5_000);
    expect(mocks.antigravity).toHaveBeenCalledWith("account-work");
  });

  // Fails if Claude or Codex stop being asked on the session's account.
  it("is asked of Claude and Codex on the session's account, as before", async () => {
    mocks.codex.mockResolvedValue(limits({ provider: "codex", weekly: window(100, 3_000) }));
    expect(await usageLimitResetAt({ harness: "codex", providerAccountId: "work" })).toBe(3_000);
    expect(mocks.codex).toHaveBeenCalledWith("work");
    mocks.claude.mockResolvedValue(limits({ provider: "claude", session: window(80, 1_000) }));
    expect(await usageLimitResetAt({ harness: "claude" })).toBeNull();
  });

  // Fails if an agent with no lookup is asked anything.
  it("is unknown for an agent Watchman cannot ask", async () => {
    expect(await usageLimitResetAt({ harness: "grok" })).toBeNull();
    expect(mocks.claude).not.toHaveBeenCalled();
    expect(mocks.codex).not.toHaveBeenCalled();
    expect(mocks.antigravity).not.toHaveBeenCalled();
  });
});
