// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import type { AgentModel } from "../../../features/sessions/model/models";
import type { HarnessId } from "../../../features/sessions/model/session";
import {
  cheapestLaunchId,
  newestFamilyOf,
  newestModelOf,
  resolveSpecModel,
  resolveSpecNative,
} from "./modelNewest";
import { compareVersions } from "./versionOrder";
import { parseAntigravityModelId } from "../providers/antigravity/antigravityNewest";
import { parseClaudeModelId } from "../providers/claude/claudeNewest";
import { parseCodexModelId } from "../providers/codex/codexNewest";

/*
 * "The newest of a family" (the owner, 2026-11-10): the ordering of versions is each provider's own
 * reading of its model ids (`providers/<name>/<name>Newest.ts`), so 5.5 > 5 > 4.8 for Claude,
 * 6.1 > 6 > 5.6 for Codex, 3.8 > 3.1 for agy, a dated id is its version with a date, and a family
 * alias or a pinned id is passed on as it is.
 */

const listed = (harness: HarnessId, ...nativeIds: string[]): AgentModel[] =>
  nativeIds.map((nativeId) => ({ id: `${harness}:${nativeId}`, harness, name: nativeId, nativeId }));
const newest = (harness: HarnessId, family: string, models: AgentModel[]) =>
  newestModelOf(harness, family, models)?.nativeId;

describe("version order", () => {
  it("compares number lists, a missing number being 0", () => {
    expect(compareVersions([5, 5], [5])).toBeGreaterThan(0);
    expect(compareVersions([5], [4, 8])).toBeGreaterThan(0);
    expect(compareVersions([6, 1], [6])).toBeGreaterThan(0);
    expect(compareVersions([6], [5, 6])).toBeGreaterThan(0);
    expect(compareVersions([5, 0], [5])).toBe(0);
    expect(compareVersions([4, 8], [4, 10])).toBeLessThan(0);
  });
});

describe("Claude's model ids", () => {
  it("reads family, version and date, behind a provider prefix too, and a moving alias as none", () => {
    expect(parseClaudeModelId("claude-sonnet-5-5")).toEqual({ family: "sonnet", version: [5, 5], date: 0 });
    expect(parseClaudeModelId("claude-opus-4-8")).toEqual({ family: "opus", version: [4, 8], date: 0 });
    expect(parseClaudeModelId("claude-opus-5")).toEqual({ family: "opus", version: [5, 0], date: 0 });
    expect(parseClaudeModelId("claude-opus-5-5-20260901")).toEqual({ family: "opus", version: [5, 5], date: 20260901 });
    expect(parseClaudeModelId("claude-opus-4-20250514")).toEqual({ family: "opus", version: [4, 0], date: 20250514 });
    expect(parseClaudeModelId("anthropic/claude-haiku-5-5")).toEqual({ family: "haiku", version: [5, 5], date: 0 });
    expect(parseClaudeModelId("sonnet")).toBeNull();
    expect(parseClaudeModelId("gpt-6-luna")).toBeNull();
  });

  it("picks 5.5 over 5 over 4.8, for each family on its own", () => {
    const models = listed("claude", "claude-opus-4-8", "claude-opus-5", "claude-opus-5-5", "claude-sonnet-4-6", "claude-sonnet-5", "claude-haiku-4-5", "claude-haiku-5-5");
    expect(newest("claude", "opus", models)).toBe("claude-opus-5-5");
    expect(newest("claude", "sonnet", models)).toBe("claude-sonnet-5");
    expect(newest("claude", "haiku", models)).toBe("claude-haiku-5-5");
    expect(newest("claude", "fable", models)).toBeUndefined();
  });

  it("takes the later date of one version, and a newer version over any date", () => {
    const models = listed("claude", "claude-opus-5-5", "claude-opus-5-5-20260901", "claude-opus-5-5-20260801", "claude-opus-5-20270101");
    expect(newest("claude", "opus", models)).toBe("claude-opus-5-5-20260901");
  });

  it("does not take an alias for a version", () => {
    expect(newest("claude", "sonnet", listed("claude", "sonnet", "claude-sonnet-4-6"))).toBe("claude-sonnet-4-6");
    expect(newest("claude", "sonnet", listed("claude", "sonnet"))).toBeUndefined();
  });
});

