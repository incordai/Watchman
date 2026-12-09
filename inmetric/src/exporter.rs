// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Anonymous aggregate export and Ed25519-signed benchmark manifests for optional
//! opt-in submission to `incord.ai/benchmarks/`.
//!
//! Strict privacy firewall:
//! - Refuses export unless explicit user consent is granted (`PrivacyConfig::may_share_externally`).
//! - Exported `AnonymousAggregate` contains ONLY allowlisted aggregate counters, ratios,
//!   and HdrHistogram quantiles — ZERO source code, prompts, paths, project names, or credentials.
//! - Signs canonical JSON with Ed25519 (`ring`) + SHA-256 payload digest so public leaderboards
//!   can cryptographically verify manifest integrity.

use base64::Engine as _;
use chrono::{DateTime, Utc};
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::aggregation::LatencySummary;
use crate::collector::{InmetricCollector, InmetricError};
use crate::privacy::sanitize_categorical_label;
use crate::storage::{InmetricStorage, StorageConfig};

/// Strictly allowlisted anonymous aggregate payload (zero PII, zero paths, zero prompts/code).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnonymousAggregate {
    pub schema_version: String,
    pub watchman_version: String,
    pub os_family: String,
    pub anonymous_install_id: String,
    pub generated_at: DateTime<Utc>,
    /// Actual measured provider-reported totals (separated from estimates/controlled runs).
    pub actual_llm_calls: u64,
    pub actual_uncached_input_tokens: u64,
    pub actual_cached_input_tokens: u64,
    pub actual_output_tokens: u64,
    pub actual_cache_hit_ratio: f64,
    pub actual_cost_usd: f64,
    pub actual_verified_tasks_pass: u64,
    pub actual_verified_tasks_fail: u64,
    pub actual_tasks_per_usd: f64,
    /// Controlled benchmark totals kept strictly separate from live user activity.
    pub controlled_verified_tasks_pass: u64,
    pub controlled_verified_tasks_fail: u64,
    pub controlled_cost_usd: f64,
    pub controlled_tasks_per_usd: f64,
    /// Estimated counterfactual savings kept strictly separate from actual totals.
    pub estimated_compaction_tokens_saved: u64,
    /// Component performance quantiles (HdrHistogram).
    pub inmem_recall_latency: LatencySummary,
    pub inmem_recall_hit_rate: f64,
    pub inmem_temporal_accuracy: f64,
    pub auditor_timeout_rate: f64,
    pub auditor_cold_audits: u64,
    pub guard_latency: LatencySummary,
    pub guard_false_positives: u64,
    pub inbrowse_fallback_rate: f64,
    pub orchestration_rollbacks: u64,
    /// Self-overhead accountability.
    pub inmetric_rss_mb: f64,
    pub inmetric_storage_bytes: u64,
    pub inmetric_flush_latency: LatencySummary,
}

/// Cryptographically signed benchmark manifest suitable for optional submission to `incord.ai/benchmarks/`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SignedBenchmarkManifest {
    pub manifest_id: String,
    pub algorithm: String,
    pub payload_sha256: String,
    pub public_key_b64: String,
    pub signature_b64: String,
    pub aggregate: AnonymousAggregate,
}

impl SignedBenchmarkManifest {
    /// Cryptographically verifies both the SHA-256 payload digest and the Ed25519 signature.
    pub fn verify(&self) -> Result<bool, InmetricError> {
        let canonical = serde_json::to_vec(&self.aggregate)
            .map_err(|e| InmetricError::Signing(format!("serialize aggregate: {e}")))?;
        let digest = sha256_hex(&canonical);
        if digest != self.payload_sha256 {
            return Ok(false);
        }
        let pub_bytes = base64::engine::general_purpose::STANDARD
            .decode(&self.public_key_b64)
            .map_err(|e| InmetricError::Signing(format!("decode public key: {e}")))?;
        let sig_bytes = base64::engine::general_purpose::STANDARD
            .decode(&self.signature_b64)
            .map_err(|e| InmetricError::Signing(format!("decode signature: {e}")))?;
        let verifier = UnparsedPublicKey::new(&ED25519, pub_bytes);
        Ok(verifier.verify(&canonical, &sig_bytes).is_ok())
    }
}

