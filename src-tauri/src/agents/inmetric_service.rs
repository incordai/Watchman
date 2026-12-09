// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Embedded Inmetric host service inside Watchman Desktop (`src-tauri`).
//!
//! Initializes Inmetric's local SQLite WAL store + bounded async event bus on
//! app startup, provides zero-overhead Rust helpers for existing Watchman hooks
//! (`orch_runs`, `inbrowse_service`, `session_events`), and exposes typed Tauri
//! commands for the **Watchman Insights** dashboard.

use std::sync::OnceLock;
use tauri::Manager;

use inmetric::aggregation::{MeasurementTier, MetricEvent, MetricKind};
use inmetric::api::{InmetricApi, InsightsSnapshot};
use inmetric::auditor_metrics::AuditVerdictKind;
use inmetric::collector::InmetricCollector;
use inmetric::event_bus::EventBusConfig;
use inmetric::exporter::SignedBenchmarkManifest;
use inmetric::outcome_verifier::TaskOutcomeStatus;
use inmetric::privacy::PrivacyConfig;
use inmetric::storage::StorageConfig;
use inmetric::token_tracker::{TokenAccountingMode, TokenUsageSample};

static GLOBAL_INMETRIC: OnceLock<InmetricApi> = OnceLock::new();

/// Initializes the process-wide embedded Inmetric engine in `<app_data_dir>/inmetric/metrics.sqlite`.
/// Fails open (logs error rather than crashing Watchman) if the directory is unwritable.
pub(crate) fn init(handle: &tauri::AppHandle) {
    let Ok(app_data) = handle.path().app_data_dir() else {
        return;
    };
    let db_path = app_data.join("inmetric").join("metrics.sqlite");
    let version = handle.package_info().version.to_string();
    let cfg = StorageConfig::in_path(db_path);
    // Enter Tauri's Tokio runtime context explicitly because `setup_app` runs on the synchronous
    // OS main thread (AppKit on macOS / Win32 on Windows).
    let _guard = tauri::async_runtime::handle().inner().enter();
    match InmetricCollector::start(cfg, EventBusConfig::default()) {
        Ok(collector) => {
            let _ = GLOBAL_INMETRIC.set(InmetricApi::new(collector, version));
            crate::app_log::line("inmetric.init", "embedded continuous benchmarking ready");
        }
        Err(e) => {
            crate::app_log::line("inmetric.init.error", &format!("{e}"));
        }
    }
}

/// Returns the live Inmetric API handle once initialized.
pub(crate) fn api() -> Option<&'static InmetricApi> {
    GLOBAL_INMETRIC.get()
}

/// Non-blocking production hook for Rust orchestration actions (`orch_runs.rs`).
pub(crate) fn record_orch_action(action_name: &str, latency_us: u64, ok: bool) {
    if let Some(a) = api() {
        let ev = MetricEvent::new(
            MeasurementTier::ActualMeasured,
            MetricKind::Orchestration,
            "orchestrator",
            action_name,
            ok,
        )
        .with_latency_us(latency_us);
        a.collector().emit(ev);
    }
}

/// Non-blocking production hook for Inbrowse / Watchman Browser calls.
#[allow(dead_code)]
pub(crate) fn record_inbrowse(fell_back_to_playwright: bool, latency_us: u64, ok: bool) {
    if let Some(a) = api() {
        a.collector()
            .record_inbrowse_execution(fell_back_to_playwright, latency_us, ok);
    }
}

#[derive(Debug, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FrontendMetricInput {
    TokenUsage {
        component: String,
        model: String,
        provider: String,
        #[serde(default)]
        tier: Option<String>,
        input_tokens: u64,
        cached_input_tokens: u64,
        output_tokens: u64,
        #[serde(default)]
        thinking_tokens: u64,
    },
    MemoryRecall {
        latency_us: u64,
        hit: bool,
        reranked: bool,
        temporal: bool,
    },
    RulesFor {
        output_tokens: u64,
        latency_us: u64,
    },
    SessionHandout {
        handout_tokens: u64,
        recovery_latency_us: u64,
    },
    Compaction {
        tokens_before: u64,
        tokens_after: u64,
    },
    OrchestrationEvent {
        event_kind: String,
    },
    InbrowseCall {
        fell_back_to_playwright: bool,
        latency_us: u64,
        ok: bool,
    },
    AuditOutcome {
        verdict: String,
        pairing_mode: String,
        cold_unanchored: bool,
        latency_us: u64,
    },
    SecurityGuard {
        blocked: bool,
        secret_leak: bool,
        false_positive: bool,
        latency_us: u64,
    },
    TaskOutcome {
        #[serde(default)]
        tier: Option<String>,
        status: String,
    },
}

/// Returns the live **Watchman Insights** snapshot (actual vs estimated vs controlled + diagnostics).
#[tauri::command]
pub fn inmetric_snapshot() -> Result<InsightsSnapshot, String> {
    api()
        .map(InmetricApi::insights_snapshot)
        .ok_or_else(|| "Inmetric is not initialized yet".to_string())
}

