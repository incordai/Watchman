// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use inmetric::aggregation::MeasurementTier;
use inmetric::auditor_metrics::AuditVerdictKind;
use inmetric::collector::{InmetricCollector, InmetricError};
use inmetric::event_bus::EventBusConfig;
use inmetric::exporter::export_signed_manifest;
use inmetric::outcome_verifier::TaskOutcomeStatus;
use inmetric::privacy::{contains_sensitive_pattern, sanitize_categorical_label, PrivacyConfig};
use inmetric::storage::{InmetricStorage, StorageConfig};
use inmetric::token_tracker::{TokenAccountingMode, TokenUsageSample};

#[tokio::test]
async fn end_to_end_continuous_telemetry_separation_privacy_and_signing() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("inmetric.sqlite");
    let collector = InmetricCollector::start(
        StorageConfig::in_path(&db_path),
        EventBusConfig {
            queue_capacity: 128,
            batch_size: 4,
            flush_interval_ms: 100,
        },
    )
    .expect("start collector");

    // 1. Default privacy: local ON, external sharing OFF.
    let cfg = collector.privacy_config();
    assert!(cfg.local_monitoring_enabled);
    assert!(!cfg.external_sharing_enabled);
    assert!(!cfg.may_share_externally());

    // 2. W14 check: split uncached vs cached tokens (agy reports input_tokens separately from cache_read_tokens).
    let usd = collector.record_token_usage(
        "phase1_worker",
        TokenUsageSample {
            model: "gemini-4-neon-high".into(),
            provider: "agy".into(),
            tier: MeasurementTier::ActualMeasured,
            input_tokens: 100_000,
            cached_input_tokens: 1_200_000,
            output_tokens: 50_000,
            thinking_tokens: 25_000,
            mode: TokenAccountingMode::Auto,
        },
    );
    // 100k * $0.50/M ($0.05) + 1.2M * $0.05/M ($0.06) + 50k * $3.00/M ($0.15) = $0.26
    assert!((usd - 0.26).abs() < 1e-5, "expected $0.26, got {usd}");

    // 3. Controlled benchmark tier stays strictly separate from ActualMeasured.
    collector.record_token_usage(
        "harbor_trial",
        TokenUsageSample {
            model: "claude-opus-5-5-high".into(),
            provider: "agy".into(),
            tier: MeasurementTier::ControlledBenchmark,
            input_tokens: 50_000,
            cached_input_tokens: 100_000,
            output_tokens: 10_000,
            thinking_tokens: 0,
            mode: TokenAccountingMode::SplitUncached,
        },
    );
    collector.record_task_outcome(
        MeasurementTier::ActualMeasured,
        TaskOutcomeStatus::VerifiedPass,
    );
    collector.record_task_outcome(
        MeasurementTier::ControlledBenchmark,
        TaskOutcomeStatus::VerifiedFail,
    );

    // 4. Record domain metrics & trigger automatic diagnostics (rules bloat + timeout + blind escalation).
    collector.record_memory_recall(MeasurementTier::ActualMeasured, 12_500, true, false, true);
    collector.record_rules_for(11_414, 2_500);
    collector.record_session_handout(868, 44_500);
    collector.record_compaction(29_080, 8_710);
    collector.record_audit_outcome(
        MeasurementTier::ActualMeasured,
        AuditVerdictKind::UncertainTimeout,
        "same_vendor_tiered",
        true,
        480_000_000,
    );
    collector.record_orchestration_event("escalation_blind");
    collector.record_security_guard(true, true, false, 22);
    collector.record_inbrowse_execution(false, 85_000, true);

    collector.flush().await.expect("flush");
    let snap = collector.snapshot();

    // Verify strict tier separation.
    assert_eq!(snap.actual_tokens.total_calls, 1);
    assert_eq!(snap.actual_tokens.total_uncached_input_tokens, 100_000);
    assert_eq!(snap.actual_tokens.total_cached_input_tokens, 1_200_000);
    assert_eq!(snap.controlled_tokens.total_calls, 1);
    assert_eq!(snap.actual_outcomes.verified_pass, 1);
    assert_eq!(snap.controlled_outcomes.verified_fail, 1);
    assert_eq!(snap.sessions.estimated_tokens_saved_by_compaction, 20_370);

    // Verify automated bottleneck diagnostics caught W10, W4, W6.
    let alert_ids: Vec<&str> = snap.diagnostics.iter().map(|a| a.id.as_str()).collect();
    assert!(
        alert_ids.contains(&"W10-rules-bloat"),
        "missing W10 alert: {alert_ids:?}"
    );
    assert!(
        alert_ids.contains(&"W4-auditor-timeouts"),
        "missing W4 alert: {alert_ids:?}"
    );
    assert!(
        alert_ids.contains(&"W6-blind-escalation"),
        "missing W6 alert: {alert_ids:?}"
    );

    // Verify SQLite persistence + self-overhead measurement.
    let store = InmetricStorage::open(&StorageConfig::in_path(&db_path)).expect("reopen");
    assert!(store.event_count().unwrap() >= 8);
    assert!(snap.self_overhead.storage_bytes > 0);
    assert_eq!(snap.self_overhead.events_dropped, 0);

    // 5. External export MUST fail without explicit consent.
    let blocked = export_signed_manifest(&collector, "1.0.6", false);
    assert!(matches!(blocked, Err(InmetricError::ConsentRequired)));

    // 6. Grant explicit consent -> signed Ed25519 manifest verifies cleanly and contains zero PII/paths.
    let mut consented = PrivacyConfig::default();
    consented.grant_external_consent("2026-12-v1");
    collector
        .set_privacy_config(consented)
        .expect("save consent");

    let manifest = export_signed_manifest(&collector, "1.0.6", false).expect("signed export");
    assert!(manifest.verify().expect("verify"));
    let manifest_json = serde_json::to_string(&manifest).unwrap();
    assert!(!manifest_json.contains("C:\\"));
    assert!(!manifest_json.contains("D:\\"));

    // 7. User disable switch turns off local recording immediately.
    let mut disabled = collector.privacy_config();
    disabled.local_monitoring_enabled = false;
    collector.set_privacy_config(disabled).expect("disable");
    let usd_disabled = collector.record_token_usage(
        "disabled_test",
        TokenUsageSample {
            model: "gemini-4-neon-high".into(),
            provider: "agy".into(),
            tier: MeasurementTier::ActualMeasured,
            input_tokens: 10_000,
            cached_input_tokens: 0,
            output_tokens: 1_000,
            thinking_tokens: 0,
            mode: TokenAccountingMode::SplitUncached,
        },
    );
    assert_eq!(usd_disabled, 0.0);
    assert_eq!(collector.snapshot().actual_tokens.total_calls, 1);

    collector.shutdown().await;
}

