// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import { watchman } from "../../../../src-tauri/memory-engine.json";
import {
  MODELS,
  defaultModelId,
  resetHarnessModelOverlays,
  setHarnessModels,
  settingsDefaultModelId,
  type AgentModel,
} from "./models";
import { settingsModelPattern } from "./modelWords";
import { modelsFromCopilotIds } from "../../../integrations/harness/providers/copilot/copilotProtocol";
import { HARNESSES, type HarnessId } from "./session";

/*
 * The model each agent starts on comes from memory-engine.json (`watchman.default_models`,
 * `watchman.preferred_models`), not from ids written in the code: the settings file's value
 * is what resolves, an agent it names none for takes the first model of its live list, and a
 * live list that holds a preferred model beats the named default.
 */

const named = watchman.default_models as Record<string, unknown>;
const listed = (harness: HarnessId, nativeIds: string[]): AgentModel[] =>
  nativeIds.map((nativeId) => ({ id: `${harness}:${nativeId}`, harness, name: nativeId, nativeId }));

afterEach(() => {
  resetHarnessModelOverlays();
});

describe("the default model before a live list is known", () => {
  it("is the settings file's entry for each agent, and nothing for an agent it names none for", () => {
    for (const harness of [...HARNESSES, "local" as const]) {
      const entry = named[harness];
      if (typeof entry === "string" && entry.startsWith("newest:")) {
        // "newest of a family": a seed model of that agent, worked out from its list. An agent whose seed holds none
        // of the family (Copilot: Auto only, its MAI models come from its live list) has none until that list is read.
        const resolved = settingsDefaultModelId(harness);
        const seedHasNone = resolved === "" && harness === "copilot";
        expect(seedHasNone || MODELS.some((model) => model.id === resolved && model.harness === harness), `${harness}: ${resolved}`).toBe(true);
      } else {
        expect(settingsDefaultModelId(harness), harness).toBe(typeof entry === "string" ? entry : "");
      }
      expect(defaultModelId(harness), harness).toBe(settingsDefaultModelId(harness));
    }
    // The agents whose models come only from the agent itself are named none.
    for (const harness of ["codex", "incode", "opencode"] as const) {
      expect(settingsDefaultModelId(harness), harness).toBe("");
    }
    expect(settingsDefaultModelId("claude")).not.toBe("");
  });

  // Claude's coding default is Sonnet 5.5 by its catalogue id (the owner, 2026-11-10: the picker needs one).
  it("is Sonnet 5.5 for Claude while its live list loads", () => {
    expect(named.claude).toBe("claude:sonnet-5-5");
    expect(defaultModelId("claude")).toBe("claude:sonnet-5-5");
  });

  it("is a model the provider's own seed list holds, for every agent the file pins", () => {
    for (const [harness, id] of Object.entries(named)) {
      if (typeof id !== "string" || harness === "$comment" || id.startsWith("newest:")) continue;
      expect(MODELS.some((model) => model.id === id && model.harness === harness), `${harness}: ${id}`).toBe(true);
    }
  });

  it("is listed by the seed lists of the providers, none of which is written in this file", () => {
    expect(MODELS.map((model) => model.harness)).toEqual(
      expect.arrayContaining(["claude", "cursor", "grok", "pi", "omp", "fx", "hermes", "antigravity", "local"]),
    );
    // Codex, Incode and OpenCode list nothing until the agent itself answers.
    expect(MODELS.some((model) => ["codex", "incode", "opencode"].includes(model.harness))).toBe(false);
  });
});

describe("the default model once the agent's live list is known", () => {
  it("is Sonnet 5.5 for Claude when its list holds it, however the list is ordered", () => {
    setHarnessModels("claude", listed("claude", ["claude-opus-5-5", "claude-sonnet-4-6", "claude-sonnet-5", "claude-sonnet-5-5"]));
    expect(defaultModelId("claude")).toBe("claude:claude-sonnet-5-5");
  });

  it("is the next preferred Claude model when an older Claude Code lists no Sonnet 5.5", () => {
    setHarnessModels("claude", listed("claude", ["claude-opus-5", "claude-sonnet-4-6", "claude-sonnet-5"]));
    expect(defaultModelId("claude")).toBe("claude:claude-sonnet-5");
  });

  it("keeps a model the file pins, however many newer ones are listed", () => {
    // cursor names `cursor:composer-2.5` by id, so a newer composer in its list does not replace it.
    setHarnessModels("cursor", listed("cursor", ["composer-2.9", "composer-2.5", "other"]));
    expect(defaultModelId("cursor")).toBe("cursor:composer-2.5");
  });

  it("is the first preferred model in the file's order, not the list's order", () => {
    const [best, second] = watchman.preferred_models.fx as string[];
    setHarnessModels("fx", listed("fx", [second!, "unlisted", best!]));
    expect(defaultModelId("fx")).toBe(`fx:${best}`);
  });

  it("is the named default when the list holds no preferred model but holds that one", () => {
    const id = named.pi as string;
    setHarnessModels("pi", [
      { id: "pi:first", harness: "pi", name: "First", nativeId: "first" },
      { id, harness: "pi", name: "Default", nativeId: "default" },
    ]);
    expect(defaultModelId("pi")).toBe(id);
  });

  it("is the live list's first model for an agent the file names no default for", () => {
    setHarnessModels("codex", listed("codex", ["first-model", "second-model"]));
    expect(defaultModelId("codex")).toBe("codex:first-model");
    setHarnessModels("opencode", listed("opencode", ["x/one", "x/two"]));
    expect(defaultModelId("opencode")).toBe("opencode:x/one");
  });

  it("is the live list's first model when the list holds neither a preferred nor the named model", () => {
    setHarnessModels("claude", listed("claude", ["first-model", "second-model"]));
    expect(defaultModelId("claude")).toBe("claude:first-model");
  });
});

// The owner, 2026-11-23: Copilot's Auto only when the account lists no named model. A new Copilot session starts on the
// stronger of Copilot's own named models when the account's live list has it, and on Auto when it has none. Fails if a paid
// account's session starts on Auto, takes the lighter model, or a free account's session gets a model Copilot refuses.
describe("a new Copilot session's default", () => {
  it("is the stronger of Copilot's own named models when the account lists them", () => {
    setHarnessModels("copilot", modelsFromCopilotIds(["mai-code-2-flash", "gpt-6.2-sol", "mai-code-2"]));
    expect(defaultModelId("copilot")).toBe("copilot:mai-code-2");
  });

  it("is Auto when the account lists none of them, before and after its list is read", () => {
    expect(defaultModelId("copilot")).toBe("copilot:auto");
    setHarnessModels("copilot", modelsFromCopilotIds(["auto"]));
    expect(defaultModelId("copilot")).toBe("copilot:auto");
    setHarnessModels("copilot", modelsFromCopilotIds(["gpt-6.2-sol"]));
    expect(defaultModelId("copilot")).toBe("copilot:auto");
  });
});

describe("the small-model words", () => {
  it("match a model by any word the settings file lists, whatever the case", () => {
    const research = settingsModelPattern("research_small_model_words");
    for (const word of watchman.research_small_model_words) {
      expect(research.test(`Some ${word.toUpperCase()} 9`), word).toBe(true);
    }
    expect(research.test("A Large Model")).toBe(false);
    const background = settingsModelPattern("background_quick_model_words");
    for (const word of watchman.background_quick_model_words) {
      expect(background.test(`some-${word}-model`), word).toBe(true);
    }
  });
});
