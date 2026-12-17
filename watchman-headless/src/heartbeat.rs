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
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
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
    /// Optional cross-harness fallback binary (e.g. `codex`) used when the primary harness
    /// exhausts quota/accounts, hits content safety filters, or persistently stalls.
    pub fallback_program: Option<PathBuf>,
    /// Logical harness name for `fallback_program` (e.g. `"codex"`).
    pub fallback_harness: Option<String>,
    /// Model slug passed to `fallback_program` (e.g. `"gpt-6.3-astra"`).
    pub fallback_harness_model: Option<String>,
    pub idle_timeout_secs: u64,
    pub max_retries: u32,
    /// Optional hard wall-clock deadline (seconds) shared across ALL attempts of this phase.
    pub phase_timeout_secs: Option<u64>,
    pub stream_log: PathBuf,
    pub stderr_log: PathBuf,
    pub heartbeat_log: PathBuf,
    /// Ordered list of Watchman OAuth token files for multi-account failover (index 0 = primary).
    pub account_tokens: Vec<PathBuf>,
    /// Destination path where the active OAuth token is written when rotating accounts.
    pub active_token_dest: Option<PathBuf>,
}

/// Telemetry emitted to `heartbeat_log` and returned to Watchman's runner.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeartbeatReport {
    pub exit_code: i32,
    pub attempts: u32,
    pub stalls: u32,
    pub model_used: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness_used: Option<String>,
    pub fallback_triggered: bool,
    pub account_switches: u32,
    pub account_used: Option<String>,
    pub elapsed_ms: u64,
    pub bytes_stdout: u64,
    pub bytes_stderr: u64,
    pub timed_out: bool,
}

/// Topic: Watchman headless multi-account OAuth pool discovery
/// Discover ordered Watchman Antigravity OAuth token files for automatic failover.
pub fn discover_account_tokens(home: Option<&Path>) -> (Vec<PathBuf>, Option<PathBuf>) {
    let mut tokens: Vec<PathBuf> = Vec::new();
    let active_dest = home.map(|h| {
        h.join(".gemini")
            .join("antigravity-cli")
            .join("antigravity-oauth-token")
    });

    if let Ok(raw) = std::env::var("WATCHMAN_ACCOUNT_TOKENS") {
        let sep = if cfg!(windows) { ';' } else { ':' };
        for part in raw.split(sep).map(str::trim).filter(|s| !s.is_empty()) {
            let p = PathBuf::from(part);
            if p.is_file() && !tokens.contains(&p) {
                tokens.push(p);
            }
        }
    }

    if tokens.is_empty() {
        if let Some(h) = home {
            // 1. Container / headless staged pool: ~/.watchman-accounts/<ordered-name>/antigravity-oauth-token
            let staged_root = h.join(".watchman-accounts");
            if let Ok(entries) = fs::read_dir(&staged_root) {
                let mut dirs: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| p.is_dir())
                    .collect();
                dirs.sort();
                for dir in dirs {
                    let cand = dir.join("antigravity-oauth-token");
                    if cand.is_file() {
                        tokens.push(cand);
                    }
                }
            }
        }
    }

    if tokens.is_empty() {
        // 2. Desktop Watchman provider-accounts pool (Linux/macOS/Windows)
        let mut roots: Vec<PathBuf> = Vec::new();
        if let Ok(dir) = std::env::var("WATCHMAN_ACCOUNTS_DIR") {
            roots.push(PathBuf::from(dir));
        }
        if let Some(h) = home {
            roots.push(
                h.join("Library")
                    .join("Application Support")
                    .join("ai.incord.watchman")
                    .join("provider-accounts")
                    .join("antigravity"),
            );
            roots.push(
                h.join(".local")
                    .join("share")
                    .join("ai.incord.watchman")
                    .join("provider-accounts")
                    .join("antigravity"),
            );
            roots.push(
                h.join("AppData")
                    .join("Roaming")
                    .join("ai.incord.watchman")
                    .join("provider-accounts")
                    .join("antigravity"),
            );
        }
        for root in roots {
            if let Ok(entries) = fs::read_dir(&root) {
                let mut dirs: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| p.is_dir())
                    .collect();
                dirs.sort();
                for dir in dirs {
                    let cand = dir
                        .join(".gemini")
                        .join("antigravity-cli")
                        .join("antigravity-oauth-token");
                    if cand.is_file() {
                        tokens.push(cand);
                    }
                }
                if !tokens.is_empty() {
                    break;
                }
            }
        }
    }

    (tokens, active_dest)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FailureClass {
    QuotaOrAuth,
    ModelOrEffort,
    ContentFilter,
    Timeout,
    Transient,
    Other,
}

