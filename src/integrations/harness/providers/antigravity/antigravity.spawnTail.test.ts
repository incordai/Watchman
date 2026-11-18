// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
// Tests `antigravity.ts` antigravitySpawnTail: what agy's spawn gets for the
// Settings › Providers › Subagents switch (the owner, 2026-11-03: agy's
// subagents can be turned off; the switch rides on the agy process).
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SUBAGENT_PREF, saveSubagentPref } from "../../../../features/providers/model/subagentPrefs";
import { antigravitySpawnTail } from "./antigravity";

describe("agy's spawn and the subagent switch (antigravity.ts)", () => {
  beforeEach(() => {
    localStorage.clear();
    saveSubagentPref("antigravity", DEFAULT_SUBAGENT_PREF);
  });

  it("adds nothing while subagents are on", () => {
    expect(antigravitySpawnTail()).toEqual([]);
  });

  it("asks for subagents off when the owner turned them off, read at each start", () => {
    saveSubagentPref("antigravity", { ...DEFAULT_SUBAGENT_PREF, enabled: false });
    expect(antigravitySpawnTail()).toEqual([{ subagentsOff: true }]);
    saveSubagentPref("antigravity", DEFAULT_SUBAGENT_PREF);
    expect(antigravitySpawnTail()).toEqual([]);
  });
});
