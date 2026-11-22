// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import type { OrchestrationRun } from "./orchestrationState";

/*
 * THE RUN'S STATE, SAID ABOVE ITS LEAD'S COMPOSER (the owner, 2026-11-22): a Codex lead on the Mac had a paused run, "Run
 * interrupted while Watchman was not running", and a failed worker, and the composer refused every message without a word
 * (`engineOrchestrator.ts` `submissionError` blocked a paused lead, `useSubmitSession.ts` returned `false`, the draft came
 * back). A lead whose run is paused, stopped or failed NEVER blocks the composer; what happened is said in plain words with
 * Resume and Stop run, and a message typed meanwhile reaches the lead. Shown by `LeadRunNotice.tsx`.
 */

export type LeadRunNotice = {
  /** `paused`: the run waits for Resume; `failed`: a worker failed and the run did not finish. */
  state: "paused" | "failed";
  title: string;
  /** What happened, in the run's and the failed worker's own words. */
  details: string[];
  /** Resume applies to a paused run only. */
  canResume: boolean;
  /** Stop run applies while the run can still be stopped. */
  canStop: boolean;
};

/** The first words of an error, so a long git message stays one readable line. */
function oneLine(text: string, limit = 220): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** The notice for `run` (the lead's), or null when nothing is wrong with it: active and well, finished, or none. */
export function leadRunNotice(run: OrchestrationRun | undefined): LeadRunNotice | null {
  if (!run || run.status === "finished") return null;
  const failed = run.tasks.filter((task) => task.status === "failed");
  const details: string[] = [];
  if (run.error?.trim()) details.push(oneLine(run.error));
  for (const task of failed) details.push(`${task.title || "An agent"} failed: ${oneLine(task.error?.trim() || "it gave no reason")}`);
  if (run.status === "paused") {
    return {
      state: "paused",
      title: "This orchestration run is paused",
      details,
      canResume: true,
      canStop: true,
    };
  }
  if (failed.length > 0) {
    return {
      state: "failed",
      title: failed.length === 1 ? "An agent of this run failed" : `${failed.length} agents of this run failed`,
      details,
      canResume: false,
      canStop: run.status === "active",
    };
  }
  return null;
}
