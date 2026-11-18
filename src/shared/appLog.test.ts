// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, expect, it, vi } from "vitest";

// The app's command, as a plain function the tests swap. Measured 2026-10-25:
// a hoisted `vi.fn` module mock that throws fails its test even when the throw
// is caught, so the failure cases go through this instead.
const calls: unknown[][] = [];
let answer: (...args: unknown[]) => unknown = () => Promise.resolve();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => {
    calls.push(args);
    return answer(...args);
  },
}));

import { appLog } from "./appLog";

beforeEach(() => {
  calls.length = 0;
  answer = () => Promise.resolve();
});

it("writes one line through the app's log command", () => {
  appLog("engine.unreachable", "GET /v1/memory/session/packet: Failed to fetch");
  expect(calls).toEqual([
    ["app_log", { event: "engine.unreachable", detail: "GET /v1/memory/session/packet: Failed to fetch" }],
  ]);
});

it("swallows a write the app refuses, leaving no unhandled rejection", async () => {
  answer = () => Promise.reject(new Error("no app"));
  expect(() => appLog("e")).not.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls).toHaveLength(1);
});

it("swallows a call that throws before it starts", () => {
  answer = () => {
    throw new Error("no bridge");
  };
  expect(() => appLog("e")).not.toThrow();
  expect(calls).toHaveLength(1);
});
