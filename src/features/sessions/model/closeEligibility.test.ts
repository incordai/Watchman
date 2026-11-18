// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { closeEligibility, ELIGIBILITY_CHECK_TIMEOUT_MS } from "./closeEligibility";

describe("closeEligibility: when the X is asked about", () => {
  it("asks once per change of the chat, however often a card draws", async () => {
    const check = vi.fn(async () => true);
    expect(await closeEligibility("elig-1", "t1", check)).toBe(true);
    await closeEligibility("elig-1", "t1", check);
    await closeEligibility("elig-1", "t1", check);
    expect(check).toHaveBeenCalledOnce();
    await closeEligibility("elig-1", "t2", check);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("is no when the check fails or throws, so no X", async () => {
    expect(await closeEligibility("elig-2", "t", async () => false)).toBe(false);
    expect(
      await closeEligibility("elig-3", "t", async () => {
        throw new Error("engine down");
      }),
    ).toBe(false);
  });

  it("counts only a plain true as yes", async () => {
    expect(await closeEligibility("elig-4", "t", (async () => "yes") as unknown as () => Promise<boolean>)).toBe(false);
  });

  it("a check that takes too long is no, and does not hold the next chat's check up for ever", async () => {
    vi.useFakeTimers();
    const hung = closeEligibility("elig-hang", "t", () => new Promise<boolean>(() => undefined));
    const next = closeEligibility("elig-after", "t", async () => true);
    await vi.advanceTimersByTimeAsync(ELIGIBILITY_CHECK_TIMEOUT_MS);
    expect(await hung).toBe(false);
    expect(await next).toBe(true);
    vi.useRealTimers();
  });

  it("asks one chat at a time, never all together", async () => {
    let running = 0;
    let peak = 0;
    const slow = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return true;
    };
    await Promise.all(["a", "b", "c", "d"].map((id) => closeEligibility(`elig-q-${id}`, "t", slow)));
    expect(peak).toBe(1);
  });
});
