// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { opusStage } from "./opusWelcome";

// Spec change, owner 2026-11-10: which model brings the Opus welcome is the Claude provider's
// to say, so the matcher test moved to `integrations/harness/providers/claude/claudeWelcome.test.ts`;
// the layout test stays here.
describe("Opus 5.5 welcome", () => {
  it("stages the scene under a centered composer, or above a docked one", () => {
    expect(opusStage(800, { top: 360, bottom: 480 })).toEqual({
      top: 480,
      height: 320,
    });
    expect(opusStage(800, { top: 680, bottom: 780 })).toEqual({
      top: 440,
      height: 240,
    });
    expect(opusStage(200, { top: 100, bottom: 190 })).toEqual({
      top: 0,
      height: 100,
    });
    expect(opusStage(800)).toEqual({ top: 440, height: 360 });
  });
});
