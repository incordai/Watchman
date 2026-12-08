// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Provider-reported token accounting with explicit split vs inclusive cache handling.
//!
//! Fixes the `agy` / Anthropic cache-subtraction bug (W14): some CLIs (`agy`, Anthropic)
//! report `input_tokens` as *uncached* input separately from `cache_read_tokens`, whereas
//! others (OpenAI) report `input_tokens` as total inclusive of cached tokens.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use crate::aggregation::MeasurementTier;
use crate::privacy::sanitize_categorical_label;

/// How a provider reports `input_tokens` relative to `cached_input_tokens`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TokenAccountingMode {
    /// `input_tokens` is ALREADY uncached input (e.g. `agy` stream-json, Anthropic Messages API).
    SplitUncached,
    /// `input_tokens` includes `cached_input_tokens` (e.g. OpenAI Responses API).
    InclusiveTotal,
    /// Auto-detect: if `cached_input_tokens > input_tokens`, treat as `SplitUncached`, else `InclusiveTotal`.
    Auto,
}

impl Default for TokenAccountingMode {
    fn default() -> Self {
        Self::Auto
    }
}

/// One provider-reported token usage observation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TokenUsageSample {
    pub model: String,
    pub provider: String,
    pub tier: MeasurementTier,
    pub input_tokens: u64,
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    #[serde(default)]
    pub thinking_tokens: u64,
    #[serde(default)]
    pub mode: TokenAccountingMode,
}

impl TokenUsageSample {
    /// Returns `(uncached_input_tokens, cached_input_tokens, total_input_tokens)`.
    pub fn normalized_input(&self) -> (u64, u64, u64) {
        let split = match self.mode {
            TokenAccountingMode::SplitUncached => true,
            TokenAccountingMode::InclusiveTotal => false,
            TokenAccountingMode::Auto => {
                let p = self.provider.to_ascii_lowercase();
                p.contains("agy")
                    || p.contains("antigravity")
                    || p.contains("claude")
                    || p.contains("anthropic")
                    || self.cached_input_tokens > self.input_tokens
            }
        };
        if split {
            let total = self.input_tokens.saturating_add(self.cached_input_tokens);
            (self.input_tokens, self.cached_input_tokens, total)
        } else {
            let uncached = self.input_tokens.saturating_sub(self.cached_input_tokens);
            (uncached, self.cached_input_tokens, self.input_tokens)
        }
    }

    pub fn total_tokens(&self) -> u64 {
        let (_, _, total_in) = self.normalized_input();
        total_in.saturating_add(self.output_tokens)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ModelTokenSummary {
    pub calls: u64,
    pub uncached_input_tokens: u64,
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    pub thinking_tokens: u64,
}

impl ModelTokenSummary {
    pub fn total_input_tokens(&self) -> u64 {
        self.uncached_input_tokens.saturating_add(self.cached_input_tokens)
    }

    pub fn cache_hit_ratio(&self) -> f64 {
        let total_in = self.total_input_tokens();
        if total_in == 0 {
            0.0
        } else {
            self.cached_input_tokens as f64 / total_in as f64
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TokenTrackerSnapshot {
    pub total_calls: u64,
    pub total_uncached_input_tokens: u64,
    pub total_cached_input_tokens: u64,
    pub total_output_tokens: u64,
    pub total_thinking_tokens: u64,
    pub cache_hit_ratio: f64,
    pub by_model: BTreeMap<String, ModelTokenSummary>,
}

/// Aggregates provider-reported tokens cleanly separated by `MeasurementTier`.
#[derive(Default)]
pub struct TokenTracker {
    by_tier: BTreeMap<MeasurementTier, BTreeMap<String, ModelTokenSummary>>,
}

impl TokenTracker {
    pub fn record(&mut self, sample: &TokenUsageSample) {
        let (uncached, cached, _) = sample.normalized_input();
        let model_key = sanitize_categorical_label(&sample.model, 64);
        let entry = self
            .by_tier
            .entry(sample.tier)
            .or_default()
            .entry(model_key)
            .or_default();
        entry.calls += 1;
        entry.uncached_input_tokens = entry.uncached_input_tokens.saturating_add(uncached);
        entry.cached_input_tokens = entry.cached_input_tokens.saturating_add(cached);
        entry.output_tokens = entry.output_tokens.saturating_add(sample.output_tokens);
        entry.thinking_tokens = entry.thinking_tokens.saturating_add(sample.thinking_tokens);
    }

    pub fn snapshot(&self, tier: MeasurementTier) -> TokenTrackerSnapshot {
        let by_model = self.by_tier.get(&tier).cloned().unwrap_or_default();
        let mut snap = TokenTrackerSnapshot {
            by_model,
            ..Default::default()
        };
        for m in snap.by_model.values() {
            snap.total_calls += m.calls;
            snap.total_uncached_input_tokens += m.uncached_input_tokens;
            snap.total_cached_input_tokens += m.cached_input_tokens;
            snap.total_output_tokens += m.output_tokens;
            snap.total_thinking_tokens += m.thinking_tokens;
        }
        let total_in = snap.total_uncached_input_tokens + snap.total_cached_input_tokens;
        snap.cache_hit_ratio = if total_in == 0 {
            0.0
        } else {
            ((snap.total_cached_input_tokens as f64 / total_in as f64) * 10_000.0).round() / 10_000.0
        };
        snap
    }
}