fn read_tail_lower(path: &Path, max_bytes: usize) -> String {
    let Ok(bytes) = fs::read(path) else {
        return String::new();
    };
    let start = bytes.len().saturating_sub(max_bytes);
    String::from_utf8_lossy(&bytes[start..]).to_ascii_lowercase()
}

fn classify_failure(attempt_stderr: &[u8], stream_path: &Path) -> FailureClass {
    let err_start = attempt_stderr.len().saturating_sub(8192);
    let stderr_lower = String::from_utf8_lossy(&attempt_stderr[err_start..]).to_ascii_lowercase();
    // Only inspect a compact tail of stream_path for explicit error payloads — never match generic
    // words like "internal" or bare status codes inside normal agent tool output/code.
    let stream_tail = read_tail_lower(stream_path, 2048);
    let stream_has_error = stream_tail.contains("\"error\"")
        || stream_tail.contains("\"type\":\"error\"")
        || stream_tail.contains("\"status\":\"error\"")
        || stream_tail.contains("error:");
    let combined = if stream_has_error {
        format!("{stderr_lower}\n{stream_tail}")
    } else {
        stderr_lower.clone()
    };

    if combined.contains("content safety filter")
        || combined.contains("safety filters")
        || combined.contains("content_filter")
        || combined.contains("blocked by safety")
        || combined.contains("content moderation")
        || combined.contains("output retries exhausted")
    {
        return FailureClass::ContentFilter;
    }
    if combined.contains("print timeout")
        || combined.contains("deadline_exceeded")
        || combined.contains("deadline exceeded")
        || stderr_lower.contains("timed out")
    {
        return FailureClass::Timeout;
    }
    if combined.contains("resource_exhausted")
        || combined.contains("unauthenticated")
        || combined.contains("usage limit")
        || combined.contains("quota exceeded")
        || combined.contains("quota exhausted")
        || combined.contains("insufficient_quota")
        || combined.contains("credits exhausted")
        || combined.contains("too many requests")
        || combined.contains("rate limit")
        || combined.contains("rate_limit")
        || combined.contains("invalid_grant")
        || combined.contains("token expired")
        || combined.contains("authentication failed")
        || combined.contains("http 429")
        || combined.contains("status 429")
        || combined.contains("http 401")
        || combined.contains("status 401")
        || stderr_lower.contains("quota")
        || stderr_lower.contains("429")
    {
        return FailureClass::QuotaOrAuth;
    }
    if combined.contains("invalid model selection")
        || combined.contains("--effort is not supported")
        || combined.contains("model not found")
        || combined.contains("unsupported model")
        || combined.contains("model is not available")
        || stderr_lower.contains("not available")
        || stderr_lower.contains("not_found")
    {
        return FailureClass::ModelOrEffort;
    }
    if combined.contains("service unavailable")
        || combined.contains("overloaded")
        || combined.contains("internal_error")
        || combined.contains("internal error")
        || combined.contains("bad gateway")
        || combined.contains("http 503")
        || combined.contains("http 502")
        || stderr_lower.contains("unavailable")
        || stderr_lower.contains("503")
        || stderr_lower.contains("502")
    {
        return FailureClass::Transient;
    }
    FailureClass::Other
}

