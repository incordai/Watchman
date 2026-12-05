// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { afterEach, describe, expect, it } from "vitest";
import {
  accountWide,
  allOutCard,
  classifyFailure,
  clearHarnessStandingForTest,
  fallbackLine,
  fallbackModels,
  fallbackOrder,
  markHarnessOut,
  markOut,
  modelDisabledReason,
  nextStep,
  nearLimit,
  nearLimitPrompt,
  rotation,
  shouldTriggerFallback,
  tierOf,
  underLimit,
  type FallbackReason,
  type Standing,
} from "./cliFallback";
import { apiKeyRateLimits, unavailableRateLimits, type ProviderRateLimits } from "./rateLimits";
import { clearCachedRateLimits, setCachedRateLimits } from "./rateLimitsCache";
import type { HarnessId } from "../../sessions/model/session";

// Each CLI's own text for each reason (the engine's `cli_fallback_tests.rs` holds the same table): Claude's result for the owner's
// Watchman session 80544781, Codex 0.171's strings, Copilot 1.0.114's log and its users' messages, Antigravity 1.5.13's live answer.
const TEXTS: [HarnessId, string, FallbackReason, string?][] = [
  ["claude", "authentication_failed: Failed to authenticate: this login reached its time limit and cannot be renewed", "token_expired"],
  ["claude", "claude exited 1 with no answer — claude needs to be authenticated for the account this service runs as. Run `claude` once in a terminal and sign in, then retry.", "logged_out"],
  ["claude", "claude exited 1 with no answer", "crashed"],
  ["claude", "Invalid API key · Please run /login", "auth_failed"],
  ["claude", "Claude AI usage limit reached|1795000000", "usage_limit"],
  ["claude", "Opus limit reached for this week", "model_limit"],
  ["claude", "Your organization does not have access to Claude. Please login again or contact your administrator.", "auth_failed"],
  ["claude", "Please login again to continue.", "logged_out"],
  ["claude", "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing", "usage_limit"],
  ["claude", "claude CLI not found. It isn't on this service's PATH", "missing"],
  ["codex", "You've hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at Nov 28th, 2026 3:12 PM.", "usage_limit", "Nov 28th, 2026 3:12 PM"],
  ["codex", "You've hit your usage limit for gpt-5.6-sol. Try again in 3 hours", "model_limit", "3 hours"],
  ["codex", "usage_limit_reached", "usage_limit"],
  ["codex", "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.", "token_expired"],
  ["codex", "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.", "auth_failed"],
  ["codex", "Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.", "logged_out"],
  ["codex", "ChatGPT authentication required", "logged_out"],
  ["copilot", "Request session.model.list failed with message: Not authenticated", "logged_out"],
  ["copilot", "Sorry, you've hit a rate limit that restricts the number of Copilot model requests. (Request ID: 4F2A)", "model_limit"],
  ["copilot", "You've reached your weekly rate limit. Please wait for your limit to reset on **April 19, 2026 at 9:00 PM** or switch to auto model to continue.", "model_limit", "April 19, 2026 at 9:00 PM"],
  ["copilot", "You have exceeded your premium request allowance.", "model_limit"],
  ["copilot", "Session was not created with authentication info or custom provider", "auth_failed"],
  ["antigravity", 'AGY_ERROR: {"short_error":"PERMISSION_DENIED (code 403): This service has been disabled in this account for violation of Terms of Service.","status":"PERMISSION_DENIED"}', "auth_failed"],
  ["antigravity", "RESOURCE_EXHAUSTED (code 429): Resource has been exhausted", "model_limit"],
  ["antigravity", "You are not logged into Antigravity.", "logged_out"],
];

