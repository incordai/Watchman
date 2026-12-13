// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * **Watchman Insights** — private local continuous benchmarking & diagnostics
 * dashboard powered by Watchman's embedded Rust **Inmetric** engine.
 *
 * Uses the same animated 270° instrument dials (`Gauge`) and smooth meter-sweep
 * level bars as the Memory pages, with per-item icons and traffic-light
 * green / yellow / red health levels across every engine and overhead metric.
 */

import { useCallback, useEffect, useState } from "react";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import {
  Bot,
  Brain,
  CheckCircle,
  CircleAlert,
  Clock,
  CloudUpload,
  Database,
  Gauge as GaugeIcon,
  Globe,
  Lock,
  RefreshCw,
  Share,
  Shield,
  Sparkles,
  Terminal,
  Zap,
  type IconComponent,
} from "../../../shared/ui/icons";
import { CHART_COLORS, Gauge } from "../../memory/ui/charts";
import { HeaderPanel } from "../../memory/ui/menuSlot";
import { Tile } from "../../memory/ui/OverviewPage";
import { InfoTooltip } from "../../settings/ui/settingsControls";
import {
  exportInmetricManifest,
  fetchInsightsSnapshot,
  formatBytes,
  formatLatencyUs,
  pruneInmetricEvents,
  setInmetricPrivacy,
  type InsightsSnapshot,
  type SignedBenchmarkManifest,
} from "../model/inmetricClient";

type HealthTone = "green" | "yellow" | "red";

const TONE_STYLE: Record<
  HealthTone,
  { hex: string; bar: string; text: string; badge: string; dot: string }
> = {
  green: {
    hex: "#10b981",
    bar: "bg-emerald-500",
    text: "text-emerald-400",
    badge: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    dot: "bg-emerald-400",
  },
  yellow: {
    hex: "#f59e0b",
    bar: "bg-amber-400",
    text: "text-amber-400",
    badge: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    dot: "bg-amber-400",
  },
  red: {
    hex: "#ef4444",
    bar: "bg-red-500",
    text: "text-red-400",
    badge: "bg-red-500/15 text-red-400 border-red-500/30",
    dot: "bg-red-500",
  },
};

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** False on first paint, true on next frame so meter bars sweep smoothly from 0% like Memory dials. */
function useMeterEntered(): boolean {
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    if (prefersReducedMotion()) {
      setEntered(true);
      return;
    }
    const id = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return entered;
}

function componentIcon(name: string): IconComponent {
  const low = name.toLowerCase();
  if (low.includes("inmem") || low.includes("memory") || low.includes("rag")) return Brain;
  if (low.includes("inagent") || low.includes("agent") || low.includes("orchestr")) return Bot;
  if (low.includes("inveda") || low.includes("inbrowse") || low.includes("web") || low.includes("research")) return Globe;
  if (low.includes("audit") || low.includes("guard") || low.includes("insi") || low.includes("security")) return Shield;
  if (low.includes("metric") || low.includes("telemetry") || low.includes("perf")) return GaugeIcon;
  if (low.includes("db") || low.includes("store") || low.includes("index")) return Database;
  return Terminal;
}

function componentTone(status: string): { tone: HealthTone; segments: number; label: string } {
  const low = status.trim().toLowerCase();
  if (low === "healthy" || low === "ok" || low === "active" || low === "ready") {
    return { tone: "green", segments: 10, label: status };
  }
  if (
    low.includes("warn") ||
    low.includes("degrad") ||
    low.includes("slow") ||
    low.includes("idle") ||
    low.includes("backpressure")
  ) {
    return { tone: "yellow", segments: 6, label: status };
  }
  return { tone: "red", segments: 3, label: status };
}

function toneForLowerBetter(value: number, warnAt: number, critAt: number): HealthTone {
  if (value >= critAt) return "red";
  if (value >= warnAt) return "yellow";
  return "green";
}