fn account_label_from_token(tok: &Path) -> String {
    tok.parent()
        .and_then(|p| p.file_name())
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| tok.display().to_string())
}

fn activate_token(src: &Path, dest: &Path) -> bool {
    if let Some(parent) = dest.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let copied = fs::copy(src, dest).is_ok();
    #[cfg(unix)]
    if copied {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dest, fs::Permissions::from_mode(0o600));
    }
    copied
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

/// Execute a command built by `build_args(model_slug)` with native activity-aware stall recovery,
/// automatic multi-account rotation on quota/model errors, and fallback-model escalation.
pub fn run_with_heartbeat<F>(spec: &HeartbeatSpec, build_args: F) -> Result<HeartbeatReport, String>
where
    F: Fn(&str) -> Vec<String>,
{
    run_with_heartbeat_harness(spec, "", |_harness, model| build_args(model))
}

/// Execute a command built by `build_args(harness_name, model_slug)` with native activity-aware
/// stall recovery, multi-account rotation, fallback-model escalation, and optional cross-harness
/// failover (e.g. `agy` exhausted -> `codex`).
pub fn run_with_heartbeat_harness<F>(
    spec: &HeartbeatSpec,
    primary_harness: &str,
    build_args: F,
) -> Result<HeartbeatReport, String>
where
    F: Fn(&str, &str) -> Vec<String>,
{
    let started = Instant::now();
    let idle_ms = spec.idle_timeout_secs.max(1) * 1000;
    let phase_timeout_ms = spec.phase_timeout_secs.map(|s| s.max(1) * 1000);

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
    let mut account_idx: usize = 0;
    let mut account_switches: u32 = 0;
    let mut attempt: u32 = 0;
    let mut active_program = spec.program.clone();
    let mut active_harness = primary_harness.to_string();
    let mut model_used = spec.primary_model.clone();
    let mut fallback_triggered = false;
    let mut switched_to_fallback_harness = false;

    let has_fallback_harness = spec.fallback_program.is_some()
        && spec
            .fallback_harness
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());

    // Strictly cap primary-harness attempts to `1 + max_retries` across ALL failure modes
    // (stalls, quota/auth, model errors, timeouts, transient errors).
    // When a cross-harness fallback binary (e.g. `codex`) is configured, reserve +1 dedicated
    // rescue attempt if the primary harness exhausts quota/accounts, hits content filters, or stalls.
    let primary_max_attempts: u32 = spec.max_retries.saturating_add(1);
    let hard_max_attempts: u32 = if has_fallback_harness {
        primary_max_attempts.saturating_add(1)
    } else {
        primary_max_attempts
    };

    // Ensure primary account (index 0, e.g. Shinee) is active before attempt 1.
    if let (Some(first_tok), Some(dest)) = (
        spec.account_tokens.first(),
        spec.active_token_dest.as_deref(),
    ) {
        let _ = activate_token(first_tok, dest);
    }

    let harness_label = |h: &str| -> Option<String> {
        let trimmed = h.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    };

    let mut last_report = HeartbeatReport {
        exit_code: -1,
        attempts: 0,
        stalls: 0,
        model_used: model_used.clone(),
        harness_used: harness_label(&active_harness),
        fallback_triggered: false,
        account_switches: 0,
        account_used: spec
            .account_tokens
            .get(account_idx)
            .map(|p| account_label_from_token(p)),
        elapsed_ms: 0,
        bytes_stdout: 0,
        bytes_stderr: 0,
        timed_out: false,
    };

    while attempt < hard_max_attempts {
        if let Some(limit_ms) = phase_timeout_ms {
            if started.elapsed().as_millis() as u64 >= limit_ms {
                last_report.timed_out = true;
                last_report.elapsed_ms = started.elapsed().as_millis() as u64;
                if let Ok(json) = serde_json::to_string_pretty(&last_report) {
                    let _ = fs::write(&spec.heartbeat_log, json);
                }
                return Ok(last_report);
            }
        }

        attempt += 1;
        let attempt_started = Instant::now();
        let args = build_args(&active_harness, &model_used);
        let mut cmd = Command::new(&active_program);
        cmd.args(&args)
            .current_dir(&spec.workdir)
            .envs(&spec.env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "failed to spawn {} (attempt {attempt}): {e}",
                active_program.display()
            )
        })?;

        let last_activity = Arc::new(AtomicU64::new(now_millis()));
        let bytes_out = Arc::new(AtomicU64::new(0));
        let bytes_err = Arc::new(AtomicU64::new(0));
        let attempt_stderr_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
        let stop_flag = Arc::new(AtomicBool::new(false));

        let mut out_file = File::create(&spec.stream_log)
            .map_err(|e| format!("create stream log {}: {e}", spec.stream_log.display()))?;
        let mut err_file = if attempt == 1 {
            File::create(&spec.stderr_log)
                .map_err(|e| format!("create stderr log {}: {e}", spec.stderr_log.display()))?
        } else {
            let mut f = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&spec.stderr_log)
                .map_err(|e| format!("open stderr log {}: {e}", spec.stderr_log.display()))?;
            let acct = if switched_to_fallback_harness {
                active_harness.clone()
            } else {
                spec.account_tokens
                    .get(account_idx)
                    .map(|p| account_label_from_token(p))
                    .unwrap_or_else(|| "default".to_string())
            };
            let display_max = if switched_to_fallback_harness {
                hard_max_attempts
            } else {
                primary_max_attempts
            };
            let _ = writeln!(
                f,
                "\n--- [watchman attempt {attempt}/{display_max} harness={active_harness} model={model_used} account={acct}] ---"
            );
            f
        };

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
        let buf_err = Arc::clone(&attempt_stderr_buf);
        let t_err = thread::spawn(move || {
            if let Some(mut pipe) = stderr_pipe {
                let mut buf = [0u8; 8192];
                while let Ok(n) = pipe.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let _ = err_file.write_all(&buf[..n]);
                    let _ = err_file.flush();
                    if let Ok(mut guard) = buf_err.lock() {
                        const MAX_CAPTURE: usize = 32768;
                        if guard.len() < MAX_CAPTURE {
                            let take = (MAX_CAPTURE - guard.len()).min(n);
                            guard.extend_from_slice(&buf[..take]);
                        }
                    }
                    cnt_err.fetch_add(n as u64, Ordering::Relaxed);
                    act_err.store(now_millis(), Ordering::Relaxed);
                }
            }
        });

        let child_pid = child.id();
        let mut prev_fp = workdir_activity_fingerprint(&spec.workdir);
        let mut prev_cpu_ticks = process_tree_cpu_ticks(child_pid).unwrap_or(0);
        let probe_interval =
            Duration::from_secs(5).min(Duration::from_millis((idle_ms / 3).max(200)));
        let min_cpu_ticks = ((probe_interval.as_millis() as u64).saturating_mul(5) / 1000).max(2);
        let mut last_fp_check = Instant::now();
        let mut stalled_this_attempt = false;
        let mut phase_timed_out = false;

        let exit_code = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.code().unwrap_or(-1),
                Ok(None) => {
                    if let Some(limit_ms) = phase_timeout_ms {
                        if started.elapsed().as_millis() as u64 >= limit_ms {
                            phase_timed_out = true;
                            kill_descendant_tree(child_pid);
                            let _ = child.kill();
                            let _ = child.wait();
                            break 124;
                        }
                    }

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

                    let idle_for =
                        now_millis().saturating_sub(last_activity.load(Ordering::Relaxed));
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

        let attempt_elapsed_secs = attempt_started.elapsed().as_secs();
        let total_stdout = bytes_out.load(Ordering::Relaxed);
        let total_stderr = bytes_err.load(Ordering::Relaxed);
        let account_used = if switched_to_fallback_harness {
            Some(format!("harness:{active_harness}"))
        } else {
            spec.account_tokens
                .get(account_idx)
                .map(|p| account_label_from_token(p))
        };

        let report = HeartbeatReport {
            exit_code,
            attempts: attempt,
            stalls,
            model_used: model_used.clone(),
            harness_used: harness_label(&active_harness),
            fallback_triggered,
            account_switches,
            account_used,
            elapsed_ms: started.elapsed().as_millis() as u64,
            bytes_stdout: total_stdout,
            bytes_stderr: total_stderr,
            timed_out: stalled_this_attempt || phase_timed_out,
        };
        if let Ok(json) = serde_json::to_string_pretty(&report) {
            let _ = fs::write(&spec.heartbeat_log, json);
        }
        last_report = report.clone();

        if exit_code == 0 || phase_timed_out || attempt >= hard_max_attempts {
            return Ok(report);
        }

        let switch_to_fallback_harness =
            |reason: &str,
             active_program: &mut PathBuf,
             active_harness: &mut String,
             model_used: &mut String,
             fallback_triggered: &mut bool,
             switched: &mut bool|
             -> bool {
                if *switched {
                    return false;
                }
                let (Some(prog), Some(fb_h)) = (
                    spec.fallback_program.as_ref(),
                    spec.fallback_harness
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty()),
                ) else {
                    return false;
                };
                *active_program = prog.clone();
                *active_harness = fb_h.to_string();
                *model_used = spec
                    .fallback_harness_model
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("")
                    .to_string();
                *fallback_triggered = true;
                *switched = true;
                eprintln!(
                    "[watchman] cross-harness failover ({reason}): switching to harness='{active_harness}' model='{model_used}'"
                );
                true
            };

        // Case 1: Genuine stall timeout (124) -> retry & escalate to fallback_model, or cross-harness rescue.
        if stalled_this_attempt {
            if !switched_to_fallback_harness && attempt < primary_max_attempts {
                if let Some(fb) = spec
                    .fallback_model
                    .as_deref()
                    .filter(|s| !s.is_empty() && *s != model_used)
                {
                    model_used = fb.to_string();
                    fallback_triggered = true;
                }
                continue;
            }
            if switch_to_fallback_harness(
                "stall_timeout",
                &mut active_program,
                &mut active_harness,
                &mut model_used,
                &mut fallback_triggered,
                &mut switched_to_fallback_harness,
            ) {
                continue;
            }
            return Ok(report);
        }

        // Case 2: Non-zero failure -> classify error from THIS attempt's stderr / stream error tail.
        let captured_stderr = attempt_stderr_buf
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let class = classify_failure(&captured_stderr, &spec.stream_log);

        // If we already ran the fallback harness, or reached primary_max_attempts, only cross-harness
        // rescue on retryable provider errors is permitted (never on FailureClass::Other).
        if attempt >= primary_max_attempts {
            if matches!(
                class,
                FailureClass::QuotaOrAuth
                    | FailureClass::ModelOrEffort
                    | FailureClass::ContentFilter
                    | FailureClass::Timeout
                    | FailureClass::Transient
            ) && switch_to_fallback_harness(
                &format!("{class:?}"),
                &mut active_program,
                &mut active_harness,
                &mut model_used,
                &mut fallback_triggered,
                &mut switched_to_fallback_harness,
            ) {
                continue;
            }
            return Ok(report);
        }

        let escalate_fallback = |model_used: &mut String,
                                 fallback_triggered: &mut bool,
                                 account_idx: &mut usize|
         -> bool {
            if switched_to_fallback_harness {
                return false;
            }
            if let Some(fb) = spec
                .fallback_model
                .as_deref()
                .filter(|s| !s.is_empty() && *s != *model_used)
            {
                if let (Some(first_tok), Some(dest)) = (
                    spec.account_tokens.first(),
                    spec.active_token_dest.as_deref(),
                ) {
                    if *account_idx != 0 && activate_token(first_tok, dest) {
                        *account_idx = 0;
                    }
                }
                *model_used = fb.to_string();
                *fallback_triggered = true;
                eprintln!(
                    "[watchman] failover ({class:?}): escalating to fallback model '{model_used}'"
                );
                return true;
            }
            false
        };
        let rotate_account = |account_idx: &mut usize, account_switches: &mut u32| -> bool {
            if switched_to_fallback_harness {
                return false;
            }
            if let Some(dest) = spec.active_token_dest.as_deref() {
                if *account_idx + 1 < spec.account_tokens.len() {
                    *account_idx += 1;
                    if activate_token(&spec.account_tokens[*account_idx], dest) {
                        *account_switches += 1;
                        eprintln!(
                            "[watchman] failover ({class:?}): switched to Watchman account '{}'",
                            account_label_from_token(&spec.account_tokens[*account_idx])
                        );
                        return true;
                    }
                }
            }
            false
        };

        match class {
            // Never rotate OAuth accounts on print-timeout / deadline_exceeded or provider
            // content-safety-filter refusals — escalate directly to fallback_model (cross-vendor
            // when configured), or cross-harness fallback (`codex`), or stop cleanly.
            FailureClass::Timeout | FailureClass::ContentFilter => {
                if escalate_fallback(&mut model_used, &mut fallback_triggered, &mut account_idx) {
                    continue;
                }
                if switch_to_fallback_harness(
                    &format!("{class:?}"),
                    &mut active_program,
                    &mut active_harness,
                    &mut model_used,
                    &mut fallback_triggered,
                    &mut switched_to_fallback_harness,
                ) {
                    continue;
                }
                return Ok(report);
            }
            // Slow transient failures (>=30s) escalate to fallback_model first instead of burning
            // another long attempt on the same model; fast transient errors may rotate account or fallback.
            FailureClass::Transient => {
                if escalate_fallback(&mut model_used, &mut fallback_triggered, &mut account_idx) {
                    continue;
                }
                if attempt_elapsed_secs < 30
                    && rotate_account(&mut account_idx, &mut account_switches)
                {
                    continue;
                }
                if switch_to_fallback_harness(
                    "Transient",
                    &mut active_program,
                    &mut active_harness,
                    &mut model_used,
                    &mut fallback_triggered,
                    &mut switched_to_fallback_harness,
                ) {
                    continue;
                }
                return Ok(report);
            }
            // Hard account quota/auth exhaustion: ALWAYS rotate to the next account first
            // (regardless of how long the CLI retried internally before returning 429),
            // then escalate to `fallback_model` or `fallback_harness` only once accounts are exhausted.
            FailureClass::QuotaOrAuth => {
                if rotate_account(&mut account_idx, &mut account_switches) {
                    continue;
                }
                if escalate_fallback(&mut model_used, &mut fallback_triggered, &mut account_idx) {
                    continue;
                }
                if switch_to_fallback_harness(
                    &format!("{class:?}"),
                    &mut active_program,
                    &mut active_harness,
                    &mut model_used,
                    &mut fallback_triggered,
                    &mut switched_to_fallback_harness,
                ) {
                    continue;
                }
                return Ok(report);
            }
            // Fast model availability errors: rotate account if fast, else escalate fallback.
            FailureClass::ModelOrEffort => {
                if attempt_elapsed_secs < 30
                    && rotate_account(&mut account_idx, &mut account_switches)
                {
                    continue;
                }
                if escalate_fallback(&mut model_used, &mut fallback_triggered, &mut account_idx) {
                    continue;
                }
                if switch_to_fallback_harness(
                    &format!("{class:?}"),
                    &mut active_program,
                    &mut active_harness,
                    &mut model_used,
                    &mut fallback_triggered,
                    &mut switched_to_fallback_harness,
                ) {
                    continue;
                }
                return Ok(report);
            }
            FailureClass::Other => return Ok(report),
        }
    }

    Ok(last_report)
}