describe("classifyFailure", () => {
  it.each(TEXTS)("%s: %s", (harness, text, reason, resets) => {
    const failure = classifyFailure(harness, text);
    expect(failure?.reason).toBe(reason);
    if (resets) expect(failure?.resets).toBe(resets);
  });

  it("reads Claude's reset epoch as a time", () => {
    expect(classifyFailure("claude", "Claude AI usage limit reached|1795000000")?.resets).toBeTruthy();
  });

  it("names no reason for a timeout, an empty answer or a bad prompt", () => {
    for (const text of ["codex timed out after 300s with no answer", "claude answered nothing", "the prompt was too long for this model", "Error: invalid value for --effort"]) {
      expect(classifyFailure("claude", text)).toBeNull();
    }
  });

  it("calls only a model's limit tied to one model", () => {
    expect(accountWide("model_limit")).toBe(false);
    for (const reason of ["usage_limit", "logged_out", "token_expired", "auth_failed", "missing", "crashed"] as const) expect(accountWide(reason)).toBe(true);
  });
});

describe("the settings file's order and model lists", () => {
  it("takes over Claude, Codex, Copilot, Antigravity", () => {
    expect(fallbackOrder()).toEqual(["claude", "codex", "copilot", "antigravity"]);
  });

  it("has a model list for each of the four", () => {
    for (const harness of fallbackOrder()) expect(fallbackModels(harness).length, harness).toBeGreaterThan(0);
  });
});

describe("rotation", () => {
  it("wraps round to the agents before the one the session was on", () => {
    const order = fallbackOrder();
    expect(rotation(order, "antigravity")).toEqual(["antigravity", "claude", "codex", "copilot"]);
    expect(rotation(order, "copilot")).toEqual(["copilot", "antigravity", "claude", "codex"]);
    expect(rotation(order, "pi")).toEqual(["pi", "claude", "codex", "copilot", "antigravity"]);
  });
});

const ALL = new Set<HarnessId>(["claude", "codex", "copilot", "antigravity"]);
const step = (current: HarnessId, reason: FallbackReason, over: Partial<Parameters<typeof nextStep>[0]> = {}) =>
  nextStep({
    current,
    failure: { reason },
    installed: (id) => ALL.has(id),
    standing: new Map() as Standing,
    now: 1_000_000,
    order: ["claude", "codex", "copilot", "antigravity"],
    models: (id) => ({ claude: ["opus", "sonnet", "haiku"], codex: ["newest:sol", "newest:luna"], copilot: ["auto"], antigravity: ["top:pro"] })[id as string] ?? [],
    ...over,
  });

