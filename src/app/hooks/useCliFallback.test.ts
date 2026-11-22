// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { newSession, type Block, type Session } from "../../features/sessions/model/session";
import { CONTINUE_PROMPT } from "../../features/sessions/model/inFlight";
import { endedOn, fallbackPrompt, withCliFallback } from "./useCliFallback";

const block = (role: Block["role"], text: string, extra: Partial<Block> = {}): Block => ({ id: `${role}-${text.length}-${Math.random()}`, role, text, ...extra });
const error = (text: string) => block("system", text, { notice: "error" });

function session(patch: Partial<Session> = {}): Session {
  return { ...newSession("claude", "/tmp/project"), providerSessionId: "p-1", ...patch };
}

describe("endedOn", () => {
  it("reads the owner's Watchman session 80544781 as a login that reached its time limit", () => {
    const s = session({
      blocks: [block("user", "fix the cue ball"), error("authentication_failed: Failed to authenticate: this login reached its time limit and cannot be renewed")],
    });
    expect(endedOn(s)?.failure.reason).toBe("token_expired");
  });

  it("reads a usage-limited session, unless the owner armed it to resume at the reset", () => {
    expect(endedOn(session({ usageLimit: { resetsAt: 5_000 } }))?.failure.reason).toBe("usage_limit");
    expect(endedOn(session({ usageLimit: { resetsAt: 5_000, resumeAtReset: true } }))).toBeNull();
  });

  it("is null while the session works, after the owner moved on, or for an error that names no reason", () => {
    const failed = [block("user", "go"), error("claude exited 1 with no answer")];
    expect(endedOn(session({ blocks: failed, busy: true }))).toBeNull();
    expect(endedOn(session({ blocks: [...failed, block("user", "try again")] }))).toBeNull();
    expect(endedOn(session({ blocks: [block("user", "go"), error("the prompt was too long for this model")] }))).toBeNull();
    expect(endedOn(session({ blocks: failed, worktreeRemoved: true }))).toBeNull();
  });

  it("gives each failure its own id, so one is acted on once", () => {
    const first = session({ blocks: [block("user", "a"), error("Not authenticated")] });
    const second = session({ blocks: [block("user", "a"), error("Not authenticated")] });
    expect(endedOn(first)?.id).not.toBe(endedOn(second)?.id);
  });
});

describe("fallbackPrompt", () => {
  it("sends the owner's request again when the agent failed before doing anything on it", () => {
    expect(fallbackPrompt(session({ blocks: [block("user", "fix the cue ball"), error("Not authenticated")] }))).toBe("fix the cue ball");
  });

  it("sends the plain continue when the agent had worked", () => {
    const worked = session({ blocks: [block("user", "fix the cue ball"), block("assistant", "I changed the friction."), error("Claude AI usage limit reached")] });
    expect(fallbackPrompt(worked)).toBe(CONTINUE_PROMPT);
    expect(fallbackPrompt(session({ blocks: [error("Not authenticated")] }))).toBe(CONTINUE_PROMPT);
  });
});

describe("withCliFallback", () => {
  it("starts the next agent on a new thread that reads the handoff, with no recap asked of the outgoing one", () => {
    const s = session({ model: "claude:opus", usageLimit: { resetsAt: 1 }, blocks: [block("user", "go"), error("x")] });
    const next = withCliFallback(s, "codex", "codex:gpt-5.6-sol", {});
    expect(next.harness).toBe("codex");
    expect(next.model).toBe("codex:gpt-5.6-sol");
    expect(next.providerSessionId).toBeUndefined();
    expect(next.usageLimit).toBeUndefined();
    expect(next.pendingSwitch).toMatchObject({ from: "claude", fromModel: "claude:opus", fromProviderSessionId: "p-1", skipOutgoingRecap: true });
  });

  it("keeps the thread when only the model changes inside the same agent", () => {
    const next = withCliFallback(session({ model: "claude:opus" }), "claude", "claude:sonnet", {});
    expect(next.harness).toBe("claude");
    expect(next.model).toBe("claude:sonnet");
    expect(next.providerSessionId).toBe("p-1");
    expect(next.pendingSwitch).toBeUndefined();
  });

  it("keeps the first agent a chain of moves began on as the one to come back to", () => {
    const first = withCliFallback(session({ model: "claude:opus" }), "codex", "codex:gpt-5.6-sol", {});
    const second = withCliFallback(first, "copilot", "copilot:auto", {});
    expect(second.pendingSwitch).toMatchObject({ from: "claude", skipOutgoingRecap: true });
    expect(second.harness).toBe("copilot");
  });
});
