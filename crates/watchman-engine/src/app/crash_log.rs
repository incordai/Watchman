//! Persistent crash record store (`crash-log.json`, capped at 50 entries).

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::current_unix_ms;
use crate::providers::watchman_data_dir;

const FILE: &str = "crash-log.json";
const MAX_ENTRIES: usize = 50;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CrashEntry {
    pub at_ms: i64,
    pub pid: u32,
    pub version: String,
    pub message: String,
    pub location: String,
    #[serde(default)]
    pub backtrace: String,
}

fn crash_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(FILE))
}

pub fn load_crash_log() -> Vec<CrashEntry> {
    crash_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn record_crash(message: &str, location: &str) {
    if let Some(p) = crash_path() {
        record_crash_in(&p, message, location);
    }
}

pub(crate) fn record_crash_in(path: &Path, message: &str, location: &str) {
    let mut entries: Vec<CrashEntry> = fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let bt = std::backtrace::Backtrace::force_capture()
        .to_string()
        .chars()
        .take(8_000)
        .collect();
    entries.push(CrashEntry {
        at_ms: current_unix_ms(),
        pid: std::process::id(),
        version: env!("CARGO_PKG_VERSION").into(),
        message: message.chars().take(2_000).collect(),
        location: location.chars().take(500).collect(),
        backtrace: bt,
    });
    if entries.len() > MAX_ENTRIES {
        let drop_n = entries.len() - MAX_ENTRIES;
        entries.drain(0..drop_n);
    }
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(body) = serde_json::to_string_pretty(&entries) {
        let _ = fs::write(path, body);
    }
}

pub fn clear_crash_log() -> Result<(), String> {
    let p = crash_path().ok_or("Watchman data directory unavailable")?;
    if p.exists() {
        fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Installs a global panic hook that persists the panic message, location, and backtrace
/// to `crash-log.json` before delegating to the previous hook (`GAP-P1-11`).
pub fn install_crash_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let msg = info
            .payload()
            .downcast_ref::<&str>()
            .map(|s| (*s).to_string())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "panic".to_string());
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        record_crash(&msg, &loc);
        prev(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn caps_crash_log_entries() {
        let p = std::env::temp_dir()
            .join(format!("watchman-crash-test-{}.json", std::process::id()));
        let _ = fs::remove_file(&p);
        for i in 0..55 {
            record_crash_in(&p, &format!("boom {i}"), "src/main.rs:1");
        }
        let rows: Vec<CrashEntry> =
            serde_json::from_str(&fs::read_to_string(&p).unwrap()).unwrap();
        assert_eq!(rows.len(), MAX_ENTRIES);
        assert_eq!(rows.last().unwrap().message, "boom 54");
        let _ = fs::remove_file(&p);
    }
}
