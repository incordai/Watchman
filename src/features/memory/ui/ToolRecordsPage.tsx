// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useEffect, useMemo, useState } from "react";
import { LoaderCircle } from "../../../shared/ui/icons";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { clearError, reasonText, reportError } from "../../notifications/model/errorNotices";
import { MEMORY_ENGINE_ORIGIN } from "../model/memoryEngine";
import {
  fetchRecentRuns,
  fetchRecordedProjects,
  fetchRecorderReport,
  fetchSolvedCalls,
  provenByTool,
  timeAgo,
  type RecordedProject,
  type RecordedRun,
  type RecorderReport,
  type SolvedCall,
} from "../model/toolRecords";
import { CHART_COLORS, Gauge, RankBars, rankColor } from "./charts";
import { HeaderPanel, MenuPanel, MenuSearchList } from "./menuSlot";
import { Stat, Tile } from "./OverviewPage";

// Remembered for the run, like the Memory sub-menu's page.
let rememberedProject = "";

const fmt = (n: number) => n.toLocaleString();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const stamp = (ms: number) => (ms ? new Date(ms).toLocaleString() : "—");
const displayName = (p: RecordedProject) =>
  p.isProject ? p.name : p.task.replace(/\\/g, "/").split("/").filter(Boolean).pop() || p.task;

/**
 * Tool records: what the recorder captured of the agents' tool calls in one
 * project, and which of those calls it has proven give the same answer every
 * time, so they can be served instead of run again. The project is chosen in
 * the Memory menu, under this page.
 */
