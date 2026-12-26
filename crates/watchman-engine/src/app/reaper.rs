//! Tracked child-process PID registry, Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`),
//! orphan detector/adopter, and tree reaper (`app/windows.rs` + `app/reaper.rs` 1:1 port).
//!
//! Every Watchman companion sub-app (`inmem`, `inagent`, `web-reader`, `incu`, `insi`, `mailpit`,
//! Chromium CDP) is enrolled via [`enroll_managed_child`], which:
//! 1. Keeps it grouped cleanly inside `watchman.exe`'s process tree in Task Manager, and
//! 2. Assigns it to Watchman's Windows Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) so the OS
//!    kernel automatically terminates every sub-app if `watchman.exe` exits, crashes, or is killed
//!    — preventing orphaned `inmem.exe` / `inagent.exe` / `incu.exe` from floating outside Watchman.

#![deny(unsafe_code)]

use std::collections::BTreeSet;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};

static PIDS: OnceLock<Mutex<BTreeSet<u32>>> = OnceLock::new();

fn registry() -> &'static Mutex<BTreeSet<u32>> {
    PIDS.get_or_init(|| Mutex::new(BTreeSet::new()))
}

#[cfg(windows)]
mod win_job {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::process::Child;
    use std::sync::OnceLock;

    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE, TerminateProcess, WaitForSingleObject,
    };

    static MANAGED_JOB: OnceLock<Option<usize>> = OnceLock::new();

    #[allow(unsafe_code)]
    fn job_handle() -> Option<isize> {
        let raw = *MANAGED_JOB.get_or_init(|| {
            // SAFETY: Win32 `CreateJobObjectW` + `SetInformationJobObject` with zeroed struct.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job == 0 {
                    return None;
                }
                let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                ) == 0
                {
                    CloseHandle(job);
                    return None;
                }
                // Intentionally leaked for process lifetime so OS closes it strictly on process exit.
                Some(job as usize)
            }
        });
        raw.map(|h| h as isize)
    }

    #[allow(unsafe_code)]
    pub(super) fn assign_child(child: &Child) {
        let Some(job) = job_handle() else {
            return;
        };
        let proc_handle = child.as_raw_handle() as isize;
        // SAFETY: `job` is a valid process-lifetime Job Object handle and `proc_handle` is a live `Child`.
        unsafe {
            let _ = AssignProcessToJobObject(job, proc_handle);
        }
    }

    #[allow(unsafe_code)]
    fn snapshot_processes() -> Vec<(u32, u32, String)> {
        let mut out = Vec::new();
        // SAFETY: Standard Toolhelp32 process enumeration with properly sized `PROCESSENTRY32W`.
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == INVALID_HANDLE_VALUE || snap == 0 {
                return out;
            }
            let _guard = OwnedHandle::from_raw_handle(snap as *mut _);
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut ok = Process32FirstW(snap, &mut entry);
            while ok != 0 {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_ascii_lowercase();
                out.push((entry.th32ProcessID, entry.th32ParentProcessID, name));
                ok = Process32NextW(snap, &mut entry);
            }
        }
        out
    }

    pub(super) fn has_child_named(image_names: &[&str]) -> bool {
        let me = std::process::id();
        snapshot_processes().into_iter().any(|(pid, ppid, name)| {
            pid != me
                && ppid == me
                && image_names
                    .iter()
                    .any(|want| name.eq_ignore_ascii_case(want))
        })
    }

    #[allow(unsafe_code)]
    pub(super) fn terminate_orphans_named(image_names: &[&str]) -> usize {
        let me = std::process::id();
        let targets: Vec<u32> = snapshot_processes()
            .into_iter()
            .filter_map(|(pid, ppid, name)| {
                if pid == 0 || pid == me || ppid == me {
                    return None;
                }
                if image_names
                    .iter()
                    .any(|want| name.eq_ignore_ascii_case(want))
                {
                    Some(pid)
                } else {
                    None
                }
            })
            .collect();

        let mut killed = 0usize;
        for pid in targets {
            // SAFETY: Opening and terminating matched detached companion PIDs via Win32 API.
            unsafe {
                let h = OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid);
                if h != 0 {
                    if TerminateProcess(h, 1) != 0 {
                        let _ = WaitForSingleObject(h, 1_500);
                        killed += 1;
                    }
                    CloseHandle(h);
                }
            }
        }
        killed
    }
}

pub fn register_child_pid(pid: u32) {
    if pid > 0
        && let Ok(mut g) = registry().lock()
    {
        g.insert(pid);
    }
}

/// Registers `child` in Watchman's reaper registry AND assigns it to Watchman's managed Windows
/// Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) so it stays owned by Watchman and exits
/// cleanly whenever Watchman exits, crashes, or relaunches.
pub fn enroll_managed_child(child: &Child) {
    register_child_pid(child.id());
    #[cfg(windows)]
    win_job::assign_child(child);
}

/// Returns `true` when at least one process matching `image_names` is currently running as a
/// direct child of THIS `watchman` process (`ParentProcessId == std::process::id()`).
pub fn has_managed_child_named(image_names: &[&str]) -> bool {
    #[cfg(windows)]
    {
        win_job::has_child_named(image_names)
    }
    #[cfg(not(windows))]
    {
        let _ = image_names;
        !tracked_child_pids().is_empty()
    }
}

/// Terminates any orphaned companion sub-app matching `image_names` whose parent is NOT this
/// `watchman` process, so Watchman can immediately respawn it cleanly inside its own process tree.
pub fn terminate_orphaned_subapps(image_names: &[&str]) -> usize {
    #[cfg(windows)]
    {
        win_job::terminate_orphans_named(image_names)
    }
    #[cfg(not(windows))]
    {
        let _ = image_names;
        0
    }
}

pub fn unregister_child_pid(pid: u32) {
    if let Ok(mut g) = registry().lock() {
        g.remove(&pid);
    }
}

pub fn tracked_child_pids() -> Vec<u32> {
    registry()
        .lock()
        .map(|g| g.iter().copied().collect())
        .unwrap_or_default()
}

/// Terminates every tracked child process tree (used on app exit).
pub fn reap_registered_children() -> usize {
    let pids = {
        let Ok(mut g) = registry().lock() else {
            return 0;
        };
        let list: Vec<u32> = g.iter().copied().collect();
        g.clear();
        list
    };
    for pid in &pids {
        kill_process_tree(*pid);
    }
    pids.len()
}

fn kill_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registers_and_unregisters_child_pids() {
        register_child_pid(999_991);
        assert!(tracked_child_pids().contains(&999_991));
        unregister_child_pid(999_991);
        assert!(!tracked_child_pids().contains(&999_991));
    }
}