describe("nextStep", () => {
  it("goes to the agent's next model for a limit tied to one model, never back to the strongest", () => {
    expect(step("claude", "model_limit")).toEqual({ harness: "claude", model: "opus", sameAgent: true });
    expect(step("claude", "model_limit", { model: "opus" })).toEqual({ harness: "claude", model: "sonnet", sameAgent: true });
    expect(step("claude", "model_limit", { model: "sonnet" })).toEqual({ harness: "claude", model: "haiku", sameAgent: true });
  });

  // SPEC CHANGED (the owner, 2026-11-23: Opus falls back to Neon, Sonnet to Sol or Hydrogen, Haiku to Flash): the next agent is
  // entered at the SAME tier as the model the session was on (its list's position, the last one where it has fewer), no longer
  // at its first model. It said: Haiku used up goes to Codex on Sol.
  it("goes to the next agent at the same tier when the models are used up", () => {
    expect(step("claude", "model_limit", { model: "haiku" })).toEqual({ harness: "codex", model: "newest:luna", sameAgent: false });
  });

  it("keeps the tier across agents: Opus to Astra and Neon, Sonnet to Sol and Hydrogen, Haiku to Flash", () => {
    const tiers = (id: HarnessId) =>
      ({ claude: ["opus", "sonnet", "haiku"], codex: ["newest:astra", "newest:sol", "newest:luna"], copilot: ["auto"], antigravity: ["top:neon", "top:hydrogen", "top:flash"] })[id as string] ?? [];
    expect(step("claude", "usage_limit", { model: "opus", models: tiers })).toMatchObject({ harness: "codex", model: "newest:astra" });
    expect(step("claude", "usage_limit", { model: "claude-sonnet-5-5", models: tiers })).toMatchObject({ harness: "codex", model: "newest:sol" });
    expect(step("copilot", "usage_limit", { model: "auto", models: tiers })).toMatchObject({ harness: "antigravity", model: "top:neon" });
    expect(step("codex", "usage_limit", { model: "gpt-6.2-sol", models: tiers, skip: new Set<HarnessId>(["copilot"]) })).toMatchObject({ harness: "antigravity", model: "top:hydrogen" });
    expect(step("claude", "usage_limit", { model: "haiku", models: tiers, skip: new Set<HarnessId>(["codex", "copilot"]) })).toMatchObject({ harness: "antigravity", model: "top:flash" });
    expect(tierOf(tiers("antigravity"), "gemini-4-hydrogen-high")).toBe(1);
    expect(tierOf(tiers("claude"), "gpt-oss-120b")).toBeNull();
  });

  // The owner, 2026-11-23: Copilot's own stronger and lighter models are families of several words; the lighter must never be
  // read as the stronger's tier, and Auto, last, is the small tier. Fails if a Copilot run that moves keeps the wrong tier.
  it("reads a family of several words word for word", () => {
    const copilot = ["newest:mai-code", "newest:mai-code-flash", "auto"];
    expect(tierOf(copilot, "copilot:mai-code-2")).toBe(0);
    expect(tierOf(copilot, "copilot:mai-code-2-flash")).toBe(1);
    expect(tierOf(copilot, "copilot:auto")).toBe(2);
    expect(tierOf(copilot, "copilot:gpt-6.2-sol")).toBeNull();
  });

  it("goes straight to the next agent for an account-wide reason", () => {
    for (const reason of ["usage_limit", "logged_out", "token_expired", "auth_failed", "missing", "crashed"] as const) {
      expect(step("claude", reason, { model: "opus" }), reason).toEqual({ harness: "codex", model: "newest:sol", sameAgent: false });
    }
  });

  it("wraps round: Antigravity goes to Claude", () => {
    expect(step("antigravity", "auth_failed")).toEqual({ harness: "claude", model: "opus", sameAgent: false });
    expect(step("copilot", "logged_out")).toEqual({ harness: "antigravity", model: "top:pro", sameAgent: false });
  });

  it("skips an agent that is not installed", () => {
    expect(step("claude", "usage_limit", { installed: (id) => id === "antigravity" })).toEqual({ harness: "antigravity", model: "top:pro", sameAgent: false });
  });

  it("skips an agent that just failed while another can answer, and tries it again when none can", () => {
    const standing: Standing = new Map();
    markOut(standing, "codex", { reason: "usage_limit" }, 1_000_000);
    expect(step("claude", "usage_limit", { standing })?.harness).toBe("copilot");
    expect(step("claude", "usage_limit", { standing, installed: (id) => id === "codex" })?.harness, "the only one left is tried").toBe("codex");
    expect(step("claude", "usage_limit", { standing, now: 1_000_000 + 11 * 60_000 })?.harness, "past its hold").toBe("codex");
  });

  it("ends when every agent has failed in the chain", () => {
    expect(step("copilot", "usage_limit", { skip: new Set<HarnessId>(["claude", "codex", "antigravity"]) })).toBeNull();
    expect(step("claude", "usage_limit", { installed: () => false })).toBeNull();
  });

  it("does not ask a model twice in a chain", () => {
    expect(step("claude", "model_limit", { model: "opus", tried: new Set(["claude:sonnet"]) })).toEqual({ harness: "claude", model: "haiku", sameAgent: true });
  });
});

describe("the owner's words", () => {
  it("says in one plain line which agent took over and why", () => {
    expect(fallbackLine("claude", "codex", "token_expired")).toBe("Claude cannot go on (its sign-in expired), so this session goes on with Codex, from the project's handoff.");
    expect(fallbackLine("claude", "claude", "model_limit", "Sonnet")).toContain("goes on with Sonnet");
    expect(fallbackLine("antigravity", "claude", "auth_failed")).toContain("Antigravity cannot go on (its sign-in was refused)");
  });

  it("makes one card for all four out, with each one's reason and when it comes back", () => {
    const standing: Standing = new Map();
    markOut(standing, "claude", { reason: "usage_limit", resets: "Sun 9:00 PM" }, 0);
    markOut(standing, "codex", { reason: "token_expired" }, 0);
    markOut(standing, "copilot", { reason: "logged_out" }, 0);
    markOut(standing, "antigravity", { reason: "auth_failed" }, 0);
    const card = allOutCard(standing);
    expect(card.title).toBe("Every agent is out");
    expect(card.details.split("\n")).toEqual([
      "Claude: its usage limit is spent; it comes back Sun 9:00 PM",
      "Codex: its sign-in expired",
      "Copilot: it is signed out",
      "Antigravity: its sign-in was refused",
    ]);
    expect(card.say).toContain("goes on by itself");
  });
});

