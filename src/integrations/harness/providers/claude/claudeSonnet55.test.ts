// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { MODELS, defaultModelId } from "../../../../features/sessions/model/models";
import { CLAUDE_MODEL_CATALOG, modelsForClaudeVersion } from "./claudeCatalog";
import { MINIMUM_CLAUDE_SONNET_5_5_VERSION } from "./claudeProtocol";
import { CLAUDE_SEED_MODELS } from "./claudeSeed";

/*
 * Sonnet 5.5 (`claude-sonnet-5-5`, which answered a real call on 2026-11-07) is the owner's
 * Claude coding default: listed in Claude's seed list and its fallback catalogue, shown only to
 * a Claude Code new enough to have it, and named in memory-engine.json `watchman.default_models`.
 */

describe("Claude Sonnet 5.5", () => {
  it("is in the seed list and in the fallback catalogue under the same id and native id", () => {
    const seeded = CLAUDE_SEED_MODELS.find((model) => model.id === "claude:sonnet-5-5");
    const catalogued = CLAUDE_MODEL_CATALOG.find((model) => model.id === "claude:sonnet-5-5");
    expect(seeded).toMatchObject({ harness: "claude", name: "Claude Sonnet 5.5", nativeId: "claude-sonnet-5-5" });
    expect(catalogued).toMatchObject({ harness: "claude", name: "Claude Sonnet 5.5", nativeId: "claude-sonnet-5-5" });
    expect(MODELS.some((model) => model.id === "claude:sonnet-5-5")).toBe(true);
  });

  it("is the model a new Claude session starts on, from the settings file", () => {
    expect(defaultModelId("claude")).toBe("claude:sonnet-5-5");
  });

  it("is offered only by a Claude Code that has it, and Sonnet 5 stays offered to older ones", () => {
    const listed = (version: string | null) =>
      modelsForClaudeVersion(version).map((model) => model.nativeId);
    expect(listed(MINIMUM_CLAUDE_SONNET_5_5_VERSION)).toContain("claude-sonnet-5-5");
    expect(listed("999.0.0")).toContain("claude-sonnet-5-5");
    expect(listed("2.1.200")).not.toContain("claude-sonnet-5-5");
    expect(listed("2.1.200")).toContain("claude-sonnet-5");
    // A version that could not be read lists no model that needs a minimum.
    expect(listed(null)).not.toContain("claude-sonnet-5-5");
  });
});
