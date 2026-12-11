// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * **Watchman Insights** — private local continuous benchmarking & diagnostics
 * dashboard powered by Watchman's embedded Rust **Inmetric** engine.
 *
 * Strictly separates Actual Measured activity, Estimated Savings, and Controlled
 * Comparative Benchmarks, surfaces automatic engine bottleneck alerts, measures
 * Inmetric's own overhead, and gates external manifest export behind explicit consent.
 */

import { useCallback, useEffect, useState } from "react";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import {
  CheckCircle,
  CircleAlert,
  CloudUpload,
  Lock,
  RefreshCw,
} from "../../../shared/ui/icons";
import { HeaderPanel } from "../../memory/ui/menuSlot";
import { Stat, Tile } from "../../memory/ui/OverviewPage";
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

export function WatchmanInsightsPage() {
  const [snapshot, setSnapshot] = useState<InsightsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [manifest, setManifest] = useState<SignedBenchmarkManifest | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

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
            className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-content/65"
            title="All monitored engines are operating within target thresholds (0 active bottleneck alerts)."
          >
            <CheckCircle className="size-3.5 text-accent" />
            <span className="hidden sm:inline">Healthy</span>
          </span>
        ) : (
          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11.5px] text-accent"
            title={`${snapshot.diagnostics.length} detected engine bottleneck alert(s)`}
          >
            <CircleAlert className="size-3.5" />
            <span>{snapshot.diagnostics.length} alert{snapshot.diagnostics.length === 1 ? "" : "s"}</span>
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
            className={`shrink-0 rounded-md border px-2.5 py-1 text-[11.5px] font-medium ${
              snapshot.privacy.local_monitoring_enabled
                ? "border-accent/50 bg-accent/10 text-content"
                : "border-stroke text-content/60"
            }`}
          >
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
                  className="flex items-center justify-between gap-2 rounded-lg border border-accent/35 bg-accent/[0.06] px-3 py-2"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <CircleAlert className="size-3.5 shrink-0 text-accent" />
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

        {/* 3 Overview-style KPI Tiles — concise big values, detailed breakdown in tooltips */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Tile>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[11px] font-medium uppercase tracking-[0.06em] text-content/50">
                Live usage
              </span>
              <InfoTooltip text={liveUsageTooltip} />
            </div>
            <div className="mt-2 text-[22px] font-bold leading-none tabular-nums text-content">
              ${snapshot.actual_costs.total_cost_usd.toFixed(4)}
            </div>
          </Tile>

          <Tile>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[11px] font-medium uppercase tracking-[0.06em] text-content/50">
                Tokens saved
              </span>
              <InfoTooltip text={savingsTooltip} />
            </div>
            <div className="mt-2 text-[22px] font-bold leading-none tabular-nums text-content">
              {snapshot.sessions.estimated_tokens_saved_by_compaction.toLocaleString()}
            </div>
          </Tile>

          <Tile>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-[11px] font-medium uppercase tracking-[0.06em] text-content/50">
                Benchmarks
              </span>
              <InfoTooltip text={benchmarksTooltip} />
            </div>
            <div className="mt-2 text-[22px] font-bold leading-none tabular-nums text-content">
              {snapshot.controlled_outcomes.verified_pass} / {totalControlled}
            </div>
          </Tile>
        </div>

        {/* Per-Engine Health + Self-Overhead in Overview-style Tiles */}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] gap-3">
          <Tile title="Engine health">
            <div className="grid gap-2 sm:grid-cols-2">
              {snapshot.components.map((comp) => (
                <div
                  key={comp.name}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-stroke bg-content/[0.02] px-3 py-2"
                >
                  <span className="min-w-0 truncate text-[12.5px] font-medium text-content">
                    {comp.name}
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider ${
                        comp.status === "healthy"
                          ? "bg-content/10 text-content/75"
                          : "bg-accent/15 text-accent"
                      }`}
                    >
                      {comp.status}
                    </span>
                    <InfoTooltip text={comp.headline} />
                  </div>
                </div>
              ))}
            </div>
          </Tile>

          <Tile
            title="Self-overhead"
            aside={`DB ${formatBytes(snapshot.self_overhead.storage_bytes)}`}
          >
            <div className="mb-2 flex items-center justify-end">
              <InfoTooltip text={overheadTooltip} />
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Stat
                label="CPU"
                value={`${snapshot.self_overhead.process_cpu_percent.toFixed(2)}%`}
              />
              <Stat
                label="RSS"
                value={`${snapshot.self_overhead.process_rss_mb.toFixed(1)} MB`}
              />
              <Stat
                label="Emit p95"
                value={formatLatencyUs(snapshot.self_overhead.emit_latency.p95_us)}
              />
              <Stat
                label="Flush p95"
                value={formatLatencyUs(snapshot.self_overhead.flush_latency.p95_us)}
              />
              <Stat
                label="Drops"
                value={`${snapshot.self_overhead.events_dropped} / ${snapshot.self_overhead.events_enqueued}`}
                warn={snapshot.self_overhead.events_dropped > 0}
              />
              <Stat
                label="OTel series"
                value={snapshot.otel_exported_batches.toLocaleString()}
              />
            </div>
          </Tile>
        </div>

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
