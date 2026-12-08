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
import {
  CheckCircle,
  CircleAlert,
  CloudUpload,
  Lock,
  RefreshCw,
  Shield,
} from "../../../shared/ui/icons";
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

  if (loading && !snapshot) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-[13px] text-content/55">
        Loading Watchman Insights…
      </div>
    );
  }

  if (error && !snapshot) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-[13px] text-content/75">
          Watchman Insights requires the native Watchman runtime ({error}).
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

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-6 text-content">
      {/* Header + Privacy Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-stroke pb-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-[17px] font-semibold tracking-tight">Watchman Insights</h1>
            <span className="rounded border border-stroke px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-content/65">
              Inmetric Native Rust
            </span>
          </div>
          <p className="mt-1 text-[12px] text-content/55">
            Continuous local telemetry across every Watchman engine · zero external server · zero code or prompts exported.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void toggleLocalMonitoring()}
            className={`rounded-md border px-2.5 py-1.5 text-[12px] font-medium ${
              snapshot.privacy.local_monitoring_enabled
                ? "border-accent/50 bg-accent/10 text-content"
                : "border-stroke text-content/60"
            }`}
          >
            Local Monitoring: {snapshot.privacy.local_monitoring_enabled ? "ON" : "OFF"}
          </button>

          <button
            type="button"
            onClick={() => void toggleExternalConsent()}
            className="flex items-center gap-1.5 rounded-md border border-stroke px-2.5 py-1.5 text-[12px] text-content/80 hover:bg-content/5"
          >
            <Lock className="size-3.5 opacity-70" />
            External Share: {snapshot.privacy.external_sharing_enabled ? "Consented" : "Off"}
          </button>

          <button
            type="button"
            onClick={() => void handleExportManifest(!snapshot.privacy.external_sharing_enabled)}
            className="flex items-center gap-1.5 rounded-md border border-stroke px-2.5 py-1.5 text-[12px] text-content/80 hover:bg-content/5"
          >
            <CloudUpload className="size-3.5 opacity-70" />
            {snapshot.privacy.external_sharing_enabled ? "Sign Manifest" : "Preview Manifest"}
          </button>

          <button
            type="button"
            onClick={() => void handlePrune()}
            className="rounded-md border border-stroke px-2.5 py-1.5 text-[12px] text-content/70 hover:bg-content/5"
          >
            Prune ({snapshot.privacy.retention_days}d)
          </button>

          <button
            type="button"
            onClick={() => void load()}
            className="flex items-center gap-1.5 rounded-md border border-stroke px-2.5 py-1.5 text-[12px] text-content hover:bg-content/5"
          >
            <RefreshCw className="size-3.5 opacity-75" />
            Refresh
          </button>
        </div>
      </div>

      {statusMessage ? (
        <div className="rounded-md border border-stroke bg-content/[0.03] px-3 py-2 text-[12px] text-content/80">
          {statusMessage}
        </div>
      ) : null}

      {/* Automated Engine Bottleneck Diagnostics */}
      {snapshot.diagnostics.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-content/55">
            Detected Engine Bottlenecks ({snapshot.diagnostics.length})
          </h2>
          <div className="grid gap-2 md:grid-cols-2">
            {snapshot.diagnostics.map((alert) => (
              <div
                key={alert.id}
                className="flex items-start gap-2.5 rounded-lg border border-accent/40 bg-accent/[0.06] p-3"
              >
                <CircleAlert className="mt-0.5 size-4 shrink-0 text-accent" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-[12px] font-semibold">
                    <span>{alert.title}</span>
                    <span className="rounded border border-stroke px-1.5 py-0.5 text-[10px] uppercase text-content/60">
                      {alert.component}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-content/70">{alert.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : (
        <div className="flex items-center gap-2 rounded-lg border border-stroke bg-content/[0.02] px-3.5 py-2.5 text-[12px] text-content/75">
          <CheckCircle className="size-4 shrink-0 text-accent" />
          All monitored Watchman engines are operating within target thresholds (0 active bottleneck alerts).
        </div>
      )}

      {/* Strict 3-Tier Provenance Separation */}
      <section className="grid gap-3 md:grid-cols-3">
        <div className="rounded-lg border border-stroke bg-content/[0.02] p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-accent">
            1 · Actual Measured (Live Usage)
          </div>
          <div className="mt-2 text-[20px] font-semibold tabular-nums">
            ${snapshot.actual_costs.total_cost_usd.toFixed(4)}
          </div>
          <div className="mt-1 text-[12px] text-content/65">
            {snapshot.actual_tokens.total_calls} calls · {totalActualInput.toLocaleString()} in ·{" "}
            {(snapshot.actual_tokens.cache_hit_ratio * 100).toFixed(1)}% cache hit
          </div>
          <div className="mt-1 text-[11px] text-content/55">
            Verified: {snapshot.actual_outcomes.verified_pass} pass / {snapshot.actual_outcomes.verified_fail} fail ·{" "}
            {snapshot.actual_costs.tasks_per_usd.toFixed(2)} tasks/$
          </div>
        </div>

        <div className="rounded-lg border border-stroke bg-content/[0.02] p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-content/55">
            2 · Estimated Savings (Counterfactual)
          </div>
          <div className="mt-2 text-[20px] font-semibold tabular-nums">
            {snapshot.sessions.estimated_tokens_saved_by_compaction.toLocaleString()} tok
          </div>
          <div className="mt-1 text-[12px] text-content/65">
            {snapshot.sessions.compactions_completed} compactions · {snapshot.sessions.handouts_generated} handouts
          </div>
          <div className="mt-1 text-[11px] text-content/55">
            Avg handout {snapshot.sessions.avg_handout_tokens.toFixed(0)} tok ·{" "}
            {snapshot.sessions.redundant_file_rereads} redundant re-reads
          </div>
        </div>

        <div className="rounded-lg border border-stroke bg-content/[0.02] p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-content/55">
            3 · Controlled Benchmarks (Isolated A/B)
          </div>
          <div className="mt-2 text-[20px] font-semibold tabular-nums">
            {snapshot.controlled_outcomes.verified_pass} /{" "}
            {snapshot.controlled_outcomes.verified_pass + snapshot.controlled_outcomes.verified_fail} pass
          </div>
          <div className="mt-1 text-[12px] text-content/65">
            Spend ${snapshot.controlled_costs.total_cost_usd.toFixed(4)} ·{" "}
            {snapshot.controlled_costs.tasks_per_usd.toFixed(2)} tasks/$
          </div>
          <div className="mt-1 text-[11px] text-content/55">
            Strictly isolated from everyday Watchman user metrics.
          </div>
        </div>
      </section>

      {/* Per-Engine Component Scorecard */}
      <section className="flex flex-col gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-content/55">
          Individual Engine Health & Latency Quantiles (HdrHistogram)
        </h2>
        <div className="grid gap-2.5 md:grid-cols-2">
          {snapshot.components.map((comp) => (
            <div
              key={comp.name}
              className="flex flex-col justify-between gap-1.5 rounded-lg border border-stroke bg-content/[0.02] p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold">{comp.name}</span>
                <span
                  className={`rounded px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider ${
                    comp.status === "healthy"
                      ? "bg-content/10 text-content/75"
                      : "bg-accent/15 text-accent"
                  }`}
                >
                  {comp.status}
                </span>
              </div>
              <div className="font-mono text-[11px] text-content/70">{comp.headline}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Inmetric Self-Overhead Accountability */}
      <section className="rounded-lg border border-stroke bg-content/[0.02] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[12px] font-semibold">
            <Shield className="size-4 text-accent" />
            Inmetric Self-Overhead & OpenTelemetry Foundation
          </div>
          <span className="font-mono text-[11px] text-content/55">
            OTel series: {snapshot.otel_exported_batches} · DB: {formatBytes(snapshot.self_overhead.storage_bytes)}
          </span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 text-[12px] md:grid-cols-5">
          <div>
            <div className="text-[10px] uppercase text-content/50">Process CPU</div>
            <div className="font-mono font-medium">{snapshot.self_overhead.process_cpu_percent.toFixed(2)}%</div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-content/50">Process RSS</div>
            <div className="font-mono font-medium">{snapshot.self_overhead.process_rss_mb.toFixed(1)} MB</div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-content/50">Emit p95</div>
            <div className="font-mono font-medium">
              {formatLatencyUs(snapshot.self_overhead.emit_latency.p95_us)}
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-content/50">Batch Flush p95</div>
            <div className="font-mono font-medium">
              {formatLatencyUs(snapshot.self_overhead.flush_latency.p95_us)}
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-content/50">Queue Drops</div>
            <div className="font-mono font-medium">
              {snapshot.self_overhead.events_dropped} / {snapshot.self_overhead.events_enqueued}
            </div>
          </div>
        </div>
      </section>

      {/* Optional Signed Anonymous Manifest Preview */}
      {manifest ? (
        <section className="rounded-lg border border-stroke bg-content/[0.02] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[12px] font-semibold">
              Signed Anonymous Benchmark Manifest ({manifest.algorithm})
            </div>
            <span className="font-mono text-[11px] text-content/60">
              SHA-256: {manifest.payload_sha256.slice(0, 16)}…
            </span>
          </div>
          <pre className="mt-2 max-h-56 overflow-auto rounded border border-stroke bg-black/20 p-2.5 font-mono text-[11px] text-content/80">
            {JSON.stringify(manifest, null, 2)}
          </pre>
        </section>
      ) : null}
    </div>
  );
}
