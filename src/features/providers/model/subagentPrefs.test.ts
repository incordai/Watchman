// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { setHarnessModels } from "../../sessions/model/models";
import {
  agySpawnOptions,
  claudeSubagentSettings,
  codexSubagentArgs,
  DEFAULT_SUBAGENT_PREF,
  defaultSubagentChoice,
  loadSubagentPref,
  saveSubagentPref,
  subagentModelChoice,
} from "./subagentPrefs";

beforeEach(() => {
  localStorage.clear();
  // The store caches per provider: a fresh save resets each one.
  saveSubagentPref("claude", DEFAULT_SUBAGENT_PREF);
  saveSubagentPref("codex", DEFAULT_SUBAGENT_PREF);
  saveSubagentPref("antigravity", DEFAULT_SUBAGENT_PREF);
});

const on = (model = "", effort = "") => ({ enabled: true, model, effort });
const off = { enabled: false, model: "", effort: "" };

// The owner, 2026-11-03: every provider has subagents on/off, their model and their effort.
describe("subagent settings per provider", () => {
  // The owner, 2026-11-07: with nothing chosen, sub-agents run on the settings file's defaults.
  // Spec change, owner 2026-11-10: Codex's sub-agent default is the newest Sol (`newest:sol`), worked
  // out against Codex's own model list, where it was a fixed id; so the list holds a Sol here first.
  it("gives each provider the settings file's default when nothing is chosen", () => {
    setHarnessModels("codex", [
      { id: "codex-gpt-6.1-sol", harness: "codex", name: "GPT-6.1 Sol", nativeId: "gpt-6.1-sol" },
    ]);
    saveSubagentPref("codex", DEFAULT_SUBAGENT_PREF);
    const claude = defaultSubagentChoice("claude");
    const codex = defaultSubagentChoice("codex");
    expect(claude.model).not.toBe("");
    expect(codex.model).not.toBe("");
    expect(loadSubagentPref("claude")).toEqual({ enabled: true, ...claude });
    expect(claudeSubagentSettings(loadSubagentPref("claude"))).toEqual({
      env: { CLAUDE_CODE_SUBAGENT_MODEL: claude.model, CLAUDE_CODE_SUBAGENT_EFFORT: claude.effort },
    });
    expect(codexSubagentArgs(loadSubagentPref("codex"))).toEqual([
      "-c",
      `agents.default_subagent_model=${codex.model}`,
      "-c",
      `agents.default_subagent_reasoning_effort=${codex.effort}`,
    ]);
    // agy's sub-agents run on the session's model: nothing of their own.
    expect(defaultSubagentChoice("antigravity")).toEqual({ model: "", effort: "" });
    expect(agySpawnOptions(loadSubagentPref("antigravity"))).toEqual([]);
  });

  it("an owner's own choice wins over the default", () => {
    saveSubagentPref("claude", { enabled: true, model: "claude-haiku-5-5", effort: "low" });
    expect(loadSubagentPref("claude")).toEqual({ enabled: true, model: "claude-haiku-5-5", effort: "low" });
  });

  it("turns Claude's subagents off by denying its Agent tool, and sets their model and effort", () => {
    expect(claudeSubagentSettings({ ...off, model: "haiku", effort: "low" })).toEqual({ permissions: { deny: ["Agent"] } });
    expect(claudeSubagentSettings(on("claude-haiku-5-5"))).toEqual({
      env: { CLAUDE_CODE_SUBAGENT_MODEL: "claude-haiku-5-5" },
    });
    expect(claudeSubagentSettings(on("", "low"))).toEqual({ env: { CLAUDE_CODE_SUBAGENT_EFFORT: "low" } });
    expect(claudeSubagentSettings(on("sonnet", "high"))).toEqual({
      env: { CLAUDE_CODE_SUBAGENT_MODEL: "sonnet", CLAUDE_CODE_SUBAGENT_EFFORT: "high" },
    });
  });

  it("turns Codex's subagents off with its feature flag, and sets their model and effort", () => {
    expect(codexSubagentArgs(off)).toEqual(["-c", "features.multi_agent=false"]);
    expect(codexSubagentArgs(on("gpt-5-mini"))).toEqual(["-c", "agents.default_subagent_model=gpt-5-mini"]);
    expect(codexSubagentArgs(on("gpt-5-mini", "medium"))).toEqual([
      "-c",
      "agents.default_subagent_model=gpt-5-mini",
      "-c",
      "agents.default_subagent_reasoning_effort=medium",
    ]);
  });

  it("turns Antigravity's subagents off on its process, and offers no model or effort of their own", () => {
    expect(agySpawnOptions(off)).toEqual([{ subagentsOff: true }]);
    expect(agySpawnOptions(on())).toEqual([]);
    expect(subagentModelChoice("antigravity")).toBe(false);
    expect(subagentModelChoice("claude")).toBe(true);
  });

  it("keeps each provider's choice apart and across a reload", () => {
    saveSubagentPref("codex", off);
    saveSubagentPref("claude", on("sonnet", "high"));
    saveSubagentPref("antigravity", off);
    const stored = JSON.parse(localStorage.getItem("watchman.subagents") ?? "{}");
    expect(stored).toEqual({
      claude: { enabled: true, model: "sonnet", effort: "high" },
      codex: off,
      antigravity: off,
    });
    expect(loadSubagentPref("codex").enabled).toBe(false);
    expect(loadSubagentPref("claude")).toEqual({ enabled: true, model: "sonnet", effort: "high" });
  });

  // A rejected value falls back to the settings file's default (the owner, 2026-11-07), never to the unsafe text.
  it("never passes a model or effort a CLI could read as more than one argument", () => {
    saveSubagentPref("codex", on("gpt-5 --dangerous", "high --x"));
    const codex = defaultSubagentChoice("codex");
    expect(loadSubagentPref("codex")).toEqual({ enabled: true, ...codex });
    const args = codexSubagentArgs(loadSubagentPref("codex"));
    expect(args.join(" ")).not.toContain("--dangerous");
    expect(args.join(" ")).not.toContain("--x");
    expect(args).toEqual(["-c", `agents.default_subagent_model=${codex.model}`, "-c", `agents.default_subagent_reasoning_effort=${codex.effort}`]);
  });
});
