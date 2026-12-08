// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Code Auditor outcomes, pairing mode telemetry (`same_vendor_tiered`, `cross_family`,
//! `same_model`), `Insi` verification proofs, and security guard enforcement metrics.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::aggregation::{LatencyRecorder, LatencySummary};
use crate::privacy::sanitize_categorical_label;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditVerdictKind {
    Pass,
    FailWithRepro,
    FailNoRepro,
    UncertainTimeout,
    UncertainParseError,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditorMetricsSnapshot {
    pub audits_total: u64,
    pub audits_pass: u64,
    pub audits_fail_with_repro: u64,
    pub audits_fail_no_repro: u64,
    pub audits_uncertain_timeout: u64,
    pub audits_uncertain_parse_error: u64,
    pub timeout_rate: f64,
    pub cold_audits_count: u64,
    pub by_pairing_mode: BTreeMap<String, u64>,
    pub audit_latency: LatencySummary,
    pub insi_runs_total: u64,
    pub insi_fail_before_pass_after: u64,
    pub guard_checks_total: u64,
    pub guard_blocks_total: u64,
    pub guard_false_positives: u64,
    pub guard_secret_leaks_blocked: u64,
    pub guard_latency: LatencySummary,
}

pub struct AuditorMetrics {
    audits_total: u64,
    audits_pass: u64,
    audits_fail_with_repro: u64,
    audits_fail_no_repro: u64,
    audits_uncertain_timeout: u64,
    audits_uncertain_parse_error: u64,
    cold_audits_count: u64,
    by_pairing_mode: BTreeMap<String, u64>,
    audit_lat: LatencyRecorder,
    insi_runs_total: u64,
    insi_fail_before_pass_after: u64,
    guard_checks_total: u64,
    guard_blocks_total: u64,
    guard_false_positives: u64,
    guard_secret_leaks_blocked: u64,
    guard_lat: LatencyRecorder,
}

impl Default for AuditorMetrics {
    fn default() -> Self {
        Self {
            audits_total: 0,
            audits_pass: 0,
            audits_fail_with_repro: 0,
            audits_fail_no_repro: 0,
            audits_uncertain_timeout: 0,
            audits_uncertain_parse_error: 0,
            cold_audits_count: 0,
            by_pairing_mode: BTreeMap::new(),
            audit_lat: LatencyRecorder::new(),
            insi_runs_total: 0,
            insi_fail_before_pass_after: 0,
            guard_checks_total: 0,
            guard_blocks_total: 0,
            guard_false_positives: 0,
            guard_secret_leaks_blocked: 0,
            guard_lat: LatencyRecorder::new(),
        }
    }
}

impl AuditorMetrics {
    pub fn record_audit(
        &mut self,
        verdict: AuditVerdictKind,
        pairing_mode: &str,
        cold_unanchored: bool,
        latency_us: u64,
    ) {
        self.audits_total += 1;
        match verdict {
            AuditVerdictKind::Pass => self.audits_pass += 1,
            AuditVerdictKind::FailWithRepro => self.audits_fail_with_repro += 1,
            AuditVerdictKind::FailNoRepro => self.audits_fail_no_repro += 1,
            AuditVerdictKind::UncertainTimeout => self.audits_uncertain_timeout += 1,
            AuditVerdictKind::UncertainParseError => self.audits_uncertain_parse_error += 1,
        }
        if cold_unanchored {
            self.cold_audits_count += 1;
        }
        let mode = sanitize_categorical_label(pairing_mode, 32);
        *self.by_pairing_mode.entry(mode).or_insert(0) += 1;
        self.audit_lat.record_us(latency_us);
    }

    pub fn record_insi_verification(&mut self, proved_fail_before_pass_after: bool) {
        self.insi_runs_total += 1;
        if proved_fail_before_pass_after {
            self.insi_fail_before_pass_after += 1;
        }
    }

    pub fn record_guard_check(&mut self, blocked: bool, secret_leak: bool, false_positive: bool, latency_us: u64) {
        self.guard_checks_total += 1;
        if blocked {
            self.guard_blocks_total += 1;
        }
        if secret_leak {
            self.guard_secret_leaks_blocked += 1;
        }
        if false_positive {
            self.guard_false_positives += 1;
        }
        self.guard_lat.record_us(latency_us);
    }

    pub fn snapshot(&self) -> AuditorMetricsSnapshot {
        let timeout_rate = if self.audits_total == 0 {
            0.0
        } else {
            ((self.audits_uncertain_timeout as f64 / self.audits_total as f64) * 10_000.0).round() / 10_000.0
        };
        AuditorMetricsSnapshot {
            audits_total: self.audits_total,
            audits_pass: self.audits_pass,
            audits_fail_with_repro: self.audits_fail_with_repro,
            audits_fail_no_repro: self.audits_fail_no_repro,
            audits_uncertain_timeout: self.audits_uncertain_timeout,
            audits_uncertain_parse_error: self.audits_uncertain_parse_error,
            timeout_rate,
            cold_audits_count: self.cold_audits_count,
            by_pairing_mode: self.by_pairing_mode.clone(),
            audit_latency: self.audit_lat.summary(),
            insi_runs_total: self.insi_runs_total,
            insi_fail_before_pass_after: self.insi_fail_before_pass_after,
            guard_checks_total: self.guard_checks_total,
            guard_blocks_total: self.guard_blocks_total,
            guard_false_positives: self.guard_false_positives,
            guard_secret_leaks_blocked: self.guard_secret_leaks_blocked,
            guard_latency: self.guard_lat.summary(),
        }
    }
}
