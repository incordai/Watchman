// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const child = vi.hoisted(() => ({
  live: 0,
  maxLive: 0,
  spawned: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./providerAccounts", () => ({
  providerAccountAuth: (_provider: string, accountId: string) =>
    accountId === "account-key" ? "apiKey" : "subscription",
}));
vi.mock("../../../platform/tauri/fs", () => ({
  homeDir: async () => "/home/test",
}));
vi.mock("../../../integrations/harness/core/child", () => ({
  resolveCodexBinary: async () => ({ path: "/bin/codex" }),
  spawnChild: async (
    _id: string,
    _path: string,
    _args: string[],
    _cwd: string,
    account: { id: string },
  ) => {
    child.live += 1;
    child.maxLive = Math.max(child.maxLive, child.live);
    child.spawned.push(account.id);
  },
  watchChild: () => undefined,
  unwatchChild: () => {
    child.live = Math.max(0, child.live - 1);
  },
  killChild: async () => undefined,
}));
type FakeRpc = {
  handlers: {
    onRequest?: (id: number | string, method: string, params: unknown) => void;
  };
  responses: Array<{ id: number | string; result: unknown }>;
  errors: Array<{ id: number | string; error: unknown }>;
};
const rpcs = vi.hoisted(() => [] as FakeRpc[]);

vi.mock("../../../integrations/harness/core/jsonRpc", () => ({
  JsonRpcClient: class {
    handlers: FakeRpc["handlers"];
    responses: FakeRpc["responses"] = [];
    errors: FakeRpc["errors"] = [];
    constructor(_id: string, handlers: FakeRpc["handlers"]) {
      this.handlers = handlers;
      rpcs.push(this);
    }
    close() {}
    pushLine() {}
    respond(id: number | string, result: unknown) {
      this.responses.push({ id, result });
      return Promise.resolve();
    }
    respondError(id: number | string, error: unknown) {
      this.errors.push({ id, error });
      return Promise.resolve();
    }
    notify() {
      return Promise.resolve();
    }
    async request(method: string) {
      if (method !== "account/rateLimits/read") return {};
      await new Promise((resolve) => setTimeout(resolve, 5));
      return {
        rateLimits: {
          primary: { usedPercent: 10, windowDurationMins: 300 },
        },
      };
    }
  },
}));

import { invoke } from "@tauri-apps/api/core";
import {
  fetchClaudeRateLimits,
  fetchCodexRateLimits,
} from "./rateLimitsFetch";

describe("API-key accounts", () => {
  beforeEach(() => {
    child.spawned = [];
    vi.mocked(invoke).mockClear();
  });

  it("have no subscription windows to fetch or sign in to", async () => {
    const claude = await fetchClaudeRateLimits("account-key");
    const codex = await fetchCodexRateLimits("account-key");

    for (const [provider, result] of [
      ["claude", claude],
      ["codex", codex],
    ] as const) {
      expect(result).toMatchObject({
        provider,
        status: "ok",
        billing: "apiKey",
        session: null,
        weekly: null,
        error: null,
      });
    }
    expect(invoke).not.toHaveBeenCalled();
    expect(child.spawned).toEqual([]);
  });
});

describe("fetchCodexRateLimits", () => {
  beforeEach(() => {
    child.live = 0;
    child.maxLive = 0;
    child.spawned = [];
  });

  it("runs usage probes for different accounts one at a time", async () => {
    const results = await Promise.all([
      fetchCodexRateLimits("default"),
      fetchCodexRateLimits("account-work"),
      fetchCodexRateLimits("account-personal"),
    ]);

    expect(child.maxLive).toBe(1);
    expect(child.spawned).toEqual([
      "default",
      "account-work",
      "account-personal",
    ]);
    expect(results.map((result) => result.session?.usedPercent)).toEqual([
      10, 10, 10,
    ]);
  });

  it("refuses every request the usage probe is sent", async () => {
    rpcs.length = 0;
    const fetched = fetchCodexRateLimits("default");
    for (let index = 0; index < 200 && rpcs.length === 0; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const rpc = rpcs[0];
    expect(rpc?.handlers.onRequest).toBeTypeOf("function");

    rpc.handlers.onRequest!(7, "item/commandExecution/requestApproval", {
      command: "rm -rf /",
    });
    rpc.handlers.onRequest!(8, "currentTime/read", undefined);

    expect(rpc.errors).toEqual([
      {
        id: 7,
        error: {
          code: -32601,
          message: "Unsupported method: item/commandExecution/requestApproval",
        },
      },
      {
        id: 8,
        error: { code: -32601, message: "Unsupported method: currentTime/read" },
      },
    ]);
    expect(rpc.responses).toEqual([]);
    expect((await fetched).session?.usedPercent).toBe(10);
  });
});
