// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

import { emailHost, releaseSessionInboxes } from "./agentEmail";

describe("the email host", () => {
  // A block, not `() => invoke.mockReset()`: a function a hook returns is run after the test as its teardown, and the mock
  // returns itself, so with a rejecting implementation that teardown call would be the failure.
  beforeEach(() => {
    invoke.mockReset();
  });

  it("names the session on every native call, so a foreign inbox is refused there", async () => {
    invoke.mockResolvedValue(undefined);
    await emailHost.create("s1", "local");
    await emailHost.wait("s1", "inbox-1", { from: "app.example" }, 20);
    await emailHost.remove("s1", "inbox-1");
    expect(invoke.mock.calls).toEqual([
      ["agent_email_new", { sessionId: "s1", via: "local" }],
      ["agent_email_wait", { sessionId: "s1", id: "inbox-1", from: "app.example", subject: null, wait: 20 }],
      ["agent_email_delete", { sessionId: "s1", id: "inbox-1" }],
    ]);
  });

  it("removes a session's inboxes when it ends", async () => {
    invoke.mockResolvedValue(2);
    await releaseSessionInboxes("s9");
    expect(invoke).toHaveBeenCalledWith("agent_email_end", { sessionId: "s9" });
  });

  it("never holds a session's removal up, whatever the native side says", async () => {
    invoke.mockRejectedValue(new Error("no native side"));
    await expect(releaseSessionInboxes("s9")).resolves.toBeUndefined();
  });
});
