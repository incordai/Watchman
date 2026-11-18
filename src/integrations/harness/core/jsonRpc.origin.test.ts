// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PromptPart } from "./types";

/*
 * Who wrote a prompt, or decided an answer, rides with the write to the session event log
 * (`src-tauri/src/session_events.rs`). Codex and every ACP agent send through this client, so
 * this is the one place their origin reaches `writeChild`.
 */

const transport = vi.hoisted(() => ({
  /** Every `writeChild` call's arguments, in order. */
  writes: [] as unknown[][],
  /** Answers a request, as a quick agent does; set by the test that needs it. */
  reply: undefined as ((id: number) => void) | undefined,
}));

vi.mock("./child", () => ({
  writeChild: (...args: unknown[]) => {
    transport.writes.push(args);
    const message = JSON.parse(String(args[1])) as { id?: number; method?: string };
    if (message.method && message.id != null) {
      const id = message.id;
      queueMicrotask(() => transport.reply?.(id));
    }
    return Promise.resolve();
  },
}));

import { AcpClient } from "./acp";
import { JsonRpcClient } from "./jsonRpc";

const owner: PromptPart[] = [{ origin: "owner" }];

beforeEach(() => {
  transport.writes.length = 0;
  transport.reply = undefined;
});

describe("the origin of a write", () => {
  it("goes to writeChild with the prompt of a JSON-RPC request, and only when given", async () => {
    const client = new JsonRpcClient("s1", {});
    transport.reply = (id) =>
      client.pushLine(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));

    await client.request("turn/start", { threadId: "t" }, 0, owner);
    await client.request("turn/start", { threadId: "t" });

    expect(transport.writes).toHaveLength(2);
    expect(transport.writes[0][2]).toEqual(owner);
    expect(transport.writes[1]).toHaveLength(2);
  });

  it("goes with a notification and with an answer to the agent", async () => {
    const client = new JsonRpcClient("s1", {});

    await client.notify("session/steer", { sessionId: "a" }, owner);
    await client.respond(7, { outcome: "selected" }, [{ origin: "proxy" }]);
    await client.respond(8, { outcome: "selected" });

    expect(transport.writes.map((args) => args[2])).toEqual([
      owner,
      [{ origin: "proxy" }],
      undefined,
    ]);
    expect(transport.writes[2]).toHaveLength(2);
    expect(JSON.parse(String(transport.writes[1][1]))).toEqual({
      jsonrpc: "2.0",
      id: 7,
      result: { outcome: "selected" },
    });
  });

  it("is passed on by the ACP client", async () => {
    const client = new AcpClient("s1", {});
    transport.reply = (id) =>
      client.pushLine(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));

    await client.request("session/prompt", { sessionId: "a" }, 0, owner);
    await client.notify("session/steer", { sessionId: "a" }, owner);
    await client.respond(9, {}, [{ origin: "owner" }]);

    expect(transport.writes.map((args) => args[2])).toEqual([
      owner,
      owner,
      [{ origin: "owner" }],
    ]);
  });
});
