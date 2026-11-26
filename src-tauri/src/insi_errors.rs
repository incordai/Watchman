// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Connects Watchman (`sentry-tauri` + UI) to Insi's local error-list server
//! (`127.0.0.1:9185`).
//!
//! At startup [`watchman_dsn`] resolves Watchman's DSN from `INSI_ERRORS_DSN`
//! or `<home>/.insi/errors/projects.json` before `sentry::init` runs, and
//! [`init`] starts `insi errors serve` in the background when nothing is
//! already listening there. [`insi_errors_ensure`] and [`insi_errors_status`]
//! let the UI check or start the server on demand.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub(crate) const DEFAULT_ADDR: &str = "127.0.0.1:9185";
pub(crate) const DEFAULT_ORIGIN: &str = "http://127.0.0.1:9185";
const DSN_ENV: &str = "INSI_ERRORS_DSN";
const INSI_BIN_ENV: &str = "INSI_BIN";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InsiErrorsStatus {
    pub running: bool,
    pub origin: String,
    pub managed: bool,
    pub insi_found: bool,
    pub error: Option<String>,
}

pub(crate) struct InsiErrorsHost {
    child: Mutex<Option<Child>>,
}

impl InsiErrorsHost {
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

#[derive(Debug, Default, Serialize, Deserialize)]
struct ProjectsFile {
    #[serde(default)]
    projects: Vec<StoredProject>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoredProject {
    id: String,
    key: String,
    repo: String,
    name: String,
    created_at: u64,
}

fn store_dir() -> Option<PathBuf> {
    if let Ok(raw) = std::env::var("INSI_ERRORS_DIR") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    crate::dirs_home().map(|h| PathBuf::from(h).join(".insi").join("errors"))
}

fn fnv1a_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn generate_key(seed: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!(
        "{}{}",
        fnv1a_hex(format!("{seed}:{nanos}:{}", std::process::id()).as_bytes()),
        fnv1a_hex(format!("{}:{nanos}:{seed}", std::process::id()).as_bytes())
    )
}

/// Watchman's own DSN for `sentry::init`, read from `INSI_ERRORS_DSN` or
/// `<home>/.insi/errors/projects.json` (registering `watchman` if absent).
pub(crate) fn watchman_dsn() -> Option<String> {
    if let Ok(raw) = std::env::var(DSN_ENV) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    let dir = store_dir()?;
    if std::fs::create_dir_all(&dir).is_err() {
        return None;
    }
    let lock_path = dir.join("store.lock");
    let lock_file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(&lock_path)
        .ok()?;
    let _ = lock_file.lock();

    let projects_path = dir.join("projects.json");
    let mut file: ProjectsFile = if projects_path.is_file() {
        let raw = std::fs::read_to_string(&projects_path).ok()?;
        serde_json::from_str(&raw).unwrap_or_default()
    } else {
        ProjectsFile::default()
    };

    if let Some(existing) = file.projects.iter().find(|p| p.id == "watchman") {
        return Some(format!(
            "http://{}@{DEFAULT_ADDR}/{}",
            existing.key, existing.id
        ));
    }

    let repo = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.display().to_string()))
        .unwrap_or_else(|| "watchman".to_string());
    let key = generate_key(&repo);
    let project = StoredProject {
        id: "watchman".to_string(),
        key: key.clone(),
        repo: repo.replace('\\', "/"),
        name: "Watchman".to_string(),
        created_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    };
    file.projects.push(project);
    let tmp = projects_path.with_extension("json.wm-tmp");
    if let Ok(bytes) = serde_json::to_vec_pretty(&file) {
        if let Ok(mut out) = std::fs::File::create(&tmp) {
            if out.write_all(&bytes).and_then(|()| out.sync_all()).is_ok() {
                drop(out);
                let _ = std::fs::rename(&tmp, &projects_path);
            }
        }
    }
    Some(format!("http://{key}@{DEFAULT_ADDR}/watchman"))
}

pub(crate) fn health_ok() -> bool {
    let url = format!("{DEFAULT_ORIGIN}/v1/health");
    ureq::get(&url)
        .timeout(Duration::from_millis(450))
        .call()
        .is_ok_and(|r| r.status() == 200)
}

fn exe_name() -> &'static str {
    if cfg!(windows) {
        "insi.exe"
    } else {
        "insi"
    }
}

