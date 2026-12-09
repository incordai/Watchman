// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Asynchronous bounded event bus (`tokio::sync::mpsc`) with batch SQLite flushes.
//!
//! Never blocks Watchman's hot paths: callers enqueue via non-blocking `try_send`.
//! If the bounded channel fills under extreme burst load, events drop cleanly and
//! increment `events_dropped` in `SystemMetrics` rather than stalling the app.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};

use crate::aggregation::MetricEvent;
use crate::storage::InmetricStorage;
use crate::system_metrics::SystemMetrics;

/// Commands delivered over the bounded async channel to the background persistence worker.
enum BusMsg {
    Event(MetricEvent),
    Flush(oneshot::Sender<Result<usize, String>>),
    Prune {
        retention_days: u32,
        reply: oneshot::Sender<Result<usize, String>>,
    },
    Shutdown(oneshot::Sender<()>),
}

#[derive(Debug, Clone)]
pub struct EventBusConfig {
    /// Hard bound on queued events in memory (default: 4,096).
    pub queue_capacity: usize,
    /// Flush to SQLite once this many events accumulate (default: 64).
    pub batch_size: usize,
    /// Maximum wait before flushing a partial batch (default: 1,500 ms).
    pub flush_interval_ms: u64,
}

impl Default for EventBusConfig {
    fn default() -> Self {
        Self {
            queue_capacity: 4_096,
            batch_size: 64,
            flush_interval_ms: 1_500,
        }
    }
}

/// Handle to the non-blocking bounded event bus.
#[derive(Clone)]
pub struct EventBus {
    tx: mpsc::Sender<BusMsg>,
    system_metrics: Arc<Mutex<SystemMetrics>>,
}

impl EventBus {
    /// Spawns the background Tokio batch-writer task owning `storage`.
    pub fn spawn(
        mut storage: InmetricStorage,
        system_metrics: Arc<Mutex<SystemMetrics>>,
        cfg: EventBusConfig,
    ) -> Self {
        let cap = cfg.queue_capacity.max(16);
        let batch_size = cfg.batch_size.max(1);
        let flush_every = Duration::from_millis(cfg.flush_interval_ms.max(50));
        let (tx, mut rx) = mpsc::channel::<BusMsg>(cap);
        let sys_clone = Arc::clone(&system_metrics);

        let worker = async move {
            let mut buffer: Vec<MetricEvent> = Vec::with_capacity(batch_size);
            let mut ticker = tokio::time::interval(flush_every);
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

            let flush_now = |buf: &mut Vec<MetricEvent>,
                             store: &mut InmetricStorage,
                             sys: &Arc<Mutex<SystemMetrics>>|
             -> Result<usize, String> {
                if buf.is_empty() {
                    return Ok(0);
                }
                let t0 = Instant::now();
                let written = store.write_batch(buf).map_err(|e| e.to_string())?;
                buf.clear();
                let elapsed_us = t0.elapsed().as_micros() as u64;
                let bytes = store.storage_bytes();
                if let Ok(mut sm) = sys.lock() {
                    sm.record_flush(elapsed_us, bytes);
                }
                Ok(written)
            };

            loop {
                tokio::select! {
                    maybe_msg = rx.recv() => {
                        match maybe_msg {
                            Some(BusMsg::Event(ev)) => {
                                buffer.push(ev);
                                if buffer.len() >= batch_size {
                                    let _ = flush_now(&mut buffer, &mut storage, &sys_clone);
                                }
                            }
                            Some(BusMsg::Flush(reply)) => {
                                let res = flush_now(&mut buffer, &mut storage, &sys_clone);
                                let _ = reply.send(res);
                            }
                            Some(BusMsg::Prune { retention_days, reply }) => {
                                let _ = flush_now(&mut buffer, &mut storage, &sys_clone);
                                let res = storage.prune_older_than_days(retention_days).map_err(|e| e.to_string());
                                let _ = reply.send(res);
                            }
                            Some(BusMsg::Shutdown(reply)) => {
                                let _ = flush_now(&mut buffer, &mut storage, &sys_clone);
                                let _ = reply.send(());
                                break;
                            }
                            None => {
                                let _ = flush_now(&mut buffer, &mut storage, &sys_clone);
                                break;
                            }
                        }
                    }
                    _ = ticker.tick() => {
                        let _ = flush_now(&mut buffer, &mut storage, &sys_clone);
                    }
                }
            }
        };

        // Never panic if called from a synchronous GUI setup thread (e.g. macOS AppKit main thread
        // in Tauri `setup`) outside a Tokio runtime: use the current runtime when present, otherwise
        // drive the event bus on a dedicated lightweight current-thread Tokio runtime.
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(worker);
        } else {
            let _ = std::thread::Builder::new()
                .name("inmetric-bus".into())
                .spawn(move || {
                    if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                        .enable_time()
                        .build()
                    {
                        rt.block_on(worker);
                    }
                });
        }

        Self { tx, system_metrics }
    }

    /// Non-blocking enqueue. Returns `true` if queued, `false` if dropped due to full bounded queue.
    pub fn try_emit(&self, ev: MetricEvent) -> bool {
        let t0 = Instant::now();
        let accepted = self.tx.try_send(BusMsg::Event(ev)).is_ok();
        let elapsed_us = t0.elapsed().as_micros() as u64;
        if let Ok(mut sm) = self.system_metrics.lock() {
            sm.record_emit(elapsed_us, accepted);
        }
        accepted
    }

    /// Forces an immediate batch flush of all buffered events to SQLite.
    pub async fn flush(&self) -> Result<usize, String> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(BusMsg::Flush(reply_tx))
            .await
            .map_err(|_| "event bus closed".to_string())?;
        reply_rx
            .await
            .map_err(|_| "event bus dropped reply".to_string())?
    }

    /// Runs retention pruning on SQLite.
    pub async fn prune(&self, retention_days: u32) -> Result<usize, String> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send(BusMsg::Prune {
                retention_days,
                reply: reply_tx,
            })
            .await
            .map_err(|_| "event bus closed".to_string())?;
        reply_rx
            .await
            .map_err(|_| "event bus dropped reply".to_string())?
    }

    /// Drains remaining events and stops the background worker cleanly.
    pub async fn shutdown(&self) {
        let (reply_tx, reply_rx) = oneshot::channel();
        if self.tx.send(BusMsg::Shutdown(reply_tx)).await.is_ok() {
            let _ = reply_rx.await;
        }
    }
}
