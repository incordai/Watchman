// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

import { useCallback, useEffect, useMemo, useState } from "react";
import type { EngineModelRow } from "../../orchestration/engine/orchEngine";
import { fetchInsightsSnapshot, formatLatencyUs, type InsightsSnapshot } from "../../insights/model/inmetricClient";
import { SECONDARY_BUTTON } from "../../team/ui/parts";
import {
  AUTO_BENCHMARK_UPDATE_EVENT,
  buildAutoModelLeaderboard,
  buildBenchmarkSuiteMatrix,
  loadAutoTaskBenchmarks,
  runEngineSelfBenchmark,
  saveAutoTaskBenchmarks,
  summarizeAutoBenchmarks,
  TASK_BENCHMARK_CATEGORIES,
  type AutoBenchmarkOutcome,
  type AutoTaskBenchmarkRecord,
  type EngineSelfProbe,
  type TaskBenchmarkCategory,
} from "../model/modelUserBenchmark";
import { ChartHeader } from "./ModelCharts";
import { Group, Row } from "./settingsControls";

function statusTone(status: "pass" | "warn" | "fail") {
  if (status === "pass") return "border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400";
  if (status === "warn") return "border-amber-500/35 bg-amber-500/10 text-amber-600 dark:text-amber-400";
  return "border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-400";
}

function outcomeBadge(outcome: AutoBenchmarkOutcome): { label: string; cls: string } {
  if (outcome === "pass") {
    return { label: "PASS", cls: "border-emerald-500/35 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" };
  }
  if (outcome === "corrected") {
    return { label: "SELF-CORRECTED", cls: "border-amber-500/35 bg-amber-500/10 text-amber-600 dark:text-amber-400" };
  }
  if (outcome === "rolled_back") {
    return { label: "ROLLED BACK", cls: "border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-400" };
  }
  return { label: "FAIL", cls: "border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-400" };
}

function categoryLabel(id: TaskBenchmarkCategory): string {
  return TASK_BENCHMARK_CATEGORIES.find((c) => c.id === id)?.label ?? id;
}

