// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent, PromptPart } from "../../core/types";

/*
 * Codex through its real provider module with the child faked: what a chat asks the desktop to
 * log when it starts the app-server, and who wrote the prompt and who decided the answers it
 * sends. The log itself is written in Rust where the output is read
 * (`src-tauri/src/session_events_codex.rs`).
 */

type Options = { eventLog?: { agent: string; providerSessionId?: string } } | undefined;

const sent: string[] = [];
/** The origin each line was written with, in step with `sent`, and how many arguments it had. */
const origins: unknown[] = [];
const argCounts: number[] = [];
const spawns: Options[] = [];
let onLine: ((line: string) => void) | undefined;

vi.mock("../../core/child", () => ({
  resolveCodexBinary: async () => ({ path: "/fake/codex" }),
  spawnChild: async (
    _id: string,
    _path: string,
    _args: string[],
    _cwd: string,
    _account: unknown,
    _provider: unknown,
    options?: Options,
  ) => {
    spawns.push(options);
  },
  killChild: async () => undefined,
  unwatchChild: () => undefined,
  watchChild: (_id: string, line: (l: string) => void) => {
    onLine = line;
  },
  writeChild: async (_id: string, line: string, ...rest: unknown[]) => {
    sent.push(line);
    origins.push(rest[0]);
    argCounts.push(rest.length + 2);
  },
}));

vi.mock("../../../../platform/tauri/fs", () => ({
  saveGeneratedImage: async () => ({ path: "/x.png", mimeType: "image/png", size: 1 }),
  deleteGeneratedImages: async () => undefined,
}));

const {
  bindCodexSession,
  respondCodexApproval,
  respondCodexQuestion,
  sendCodexTurn,
  steerCodexTurn,
  stopCodexSession,
  __codexTestReset,
} = await import("./codex");

const SESSION = "codex-log";

const parse = () => sent.map((line) => JSON.parse(line) as Record<string, unknown>);
const reply = (id: unknown, result: unknown) => onLine!(JSON.stringify({ id, result }));
const notify = (method: string, params: unknown) => onLine!(JSON.stringify({ method, params }));

