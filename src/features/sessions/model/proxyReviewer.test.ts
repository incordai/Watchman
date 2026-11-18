// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it, vi } from "vitest";
import { createProxyReviewer } from "./proxyReviewer";
import { verdictDecision, usesProxyReview } from "../../memory/model/proxyReview";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const requested = (requestId: number) =>
  ({ type: "approval.requested", requestId, title: "Bash: cargo test", kind: "execute" }) as const;

function setup(overrides: Partial<Parameters<typeof createProxyReviewer>[0]> = {}) {
  const respond = vi.fn();
  const settle = vi.fn(() => Promise.resolve({}));
  const reviewer = createProxyReviewer({
    getSession: () => ({ harness: "claude", runtimeMode: "auto", cwd: "D:/p" }),
    respond,
    raise: vi.fn(() => Promise.resolve("tok")),
    wait: vi.fn(() => Promise.resolve({ verb: "approve", note: "", reason: "", by: "proxy" })),
    settle,
    watch: () => undefined,
    ...overrides,
  });
  return { reviewer, respond, settle };
}

describe("proxy review", () => {
  it("applies only to Auto on the CLIs the engine runs", () => {
    expect(usesProxyReview("claude", "auto")).toBe(true);
    expect(usesProxyReview("antigravity", "auto")).toBe(true);
    expect(usesProxyReview("codex", "supervised")).toBe(false);
    expect(usesProxyReview("grok", "auto")).toBe(false);
  });

  it("maps the proxy's verbs, leaving the rest to the owner", () => {
    expect(verdictDecision("approve")).toBe("allow");
    expect(verdictDecision("dismiss")).toBe("deny");
    expect(verdictDecision("change")).toBe("deny");
    expect(verdictDecision("hold")).toBeNull();
  });

  it("answers the CLI with the proxy's verdict", async () => {
    const { reviewer, respond } = setup();
    reviewer.onRequested("s1", requested(7));
    await flush();
    expect(respond).toHaveBeenCalledWith("s1", 7, "allow");
  });

  it("keeps waiting while the card is escalated", async () => {
    const wait = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ verb: "dismiss", note: "", reason: "", by: "owner" });
    const { reviewer, respond } = setup({ wait });
    reviewer.onRequested("s1", requested(1));
    await flush();
    await flush();
    expect(wait).toHaveBeenCalledTimes(2);
    expect(respond).toHaveBeenCalledWith("s1", 1, "deny");
  });

  it("never answers when the engine declines or cannot be reached", async () => {
    const declined = setup({ raise: vi.fn(() => Promise.resolve(null)) });
    declined.reviewer.onRequested("s1", requested(1));
    const down = setup({ raise: vi.fn(() => Promise.reject(new Error("down"))) });
    down.reviewer.onRequested("s1", requested(2));
    await flush();
    expect(declined.respond).not.toHaveBeenCalled();
    expect(down.respond).not.toHaveBeenCalled();
  });

  it("tells the app when the request is the owner's after all, with the proxy's reason", async () => {
    const onOwnerDecides = vi.fn();
    const held = setup({
      onOwnerDecides,
      wait: vi.fn(() => Promise.resolve({ verb: "hold", note: "", reason: "touches prod config", by: "proxy" })),
    });
    held.reviewer.onRequested("s1", requested(1));
    const declined = setup({ onOwnerDecides, raise: vi.fn(() => Promise.resolve(null)) });
    declined.reviewer.onRequested("s2", requested(2));
    await flush();
    expect(onOwnerDecides).toHaveBeenCalledWith("s1", expect.objectContaining({ requestId: 1 }), "touches prod config");
    expect(onOwnerDecides).toHaveBeenCalledWith("s2", expect.objectContaining({ requestId: 2 }), undefined);
    // The proxy deciding is not the owner's turn.
    const decided = setup({ onOwnerDecides: vi.fn() });
    decided.reviewer.onRequested("s3", requested(3));
    await flush();
    expect(onOwnerDecides).toHaveBeenCalledTimes(2);
  });

  it("leaves other sessions alone", async () => {
    const raise = vi.fn(() => Promise.resolve("tok"));
    const { reviewer, respond } = setup({
      raise,
      getSession: () => ({ harness: "claude", runtimeMode: "supervised", cwd: "D:/p" }),
    });
    reviewer.onRequested("s1", requested(1));
    await flush();
    expect(raise).not.toHaveBeenCalled();
    expect(respond).not.toHaveBeenCalled();
  });

  it("closes the card when the owner answers first", async () => {
    let release: (value: null) => void = () => undefined;
    const wait = vi.fn(() => new Promise<null>((resolve) => (release = resolve)));
    const { reviewer, respond, settle } = setup({ wait });
    reviewer.onRequested("s1", requested(3));
    await flush();
    reviewer.onResolved("s1", { type: "approval.resolved", requestId: 3, decision: "allow" });
    release(null);
    await flush();
    expect(settle).toHaveBeenCalledWith("tok", "allow");
    expect(respond).not.toHaveBeenCalled();
  });
});
