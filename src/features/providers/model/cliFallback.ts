// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { watchman } from "../../../../src-tauri/memory-engine.json";
import { harnessUnavailableHint } from "../../../integrations/harness/core/availability";
import { sameWords } from "../../../integrations/harness/providers/copilot/copilotNewest";
import type { AgentModel } from "../../sessions/model/models";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { accountHeadroom } from "./accountUsage";
import { INCODE_DRIVES } from "./incodeFollow";
import { currentApiCredits, currentIncordCredits } from "./incordCredits";
import { clampUsedPercent, rateLimitsForModel, type RateLimitProvider } from "./rateLimits";
import { getCachedRateLimits } from "./rateLimitsCache";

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
      "(code 403)", "disabled in this account", "does not have access", "error authenticating", "authentication cancelled",
      "opening authentication page", "unauthorized", "session was not created with authentication info", "(401)",
    ])
  ) {
    return found("auth_failed");
  }
  if (
    has(low, [
      "logged out", "log out and sign in", "not logged in", "not signed in", "please log in", "please login", "login again",
      "please sign in", "sign in again", "needs to be authenticated", "not authenticated", "authentication required",
      "no authentication", "run `claude`", "/login",
    ])
  ) {
    return found("logged_out");
  }
  if (
    /\b429\b/.test(low) ||
    has(low, [
      "usage limit", "usage_limit", "hit your limit", "hit a rate limit", "rate limit", "rate-limit", "weekly limit", "5-hour limit",
      "five-hour limit", "limit reached", "quota", "resource_exhausted", "(code 429)", "too many requests", "premium request",
      "out of credit", "insufficient_quota", "credit balance", "insufficient credits", "insufficient balance",
      "payment is past due", "pay or renew", "can't use your", "cannot use your",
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

/** Topic: shared CLI availability standing */
const sharedStanding: Standing = new Map();
/** Topic: shared CLI availability standing */
const standingListeners = new Set<() => void>();
/** Topic: shared CLI availability standing */
let standingRevision = 0;

/** Topic: shared CLI availability standing */
function bumpStandingRevision(): void {
  standingRevision += 1;
  standingListeners.forEach((listener) => listener());
}

/**
 * Topic: shared CLI availability standing
 * Mark `harness` unavailable in `standing` until its hold window expires when `failure` is account-wide.
 */
export function markOut(standing: Standing, harness: HarnessId, failure: FallbackFailure, now: number): void {
  if (!accountWide(failure.reason)) return;
  standing.set(harness, { reason: failure.reason, until: now + HOLD_MS[failure.reason], ...(failure.resets ? { resets: failure.resets } : {}) });
}

/**
 * Topic: shared CLI availability standing
 * Record an account-wide failure in the process-wide standing map and notify UI subscribers (`ModelPicker`, `QuickModelSelector`).
 */
export function markHarnessOut(harness: HarnessId, failure: FallbackFailure, now = Date.now()): void {
  if (!accountWide(failure.reason)) return;
  markOut(sharedStanding, harness, failure, now);
  bumpStandingRevision();
}

/** Topic: shared CLI availability standing */
export function getSharedStanding(): Standing {
  return sharedStanding;
}

/** Topic: shared CLI availability standing */
export function subscribeStanding(listener: () => void): () => void {
  standingListeners.add(listener);
  return () => standingListeners.delete(listener);
}

/** Topic: shared CLI availability standing */
export function getStandingRevision(): number {
  return standingRevision;
}

/** Topic: shared CLI availability standing */
export function clearHarnessStandingForTest(): void {
  sharedStanding.clear();
  standingRevision = 0;
  standingListeners.clear();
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
  /**
   * Percent left of each agent's tightest usage window (`headroomOf`; null with no data). When given, a fallback target MUST
   * have > 4% (`MIN_FALLBACK_HEADROOM_PERCENT = 5`) left — any candidate with <= 4% remaining is excluded rather than blindly
   * entered — and the candidate with the MOST room wins, the order breaking ties.
   */
  headroom?: (harness: HarnessId) => number | null;
  /**
   * Whether the candidate account/service is authenticated and active (not signed out, expired, or out of API credits).
   * Defaults to true when omitted.
   */
  active?: (harness: HarnessId) => boolean;
}): FallbackStep | null {
  const order = input.order ?? fallbackOrder();
  const models = input.models ?? fallbackModels;
  const tried = input.tried ?? new Set<string>();
  const skip = input.skip ?? new Set<HarnessId>();
  const isActive = input.active ?? (() => true);
  if (!accountWide(input.failure.reason)) {
    const after = nextModelOnSameAgent(input.current, models(input.current), input.model, tried);
    if (after) return { harness: input.current, model: after, sameAgent: true };
  }
  const pick = pickFallbackHarness(order, input.current, skip, input.installed, isActive, input.standing, input.now, input.headroom);
  if (!pick) return null;
  // The next agent at the SAME tier as the model the session was on (the owner, 2026-11-23: Opus falls back to Neon, Sonnet to
  // Sol or Hydrogen, Haiku to Flash), never at its strongest; the engine does the same (`cli_fallback.rs` `tier_of`).
  const theirs = models(pick);
  const tier = input.model ? (tierOf(models(input.current), input.model) ?? 0) : 0;
  const entered = theirs[Math.min(tier, Math.max(theirs.length - 1, 0))];
  return { harness: pick, ...(entered ? { model: entered } : {}), sameAgent: false };
}

/**
 * Antigravity carries SEPARATE quota buckets for Gemini models vs. bundled Claude/GPT models
 * (e.g. Claude Opus 5.5, Claude Sonnet 5.5). When a Gemini quota bucket runs out on Antigravity,
 * try its bundled Claude/GPT bucket before leaving Antigravity (the owner, 2026-12-05).
 */
const ANTIGRAVITY_CROSS_BUCKET_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5"] as const;

function nextModelOnSameAgent(current: HarnessId, list: readonly string[], model: string | undefined, tried: ReadonlySet<string>): string | undefined {
  const expanded =
    current === "antigravity"
      ? [...list, ...ANTIGRAVITY_CROSS_BUCKET_MODELS.filter((m) => !list.some((x) => x.toLowerCase() === m))]
      : list;
  const at = model ? expanded.findIndex((spec) => spec.toLowerCase() === model.toLowerCase()) : -1;
  return expanded.slice(at + 1).find((spec) => !tried.has(`${current}:${spec}`));
}

function pickFallbackHarness(
  order: readonly HarnessId[],
  current: HarnessId,
  skip: ReadonlySet<HarnessId>,
  installed: (harness: HarnessId) => boolean,
  isActive: (harness: HarnessId) => boolean,
  standing: Standing,
  now: number,
  headroom?: (harness: HarnessId) => number | null,
): HarnessId | undefined {
  const hasRoom = (harness: HarnessId) => {
    if (!isActive(harness)) return false;
    const left = headroom ? headroom(harness) : null;
    return left == null || left >= MIN_FALLBACK_HEADROOM_PERCENT;
  };
  const others = rotation(order, current).filter((h) => h !== current && !skip.has(h) && installed(h) && hasRoom(h));
  const live = (h: HarnessId) => (standing.get(h)?.until ?? 0) <= now;
  const retryable = (h: HarnessId) => {
    const out = standing.get(h);
    return !out || (out.reason !== "logged_out" && out.reason !== "token_expired" && out.reason !== "auth_failed");
  };
  const fresh = roomiestFirst(others.filter(live), headroom);
  return fresh[0] ?? roomiestFirst(others.filter(retryable), headroom)[0];
}

/**
 * `agents` with the most usage room first (the order kept among equals): room above the edge by how much, then no data, then
 * at the edge. As they are when `headroom` is not given.
 */
function roomiestFirst(agents: readonly HarnessId[], headroom?: (harness: HarnessId) => number | null): HarnessId[] {
  if (!headroom) return [...agents];
  const score = (harness: HarnessId) => {
    const left = headroom(harness);
    if (left == null) return 50;
    return nearLimit(left) ? -1 : 100 + left;
  };
  return agents.map((harness, at) => ({ harness, at, room: score(harness) })).sort((a, b) => b.room - a.room || a.at - b.at).map((x) => x.harness);
}

/**
 * WHICH TIER `model` IS in `list`: every agent's fallback list is written strongest first in the same tiers (1 strong, 2
 * middle, 3 small). The position of the spec it is, or of the spec whose family word its id carries (`sonnet` in
 * `claude-sonnet-5-5`, `newest:sol` in `gpt-6.2-sol`, `top:hydrogen` in `gemini-4-hydrogen-high`); null for no listed family.
 */
export function tierOf(list: readonly string[], model: string): number | null {
  const wanted = model.trim().toLowerCase();
  if (!wanted) return null;
  const exact = list.findIndex((spec) => spec.trim().toLowerCase() === wanted);
  if (exact >= 0) return exact;
  const words = wanted.split(/[-/:.[\]]/);
  const byFamily = list.findIndex((spec) => {
    const family = (spec.split(":").pop() ?? "").trim().toLowerCase();
    // A family of several words (Copilot's own `a-code` and its lighter `a-code-flash`) is the model's words exactly.
    if (family.includes("-")) return sameWords(wanted, family);
    return family !== "" && words.includes(family);
  });
  if (byFamily >= 0) return byFamily;
  // Antigravity bundles Claude/GPT models alongside Gemini (`claude-opus-5-5`, `claude-sonnet-5-5`):
  // map those standard cross-provider family names to Antigravity's 3-tier ladder (0 strong, 1 middle, 2 small).
  const isAntigravityList = list.some((spec) => spec.trim().toLowerCase().startsWith("top:"));
  if (isAntigravityList && list.length >= 3) {
    if (words.includes("opus") || words.includes("astra")) return 0;
    if (words.includes("sonnet") || words.includes("sol")) return 1;
    if (words.includes("haiku") || words.includes("luna") || words.includes("flash")) return 2;
  }
  return null;
}

/**
 * HANDOFF BEFORE THE LIMIT (the owner, 2026-11-23: "every model needs to know when it is reaching the limit, so it can write the
 * handoff"; 2026-11-27: "at 95% stop the work and save the session, and before 98% fall back to the other"): at or under this
 * share left in the provider's tightest window (its 5-hour, daily or weekly one, from the usage heartbeat that feeds the usage
 * chips), a session's agent stops new work and is asked for the handoff at the end of its turn, and then the session moves on
 * to the next model at the same tier; a short job starts elsewhere (`underLimit`). 5% left is 95% used, so the move is made
 * well before 98%. Was 1% (2026-11-23).
 */
export const NEAR_LIMIT_PERCENT = 5;

/** Proactive fallback trigger threshold: switch away when an active account drops to <= 3% (2%-3% left in weekly/session window). */
export const FALLBACK_TRIGGER_PERCENT = 3;

/** Minimum remaining headroom required on any fallback target (> 4%, i.e. >= 5% left in weekly/session window). */
export const MIN_FALLBACK_HEADROOM_PERCENT = 5;

/** Minimum positive API credit balance (USD) before an API route is treated as depleted. */
export const MIN_API_BALANCE_USD = 0.05;

/** Whether `headroom` (percent left of the tightest window, `accountHeadroom`; null with no usage data) is at the limit's edge. */
export function nearLimit(headroom: number | null): boolean {
  return headroom != null && headroom <= NEAR_LIMIT_PERCENT;
}

/** Whether `headroom` has reached the proactive fallback switch threshold (`<= 3%` remaining). */
export function shouldTriggerFallback(headroom: number | null): boolean {
  return headroom != null && headroom <= FALLBACK_TRIGGER_PERCENT;
}

/**
 * Whether an API route (`anthropic`, `zai`, `openrouter`, `incord`, etc.) is active and has usable balance when readable.
 * Rejects routes with missing/rejected keys or depleted readable balances (`<= $0.05`).
 */
export function isApiRouteReady(route: string): boolean {
  const clean = route.trim().toLowerCase();
  if (!clean) return false;
  if (clean === "incord") {
    const incord = currentIncordCredits();
    if (incord.status === "no-key") return false;
    if (incord.status === "ok" && incord.usd <= MIN_API_BALANCE_USD) return false;
  }
  const match = currentApiCredits().find(
    (c) => c.route?.toLowerCase() === clean || c.title.toLowerCase().startsWith(clean),
  );
  if (!match) return true;
  if (match.error && classifyFailure("incode", match.error) !== null) return false;
  if (match.limited && match.left !== null && match.left <= MIN_API_BALANCE_USD) return false;
  return true;
}

/** Whether an active API route's readable balance is depleted (`<= $0.05`), triggering proactive fallback. */
export function isApiRouteDepleted(route: string): boolean {
  const clean = route.trim().toLowerCase();
  if (!clean) return false;
  if (clean === "incord") {
    const incord = currentIncordCredits();
    return incord.status === "ok" && incord.usd <= MIN_API_BALANCE_USD;
  }
  const match = currentApiCredits().find(
    (c) => c.route?.toLowerCase() === clean || c.title.toLowerCase().startsWith(clean),
  );
  return Boolean(match && match.limited && match.left !== null && match.left <= MIN_API_BALANCE_USD);
}

/**
 * Topic: visible-but-disabled picker models
 * Short badge label and full tooltip explaining why a visible model cannot be selected right now.
 */
export type ModelDisabledReason = {
  badge: string;
  detail: string;
};

/** Topic: disabled API company reason */
function apiErrorDisabledReason(title: string, error: string): ModelDisabledReason | null {
  const low = error.toLowerCase();
  if (/\b(401|403)\b|unauthorized|invalid api key|authentication/.test(low)) {
    return { badge: "Key invalid", detail: `${title}: ${error}` };
  }
  if (/\b429\b|rate[- ]limit|too many requests/.test(low)) {
    return { badge: "429 limit", detail: `${title}: ${error}` };
  }
  if (
    /\b402\b|credit balance|insufficient credits|insufficient balance|insufficient_quota|quota exceeded|out of credit|billing/.test(
      low,
    )
  ) {
    return { badge: "No credits", detail: `${title}: ${error}` };
  }
  return null;
}

/**
 * Topic: disabled API company reason
 * Returns the badge and tooltip when an API company route has no key, an invalid key, a 429 rate limit, or $0 balance.
 */
export function apiCompanyDisabledReason(route: string): ModelDisabledReason | null {
  const clean = route.trim().toLowerCase();
  if (!clean) return null;
  if (clean === "incord") {
    const incord = currentIncordCredits();
    if (incord.status === "no-key") {
      return { badge: "No key", detail: "Sign in or add an Incord API key in Settings › Providers." };
    }
    if (incord.status === "ok" && incord.usd <= MIN_API_BALANCE_USD) {
      return { badge: "No credits", detail: "Incord API balance is depleted." };
    }
  }
  const match = currentApiCredits().find(
    (c) => c.route?.toLowerCase() === clean || c.title.toLowerCase().startsWith(clean),
  );
  if (!match) return null;
  if (match.error) {
    const errReason = apiErrorDisabledReason(match.title, match.error);
    if (errReason) return errReason;
  }
  if (match.limited && match.left !== null && match.left <= MIN_API_BALANCE_USD) {
    return { badge: "No credits", detail: `${match.title} has $${Math.max(0, match.left).toFixed(2)} remaining.` };
  }
  if (match.limited && match.left === null) {
    return {
      badge: "No credits",
      detail: match.error?.trim() || `${match.title} credit balance could not be verified.`,
    };
  }
  return null;
}

/**
 * Whether an API route + model has verified credits or an active free-tier quota for Orchestrator auto-selection.
 * Reuses the existing `currentApiCredits()` / `currentIncordCredits()` snapshots (zero duplicate probes):
 * - Always rejects routes with auth/429/402/depleted-balance errors (`apiCompanyDisabledReason`).
 * - When live credit readings are present, requires either verified positive balance (`> MIN_API_BALANCE_USD`)
 *   or an explicit free-tier model (`:free`, or `freeTier: true` with no errors) so Orchestrator never adds
 *   paid API models without verified credits.
 */
export function apiModelHasOrchestratorCredits(route: string, modelPart = ""): boolean {
  const clean = route.trim().toLowerCase();
  if (!clean) return false;
  const partLower = modelPart.trim().toLowerCase();
  const isExplicitFreeModel = partLower.endsWith(":free");

  if (clean === "incord") {
    const incord = currentIncordCredits();
    if (incord.status === "no-key") return false;
    if (incord.status === "ok") return incord.usd > MIN_API_BALANCE_USD;
    // Unread Incord balance: don't blindly add paid Manthan models when other credits were checked.
    return currentApiCredits().length === 0;
  }

  const reason = apiCompanyDisabledReason(clean);
  if (reason) {
    if (reason.badge === "No credits" && isExplicitFreeModel) {
      const match = currentApiCredits().find(
        (c) => c.route?.toLowerCase() === clean || c.title.toLowerCase().startsWith(clean),
      );
      return !match?.error;
    }
    return false;
  }

  const credits = currentApiCredits();
  if (credits.length === 0) return true;

  const match = credits.find(
    (c) => c.route?.toLowerCase() === clean || c.title.toLowerCase().startsWith(clean),
  );
  if (!match) return false;
  if (match.error) return false;
  if (match.left !== null) return match.left > MIN_API_BALANCE_USD || isExplicitFreeModel;
  // Unmetered API (vendor exposes no balance endpoint): allow free-tier routes/models only.
  if (isExplicitFreeModel) return true;
  if (match.freeTier) {
    if (clean === "zai") return partLower.includes("flash");
    return true;
  }
  return false;
}

/** Topic: visible-but-disabled picker models */
const STANDING_BADGE: Partial<Record<FallbackReason, string>> = {
  logged_out: "Signed out",
  token_expired: "Expired",
  auth_failed: "Auth failed",
  missing: "Not installed",
};

/** Topic: visible-but-disabled picker models */
function standingDisabledReason(harness: HarnessId, now: number): ModelDisabledReason | null {
  const out = sharedStanding.get(harness);
  if (!out || out.until <= now) return null;
  const title = HARNESS_TITLE[harness];
  const badge = STANDING_BADGE[out.reason];
  if (badge) {
    const detail = out.reason === "missing" ? harnessUnavailableHint(harness) : `${title}: ${plainReason(out.reason)}.`;
    return { badge, detail };
  }
  if (out.reason === "usage_limit") {
    return {
      badge: "Limit reached",
      detail: `${title} usage limit is spent${out.resets ? ` (resets ${out.resets})` : ""}.`,
    };
  }
  return null;
}

/** Topic: visible-but-disabled picker models */
function limitsErrorDisabledReason(harness: HarnessId, error: string): ModelDisabledReason | null {
  if (/\b429\b|too many requests|rate[- ]limit/i.test(error)) {
    return { badge: "429 limit", detail: error };
  }
  const classified = classifyFailure(harness, error)?.reason;
  if (!classified) return null;
  const badge = STANDING_BADGE[classified];
  if (badge) return { badge, detail: error };
  if (classified === "usage_limit" || classified === "model_limit") {
    return { badge: "Limit reached", detail: error };
  }
  return null;
}

/** Topic: visible-but-disabled picker models */
function cliDisabledReason(
  harness: HarnessId,
  modelId: string | undefined,
  accountId: string,
  now: number,
): ModelDisabledReason | null {
  const standingHold = standingDisabledReason(harness, now);
  const provider = METERED[harness];
  const limits = provider
    ? rateLimitsForModel(getCachedRateLimits(provider, accountId), modelId)
    : null;
  if (standingHold) {
    const isMissing = sharedStanding.get(harness)?.reason === "missing";
    const provenHealthy =
      !isMissing &&
      limits != null &&
      !limits.error &&
      (limits.billing === "apiKey" ||
        (limits.status === "ok" && (accountHeadroom(limits, now) ?? 0) > 0));
    if (!provenHealthy) return standingHold;
  }
  if (!limits) return null;
  if (limits.error) {
    const errHold = limitsErrorDisabledReason(harness, limits.error);
    if (errHold) return errHold;
  }
  if (limits.status === "unavailable") {
    const infoOnly = limits.error && /^no\s+\w+\s+usage\s+data$/i.test(limits.error.trim());
    if (!infoOnly) {
      const detail = limits.error?.trim() || `${HARNESS_TITLE[harness]} is not signed in or unavailable.`;
      const signedOut = /sign[- ]?in|log[- ]?(?:in|out)|credential|oauth|auth/i.test(detail);
      return { badge: signedOut ? "Signed out" : "Unavailable", detail };
    }
  }
  if (limits.weekly && (limits.weekly.resetsAt == null || limits.weekly.resetsAt > now)) {
    if (100 - clampUsedPercent(limits.weekly.usedPercent) <= 0) {
      return { badge: "Limit reached", detail: `${HARNESS_TITLE[harness]} weekly limit is 100% used.` };
    }
  }
  const headroom = accountHeadroom(limits, now);
  if (headroom != null && headroom <= 0) {
    return { badge: "Limit reached", detail: `${HARNESS_TITLE[harness]} usage limit is 100% used.` };
  }
  return null;
}

/**
 * If `model` is an Incode CLI wrapper (`incode:antigravity::...`, `incode:codex::...`, `incode:claude-code::...`,
 * or the bare native id `antigravity::...`), returns the driven CLI harness and inner model id. Null for API routes.
 */
export function incodeDrivenTarget(
  model: string | undefined,
): { cli: HarnessId; modelPart: string } | null {
  if (!model) return null;
  const raw = model.replace(/^(?:incode|api):/i, "").trim();
  const sep = raw.indexOf("::");
  const route = (sep > 0 ? raw.slice(0, sep) : raw).trim().toLowerCase();
  const modelPart = (sep > 0 ? raw.slice(sep + 2) : "").trim();
  const cli = (Object.entries(INCODE_DRIVES) as [HarnessId, string][]).find(
    ([, agent]) => agent === route,
  )?.[0];
  return cli ? { cli, modelPart } : null;
}

/**
 * Topic: visible-but-disabled picker models
 * Returns why `item` cannot be clicked right now (not installed, CLI signed out / 429 / 100% used, or API key invalid / 429 / $0 credits),
 * or `null` when selectable. Uses cached CLI status and free API balance/passive error state only — NEVER makes a model call.
 */
export function modelDisabledReason(
  item: Pick<AgentModel, "id" | "harness" | "nativeId">,
  harnessAvailable: (id: HarnessId) => boolean = () => true,
  accountId = "default",
  now = Date.now(),
): ModelDisabledReason | null {
  if (!harnessAvailable(item.harness)) {
    return { badge: "Not installed", detail: harnessUnavailableHint(item.harness) };
  }
  if (item.harness === "incode" || item.harness === "api") {
    const raw = (item.nativeId ?? item.id).replace(/^(?:incode|api):/i, "").trim();
    const sep = raw.indexOf("::");
    const route = (sep > 0 ? raw.slice(0, sep) : raw).trim().toLowerCase();
    const modelPart = (sep > 0 ? raw.slice(sep + 2) : "").trim();
    const driven = incodeDrivenTarget(item.nativeId ?? item.id);
    if (driven) {
      if (!harnessAvailable(driven.cli)) {
        return { badge: "Not installed", detail: harnessUnavailableHint(driven.cli) };
      }
      return cliDisabledReason(driven.cli, driven.modelPart || undefined, accountId, now);
    }
    const reason = apiCompanyDisabledReason(route);
    if (!reason) return null;
    // Free router models (`:free`) remain usable when a valid key only has $0 prepaid balance and no 429/auth error.
    if (reason.badge === "No credits" && modelPart.toLowerCase().endsWith(":free")) {
      const match = currentApiCredits().find(
        (c) => c.route?.toLowerCase() === route || c.title.toLowerCase().startsWith(route),
      );
      if (!match?.error) return null;
    }
    return reason;
  }
  return cliDisabledReason(item.harness, item.id, accountId, now);
}

/**
 * Whether `harness` (and optional `accountId` / `model`) is authenticated (not signed out / unavailable) AND has > 4%
 * (`>= 5%`) remaining in its weekly and session windows when metered.
 */
export function isFallbackTargetReady(harness: HarnessId, model?: string, accountId = "default", now = Date.now()): boolean {
  if (harness === "incode" && model?.includes("::")) {
    return isApiRouteReady(model.split("::")[0] ?? "");
  }
  const provider = METERED[harness];
  if (!provider) return true;
  const limits = rateLimitsForModel(getCachedRateLimits(provider, accountId), model);
  if (!limits) return true;
  if (limits.status === "unavailable") return false;
  if (limits.error && classifyFailure(harness, limits.error) !== null) return false;
  if (limits.weekly && (limits.weekly.resetsAt == null || limits.weekly.resetsAt > now)) {
    const weeklyLeft = 100 - clampUsedPercent(limits.weekly.usedPercent);
    if (weeklyLeft < MIN_FALLBACK_HEADROOM_PERCENT) return false;
  }
  const headroom = accountHeadroom(limits, now);
  return headroom == null || headroom >= MIN_FALLBACK_HEADROOM_PERCENT;
}

/** The agents whose usage windows Watchman reads (`rateLimits.ts`): the others report none, so they are never near a limit here. */
const METERED: Partial<Record<HarnessId, RateLimitProvider>> = { claude: "claude", codex: "codex", antigravity: "antigravity" };

/**
 * Percent left of the tightest usage window `model` runs under on `harness` (the account's, or the model's own group on agy, which
 * meters Gemini apart from Claude and GPT), from the same live numbers the usage chips show; null with no data. Read by the
 * session's handoff-before-the-limit (`app/hooks/useCliFallback.ts`) and by every short job before it starts (`underLimit`).
 */
export function headroomOf(harness: HarnessId, model: string | undefined, accountId = "default", now = Date.now()): number | null {
  if (harness === "incode") {
    const driven = incodeDrivenTarget(model);
    if (driven) {
      return headroomOf(driven.cli, driven.modelPart || undefined, accountId, now);
    }
  }
  const provider = METERED[harness];
  if (!provider) return null;
  return accountHeadroom(rateLimitsForModel(getCachedRateLimits(provider, accountId), model), now);
}

/**
 * A SHORT JOB (a research worker, a title, a background reply) starts on a model whose provider is not at its limit's edge (the
 * owner, 2026-11-23: research and sub-agents check the percent too): `harness`/`model` as they are while there is room, else the
 * next agent at the same tier (`nextStep`, as a usage limit), whose own room is checked the same way. `headroom` is
 * [`headroomOf`] in the app, a stand-in in tests.
 */
export function underLimit(
  harness: HarnessId,
  model: string,
  installed: (harness: HarnessId) => boolean,
  headroom: (harness: HarnessId, model: string) => number | null = (h, m) => headroomOf(h, m),
): { harness: HarnessId; model: string; moved: boolean } {
  const skip = new Set<HarnessId>();
  let current = { harness, model };
  for (let hops = 0; hops < fallbackOrder().length && nearLimit(headroom(current.harness, current.model)); hops++) {
    skip.add(current.harness);
    const step = nextStep({
      current: current.harness,
      model: current.model,
      failure: { reason: "usage_limit" },
      installed,
      standing: new Map(),
      now: Date.now(),
      skip,
      headroom: (h) => headroom(h, ""),
    });
    if (!step) break;
    current = { harness: step.harness, model: step.model ?? "" };
  }
  return { ...current, moved: current.harness !== harness };
}

/**
 * What the agent is asked before it is moved: the handoff, written now, while it can still answer, so the next model knows
 * what it was doing mid-task. Saved as every handoff is (the Watchman skill's `POST /handoff`, kept in the project's
 * `.incord/handoffs`), which the next agent's start packet carries.
 */
export function nearLimitPrompt(harness: HarnessId, headroom: number): string {
  return [
    `${named(harness)} has about ${Math.max(0, Math.round(headroom))}% of its usage limit left, so this session moves to the next model after this turn.`,
    "Stop the task where it is and write the handoff now, while you still can: what you were doing, what is done and verified, what is half done, the exact next step, and the files and commands involved.",
    "Save it as this session's handoff (`POST /handoff` with cwd, session_id and the text, as the Watchman skill says), then end your turn without starting anything new.",
  ].join("\n");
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
