// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";
import type { HarnessId } from "../../sessions/model/session";

/*
 * ANY REASON AN AGENT CANNOT GO ON FALLS TO THE NEXT, AND THE SESSION NEVER STOPS (the owner, 2026-11-22, binding). A usage or
 * weekly limit, a signed-out login, an expired token, a refused sign-in, a CLI that is missing or crashing: the session goes on
 * with the next model of the same agent when the limit is tied to one model, and with the next agent, in the order of
 * `watchman.agent_fallback.order` in `src-tauri/memory-engine.json` (Claude, Codex, Copilot, Antigravity, wrapping round),
 * through the project's handoff (`memoryHandoff.ts` and the project's `.incord/handoffs`), with one plain line to the owner.
 * The engine does the same for its own background jobs (`models/local_agent/cli_fallback.rs`, the same texts and the same order);
 * this is the session side, which the engine cannot reach.
 *
 * The texts are each CLI's own: Claude's result for the owner's Watchman session 80544781 ("authentication_failed: Failed to
 * authenticate: this login reached its time limit and cannot be renewed"), Codex 0.171's strings, Copilot 1.0.114's log and the
 * messages its users report, Antigravity 1.5.13's live answer. A text that names no reason is not one (a bad prompt, a timeout).
 */

export type FallbackReason =
  | "usage_limit"
  | "model_limit"
  | "logged_out"
  | "token_expired"
  | "auth_failed"
  | "missing"
  | "crashed";

export type FallbackFailure = { reason: FallbackReason; resets?: string };

const has = (low: string, needles: readonly string[]) => needles.some((needle) => low.includes(needle));

