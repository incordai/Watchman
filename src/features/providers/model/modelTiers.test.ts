// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { watchman } from "../../../../src-tauri/memory-engine.json";
import { defaultBtwChoice, loadBtwPref, saveBtwPref } from "../../sessions/model/btwPrefs";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
  type AgentModel,
} from "../../sessions/model/models";
import type { HarnessId } from "../../sessions/model/session";
import {
  DEFAULT_SUBAGENT_PREF,
  defaultSubagentChoice,
  loadSubagentPref,
  readOnlyDefault,
  saveSubagentPref,
  textDefault,
} from "./subagentPrefs";

/*
 * The sub-agent, research, side-question and short-text models are each the NEWEST of a family (the
 * owner, 2026-11-10), named in memory-engine.json as a plain string: Claude's own family alias, which its
 * CLI resolves to its newest, or `newest:<family>`, which Watchman resolves against the agent's live
 * model list when it is read. A newer member therefore changes the pick with no edit, a pinned id is
 * kept, and a family the list does not hold gives "" (the CLI's own default), never an old id.
 */

const list = (harness: HarnessId, ...nativeIds: string[]) =>
  setHarnessModels(
    harness,
    nativeIds.map((nativeId): AgentModel => ({ id: `${harness}:${nativeId}`, harness, name: nativeId, nativeId })),
  );

beforeEach(() => {
  localStorage.clear();
  saveSubagentPref("codex", DEFAULT_SUBAGENT_PREF);
  saveBtwPref("codex", { model: "", effort: "" });
});

afterEach(() => {
  resetHarnessModelOverlays();
});

describe("what the settings file says", () => {
  it("is a plain string for every model, never an object (the engine reads the same entries)", () => {
    const entries = [
      watchman.subagent_defaults.claude,
      watchman.subagent_defaults.codex,
      watchman.subagent_defaults.read_only.claude,
      watchman.subagent_defaults.read_only.codex,
      watchman.btw_defaults.claude,
      watchman.btw_defaults.codex,
      watchman.subagent_defaults.text.codex,
    ];
    for (const entry of entries) {
      expect(typeof entry.model, JSON.stringify(entry)).toBe("string");
      expect(typeof entry.effort, JSON.stringify(entry)).toBe("string");
    }
    expect(watchman.subagent_defaults.claude.model).toBe("sonnet");
    expect(watchman.subagent_defaults.read_only.claude.model).toBe("haiku");
    expect(watchman.subagent_defaults.codex.model).toBe("newest:sol");
    expect(watchman.subagent_defaults.read_only.codex.model).toBe("newest:luna");
    expect(watchman.subagent_defaults.text.codex).toMatchObject({ model: "newest:luna", effort: "low" });
    // /btw is a side chat, not coding: low effort (the owner, 2026-11-11; it was high).
    expect([watchman.btw_defaults.claude.effort, watchman.btw_defaults.codex.effort]).toEqual(["low", "low"]);
    const fallback = watchman.title_model_default.fallback;
    expect([fallback.claude, fallback.codex, fallback.antigravity]).toEqual(["haiku", "newest:luna", "newest:hydrogen"]);
  });
});

describe("the sub-agents' default", () => {
  it("is Claude's own family alias, for the CLI to resolve to its newest, and the newest Sol for Codex", () => {
    list("codex", "gpt-5.6-sol", "gpt-6-sol", "gpt-6.1-sol", "gpt-6-luna");
    expect(defaultSubagentChoice("claude")).toEqual({ model: "sonnet", effort: "high" });
    expect(defaultSubagentChoice("codex")).toEqual({ model: "gpt-6.1-sol", effort: "high" });
  });

  it("changes with Codex's list: a newer Sol is picked up, and none listed leaves the CLI's own default", () => {
    list("codex", "gpt-6.1-sol");
    expect(defaultSubagentChoice("codex").model).toBe("gpt-6.1-sol");
    list("codex", "gpt-6.1-sol", "gpt-6.2-sol");
    expect(defaultSubagentChoice("codex").model).toBe("gpt-6.2-sol");
    list("codex", "gpt-6-luna");
    expect(defaultSubagentChoice("codex").model).toBe("");
  });

  it("follows the list for what a session starts with, but not over the owner's own choice", () => {
    list("codex", "gpt-6.1-sol");
    expect(loadSubagentPref("codex").model).toBe("gpt-6.1-sol");
    list("codex", "gpt-6.1-sol", "gpt-6.2-sol");
    expect(loadSubagentPref("codex").model).toBe("gpt-6.2-sol");
    saveSubagentPref("codex", { enabled: true, model: "gpt-5.5-pinned", effort: "" });
    list("codex", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.3-sol");
    expect(loadSubagentPref("codex").model).toBe("gpt-5.5-pinned");
  });
});

describe("the research tier", () => {
  it("is Claude's Haiku alias and the newest Luna for Codex, at high effort", () => {
    list("codex", "gpt-5.6-luna", "gpt-6-luna");
    expect(readOnlyDefault("claude")).toEqual({ model: "haiku", effort: "high" });
    expect(readOnlyDefault("codex")).toEqual({ model: "gpt-6-luna", effort: "high" });
    list("codex", "gpt-5.6-luna", "gpt-6-luna", "gpt-6.1-luna");
    expect(readOnlyDefault("codex").model).toBe("gpt-6.1-luna");
  });
});

describe("the short-text tier", () => {
  it("is the newest Luna at LOW effort, apart from the research tier's high", () => {
    list("codex", "gpt-6-luna", "gpt-6.1-luna");
    expect(textDefault("codex")).toEqual({ model: "gpt-6.1-luna", effort: "low" });
    expect(readOnlyDefault("codex").effort).toBe("high");
    // SPEC CHANGED 2026-11-13: Claude's short-text tier is Haiku at low effort, named in
    // subagent_defaults.text.claude (the owner, 2026-11-11: titles never at medium or high) and read by
    // claudeText.ts pickTextModel and textRunSettings; the test still expected "" (the CLI's own default).
    expect(textDefault("claude")).toEqual({ model: "haiku", effort: "low" });
  });
});

describe("a side question's default", () => {
  it("is the newest Luna for Codex and the Haiku alias for Claude, following the list", () => {
    list("codex", "gpt-6-luna");
    // SPEC CHANGED 2026-11-13: a side question runs at LOW effort (btw_defaults, the owner, 2026-11-11:
    // "/btw is only normal chat, not coding"; it was high). The first test in this file already
    // expects low for both agents.
    expect(defaultBtwChoice("claude")).toEqual({ model: "haiku", effort: "low" });
    expect(defaultBtwChoice("codex")).toEqual({ model: "gpt-6-luna", effort: "low" });
    expect(loadBtwPref("codex").model).toBe("gpt-6-luna");
    list("codex", "gpt-6-luna", "gpt-6.1-luna");
    expect(loadBtwPref("codex").model).toBe("gpt-6.1-luna");
  });

  it("keeps the owner's own choice over any newer member", () => {
    saveBtwPref("codex", { model: "gpt-5.5-pinned", effort: "" });
    list("codex", "gpt-6-luna", "gpt-6.1-luna");
    expect(loadBtwPref("codex").model).toBe("gpt-5.5-pinned");
  });
});
