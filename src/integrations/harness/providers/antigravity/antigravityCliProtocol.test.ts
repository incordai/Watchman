// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import {
  AGY_SLASH_REFUSAL,
  AgyCliTranslator,
  agyCliArgs,
  agyCliConfig,
  agyCliModeArgs,
  agyCliRefusal,
  agyCliPromptText,
  agyToolKind,
  sameAgyCliConfig,
} from "./antigravityCliProtocol";

/*
 * Lines as agy 1.2.13 wrote them in live stream-json runs on Windows
 * (2026-09-29), plus the dashboard's recorded agy 1.2.10 turn; only long
 * scratch paths are shortened.
 */
const CONV = "a75f353c-901a-49bc-86f6-2b6e9f52eeb0";
const step = (s: object) => JSON.stringify({ event: "step_update", step_update: { conversation_id: CONV, ...s } });
const INIT = JSON.stringify({
  event: "init",
  conversation_id: CONV,
  init: { cwd: "D:\\proj", tools: ["view_file"], permission_mode: "request-review" },
});
const READ_TURN = [
  INIT,
  step({ step_index: 0, state: "DONE", step_type: "user_input" }),
  step({ step_index: 1, state: "DONE", step_type: "unknown", duration_seconds: 0 }),
  step({
    step_index: 2,
    state: "DONE",
    step_type: "agent_response",
    usage: { input_tokens: 10953, output_tokens: 394, thinking_tokens: 308, cache_read_tokens: 16291, total_tokens: 11347 },
  }),
  step({ step_index: 15, state: "ACTIVE", step_type: "tool", tool_name: "view_file", tool_info: { name: "view_file", parameters: { AbsolutePath: "D:\\proj\\hello.txt" } } }),
  step({ step_index: 15, state: "DONE", step_type: "tool", tool_name: "view_file", tool_info: { name: "view_file", parameters: { AbsolutePath: "D:\\proj\\hello.txt" }, output: "3 lines, 49 bytes" } }),
  step({ step_index: 17, state: "ACTIVE", step_type: "agent_response", text_delta: "The first word is " }),
  step({ step_index: 17, state: "ACTIVE", step_type: "agent_response", text_delta: "**Pineapples**." }),
  step({ step_index: 17, state: "DONE", step_type: "agent_response", text_delta: "\n" }),
  JSON.stringify({
    event: "result",
    result: {
      conversation_id: CONV,
      status: "SUCCESS",
      response: "The first word is **Pineapples**.\n",
      num_turns: 1,
      usage: { input_tokens: 100310, output_tokens: 2442, thinking_tokens: 1768, cache_read_tokens: 48887, total_tokens: 102752 },
    },
  }),
];

const config = (over: Partial<Parameters<typeof agyCliConfig>[0]> = {}) =>
  agyCliConfig({ cwd: "D:\\proj", model: "antigravity:gemini-3.8-flash-high", runtimeMode: "supervised", ...over });

function readAll(translator: AgyCliTranslator, lines: string[]) {
  return lines.map((line) => translator.read(line));
}

