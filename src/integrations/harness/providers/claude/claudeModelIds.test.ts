// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { findModel, nativeModelId, resolveModel } from "../../../../features/sessions/model/models";
import {
  aliasModelFor,
  comparableNativeId,
  hasExactVersions,
  keepsUnknownVersion,
  launchNativeId,
  unknownKeyNativeId,
} from "../../core/modelIds";

/*
 * Claude's model id conventions, which lived in core `models.ts` and now live here
 * (`claudeModelIds.ts`), reached through `core/modelIds.ts`: core holds no Claude rule, a provider
 * with no rules keeps its ids as they are.
 */

describe("Claude's id conventions, asked through the core hook", () => {
  it("puts the claude- prefix ahead of a digit-bearing slug only", () => {
    expect(launchNativeId("claude", "opus-5-5")).toBe("claude-opus-5-5");
    expect(launchNativeId("claude", "claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(launchNativeId("claude", "opus")).toBe("opus");
    expect(launchNativeId("claude", "")).toBe("");
  });

  it("compares a native id with and without the prefix as one", () => {
    expect(comparableNativeId("claude", "claude-opus-5-5")).toBe("opus-5-5");
    expect(comparableNativeId("claude", "opus-5-5")).toBe("opus-5-5");
  });

  it("keeps a moving family alias as a model of its own, from the settings file's list", () => {
    expect(aliasModelFor("claude", "sonnet")).toEqual({
      id: "claude:sonnet",
      harness: "claude",
      name: "Claude Sonnet",
      nativeId: "sonnet",
    });
    expect(aliasModelFor("claude", "opus")?.nativeId).toBe("opus");
    expect(aliasModelFor("claude", "claude-opus-5-5")).toBeNull();
  });

  it("keeps a saved concrete version, and reads a dotted picker key as the CLI's hyphens", () => {
    expect(keepsUnknownVersion("claude", "claude:opus-9-9")).toBe(true);
    expect(keepsUnknownVersion("claude", "claude:opus")).toBe(false);
    expect(unknownKeyNativeId("claude", "opus-4.8")).toBe("claude-opus-4-8");
    expect(hasExactVersions("claude")).toBe(true);
  });

  it("changes nothing for a provider with no rules of its own", () => {
    expect(launchNativeId("cursor", "composer-2.5")).toBe("composer-2.5");
    expect(comparableNativeId("cursor", "claude-sonnet-4-6")).toBe("claude-sonnet-4-6");
    expect(aliasModelFor("cursor", "opus")).toBeNull();
    expect(keepsUnknownVersion("cursor", "cursor:composer-9")).toBe(false);
    expect(unknownKeyNativeId("cursor", "composer-2.5")).toBe("composer-2.5");
    expect(hasExactVersions("cursor")).toBe(false);
  });
});

describe("the core catalogue through those rules", () => {
  it("launches a Claude model by its prefixed id, from a key the picker wrote", () => {
    expect(nativeModelId("claude:opus-5-5")).toBe("claude-opus-5-5");
    expect(nativeModelId("claude:opus-4.8")).toBe("claude-opus-4-8");
    expect(nativeModelId("cursor:composer-2.5")).toBe("composer-2.5");
  });

  it("keeps a saved alias as an alias and a saved unknown version as asked", () => {
    expect(resolveModel("claude", "claude:opus").nativeId).toBe("opus");
    const kept = resolveModel("claude", "claude:opus-9-9");
    expect(kept.id).toBe("claude:opus-9-9");
    expect(kept.nativeId).toBe("claude-opus-9-9");
    expect(findModel("claude:opus-9-9")).toBeUndefined();
  });
});
