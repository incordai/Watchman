// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Memory retrieval (`Inmem`), `rules/for` payload budget, embedder RAM mode,
//! and cold project registration metrics.

use serde::{Deserialize, Serialize};

use crate::aggregation::{LatencyRecorder, LatencySummary};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryMetricsSnapshot {
    pub recall_queries: u64,
    pub recall_hits: u64,
    pub recall_hit_rate: f64,
    pub temporal_queries: u64,
    pub temporal_hits: u64,
    pub temporal_accuracy: f64,
    pub recall_latency: LatencySummary,
    pub rerank_latency: LatencySummary,
    pub ingest_latency: LatencySummary,
    pub project_register_latency: LatencySummary,
    pub rules_for_calls: u64,
    pub max_rules_for_tokens: u64,
    pub avg_rules_for_tokens: f64,
    pub embedder_mode: String,
    pub inmem_rss_mb: f64,
}

pub struct MemoryMetrics {
    recall_queries: u64,
    recall_hits: u64,
    temporal_queries: u64,
    temporal_hits: u64,
    recall_lat: LatencyRecorder,
    rerank_lat: LatencyRecorder,
    ingest_lat: LatencyRecorder,
    project_reg_lat: LatencyRecorder,
    rules_for_calls: u64,
    rules_for_tokens_sum: u64,
    max_rules_for_tokens: u64,
    embedder_mode: String,
    inmem_rss_mb: f64,
}

impl Default for MemoryMetrics {
    fn default() -> Self {
        Self {
            recall_queries: 0,
            recall_hits: 0,
            temporal_queries: 0,
            temporal_hits: 0,
            recall_lat: LatencyRecorder::new(),
            rerank_lat: LatencyRecorder::new(),
            ingest_lat: LatencyRecorder::new(),
            project_reg_lat: LatencyRecorder::new(),
            rules_for_calls: 0,
            rules_for_tokens_sum: 0,
            max_rules_for_tokens: 0,
            embedder_mode: "unknown".to_string(),
            inmem_rss_mb: 0.0,
        }
    }
}

impl MemoryMetrics {
    pub fn record_recall(&mut self, latency_us: u64, hit: bool, reranked: bool, temporal: bool) {
        self.recall_queries += 1;
        if hit {
            self.recall_hits += 1;
        }
        if reranked {
            self.rerank_lat.record_us(latency_us);
        } else {
            self.recall_lat.record_us(latency_us);
        }
        if temporal {
            self.temporal_queries += 1;
            if hit {
                self.temporal_hits += 1;
            }
        }
    }

    pub fn record_ingest(&mut self, latency_us: u64) {
        self.ingest_lat.record_us(latency_us);
    }

    pub fn record_project_register(&mut self, latency_us: u64) {
        self.project_reg_lat.record_us(latency_us);
    }

    pub fn record_rules_for(&mut self, output_tokens: u64) {
        self.rules_for_calls += 1;
        self.rules_for_tokens_sum = self.rules_for_tokens_sum.saturating_add(output_tokens);
        self.max_rules_for_tokens = self.max_rules_for_tokens.max(output_tokens);
    }

    pub fn set_engine_footprint(&mut self, embedder_mode: impl Into<String>, rss_mb: f64) {
        self.embedder_mode = embedder_mode.into();
        if rss_mb.is_finite() && rss_mb >= 0.0 {
            self.inmem_rss_mb = (rss_mb * 100.0).round() / 100.0;
        }
    }

    pub fn snapshot(&self) -> MemoryMetricsSnapshot {
        let recall_hit_rate = if self.recall_queries == 0 {
            0.0
        } else {
            ((self.recall_hits as f64 / self.recall_queries as f64) * 10_000.0).round() / 10_000.0
        };
        let temporal_accuracy = if self.temporal_queries == 0 {
            0.0
        } else {
            ((self.temporal_hits as f64 / self.temporal_queries as f64) * 10_000.0).round()
                / 10_000.0
        };
        let avg_rules_for_tokens = if self.rules_for_calls == 0 {
            0.0
        } else {
            ((self.rules_for_tokens_sum as f64 / self.rules_for_calls as f64) * 10.0).round() / 10.0
        };
        MemoryMetricsSnapshot {
            recall_queries: self.recall_queries,
            recall_hits: self.recall_hits,
            recall_hit_rate,
            temporal_queries: self.temporal_queries,
            temporal_hits: self.temporal_hits,
            temporal_accuracy,
            recall_latency: self.recall_lat.summary(),
            rerank_latency: self.rerank_lat.summary(),
            ingest_latency: self.ingest_lat.summary(),
            project_register_latency: self.project_reg_lat.summary(),
            rules_for_calls: self.rules_for_calls,
            max_rules_for_tokens: self.max_rules_for_tokens,
            avg_rules_for_tokens,
            embedder_mode: self.embedder_mode.clone(),
            inmem_rss_mb: self.inmem_rss_mb,
        }
    }
}
