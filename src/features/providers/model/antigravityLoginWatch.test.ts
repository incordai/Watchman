// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null),
  loadRateLimits: vi.fn(async () => ({ status: "ok" })),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("./rateLimitsCache", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadRateLimits: mocks.loadRateLimits,
}));

import {
  ANTIGRAVITY_LOGIN_MAX_POLLS,
  ANTIGRAVITY_LOGIN_POLL_MS,
  stopAllAntigravityLoginWatchesForTest,
  watchAntigravityAccountLogin,
} from "./antigravityLoginWatch";
import { subscribeProviderAccountIdentities } from "./providerAccountIdentity";

describe("watchAntigravityAccountLogin", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.invoke.mockReset().mockResolvedValue(null);
    mocks.loadRateLimits.mockReset().mockResolvedValue({ status: "ok" });
  });

  afterEach(() => {
    stopAllAntigravityLoginWatchesForTest();
    vi.useRealTimers();
  });

  it("force-reloads rate limits and notifies identity subscribers as soon as a new login lands", async () => {
    const onIdentityChange = vi.fn();
    const unsub = subscribeProviderAccountIdentities(onIdentityChange);

    try {
      // Baseline read: not signed in yet (null).
      mocks.invoke.mockResolvedValueOnce(null);
      watchAntigravityAccountLogin("marjorie");
      await vi.advanceTimersByTimeAsync(0);
      expect(mocks.invoke).toHaveBeenCalledTimes(1);

      // Tick 1 (3s): still signing in.
      mocks.invoke.mockResolvedValueOnce(null);
      await vi.advanceTimersByTimeAsync(ANTIGRAVITY_LOGIN_POLL_MS);
      expect(mocks.loadRateLimits).not.toHaveBeenCalled();
      expect(onIdentityChange).not.toHaveBeenCalled();

      // Tick 2 (6s): /login completed and wrote token with email!
      mocks.invoke.mockResolvedValueOnce({ email: "marjorie@example.com" });
      await vi.advanceTimersByTimeAsync(ANTIGRAVITY_LOGIN_POLL_MS);
      expect(mocks.loadRateLimits).toHaveBeenCalledTimes(1);
      expect(mocks.loadRateLimits).toHaveBeenCalledWith(
        "antigravity",
        "marjorie",
        true,
      );
      expect(onIdentityChange).toHaveBeenCalledTimes(1);

      // Watcher stopped: advancing further does not poll again.
      const callsAfter = mocks.invoke.mock.calls.length;
      await vi.advanceTimersByTimeAsync(ANTIGRAVITY_LOGIN_POLL_MS * 5);
      expect(mocks.invoke.mock.calls.length).toBe(callsAfter);
    } finally {
      unsub();
    }
  });

  it("ignores unchanged baseline email on re-sign-in and triggers when email changes", async () => {
    const onIdentityChange = vi.fn();
    const unsub = subscribeProviderAccountIdentities(onIdentityChange);

    try {
      mocks.invoke.mockResolvedValueOnce({ email: "old@example.com" });
      watchAntigravityAccountLogin("default");
      await vi.advanceTimersByTimeAsync(0);

      // Same email -> stays watching.
      mocks.invoke.mockResolvedValueOnce({ email: "old@example.com" });
      await vi.advanceTimersByTimeAsync(ANTIGRAVITY_LOGIN_POLL_MS);
      expect(mocks.loadRateLimits).not.toHaveBeenCalled();
      expect(onIdentityChange).not.toHaveBeenCalled();

      // New email -> triggers refresh and stops.
      mocks.invoke.mockResolvedValueOnce({ email: "new@example.com" });
      await vi.advanceTimersByTimeAsync(ANTIGRAVITY_LOGIN_POLL_MS);
      expect(mocks.loadRateLimits).toHaveBeenCalledWith(
        "antigravity",
        "default",
        true,
      );
      expect(onIdentityChange).toHaveBeenCalledTimes(1);
    } finally {
      unsub();
    }
  });

  it("deduplicates watchers per accountId and stops after max polls", async () => {
    mocks.invoke.mockResolvedValue(null);
    watchAntigravityAccountLogin("marjorie");
    watchAntigravityAccountLogin("marjorie");
    await vi.advanceTimersByTimeAsync(0);
    // 2 baseline reads (first superseded), then only 1 poll per tick.
    const baselineCalls = mocks.invoke.mock.calls.length;

    await vi.advanceTimersByTimeAsync(ANTIGRAVITY_LOGIN_POLL_MS);
    expect(mocks.invoke.mock.calls.length - baselineCalls).toBe(1);

    // Exhaust max polls and confirm polling stops.
    await vi.advanceTimersByTimeAsync(
      ANTIGRAVITY_LOGIN_POLL_MS * (ANTIGRAVITY_LOGIN_MAX_POLLS + 10),
    );
    expect(mocks.invoke.mock.calls.length - baselineCalls).toBe(
      ANTIGRAVITY_LOGIN_MAX_POLLS,
    );
    expect(mocks.loadRateLimits).not.toHaveBeenCalled();
  });
});
