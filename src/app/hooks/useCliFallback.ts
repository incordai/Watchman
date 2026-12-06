// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useSyncExternalStore, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { getAllRateLimits, subscribeRateLimits } from "../../features/providers/model/rateLimitsCache";
import { isHarnessAvailable } from "../../integrations/harness/core/availability";
import { resolveSpecModel } from "../../integrations/harness/core/modelNewest";
import type { HarnessEvent } from "../../integrations/harness";
import { clearError, reportError } from "../../features/notifications/model/errorNotices";
import {
  allOutCard,
  classifyFailure,
  fallbackLine,
  fallbackModels,
  getSharedStanding,
  headroomOf,
  isApiRouteDepleted,
  isFallbackTargetReady,
  markHarnessOut,
  MIN_FALLBACK_HEADROOM_PERCENT,
  nearLimit,
  nearLimitPrompt,
  nextStep,
  shouldTriggerFallback,
  type FallbackFailure,
  type FallbackStep,
} from "../../features/providers/model/cliFallback";
import { accountHeadroom, bestFallbackAccount } from "../../features/providers/model/accountUsage";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  defaultProviderAccountId,
  providerAccounts,
  selectProviderAccount,
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../features/providers/model/providerAccounts";
import { rateLimitsForModel, type ProviderRateLimits } from "../../features/providers/model/rateLimits";
import { getCachedRateLimits } from "../../features/providers/model/rateLimitsCache";
import { useApiCredits } from "../../features/providers/model/incordCredits";
import { CONTINUE_PROMPT, wasTurnInterrupted } from "../../features/sessions/model/inFlight";
import { ownerStopped } from "../../features/sessions/model/heartbeat";
import { availableAutoLaunchSlots, refreshSubagentLimit } from "../../features/settings/model/subagentLimit";
import { modelsFor, preferredModelSettings, resolveModel } from "../../features/sessions/model/models";
import type { HarnessId, Session } from "../../features/sessions/model/session";
import { withUsageLimitAccount } from "../../features/sessions/model/usageLimit";
import {
  activeTaskIdForProject,
  logTaskTrace,
  writeTaskHandoff,
} from "../../features/tasks/model/taskBoard";
import type { Submit } from "../workspaceSubmit";
import { withHarnessChoice } from "../workspaceSessionModel";

/*
 * ANY REASON AN AGENT CANNOT GO ON MOVES THE SESSION TO THE NEXT, AND IT NEVER STOPS (the owner, 2026-11-22, binding; the pure
 * rule is `features/providers/model/cliFallback.ts`, the engine's own is `models/local_agent/cli_fallback.rs`). A settled
 * session whose last block is an error the agent ended on, or that a usage limit stopped, is read for its reason: a limit tied
 * to one model goes on with the agent's next model, any other reason with the next agent, in the order of the settings file,
 * through the project's handoff (the new thread reads it: `memoryHandoff.ts`, the project's `.incord/handoffs`), with ONE plain
 * line in the chat. When every agent is out, one card says so and when each comes back. A session the owner armed to resume at
 * the reset (`usageLimit.resumeAtReset`) is left to that choice. Orchestration workers and leads are sessions too.
 */

export type CliFallbackInput = {
  sessions: Session[];
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  flushHarnessEvents: () => void;
  onSubmit: (...args: Parameters<Submit>) => unknown;
};

/** How long a session's chain of moves is one chain: past it a new failure starts again from the agent it is on. */
const CHAIN_MS = 10 * 60_000;
/** Hard ceiling on automated fallback hops per session within one chain window, preventing runaway model cycling. */
const MAX_FALLBACK_HOPS = 6;

const NEAR_LIMIT_PROMPT_RE = /has about \d+% of its usage limit left, so this session moves to the next model after this turn/i;

function hasRealUserTurn(session: Pick<Session, "blocks">): boolean {
  return session.blocks.some((block) => block.role === "user" && !block.draft);
}

