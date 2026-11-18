// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  parseAntigravityQuota,
  rateLimitsForModel,
  SESSION_WINDOW_MINUTES,
  WEEKLY_WINDOW_MINUTES,
} from "./rateLimits";

// `agy -p /quota`, exactly as agy printed it on 2026-10-26: group, window,
// percent REMAINING, reset time.
const QUOTA = [
  "Gemini Models\tWeekly Limit Remaining\t98%\t2026-11-02T14:20:07Z",
  "Gemini Models\tFive Hour Limit Remaining\t94%\t2026-10-26T19:20:07Z",
  "Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-10-28T23:14:25Z",
  "Claude and GPT models\tFive Hour Limit Remaining\t60%\t2026-10-26T20:33:16Z",
].join("\n");

describe("parseAntigravityQuota", () => {
  it("reads each group's five-hour and weekly windows as percent used", () => {
    const limits = parseAntigravityQuota(QUOTA);
    expect(limits.status).toBe("ok");
    expect(limits.groups?.map((g) => g.label)).toEqual(["Gemini Models", "Claude and GPT models"]);
    const gemini = limits.groups![0];
    expect(gemini.session).toEqual({
      usedPercent: 6,
      windowMinutes: SESSION_WINDOW_MINUTES,
      resetsAt: Date.parse("2026-10-26T19:20:07Z"),
    });
    expect(gemini.weekly?.usedPercent).toBe(2);
    expect(gemini.weekly?.windowMinutes).toBe(WEEKLY_WINDOW_MINUTES);
  });

  it("shows the group closest to its limit when no model is named", () => {
    const limits = parseAntigravityQuota(QUOTA);
    expect(limits.session?.usedPercent).toBe(40);
    expect(limits.weekly?.usedPercent).toBe(0);
  });

  it("reports text with no quota rows as an error, never as empty usage", () => {
    const limits = parseAntigravityQuota("You are not logged into Antigravity.\n");
    expect(limits.status).toBe("error");
    expect(limits.error).toContain("not logged into Antigravity");
  });

  it("skips a window it does not know rather than mislabel it", () => {
    const limits = parseAntigravityQuota("Gemini Models\tDaily Limit Remaining\t50%\t2026-10-27T00:00:00Z\n" + QUOTA);
    expect(limits.groups![0].session?.usedPercent).toBe(6);
  });
});

describe("rateLimitsForModel", () => {
  it("shows the group the session's model draws from", () => {
    const limits = parseAntigravityQuota(QUOTA);
    expect(rateLimitsForModel(limits, "antigravity:gemini-3.8-flash").session?.usedPercent).toBe(6);
    expect(rateLimitsForModel(limits, "antigravity:claude-sonnet-5-5").session?.usedPercent).toBe(40);
    expect(rateLimitsForModel(limits, "antigravity:gpt-oss-120b").session?.usedPercent).toBe(40);
  });

  it("keeps the closest-to-limit group for an unknown model, and leaves other providers alone", () => {
    const limits = parseAntigravityQuota(QUOTA);
    expect(rateLimitsForModel(limits, "antigravity:mystery").session?.usedPercent).toBe(40);
    expect(rateLimitsForModel(limits, undefined)).toBe(limits);
  });
});