describe("agy CLI launch", () => {
  it("hands agy the project with --add-dir and the validated model", () => {
    expect(agyCliArgs(config())).toEqual([
      "--input-format=stream-json",
      "--output-format=stream-json",
      "--add-dir",
      "D:\\proj",
      "--model",
      "gemini-3.8-flash-high",
    ]);
  });

  it("never passes --disable-slash-commands, so --mode plan keeps working", () => {
    expect(agyCliArgs(config({ intent: "plan" }))).not.toContain("--disable-slash-commands");
  });

  it("maps Watchman's runtime modes onto agy's launch flags", () => {
    expect(agyCliModeArgs("supervised", false)).toEqual([]);
    expect(agyCliModeArgs("auto", false)).toEqual([]);
    expect(agyCliModeArgs("auto-accept-edits", false)).toEqual(["--mode", "accept-edits"]);
    expect(agyCliModeArgs("full-access", false)).toEqual(["--dangerously-skip-permissions"]);
    // Planning: agy's plan mode in its own sandbox (agy 1.5; the owner's Mac, 2026-11-25).
    expect(agyCliModeArgs("full-access", true)).toEqual(["--mode", "plan", "--sandbox"]);
  });

  // SPEC CHANGED (the owner's Mac, 2026-11-25: the orchestrator stopped on agy): planning is no longer refused, it runs in
  // plan mode inside agy's sandbox; Supervised and Auto, which promise to ask before an edit, still are.
  it("refuses only the modes that promise to ask before an edit, and lets agy plan", () => {
    expect(agyCliRefusal("supervised", false)).toMatch("cannot ask before it edits");
    expect(agyCliRefusal("auto", false)).toMatch("cannot ask before it edits");
    expect(agyCliRefusal("full-access", true)).toBeNull();
    expect(agyCliRefusal("auto-accept-edits", true)).toBeNull();
    expect(agyCliRefusal("auto-accept-edits", false)).toBeNull();
    expect(agyCliRefusal("full-access", false)).toBeNull();
    // The orchestrator's lead in a Supervised or Auto session is a planning run (useSubmitSession sends
    // "orchestrate" as "plan"): it starts, in plan mode inside the sandbox, the owner's Mac case of 2026-11-25.
    expect(agyCliRefusal("supervised", true)).toBeNull();
    expect(agyCliRefusal("auto", true)).toBeNull();
    expect(agyCliModeArgs("supervised", true)).toEqual(["--mode", "plan", "--sandbox"]);
    expect(agyCliModeArgs("auto", true)).toEqual(["--mode", "plan", "--sandbox"]);
  });

  it("passes only --model, never --effort, and drops a flag-shaped model", () => {
    // agy rejects --effort for models without effort support; the id names it.
    expect(config({ modelSettings: { effort: "max" } }).modelArgs).toEqual(["--model", "gemini-3.8-flash-high"]);
    expect(config({ model: "antigravity:--dangerously-skip-permissions" }).modelArgs).toEqual([]);
  });

  it("resumes with --conversation, but never a flag-shaped id", () => {
    expect(agyCliArgs(config(), CONV).slice(-2)).toEqual(["--conversation", CONV]);
    expect(agyCliArgs(config(), "--dangerously-skip-permissions")).not.toContain("--conversation");
  });

  it("treats a model, mode, account or folder change as a new launch", () => {
    expect(sameAgyCliConfig(config(), config())).toBe(true);
    expect(sameAgyCliConfig(config(), config({ model: "antigravity:claude-sonnet-4-6" }))).toBe(false);
    expect(sameAgyCliConfig(config(), config({ model: "antigravity:gemini-3.8-flash-low" }))).toBe(false);
    expect(sameAgyCliConfig(config(), config({ runtimeMode: "full-access" }))).toBe(false);
    expect(sameAgyCliConfig(config(), config({ intent: "plan" }))).toBe(false);
    expect(sameAgyCliConfig(config(), config({ cwd: "D:\\other" }))).toBe(false);
    expect(sameAgyCliConfig(config(), config({ providerAccountId: "account-work" }))).toBe(false);
    expect(sameAgyCliConfig(config({ providerAccountId: "default" }), config())).toBe(true);
  });
});

describe("agy CLI prompt", () => {
  it("refuses a slash command, which would end the stream-json session", () => {
    expect(() => agyCliPromptText("/model")).toThrow(AGY_SLASH_REFUSAL);
    expect(() => agyCliPromptText("  /compact")).toThrow(AGY_SLASH_REFUSAL);
    expect(agyCliPromptText("fix a/b")).toBe("fix a/b");
  });

  it("sends attachments as paths agy's own tools can read", () => {
    expect(
      agyCliPromptText("look", [
        { id: "a", name: "a.pdf", mimeType: "application/pdf", kind: "file", size: 1, path: "D:\\a.pdf" },
      ]),
    ).toBe('look\n\nAttached file (read from disk): "D:\\\\a.pdf"');
  });
});