// THE OWNER, 2026-11-23: every model checks the percent of its limit left; at 1% a session writes the handoff and moves, and a
// short job (research, a title) starts on the next agent at the same tier. Fails if a session is moved with room left, a job
// is moved while its provider has room, or a moved job loses its tier.
describe("the limit's edge", () => {
  // SPEC CHANGED 2026-11-27 (the owner: "at 95% stop the work and save the session, before 98% fall back"): 5% left, not 1%.
  it("is 5% or less of the tightest window left (95% used), never a provider with no usage data", () => {
    expect(nearLimit(0.6)).toBe(true);
    expect(nearLimit(2)).toBe(true);
    expect(nearLimit(5)).toBe(true);
    expect(nearLimit(5.4)).toBe(false);
    expect(nearLimit(null)).toBe(false);
  });

  it("asks the agent for the handoff in plain words, naming how much is left", () => {
    const prompt = nearLimitPrompt("codex", 0.8);
    expect(prompt).toContain("Codex has about 1% of its usage limit left");
    expect(prompt).toContain("write the handoff now");
    expect(prompt).toContain("POST /handoff");
  });

  it("starts a short job where its provider has room, and on the next agent at the same tier where it does not", () => {
    const installed = (id: HarnessId) => ALL.has(id);
    const room = (left: Partial<Record<HarnessId, number>>) => (harness: HarnessId) => left[harness] ?? 50;
    expect(underLimit("codex", "gpt-6-luna", installed, room({ codex: 40 }))).toEqual({ harness: "codex", model: "gpt-6-luna", moved: false });
    // Codex at its edge: the next agent in the order (Copilot), at the small tier its one-model list has.
    const moved = underLimit("codex", "gpt-6-luna", installed, room({ codex: 0.5 }));
    expect(moved.moved).toBe(true);
    expect(moved.harness).toBe("copilot");
    // Codex and Copilot both at their edge: on past them.
    expect(underLimit("codex", "gpt-6-luna", installed, room({ codex: 0.5, copilot: 0 })).harness).toBe("antigravity");
  });

  // The owner's own case: Claude at 1%, GPT also at 1%: the session goes to the agent with room, never to GPT.
  it("moves a session to the agent with the most room, never to one also at its edge", () => {
    const left: Partial<Record<HarnessId, number | null>> = { claude: 1, codex: 0.7, copilot: null, antigravity: 62 };
    const roomOf = (harness: HarnessId) => left[harness] ?? null;
    expect(step("claude", "usage_limit", { model: "sonnet", headroom: roomOf })).toMatchObject({ harness: "antigravity" });
    // With room everywhere, the most room wins over the order.
    const plenty = (harness: HarnessId) => ({ claude: 30, codex: 20, copilot: null, antigravity: 70 })[harness as string] ?? null;
    expect(step("claude", "usage_limit", { headroom: plenty })).toMatchObject({ harness: "antigravity" });
    // No usage data anywhere: the order of the settings file, as before.
    expect(step("claude", "usage_limit", { headroom: () => null })).toMatchObject({ harness: "codex" });
    // Smart fallback (2026-11-28): proactive trigger at <= 3% left, and NEVER blindly fall back to an account with <= 4% (< 5%) left or signed out.
    expect(shouldTriggerFallback(3)).toBe(true);
    expect(shouldTriggerFallback(2)).toBe(true);
    expect(shouldTriggerFallback(3.5)).toBe(false);
    expect(shouldTriggerFallback(null)).toBe(false);
    expect(
      step("claude", "usage_limit", {
        headroom: (h) => ({ claude: 2, codex: 4, copilot: 3, antigravity: 1 })[h as string] ?? null,
      }),
    ).toBeNull();
    expect(
      step("claude", "usage_limit", {
        headroom: (h) => ({ claude: 2, codex: 5, copilot: 3, antigravity: 80 })[h as string] ?? null,
        active: (h) => h !== "antigravity",
      }),
    ).toMatchObject({ harness: "codex" });
    // Never retry an agent known to be logged out even when it is the only one installed.
    const loggedOut: Standing = new Map();
    markOut(loggedOut, "codex", { reason: "logged_out" }, 1_000_000);
    expect(step("claude", "usage_limit", { standing: loggedOut, installed: (id) => id === "codex" })).toBeNull();
  });
});

