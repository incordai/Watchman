// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useRef, useSyncExternalStore, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { getAllRateLimits, subscribeRateLimits } from "../../features/providers/model/rateLimitsCache";
import { isHarnessAvailable } from "../../integrations/harness/core/availability";
import { resolveSpecModel } from "../../integrations/harness/core/modelNewest";
import type { HarnessEvent } from "../../integrations/harness";
import { reportError } from "../../features/notifications/model/errorNotices";
import {
  allOutCard,
  classifyFailure,
  fallbackLine,
  getSharedStanding,
  headroomOf,
  isApiRouteDepleted,
  isFallbackTargetReady,
  markHarnessOut,
  nearLimit,
  nearLimitPrompt,
  nextStep,
  shouldTriggerFallback,
  type FallbackFailure,
  type FallbackStep,
} from "../../features/providers/model/cliFallback";
import { bestFallbackAccount } from "../../features/providers/model/accountUsage";
import { providerAccounts, type ProviderAccountProvider } from "../../features/providers/model/providerAccounts";
import { getCachedRateLimits } from "../../features/providers/model/rateLimitsCache";
import { useApiCredits } from "../../features/providers/model/incordCredits";
import { CONTINUE_PROMPT } from "../../features/sessions/model/inFlight";
import { modelsFor, preferredModelSettings, resolveModel } from "../../features/sessions/model/models";
import type { HarnessId, Session } from "../../features/sessions/model/session";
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