/// Builds an anonymous aggregate from the collector's current snapshot.
/// Refuses unless explicit user consent is granted (`force_local_preview` allows inspecting locally without sharing).
pub fn build_anonymous_aggregate(
    collector: &InmetricCollector,
    watchman_version: &str,
    force_local_preview: bool,
) -> Result<AnonymousAggregate, InmetricError> {
    let snap = collector.snapshot();
    if !force_local_preview && !snap.privacy.may_share_externally() {
        return Err(InmetricError::ConsentRequired);
    }
    Ok(AnonymousAggregate {
        schema_version: "inmetric.aggregate.v1".to_string(),
        watchman_version: sanitize_categorical_label(watchman_version, 32),
        os_family: std::env::consts::OS.to_string(),
        anonymous_install_id: snap.privacy.consent.anonymous_install_id,
        generated_at: snap.generated_at,
        actual_llm_calls: snap.actual_tokens.total_calls,
        actual_uncached_input_tokens: snap.actual_tokens.total_uncached_input_tokens,
        actual_cached_input_tokens: snap.actual_tokens.total_cached_input_tokens,
        actual_output_tokens: snap.actual_tokens.total_output_tokens,
        actual_cache_hit_ratio: snap.actual_tokens.cache_hit_ratio,
        actual_cost_usd: snap.actual_costs.total_cost_usd,
        actual_verified_tasks_pass: snap.actual_outcomes.verified_pass,
        actual_verified_tasks_fail: snap.actual_outcomes.verified_fail,
        actual_tasks_per_usd: snap.actual_costs.tasks_per_usd,
        controlled_verified_tasks_pass: snap.controlled_outcomes.verified_pass,
        controlled_verified_tasks_fail: snap.controlled_outcomes.verified_fail,
        controlled_cost_usd: snap.controlled_costs.total_cost_usd,
        controlled_tasks_per_usd: snap.controlled_costs.tasks_per_usd,
        estimated_compaction_tokens_saved: snap.sessions.estimated_tokens_saved_by_compaction,
        inmem_recall_latency: snap.memory.recall_latency,
        inmem_recall_hit_rate: snap.memory.recall_hit_rate,
        inmem_temporal_accuracy: snap.memory.temporal_accuracy,
        auditor_timeout_rate: snap.auditor.timeout_rate,
        auditor_cold_audits: snap.auditor.cold_audits_count,
        guard_latency: snap.auditor.guard_latency,
        guard_false_positives: snap.auditor.guard_false_positives,
        inbrowse_fallback_rate: snap.orchestration.inbrowse_fallback_rate,
        orchestration_rollbacks: snap.orchestration.rollbacks_triggered,
        inmetric_rss_mb: snap.self_overhead.process_rss_mb,
        inmetric_storage_bytes: snap.self_overhead.storage_bytes,
        inmetric_flush_latency: snap.self_overhead.flush_latency,
    })
}

/// Generates an Ed25519-signed benchmark manifest and records it locally in SQLite.
/// Enforces explicit consent unless `force_local_preview` is true.
pub fn export_signed_manifest(
    collector: &InmetricCollector,
    watchman_version: &str,
    force_local_preview: bool,
) -> Result<SignedBenchmarkManifest, InmetricError> {
    let aggregate = build_anonymous_aggregate(collector, watchman_version, force_local_preview)?;
    let canonical = serde_json::to_vec(&aggregate)
        .map_err(|e| InmetricError::Signing(format!("serialize aggregate: {e}")))?;
    let payload_sha256 = sha256_hex(&canonical);

    let rng = SystemRandom::new();
    let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng)
        .map_err(|_| InmetricError::Signing("failed to generate Ed25519 keypair".to_string()))?;
    let keypair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref())
        .map_err(|_| InmetricError::Signing("failed to parse Ed25519 pkcs8".to_string()))?;
    let sig = keypair.sign(&canonical);

    let manifest = SignedBenchmarkManifest {
        manifest_id: uuid::Uuid::new_v4().to_string(),
        algorithm: "Ed25519+SHA256".to_string(),
        payload_sha256: payload_sha256.clone(),
        public_key_b64: base64::engine::general_purpose::STANDARD
            .encode(keypair.public_key().as_ref()),
        signature_b64: base64::engine::general_purpose::STANDARD.encode(sig.as_ref()),
        aggregate,
    };

    if let Ok(store) = InmetricStorage::open(&StorageConfig::in_path(collector.db_path())) {
        if let Ok(json) = serde_json::to_string(&manifest) {
            let _ = store.save_manifest(&manifest.manifest_id, &payload_sha256, &json);
        }
    }

    Ok(manifest)
}

fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}
