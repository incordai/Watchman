// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  agySpawnOptions,
  claudeSubagentSettings,
  codexSubagentArgs,
  DEFAULT_SUBAGENT_PREF,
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
  it("leaves each CLI as it is by default", () => {
    expect(loadSubagentPref("claude")).toEqual({ enabled: true, model: "", effort: "" });
    expect(claudeSubagentSettings(loadSubagentPref("claude"))).toEqual({});
    expect(codexSubagentArgs(loadSubagentPref("codex"))).toEqual([]);
    expect(agySpawnOptions(loadSubagentPref("antigravity"))).toEqual([]);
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

  it("never passes a model or effort a CLI could read as more than one argument", () => {
    saveSubagentPref("codex", on("gpt-5 --dangerous", "high --x"));
    expect(loadSubagentPref("codex")).toEqual({ enabled: true, model: "", effort: "" });
    expect(codexSubagentArgs(loadSubagentPref("codex"))).toEqual([]);
  });
});
