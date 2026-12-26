//! Cross-platform desktop lifecycle coordinator (`app/app_lifecycle.rs` & shutdown hook).

#![deny(unsafe_code)]

use super::app_log::app_log_line;
use super::reaper::reap_registered_children;
use super::shutdown_guard::{RunningWork, shutdown_block_reason};
use super::single_app::release_instance_lock;

/// Evaluates whether the desktop app should ask confirmation before closing, and if `force`
/// (or nothing is blocking), cleanly flushes `inmem`, reaps every managed child process tree,
/// releases `watchman.lock`, and logs exit.
pub fn perform_clean_shutdown(work: RunningWork, force: bool) -> Result<usize, String> {
    if !force
        && let Some(reason) = shutdown_block_reason(work)
    {
        return Err(reason);
    }
    // Ask our managed `inmem` child (if any) to flush WAL/SQLite cleanly before reaping trees.
    if crate::app::reaper::has_managed_child_named(&[
        "inmem.exe",
        "inmem-x86_64-pc-windows-msvc.exe",
        "incord-memory-service.exe",
    ]) && let Some(bin) = crate::memory_engine::host::find_local_binary("inmem")
    {
        let mut stop_cmd = std::process::Command::new(&bin);
        stop_cmd
            .args(["stop", "--wait-secs", "4"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            stop_cmd.creation_flags(0x0800_0000);
        }
        let _ = stop_cmd.status();
    }
    let reaped = reap_registered_children();
    release_instance_lock();
    app_log_line("app.exit", &format!("clean shutdown (reaped={reaped})"));
    Ok(reaped)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_unforced_shutdown_when_agents_running_and_allows_when_idle() {
        let busy = RunningWork {
            agents: 1,
            terminals: 0,
            unsynced_cloud: false,
        };
        assert!(perform_clean_shutdown(busy, false).is_err());
        assert!(perform_clean_shutdown(RunningWork::default(), false).is_ok());
    }
}
