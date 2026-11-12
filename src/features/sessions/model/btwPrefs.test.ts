// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  btwModelChoice,
  btwStartModel,
  defaultBtwChoice,
  loadBtwPref,
  saveBtwPref,
  savedBtwPref,
  withBtwEffort,
} from "./btwPrefs";
import { setHarnessModels, type AgentModel } from "./models";

beforeEach(() => {
  localStorage.clear();
  saveBtwPref("claude", { model: "", effort: "" });
  saveBtwPref("codex", { model: "", effort: "" });
});

const withEffort = (harness: "claude" | "codex", levels: string[]): AgentModel => ({
  id: `${harness}:test`,
  harness,
  name: "Test",
  settings: [{ id: harness === "codex" ? "reasoning" : "effort", label: "Effort", kind: "select", value: "medium", options: levels.map((value) => ({ value, label: value })) }],
});

// The owner, 2026-11-07: /btw gets a setting of its own for Claude and Codex.
describe("the side questions' model", () => {
  // Spec change, owner 2026-11-10: Codex's default is the newest Luna (`newest:luna`), worked out
  // against Codex's own model list, where it was a fixed id; so the list holds a Luna here first.
  it("starts on the settings file's choice when the owner chose none", () => {
    setHarnessModels("codex", [
      { id: "codex-gpt-6-luna", harness: "codex", name: "GPT-6 Luna", nativeId: "gpt-6-luna" },
    ]);
    for (const provider of ["claude", "codex"] as const) {
      const fallback = defaultBtwChoice(provider);
      expect(fallback.model).not.toBe("");
      expect(fallback.effort).not.toBe("");
      expect(loadBtwPref(provider)).toEqual(fallback);
      expect(btwStartModel(provider)).toBe(fallback.model);
    }
  });

  it("takes the owner's own choice over the file, field by field", () => {
    saveBtwPref("claude", { model: "claude-test-model", effort: "" });
    expect(savedBtwPref("claude")).toEqual({ model: "claude-test-model", effort: "" });
    expect(loadBtwPref("claude")).toEqual({ model: "claude-test-model", effort: defaultBtwChoice("claude").effort });
    expect(btwStartModel("claude")).toBe("claude-test-model");
  });

  it("leaves other agents on the turn's own model", () => {
    expect(btwModelChoice("cursor")).toBe(false);
    expect(btwStartModel("cursor")).toBe("");
    expect(btwStartModel(undefined)).toBe("");
  });

  it("never keeps a value a CLI could read as more than one argument", () => {
    saveBtwPref("codex", { model: "gpt --x", effort: "high --y" });
    expect(savedBtwPref("codex")).toEqual({ model: "", effort: "" });
    expect(loadBtwPref("codex")).toEqual(defaultBtwChoice("codex"));
  });

  it("sets its effort on the model's own effort setting, only where the model offers it", () => {
    saveBtwPref("claude", { model: "", effort: "high" });
    saveBtwPref("codex", { model: "", effort: "high" });
    expect(withBtwEffort("claude", withEffort("claude", ["low", "high"]), { fast: "true" })).toEqual({ fast: "true", effort: "high" });
    expect(withBtwEffort("codex", withEffort("codex", ["low", "high"]), {})).toEqual({ reasoning: "high" });
    expect(withBtwEffort("claude", withEffort("claude", ["low", "medium"]), { effort: "low" })).toEqual({ effort: "low" });
    expect(withBtwEffort("cursor", withEffort("claude", ["high"]), {})).toEqual({});
  });
});
