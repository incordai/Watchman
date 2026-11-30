// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { appLog } from "../../../shared/appLog";

/*
 * WATCHMAN'S LOG OF AN ORCHESTRATION (the owner, 2026-11-21: the log said nothing about it, so the lead's model and the
 * workers' could not be told): one line each for a card opened, a run started, and every worker started, each with the
 * model and effort it runs on, in `watchman.log` beside the `session.submit` and `session.lead` lines.
 */

/** The effort in a model's settings (`effort`, `reasoningEffort`, `thinking`, ...), or "-". */
export function effortOf(settings: Record<string, string> | undefined): string {
  if (!settings) return "-";
  const key = Object.keys(settings).find((name) => /effort|thinking|variant/i.test(name));
  return key ? (settings[key] ?? "-") : "-";
}

type Model = { harness: string; model: string; settings?: Record<string, string> };

const who = (m: Model) =>
  `${m.model.startsWith(`${m.harness}:`) ? m.model : `${m.harness}:${m.model}`} effort=${effortOf(m.settings)}`;

/** A card was opened for a lead: the lead's own model. */
export function proposalLine(input: { leadId: string; proposalId: string; author: Model }): { event: string; detail: string } {
  return { event: "orch.proposal", detail: `lead=${input.leadId} proposal=${input.proposalId} lead_model=${who(input.author)}` };
}

/** The owner pressed Go and the engine started the run: the lead's model, and how many tasks and workers. */
export function runLine(input: { leadId: string; runId: string; proposalId: string; lead: Model; tasks: number; workers: number }): {
  event: string;
  detail: string;
} {
  return {
    event: "orch.run.started",
    detail: `lead=${input.leadId} run=${input.runId} proposal=${input.proposalId} lead_model=${who(input.lead)} tasks=${input.tasks} max_workers=${input.workers}`,
  };
}

/** A worker was started for a task: the model and effort the card gave it. */
export function workerLine(input: { runId: string; taskId: string; sessionId: string; worker: Model }): { event: string; detail: string } {
  return { event: "orch.worker.started", detail: `run=${input.runId} task=${input.taskId} session=${input.sessionId} worker_model=${who(input.worker)}` };
}

export function logOrchestration(line: { event: string; detail: string }): void {
  appLog(line.event, line.detail);
}
