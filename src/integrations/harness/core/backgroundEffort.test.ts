// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
  type ModelSetting,
} from "../../../features/sessions/model/models";
import {
  loadBackgroundEfforts,
  saveBackgroundEffortFor,
  saveBackgroundModelFor,
  savedBackgroundEffort,
} from "../../../features/settings/model/backgroundModel";
import { parseAgyModels } from "../providers/antigravity/antigravityText";
import { agyTextArgs } from "../providers/antigravity/antigravityText";
import { textSettings } from "../providers/claude/claudeText";
import { pickTextEffort } from "../providers/codex/codexText";
import { copilotArgs, copilotEffortArg, modelsFromCopilotIds } from "../providers/copilot/copilotProtocol";
import { localEffortField } from "../providers/local/localText";
import {
  backgroundEffortFor,
  backgroundEffortLevels,
  backgroundModelSettings,
  lowestEffort,
} from "./backgroundEffort";

/*
 * THE EFFORT OF A BACKGROUND JOB (owner 2026-11-20: every model setting has a model AND an effort, and every background
 * job defaults to the LOWEST effort its CLI takes; Local: low is no thinking; Copilot's Auto takes none): saved per CLI
 * beside the model, an old value with no effort loads as the lowest, and the effort reaches each CLI as that CLI takes it.
 */

const select = (id: string, values: string[], value = values[values.length - 1]!): ModelSetting => ({
  id,
  label: "Effort",
  kind: "select",
  value,
  options: values.map((option) => ({ value: option, label: option })),
});

beforeEach(() => {
  localStorage.clear();
  setHarnessModels("claude", [
    { id: "claude:haiku", nativeId: "haiku", name: "Haiku", harness: "claude", settings: [select("effort", ["low", "medium", "high", "max", "ultrathink"])] },
    { id: "claude:opus", nativeId: "opus", name: "Opus", harness: "claude", settings: [select("effort", ["low", "medium", "high", "max", "ultrathink"])] },
  ]);
  setHarnessModels("codex", [
    { id: "codex:gpt-6-luna", nativeId: "gpt-6-luna", name: "Luna", harness: "codex", settings: [select("reasoningEffort", ["high", "medium", "low"])] },
    { id: "codex:gpt-6-sol", nativeId: "gpt-6-sol", name: "Sol", harness: "codex", settings: [select("reasoningEffort", ["minimal", "low", "medium", "high", "xhigh"])] },
  ]);
  setHarnessModels(
    "antigravity",
    parseAgyModels(
      [
        "gemini-3.8-flash-high\tGemini 3.8 Flash (High)",
        "gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)",
        "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)",
      ].join("\n"),
    ),
  );
  setHarnessModels("copilot", modelsFromCopilotIds(["gpt-6.2-sol"]));
  setHarnessModels("local", [{ id: "local:incord-mini", nativeId: "incord-mini", name: "Incord Mini", harness: "local" }]);
});

afterEach(() => {
  resetHarnessModelOverlays();
  localStorage.clear();
});

describe("the lowest effort", () => {
  it("is the one with the least thinking, whatever order the CLI lists its levels in", () => {
    expect(lowestEffort(["high", "medium", "low"])).toBe("low");
    expect(lowestEffort(["xhigh", "minimal", "high"])).toBe("minimal");
    expect(lowestEffort(["max", "ultrathink"])).toBe("max");
    expect(lowestEffort([])).toBeNull();
  });
});

describe("a background job's default effort is LOW on every CLI", () => {
  it("is low for Claude, Codex, Antigravity and Local, with a model chosen or not", () => {
    expect(backgroundModelSettings("claude", "claude:opus")).toEqual({ effort: "low" });
    expect(backgroundModelSettings("claude")).toEqual({ effort: "low" });
    expect(backgroundModelSettings("codex", "codex:gpt-6-sol")).toEqual({ reasoningEffort: "minimal" });
    expect(backgroundModelSettings("codex", "codex:gpt-6-luna")).toEqual({ reasoningEffort: "low" });
    expect(backgroundModelSettings("antigravity", "antigravity:gemini-3.8-flash")).toEqual({ effort: "low" });
    expect(backgroundModelSettings("local")).toEqual({ effort: "low" });
  });

  it("is none for Copilot's Auto, which takes no effort, and low for a named Copilot model", () => {
    expect(backgroundModelSettings("copilot")).toBeUndefined();
    expect(backgroundModelSettings("copilot", "copilot:auto")).toBeUndefined();
    expect(backgroundEffortLevels("copilot", "copilot:auto")).toEqual([]);
    expect(backgroundModelSettings("copilot", "copilot:gpt-6.2-sol")).toEqual({ effort: "low" });
  });

  it("is none for Incode, which routes by role and has no effort level", () => {
    setHarnessModels("incode", [{ id: "incode:agent", nativeId: "agent", name: "Agent", harness: "incode" }]);
    expect(backgroundModelSettings("incode", "incode:agent")).toBeUndefined();
  });
});

