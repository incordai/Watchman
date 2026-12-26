//! Real OS CPU, GPU, and RAM utilization reader for Watchman's footer `SystemResourceMeter`.
//! Exact port of `D:\Projects\watchman\src-tauri\src\agents\agent_memory.rs` + `windows.rs`
//! (Win32 `GetSystemTimes` + `GlobalMemoryStatusEx` + `nvidia-smi` GPU probe on Windows).

use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SystemResources {
    pub cpu_percent: u8,
    pub gpu_percent: Option<u8>,
    pub memory_percent: Option<u8>,
    pub free_memory_bytes: Option<u64>,
    pub total_memory_bytes: Option<u64>,
    pub cpu_cores: usize,
}

impl SystemResources {
    pub fn format_tooltip(&self) -> String {
        let cpu = self.cpu_percent.min(100);
        let core_word = if self.cpu_cores == 1 { "core" } else { "cores" };
        let mut parts = vec![format!(
            "CPU {cpu}% used ({}% free · {} {core_word})",
            100u8.saturating_sub(cpu),
            self.cpu_cores
        )];
        if let Some(gpu) = self.gpu_percent {
            let gpu = gpu.min(100);
            parts.push(format!("GPU {gpu}% used ({}% free)", 100u8.saturating_sub(gpu)));
        }
        if let Some(mem) = self.memory_percent {
            let mem = mem.min(100);
            if let (Some(free), Some(total)) = (self.free_memory_bytes, self.total_memory_bytes)
                && total > 0
            {
                parts.push(format!(
                    "RAM {mem}% used ({} free of {})",
                    format_bytes(free),
                    format_bytes(total)
                ));
            } else {
                parts.push(format!("RAM {mem}% used ({}% free)", 100u8.saturating_sub(mem)));
            }
        }
        parts.join(" · ")
    }
}

pub fn format_bytes(bytes: u64) -> String {
    const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
    const MIB: f64 = 1024.0 * 1024.0;
    if bytes as f64 >= GIB {
        format!("{:.1} GB", (bytes as f64) / GIB)
    } else {
        format!("{:.0} MB", (bytes as f64) / MIB)
    }
}

fn cpu_percent_from_deltas(prev_idle: u64, prev_total: u64, idle: u64, total: u64) -> Option<u8> {
    let d_total = total.saturating_sub(prev_total);
    if d_total == 0 {
        return None;
    }
    let d_idle = idle.saturating_sub(prev_idle).min(d_total);
    let busy = d_total.saturating_sub(d_idle);
    Some(((busy.saturating_mul(100)) / d_total).min(100) as u8)
}

#[cfg(windows)]
fn windows_memory() -> (Option<u64>, Option<u64>) {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    #[allow(unsafe_code)]
    unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) == 0 {
            return (None, None);
        }
        (Some(status.ullTotalPhys), Some(status.ullAvailPhys))
    }
}

#[cfg(windows)]
fn windows_cpu_times() -> Option<(u64, u64)> {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::GetSystemTimes;
    let to_u64 = |ft: FILETIME| (u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime);
    #[allow(unsafe_code)]
    unsafe {
        let mut idle: FILETIME = std::mem::zeroed();
        let mut kernel: FILETIME = std::mem::zeroed();
        let mut user: FILETIME = std::mem::zeroed();
        if GetSystemTimes(&mut idle, &mut kernel, &mut user) == 0 {
            return None;
        }
        let idle_u = to_u64(idle);
        let total_u = to_u64(kernel).saturating_add(to_u64(user));
        Some((idle_u, total_u))
    }
}

#[cfg(windows)]
fn read_cpu_percent() -> u8 {
    static PREV: Mutex<Option<(u64, u64)>> = Mutex::new(None);
    let Some((idle, total)) = windows_cpu_times() else {
        return 0;
    };
    let mut guard = PREV.lock().unwrap_or_else(|e| e.into_inner());
    let before = guard.replace((idle, total));
    match before {
        Some((pi, pt)) => cpu_percent_from_deltas(pi, pt, idle, total).unwrap_or(0),
        None => {
            // Take a short 120ms delta on very first sample so initial bar isn't stuck at 0%
            drop(guard);
            std::thread::sleep(std::time::Duration::from_millis(120));
            if let Some((idle2, total2)) = windows_cpu_times() {
                let mut g2 = PREV.lock().unwrap_or_else(|e| e.into_inner());
                let _ = g2.replace((idle2, total2));
                return cpu_percent_from_deltas(idle, total, idle2, total2).unwrap_or(0);
            }
            0
        }
    }
}

#[cfg(not(windows))]
fn windows_memory() -> (Option<u64>, Option<u64>) {
    (None, None)
}

#[cfg(not(windows))]
fn read_cpu_percent() -> u8 {
    0
}

fn parse_nvidia_smi_util(output: &str) -> Option<u8> {
    let mut best: Option<u8> = None;
    for line in output.lines() {
        if let Ok(val) = line.trim().parse::<u64>() {
            let pct = val.min(100) as u8;
            best = Some(best.map_or(pct, |cur| cur.max(pct)));
        }
    }
    best
}

fn read_gpu_percent() -> Option<u8> {
    static HAS_NVIDIA_SMI: OnceLock<bool> = OnceLock::new();
    let probe = || {
        let mut cmd = Command::new("nvidia-smi");
        cmd.args([
            "--query-gpu=utilization.gpu",
            "--format=csv,noheader,nounits",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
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

/// Sample real live CPU, GPU, and RAM utilization from the OS.
pub fn sample_system_resources() -> SystemResources {
    let cpu_cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    let cpu_percent = read_cpu_percent();
    let gpu_percent = read_gpu_percent();
    let (total_memory_bytes, free_memory_bytes) = windows_memory();
    let memory_percent = match (total_memory_bytes, free_memory_bytes) {
        (Some(total), Some(free)) if total > 0 => {
            let used = total.saturating_sub(free);
            Some(((used.saturating_mul(100)) / total).min(100) as u8)
        }
        _ => None,
    };
    SystemResources {
        cpu_percent,
        gpu_percent,
        memory_percent,
        free_memory_bytes,
        total_memory_bytes,
        cpu_cores,
    }
}
