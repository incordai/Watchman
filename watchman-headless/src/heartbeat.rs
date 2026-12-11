// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Topic: Watchman native activity-aware heartbeat runner
//!
//! Runs a child agent process while continuously monitoring real stdout, stderr,
//! and workspace filesystem activity. Never kills an active model; only fires
//! stall recovery after `idle_timeout_secs` of genuine inactivity, retrying and
//! automatically escalating to `fallback_model` on persistent stalls.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Specification for running one agent phase under Watchman's activity heartbeat.
#[derive(Debug, Clone)]
pub struct HeartbeatSpec {
    pub program: PathBuf,
    pub workdir: PathBuf,
    pub env: BTreeMap<String, String>,
    pub primary_model: String,
    pub fallback_model: Option<String>,
    pub idle_timeout_secs: u64,
    pub max_retries: u32,
    pub stream_log: PathBuf,
    pub stderr_log: PathBuf,
    pub heartbeat_log: PathBuf,
}

/// Telemetry emitted to `heartbeat_log` and returned to Watchman's runner.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeartbeatReport {
    pub exit_code: i32,
    pub attempts: u32,
    pub stalls: u32,
    pub model_used: String,
    pub fallback_triggered: bool,
    pub elapsed_ms: u64,
    pub bytes_stdout: u64,
    pub bytes_stderr: u64,
    pub timed_out: bool,
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Shallow + 1-level nested mtime fingerprint of `workdir` so quiet compilation/checkpoint writes count as alive.
fn workdir_activity_fingerprint(workdir: &Path) -> u64 {
    const SKIP: &[&str] = &[".git", "node_modules", "__pycache__", ".venv", "venv"];
    let mut acc: u64 = 0;
    let Ok(entries) = fs::read_dir(workdir) else {
        return 0;
    };
    for entry in entries.flatten().take(64) {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if SKIP.iter().any(|s| *s == name_str) {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            let len = meta.len();
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            acc = acc.wrapping_mul(31).wrapping_add(len ^ mtime);
            if meta.is_dir() {
                if let Ok(sub) = fs::read_dir(entry.path()) {
                    for child in sub.flatten().take(32) {
                        if let Ok(cm) = child.metadata() {
                            let clen = cm.len();
                            let cmtime = cm
                                .modified()
                                .ok()
                                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                                .map(|d| d.as_secs())
                                .unwrap_or(0);
                            acc = acc.wrapping_mul(31).wrapping_add(clen ^ cmtime);
                        }
                    }
                }
            }
        }
    }
    acc
}

/// Topic: Linux /proc descendant process-tree CPU tick monitor
/// Sum kernel `utime + stime` CPU jiffies across `root_pid` and all its descendant processes.
/// Returns `None` on non-Linux hosts where `/proc` is unavailable.
#[cfg(target_os = "linux")]
fn process_tree_cpu_ticks(root_pid: u32) -> Option<u64> {
    use std::collections::{HashMap, VecDeque};

    let entries = fs::read_dir("/proc").ok()?;
    let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut ticks_map: HashMap<u32, u64> = HashMap::new();

    for entry in entries.flatten() {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        let Ok(stat) = fs::read_to_string(entry.path().join("stat")) else {
            continue;
        };
        // Format: `pid (comm with spaces/parens) state ppid pgrp ... utime stime ...`
        let Some(rparen) = stat.rfind(')') else {
            continue;
        };
        let fields: Vec<&str> = stat[rparen + 1..].split_whitespace().collect();
        // After ')': [0]=state, [1]=ppid, ..., [11]=utime, [12]=stime, [13]=cutime, [14]=cstime
        if fields.len() < 15 {
            continue;
        }
        let Ok(ppid) = fields[1].parse::<u32>() else {
            continue;
        };
        let utime = fields[11].parse::<u64>().unwrap_or(0);
        let stime = fields[12].parse::<u64>().unwrap_or(0);
        let cutime = fields[13].parse::<u64>().unwrap_or(0);
        let cstime = fields[14].parse::<u64>().unwrap_or(0);
        children_map.entry(ppid).or_default().push(pid);
        ticks_map.insert(
            pid,
            utime
                .saturating_add(stime)
                .saturating_add(cutime)
                .saturating_add(cstime),
        );
    }

    let mut total: u64 = 0;
    let mut queue: VecDeque<u32> = VecDeque::new();
    queue.push_back(root_pid);
    let mut visited = 0usize;
    while let Some(pid) = queue.pop_front() {
        visited += 1;
        if visited > 4096 {
            break;
        }
        if let Some(t) = ticks_map.get(&pid) {
            total = total.saturating_add(*t);
        }
        if let Some(kids) = children_map.get(&pid) {
            for &kid in kids {
                queue.push_back(kid);
            }
        }
    }
    Some(total)
}