/** The failure a settled session ended on, with an id that says which one it is; null when it ended on none. */
export function endedOn(session: Session): { id: string; failure: FallbackFailure } | null {
  if (session.busy || session.worktreeRemoved) return null;
  const limit = session.usageLimit;
  if (limit && !limit.resumeAtReset) {
    const resets = limit.resetsAt != null ? new Date(limit.resetsAt).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : undefined;
    return { id: `usage:${limit.resetsAt ?? "unknown"}`, failure: { reason: "usage_limit", ...(resets ? { resets } : {}) } };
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
export function withCliFallback(session: Session, harness: HarnessId, model: string, modelSettings: Record<string, string>): Session {
  const next = { ...withHarnessChoice(session, harness, model, modelSettings), usageLimit: undefined };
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

/** Switch `session` to another signed-in account on the same CLI when one has > 4% (>= 5%) headroom; true when switched. */
function trySwitchSameProviderAccount(session: Session, now: number, input: CliFallbackInput): boolean {
  if (session.harness !== "claude" && session.harness !== "codex") return false;
  const provider: ProviderAccountProvider = session.harness;
  const currentAcct = session.providerAccountId ?? "default";
  const others = providerAccounts(provider).filter((a) => a.id !== currentAcct);
  const alt = bestFallbackAccount(others, (a) => getCachedRateLimits(provider, a.id), now);
  if (!alt) return false;
  const prompt = fallbackPrompt(session);
  const applyAcct = (all: Session[]) =>
    all.map((entry) =>
      entry.id === session.id
        ? { ...entry, providerAccountId: alt.id, providerSessionId: undefined, usageLimit: undefined }
        : entry,
    );
  input.sessionsRef.current = applyAcct(input.sessionsRef.current);
  input.setSessions(applyAcct);
  input.enqueueHarnessEvent(session.id, {
    type: "status",
    text: `Switched ${session.harness} to account "${alt.label}" (> 5% quota available) and continuing from the project's handoff.`,
  });
  input.flushHarnessEvents();
  input.onSubmit(session.id, prompt, [], { origin: "automated:cli_fallback" });
  return true;
}

function edgeOfLimitFor(
  session: Session,
  handoffAsked: Map<string, number>,
  onSubmit: CliFallbackInput["onSubmit"],
): { id: string; failure: FallbackFailure } | null {
  if (session.busy || session.worktreeRemoved) return null;
  const apiRoute = session.harness === "incode" && session.model.includes("::") ? (session.model.split("::")[0] ?? "") : "";
  const apiDepleted = apiRoute !== "" && isApiRouteDepleted(apiRoute);
  const headroom = headroomOf(session.harness, session.model, session.providerAccountId ?? "default");
  const asked = handoffAsked.get(session.id);
  if (!nearLimit(headroom) && !apiDepleted) {
    handoffAsked.delete(session.id);
    return null;
  }
  if (asked === undefined) {
    handoffAsked.set(session.id, session.blocks.length);
    onSubmit(session.id, nearLimitPrompt(session.harness, headroom ?? 0), [], { origin: "automated:near_limit_handoff" });
    return null;
  }
  if (session.blocks.length <= asked) return null;
  if (!apiDepleted && !shouldTriggerFallback(headroom)) return null;
  handoffAsked.delete(session.id);
  return { id: `edge:${session.harness}:${asked}`, failure: { reason: "usage_limit" } };
}

/**
 * Topic: automatic CLI fallback
 * Watches settled sessions for usage-limit or account failures, records process-wide CLI standing, and switches to the next healthy harness.
 */
export function useCliFallback(input: CliFallbackInput): void {
  const { sessions, sessionsRef, setSessions, enqueueHarnessEvent, flushHarnessEvents, onSubmit } = input;
  const handled = useRef(new Set<string>());
  const chains = useRef(new Map<string, { at: number; agents: Set<HarnessId>; tried: Set<string> }>());
  const handoffAsked = useRef(new Map<string, number>());
  const usage = useSyncExternalStore(subscribeRateLimits, getAllRateLimits);
  const apiCredits = useApiCredits();
  useEffect(() => {
    const standing = getSharedStanding();
    for (const session of sessions) {
      const ended = endedOn(session) ?? edgeOfLimitFor(session, handoffAsked.current, onSubmit);
      if (!ended) continue;
      const key = `${session.id}:${ended.id}`;
      if (handled.current.has(key)) continue;
      handled.current.add(key);
      const now = Date.now();
      if (ended.failure.reason === "usage_limit" && trySwitchSameProviderAccount(session, now, input)) {
        continue;
      }
      markHarnessOut(session.harness, ended.failure, now);
      const held = chains.current.get(session.id);
      const chain = held && now - held.at < CHAIN_MS ? held : { at: now, agents: new Set<HarnessId>(), tried: new Set<string>() };
      chain.tried.add(`${session.harness}:${session.model}`);
      const step = nextStep({
        current: session.harness,
        model: session.model,
        failure: ended.failure,
        installed: isHarnessAvailable,
        standing,
        now,
        tried: chain.tried,
        skip: chain.agents,
        headroom: (harness) => headroomOf(harness, undefined, "default", now),
        active: (harness) => isFallbackTargetReady(harness, undefined, "default", now),
      });
      if (!step) {
        const card = allOutCard(standing);
        reportError("agents:all-out", card.title, { say: card.say, details: card.details });
        continue;
      }
      if (!step.sameAgent) chain.agents.add(session.harness);
      const model = modelOf(step);
      chain.tried.add(`${step.harness}:${step.model ?? ""}`);
      chain.tried.add(`${step.harness}:${model.id}`);
      chain.at = now;
      chains.current.set(session.id, chain);
      const settings = preferredModelSettings(model, session.modelSettings);
      const prompt = fallbackPrompt(session);
      const from = session.harness;
      const apply = (all: Session[]) => all.map((entry) => (entry.id === session.id ? withCliFallback(entry, step.harness, model.id, settings) : entry));
      sessionsRef.current = apply(sessionsRef.current);
      setSessions(apply);
      enqueueHarnessEvent(session.id, { type: "status", text: fallbackLine(from, step.harness, ended.failure.reason, model.name ?? model.id) });
      flushHarnessEvents();
      onSubmit(session.id, prompt, [], { origin: "automated:cli_fallback" });
    }
  }, [sessions, usage, apiCredits]);
}