/// Reads Inmetric's local monitoring & external sharing privacy configuration.
#[tauri::command]
pub fn inmetric_privacy_get() -> Result<PrivacyConfig, String> {
    api()
        .map(InmetricApi::get_privacy_config)
        .ok_or_else(|| "Inmetric is not initialized yet".to_string())
}

/// Updates local monitoring toggle, retention days, or explicit external sharing consent.
#[tauri::command]
pub fn inmetric_privacy_set(config: PrivacyConfig) -> Result<PrivacyConfig, String> {
    let a = api().ok_or_else(|| "Inmetric is not initialized yet".to_string())?;
    a.update_privacy_config(config).map_err(|e| e.to_string())
}

/// Records a real production metric event from Watchman's frontend orchestrator/session hooks.
#[tauri::command]
pub fn inmetric_record_event(input: FrontendMetricInput) -> Result<bool, String> {
    let a = api().ok_or_else(|| "Inmetric is not initialized yet".to_string())?;
    let c = a.collector();
    match input {
        FrontendMetricInput::TokenUsage {
            component,
            model,
            provider,
            tier,
            input_tokens,
            cached_input_tokens,
            output_tokens,
            thinking_tokens,
        } => {
            let t = tier
                .as_deref()
                .map(MeasurementTier::parse)
                .unwrap_or(MeasurementTier::ActualMeasured);
            c.record_token_usage(
                &component,
                TokenUsageSample {
                    model,
                    provider,
                    tier: t,
                    input_tokens,
                    cached_input_tokens,
                    output_tokens,
                    thinking_tokens,
                    mode: TokenAccountingMode::Auto,
                },
            );
        }
        FrontendMetricInput::MemoryRecall {
            latency_us,
            hit,
            reranked,
            temporal,
        } => {
            c.record_memory_recall(
                MeasurementTier::ActualMeasured,
                latency_us,
                hit,
                reranked,
                temporal,
            );
        }
        FrontendMetricInput::RulesFor {
            output_tokens,
            latency_us,
        } => {
            c.record_rules_for(output_tokens, latency_us);
        }
        FrontendMetricInput::SessionHandout {
            handout_tokens,
            recovery_latency_us,
        } => {
            c.record_session_handout(handout_tokens, recovery_latency_us);
        }
        FrontendMetricInput::Compaction {
            tokens_before,
            tokens_after,
        } => {
            c.record_compaction(tokens_before, tokens_after);
        }
        FrontendMetricInput::OrchestrationEvent { event_kind } => {
            c.record_orchestration_event(&event_kind);
        }
        FrontendMetricInput::InbrowseCall {
            fell_back_to_playwright,
            latency_us,
            ok,
        } => {
            c.record_inbrowse_execution(fell_back_to_playwright, latency_us, ok);
        }
        FrontendMetricInput::AuditOutcome {
            verdict,
            pairing_mode,
            cold_unanchored,
            latency_us,
        } => {
            let v = match verdict.as_str() {
                "pass" => AuditVerdictKind::Pass,
                "fail_with_repro" => AuditVerdictKind::FailWithRepro,
                "fail_no_repro" => AuditVerdictKind::FailNoRepro,
                "uncertain_timeout" => AuditVerdictKind::UncertainTimeout,
                _ => AuditVerdictKind::UncertainParseError,
            };
            c.record_audit_outcome(
                MeasurementTier::ActualMeasured,
                v,
                &pairing_mode,
                cold_unanchored,
                latency_us,
            );
        }
        FrontendMetricInput::SecurityGuard {
            blocked,
            secret_leak,
            false_positive,
            latency_us,
        } => {
            c.record_security_guard(blocked, secret_leak, false_positive, latency_us);
        }
        FrontendMetricInput::TaskOutcome { tier, status } => {
            let t = tier
                .as_deref()
                .map(MeasurementTier::parse)
                .unwrap_or(MeasurementTier::ActualMeasured);
            let s = match status.as_str() {
                "verified_pass" => TaskOutcomeStatus::VerifiedPass,
                "verified_fail" => TaskOutcomeStatus::VerifiedFail,
                "rolled_back" => TaskOutcomeStatus::RolledBack,
                _ => TaskOutcomeStatus::UnverifiedClaim,
            };
            c.record_task_outcome(t, s);
        }
    }
    Ok(true)
}

/// Generates an Ed25519-signed anonymous aggregate manifest (consent-gated unless `preview_only` is true).
#[tauri::command]
pub fn inmetric_export_manifest(preview_only: bool) -> Result<SignedBenchmarkManifest, String> {
    let a = api().ok_or_else(|| "Inmetric is not initialized yet".to_string())?;
    a.export_manifest(preview_only).map_err(|e| e.to_string())
}

/// Runs retention pruning on local SQLite metric events.
#[tauri::command]
pub async fn inmetric_prune() -> Result<usize, String> {
    let a = api().ok_or_else(|| "Inmetric is not initialized yet".to_string())?;
    a.collector()
        .prune_retention()
        .await
        .map_err(|e| e.to_string())
}
