// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! What Watchman does, one line per event, in `watchman.log` in app data.
//!
//! The owner, 2026-10-25: "add correct logs at start-up and close, so it
//! records everything the engine or Watchman does". The engine had its own log;
//! Watchman had none, so a ring that never drew and a memory read that failed
//! left nothing to read afterwards. Each line is `time pid event detail`. The
//! app writes its start, its windows closing and its exit (`lib.rs`); the UI
//! writes its own events through `app_log` (`src/shared/appLog.ts`). Past
//! [`MAX_BYTES`] the file is moved to `watchman.log.1` and a new one begun.
//! Nothing leaves the machine. `crash_log.rs` keeps panics apart, with their
//! backtraces.

use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

const FILE: &str = "watchman.log";
const MAX_BYTES: u64 = 8 * 1024 * 1024;
/// The longest detail kept from one line, so one runaway caller cannot fill it.
const MAX_DETAIL: usize = 4_000;

static PATH: OnceLock<PathBuf> = OnceLock::new();
static LOCK: Mutex<()> = Mutex::new(());

/// Where the log goes, set once at setup.
pub fn install(dir: PathBuf) {
    let _ = PATH.set(dir.join(FILE));
}

#[cfg(test)]
thread_local! {
    /// A test's own log file: each test runs on its own thread, so none sees another's lines.
    pub(crate) static TEST_PATH: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

fn log_path() -> Option<PathBuf> {
    #[cfg(test)]
    {
        if let Some(path) = TEST_PATH.with(|p| p.borrow().clone()) {
            return Some(path);
        }
    }
    PATH.get().cloned()
}

/// Writes one line; a log that cannot be written never stops the app.
pub fn line(event: &str, detail: &str) {
    let Some(path) = log_path() else { return };
    let path = &path;
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if std::fs::metadata(path).is_ok_and(|m| m.len() > MAX_BYTES) {
        let rolled = path.with_extension("log.1");
        let _ = std::fs::remove_file(&rolled);
        let _ = std::fs::rename(path, &rolled);
    }
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    else {
        return;
    };
    let _ = writeln!(file, "{}", format_line(event, detail));
}

fn format_line(event: &str, detail: &str) -> String {
    let detail: String = detail.chars().take(MAX_DETAIL).collect();
    // One event, one line: a newline in a detail would start a false one.
    let flat = |s: &str| s.replace(['\r', '\n'], " ");
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64);
    format!(
        "{} pid={} {} {}",
        utc(ms),
        std::process::id(),
        flat(event),
        flat(&detail)
    )
}

/// `ms` since the epoch as `YYYY-MM-DDTHH:MM:SS.mmmZ`, the engine log's form.
fn utc(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3_600_000,
        rem / 60_000 % 60,
        rem / 1_000 % 60,
        rem % 1_000
    )
}

/// The UI's own events (`src/shared/appLog.ts`).
#[tauri::command]
pub fn app_log(event: String, detail: String) {
    line(&event, &detail);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_one_line_with_its_time_pid_and_event() {
        let l = format_line(
            "engine.fetch_failed",
            "GET /v1/memory/session/packet\nFailed to fetch",
        );
        assert!(!l.contains('\n'), "{l}");
        assert!(l.contains(&format!("pid={}", std::process::id())), "{l}");
        assert!(
            l.contains(" engine.fetch_failed GET /v1/memory/session/packet Failed to fetch"),
            "{l}"
        );
    }

    #[test]
    fn times_read_as_the_engine_log_writes_them() {
        assert_eq!(utc(0), "1970-01-01T00:00:00.000Z");
        // 2026-10-26T02:03:20.336Z, a line from the engine log.
        assert_eq!(utc(1_792_980_200_336), "2026-10-26T02:03:20.336Z");
        assert_eq!(utc(951_782_400_000), "2000-02-29T00:00:00.000Z");
    }

    #[test]
    fn a_runaway_detail_is_cut() {
        let l = format_line("e", &"x".repeat(MAX_DETAIL * 2));
        assert!(l.len() < MAX_DETAIL + 100, "{}", l.len());
    }
}