describe("modelDisabledReason per-account standing bypass", () => {
  afterEach(() => {
    clearHarnessStandingForTest();
    clearCachedRateLimits();
  });

  function claudeLimits(usedPercent: number): ProviderRateLimits {
    return {
      provider: "claude",
      session: { usedPercent, windowMinutes: 300, resetsAt: 2_000_000 },
      weekly: { usedPercent, windowMinutes: 10_080, resetsAt: 5_000_000 },
      monthly: null,
      resetCredits: null,
      updatedAt: 1_000_000,
      error: null,
      status: "ok",
    };
  }

  it("does not block a proven-healthy or API-key alternate account with another account's standing hold, while still blocking missing CLI", () => {
    const now = 1_000_000;
    const item = { id: "claude:opus", harness: "claude" as const };
    setCachedRateLimits("claude", "default", claudeLimits(100));
    setCachedRateLimits("claude", "acct-healthy", claudeLimits(20));
    setCachedRateLimits("claude", "acct-api", apiKeyRateLimits("claude"));

    markHarnessOut("claude", { reason: "usage_limit" }, now);

    expect(modelDisabledReason(item, () => true, "default", now)?.badge).toBe("Limit reached");
    expect(modelDisabledReason(item, () => true, "acct-idle", now)?.badge).toBe("Limit reached");
    expect(modelDisabledReason(item, () => true, "acct-healthy", now)).toBeNull();
    expect(modelDisabledReason(item, () => true, "acct-api", now)).toBeNull();

    // Missing CLI still blocks every account regardless of cached usage.
    markHarnessOut("claude", { reason: "missing" }, now);
    expect(modelDisabledReason(item, () => true, "acct-healthy", now)?.badge).toBe("Not installed");
    expect(modelDisabledReason(item, () => true, "acct-api", now)?.badge).toBe("Not installed");
  });

  it("disables unavailable/signed-out CLI accounts while allowing informational 'No Codex usage data'", () => {
    const now = 1_000_000;
    setCachedRateLimits("claude", "default", unavailableRateLimits("claude", "No Claude OAuth credentials found"));
    setCachedRateLimits("codex", "default", unavailableRateLimits("codex", "No Codex usage data"));

    expect(modelDisabledReason({ id: "claude:opus", harness: "claude" }, () => true, "default", now)?.badge).toBe("Signed out");
    expect(modelDisabledReason({ id: "codex:gpt-6.2-sol", harness: "codex" }, () => true, "default", now)).toBeNull();
  });

  it("rotates Antigravity into its separate Claude Opus/Sonnet quota bucket when Gemini models hit model_limit", () => {
    const agyModels = fallbackModels("antigravity");
    expect(tierOf(agyModels, "antigravity:claude-opus-5-5")).toBe(0);
    expect(tierOf(agyModels, "antigravity:claude-sonnet-5-5")).toBe(1);

    const step1 = nextStep({
      current: "antigravity",
      model: agyModels[agyModels.length - 1],
      failure: { reason: "model_limit" },
      installed: () => true,
      standing: new Map(),
      now: 1_000_000,
    });
    expect(step1).toEqual({ harness: "antigravity", model: "claude-opus-5-5", sameAgent: true });

    const step2 = nextStep({
      current: "antigravity",
      model: "claude-opus-5-5",
      failure: { reason: "model_limit" },
      installed: () => true,
      standing: new Map(),
      now: 1_000_000,
      tried: new Set(["antigravity:claude-opus-5-5"]),
    });
    expect(step2).toEqual({ harness: "antigravity", model: "claude-sonnet-5-5", sameAgent: true });
  });
});