function lastUserBlock(session: Pick<Session, "blocks">): Session["blocks"][number] | undefined {
  for (let i = session.blocks.length - 1; i >= 0; i -= 1) {
    const block = session.blocks[i];
    if (block && block.role === "user" && !block.draft) return block;
  }
  return undefined;
}

/**
 * True when a session was restored from an earlier Watchman run and has not run a turn since this
 * window mounted: booting Watchman must never auto-launch fallback or near-limit handoffs on old
 * idle tabs across projects.
 */
function isStaleRestoredSession(
  session: Pick<Session, "id" | "blocks">,
  mountedAt: number,
  activeSinceMount: ReadonlySet<string>,
): boolean {
  if (activeSinceMount.has(session.id)) return false;
  const lastUser = lastUserBlock(session);
  if (!lastUser) return false;
  const at = lastUser.startedAt ?? lastUser.sentAt;
  return typeof at === "number" && at < mountedAt;
}

type FallbackChain = {
  at: number;
  hops: number;
  agents: Set<HarnessId>;
  tried: Set<string>;
  triedAccounts: Set<string>;
};

function handoffKey(sessionId: string, accountId: string): string {
  return `${sessionId}:${accountId}`;
}

/** The account id a session currently runs under, respecting project selection and provider default. */
function effectiveAccountId(
  session: Pick<Session, "harness" | "providerAccountId" | "cwd">,
): string {
  if (session.providerAccountId) return session.providerAccountId;
  return supportsProviderAccounts(session.harness)
    ? selectedProviderAccountId(session.harness, session.cwd)
    : DEFAULT_PROVIDER_ACCOUNT_ID;
}

function bestGroupHeadroom(
  limits: ProviderRateLimits,
  now: number,
): number | null {
  if (limits.billing === "apiKey") return 100;
  if (!limits.groups || limits.groups.length === 0) {
    return accountHeadroom(limits, now);
  }
  let best: number | null = null;
  for (const group of limits.groups) {
    const left = accountHeadroom(
      { ...limits, session: group.session, weekly: group.weekly },
      now,
    );
    if (left != null && (best == null || left > best)) best = left;
  }
  return best;
}

function antigravityCrossProviderState(now: number): {
  active: boolean;
  headroom: number | null;
} {
  const accounts = providerAccounts("antigravity");
  let anyActive = false;
  let bestActiveHeadroom: number | null = null;
  let bestAnyHeadroom: number | null = null;
  for (const account of accounts) {
    const limits = getCachedRateLimits("antigravity", account.id);
    const unavailable =
      limits.status === "unavailable" ||
      Boolean(
        limits.error && classifyFailure("antigravity", limits.error) !== null,
      );
    const left = unavailable ? null : bestGroupHeadroom(limits, now);
    if (left != null && (bestAnyHeadroom == null || left > bestAnyHeadroom)) {
      bestAnyHeadroom = left;
    }
    const active =
      !unavailable && (left == null || left >= MIN_FALLBACK_HEADROOM_PERCENT);
    if (active) {
      anyActive = true;
      if (
        left != null &&
        (bestActiveHeadroom == null || left > bestActiveHeadroom)
      ) {
        bestActiveHeadroom = left;
      }
    }
  }
  return {
    active: anyActive,
    headroom: anyActive ? bestActiveHeadroom : bestAnyHeadroom,
  };
}

function hasOtherHealthyAntigravityGroup(
  accountId: string,
  now: number,
): boolean {
  const cached = getCachedRateLimits("antigravity", accountId);
  if (!cached.groups || cached.groups.length <= 1) return false;
  return cached.groups.some((group) => {
    const left = accountHeadroom(
      { ...cached, session: group.session, weekly: group.weekly },
      now,
    );
    return left == null || left >= MIN_FALLBACK_HEADROOM_PERCENT;
  });
}

/**
 * Best account id to enter for `harness`: prefers the provider's chosen default
 * account when it is ready and comfortably above `nearLimit`, otherwise picks
 * the roomiest healthy account across all configured accounts of `harness`.
 */
