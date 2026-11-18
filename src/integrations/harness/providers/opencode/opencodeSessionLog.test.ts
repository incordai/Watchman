// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HarnessEvent, PromptPart } from "../../core/types";

/*
 * OpenCode through its real provider module with the server faked: what a chat asks the desktop
 * to log (the event stream it opens, and the requests it sends), and who wrote the prompt and
 * who decided the answers. OpenCode's output is not a child's stdout: it is read from an event
 * stream and its input is HTTP, both in Rust (`harness.rs`), so the log is requested there
 * (`src-tauri/src/session_events_opencode.rs`).
 */

let onSseEvent: ((event: Record<string, unknown>) => void) | undefined;
const spawnChild = vi.fn(async () => undefined);
const openHarnessSse = vi.fn(async () => undefined);
const harnessHttp = vi.fn(
  async (input: { url: string; method: string }): Promise<{ status: number; body: string }> => {
    const path = new URL(input.url).pathname;
    if (input.method === "POST" && path === "/session") {
      return { status: 200, body: JSON.stringify({ id: "session_1" }) };
    }
    if (input.method === "GET" && path === "/session/session_1") {
      return { status: 200, body: JSON.stringify({ id: "session_1", directory: "/repo" }) };
    }
    if (input.method === "GET" && path === "/session/session_1/message") {
      return { status: 200, body: "[]" };
    }
    return { status: 204, body: "" };
  },
);

vi.mock("../../../../platform/tauri/fs", async (actual) => ({
  ...(await actual<typeof import("../../../../platform/tauri/fs")>()),
  homeDir: async () => "C:\\Users\\me",
}));

vi.mock("../../core/child", () => ({
  closeHarnessSse: async () => undefined,
  execChild: async () => "opencode 1.14.19",
  freeHarnessPort: async () => 4096,
  harnessHttp,
  killChild: async () => undefined,
  openHarnessSse,
  resolveOpenCodeBinary: async () => ({ path: "/fake/opencode" }),
  spawnChild,
  unwatchChild: () => undefined,
  watchChild: (_id: string, stdout: (line: string) => void) => {
    // The server prints where it listens, and nothing else of its own on stdout.
    queueMicrotask(() => stdout("opencode server listening on http://127.0.0.1:4096"));
  },
  watchSse: (_id: string, event: (data: string) => void) => {
    onSseEvent = (value) => event(JSON.stringify(value));
  },
}));

const { __openCodeTestReset, respondOpenCodeApproval, sendOpenCodeTurn, stopOpenCodeSession } = await import("./opencode");

const SESSION = "opencode-log";

const waitFor = async (predicate: () => boolean, label: string) => {
  for (let index = 0; index < 200; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
};

const callTo = (suffix: string) =>
  harnessHttp.mock.calls.map(([input]) => input as { url: string; log?: unknown }).find((input) => new URL(input.url).pathname.endsWith(suffix));

function startTurn(events: HarnessEvent[], promptParts?: PromptPart[]) {
  return sendOpenCodeTurn({
    sessionId: SESSION,
    cwd: "/repo",
    model: "opencode:openrouter/test-model",
    runtimeMode: "supervised",
    text: "fix the build",
    attachments: [],
    ...(promptParts ? { promptParts } : {}),
    onEvent: (event) => events.push(event),
  });
}

const idle = () =>
  onSseEvent?.({ type: "session.status", properties: { sessionID: "session_1", status: { type: "idle" } } });

beforeEach(() => {
  onSseEvent = undefined;
  spawnChild.mockClear();
  openHarnessSse.mockClear();
  harnessHttp.mockClear();
  __openCodeTestReset();
});

afterEach(async () => {
  await stopOpenCodeSession(SESSION);
  __openCodeTestReset();
});

/**
 * The stream is where the agent's words arrive, so that is what the chat asks to log, naming the
 * OpenCode session it follows (the server serves every session on the machine); the server's own
 * stdout is only a banner and is not asked for.
 * FAILS if the open does not carry the request, names another agent or session, or the serve
 * child is asked to be logged too.
 */
it("asks the desktop to log the event stream, naming the chat's OpenCode session", async () => {
  const events: HarnessEvent[] = [];
  const done = startTurn(events);
  await waitFor(() => !!callTo("/prompt_async"), "the prompt");
  idle();
  await done;

  expect(openHarnessSse).toHaveBeenCalledTimes(1);
  const call = openHarnessSse.mock.calls[0] as unknown as unknown[];
  expect(call[0]).toBe(SESSION);
  expect(call[3]).toEqual({ agent: "opencode", providerSessionId: "session_1" });
  const spawnOptions = (spawnChild.mock.calls[0] as unknown as unknown[])[6];
  expect(spawnOptions).toBeUndefined();
});

/**
 * The desktop logs the prompt as the owner's only on the strength of this mark.
 * FAILS if the request that carries the prompt does not name the chat's session and its parts.
 */
it("marks the prompt's request with the chat's session and who wrote it", async () => {
  const parts: PromptPart[] = [
    { origin: "automated:memory_packet", text: "<memory>x</memory>\n\n" },
    { origin: "owner", text: "fix the build" },
  ];
  const events: HarnessEvent[] = [];
  const done = startTurn(events, parts);
  await waitFor(() => !!callTo("/prompt_async"), "the prompt");
  expect(callTo("/prompt_async")?.log).toEqual({ sessionId: SESSION, origin: parts });
  expect(callTo("/session")?.log).toBeUndefined();
  idle();
  await done;
});

it("marks a turn that did not say who wrote it with no origin", async () => {
  const done = startTurn([]);
  await waitFor(() => !!callTo("/prompt_async"), "the prompt");
  expect(callTo("/prompt_async")?.log).toEqual({ sessionId: SESSION });
  idle();
  await done;
});

/**
 * The proxy answers as the owner and memory keeps both; the log tells them apart by this mark.
 * FAILS if the answer's request is sent without who gave it, or with the other one.
 */
it.each([["owner"], ["proxy"], [undefined]] as const)("marks a permission answer given by %s", async (who) => {
  const events: HarnessEvent[] = [];
  const done = startTurn(events);
  await waitFor(() => !!callTo("/prompt_async"), "the prompt");
  onSseEvent?.({
    type: "permission.asked",
    properties: {
      id: "permission_1",
      sessionID: "session_1",
      permission: "bash",
      patterns: ["ls"],
      metadata: { input: { command: "ls" } },
      tool: { messageID: "message_1", callID: "call_1" },
    },
  });
  await waitFor(() => events.some((event) => event.type === "approval.requested"), "the approval card");
  const asked = events.find((event) => event.type === "approval.requested") as { requestId: number };

  respondOpenCodeApproval(SESSION, asked.requestId, "allow", who);
  await waitFor(() => !!callTo("/permission/permission_1/reply"), "the answer");

  expect(callTo("/permission/permission_1/reply")?.log).toEqual(
    who ? { sessionId: SESSION, origin: [{ origin: who }] } : { sessionId: SESSION },
  );
  idle();
  await done;
});