#[test]
fn privacy_firewall_blocks_secrets_paths_prompts_and_emails() {
    assert!(contains_sensitive_pattern("sk-proj-1234567890"));
    assert!(contains_sensitive_pattern(
        "D:\\Projects\\watchman\\secret.rs"
    ));
    assert!(contains_sensitive_pattern("/Users/ravi/.ssh/id_ed25519"));
    assert!(contains_sensitive_pattern("ravi@incord.ai"));
    assert!(contains_sensitive_pattern("line 1\nline 2 prompt"));
    assert_eq!(
        sanitize_categorical_label("C:\\Users\\ravi\\app", 32),
        "redacted"
    );
    assert_eq!(
        sanitize_categorical_label("gemini-4-neon-high", 32),
        "gemini-4-neon-high"
    );
}

#[test]
fn starts_cleanly_from_non_tokio_sync_thread() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("sync_start.sqlite");
    // Must never panic when called from a synchronous OS GUI thread (e.g. macOS AppKit main thread).
    let collector =
        InmetricCollector::start(StorageConfig::in_path(&db_path), EventBusConfig::default())
            .expect("start collector without tokio reactor");
    collector.record_orchestration_event("snapshot");
    let snap = collector.snapshot();
    assert_eq!(snap.orchestration.snapshots_taken, 1);
}
