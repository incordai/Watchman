// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Optional background reads share a small set of blocking threads, so a burst
//! of them (every pane polling Git status, file listings after each agent tool
//! call) cannot occupy the runtime's whole blocking pool and starve the reads
//! the user is waiting on.
//!
//! Callers: `fs.rs` (list_project_files, git_diff_stats, git_diff_index,
//! git_diff_files, git_file_diff, git_history, git_commit_files,
//! git_commit_file_diff) and `checkpoint.rs` (session_checkpoint_file_diff).
//! User mutations (stage, commit, discard, push) keep their own
//! `tauri::async_runtime::spawn_blocking` path and never queue here.

use std::sync::{Arc, OnceLock};
use tokio::sync::Semaphore;

/// Reads that may run at once; the rest wait without holding a thread.
const READ_LIMIT: usize = 4;

/// Acquire before entering the blocking pool, so queued reads don't occupy
/// threads while they wait. The permit is released when the read finishes,
/// panics included.
pub(crate) async fn read<F, R>(work: F) -> Result<R, String>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    static LIMIT: OnceLock<Arc<Semaphore>> = OnceLock::new();
    let permit = LIMIT
        .get_or_init(|| Arc::new(Semaphore::new(READ_LIMIT)))
        .clone()
        .acquire_owned()
        .await
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        work()
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    #[test]
    fn concurrent_reads_never_exceed_the_shared_limit() {
        let running = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let finished = tauri::async_runtime::block_on(async {
            let handles: Vec<_> = (0..12)
                .map(|_| {
                    let running = running.clone();
                    let peak = peak.clone();
                    tauri::async_runtime::spawn(read(move || {
                        let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(now, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(40));
                        running.fetch_sub(1, Ordering::SeqCst);
                    }))
                })
                .collect();
            let mut finished = 0;
            for handle in handles {
                if handle.await.is_ok_and(|result| result.is_ok()) {
                    finished += 1;
                }
            }
            finished
        });
        assert_eq!(finished, 12);
        let peak = peak.load(Ordering::SeqCst);
        assert!(peak <= READ_LIMIT, "{peak} reads ran at once");
        assert!(peak > 1, "reads should still run in parallel");
    }

    #[test]
    fn a_panicking_read_returns_its_slot() {
        let outcomes = tauri::async_runtime::block_on(async {
            let mut outcomes = Vec::new();
            for _ in 0..(READ_LIMIT + 2) {
                outcomes.push(read(|| panic!("read failed")).await.is_err());
            }
            outcomes.push(read(|| 7).await == Ok(7));
            outcomes
        });
        assert!(outcomes.into_iter().all(|ok| ok));
    }
}
