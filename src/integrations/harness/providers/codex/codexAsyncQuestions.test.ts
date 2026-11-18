// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Codex 0.167 asks with `request_user_input_async`: no `item/tool/requestUserInput`
 * request, the questions ride on an agentMessage item (`delivery: "async"`) and the
 * turn ends. The card is raised from the item (`codex.ts` handleNotification); the
 * answer is the owner's next message (`useTurnControls.ts` onQuestionReply).
 */

const sent: string[] = [];
let onLine: ((line: string) => void) | undefined;

vi.mock("../../core/child", () => ({
  resolveCodexBinary: async () => ({ path: "/fake/codex" }),
  spawnChild: async () => undefined,
  killChild: async () => undefined,
  unwatchChild: () => undefined,
  watchChild: (_id: string, line: (l: string) => void) => {
    onLine = line;
  },
  writeChild: vi.fn(async (_id: string, line: string) => {
    sent.push(line);
  }),
}));

vi.mock("../../../../platform/tauri/fs", () => ({
  saveGeneratedImage: vi.fn(),
  deleteGeneratedImages: vi.fn(async () => undefined),
}));

const { sendCodexTurn, stopCodexSession, __codexTestReset } = await import(
  "./codex"
);
import type { HarnessEvent } from "../../core/types";

const SESSION = "codex-async";

