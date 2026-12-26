//! Single-instance lock file guard (`watchman.lock`) + alive-PID check.

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};

use crate::providers::watchman_data_dir;

const LOCK_FILE: &str = "watchman.lock";

fn lock_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(LOCK_FILE))
}

pub fn read_running_instance_pid() -> Option<u32> {
    let p = lock_path()?;
    read_running_pid_in(&p)
}

pub(crate) fn read_running_pid_in(path: &Path) -> Option<u32> {
    let raw = fs::read_to_string(path).ok()?;
    let pid = raw.trim().parse::<u32>().ok()?;
    (pid > 0).then_some(pid)
}

/// Checks whether `pid` belongs to a live `watchman` process without `unsafe`.
pub fn is_watchman_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let filter = format!("PID eq {pid}");
        let Ok(out) = Command::new("tasklist")
            .args(["/FI", &filter, "/FO", "CSV", "/NH"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        else {
            return false;
        };
        if !out.status.success() {
            return false;
        }
        let text = String::from_utf8_lossy(&out.stdout).to_ascii_lowercase();
        let pid_quoted = format!("\"{pid}\"");
        text.contains(&pid_quoted) && text.contains("watchman")
    }
    #[cfg(not(windows))]
    {
        let alive = Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        if !alive {
            return false;
        }
        if let Ok(out) = Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "comm="])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            && out.status.success()
        {
            let comm = String::from_utf8_lossy(&out.stdout).to_ascii_lowercase();
            return comm.contains("watchman");
        }
        true
    }
}

/// Claims `watchman.lock` for the current process, refusing if another live Watchman PID owns it.
pub fn claim_instance_lock() -> Result<(), String> {
    let p = lock_path().ok_or("Watchman data directory unavailable")?;
    claim_instance_lock_in(&p, is_watchman_pid_alive)
}

pub(crate) fn claim_instance_lock_in<F>(path: &Path, is_alive: F) -> Result<(), String>
where
    F: Fn(u32) -> bool,
{
    let me = std::process::id();
    if let Some(existing) = read_running_pid_in(path)
        && existing != me
        && is_alive(existing)
    {
        return Err(format!(
            "Another Watchman instance is already running (PID {existing})."
        ));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(path, me.to_string()).map_err(|e| e.to_string())
}

/// Removes `watchman.lock` only if it still belongs to the current PID.
pub fn release_instance_lock() {
    if let Some(p) = lock_path()
        && read_running_pid_in(&p) == Some(std::process::id())
    {
        let _ = fs::remove_file(p);
    }
}

fn handoff_queue() -> &'static Mutex<Vec<Vec<String>>> {
    static QUEUE: OnceLock<Mutex<Vec<Vec<String>>>> = OnceLock::new();
    QUEUE.get_or_init(|| Mutex::new(Vec::new()))
}

/// Records an incoming single-instance handoff request from a secondary process.
pub fn record_handoff_args(args: Vec<String>) {
    if let Ok(mut q) = handoff_queue().lock() {
        q.push(args);
    }
}

/// Drains any pending single-instance handoff requests received via `app.handoff` RPC.
pub fn take_pending_handoffs() -> Vec<Vec<String>> {
    handoff_queue()
        .lock()
        .map(|mut q| std::mem::take(&mut *q))
        .unwrap_or_default()
}

/// Attempts to hand off CLI arguments / focus request to an already-running Watchman instance
/// over its discovered loopback `LocalRpcServer` (`GAP-P1-11` single-instance IPC handoff).
pub fn try_handoff_to_running_instance(open_args: &[String]) -> bool {
    let Some(pid) = read_running_instance_pid() else {
        return false;
    };
    if pid == std::process::id() || !is_watchman_pid_alive(pid) {
        return false;
    }
    let Some(port) = crate::runtime::discover_local_rpc_port() else {
        return false;
    };
    let client = crate::client_with_timeout(1_500);
    let tok = crate::read_owner_token();
    let url = format!("http://127.0.0.1:{port}/rpc");
    crate::post_json(
        &client,
        &url,
        serde_json::json!({
            "method": "app.handoff",
            "params": { "args": open_args }
        }),
        tok.as_deref(),
    )
    .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_pid_from_lock_file() {
        let p = std::env::temp_dir()
            .join(format!("watchman-lock-test-{}.lock", std::process::id()));
        fs::write(&p, "4242\n").unwrap();
        assert_eq!(read_running_pid_in(&p), Some(4242));
        fs::write(&p, "bad").unwrap();
        assert_eq!(read_running_pid_in(&p), None);
        let _ = fs::remove_file(&p);
    }

    #[test]
    fn claim_lock_rejects_live_other_pid_and_reclaims_stale_pid() {
        let p = std::env::temp_dir()
            .join(format!("watchman-lock-live-{}.lock", std::process::id()));
        let other = std::process::id().wrapping_add(1).max(2);
        fs::write(&p, format!("{other}\n")).unwrap();
        assert!(claim_instance_lock_in(&p, |pid| pid == other).is_err());
        assert_eq!(read_running_pid_in(&p), Some(other));
        assert!(claim_instance_lock_in(&p, |_| false).is_ok());
        assert_eq!(read_running_pid_in(&p), Some(std::process::id()));
        let _ = fs::remove_file(&p);
    }
}
