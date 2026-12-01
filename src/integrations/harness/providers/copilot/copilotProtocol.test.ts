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
  copilotTextArgs,
  modelsFromCopilotIds,
} from "./copilotProtocol";

describe("Copilot's model list", () => {
  // The owner's plan, as Copilot itself listed it (session.auto_mode_resolved availableModels, 2026-11-20).
  it("is the models the account can use, Auto first, each with the effort select", () => {
    const models = modelsFromCopilotIds(["mai-code-2-flash", "mai-code-2"]);
    expect(models.map((m) => m.nativeId)).toEqual(["auto", "mai-code-2-flash", "mai-code-2"]);
    expect(models.every((m) => m.harness === "copilot" && m.id === `copilot:${m.nativeId}`)).toBe(true);
    expect(models[1]!.name).toBe("MAI Code 2 Flash");
    expect(models[1]!.settings?.[0]?.options.map((o) => o.value)).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(models[0]!.settings).toBeUndefined();
  });

  // The owner, 2026-11-19: every model the account offers stays choosable; only the default is Copilot's own.
  it("lists every model the account offers, other companies' too", () => {
    expect(modelsFromCopilotIds(["gpt-6.2-sol", "mai-code-2-flash"]).map((m) => m.nativeId)).toEqual(["auto", "gpt-6.2-sol", "mai-code-2-flash"]);
  });

  it("gives nothing before Copilot has said, so the seed list stands, and never lists Auto twice or a bad id", () => {
    expect(modelsFromCopilotIds([])).toEqual([]);
    expect(modelsFromCopilotIds(["auto", "bad id; rm"])).toEqual([]);
    expect(modelsFromCopilotIds(["mai-code-2-flash", "mai-code-2-flash"]).map((m) => m.nativeId)).toEqual(["auto", "mai-code-2-flash"]);
  });
});

describe("starting Copilot", () => {
  it("speaks ACP, with the model and effort the turn asks for, and Copilot's own choice when it asks for none", () => {
    expect(copilotArgs("claude-opus-5.5", "high")).toEqual(["--acp", "--model", "claude-opus-5.5", "--reasoning-effort", "high"]);
    expect(copilotArgs("auto", null)).toEqual(["--acp"]);
    expect(copilotArgs("", null)).toEqual(["--acp"]);
  });

  // Copilot CLI 1.0.114 refuses an effort on Auto, and runs Auto when no model is named (measured 2026-11-20).
  it("gives an effort only with a named model", () => {
    expect(copilotArgs("auto", "high")).toEqual(["--acp"]);
    expect(copilotArgs("", "low")).toEqual(["--acp"]);
    expect(copilotArgs("default", "high")).toEqual(["--acp"]);
  });

  it("disables tools, builtin MCPs, and custom instructions on isolated one-shot text prompts", () => {
    expect(copilotTextArgs("auto", null)).toEqual([
      "--acp",
      "--available-tools=",
      "--deny-tool=shell",
      "--deny-tool=write",
      "--disable-builtin-mcps",
      "--no-custom-instructions",
      "--no-ask-user",
      "--no-auto-update",
    ]);
    expect(copilotTextArgs("mai-code-2-flash", "high")).toEqual([
      "--acp",
      "--model",
      "mai-code-2-flash",
      "--reasoning-effort",
      "high",
      "--available-tools=",
      "--deny-tool=shell",
      "--deny-tool=write",
      "--disable-builtin-mcps",
      "--no-custom-instructions",
      "--no-ask-user",
      "--no-auto-update",
    ]);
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
