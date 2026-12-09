// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! **Inmetric** — lightweight native Rust continuous benchmarking engine embedded
//! directly into Watchman.
//!
//! Design pillars:
//! - Zero external runtime dependencies (no Docker, Python, external server, or extra LLM calls).
//! - Built on `tracing`, `tokio`, `opentelemetry`, `rusqlite`, `sysinfo`, `hdrhistogram`, and `ring`.
//! - Asynchronous bounded event bus with batched SQLite WAL writes and configurable retention.
//! - Strict provenance separation: `ActualMeasured` vs `EstimatedSavings` vs `ControlledBenchmark`.
//! - Privacy-by-design: local monitoring enabled by default (disableable), external sharing OFF
//!   until explicit consent, zero source code/prompts/credentials/paths in any exported manifest.
//! - Self-overhead accounting: continuously measures Inmetric's own CPU, RAM, storage, and flush latency.

pub mod aggregation;
pub mod api;
pub mod auditor_metrics;
pub mod collector;
pub mod cost_tracker;
pub mod event_bus;
pub mod exporter;
pub mod memory_metrics;
pub mod orchestration_metrics;
pub mod outcome_verifier;
pub mod privacy;
pub mod session_metrics;
pub mod storage;
pub mod system_metrics;
pub mod telemetry;
pub mod token_tracker;

pub use aggregation::{LatencySummary, MeasurementTier, MetricEvent, MetricKind};
pub use api::{
    ComponentHealth, DiagnosticAlert, DiagnosticSeverity, InmetricApi, InsightsSnapshot,
};
pub use collector::{InmetricCollector, InmetricError};
pub use exporter::{AnonymousAggregate, SignedBenchmarkManifest};
pub use privacy::{ConsentRecord, PrivacyConfig};
pub use storage::StorageConfig;
