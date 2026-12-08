// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Verified task completion tracking — separates independently verified passes
//! from unverified self-claims and rolled-back attempts.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::aggregation::MeasurementTier;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskOutcomeStatus {
    /// Independent test / verifier command exited 0 with zero regressions.
    VerifiedPass,
    /// Independent test / verifier command failed.
    VerifiedFail,
    /// Agent claimed completion without an independent executable verification proof.
    UnverifiedClaim,
    /// Remediation regressed or timed out and was rolled back to the clean snapshot.
    RolledBack,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OutcomeSummary {
    pub total_tasks: u64,
    pub verified_pass: u64,
    pub verified_fail: u64,
    pub unverified_claims: u64,
    pub rolled_back: u64,
    /// `verified_pass / (verified_pass + verified_fail)` (excludes unverified claims!).
    pub verified_pass_rate: f64,
}

#[derive(Default)]
pub struct OutcomeVerifier {
    by_tier: BTreeMap<MeasurementTier, OutcomeSummary>,
}

impl OutcomeVerifier {
    pub fn record(&mut self, tier: MeasurementTier, status: TaskOutcomeStatus) {
        let entry = self.by_tier.entry(tier).or_default();
        entry.total_tasks += 1;
        match status {
            TaskOutcomeStatus::VerifiedPass => entry.verified_pass += 1,
            TaskOutcomeStatus::VerifiedFail => entry.verified_fail += 1,
            TaskOutcomeStatus::UnverifiedClaim => entry.unverified_claims += 1,
            TaskOutcomeStatus::RolledBack => entry.rolled_back += 1,
        }
        let verified_denom = entry.verified_pass + entry.verified_fail;
        entry.verified_pass_rate = if verified_denom == 0 {
            0.0
        } else {
            ((entry.verified_pass as f64 / verified_denom as f64) * 10_000.0).round() / 10_000.0
        };
    }

    pub fn snapshot(&self, tier: MeasurementTier) -> OutcomeSummary {
        self.by_tier.get(&tier).cloned().unwrap_or_default()
    }
}
