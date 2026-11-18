// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, expect, it, vi } from "vitest";

const sent: string[] = [];
let onLine: ((line: string) => void) | undefined;

vi.mock("../../core/child", () => ({
  resolveGrokBinary: async () => ({ path: "/fake/grok" }),
  spawnChild: async () => undefined,
  killChild: async () => undefined,
  unwatchChild: () => undefined,
  execChild: async () => "",
  watchChild: (_id: string, line: (value: string) => void) => {
    onLine = line;
  },
  writeChild: async (_id: string, line: string) => {
    sent.push(line);
  },
}));
vi.mock("../../../../platform/tauri/fs", () => ({
  homeDir: async () => "/home/test",
}));
vi.mock("../../../../features/sessions/model/models", () => ({
  setHarnessModels: vi.fn(),
}));

const { refreshGrokCatalog } = await import("./grokCatalog");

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
  onLine?.(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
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
  vi.spyOn(console, "debug").mockImplementation(() => undefined);
});

it("refuses unknown requests and cancels permission asks during the model probe", async () => {
  const refresh = refreshGrokCatalog();
  await waitFor(() => !!outbound("initialize"), "initialize");

  serverRequest(51, "x.ai/ask_user_question", { questions: [] });
  serverRequest(52, "session/request_permission", {
    options: [{ optionId: "allow-once", kind: "allow_once" }],
  });
  await waitFor(() => !!answer(51) && !!answer(52), "replies");

  expect(answer(51)?.error).toEqual({
    code: -32601,
    message: "Method not found: x.ai/ask_user_question",
  });
  expect(answer(51)).not.toHaveProperty("result");
  expect(answer(52)?.result).toEqual({ outcome: { outcome: "cancelled" } });
  expect(answer(52)).not.toHaveProperty("error");

  // End the probe so nothing is left pending; it falls back to built-in models.
  const id = outbound("initialize")?.id;
  onLine?.(
    JSON.stringify({ jsonrpc: "2.0", id, error: { code: -1, message: "stop" } }),
  );
  await refresh;
});
