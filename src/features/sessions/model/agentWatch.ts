// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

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
 *    the agent is waiting on background work it started).
 *
 * Wired in `App.tsx` (onSubmit's failure path and a once-a-minute check).
 * Sibling: `inFlight.ts` canAutoContinue resumes turns cut off by a Watchman
 * restart, which needs no switch.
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
