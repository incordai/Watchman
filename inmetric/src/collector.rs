// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Central `InmetricCollector` facade uniting async event capture, domain trackers,
//! OpenTelemetry + `tracing` instrumentation, SQLite persistence, and live bottleneck diagnosis.

use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::aggregation::{LatencyAggregator, MeasurementTier, MetricEvent, MetricKind};
use crate::api::{ComponentHealth, DiagnosticAlert, DiagnosticSeverity, InsightsSnapshot};
use crate::auditor_metrics::{AuditVerdictKind, AuditorMetrics};
use crate::cost_tracker::{CostTracker, ModelRate};
use crate::event_bus::{EventBus, EventBusConfig};
use crate::memory_metrics::MemoryMetrics;
use crate::orchestration_metrics::OrchestrationMetrics;
use crate::outcome_verifier::{OutcomeVerifier, TaskOutcomeStatus};
use crate::privacy::{sanitize_categorical_label, PrivacyConfig};
use crate::session_metrics::SessionMetrics;
use crate::storage::{InmetricStorage, StorageConfig};
use crate::system_metrics::SystemMetrics;
use crate::telemetry::TelemetryBridge;
use crate::token_tracker::{TokenTracker, TokenUsageSample};

#[derive(Debug)]
pub enum InmetricError {
    Storage(String),
    ConsentRequired,
    Signing(String),
    InvalidInput(String),
}

impl fmt::Display for InmetricError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Storage(e) => write!(f, "inmetric storage error: {e}"),
            Self::ConsentRequired => write!(
                f,
                "external telemetry sharing is disabled; explicit user consent is required before exporting"
            ),
            Self::Signing(e) => write!(f, "manifest signing error: {e}"),
            Self::InvalidInput(e) => write!(f, "invalid metric input: {e}"),
        }
    }
}

impl std::error::Error for InmetricError {}

#[derive(Default)]
struct CollectorState {
    privacy: PrivacyConfig,
    tokens: TokenTracker,
    costs: CostTracker,
    memory: MemoryMetrics,
    sessions: SessionMetrics,
    orchestration: OrchestrationMetrics,
    auditor: AuditorMetrics,
    outcomes: OutcomeVerifier,
    latencies: LatencyAggregator,
}

/// Embedded native Rust continuous benchmarking engine.
#[derive(Clone)]
pub struct InmetricCollector {
    state: Arc<Mutex<CollectorState>>,
    system_metrics: Arc<Mutex<SystemMetrics>>,
    telemetry: Arc<TelemetryBridge>,
    bus: EventBus,
    db_path: PathBuf,
}

impl InmetricCollector {
    /// Starts Inmetric with an embedded SQLite database (WAL mode) and bounded async event bus.
    pub fn start(
        storage_cfg: StorageConfig,
        bus_cfg: EventBusConfig,
    ) -> Result<Self, InmetricError> {
        let storage = InmetricStorage::open(&storage_cfg)
            .map_err(|e| InmetricError::Storage(e.to_string()))?;
        let saved_privacy = storage.load_privacy_config();
        let initial_bytes = storage.storage_bytes();

        let mut sys = SystemMetrics::new();
        let _ = sys.sample_snapshot(Some(initial_bytes));
        let system_metrics = Arc::new(Mutex::new(sys));

        let bus = EventBus::spawn(storage, Arc::clone(&system_metrics), bus_cfg);
        let state = Arc::new(Mutex::new(CollectorState {
            privacy: saved_privacy,
            ..Default::default()
        }));

        Ok(Self {
            state,
            system_metrics,
            telemetry: Arc::new(TelemetryBridge::new("watchman-inmetric")),
            bus,
            db_path: storage_cfg.db_path,
        })
    }

    pub fn db_path(&self) -> &PathBuf {
        &self.db_path
    }

    /// Returns whether local monitoring is currently active.
    pub fn is_local_enabled(&self) -> bool {
        self.state
            .lock()
            .map(|s| s.privacy.local_monitoring_enabled)
            .unwrap_or(true)
    }

