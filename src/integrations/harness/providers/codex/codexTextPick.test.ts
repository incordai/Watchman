// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import { watchman } from "../../../../../src-tauri/memory-engine.json";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
  type AgentModel,
} from "../../../../features/sessions/model/models";
import { readOnlyDefault, textDefault } from "../../../../features/providers/model/subagentPrefs";
import { pickTextEffort, pickTextModel } from "./codexText";

/*
 * The model and effort a Codex text run (titles, commit messages, side questions) starts on:
 * the TEXT tier memory-engine.json names for Codex (`watchman.subagent_defaults.text.codex`: the newest
 * Luna at low effort, the owner, 2026-11-10), not a model id written in code, and not the research
 * tier (`subagent_defaults.read_only.codex`), which stays at high effort for research workers.
 */

const model = (nativeId: string, efforts: string[] | null, value = "medium"): AgentModel => ({
  id: `codex-${nativeId}`,
  harness: "codex",
  name: nativeId,
  nativeId,
  ...(efforts
    ? {
        settings: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            kind: "select" as const,
            value,
            options: efforts.map((effort) => ({ value: effort, label: effort })),
          },
        ],
      }
    : {}),
});

const list = (...models: AgentModel[]) => setHarnessModels("codex", models);

afterEach(() => {
  resetHarnessModelOverlays();
});

describe("the Codex text tier and the research tier", () => {
  it("are two entries of the settings file: text at low effort, research at high", () => {
    expect(watchman.subagent_defaults.text.codex.effort).toBe("low");
    expect(watchman.subagent_defaults.read_only.codex.effort).toBe("high");
    list(model("gpt-6-luna", null));
    expect(textDefault("codex").effort).toBe("low");
    expect(readOnlyDefault("codex").effort).toBe("high");
    // Both name the newest Luna, not a fixed id.
    expect(watchman.subagent_defaults.text.codex.model).toBe("newest:luna");
    expect(watchman.subagent_defaults.read_only.codex.model).toBe("newest:luna");
  });
});

describe("the Codex text model", () => {
  it("is the newest Luna of Codex's list", () => {
    list(model("gpt-5.6-luna", null), model("gpt-6-luna", null), model("gpt-6.1-sol", null));
    expect(pickTextModel()).toBe("gpt-6-luna");
  });

  it("changes when a newer Luna is listed, with no edit", () => {
    list(model("gpt-5.6-luna", null), model("gpt-6-luna", null));
    expect(pickTextModel()).toBe("gpt-6-luna");
    list(model("gpt-5.6-luna", null), model("gpt-6-luna", null), model("gpt-6.1-luna", null));
    expect(pickTextModel()).toBe("gpt-6.1-luna");
  });

  it("is the first model of the list when the list holds no Luna, never an old fixed id", () => {
    list(model("gpt-6.1-sol", null), model("gpt-6-sol", null));
    expect(pickTextModel()).toBe("gpt-6.1-sol");
  });

  it("is the one asked for, ahead of the tier", () => {
    list(model("gpt-6-luna", null));
    expect(pickTextModel(" some-model ")).toBe("some-model");
  });
});

describe("the Codex text effort", () => {
  it("is the text tier's low where the model offers it, though the research tier says high", () => {
    list(model("gpt-6-luna", ["low", "medium", "high"], "high"));
    expect(pickTextEffort("gpt-6-luna")).toBe("low");
  });

  it("is low for a model that lists no levels", () => {
    list(model("gpt-6-luna", null));
    expect(pickTextEffort("gpt-6-luna")).toBe("low");
  });

  it("is the model's own default when it does not offer low", () => {
    list(model("gpt-6-luna", ["medium", "high"], "medium"));
    expect(pickTextEffort("gpt-6-luna")).toBe("medium");
  });

  it("is the first level the model offers when its default is not one of them", () => {
    list(model("gpt-6-luna", ["minimal", "none"], "xhigh"));
    expect(pickTextEffort("gpt-6-luna")).toBe("minimal");
  });

  it("is the one asked for when the model offers it, ahead of the tier", () => {
    list(model("gpt-6-luna", ["low", "high"]));
    expect(pickTextEffort("gpt-6-luna", { reasoningEffort: "high" })).toBe("high");
  });
});
