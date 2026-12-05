// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! How much memory each agent session uses, and how much the machine has
//! free (the owner, 2026-11-15: on an 8 GB Mac, RAM is the real limit on how
//! many agents can run, so the sub-agent limit should rest on measured
//! numbers). Read by `src/features/sessions/model/agentMemory.ts`, which asks
//! only while a session is on screen or Settings › Agents is open.
//!
//! No tracker of its own. A session's agent is the child `harness.rs` keeps
//! for it (`HarnessHost::running_pids`), started as a process-group leader
//! (`isolate_child`), so on Linux and macOS its pid is its group's id: its
//! tree is that process, every descendant by parent (as `reaper.rs`'s
//! `follow::plan` walks it) and whatever still runs in its group after its
//! parent left. On Windows a process names only its parent, so the tree is the
//! walk `windows.rs` makes to stop it (`descendants_deepest_first`), with the
//! same guard against a reused pid.
//!
//! "Uses" is resident memory: what the processes hold in RAM now (RSS on Linux
//! and macOS, the working set on Windows). Pages shared between processes
//! count once per process, so the sum leans high, never low.
//!
//! Free memory is what the machine can give a new process without swapping:
//! Linux `MemAvailable`, Windows `ullAvailPhys`, and on macOS the free,
//! inactive, speculative and purgeable pages `vm_stat` reports.

use serde::Serialize;
use tauri::State;

/// One process as the Linux and macOS table reads it: its parent, its group,
/// and the bytes it holds in RAM. (Windows walks its own tree, `windows.rs`.)
#[cfg(any(target_os = "macos", target_os = "linux", test))]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub group: u32,
    pub rss: u64,
}

/// The processes of the agent `root`: itself, every descendant by parent, and
/// every process still in its group (a child whose parent exited is reparented
/// but keeps the group). Each once; `root` only when the table holds it.
#[cfg(any(target_os = "macos", target_os = "linux", test))]
pub(crate) fn tree_of(root: u32, table: &[Proc]) -> Vec<&Proc> {
    use std::collections::{BTreeSet, HashMap};
    if root <= 1 {
        return Vec::new();
    }
    let mut children: HashMap<u32, Vec<&Proc>> = HashMap::new();
    for proc in table {
        children.entry(proc.ppid).or_default().push(proc);
    }
    let mut seen: BTreeSet<u32> = BTreeSet::new();
    let mut out: Vec<&Proc> = Vec::new();
    let mut stack: Vec<&Proc> = table
        .iter()
        .filter(|proc| proc.pid == root || proc.group == root)
        .collect();
    while let Some(proc) = stack.pop() {
        if proc.pid <= 1 || !seen.insert(proc.pid) {
            continue;
        }
        out.push(proc);
        stack.extend(children.get(&proc.pid).into_iter().flatten());
    }
    out
}

/// The resident bytes of `root`'s tree and how many processes it has.
#[cfg(any(target_os = "macos", target_os = "linux", test))]
pub(crate) fn tree_memory(root: u32, table: &[Proc]) -> (u64, usize) {
    let tree = tree_of(root, table);
    (tree.iter().map(|proc| proc.rss).sum(), tree.len())
}

/// One `ps -o pid= -o ppid= -o pgid= -o rss=` line; `rss` is in KiB.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_ps(line: &str) -> Option<Proc> {
    let mut parts = line.split_whitespace();
    let pid = parts.next()?.parse().ok()?;
    let ppid = parts.next()?.parse().ok()?;
    let group = parts.next()?.parse().ok()?;
    let kib: u64 = parts.next()?.parse().ok()?;
    parts.next().is_none().then_some(Proc {
        pid,
        ppid,
        group,
        rss: kib.saturating_mul(1024),
    })
}

/// Linux `/proc/<pid>/stat`: the pid, its parent and its group. The name in
/// parentheses may hold spaces and parentheses, so the fields are read after
/// the last `)`.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn parse_proc_stat(text: &str) -> Option<(u32, u32, u32)> {
    let pid = text.split_whitespace().next()?.parse().ok()?;
    let rest = &text[text.rfind(')')? + 1..];
    let mut fields = rest.split_whitespace();
    let _state = fields.next()?;
    let ppid = fields.next()?.parse().ok()?;
    let group = fields.next()?.parse().ok()?;
    Some((pid, ppid, group))
}

