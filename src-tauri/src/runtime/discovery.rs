// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! How a client finds the running Watchman: `runtime.json` in app data.
//!
//! The file holds the endpoint and the token, so it is written to a temp file
//! and renamed (never seen half-written), readable by the owner only (`0600`
//! on Unix; on Windows the per-user app-data folder's ACL), and removed on
//! exit only by the runtime that wrote it.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const FILE: &str = "runtime.json";
pub const SCHEMA: u32 = 1;
/// Overrides where the CLI looks, for tests and for a server whose app data
/// lives elsewhere. The app itself always writes to its Tauri app-data dir.
pub const DATA_DIR_ENV: &str = "WATCHMAN_DATA_DIR";
/// Tauri's app identifier (`tauri.conf.json`), the app-data folder's name.
const IDENTIFIER: &str = "ai.incord.watchman";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Discovery {
    pub schema: u32,
    pub runtime_id: String,
    pub pid: u32,
    pub endpoint: String,
    pub token: String,
    pub started_at: u64,
    pub version: String,
    /// The WebSocket transport (`ws.rs`), same token; absent in a file
    /// written before it existed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ws_endpoint: Option<String>,
}

/// The app-data folder Tauri gives this app (`app.path().app_data_dir()`),
/// worked out without Tauri so the CLI can find it.
pub fn default_data_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os(DATA_DIR_ENV).filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    platform_data_dir().map(|base| base.join(IDENTIFIER))
}

#[cfg(windows)]
fn platform_data_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

#[cfg(target_os = "macos")]
fn platform_data_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(|home| PathBuf::from(home).join("Library/Application Support"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn platform_data_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        let dir = PathBuf::from(dir);
        // The XDG spec ignores a relative value, and so does Tauri.
        if dir.is_absolute() {
            return Some(dir);
        }
    }
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(|home| PathBuf::from(home).join(".local/share"))
}

pub fn write(dir: &Path, discovery: &Discovery) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let bytes = serde_json::to_vec_pretty(discovery).map_err(|e| e.to_string())?;
    let file = dir.join(FILE);
    let temp = dir.join(format!("{FILE}.{}.tmp", discovery.pid));
    write_private(&temp, &bytes).map_err(|e| format!("Couldn't write {}: {e}", temp.display()))?;
    std::fs::rename(&temp, &file).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        format!("Couldn't publish {}: {e}", file.display())
    })
}

/// Created owner-only from the first byte, so the token is never readable by
/// another user even for a moment.
pub(super) fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

/// `None` when there is no file. A file that can't be read or parsed is an
/// error, so it isn't reported as "not running".
pub fn read(dir: &Path) -> Result<Option<Discovery>, String> {
    let file = dir.join(FILE);
    let bytes = match std::fs::read(&file) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Couldn't read {}: {e}", file.display())),
    };
    let discovery: Discovery = serde_json::from_slice(&bytes)
        .map_err(|e| format!("{} is not a Watchman runtime file: {e}", file.display()))?;
    if discovery.schema != SCHEMA {
        return Err(format!(
            "{} is schema {}, this CLI reads schema {SCHEMA}",
            file.display(),
            discovery.schema
        ));
    }
    Ok(Some(discovery))
}

/// Removes the file only if `runtime_id` wrote it, so a Watchman exiting
/// never deletes the file of another one started after it.
pub fn remove_if_owned(dir: &Path, runtime_id: &str) -> Result<bool, String> {
    match read(dir) {
        Ok(Some(found)) if found.runtime_id == runtime_id => {
            std::fs::remove_file(dir.join(FILE)).map_err(|e| e.to_string())?;
            Ok(true)
        }
        Ok(_) => Ok(false),
        Err(e) => Err(e),
    }
}

/// Whether a process with this pid is running.
#[cfg(unix)]
pub fn pid_alive(pid: u32) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    if pid <= 0 {
        return false;
    }
    // 0 sends nothing; EPERM still means the process exists.
    let sent = unsafe { libc::kill(pid, 0) } == 0;
    sent || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(windows)]
