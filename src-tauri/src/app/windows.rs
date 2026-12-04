// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::io;
use std::os::windows::io::{AsHandle, AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::sync::OnceLock;
use windows_sys::Win32::System::{
    JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    },
    LibraryLoader::{
        SetDefaultDllDirectories, LOAD_LIBRARY_SEARCH_APPLICATION_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
    },
};

static MANAGED_JOB: OnceLock<Result<OwnedHandle, i32>> = OnceLock::new();

/// Restrict DLL lookup before the first PTY is opened. Watchman itself stays
/// outside the job so relaunches and external applications do not inherit it.
pub(crate) fn initialize() -> io::Result<()> {
    unsafe {
        if SetDefaultDllDirectories(
            LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    managed_job().map(|_| ())
}

fn managed_job() -> io::Result<&'static OwnedHandle> {
    MANAGED_JOB
        .get_or_init(|| create_job().map_err(|err| err.raw_os_error().unwrap_or(1)))
        .as_ref()
        .map_err(|code| io::Error::from_raw_os_error(*code))
}

fn create_job() -> io::Result<OwnedHandle> {
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(raw);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const _,
            std::mem::size_of_val(&limits) as u32,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
}

/// The app owns the only job handle. OS handle cleanup kills registered trees
/// after a crash; unrelated children are never enrolled in this job.
pub(crate) fn assign_child(process: RawHandle) -> io::Result<()> {
    if unsafe { AssignProcessToJobObject(managed_job()?.as_raw_handle(), process) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(crate) fn spawn_pty(
    slave: &dyn portable_pty::SlavePty,
    command: portable_pty::CommandBuilder,
) -> Result<Box<dyn portable_pty::Child + Send + Sync>, String> {
    let job = managed_job().map_err(|err| err.to_string())?;
    slave
        .spawn_command_in_job(command, job.as_handle())
        .map_err(|err| err.to_string())
}

pub(crate) fn spawn_managed(
    command: &mut std::process::Command,
) -> io::Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::{
        CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, CREATE_SUSPENDED,
    };
    managed_job()?;
    // Probes can exit or create descendants before spawn returns. Enroll them
    // while suspended, then let the first thread run.
    command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_SUSPENDED);
    let mut child = command.spawn()?;
    if let Err(err) = assign_child(child.as_raw_handle()).and_then(|()| resume_child(child.id())) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(err);
    }
    Ok(child)
}

fn resume_child(pid: u32) -> io::Result<()> {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
        },
        Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME},
    };
    // Stable Rust does not expose Child's primary-thread handle. The suspended
    // process has not run user code, so find that thread in the OS snapshot.
    unsafe {
        let raw = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = OwnedHandle::from_raw_handle(raw);
        let mut entry: THREADENTRY32 = std::mem::zeroed();
        entry.dwSize = std::mem::size_of_val(&entry) as u32;
        let mut found = Thread32First(snapshot.as_raw_handle(), &mut entry);
        while found != 0 {
            if entry.th32OwnerProcessID == pid {
                let raw = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                if raw.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let thread = OwnedHandle::from_raw_handle(raw);
                if ResumeThread(thread.as_raw_handle()) == u32::MAX {
                    return Err(io::Error::last_os_error());
                }
                return Ok(());
            }
            found = Thread32Next(snapshot.as_raw_handle(), &mut entry);
        }
        Err(io::Error::other("Managed child has no primary thread"))
    }
}

/// Every running process as (pid, parent pid), from one OS snapshot.
pub(crate) fn process_parents() -> io::Result<Vec<(u32, u32)>> {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    unsafe {
        let raw = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = OwnedHandle::from_raw_handle(raw);
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut processes = Vec::new();
        let mut found = Process32FirstW(snapshot.as_raw_handle(), &mut entry);
        while found != 0 {
            processes.push((entry.th32ProcessID, entry.th32ParentProcessID));
            found = Process32NextW(snapshot.as_raw_handle(), &mut entry);
        }
        Ok(processes)
    }
}

/// How long `kill_tree` waits for the processes it terminated to be gone.
const KILL_TREE_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

