// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Orchestration, Manthan routing, pre-remediation snapshots, monotonic rollbacks,
//! circuit breakers, tool execution, and Inbrowse/Playwright fallback tracking.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::aggregation::{LatencyRecorder, LatencySummary};
use crate::privacy::sanitize_categorical_label;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrchestrationMetricsSnapshot {
    pub runs_started: u64,
    pub runs_completed: u64,
    pub delegations: u64,
    pub tier_escalations_evidenced: u64,
    pub tier_escalations_blind: u64,
    pub snapshots_taken: u64,
    pub rollbacks_triggered: u64,
    pub circuit_breakers_tripped: u64,
    pub hung_subprocess_interventions: u64,
    pub phase1_latency: LatencySummary,
    pub phase2_latency: LatencySummary,
    pub phase3_latency: LatencySummary,
    pub tool_calls_total: u64,
    pub tool_errors_total: u64,
    pub tool_latency_by_name: BTreeMap<String, LatencySummary>,
    pub inbrowse_calls: u64,
    pub inbrowse_playwright_fallbacks: u64,
    pub inbrowse_fallback_rate: f64,
}

pub struct OrchestrationMetrics {
    runs_started: u64,
    runs_completed: u64,
    delegations: u64,
    tier_escalations_evidenced: u64,
    tier_escalations_blind: u64,
    snapshots_taken: u64,
    rollbacks_triggered: u64,
    circuit_breakers_tripped: u64,
    hung_subprocess_interventions: u64,
    phase1_lat: LatencyRecorder,
    phase2_lat: LatencyRecorder,
    phase3_lat: LatencyRecorder,
    tool_calls_total: u64,
    tool_errors_total: u64,
    tool_lat: BTreeMap<String, LatencyRecorder>,
    inbrowse_calls: u64,
    inbrowse_playwright_fallbacks: u64,
}

impl Default for OrchestrationMetrics {
    fn default() -> Self {
        Self {
            runs_started: 0,
            runs_completed: 0,
            delegations: 0,
            tier_escalations_evidenced: 0,
            tier_escalations_blind: 0,
            snapshots_taken: 0,
            rollbacks_triggered: 0,
            circuit_breakers_tripped: 0,
            hung_subprocess_interventions: 0,
            phase1_lat: LatencyRecorder::new(),
            phase2_lat: LatencyRecorder::new(),
            phase3_lat: LatencyRecorder::new(),
            tool_calls_total: 0,
            tool_errors_total: 0,
            tool_lat: BTreeMap::new(),
            inbrowse_calls: 0,
            inbrowse_playwright_fallbacks: 0,
        }
    }
}

impl OrchestrationMetrics {
    pub fn record_run_started(&mut self) {
        self.runs_started += 1;
    }

    pub fn record_run_completed(&mut self) {
        self.runs_completed += 1;
    }

    pub fn record_delegation(&mut self) {
        self.delegations += 1;
    }

    pub fn record_escalation(&mut self, has_concrete_repro: bool) {
        if has_concrete_repro {
            self.tier_escalations_evidenced += 1;
        } else {
            self.tier_escalations_blind += 1;
        }
    }

    pub fn record_snapshot(&mut self) {
        self.snapshots_taken += 1;
    }

    pub fn record_rollback(&mut self) {
        self.rollbacks_triggered += 1;
    }

    pub fn record_circuit_breaker(&mut self) {
        self.circuit_breakers_tripped += 1;
    }

    pub fn record_hung_subprocess(&mut self) {
        self.hung_subprocess_interventions += 1;
    }

    pub fn record_phase_latency(&mut self, phase: u8, latency_us: u64) {
        match phase {
            1 => self.phase1_lat.record_us(latency_us),
            2 => self.phase2_lat.record_us(latency_us),
            3 => self.phase3_lat.record_us(latency_us),
            _ => {}
        }
    }

    pub fn record_tool_call(&mut self, tool_name: &str, latency_us: u64, ok: bool) {
        let key = sanitize_categorical_label(tool_name, 48);
        self.tool_calls_total += 1;
        if !ok {
            self.tool_errors_total += 1;
        }
        self.tool_lat.entry(key).or_default().record_us(latency_us);
    }

    pub fn record_inbrowse_call(&mut self, fell_back_to_playwright: bool, latency_us: u64, ok: bool) {
        self.inbrowse_calls += 1;
        if fell_back_to_playwright {
            self.inbrowse_playwright_fallbacks += 1;
        }
        self.record_tool_call("inbrowse", latency_us, ok);
    }

    pub fn snapshot(&self) -> OrchestrationMetricsSnapshot {
        let inbrowse_fallback_rate = if self.inbrowse_calls == 0 {
            0.0
        } else {
            ((self.inbrowse_playwright_fallbacks as f64 / self.inbrowse_calls as f64) * 10_000.0).round() / 10_000.0
        };
        OrchestrationMetricsSnapshot {
            runs_started: self.runs_started,
            runs_completed: self.runs_completed,
            delegations: self.delegations,
            tier_escalations_evidenced: self.tier_escalations_evidenced,
            tier_escalations_blind: self.tier_escalations_blind,
            snapshots_taken: self.snapshots_taken,
            rollbacks_triggered: self.rollbacks_triggered,
            circuit_breakers_tripped: self.circuit_breakers_tripped,
            hung_subprocess_interventions: self.hung_subprocess_interventions,
            phase1_latency: self.phase1_lat.summary(),
            phase2_latency: self.phase2_lat.summary(),
            phase3_latency: self.phase3_lat.summary(),
            tool_calls_total: self.tool_calls_total,
            tool_errors_total: self.tool_errors_total,
            tool_latency_by_name: self.tool_lat.iter().map(|(k, r)| (k.clone(), r.summary())).collect(),
            inbrowse_calls: self.inbrowse_calls,
            inbrowse_playwright_fallbacks: self.inbrowse_playwright_fallbacks,
            inbrowse_fallback_rate,
        }
    }
}
