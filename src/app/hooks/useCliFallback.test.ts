// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

// @vitest-environment happy-dom
import { act, createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type Block, type HarnessId, type Session } from "../../features/sessions/model/session";
import { CONTINUE_PROMPT } from "../../features/sessions/model/inFlight";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  saveProviderAccount,
  selectProviderAccount,
  setDefaultProviderAccount,
  type ProviderAccountProvider,
} from "../../features/providers/model/providerAccounts";
import type { ProviderRateLimits, RateLimitProvider } from "../../features/providers/model/rateLimits";
import {
  clearCachedRateLimits,
  setCachedRateLimits,
} from "../../features/providers/model/rateLimitsCache";
import {
  clearHarnessStandingForTest,
  getSharedStanding,
} from "../../features/providers/model/cliFallback";
import { setHarnessModels } from "../../features/sessions/model/models";
import { setHarnessAvailability } from "../../integrations/harness/core/availabilityState";
import { markTurnInterrupted } from "../../features/sessions/model/inFlight";
import { noteOwnerSpoke, noteOwnerStop } from "../../features/sessions/model/heartbeat";
import { setCachedSubagentLimitForTest } from "../../features/settings/model/subagentLimit";
import { nearLimitPrompt } from "../../features/providers/model/cliFallback";
import {
  bestAccountIdForHarness,
  endedOn,
  fallbackPrompt,
  useCliFallback,
  withCliFallback,
} from "./useCliFallback";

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

function limitsAt(
  provider: RateLimitProvider,
  usedPercent: number,
  overrides: Partial<ProviderRateLimits> = {},
): ProviderRateLimits {
  return {
    provider,
    session: { usedPercent, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 },
    weekly: { usedPercent, windowMinutes: 10_080, resetsAt: Date.now() + 86_400_000 },
    monthly: null,
    resetCredits: null,
    updatedAt: Date.now(),
    error: null,
    status: "ok",
    ...overrides,
  };
}

function agyGroupLimits(geminiUsed: number, claudeUsed: number): ProviderRateLimits {
  const resetsAt = Date.now() + 3_600_000;
  return {
    provider: "antigravity",
    session: { usedPercent: Math.max(geminiUsed, claudeUsed), windowMinutes: 300, resetsAt },
    weekly: null,
    monthly: null,
    resetCredits: null,
    updatedAt: Date.now(),
    error: null,
    status: "ok",
    groups: [
      {
        label: "Gemini Models",
        session: { usedPercent: geminiUsed, windowMinutes: 300, resetsAt },
        weekly: null,
      },
      {
        label: "Claude and GPT models",
        session: { usedPercent: claudeUsed, windowMinutes: 300, resetsAt },
        weekly: null,
      },
    ],
  };
}

