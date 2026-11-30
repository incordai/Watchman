// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: string[] = [];
const spawns: { id: string; args: string[]; cwd: string }[] = [];
const killed: string[] = [];
let onLine: ((line: string) => void) | undefined;

vi.mock("../../core/child", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../core/child")>()),
  resolveIncodeBinary: async () => ({ path: "/fake/incode" }),
  spawnChild: async (id: string, _path: string, args: string[], cwd: string) => {
    spawns.push({ id, args, cwd });
  },
  killChild: async (id: string) => {
    killed.push(id);
  },
  unwatchChild: () => undefined,
  watchChild: (_id: string, line: (value: string) => void) => {
    onLine = line;
  },
  writeChild: async (_id: string, line: string) => {
    sent.push(line);
  },
}));

vi.mock("../../../../platform/tauri/fs", () => ({
  homeDir: async () => "/home/me",
}));

const { runIncodeTextPrompt } = await import("./incodeText");
const {
  respondIncodeApproval,
  respondIncodeQuestion,
  sendIncodeTurn,
  steerIncodeTurn,
  stopIncodeSession,
} = await import("./incode");
import type { HarnessEvent } from "../../core/types";

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
const parse = (): Message[] => sent.map((line) => JSON.parse(line));
const push = (message: unknown) => onLine!(JSON.stringify({ jsonrpc: "2.0", ...(message as object) }));

async function until(predicate: () => boolean, label: string): Promise<void> {
  for (let index = 0; index < 200; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}; sent=${JSON.stringify(parse().map((m) => m.method ?? `reply:${m.id}`))}`);
}

/** The `n`th (0-based) request of `method` the client sent. */
async function request(method: string, n = 0): Promise<Message> {
  const of = () => parse().filter((message) => message.method === method && message.id != null);
  await until(() => of().length > n, `${method} #${n}`);
  return of()[n];
}

async function answer(method: string, result: unknown, n = 0): Promise<Message> {
  const found = await request(method, n);
  push({ id: found.id, result });
  return found;
}

const CONFIG_OPTIONS = [
  {
    id: "agent",
    type: "select",
    currentValue: "antigravity",
    options: [
      { value: "claude-code", name: "Claude Code" },
      { value: "antigravity", name: "Antigravity" },
    ],
  },
  {
    id: "role",
    category: "model",
    type: "select",
    currentValue: "plan",
    options: [
      { value: "plan", name: "Plan" },
      { value: "review", name: "Review" },
    ],
  },
];

/** incode answers set_config_option with every option, the new choice current. */
const chosen = (configId: string, value: string) =>
  CONFIG_OPTIONS.map((option) => (option.id === configId ? { ...option, currentValue: value } : option));

const update = (sessionUpdate: string, rest: object) => ({
  method: "session/update",
  params: { sessionId: "s1", update: { sessionUpdate, ...rest } },
});