#[cfg(not(target_os = "linux"))]
fn process_tree_cpu_ticks(_root_pid: u32) -> Option<u64> {
    None
}

/// Kill `root_pid` and any descendant processes on Linux so stalled workers never leak child jobs.
#[cfg(target_os = "linux")]
fn kill_descendant_tree(root_pid: u32) {
    use std::collections::{HashMap, VecDeque};

    let Ok(entries) = fs::read_dir("/proc") else {
        return;
    };
    let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();
    for entry in entries.flatten() {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        let Ok(stat) = fs::read_to_string(entry.path().join("stat")) else {
            continue;
        };
        let Some(rparen) = stat.rfind(')') else {
            continue;
        };
        let fields: Vec<&str> = stat[rparen + 1..].split_whitespace().collect();
        if let Some(Ok(ppid)) = fields.get(1).map(|s| s.parse::<u32>()) {
            children_map.entry(ppid).or_default().push(pid);
        }
    }
    let mut pids: Vec<u32> = Vec::new();
    let mut queue: VecDeque<u32> = VecDeque::new();
    queue.push_back(root_pid);
    while let Some(pid) = queue.pop_front() {
        if pids.len() > 2048 {
            break;
        }
        if pid != root_pid {
            pids.push(pid);
        }
        if let Some(kids) = children_map.get(&pid) {
            for &kid in kids {
                queue.push_back(kid);
            }
        }
    }
    for pid in pids.into_iter().rev() {
        let _ = Command::new("kill")
            .args(["-9", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[cfg(not(target_os = "linux"))]
fn kill_descendant_tree(_root_pid: u32) {}

/// Execute a command built by `build_args(model_slug)` with native activity-aware stall recovery.
pub fn run_with_heartbeat<F>(spec: &HeartbeatSpec, build_args: F) -> Result<HeartbeatReport, String>
where
    F: Fn(&str) -> Vec<String>,
{
    let started = Instant::now();
    let max_attempts = spec.max_retries.saturating_add(1).max(1);
    let idle_ms = spec.idle_timeout_secs.max(1) * 1000;

    if let Some(parent) = spec.stream_log.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Some(parent) = spec.stderr_log.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Some(parent) = spec.heartbeat_log.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let mut stalls: u32 = 0;
    let mut last_exit_code: i32 = -1;
    let mut total_stdout: u64 = 0;
    let mut total_stderr: u64 = 0;
    let mut model_used = spec.primary_model.clone();
    let mut fallback_triggered = false;
    let mut last_timed_out = false;

    for attempt in 1..=max_attempts {
        if attempt > 1 {
            if let Some(fb) = spec
                .fallback_model
                .as_deref()
                .filter(|s| !s.is_empty() && *s != spec.primary_model)
            {
                model_used = fb.to_string();
                fallback_triggered = true;
            }
        } else {
            model_used = spec.primary_model.clone();
        }

        let args = build_args(&model_used);
        let mut cmd = Command::new(&spec.program);
        cmd.args(&args)
            .current_dir(&spec.workdir)
            .envs(&spec.env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "failed to spawn {} (attempt {attempt}): {e}",
                spec.program.display()
            )
        })?;

        let last_activity = Arc::new(AtomicU64::new(now_millis()));
        let bytes_out = Arc::new(AtomicU64::new(0));
        let bytes_err = Arc::new(AtomicU64::new(0));
        let stop_flag = Arc::new(AtomicBool::new(false));

        let mut out_file = File::create(&spec.stream_log)
            .map_err(|e| format!("create stream log {}: {e}", spec.stream_log.display()))?;
        let mut err_file = File::create(&spec.stderr_log)
            .map_err(|e| format!("create stderr log {}: {e}", spec.stderr_log.display()))?;

        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();

        let act_out = Arc::clone(&last_activity);
        let cnt_out = Arc::clone(&bytes_out);
        let t_out = thread::spawn(move || {
            if let Some(mut pipe) = stdout_pipe {
                let mut buf = [0u8; 8192];
                while let Ok(n) = pipe.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let _ = out_file.write_all(&buf[..n]);
                    let _ = out_file.flush();
                    cnt_out.fetch_add(n as u64, Ordering::Relaxed);
                    act_out.store(now_millis(), Ordering::Relaxed);
                }
            }
        });

        let act_err = Arc::clone(&last_activity);
        let cnt_err = Arc::clone(&bytes_err);
        let t_err = thread::spawn(move || {
            if let Some(mut pipe) = stderr_pipe {
                let mut buf = [0u8; 8192];
                while let Ok(n) = pipe.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let _ = err_file.write_all(&buf[..n]);
                    let _ = err_file.flush();
                    cnt_err.fetch_add(n as u64, Ordering::Relaxed);
                    act_err.store(now_millis(), Ordering::Relaxed);
                }
            }
        });

        let child_pid = child.id();
        let mut prev_fp = workdir_activity_fingerprint(&spec.workdir);
        let mut prev_cpu_ticks = process_tree_cpu_ticks(child_pid).unwrap_or(0);
        let probe_interval = Duration::from_secs(5).min(Duration::from_millis((idle_ms / 3).max(200)));
        let min_cpu_ticks = ((probe_interval.as_millis() as u64).saturating_mul(5) / 1000).max(2);
        let mut last_fp_check = Instant::now();
        let mut stalled_this_attempt = false;

        let exit_code = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.code().unwrap_or(-1),
                Ok(None) => {
                    if last_fp_check.elapsed() >= probe_interval {
                        let fp = workdir_activity_fingerprint(&spec.workdir);
                        if fp != prev_fp {
                            prev_fp = fp;
                            last_activity.store(now_millis(), Ordering::Relaxed);
                        }
                        if let Some(cpu_ticks) = process_tree_cpu_ticks(child_pid) {
                            // Active CPU across child + descendants (~>=5% of one core over probe_interval)
                            // proves real local computation (PyTorch training, cargo/gcc build, solver, test suite).
                            if cpu_ticks.saturating_sub(prev_cpu_ticks) >= min_cpu_ticks {
                                last_activity.store(now_millis(), Ordering::Relaxed);
                            }
                            prev_cpu_ticks = cpu_ticks;
                        }
                        last_fp_check = Instant::now();
                    }

                    let idle_for = now_millis().saturating_sub(last_activity.load(Ordering::Relaxed));
                    if idle_for >= idle_ms {
                        stalled_this_attempt = true;
                        stalls += 1;
                        kill_descendant_tree(child_pid);
                        let _ = child.kill();
                        let _ = child.wait();
                        break 124;
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                Err(_) => {
                    kill_descendant_tree(child_pid);
                    let _ = child.kill();
                    let _ = child.wait();
                    break -1;
                }
            }
        };

        stop_flag.store(true, Ordering::Relaxed);
        let _ = t_out.join();
        let _ = t_err.join();

        last_exit_code = exit_code;
        total_stdout = bytes_out.load(Ordering::Relaxed);
        total_stderr = bytes_err.load(Ordering::Relaxed);
        last_timed_out = stalled_this_attempt;

        let report = HeartbeatReport {
            exit_code: last_exit_code,
            attempts: attempt,
            stalls,
            model_used: model_used.clone(),
            fallback_triggered,
            elapsed_ms: started.elapsed().as_millis() as u64,
            bytes_stdout: total_stdout,
            bytes_stderr: total_stderr,
            timed_out: last_timed_out,
        };
        if let Ok(json) = serde_json::to_string_pretty(&report) {
            let _ = fs::write(&spec.heartbeat_log, json);
        }

        // Only retry on genuine stall timeout (124); normal completion or hard error returns immediately.
        if !stalled_this_attempt || attempt == max_attempts {
            return Ok(report);
        }
    }

    Ok(HeartbeatReport {
        exit_code: last_exit_code,
        attempts: max_attempts,
        stalls,
        model_used,
        fallback_triggered,
        elapsed_ms: started.elapsed().as_millis() as u64,
        bytes_stdout: total_stdout,
        bytes_stderr: total_stderr,
        timed_out: last_timed_out,
    })
}
