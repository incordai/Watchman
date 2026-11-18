// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../core/types";

const sent: string[] = [];
let onLine: ((line: string) => void) | undefined;

vi.mock("../../core/child", () => ({
  resolveCursorBinary: async () => ({ path: "/fake/cursor-agent" }),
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

const { runCursorTextPrompt, stopCursorTextPrompt } =
  await import("./cursorText");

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
  await stopCursorTextPrompt();
});

it("forwards Cursor text deltas without duplicating snapshots", async () => {
  const events: HarnessEvent[] = [];
  const result = runCursorTextPrompt({
    cwd: "/repo",
    prompt: "question",
    onEvent: (event) => events.push(event),
  });

  await waitFor(() => !!outbound("initialize"), "initialize");
  reply("initialize", {});
  await waitFor(() => !!outbound("authenticate"), "authenticate");
  reply("authenticate", {});
  await waitFor(() => !!outbound("session/new"), "session/new");
  reply("session/new", {
    sessionId: "cursor_text",
    configOptions: [{ id: "model", category: "model" }],
  });
  await waitFor(() => !!outbound("session/set_mode"), "session/set_mode");
  reply("session/set_mode", {});
  await waitFor(
    () => !!outbound("session/set_config_option"),
    "session/set_config_option",
  );
  reply("session/set_config_option", {});
  await waitFor(() => !!outbound("session/prompt"), "session/prompt");

  onLine?.(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "cursor_text",
        update: { sessionUpdate: "agent_message_chunk", content: "Hel" },
      },
    }),
  );
  onLine?.(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "cursor_text",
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

describe("requests Cursor sends to text generation", () => {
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
    const result = runCursorTextPrompt({ cwd: "/repo", prompt: "question" });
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

    serverRequest(81, "fs/write_text_file", { path: "/repo/x", content: "" });
    await waitFor(() => !!answer(81), "refusal");

    const reply = answer(81)!;
    expect(reply.error).toEqual({
      code: -32601,
      message: "Method not found: fs/write_text_file",
    });
    expect(reply).not.toHaveProperty("result");

    await failInitialize(result);
  });

  it("skips questions under either spelling", async () => {
    const { result } = await startRun();

    serverRequest(82, "_cursor/ask_question", { questions: [] });
    serverRequest(83, "cursor/ask_question", { questions: [] });
    await waitFor(() => !!answer(82) && !!answer(83), "skips");

    for (const id of [82, 83]) {
      const reply = answer(id)!;
      expect(reply).not.toHaveProperty("error");
      expect(reply.result).toEqual({
        outcome: {
          outcome: "skipped",
          reason: "Text generation does not answer questions",
        },
      });
    }

    await failInitialize(result);
  });

  it("selects the reject option for a permission request", async () => {
    const { result } = await startRun();

    serverRequest(84, "session/request_permission", {
      options: [
        { optionId: "allow-once", kind: "allow_once" },
        { optionId: "reject-always", kind: "reject_always" },
      ],
    });
    await waitFor(() => !!answer(84), "permission");

    expect(answer(84)!.result).toEqual({
      outcome: { outcome: "selected", optionId: "reject-always" },
    });

    await failInitialize(result);
  });
});
