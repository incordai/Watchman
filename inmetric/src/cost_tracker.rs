// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Transparent USD cost accounting separated by measurement tier (`ActualMeasured`,
//! `EstimatedSavings`, `ControlledBenchmark`).

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::aggregation::MeasurementTier;
use crate::privacy::sanitize_categorical_label;
use crate::token_tracker::TokenUsageSample;

/// Per-million token USD pricing `(uncached_input, cached_input, output)`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ModelRate {
    pub uncached_input_per_m: f64,
    pub cached_input_per_m: f64,
    pub output_per_m: f64,
}

impl ModelRate {
    pub fn compute_usd(self, uncached_in: u64, cached_in: u64, out: u64) -> f64 {
        let raw = (uncached_in as f64 / 1_000_000.0) * self.uncached_input_per_m
            + (cached_in as f64 / 1_000_000.0) * self.cached_input_per_m
            + (out as f64 / 1_000_000.0) * self.output_per_m;
        (raw * 1_000_000.0).round() / 1_000_000.0
    }
}

/// Default published list rates (overridable at runtime via `CostTracker::set_rate`).
pub fn default_rate_for_model(model: &str) -> ModelRate {
    let m = model.to_ascii_lowercase();
    if m.contains("hydrogen") || m.contains("haiku") || m.contains("-mini") || m.ends_with("mini") {
        ModelRate {
            uncached_input_per_m: 0.15,
            cached_input_per_m: 0.015,
            output_per_m: 0.60,
        }
    } else if m.contains("neon") || m.contains("flash") {
        ModelRate {
            uncached_input_per_m: 0.50,
            cached_input_per_m: 0.05,
            output_per_m: 3.00,
        }
    } else if m.contains("carbon") || m.contains("gemini-2.5-pro") || m.contains("terra") {
        ModelRate {
            uncached_input_per_m: 2.00,
            cached_input_per_m: 0.20,
            output_per_m: 12.00,
        }
    } else if m.contains("opus") {
        ModelRate {
            uncached_input_per_m: 5.00,
            cached_input_per_m: 0.50,
            output_per_m: 25.00,
        }
    } else if m.contains("sonnet") {
        ModelRate {
            uncached_input_per_m: 3.00,
            cached_input_per_m: 0.30,
            output_per_m: 15.00,
        }
    } else {
        ModelRate {
            uncached_input_per_m: 2.00,
            cached_input_per_m: 0.20,
            output_per_m: 12.00,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CostSummary {
    pub total_cost_usd: f64,
    pub by_model_usd: BTreeMap<String, f64>,
    pub by_component_usd: BTreeMap<String, f64>,
    pub verified_tasks_completed: u64,
    /// `verified_tasks_completed / total_cost_usd` (0.0 when no cost recorded).
    pub tasks_per_usd: f64,
}

#[derive(Default)]
pub struct CostTracker {
    custom_rates: BTreeMap<String, ModelRate>,
    by_tier_model: BTreeMap<MeasurementTier, BTreeMap<String, f64>>,
    by_tier_component: BTreeMap<MeasurementTier, BTreeMap<String, f64>>,
    verified_tasks: BTreeMap<MeasurementTier, u64>,
}

impl CostTracker {
    pub fn set_rate(&mut self, model: impl Into<String>, rate: ModelRate) {
        self.custom_rates
            .insert(model.into().to_ascii_lowercase(), rate);
    }

    pub fn rate_for(&self, model: &str) -> ModelRate {
        self.custom_rates
            .get(&model.to_ascii_lowercase())
            .copied()
            .unwrap_or_else(|| default_rate_for_model(model))
    }

    /// Computes and records USD cost from a provider-reported `TokenUsageSample` (W14-safe!).
    pub fn record_token_sample(&mut self, component: &str, sample: &TokenUsageSample) -> f64 {
        let (uncached, cached, _) = sample.normalized_input();
        let usd = self
            .rate_for(&sample.model)
            .compute_usd(uncached, cached, sample.output_tokens);
        self.record_explicit_cost(sample.tier, component, &sample.model, usd);
        usd
    }

    pub fn record_explicit_cost(
        &mut self,
        tier: MeasurementTier,
        component: &str,
        model: &str,
        usd: f64,
    ) {
        if !usd.is_finite() || usd < 0.0 {
            return;
        }
        let m = sanitize_categorical_label(model, 64);
        let c = sanitize_categorical_label(component, 48);
        *self
            .by_tier_model
            .entry(tier)
            .or_default()
            .entry(m)
            .or_insert(0.0) += usd;
        *self
            .by_tier_component
            .entry(tier)
            .or_default()
            .entry(c)
            .or_insert(0.0) += usd;
    }

    pub fn record_verified_task_completion(&mut self, tier: MeasurementTier) {
        *self.verified_tasks.entry(tier).or_insert(0) += 1;
    }

    pub fn snapshot(&self, tier: MeasurementTier) -> CostSummary {
        let by_model_usd: BTreeMap<String, f64> = self
            .by_tier_model
            .get(&tier)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|(k, v)| (k, (v * 1_000_000.0).round() / 1_000_000.0))
            .collect();
        let by_component_usd: BTreeMap<String, f64> = self
            .by_tier_component
            .get(&tier)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .map(|(k, v)| (k, (v * 1_000_000.0).round() / 1_000_000.0))
            .collect();
        let total: f64 = by_model_usd.values().sum();
        let total_cost_usd = (total * 1_000_000.0).round() / 1_000_000.0;
        let verified_tasks_completed = self.verified_tasks.get(&tier).copied().unwrap_or(0);
        let tasks_per_usd = if total_cost_usd > 0.0 {
            ((verified_tasks_completed as f64 / total_cost_usd) * 100.0).round() / 100.0
        } else {
            0.0
        };
        CostSummary {
            total_cost_usd,
            by_model_usd,
            by_component_usd,
            verified_tasks_completed,
            tasks_per_usd,
        }
    }
}
