// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useState } from "react";
import { ENGINE_API } from "../../../../config/engineApi";
import { engineJson } from "../../../memory/model/memoryEngine";
import { Check, X } from "../../../../shared/ui/icons";

/*
 * INSI ON THE AUDITOR PAGE (the owner, 2026-11-20): Insi's checks ticked pass or fail, its research and development
 * when research is on, and the issues it worked, all from the engine's report of the LATEST run (Inmem
 * `insi_runner::report`, `/v1/memory/insi/report`): a new run replaces the last one's results, never adds to them
 * ("clear old on every new run so it does not keep adding duplicate test results"). Shown by `AuditorEditor.tsx` in
 * its Insi checks, Research and Issues tabs.
 */

export type InsiCheck = { command: string; passed: boolean; timed_out: boolean; output: string };
export type InsiTask = { id: string; status: string; title: string };
export type InsiReportData = {
  runAt: number;
  checks: InsiCheck[];
  research: unknown;
  decision: unknown;
  tasks: InsiTask[];
  issues: unknown;
  paused: boolean;
  lastOutcome: string;
  lastAt: number;
};

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The engine's report, read as far as it is valid. */
export function readInsiReport(value: unknown): InsiReportData {
  const v = record(value);
  const last = record(v.last);
  return {
    runAt: typeof v.run_at === "number" ? v.run_at : 0,
    checks: list(v.checks).map((c) => {
      const r = record(c);
      return { command: text(r.command), passed: r.passed === true, timed_out: r.timed_out === true, output: text(r.output) };
    }),
    research: v.research ?? null,
    decision: v.decision ?? null,
    tasks: list(v.tasks).map((t) => {
      const r = record(t);
      return { id: text(r.id), status: text(r.status), title: text(r.title) || text(r.id) };
    }),
    issues: v.issues ?? null,
    paused: Number(record(v.state).failures ?? 0) >= 3,
    lastOutcome: text(last.outcome),
    lastAt: typeof last.at === "number" ? last.at : 0,
  };
}

/** Insi's report for `folder`, read once and again whenever `refresh` changes; null until the engine answers. */
export function useInsiReport(folder: string, refresh: string | number): { report: InsiReportData | null; problem: string | null } {
  const [report, setReport] = useState<InsiReportData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!folder) return;
    let alive = true;
    engineJson(ENGINE_API.settings.insiReport(folder)).then(
      (value) => alive && (setReport(readInsiReport(value)), setProblem(null)),
      (error: unknown) => alive && setProblem(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      alive = false;
    };
  }, [folder, refresh]);
  return { report, problem };
}

const when = (secs: number) => (secs ? new Date(secs * 1000).toLocaleString() : "never");

function Empty({ children }: { children: string }) {
  return <p className="px-5 py-6 text-[12px] text-content/45">{children}</p>;
}

/** The latest run's checks, each ticked pass or fail; a failing one shows the end of its output. */
export function InsiChecks({ report, problem }: { report: InsiReportData | null; problem: string | null }) {
  if (problem) return <Empty>{`Couldn't read Insi's report: ${problem}`}</Empty>;
  if (!report) return <Empty>Asking the memory engine…</Empty>;
  const passed = report.checks.filter((c) => c.passed).length;
  return (
    <div className="px-5 py-3 text-[12px]">
      <p className="text-content/55">
        Last run {when(report.runAt)}: {passed} of {report.checks.length} checks passed.
        {report.paused ? " Insi is paused after three failed runs: Run Insi now clears it, or it clears itself after a day." : ""}
      </p>
      {report.lastOutcome ? <p className="mt-1 text-content/45">{report.lastOutcome}</p> : null}
      {report.checks.length === 0 ? (
        <p className="mt-3 text-content/45">No checks ran yet.</p>
      ) : (
        <ul className="mt-3 divide-y divide-content/7 rounded-md border border-content/10">
          {report.checks.map((check, i) => (
            <li key={`${i}-${check.command}`} className="px-3 py-2">
              <div className="flex items-center gap-2">
                {check.passed ? (
                  <Check className="size-3.5 shrink-0 text-emerald-500" aria-label="passed" />
                ) : (
                  <X className="size-3.5 shrink-0 text-red-500" aria-label="failed" />
                )}
                <code className="truncate text-content/80">{check.command || "(check)"}</code>
                {check.timed_out ? <span className="text-content/45">timed out</span> : null}
              </div>
              {check.output ? (
                <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-content/5 p-2 text-[11px] text-content/60">{check.output}</pre>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What Insi researched in the latest run and what it decided to build from it. */
export function InsiResearch({ report, problem }: { report: InsiReportData | null; problem: string | null }) {
  if (problem) return <Empty>{`Couldn't read Insi's report: ${problem}`}</Empty>;
  if (!report) return <Empty>Asking the memory engine…</Empty>;
  const results = list(record(report.research).results);
  const decision = typeof report.decision === "string" ? report.decision : report.decision ? JSON.stringify(report.decision, null, 2) : "";
  if (results.length === 0 && !decision) return <Empty>The latest run did no research.</Empty>;
  return (
    <div className="space-y-3 px-5 py-3 text-[12px]">
      {results.map((raw, i) => {
        const r = record(raw);
        const query = record(r.request ?? r.query);
        const status = text(record(r.response).status);
        return (
          <div key={i} className="rounded-md border border-content/10 px-3 py-2">
            <p className="text-content/80">{text(query.query) || text(r.query) || `Research ${i + 1}`}</p>
            {status ? <p className="mt-0.5 text-content/45">{status}</p> : null}
          </div>
        );
      })}
      {decision ? (
        <div>
          <p className="text-content/55">What Insi decided:</p>
          <pre className="mt-1 whitespace-pre-wrap rounded bg-content/5 p-2 text-[11px] text-content/60">{decision}</pre>
        </div>
      ) : null}
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  delivered: "Fixed",
  pending: "Waiting",
  running: "Working",
  failed: "Failed",
  interrupted: "Interrupted",
  superseded: "Superseded",
};

/** The issues and tasks Insi worked, each with its status. */
export function InsiIssues({ report, problem }: { report: InsiReportData | null; problem: string | null }) {
  if (problem) return <Empty>{`Couldn't read Insi's report: ${problem}`}</Empty>;
  if (!report) return <Empty>Asking the memory engine…</Empty>;
  if (report.tasks.length === 0) return <Empty>Insi has worked no issue in this project yet.</Empty>;
  return (
    <ul className="mx-5 my-3 divide-y divide-content/7 rounded-md border border-content/10 text-[12px]">
      {report.tasks.map((task) => (
        <li key={task.id} className="flex items-center gap-2 px-3 py-2">
          {task.status === "delivered" ? (
            <Check className="size-3.5 shrink-0 text-emerald-500" aria-label="fixed" />
          ) : task.status === "failed" ? (
            <X className="size-3.5 shrink-0 text-red-500" aria-label="failed" />
          ) : (
            <span className="size-3.5 shrink-0" aria-hidden />
          )}
          <span className="min-w-0 flex-1 truncate text-content/80">{task.title}</span>
          <span className="text-content/45">{STATUS_LABEL[task.status] ?? task.status}</span>
        </li>
      ))}
    </ul>
  );
}
