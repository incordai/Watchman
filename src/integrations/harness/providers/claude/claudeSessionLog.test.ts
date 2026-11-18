// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyHarnessEvent } from "../../core/apply";
import { newSession } from "../../../../features/sessions/model/session";
import type { HarnessEvent, PromptPart } from "../../core/types";

/*
 * The Claude stream through the real line handler (`claude.ts` handleLine): what the window
 * does with a chat's lines, and what it asks the desktop to log of them. The full log itself
 * is written in Rust where the output is read (`src-tauri/src/session_events.rs`), and has its
 * own tests there; these cover this side of it.
 */

type Spawn = {
  args: string[];
  options?: { eventLog?: { agent: string; providerSessionId?: string } };
};

const sent: string[] = [];
/** The origin each line was written with, in step with `sent`. */
const origins: unknown[] = [];
const spawned: Spawn[] = [];
let onLine: ((line: string) => void) | undefined;

vi.mock("../../../../shared/appLog", () => ({ appLog: vi.fn() }));

vi.mock("../../core/child", () => ({
  resolveClaudeBinary: async () => ({ path: "/fake/claude" }),
  spawnChild: async (
    _id: string,
    _path: string,
    args: string[],
    _cwd: string,
    _account: unknown,
    _provider: unknown,
    options?: Spawn["options"],
  ) => {
    spawned.push({ args, options });
  },
  killChild: async () => undefined,
  spawnWasCancelled: () => false,
  unwatchChild: () => undefined,
  watchChild: (_id: string, line: (l: string) => void) => {
    onLine = line;
  },
  writeChild: async (_id: string, line: string, origin?: unknown) => {
    sent.push(line);
    origins.push(origin);
  },
}));

const {
  respondClaudeApproval,
  respondClaudeQuestion,
  sendClaudeTurn,
  setClaudeBinaryResolver,
  stopClaudeSession,
  __claudeTestReset,
} = await import("./claude");

const SESSION = "sess_log";

function emit(rec: Record<string, unknown>) {
  onLine!(JSON.stringify({ session_id: SESSION, ...rec }));
}

const users = () =>
  sent.filter((line) => (JSON.parse(line) as { type?: string }).type === "user");

async function waitFor(pred: () => boolean, label: string) {
  for (let i = 0; i < 200; i++) {
    if (pred()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

/** Sends one turn and answers the start-up handshake, like the live tests do. */
async function startTurn(
  events: HarnessEvent[],
  text: string,
  promptParts?: PromptPart[],
) {
  const before = users().length;
  const turn = sendClaudeTurn({
    sessionId: "s1",
    cwd: "/repo",
    model: "claude:claude-test-model",
    modelSettings: {},
    runtimeMode: "supervised",
    text,
    attachments: [],
    ...(promptParts ? { promptParts } : {}),
    onEvent: (event) => events.push(event),
  });
  if (before === 0) {
    await waitFor(
      () => sent.some((line) => line.includes('"subtype":"initialize"')),
      "the initialize request",
    );
    emit({ type: "system", subtype: "init" });
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: "watchman_1" },
    });
  }
  await waitFor(() => users().length > before, `the prompt of "${text}"`);
  // Wrapped: an async function that returned the turn's own promise would wait for the turn
  // to end, which needs the result this test has not yet sent.
  return { turn };
}

beforeEach(() => {
  sent.length = 0;
  origins.length = 0;
  spawned.length = 0;
  onLine = undefined;
  setClaudeBinaryResolver(async () => ({ path: "/fake/claude" }));
  __claudeTestReset();
});

afterEach(async () => {
  await stopClaudeSession("s1");
  __claudeTestReset();
});

describe("a chat's agent is logged", () => {
  it("asks the desktop to log the stream under the id the agent was started with", async () => {
    const events: HarnessEvent[] = [];
    const { turn } = await startTurn(events, "list the files");
    emit({ type: "result", subtype: "success" });
    await turn;

    expect(spawned).toHaveLength(1);
    const { args, options } = spawned[0];
    const id = args[args.indexOf("--session-id") + 1];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(options?.eventLog).toEqual({ agent: "claude", providerSessionId: id });
  });
});

describe("who wrote the prompt is sent with it", () => {
  const userIndex = () =>
    sent.findIndex((line) => (JSON.parse(line) as { type?: string }).type === "user");

  /**
   * The desktop logs the prompt as the owner's only on the strength of this mark.
   * FAILS if the parts do not reach the write, or an unmarked turn carries any.
   */
  it("reaches the write for a marked turn and is absent for an unmarked one", async () => {
    const parts: PromptPart[] = [
      { origin: "automated:memory_packet", text: "<incord_memory>x</incord_memory>\n\n" },
      { origin: "owner", text: "fix the build" },
    ];
    const marked: HarnessEvent[] = [];
    const { turn: turn1 } = await startTurn(marked,"<incord_memory>x</incord_memory>\n\nfix the build", parts);
    expect(origins[userIndex()]).toEqual(parts);
    emit({ type: "result", subtype: "success" });
    await turn1;

    const unmarked: HarnessEvent[] = [];
    const { turn: turn2 } = await startTurn(unmarked, "go on");
    const second = sent.map((line, index) => ({ line, index })).filter(({ line }) => (JSON.parse(line) as { type?: string }).type === "user")[1];
    expect(origins[second.index]).toBeUndefined();
    emit({ type: "result", subtype: "success" });
    await turn2;
  });
});

