// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! HdrHistogram latency aggregation and strict 3-tier measurement provenance separation.
//!
//! Ensures actual production measurements (`ActualMeasured`), modeled savings (`EstimatedSavings`),
//! and controlled comparative benchmarks (`ControlledBenchmark`) are NEVER conflated.

use chrono::{DateTime, Utc};
use hdrhistogram::Histogram;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Strict provenance tier separating real telemetry from estimates and controlled runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MeasurementTier {
    /// Directly observed during real Watchman usage (provider-reported tokens, real wall latency, real verdicts).
    ActualMeasured,
    /// Derived counterfactual estimate (e.g. estimated tokens saved vs eager MCP baseline).
    EstimatedSavings,
    /// Controlled comparative benchmark run (e.g. isolated Harbor / worktree A/B evaluation).
    ControlledBenchmark,
}

impl MeasurementTier {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ActualMeasured => "actual_measured",
            Self::EstimatedSavings => "estimated_savings",
            Self::ControlledBenchmark => "controlled_benchmark",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "estimated_savings" => Self::EstimatedSavings,
            "controlled_benchmark" => Self::ControlledBenchmark,
            _ => Self::ActualMeasured,
        }
    }
}

/// Top-level component / metric category tracked by Inmetric.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MetricKind {
    TokenUsage,
    Cost,
    MemoryRetrieval,
    SessionHandout,
    ContextCompaction,
    Orchestration,
    ToolExecution,
    AuditorOutcome,
    SecurityGuard,
    TaskCompletion,
    InmetricOverhead,
}

impl MetricKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TokenUsage => "token_usage",
            Self::Cost => "cost",
            Self::MemoryRetrieval => "memory_retrieval",
            Self::SessionHandout => "session_handout",
            Self::ContextCompaction => "context_compaction",
            Self::Orchestration => "orchestration",
            Self::ToolExecution => "tool_execution",
            Self::AuditorOutcome => "auditor_outcome",
            Self::SecurityGuard => "security_guard",
            Self::TaskCompletion => "task_completion",
            Self::InmetricOverhead => "inmetric_overhead",
        }
    }
}

/// One normalized telemetry event flowing through Inmetric's bounded event bus.
/// Never carries raw prompts, source code, credentials, or user paths.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetricEvent {
    pub id: String,
    pub timestamp: DateTime<Utc>,
    pub tier: MeasurementTier,
    pub kind: MetricKind,
    /// Component name (e.g. `"inmem"`, `"auditor"`, `"orchestrator"`, `"inbrowse"`, `"guard"`, `"insi"`).
    pub component: String,
    /// Operation name (e.g. `"recall"`, `"rules_for"`, `"audit_pass"`, `"pre_tool_guard"`).
    pub operation: String,
    /// Optional latency in microseconds (recorded into HdrHistogram).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_us: Option<u64>,
    /// Whether the operation succeeded.
    pub ok: bool,
    /// Optional numeric value (tokens, USD micro-dollars, bytes, count).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value_f64: Option<f64>,
    /// Safe categorical & numeric metadata (sanitized on ingest and strictly filtered on export).
    #[serde(default)]
    pub attributes: BTreeMap<String, serde_json::Value>,
}

impl MetricEvent {
    pub fn new(
        tier: MeasurementTier,
        kind: MetricKind,
        component: impl Into<String>,
        operation: impl Into<String>,
        ok: bool,
    ) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            timestamp: Utc::now(),
            tier,
            kind,
            component: component.into(),
            operation: operation.into(),
            latency_us: None,
            ok,
            value_f64: None,
            attributes: BTreeMap::new(),
        }
    }

    pub fn with_latency_us(mut self, us: u64) -> Self {
        self.latency_us = Some(us);
        self
    }

    pub fn with_latency_ms(mut self, ms: f64) -> Self {
        self.latency_us = Some((ms.max(0.0) * 1_000.0) as u64);
        self
    }

    pub fn with_value(mut self, val: f64) -> Self {
        if val.is_finite() {
            self.value_f64 = Some(val);
        }
        self
    }

    pub fn with_attr(mut self, key: impl Into<String>, val: serde_json::Value) -> Self {
        self.attributes.insert(key.into(), val);
        self
    }
}

/// Exact latency quantiles computed via `HdrHistogram` (microseconds + milliseconds).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct LatencySummary {
    pub count: u64,
    pub min_us: u64,
    pub p50_us: u64,
    pub p95_us: u64,
    pub p99_us: u64,
    pub max_us: u64,
    pub mean_us: f64,
}

impl LatencySummary {
    pub fn p50_ms(&self) -> f64 {
        self.p50_us as f64 / 1_000.0
    }

    pub fn p95_ms(&self) -> f64 {
        self.p95_us as f64 / 1_000.0
    }

    pub fn p99_ms(&self) -> f64 {
        self.p99_us as f64 / 1_000.0
    }
}

/// Bounded dynamic-range HdrHistogram recorder (1 µs to 24 hours, 3 significant digits).
pub struct LatencyRecorder {
    hist: Histogram<u64>,
}

impl Default for LatencyRecorder {
    fn default() -> Self {
        Self::new()
    }
}

impl LatencyRecorder {
    /// Maximum recordable value: 24 hours in microseconds.
    const MAX_US: u64 = 86_400_000_000;

    pub fn new() -> Self {
        let hist = Histogram::<u64>::new_with_bounds(1, Self::MAX_US, 3)
            .expect("valid static HdrHistogram bounds");
        Self { hist }
    }

    pub fn record_us(&mut self, us: u64) {
        let clamped = us.clamp(1, Self::MAX_US);
        let _ = self.hist.record(clamped);
    }

    pub fn summary(&self) -> LatencySummary {
        let count = self.hist.len();
        if count == 0 {
            return LatencySummary::default();
        }
        LatencySummary {
            count,
            min_us: self.hist.min(),
            p50_us: self.hist.value_at_quantile(0.50),
            p95_us: self.hist.value_at_quantile(0.95),
            p99_us: self.hist.value_at_quantile(0.99),
            max_us: self.hist.max(),
            mean_us: (self.hist.mean() * 100.0).round() / 100.0,
        }
    }

    pub fn reset(&mut self) {
        self.hist.reset();
    }
}

/// Multi-series HdrHistogram aggregator keyed by `(MeasurementTier, component_or_metric)`.
#[derive(Default)]
pub struct LatencyAggregator {
    series: BTreeMap<(MeasurementTier, String), LatencyRecorder>,
}

impl LatencyAggregator {
    pub fn record(&mut self, tier: MeasurementTier, key: impl Into<String>, latency_us: u64) {
        self.series
            .entry((tier, key.into()))
            .or_default()
            .record_us(latency_us);
    }

    pub fn summary_for(&self, tier: MeasurementTier, key: &str) -> LatencySummary {
        self.series
            .get(&(tier, key.to_string()))
            .map(LatencyRecorder::summary)
            .unwrap_or_default()
    }

    pub fn all_summaries(&self, tier: MeasurementTier) -> BTreeMap<String, LatencySummary> {
        self.series
            .iter()
            .filter(|((t, _), _)| *t == tier)
            .map(|((_, k), rec)| (k.clone(), rec.summary()))
            .collect()
    }
}
