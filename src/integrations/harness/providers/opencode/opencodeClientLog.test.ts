// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * OpenCode's output is an event stream and its input is HTTP, both read and sent in Rust
 * (`harness.rs` harness_sse_open, harness_http). A chat's client marks the requests that carry a
 * prompt or an answer, and the stream's open, for the session event log
 * (`src-tauri/src/session_events_opencode.rs`); a helper's client marks nothing.
 */

const mocks = vi.hoisted(() => ({
  harnessHttp: vi.fn(),
  openHarnessSse: vi.fn(),
  watchSse: vi.fn(),
}));

vi.mock("../../core/child", () => ({
  closeHarnessSse: vi.fn(),
  harnessHttp: mocks.harnessHttp,
  openHarnessSse: mocks.openHarnessSse,
  watchSse: mocks.watchSse,
}));

import { OpenCodeClient } from "./opencodeClient";

const BASE = "http://127.0.0.1:4096";
const model = { providerID: "p", modelID: "m" };
const parts = [{ type: "text" as const, text: "fix it" }];

const lastCall = () => mocks.harnessHttp.mock.calls.at(-1)![0] as Record<string, unknown>;

beforeEach(() => {
  mocks.harnessHttp.mockReset();
  mocks.harnessHttp.mockResolvedValue({ status: 200, body: "{}" });
  mocks.openHarnessSse.mockReset();
  mocks.openHarnessSse.mockResolvedValue(undefined);
  mocks.watchSse.mockReset();
});

describe("a chat's OpenCode requests are logged under its session", () => {
  it.each(["v1", "v2"] as const)("marks a prompt with who wrote it (%s)", async (generation) => {
    const client = new OpenCodeClient(BASE,"/repo", generation);
    client.logSessionId = "watchman-1";

    await client.promptAsync({
      sessionID: "ses_1",
      model,
      parts,
      origin: [{ origin: "owner" }],
    });

    const call = lastCall();
    expect(String(call.url)).toMatch(/\/session\/ses_1\/prompt(_async)?\?/);
    expect(call.log).toEqual({ sessionId: "watchman-1", origin: [{ origin: "owner" }] });
  });

  it("marks a prompt without an origin as the chat's with none, so the desktop calls it automated", async () => {
    const client = new OpenCodeClient(BASE,"/repo");
    client.logSessionId = "watchman-1";

    await client.promptAsync({ sessionID: "ses_1", model, parts });

    expect(lastCall().log).toEqual({ sessionId: "watchman-1" });
  });

  it("marks a compaction, an abort and the answers with their origin", async () => {
    const client = new OpenCodeClient(BASE,"/repo");
    client.logSessionId = "watchman-1";

    await client.summarizeSession("ses_1", model, [{ origin: "automated:compaction" }]);
    expect(lastCall().log).toEqual({
      sessionId: "watchman-1",
      origin: [{ origin: "automated:compaction" }],
    });

    await client.abortSession("ses_1");
    expect(lastCall().log).toEqual({ sessionId: "watchman-1" });

    await client.replyPermission("per_1", "once", [{ origin: "proxy" }]);
    expect(lastCall().log).toEqual({ sessionId: "watchman-1", origin: [{ origin: "proxy" }] });

    await client.replyQuestion("q_1", [["a"]], [{ origin: "owner" }]);
    expect(lastCall().log).toEqual({ sessionId: "watchman-1", origin: [{ origin: "owner" }] });

    await client.rejectQuestion("q_1", [{ origin: "owner" }]);
    expect(lastCall().log).toEqual({ sessionId: "watchman-1", origin: [{ origin: "owner" }] });
  });

  it("asks nothing to be logged for a helper's client, or for a read", async () => {
    const helper = new OpenCodeClient(BASE,"/repo");
    await helper.promptAsync({ sessionID: "ses_1", model, parts, origin: [{ origin: "owner" }] });
    expect(lastCall()).not.toHaveProperty("log");

    const chat = new OpenCodeClient(BASE,"/repo");
    chat.logSessionId = "watchman-1";
    await chat.getMessages("ses_1");
    expect(lastCall()).not.toHaveProperty("log");
  });
});

describe("a chat's OpenCode stream is logged where it is read", () => {
  it("hands the log request to the open, and leaves a helper's open as it was", async () => {
    const client = new OpenCodeClient(BASE,"/repo");

    await client.subscribeEvents("watchman-1", () => undefined, undefined, {
      agent: "opencode",
      providerSessionId: "ses_1",
    });
    expect(mocks.openHarnessSse.mock.calls[0][3]).toEqual({
      agent: "opencode",
      providerSessionId: "ses_1",
    });

    await client.subscribeEvents("helper", () => undefined);
    expect(mocks.openHarnessSse.mock.calls[1]).toHaveLength(3);
  });
});