function toneForHigherBetter(pct: number, goodAt: number, warnAt: number): HealthTone {
  if (pct >= goodAt) return "green";
  if (pct >= warnAt) return "yellow";
  return "red";
}

/** 10-segment animated traffic-light health bar (green / yellow / red) that lights sequentially on mount. */
function SegmentedHealthBar({
  segments,
  tone,
  entered,
  baseDelay = 0,
}: {
  segments: number;
  tone: HealthTone;
  entered: boolean;
  baseDelay?: number;
}) {
  const style = TONE_STYLE[tone];
  return (
    <div className="flex items-center gap-1" aria-hidden>
      {Array.from({ length: 10 }, (_, idx) => {
        const lit = entered && idx < segments;
        return (
          <span
            key={idx}
            className={`h-2 flex-1 rounded-[2px] transition-all duration-700 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none ${
              lit ? style.bar : "bg-content/10"
            }`}
            style={{
              transitionDelay: `${baseDelay + idx * 55}ms`,
              opacity: lit ? 0.45 + (idx / 10) * 0.55 : 0.35,
            }}
          />
        );
      })}
    </div>
  );
}

/** Smoothly animated single-metric meter card with icon, tabular value, and green/yellow/red bar. */
function MeterMetricCard({
  icon: Icon,
  label,
  value,
  sub,
  pct,
  tone,
  entered,
  delay = 0,
}: {
  icon: IconComponent;
  label: string;
  value: string;
  sub?: string;
  pct: number;
  tone: HealthTone;
  entered: boolean;
  delay?: number;
}) {
  const clamped = Math.max(4, Math.min(100, pct));
  const style = TONE_STYLE[tone];
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-stroke bg-content/[0.02] px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.04em] text-content/55">
          <Icon className={`size-3.5 shrink-0 ${style.text}`} strokeWidth={1.75} />
          <span className="truncate">{label}</span>
        </div>
        <span className={`size-2 shrink-0 rounded-full ${style.dot}`} />
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[16px] font-semibold leading-none tabular-nums text-content">
          {value}
        </span>
        {sub ? (
          <span className="truncate text-[10.5px] tabular-nums text-content/45">{sub}</span>
        ) : null}
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-content/10">
        <div
          className={`h-full rounded-full ${style.bar} transition-[width] duration-[1100ms] ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none`}
          style={{
            width: entered ? `${clamped}%` : "0%",
            transitionDelay: `${delay}ms`,
          }}
        />
      </div>
    </div>
  );
}