function parse() {
  return sent.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function reply(id: number, result: unknown) {
  onLine!(JSON.stringify({ id, result }));
}

function notify(method: string, params: unknown) {
  onLine!(JSON.stringify({ method, params }));
}

const waitFor = async (pred: () => boolean, label: string) => {
  for (let i = 0; i < 200; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
};

const turnStarts = () => parse().filter((m) => m.method === "turn/start");

async function startTurn(events: HarnessEvent[], first = true) {
  const already = turnStarts().length;
  const turn = sendCodexTurn({
    sessionId: SESSION,
    cwd: "/repo",
    model: "codex:gpt-5.4",
    modelSettings: {},
    runtimeMode: "supervised",
    text: "make a pool game",
    attachments: [],
    onEvent: (event) => events.push(event),
  });
  if (first) {
    await waitFor(() => parse().some((m) => m.method === "initialize"), "initialize");
    reply(parse().find((m) => m.method === "initialize")!.id as number, {});
    await waitFor(() => parse().some((m) => m.method === "thread/start"), "thread/start");
    reply(parse().find((m) => m.method === "thread/start")!.id as number, {
      thread: { id: "thr_1" },
    });
  }
  await waitFor(() => turnStarts().length > already, "turn/start");
  const turnId = `turn_${already + 1}`;
  reply(turnStarts()[already]!.id as number, {
    turn: { id: turnId, status: "inProgress" },
  });
  notify("turn/started", { turn: { id: turnId, status: "inProgress" } });
  return { turn, turnId };
}

const QUESTIONS = [
  {
    title: "What kind of pool game would you like?",
    options: [
      "Solo practice: pocket all balls with a shot counter",
      "Local two-player 8-ball",
      "Solo timed challenge",
    ],
  },
  {
    title: "How should it look and feel?",
    options: ["Classic green felt", "Modern dark lounge", "Playful"],
  },
];

const TEXT =
  "What kind of pool game would you like?\n- Solo practice: pocket all balls with a shot counter\n- Local two-player 8-ball";

function agentMessage(
  id: string,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    type: "agentMessage",
    id,
    text: TEXT,
    phase: "final_answer",
    startedAtMs: 1,
    completedAtMs: 2,
    ...extra,
  };
}

function sendItem(method: string, item: Record<string, unknown>, turnId: string) {
  notify(method, { item, threadId: "thr_1", turnId });
}

const asked = (events: HarnessEvent[]) =>
  events.filter(
    (e): e is Extract<HarnessEvent, { type: "question.asked" }> =>
      e.type === "question.asked",
  );

const shownText = (events: HarnessEvent[]) =>
  events
    .flatMap((e) => (e.type === "message.delta" ? [e.text] : []))
    .join("");

describe("Codex async questions (request_user_input_async)", () => {
  beforeEach(() => {
    sent.length = 0;
    onLine = undefined;
  });

  afterEach(async () => {
    await stopCodexSession(SESSION);
    __codexTestReset();
  });

  it("raises one card for the item's questions, once across item/started and item/completed, and keeps it past the turn", async () => {
    const events: HarnessEvent[] = [];
    const { turn, turnId } = await startTurn(events);
    const item = agentMessage("call_633f", {
      delivery: "async",
      questions: QUESTIONS,
    });
    sendItem("item/started", item, turnId);
    sendItem("item/completed", item, turnId);
    notify("turn/completed", { turn: { id: turnId, status: "completed" } });
    await turn;

    const cards = asked(events);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      type: "question.asked",
      title: "What kind of pool game would you like?",
      callId: "call_633f",
      answerAsMessage: true,
    });
    expect(cards[0]!.autoResolveAt).toBeUndefined();
    expect(
      cards[0]!.questions.map((q) => ({
        id: q.id,
        prompt: q.prompt,
        allowCustom: q.allowCustom,
        options: q.options.map((o) => o.label),
      })),
    ).toEqual([
      { id: "q1", prompt: QUESTIONS[0]!.title, allowCustom: true, options: QUESTIONS[0]!.options },
      { id: "q2", prompt: QUESTIONS[1]!.title, allowCustom: true, options: QUESTIONS[1]!.options },
    ]);
    // The card stands for the message; its text is not shown as well.
    expect(shownText(events)).toBe("");
    // The turn's end does not close it: the answer is the next message.
    expect(events.some((e) => e.type === "question.resolved")).toBe(false);
    // Nothing goes back to Codex: the tool call already returned.
    expect(parse().filter((m) => m.method === undefined)).toEqual([]);
  });

  it("raises a new card for a later turn's question", async () => {
    const events: HarnessEvent[] = [];
    const first = await startTurn(events);
    sendItem(
      "item/completed",
      agentMessage("call_1", { delivery: "async", questions: QUESTIONS }),
      first.turnId,
    );
    notify("turn/completed", { turn: { id: first.turnId, status: "completed" } });
    await first.turn;
    const second = await startTurn(events, false);
    sendItem(
      "item/completed",
      agentMessage("call_2", { delivery: "async", questions: QUESTIONS.slice(1) }),
      second.turnId,
    );
    notify("turn/completed", { turn: { id: second.turnId, status: "completed" } });
    await second.turn;
    const cards = asked(events);
    expect(cards.map((c) => c.callId)).toEqual(["call_1", "call_2"]);
    expect(cards[0]!.requestId).not.toBe(cards[1]!.requestId);
  });

  // A subagent's thread streams on the same connection, but its "next user message" comes
  // from the agent that spawned it, not the owner, and Watchman's send path only reaches the
  // session's own thread. Fails if such a question raises an owner card, or is hidden.
  it("keeps a subagent's question on its agent row, without an owner card", async () => {
    const events: HarnessEvent[] = [];
    const { turn, turnId } = await startTurn(events);
    notify("item/started", {
      threadId: "thr_1",
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        status: "inProgress",
        prompt: "Design review",
        agentsStates: { thr_child: { status: "running" } },
      },
    });
    const item = agentMessage("child_q", { delivery: "async", questions: QUESTIONS });
    notify("item/started", { item, threadId: "thr_child", turnId: "child_turn" });
    notify("item/completed", { item, threadId: "thr_child", turnId: "child_turn" });
    notify("turn/completed", { turn: { id: turnId, status: "completed" } });
    await turn;
    expect(asked(events)).toEqual([]);
    const steps = events.filter(
      (e): e is Extract<HarnessEvent, { type: "agent.step" }> => e.type === "agent.step",
    );
    expect(steps.map((s) => [s.callId, s.kind, s.text])).toEqual([["collab_1", "message", TEXT]]);
  });

  it.each([
    { delivery: null, questions: null },
    { delivery: "async", questions: [] },
    // A shape the card cannot draw falls back to the text.
    { delivery: "async", questions: [{ options: ["A", "B"] }] },
  ])("shows an agentMessage as text when it carries no usable questions (%o)", async (extra) => {
    const events: HarnessEvent[] = [];
    const { turn, turnId } = await startTurn(events);
    const item = agentMessage("msg_1", extra);
    sendItem("item/started", item, turnId);
    sendItem("item/completed", item, turnId);
    notify("turn/completed", { turn: { id: turnId, status: "completed" } });
    await turn;
    expect(asked(events)).toEqual([]);
    expect(shownText(events)).toBe(TEXT);
  });
});