    /// Reads the current privacy & retention configuration.
    pub fn privacy_config(&self) -> PrivacyConfig {
        self.state
            .lock()
            .map(|s| s.privacy.clone())
            .unwrap_or_default()
    }

    /// Updates privacy & monitoring configuration and persists it to SQLite.
    pub fn set_privacy_config(&self, next: PrivacyConfig) -> Result<(), InmetricError> {
        if let Ok(mut s) = self.state.lock() {
            s.privacy = next.clone();
        }
        let store = InmetricStorage::open(&StorageConfig::in_path(&self.db_path))
            .map_err(|e| InmetricError::Storage(e.to_string()))?;
        store
            .save_privacy_config(&next)
            .map_err(|e| InmetricError::Storage(e.to_string()))
    }

    pub fn set_model_rate(&self, model: impl Into<String>, rate: ModelRate) {
        if let Ok(mut s) = self.state.lock() {
            s.costs.set_rate(model, rate);
        }
    }

    /// Core non-blocking event ingestion hook. When local monitoring is disabled, returns immediately.
    pub fn emit(&self, mut ev: MetricEvent) -> bool {
        if !self.is_local_enabled() {
            return false;
        }
        ev.component = sanitize_categorical_label(&ev.component, 48);
        ev.operation = sanitize_categorical_label(&ev.operation, 64);

        if let Some(us) = ev.latency_us {
            if let Ok(mut s) = self.state.lock() {
                s.latencies
                    .record(ev.tier, format!("{}:{}", ev.component, ev.operation), us);
            }
        }
        self.telemetry.record_event(&ev);
        self.bus.try_emit(ev)
    }

    /// Records provider-reported tokens and calculates accurate USD spend (W14-safe!).
    pub fn record_token_usage(&self, component: &str, sample: TokenUsageSample) -> f64 {
        if !self.is_local_enabled() {
            return 0.0;
        }
        let usd = if let Ok(mut s) = self.state.lock() {
            s.tokens.record(&sample);
            s.costs.record_token_sample(component, &sample)
        } else {
            0.0
        };
        let (uncached, cached, _) = sample.normalized_input();
        let ev = MetricEvent::new(
            sample.tier,
            MetricKind::TokenUsage,
            component,
            "llm_call",
            true,
        )
        .with_value(usd)
        .with_attr(
            "model",
            serde_json::json!(sanitize_categorical_label(&sample.model, 64)),
        )
        .with_attr("uncached_input_tokens", serde_json::json!(uncached))
        .with_attr("cached_input_tokens", serde_json::json!(cached))
        .with_attr("output_tokens", serde_json::json!(sample.output_tokens))
        .with_attr("thinking_tokens", serde_json::json!(sample.thinking_tokens))
        .with_attr("total_tokens", serde_json::json!(sample.total_tokens()))
        .with_attr("cost_usd", serde_json::json!(usd));
        self.emit(ev);
        usd
    }