export function WatchmanInsightsPage() {
  const [snapshot, setSnapshot] = useState<InsightsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [manifest, setManifest] = useState<SignedBenchmarkManifest | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const entered = useMeterEntered();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchInsightsSnapshot();
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      void load();
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const toggleLocalMonitoring = async () => {
    if (!snapshot) return;
    const next = {
      ...snapshot.privacy,
      local_monitoring_enabled: !snapshot.privacy.local_monitoring_enabled,
    };
    const updated = await setInmetricPrivacy(next);
    setSnapshot({ ...snapshot, privacy: updated });
    setStatusMessage(
      updated.local_monitoring_enabled
        ? "Local Inmetric monitoring enabled."
        : "Local Inmetric monitoring paused.",
    );
  };

  const toggleExternalConsent = async () => {
    if (!snapshot) return;
    const granting = !snapshot.privacy.external_sharing_enabled;
    const next = {
      ...snapshot.privacy,
      external_sharing_enabled: granting,
      consent: {
        ...snapshot.privacy.consent,
        granted: granting,
        granted_at: granting ? new Date().toISOString() : snapshot.privacy.consent.granted_at,
      },
    };
    const updated = await setInmetricPrivacy(next);
    setSnapshot({ ...snapshot, privacy: updated });
    setStatusMessage(
      granting
        ? "Explicit consent recorded for anonymous aggregate manifests (zero code/prompts/paths)."
        : "External telemetry sharing disabled.",
    );
  };

  const handleExportManifest = async (previewOnly: boolean) => {
    setStatusMessage(null);
    try {
      const signed = await exportInmetricManifest(previewOnly);
      setManifest(signed);
      setStatusMessage(
        previewOnly
          ? "Generated local preview manifest (not shared externally)."
          : `Signed Ed25519 manifest ${signed.manifest_id.slice(0, 8)} ready for incord.ai/benchmarks/.`,
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePrune = async () => {
    try {
      const pruned = await pruneInmetricEvents();
      setStatusMessage(`Pruned ${pruned} expired metric events.`);
      await load();
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const lockOverscroll = useLockOverscroll<HTMLDivElement>();

  if (loading && !snapshot) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-[13px] text-content/55">
        Loading Insights…
      </div>
    );
  }

  if (error && !snapshot) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-[13px] text-content/75">
          Insights requires the native runtime ({error}).
        </p>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded-md border border-stroke px-3 py-1.5 text-[12px] text-content hover:bg-content/5"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!snapshot) return null;

  const totalActualInput =
    snapshot.actual_tokens.total_uncached_input_tokens +
    snapshot.actual_tokens.total_cached_input_tokens;
  const totalControlled =
    snapshot.controlled_outcomes.verified_pass +
    snapshot.controlled_outcomes.verified_fail;
  const cachePct = Math.round(snapshot.actual_tokens.cache_hit_ratio * 100);
  const benchPct =
    totalControlled > 0
      ? Math.round((snapshot.controlled_outcomes.verified_pass / totalControlled) * 100)
      : 100;
  const recallPct = Math.round((snapshot.memory?.recall_hit_rate ?? 0) * 100);
  const savedTokens = snapshot.sessions.estimated_tokens_saved_by_compaction;
  const beforeCompaction = Math.max(1, snapshot.sessions.actual_tokens_before_compaction);
  const savedPct =
    savedTokens > 0 ? Math.min(100, Math.round((savedTokens / beforeCompaction) * 100)) : 0;

  const cpuPct = snapshot.self_overhead.process_cpu_percent;
  const rssMb = snapshot.self_overhead.process_rss_mb;
  const emitP95 = snapshot.self_overhead.emit_latency.p95_us;
  const flushP95 = snapshot.self_overhead.flush_latency.p95_us;
  const drops = snapshot.self_overhead.events_dropped;
  const enqueued = snapshot.self_overhead.events_enqueued;
  const dropRate = enqueued > 0 ? (drops / enqueued) * 100 : 0;
  const inmemRssMb = snapshot.memory?.inmem_rss_mb ?? 0;
  const recallP95 = snapshot.memory?.recall_latency?.p95_us ?? 0;
  const auditsTotal = snapshot.auditor?.audits_total ?? 0;
  const auditPassPct =
    auditsTotal > 0 ? Math.round(((snapshot.auditor?.audits_pass ?? 0) / auditsTotal) * 100) : 100;
  const guardChecks = snapshot.auditor?.guard_checks_total ?? 0;
  const guardBlocks = snapshot.auditor?.guard_blocks_total ?? 0;

  const liveUsageTooltip =
    `Actual Measured (Live Usage): ${snapshot.actual_tokens.total_calls} calls · ` +
    `${totalActualInput.toLocaleString()} input tokens · ` +
    `${(snapshot.actual_tokens.cache_hit_ratio * 100).toFixed(1)}% cache hit · ` +
    `Verified ${snapshot.actual_outcomes.verified_pass} pass / ${snapshot.actual_outcomes.verified_fail} fail · ` +
    `${snapshot.actual_costs.tasks_per_usd.toFixed(2)} tasks/$`;

  const savingsTooltip =
    `Estimated Savings (Counterfactual): ${snapshot.sessions.compactions_completed} compactions · ` +
    `${snapshot.sessions.handouts_generated} handouts · ` +
    `Avg handout ${snapshot.sessions.avg_handout_tokens.toFixed(0)} tok · ` +
    `${snapshot.sessions.redundant_file_rereads} redundant re-reads`;

  const benchmarksTooltip =
    `Controlled Benchmarks (Isolated A/B): Spend $${snapshot.controlled_costs.total_cost_usd.toFixed(4)} · ` +
    `${snapshot.controlled_costs.tasks_per_usd.toFixed(2)} tasks/$ · ` +
    `Strictly isolated from everyday user metrics`;

  const overheadTooltip =
    `Inmetric Self-Overhead & OpenTelemetry Foundation · ` +
    `OTel series: ${snapshot.otel_exported_batches} · ` +
    `DB: ${formatBytes(snapshot.self_overhead.storage_bytes)}`;

  const healthyCount = snapshot.components.filter(
    (c) => componentTone(c.status).tone === "green",
  ).length;
  const overallHealthTone: HealthTone =
    snapshot.diagnostics.length === 0 && healthyCount === snapshot.components.length
      ? "green"
      : snapshot.components.some((c) => componentTone(c.status).tone === "red")
        ? "red"
        : "yellow";

  return (
    <div
      ref={lockOverscroll}
      className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none text-content"
    >
      <HeaderPanel>
        <span className="hidden shrink-0 rounded border border-stroke px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-content/60 sm:inline-block">
          Inmetric
        </span>
        {snapshot.diagnostics.length === 0 ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-emerald-400"
            title="All monitored engines are operating within target thresholds (0 active bottleneck alerts)."
          >
            <CheckCircle className="size-3.5" />
            <span className="hidden sm:inline">Healthy</span>
          </span>
        ) : (
          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-amber-400"
            title={`${snapshot.diagnostics.length} detected engine bottleneck alert(s)`}
          >
            <CircleAlert className="size-3.5" />
            <span>
              {snapshot.diagnostics.length} alert{snapshot.diagnostics.length === 1 ? "" : "s"}
            </span>
          </span>
        )}
      </HeaderPanel>

      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-3.5 pt-5 pb-10 sm:px-6">
        {/* Compact Privacy & Export Actions */}
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={() => void toggleLocalMonitoring()}
            title="Toggle continuous local telemetry collection on this machine"
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11.5px] font-medium ${
              snapshot.privacy.local_monitoring_enabled
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-stroke text-content/60"
            }`}
          >
            <span
              className={`size-1.5 rounded-full ${
                snapshot.privacy.local_monitoring_enabled ? "bg-emerald-400" : "bg-content/35"
              }`}
            />
            Monitoring: {snapshot.privacy.local_monitoring_enabled ? "ON" : "OFF"}
          </button>

          <button
            type="button"
            onClick={() => void toggleExternalConsent()}
            title="Explicit consent gate for signing & sharing anonymous benchmark manifests"
            className="flex shrink-0 items-center gap-1.5 rounded-md border border-stroke px-2.5 py-1 text-[11.5px] text-content/80 hover:bg-content/5"
          >
            <Lock className="size-3 opacity-70" />
            Share: {snapshot.privacy.external_sharing_enabled ? "On" : "Off"}
          </button>

          <button
            type="button"
            onClick={() => void handleExportManifest(!snapshot.privacy.external_sharing_enabled)}
            title="Preview or sign an anonymous benchmark manifest"
            className="flex shrink-0 items-center gap-1.5 rounded-md border border-stroke px-2.5 py-1 text-[11.5px] text-content/80 hover:bg-content/5"
          >
            <CloudUpload className="size-3 opacity-70" />
            {snapshot.privacy.external_sharing_enabled ? "Sign Manifest" : "Manifest"}
          </button>

          <button
            type="button"
            onClick={() => void handlePrune()}
            title={`Prune metric events older than ${snapshot.privacy.retention_days} days`}
            className="shrink-0 rounded-md border border-stroke px-2.5 py-1 text-[11.5px] text-content/70 hover:bg-content/5"
          >
            Prune ({snapshot.privacy.retention_days}d)
          </button>

          <button
            type="button"
            onClick={() => void load()}
            title="Refresh metrics snapshot"
            className="flex shrink-0 items-center gap-1.5 rounded-md border border-stroke px-2.5 py-1 text-[11.5px] text-content hover:bg-content/5"
          >
            <RefreshCw className="size-3 opacity-75" />
            Refresh
          </button>
        </div>

        {statusMessage ? (
          <div className="rounded-lg border border-stroke bg-content/[0.03] px-3 py-2 text-[12px] text-content/80">
            {statusMessage}
          </div>
        ) : null}

        {/* Automated Engine Bottleneck Alerts (only shown when active) */}
        {snapshot.diagnostics.length > 0 ? (
          <Tile title={`Engine bottlenecks (${snapshot.diagnostics.length})`}>
            <div className="grid gap-2 sm:grid-cols-2">
              {snapshot.diagnostics.map((alert) => (
                <div
                  key={alert.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-red-500/35 bg-red-500/[0.06] px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <CircleAlert className="size-3.5 shrink-0 text-red-400" />
                    <span className="truncate text-[12px] font-medium">{alert.title}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="rounded border border-stroke px-1.5 py-0.5 text-[10px] uppercase text-content/60">
                      {alert.component}
                    </span>
                    <InfoTooltip text={alert.detail} />
                  </div>
                </div>
              ))}
            </div>
          </Tile>
        ) : null}

        {/* 4 Animated 270° Instrument Dials matching Memory Overview */}
        <div className="grid grid-cols-2 gap-3 min-[900px]:grid-cols-4">
          <Tile>
            <div className="mb-1 flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-content/55">
                <Zap className="size-3.5 text-emerald-400" />
                Live usage
              </span>
              <InfoTooltip text={liveUsageTooltip} />
            </div>
            <Gauge
              value={snapshot.actual_tokens.total_calls > 0 ? cachePct : 0}
              max={100}
              label={`$${snapshot.actual_costs.total_cost_usd.toFixed(4)}`}
              sub={`${snapshot.actual_tokens.total_calls} calls · ${cachePct}% cache`}
              color={
                snapshot.actual_tokens.total_calls === 0
                  ? CHART_COLORS.conversation
                  : TONE_STYLE[toneForHigherBetter(cachePct, 50, 20)].hex
              }
              format={(v) => `${Math.round(v)}%`}
              delay={0}
            />
          </Tile>

          <Tile>
            <div className="mb-1 flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-content/55">
                <Sparkles className="size-3.5 text-amber-400" />
                Tokens saved
              </span>
              <InfoTooltip text={savingsTooltip} />
            </div>
            <Gauge
              value={savedTokens}
              max={Math.max(10_000, savedTokens)}
              label={`${savedPct}% compacted`}
              sub={`${snapshot.sessions.compactions_completed} runs · ${snapshot.sessions.handouts_generated} handouts`}
              color={CHART_COLORS.file}
              delay={90}
            />
          </Tile>

          <Tile>
            <div className="mb-1 flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-content/55">
                <CheckCircle className="size-3.5 text-emerald-400" />
                Benchmarks
              </span>
              <InfoTooltip text={benchmarksTooltip} />
            </div>
            <Gauge
              value={totalControlled > 0 ? benchPct : 0}
              max={100}
              label={`${snapshot.controlled_outcomes.verified_pass} / ${totalControlled}`}
              sub={totalControlled > 0 ? "verified pass rate" : "no A/B runs yet"}
              color={
                totalControlled === 0
                  ? CHART_COLORS.company
                  : TONE_STYLE[toneForHigherBetter(benchPct, 85, 60)].hex
              }
              format={(v) => `${Math.round(v)}%`}
              delay={180}
            />
          </Tile>

          <Tile>
            <div className="mb-1 flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-content/55">
                <Brain className="size-3.5 text-accent" />
                Memory recall
              </span>
              <InfoTooltip
                text={`Recall hits: ${snapshot.memory?.recall_hits ?? 0} / ${snapshot.memory?.recall_queries ?? 0} · Embedder: ${snapshot.memory?.embedder_mode ?? "auto"} · Inmem RSS: ${inmemRssMb.toFixed(1)} MB`}
              />
            </div>
            <Gauge
              value={recallPct}
              max={100}
              label={`${snapshot.memory?.recall_hits ?? 0} / ${snapshot.memory?.recall_queries ?? 0}`}
              sub={`${snapshot.memory?.embedder_mode ?? "auto"} · ${inmemRssMb.toFixed(0)} MB`}
              color={
                (snapshot.memory?.recall_queries ?? 0) === 0
                  ? CHART_COLORS.project
                  : TONE_STYLE[toneForHigherBetter(recallPct, 75, 45)].hex
              }
              format={(v) => `${Math.round(v)}%`}
              delay={270}
            />
          </Tile>
        </div>

        {/* Engine Health (Green / Yellow / Red Segmented Bars + Icons) & Self-Overhead Meters */}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(340px,100%),1fr))] gap-3">
          <Tile
            title="Engine health"
            aside={`${healthyCount}/${snapshot.components.length} healthy`}
          >
            <div className="mb-3 flex items-center justify-between gap-2 text-[11px] text-content/55">
              <span className="inline-flex items-center gap-1.5">
                <span className={`size-2 rounded-full ${TONE_STYLE[overallHealthTone].dot}`} />
                <span>Green = healthy · Yellow = degraded · Red = critical</span>
              </span>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {snapshot.components.map((comp, idx) => {
                const Icon = componentIcon(comp.name);
                const { tone, segments } = componentTone(comp.status);
                const style = TONE_STYLE[tone];
                return (
                  <div
                    key={comp.name}
                    data-insight-engine={comp.name}
                    data-health-tone={tone}
                    className="flex min-w-0 flex-col gap-2 rounded-lg border border-stroke bg-content/[0.02] px-3 py-2.5"
                  >
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Icon className={`size-3.5 shrink-0 ${style.text}`} strokeWidth={1.75} />
                        <span className="min-w-0 truncate text-[12.5px] font-medium text-content">
                          {comp.name}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider ${style.badge}`}
                        >
                          {comp.status}
                        </span>
                        <InfoTooltip text={comp.headline} />
                      </div>
                    </div>
                    <SegmentedHealthBar
                      segments={segments}
                      tone={tone}
                      entered={entered}
                      baseDelay={idx * 90}
                    />
                    {comp.headline ? (
                      <p className="truncate text-[11px] text-content/50">{comp.headline}</p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </Tile>

          <Tile
            title="Self-overhead"
            aside={`DB ${formatBytes(snapshot.self_overhead.storage_bytes)}`}
          >
            <div className="mb-2.5 flex items-center justify-between gap-2 text-[11px] text-content/55">
              <span>Live resource levels &amp; latency budgets</span>
              <InfoTooltip text={overheadTooltip} />
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <MeterMetricCard
                icon={GaugeIcon}
                label="CPU"
                value={`${cpuPct.toFixed(2)}%`}
                sub="target <5%"
                pct={Math.min(100, cpuPct * 4)}
                tone={toneForLowerBetter(cpuPct, 5, 20)}
                entered={entered}
                delay={0}
              />
              <MeterMetricCard
                icon={Database}
                label="RSS"
                value={`${rssMb.toFixed(1)} MB`}
                sub="target <150M"
                pct={Math.min(100, (rssMb / 400) * 100)}
                tone={toneForLowerBetter(rssMb, 150, 350)}
                entered={entered}
                delay={80}
              />
              <MeterMetricCard
                icon={Clock}
                label="Emit p95"
                value={formatLatencyUs(emitP95)}
                sub="target <500µs"
                pct={Math.min(100, (emitP95 / 2000) * 100)}
                tone={toneForLowerBetter(emitP95, 500, 2000)}
                entered={entered}
                delay={160}
              />
              <MeterMetricCard
                icon={RefreshCw}
                label="Flush p95"
                value={formatLatencyUs(flushP95)}
                sub="target <10ms"
                pct={Math.min(100, (flushP95 / 50_000) * 100)}
                tone={toneForLowerBetter(flushP95, 10_000, 50_000)}
                entered={entered}
                delay={240}
              />
              <MeterMetricCard
                icon={Shield}
                label="Drops"
                value={`${drops} / ${enqueued}`}
                sub={drops === 0 ? "0% lost" : `${dropRate.toFixed(1)}%`}
                pct={drops === 0 ? 100 : Math.min(100, Math.max(15, dropRate * 5))}
                tone={drops === 0 ? "green" : dropRate >= 5 ? "red" : "yellow"}
                entered={entered}
                delay={320}
              />
              <MeterMetricCard
                icon={Share}
                label="OTel series"
                value={snapshot.otel_exported_batches.toLocaleString()}
                sub={formatBytes(snapshot.self_overhead.storage_bytes)}
                pct={Math.min(100, Math.max(12, snapshot.otel_exported_batches * 10))}
                tone="green"
                entered={entered}
                delay={400}
              />
            </div>
          </Tile>
        </div>

        {/* Memory Engine & Guard Levels Row */}
        <Tile title="Engine telemetry" aside="live levels">
          <div className="grid grid-cols-2 gap-2.5 min-[900px]:grid-cols-4">
            <MeterMetricCard
              icon={Brain}
              label="Inmem RSS"
              value={`${inmemRssMb.toFixed(1)} MB`}
              sub={snapshot.memory?.embedder_mode || "auto"}
              pct={Math.min(100, (inmemRssMb / 2048) * 100)}
              tone={toneForLowerBetter(inmemRssMb, 1200, 1800)}
              entered={entered}
              delay={60}
            />
            <MeterMetricCard
              icon={Clock}
              label="Recall p95"
              value={formatLatencyUs(recallP95)}
              sub="target <250ms"
              pct={Math.min(100, (recallP95 / 500_000) * 100)}
              tone={toneForLowerBetter(recallP95, 250_000, 600_000)}
              entered={entered}
              delay={140}
            />
            <MeterMetricCard
              icon={Shield}
              label="Guard checks"
              value={guardChecks.toLocaleString()}
              sub={`${guardBlocks} blocked`}
              pct={
                guardChecks > 0
                  ? Math.max(12, 100 - Math.min(85, Math.round((guardBlocks / guardChecks) * 100)))
                  : 100
              }
              tone={
                guardChecks === 0
                  ? "green"
                  : guardBlocks / guardChecks > 0.35
                    ? "yellow"
                    : "green"
              }
              entered={entered}
              delay={220}
            />
            <MeterMetricCard
              icon={CheckCircle}
              label="Audit pass"
              value={auditsTotal > 0 ? `${auditPassPct}%` : "—"}
              sub={`${snapshot.auditor?.audits_pass ?? 0} / ${auditsTotal}`}
              pct={auditsTotal > 0 ? auditPassPct : 100}
              tone={auditsTotal > 0 ? toneForHigherBetter(auditPassPct, 80, 50) : "green"}
              entered={entered}
              delay={300}
            />
          </div>
        </Tile>

        {/* Optional Signed Anonymous Manifest Preview */}
        {manifest ? (
          <Tile
            title={`Signed manifest (${manifest.algorithm})`}
            aside={`SHA-256 ${manifest.payload_sha256.slice(0, 12)}…`}
          >
            <pre className="max-h-56 overflow-auto rounded border border-stroke bg-black/20 p-2.5 font-mono text-[11px] text-content/80">
              {JSON.stringify(manifest, null, 2)}
            </pre>
          </Tile>
        ) : null}
      </div>
    </div>
  );
}
