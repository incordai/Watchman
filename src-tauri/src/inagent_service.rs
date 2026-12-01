// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Supervises the bundled Inagent Personal Assistant HTTP service
//! (`127.0.0.1:9186`).
//!
//! At startup [`init`] starts `inagent serve --addr 127.0.0.1:9186 --inmem <origin>`
//! in the background when nothing is already listening there. [`inagent_status`]
//! and [`inagent_ensure`] let the UI (including Settings › Services) check or
//! start the service on demand.

use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};

pub(crate) const DEFAULT_ADDR: &str = "127.0.0.1:9186";
pub(crate) const DEFAULT_ORIGIN: &str = "http://127.0.0.1:9186";
const INAGENT_BIN_ENV: &str = "INAGENT_BIN";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InagentStatus {
    pub running: bool,
    pub origin: String,
    pub managed: bool,
    pub inagent_found: bool,
    pub error: Option<String>,
}

pub(crate) struct InagentHost {
    child: Mutex<Option<Child>>,
}

impl InagentHost {
    pub(crate) fn new() -> Self {
        Self {
            child: Mutex::new(None),
        }
    }

    pub(crate) fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

pub(crate) fn health_ok() -> bool {
    let url = format!("{DEFAULT_ORIGIN}/health");
    ureq::get(&url)
        .timeout(Duration::from_millis(450))
        .call()
        .is_ok_and(|r| r.status() == 200)
}

fn exe_name() -> &'static str {
    if cfg!(windows) {
        "inagent.exe"
    } else {
        "inagent"
    }
}

/// The Inagent binary to start: the override variable (a developer's build),
/// else the binary Watchman ships beside itself (`externalBin`).
fn resolve_inagent_binary() -> Option<PathBuf> {
    if let Ok(raw) = std::env::var(INAGENT_BIN_ENV) {
        let p = PathBuf::from(raw.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let direct = std::env::current_exe().ok()?.parent()?.join(exe_name());
    direct.is_file().then_some(direct)
}

/// Start `inagent serve` in the background if nothing is listening yet.
pub(crate) fn init(app: &AppHandle) {
    let handle = app.clone();
    thread::spawn(move || {
        let _ = ensure_running(&handle);
    });
}

pub(crate) fn ensure_running(app: &AppHandle) -> Result<InagentStatus, String> {
    if health_ok() {
        return Ok(InagentStatus {
            running: true,
            origin: DEFAULT_ORIGIN.to_string(),
            managed: false,
            inagent_found: resolve_inagent_binary().is_some(),
            error: None,
        });
    }

    let Some(bin) = resolve_inagent_binary() else {
        return Ok(InagentStatus {
            running: false,
            origin: DEFAULT_ORIGIN.to_string(),
            managed: false,
            inagent_found: false,
            error: Some("Inagent binary not found beside Watchman.".to_string()),
        });
    };

    let host = app.try_state::<InagentHost>();
    if let Some(state) = host.as_ref() {
        if let Ok(mut guard) = state.child.lock() {
            if let Some(existing) = guard.as_mut() {
                if existing.try_wait().ok().flatten().is_none() {
                    return Ok(InagentStatus {
                        running: health_ok(),
                        origin: DEFAULT_ORIGIN.to_string(),
                        managed: true,
                        inagent_found: true,
                        error: None,
                    });
                }
                *guard = None;
            }
        }
    }

    let inmem_origin = crate::runtime::engine::default_origin();
    let mut cmd = Command::new(&bin);
    cmd.args(["serve", "--addr", DEFAULT_ADDR, "--inmem", &inmem_origin])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(key) = crate::runtime::engine::engine_key() {
        if !key.trim().is_empty() {
            cmd.env("INMEM_API_KEY", key);
        }
    }
    crate::hide_window_console(&mut cmd);

    let child = cmd
        .spawn()
        .map_err(|e| format!("could not start {}: {e}", bin.display()))?;
    if let Some(state) = host {
        if let Ok(mut guard) = state.child.lock() {
            *guard = Some(child);
        }
    }

    for _ in 0..10 {
        if health_ok() {
            return Ok(InagentStatus {
                running: true,
                origin: DEFAULT_ORIGIN.to_string(),
                managed: true,
                inagent_found: true,
                error: None,
            });
        }
        thread::sleep(Duration::from_millis(150));
    }

    Ok(InagentStatus {
        running: false,
        origin: DEFAULT_ORIGIN.to_string(),
        managed: true,
        inagent_found: true,
        error: Some("Started Inagent service, waiting for health check.".to_string()),
    })
}

#[tauri::command]
pub(crate) fn inagent_status(app: AppHandle) -> InagentStatus {
    let managed = app
        .try_state::<InagentHost>()
        .and_then(|s| s.child.lock().ok().map(|g| g.is_some()))
        .unwrap_or(false);
    InagentStatus {
        running: health_ok(),
        origin: DEFAULT_ORIGIN.to_string(),
        managed,
        inagent_found: resolve_inagent_binary().is_some(),
        error: None,
    }
}

#[tauri::command]
pub(crate) async fn inagent_ensure(app: AppHandle) -> Result<InagentStatus, String> {
    tauri::async_runtime::spawn_blocking(move || ensure_running(&app))
        .await
        .map_err(|e| format!("inagent_ensure: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_origin_matches_default_addr() {
        assert_eq!(DEFAULT_ORIGIN, format!("http://{DEFAULT_ADDR}"));
        assert!(exe_name().starts_with("inagent"));
    }
}
