// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it } from "vitest";
import {
  creditsText,
  currentIncordCredits,
  readApiCredits,
  readIncordCredits,
  refreshIncordCredits,
  resetIncordCreditsForTest,
} from "./incordCredits";

// The owner, 2026-11-27: an Incode session's footer shows the Incord credits beside the CLI limits.
describe("the Incord credit balance", () => {
  beforeEach(() => resetIncordCreditsForTest());

  it("reads the engine's balance, says when there is no key, and when it could not be read", () => {
    expect(readIncordCredits({ has_key: true, balance_usd: 12.5 })).toEqual({ status: "ok", usd: 12.5 });
    expect(readIncordCredits({ has_key: false, balance_usd: null })).toEqual({ status: "no-key" });
    expect(readIncordCredits({ has_key: true, balance_usd: null })).toEqual({ status: "unknown" });
    expect(readIncordCredits("nonsense")).toEqual({ status: "unknown" });
  });

  // The owner, 2026-11-27: the other APIs' balances too, where the service documents one a key can read.
  it("reads each API service's balance, keeps a key with no cap, and leaves out what it cannot make out", () => {
    expect(
      readApiCredits({
        sources: [
          { title: "OpenRouter API", left: 3.2, limited: true },
          { title: "Open Key API", left: null, limited: false },
          { title: "Down API", left: null, limited: true, error: "the service answered 503" },
          { left: 1 },
          "nonsense",
        ],
      }),
    ).toEqual([
      { title: "OpenRouter API", left: 3.2, limited: true },
      { title: "Open Key API", left: null, limited: false },
      { title: "Down API", left: null, limited: true, error: "the service answered 503" },
    ]);
    expect(readApiCredits(null)).toEqual([]);
    // A service that reports spending instead of a balance (the owner, 2026-11-27).
    expect(readApiCredits({ sources: [{ title: "Anthropic API", spent: 13, period: "month" }] })).toEqual([
      { title: "Anthropic API", left: null, limited: true, spent: 13 },
    ]);
  });

  it("writes dollars to the cent, and a tiny balance as less than a cent", () => {
    expect(creditsText(12.345)).toBe("$12.35");
    expect(creditsText(0)).toBe("$0.00");
    expect(creditsText(0.004)).toBe("<$0.01");
  });

  it("keeps the last balance when a later read cannot be made out", async () => {
    let calls = 0;
    await refreshIncordCredits(async () => {
      calls += 1;
      return { has_key: true, balance_usd: 3 };
    });
    await refreshIncordCredits(async () => {
      calls += 1;
      return { has_key: true, balance_usd: null };
    });
    await refreshIncordCredits(async () => {
      throw new Error("engine down");
    });
    expect(calls).toBe(2);
    expect(currentIncordCredits()).toEqual({ status: "ok", usd: 3 });
    await refreshIncordCredits(async () => ({ has_key: false }));
    expect(currentIncordCredits()).toEqual({ status: "no-key" }, "a key removed is said");
  });
});