/// Linux `/proc/<pid>/statm`: the resident pages, as bytes.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn parse_statm(text: &str, page: u64) -> Option<u64> {
    let resident: u64 = text.split_whitespace().nth(1)?.parse().ok()?;
    Some(resident.saturating_mul(page))
}

/// Linux `/proc/meminfo`: (total, available) in bytes.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn parse_meminfo(text: &str) -> Option<(u64, u64)> {
    let field = |name: &str| -> Option<u64> {
        let line = text.lines().find(|line| line.starts_with(name))?;
        let kib: u64 = line[name.len()..]
            .trim()
            .trim_end_matches("kB")
            .trim()
            .parse()
            .ok()?;
        Some(kib.saturating_mul(1024))
    };
    Some((field("MemTotal:")?, field("MemAvailable:")?))
}

/// macOS `vm_stat`: the bytes free for a new process (free, inactive,
/// speculative and purgeable pages), at the page size its first line states.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_vm_stat(text: &str) -> Option<u64> {
    let first = text.lines().next()?;
    let page: u64 = first
        .split("page size of")
        .nth(1)?
        .split_whitespace()
        .next()?
        .parse()
        .ok()?;
    let pages = |name: &str| -> Option<u64> {
        let line = text
            .lines()
            .find(|line| line.trim_start().starts_with(name))?;
        line.rsplit(':')
            .next()?
            .trim()
            .trim_end_matches('.')
            .parse()
            .ok()
    };
    let free = pages("Pages free")?;
    let reclaimable: u64 = ["Pages inactive", "Pages speculative", "Pages purgeable"]
        .iter()
        .filter_map(|name| pages(name))
        .sum();
    Some((free + reclaimable).saturating_mul(page))
}

/// Every process with its parent, group and resident bytes, or None when the
/// table could not be read.
#[cfg(target_os = "macos")]
fn table() -> Option<Vec<Proc>> {
    let output = std::process::Command::new("/bin/ps")
        .args([
            "-ax", "-o", "pid=", "-o", "ppid=", "-o", "pgid=", "-o", "rss=",
        ])
        .env("LC_ALL", "C")
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    output.status.success().then(|| {
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(parse_ps)
            .collect()
    })
}

#[cfg(target_os = "linux")]
fn table() -> Option<Vec<Proc>> {
    // SAFETY: sysconf reads a constant of the running system.
    let page = match unsafe { libc::sysconf(libc::_SC_PAGESIZE) } {
        size if size > 0 => size as u64,
        _ => 4096,
    };
    let mut table = Vec::new();
    for entry in std::fs::read_dir("/proc").ok()?.flatten() {
        let name = entry.file_name();
        let Some(pid) = name.to_str().and_then(|n| n.parse::<u32>().ok()) else {
            continue;
        };
        // A process that exits between the listing and the read is skipped.
        let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else {
            continue;
        };
        let Ok(statm) = std::fs::read_to_string(format!("/proc/{pid}/statm")) else {
            continue;
        };
        if let (Some((pid, ppid, group)), Some(rss)) =
            (parse_proc_stat(&stat), parse_statm(&statm, page))
        {
            table.push(Proc {
                pid,
                ppid,
                group,
                rss,
            });
        }
    }
    Some(table)
}

/// (total, free) bytes of RAM.
#[cfg(target_os = "macos")]
fn machine() -> (Option<u64>, Option<u64>) {
    let run = |program: &str, args: &[&str]| -> Option<String> {
        let output = std::process::Command::new(program)
            .args(args)
            .env("LC_ALL", "C")
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    };
    // macOS GUI `.app` bundles launch with a minimal PATH that omits `/usr/sbin`,
    // so call `/usr/sbin/sysctl` and `/usr/bin/vm_stat` by absolute path.
    let total =
        run("/usr/sbin/sysctl", &["-n", "hw.memsize"]).and_then(|text| text.trim().parse().ok());
    let free = run("/usr/bin/vm_stat", &[]).and_then(|text| parse_vm_stat(&text));
    (total, free)
}

#[cfg(target_os = "linux")]
fn machine() -> (Option<u64>, Option<u64>) {
    match std::fs::read_to_string("/proc/meminfo")
        .ok()
        .as_deref()
        .and_then(parse_meminfo)
    {
        Some((total, available)) => (Some(total), Some(available)),
        None => (None, None),
    }
}