const waitFor = async (predicate: () => boolean, label: string) => {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}; sent=${JSON.stringify(parse().map((m) => m.method ?? `reply:${m.id}`))}`);
};

/** Starts a turn and answers the app-server's start-up, as the live tests do. */
async function startTurn(promptParts?: PromptPart[], resume = false) {
  const events: HarnessEvent[] = [];
  if (resume) bindCodexSession(SESSION, "thr_1", "/repo");
  const turn = sendCodexTurn({
    sessionId: SESSION,
    cwd: "/repo",
    model: "codex:test-model",
    modelSettings: {},
    runtimeMode: "supervised",
    text: "summarize the changelog",
    attachments: [],
    ...(promptParts ? { promptParts } : {}),
    onEvent: (event) => events.push(event),
  });
  await waitFor(() => parse().some((m) => m.method === "initialize"), "initialize");
  reply(parse().find((m) => m.method === "initialize")!.id, {});
  const threadMethod = resume ? "thread/resume" : "thread/start";
  await waitFor(() => parse().some((m) => m.method === threadMethod), threadMethod);
  reply(parse().find((m) => m.method === threadMethod)!.id, { thread: { id: "thr_1" } });
  await waitFor(() => parse().some((m) => m.method === "turn/start"), "turn/start");
  reply(parse().find((m) => m.method === "turn/start")!.id, { turn: { id: "turn_1", status: "inProgress" } });
  notify("turn/started", { turn: { id: "turn_1", status: "inProgress" } });
  return { events, turn };
}

const end = (turn: Promise<void>) => {
  notify("turn/completed", { turn: { id: "turn_1", status: "completed" } });
  return turn;
};

const originOf = (predicate: (message: Record<string, unknown>) => boolean) => {
  const index = parse().findIndex(predicate);
  return { origin: origins[index], args: argCounts[index] };
};

beforeEach(() => {
  sent.length = 0;
  origins.length = 0;
  argCounts.length = 0;
  spawns.length = 0;
  onLine = undefined;
});

afterEach(async () => {
  await stopCodexSession(SESSION);
  __codexTestReset();
});

describe("a chat's Codex is logged", () => {
  /**
   * The thread id is learned from the answer to thread/start, so only a resumed thread is named
   * at the start.
   * FAILS if the chat's spawn does not ask for the log, names another agent, or claims a thread
   * it cannot know yet.
   */
  it("asks the desktop to log the stream, naming the thread only when it resumes one", async () => {
    const fresh = await startTurn();
    await end(fresh.turn);
    expect(spawns[0]?.eventLog).toEqual({ agent: "codex" });

    await stopCodexSession(SESSION);
    __codexTestReset();
    sent.length = 0;
    spawns.length = 0;
    const resumed = await startTurn(undefined, true);
    await end(resumed.turn);
    expect(spawns[0]?.eventLog).toEqual({ agent: "codex", providerSessionId: "thr_1" });
  });
});

describe("who wrote the prompt is sent with it", () => {
  /**
   * The desktop logs the prompt as the owner's only on the strength of this mark.
   * FAILS if the parts do not reach turn/start or turn/steer, or an unmarked turn carries any.
   */
  it("reaches turn/start and turn/steer for a marked turn", async () => {
    const parts: PromptPart[] = [
      { origin: "automated:memory_packet", text: "<memory>x</memory>\n\n" },
      { origin: "owner", text: "summarize the changelog" },
    ];
    const { turn } = await startTurn(parts);
    expect(originOf((m) => m.method === "turn/start").origin).toEqual(parts);

    // The turn's id arrives with the answer to turn/start; steering needs it.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const steer = steerCodexTurn({
      sessionId: SESSION,
      cwd: "/repo",
      model: "codex:test-model",
      text: "and the tests",
      promptParts: [{ origin: "owner" }],
    });
    await waitFor(() => parse().some((m) => m.method === "turn/steer"), "turn/steer");
    reply(parse().find((m) => m.method === "turn/steer")!.id, {});
    await steer;
    expect(originOf((m) => m.method === "turn/steer").origin).toEqual([{ origin: "owner" }]);
    await end(turn);
  });

  it("is absent for a turn that did not say", async () => {
    const { turn } = await startTurn();
    expect(originOf((m) => m.method === "turn/start").args).toBe(2);
    await end(turn);
  });
});

describe("who decided an approval or a question is sent with the answer", () => {
  const answerTo = (id: unknown) => originOf((m) => m.id === id && m.method === undefined);

  /**
   * The proxy answers as the owner and memory keeps both; the log tells them apart by this mark.
   * FAILS if the answer is written without who gave it, or with the other one.
   */
  it.each([["owner"], ["proxy"], [undefined]] as const)("marks a command approval given by %s", async (who) => {
    const { events, turn } = await startTurn();
    onLine!(
      JSON.stringify({
        id: 91,
        method: "item/commandExecution/requestApproval",
        params: { itemId: "cmd_1", command: "git status --short" },
      }),
    );
    await waitFor(() => events.some((event) => event.type === "approval.requested"), "approval");
    const asked = events.find((event) => event.type === "approval.requested") as { requestId: number };

    respondCodexApproval(SESSION, asked.requestId, "allow", who);
    await waitFor(() => parse().some((m) => m.id === 91 && m.method === undefined), "the answer");

    expect(answerTo(91).origin).toEqual(who ? [{ origin: who }] : undefined);
    await end(turn);
  });

  it.each([["owner"], ["proxy"]] as const)("marks the answer to a question given by the %s", async (who) => {
    const { events, turn } = await startTurn();
    onLine!(
      JSON.stringify({
        id: 92,
        method: "item/tool/requestUserInput",
        params: {
          itemId: "q_1",
          questions: [{ id: "which", header: "Which", question: "Which first?", options: [{ label: "Engine", description: "" }] }],
        },
      }),
    );
    await waitFor(() => events.some((event) => event.type === "question.asked"), "question");
    const asked = events.find((event) => event.type === "question.asked") as {
      requestId: number;
      questions: Array<{ id: string; options: Array<{ id: string }> }>;
    };

    respondCodexQuestion(
      SESSION,
      asked.requestId,
      { kind: "answered", answers: { [asked.questions[0].id]: [asked.questions[0].options[0].id] } },
      who,
    );
    await waitFor(() => parse().some((m) => m.id === 92 && m.method === undefined), "the answer");

    expect(answerTo(92).origin).toEqual([{ origin: who }]);
    await end(turn);
  });
});
