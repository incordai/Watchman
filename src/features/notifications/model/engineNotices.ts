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
  id: string;
  title: string;
  body: string;
  /** The proxy's reply is read aloud; a notice about a project is not. */
  speak: boolean;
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

/** The toast for engine notification `note`, or null for a kind Watchman does not show here. */
export function engineNotice(note: Record<string, unknown>): EngineNotice | null {
  const kind = typeof note.kind === "string" ? SHOWN[note.kind] : undefined;
  if (!kind) return null;
  return {
    id: `${kind.prefix}:${String(note.id)}:${String(note.count ?? 1)}`,
    title: typeof note.title === "string" ? note.title : kind.title,
    body: typeof note.body === "string" ? note.body : "",
    speak: kind.speak,
  };
}
