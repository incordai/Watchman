// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! OpenTelemetry + `tracing` foundation bridge.
//!
//! Uses `opentelemetry` and `opentelemetry_sdk` in-process (`ManualReader` +
//! `SdkMeterProvider`, zero external collector, zero network egress) so Inmetric
//! rides on standard OTel instruments (`Counter`, `Histogram`) while emitting
//! structured `tracing` events into Watchman's existing diagnostic pipeline.

use std::sync::atomic::{AtomicUsize, Ordering};

use opentelemetry::metrics::{Counter, Histogram, Meter, MeterProvider as _};
use opentelemetry::KeyValue;
use opentelemetry_sdk::metrics::{ManualReader, SdkMeterProvider};

use crate::aggregation::MetricEvent;

/// In-process OpenTelemetry metric bridge + `tracing` hook.
pub struct TelemetryBridge {
    provider: SdkMeterProvider,
    events_counter: Counter<u64>,
    errors_counter: Counter<u64>,
    latency_histogram: Histogram<f64>,
    tokens_counter: Counter<u64>,
    recorded_points: AtomicUsize,
}

impl TelemetryBridge {
    /// Initializes an in-process OpenTelemetry `SdkMeterProvider` backed by a
    /// `ManualReader` — zero external collector or background network sockets.
    pub fn new(service_name: &'static str) -> Self {
        let reader = ManualReader::builder().build();
        let provider = SdkMeterProvider::builder().with_reader(reader).build();
        let meter: Meter = provider.meter(service_name);

        let events_counter = meter
            .u64_counter("watchman.inmetric.events")
            .with_description("Total metric events observed by Inmetric")
            .build();
        let errors_counter = meter
            .u64_counter("watchman.inmetric.errors")
            .with_description("Total failed operations observed by Inmetric")
            .build();
        let latency_histogram = meter
            .f64_histogram("watchman.inmetric.latency_ms")
            .with_unit("ms")
            .with_description("Operation latency in milliseconds")
            .build();
        let tokens_counter = meter
            .u64_counter("watchman.inmetric.tokens")
            .with_description("Provider-reported tokens across Watchman harnesses")
            .build();

        Self {
            provider,
            events_counter,
            errors_counter,
            latency_histogram,
            tokens_counter,
            recorded_points: AtomicUsize::new(0),
        }
    }

    /// Records a `MetricEvent` into OpenTelemetry instruments and emits a lightweight `tracing::debug!` event.
    pub fn record_event(&self, ev: &MetricEvent) {
        let attrs = [
            KeyValue::new("tier", ev.tier.as_str()),
            KeyValue::new("kind", ev.kind.as_str()),
            KeyValue::new("component", ev.component.clone()),
            KeyValue::new("operation", ev.operation.clone()),
        ];

        self.events_counter.add(1, &attrs);
        if !ev.ok {
            self.errors_counter.add(1, &attrs);
        }
        if let Some(us) = ev.latency_us {
            self.latency_histogram.record(us as f64 / 1_000.0, &attrs);
        }
        if let Some(total_tok) = ev
            .attributes
            .get("total_tokens")
            .and_then(serde_json::Value::as_u64)
        {
            self.tokens_counter.add(total_tok, &attrs);
        }
        self.recorded_points.fetch_add(1, Ordering::Relaxed);

        tracing::debug!(
            target: "inmetric",
            tier = ev.tier.as_str(),
            kind = ev.kind.as_str(),
            component = %ev.component,
            operation = %ev.operation,
            ok = ev.ok,
            latency_us = ev.latency_us.unwrap_or(0),
            "inmetric event recorded"
        );
    }

    /// Flushes the OpenTelemetry meter provider and returns recorded point count.
    pub fn flush_and_count_points(&self) -> usize {
        let _ = self.provider.force_flush();
        self.recorded_points.load(Ordering::Relaxed)
    }

    /// Graceful shutdown of the in-process OTel provider.
    pub fn shutdown(&self) {
        let _ = self.provider.shutdown();
    }
}

impl Default for TelemetryBridge {
    fn default() -> Self {
        Self::new("watchman-inmetric")
    }
}