fn resolve_insi_binary() -> Option<PathBuf> {
    if let Ok(raw) = std::env::var(INSI_BIN_ENV) {
        let p = PathBuf::from(raw.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let name = exe_name();
    if let Ok(cur) = std::env::current_exe() {
        if let Some(dir) = cur.parent() {
            let direct = dir.join(name);
            if direct.is_file() {
                return Some(direct);
            }
        }
    }
    for rel in [
        "../insi/target/debug",
        "../insi/target/release",
        "../insi-worktrees/error-server/target/debug",
    ] {
        let candidate = Path::new(rel).join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    which_on_path(name)
}

fn which_on_path(binary: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    std::env::split_paths(&path_var)
        .map(|dir| dir.join(binary))
        .find(|candidate| candidate.is_file())
}

/// Start `insi errors serve` in the background if nothing is listening yet.
pub(crate) fn init(app: &AppHandle) {
    let handle = app.clone();
    thread::spawn(move || {
        let _ = ensure_running(&handle);
    });
}

pub(crate) fn ensure_running(app: &AppHandle) -> Result<InsiErrorsStatus, String> {
    if health_ok() {
        return Ok(InsiErrorsStatus {
            running: true,
            origin: DEFAULT_ORIGIN.to_string(),
            managed: false,
            insi_found: resolve_insi_binary().is_some(),
            error: None,
        });
    }

    let Some(bin) = resolve_insi_binary() else {
        return Ok(InsiErrorsStatus {
            running: false,
            origin: DEFAULT_ORIGIN.to_string(),
            managed: false,
            insi_found: false,
            error: Some("Insi binary not found to start the local error server.".to_string()),
        });
    };

    let host = app.try_state::<InsiErrorsHost>();
    if let Some(state) = host.as_ref() {
        if let Ok(mut guard) = state.child.lock() {
            if let Some(existing) = guard.as_mut() {
                if existing.try_wait().ok().flatten().is_none() {
                    return Ok(InsiErrorsStatus {
                        running: health_ok(),
                        origin: DEFAULT_ORIGIN.to_string(),
                        managed: true,
                        insi_found: true,
                        error: None,
                    });
                }
                *guard = None;
            }
        }
    }

    let mut cmd = Command::new(&bin);
    cmd.args(["errors", "serve", "--addr", DEFAULT_ADDR])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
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
            return Ok(InsiErrorsStatus {
                running: true,
                origin: DEFAULT_ORIGIN.to_string(),
                managed: true,
                insi_found: true,
                error: None,
            });
        }
        thread::sleep(Duration::from_millis(150));
    }

    Ok(InsiErrorsStatus {
        running: false,
        origin: DEFAULT_ORIGIN.to_string(),
        managed: true,
        insi_found: true,
        error: Some("Started Insi error server, waiting for health check.".to_string()),
    })
}

#[tauri::command]
pub(crate) fn insi_errors_status(app: AppHandle) -> InsiErrorsStatus {
    let managed = app
        .try_state::<InsiErrorsHost>()
        .and_then(|s| s.child.lock().ok().map(|g| g.is_some()))
        .unwrap_or(false);
    InsiErrorsStatus {
        running: health_ok(),
        origin: DEFAULT_ORIGIN.to_string(),
        managed,
        insi_found: resolve_insi_binary().is_some(),
        error: None,
    }
}

#[tauri::command]
pub(crate) async fn insi_errors_ensure(app: AppHandle) -> Result<InsiErrorsStatus, String> {
    tauri::async_runtime::spawn_blocking(move || ensure_running(&app))
        .await
        .map_err(|e| format!("insi_errors_ensure: {e}"))?
}

/// Forward React error-boundary errors into Watchman's Sentry hub (sent to Insi).
#[tauri::command]
pub(crate) fn insi_errors_report_frontend(title: String, message: String, stack: Option<String>) {
    let detail = match stack {
        Some(s) if !s.trim().is_empty() => format!("{message}\n\n{s}"),
        _ => message,
    };
    sentry::with_scope(
        |scope| {
            scope.set_tag("event.process", "webview");
            scope.set_tag("source", "react-error-boundary");
        },
        || {
            sentry::capture_message(&format!("{title}: {detail}"), sentry::Level::Error);
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watchman_dsn_registers_and_reuses_key_in_store_dir() {
        let dir = std::env::temp_dir().join(format!(
            "wm-insi-errors-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let prev = std::env::var_os("INSI_ERRORS_DIR");
        let prev_dsn = std::env::var_os(DSN_ENV);
        // SAFETY: serialized within this single test binary using unique dir.
        unsafe {
            std::env::remove_var(DSN_ENV);
            std::env::set_var("INSI_ERRORS_DIR", &dir);
        }
        let dsn1 = watchman_dsn().expect("dsn1");
        let dsn2 = watchman_dsn().expect("dsn2");
        assert_eq!(dsn1, dsn2);
        assert!(dsn1.starts_with("http://"));
        assert!(dsn1.ends_with(&format!("@{DEFAULT_ADDR}/watchman")));
        unsafe {
            match prev {
                Some(v) => std::env::set_var("INSI_ERRORS_DIR", v),
                None => std::env::remove_var("INSI_ERRORS_DIR"),
            }
            match prev_dsn {
                Some(v) => std::env::set_var(DSN_ENV, v),
                None => std::env::remove_var(DSN_ENV),
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
