// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/*
 * The engine's notifications Watchman shows as a toast (`IncordCardToasts.tsx`, from
 * `GET /v1/owner/notifications`): the proxy's replies, what a project's documents still need when an
 * agent starts in it (`project_docs`, engine `cli/docs_gate.rs`), and a project added to the auditor
 * and the proxy switched off (`project_added`, engine `guard/watch_projects.rs`; the live test,
 * 2026-11-18: nothing said so, and the owner did not know to turn them on). Every other kind is
 * shown elsewhere or not at all.
 */

/** One toast from an engine notification: its id, title and body, and whether it is read aloud. */
export interface EngineNotice {
  /**
   * The notice's identity: its kind and the engine's stable key (`guard/notify.rs` `Notification.key`), never the
   * engine's per-raise id or its count. The same thing raised again is the same notice, which updates, and one
   * the owner dismissed stays dismissed for the rest of this app session (`dismissedEngineNotices`) whatever
   * the engine does: its coalescing window ends, or the engine restarts and numbers its notifications afresh.
   */
  id: string;
  title: string;
  body: string;
  /** How many times the engine has raised this one; a notice for many decisions says "x236", not 236 notices. */
  count: number;
  /** The technical text behind it (a reason as a program said it, a command, a path): only behind "Show details". */
  details: string;
  /** The proxy's reply is read aloud; a notice about a project is not. */
  speak: boolean;
}

/** Notices the owner closed, for this app session only: a restart of Watchman shows them again if they still hold. */
const dismissed = new Set<string>();

export function dismissEngineNotice(id: string): void {
  dismissed.add(id);
}

export const engineNoticeDismissed = (id: string): boolean => dismissed.has(id);

/** For tests only: a new app session. */
export function resetEngineNoticesForTests(): void {
  dismissed.clear();
}

const SHOWN: Record<string, { prefix: string; title: string; speak: boolean }> = {
  proxy_reply: { prefix: "proxy-reply", title: "Your proxy answered", speak: true },
  project_docs: { prefix: "project-docs", title: "Project documents to write first", speak: false },
  project_added: { prefix: "project-added", title: "A new project's auditor and proxy are off", speak: false },
  // An Insi run that did not happen or failed, with why and what to do (engine `guard/insi_runner.rs` run_notice;
  // the live test, 2026-11-18: a refusal for uncommitted changes was only in the engine's log).
  insi_run: { prefix: "insi-run", title: "Insi did not run", speak: false },
  // A background job that stopped (titles paused, the auditor failing): shown, never only logged (2026-11-18).
  job_failure: { prefix: "job-failure", title: "A background job stopped", speak: false },
  // Titles written by an agent's model because the local model cannot run here (engine `models/title_job.rs`).
  local_model_fallback: { prefix: "local-model", title: "Titles use an agent's model", speak: false },
};

function noticeIdentity(
  note: Record<string, unknown>,
): { id: string; kind: { prefix: string; title: string; speak: boolean } } | null {
  const kind = typeof note.kind === "string" ? SHOWN[note.kind] : undefined;
  if (!kind) return null;
  // An engine that does not send a key yet is told apart by its id: one notice each, as before.
  const subject = typeof note.key === "string" && note.key ? note.key : String(note.id);
  return { id: `${kind.prefix}:${subject}`, kind };
}

/** The toast identity to retire when the engine clears a resolved notification (`note.cleared === true`). */
export function engineNoticeCleared(note: Record<string, unknown>): string | null {
  if (note.cleared !== true) return null;
  return noticeIdentity(note)?.id ?? null;
}

/** The toast for engine notification `note`, or null for a cleared/seen notice or a kind Watchman does not show here. */
export function engineNotice(note: Record<string, unknown>): EngineNotice | null {
  if (note.cleared === true || note.seen === true) return null;
  const matched = noticeIdentity(note);
  if (!matched) return null;
  const { id, kind } = matched;
  return {
    id,
    title: typeof note.title === "string" ? note.title : kind.title,
    body: typeof note.body === "string" ? note.body : "",
    count: typeof note.count === "number" && note.count > 1 ? note.count : 1,
    details: typeof note.details === "string" ? note.details : "",
    speak: kind.speak,
  };
}
