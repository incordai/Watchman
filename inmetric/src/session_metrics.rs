// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Session handout generation, context compaction, and file re-read metrics.

use serde::{Deserialize, Serialize};

use crate::aggregation::{LatencyRecorder, LatencySummary};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionMetricsSnapshot {
    pub handouts_generated: u64,
    pub avg_handout_tokens: f64,
    pub handout_recovery_latency: LatencySummary,
    pub compactions_completed: u64,
    pub actual_tokens_before_compaction: u64,
    pub actual_tokens_after_compaction: u64,
    /// Estimated savings kept strictly separate from actual token totals.
    pub estimated_tokens_saved_by_compaction: u64,
    pub redundant_file_rereads: u64,
}

pub struct SessionMetrics {
    handouts_generated: u64,
    handout_tokens_sum: u64,
    handout_recovery_lat: LatencyRecorder,
    compactions_completed: u64,
    tokens_before_sum: u64,
    tokens_after_sum: u64,
    redundant_file_rereads: u64,
}

impl Default for SessionMetrics {
    fn default() -> Self {
        Self {
            handouts_generated: 0,
            handout_tokens_sum: 0,
            handout_recovery_lat: LatencyRecorder::new(),
            compactions_completed: 0,
            tokens_before_sum: 0,
            tokens_after_sum: 0,
            redundant_file_rereads: 0,
        }
    }
}

impl SessionMetrics {
    pub fn record_handout(&mut self, handout_tokens: u64, recovery_latency_us: u64) {
        self.handouts_generated += 1;
        self.handout_tokens_sum = self.handout_tokens_sum.saturating_add(handout_tokens);
        self.handout_recovery_lat.record_us(recovery_latency_us);
    }

    pub fn record_compaction(&mut self, tokens_before: u64, tokens_after: u64) {
        self.compactions_completed += 1;
        self.tokens_before_sum = self.tokens_before_sum.saturating_add(tokens_before);
        self.tokens_after_sum = self.tokens_after_sum.saturating_add(tokens_after);
    }

    pub fn record_redundant_reread(&mut self) {
        self.redundant_file_rereads += 1;
    }

    pub fn snapshot(&self) -> SessionMetricsSnapshot {
        let avg_handout_tokens = if self.handouts_generated == 0 {
            0.0
        } else {
            ((self.handout_tokens_sum as f64 / self.handouts_generated as f64) * 10.0).round() / 10.0
        };
        let estimated_tokens_saved_by_compaction = self.tokens_before_sum.saturating_sub(self.tokens_after_sum);
        SessionMetricsSnapshot {
            handouts_generated: self.handouts_generated,
            avg_handout_tokens,
            handout_recovery_latency: self.handout_recovery_lat.summary(),
            compactions_completed: self.compactions_completed,
            actual_tokens_before_compaction: self.tokens_before_sum,
            actual_tokens_after_compaction: self.tokens_after_sum,
            estimated_tokens_saved_by_compaction,
            redundant_file_rereads: self.redundant_file_rereads,
        }
    }
}
