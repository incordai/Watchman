// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Supervises the bundled Incu desktop computer-use HTTP service
//! (`127.0.0.1:9189`) on demand so Uma (voice + chat) can drive apps, open
//! websites/social compose pages, manage clipboard, and organize user folders
//! with zero MCP overhead.

use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

pub(crate) const DEFAULT_ADDR: &str = "127.0.0.1:9189";
pub(crate) const DEFAULT_ORIGIN: &str = "http://127.0.0.1:9189";
const INCU_BIN_ENV: &str = "INCU_BIN";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IncuStatus {
    pub running: bool,
    pub origin: String,
    pub managed: bool,
    pub incu_found: bool,
    pub error: Option<String>,
}

pub(crate) struct IncuHost {
    child: Mutex<Option<Child>>,
}

impl IncuHost {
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

fn health_body_is_incu(body: &str) -> bool {
    let Ok(val) = serde_json::from_str::<Value>(body) else {
        return false;
    };
    val.get("ok").and_then(Value::as_bool) == Some(true)
        && val.get("service").and_then(Value::as_str) == Some("incu")
        && val.get("stopped").and_then(Value::as_bool) != Some(true)
}

pub(crate) fn health_ok() -> bool {
    let url = format!("{DEFAULT_ORIGIN}/v1/health");
    let Ok(resp) = ureq::get(&url).timeout(Duration::from_millis(450)).call() else {
        return false;
    };
    if resp.status() != 200 {
        return false;
    }
    resp.into_string()
        .is_ok_and(|body| health_body_is_incu(&body))
}

fn resolve_incu_binary(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(raw) = std::env::var(INCU_BIN_ENV) {
        let p = PathBuf::from(raw.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let name = if cfg!(windows) { "incu.exe" } else { "incu" };
    if let Ok(dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
        .ok_or(())
    {
        #[cfg(target_os = "macos")]
        {
            // Prefer the dedicated LSBackgroundOnly helper bundle inside
            // Watchman.app/Contents/Helpers/ so LaunchServices never registers
            // a duplicate "Watchman" Dock icon when incu connects to WindowServer.
            if let Some(contents_dir) = dir.parent() {
                let bundled_helper = contents_dir
                    .join("Helpers")
                    .join("IncuHelper.app")
                    .join("Contents")
                    .join("MacOS")
                    .join(name);
                if bundled_helper.is_file() {
                    return Some(bundled_helper);
                }
            }
        }
        let beside = dir.join(name);
        if beside.is_file() {
            return Some(beside);
        }
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        for sub in ["", "binaries"] {
            let candidate = if sub.is_empty() {
                res_dir.join(name)
            } else {
                res_dir.join(sub).join(name)
            };
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
const INCU_HELPER_INFO_PLIST: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>incu</string>
  <key>CFBundleIdentifier</key>
  <string>ai.incord.watchman.incu-helper</string>
  <key>CFBundleName</key>
  <string>IncuHelper</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSBackgroundOnly</key>
  <true/>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
"#;

/// Returns true when `path` is directly inside a foreground macOS `.app`'s
/// `Contents/MacOS/` directory (excluding our own `IncuHelper.app`).
#[cfg(any(target_os = "macos", test))]
fn is_inside_foreground_macos_app_bundle(path: &std::path::Path) -> bool {
    let Some(macos_dir) = path.parent() else {
        return false;
    };
    if macos_dir.file_name().and_then(|s| s.to_str()) != Some("MacOS") {
        return false;
    }
    let Some(contents_dir) = macos_dir.parent() else {
        return false;
    };
    if contents_dir.file_name().and_then(|s| s.to_str()) != Some("Contents") {
        return false;
    }
    let Some(app_dir) = contents_dir.parent() else {
        return false;
    };
    let app_name = app_dir.file_name().and_then(|s| s.to_str()).unwrap_or("");
    app_name.ends_with(".app") && !app_name.eq_ignore_ascii_case("IncuHelper.app")
}

/// On macOS, spawning `incu` directly from `Watchman.app/Contents/MacOS/incu`
/// causes LaunchServices to bind the process to `Watchman.app/Contents/Info.plist`
/// (a foreground GUI bundle) and immediately add a duplicate "Watchman" icon to
/// the Dock + `recent-apps`. Running `incu` from a dedicated `LSBackgroundOnly`
/// `IncuHelper.app` bundle eliminates the duplicate Dock icon completely while
/// preserving Accessibility and Input Monitoring permissions.
#[cfg(target_os = "macos")]
fn prepare_launch_binary(bin: &std::path::Path) -> PathBuf {
    use std::os::unix::fs::PermissionsExt as _;

    if !is_inside_foreground_macos_app_bundle(bin) {
        return bin.to_path_buf();
    }
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return bin.to_path_buf();
    };
    let helper_contents = home
        .join(".incord")
        .join("bin")
        .join("IncuHelper.app")
        .join("Contents");
    let helper_macos = helper_contents.join("MacOS");
    let helper_bin = helper_macos.join("incu");
    let helper_plist = helper_contents.join("Info.plist");

    if std::fs::create_dir_all(&helper_macos).is_err() {
        return bin.to_path_buf();
    }
    let plist_needs_write = std::fs::read_to_string(&helper_plist)
        .map(|existing| existing != INCU_HELPER_INFO_PLIST)
        .unwrap_or(true);
    if plist_needs_write && std::fs::write(&helper_plist, INCU_HELPER_INFO_PLIST).is_err() {
        return bin.to_path_buf();
    }

    let bin_needs_copy = match (std::fs::metadata(bin), std::fs::metadata(&helper_bin)) {
        (Ok(src), Ok(dst)) => src.len() != dst.len() || src.modified().ok() != dst.modified().ok(),
        _ => true,
    };
    if bin_needs_copy {
        // Copy to a fresh temp path and atomically rename so Apple Silicon's
        // kernel code-signature vnode cache never invalidates a mutated binary.
        let tmp_bin = helper_macos.join(format!("incu.tmp.{}", std::process::id()));
        if std::fs::copy(bin, &tmp_bin).is_err() {
            let _ = std::fs::remove_file(&tmp_bin);
            return bin.to_path_buf();
        }
        let _ = std::fs::set_permissions(&tmp_bin, std::fs::Permissions::from_mode(0o755));
        if std::fs::rename(&tmp_bin, &helper_bin).is_err() {
            let _ = std::fs::remove_file(&tmp_bin);
            return bin.to_path_buf();
        }
    }
    helper_bin
}

#[cfg(not(target_os = "macos"))]
fn prepare_launch_binary(bin: &std::path::Path) -> PathBuf {
    bin.to_path_buf()
}

pub(crate) fn ensure_running(app: &AppHandle) -> Result<IncuStatus, String> {
    if health_ok() {
        let managed = app
            .try_state::<IncuHost>()
            .and_then(|h| {
                h.child.lock().ok().map(|mut g| {
                    g.as_mut()
                        .is_some_and(|c| c.try_wait().ok().flatten().is_none())
                })
            })
            .unwrap_or(false);
        return Ok(IncuStatus {
            running: true,
            origin: DEFAULT_ORIGIN.to_string(),
            managed,
            incu_found: resolve_incu_binary(app).is_some(),
            error: None,
        });
    }

    let Some(bin) = resolve_incu_binary(app) else {
        return Ok(IncuStatus {
            running: false,
            origin: DEFAULT_ORIGIN.to_string(),
            managed: false,
            incu_found: false,
            error: Some("Incu computer-use binary not found beside Watchman.".to_string()),
        });
    };

    let host = app.try_state::<IncuHost>();
    if let Some(state) = host.as_ref() {
        if let Ok(mut guard) = state.child.lock() {
            if let Some(existing) = guard.as_mut() {
                if existing.try_wait().ok().flatten().is_none() {
                    return Ok(IncuStatus {
                        running: health_ok(),
                        origin: DEFAULT_ORIGIN.to_string(),
                        managed: true,
                        incu_found: true,
                        error: None,
                    });
                }
                *guard = None;
            }
        }
    }

    let log_path = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(|h| PathBuf::from(h).join(".incord").join("incu.log"));
    let stderr_cfg = log_path
        .as_ref()
        .and_then(|p| {
            if let Some(parent) = p.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            std::fs::OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(p)
                .ok()
        })
        .map(Stdio::from)
        .unwrap_or_else(Stdio::null);

    let launch_bin = prepare_launch_binary(&bin);
    let mut cmd = Command::new(&launch_bin);
    cmd.args(["http", "--addr", DEFAULT_ADDR])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(stderr_cfg);
    if let Some((endpoint, token)) = crate::control::issue_incu_operator_grant(app) {
        cmd.env("WATCHMAN_CONTROL_ENDPOINT", endpoint)
            .env("WATCHMAN_CONTROL_TOKEN", token);
    }
    crate::hide_window_console(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("could not start {}: {e}", launch_bin.display()))?;

    let mut exited_early: Option<String> = None;
    for _ in 0..25 {
        if health_ok() {
            if let Some(state) = host {
                if let Ok(mut guard) = state.child.lock() {
                    *guard = Some(child);
                }
            }
            return Ok(IncuStatus {
                running: true,
                origin: DEFAULT_ORIGIN.to_string(),
                managed: true,
                incu_found: true,
                error: None,
            });
        }
        if let Ok(Some(status)) = child.try_wait() {
            let detail = log_path
                .as_ref()
                .and_then(|p| std::fs::read_to_string(p).ok())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("exited with {status}"));
            exited_early = Some(detail);
            break;
        }
        thread::sleep(Duration::from_millis(120));
    }

    if let Some(detail) = exited_early {
        return Ok(IncuStatus {
            running: false,
            origin: DEFAULT_ORIGIN.to_string(),
            managed: false,
            incu_found: true,
            error: Some(format!("Incu computer-use stopped on startup: {detail}")),
        });
    }

    if let Some(state) = host {
        if let Ok(mut guard) = state.child.lock() {
            *guard = Some(child);
        }
    }

    Ok(IncuStatus {
        running: false,
        origin: DEFAULT_ORIGIN.to_string(),
        managed: true,
        incu_found: true,
        error: Some("Started Incu computer-use service, waiting for health check.".to_string()),
    })
}

pub(crate) fn call_incu_http(tool: &str, arguments: Value) -> Result<Value, String> {
    let url = format!("{DEFAULT_ORIGIN}/v1/call");
    let body = json!({ "tool": tool, "arguments": arguments }).to_string();
    match ureq::post(&url)
        .timeout(Duration::from_secs(30))
        .set("Content-Type", "application/json")
        .send_string(&body)
    {
        Ok(resp) => {
            let txt = resp
                .into_string()
                .map_err(|e| format!("failed reading incu response: {e}"))?;
            serde_json::from_str::<Value>(&txt)
                .map_err(|e| format!("invalid incu JSON response: {e}"))
        }
        Err(ureq::Error::Status(code, resp)) => {
            let txt = resp.into_string().unwrap_or_default();
            Err(format!("incu HTTP {code}: {txt}"))
        }
        Err(e) => Err(format!("incu request failed: {e}")),
    }
}

#[tauri::command]
pub(crate) fn incu_status(app: AppHandle) -> IncuStatus {
    let managed = app
        .try_state::<IncuHost>()
        .and_then(|h| {
            h.child.lock().ok().map(|mut g| {
                g.as_mut()
                    .is_some_and(|c| c.try_wait().ok().flatten().is_none())
            })
        })
        .unwrap_or(false);
    IncuStatus {
        running: health_ok(),
        origin: DEFAULT_ORIGIN.to_string(),
        managed,
        incu_found: resolve_incu_binary(&app).is_some(),
        error: None,
    }
}

#[tauri::command]
pub(crate) async fn incu_ensure(app: AppHandle) -> Result<IncuStatus, String> {
    tauri::async_runtime::spawn_blocking(move || ensure_running(&app))
        .await
        .map_err(|e| format!("incu_ensure join error: {e}"))?
}

#[tauri::command]
pub(crate) async fn incu_call(
    app: AppHandle,
    tool: String,
    arguments: Value,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let status = ensure_running(&app)?;
        if !status.running {
            return Err(status
                .error
                .unwrap_or_else(|| "Incu computer-use service is not running.".to_string()));
        }
        call_incu_http(tool.trim(), arguments)
    })
    .await
    .map_err(|e| format!("incu_call join error: {e}"))?
}

pub(crate) fn get_incu_http(path: &str) -> Result<Value, String> {
    let url = format!("{DEFAULT_ORIGIN}{path}");
    match ureq::get(&url).timeout(Duration::from_secs(10)).call() {
        Ok(resp) => {
            let txt = resp
                .into_string()
                .map_err(|e| format!("failed reading incu response: {e}"))?;
            serde_json::from_str::<Value>(&txt)
                .map_err(|e| format!("invalid incu JSON response: {e}"))
        }
        Err(ureq::Error::Status(code, resp)) => {
            let txt = resp.into_string().unwrap_or_default();
            Err(format!("incu HTTP {code}: {txt}"))
        }
        Err(e) => Err(format!("incu request failed: {e}")),
    }
}

pub(crate) fn post_incu_http(path: &str, body: Value) -> Result<Value, String> {
    let url = format!("{DEFAULT_ORIGIN}{path}");
    let encoded = body.to_string();
    match ureq::post(&url)
        .timeout(Duration::from_secs(10))
        .set("Content-Type", "application/json")
        .send_string(&encoded)
    {
        Ok(resp) => {
            let txt = resp
                .into_string()
                .map_err(|e| format!("failed reading incu response: {e}"))?;
            serde_json::from_str::<Value>(&txt)
                .map_err(|e| format!("invalid incu JSON response: {e}"))
        }
        Err(ureq::Error::Status(code, resp)) => {
            let txt = resp.into_string().unwrap_or_default();
            Err(format!("incu HTTP {code}: {txt}"))
        }
        Err(e) => Err(format!("incu request failed: {e}")),
    }
}

pub(crate) fn stop_incu_http() {
    let url = format!("{DEFAULT_ORIGIN}/v1/stop");
    let _ = ureq::post(&url).timeout(Duration::from_millis(800)).call();
}

#[tauri::command]
pub(crate) async fn incu_doctor(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let status = ensure_running(&app)?;
        if !status.running {
            return Err(status
                .error
                .unwrap_or_else(|| "Incu computer-use service is not running.".to_string()));
        }
        get_incu_http("/v1/doctor")
    })
    .await
    .map_err(|e| format!("incu_doctor join error: {e}"))?
}

#[tauri::command]
pub(crate) async fn incu_get_mode(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let status = ensure_running(&app)?;
        if !status.running {
            return Err(status
                .error
                .unwrap_or_else(|| "Incu computer-use service is not running.".to_string()));
        }
        get_incu_http("/v1/mode")
    })
    .await
    .map_err(|e| format!("incu_get_mode join error: {e}"))?
}