describe("Codex's model ids", () => {
  it("reads version, family and date", () => {
    expect(parseCodexModelId("gpt-6.1-sol")).toEqual({ family: "sol", version: [6, 1], date: 0 });
    expect(parseCodexModelId("gpt-6-luna")).toEqual({ family: "luna", version: [6], date: 0 });
    expect(parseCodexModelId("gpt-5.6-luna")).toEqual({ family: "luna", version: [5, 6], date: 0 });
    expect(parseCodexModelId("gpt-6-luna-2026-11-01")).toEqual({ family: "luna", version: [6], date: 20261101 });
    expect(parseCodexModelId("openai/gpt-6.1-sol-20261101")).toEqual({ family: "sol", version: [6, 1], date: 20261101 });
    expect(parseCodexModelId("composer-2.5")).toBeNull();
  });

  it("picks 6.1 over 6 over 5.6, however the list is ordered", () => {
    const models = listed("codex", "gpt-5.6-luna", "gpt-6-luna", "gpt-6.1-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-5.6-sol");
    expect(newest("codex", "luna", models)).toBe("gpt-6.1-luna");
    expect(newest("codex", "sol", models)).toBe("gpt-6.1-sol");
    expect(newest("codex", "luna", [...models].reverse())).toBe("gpt-6.1-luna");
    expect(newest("codex", "luna", listed("codex", "gpt-6-luna", "gpt-5.6-luna"))).toBe("gpt-6-luna");
    expect(newest("codex", "luna", listed("codex", "gpt-5.6-luna", "gpt-6-luna-2026-11-01", "gpt-6-luna"))).toBe("gpt-6-luna-2026-11-01");
  });

  it("compares 6.10 as a later number than 6.9, not as a decimal", () => {
    expect(newest("codex", "sol", listed("codex", "gpt-6.9-sol", "gpt-6.10-sol"))).toBe("gpt-6.10-sol");
  });
});

describe("agy's model ids", () => {
  it("reads version, family and reasoning level", () => {
    expect(parseAntigravityModelId("gemini-3.8-flash-low")).toEqual({ family: "flash", version: [3, 8], level: "low" });
    expect(parseAntigravityModelId("gemini-3.8-flash")).toEqual({ family: "flash", version: [3, 8], level: null });
    expect(parseAntigravityModelId("claude-sonnet-4-6")).toBeNull();
  });

  it("picks the newest version of a family, the grouped model ahead of one level of it", () => {
    const models = listed("antigravity", "gemini-3.1-flash-high", "gemini-3.8-flash-high", "gemini-3.8-flash", "gemini-3.1-pro-high");
    expect(newest("antigravity", "flash", models)).toBe("gemini-3.8-flash");
    expect(newest("antigravity", "pro", models)).toBe("gemini-3.1-pro-high");
    expect(newest("antigravity", "flash", listed("antigravity", "gemini-3.8-flash-low", "gemini-3.8-flash-high", "gemini-3.1-flash-high"))).toMatch(/^gemini-3\.8-flash-/);
  });

  // The owner's Gemini account on 2026-11-23: Gemini 4 Neon, Argon and Hydrogen (with xhigh) and two Orchestrator models with
  // no version. Fails if a Gemini 4 family is not found, xhigh is not read, or an Orchestrator is taken for a family's newest.
  it("reads Gemini 4's families and xhigh, and never takes an Orchestrator for a family's newest", () => {
    expect(parseAntigravityModelId("gemini-4-neon-xhigh")).toEqual({ family: "neon", version: [4], level: "xhigh" });
    expect(parseAntigravityModelId("gemini-pro-orchestrator-neon")).toBeNull();
    const models = listed(
      "antigravity",
      "gemini-4-neon-high", "gemini-4-neon-xhigh", "gemini-4-hydrogen-low", "gemini-4-argon-medium",
      "gemini-pro-orchestrator-neon", "gemini-pro-orchestrator-g1-pro", "gemini-3.8-flash-high",
    );
    expect(newest("antigravity", "neon", models)).toMatch(/^gemini-4-neon-/);
    expect(newest("antigravity", "hydrogen", models)).toBe("gemini-4-hydrogen-low");
    expect(newest("antigravity", "flash", models)).toBe("gemini-3.8-flash-high");
    expect(newest("antigravity", "pro", models), "no versioned pro model is left: the orchestrators are not one").toBeUndefined();
    expect(cheapestLaunchId("antigravity", listed("antigravity", "gemini-4-neon-xhigh")[0]!)).toBe("gemini-4-neon-low");
  });

  it("launches the cheapest level: the -low variant of a single level or of a grouped model", () => {
    const single = listed("antigravity", "gemini-3.8-flash-high")[0]!;
    expect(cheapestLaunchId("antigravity", single)).toBe("gemini-3.8-flash-low");
    const grouped: AgentModel = {
      id: "antigravity:gemini-3.8-flash",
      harness: "antigravity",
      name: "Gemini 3.8 Flash",
      nativeId: "gemini-3.8-flash",
      settings: [
        {
          id: "effort",
          label: "Reasoning",
          kind: "select",
          value: "high",
          options: ["high", "medium", "low"].map((value) => ({ value, label: value })),
        },
      ],
    };
    expect(cheapestLaunchId("antigravity", grouped)).toBe("gemini-3.8-flash-low");
    // A model with no level to lower, and any other provider, launch as they are.
    expect(cheapestLaunchId("antigravity", { ...grouped, settings: undefined })).toBe("gemini-3.8-flash");
    expect(cheapestLaunchId("codex", listed("codex", "gpt-6-luna")[0]!)).toBe("gpt-6-luna");
  });
});

