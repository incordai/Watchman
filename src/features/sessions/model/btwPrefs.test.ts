// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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

/*
 * PARITY ROW 7 (2026-11-17): Antigravity has a side questions' model of its own, like Claude and Codex: the
 * settings file's newest Hydrogen at low effort, which agy takes as the model id's `-low` variant.
 */
describe("Antigravity's side questions", () => {
  const model = (base: string): AgentModel => ({
    id: `antigravity:${base}`,
    harness: "antigravity",
    name: base,
    nativeId: base,
    settings: [{ id: "effort", label: "Reasoning", kind: "select", value: "high", options: ["high", "medium", "low"].map((value) => ({ value, label: value })) }],
  });

  // Fails if agy has no btw model choice, or its default is not the newest Hydrogen at low effort.
  it("start on the newest Hydrogen at low effort, and the owner's choice wins", async () => {
    const { BTW_PROVIDERS } = await import("./btwPrefs");
    expect(BTW_PROVIDERS).toContain("antigravity");
    expect(btwModelChoice("antigravity")).toBe(true);
    saveBtwPref("antigravity", { model: "", effort: "" });
    setHarnessModels("antigravity", [model("gemini-3.8-hydrogen"), model("gemini-4-hydrogen")]);
    expect(defaultBtwChoice("antigravity")).toEqual({ model: "gemini-4-hydrogen", effort: "low" });
    expect(btwStartModel("antigravity")).toBe("gemini-4-hydrogen");
    expect(withBtwEffort("antigravity", model("gemini-4-hydrogen"), {})).toEqual({ effort: "low" });
    saveBtwPref("antigravity", { model: "gemini-3.8-hydrogen", effort: "medium" });
    expect(btwStartModel("antigravity")).toBe("gemini-3.8-hydrogen");
    expect(withBtwEffort("antigravity", model("gemini-3.8-hydrogen"), {})).toEqual({ effort: "medium" });
  });

  // Fails if Incode has no side-question choice (the owner, 2026-11-27: every agent's models, the API services' too, which
  // Incode's list holds), or if with nothing chosen it does not ask on the turn's own model.
  it("lets Incode keep a side-question model, any of its list, and asks on the turn's own model by default", async () => {
    const { BTW_PROVIDERS } = await import("./btwPrefs");
    expect(BTW_PROVIDERS).toContain("incode");
    expect(btwModelChoice("incode")).toBe(true);
    saveBtwPref("incode", { model: "", effort: "" });
    expect(defaultBtwChoice("incode")).toEqual({ model: "", effort: "" });
    expect(btwStartModel("incode"), "nothing chosen: the turn's own model").toBe("");
    saveBtwPref("incode", { model: "zai::glm-5.3", effort: "low" });
    expect(btwStartModel("incode")).toBe("zai::glm-5.3");
  });
});
