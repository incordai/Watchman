// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { newTerminalFile, terminalAgentOf } from "../../workspace/model/layout";
import { sortTerminalAgents, type TerminalAgentInfo } from "./terminalAgents";

const agent = (id: string, label: string, installed: boolean): TerminalAgentInfo => ({
  id,
  label,
  command: id,
  installed,
});

describe("sortTerminalAgents", () => {
  it("lists installed agents first, each group by name", () => {
    const sorted = sortTerminalAgents([
      agent("goose", "Goose", false),
      agent("qwen", "Qwen Code", true),
      agent("amp", "Amp", false),
      agent("aider", "Aider", true),
    ]);
    expect(sorted.map((a) => a.id)).toEqual(["aider", "qwen", "amp", "goose"]);
  });
});

describe("an agent terminal tab", () => {
  it("is named for its agent and remembers which one it runs", () => {
    const file = newTerminalFile("/repo", "zsh", undefined, { id: "gemini", label: "Gemini CLI" });
    expect(file).toMatchObject({ path: "Gemini CLI", terminal: true, terminalAgent: "gemini" });
    expect(terminalAgentOf(file)).toEqual({ id: "gemini", label: "Gemini CLI" });
  });

  it("is an ordinary shell without one", () => {
    const file = newTerminalFile("/repo", "zsh");
    expect(file.terminalAgent).toBeUndefined();
    expect(terminalAgentOf(file)).toBeUndefined();
  });
});
