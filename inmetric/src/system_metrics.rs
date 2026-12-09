// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Continuous self-overhead measurement for Inmetric using `sysinfo`.
//!
//! Measures Inmetric's own CPU %, host process RSS MB, SQLite storage bytes,
//! event bus queue drops, and batch write latency so monitoring never silently
//! degrades Watchman's performance.

use serde::{Deserialize, Serialize};
use sysinfo::{Pid, ProcessesToUpdate, System};

use crate::aggregation::{LatencyRecorder, LatencySummary};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SelfOverheadSnapshot {
    /// Current process CPU usage percentage reported by `sysinfo`.
    pub process_cpu_percent: f32,
    /// Current process Resident Set Size in MiB.
    pub process_rss_mb: f64,
    /// Total system memory in MiB (for low-RAM 8GB/16GB machine diagnostics).
    pub system_total_memory_mb: f64,
    /// Available system memory in MiB.
    pub system_available_memory_mb: f64,
    /// On-disk size of Inmetric's SQLite database (+ WAL) in bytes.
    pub storage_bytes: u64,
    /// Total events admitted into Inmetric's bounded async queue.
    pub events_enqueued: u64,
    /// Total events dropped due to bounded queue backpressure (target: 0).
    pub events_dropped: u64,
    /// Total SQLite batch flushes executed.
    pub batch_flushes: u64,
    /// Exact HdrHistogram distribution of Inmetric's own batch flush duration.
    pub flush_latency: LatencySummary,
    /// Exact HdrHistogram distribution of Inmetric's non-blocking `emit()` duration.
    pub emit_latency: LatencySummary,
}

pub struct SystemMetrics {
    sys: System,
    pid: Pid,
    storage_bytes: u64,
    events_enqueued: u64,
    events_dropped: u64,
    batch_flushes: u64,
    flush_lat: LatencyRecorder,
    emit_lat: LatencyRecorder,
}

impl Default for SystemMetrics {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemMetrics {
    pub fn new() -> Self {
        let mut sys = System::new();
        let pid = Pid::from_u32(std::process::id());
        sys.refresh_memory();
        sys.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
        Self {
            sys,
            pid,
            storage_bytes: 0,
            events_enqueued: 0,
            events_dropped: 0,
            batch_flushes: 0,
            flush_lat: LatencyRecorder::new(),
            emit_lat: LatencyRecorder::new(),
        }
    }

    pub fn record_emit(&mut self, elapsed_us: u64, accepted: bool) {
        if accepted {
            self.events_enqueued += 1;
        } else {
            self.events_dropped += 1;
        }
        self.emit_lat.record_us(elapsed_us);
    }

    pub fn record_flush(&mut self, elapsed_us: u64, storage_bytes: u64) {
        self.batch_flushes += 1;
        self.storage_bytes = storage_bytes;
        self.flush_lat.record_us(elapsed_us);
    }

    /// Samples current CPU, RSS, and system memory via `sysinfo`.
    pub fn sample_snapshot(&mut self, storage_bytes_override: Option<u64>) -> SelfOverheadSnapshot {
        self.sys.refresh_memory();
        self.sys
            .refresh_processes(ProcessesToUpdate::Some(&[self.pid]), true);
        if let Some(b) = storage_bytes_override {
            self.storage_bytes = b;
        }
        let (cpu, rss_mb) = self
            .sys
            .process(self.pid)
            .map(|p| {
                (
                    p.cpu_usage(),
                    (p.memory() as f64 / (1024.0 * 1024.0) * 100.0).round() / 100.0,
                )
            })
            .unwrap_or((0.0, 0.0));
        let total_mb = (self.sys.total_memory() as f64 / (1024.0 * 1024.0)).round();
        let avail_mb = (self.sys.available_memory() as f64 / (1024.0 * 1024.0)).round();

        SelfOverheadSnapshot {
            process_cpu_percent: (cpu * 100.0).round() / 100.0,
            process_rss_mb: rss_mb,
            system_total_memory_mb: total_mb,
            system_available_memory_mb: avail_mb,
            storage_bytes: self.storage_bytes,
            events_enqueued: self.events_enqueued,
            events_dropped: self.events_dropped,
            batch_flushes: self.batch_flushes,
            flush_latency: self.flush_lat.summary(),
            emit_latency: self.emit_lat.summary(),
        }
    }
}