export function bestAccountIdForHarness(
  harness: HarnessId,
  now: number,
  model?: string,
): string {
  if (!supportsProviderAccounts(harness)) return DEFAULT_PROVIDER_ACCOUNT_ID;
  const preferred = defaultProviderAccountId(harness);
  const preferredReady = isFallbackTargetReady(harness, model, preferred, now);
  const preferredHeadroom = headroomOf(harness, model, preferred, now);
  if (preferredReady && !nearLimit(preferredHeadroom)) {
    return preferred;
  }
  const accounts = providerAccounts(harness);
  const alt = bestFallbackAccount(
    accounts,
    (account) => rateLimitsForModel(getCachedRateLimits(harness, account.id), model),
    now,
    undefined,
    model,
  );
  if (alt) return alt.id;
  // When `preferred` is known unavailable/expired or near its limit and sibling accounts
  // have no loaded usage windows yet (`headroom == null`), still prefer a ready sibling
  // over spawning onto a known-broken primary account.
  const readySibling = accounts.find(
    (account) =>
      account.id !== preferred &&
      isFallbackTargetReady(harness, model, account.id, now) &&
      !nearLimit(headroomOf(harness, model, account.id, now)),
  );
  return readySibling?.id ?? preferred;
}

/** The failure a settled session ended on, with an id that says which one it is; null when it ended on none. */
export function endedOn(session: Session): { id: string; failure: FallbackFailure } | null {
  if (session.busy || session.worktreeRemoved) return null;
  const limit = session.usageLimit;
  if (limit && !limit.resumeAtReset) {
    const resets = limit.resetsAt != null ? new Date(limit.resetsAt).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : undefined;
    const accountId = effectiveAccountId(session);
    return {
      id: `usage:${session.harness}:${accountId}:${limit.resetsAt ?? "unknown"}:${session.blocks.length}`,
      failure: { reason: "usage_limit", ...(resets ? { resets } : {}) },
    };
  }
  const last = session.blocks[session.blocks.length - 1];
  if (!last || last.role !== "system" || last.notice !== "error") return null;
  const failure = classifyFailure(session.harness, last.text);
  return failure ? { id: `block:${last.id}`, failure } : null;
}

/**
 * What the next agent is sent: the owner's last request again when the agent failed before doing anything on it (nothing but the
 * error follows it), else the plain continue. Marked as Watchman's own send, so memory never takes it for the owner's words.
 */
export function fallbackPrompt(session: Session): string {
  const blocks = session.blocks;
  const user = blocks.map((block) => block.role).lastIndexOf("user");
  if (user < 0) return CONTINUE_PROMPT;
  const after = blocks.slice(user + 1);
  const worked = after.some((block) => block.role !== "system");
  const request = blocks[user].text.trim();
  return worked || !request ? CONTINUE_PROMPT : request;
}

/**
 * The session on its new agent or model. A new agent starts a new thread (`withHarnessChoice` drops the old provider session)
 * that reads the project's handoff from memory, with no recap from the outgoing agent, which cannot be asked
 * (`skipOutgoingRecap`, as `withUsageLimitAccount` does); the usage-limit notice goes.
 */
export function withCliFallback(
  session: Session,
  harness: HarnessId,
  model: string,
  modelSettings: Record<string, string>,
  providerAccountId?: string,
): Session {
  const next = {
    ...withHarnessChoice(session, harness, model, modelSettings),
    usageLimit: undefined,
    ...(providerAccountId !== undefined ? { providerAccountId } : {}),
  };
  if (session.harness === harness) return next;
  return {
    ...next,
    pendingSwitch: {
      ...(session.pendingSwitch ?? {
        from: session.harness,
        fromModel: session.model,
        fromSettings: session.modelSettings,
        fromProviderSessionId: session.providerSessionId,
        fromProviderAccountId: session.providerAccountId,
      }),
      skipOutgoingRecap: true,
    },
  };
}