describe("the effort saved per CLI beside the model", () => {
  it("is kept for each CLI on its own and read back", () => {
    saveBackgroundEffortFor("claude", "high");
    saveBackgroundEffortFor("codex", "medium");
    saveBackgroundEffortFor("local", "high");
    expect(loadBackgroundEfforts()).toEqual({ claude: "high", codex: "medium", local: "high" });
    expect(backgroundModelSettings("claude", "claude:haiku")).toEqual({ effort: "high" });
    expect(backgroundModelSettings("codex", "codex:gpt-6-luna")).toEqual({ reasoningEffort: "medium" });
    expect(backgroundModelSettings("local")).toEqual({ effort: "high" });
    // A CLI with none saved still runs at its lowest.
    expect(backgroundModelSettings("antigravity", "antigravity:gemini-3.8-flash")).toEqual({ effort: "low" });
    saveBackgroundEffortFor("claude", null);
    expect(savedBackgroundEffort("claude")).toBeUndefined();
    expect(backgroundModelSettings("claude", "claude:haiku")).toEqual({ effort: "low" });
  });

  it("loads a value saved before effort existed (a model alone) as the lowest effort", () => {
    // The old shape: `watchman.backgroundModels` holds the model; there is no effort key at all.
    localStorage.setItem("watchman.backgroundModels", JSON.stringify({ claude: "claude:opus", codex: "codex:gpt-6-sol" }));
    expect(loadBackgroundEfforts()).toEqual({});
    expect(backgroundModelSettings("claude", "claude:opus")).toEqual({ effort: "low" });
    expect(backgroundModelSettings("codex", "codex:gpt-6-sol")).toEqual({ reasoningEffort: "minimal" });
    // The model choice itself still loads.
    saveBackgroundModelFor("claude", "claude:haiku");
    expect(backgroundEffortFor("claude", "claude:haiku")).toBe("low");
  });

  it("is not trusted when it is not a plain word, or the model no longer offers it", () => {
    localStorage.setItem("watchman.backgroundEfforts", JSON.stringify({ claude: "--dangerous", codex: "ultra", copilot: 4 }));
    expect(loadBackgroundEfforts()).toEqual({ codex: "ultra" });
    expect(backgroundEffortFor("codex", "codex:gpt-6-sol")).toBe("minimal");
    expect(backgroundEffortFor("claude", "claude:haiku", "xhigh")).toBe("low");
  });
});

describe("the effort reaches each CLI the way that CLI takes it", () => {
  it("Claude: the `effort` setting of the text run", () => {
    const low = textSettings("haiku", backgroundModelSettings("claude", "claude:haiku"));
    expect(low.promptEffort).toBe("low");
    saveBackgroundEffortFor("claude", "max");
    expect(textSettings("haiku", backgroundModelSettings("claude", "claude:haiku")).promptEffort).toBe("max");
  });

  it("Codex: `reasoningEffort`, picked by the text run", () => {
    expect(pickTextEffort("gpt-6-luna", backgroundModelSettings("codex", "codex:gpt-6-luna"))).toBe("low");
    saveBackgroundEffortFor("codex", "high");
    expect(pickTextEffort("gpt-6-luna", backgroundModelSettings("codex", "codex:gpt-6-luna"))).toBe("high");
  });

  it("Antigravity: folded into the --model id as its effort suffix", () => {
    const low = agyTextArgs("gemini-3.8-flash", backgroundModelSettings("antigravity", "antigravity:gemini-3.8-flash"));
    expect(low.slice(-2)).toEqual(["--model", "gemini-3.8-flash-low"]);
    saveBackgroundEffortFor("antigravity", "high");
    const high = agyTextArgs("gemini-3.8-flash", backgroundModelSettings("antigravity", "antigravity:gemini-3.8-flash"));
    expect(high.slice(-2)).toEqual(["--model", "gemini-3.8-flash-high"]);
  });

  it("Copilot: --reasoning-effort only with a named model, never on Auto", () => {
    const named = copilotArgs("gpt-6.2-sol", copilotEffortArg(backgroundModelSettings("copilot", "copilot:gpt-6.2-sol")));
    expect(named).toEqual(["--acp", "--model", "gpt-6.2-sol", "--reasoning-effort", "low"]);
    // Auto: no effort setting is made, and one saved is never sent.
    saveBackgroundEffortFor("copilot", "high");
    expect(copilotArgs("auto", copilotEffortArg(backgroundModelSettings("copilot", "copilot:auto")))).toEqual(["--acp"]);
    expect(copilotArgs("", copilotEffortArg(backgroundModelSettings("copilot")))).toEqual(["--acp"]);
  });

  it("Local: low, medium or high, as the request's reasoning effort", () => {
    expect(localEffortField({ modelSettings: backgroundModelSettings("local") })).toEqual({ reasoning_effort: "low" });
    saveBackgroundEffortFor("local", "high");
    expect(localEffortField({ modelSettings: backgroundModelSettings("local") })).toEqual({ reasoning_effort: "high" });
    expect(localEffortField({})).toEqual({});
  });
});