describe("agy CLI translator", () => {
  it("turns a live read turn into Watchman events", () => {
    const translator = new AgyCliTranslator();
    translator.startTurn();
    const reads = readAll(translator, READ_TURN);

    expect(reads[0]).toEqual({ events: [], conversationId: CONV });
    expect(reads.every((read) => read.conversationId === CONV)).toBe(true);
    const events = reads.flatMap((read) => read.events);
    expect(events).toEqual([
      { type: "context", used: 27244 },
      expect.objectContaining({ type: "tool.started", callId: "agy-1-15", kind: "read", status: "in_progress" }),
      expect.objectContaining({
        type: "tool.updated",
        callId: "agy-1-15",
        kind: "read",
        status: "completed",
        detail: "3 lines, 49 bytes",
      }),
      { type: "message.delta", text: "The first word is " },
      { type: "message.delta", text: "**Pineapples**." },
      { type: "message.delta", text: "\n" },
      {
        type: "turn.metrics",
        inputTokens: 100310,
        outputTokens: 2442,
        // Parity row 25: agy's thinking, reported apart from the output, is carried for the turn's price.
        thinkingTokens: 1768,
        cacheReadTokens: 48887,
        cacheHitPercent: (48887 / (100310 + 48887)) * 100,
      },
      { type: "message.completed" },
      { type: "reasoning.completed" },
    ]);
    expect(events[1]).toMatchObject({
      title: expect.stringContaining("hello.txt"),
      preview: { path: "D:\\proj\\hello.txt" },
    });
    expect(reads.at(-1)?.outcome).toEqual({ kind: "done" });
  });

  it("shows the dashboard's recorded edit turn as a command and an edit", () => {
    const translator = new AgyCliTranslator();
    translator.startTurn();
    const events = readAll(translator, [
      step({ step_index: 12, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: 'Copy-Item -Path "note.txt" -Destination "note.txt.bak"' } } }),
      step({ step_index: 12, state: "DONE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: 'Copy-Item -Path "note.txt" -Destination "note.txt.bak"' } } }),
      step({ step_index: 18, state: "ACTIVE", step_type: "tool", tool_name: "replace_file_content", tool_info: { name: "replace_file_content", parameters: { TargetFile: "D:\\proj\\note.txt" } } }),
      step({ step_index: 18, state: "DONE", step_type: "tool", tool_name: "replace_file_content", tool_info: { name: "replace_file_content", parameters: { TargetFile: "D:\\proj\\note.txt" } } }),
    ]).flatMap((read) => read.events);
    expect(events.map((event) => [event.type, "kind" in event ? event.kind : undefined, "status" in event ? event.status : undefined])).toEqual([
      ["tool.started", "execute", "in_progress"],
      ["tool.updated", "execute", "completed"],
      ["tool.started", "edit", "in_progress"],
      ["tool.updated", "edit", "completed"],
    ]);
    // agy's `CommandLine` reaches the shell title like any harness's `command`.
    expect(events[0]).toMatchObject({ title: expect.stringContaining("note.txt") });
    expect(events[2]).toMatchObject({ preview: { path: "D:\\proj\\note.txt" } });
  });

  it("fails a tool step agy ended in ERROR, with its message", () => {
    const translator = new AgyCliTranslator();
    translator.startTurn();
    const [open, failed] = readAll(translator, [
      step({ step_index: 24, state: "ACTIVE", step_type: "tool", tool_name: "view_file", tool_info: { name: "view_file", parameters: { AbsolutePath: "D:\\proj\\out.txt" } } }),
      step({ step_index: 24, state: "ERROR", step_type: "tool", tool_name: "view_file", tool_info: { name: "view_file", parameters: { AbsolutePath: "D:\\proj\\out.txt" }, error: { type: "TOOL_ERROR", message: "file not found" } } }),
    ]);
    expect(open.events).toEqual([expect.objectContaining({ type: "tool.started" })]);
    expect(failed.events).toEqual([
      expect.objectContaining({ type: "tool.updated", callId: "agy-1-24", status: "failed", detail: "file not found" }),
    ]);
  });

  it("opens and settles a tool whose DONE arrives without its ACTIVE", () => {
    const translator = new AgyCliTranslator();
    translator.startTurn();
    const { events } = translator.read(
      step({ step_index: 3, state: "DONE", step_type: "tool", tool_info: { name: "view_file", parameters: { AbsolutePath: "D:\\a.txt" }, output: "ok" } }),
    );
    expect(events.map((event) => event.type)).toEqual(["tool.started", "tool.updated"]);
  });

  it("keeps tool ids apart across turns", () => {
    const translator = new AgyCliTranslator();
    const line = step({ step_index: 3, state: "ACTIVE", step_type: "tool", tool_info: { name: "view_file" } });
    translator.startTurn();
    const first = translator.read(line).events[0];
    translator.startTurn();
    const second = translator.read(line).events[0];
    expect(first).toMatchObject({ type: "tool.started", callId: "agy-1-3" });
    expect(second).toMatchObject({ type: "tool.started", callId: "agy-2-3" });
  });

  it("shows a sub-agent agy starts", () => {
    const translator = new AgyCliTranslator();
    translator.startTurn();
    const { events } = translator.read(
      step({
        step_index: 5,
        state: "ACTIVE",
        step_type: "tool",
        subagent_info: { subagents: [{ type_name: "browser", role: "check the page", conversation_id: "c-sub" }] },
      }),
    );
    expect(events).toEqual([
      expect.objectContaining({ type: "tool.started", callId: "agy-sub-c-sub", status: "in_progress" }),
    ]);
  });

  it("uses the final response when agy streamed no fragments", () => {
    const translator = new AgyCliTranslator();
    translator.startTurn();
    const { events } = translator.read(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "pong\n" } }));
    expect(events).toEqual([
      { type: "message.delta", text: "pong\n" },
      { type: "message.completed" },
      { type: "reasoning.completed" },
    ]);
  });

  it("reports agy's error by its first line, and a cancel as a cancel", () => {
    const translator = new AgyCliTranslator();
    translator.startTurn();
    const failed = translator.read(
      JSON.stringify({
        event: "result",
        result: { conversation_id: "", status: "ERROR", error: 'model x is not recognized\nAvailable models:\n  Gemini' },
      }),
    );
    expect(failed).toEqual({
      events: [{ type: "session.error", message: "Antigravity: model x is not recognized" }],
      outcome: { kind: "failed", message: "model x is not recognized" },
    });
    expect(translator.read(JSON.stringify({ event: "result", result: { status: "CANCELED" } }))).toEqual({
      events: [],
      outcome: { kind: "cancelled" },
    });
    expect(translator.read("not json")).toEqual({ events: [] });
  });

  it("names agy's tools by kind", () => {
    expect(agyToolKind("view_file")).toBe("read");
    expect(agyToolKind("write_to_file")).toBe("edit");
    expect(agyToolKind("run_command")).toBe("execute");
    expect(agyToolKind("grep_search")).toBe("search");
    expect(agyToolKind("call_mcp_tool")).toBe("other");
  });
});
