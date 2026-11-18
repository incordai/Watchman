// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
const invoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  isTauri: () => true,
}));

import {
  registerHarness,
  transferHarnessSessionAccount,
  type HarnessAdapter,
} from "./registry";

function adapter(): HarnessAdapter {
  return {
    id: "codex",
    live: true,
    async sendTurn() {},
    async steerTurn() {},
    async cancelTurn() {},
    respondApproval() {},
    async stopSession() {},
    async forgetSession(sessionId) {
      calls.push(`forget ${sessionId}`);
    },
    bindSession(threadId, providerSessionId, _cwd, providerAccountId) {
      calls.push(`bind ${threadId} ${providerSessionId} ${providerAccountId}`);
    },
  };
}

const input = {
  harness: "codex" as const,
  threadId: "thread-1",
  providerSessionId: "provider-1",
  cwd: "/work/app",
  fromAccountId: "personal",
  toAccountId: "work",
};

describe("transferHarnessSessionAccount", () => {
  beforeEach(() => {
    calls.length = 0;
    invoke.mockReset();
    registerHarness(adapter());
  });

  it("stops the old process, copies the transcript, then resumes on the new account", async () => {
    invoke.mockImplementation(async (command: string, args: unknown) => {
      calls.push(`${command} ${JSON.stringify(args)}`);
    });

    await transferHarnessSessionAccount(input);

    expect(calls).toEqual([
      "forget thread-1",
      `provider_session_transfer ${JSON.stringify({
        provider: "codex",
        fromAccountId: "personal",
        toAccountId: "work",
        providerSessionId: "provider-1",
      })}`,
      "bind thread-1 provider-1 work",
    ]);
  });

  it("leaves the thread unbound when the transcript cannot be carried", async () => {
    invoke.mockRejectedValue(new Error("compressed"));

    await expect(transferHarnessSessionAccount(input)).rejects.toThrow(
      "compressed",
    );
    expect(calls).toEqual(["forget thread-1"]);
  });
});