pub fn pid_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    const STILL_ACTIVE: u32 = 259;
    if pid == 0 {
        return false;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(handle, &mut code) != 0;
        CloseHandle(handle);
        ok && code == STILL_ACTIVE
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_dir::TestDir;

    fn scratch(name: &str) -> TestDir {
        TestDir::new(&format!("discovery-{name}"))
    }

    fn sample(runtime_id: &str) -> Discovery {
        Discovery {
            schema: SCHEMA,
            runtime_id: runtime_id.into(),
            pid: std::process::id(),
            endpoint: "127.0.0.1:5000".into(),
            token: "t0k3n".into(),
            started_at: 1,
            version: "1.0.0".into(),
            ws_endpoint: Some("127.0.0.1:5001".into()),
        }
    }

    #[test]
    fn reads_a_file_written_before_the_websocket_existed() {
        let dir = scratch("no-ws");
        std::fs::create_dir_all(&dir).unwrap();
        let mut old = serde_json::to_value(sample("rt-1")).unwrap();
        old.as_object_mut().unwrap().remove("wsEndpoint");
        std::fs::write(dir.join(FILE), old.to_string()).unwrap();
        assert_eq!(read(&dir).unwrap().unwrap().ws_endpoint, None);
    }

    #[test]
    fn round_trips_and_leaves_no_temp_file() {
        let dir = scratch("roundtrip");
        assert_eq!(read(&dir).unwrap(), None, "no file is not running");
        write(&dir, &sample("rt-1")).unwrap();
        assert_eq!(read(&dir).unwrap(), Some(sample("rt-1")));
        let names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, [FILE]);
    }

    #[cfg(unix)]
    #[test]
    fn is_readable_by_the_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch("mode");
        write(&dir, &sample("rt-1")).unwrap();
        let mode = std::fs::metadata(dir.join(FILE))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_runtime_removes_only_its_own_file() {
        let dir = scratch("owned");
        write(&dir, &sample("rt-new")).unwrap();
        assert!(
            !remove_if_owned(&dir, "rt-old").unwrap(),
            "an older runtime leaves it"
        );
        assert!(dir.join(FILE).exists());
        assert!(remove_if_owned(&dir, "rt-new").unwrap());
        assert!(!dir.join(FILE).exists());
        assert!(
            !remove_if_owned(&dir, "rt-new").unwrap(),
            "nothing left to remove"
        );
    }

    #[test]
    fn a_damaged_or_foreign_file_is_an_error_not_absence() {
        let dir = scratch("damaged");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(FILE), b"{ half").unwrap();
        assert!(read(&dir).is_err());
        let mut future = serde_json::to_value(sample("rt-1")).unwrap();
        future["schema"] = 99.into();
        std::fs::write(dir.join(FILE), future.to_string()).unwrap();
        assert!(read(&dir).unwrap_err().contains("schema 99"));
    }

    #[test]
    fn knows_a_live_pid_from_a_gone_one() {
        assert!(pid_alive(std::process::id()));
        let mut child = std::process::Command::new(if cfg!(windows) { "cmd" } else { "true" })
            .args(if cfg!(windows) {
                &["/C", "exit"][..]
            } else {
                &[][..]
            })
            .spawn()
            .unwrap();
        let pid = child.id();
        child.wait().unwrap();
        assert!(!pid_alive(pid), "an exited, reaped child is gone");
        assert!(!pid_alive(0));
    }

    #[test]
    fn the_cli_looks_where_the_override_points() {
        // Read in a child process: env vars are process-wide and tests run
        // in parallel, so this test never sets one in its own process.
        let dir = scratch("override");
        let exe = std::env::current_exe().unwrap();
        let out = std::process::Command::new(exe)
            .args([
                "runtime::discovery::tests::print_data_dir",
                "--exact",
                "--ignored",
                "--nocapture",
            ])
            .env(DATA_DIR_ENV, dir.path())
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            stdout.contains(&format!("DATA_DIR={}", dir.display())),
            "{stdout}"
        );
    }

    #[test]
    #[ignore = "a helper run by the_cli_looks_where_the_override_points"]
    fn print_data_dir() {
        println!("DATA_DIR={}", default_data_dir().unwrap().display());
    }
}
