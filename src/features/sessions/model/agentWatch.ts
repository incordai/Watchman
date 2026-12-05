// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { EngineAwaitingLead } from "../../orchestration/engine/orchEngine";
import type { Session } from "./session";

/*
 * The proxy brief's "idle watch" (`watchAgent`, set in ProxyEditor.tsx; issue
 * 24), done where the agents run. The engine kept the switch but its idle
 * check was retired (`proxy.rs`: end-of-turn behaviour belongs to the front
 * end), and nothing here acted on it, so turning it on changed nothing.
 *
 * With it on for a session's project, Watchman:
 *  - resumes an agent whose process died mid-turn (issue 25: one died at 19:03
 *    and nothing restarted it), at most MAX_RESUMES times in RESUME_WINDOW_MS,
 *    saying so in the chat each time and raising an error card once it stops
 *    trying;
 *  - says when a running turn has shown nothing new for SILENT_MS (longer when
 *    the agent is waiting on background work it started);
 *  - wakes an idle orchestration lead whose run waits on it (the owner's Mac,
 *    2026-11-23, run 01M84VSKTN6R1WG1X1TPNQ4KZ5: two results completed, the
 *    lead's turn ended without reviewing them, and nothing woke it, so the run
 *    waited forever): once it has sat idle LEAD_IDLE_MS with the same work
 *    waiting (the engine's own reminder comes at once when its turn ends, and
 *    is not doubled), with the engine's words (`awaitingLead` of the run), once
 *    per state (`leadsToWake`). The heartbeat (`heartbeat.ts`) wakes such a lead
 *    too, and the two share one wake per state (`leadOwedFor`, `noteLeadWoken`).
 *
 * Wired in `App.tsx` through `app/hooks/useIdleWatch.ts` (onSubmit's failure
 * path and a once-a-minute check). Siblings: `heartbeat.ts`, which also reads
 * `progressMark`, `canTakePrompt` and the lead wakes from here; `inFlight.ts`
 * canAutoContinue resumes turns cut off by a Watchman restart, which needs no
 * switch.
 */

export const MAX_RESUMES = 2;
export const RESUME_WINDOW_MS = 30 * 60_000;
/** Lets the failed turn finish settling before the next one starts. */
export const RESUME_DELAY_MS = 3_000;
export const SILENT_MS = 15 * 60_000;
/** A turn waiting on a build or test it started is quiet by design. */
export const SILENT_WAITING_MS = 60 * 60_000;

/**
 * Whether a turn's failure is its agent process ending: the adapters' own
 * words for it (`claude.ts` "Claude Code exited", `jsonRpc.ts` "Harness
 * process exited", `piClient.ts` "<name> process exited", `child.ts` "Harness
 * process is not running").
 */
export function isAgentDeath(message: string): boolean {
  return /\bexited\b|process is not running/i.test(message);
}

/** When each session was resumed, by session id. */
export type ResumeLog = Map<string, number[]>;

export type ResumeVerdict = { resume: true; attempt: number } | { resume: false; attempts: number };

/** Whether to resume `sessionId` now; a resume is counted when it is granted. */
export function resumeVerdict(log: ResumeLog, sessionId: string, now: number): ResumeVerdict {
  const recent = (log.get(sessionId) ?? []).filter((at) => now - at < RESUME_WINDOW_MS);
  if (recent.length >= MAX_RESUMES) {
    log.set(sessionId, recent);
    return { resume: false, attempts: recent.length };
  }
  recent.push(now);
  log.set(sessionId, recent);
  return { resume: true, attempt: recent.length };
}

/** A turn that finished as it should: the count starts again. */
export function turnCompleted(log: ResumeLog, sessionId: string): void {
  log.delete(sessionId);
}

/** What changes whenever a running turn shows something new. */
export function progressMark(session: Pick<Session, "blocks">): string {
  const last = session.blocks[session.blocks.length - 1];
  const text = last && "text" in last && typeof last.text === "string" ? last.text.length : 0;
  return `${session.blocks.length}:${last?.id ?? ""}:${text}`;
}

/**
 * An idle session that can take a prompt now. One whose last turn hit a usage limit is left to the usage-limit resume
 * (`useUsageLimitResume.ts`): a send would fail again and clear its limit. Called by `heartbeat.ts` heartbeatBeat and
 * [`leadsToWake`]; siblings: [`progressMark`].
 */
export function canTakePrompt(session: Session): boolean {
  return (
    !session.busy &&
    !session.compacting &&
    !session.usageLimit &&
    !session.pendingQuestion &&
    !session.pendingSwitch &&
    !(session.queuedMessages?.length) &&
    !session.blocks.some((block) => block.draft)
  );
}

/** How long an orchestration lead sits idle with the same work waiting on it before Watchman wakes it. */
export const LEAD_IDLE_MS = 2 * 60_000;

