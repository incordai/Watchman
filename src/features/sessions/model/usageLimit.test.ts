// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { describe, expect, it } from "vitest";
import { newSession, type Session } from "./session";
import {
  formatUsageLimitReset,
  USAGE_LIMIT_RESUME_GRACE_MS,
  usageLimitResumeDue,
  withUsageLimitAccount,
} from "./usageLimit";
import { pendingComposerSwitch, shouldAskOutgoingAgent } from "./handoff";

function limited(patch: Partial<Session> = {}): Session {
  return {
    ...newSession("codex", "/tmp/project"),
    usageLimit: { resetsAt: 10_000, resumeAtReset: true },
    ...patch,
  };
}

describe("usageLimitResumeDue", () => {
  it("waits for the reset plus a grace period", () => {
    expect(usageLimitResumeDue(limited(), 10_000)).toBe(false);
    expect(
      usageLimitResumeDue(limited(), 10_000 + USAGE_LIMIT_RESUME_GRACE_MS),
    ).toBe(true);
  });

  it("only resumes idle sessions the user armed", () => {
    const later = 10_000 + USAGE_LIMIT_RESUME_GRACE_MS;
    expect(usageLimitResumeDue(limited({ busy: true }), later)).toBe(false);
    expect(
      usageLimitResumeDue(
        limited({ usageLimit: { resetsAt: 10_000 } }),
        later,
      ),
    ).toBe(false);
    expect(
      usageLimitResumeDue(limited({ usageLimit: { resumeAtReset: true } }), later),
    ).toBe(false);
  });
});

describe("formatUsageLimitReset", () => {
  it("shows the time and what is left", () => {
    const now = new Date(2026, 8, 25, 22, 34).getTime();
    const today = new Date(2026, 8, 25, 23, 50).getTime();
    expect(formatUsageLimitReset(today, now)).toMatch(/ · in 1h 16m$/);
    const tomorrow = new Date(2026, 8, 26, 3, 16).getTime();
    expect(formatUsageLimitReset(tomorrow, now)).toMatch(/26.* · in 4h 42m$/);
  });
});

describe("withUsageLimitAccount", () => {
  it("keeps the provider session when the transcript was carried over", () => {
    const original = limited({
      providerSessionId: "thread-1",
      providerAccountId: "personal",
    });
    const next = withUsageLimitAccount(original, "work", true);
    expect(next.providerAccountId).toBe("work");
    expect(next.providerSessionId).toBe("thread-1");
    expect(next.pendingSwitch).toBeUndefined();
    // Nothing to hand off: the same provider thread resumes on the new account.
    expect(pendingComposerSwitch(next)).toBeNull();
  });

  it("hands off to a new provider session without asking the limited account", () => {
    const original = limited({
      providerSessionId: "thread-1",
      providerAccountId: "personal",
      // An answered message (the handoff rule asks for an exchange: the owner, 2026-11-25), then the work.
      blocks: [
        { id: "u1", role: "user", text: "fix the app" },
        { id: "a1", role: "assistant", text: "on it" },
        {
          id: "edit",
          role: "tool",
          text: "Edit src/app.ts",
          tool: { title: "Edit src/app.ts", kind: "edit" },
        },
      ],
    });
    const next = withUsageLimitAccount(original, "work", false);
    expect(next.providerAccountId).toBe("work");
    expect(next.providerSessionId).toBeUndefined();
    expect(next.pendingSwitch).toMatchObject({
      from: "codex",
      fromProviderSessionId: "thread-1",
      fromProviderAccountId: "personal",
      skipOutgoingRecap: true,
    });
    // Same provider, different account: the next turn still hands off...
    expect(pendingComposerSwitch(next)).toBe(next.pendingSwitch);
    // ...from the transcript, since the limited account cannot answer.
    expect(shouldAskOutgoingAgent(next)).toBe(false);
    expect(
      shouldAskOutgoingAgent({
        ...next,
        pendingSwitch: { ...next.pendingSwitch!, skipOutgoingRecap: undefined },
      }),
    ).toBe(true);
  });
});
