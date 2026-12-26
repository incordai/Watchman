//! Host environment diagnostics (`app/host_env.rs` pure-Rust port).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};

use crate::providers::{HARNESS_DEFS, inspect_cli_binary, watchman_data_dir};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostEnvReport {
    pub os: String,
    pub arch: String,
    pub pid: u32,
    pub version: String,
    pub data_dir: Option<String>,
    pub installed_clis: Vec<String>,
}

pub fn inspect_host_env() -> HostEnvReport {
    let installed_clis = HARNESS_DEFS
        .iter()
        .filter(|h| inspect_cli_binary(h.id, None).available)
        .map(|h| h.id.to_string())
        .collect();
    HostEnvReport {
        os: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        pid: std::process::id(),
        version: env!("CARGO_PKG_VERSION").into(),
        data_dir: watchman_data_dir().map(|p| p.to_string_lossy().into_owned()),
        installed_clis,
    }
}
