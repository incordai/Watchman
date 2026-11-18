// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../core/types";

const sent: string[] = [];
let onLine: ((line: string) => void) | undefined;

vi.mock("../../core/child", () => ({
  resolveGrokBinary: async () => ({ path: "/fake/grok" }),
  spawnChild: async () => undefined,
  killChild: async () => undefined,
  unwatchChild: () => undefined,
  watchChild: (_id: string, line: (value: string) => void) => {
    onLine = line;
  },
  writeChild: async (_id: string, line: string) => {
    sent.push(line);
  },
}));

const { runGrokTextPrompt, stopGrokTextPrompt } = await import("./grokText");

function messages() {
  return sent.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function outbound(method: string) {
  return messages().find((message) => message.method === method);
}

function reply(method: string, result: unknown) {
  const request = outbound(method);
  onLine?.(JSON.stringify({ jsonrpc: "2.0", id: request?.id, result }));
}

async function waitFor(predicate: () => boolean, label: string) {
  for (let index = 0; index < 200; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

beforeEach(() => {
  sent.length = 0;
  onLine = undefined;
});

afterEach(async () => {
  await stopGrokTextPrompt();
});

it("forwards Grok text deltas without duplicating snapshots", async () => {
  const events: HarnessEvent[] = [];
  const result = runGrokTextPrompt({
    cwd: "/repo",
    prompt: "question",
    onEvent: (event) => events.push(event),
  });

  await waitFor(() => !!outbound("initialize"), "initialize");
  reply("initialize", {});
  await waitFor(() => !!outbound("session/new"), "session/new");
  reply("session/new", { sessionId: "grok_text" });
  await waitFor(() => !!outbound("session/set_model"), "session/set_model");
  reply("session/set_model", {});
  await waitFor(() => !!outbound("session/set_mode"), "session/set_mode");
  reply("session/set_mode", {});
  await waitFor(() => !!outbound("session/prompt"), "session/prompt");

  onLine?.(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "grok_text",
        update: { sessionUpdate: "agent_message_chunk", content: "Hel" },
      },
    }),
  );
  onLine?.(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "grok_text",
        update: { sessionUpdate: "agent_message", content: "Hello" },
      },
    }),
  );
  reply("session/prompt", {});

  await expect(result).resolves.toBe("Hello");
  expect(events).toEqual([
    { type: "message.delta", text: "Hel" },
    { type: "message.delta", text: "lo" },
  ]);
});

describe("requests Grok sends to text generation", () => {
  function answer(id: number) {
    return messages().find(
      (message) => message.id === id && message.method === undefined,
    );
  }

  function serverRequest(id: number, method: string, params: unknown = {}) {
    onLine?.(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  }

  /** Hold a run at `initialize`; the request handler is installed by then. */
  async function startRun() {
    const result = runGrokTextPrompt({ cwd: "/repo", prompt: "question" });
    result.catch(() => undefined);
    await waitFor(() => !!outbound("initialize"), "initialize");
    // Wrapped so the caller's `await` does not wait for the run itself.
    return { result };
  }

  async function failInitialize(result: Promise<string>) {
    const id = outbound("initialize")?.id;
    onLine?.(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code: -1, message: "stop" },
      }),
    );
    await expect(result).rejects.toThrow("stop");
  }

  it("refuses a request it does not recognise", async () => {
    const { result } = await startRun();

    serverRequest(91, "fs/write_text_file", { path: "/repo/x", content: "" });
    await waitFor(() => !!answer(91), "refusal");

    const reply = answer(91)!;
    expect(reply.error).toEqual({
      code: -32601,
      message: "Method not found: fs/write_text_file",
    });
    expect(reply).not.toHaveProperty("result");

    await failInitialize(result);
  });

  it("selects the reject option for a permission request", async () => {
    const { result } = await startRun();

    serverRequest(92, "session/request_permission", {
      options: [
        { optionId: "allow-once", kind: "allow_once" },
        { optionId: "deny", kind: "reject_once" },
      ],
    });
    await waitFor(() => !!answer(92), "permission");

    expect(answer(92)!.result).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });

    await failInitialize(result);
  });

  it("skips the interview when asked a question", async () => {
    const { result } = await startRun();

    serverRequest(93, "x.ai/ask_user_question", { questions: [] });
    await waitFor(() => !!answer(93), "skip");

    const reply = answer(93)!;
    expect(reply).not.toHaveProperty("error");
    expect(reply.result).toEqual({ outcome: "skip_interview" });

    await failInitialize(result);
  });
});