#[tauri::command]
pub(crate) async fn incu_set_mode(app: AppHandle, payload: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let status = ensure_running(&app)?;
        if !status.running {
            return Err(status
                .error
                .unwrap_or_else(|| "Incu computer-use service is not running.".to_string()));
        }
        post_incu_http("/v1/mode", payload)
    })
    .await
    .map_err(|e| format!("incu_set_mode join error: {e}"))?
}

#[tauri::command]
pub(crate) async fn incu_telemetry(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let status = ensure_running(&app)?;
        if !status.running {
            return Err(status
                .error
                .unwrap_or_else(|| "Incu computer-use service is not running.".to_string()));
        }
        get_incu_http("/v1/telemetry")
    })
    .await
    .map_err(|e| format!("incu_telemetry join error: {e}"))?
}

#[tauri::command]
pub(crate) async fn incu_stop(app: AppHandle) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        stop_incu_http();
        if let Some(host) = app.try_state::<IncuHost>() {
            host.stop();
        }
        Ok(true)
    })
    .await
    .map_err(|e| format!("incu_stop join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_body_accepts_running_incu_only() {
        assert!(health_body_is_incu(
            r#"{"ok":true,"service":"incu","version":"0.1.0","stopped":false}"#
        ));
        assert!(!health_body_is_incu(
            r#"{"ok":true,"service":"incu","stopped":true}"#
        ));
        assert!(!health_body_is_incu(r#"{"ok":true,"service":"inbrowse"}"#));
        assert!(!health_body_is_incu("not json"));
    }

    #[test]
    fn host_stop_is_idempotent_when_empty() {
        let host = IncuHost::new();
        host.stop();
        host.stop();
    }

    #[test]
    fn detects_foreground_macos_app_bundle_vs_background_helper() {
        assert!(is_inside_foreground_macos_app_bundle(std::path::Path::new(
            "/Applications/Watchman.app/Contents/MacOS/incu"
        )));
        assert!(!is_inside_foreground_macos_app_bundle(
            std::path::Path::new(
                "/Applications/Watchman.app/Contents/Helpers/IncuHelper.app/Contents/MacOS/incu"
            )
        ));
        assert!(!is_inside_foreground_macos_app_bundle(
            std::path::Path::new("/Users/test/.incord/bin/IncuHelper.app/Contents/MacOS/incu")
        ));
        assert!(!is_inside_foreground_macos_app_bundle(
            std::path::Path::new("/usr/local/bin/incu")
        ));
    }
}
