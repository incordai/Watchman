// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  buildThreadTitlePrompt,
  engineTitleUpdate,
  parseGeneratedSessionTitle,
  shouldGenerateSessionTitle,
} from "./sessionTitle";
import { formatSessionTitle, type SessionMemoryLink } from "./session";

describe("the engine's title wins over Watchman's placeholder (the owner, 2026-10-24)", () => {
  const link: SessionMemoryLink = { project: "watchman", topics: [], sessions: ["agent-1"], at: 1 };
  const local = { title: formatSessionTitle("claude", "fix the relay pacer please"), harness: "claude" as const, memoryLink: link };

  it("replaces the first-prompt or generated title with the engine's, and remembers it", () => {
    expect(engineTitleUpdate(local, "  Relay pacer starvation ")).toEqual({
      title: formatSessionTitle("claude", "Relay pacer starvation"),
      memoryLink: { ...link, engineTitle: "Relay pacer starvation" },
    });
  });

  it("follows a newer engine title, but never over the owner's name", () => {
    const applied = { ...local, title: formatSessionTitle("claude", "Relay pacer"), memoryLink: { ...link, engineTitle: "Relay pacer" } };
    expect(engineTitleUpdate(applied, "Relay pacer")).toBeNull();
    expect(engineTitleUpdate(applied, "Relay pacer fix")?.title).toBe(formatSessionTitle("claude", "Relay pacer fix"));
    expect(engineTitleUpdate({ ...local, memoryLink: { ...link, ownerTitle: true } }, "Relay pacer")).toBeNull();
    // Renamed after the engine titled it: the rename stands.
    expect(engineTitleUpdate({ ...applied, title: formatSessionTitle("claude", "My name") }, "Relay pacer fix")).toBeNull();
  });

  it("keeps the local title while the engine has none, or the session no memory link", () => {
    expect(engineTitleUpdate(local, "   ")).toBeNull();
    expect(engineTitleUpdate({ ...local, memoryLink: undefined }, "Relay pacer")).toBeNull();
  });
});

describe("session title metadata", () => {
  it("asks the title pass for one optional work item", () => {
    expect(buildThreadTitlePrompt("Fix PR #42")).toContain(
      "title and workItem",
    );
  });

  it("accepts a referenced PR number", () => {
    expect(
      parseGeneratedSessionTitle(
        '{"title":"Fix session links","workItem":{"kind":"pr","number":42}}',
        "Please fix PR #42",
      ),
    ).toEqual({
      title: "Fix session links",
      workItem: { kind: "pr", number: 42 },
    });
  });

  it("drops a model-invented number without losing the title", () => {
    expect(
      parseGeneratedSessionTitle(
        '{"title":"Fix session links","workItem":{"kind":"issue","number":99}}',
        "Please fix the session links",
      ),
    ).toEqual({ title: "Fix session links", workItem: null });
  });

  it("keeps compatibility with a bare generated title", () => {
    expect(parseGeneratedSessionTitle("Fix session links", "anything")).toEqual(
      { title: "Fix session links", workItem: null },
    );
  });

  it("can refresh a generated title for an event added to an existing session", () => {
    expect(shouldGenerateSessionTitle(false, false, true)).toBe(true);
    expect(shouldGenerateSessionTitle(false, false)).toBe(false);
    expect(shouldGenerateSessionTitle(true, true)).toBe(true);
  });
});