    pub fn record_memory_recall(
        &self,
        tier: MeasurementTier,
        latency_us: u64,
        hit: bool,
        reranked: bool,
        temporal: bool,
    ) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.memory.record_recall(latency_us, hit, reranked, temporal);
        }
        let op = if reranked {
            "recall_rerank"
        } else {
            "recall_hybrid"
        };
        let ev = MetricEvent::new(tier, MetricKind::MemoryRetrieval, "inmem", op, hit)
            .with_latency_us(latency_us)
            .with_attr("temporal", serde_json::json!(temporal));
        self.emit(ev);
    }

    pub fn record_memory_ingest(&self, latency_us: u64) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.memory.record_ingest(latency_us);
        }
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::MemoryRetrieval,
            "inmem",
            "ingest",
            true,
        )
        .with_latency_us(latency_us);
        self.emit(ev);
    }

    pub fn record_project_register(&self, latency_us: u64) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.memory.record_project_register(latency_us);
        }
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::MemoryRetrieval,
            "inmem",
            "project_register",
            true,
        )
        .with_latency_us(latency_us);
        self.emit(ev);
    }

    pub fn record_rules_for(&self, output_tokens: u64, latency_us: u64) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.memory.record_rules_for(output_tokens);
        }
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::MemoryRetrieval,
            "inmem",
            "rules_for",
            true,
        )
        .with_latency_us(latency_us)
        .with_value(output_tokens as f64);
        self.emit(ev);
    }

    pub fn set_inmem_footprint(&self, embedder_mode: impl Into<String>, rss_mb: f64) {
        if let Ok(mut s) = self.state.lock() {
            s.memory.set_engine_footprint(embedder_mode, rss_mb);
        }
    }

    pub fn record_session_handout(&self, handout_tokens: u64, recovery_latency_us: u64) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.sessions
                .record_handout(handout_tokens, recovery_latency_us);
        }
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::SessionHandout,
            "watchman",
            "handout",
            true,
        )
        .with_latency_us(recovery_latency_us)
        .with_value(handout_tokens as f64);
        self.emit(ev);
    }

    pub fn record_compaction(&self, tokens_before: u64, tokens_after: u64) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.sessions.record_compaction(tokens_before, tokens_after);
        }
        let saved = tokens_before.saturating_sub(tokens_after);
        let ev = MetricEvent::new(
            MeasurementTier::EstimatedSavings,
            MetricKind::ContextCompaction,
            "watchman",
            "compaction",
            true,
        )
        .with_value(saved as f64)
        .with_attr("tokens_before", serde_json::json!(tokens_before))
        .with_attr("tokens_after", serde_json::json!(tokens_after));
        self.emit(ev);
    }

    pub fn record_orchestration_phase(&self, phase: u8, latency_us: u64, ok: bool) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.orchestration.record_phase_latency(phase, latency_us);
        }
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::Orchestration,
            "orchestrator",
            format!("phase_{phase}"),
            ok,
        )
        .with_latency_us(latency_us);
        self.emit(ev);
    }

    pub fn record_orchestration_event(&self, event_kind: &str) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            match event_kind {
                "run_started" => s.orchestration.record_run_started(),
                "run_completed" => s.orchestration.record_run_completed(),
                "delegation" => s.orchestration.record_delegation(),
                "escalation_evidenced" => s.orchestration.record_escalation(true),
                "escalation_blind" => s.orchestration.record_escalation(false),
                "snapshot" => s.orchestration.record_snapshot(),
                "rollback" => s.orchestration.record_rollback(),
                "circuit_breaker" => s.orchestration.record_circuit_breaker(),
                "hung_subprocess" => s.orchestration.record_hung_subprocess(),
                _ => {}
            }
        }
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::Orchestration,
            "orchestrator",
            event_kind,
            !matches!(
                event_kind,
                "escalation_blind" | "rollback" | "circuit_breaker" | "hung_subprocess"
            ),
        );
        self.emit(ev);
    }

    pub fn record_tool_execution(&self, tool_name: &str, latency_us: u64, ok: bool) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.orchestration.record_tool_call(tool_name, latency_us, ok);
        }
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::ToolExecution,
            "tools",
            tool_name,
            ok,
        )
        .with_latency_us(latency_us);
        self.emit(ev);
    }

    pub fn record_inbrowse_execution(
        &self,
        fell_back_to_playwright: bool,
        latency_us: u64,
        ok: bool,
    ) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.orchestration
                .record_inbrowse_call(fell_back_to_playwright, latency_us, ok);
        }
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::ToolExecution,
            "inbrowse",
            if fell_back_to_playwright {
                "playwright_fallback"
            } else {
                "inbrowse_direct"
            },
            ok,
        )
        .with_latency_us(latency_us);
        self.emit(ev);
    }

    pub fn record_audit_outcome(
        &self,
        tier: MeasurementTier,
        verdict: AuditVerdictKind,
        pairing_mode: &str,
        cold_unanchored: bool,
        latency_us: u64,
    ) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.auditor
                .record_audit(verdict, pairing_mode, cold_unanchored, latency_us);
        }
        let ok = !matches!(
            verdict,
            AuditVerdictKind::UncertainTimeout | AuditVerdictKind::UncertainParseError
        );
        let ev = MetricEvent::new(
            tier,
            MetricKind::AuditorOutcome,
            "auditor",
            "audit_pass",
            ok,
        )
        .with_latency_us(latency_us)
        .with_attr(
            "pairing_mode",
            serde_json::json!(sanitize_categorical_label(pairing_mode, 32)),
        )
        .with_attr("cold_unanchored", serde_json::json!(cold_unanchored));
        self.emit(ev);
    }

    pub fn record_insi_verification(&self, proved_fail_before_pass_after: bool, latency_us: u64) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.auditor
                .record_insi_verification(proved_fail_before_pass_after);
        }
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::AuditorOutcome,
            "insi",
            "verify",
            proved_fail_before_pass_after,
        )
        .with_latency_us(latency_us);
        self.emit(ev);
    }

    pub fn record_security_guard(
        &self,
        blocked: bool,
        secret_leak: bool,
        false_positive: bool,
        latency_us: u64,
    ) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.auditor
                .record_guard_check(blocked, secret_leak, false_positive, latency_us);
        }
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::SecurityGuard,
            "guards",
            "pre_tool_check",
            !false_positive,
        )
        .with_latency_us(latency_us)
        .with_attr("blocked", serde_json::json!(blocked))
        .with_attr("secret_leak", serde_json::json!(secret_leak));
        self.emit(ev);
    }

    pub fn record_task_outcome(&self, tier: MeasurementTier, status: TaskOutcomeStatus) {
        if !self.is_local_enabled() {
            return;
        }
        if let Ok(mut s) = self.state.lock() {
            s.outcomes.record(tier, status);
            if status == TaskOutcomeStatus::VerifiedPass {
                s.costs.record_verified_task_completion(tier);
            }
        }
        let ev = MetricEvent::new(
            tier,
            MetricKind::TaskCompletion,
            "outcome_verifier",
            format!("{status:?}").to_ascii_lowercase(),
            status == TaskOutcomeStatus::VerifiedPass,
        );
        self.emit(ev);
    }

    /// Flushes buffered SQLite writes immediately.
    pub async fn flush(&self) -> Result<usize, InmetricError> {
        self.bus.flush().await.map_err(InmetricError::Storage)
    }

    /// Prunes old SQLite events according to the configured retention window.
    pub async fn prune_retention(&self) -> Result<usize, InmetricError> {
        let days = self.privacy_config().retention_days;
        self.bus.prune(days).await.map_err(InmetricError::Storage)
    }

    /// Graceful drain & shutdown.
    pub async fn shutdown(&self) {
        self.bus.shutdown().await;
        self.telemetry.shutdown();
    }

    /// Generates the complete live Watchman Insights snapshot including per-component health
    /// and automated root-cause diagnostic alerts.
    pub fn snapshot(&self) -> InsightsSnapshot {
        let storage_bytes = InmetricStorage::open(&StorageConfig::in_path(&self.db_path))
            .map(|st| st.storage_bytes())
            .ok();
        let overhead = self
            .system_metrics
            .lock()
            .map(|mut sm| sm.sample_snapshot(storage_bytes))
            .unwrap_or_default();

        let s = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let actual_tokens = s.tokens.snapshot(MeasurementTier::ActualMeasured);
        let controlled_tokens = s.tokens.snapshot(MeasurementTier::ControlledBenchmark);
        let actual_costs = s.costs.snapshot(MeasurementTier::ActualMeasured);
        let controlled_costs = s.costs.snapshot(MeasurementTier::ControlledBenchmark);
        let actual_outcomes = s.outcomes.snapshot(MeasurementTier::ActualMeasured);
        let controlled_outcomes = s.outcomes.snapshot(MeasurementTier::ControlledBenchmark);
        let memory = s.memory.snapshot();
        let sessions = s.sessions.snapshot();
        let orchestration = s.orchestration.snapshot();
        let auditor = s.auditor.snapshot();
        let otel_points = self.telemetry.flush_and_count_points();

        let alerts = Self::diagnose(&memory, &orchestration, &auditor, &overhead);
        let components =
            Self::build_component_health(&memory, &sessions, &orchestration, &auditor, &overhead);

        InsightsSnapshot {
            generated_at: chrono::Utc::now(),
            privacy: s.privacy.clone(),
            actual_tokens,
            controlled_tokens,
            actual_costs,
            controlled_costs,
            actual_outcomes,
            controlled_outcomes,
            memory,
            sessions,
            orchestration,
            auditor,
            self_overhead: overhead,
            otel_exported_batches: otel_points,
            components,
            diagnostics: alerts,
        }
    }

    /// Automatic root-cause detector surfacing exact engine bottlenecks inside Watchman Insights.
    fn diagnose(
        mem: &crate::memory_metrics::MemoryMetricsSnapshot,
        orch: &crate::orchestration_metrics::OrchestrationMetricsSnapshot,
        aud: &crate::auditor_metrics::AuditorMetricsSnapshot,
        ovh: &crate::system_metrics::SelfOverheadSnapshot,
    ) -> Vec<DiagnosticAlert> {
        let mut out = Vec::new();
        if mem.max_rules_for_tokens > 1_500 {
            out.push(DiagnosticAlert {
                id: "W10-rules-bloat".to_string(),
                component: "inmem".to_string(),
                severity: DiagnosticSeverity::Critical,
                title: format!("rules/for payload bloat ({} tokens)", mem.max_rules_for_tokens),
                detail: "Global rulebook fallback exceeded 1,500 token cap; enable BM25/keyword filtering in rules_api.rs.".to_string(),
            });
        }
        if mem.inmem_rss_mb > 1_000.0 && mem.embedder_mode != "loaded" {
            out.push(DiagnosticAlert {
                id: "W8-embedder-ram".to_string(),
                component: "inmem".to_string(),
                severity: DiagnosticSeverity::Warning,
                title: format!("High Inmem RSS ({:.0} MB)", mem.inmem_rss_mb),
                detail: "Enable MEMORY_EMBED_MODE=lazy or none on 8-16 GB hosts to avoid eager embedder load.".to_string(),
            });
        }
        if aud.audits_total > 0 && aud.timeout_rate > 0.05 {
            out.push(DiagnosticAlert {
                id: "W4-auditor-timeouts".to_string(),
                component: "auditor".to_string(),
                severity: DiagnosticSeverity::Critical,
                title: format!("Auditor timeout rate {:.1}%", aud.timeout_rate * 100.0),
                detail: "Enforce per-command timeouts and keep uncertain verdicts from triggering blind remediation.".to_string(),
            });
        }
        if orch.tier_escalations_blind > 0 {
            out.push(DiagnosticAlert {
                id: "W6-blind-escalation".to_string(),
                component: "orchestrator".to_string(),
                severity: DiagnosticSeverity::Critical,
                title: format!("{} blind model escalation(s) without repro", orch.tier_escalations_blind),
                detail: "Gate expensive tier escalations strictly behind concrete failing repro commands.".to_string(),
            });
        }
        if orch.inbrowse_calls >= 5 && orch.inbrowse_fallback_rate > 0.15 {
            out.push(DiagnosticAlert {
                id: "inbrowse-fallback-spike".to_string(),
                component: "inbrowse".to_string(),
                severity: DiagnosticSeverity::Warning,
                title: format!(
                    "Inbrowse Playwright fallback rate {:.1}%",
                    orch.inbrowse_fallback_rate * 100.0
                ),
                detail: "Check local Inbrowse REST API (:9187) and document_extract capabilities."
                    .to_string(),
            });
        }
        if orch.hung_subprocess_interventions > 0 {
            out.push(DiagnosticAlert {
                id: "W9-hung-subprocess".to_string(),
                component: "orchestrator".to_string(),
                severity: DiagnosticSeverity::Warning,
                title: format!("{} hung subprocess intervention(s)", orch.hung_subprocess_interventions),
                detail: "Verification scripts exceeded command deadlines; ensure bounded per-command timeouts.".to_string(),
            });
        }
        if ovh.events_dropped > 0 {
            out.push(DiagnosticAlert {
                id: "inmetric-queue-drops".to_string(),
                component: "inmetric".to_string(),
                severity: DiagnosticSeverity::Warning,
                title: format!(
                    "Inmetric dropped {} events under backpressure",
                    ovh.events_dropped
                ),
                detail: "Increase EventBusConfig::queue_capacity or reduce flush_interval_ms."
                    .to_string(),
            });
        }
        out
    }

    fn build_component_health(
        mem: &crate::memory_metrics::MemoryMetricsSnapshot,
        sess: &crate::session_metrics::SessionMetricsSnapshot,
        orch: &crate::orchestration_metrics::OrchestrationMetricsSnapshot,
        aud: &crate::auditor_metrics::AuditorMetricsSnapshot,
        ovh: &crate::system_metrics::SelfOverheadSnapshot,
    ) -> Vec<ComponentHealth> {
        vec![
            ComponentHealth {
                name: "Inmem Memory".to_string(),
                status: if mem.max_rules_for_tokens > 1_500 {
                    "degraded"
                } else {
                    "healthy"
                }
                .to_string(),
                headline: format!(
                    "p50 {:.1}ms · R@hit {:.1}% · rules/for max {} tok · {:.0} MB",
                    mem.recall_latency.p50_ms(),
                    mem.recall_hit_rate * 100.0,
                    mem.max_rules_for_tokens,
                    mem.inmem_rss_mb
                ),
            },
            ComponentHealth {
                name: "Code Auditor".to_string(),
                status: if aud.timeout_rate > 0.05 {
                    "degraded"
                } else {
                    "healthy"
                }
                .to_string(),
                headline: format!(
                    "{} audits · {} pass · {} fail · {:.1}% timeout · {} cold",
                    aud.audits_total,
                    aud.audits_pass,
                    aud.audits_fail_with_repro + aud.audits_fail_no_repro,
                    aud.timeout_rate * 100.0,
                    aud.cold_audits_count
                ),
            },
            ComponentHealth {
                name: "Orchestrator & Manthan".to_string(),
                status: if orch.tier_escalations_blind > 0 {
                    "degraded"
                } else {
                    "healthy"
                }
                .to_string(),
                headline: format!(
                    "{} runs · {} snapshots · {} rollbacks · {} evidenced esc",
                    orch.runs_started,
                    orch.snapshots_taken,
                    orch.rollbacks_triggered,
                    orch.tier_escalations_evidenced
                ),
            },
            ComponentHealth {
                name: "Session Compaction".to_string(),
                status: "healthy".to_string(),
                headline: format!(
                    "{} handouts (avg {:.0} tok) · {} compactions · {} est tok saved",
                    sess.handouts_generated,
                    sess.avg_handout_tokens,
                    sess.compactions_completed,
                    sess.estimated_tokens_saved_by_compaction
                ),
            },
            ComponentHealth {
                name: "Inbrowse & Tools".to_string(),
                status: if orch.inbrowse_calls >= 5 && orch.inbrowse_fallback_rate > 0.15 {
                    "degraded"
                } else {
                    "healthy"
                }
                .to_string(),
                headline: format!(
                    "{} calls · {:.1}% Playwright fallback · {} tool errors",
                    orch.inbrowse_calls,
                    orch.inbrowse_fallback_rate * 100.0,
                    orch.tool_errors_total
                ),
            },
            ComponentHealth {
                name: "Security Guards".to_string(),
                status: if aud.guard_false_positives > 0 {
                    "degraded"
                } else {
                    "healthy"
                }
                .to_string(),
                headline: format!(
                    "{} checks · p95 {} µs · {} blocks · {} FP",
                    aud.guard_checks_total,
                    aud.guard_latency.p95_us,
                    aud.guard_blocks_total,
                    aud.guard_false_positives
                ),
            },
            ComponentHealth {
                name: "Inmetric Self-Overhead".to_string(),
                status: if ovh.events_dropped > 0 {
                    "degraded"
                } else {
                    "healthy"
                }
                .to_string(),
                headline: format!(
                    "CPU {:.1}% · RSS {:.1} MB · DB {:.1} KB · flush p95 {:.2}ms · {} drops",
                    ovh.process_cpu_percent,
                    ovh.process_rss_mb,
                    ovh.storage_bytes as f64 / 1024.0,
                    ovh.flush_latency.p95_ms(),
                    ovh.events_dropped
                ),
            },
        ]
    }
}