describe("an entry of the settings file", () => {
  const codex = listed("codex", "gpt-5.6-luna", "gpt-6-luna", "gpt-6.1-sol");

  it("is `newest:<family>` only with that prefix and a family", () => {
    expect(newestFamilyOf("newest:luna")).toBe("luna");
    expect(newestFamilyOf(" NEWEST:Luna ")).toBe("luna");
    expect(newestFamilyOf("newest:")).toBeNull();
    expect(newestFamilyOf("gpt-6-luna")).toBeNull();
    expect(newestFamilyOf("haiku")).toBeNull();
  });

  it("resolves `newest:<family>` to the newest member, and a newer member changes the pick", () => {
    expect(resolveSpecNative("codex", "newest:luna", codex)).toBe("gpt-6-luna");
    expect(resolveSpecNative("codex", "newest:sol", codex)).toBe("gpt-6.1-sol");
    expect(resolveSpecNative("codex", "newest:luna", [...codex, ...listed("codex", "gpt-6.2-luna")])).toBe("gpt-6.2-luna");
  });

  it("resolves a family the list does not hold to nothing, so the CLI runs its own default", () => {
    expect(resolveSpecNative("codex", "newest:terra", codex)).toBe("");
    expect(resolveSpecModel("codex", "newest:terra", codex)).toBeNull();
    expect(resolveSpecNative("codex", "newest:luna", [])).toBe("");
  });

  it("keeps a pinned id and a family alias as they are", () => {
    expect(resolveSpecNative("codex", "gpt-5.6-luna", codex)).toBe("gpt-5.6-luna");
    expect(resolveSpecNative("codex", "gpt-9-pinned", codex)).toBe("gpt-9-pinned");
    expect(resolveSpecNative("claude", "haiku", [])).toBe("haiku");
    expect(resolveSpecNative("claude", " sonnet ", listed("claude", "claude-sonnet-5-5"))).toBe("sonnet");
  });

  it("finds the catalogue model of a pinned id, and the newest of a family alias", () => {
    const claude = listed("claude", "claude-haiku-4-5", "claude-haiku-5-5", "claude-sonnet-5-5");
    expect(resolveSpecModel("claude", "claude-haiku-4-5", claude)?.nativeId).toBe("claude-haiku-4-5");
    expect(resolveSpecModel("claude", "claude:claude-haiku-5-5", claude)?.id).toBe("claude:claude-haiku-5-5");
    expect(resolveSpecModel("claude", "haiku", claude)?.nativeId).toBe("claude-haiku-5-5");
    expect(resolveSpecModel("claude", "newest:sonnet", claude)?.nativeId).toBe("claude-sonnet-5-5");
    expect(resolveSpecModel("claude", "", claude)).toBeNull();
  });

  it("is not resolved for a provider with no ordering of its own", () => {
    expect(newestModelOf("cursor", "composer", listed("cursor", "composer-2.5"))).toBeNull();
    expect(resolveSpecNative("cursor", "newest:composer", listed("cursor", "composer-2.5"))).toBe("");
  });
});
