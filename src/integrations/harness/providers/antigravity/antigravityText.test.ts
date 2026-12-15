// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { agyModelArg, agyTextArgs, agyUserLine, parseAgyModels, readAgyLine } from "./antigravityText";

// Lines exactly as `agy --output-format=stream-json` printed them on Windows.
const DELTA =
  '{"event":"step_update","step_update":{"conversation_id":"c1","step_index":2,"state":"ACTIVE","step_type":"agent_response","text_delta":"stdin works"}}';
const USER_STEP =
  '{"event":"step_update","step_update":{"conversation_id":"c1","step_index":0,"state":"DONE","step_type":"user_input"}}';
const SUCCESS =
  '{"event":"result","result":{"conversation_id":"c1","status":"SUCCESS","response":"stdin works\\n","duration_seconds":10.8,"num_turns":1}}';
const BAD_MODEL =
  '{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"invalid model selection (--model \\"x\\"): model x is not recognized\\nAvailable models:\\n  Gemini"}}';

describe("agy one-shot chat", () => {
  it("asks for stream-json both ways, never skips permissions", () => {
    expect(agyTextArgs()).toEqual([
      "--input-format=stream-json",
      "--output-format=stream-json",
      "--disable-slash-commands",
    ]);
    // No --effort: agy rejects it for models without effort support.
    expect(agyTextArgs("gemini-3.8-flash-low", { effort: "High" })).toEqual([
      "--input-format=stream-json",
      "--output-format=stream-json",
      "--disable-slash-commands",
      "--model",
      "gemini-3.8-flash-low",
    ]);
    expect(agyTextArgs().join(" ")).not.toContain("dangerously");
  });

  it("refuses a flag-shaped model or an unknown effort rather than passing it on", () => {
    expect(agyTextArgs("--dangerously-skip-permissions", { effort: "ultra" })).toEqual([
      "--input-format=stream-json",
      "--output-format=stream-json",
      "--disable-slash-commands",
    ]);
    expect(agyTextArgs("gemini-4-hydrogen", {}, ["/tmp/watchman-live-vision", "--bad-flag"])).toEqual([
      "--input-format=stream-json",
      "--output-format=stream-json",
      "--disable-slash-commands",
      "--add-dir",
      "/tmp/watchman-live-vision",
      "--model",
      "gemini-4-hydrogen",
    ]);
  });

  it("sends the prompt as one stdin line, newlines and all", () => {
    const line = agyUserLine('Say "hi"\nthen stop');
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({ event: "user", message: { content: 'Say "hi"\nthen stop' } });
  });

  it("reads reply text, success and failure from the stream", () => {
    expect(readAgyLine(DELTA)).toEqual({ kind: "delta", text: "stdin works" });
    expect(readAgyLine(USER_STEP)).toBeNull();
    expect(readAgyLine(SUCCESS)).toEqual({ kind: "done", response: "stdin works\n" });
    expect(readAgyLine(BAD_MODEL)).toEqual({
      kind: "failed",
      message: 'invalid model selection (--model "x"): model x is not recognized',
    });
    expect(readAgyLine('{"event":"result","result":{"status":"CANCELLED"}}')).toEqual({ kind: "cancelled" });
    expect(readAgyLine("not json")).toBeNull();
    expect(readAgyLine('{"event":"init","init":{}}')).toBeNull();
  });

  it("lists models from `agy models`", () => {
    const out = [
      "Fetching available models...",
      "gemini-3.8-flash-high\tGemini 3.8 Flash (High)",
      "claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)",
      "",
    ].join("\r\n");
    expect(parseAgyModels(out)).toEqual([
      {
        id: "antigravity:gemini-3.8-flash-high",
        harness: "antigravity",
        name: "Gemini 3.8 Flash (High)",
        nativeId: "gemini-3.8-flash-high",
      },
      {
        id: "antigravity:claude-sonnet-4-6",
        harness: "antigravity",
        name: "Claude Sonnet 4.6 (Thinking)",
        nativeId: "claude-sonnet-4-6",
      },
    ]);
  });

  it("gives a model agy lists at several levels one Effort choice, and runs the chosen level", () => {
    // `agy models` exactly as agy 1.2.13 printed it on this machine.
    const out = [
      "Fetching available models...",
      "gemini-3.8-flash-high\tGemini 3.8 Flash (High)",
      "gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)",
      "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)",
      "gemini-3.1-pro-high\tGemini 3.1 Pro (High)",
      "gemini-3.1-pro-low\tGemini 3.1 Pro (Low)",
      "claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)",
      "claude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)",
      "gpt-oss-120b-medium\tGPT-OSS 120B (Medium)",
    ].join("\n");
    const models = parseAgyModels(out);

    expect(models.map((m) => [m.id, m.name, m.settings?.[0]?.options.map((o) => o.value) ?? null])).toEqual([
      ["antigravity:gemini-3.8-flash", "Gemini 3.8 Flash", ["high", "medium", "low"]],
      ["antigravity:gemini-3.1-pro", "Gemini 3.1 Pro", ["high", "low"]],
      // agy rejects --effort for these, so they get no Effort choice.
      ["antigravity:claude-sonnet-4-6", "Claude Sonnet 4.6 (Thinking)", null],
      ["antigravity:claude-opus-4-6-thinking", "Claude Opus 4.6 (Thinking)", null],
      // Listed at one level only: nothing to choose, so it stays as agy names it.
      ["antigravity:gpt-oss-120b-medium", "GPT-OSS 120B (Medium)", null],
    ]);
    expect(models[0]!.settings![0]).toMatchObject({ id: "effort", kind: "select", value: "high" });

    // The chosen level goes back into the model id; never an --effort flag.
    expect(agyModelArg("gemini-3.8-flash", { effort: "low" })).toBe("gemini-3.8-flash-low");
    expect(agyModelArg("gemini-3.8-flash", {})).toBe("gemini-3.8-flash-high");
    // A level the model doesn't have falls back to its first listed one.
    expect(agyModelArg("gemini-3.1-pro", { effort: "medium" })).toBe("gemini-3.1-pro-high");
    expect(agyModelArg("claude-sonnet-4-6", { effort: "high" })).toBe("claude-sonnet-4-6");
    expect(agyTextArgs("gemini-3.8-flash", { effort: "medium" })).toContain("gemini-3.8-flash-medium");
  });

  // `agy models` exactly as it printed on the owner's PC on 2026-11-23, after the Gemini account update: Gemini 4 Neon, Argon
  // and Hydrogen with a new xhigh level, and the two Orchestrator models with no level at all. Fails if xhigh is not one of a
  // model's Effort choices, or if an Orchestrator is grouped, renamed or dropped.
  it("reads Gemini 4 and its xhigh level, and lists the Orchestrator models as they are", () => {
    const out = [
      "Fetching available models...",
      "gemini-4-neon-high\tGemini 4 Neon (High)",
      "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
      "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
      "gemini-4-neon-low\tGemini 4 Neon (Low)",
      "gemini-4-argon-medium\tGemini 4 Argon (Medium)",
      "gemini-4-argon-high\tGemini 4 Argon (High)",
      "gemini-4-argon-low\tGemini 4 Argon (Low)",
      "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
      "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)",
      "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
      "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
      "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
      "gemini-pro-orchestrator-g1-pro\tOrchestrator (Argon)",
      "gemini-3.8-flash-high\tGemini 3.8 Flash (High)",
      "gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)",
      "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)",
    ].join("\n");
    const models = parseAgyModels(out);
    const levels = (id: string) => models.find((m) => m.id === id)?.settings?.[0]?.options.map((o) => o.value) ?? null;
    expect(levels("antigravity:gemini-4-neon")).toEqual(["high", "xhigh", "medium", "low"]);
    expect(levels("antigravity:gemini-4-hydrogen")).toEqual(["high", "xhigh", "medium", "low"]);
    expect(levels("antigravity:gemini-4-argon")).toEqual(["medium", "high", "low"]);
    expect(models.find((m) => m.id === "antigravity:gemini-4-neon")?.settings?.[0]?.options.find((o) => o.value === "xhigh")?.label).toBe("XHigh");
    // No xhigh model is left over as a model of its own.
    expect(models.some((m) => m.nativeId?.endsWith("-xhigh"))).toBe(false);
    // The Orchestrators: listed once each, as agy names them, with no Effort choice.
    for (const [id, name] of [["gemini-pro-orchestrator-neon", "Orchestrator (Neon)"], ["gemini-pro-orchestrator-g1-pro", "Orchestrator (Argon)"]]) {
      const model = models.find((m) => m.nativeId === id);
      expect(model?.name, id).toBe(name);
      expect(model?.settings, id).toBeUndefined();
    }
    expect(agyModelArg("gemini-4-neon", { effort: "xhigh" })).toBe("gemini-4-neon-xhigh");
  });
});
