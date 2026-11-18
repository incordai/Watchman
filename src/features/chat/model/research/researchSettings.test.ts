// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_RESEARCH_SETTINGS,
  loadResearchSettings,
  parseResearchSettings,
  pickedResearchModel,
  RESEARCH_SETTINGS_KEY,
  saveResearchSettings,
} from "./researchSettings";
import { stageLabel, stageWanted } from "./stage";

beforeEach(() => localStorage.clear());

describe("Settings › Research", () => {
  it("starts with every source on, default depth, a 30-day window and automatic models", () => {
    expect(loadResearchSettings()).toEqual(DEFAULT_RESEARCH_SETTINGS);
    expect(DEFAULT_RESEARCH_SETTINGS.windowDays).toBe(30);
    expect(pickedResearchModel(DEFAULT_RESEARCH_SETTINGS, "claude")).toBeNull();
  });

  it("keeps what was saved and puts anything unreadable back to its default", () => {
    saveResearchSettings({
      ...DEFAULT_RESEARCH_SETTINGS,
      models: { claude: "claude:opus-5", codex: "auto" },
      sources: { ...DEFAULT_RESEARCH_SETTINGS.sources, youtube: false },
      depth: "deep",
      windowDays: 7,
    });
    const saved = loadResearchSettings();
    expect(saved).toMatchObject({ depth: "deep", windowDays: 7, sources: { youtube: false, reddit: true } });
    expect(pickedResearchModel(saved, "claude")).toBe("claude:opus-5");
    expect(pickedResearchModel(saved, "codex")).toBeNull();
    localStorage.setItem(RESEARCH_SETTINGS_KEY, JSON.stringify({ windowDays: 45, depth: "huge", sources: { reddit: "no" } }));
    expect(loadResearchSettings()).toEqual(DEFAULT_RESEARCH_SETTINGS);
    localStorage.setItem(RESEARCH_SETTINGS_KEY, "{not json");
    expect(loadResearchSettings()).toEqual(DEFAULT_RESEARCH_SETTINGS);
    expect(parseResearchSettings({ windowDays: 90 }).windowDays).toBe(90);
  });

  it("names the stage by its sources and window, and skips it with every source off", () => {
    expect(stageLabel({ ...DEFAULT_RESEARCH_SETTINGS, windowDays: 14 })).toBe(
      "Last 14 days on Web, Reddit, Hacker News, YouTube, Polymarket, GitHub",
    );
    const none = Object.fromEntries(Object.keys(DEFAULT_RESEARCH_SETTINGS.sources).map((k) => [k, false]));
    expect(stageWanted({ settings: { ...DEFAULT_RESEARCH_SETTINGS, sources: none as typeof DEFAULT_RESEARCH_SETTINGS.sources } })).toBe(false);
    expect(stageWanted(undefined)).toBe(false);
  });
});
