// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Typed API surface exposed to Watchman Desktop (Tauri commands → Watchman Insights)
//! and local HTTP endpoints.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::auditor_metrics::AuditorMetricsSnapshot;
use crate::collector::{InmetricCollector, InmetricError};
use crate::cost_tracker::CostSummary;
use crate::exporter::{export_signed_manifest, SignedBenchmarkManifest};
use crate::memory_metrics::MemoryMetricsSnapshot;
use crate::orchestration_metrics::OrchestrationMetricsSnapshot;
use crate::outcome_verifier::OutcomeSummary;
use crate::privacy::PrivacyConfig;
use crate::session_metrics::SessionMetricsSnapshot;
use crate::system_metrics::SelfOverheadSnapshot;
use crate::token_tracker::TokenTrackerSnapshot;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiagnosticSeverity {
    Info,
    Warning,
    Critical,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticAlert {
    pub id: String,
    pub component: String,
    pub severity: DiagnosticSeverity,
    pub title: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ComponentHealth {
    pub name: String,
    pub status: String,
    pub headline: String,
}

/// Complete Watchman Insights payload consumed by the local private UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InsightsSnapshot {
    pub generated_at: DateTime<Utc>,
    pub privacy: PrivacyConfig,
    /// Tier 1: Actual provider-reported usage during normal Watchman activity.
    pub actual_tokens: TokenTrackerSnapshot,
    pub actual_costs: CostSummary,
    pub actual_outcomes: OutcomeSummary,
    /// Tier 3: Controlled comparative benchmark runs (strictly separated).
    pub controlled_tokens: TokenTrackerSnapshot,
    pub controlled_costs: CostSummary,
    pub controlled_outcomes: OutcomeSummary,
    /// Per-subsystem telemetry (Tier 2 estimated savings are explicitly named fields).
    pub memory: MemoryMetricsSnapshot,
    pub sessions: SessionMetricsSnapshot,
    pub orchestration: OrchestrationMetricsSnapshot,
    pub auditor: AuditorMetricsSnapshot,
    pub self_overhead: SelfOverheadSnapshot,
    pub otel_exported_batches: usize,
    pub components: Vec<ComponentHealth>,
    pub diagnostics: Vec<DiagnosticAlert>,
}

/// Thin API adapter wrapping `InmetricCollector` for Tauri / HTTP handlers.
#[derive(Clone)]
pub struct InmetricApi {
    collector: InmetricCollector,
    watchman_version: String,
}

impl InmetricApi {
    pub fn new(collector: InmetricCollector, watchman_version: impl Into<String>) -> Self {
        Self {
            collector,
            watchman_version: watchman_version.into(),
        }
    }

    pub fn collector(&self) -> &InmetricCollector {
        &self.collector
    }

    pub fn insights_snapshot(&self) -> InsightsSnapshot {
        self.collector.snapshot()
    }

    pub fn get_privacy_config(&self) -> PrivacyConfig {
        self.collector.privacy_config()
    }

    pub fn update_privacy_config(
        &self,
        cfg: PrivacyConfig,
    ) -> Result<PrivacyConfig, InmetricError> {
        self.collector.set_privacy_config(cfg.clone())?;
        Ok(cfg)
    }

    pub fn export_manifest(
        &self,
        preview_only: bool,
    ) -> Result<SignedBenchmarkManifest, InmetricError> {
        export_signed_manifest(&self.collector, &self.watchman_version, preview_only)
    }
}
