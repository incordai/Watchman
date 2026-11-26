// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { SETTINGS_SECTIONS } from "../../settings/model/settings";
import {
  asksAboutThisPage,
  bestMatch,
  problems,
  rank,
  sayHash,
  sentenceAt,
} from "./voiceHelp";
import {
  VOICE_HELP_ENTRIES,
  VOICE_HELP_PAGES,
  VOICE_HELP_SHARED,
  getVoiceHelpPage,
} from "./voiceHelpCatalog";

describe("voiceHelp catalog and validator", () => {
  it("passes every script validation rule with zero problems", () => {
    expect(problems(VOICE_HELP_PAGES, VOICE_HELP_SHARED)).toEqual([]);
  });

  it("covers the composer, every main page, and every single Settings section", () => {
    for (const id of [
      "composer",
      "shell",
      "sessions",
      "chat",
      "spaces",
      "inbox",
      "automations",
      "memory",
      "network",
      "notes",
      "search",
      "workspace-tools",
    ]) {
      const page = getVoiceHelpPage(id);
      expect(page, `missing voice help page "${id}"`).not.toBeNull();
      expect(page?.topics.some((t) => t.page)).toBe(true);
    }

    for (const section of SETTINGS_SECTIONS) {
      const key = `settings/${section.id}`;
      const page = getVoiceHelpPage(key);
      expect(page, `missing voice help for Settings section "${section.id}"`).not.toBeNull();
      expect(page?.topics.some((t) => t.page)).toBe(true);
    }
  });

  it("produces stable FNV-1a hashes and accurate sentence captions", () => {
    const h1 = sayHash("Hello Watchman.");
    const h2 = sayHash("Hello Watchman.");
    const h3 = sayHash("Hello Watchman!", "af_heart", 0.92);
    expect(h1).toBe(h2);
    expect(h1).toHaveLength(8);
    expect(h1).not.toBe(h3);

    const text = "First sentence here. Second sentence follows! Third one ends.";
    expect(sentenceAt(text, 0)).toBe("First sentence here.");
    expect(sentenceAt(text, 0.5)).toBe("Second sentence follows!");
    expect(sentenceAt(text, 1)).toBe("Third one ends.");
  });

  it("detects whole-page questions cleanly", () => {
    expect(asksAboutThisPage("explain this page")).toBe(true);
    expect(asksAboutThisPage("summarize the current section")).toBe(true);
    expect(asksAboutThisPage("what does the red dot mean")).toBe(false);
  });

  it("matches real Watchman questions offline with high accuracy", () => {
    expect(bestMatch("what is the red dot", VOICE_HELP_ENTRIES, "composer")?.topic.id).toBe(
      "composer-cache-dot",
    );
    expect(bestMatch("how do I compact context", VOICE_HELP_ENTRIES, "composer")?.topic.id).toBe(
      "composer-context-meter",
    );
    expect(bestMatch("explain orchestrator mode", VOICE_HELP_ENTRIES, "composer")?.topic.id).toBe(
      "composer-orchestrator",
    );
    expect(
      bestMatch("difference between steer and queue", VOICE_HELP_ENTRIES, "composer")?.topic.id,
    ).toBe("composer-steer-and-queue");
    expect(
      bestMatch("what is heartbeat in agents settings", VOICE_HELP_ENTRIES, "settings/agents")
        ?.topic.id,
    ).toBe("setting-agent-heartbeat");
    expect(
      bestMatch("how do I connect my phone to watchman", VOICE_HELP_ENTRIES, "settings/phones")
        ?.topic.id,
    ).toBe("settings-phones-summary");
  });

  it("ranks current-page matches ahead in near ties", () => {
    const results = rank("explain worktrees", VOICE_HELP_ENTRIES, "settings/worktrees");
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.topic.path).toBe("settings/worktrees");
  });
});
