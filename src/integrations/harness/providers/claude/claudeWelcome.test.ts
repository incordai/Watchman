// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import type { AgentModel } from "../../../../features/sessions/model/models";
import { modelWelcomeKind, registerHarness, type HarnessAdapter } from "../../core/registry";
import { claudeAdapter } from "./claudeAdapter";
import { claudeModelWelcome, isOpus55Model } from "./claudeWelcome";

/*
 * Which model brings the Opus 5.5 welcome. Moved here from
 * `features/sessions/model/opusWelcome.test.ts` (spec change, owner 2026-11-10: a model's
 * name belongs to its provider, and core asks the providers through the registry).
 */

const opus: AgentModel = {
  id: "claude:opus-5-5",
  harness: "claude",
  name: "Claude Opus 5.5",
  nativeId: "claude-opus-5-5",
};

describe("Opus 5.5 welcome", () => {
  it("recognizes Opus 5.5 in catalog names and IDs without matching its siblings", () => {
    expect(isOpus55Model(opus)).toBe(true);
    expect(
      isOpus55Model({
        ...opus,
        id: "pi:new",
        name: "New",
        nativeId: "anthropic/claude-opus-5-5-20260901",
      }),
    ).toBe(true);
    expect(
      isOpus55Model({
        ...opus,
        id: "opencode:x",
        name: "Opus 5.5",
        nativeId: undefined,
      }),
    ).toBe(true);
    expect(
      isOpus55Model({
        ...opus,
        id: "claude:opus-5",
        name: "Claude Opus 5",
        nativeId: "claude-opus-5",
      }),
    ).toBe(false);
    expect(
      isOpus55Model({
        ...opus,
        id: "claude:opus-5-6",
        name: "Opus 5.6",
        nativeId: "claude-opus-5-6",
      }),
    ).toBe(false);
    expect(
      isOpus55Model({
        ...opus,
        id: "claude:opus-5-55",
        name: "Opus 5.55",
        nativeId: "claude-opus-5-55",
      }),
    ).toBe(false);
  });

  it("is the Claude provider's welcome, found by core through the registry", () => {
    expect(claudeModelWelcome(opus)).toBe("opus");
    expect(claudeModelWelcome({ ...opus, id: "claude:sonnet-5-5", name: "Claude Sonnet 5.5", nativeId: "claude-sonnet-5-5" })).toBeNull();
    registerHarness(claudeAdapter);
    expect(modelWelcomeKind(opus)).toBe("opus");
    // Any provider's listing of the same model brings it too.
    expect(modelWelcomeKind({ ...opus, id: "pi:new", harness: "pi", nativeId: "anthropic/claude-opus-5-5" })).toBe("opus");
    expect(modelWelcomeKind({ ...opus, id: "claude:opus-5", name: "Claude Opus 5", nativeId: "claude-opus-5" })).toBeNull();
  });
});

describe("the welcome hook", () => {
  const welcoming = (kind: string | null): HarnessAdapter => ({
    id: "grok",
    live: true,
    async sendTurn() {},
    async steerTurn() {},
    async cancelTurn() {},
    respondApproval() {},
    async stopSession() {},
    async forgetSession() {},
    bindSession() {},
    modelWelcome: () => kind,
  });

  afterEach(() => {
    registerHarness({ ...welcoming(null), modelWelcome: undefined });
  });

  it("takes the first provider that names a scene, and none when none does", () => {
    registerHarness(claudeAdapter);
    registerHarness(welcoming("party"));
    expect(modelWelcomeKind({ id: "grok:x", harness: "grok", name: "Other" })).toBe("party");
    registerHarness(welcoming(null));
    expect(modelWelcomeKind({ id: "grok:x", harness: "grok", name: "Other" })).toBeNull();
  });
});
