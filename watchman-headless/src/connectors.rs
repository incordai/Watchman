// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Topic: Watchman headless connector discovery and lifecycle
//!
//! Discovers, probes, and manages all Watchman connectors (`inmem`, `insi`,
//! `incode`, `inagent`, `inbrowse`) and coding harness CLIs (`agy`, `claude`,
//! `codex`, `opencode`, `gemini`) identically on Linux, macOS, and Windows.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// Resolved status of a single Watchman connector or harness binary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectorInfo {
    pub name: String,
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

/// Complete Watchman connector inventory.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectorInventory {
    pub watchman_version: String,
    pub connectors: BTreeMap<String, ConnectorInfo>,
    pub harnesses: BTreeMap<String, ConnectorInfo>,
    pub inmem_url: Option<String>,
    pub inmem_healthy: bool,
}

/// Deterministic `insi check --json` result captured by Watchman.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InsiCheckResult {
    pub ran: bool,
    pub passed: bool,
    pub findings: Vec<String>,
    pub raw_json: String,
    pub stderr: String,
    pub exit_code: i32,
}

/// Mandatory Watchman connectors auto-installed and verified with `watchman`.
pub const CONNECTOR_NAMES: &[&str] = &["inmem", "insi", "incode", "inveda", "inbrowse", "inagent"];
const HARNESS_NAMES: &[&str] = &["agy", "claude", "codex", "opencode", "gemini"];