/** When the CLI says it can go on again, in its own words: the text after "try again at", "resets on"..., or Claude's `|<epoch>`. */
function resetsIn(said: string): string | undefined {
  const epoch = /limit reached\|(\d{9,})/.exec(said);
  if (epoch) {
    const at = new Date(Number(epoch[1]) * 1000);
    return at.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  const low = said.toLowerCase();
  for (const marker of ["try again at ", "try again in ", "resets at ", "reset at ", "resets on ", "reset on ", "resets in ", "reset in "]) {
    const at = low.indexOf(marker);
    if (at < 0) continue;
    const rest = said.slice(at + marker.length);
    const stops = [". ", "\n", " or ", " (", " - "].map((stop) => rest.indexOf(stop)).filter((index) => index >= 0);
    const end = stops.length ? Math.min(...stops) : rest.length;
    const when = rest.slice(0, end).trim().replace(/^[*.`"]+|[*.`"]+$/g, "").trim();
    if (when) return when;
  }
  return undefined;
}

/** What `text` means for `harness`: the reason the agent cannot go on, or null when the text names none. */
export function classifyFailure(harness: HarnessId, text: string): FallbackFailure | null {
  const low = text.toLowerCase();
  const found = (reason: FallbackReason): FallbackFailure => {
    const resets = resetsIn(text);
    return resets ? { reason, resets } : { reason };
  };
  if (has(low, ["cli not found", "could not start", "is not recognized as", "no such file or directory"])) return found("missing");
  if (has(low, ["refresh token has expired", "token has expired", "login reached its time limit", "cannot be renewed", "session has expired", "token is expired"])) {
    return found("token_expired");
  }
  if (
    has(low, [
      "refresh token was revoked", "authentication_failed", "failed to authenticate", "invalid api key", "permission_denied",
      "(code 403)", "disabled in this account", "error authenticating", "authentication cancelled", "opening authentication page",
      "unauthorized", "session was not created with authentication info", "(401)",
    ])
  ) {
    return found("auth_failed");
  }
  if (
    has(low, [
      "logged out", "log out and sign in", "not logged in", "not signed in", "please log in", "please sign in", "sign in again",
      "needs to be authenticated", "not authenticated", "authentication required", "no authentication", "run `claude`", "/login",
    ])
  ) {
    return found("logged_out");
  }
  if (
    has(low, [
      "usage limit", "usage_limit", "hit your limit", "hit a rate limit", "rate limit", "rate-limit", "weekly limit", "5-hour limit",
      "five-hour limit", "limit reached", "quota", "resource_exhausted", "(code 429)", "too many requests", "premium request",
      "out of credit", "insufficient_quota", "credit balance",
    ])
  ) {
    const account = has(low, ["workspace_member_usage_limit", "usage_limit_reached"]) && !low.includes("limit for ");
    const model =
      !account &&
      (has(low, [
        "limit for ", "opus limit", "sonnet limit", "haiku limit", "restricts the number of copilot model requests",
        "switch to auto model", "switch to a different model", "premium request", "resource_exhausted", "quota exhausted",
      ]) ||
        (harness === "antigravity" && low.includes("quota")));
    return found(model ? "model_limit" : "usage_limit");
  }
  if ((low.includes(" exited ") && low.includes("no answer")) || low.includes("failed to run")) return found("crashed");
  return null;
}

/** Whether the reason is the whole account's (the next agent) and not one model's (the next model of this agent). */
export const accountWide = (reason: FallbackReason): boolean => reason !== "model_limit";

const PLAIN: Record<FallbackReason, string> = {
  usage_limit: "its usage limit is spent",
  model_limit: "that model's limit is spent",
  logged_out: "it is signed out",
  token_expired: "its sign-in expired",
  auth_failed: "its sign-in was refused",
  missing: "it is not installed",
  crashed: "it stopped without an answer",
};

export const plainReason = (reason: FallbackReason): string => PLAIN[reason];

/** How long an agent that failed for this reason is left alone before it is tried again (ms). */
const HOLD_MS: Record<FallbackReason, number> = {
  usage_limit: 10 * 60_000,
  model_limit: 10 * 60_000,
  missing: 10 * 60_000,
  logged_out: 5 * 60_000,
  token_expired: 5 * 60_000,
  auth_failed: 5 * 60_000,
  crashed: 60_000,
};

const ENGINE_NAME: Record<string, HarnessId> = { claude: "claude", codex: "codex", copilot: "copilot", agy: "antigravity", antigravity: "antigravity" };

const DEFAULT_ORDER: readonly HarnessId[] = ["claude", "codex", "copilot", "antigravity"];

/** The agents in the order they take over, as `watchman.agent_fallback.order` names them; the four in their default order with none. */
export function fallbackOrder(): HarnessId[] {
  const named: unknown = (watchman as { agent_fallback?: { order?: unknown } }).agent_fallback?.order;
  const order = Array.isArray(named)
    ? named.flatMap((name) => (typeof name === "string" && ENGINE_NAME[name.trim().toLowerCase()] ? [ENGINE_NAME[name.trim().toLowerCase()]] : []))
    : [];
  return order.length ? [...new Set(order)] : [...DEFAULT_ORDER];
}

/** An agent's model specs in the order a limit tied to one model tries them (`watchman.agent_fallback.models`), as the file writes them. */
export function fallbackModels(harness: HarnessId): string[] {
  const models = (watchman as { agent_fallback?: { models?: Record<string, unknown> } }).agent_fallback?.models ?? {};
  const list = models[harness] ?? (harness === "antigravity" ? models.agy : undefined);
  return Array.isArray(list) ? list.filter((spec): spec is string => typeof spec === "string" && spec.trim() !== "").map((spec) => spec.trim()) : [];
}

/** The agents in the order they take over a session that was on `first`: the order from it on, wrapping round to those before it. */
export function rotation(order: readonly HarnessId[], first: HarnessId): HarnessId[] {
  const at = order.indexOf(first);
  return at < 0 ? [first, ...order] : [...order.slice(at), ...order.slice(0, at)];
}

/** Which agents just failed for an account-wide reason, and until when: kept while the app runs, so every session sees it. */
export type Standing = Map<HarnessId, { reason: FallbackReason; until: number; resets?: string }>;

export function markOut(standing: Standing, harness: HarnessId, failure: FallbackFailure, now: number): void {
  if (!accountWide(failure.reason)) return;
  standing.set(harness, { reason: failure.reason, until: now + HOLD_MS[failure.reason], ...(failure.resets ? { resets: failure.resets } : {}) });
}

export type FallbackStep = {
  harness: HarnessId;
  /** A model spec of `watchman.agent_fallback.models` (to be settled against the agent's own list), or none: its own default. */
  model?: string;
  /** The same agent on another model (a limit tied to one model). */
  sameAgent: boolean;
};

/**
 * WHERE THE SESSION GOES NEXT. A limit tied to one model tries the agent's next model (the entries AFTER the model it was on, or
 * the whole list when it was on none of them), then the next agent; any other reason goes straight to the next agent, which
 * starts on the first model of its own list. An agent that is not installed, or that just failed for an account-wide reason, is
 * skipped; when none is left but the ones that just failed, they are tried again (a login fixed a minute ago). Null when no agent
 * can be tried at all: every one is out.
 */
export function nextStep(input: {
  current: HarnessId;
  model?: string;
  failure: FallbackFailure;
  installed: (harness: HarnessId) => boolean;
  standing: Standing;
  now: number;
  order?: readonly HarnessId[];
  models?: (harness: HarnessId) => string[];
  /** Models already tried in this chain on the current agent (`<agent>:<spec>`), so none is asked twice. */
  tried?: ReadonlySet<string>;
  /** Agents that already failed in this chain: none is asked again, so a chain that has been through every agent ends. */
  skip?: ReadonlySet<HarnessId>;
}): FallbackStep | null {
  const order = input.order ?? fallbackOrder();
  const models = input.models ?? fallbackModels;
  const tried = input.tried ?? new Set<string>();
  const skip = input.skip ?? new Set<HarnessId>();
  if (!accountWide(input.failure.reason)) {
    const list = models(input.current);
    const at = input.model ? list.findIndex((spec) => spec.toLowerCase() === input.model?.toLowerCase()) : -1;
    const after = list.slice(at + 1).find((spec) => !tried.has(`${input.current}:${spec}`));
    if (after) return { harness: input.current, model: after, sameAgent: true };
  }
  const others = rotation(order, input.current).filter((harness) => harness !== input.current && !skip.has(harness) && input.installed(harness));
  const live = (harness: HarnessId) => (input.standing.get(harness)?.until ?? 0) <= input.now;
  const fresh = others.filter(live);
  const pick = fresh[0] ?? others[0];
  if (!pick) return null;
  const first = models(pick)[0];
  return { harness: pick, ...(first ? { model: first } : {}), sameAgent: false };
}

export const AGENT_NAME: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  copilot: "Copilot",
  antigravity: "Antigravity",
};

const named = (harness: HarnessId) => AGENT_NAME[harness] ?? harness;

/** THE ONE PLAIN LINE TO THE OWNER when a session moves (the owner, 2026-11-22). */
export function fallbackLine(from: HarnessId, to: HarnessId, reason: FallbackReason, model?: string): string {
  if (from === to) return `${named(from)} cannot go on with that model (${plainReason(reason)}), so this session goes on with ${model ?? "its next model"}.`;
  return `${named(from)} cannot go on (${plainReason(reason)}), so this session goes on with ${named(to)}, from the project's handoff.`;
}

/** The ONE card for the owner when every agent is out: each one's reason and when it comes back. */
export function allOutCard(standing: Standing, order: readonly HarnessId[] = fallbackOrder()): { title: string; say: string; details: string } {
  const lines = order.map((harness) => {
    const out = standing.get(harness);
    return `${named(harness)}: ${out ? `${plainReason(out.reason)}${out.resets ? `; it comes back ${out.resets}` : ""}` : "no answer"}`;
  });
  return {
    title: "Every agent is out",
    say: "No agent can answer right now. The work goes on by itself as soon as one is back; nothing is lost.",
    details: lines.join("\n"),
  };
}