describe("who decided an approval or a question is sent with the answer", () => {
  const responseFor = (requestId: string) =>
    sent
      .map((line, index) => ({ rec: JSON.parse(line) as Record<string, unknown>, index }))
      .find(
        ({ rec }) =>
          rec.type === "control_response" &&
          (rec.response as { request_id?: string }).request_id === requestId,
      );

  /**
   * The proxy answers as the owner and memory keeps both; the log tells them apart by this
   * mark. A review's verdict reaches the agent as this same permission answer.
   * FAILS if the answer is written without who gave it, or with the other one.
   */
  it.each([["owner"], ["proxy"]] as const)("marks a permission answer given by the %s", async (who) => {
    const events: HarnessEvent[] = [];
    const { turn } = await startTurn(events, "run the tests");
    emit({
      type: "control_request",
      request_id: `perm_${who}`,
      request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } },
    });
    await waitFor(() => events.some((event) => event.type === "approval.requested"), "approval");
    const asked = events.find((event) => event.type === "approval.requested") as {
      requestId: number;
    };
    respondClaudeApproval("s1", asked.requestId, "allow", who);
    await waitFor(() => responseFor(`perm_${who}`) !== undefined, "permission answer");
    expect(origins[responseFor(`perm_${who}`)!.index]).toEqual([{ origin: who }]);
    emit({ type: "result", subtype: "success" });
    await turn;
  });

  it("leaves a permission answer nobody named unmarked", async () => {
    const events: HarnessEvent[] = [];
    const { turn } = await startTurn(events, "run the tests");
    emit({
      type: "control_request",
      request_id: "perm_none",
      request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } },
    });
    await waitFor(() => events.some((event) => event.type === "approval.requested"), "approval");
    const asked = events.find((event) => event.type === "approval.requested") as {
      requestId: number;
    };
    respondClaudeApproval("s1", asked.requestId, "deny");
    await waitFor(() => responseFor("perm_none") !== undefined, "permission answer");
    expect(origins[responseFor("perm_none")!.index]).toBeUndefined();
    emit({ type: "result", subtype: "success" });
    await turn;
  });

  it.each([["owner"], ["proxy"]] as const)("marks the option chosen by the %s", async (who) => {
    const events: HarnessEvent[] = [];
    const { turn } = await startTurn(events, "pick one");
    emit({
      type: "control_request",
      request_id: `ask_${who}`,
      request: {
        subtype: "can_use_tool",
        tool_name: "AskUserQuestion",
        input: { questions: [{ question: "Which first?", options: [{ label: "Engine" }] }] },
      },
    });
    await waitFor(() => events.some((event) => event.type === "question.asked"), "question");
    const asked = events.find((event) => event.type === "question.asked") as {
      requestId: number;
      questions: Array<{ id: string; options: Array<{ id: string }> }>;
    };
    respondClaudeQuestion(
      "s1",
      asked.requestId,
      { kind: "answered", answers: { [asked.questions[0].id]: [asked.questions[0].options[0].id] } },
      who,
    );
    await waitFor(() => responseFor(`ask_${who}`) !== undefined, "the chosen option");
    expect(origins[responseFor(`ask_${who}`)!.index]).toEqual([{ origin: who }]);
    emit({ type: "result", subtype: "success" });
    await turn;
  });
});

describe("calls made by a subagent after the turn that started it", () => {
  /**
   * A background subagent goes on working into later turns, and every message it sends names
   * the Agent call that started it. The window forgot every call at the start of a turn, so
   * the parent of those messages was gone and each call the subagent made was dropped without
   * a row: the display showed fewer tool calls than the stream made.
   * FAILS if a subagent's call, or its result, in a later turn does not reach its Agent row.
   */
  it("still reach their Agent row", async () => {
    const first: HarnessEvent[] = [];
    const { turn: turn1 } = await startTurn(first,"explore in the background");
    emit({
      type: "assistant",
      message: {
        id: "msg_1",
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Survey the build", subagent_type: "explore" },
          },
        ],
      },
    });
    emit({
      type: "user",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "toolu_agent", content: "Started in the background." },
        ],
      },
    });
    emit({ type: "result", subtype: "success" });
    await turn1;

    const second: HarnessEvent[] = [];
    const { turn: turn2 } = await startTurn(second,"and now?");
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: {
        id: "msg_sub",
        content: [
          { type: "tool_use", id: "toolu_inner", name: "Grep", input: { pattern: "build" } },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_inner", content: "3 matches" }],
      },
    });
    emit({ type: "result", subtype: "success" });
    await turn2;

    const steps = second.filter((event) => event.type === "agent.step");
    expect(steps.map((step) => (step as { stepId: string }).stepId)).toEqual([
      "toolu_inner",
      "toolu_inner",
    ]);
    expect(steps.every((step) => (step as { callId: string }).callId === "toolu_agent")).toBe(true);

    let session = newSession("claude", "/repo");
    for (const event of [...first, ...second]) session = applyHarnessEvent(session, event);
    const agent = session.blocks.find((block) => block.tool?.callId === "toolu_agent");
    const run = agent?.agentRun;
    expect(run?.steps.map((step) => step.id)).toContain("toolu_inner");
    expect(run?.steps.find((step) => step.id === "toolu_inner")?.status).toBe("completed");
  });
});