#[cfg(windows)]
fn machine() -> (Option<u64>, Option<u64>) {
    match crate::windows::memory_status() {
        Ok((total, free)) => (Some(total), Some(free)),
        Err(_) => (None, None),
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn machine() -> (Option<u64>, Option<u64>) {
    (None, None)
}

/// The resident bytes and process count of each agent in `agents` (session id, pid).
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn measure(agents: &[(String, u32)]) -> Vec<SessionMemory> {
    let Some(table) = table() else {
        return Vec::new();
    };
    agents
        .iter()
        .filter_map(|(session_id, pid)| {
            let (bytes, processes) = tree_memory(*pid, &table);
            (processes > 0).then(|| SessionMemory {
                session_id: session_id.clone(),
                bytes,
                processes,
            })
        })
        .collect()
}

#[cfg(windows)]
fn measure(agents: &[(String, u32)]) -> Vec<SessionMemory> {
    let Ok(parents) = crate::windows::process_parents() else {
        return Vec::new();
    };
    agents
        .iter()
        .filter_map(|(session_id, pid)| {
            let (bytes, processes) = crate::windows::tree_working_set(*pid, &parents).ok()?;
            Some(SessionMemory {
                session_id: session_id.clone(),
                bytes,
                processes,
            })
        })
        .collect()
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn measure(_agents: &[(String, u32)]) -> Vec<SessionMemory> {
    Vec::new()
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionMemory {
    session_id: String,
    bytes: u64,
    processes: usize,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentMemory {
    /// Each running agent asked for, with its tree's resident bytes.
    sessions: Vec<SessionMemory>,
    /// What the machine can give a new process now, when it could be read.
    free_bytes: Option<u64>,
    total_bytes: Option<u64>,
}

/// The agents to measure: the running ones `wanted` names, or all of them.
pub(crate) fn chosen(running: Vec<(String, u32)>, wanted: Option<&[String]>) -> Vec<(String, u32)> {
    match wanted {
        None => running,
        Some(ids) => running
            .into_iter()
            .filter(|(session_id, _)| ids.iter().any(|id| id == session_id))
            .collect(),
    }
}

/// The memory of the running agents `session_ids` names (every running agent
/// when it is absent), and the machine's free and total memory. One read of
/// the process table per call; nothing runs between calls.
#[tauri::command(async)]
pub fn agent_memory(
    host: State<'_, crate::harness::HarnessHost>,
    session_ids: Option<Vec<String>>,
) -> AgentMemory {
    let agents = chosen(host.running_pids(), session_ids.as_deref());
    let sessions = if agents.is_empty() {
        Vec::new()
    } else {
        measure(&agents)
    };
    let (total_bytes, free_bytes) = machine();
    AgentMemory {
        sessions,
        free_bytes,
        total_bytes,
    }
}

/// Live machine resource snapshot for the footer bar's 5-bar CPU / GPU / RAM meter.
/// Reuses [`machine`] for physical memory so RAM telemetry is never duplicated.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SystemResources {
    pub cpu_percent: u8,
    pub gpu_percent: Option<u8>,
    pub memory_percent: Option<u8>,
    pub free_memory_bytes: Option<u64>,
    pub total_memory_bytes: Option<u64>,
    pub cpu_cores: usize,
}

/// Used memory percentage (`0..=100`) from `(total, free)` bytes.
pub(crate) fn memory_used_percent(total_bytes: Option<u64>, free_bytes: Option<u64>) -> Option<u8> {
    let total = total_bytes.filter(|&t| t > 0)?;
    let free = free_bytes?;
    let used = total.saturating_sub(free);
    Some(((used.saturating_mul(100)) / total).min(100) as u8)
}

/// CPU busy percentage (`0..=100`) from two `(idle, total)` counter readings.
#[cfg(any(windows, target_os = "linux", test))]
pub(crate) fn cpu_percent_from_deltas(
    prev_idle: u64,
    prev_total: u64,
    idle: u64,
    total: u64,
) -> Option<u8> {
    let d_total = total.saturating_sub(prev_total);
    if d_total == 0 {
        return None;
    }
    let d_idle = idle.saturating_sub(prev_idle).min(d_total);
    let busy = d_total.saturating_sub(d_idle);
    Some(((busy.saturating_mul(100)) / d_total).min(100) as u8)
}

/// macOS `ps -A -o %cpu=` sum divided by `cpu_cores`, clamped `0..=100`.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_ps_cpu_percent(output: &str, cpu_cores: usize) -> Option<u8> {
    let cores = cpu_cores.max(1) as f64;
    let mut sum = 0.0_f64;
    let mut seen = false;
    for line in output.lines() {
        if let Ok(val) = line.trim().parse::<f64>() {
            if val.is_finite() && val >= 0.0 {
                sum += val;
                seen = true;
            }
        }
    }
    seen.then(|| (sum / cores).round().clamp(0.0, 100.0) as u8)
}

/// macOS `ioreg -r -d 1 -w 0 -c IOAccelerator` → `"Device Utilization %"=NN` (Apple Silicon & Intel GPUs).
#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_ioreg_gpu_util(output: &str) -> Option<u8> {
    const KEY: &str = "\"Device Utilization %\"=";
    let mut best: Option<u8> = None;
    let mut rest = output;
    while let Some(idx) = rest.find(KEY) {
        let after = &rest[idx + KEY.len()..];
        let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(val) = digits.parse::<u64>() {
            let pct = val.min(100) as u8;
            best = Some(best.map_or(pct, |cur| cur.max(pct)));
        }
        rest = after;
    }
    best
}

/// `nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits` → max GPU utilization `0..=100`.
#[cfg(any(windows, target_os = "linux", test))]
pub(crate) fn parse_nvidia_smi_util(output: &str) -> Option<u8> {
    let mut best: Option<u8> = None;
    for line in output.lines() {
        let trimmed = line.trim();
        if let Ok(val) = trimmed.parse::<u64>() {
            let pct = val.min(100) as u8;
            best = Some(best.map_or(pct, |cur| cur.max(pct)));
        }
    }
    best
}

/// Linux `/proc/stat` first `cpu ...` line → `(idle_plus_iowait, total)`.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn parse_proc_cpu_stat(text: &str) -> Option<(u64, u64)> {
    let line = text.lines().find(|l| l.starts_with("cpu "))?;
    let nums: Vec<u64> = line
        .split_whitespace()
        .skip(1)
        .filter_map(|part| part.parse::<u64>().ok())
        .collect();
    if nums.len() < 4 {
        return None;
    }
    let idle = nums[3].saturating_add(nums.get(4).copied().unwrap_or(0));
    let total: u64 = nums.iter().copied().sum();
    Some((idle, total))
}

#[cfg(windows)]
fn read_cpu_percent(_cpu_cores: usize) -> u8 {
    use std::sync::Mutex;
    static PREV: Mutex<Option<(u64, u64)>> = Mutex::new(None);
    let Ok((idle, total)) = crate::windows::system_cpu_times() else {
        return 0;
    };
    let mut guard = PREV.lock().unwrap_or_else(|e| e.into_inner());
    let before = guard.replace((idle, total));
    match before {
        Some((prev_idle, prev_total)) => {
            cpu_percent_from_deltas(prev_idle, prev_total, idle, total).unwrap_or(0)
        }
        None => 0,
    }
}

#[cfg(target_os = "macos")]
fn read_cpu_percent(cpu_cores: usize) -> u8 {
    let Ok(out) = std::process::Command::new("/bin/ps")
        .args(["-A", "-o", "%cpu="])
        .output()
    else {
        return 0;
    };
    if !out.status.success() {
        return 0;
    }
    parse_ps_cpu_percent(&String::from_utf8_lossy(&out.stdout), cpu_cores).unwrap_or(0)
}

#[cfg(target_os = "linux")]
fn read_cpu_percent(_cpu_cores: usize) -> u8 {
    use std::sync::Mutex;
    static PREV: Mutex<Option<(u64, u64)>> = Mutex::new(None);
    let Ok(text) = std::fs::read_to_string("/proc/stat") else {
        return 0;
    };
    let Some((idle, total)) = parse_proc_cpu_stat(&text) else {
        return 0;
    };
    let mut guard = PREV.lock().unwrap_or_else(|e| e.into_inner());
    let before = guard.replace((idle, total));
    match before {
        Some((prev_idle, prev_total)) => {
            cpu_percent_from_deltas(prev_idle, prev_total, idle, total).unwrap_or(0)
        }
        None => 0,
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn read_cpu_percent(_cpu_cores: usize) -> u8 {
    0
}

#[cfg(target_os = "macos")]
fn read_gpu_percent() -> Option<u8> {
    // macOS GUI `.app` bundles omit `/usr/sbin` from PATH; call `/usr/sbin/ioreg` directly.
    let out = std::process::Command::new("/usr/sbin/ioreg")
        .args(["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    parse_ioreg_gpu_util(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(any(windows, target_os = "linux"))]
fn read_gpu_percent() -> Option<u8> {
    use std::sync::OnceLock;
    static HAS_NVIDIA_SMI: OnceLock<bool> = OnceLock::new();
    let probe = || {
        let mut cmd = std::process::Command::new("nvidia-smi");
        cmd.args([
            "--query-gpu=utilization.gpu",
            "--format=csv,noheader,nounits",
        ]);
        #[cfg(windows)]
        crate::hide_window_console(&mut cmd);
        cmd.output().ok()
    };
    if let Some(&available) = HAS_NVIDIA_SMI.get() {
        if !available {
            return None;
        }
        let out = probe()?;
        return out
            .status
            .success()
            .then(|| parse_nvidia_smi_util(&String::from_utf8_lossy(&out.stdout)))
            .flatten();
    }
    let out = probe();
    let ok = out.as_ref().is_some_and(|o| o.status.success());
    let _ = HAS_NVIDIA_SMI.set(ok);
    out.filter(|o| o.status.success())
        .and_then(|o| parse_nvidia_smi_util(&String::from_utf8_lossy(&o.stdout)))
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn read_gpu_percent() -> Option<u8> {
    None
}

/// Live machine CPU, GPU, and RAM utilization for the footer bar resource meter.
/// Runs off the main UI thread (`async`) and reuses [`machine`] for physical RAM.
#[tauri::command(async)]
pub fn system_resources() -> SystemResources {
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    let cpu_percent = read_cpu_percent(cpu_cores);
    let gpu_percent = read_gpu_percent();
    let (total_memory_bytes, free_memory_bytes) = machine();
    let memory_percent = memory_used_percent(total_memory_bytes, free_memory_bytes);
    SystemResources {
        cpu_percent,
        gpu_percent,
        memory_percent,
        free_memory_bytes,
        total_memory_bytes,
        cpu_cores,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proc(pid: u32, ppid: u32, group: u32, rss: u64) -> Proc {
        Proc {
            pid,
            ppid,
            group,
            rss,
        }
    }

    /// Fails if the tree misses a descendant, a process left in the group after
    /// its parent exited, or takes in a stranger, init or the caller's group.
    #[test]
    fn a_tree_is_the_agent_its_descendants_and_its_group() {
        let table = [
            proc(1, 0, 1, 10),
            proc(500, 1, 500, 1_000),   // the agent, its own group
            proc(501, 500, 500, 200),   // node child
            proc(502, 501, 500, 30),    // its child, an MCP server
            proc(503, 1, 500, 40),      // reparented, still in the group
            proc(504, 500, 504, 5),     // a child that made a group of its own
            proc(600, 1, 600, 9_999),   // another agent
            proc(601, 600, 600, 9_999), // its child
        ];
        let mut pids: Vec<u32> = tree_of(500, &table).iter().map(|p| p.pid).collect();
        pids.sort_unstable();
        assert_eq!(pids, [500, 501, 502, 503, 504]);
        assert_eq!(tree_memory(500, &table), (1_275, 5));
        assert_eq!(
            tree_memory(700, &table),
            (0, 0),
            "an agent no longer running"
        );
        assert_eq!(tree_memory(1, &table), (0, 0));
        assert_eq!(tree_memory(0, &table), (0, 0));
        // A loop in a broken table ends.
        let looped = [proc(10, 11, 10, 1), proc(11, 10, 10, 1)];
        assert_eq!(tree_memory(10, &looped), (2, 2));
    }

    #[test]
    fn ps_lines_are_read_in_kib() {
        assert_eq!(
            parse_ps("  512   1   512  41984"),
            Some(proc(512, 1, 512, 41_984 * 1024))
        );
        for bad in [
            "",
            "512 1 512",
            "512 1 512 x",
            "a 1 512 4",
            "512 1 512 4 extra",
        ] {
            assert_eq!(parse_ps(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn linux_proc_files_are_read_whatever_the_name_holds() {
        let stat = "4242 (node (MCP) srv) S 4200 4200 4200 0 -1 4194560 1 0 0 0";
        assert_eq!(parse_proc_stat(stat), Some((4242, 4200, 4200)));
        assert_eq!(parse_proc_stat("garbage"), None);
        assert_eq!(
            parse_statm("10000 2500 300 1 0 900 0", 4096),
            Some(2500 * 4096)
        );
        assert_eq!(parse_statm("10000", 4096), None);
        let meminfo = "MemTotal:        8048576 kB\nMemFree:          123456 kB\nMemAvailable:    3145728 kB\n";
        assert_eq!(
            parse_meminfo(meminfo),
            Some((8_048_576 * 1024, 3_145_728 * 1024))
        );
        assert_eq!(parse_meminfo("MemTotal: 1 kB\n"), None);
    }

    /// `vm_stat` as macOS 15 prints it (recorded on the test Mac).
    #[test]
    fn macos_free_memory_counts_the_pages_it_can_reclaim() {
        let text = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\n\
Pages free:                                3000.\n\
Pages active:                             90000.\n\
Pages inactive:                           80000.\n\
Pages speculative:                         2000.\n\
Pages throttled:                              0.\n\
Pages wired down:                         70000.\n\
Pages purgeable:                           1000.\n";
        assert_eq!(
            parse_vm_stat(text),
            Some((3000 + 80000 + 2000 + 1000) * 16384)
        );
        assert_eq!(parse_vm_stat("Pages free: 3.\n"), None);
    }

    #[test]
    fn only_the_running_agents_asked_for_are_measured() {
        let running = vec![("a".to_string(), 10), ("b".to_string(), 20)];
        assert_eq!(chosen(running.clone(), None), running);
        assert_eq!(
            chosen(
                running.clone(),
                Some(&["b".to_string(), "gone".to_string()])
            ),
            [("b".to_string(), 20)]
        );
        assert!(chosen(running, Some(&[])).is_empty());
    }

    #[test]
    fn system_resource_parsers_handle_macos_linux_and_windows_outputs() {
        assert_eq!(memory_used_percent(Some(8_000), Some(2_000)), Some(75));
        assert_eq!(memory_used_percent(Some(8_000), Some(8_000)), Some(0));
        assert_eq!(memory_used_percent(Some(0), Some(0)), None);
        assert_eq!(memory_used_percent(None, Some(100)), None);

        assert_eq!(cpu_percent_from_deltas(100, 200, 130, 300), Some(70));
        assert_eq!(cpu_percent_from_deltas(100, 200, 200, 300), Some(0));
        assert_eq!(cpu_percent_from_deltas(100, 200, 100, 200), None);

        assert_eq!(parse_ps_cpu_percent(" 12.5\n 67.5\n 0.0\n", 4), Some(20));
        assert_eq!(parse_ps_cpu_percent("900.0\n", 4), Some(100));
        assert_eq!(parse_ps_cpu_percent("not-a-number\n", 4), None);

        let ioreg =
            r#"| "PerformanceStatistics" = {"Device Utilization %"=37,"Tiler Utilization %"=12}"#;
        assert_eq!(parse_ioreg_gpu_util(ioreg), Some(37));
        assert_eq!(parse_ioreg_gpu_util("no gpu stats"), None);

        assert_eq!(parse_nvidia_smi_util(" 14 \n 68 \n"), Some(68));
        assert_eq!(parse_nvidia_smi_util(""), None);

        let proc_stat = "cpu  100 20 80 700 100 0 0 0 0 0\ncpu0 50 10 40 350 50 0 0 0 0 0\n";
        assert_eq!(parse_proc_cpu_stat(proc_stat), Some((800, 1000)));
        assert_eq!(parse_proc_cpu_stat("intr 1 2 3"), None);
    }

    /// A real tree on this machine: a shell leading its own group, with two
    /// children. Fails if the measurement reads no process, misses a child or
    /// reads no memory.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn a_real_agent_tree_is_measured() {
        use std::os::unix::process::CommandExt;
        let mut child = std::process::Command::new("sh")
            .args(["-c", "sleep 30 & sleep 30 & wait"])
            .process_group(0)
            .spawn()
            .expect("sh starts");
        let pid = child.id();
        let mut found = (0, 0);
        for _ in 0..50 {
            let measured = measure(&[("s".to_string(), pid)]);
            if let Some(m) = measured.first() {
                found = (m.bytes, m.processes);
                if m.processes >= 3 {
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        // SAFETY: the group is the child's own (process_group(0)).
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
        let _ = child.wait();
        assert!(found.1 >= 3, "processes: {found:?}");
        assert!(found.0 > 0, "bytes: {found:?}");
        let (total, free) = machine();
        assert!(total.is_some_and(|t| t > 0) && free.is_some_and(|f| f > 0 && Some(f) <= total));
    }
}
