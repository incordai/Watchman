// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../core/child", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/child")>()),
  killChild: vi.fn(),
  resolveClaudeBinary: vi.fn(),
  spawnChild: vi.fn(),
  unwatchChild: vi.fn(),
  watchChild: vi.fn(),
  writeChild: vi.fn(),
}));

import { watchman } from "../../../../../src-tauri/memory-engine.json";
import * as child from "../../core/child";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
  type AgentModel,
} from "../../../../features/sessions/model/models";
import { textDefault } from "../../../../features/providers/model/subagentPrefs";
import { generateClaudeSessionTitle } from "./claudeTitle";
import { pickTextModel, textRunSettings } from "./claudeText";
import { titleFallbackTarget } from "../../core/textHarness";

/*
 * The effort Watchman's own Claude helpers (a session title, a commit message) run at: the text tier
 * memory-engine.json names for Claude (`watchman.subagent_defaults.text.claude`: Haiku at LOW, the
 * owner, 2026-11-11: titles never at medium or high), not the CLI's own default and not the
 * research tier (`read_only.claude`, high).
 */

const model = (nativeId: string, efforts: string[] | null): AgentModel => ({
  id: nativeId,
  harness: "claude",
  name: nativeId,
  nativeId,
  ...(efforts
    ? {
        settings: [
          {
            id: "effort",
            label: "Reasoning",
            kind: "select" as const,
            value: "high",
            options: efforts.map((effort) => ({ value: effort, label: effort })),
          },
        ],
      }
    : {}),
});

const list = (...models: AgentModel[]) => setHarnessModels("claude", models);

afterEach(() => {
  resetHarnessModelOverlays();
  vi.mocked(child.spawnChild).mockReset();
});

describe("the Claude text tier", () => {
  it("is Haiku at low in the settings file, while research stays at high", () => {
    expect(watchman.subagent_defaults.text.claude).toEqual({ model: "haiku", effort: "low" });
    expect(watchman.subagent_defaults.read_only.claude.effort).toBe("high");
    expect(textDefault("claude").effort).toBe("low");
  });
});

describe("textRunSettings", () => {
  it("gives a helper run low where the model offers it", () => {
    list(model("claude-haiku-5-5", ["low", "medium", "high"]));
    expect(textRunSettings("claude-haiku-5-5", undefined, true)).toEqual({ effort: "low" });
  });

  it("gives no effort to a model that has no effort setting", () => {
    list(model("claude-haiku-4-5", null));
    expect(textRunSettings("claude-haiku-4-5", undefined, true)).toBeUndefined();
  });

  it("keeps an effort the caller asked for", () => {
    list(model("claude-haiku-5-5", ["low", "high"]));
    expect(textRunSettings("claude-haiku-5-5", { effort: "high" }, true)).toEqual({ effort: "high" });
  });

  it("leaves a run with tools (a side question, a chat reply) as it was", () => {
    list(model("claude-haiku-5-5", ["low", "high"]));
    expect(textRunSettings("claude-haiku-5-5", undefined, false)).toBeUndefined();
  });
});

describe("the Claude text model", () => {
  it("is the settings file's text tier for Claude, never a model written in code", () => {
    list(model("claude-haiku-4-5", null), model("claude-haiku-5-5", ["low", "high"]));
    expect(pickTextModel()).toBe(textDefault("claude").model);
    expect(pickTextModel()).toBe(watchman.subagent_defaults.text.claude.model);
    expect(pickTextModel(" claude-sonnet-5-5 "), "the one asked for wins").toBe("claude-sonnet-5-5");
  });

  it("reads a family alias as the newest of that family in the live list (5.5 over 4.5, any order), so it gets low", () => {
    const family = watchman.subagent_defaults.text.claude.model;
    // 4.5 offers no effort setting and is listed first: were it read, the run would get no effort.
    list(model(`claude-${family}-4-5`, null), model(`claude-${family}-5-5`, ["low", "medium", "high"]));
    expect(textRunSettings(family, undefined, true)).toEqual({ effort: "low" });
    list(model(`claude-${family}-5-5`, null), model(`claude-${family}-4-5`, ["low"]));
    expect(textRunSettings(family, undefined, true), "the newest has no effort setting: none").toBeUndefined();
  });
});

describe("a Claude session title", () => {
  it("starts the CLI on the model the title fallback names, with --effort low", async () => {
    // The model is what `titleFallbackTarget` hands a Claude title, read from the settings file.
    const target = titleFallbackTarget("claude");
    const family = String(target.model);
    // The old one first in the list, as a live list may give it, and offering no effort.
    list(model(`claude-${family}-4-5`, null), model(`claude-${family}-5-5`, ["low", "medium", "high"]));
    let onLine: (line: string) => void = () => {};
    let args: string[] = [];
    vi.mocked(child.resolveClaudeBinary).mockResolvedValue({ path: "claude" } as never);
    vi.mocked(child.watchChild).mockImplementation(((_id: string, line: (l: string) => void) => {
      onLine = line;
    }) as never);
    vi.mocked(child.spawnChild).mockImplementation((async (_id: string, _bin: string, given: string[]) => {
      args = given;
      onLine(JSON.stringify({ type: "system", subtype: "init" }));
    }) as never);
    vi.mocked(child.writeChild).mockImplementation((async () => {
      onLine(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Dark Mode Toggle", session_id: "s1" }));
    }) as never);
    vi.mocked(child.killChild).mockResolvedValue(undefined as never);

    await generateClaudeSessionTitle({ sessionId: "s1", cwd: "C:/chat", message: "add a dark mode toggle", model: target.model });
    const at = args.indexOf("--effort");
    expect(at).toBeGreaterThan(-1);
    expect(args[at + 1]).toBe("low");
    // The alias goes to the CLI as written: the CLI resolves it to the newest of the family.
    expect(args[args.indexOf("--model") + 1]).toBe(family);
  });
});
