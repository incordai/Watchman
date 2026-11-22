// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, expect, it, vi } from "vitest";

const sent: string[] = [];
let onLine: ((line: string) => void) | undefined;
const notices = vi.hoisted(() => ({
  reportError: vi.fn(),
  clearError: vi.fn(),
}));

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
vi.mock("../../../../platform/tauri/fs", () => ({
  homeDir: async () => "/home/test",
}));
vi.mock("../../../../features/sessions/model/models", () => ({
  setHarnessModels: vi.fn(),
}));
vi.mock("../../../../features/notifications/model/errorNotices", () => ({
  reportError: notices.reportError,
  clearError: notices.clearError,
  reasonText: (reason: unknown) =>
    reason instanceof Error ? reason.message : String(reason),
}));

const { refreshCodexCatalog } = await import("./codexCatalog");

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
  notices.reportError.mockClear();
});

it("refuses every request the model-list probe is sent", async () => {
  const refresh = refreshCodexCatalog();
  await waitFor(() => !!outbound("initialize"), "initialize");

  onLine?.(
    JSON.stringify({
      id: 31,
      method: "item/commandExecution/requestApproval",
      params: { command: "rm -rf /" },
    }),
  );
  onLine?.(JSON.stringify({ id: 32, method: "currentTime/read" }));
  await waitFor(() => !!answer(31) && !!answer(32), "refusals");

  expect(answer(31)).toEqual({
    id: 31,
    error: {
      code: -32601,
      message: "Unsupported method: item/commandExecution/requestApproval",
    },
  });
  expect(answer(32)).toEqual({
    id: 32,
    error: { code: -32601, message: "Unsupported method: currentTime/read" },
  });

  // End the probe so nothing is left pending.
  const id = outbound("initialize")?.id;
  onLine?.(JSON.stringify({ id, error: { code: -1, message: "stop" } }));
  await refresh;
  expect(notices.reportError).toHaveBeenCalledWith(
    "codex:catalog",
    "Couldn't load Codex models",
    expect.objectContaining({ details: "stop" }),
  );
});