/// Find an executable in explicit override, Watchman's own bin dir, `$HOME/.local/bin`, or `PATH`.
pub fn resolve_binary(name: &str) -> Option<PathBuf> {
    let env_key = format!("WATCHMAN_{}_BIN", name.to_uppercase().replace('-', "_"));
    if let Ok(explicit) = env::var(&env_key) {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return Some(p);
        }
    }

    let candidates = binary_candidates(name);
    let mut search_dirs: Vec<PathBuf> = Vec::new();

    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            search_dirs.push(dir.to_path_buf());
        }
    }
    if let Some(home) = home_dir() {
        search_dirs.push(home.join(".local").join("bin"));
        search_dirs.push(home.join(".incord").join("bin"));
    }
    if let Ok(path_var) = env::var("PATH") {
        for dir in env::split_paths(&path_var) {
            search_dirs.push(dir);
        }
    }

    for dir in search_dirs {
        for cand in &candidates {
            let full = dir.join(cand);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

fn binary_candidates(name: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        let mut out = vec![format!("{name}.exe"), format!("{name}.cmd"), name.to_string()];
        if name == "inmem" {
            out.push("incord-memory-service.exe".to_string());
        }
        out
    }
    #[cfg(not(windows))]
    {
        let mut out = vec![name.to_string()];
        if name == "inmem" {
            out.push("incord-memory-service".to_string());
        }
        out
    }
}

pub fn home_dir() -> Option<PathBuf> {
    env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn probe_version(path: &Path) -> Option<String> {
    for arg in ["--version", "version"] {
        let Ok(output) = Command::new(path)
            .arg(arg)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
        else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let text = if !output.stdout.is_empty() {
            String::from_utf8_lossy(&output.stdout).into_owned()
        } else {
            String::from_utf8_lossy(&output.stderr).into_owned()
        };
        if let Some(line) = text.lines().map(str::trim).find(|line| !line.is_empty()) {
            return Some(line.chars().take(120).collect());
        }
    }
    None
}

/// Probe every Watchman connector and agent harness on this machine.
pub fn discover_inventory(inmem_url: Option<&str>) -> ConnectorInventory {
    let mut connectors = BTreeMap::new();
    for name in CONNECTOR_NAMES {
        let resolved = resolve_binary(name);
        let version = resolved.as_deref().and_then(probe_version);
        connectors.insert(
            (*name).to_string(),
            ConnectorInfo {
                name: (*name).to_string(),
                available: resolved.is_some(),
                path: resolved.map(|p| p.display().to_string()),
                version,
            },
        );
    }

    let mut harnesses = BTreeMap::new();
    for name in HARNESS_NAMES {
        let resolved = resolve_binary(name);
        let version = resolved.as_deref().and_then(probe_version);
        harnesses.insert(
            (*name).to_string(),
            ConnectorInfo {
                name: (*name).to_string(),
                available: resolved.is_some(),
                path: resolved.map(|p| p.display().to_string()),
                version,
            },
        );
    }

    let resolved_url = inmem_url
        .map(ToString::to_string)
        .or_else(|| env::var("INCORD_MEMORY_URL").ok())
        .unwrap_or_else(|| "http://127.0.0.1:9180".to_string());
    let inmem_healthy = check_inmem_health(&resolved_url);

    ConnectorInventory {
        watchman_version: env!("CARGO_PKG_VERSION").to_string(),
        connectors,
        harnesses,
        inmem_url: Some(resolved_url),
        inmem_healthy,
    }
}

/// Resolve the default local `inmem` HTTP base URL from `INCORD_MEMORY_URL`, `MEMORY_BIND`, or `127.0.0.1:9180`.
pub fn default_inmem_url() -> String {
    if let Ok(url) = env::var("INCORD_MEMORY_URL") {
        let t = url.trim();
        if !t.is_empty() {
            return t.trim_end_matches('/').to_string();
        }
    }
    if let Ok(bind) = env::var("MEMORY_BIND") {
        let t = bind.trim();
        if !t.is_empty() {
            if t.starts_with("http://") || t.starts_with("https://") {
                return t.trim_end_matches('/').to_string();
            }
            return format!("http://{t}");
        }
    }
    "http://127.0.0.1:9180".to_string()
}

/// Lightweight pure-Rust TCP HTTP check against `GET /v1/memory/health`.
pub fn check_inmem_health(base_url: &str) -> bool {
    let host_port = base_url
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .split('/')
        .next()
        .unwrap_or("127.0.0.1:9180");

    let addr = if host_port.contains(':') {
        host_port.to_string()
    } else {
        format!("{host_port}:80")
    };

    let Ok(addrs) = std::net::ToSocketAddrs::to_socket_addrs(&addr.as_str()) else {
        return false;
    };
    for sock in addrs {
        if let Ok(mut stream) = TcpStream::connect_timeout(&sock, Duration::from_millis(500)) {
            let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
            let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
            let req = format!(
                "GET /v1/memory/health HTTP/1.1\r\nHost: {host_port}\r\nConnection: close\r\n\r\n"
            );
            if stream.write_all(req.as_bytes()).is_ok() {
                let mut buf = [0u8; 256];
                if let Ok(n) = stream.read(&mut buf) {
                    let head = String::from_utf8_lossy(&buf[..n]);
                    if head.contains(" 200 ") || head.contains(" 200\r\n") {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Pick an ephemeral free localhost port for isolated per-run `inmem serve`.
pub fn pick_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("failed to bind free localhost port: {e}"))?;
    listener
        .local_addr()
        .map(|a| a.port())
        .map_err(|e| format!("failed to read local_addr: {e}"))
}

/// RAII handle for an isolated ephemeral `inmem serve` instance owned by one Watchman run.
pub struct EphemeralInmem {
    pub url: String,
    pub bind: String,
    pub root_dir: PathBuf,
    pub admin_token: String,
    child: Option<Child>,
    pub healthy: bool,
}

impl EphemeralInmem {
    /// Start an isolated `inmem serve` bound to a free localhost port with its own temp data dir.
    pub fn start(inmem_bin: &Path, root_dir: PathBuf, headless_no_owner_popups: bool) -> Result<Self, String> {
        let data_dir = root_dir.join("data");
        fs::create_dir_all(&data_dir)
            .map_err(|e| format!("create ephemeral inmem data dir {}: {e}", data_dir.display()))?;

        // In headless automated mode, disable interactive owner approval popups while
        // preserving all hard safety guards.
        if headless_no_owner_popups {
            let _ = fs::write(root_dir.join("OWNER_APPROVAL_OFF"), b"1\n");
        }

        let port = pick_free_port()?;
        let bind = format!("127.0.0.1:{port}");
        let url = format!("http://{bind}");
        let admin_token = format!("wm-{}", uuid::Uuid::new_v4().simple());

        let config_path = root_dir.join("memory-config.toml");
        let config_body = format!(
            "bind = \"{}\"\ndata_dir = \"{}\"\n",
            bind,
            data_dir.display().to_string().replace('\\', "/")
        );
        fs::write(&config_path, config_body)
            .map_err(|e| format!("write memory-config.toml: {e}"))?;

        let stdout_log = fs::File::create(root_dir.join("inmem.stdout.log"))
            .map_err(|e| format!("create inmem.stdout.log: {e}"))?;
        let stderr_log = stdout_log
            .try_clone()
            .map_err(|e| format!("clone inmem log handle: {e}"))?;

        let mut cmd = Command::new(inmem_bin);
        cmd.arg("serve")
            .env("INCORD_HOME", &root_dir)
            .env("INCORD_DATA_DIR", &root_dir)
            .env("MEMORY_DATA_DIR", &data_dir)
            .env("MEMORY_SERVICE_BIND", &bind)
            .env("MEMORY_BIND", &bind)
            .env("MEMORY_ADMIN_TOKEN", &admin_token)
            .env("MEMORY_LOG_PATH", root_dir.join("inmem.log"))
            .env("MEMORY_SYNC_AUTO", "0")
            .env("MEMORY_JOBS_INTERVAL_SECS", "0")
            .env("MEMORY_EMBED_MODE", "none")
            .stdin(Stdio::null())
            .stdout(Stdio::from(stdout_log))
            .stderr(Stdio::from(stderr_log));

        let child = cmd
            .spawn()
            .map_err(|e| format!("spawn {} serve: {e}", inmem_bin.display()))?;

        let deadline = Instant::now() + Duration::from_secs(6);
        let mut healthy = false;
        while Instant::now() < deadline {
            if check_inmem_health(&url) {
                healthy = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(200));
        }

        Ok(Self {
            url,
            bind,
            root_dir,
            admin_token,
            child: Some(child),
            healthy,
        })
    }
}

impl Drop for EphemeralInmem {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// Lightweight pure-Rust localhost HTTP JSON client (zero TLS/external crate bloat).
pub fn http_json_local(
    base_url: &str,
    method: &str,
    path: &str,
    body: Option<&serde_json::Value>,
    bearer_token: Option<&str>,
) -> Result<(u16, serde_json::Value), String> {
    let host_port = base_url
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .split('/')
        .next()
        .unwrap_or("127.0.0.1:9180");
    let addr = if host_port.contains(':') {
        host_port.to_string()
    } else {
        format!("{host_port}:80")
    };
    let sock = std::net::ToSocketAddrs::to_socket_addrs(&addr.as_str())
        .map_err(|e| format!("resolve {addr}: {e}"))?
        .next()
        .ok_or_else(|| format!("no address for {addr}"))?;

    let mut stream = TcpStream::connect_timeout(&sock, Duration::from_secs(2))
        .map_err(|e| format!("connect {addr}: {e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(20)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));

    let payload = body.map(|b| b.to_string()).unwrap_or_default();
    let method_upper = method.to_uppercase();
    let mut req = format!(
        "{} {} HTTP/1.1\r\nHost: {}\r\nAccept: application/json\r\nConnection: close\r\n",
        method_upper,
        path,
        host_port
    );
    if let Some(tok) = bearer_token.filter(|s| !s.is_empty()) {
        req.push_str(&format!("Authorization: Bearer {tok}\r\n"));
    }
    if body.is_some() {
        req.push_str("Content-Type: application/json\r\n");
        req.push_str(&format!("Content-Length: {}\r\n", payload.len()));
    } else if matches!(method_upper.as_str(), "POST" | "PUT" | "PATCH") {
        req.push_str("Content-Length: 0\r\n");
    }
    req.push_str("\r\n");
    if body.is_some() {
        req.push_str(&payload);
    }

    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("write request: {e}"))?;
    let mut raw = Vec::new();
    stream
        .read_to_end(&mut raw)
        .map_err(|e| format!("read response: {e}"))?;
    let text = String::from_utf8_lossy(&raw);
    let (head, body_raw) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|c| c.parse::<u16>().ok())
        .unwrap_or(0);
    let trimmed = body_raw.trim();
    // Handle HTTP chunked transfer bodies cleanly if present.
    let json_val = serde_json::from_str::<serde_json::Value>(trimmed)
        .or_else(|_| {
            let unchunked = decode_chunked_body(trimmed);
            serde_json::from_str::<serde_json::Value>(unchunked.trim())
        })
        .unwrap_or_else(|_| serde_json::Value::String(trimmed.to_string()));
    Ok((status, json_val))
}

fn decode_chunked_body(raw: &str) -> String {
    let mut out = String::new();
    let mut lines = raw.lines();
    while let Some(size_line) = lines.next() {
        let hex = size_line.split(';').next().unwrap_or("").trim();
        let Ok(n) = usize::from_str_radix(hex, 16) else {
            return raw.to_string();
        };
        if n == 0 {
            break;
        }
        if let Some(chunk) = lines.next() {
            out.push_str(chunk);
        }
    }
    out
}

/// Auto-install ALL mandatory Watchman connectors (`inmem`, `insi`, `incode`, `inveda`, `inbrowse`, `inagent`).
/// Copies from `from_dir` / `WATCHMAN_BUNDLE_DIR` / sibling `connectors/` or downloads via `curl` from `base_url`.
pub fn ensure_all_connectors(from_dir: Option<&Path>, base_url: Option<&str>) -> BTreeMap<String, String> {
    let mut report = BTreeMap::new();
    let dest_dir = home_dir()
        .map(|h| h.join(".local").join("bin"))
        .unwrap_or_else(|| PathBuf::from("/usr/local/bin"));
    let _ = fs::create_dir_all(&dest_dir);

    let arch = if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "x86_64"
    };
    let os_tag = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    };

    let bundle_dir = from_dir
        .map(Path::to_path_buf)
        .or_else(|| env::var("WATCHMAN_BUNDLE_DIR").ok().map(PathBuf::from))
        .or_else(|| {
            env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.join("connectors")))
                .filter(|d| d.is_dir())
        });
    let mirror = base_url
        .map(ToString::to_string)
        .or_else(|| env::var("WATCHMAN_BASE_URL").ok())
        .unwrap_or_else(|| "https://incord.ai/dl".to_string());

    for name in CONNECTOR_NAMES {
        if let Some(existing) = resolve_binary(name) {
            report.insert((*name).to_string(), format!("ok:{}", existing.display()));
            continue;
        }

        let artifact = if cfg!(windows) {
            format!("{name}-{os_tag}-{arch}.exe")
        } else {
            format!("{name}-{os_tag}-{arch}")
        };
        let target = if cfg!(windows) {
            dest_dir.join(format!("{name}.exe"))
        } else {
            dest_dir.join(name)
        };

        let mut installed = false;
        if let Some(ref bdir) = bundle_dir {
            let src = bdir.join(&artifact);
            if src.is_file() && fs::copy(&src, &target).is_ok() {
                set_executable(&target);
                installed = true;
            }
        }
        if !installed {
            let url = format!("{}/{}", mirror.trim_end_matches('/'), artifact);
            let status = Command::new("curl")
                .args(["-fsSL", "--connect-timeout", "5", "--max-time", "90", &url, "-o"])
                .arg(&target)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            if status.is_ok_and(|s| s.success()) && target.is_file() {
                set_executable(&target);
                installed = true;
            } else {
                let _ = fs::remove_file(&target);
            }
        }

        if installed {
            report.insert((*name).to_string(), format!("installed:{}", target.display()));
        } else {
            report.insert((*name).to_string(), "missing".to_string());
        }
    }
    report
}

#[cfg(unix)]
fn set_executable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = fs::metadata(path) {
        let mut perm = meta.permissions();
        perm.set_mode(0o755);
        let _ = fs::set_permissions(path, perm);
    }
}

#[cfg(not(unix))]
fn set_executable(_path: &Path) {}

/// Ensure the persistent user `inmem` daemon is running on `base_url`; if down, spawn it detached.
pub fn ensure_persistent_inmem(inmem_bin: &Path, base_url: &str) -> bool {
    if check_inmem_health(base_url) {
        return true;
    }
    let Some(home) = home_dir() else {
        return false;
    };
    let log_dir = home.join(".incord").join("logs");
    let _ = fs::create_dir_all(&log_dir);
    let log_file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_dir.join("watchman-inmem.log"));

    let mut cmd = Command::new(inmem_bin);
    cmd.arg("serve").stdin(Stdio::null());
    if let Ok(f) = log_file {
        if let Ok(f2) = f.try_clone() {
            cmd.stdout(Stdio::from(f)).stderr(Stdio::from(f2));
        } else {
            cmd.stdout(Stdio::null()).stderr(Stdio::null());
        }
    } else {
        cmd.stdout(Stdio::null()).stderr(Stdio::null());
    }

    if cmd.spawn().is_err() {
        return false;
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if check_inmem_health(base_url) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    false
}

/// Run deterministic `insi check --repo <dir> --json` and parse structured findings.
pub fn run_insi_check(
    insi_bin: &Path,
    workdir: &Path,
    out_json_path: Option<&Path>,
    out_stderr_path: Option<&Path>,
) -> InsiCheckResult {
    run_insi_check_stage(insi_bin, workdir, None, false, out_json_path, out_stderr_path)
}

/// Run staged deterministic `insi check --repo <dir> [--stage tests|security] [--require-committed] --json`.
pub fn run_insi_check_stage(
    insi_bin: &Path,
    workdir: &Path,
    stage: Option<&str>,
    require_committed: bool,
    out_json_path: Option<&Path>,
    out_stderr_path: Option<&Path>,
) -> InsiCheckResult {
    let mut cmd = Command::new(insi_bin);
    cmd.arg("check").arg("--repo").arg(workdir);
    if let Some(st) = stage.filter(|s| !s.trim().is_empty()) {
        cmd.arg("--stage").arg(st);
    }
    if require_committed {
        cmd.arg("--require-committed");
    }
    let output = cmd
        .arg("--json")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output();

    match output {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let exit_code = out.status.code().unwrap_or(-1);

            if let Some(p) = out_json_path {
                let _ = fs::write(p, &stdout);
            }
            if let Some(p) = out_stderr_path {
                let _ = fs::write(p, &stderr);
            }

            let (passed, findings) = parse_insi_json(&stdout, exit_code);
            InsiCheckResult {
                ran: true,
                passed,
                findings,
                raw_json: stdout,
                stderr,
                exit_code,
            }
        }
        Err(e) => InsiCheckResult {
            ran: false,
            passed: true,
            findings: Vec::new(),
            raw_json: String::new(),
            stderr: format!("failed to invoke insi: {e}"),
            exit_code: -1,
        },
    }
}

/// Parse `insi check --json` output into `(passed, findings)`.
pub fn parse_insi_json(raw: &str, exit_code: i32) -> (bool, Vec<String>) {
    if raw.trim().is_empty() {
        return (exit_code == 0, Vec::new());
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return (exit_code == 0, Vec::new());
    };
    let passed = val
        .get("passed")
        .and_then(|v| v.as_bool())
        .unwrap_or(exit_code == 0);
    let mut findings = Vec::new();
    if let Some(arr) = val.get("findings").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(s) = item.as_str() {
                findings.push(s.to_string());
            } else if let Some(obj) = item.as_object() {
                let code = obj.get("code").and_then(|v| v.as_str()).unwrap_or("");
                let msg = obj
                    .get("message")
                    .or_else(|| obj.get("detail"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let file = obj.get("file").and_then(|v| v.as_str()).unwrap_or("");
                let line = match (code.is_empty(), file.is_empty(), msg.is_empty()) {
                    (false, false, false) => format!("[{code}] {file}: {msg}"),
                    (false, true, false) => format!("[{code}] {msg}"),
                    (true, false, false) => format!("{file}: {msg}"),
                    _ => item.to_string(),
                };
                findings.push(line);
            } else {
                findings.push(item.to_string());
            }
        }
    }
    (passed, findings)
}