/** The catalogue model of a step: the spec settled against the agent's own list, else the agent's own default. */
function modelOf(step: FallbackStep) {
  const models = modelsFor(step.harness);
  return (step.model ? resolveSpecModel(step.harness, step.model, models) : null) ?? resolveModel(step.harness);
}

/**
 * Switch `session` to another healthy account on the same provider (A → B → C)
 * when one has > 4% (>= 5%) headroom or API-key billing; sets `pendingSwitch`
 * via `withUsageLimitAccount(..., false)` so the new account receives the
 * session handoff packet and continues seamlessly.
 */
function trySwitchSameProviderAccount(
  session: Session,
  currentAcct: string,
  now: number,
  input: CliFallbackInput,
  handoffAsked: Map<string, number>,
  triedAccounts: ReadonlySet<string>,
): boolean {
  if (!supportsProviderAccounts(session.harness)) return false;
  const provider = session.harness;
  const others = providerAccounts(provider).filter(
    (a) => a.id !== currentAcct && !triedAccounts.has(`${provider}:${a.id}`),
  );
  if (others.length === 0) return false;
  const alt = bestFallbackAccount(
    others,
    (a) => rateLimitsForModel(getCachedRateLimits(provider, a.id), session.model),
    now,
    undefined,
    session.model,
  );
  if (!alt) return false;
  const prompt = fallbackPrompt(session);
  const applyAcct = (all: Session[]) =>
    all.map((entry) => {
      if (entry.id === session.id) {
        return {
          ...withUsageLimitAccount(
            { ...entry, providerAccountId: currentAcct },
            alt.id,
            false,
          ),
          usageLimit: undefined,
        };
      }
      // Cascade the account switch to any sibling/worker sessions in the same project pinned
      // to the exhausted account so no worker stays stranded or raises a quota popup.
      if (
        entry.harness === provider &&
        entry.cwd === session.cwd &&
        effectiveAccountId(entry) === currentAcct &&
        !entry.busy
      ) {
        return {
          ...withUsageLimitAccount(
            { ...entry, providerAccountId: currentAcct },
            alt.id,
            false,
          ),
          usageLimit: undefined,
        };
      }
      return entry;
    });
  input.sessionsRef.current = applyAcct(input.sessionsRef.current);
  input.setSessions(applyAcct);
  clearError("agents:all-out");
  // Keep subagents, BTW, research, and background jobs on the exact same fallback account as main.
  selectProviderAccount(provider, session.cwd, alt.id);
  selectProviderAccount(provider, undefined, alt.id);
  handoffAsked.delete(handoffKey(session.id, currentAcct));
  handoffAsked.delete(handoffKey(session.id, alt.id));
  input.enqueueHarnessEvent(session.id, {
    type: "status",
    text: `Switched ${session.harness} to account "${alt.label}" (> 5% quota available) and continuing from the project's handoff.`,
  });
  input.flushHarnessEvents();
  const activeTaskId = activeTaskIdForProject(session.cwd);
  if (activeTaskId) {
    void writeTaskHandoff(activeTaskId, {
      cwd: session.cwd,
      from_agent: session.harness,
      from_account: currentAcct,
      to_agent: session.harness,
      to_account: alt.id,
      status: "in_progress",
      requested_next_action: prompt,
    });
    void logTaskTrace(activeTaskId, {
      cwd: session.cwd,
      event: "account_fallback",
      agent: session.harness,
      account: alt.id,
      model: session.model,
      detail: { from_account: currentAcct, to_account: alt.id },
    });
  }
  if (!session.orchestrationLeadId) {
    input.onSubmit(session.id, prompt, [], { origin: "automated:cli_fallback" });
  }
  return true;
}