/**
 * Per lead: the state of the work waiting on it (`EngineAwaitingLead.key`), since when it has sat idle with it (null
 * while it works), and whether Watchman woke it for that state.
 */
const leadStates = new Map<string, { key: string; since: number | null; woken: boolean }>();

/**
 * Note what waits on the idle lead `sessionId` at `now` (`owed`, null for nothing), and answer it once the lead has sat
 * idle LEAD_IDLE_MS with the same key, saying whether Watchman already woke it for that state; null before then, and
 * for nothing waiting (which forgets the lead). Shared by the heartbeat (`heartbeat.ts` heartbeatBeat) and the idle
 * watch ([`leadsToWake`]), so one state is one wake. Siblings: [`noteLeadWoken`], [`leadAtWork`].
 */
export function leadOwedFor(
  sessionId: string,
  owed: EngineAwaitingLead | null,
  now: number,
): { owed: EngineAwaitingLead; woken: boolean } | null {
  if (!owed) {
    leadStates.delete(sessionId);
    return null;
  }
  let seen = leadStates.get(sessionId);
  if (!seen || seen.key !== owed.key) {
    seen = { key: owed.key, since: now, woken: false };
    leadStates.set(sessionId, seen);
  }
  seen.since ??= now;
  return now - seen.since >= LEAD_IDLE_MS ? { owed, woken: seen.woken } : null;
}

/**
 * The lead `sessionId` was sent the wake for the state `key` (by the heartbeat or the idle watch): no second one for
 * that state, however often it works and sits idle again. Siblings: [`leadOwedFor`], [`leadAtWork`].
 */
export function noteLeadWoken(sessionId: string, key: string): void {
  const seen = leadStates.get(sessionId);
  if (seen?.key === key) seen.woken = true;
  else leadStates.set(sessionId, { key, since: null, woken: true });
}

/**
 * The lead `sessionId` is at work, or cannot take a prompt now: its idle count starts again when it next sits idle; a
 * wake already sent for the state stands. Called by [`leadsToWake`] and `heartbeat.ts` heartbeatBeat; siblings:
 * [`leadOwedFor`], [`noteLeadWoken`].
 */
export function leadAtWork(sessionId: string): void {
  const seen = leadStates.get(sessionId);
  if (seen) seen.since = null;
}

/**
 * The idle watch's leads to wake now: each session that is no worker (`orchestrationLeadId`), has an agent conversation
 * and can take a prompt, whose run's work (`awaiting`, the engine's `awaitingLead`; a failure counts as nothing) has
 * waited on it LEAD_IDLE_MS with no wake yet ([`leadOwedFor`]). A session at work restarts its idle count
 * ([`leadAtWork`]). The caller sends the prompt and notes it ([`noteLeadWoken`]). Called by `app/hooks/useIdleWatch.ts`
 * once a minute.
 */
export async function leadsToWake(
  sessions: readonly Session[],
  awaiting: (session: Session) => Promise<EngineAwaitingLead | null>,
  now: number,
): Promise<{ session: Session; owed: EngineAwaitingLead }[]> {
  const wake: { session: Session; owed: EngineAwaitingLead }[] = [];
  for (const session of sessions) {
    if (session.orchestrationLeadId || !session.providerSessionId) continue;
    if (!canTakePrompt(session)) {
      leadAtWork(session.id);
      continue;
    }
    const owed = await awaiting(session).catch(() => null);
    const due = leadOwedFor(session.id, owed, now);
    if (due && !due.woken) wake.push({ session, owed: due.owed });
  }
  return wake;
}

/** When a session last showed something new, and whether it was already said to be silent. */
export type Progress = Map<string, { mark: string; since: number; told: boolean }>;

/**
 * The busy sessions silent long enough to say so, each once per silence, and
 * the ids of those said silent that moved again or stopped, so the notice can
 * go. Sessions no longer busy are forgotten.
 */
export function newlySilent(
  progress: Progress,
  sessions: readonly Session[],
  now: number,
): { silent: Session[]; recovered: string[] } {
  const silent: Session[] = [];
  const recovered: string[] = [];
  const busy = new Set<string>();
  for (const session of sessions) {
    if (!session.busy) continue;
    busy.add(session.id);
    const mark = progressMark(session);
    const seen = progress.get(session.id);
    if (!seen || seen.mark !== mark) {
      if (seen?.told) recovered.push(session.id);
      progress.set(session.id, { mark, since: now, told: false });
      continue;
    }
    const limit = session.backgroundTasks?.length ? SILENT_WAITING_MS : SILENT_MS;
    if (!seen.told && now - seen.since >= limit) {
      seen.told = true;
      silent.push(session);
    }
  }
  for (const [id, seen] of [...progress.entries()]) {
    if (busy.has(id)) continue;
    if (seen.told) recovered.push(id);
    progress.delete(id);
  }
  return { silent, recovered };
}