/// Stop `pid` and every process under it, from inside this process. Nothing is
/// spawned: once the Windows session is ending a new process cannot start
/// (0xc0000142), and the `taskkill` this replaced raised one error popup per
/// tree at every shutdown. Descendants go deepest-first, then the root. Each
/// process stays open from the walk to the end, so no pid in the tree can be
/// reused while it runs. Returns once all are gone or `KILL_TREE_WAIT` passes.
pub(crate) fn kill_tree(pid: u32) -> io::Result<()> {
    if pid == 0 {
        return Err(io::Error::from_raw_os_error(87)); // ERROR_INVALID_PARAMETER
    }
    let (root, root_created) = open_for_kill(pid)?;
    // A process list that cannot be read still stops the root.
    let processes = process_parents();
    let descendants = match &processes {
        Ok(processes) => {
            descendants_deepest_first(pid, root_created, processes, &mut open_for_kill)
        }
        Err(_) => Vec::new(),
    };
    let handles: Vec<OwnedHandle> = descendants
        .into_iter()
        .map(|(_, handle)| handle)
        .chain(std::iter::once(root))
        .collect();
    terminate_and_wait(&handles);
    processes.map(|_| ())
}

/// Terminate each in order, then wait (bounded) for all of them to exit.
fn terminate_and_wait(handles: &[OwnedHandle]) {
    use windows_sys::Win32::System::Threading::{TerminateProcess, WaitForSingleObject};
    for handle in handles {
        // Exit code 1, as `taskkill /F` gave. A process that already exited
        // fails here harmlessly.
        unsafe { TerminateProcess(handle.as_raw_handle(), 1) };
    }
    let deadline = std::time::Instant::now() + KILL_TREE_WAIT;
    for handle in handles {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        unsafe { WaitForSingleObject(handle.as_raw_handle(), left.as_millis() as u32) };
    }
}

/// The process opened to be terminated and waited on, with its creation time.
fn open_for_kill(pid: u32) -> io::Result<(OwnedHandle, u64)> {
    use windows_sys::Win32::System::Threading::{
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };
    open_with(
        pid,
        PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
    )
}

/// The process opened to read its memory (`tree_working_set`), with its creation time.
fn open_for_reading(pid: u32) -> io::Result<(OwnedHandle, u64)> {
    use windows_sys::Win32::System::Threading::{
        PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
    };
    open_with(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ)
}

/// The working set of `root` and of every process under it, in bytes, and how
/// many processes that is: one agent's memory (`agent_memory.rs`). The tree is
/// the one `kill_tree` stops, from the same snapshot of `process_parents` and
/// the same check against a reused pid (`descendants_deepest_first`).
pub(crate) fn tree_working_set(root: u32, processes: &[(u32, u32)]) -> io::Result<(u64, usize)> {
    if root == 0 {
        return Err(io::Error::from_raw_os_error(87)); // ERROR_INVALID_PARAMETER
    }
    let (handle, created) = open_for_reading(root)?;
    let descendants = descendants_deepest_first(root, created, processes, &mut open_for_reading);
    let bytes = working_set(&handle)
        + descendants
            .iter()
            .map(|(_, handle)| working_set(handle))
            .sum::<u64>();
    Ok((bytes, descendants.len() + 1))
}

/// The bytes a process holds in RAM now, or 0 when it cannot be read.
fn working_set(handle: &OwnedHandle) -> u64 {
    use windows_sys::Win32::System::ProcessStatus::{
        K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS,
    };
    unsafe {
        let mut counters: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        if K32GetProcessMemoryInfo(handle.as_raw_handle(), &mut counters, counters.cb) == 0 {
            return 0;
        }
        counters.WorkingSetSize as u64
    }
}

/// The machine's (total, available) physical memory, in bytes (`agent_memory.rs`).
pub(crate) fn memory_status() -> io::Result<(u64, u64)> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((status.ullTotalPhys, status.ullAvailPhys))
    }
}

/// System-wide `(idle_ticks, total_ticks)` from `GetSystemTimes` (`agent_memory.rs` CPU meter).
/// Kernel time includes idle time, so `total = kernel + user`.
pub(crate) fn system_cpu_times() -> io::Result<(u64, u64)> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::GetSystemTimes;
    let to_u64 = |ft: FILETIME| (u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime);
    unsafe {
        let mut idle: FILETIME = std::mem::zeroed();
        let mut kernel: FILETIME = std::mem::zeroed();
        let mut user: FILETIME = std::mem::zeroed();
        if GetSystemTimes(&mut idle, &mut kernel, &mut user) == 0 {
            return Err(io::Error::last_os_error());
        }
        let idle = to_u64(idle);
        let total = to_u64(kernel).saturating_add(to_u64(user));
        Ok((idle, total))
    }
}

