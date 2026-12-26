//! Install/upgrade version stamp (`install-stamp.json`, matching `src-tauri/src/app/install_stamp.rs`).

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::current_unix_ms;
use crate::providers::watchman_data_dir;

const FILE: &str = "install-stamp.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallStamp {
    pub version: String,
    pub installed_at_ms: i64,
}

fn stamp_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(FILE))
}

pub fn read_install_stamp() -> Option<InstallStamp> {
    stamp_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
}

pub fn write_install_stamp(version: &str) -> Result<InstallStamp, String> {
    let p = stamp_path().ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let stamp = InstallStamp {
        version: version.to_string(),
        installed_at_ms: current_unix_ms(),
    };
    let body = serde_json::to_string_pretty(&stamp).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())?;
    Ok(stamp)
}

/// Returns `Some(previous_version)` when the running version differs from the stored stamp.
pub fn check_upgrade_stamp(current_version: &str) -> Option<String> {
    let prev = read_install_stamp()?;
    (prev.version != current_version).then_some(prev.version)
}