function fmtUsd(v: number): string {
  if (v === 0) return "$0.00";
  if (v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(3)}`;
}

function fmtPct(v: number | null): string {
  if (v === null) return "—";
  return `${Math.round(v * 100)}%`;
}

function fmtLatency(ms: number): string {
  if (ms <= 0) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * Passive, always-on Real-Work Model Benchmark inside Settings › Agents › Models.
 *
 * The user never has to run manual tests: Watchman automatically observes and
 * scores every real task run by the user or the Orchestrator across models on
 * this device — measuring Terminal-Bench–style first-pass success rate, failure
 * rate, self-correction / remediation rate, latency, cache hit %, and Tasks/$.
 */
export function ModelUserBenchmark({ rows }: { rows: readonly EngineModelRow[] }) {
  const [records, setRecords] = useState<AutoTaskBenchmarkRecord[]>(() => loadAutoTaskBenchmarks());
  const [category, setCategory] = useState<TaskBenchmarkCategory | "all">("all");
  const [inmetric, setInmetric] = useState<InsightsSnapshot | null>(null);
  const [probes, setProbes] = useState<EngineSelfProbe[]>([]);
  const [probing, setProbing] = useState(false);

  const refreshLive = useCallback(() => {
    setRecords(loadAutoTaskBenchmarks());
    void fetchInsightsSnapshot()
      .then(setInmetric)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshLive();
    const onUpdated = () => setRecords(loadAutoTaskBenchmarks());
    window.addEventListener(AUTO_BENCHMARK_UPDATE_EVENT, onUpdated);
    const timer = window.setInterval(refreshLive, 15_000);
    return () => {
      window.removeEventListener(AUTO_BENCHMARK_UPDATE_EVENT, onUpdated);
      window.clearInterval(timer);
    };
  }, [refreshLive]);

  const summary = useMemo(() => summarizeAutoBenchmarks(records, inmetric), [records, inmetric]);
  const suiteMatrix = useMemo(() => buildBenchmarkSuiteMatrix(records), [records]);
  const leaderboard = useMemo(
    () => buildAutoModelLeaderboard(records, inmetric, category),
    [records, inmetric, category],
  );
  const filteredRecent = useMemo(
    () => (category === "all" ? records : records.filter((r) => r.category === category)).slice(0, 18),
    [records, category],
  );
  const configuredModelsCount = useMemo(
    () => rows.filter((r) => !r.deprecated).length,
    [rows],
  );

  const handleRunProbes = async () => {
    setProbing(true);
    try {
      const out = await runEngineSelfBenchmark();
      setProbes(out.probes);
      if (out.inmetric) setInmetric(out.inmetric);
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="space-y-6 pt-4">
      {/* 1. Always-On Passive Real-Work Benchmark Summary */}
      <Group
        title="Auto-captured benchmark on your device"
        description={`Always-on background scoring across your real Orchestrator, coding, terminal, research, and chat tasks (${configuredModelsCount} catalog models tracked — zero manual test runs needed).`}
      >
        <div className="space-y-3 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2 rounded-sm border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
              <span className="inline-block size-1.5 rounded-full bg-emerald-500" />
              Auto-capturing in background · updates live as models complete tasks
            </div>
            <div className="flex items-center gap-2">
              <button type="button" className={SECONDARY_BUTTON} onClick={refreshLive}>
                Refresh now
              </button>
              {records.length > 0 ? (
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  onClick={() => {
                    saveAutoTaskBenchmarks([]);
                    setRecords([]);
                  }}
                >
                  Reset local log
                </button>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-sm border border-stroke/70 bg-bg/40 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-content/45">Observed tasks</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-content">
                {summary.observedTasks}
              </div>
              <div className="text-[10px] text-content/45">
                {summary.modelsObserved} model{summary.modelsObserved === 1 ? "" : "s"} seen
              </div>
            </div>
            <div className="rounded-sm border border-stroke/70 bg-bg/40 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-content/45">Agent success</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                {fmtPct(summary.successRate)}
              </div>
              <div className="text-[10px] text-content/45">verified + corrected</div>
            </div>
            <div className="rounded-sm border border-stroke/70 bg-bg/40 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-content/45">Task failure</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-rose-600 dark:text-rose-400">
                {fmtPct(summary.failureRate)}
              </div>
              <div className="text-[10px] text-content/45">fail + rollback</div>
            </div>
            <div className="rounded-sm border border-stroke/70 bg-bg/40 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-content/45">Self-corrected</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                {fmtPct(summary.correctionRate)}
              </div>
              <div className="text-[10px] text-content/45">remediated / retried</div>
            </div>
            <div className="rounded-sm border border-stroke/70 bg-bg/40 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-content/45">Real Tasks / $</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-content">
                {summary.tasksPerUsd !== null ? summary.tasksPerUsd.toFixed(1) : "—"}
              </div>
              <div className="text-[10px] text-content/45">spend {fmtUsd(summary.totalCostUsd)}</div>
            </div>
            <div className="rounded-sm border border-stroke/70 bg-bg/40 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-content/45">Cache hit</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-content">
                {Math.round(summary.cacheHitRatio * 100)}%
              </div>
              <div className="text-[10px] text-content/45">prompt prefix reuse</div>
            </div>
          </div>
        </div>
      </Group>

      {/* 2. Auto-Matched Standard Benchmark Suites Matrix */}
      <Group
        title="Auto-matched benchmark suites on your machine"
        description="Every real user & Orchestrator task is automatically mapped to matching industry benchmark suites (Terminal-Bench, SWE-bench, LiveCodeBench, BrowseComp, LongMemEval, OSWorld, Security & Audit)."
      >
        <div className="grid grid-cols-1 gap-2 px-4 py-3 sm:grid-cols-2 lg:grid-cols-3">
          {suiteMatrix.map((s) => (
            <div
              key={s.id}
              className="flex flex-col justify-between gap-1.5 rounded-sm border border-stroke/70 bg-bg/40 p-2.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-content">{s.label}</span>
                <span
                  className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                    s.successRate === null
                      ? "border-stroke/70 bg-bg/50 text-content/50"
                      : s.successRate >= 0.85
                        ? statusTone("pass")
                        : s.successRate >= 0.6
                          ? statusTone("warn")
                          : statusTone("fail")
                  }`}
                >
                  {s.tasks > 0 ? `${fmtPct(s.successRate)} (${s.tasks})` : "Listening…"}
                </span>
              </div>
              <div className="text-[10px] text-content/55">{s.scope}</div>
              <div className="flex items-center justify-between text-[10px] tabular-nums text-content/60">
                <span>
                  {s.tasks > 0
                    ? `${s.passed} pass · ${s.corrected} fix · ${s.failed} fail`
                    : "Auto-captures matching tasks"}
                </span>
                {s.topModel ? (
                  <span className="truncate pl-2 font-medium text-content/80" title={s.topModel}>
                    Top: {s.topModel}
                  </span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </Group>

      {/* 3. Per-Model Leaderboard Across Task Categories */}
      <Group
        title="Model leaderboard by real task performance"
        description="Automatically ranked from Terminal-Bench–style verification on your own machine: agent success rate, failure rate, self-correction rate, latency, and cost."
      >
        <div className="space-y-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCategory("all")}
              className={`rounded-sm border px-2.5 py-1 text-[11px] font-medium transition ${
                category === "all"
                  ? "border-accent/60 bg-accent/15 text-content"
                  : "border-stroke/70 bg-bg/40 text-content/60 hover:text-content"
              }`}
            >
              All tasks ({records.length})
            </button>
            {TASK_BENCHMARK_CATEGORIES.map((cat) => {
              const count = records.filter((r) => r.category === cat.id).length;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategory(cat.id)}
                  className={`rounded-sm border px-2.5 py-1 text-[11px] font-medium transition ${
                    category === cat.id
                      ? "border-accent/60 bg-accent/15 text-content"
                      : "border-stroke/70 bg-bg/40 text-content/60 hover:text-content"
                  }`}
                >
                  {cat.label} ({count})
                </button>
              );
            })}
          </div>

          {leaderboard.length > 0 ? (
            <div className="space-y-3">
              <ChartHeader
                title={
                  category === "all"
                    ? "Observed models across all tasks"
                    : `Observed models on ${categoryLabel(category)} tasks`
                }
                about="Success bar: green = first-pass pass · amber = self-corrected / remediated · red = fail / rollback"
              />
              <div className="space-y-2.5">
                {leaderboard.map((entry) => {
                  const firstPct = entry.firstPassRate !== null ? Math.round(entry.firstPassRate * 100) : 0;
                  const corrPct = entry.correctionRate !== null ? Math.round(entry.correctionRate * 100) : 0;
                  const failPct = entry.failureRate !== null ? Math.round(entry.failureRate * 100) : 0;
                  return (
                    <div
                      key={entry.key}
                      className="space-y-1.5 rounded-sm border border-stroke/70 bg-bg/40 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-content">{entry.key}</span>
                          {entry.topCategories.map((c) => (
                            <span
                              key={c}
                              className="rounded-sm border border-stroke/70 bg-bg/60 px-1.5 py-0.5 text-[10px] text-content/70"
                            >
                              Best at {categoryLabel(c)}
                            </span>
                          ))}
                        </div>
                        <span className="tabular-nums text-[11px] text-content/65">
                          {entry.tasks > 0
                            ? `${entry.tasks} task${entry.tasks === 1 ? "" : "s"}`
                            : `${entry.inmetricCalls} engine call${entry.inmetricCalls === 1 ? "" : "s"}`}{" "}
                          · success {fmtPct(entry.successRate)} · fail {fmtPct(entry.failureRate)} · corrected{" "}
                          {fmtPct(entry.correctionRate)} · {fmtLatency(entry.avgLatencyMs)} ·{" "}
                          {Math.round(entry.cacheHitRatio * 100)}% cache · {fmtUsd(entry.totalCostUsd)}
                          {entry.tasksPerUsd !== null ? ` (${entry.tasksPerUsd} tasks/$)` : ""}
                        </span>
                      </div>

                      {entry.tasks > 0 ? (
                        <div className="flex h-2 w-full overflow-hidden rounded-full bg-stroke/40">
                          {firstPct > 0 ? (
                            <div
                              className="h-full bg-emerald-500/80 transition-all"
                              style={{ width: `${firstPct}%` }}
                              title={`First-pass pass: ${firstPct}%`}
                            />
                          ) : null}
                          {corrPct > 0 ? (
                            <div
                              className="h-full bg-amber-500/80 transition-all"
                              style={{ width: `${corrPct}%` }}
                              title={`Self-corrected / remediated: ${corrPct}%`}
                            />
                          ) : null}
                          {failPct > 0 ? (
                            <div
                              className="h-full bg-rose-500/80 transition-all"
                              style={{ width: `${failPct}%` }}
                              title={`Failed / rolled back: ${failPct}%`}
                            />
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="rounded-sm border border-dashed border-stroke/70 bg-bg/30 px-4 py-6 text-center text-xs text-content/60">
              No background tasks captured yet for this filter. Just use Watchman normally (Chat, Research, Coding Sessions, or Orchestrator) — every model&apos;s success rate, failures, self-corrections, latency, and cost are recorded here automatically.
            </div>
          )}
        </div>
      </Group>

      {/* 3. Recent Auto-Captured Task Verdicts */}
      {filteredRecent.length > 0 ? (
        <Group
          title="Recent auto-captured task verdicts"
          description="Live stream of real background tasks verified on your device across Orchestrator workers, Research, and Chat."
        >
          <div className="divide-y divide-stroke/50">
            {filteredRecent.map((rec) => {
              const badge = outcomeBadge(rec.outcome);
              return (
                <div key={rec.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="rounded-sm border border-stroke/70 bg-bg/50 px-1.5 py-0.5 text-[10px] text-content/65">
                        {rec.source} · {categoryLabel(rec.category)}
                      </span>
                      <span className="font-medium text-content">
                        {rec.agent}/{rec.model}
                      </span>
                    </div>
                    <div className="truncate text-[11px] text-content/75">{rec.taskLabel}</div>
                    {rec.evidence ? (
                      <div className="truncate text-[10px] text-content/50">{rec.evidence}</div>
                    ) : null}
                  </div>
                  <div className="shrink-0 text-right text-[11px] tabular-nums text-content/60">
                    <div>
                      {fmtLatency(rec.latencyMs)} · {fmtUsd(rec.costUsd)}
                    </div>
                    <div className="text-[10px] text-content/45">
                      {(rec.inputTokens + rec.cachedInputTokens + rec.outputTokens).toLocaleString()} tok
                      {rec.remediations > 0 ? ` · ${rec.remediations} fix` : ""}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </Group>
      ) : null}

      {/* 4. Live Inmetric Orchestrator, Auditor & Engine Telemetry */}
      <Group
        title="Live Inmetric engine & auditor telemetry"
        description="Native Rust local instrumentation tracking real verified outcomes, rollbacks, auditor pairing, and sub-millisecond memory latency."
      >
        {inmetric ? (
          <div className="grid grid-cols-2 gap-2 px-4 py-3 sm:grid-cols-4">
            <div className="rounded-sm border border-stroke/70 bg-bg/40 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-content/45">Verified Pass Rate</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-content">
                {inmetric.actual_outcomes.total_tasks > 0
                  ? `${Math.round(inmetric.actual_outcomes.verified_pass_rate * 100)}%`
                  : "—"}
              </div>
              <div className="text-[10px] text-content/45">
                {inmetric.actual_outcomes.verified_pass}/{inmetric.actual_outcomes.total_tasks} tasks ·{" "}
                {inmetric.actual_outcomes.rolled_back} rollbacks
              </div>
            </div>
            <div className="rounded-sm border border-stroke/70 bg-bg/40 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-content/45">Auditor &amp; Insi</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-content">
                {inmetric.auditor.audits_pass}/{inmetric.auditor.audits_total}
              </div>
              <div className="text-[10px] text-content/45">
                {inmetric.auditor.insi_fail_before_pass_after} Insi fail→pass ·{" "}
                {inmetric.orchestration.tier_escalations_evidenced} evidenced esc.
              </div>
            </div>
            <div className="rounded-sm border border-stroke/70 bg-bg/40 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-content/45">Memory Recall p50</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-content">
                {formatLatencyUs(inmetric.memory.recall_latency.p50_us)}
              </div>
              <div className="text-[10px] text-content/45">
                {Math.round(inmetric.memory.recall_hit_rate * 100)}% hit ·{" "}
                {inmetric.memory.inmem_rss_mb.toFixed(0)} MB RSS
              </div>
            </div>
            <div className="rounded-sm border border-stroke/70 bg-bg/40 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-content/45">Inmetric Overhead</div>
              <div className="mt-0.5 text-sm font-semibold tabular-nums text-content">
                {inmetric.self_overhead.process_cpu_percent.toFixed(2)}% CPU
              </div>
              <div className="text-[10px] text-content/45">
                {inmetric.self_overhead.process_rss_mb.toFixed(1)} MB ·{" "}
                {inmetric.actual_tokens.total_calls} calls
              </div>
            </div>
          </div>
        ) : (
          <Row label="Inmetric telemetry" description="Native Rust background telemetry active inside desktop Watchman">
            <span className="text-xs text-content/50">Connecting…</span>
          </Row>
        )}

        <Row
          label="Local engine health verification"
          description="Optional zero-token check of Inmem health, W10 rules budget, W13 compact tools, Inveda, and Inmetric"
        >
          <button
            type="button"
            className={SECONDARY_BUTTON}
            disabled={probing}
            onClick={() => void handleRunProbes()}
          >
            {probing ? "Checking…" : "Check engine health"}
          </button>
        </Row>

        {probes.length > 0 ? (
          <div className="divide-y divide-stroke/50 border-t border-stroke/60">
            {probes.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-3 px-4 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${statusTone(p.status)}`}>
                    {p.status}
                  </span>
                  <span className="font-medium text-content">{p.label}</span>
                </div>
                <span className="tabular-nums text-content/65">{p.detail}</span>
              </div>
            ))}
          </div>
        ) : null}
      </Group>
    </div>
  );
}
