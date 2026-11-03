// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  claudeSubagentSettings,
  codexSubagentArgs,
  DEFAULT_SUBAGENT_PREF,
  loadSubagentPref,
  saveSubagentPref,
} from "./subagentPrefs";

beforeEach(() => {
  localStorage.clear();
  // The store caches per provider: a fresh save resets each one.
  saveSubagentPref("claude", DEFAULT_SUBAGENT_PREF);
  saveSubagentPref("codex", DEFAULT_SUBAGENT_PREF);
});

// The owner, 2026-11-03: every provider has subagents on/off and their model.
describe("subagent settings per provider", () => {
  it("leaves each CLI as it is by default", () => {
    expect(loadSubagentPref("claude")).toEqual({ enabled: true, model: "" });
    expect(claudeSubagentSettings(loadSubagentPref("claude"))).toEqual({});
    expect(codexSubagentArgs(loadSubagentPref("codex"))).toEqual([]);
  });

  it("turns Claude's subagents off by denying its Agent tool, and sets their model", () => {
    expect(claudeSubagentSettings({ enabled: false, model: "haiku" })).toEqual({ permissions: { deny: ["Agent"] } });
    expect(claudeSubagentSettings({ enabled: true, model: "claude-haiku-5-5" })).toEqual({
      env: { CLAUDE_CODE_SUBAGENT_MODEL: "claude-haiku-5-5" },
    });
  });

  it("turns Codex's subagents off with its feature flag, and sets their model", () => {
    expect(codexSubagentArgs({ enabled: false, model: "" })).toEqual(["-c", "features.multi_agent=false"]);
    expect(codexSubagentArgs({ enabled: true, model: "gpt-5-mini" })).toEqual(["-c", "agents.default_subagent_model=gpt-5-mini"]);
  });

  it("keeps each provider's choice apart and across a reload", () => {
    saveSubagentPref("codex", { enabled: false, model: "" });
    saveSubagentPref("claude", { enabled: true, model: "sonnet" });
    const stored = JSON.parse(localStorage.getItem("watchman.subagents") ?? "{}");
    expect(stored).toEqual({ claude: { enabled: true, model: "sonnet" }, codex: { enabled: false, model: "" } });
    expect(loadSubagentPref("codex").enabled).toBe(false);
    expect(loadSubagentPref("claude").model).toBe("sonnet");
  });

  it("never passes a model a CLI could read as more than one argument", () => {
    saveSubagentPref("codex", { enabled: true, model: "gpt-5 --dangerous" });
    expect(loadSubagentPref("codex").model).toBe("");
    expect(codexSubagentArgs(loadSubagentPref("codex"))).toEqual([]);
  });
});