describe("incode one-shot text prompt", () => {
  beforeEach(() => {
    sent.length = 0;
    spawns.length = 0;
    killed.length = 0;
    onLine = undefined;
  });

  it("runs read-only in the home directory, picks the agent, denies tools, streams the reply", async () => {
    const deltas: string[] = [];
    const reply = runIncodeTextPrompt({
      cwd: "~",
      model: "claude-code",
      modelSettings: { role: "review" },
      prompt: "Reply with exactly: incode works",
      onEvent: (event) => {
        if (event.type === "message.delta") deltas.push(event.text);
      },
    });

    await answer("initialize", { protocolVersion: 1, authMethods: [] });
    const created = await answer("session/new", { sessionId: "s1", configOptions: CONFIG_OPTIONS });
    expect(created.params).toEqual({ cwd: "/home/me", mcpServers: [] });
    expect(spawns[0]).toMatchObject({ args: ["--acp", "-p", "read-only"], cwd: "/home/me" });

    const agent = await answer("session/set_config_option", { configOptions: CONFIG_OPTIONS });
    expect(agent.params).toEqual({ sessionId: "s1", configId: "agent", value: "claude-code" });
    const role = await answer("session/set_config_option", { configOptions: CONFIG_OPTIONS }, 1);
    expect(role.params).toEqual({ sessionId: "s1", configId: "role", value: "review" });

    const promptRequest = await request("session/prompt");
    expect(promptRequest.params).toEqual({
      sessionId: "s1",
      prompt: [{ type: "text", text: "Reply with exactly: incode works" }],
    });
    push({
      id: 900,
      method: "session/request_permission",
      params: {
        sessionId: "s1",
        toolCall: { toolCallId: "t1", title: "write file" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    push(update("agent_thought_chunk", { content: { type: "text", text: "hmm" } }));
    push(update("agent_message_chunk", { content: { type: "text", text: "incode works" } }));
    push(update("agent_message_chunk", { content: { type: "text", text: "\n" } }));
    push({ id: promptRequest.id, result: { stopReason: "end_turn" } });

    await expect(reply).resolves.toBe("incode works");
    expect(deltas).toEqual(["incode works", "\n"]);
    const denial = parse().find((message) => message.id === 900 && message.method == null);
    expect(denial?.result).toEqual({ outcome: { outcome: "selected", optionId: "reject" } });
    expect(killed).toContain(spawns[0].id);
  });

  it("times out and still kills the child", async () => {
    const reply = runIncodeTextPrompt({ cwd: "/repo", prompt: "hi", timeoutMs: 30 });
    await expect(reply).rejects.toThrow("timed out");
    expect(killed).toContain(spawns[0].id);
  });
});

describe("incode live session", () => {
  beforeEach(() => {
    sent.length = 0;
    spawns.length = 0;
    killed.length = 0;
    onLine = undefined;
  });

  // The owner's Mac, 2026-11-27: every Incode model picked in a chat with no project failed "Invalid params": "`cwd`
  // must be an absolute path, got `~`". The session opens, and the process starts, in the home folder written out.
  it("opens a chat's session in the home folder written out, never as ~", async () => {
    const turn = sendIncodeTurn({
      sessionId: "incode-live-home",
      cwd: "~",
      model: "incode:antigravity",
      runtimeMode: "supervised",
      text: "hi",
      onEvent: () => undefined,
    });
    await answer("initialize", { protocolVersion: 1 });
    const created = await answer("session/new", {
      sessionId: "s-home",
      modes: { currentModeId: "workspace-write" },
      configOptions: CONFIG_OPTIONS,
    });
    expect(created.params).toEqual({ cwd: "/home/me", mcpServers: [] });
    expect(spawns[0].cwd).toBe("/home/me");
    await answer("session/prompt", { stopReason: "end_turn" });
    await turn;
    await stopIncodeSession("incode-live-home");
  });

  it("spawns in the turn's mode, applies agent and mode, and surfaces approvals", async () => {
    const events: HarnessEvent[] = [];
    const turn = sendIncodeTurn({
      sessionId: "incode-live-1",
      cwd: "/repo",
      model: "incode:claude-code",
      runtimeMode: "supervised",
      text: "fix the bug",
      onEvent: (event) => events.push(event),
    });

    await answer("initialize", { protocolVersion: 1 });
    await answer("session/new", {
      sessionId: "s1",
      modes: { currentModeId: "workspace-write" },
      configOptions: CONFIG_OPTIONS,
    });
    expect(spawns[0].args).toEqual(["--acp", "-p", "workspace-write"]);
    const agent = await answer("session/set_config_option", {
      configOptions: chosen("agent", "claude-code"),
    });
    expect(agent.params).toEqual({ sessionId: "s1", configId: "agent", value: "claude-code" });
    const promptRequest = await request("session/prompt");
    // The spawned mode already matches, so no set_mode is sent.
    expect(parse().some((message) => message.method === "session/set_mode")).toBe(false);

    push({
      id: 901,
      method: "session/request_permission",
      params: {
        sessionId: "s1",
        toolCall: { toolCallId: "t1", title: "edit src/a.ts", kind: "edit" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    await until(() => events.some((e) => e.type === "approval.requested"), "approval");
    expect(events).toContainEqual(expect.objectContaining({ type: "approval.requested", requestId: 901 }));
    respondIncodeApproval("incode-live-1", 901, "allow");
    await until(() => parse().some((m) => m.id === 901), "approval reply");
    expect(parse().find((m) => m.id === 901)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });

    push(update("agent_message_chunk", { content: { type: "text", text: "done" } }));
    push({ id: promptRequest.id, result: { stopReason: "end_turn" } });
    await turn;
    expect(events).toContainEqual({ type: "session.providerBound", providerSessionId: "s1" });
    expect(events).toContainEqual({ type: "message.delta", text: "done" });
    expect(events).toContainEqual({ type: "message.completed" });

    // A planning turn on the same session narrows the mode to read-only.
    const plan = sendIncodeTurn({
      sessionId: "incode-live-1",
      cwd: "/repo",
      model: "incode:claude-code",
      runtimeMode: "supervised",
      intent: "plan",
      text: "plan it",
      onEvent: (event) => events.push(event),
    });
    const setMode = await answer("session/set_mode", {});
    expect(setMode.params).toEqual({ sessionId: "s1", modeId: "read-only" });
    // The agent is already current, so it is not set again.
    expect(parse().filter((m) => m.method === "session/set_config_option")).toHaveLength(1);
    await answer("session/prompt", { stopReason: "end_turn" }, 1);
    await plan;
    // Only one child: the second turn reused the live session.
    expect(spawns).toHaveLength(1);
    await stopIncodeSession("incode-live-1");
    expect(killed).toContain("incode-live-1");
  });

  it("renders _incord/ask_user_question and question_asked updates as cards and supports mid-turn steering", async () => {
    const events: HarnessEvent[] = [];
    const turn = sendIncodeTurn({
      sessionId: "incode-live-card",
      cwd: "/repo",
      model: "incode:claude-code",
      runtimeMode: "supervised",
      text: "plan the docs",
      onEvent: (event) => events.push(event),
    });

    await answer("initialize", { protocolVersion: 1 });
    await answer("session/new", {
      sessionId: "s-card",
      modes: { currentModeId: "workspace-write" },
      configOptions: CONFIG_OPTIONS,
    });
    await answer("session/set_config_option", {
      configOptions: chosen("agent", "claude-code"),
    });
    const promptRequest = await request("session/prompt");

    push({
      id: "incode-1",
      method: "_incord/ask_user_question",
      params: {
        sessionId: "s-card",
        questions: [
          {
            id: "q0",
            prompt: "Ready to write the four docs?",
            options: [
              { id: "q0_opt0", label: "Go (Recommended)", description: "Start now" },
              { id: "q0_opt1", label: "Talk more", description: "Adjust plan" },
            ],
          },
        ],
      },
    });
    await until(() => events.some((e) => e.type === "question.asked"), "question card");
    const asked = events.find((e) => e.type === "question.asked");
    expect(asked?.type).toBe("question.asked");
    const assignedId = asked?.type === "question.asked" ? asked.requestId : NaN;
    expect(Number.isFinite(assignedId)).toBe(true);

    await steerIncodeTurn({
      sessionId: "incode-live-card",
      text: "also update README",
    });
    const steerNote = parse().find((m) => m.method === "_incord/steer");
    expect(steerNote?.params).toEqual({
      sessionId: "s-card",
      prompt: [{ type: "text", text: "also update README" }],
    });

    respondIncodeQuestion("incode-live-card", assignedId!, {
      kind: "answered",
      answers: { q0: ["q0_opt0"] },
    });
    await until(() => parse().some((m) => m.id === "incode-1"), "question reply");
    expect(parse().find((m) => m.id === "incode-1")?.result).toEqual({
      outcome: "accepted",
      answers: {
        "Ready to write the four docs?": "Go (Recommended)",
      },
    });

    push({
      method: "session/update",
      params: {
        sessionId: "s-card",
        update: {
          sessionUpdate: "question_asked",
          answerAsMessage: true,
          questions: [
            {
              id: "q_async",
              prompt: "Next phase?",
              options: [{ id: "o1", label: "Go" }],
            },
          ],
        },
      },
    });
    push({ id: promptRequest.id, result: { stopReason: "end_turn" } });
    await turn;

    const asyncCard = events.filter((e) => e.type === "question.asked")[1];
    expect(asyncCard).toMatchObject({
      type: "question.asked",
      answerAsMessage: true,
    });
    await stopIncodeSession("incode-live-card");
  });
});
