// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// GitHub Copilot CLI over ACP (copilotProtocol.ts), from what Copilot CLI 1.0.114 printed and answered (2026-11-19).
import { describe, expect, it } from "vitest";
import {
  COPILOT_AUTH_HELP,
  copilotArgs,
  copilotEffortArg,
  copilotModeId,
  copilotModes,
  copilotSessionId,
  copilotStderrAuthError,
  modelsFromCopilotConfigHelp,
} from "./copilotProtocol";

/** The `model` part of `copilot help config`, as Copilot CLI 1.0.114 printed it (shortened), and the key after it. */
const CONFIG_HELP = [
  "  `logLevel`: How much to log.",
  "  `model`: AI model to use for Copilot CLI, including custom and local models; can be changed with /model command or --model flag option. Refer to `copilot help providers`.",
  '    - "claude-sonnet-5.5"',
  '    - "claude-opus-5.5"',
  '    - "gpt-6.2-sol"',
  '    - "gemini-3.8-flash"',
  '    - "grok-4.7"',
  '    - "mai-code-1.1-flash"',
  "",
  "  `modelProviderId`: Provider owning the selected model.",
  '    - "not-a-model"',
].join("\n");

describe("Copilot's model list", () => {
  it("is read from `copilot help config`: Auto first, then every listed model in its order, each with the effort select", () => {
    const models = modelsFromCopilotConfigHelp(CONFIG_HELP);
    expect(models.map((m) => m.nativeId)).toEqual([
      "auto",
      "claude-sonnet-5.5",
      "claude-opus-5.5",
      "gpt-6.2-sol",
      "gemini-3.8-flash",
      "grok-4.7",
      "mai-code-1.1-flash",
    ]);
    expect(models.every((m) => m.harness === "copilot" && m.id === `copilot:${m.nativeId}`)).toBe(true);
    const sonnet = models[1]!;
    expect(sonnet.name).toBe("Claude Sonnet 5.5");
    expect(sonnet.provider).toEqual({ id: "claude", name: "Anthropic" });
    expect(models[3]!.name).toBe("GPT 6.2 Sol");
    expect(sonnet.settings?.[0]?.options.map((o) => o.value)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    // A model whose company it does not know has no group, and Auto has no effort of its own.
    expect(models[6]!.provider).toBeUndefined();
    expect(models[0]!.settings).toBeUndefined();
  });

  it("gives nothing when the text names no model, so the seed list stands", () => {
    expect(modelsFromCopilotConfigHelp("")).toEqual([]);
    expect(modelsFromCopilotConfigHelp("  `model`: AI model\n  `effortLevel`: effort")).toEqual([]);
  });
});

describe("starting Copilot", () => {
  it("speaks ACP, with the model and effort the turn asks for, and Copilot's own choice when it asks for none", () => {
    expect(copilotArgs("claude-opus-5.5", "high")).toEqual(["--acp", "--model", "claude-opus-5.5", "--reasoning-effort", "high"]);
    expect(copilotArgs("auto", null)).toEqual(["--acp"]);
    expect(copilotArgs("", null)).toEqual(["--acp"]);
  });

  it("starts with an effort only when it is one Copilot takes", () => {
    expect(copilotEffortArg({ effort: "xhigh" })).toBe("xhigh");
    expect(copilotEffortArg({ effort: "turbo" })).toBeNull();
    expect(copilotEffortArg(undefined)).toBeNull();
  });

  it("plans in Copilot's plan mode and works in its agent mode, never its autopilot, as its session names them", () => {
    // The ids are taken from the session's own answer (session/new, Copilot CLI 1.0.114), never written in the code.
    const base = "acp:session-modes";
    const setup = { modes: { availableModes: [{ id: `${base}#agent` }, { id: `${base}#plan` }, { id: `${base}#autopilot` }] } };
    const modes = copilotModes(setup);
    expect(modes).toHaveLength(3);
    expect(copilotModeId(true, modes)).toBe(`${base}#plan`);
    expect(copilotModeId(false, modes)).toBe(`${base}#agent`);
    expect(copilotModeId(true, ["agent", "plan"])).toBe("plan");
    expect(copilotModeId(true, [])).toBeNull();
    expect(copilotModes({})).toEqual([]);
  });

  it("reads the session id session/new returned", () => {
    expect(copilotSessionId({ sessionId: "e87491b6-8de9-4361-a6f5-c6432f28fe1d" })).toBe("e87491b6-8de9-4361-a6f5-c6432f28fe1d");
    expect(copilotSessionId({})).toBeUndefined();
  });

  it("raises a sign-in failure with how to sign in, and nothing for ordinary logging", () => {
    expect(copilotStderrAuthError("Error: not logged in")).toBe(`Error: not logged in\n\n${COPILOT_AUTH_HELP}`);
    expect(copilotStderrAuthError("loading 3 plugins")).toBeNull();
    expect(copilotStderrAuthError("")).toBeNull();
  });
});