describe("bestAccountIdForHarness", () => {
  beforeEach(() => {
    localStorage.clear();
    clearCachedRateLimits();
    clearHarnessStandingForTest();
  });

  it("prefers the chosen default account when healthy and falls back to the roomiest account when low or exhausted", () => {
    saveProviderAccount({ id: "acct-b", provider: "codex", label: "Work" });
    saveProviderAccount({ id: "acct-c", provider: "codex", label: "Reserve" });
    setDefaultProviderAccount("codex", "acct-b");

    setCachedRateLimits("codex", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("codex", 10));
    setCachedRateLimits("codex", "acct-b", limitsAt("codex", 40));
    setCachedRateLimits("codex", "acct-c", limitsAt("codex", 5));

    // Chosen default has plenty of headroom (> 5%), so it wins.
    expect(bestAccountIdForHarness("codex", Date.now())).toBe("acct-b");

    // Once the chosen default drops to 98% used (2% left), picks roomiest healthy account.
    setCachedRateLimits("codex", "acct-b", limitsAt("codex", 98));
    expect(bestAccountIdForHarness("codex", Date.now())).toBe("acct-c");
  });

  it("respects Antigravity model groups when choosing the best account", () => {
    saveProviderAccount({ id: "agy-b", provider: "antigravity", label: "AGY B" });
    saveProviderAccount({ id: "agy-c", provider: "antigravity", label: "AGY C" });
    setCachedRateLimits("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID, agyGroupLimits(98, 10));
    setCachedRateLimits("antigravity", "agy-b", agyGroupLimits(99, 10));
    setCachedRateLimits("antigravity", "agy-c", agyGroupLimits(20, 99));

    expect(
      bestAccountIdForHarness("antigravity", Date.now(), "antigravity:gemini-3.8-flash"),
    ).toBe("agy-c");
  });
});

describe("useCliFallback same-company A -> B -> C and cross-provider fallback", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    clearCachedRateLimits();
    clearHarnessStandingForTest();
    setHarnessAvailability({
      claude: true,
      codex: true,
      incode: false,
      cursor: false,
      grok: false,
      opencode: false,
      pi: false,
      omp: false,
      fx: false,
      hermes: false,
      antigravity: true,
      copilot: false,
      local: false,
      api: false,
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    localStorage.clear();
    clearCachedRateLimits();
    clearHarnessStandingForTest();
    vi.unstubAllGlobals();
  });

  function mountHook(initial: Session) {
    const submitted: Array<{ sessionId: string; text: string; origin?: string }> = [];
    const events: Array<{ sessionId: string; text?: string }> = [];
    let latest: Session[] = [initial];
    let updateSessions!: (updater: (prev: Session[]) => Session[]) => void;

    function Harness() {
      const [sessions, setSessions] = useState<Session[]>([initial]);
      const sessionsRef = useRef(sessions);
      sessionsRef.current = sessions;
      latest = sessions;
      updateSessions = (updater) => {
        setSessions((prev) => {
          const next = updater(prev);
          sessionsRef.current = next;
          return next;
        });
      };
      useCliFallback({
        sessions,
        sessionsRef,
        setSessions,
        enqueueHarnessEvent: (sessionId, event) => {
          events.push({ sessionId, text: "text" in event ? event.text : undefined });
        },
        flushHarnessEvents: () => {},
        onSubmit: (sessionId, text, _attachments, options) => {
          submitted.push({ sessionId, text, origin: options?.origin });
        },
      });
      return null;
    }

    act(() => root.render(createElement(Harness)));
    return {
      current: () => latest[0]!,
      update: (fn: (s: Session) => Session) =>
        act(() => updateSessions((all) => all.map((entry) => fn(entry)))),
      submitted,
      events,
    };
  }

  function addAccounts(provider: ProviderAccountProvider, ids: string[]) {
    for (const id of ids) {
      saveProviderAccount({ id, provider, label: id });
    }
  }

  it("chains Claude A -> B -> C at 95%/98% with session handoff packet (pendingSwitch)", () => {
    addAccounts("claude", ["acct-b", "acct-c"]);
    setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("claude", 95));
    setCachedRateLimits("claude", "acct-b", limitsAt("claude", 15));
    setCachedRateLimits("claude", "acct-c", limitsAt("claude", 40));

    const start = session({
      harness: "claude",
      model: "claude:opus",
      providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
      providerSessionId: "ps-a",
      blocks: [block("user", "build feature"), block("assistant", "working")],
    });
    const harness = mountHook(start);

    // At 95% used (5% left), asks Account A to write the handoff packet.
    expect(harness.submitted).toHaveLength(1);
    expect(harness.submitted[0]?.origin).toBe("automated:near_limit_handoff");
    expect(harness.current().providerAccountId).toBe(DEFAULT_PROVIDER_ACCOUNT_ID);

    // Account A finishes writing handoff and usage reaches 98% (2% left) -> switches to Account B with pendingSwitch!
    act(() => {
      setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("claude", 98));
    });
    harness.update((s) => ({
      ...s,
      blocks: [...s.blocks, block("assistant", "handoff saved")],
    }));

    expect(harness.current().providerAccountId).toBe("acct-b");
    expect(harness.current().providerSessionId).toBeUndefined();
    expect(harness.current().pendingSwitch).toMatchObject({
      from: "claude",
      fromProviderSessionId: "ps-a",
      fromProviderAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
      skipOutgoingRecap: true,
    });
    expect(harness.submitted.at(-1)).toMatchObject({
      origin: "automated:cli_fallback",
      text: CONTINUE_PROMPT,
    });

    // Account B runs turns (consuming pendingSwitch) and later hits 95% -> asks Account B for a new handoff!
    harness.update((s) => ({
      ...s,
      providerSessionId: "ps-b",
      pendingSwitch: undefined,
      blocks: [...s.blocks, block("assistant", "continued on B")],
    }));
    act(() => {
      setCachedRateLimits("claude", "acct-b", limitsAt("claude", 95));
    });
    expect(harness.submitted.at(-1)?.origin).toBe("automated:near_limit_handoff");

    // Account B writes handoff and hits 98% -> switches B -> C with pendingSwitch!
    act(() => {
      setCachedRateLimits("claude", "acct-b", limitsAt("claude", 98));
    });
    harness.update((s) => ({
      ...s,
      blocks: [...s.blocks, block("assistant", "handoff B saved")],
    }));

    expect(harness.current().providerAccountId).toBe("acct-c");
    expect(harness.current().providerSessionId).toBeUndefined();
    expect(harness.current().pendingSwitch).toMatchObject({
      from: "claude",
      fromProviderSessionId: "ps-b",
      fromProviderAccountId: "acct-b",
      skipOutgoingRecap: true,
    });
    expect(harness.submitted.at(-1)?.origin).toBe("automated:cli_fallback");
  });

  it("switches accounts immediately at 98% without wasting a handoff turn, even when busy workers fill auto-launch slots", () => {
    addAccounts("antigravity", ["agy-b"]);
    setCachedRateLimits("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID, agyGroupLimits(98, 98));
    setCachedRateLimits("antigravity", "agy-b", agyGroupLimits(10, 10));

    // Simulate 2 busy sibling workers filling the default subagent limit (slots === 0).
    const busy1 = session({ id: "busy-1", busy: true });
    const busy2 = session({ id: "busy-2", busy: true });
    const target = session({
      id: "inveda-lead",
      harness: "antigravity",
      model: "antigravity:gemini-4-hydrogen",
      providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
      providerSessionId: "agy-sess-1",
      blocks: [block("user", "continue inveda"), block("assistant", "step done")],
    });
    const submitted: Array<{ id: string; text: string; origin?: string }> = [];
    let currentSessions = [busy1, busy2, target];
    const sessionsRef = { current: currentSessions };
    const setSessions = (next: Session[] | ((all: Session[]) => Session[])) => {
      currentSessions = typeof next === "function" ? next(currentSessions) : next;
      sessionsRef.current = currentSessions;
    };
    const root = document.createElement("div");
    const reactRoot = createRoot(root);
    function Harness({ list }: { list: Session[] }) {
      useCliFallback({
        sessions: list,
        sessionsRef,
        setSessions,
        enqueueHarnessEvent: () => {},
        flushHarnessEvents: () => {},
        onSubmit: (id, text, _att, opts) => {
          submitted.push({ id, text, origin: opts?.origin });
        },
      });
      return null;
    }
    act(() => {
      reactRoot.render(createElement(Harness, { list: currentSessions }));
    });
    const updated = currentSessions.find((s) => s.id === "inveda-lead");
    expect(updated?.providerAccountId).toBe("agy-b");
    expect(submitted.at(-1)?.origin).toBe("automated:cli_fallback");
    act(() => {
      reactRoot.unmount();
    });
  });

  it("chains Codex A -> B -> C on usageLimit even without resetsAt", () => {
    addAccounts("codex", ["codex-b", "codex-c"]);
    setCachedRateLimits("codex", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("codex", 100));
    setCachedRateLimits("codex", "codex-b", limitsAt("codex", 20));
    setCachedRateLimits("codex", "codex-c", limitsAt("codex", 50));

    const harness = mountHook(
      session({
        harness: "codex",
        model: "codex:gpt-5.6-sol",
        providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
        providerSessionId: "codex-ps-a",
        usageLimit: {},
        blocks: [block("user", "fix bug"), block("assistant", "started")],
      }),
    );

    expect(harness.current().providerAccountId).toBe("codex-b");
    expect(harness.current().usageLimit).toBeUndefined();
    expect(harness.current().pendingSwitch).toMatchObject({
      from: "codex",
      fromProviderAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
      skipOutgoingRecap: true,
    });

    // Account B later hits usageLimit with no resetsAt -> switches to Account C!
    act(() => {
      setCachedRateLimits("codex", "codex-b", limitsAt("codex", 100));
    });
    harness.update((s) => ({
      ...s,
      providerSessionId: "codex-ps-b",
      pendingSwitch: undefined,
      usageLimit: {},
      blocks: [...s.blocks, block("assistant", "did more")],
    }));

    expect(harness.current().providerAccountId).toBe("codex-c");
    expect(harness.current().pendingSwitch).toMatchObject({
      from: "codex",
      fromProviderAccountId: "codex-b",
      skipOutgoingRecap: true,
    });
  });

  it("chains Antigravity A -> B -> C based on the active model group's headroom", () => {
    addAccounts("antigravity", ["agy-b", "agy-c"]);
    // Account A Gemini at 98%, Account B Gemini at 99% (Claude 10%), Account C Gemini at 25%
    setCachedRateLimits("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID, agyGroupLimits(95, 10));
    setCachedRateLimits("antigravity", "agy-b", agyGroupLimits(99, 10));
    setCachedRateLimits("antigravity", "agy-c", agyGroupLimits(25, 90));

    const harness = mountHook(
      session({
        harness: "antigravity",
        model: "antigravity:gemini-3.8-flash",
        providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
        providerSessionId: "agy-conv-a",
        blocks: [block("user", "ship it"), block("assistant", "halfway")],
      }),
    );

    // 95% on Gemini asks for handoff.
    expect(harness.submitted.at(-1)?.origin).toBe("automated:near_limit_handoff");

    // 98% on Gemini skips agy-b (Gemini 99%) and picks agy-c (Gemini 25% used = 75% left) with pendingSwitch!
    act(() => {
      setCachedRateLimits("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID, agyGroupLimits(98, 10));
    });
    harness.update((s) => ({
      ...s,
      blocks: [...s.blocks, block("assistant", "handoff saved")],
    }));

    expect(harness.current().harness).toBe("antigravity");
    expect(harness.current().providerAccountId).toBe("agy-c");
    expect(harness.current().pendingSwitch).toMatchObject({
      from: "antigravity",
      fromProviderSessionId: "agy-conv-a",
      fromProviderAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
      skipOutgoingRecap: true,
    });
  });

  it("sets the best target account on cross-provider fallback when all same-provider accounts are exhausted", () => {
    addAccounts("codex", ["codex-work"]);
    setDefaultProviderAccount("codex", "codex-work");
    setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("claude", 100));
    setCachedRateLimits("codex", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("codex", 99));
    setCachedRateLimits("codex", "codex-work", limitsAt("codex", 15));
    setCachedRateLimits("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID, agyGroupLimits(99, 99));

    const harness = mountHook(
      session({
        harness: "claude",
        model: "claude:opus",
        providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
        usageLimit: { resetsAt: Date.now() + 60_000 },
        blocks: [block("user", "continue"), block("assistant", "done part 1")],
      }),
    );

    expect(harness.current().harness).toBe("codex" as HarnessId);
    expect(harness.current().providerAccountId).toBe("codex-work");
    expect(harness.current().pendingSwitch).toMatchObject({
      from: "claude",
      skipOutgoingRecap: true,
    });
  });

  it("never ping-pongs A <-> B when the rate-limit cache is stale after failure", () => {
    addAccounts("claude", ["acct-b"]);
    // Both Claude accounts look healthy in a stale cache, and Codex is healthy.
    setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("claude", 20));
    setCachedRateLimits("claude", "acct-b", limitsAt("claude", 20));
    setCachedRateLimits("codex", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("codex", 10));
    setCachedRateLimits("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID, agyGroupLimits(99, 99));

    const harness = mountHook(
      session({
        harness: "claude",
        model: "claude:opus",
        providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
        providerSessionId: "ps-a",
        usageLimit: {},
        blocks: [block("user", "work"), block("assistant", "step 1")],
      }),
    );

    // First failure switches A -> B.
    expect(harness.current().harness).toBe("claude");
    expect(harness.current().providerAccountId).toBe("acct-b");

    // Account B then hits a limit while Account A's cache is STILL stale at 20% used:
    // must NOT ping-pong back to Account A; falls back cross-provider to Codex instead.
    harness.update((s) => ({
      ...s,
      providerSessionId: "ps-b",
      pendingSwitch: undefined,
      usageLimit: {},
      blocks: [...s.blocks, block("assistant", "step 2")],
    }));

    expect(harness.current().harness).toBe("codex");
    expect(harness.current().providerAccountId).toBe(DEFAULT_PROVIDER_ACCOUNT_ID);
  });

  it("falls back to Antigravity's healthy model group instead of locking out Antigravity when all accounts are out on Gemini", () => {
    setHarnessModels("antigravity", [
      {
        id: "antigravity:gemini-3.8-flash-high",
        harness: "antigravity",
        name: "Gemini 3.8 Flash (High)",
        nativeId: "gemini-3.8-flash-high",
      },
      {
        id: "antigravity:claude-sonnet-4-6",
        harness: "antigravity",
        name: "Claude Sonnet 4.6",
        nativeId: "claude-sonnet-4-6",
      },
    ]);
    addAccounts("antigravity", ["agy-b"]);
    // Both accounts exhausted on Gemini (95% -> 98%), healthy on Claude/GPT (10% used).
    setCachedRateLimits("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID, agyGroupLimits(95, 10));
    setCachedRateLimits("antigravity", "agy-b", agyGroupLimits(99, 10));
    setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("claude", 99));
    setCachedRateLimits("codex", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("codex", 99));

    const harness = mountHook(
      session({
        harness: "antigravity",
        model: "antigravity:gemini-3.8-flash-high",
        providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
        providerSessionId: "agy-conv-1",
        blocks: [block("user", "build"), block("assistant", "working")],
      }),
    );

    expect(harness.submitted[harness.submitted.length - 1]?.origin).toBe(
      "automated:near_limit_handoff",
    );

    act(() => {
      setCachedRateLimits("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID, agyGroupLimits(98, 10));
    });
    harness.update((s) => ({
      ...s,
      blocks: [...s.blocks, block("assistant", "handoff saved")],
    }));

    // Stays on Antigravity, switches to healthy Claude/GPT model group, and does NOT lock out Antigravity!
    expect(harness.current().harness).toBe("antigravity");
    expect(harness.current().model).toBe("antigravity:claude-sonnet-4-6");
    expect(getSharedStanding().has("antigravity")).toBe(false);
  });

  it("enters Antigravity on cross-provider fallback when Gemini is exhausted but Claude/GPT group is healthy", () => {
    setHarnessModels("antigravity", [
      {
        id: "antigravity:gemini-3.8-flash-high",
        harness: "antigravity",
        name: "Gemini 3.8 Flash (High)",
        nativeId: "gemini-3.8-flash-high",
      },
      {
        id: "antigravity:claude-sonnet-4-6",
        harness: "antigravity",
        name: "Claude Sonnet 4.6",
        nativeId: "claude-sonnet-4-6",
      },
    ]);
    setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("claude", 100));
    setCachedRateLimits("codex", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("codex", 99));
    // Gemini exhausted (99%), Claude/GPT group healthy (10% used = 90% left).
    setCachedRateLimits("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID, agyGroupLimits(99, 10));

    const harness = mountHook(
      session({
        harness: "claude",
        model: "claude:opus",
        providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
        usageLimit: {},
        blocks: [block("user", "continue"), block("assistant", "part 1")],
      }),
    );

    expect(harness.current().harness).toBe("antigravity");
    expect(harness.current().model).toBe("antigravity:claude-sonnet-4-6");
  });

  it("monitors the project-selected account when session.providerAccountId is unset", () => {
    addAccounts("claude", ["acct-proj"]);
    selectProviderAccount("claude", "/tmp/project", "acct-proj");
    setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("claude", 10));
    setCachedRateLimits("claude", "acct-proj", limitsAt("claude", 95));

    const harness = mountHook(
      session({
        harness: "claude",
        cwd: "/tmp/project",
        model: "claude:opus",
        providerAccountId: undefined,
        blocks: [block("user", "go"), block("assistant", "step 1")],
      }),
    );

    expect(harness.submitted).toHaveLength(1);
    expect(harness.submitted[0]?.origin).toBe("automated:near_limit_handoff");
  });

  it("keys handoffAsked per account so manually switching from Account A (95%) to Account B (97%) asks Account B for a handoff", () => {
    addAccounts("claude", ["acct-b", "acct-c"]);
    setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("claude", 95));
    setCachedRateLimits("claude", "acct-b", limitsAt("claude", 97));
    setCachedRateLimits("claude", "acct-c", limitsAt("claude", 10));

    const harness = mountHook(
      session({
        harness: "claude",
        model: "claude:opus",
        providerAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
        providerSessionId: "ps-a",
        blocks: [block("user", "go"), block("assistant", "step 1")],
      }),
    );

    // Account A at 95% is asked for handoff.
    expect(harness.submitted).toHaveLength(1);
    expect(harness.submitted[0]?.origin).toBe("automated:near_limit_handoff");

    // Account A finishes its turn, and user manually switches to Account B (already at 97% used = 3% left).
    harness.update((s) => ({
      ...s,
      providerAccountId: "acct-b",
      providerSessionId: "ps-b",
      blocks: [...s.blocks, block("assistant", "handoff A saved")],
    }));

    // Must ask Account B for a handoff first, NOT jump straight to Account C!
    expect(harness.current().providerAccountId).toBe("acct-b");
    expect(harness.submitted).toHaveLength(2);
    expect(harness.submitted[1]?.origin).toBe("automated:near_limit_handoff");
  });

  it("never triggers near-limit handoff on blank, stale restored, interrupted, or owner-stopped tabs, and caps launches at subagentLimit", () => {
    setCachedSubagentLimitForTest(2);
    setCachedRateLimits("antigravity", DEFAULT_PROVIDER_ACCOUNT_ID, agyGroupLimits(99, 99));
    setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("claude", 95));

    const blankTab = session({
      harness: "antigravity",
      model: "antigravity:gemini-3.8-flash",
      providerSessionId: undefined,
      blocks: [],
    });
    const staleTab = session({
      harness: "antigravity",
      model: "antigravity:gemini-3.8-flash",
      providerSessionId: "old-ps",
      blocks: [
        block("user", "old request from yesterday", { startedAt: Date.now() - 60_000 }),
        block("assistant", "done"),
      ],
    });
    const interruptedTab = markTurnInterrupted(
      session({
        harness: "antigravity",
        model: "antigravity:gemini-3.8-flash",
        providerSessionId: "int-ps",
        blocks: [block("user", "active work"), block("assistant", "halfway")],
      }),
    );
    const alreadyHandedOff = session({
      harness: "antigravity",
      model: "antigravity:gemini-3.8-flash",
      providerSessionId: "ho-ps",
      blocks: [block("user", nearLimitPrompt("antigravity", 1)), block("assistant", "saved")],
    });
    const stoppedTab = session({
      harness: "claude",
      model: "claude:opus",
      providerSessionId: "stop-ps",
      blocks: [block("user", "stop me"), block("assistant", "working")],
    });
    noteOwnerStop(stoppedTab.id);

    // Three eligible active sessions — concurrency limit is 2, so at most 2 may be submitted.
    const active1 = session({
      harness: "claude",
      model: "claude:opus",
      providerSessionId: "ps-1",
      blocks: [block("user", "task 1"), block("assistant", "step 1")],
    });
    const active2 = session({
      harness: "claude",
      model: "claude:opus",
      providerSessionId: "ps-2",
      blocks: [block("user", "task 2"), block("assistant", "step 1")],
    });
    const active3 = session({
      harness: "claude",
      model: "claude:opus",
      providerSessionId: "ps-3",
      blocks: [block("user", "task 3"), block("assistant", "step 1")],
    });

    const submitted: Array<{ sessionId: string; text: string; origin?: string }> = [];
    const initial = [
      blankTab,
      staleTab,
      interruptedTab,
      alreadyHandedOff,
      stoppedTab,
      active1,
      active2,
      active3,
    ];
    function MultiHarness() {
      const [sessions, setSessions] = useState<Session[]>(initial);
      const sessionsRef = useRef(sessions);
      sessionsRef.current = sessions;
      useCliFallback({
        sessions,
        sessionsRef,
        setSessions,
        enqueueHarnessEvent: () => {},
        flushHarnessEvents: () => {},
        onSubmit: (sessionId, text, _attachments, options) => {
          submitted.push({ sessionId, text, origin: options?.origin });
        },
      });
      return null;
    }

    act(() => root.render(createElement(MultiHarness)));
    noteOwnerSpoke(stoppedTab.id);

    expect(submitted.map((entry) => entry.sessionId)).toEqual([active1.id, active2.id]);
    expect(submitted.every((entry) => entry.origin === "automated:near_limit_handoff")).toBe(true);
  });

  it("switches an orchestration worker's harness on usage limit without firing an unmanaged submit", () => {
    setCachedRateLimits("codex", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("codex", 100));
    setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limitsAt("claude", 20));
    const harness = mountHook(
      session({
        harness: "codex",
        model: "codex:gpt-5.4",
        orchestrationLeadId: "lead-1",
        usageLimit: {},
        blocks: [block("user", "implement queue"), block("assistant", "partial")],
      }),
    );

    expect(harness.current().harness).toBe("claude");
    expect(harness.current().pendingSwitch).toMatchObject({
      from: "codex",
      skipOutgoingRecap: true,
    });
    expect(harness.submitted).toHaveLength(0);
  });
});
