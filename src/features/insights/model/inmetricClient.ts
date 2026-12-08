// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

/**
 * Typed frontend bridge to Watchman's embedded Rust **Inmetric** continuous
 * benchmarking engine (`src-tauri/src/agents/inmetric_service.rs`).
 *
 * Strictly separates ActualMeasured, EstimatedSavings, and ControlledBenchmark
 * data and respects local-first privacy controls (local ON by default with
 * disable switch; external sharing OFF until explicit user consent).
 */

import { invoke } from "@tauri-apps/api/core";

export interface LatencySummary {
  count: number;
  min_us: number;
  p50_us: number;
  p95_us: number;
  p99_us: number;
  max_us: number;
  mean_us: number;
}

export interface ConsentRecord {
  granted: boolean;
  granted_at: string | null;
  policy_version: string;
  anonymous_install_id: string;
}

export interface PrivacyConfig {
  local_monitoring_enabled: boolean;
  external_sharing_enabled: boolean;
  consent: ConsentRecord;
  retention_days: number;
}

export interface ModelTokenSummary {
  calls: number;
  uncached_input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
}

export interface TokenTrackerSnapshot {
  total_calls: number;
  total_uncached_input_tokens: number;
  total_cached_input_tokens: number;
  total_output_tokens: number;
  total_thinking_tokens: number;
  cache_hit_ratio: number;
  by_model: Record<string, ModelTokenSummary>;
}

export interface CostSummary {
  total_cost_usd: number;
  by_model_usd: Record<string, number>;
  by_component_usd: Record<string, number>;
  verified_tasks_completed: number;
  tasks_per_usd: number;
}

export interface OutcomeSummary {
  total_tasks: number;
  verified_pass: number;
  verified_fail: number;
  unverified_claims: number;
  rolled_back: number;
  verified_pass_rate: number;
}

export interface MemoryMetricsSnapshot {
  recall_queries: number;
  recall_hits: number;
  recall_hit_rate: number;
  temporal_queries: number;
  temporal_hits: number;
  temporal_accuracy: number;
  recall_latency: LatencySummary;
  rerank_latency: LatencySummary;
  ingest_latency: LatencySummary;
  project_register_latency: LatencySummary;
  rules_for_calls: number;
  max_rules_for_tokens: number;
  avg_rules_for_tokens: number;
  embedder_mode: string;
  inmem_rss_mb: number;
}

export interface SessionMetricsSnapshot {
  handouts_generated: number;
  avg_handout_tokens: number;
  handout_recovery_latency: LatencySummary;
  compactions_completed: number;
  actual_tokens_before_compaction: number;
  actual_tokens_after_compaction: number;
  estimated_tokens_saved_by_compaction: number;
  redundant_file_rereads: number;
}

export interface OrchestrationMetricsSnapshot {
  runs_started: number;
  runs_completed: number;
  delegations: number;
  tier_escalations_evidenced: number;
  tier_escalations_blind: number;
  snapshots_taken: number;
  rollbacks_triggered: number;
  circuit_breakers_tripped: number;
  hung_subprocess_interventions: number;
  phase1_latency: LatencySummary;
  phase2_latency: LatencySummary;
  phase3_latency: LatencySummary;
  tool_calls_total: number;
  tool_errors_total: number;
  inbrowse_calls: number;
  inbrowse_playwright_fallbacks: number;
  inbrowse_fallback_rate: number;
}

export interface AuditorMetricsSnapshot {
  audits_total: number;
  audits_pass: number;
  audits_fail_with_repro: number;
  audits_fail_no_repro: number;
  audits_uncertain_timeout: number;
  audits_uncertain_parse_error: number;
  timeout_rate: number;
  cold_audits_count: number;
  by_pairing_mode: Record<string, number>;
  audit_latency: LatencySummary;
  insi_runs_total: number;
  insi_fail_before_pass_after: number;
  guard_checks_total: number;
  guard_blocks_total: number;
  guard_false_positives: number;
  guard_secret_leaks_blocked: number;
  guard_latency: LatencySummary;
}

export interface SelfOverheadSnapshot {
  process_cpu_percent: number;
  process_rss_mb: number;
  system_total_memory_mb: number;
  system_available_memory_mb: number;
  storage_bytes: number;
  events_enqueued: number;
  events_dropped: number;
  batch_flushes: number;
  flush_latency: LatencySummary;
  emit_latency: LatencySummary;
}

export interface ComponentHealth {
  name: string;
  status: "healthy" | "degraded" | string;
  headline: string;
}

export interface DiagnosticAlert {
  id: string;
  component: string;
  severity: "info" | "warning" | "critical";
  title: string;
  detail: string;
}

export interface InsightsSnapshot {
  generated_at: string;
  privacy: PrivacyConfig;
  actual_tokens: TokenTrackerSnapshot;
  actual_costs: CostSummary;
  actual_outcomes: OutcomeSummary;
  controlled_tokens: TokenTrackerSnapshot;
  controlled_costs: CostSummary;
  controlled_outcomes: OutcomeSummary;
  memory: MemoryMetricsSnapshot;
  sessions: SessionMetricsSnapshot;
  orchestration: OrchestrationMetricsSnapshot;
  auditor: AuditorMetricsSnapshot;
  self_overhead: SelfOverheadSnapshot;
  otel_exported_batches: number;
  components: ComponentHealth[];
  diagnostics: DiagnosticAlert[];
}

export interface SignedBenchmarkManifest {
  manifest_id: string;
  algorithm: string;
  payload_sha256: string;
  public_key_b64: string;
  signature_b64: string;
  aggregate: Record<string, unknown>;
}

export async function fetchInsightsSnapshot(): Promise<InsightsSnapshot> {
  return invoke<InsightsSnapshot>("inmetric_snapshot");
}

export async function getInmetricPrivacy(): Promise<PrivacyConfig> {
  return invoke<PrivacyConfig>("inmetric_privacy_get");
}

export async function setInmetricPrivacy(config: PrivacyConfig): Promise<PrivacyConfig> {
  return invoke<PrivacyConfig>("inmetric_privacy_set", { config });
}

export async function exportInmetricManifest(previewOnly: boolean): Promise<SignedBenchmarkManifest> {
  return invoke<SignedBenchmarkManifest>("inmetric_export_manifest", { previewOnly });
}

export async function pruneInmetricEvents(): Promise<number> {
  return invoke<number>("inmetric_prune");
}

export async function recordInmetricEvent(input: Record<string, unknown>): Promise<boolean> {
  try {
    return await invoke<boolean>("inmetric_record_event", { input });
  } catch {
    // Non-fatal in web/preview builds without Tauri IPC.
    return false;
  }
}

export function formatLatencyUs(us: number): string {
  if (!Number.isFinite(us) || us <= 0) return "0 µs";
  if (us < 1_000) return `${Math.round(us)} µs`;
  const ms = us / 1_000;
  if (ms < 1_000) return `${ms.toFixed(1)} ms`;
  return `${(ms / 1_000).toFixed(2)} s`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