/// `pid` opened with `access`, with its creation time.
fn open_with(
    pid: u32,
    access: windows_sys::Win32::System::Threading::PROCESS_ACCESS_RIGHTS,
) -> io::Result<(OwnedHandle, u64)> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess};
    unsafe {
        let raw = OpenProcess(access, 0, pid);
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let handle = OwnedHandle::from_raw_handle(raw);
        let mut created: FILETIME = std::mem::zeroed();
        let mut exited: FILETIME = std::mem::zeroed();
        let mut kernel: FILETIME = std::mem::zeroed();
        let mut user: FILETIME = std::mem::zeroed();
        if GetProcessTimes(
            handle.as_raw_handle(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let created = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        Ok((handle, created))
    }
}

/// The processes under `root`, children listed before their parents. A
/// process names its parent only by pid, and Windows reuses pids: one started
/// before the process now holding its parent's pid belongs to an older,
/// exited parent and is not in this tree. One that cannot be opened (gone, or
/// not ours to stop) is skipped with everything under it.
fn descendants_deepest_first<T>(
    root: u32,
    root_created: u64,
    processes: &[(u32, u32)],
    open: &mut impl FnMut(u32) -> io::Result<(T, u64)>,
) -> Vec<(u32, T)> {
    fn walk<T>(
        parent: u32,
        parent_created: u64,
        processes: &[(u32, u32)],
        open: &mut impl FnMut(u32) -> io::Result<(T, u64)>,
        seen: &mut std::collections::HashSet<u32>,
        out: &mut Vec<(u32, T)>,
    ) {
        for &(pid, ppid) in processes {
            if ppid != parent || pid == 0 || !seen.insert(pid) {
                continue;
            }
            let Ok((process, created)) = open(pid) else {
                continue;
            };
            if created < parent_created {
                continue;
            }
            walk(pid, created, processes, open, seen, out);
            out.push((pid, process));
        }
    }
    let mut seen = std::collections::HashSet::from([root]);
    let mut out = Vec::new();
    walk(root, root_created, processes, open, &mut seen, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::process::{Command, Stdio};
    use std::sync::{Arc, Mutex};
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, TerminateProcess, WaitForSingleObject,
        PROCESS_QUERY_INFORMATION,
    };

    /// A real three-generation tree: cmd -> cmd -> ping. Killing the top must
    /// leave neither the middle shell nor the grandchild running.
    #[test]
    fn kill_tree_stops_every_generation() {
        let mut command = Command::new("cmd.exe");
        crate::hide_window_console(&mut command);
        let mut outer = command
            .args(["/D", "/C", "cmd.exe /D /C ping -n 30 127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let outer_pid = outer.id();
        let child_of = |parent: u32| {
            process_parents()
                .unwrap()
                .into_iter()
                .find(|&(pid, ppid)| ppid == parent && pid != parent)
                .map(|(pid, _)| pid)
        };
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let (inner_pid, ping_pid) = loop {
            // conhost.exe can also be a child of a console process; follow cmd.
            if let Some((inner, ping)) = process_parents().ok().and_then(|processes| {
                let inner = processes
                    .iter()
                    .filter(|&&(_, ppid)| ppid == outer_pid)
                    .map(|&(pid, _)| pid)
                    .find(|&pid| child_of(pid).is_some())?;
                Some((inner, child_of(inner)?))
            }) {
                break (inner, ping);
            }
            assert!(
                std::time::Instant::now() < deadline,
                "the grandchild never started"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        };
        let watch = |pid: u32| unsafe {
            let raw = OpenProcess(0x0010_0000, 0, pid); // SYNCHRONIZE
            assert!(!raw.is_null(), "pid {pid} already gone");
            OwnedHandle::from_raw_handle(raw)
        };
        let (inner, ping) = (watch(inner_pid), watch(ping_pid));

        kill_tree(outer_pid).unwrap();

        for (name, handle) in [("inner cmd", &inner), ("ping", &ping)] {
            assert_eq!(
                unsafe { WaitForSingleObject(handle.as_raw_handle(), 5000) },
                0,
                "{name} survived kill_tree"
            );
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while outer.try_wait().unwrap().is_none() {
            assert!(
                std::time::Instant::now() < deadline,
                "the root survived kill_tree"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    /// Pid 20 names the root as its parent but started before it: a reused
    /// pid from an older tree, so it and its child stay untouched.
    #[test]
    fn kill_tree_skips_a_process_older_than_its_parent() {
        let processes = [
            (10, 1),
            (11, 10),
            (12, 11),
            (13, 10),
            (20, 10),
            (21, 20),
            (14, 99),
        ];
        let created = |pid: u32| match pid {
            11 => 110,
            12 => 120,
            13 => 105,
            20 => 50,
            21 => 60,
            14 => 130,
            _ => 0,
        };
        let mut open = |pid: u32| Ok(((), created(pid)));
        let order: Vec<u32> = descendants_deepest_first(10, 100, &processes, &mut open)
            .into_iter()
            .map(|(pid, ())| pid)
            .collect();
        assert_eq!(order, vec![12, 11, 13]);
    }

    #[test]
    fn managed_short_lived_command_preserves_exit_status() {
        let mut command = Command::new("cmd.exe");
        command.args(["/D", "/C", "exit", "7"]);
        assert_eq!(
            spawn_managed(&mut command).unwrap().wait().unwrap().code(),
            Some(7)
        );
    }

    #[test]
    fn pty_rejects_an_invalid_job_without_unprotected_fallback() {
        initialize().unwrap();
        let pair = portable_pty::native_pty_system()
            .openpty(portable_pty::PtySize::default())
            .unwrap();
        // A valid handle of the wrong object type must fail process creation.
        let file = std::fs::File::open(std::env::current_exe().unwrap()).unwrap();
        let mut command = portable_pty::CommandBuilder::new("cmd.exe");
        command.args(["/D", "/C", "exit", "7"]);
        assert!(pair
            .slave
            .spawn_command_in_job(command, file.as_handle())
            .is_err());
    }

    #[test]
    fn abrupt_exit_kills_children() {
        const MARKER: &str = "WATCHMAN_JOB_TEST_CHILD";
        const PID_FILE: &str = "WATCHMAN_JOB_TEST_DESCENDANT_FILE";
        if std::env::var(MARKER).as_deref() == Ok("terminal") {
            // This is the terminal's startup code. Launch a detached child
            // immediately, before the supervisor can do any post-spawn work.
            let mut command = Command::new("ping.exe");
            crate::hide_window_console(&mut command);
            let mut child = command
                .args(["-n", "60", "127.0.0.1"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            std::fs::write(std::env::var_os(PID_FILE).unwrap(), child.id().to_string()).unwrap();
            let _ = child.wait();
            return;
        }
        if std::env::var_os(MARKER).is_some() {
            initialize().unwrap();
            let mut command = Command::new("ping.exe");
            crate::hide_window_console(&mut command);
            command
                .args(["-n", "60", "127.0.0.1"])
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            let child = spawn_managed(&mut command).unwrap();
            let pair = portable_pty::native_pty_system()
                .openpty(portable_pty::PtySize::default())
                .unwrap();
            let pid_file = std::env::temp_dir().join(format!(
                "watchman-pty-descendant-{}.pid",
                std::process::id()
            ));
            let _ = std::fs::remove_file(&pid_file);
            let mut terminal = portable_pty::CommandBuilder::new(std::env::current_exe().unwrap());
            terminal.args([
                "--exact",
                "windows::tests::abrupt_exit_kills_children",
                "--nocapture",
            ]);
            terminal.env(MARKER, "terminal");
            terminal.env(PID_FILE, &pid_file);
            // Act as the missing terminal UI: answer ConPTY's cursor query and
            // drain output so startup and shutdown cannot block on these pipes.
            let mut reader = pair.master.try_clone_reader().unwrap();
            let mut writer = pair.master.take_writer().unwrap();
            let terminal_output = Arc::new(Mutex::new(Vec::new()));
            let captured = terminal_output.clone();
            std::thread::spawn(move || {
                let mut buf = [0_u8; 1024];
                let query = b"\x1b[6n";
                let mut matched = 0;
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let mut output = captured.lock().unwrap();
                    if output.len() < 16 * 1024 {
                        output.extend_from_slice(&buf[..n]);
                    }
                    drop(output);
                    for &byte in &buf[..n] {
                        matched = if byte == query[matched] {
                            matched + 1
                        } else {
                            usize::from(byte == query[0])
                        };
                        if matched == query.len() {
                            let _ = writer.write_all(b"\x1b[1;1R");
                            matched = 0;
                        }
                    }
                }
            });
            let terminal = spawn_pty(pair.slave.as_ref(), terminal).unwrap();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
            let descendant_pid: u32 = loop {
                if let Some(pid) = std::fs::read_to_string(&pid_file)
                    .ok()
                    .and_then(|text| text.parse().ok())
                {
                    break pid;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "terminal startup timed out; output: {:?}",
                    String::from_utf8_lossy(&terminal_output.lock().unwrap())
                );
                std::thread::sleep(std::time::Duration::from_millis(10));
            };
            std::fs::remove_file(pid_file).unwrap();
            unsafe {
                // Check our specific job, since CI may already have its own job.
                let raw = OpenProcess(PROCESS_QUERY_INFORMATION, 0, descendant_pid);
                assert!(!raw.is_null());
                let descendant = OwnedHandle::from_raw_handle(raw);
                let mut in_job = 0;
                assert_ne!(
                    windows_sys::Win32::System::JobObjects::IsProcessInJob(
                        descendant.as_raw_handle(),
                        managed_job().unwrap().as_raw_handle(),
                        &mut in_job,
                    ),
                    0
                );
                assert_ne!(in_job, 0, "startup descendant escaped the managed job");
            }
            crate::hide_window_console(&mut command);
            let external = command.spawn().unwrap();
            println!("CHILD_PID={}", child.id());
            println!("TERMINAL_PID={}", terminal.process_id().unwrap());
            println!("DESCENDANT_PID={descendant_pid}");
            println!("EXTERNAL_PID={}", external.id());
            // Each child is waited on by a thread of its own. This process
            // dies just below before either exits (the managed one is then
            // stopped by the job, the external one runs on: what the parent
            // checks); the threads are what reaps them should it ever not.
            for mut process in [child, external] {
                std::thread::spawn(move || process.wait());
            }
            std::io::stdout().flush().unwrap();
            // Skip every Rust destructor, as a forced termination would.
            unsafe {
                TerminateProcess(GetCurrentProcess(), 0);
            }
            unreachable!();
        }
        let mut parent = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "windows::tests::abrupt_exit_kills_children",
                "--nocapture",
            ])
            .env(MARKER, "1")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        // Stop at the explicit marker: an ordinary child may still hold an
        // inherited pipe handle after the helper process has exited.
        let mut stdout = String::new();
        for line in BufReader::new(parent.stdout.take().unwrap()).lines() {
            let line = line.unwrap();
            stdout.push_str(&line);
            stdout.push('\n');
            if line.starts_with("EXTERNAL_PID=") {
                break;
            }
        }
        assert!(parent.wait().unwrap().success());
        let external_pid: u32 = stdout
            .lines()
            .find_map(|line| line.strip_prefix("EXTERNAL_PID="))
            .expect("external process was started")
            .parse()
            .unwrap();
        unsafe {
            // The relaunch/external-app spawn path must survive parent exit.
            let raw = OpenProcess(0x0010_0001, 0, external_pid); // SYNCHRONIZE | TERMINATE
            assert!(!raw.is_null());
            let external = OwnedHandle::from_raw_handle(raw);
            let status = WaitForSingleObject(external.as_raw_handle(), 0);
            TerminateProcess(external.as_raw_handle(), 0);
            WaitForSingleObject(external.as_raw_handle(), 5000);
            assert_eq!(status, 258); // WAIT_TIMEOUT: still running
        }
        for prefix in ["CHILD_PID=", "TERMINAL_PID=", "DESCENDANT_PID="] {
            let pid: u32 = stdout
                .lines()
                .find_map(|line| line.strip_prefix(prefix))
                .expect("child process was started")
                .parse()
                .unwrap();
            unsafe {
                let raw = OpenProcess(0x0010_0000, 0, pid); // SYNCHRONIZE
                if raw.is_null() {
                    assert_eq!(io::Error::last_os_error().raw_os_error(), Some(87));
                } else {
                    let process = OwnedHandle::from_raw_handle(raw);
                    assert_eq!(WaitForSingleObject(process.as_raw_handle(), 5000), 0);
                }
            }
        }
    }
}
