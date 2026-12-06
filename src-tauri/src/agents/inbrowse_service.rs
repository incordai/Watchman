// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Supervises the bundled Inbrowse headless browser REST/MCP HTTP service
//! (`127.0.0.1:9187`).
//!
//! At startup [`init`] starts `web-reader api --host 127.0.0.1 --port 9187`
//! in the background when nothing is already listening there. [`inbrowse_status`]
//! and [`inbrowse_ensure`] let the UI (including Settings › Services) check or
//! start the service on demand.

use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};

pub(crate) const DEFAULT_HOST: &str = "127.0.0.1";
pub(crate) const DEFAULT_PORT: u16 = 9187;
pub(crate) const DEFAULT_ORIGIN: &str = "http://127.0.0.1:9187";
const INBROWSE_BIN_ENV: &str = "INBROWSE_BIN";
const WEB_READER_BIN_ENV: &str = "WATCHMAN_WEB_READER_BIN";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InbrowseStatus {
    pub running: bool,
    pub origin: String,
    pub managed: bool,
    pub inbrowse_found: bool,
    pub error: Option<String>,
}

pub(crate) struct InbrowseHost {
    child: Mutex<Option<Child>>,
}

impl InbrowseHost {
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

fn health_body_is_inbrowse(body: &str) -> bool {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(body) else {
        return false;
    };
    val.get("ok").and_then(|v| v.as_bool()) == Some(true)
        && val.get("service").and_then(|v| v.as_str()) == Some("inbrowse")
}

pub(crate) fn health_ok() -> bool {
    let url = format!("{DEFAULT_ORIGIN}/health");
    let Ok(resp) = ureq::get(&url).timeout(Duration::from_millis(450)).call() else {
        return false;
    };
    if resp.status() != 200 {
        return false;
    }
    resp.into_string()
        .is_ok_and(|body| health_body_is_inbrowse(&body))
}

fn resolve_inbrowse_binary(app: &AppHandle) -> Option<PathBuf> {
    for key in [INBROWSE_BIN_ENV, WEB_READER_BIN_ENV] {
        if let Ok(raw) = std::env::var(key) {
            let p = PathBuf::from(raw.trim());
            if p.is_file() {
                return Some(p);
            }
        }
    }
    if let Some(wr) = crate::web_reader::reader_path(app) {
        return Some(wr);
    }
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    for name in if cfg!(windows) {
        ["web-reader.exe", "inbrowse.exe"]
    } else {
        ["web-reader", "inbrowse"]
    } {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Start `inbrowse api` (`web-reader api`) in the background if nothing is listening yet.
pub(crate) fn init(app: &AppHandle) {
    let handle = app.clone();
    thread::spawn(move || {
        let _ = ensure_running(&handle);
    });
}

pub(crate) fn ensure_running(app: &AppHandle) -> Result<InbrowseStatus, String> {
    if health_ok() {
        let managed = app
            .try_state::<InbrowseHost>()
            .and_then(|h| {
                h.child.lock().ok().map(|mut g| {
                    g.as_mut()
                        .is_some_and(|c| c.try_wait().ok().flatten().is_none())
                })
            })
            .unwrap_or(false);
        return Ok(InbrowseStatus {
            running: true,
            origin: DEFAULT_ORIGIN.to_string(),
            managed,
            inbrowse_found: resolve_inbrowse_binary(app).is_some(),
            error: None,
        });
    }

    let Some(bin) = resolve_inbrowse_binary(app) else {
        return Ok(InbrowseStatus {
            running: false,
            origin: DEFAULT_ORIGIN.to_string(),
            managed: false,
            inbrowse_found: false,
            error: Some("Inbrowse binary not found beside Watchman.".to_string()),
        });
    };

    let host = app.try_state::<InbrowseHost>();
    if let Some(state) = host.as_ref() {
        if let Ok(mut guard) = state.child.lock() {
            if let Some(existing) = guard.as_mut() {
                if existing.try_wait().ok().flatten().is_none() {
                    return Ok(InbrowseStatus {
                        running: health_ok(),
                        origin: DEFAULT_ORIGIN.to_string(),
                        managed: true,
                        inbrowse_found: true,
                        error: None,
                    });
                }
                *guard = None;
            }
        }
    }

    let inmem_origin = crate::runtime::engine::default_origin();
    let mut cmd = Command::new(&bin);
    cmd.args([
        "--stealth",
        "api",
        "--host",
        DEFAULT_HOST,
        "--port",
        &DEFAULT_PORT.to_string(),
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .env("INBROWSE_OCR_URL", &inmem_origin)
    .env("INBROWSE_ALLOW_PRIVATE_NETWORK", "1");
    if let Some(key) = crate::runtime::engine::engine_key() {
        if !key.trim().is_empty() {
            cmd.env("INBROWSE_OCR_KEY", key);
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

    for _ in 0..15 {
        if health_ok() {
            return Ok(InbrowseStatus {
                running: true,
                origin: DEFAULT_ORIGIN.to_string(),
                managed: true,
                inbrowse_found: true,
                error: None,
            });
        }
        thread::sleep(Duration::from_millis(150));
    }

    Ok(InbrowseStatus {
        running: false,
        origin: DEFAULT_ORIGIN.to_string(),
        managed: true,
        inbrowse_found: true,
        error: Some("Started Inbrowse API service, waiting for health check.".to_string()),
    })
}

#[tauri::command]
pub(crate) fn inbrowse_status(app: AppHandle) -> InbrowseStatus {
    let managed = app
        .try_state::<InbrowseHost>()
        .and_then(|h| {
            h.child.lock().ok().map(|mut g| {
                g.as_mut()
                    .is_some_and(|c| c.try_wait().ok().flatten().is_none())
            })
        })
        .unwrap_or(false);
    InbrowseStatus {
        running: health_ok(),
        origin: DEFAULT_ORIGIN.to_string(),
        managed,
        inbrowse_found: resolve_inbrowse_binary(&app).is_some(),
        error: None,
    }
}

#[tauri::command]
pub(crate) async fn inbrowse_ensure(app: AppHandle) -> Result<InbrowseStatus, String> {
    tauri::async_runtime::spawn_blocking(move || ensure_running(&app))
        .await
        .map_err(|e| format!("inbrowse_ensure join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_body_accepts_inbrowse_only() {
        assert!(health_body_is_inbrowse(
            r#"{"ok":true,"service":"inbrowse","tabs":0}"#
        ));
        assert!(!health_body_is_inbrowse(r#"{"ok":true,"service":"other"}"#));
        assert!(!health_body_is_inbrowse(
            r#"{"ok":false,"service":"inbrowse"}"#
        ));
        assert!(!health_body_is_inbrowse("not json"));
    }

    #[test]
    fn host_stop_is_idempotent_when_empty() {
        let host = InbrowseHost::new();
        host.stop();
        host.stop();
    }
}