function edgeOfLimitFor(
  session: Session,
  handoffAsked: Map<string, number>,
  onSubmit: CliFallbackInput["onSubmit"],
  now = Date.now(),
  onHandoffSubmitted?: () => void,
): { id: string; failure: FallbackFailure } | null {
  if (
    session.busy ||
    session.worktreeRemoved ||
    session.inboxAsk ||
    ownerStopped(session.id) ||
    wasTurnInterrupted(session) ||
    !session.providerSessionId ||
    !hasRealUserTurn(session)
  ) {
    return null;
  }
  const apiRoute = session.harness === "incode" && session.model.includes("::") ? (session.model.split("::")[0] ?? "") : "";
  const apiDepleted = apiRoute !== "" && isApiRouteDepleted(apiRoute);
  const accountId = effectiveAccountId(session);
  const headroom = headroomOf(session.harness, session.model, accountId, now);
  const key = handoffKey(session.id, accountId);
  const asked = handoffAsked.get(key);
  if (!nearLimit(headroom) && !apiDepleted) {
    handoffAsked.delete(key);
    return null;
  }
  const lastUser = lastUserBlock(session);
  if (asked === undefined && lastUser && NEAR_LIMIT_PROMPT_RE.test(lastUser.text)) {
    return null;
  }
  // At >= 98% used (<= 2% left, including 98% / 99% / 100%) or depleted API balance,
  // switch IMMEDIATELY without burning the remaining 1-2% sending a new handoff prompt
  // to the dying account. Between 95% and 97% (3%-5% left), ask for a graceful handoff turn first.
  const atImmediateSwitch = apiDepleted || (headroom != null && headroom <= 2);
  if (!atImmediateSwitch && asked === undefined) {
    if (session.orchestrationLeadId) return null;
    handoffAsked.set(key, session.blocks.length);
    onHandoffSubmitted?.();
    onSubmit(session.id, nearLimitPrompt(session.harness, headroom ?? 0), [], { origin: "automated:near_limit_handoff" });
    return null;
  }
  if (!atImmediateSwitch && (asked === undefined || session.blocks.length <= asked)) return null;
  if (!apiDepleted && !shouldTriggerFallback(headroom)) return null;
  handoffAsked.delete(key);
  const reason: FallbackFailure["reason"] =
    session.harness === "antigravity" &&
    hasOtherHealthyAntigravityGroup(accountId, now)
      ? "model_limit"
      : "usage_limit";
  return { id: `edge:${session.harness}:${accountId}:${asked ?? session.blocks.length}`, failure: { reason } };
}

/**
 * Topic: automatic CLI fallback
 * Watches settled sessions for usage-limit or account failures, records process-wide CLI standing, and switches to the next healthy harness.
 */
