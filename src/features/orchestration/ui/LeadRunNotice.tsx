// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useState, useSyncExternalStore } from "react";
import { leadRunNotice } from "../model/leadRunNotice";
import { sameCheckout } from "../model/orchestration";
import { orchestrationCheckoutCwd } from "../model/orchestrationState";
import { orchestrator } from "../model/orchestrator";

/*
 * ABOVE THE LEAD'S COMPOSER (the owner, 2026-11-22): where its orchestration run stands when it is not well, in plain words,
 * with Resume and Stop run. The composer is never blocked by it (`engineOrchestrator.ts` `submissionError`): a message typed
 * meanwhile reaches the lead. Said by `leadRunNotice` for a paused run and for a run with a failed worker, including when the
 * owner opens a replacement/rotated session in the same checkout as a paused run.
 */
export function LeadRunNotice({ leadId, checkoutCwd }: { leadId: string; checkoutCwd?: string }) {
  const runs = useSyncExternalStore(orchestrator.subscribe, orchestrator.snapshot, orchestrator.snapshot);
  // Prefer the lead's live active run over any older paused/stopped entry so resuming or starting
  // a run immediately clears a stale paused banner.
  const run =
    runs.find((entry) => entry.leadId === leadId && entry.status === "active") ??
    runs.find((entry) => entry.leadId === leadId && entry.status === "paused") ??
    runs.find((entry) => entry.leadId === leadId) ??
    (checkoutCwd
      ? runs.find(
          (entry) =>
            entry.status === "paused" && sameCheckout(orchestrationCheckoutCwd(entry), checkoutCwd),
        )
      : undefined);
  const notice = leadRunNotice(run);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const failedCount = run ? run.tasks.filter((t) => t.status === "failed").length : 0;
  const noticeKey = run && notice ? `${run.leadId}:${run.status}:${notice.state}:${failedCount}:${run.error ?? ""}` : "";
  if (!notice || !run || (dismissedKey !== null && dismissedKey === noticeKey)) return null;

  const stopping = run.tasks.some((task) => task.status === "running" || task.status === "cancelling");
  const blocker = notice.canResume ? orchestrator.resumeBlocker(leadId, checkoutCwd) : undefined;
  const leadBusy = notice.canResume && orchestrator.resumeLeadBusy(leadId);
  const perform = async (operation: () => Promise<void>) => {
    setPending(true);
    setError(undefined);
    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(false);
    }
  };
  const [first, ...more] = notice.details;
  const button = "rounded-md border border-border bg-background px-3 py-1 text-[12px] font-medium hover:bg-muted disabled:opacity-40";
  return (
    <div
      role="status"
      data-lead-run-notice={notice.state}
      className="mb-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"
    >
      <div className="font-medium text-foreground">{notice.title}</div>
      {first ? <p className="mt-0.5 text-[12.5px] leading-snug text-foreground/80">{first}</p> : null}
      {more.length > 0 ? (
        <details className="mt-1 text-[12px] text-foreground/70">
          <summary className="cursor-pointer">More about what happened</summary>
          <ul className="mt-1 space-y-0.5">
            {more.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="mt-1 text-[12px] text-foreground/60">You can still write to the lead here: your message goes to it.</p>
      {blocker ? (
        <p className="mt-1 text-[12px] text-amber-500">{blocker.title || "Another conversation"} is still running in this project.</p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-1 text-[12px] text-red-400">
          {error}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {notice.canResume ? (
          <button
            type="button"
            data-lead-run-resume
            className={button}
            disabled={pending || stopping || leadBusy || !!blocker}
            title={
              stopping
                ? "Wait for interrupted agents to stop"
                : leadBusy
                  ? "Wait for the lead's interrupted turn to finish"
                  : blocker
                    ? `Stop ${blocker.title || "the other conversation"} before resuming`
                    : "Continue interrupted and queued work"
            }
            onClick={() => void perform(() => orchestrator.start(leadId, run.maxWorkers))}
          >
            Resume
          </button>
        ) : null}
        {notice.canStop ? (
          <button type="button" data-lead-run-stop className={button} disabled={pending} onClick={() => void perform(() => orchestrator.stopRun(run.leadId))}>
            Stop run
          </button>
        ) : null}
        {notice.state !== "paused" ? (
          <button
            type="button"
            data-lead-run-dismiss
            className={button}
            onClick={() => setDismissedKey(noticeKey)}
          >
            Dismiss
          </button>
        ) : null}
      </div>
    </div>
  );
}