export function ToolRecordsPage() {
  const [projects, setProjects] = useState<RecordedProject[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [task, setTask] = useState(rememberedProject);
  const [report, setReport] = useState<RecorderReport | null>(null);
  const [reportFailed, setReportFailed] = useState(false);
  // null while a list is being read, so "nothing yet" is never said before it is known.
  const [recent, setRecent] = useState<RecordedRun[] | null>(null);
  const [solved, setSolved] = useState<SolvedCall[] | null>(null);
  const [listsFailed, setListsFailed] = useState({ recent: false, solved: false });
  const [tab, setTab] = useState<"recent" | "solved">("recent");
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();

  useEffect(() => {
    fetchRecordedProjects()
      .then((rows) => {
        setProjects(rows);
        setFailed(false);
        clearError("memory:tool-records-projects");
        setTask((current) =>
          current && rows.some((p) => p.task === current) ? current : (rows[0]?.task ?? ""),
        );
      })
      .catch((reason: unknown) => {
        setFailed(true);
        reportError(
          "memory:tool-records-projects",
          "Couldn't read the recorded projects",
          {
            say: "The recorded projects could not be loaded. Check that Incord is running, then try again.",
            details: `Watchman reads memory from Incord at ${MEMORY_ENGINE_ORIGIN} — is Incord running? (${reasonText(reason)})`,
          },
        );
      });
  }, []);

  useEffect(() => {
    if (!task) return;
    rememberedProject = task;
    const controller = new AbortController();
    setReport(null);
    setReportFailed(false);
    setRecent(null);
    setSolved(null);
    // The report reads every record of the project and can take seconds on a big
    // one, so the lists below it arrive on their own rather than waiting for it.
    fetchRecorderReport(task, controller.signal)
      .then((next) => {
        setReport(next);
        clearError("memory:tool-records-report");
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setReportFailed(true);
        reportError(
          "memory:tool-records-report",
          "Couldn't read the tool records report",
          {
            say: "The tool records report could not be loaded. Try again in a moment.",
            details: `For ${task}: ${reasonText(reason)}`,
          },
        );
      });
    // A list that fails is not an empty list: the card says it failed, and the
    // page says "Not available" rather than "nothing recorded".
    setListsFailed({ recent: false, solved: false });
    fetchRecentRuns(task, controller.signal)
      .then((runs) => {
        setRecent(runs);
        clearError("memory:tool-records-recent");
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setListsFailed((f) => ({ ...f, recent: true }));
        reportError("memory:tool-records-recent", "Couldn't read recent tool activity", {
          say: "Recent tool activity could not be loaded. Try again in a moment.",
          details: `For ${task}: ${reasonText(reason)}`,
        });
      });
    fetchSolvedCalls(task, controller.signal)
      .then((calls) => {
        setSolved(calls);
        clearError("memory:tool-records-solved");
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setListsFailed((f) => ({ ...f, solved: true }));
        reportError("memory:tool-records-solved", "Couldn't read the solved tool calls", {
          say: "The solved tool calls could not be loaded. Try again in a moment.",
          details: `For ${task}: ${reasonText(reason)}`,
        });
      });
    return () => controller.abort();
  }, [task]);

  const toolRows = useMemo(
    () => provenByTool(solved ?? []).map((row, i) => ({ ...row, color: rankColor(i) })),
    [solved],
  );
  const options = useMemo(
    () =>
      (projects ?? []).map((p) => ({
        value: p.task,
        label: displayName(p),
        hint: timeAgo(p.lastCapturedMs),
        keywords: p.folders.join(" "),
      })),
    [projects],
  );

  // The project search always sits in the menu under Tool records, loading or not.
  const menu = (
    <MenuPanel>
      <MenuSearchList
        label="Project"
        placeholder="Search projects…"
        value={task}
        options={options}
        onChange={setTask}
        status={
          failed ? "Not available" : projects ? "No recorded projects yet" : "Loading projects…"
        }
      />
    </MenuPanel>
  );

  // The page is drawn at once, as Overview is; each part fills in as its read
  // lands. The report reads every record of the project, so it arrives last.
  // A read that fails is said in an error card, not here.
  const notice = projects?.length === 0 ? (
    <p className="px-1 text-[12px] leading-relaxed text-content/50">
      The recorder has nothing yet. As agents use tools it records the calls, and learns which ones are
      repeatable enough to serve without running them again.
    </p>
  ) : null;
  const dash = report ? undefined : () => "—";
  const reading = (
    <p className="flex items-center justify-center gap-2 px-3 py-6 text-[12px] text-content/45">
      <LoaderCircle className="size-3.5 animate-spin" />
      Reading…
    </p>
  );
  const unavailable = <p className="px-3 py-6 text-center text-[12px] text-content/45">Not available</p>;
  /** A list still loading, or failed; null once it has arrived. */
  const listState = (which: "recent" | "solved") =>
    listsFailed[which] ? unavailable : (which === "recent" ? recent : solved) === null ? reading : null;

  const project = projects?.find((p) => p.task === task);
  const calls = report?.toolCalls ?? { deterministic: 0, divergent: 0, unwitnessed: 0 };
  const callTotal = calls.deterministic + calls.divergent + calls.unwitnessed || 1;
  const split = [
    { key: "Deterministic", n: calls.deterministic, color: "var(--color-emerald-500, #10b981)" },
    { key: "Divergent", n: calls.divergent, color: "var(--color-amber-500, #f59e0b)" },
    { key: "Seen once", n: calls.unwitnessed, color: "color-mix(in srgb, currentColor 14%, transparent)" },
  ];
  const w = report?.witnessed;

  return (
    <div ref={lockOverscroll} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-none">
      {menu}
      <HeaderPanel>
        <span className="min-w-0 truncate text-content/75">{project ? displayName(project) : task}</span>
        <span className="shrink-0 text-content/30">·</span>
        <span className="shrink-0">last captured {project ? timeAgo(project.lastCapturedMs) : "—"}</span>
      </HeaderPanel>

      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-6 py-5 pb-10">
        {notice}
        <div className="grid grid-cols-2 gap-3 min-[900px]:grid-cols-4">
          <Tile>
            <Gauge
              value={report?.deterministicFraction == null ? 0 : Math.round(report.deterministicFraction * 100)}
              max={100}
              label="Proven"
              sub="% repeatable"
              color={CHART_COLORS.file}
              format={(v) => (report?.deterministicFraction == null ? "—" : `${Math.round(v)}%`)}
            />
          </Tile>
          <Tile>
            <Gauge
              value={report?.records ?? 0}
              max={Math.max(500, report?.records ?? 0)}
              label="Tool calls"
              sub="recorded"
              color={CHART_COLORS.conversation}
              delay={90}
              format={dash}
            />
          </Tile>
          <Tile>
            <Gauge
              value={w?.deterministic ?? 0}
              max={Math.max(50, w?.total ?? 0)}
              label="Deterministic"
              sub="serve, don't run"
              color={CHART_COLORS.company}
              delay={180}
              format={dash}
            />
          </Tile>
          <Tile>
            <Gauge
              value={w?.divergent ?? 0}
              max={Math.max(50, w?.total ?? 0)}
              label="Divergent"
              sub="never cached"
              color={CHART_COLORS.topic}
              delay={270}
              format={dash}
            />
          </Tile>
        </div>

        <div className="grid gap-3 min-[900px]:grid-cols-2">
          <Tile title="What the recorder knows" aside="proven calls per tool">
            {listState("solved") ?? (toolRows.length ? (
              <RankBars rows={toolRows} />
            ) : (
              <p className="py-2 text-[12px] leading-relaxed text-content/45">
                Nothing proven yet for this project. A call has to repeat with the same answer
                before the recorder vouches for it.
              </p>
            ))}
          </Tile>

          <Tile title="Confidence split" aside={report ? `${fmt(callTotal)} calls` : reportFailed ? "—" : "reading…"}>
            <div className="mt-1 flex h-3 gap-0.5">
              {split.map((s) => (
                <span
                  key={s.key}
                  title={`${s.key}: ${fmt(s.n)}`}
                  className="rounded transition-[width] duration-700 ease-out"
                  style={{
                    width: `${(s.n / callTotal) * 100}%`,
                    minWidth: s.n > 0 ? 3 : 0,
                    background: s.color,
                  }}
                />
              ))}
            </div>
            <div className="mt-4 grid gap-2">
              {split.map((s) => (
                <div key={s.key} className="flex items-center gap-2 text-[12px]">
                  <span className="size-2.5 shrink-0 rounded-sm" style={{ background: s.color }} />
                  <span className="min-w-0 flex-1 text-content/70">{s.key}</span>
                  <span className="font-semibold tabular-nums text-content">{fmt(s.n)}</span>
                  <span className="w-10 text-right text-[11px] tabular-nums text-content/40">
                    {Math.round((s.n / callTotal) * 100)}%
                  </span>
                </div>
              ))}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-stroke pt-3">
              <Stat label="Seen once" value={w ? fmt(w.unwitnessed) : "—"} />
              <Stat label="Witnessed" value={w ? fmt(w.total) : "—"} />
            </div>
            {report?.producerModels.length ? (
              <div className="mt-4 border-t border-stroke pt-3">
                <div className="mb-2 text-[10.5px] uppercase tracking-[0.06em] text-content/45">
                  Produced by
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {report.producerModels.map((m) => (
                    <span key={m} className="rounded-md bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent">
                      {m}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </Tile>
        </div>

        <section className="mt-1">
          <div className="flex items-center gap-1 px-1 pb-2">
            <h2 className="mr-auto text-[13px] font-medium text-content">
              {tab === "recent" ? "Recent activity" : "Already solved"}
            </h2>
            {(["recent", "solved"] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setTab(option)}
                className={`h-6 rounded-md px-2 text-[11.5px] ${
                  tab === option
                    ? "bg-selection text-content"
                    : "text-content/50 hover:bg-content/5 hover:text-content"
                }`}
              >
                {option === "recent"
                  ? `Recent ${recent ? recent.length : "…"}`
                  : `Solved ${solved ? solved.length : "…"}`}
              </button>
            ))}
          </div>
          <div className="divide-y divide-content/8 rounded-md border border-content/10">
            {listState(tab) ? (
              listState(tab)
            ) : tab === "recent" ? (
              recent?.length ? (
                recent.map((run) => (
                  <div key={run.id} className="flex items-center gap-3 px-3 py-2 text-[12px]">
                    <span className="w-40 shrink-0 tabular-nums text-content/40">{stamp(run.startedAtMs)}</span>
                    <span className="shrink-0 font-medium text-accent">{run.model || "—"}</span>
                    <span className="min-w-0 flex-1 truncate text-content/70" title={run.tools.join(", ")}>
                      {run.tools.join(", ") || "—"}
                    </span>
                    <span className="shrink-0 rounded-md bg-content/8 px-1.5 py-0.5 text-[11px] tabular-nums text-content/60">
                      {run.tools.length} tool{run.tools.length === 1 ? "" : "s"}
                    </span>
                  </div>
                ))
              ) : (
                <p className="px-3 py-6 text-center text-[12px] text-content/45">
                  No records captured for this project yet.
                </p>
              )
            ) : solved?.length ? (
              solved.map((call, i) => (
                <div key={`${call.name}:${i}`} className="flex items-start gap-3 px-3 py-2 text-[12px]">
                  <span className="w-24 shrink-0 font-semibold text-accent">{call.name}</span>
                  <span className="min-w-0 flex-1 break-words leading-relaxed">
                    <span className="block font-mono text-[11.5px] text-content/75 select-text">
                      {clip(call.input, 140)}
                    </span>
                    <span className="mt-0.5 block text-content/45 select-text">→ {clip(call.output, 180)}</span>
                  </span>
                  <span
                    className="shrink-0 rounded-md bg-content/8 px-1.5 py-0.5 text-[11px] tabular-nums text-content/60"
                    title="Times seen with an identical answer"
                  >
                    {call.observations}×
                  </span>
                </div>
              ))
            ) : (
              <p className="px-3 py-6 text-center text-[12px] text-content/45">
                Nothing proven deterministic yet for this project.
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