export function useCliFallback(input: CliFallbackInput): void {
  const { sessions, sessionsRef, setSessions, enqueueHarnessEvent, flushHarnessEvents, onSubmit } = input;
  const handled = useRef(new Set<string>());
  const chains = useRef(new Map<string, FallbackChain>());
  const handoffAsked = useRef(new Map<string, number>());
  const activeSinceMount = useRef(new Set<string>());
  const mountedAt = useRef(Date.now());
  const usage = useSyncExternalStore(subscribeRateLimits, getAllRateLimits);
  const apiCredits = useApiCredits();
  useEffect(() => {
    void refreshSubagentLimit();
  }, []);
  useEffect(() => {
    for (const session of sessions) {
      if (session.busy) activeSinceMount.current.add(session.id);
    }
    const standing = getSharedStanding();
    let slots = availableAutoLaunchSlots(sessionsRef.current);
    for (const session of sessions) {
      if (
        session.busy ||
        session.worktreeRemoved ||
        session.inboxAsk ||
        ownerStopped(session.id) ||
        wasTurnInterrupted(session)
      ) {
        continue;
      }
      if (isStaleRestoredSession(session, mountedAt.current, activeSinceMount.current)) {
        const preExisting = endedOn(session);
        if (preExisting) handled.current.add(`${session.id}:${preExisting.id}`);
        continue;
      }
      const now = Date.now();
      const accountIdNow = effectiveAccountId(session);
      const headroomNow = headroomOf(session.harness, session.model, accountIdNow, now);
      const failedOrCritical =
        endedOn(session) !== null || (headroomNow != null && headroomNow <= 2);
      // Never let the subagent launch cap (`slots <= 0`) strand an already-failed (429/limit)
      // or >= 98% exhausted session on a dead account while sibling workers are running.
      if (slots <= 0 && !failedOrCritical) continue;
      let handoffSent = false;
      const ended =
        endedOn(session) ??
        edgeOfLimitFor(session, handoffAsked.current, onSubmit, now, () => {
          handoffSent = true;
          slots -= 1;
        });
      if (handoffSent || !ended) continue;
      const key = `${session.id}:${ended.id}`;
      if (handled.current.has(key)) continue;
      handled.current.add(key);
      const held = chains.current.get(session.id);
      const chain: FallbackChain =
        held && now - held.at < CHAIN_MS
          ? held
          : {
              at: now,
              hops: 0,
              agents: new Set<HarnessId>(),
              tried: new Set<string>(),
              triedAccounts: new Set<string>(),
            };
      if (chain.hops >= MAX_FALLBACK_HOPS) {
        continue;
      }
      const currentAcct = effectiveAccountId(session);
      if (supportsProviderAccounts(session.harness)) {
        chain.triedAccounts.add(`${session.harness}:${currentAcct}`);
      }
      const canTrySameProviderAccount =
        ended.failure.reason === "usage_limit" ||
        ended.failure.reason === "model_limit" ||
        ended.failure.reason === "logged_out" ||
        ended.failure.reason === "token_expired" ||
        ended.failure.reason === "auth_failed";
      if (
        canTrySameProviderAccount &&
        trySwitchSameProviderAccount(
          session,
          currentAcct,
          now,
          input,
          handoffAsked.current,
          chain.triedAccounts,
        )
      ) {
        chain.at = now;
        chain.hops += 1;
        slots -= 1;
        chains.current.set(session.id, chain);
        continue;
      }
      markHarnessOut(session.harness, ended.failure, now);
      chain.tried.add(`${session.harness}:${session.model}`);
      const stepTried = new Set(chain.tried);
      const modelsForStep = (harness: HarnessId): string[] => {
        const base = fallbackModels(harness);
        if (harness !== "antigravity") return base;
        const catalog = modelsFor("antigravity");
        const healthyCatalog = catalog
          .filter((m) => {
            const targetAcct =
              harness === session.harness
                ? currentAcct
                : bestAccountIdForHarness("antigravity", now, m.id);
            return (
              isFallbackTargetReady("antigravity", m.id, targetAcct, now) &&
              !nearLimit(headroomOf("antigravity", m.id, targetAcct, now))
            );
          })
          .map((m) => m.id);
        if (harness !== session.harness) {
          const healthyBase = base.filter((spec) => {
            const resolved =
              resolveSpecModel("antigravity", spec, catalog) ??
              resolveModel("antigravity");
            const targetAcct = bestAccountIdForHarness(
              "antigravity",
              now,
              resolved.id,
            );
            return (
              isFallbackTargetReady("antigravity", resolved.id, targetAcct, now) &&
              !nearLimit(headroomOf("antigravity", resolved.id, targetAcct, now))
            );
          });
          if (healthyBase.length > 0) return healthyBase;
          if (healthyCatalog.length > 0) return healthyCatalog;
          return base;
        }
        for (const spec of base) {
          const resolved =
            resolveSpecModel("antigravity", spec, catalog) ??
            resolveModel("antigravity");
          const ready =
            isFallbackTargetReady("antigravity", resolved.id, currentAcct, now) &&
            !nearLimit(headroomOf("antigravity", resolved.id, currentAcct, now));
          if (!ready) stepTried.add(`antigravity:${spec}`);
        }
        return [...new Set([...base, ...healthyCatalog])];
      };
      const step = nextStep({
        current: session.harness,
        model: session.model,
        failure: ended.failure,
        installed: isHarnessAvailable,
        standing,
        now,
        models: modelsForStep,
        tried: stepTried,
        skip: chain.agents,
        headroom: (harness) =>
          harness === "antigravity"
            ? antigravityCrossProviderState(now).headroom
            : headroomOf(harness, undefined, bestAccountIdForHarness(harness, now), now),
        active: (harness) =>
          harness === "antigravity"
            ? antigravityCrossProviderState(now).active
            : isFallbackTargetReady(harness, undefined, bestAccountIdForHarness(harness, now), now),
      });
      if (!step) {
        chain.at = now;
        chains.current.set(session.id, chain);
        const card = allOutCard(standing);
        reportError("agents:all-out", card.title, { say: card.say, details: card.details });
        continue;
      }
      if (!step.sameAgent) chain.agents.add(session.harness);
      const model = modelOf(step);
      chain.tried.add(`${step.harness}:${step.model ?? ""}`);
      chain.tried.add(`${step.harness}:${model.id}`);
      chain.at = now;
      chain.hops += 1;
      chains.current.set(session.id, chain);
      const settings = preferredModelSettings(model, session.modelSettings);
      const prompt = fallbackPrompt(session);
      const from = session.harness;
      const targetAccountId =
        step.harness === session.harness
          ? session.providerAccountId
          : supportsProviderAccounts(step.harness)
            ? bestAccountIdForHarness(step.harness, now, model.id)
            : undefined;
      const apply = (all: Session[]) =>
        all.map((entry) => {
          if (entry.id === session.id) {
            return withCliFallback(entry, step.harness, model.id, settings, targetAccountId);
          }
          // Cascade provider/model fallback to any settled sibling workers in the same project
          // stranded on the same exhausted (harness, account) so they resume with handoff instead of a quota popup.
          if (
            entry.orchestrationLeadId &&
            entry.cwd === session.cwd &&
            entry.harness === from &&
            effectiveAccountId(entry) === currentAcct &&
            !entry.busy &&
            (entry.usageLimit || endedOn(entry) !== null)
          ) {
            return withCliFallback(entry, step.harness, model.id, settings, targetAccountId);
          }
          return entry;
        });
      sessionsRef.current = apply(sessionsRef.current);
      setSessions(apply);
      clearError("agents:all-out");
      if (targetAccountId && supportsProviderAccounts(step.harness)) {
        selectProviderAccount(step.harness, session.cwd, targetAccountId);
        selectProviderAccount(step.harness, undefined, targetAccountId);
      }
      enqueueHarnessEvent(session.id, { type: "status", text: fallbackLine(from, step.harness, ended.failure.reason, model.name ?? model.id) });
      flushHarnessEvents();
      const activeTaskId = activeTaskIdForProject(session.cwd);
      if (activeTaskId) {
        const toAccount = targetAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
        void writeTaskHandoff(activeTaskId, {
          cwd: session.cwd,
          from_agent: from,
          from_account: currentAcct,
          to_agent: step.harness,
          to_account: toAccount,
          status: "in_progress",
          requested_next_action: prompt,
        });
        void logTaskTrace(activeTaskId, {
          cwd: session.cwd,
          event: step.sameAgent ? "model_fallback" : "provider_fallback",
          agent: step.harness,
          account: toAccount,
          model: model.id,
          detail: {
            from_agent: from,
            from_account: currentAcct,
            reason: ended.failure.reason,
          },
        });
      }
      slots -= 1;
      // Orchestration workers are dispatched by the engine; switching their session target
      // above prepares the next orchestrator retry without firing an unmanaged turn that
      // `orchestrator.submissionError` would reject.
      if (!session.orchestrationLeadId) {
        onSubmit(session.id, prompt, [], { origin: "automated:cli_fallback" });
      }
    }
  }, [sessions, usage, apiCredits]);
}
