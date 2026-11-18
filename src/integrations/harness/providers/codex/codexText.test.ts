// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const sent: string[] = [];
let onLine: ((line: string) => void) | undefined;

vi.mock("../../core/child", () => ({
  resolveCodexBinary: async () => ({ path: "/fake/codex" }),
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

const { runCodexTextPrompt, stopCodexTextPrompt } = await import("./codexText");

function messages() {
  return sent.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function outbound(method: string) {
  return messages().find((message) => message.method === method);
}

function answer(id: number) {
  return messages().find(
    (message) => message.id === id && message.method === undefined,
  );
}

function serverRequest(id: number, method: string, params: unknown = {}) {
  onLine?.(JSON.stringify({ id, method, params }));
}

async function waitFor(predicate: () => boolean, label: string) {
  for (let index = 0; index < 200; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

/** Start a text run and hold it at `initialize`, where the server-request handler is live. */
async function startRun() {
  const result = runCodexTextPrompt({ cwd: "/repo", prompt: "question" });
  result.catch(() => undefined);
  await waitFor(() => !!outbound("initialize"), "initialize");
  // Wrapped so the caller's `await` does not wait for the run itself.
  return { result };
}

/** End the held run by failing `initialize`, so nothing is left pending. */
async function failInitialize(result: Promise<string>) {
  const id = outbound("initialize")?.id;
  onLine?.(JSON.stringify({ id, error: { code: -1, message: "stop" } }));
  await expect(result).rejects.toThrow("stop");
}

beforeEach(() => {
  sent.length = 0;
  onLine = undefined;
});

afterEach(async () => {
  // A test that failed before `failInitialize` leaves its run held at
  // `initialize`; end it here so the next test starts a run of its own.
  const id = outbound("initialize")?.id;
  if (id != null) onLine?.(JSON.stringify({ id, error: { code: -1, message: "stop" } }));
  await stopCodexTextPrompt();
});

it("refuses a server request it does not recognise", async () => {
  const { result } = await startRun();

  serverRequest(71, "future/requestApproval");
  await waitFor(() => !!answer(71), "refusal");

  const reply = answer(71)!;
  expect(reply.error).toEqual({
    code: -32601,
    message: "Method not found: future/requestApproval",
  });
  expect(reply).not.toHaveProperty("result");

  await failInitialize(result);
});

it("answers the clock with unix seconds", async () => {
  const { result } = await startRun();
  const before = Math.floor(Date.now() / 1000);

  serverRequest(72, "currentTime/read");
  await waitFor(() => !!answer(72), "clock");

  const reply = answer(72)!;
  expect(reply).not.toHaveProperty("error");
  const at = (reply.result as { currentTimeAt: unknown }).currentTimeAt;
  expect(typeof at).toBe("number");
  expect(Number.isInteger(at)).toBe(true);
  expect(at as number).toBeGreaterThanOrEqual(before);
  expect(at as number).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));

  await failInitialize(result);
});

it("declines command and file-change approvals", async () => {
  const { result } = await startRun();

  serverRequest(73, "item/commandExecution/requestApproval", {
    command: "rm -rf /",
  });
  serverRequest(74, "item/fileChange/requestApproval", { changes: [] });
  await waitFor(() => !!answer(73) && !!answer(74), "declines");

  expect(answer(73)).toEqual({ id: 73, result: { decision: "decline" } });
  expect(answer(74)).toEqual({ id: 74, result: { decision: "decline" } });

  await failInitialize(result);
});

it("grants no permissions when asked for them", async () => {
  const { result } = await startRun();

  serverRequest(75, "item/permissions/requestApproval", {
    permissions: { network: true },
  });
  await waitFor(() => !!answer(75), "permissions");

  expect(answer(75)).toEqual({ id: 75, result: { permissions: {} } });

  await failInitialize(result);
});
