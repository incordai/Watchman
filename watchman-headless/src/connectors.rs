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

/// All 8 mandatory Watchman connectors auto-installed and updated with `watchman`.
pub const CONNECTOR_NAMES: &[&str] = &[
    "inmem", "insi", "insbx", "incode", "incu", "inveda", "inbrowse", "inagent",
];
/// Additional sandboxed security & mail sidecars parity-bundled/fetched for headless environments.
pub const SIDECAR_TOOL_NAMES: &[&str] = &["gitleaks", "trivy", "mailpit"];
/// Essential host CLI tools auto-installed when missing on the machine.
#[cfg(not(windows))]
pub const HOST_TOOL_NAMES: &[&str] = &["gh", "docker", "colima"];
#[cfg(windows)]
pub const HOST_TOOL_NAMES: &[&str] = &["gh", "docker"];
const HARNESS_NAMES: &[&str] = &["agy", "claude", "codex", "opencode", "gemini"];

/// Complete Watchman connector inventory.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectorInventory {
    pub watchman_version: String,
    pub connectors: BTreeMap<String, ConnectorInfo>,
    #[serde(default)]
    pub tools: BTreeMap<String, ConnectorInfo>,
    #[serde(default)]
    pub host_tools: BTreeMap<String, ConnectorInfo>,
    pub harnesses: BTreeMap<String, ConnectorInfo>,
    pub inmem_url: Option<String>,
    pub inmem_healthy: bool,
    #[serde(default)]
    pub models_settled: bool,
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

/// Find an executable in explicit override, Watchman's own bin dir, `$HOME/.local/bin`, `~/.incord/bin`, or well-known host dirs / `PATH`.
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
    #[cfg(not(windows))]
    {
        search_dirs.push(PathBuf::from("/opt/homebrew/bin"));
        search_dirs.push(PathBuf::from("/usr/local/bin"));
        search_dirs.push(PathBuf::from(
            "/Applications/Docker.app/Contents/Resources/bin",
        ));
    }
    #[cfg(windows)]
    {
        search_dirs.push(PathBuf::from(r"C:\Program Files\GitHub CLI"));
        search_dirs.push(PathBuf::from(
            r"C:\Program Files\Docker\Docker\resources\bin",
        ));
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
        let mut out = vec![
            format!("{name}.exe"),
            format!("{name}.cmd"),
            name.to_string(),
        ];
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

    let mut tools = BTreeMap::new();
    for name in SIDECAR_TOOL_NAMES {
        let resolved = resolve_binary(name);
        let version = resolved.as_deref().and_then(probe_version);
        tools.insert(
            (*name).to_string(),
            ConnectorInfo {
                name: (*name).to_string(),
                available: resolved.is_some(),
                path: resolved.map(|p| p.display().to_string()),
                version,
            },
        );
    }

    let mut host_tools = BTreeMap::new();
    for name in HOST_TOOL_NAMES {
        let resolved = resolve_binary(name);
        let version = resolved.as_deref().and_then(probe_version);
        host_tools.insert(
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
    let bearer = env::var("MEMORY_ADMIN_TOKEN").ok();
    let models_settled = if inmem_healthy {
        are_models_settled(&resolved_url, bearer.as_deref())
    } else {
        false
    };

    ConnectorInventory {
        watchman_version: env!("CARGO_PKG_VERSION").to_string(),
        connectors,
        tools,
        host_tools,
        harnesses,
        inmem_url: Some(resolved_url),
        inmem_healthy,
        models_settled,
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
    pub fn start(
        inmem_bin: &Path,
        root_dir: PathBuf,
        headless_no_owner_popups: bool,
    ) -> Result<Self, String> {
        let data_dir = root_dir.join("data");
        fs::create_dir_all(&data_dir).map_err(|e| {
            format!(
                "create ephemeral inmem data dir {}: {e}",
                data_dir.display()
            )
        })?;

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
        method_upper, path, host_port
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

/// Auto-install ALL mandatory Watchman connectors (`inmem`, `insi`, `insbx`, `incode`, `inveda`, `inbrowse`, `inagent`),
/// sidecar tools (`gitleaks`, `trivy`, `mailpit`), and missing host CLIs (`gh`, `docker`, `colima`).
/// Copies from `from_dir` / `WATCHMAN_BUNDLE_DIR` / sibling `connectors/`, downloads from `base_url` or official upstream releases.
pub fn ensure_all_connectors(
    from_dir: Option<&Path>,
    base_url: Option<&str>,
) -> BTreeMap<String, String> {
    ensure_or_update_all(from_dir, base_url, false, false)
}

/// Auto-install missing Watchman binaries/tools and upgrade existing packages + engine model packs when `update_mode = true`.
/// When `check_only = true`, checks remote tags/headers/checksums and reports available updates without mutating files.
pub fn ensure_or_update_all(
    from_dir: Option<&Path>,
    base_url: Option<&str>,
    update_mode: bool,
    check_only: bool,
) -> BTreeMap<String, String> {
    let mut report = BTreeMap::new();
    let dest_dir = home_dir()
        .map(|h| h.join(".local").join("bin"))
        .unwrap_or_else(|| PathBuf::from("/usr/local/bin"));
    let host_bin_dir = home_dir()
        .map(|h| h.join(".incord").join("bin"))
        .unwrap_or_else(|| dest_dir.clone());
    if !check_only {
        let _ = fs::create_dir_all(&dest_dir);
        let _ = fs::create_dir_all(&host_bin_dir);
    }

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
    let mut pkg_meta = load_package_meta();
    let sync_ctx = SyncTarget {
        os_tag,
        arch,
        bundle_dir: bundle_dir.as_deref(),
        mirror: &mirror,
        dest_dir: &dest_dir,
        update_mode,
        check_only,
    };

    // 1. In update mode, check for an updated headless `watchman` binary itself.
    if update_mode {
        let status = sync_single_connector(
            "watchman",
            SyncTarget {
                update_mode: true,
                ..sync_ctx
            },
            &mut pkg_meta,
        );
        report.insert("watchman".to_string(), status);
    }

    // 2. Mandatory Watchman connectors (`inmem`, `insi`, `insbx`, `incode`, `inveda`, `inbrowse`, `inagent`).
    for name in CONNECTOR_NAMES {
        let status = sync_single_connector(name, sync_ctx, &mut pkg_meta);
        report.insert((*name).to_string(), status);
    }

    // 3. Bundled upstream security & mail sidecars (`gitleaks`, `trivy`, `mailpit`).
    for name in SIDECAR_TOOL_NAMES {
        let status = sync_upstream_tool(name, sync_ctx, &mut pkg_meta);
        report.insert((*name).to_string(), status);
    }

    // 4. Essential host CLI tools (`gh`, `docker` CLI, and `colima` on macOS/Linux) when missing or updating.
    for name in HOST_TOOL_NAMES {
        let status = sync_host_cli_tool(
            name,
            os_tag,
            arch,
            &host_bin_dir,
            update_mode,
            check_only,
            &mut pkg_meta,
        );
        report.insert((*name).to_string(), status);
    }

    if !check_only {
        save_package_meta(&pkg_meta);
        maybe_start_colima_headless();
    }

    // 5. Model pack & search embedder sync (`inmem install` + `/v1/memory/models/replan` + warm) on update.
    if update_mode {
        let pack_status = sync_model_packs(check_only);
        report.insert("model_packs".to_string(), pack_status);
    }

    report
}

/// Run periodic package/pack update check at most once every 24h in headless persistent mode.
pub fn ensure_updates_if_due() {
    if env::var("WATCHMAN_AUTO_UPDATE").ok().as_deref() == Some("0")
        || env::var("WATCHMAN_SKIP_AUTO_INSTALL").ok().as_deref() == Some("1")
    {
        return;
    }
    let Some(home) = home_dir() else { return };
    let stamp_path = home.join(".incord").join("headless-update-check.json");
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(raw) = fs::read_to_string(&stamp_path) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            if val
                .get("checked_at")
                .and_then(|v| v.as_u64())
                .is_some_and(|ts| now_secs.saturating_sub(ts) < 86_400)
            {
                return;
            }
        }
    }
    if let Some(parent) = stamp_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(
        &stamp_path,
        serde_json::json!({ "checked_at": now_secs }).to_string(),
    );
    let _ = ensure_or_update_all(None, None, true, false);
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct PkgRecord {
    #[serde(default)]
    tag: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    etag: String,
}

fn pkg_meta_path() -> Option<PathBuf> {
    home_dir().map(|h| h.join(".incord").join("headless-packages.json"))
}

fn load_package_meta() -> BTreeMap<String, PkgRecord> {
    let Some(path) = pkg_meta_path() else {
        return BTreeMap::new();
    };
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_package_meta(meta: &BTreeMap<String, PkgRecord>) {
    let Some(path) = pkg_meta_path() else { return };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(meta) {
        let _ = fs::write(path, text);
    }
}

fn exe_file_name(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

fn install_atomic_binary(tmp: &Path, target: &Path) -> bool {
    let staged = target.with_extension(format!("new-{}", std::process::id()));
    if fs::copy(tmp, &staged).is_err() {
        let _ = fs::remove_file(&staged);
        return false;
    }
    set_executable(&staged);
    if target.exists() {
        let old = target.with_extension(format!("old-{}", std::process::id()));
        if fs::rename(target, &old).is_ok() {
            if fs::rename(&staged, target).is_ok() {
                let _ = fs::remove_file(&old);
                return true;
            }
            let _ = fs::rename(&old, target);
            let _ = fs::remove_file(&staged);
            return false;
        }
    }
    if fs::rename(&staged, target).is_ok() {
        true
    } else {
        let _ = fs::remove_file(&staged);
        false
    }
}

fn file_sha256_cli(path: &Path) -> Option<String> {
    if cfg!(target_os = "macos") {
        let out = Command::new("shasum")
            .args(["-a", "256"])
            .arg(path)
            .output()
            .ok()?;
        if out.status.success() {
            return String::from_utf8_lossy(&out.stdout)
                .split_whitespace()
                .next()
                .map(|s| s.to_ascii_lowercase());
        }
    }
    if !cfg!(windows) {
        if let Ok(out) = Command::new("sha256sum").arg(path).output() {
            if out.status.success() {
                return String::from_utf8_lossy(&out.stdout)
                    .split_whitespace()
                    .next()
                    .map(|s| s.to_ascii_lowercase());
            }
        }
    } else if let Ok(out) = Command::new("certutil")
        .args(["-hashfile"])
        .arg(path)
        .arg("SHA256")
        .output()
    {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                let clean = line.trim();
                if clean.len() == 64 && clean.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Some(clean.to_ascii_lowercase());
                }
            }
        }
    }
    None
}

fn curl_text(url: &str) -> Option<String> {
    let out = Command::new("curl")
        .args([
            "-fsSL",
            "--connect-timeout",
            "5",
            "--max-time",
            "25",
            "-H",
            "User-Agent: watchman-headless/1.0",
            url,
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn curl_etag(url: &str) -> Option<String> {
    let out = Command::new("curl")
        .args(["-fsSIL", "--connect-timeout", "5", "--max-time", "15", url])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut last = None;
    for line in text.lines() {
        let lower = line.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("etag:") {
            last = Some(rest.trim().to_string());
        } else if last.is_none() {
            if let Some(rest) = lower.strip_prefix("content-length:") {
                last = Some(format!("len:{}", rest.trim()));
            }
        }
    }
    last
}

fn curl_download(url: &str, dest: &Path) -> bool {
    Command::new("curl")
        .args([
            "-fsSL",
            "--connect-timeout",
            "8",
            "--max-time",
            "180",
            "-H",
            "User-Agent: watchman-headless/1.0",
            url,
            "-o",
        ])
        .arg(dest)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
        && dest.is_file()
}

fn unpack_single_binary(archive: &Path, inner_name: &str, out_bin: &Path) -> bool {
    let work = env::temp_dir().join(format!(
        "wm-unpack-{}-{}",
        inner_name.replace('.', "_"),
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&work);
    if fs::create_dir_all(&work).is_err() {
        return false;
    }
    let name_str = archive.to_string_lossy().to_ascii_lowercase();
    let ok = if name_str.ends_with(".zip") {
        if cfg!(windows) {
            Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-Command",
                    &format!(
                        "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
                        archive.display().to_string().replace('\'', "''"),
                        work.display().to_string().replace('\'', "''")
                    ),
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        } else {
            Command::new("unzip")
                .args(["-oq"])
                .arg(archive)
                .arg("-d")
                .arg(&work)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success())
        }
    } else {
        Command::new("tar")
            .args(["-xzf"])
            .arg(archive)
            .arg("-C")
            .arg(&work)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    };
    let found = if ok {
        find_file_named(&work, inner_name).filter(|src| install_atomic_binary(src, out_bin))
    } else {
        None
    };
    let _ = fs::remove_dir_all(&work);
    found.is_some()
}

fn find_file_named(dir: &Path, name: &str) -> Option<PathBuf> {
    let direct = dir.join(name);
    if direct.is_file() {
        return Some(direct);
    }
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if let Some(hit) = find_file_named(&p, name) {
                return Some(hit);
            }
        } else if p.file_name().and_then(|n| n.to_str()) == Some(name) && p.is_file() {
            return Some(p);
        }
    }
    None
}

#[derive(Clone, Copy)]
struct SyncTarget<'a> {
    os_tag: &'a str,
    arch: &'a str,
    bundle_dir: Option<&'a Path>,
    mirror: &'a str,
    dest_dir: &'a Path,
    update_mode: bool,
    check_only: bool,
}

fn sync_single_connector(
    name: &str,
    ctx: SyncTarget<'_>,
    meta: &mut BTreeMap<String, PkgRecord>,
) -> String {
    let existing = if name == "watchman" {
        env::current_exe().ok().filter(|p| p.is_file())
    } else {
        resolve_binary(name)
    };
    if !ctx.update_mode {
        if let Some(ref p) = existing {
            return format!("ok:{}", p.display());
        }
    }

    let artifact = if cfg!(windows) {
        format!("{name}-{}-{}.exe", ctx.os_tag, ctx.arch)
    } else {
        format!("{name}-{}-{}", ctx.os_tag, ctx.arch)
    };
    let target = if name == "watchman" {
        existing
            .clone()
            .unwrap_or_else(|| ctx.dest_dir.join(exe_file_name(name)))
    } else {
        ctx.dest_dir.join(exe_file_name(name))
    };
    let mirror_url = format!("{}/{}", ctx.mirror.trim_end_matches('/'), artifact);

    // A. Local bundle directory (`--from-dir` / `WATCHMAN_BUNDLE_DIR`)
    if let Some(bdir) = ctx.bundle_dir {
        let src = bdir.join(&artifact);
        if src.is_file() {
            let new_sha = file_sha256_cli(&src).unwrap_or_default();
            let cur_sha = existing
                .as_deref()
                .and_then(file_sha256_cli)
                .unwrap_or_default();
            if existing.is_some() && !new_sha.is_empty() && new_sha == cur_sha {
                return format!("up-to-date:{}", target.display());
            }
            if ctx.check_only {
                return if existing.is_some() {
                    format!("update-available:{}", src.display())
                } else {
                    format!("install-available:{}", src.display())
                };
            }
            if install_atomic_binary(&src, &target) {
                meta.insert(
                    name.to_string(),
                    PkgRecord {
                        tag: "bundle".into(),
                        sha256: new_sha,
                        etag: String::new(),
                    },
                );
                return format!(
                    "{}:{}",
                    if existing.is_some() {
                        "updated"
                    } else {
                        "installed"
                    },
                    target.display()
                );
            }
        }
    }

    // B. Remote mirror (`WATCHMAN_BASE_URL/artifact`) with sha256/ETag update detection
    if ctx.update_mode {
        if let Some(ref ex) = existing {
            let remote_sha = curl_text(&format!("{mirror_url}.sha256"))
                .and_then(|s| s.split_whitespace().next().map(|h| h.to_ascii_lowercase()));
            let remote_etag = curl_etag(&mirror_url);
            let prev = meta.get(name).cloned().unwrap_or_default();
            let cur_sha = file_sha256_cli(ex).unwrap_or_default();
            let unchanged = match (&remote_sha, &remote_etag) {
                (Some(rs), _) if !cur_sha.is_empty() && rs == &cur_sha => true,
                (_, Some(et)) if !prev.etag.is_empty() && et == &prev.etag => true,
                (None, None) => true,
                _ => false,
            };
            if unchanged && name != "inbrowse" {
                return format!("up-to-date:{}", ex.display());
            }
        }
    }

    if ctx.check_only {
        if existing.is_some() {
            return format!("update-available:{mirror_url}");
        }
        return format!("install-available:{mirror_url}");
    }

    let tmp = env::temp_dir().join(format!("wm-dl-{name}-{}", std::process::id()));
    if curl_download(&mirror_url, &tmp) {
        let sha = file_sha256_cli(&tmp).unwrap_or_default();
        let ok = install_atomic_binary(&tmp, &target);
        let _ = fs::remove_file(&tmp);
        if ok {
            let etag = curl_etag(&mirror_url).unwrap_or_default();
            meta.insert(
                name.to_string(),
                PkgRecord {
                    tag: "mirror".into(),
                    sha256: sha,
                    etag,
                },
            );
            return format!(
                "{}:{}",
                if existing.is_some() {
                    "updated"
                } else {
                    "installed"
                },
                target.display()
            );
        }
    }
    let _ = fs::remove_file(&tmp);

    // C. Upstream GitHub fallback for Inbrowse (`incordai/Inbrowse` releases/latest)
    if name == "inbrowse" {
        return sync_inbrowse_github(
            ctx.os_tag,
            ctx.arch,
            &target,
            existing.as_deref(),
            ctx.update_mode,
            meta,
        );
    }

    if let Some(p) = existing {
        format!("ok:{}", p.display())
    } else {
        "missing".to_string()
    }
}

fn sync_inbrowse_github(
    os_tag: &str,
    arch: &str,
    target: &Path,
    existing: Option<&Path>,
    update_mode: bool,
    meta: &mut BTreeMap<String, PkgRecord>,
) -> String {
    let Some(rel_text) =
        curl_text("https://api.github.com/repos/incordai/Inbrowse/releases/latest")
    else {
        return existing
            .map(|p| format!("ok:{}", p.display()))
            .unwrap_or_else(|| "missing".into());
    };
    let Ok(rel) = serde_json::from_str::<serde_json::Value>(&rel_text) else {
        return "missing".into();
    };
    let tag = rel
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if let Some(ex) = existing.filter(|_| {
        update_mode
            && meta
                .get("inbrowse")
                .is_some_and(|r| !tag.is_empty() && r.tag == tag)
    }) {
        return format!("up-to-date:{}", ex.display());
    }
    let asset = if os_tag == "windows" {
        format!("inbrowse-{arch}-{os_tag}-stealth.zip")
    } else {
        format!("inbrowse-{arch}-{os_tag}-stealth.tar.gz")
    };
    let Some(url) = find_release_asset_url(&rel, &asset) else {
        return "missing".into();
    };
    let tmp = env::temp_dir().join(format!("wm-{asset}-{}", std::process::id()));
    let installed =
        curl_download(&url, &tmp) && unpack_single_binary(&tmp, &exe_file_name("inbrowse"), target);
    let _ = fs::remove_file(&tmp);
    if installed {
        meta.insert(
            "inbrowse".into(),
            PkgRecord {
                tag,
                sha256: file_sha256_cli(target).unwrap_or_default(),
                etag: String::new(),
            },
        );
        format!(
            "{}:{}",
            if existing.is_some() {
                "updated"
            } else {
                "installed"
            },
            target.display()
        )
    } else {
        existing
            .map(|p| format!("ok:{}", p.display()))
            .unwrap_or_else(|| "missing".into())
    }
}

fn sync_upstream_tool(
    name: &str,
    ctx: SyncTarget<'_>,
    meta: &mut BTreeMap<String, PkgRecord>,
) -> String {
    let existing = resolve_binary(name);
    if !ctx.update_mode {
        if let Some(ref p) = existing {
            return format!("ok:{}", p.display());
        }
    }
    // Check bundle_dir / mirror first if present
    let artifact = if cfg!(windows) {
        format!("{name}-{}-{}.exe", ctx.os_tag, ctx.arch)
    } else {
        format!("{name}-{}-{}", ctx.os_tag, ctx.arch)
    };
    let target = ctx.dest_dir.join(exe_file_name(name));
    if let Some(bdir) = ctx.bundle_dir {
        let src = bdir.join(&artifact);
        if src.is_file() {
            if ctx.check_only {
                return format!("update-available:{}", src.display());
            }
            if install_atomic_binary(&src, &target) {
                return format!(
                    "{}:{}",
                    if existing.is_some() {
                        "updated"
                    } else {
                        "installed"
                    },
                    target.display()
                );
            }
        }
    }

    let repo = match name {
        "gitleaks" => "gitleaks/gitleaks",
        "trivy" => "aquasecurity/trivy",
        "mailpit" => "axllent/mailpit",
        _ => return "missing".into(),
    };
    let Some(rel_text) = curl_text(&format!(
        "https://api.github.com/repos/{repo}/releases/latest"
    )) else {
        let url = format!("{}/{}", ctx.mirror.trim_end_matches('/'), artifact);
        if !ctx.check_only {
            let tmp = env::temp_dir().join(format!("wm-dl-{name}-{}", std::process::id()));
            if curl_download(&url, &tmp) && install_atomic_binary(&tmp, &target) {
                let _ = fs::remove_file(&tmp);
                return format!(
                    "{}:{}",
                    if existing.is_some() {
                        "updated"
                    } else {
                        "installed"
                    },
                    target.display()
                );
            }
            let _ = fs::remove_file(&tmp);
        }
        return existing
            .map(|p| format!("ok:{}", p.display()))
            .unwrap_or_else(|| "missing".into());
    };
    let Ok(rel) = serde_json::from_str::<serde_json::Value>(&rel_text) else {
        return "missing".into();
    };
    let tag = rel
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if let Some(ref ex) = existing {
        if meta
            .get(name)
            .is_some_and(|r| !tag.is_empty() && r.tag == tag)
        {
            return format!("up-to-date:{}", ex.display());
        }
    }
    if ctx.check_only {
        return format!(
            "{}:{name}@{tag}",
            if existing.is_some() {
                "update-available"
            } else {
                "install-available"
            }
        );
    }

    let ver = tag.trim_start_matches('v');
    let ext = if ctx.os_tag == "windows" {
        "zip"
    } else {
        "tar.gz"
    };
    let arch_gitleaks = if ctx.arch == "aarch64" {
        "arm64"
    } else {
        "x64"
    };
    let asset = match name {
        "gitleaks" => format!(
            "gitleaks_{ver}_{}_{}.{}",
            if ctx.os_tag == "macos" {
                "darwin"
            } else {
                ctx.os_tag
            },
            arch_gitleaks,
            ext
        ),
        "trivy" => format!(
            "trivy_{ver}_{}-{}.{}",
            match ctx.os_tag {
                "macos" => "macOS",
                "windows" => "windows",
                _ => "Linux",
            },
            if ctx.arch == "aarch64" {
                "ARM64"
            } else {
                "64bit"
            },
            ext
        ),
        "mailpit" => format!(
            "mailpit-{}-{}.{}",
            if ctx.os_tag == "macos" {
                "darwin"
            } else {
                ctx.os_tag
            },
            if ctx.arch == "aarch64" {
                "arm64"
            } else {
                "amd64"
            },
            ext
        ),
        _ => return "missing".into(),
    };
    let Some(url) = find_release_asset_url(&rel, &asset) else {
        return existing
            .map(|p| format!("ok:{}", p.display()))
            .unwrap_or_else(|| "missing".into());
    };
    let tmp = env::temp_dir().join(format!("wm-{asset}-{}", std::process::id()));
    let installed =
        curl_download(&url, &tmp) && unpack_single_binary(&tmp, &exe_file_name(name), &target);
    let _ = fs::remove_file(&tmp);
    if installed {
        meta.insert(
            name.to_string(),
            PkgRecord {
                tag,
                sha256: file_sha256_cli(&target).unwrap_or_default(),
                etag: String::new(),
            },
        );
        format!(
            "{}:{}",
            if existing.is_some() {
                "updated"
            } else {
                "installed"
            },
            target.display()
        )
    } else {
        existing
            .map(|p| format!("ok:{}", p.display()))
            .unwrap_or_else(|| "missing".into())
    }
}

fn sync_host_cli_tool(
    name: &str,
    os_tag: &str,
    arch: &str,
    host_bin_dir: &Path,
    update_mode: bool,
    check_only: bool,
    meta: &mut BTreeMap<String, PkgRecord>,
) -> String {
    if cfg!(windows) && name == "colima" {
        return "skipped:windows".into();
    }
    let existing = resolve_binary(name);
    if !update_mode {
        if let Some(ref p) = existing {
            return format!("ok:{}", p.display());
        }
    }
    if check_only && existing.is_none() {
        return format!("install-available:{name}");
    }
    if !cfg!(windows) {
        if let Some(brew) = resolve_binary("brew") {
            let subcmd = if existing.is_some() {
                "upgrade"
            } else {
                "install"
            };
            let ok = Command::new(brew)
                .args([subcmd, name])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|s| s.success());
            if ok {
                if let Some(p) = resolve_binary(name) {
                    return format!(
                        "{}:{}",
                        if existing.is_some() {
                            "updated"
                        } else {
                            "installed"
                        },
                        p.display()
                    );
                }
            }
        }
    }

    let target = host_bin_dir.join(exe_file_name(name));
    match name {
        "gh" => {
            let Some(rel_text) = curl_text("https://api.github.com/repos/cli/cli/releases/latest")
            else {
                return existing
                    .map(|p| format!("ok:{}", p.display()))
                    .unwrap_or_else(|| "missing".into());
            };
            let Ok(rel) = serde_json::from_str::<serde_json::Value>(&rel_text) else {
                return "missing".into();
            };
            let tag = rel
                .get("tag_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if let Some(ref ex) = existing {
                if meta
                    .get("gh")
                    .is_some_and(|r| !tag.is_empty() && r.tag == tag)
                {
                    return format!("up-to-date:{}", ex.display());
                }
            }
            if check_only {
                return format!("update-available:gh@{tag}");
            }
            let suffix = match (os_tag, arch) {
                ("windows", _) => "_windows_amd64.zip",
                ("macos", "aarch64") => "_macOS_arm64.zip",
                ("macos", _) => "_macOS_amd64.zip",
                ("linux", "aarch64") => "_linux_arm64.tar.gz",
                _ => "_linux_amd64.tar.gz",
            };
            let Some(url) = find_release_asset_by_suffix(&rel, suffix) else {
                return "missing".into();
            };
            let tmp = env::temp_dir().join(format!("wm-gh-{}-{}", std::process::id(), suffix));
            let ok = curl_download(&url, &tmp)
                && unpack_single_binary(&tmp, &exe_file_name("gh"), &target);
            let _ = fs::remove_file(&tmp);
            if ok {
                meta.insert(
                    "gh".into(),
                    PkgRecord {
                        tag,
                        sha256: String::new(),
                        etag: String::new(),
                    },
                );
                return format!(
                    "{}:{}",
                    if existing.is_some() {
                        "updated"
                    } else {
                        "installed"
                    },
                    target.display()
                );
            }
        }
        "colima" => {
            let Some(rel_text) =
                curl_text("https://api.github.com/repos/abiosoft/colima/releases/latest")
            else {
                return existing
                    .map(|p| format!("ok:{}", p.display()))
                    .unwrap_or_else(|| "missing".into());
            };
            let Ok(rel) = serde_json::from_str::<serde_json::Value>(&rel_text) else {
                return "missing".into();
            };
            let tag = rel
                .get("tag_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if let Some(ref ex) = existing {
                if meta
                    .get("colima")
                    .is_some_and(|r| !tag.is_empty() && r.tag == tag)
                {
                    return format!("up-to-date:{}", ex.display());
                }
            }
            if check_only {
                return format!("update-available:colima@{tag}");
            }
            let asset = match (os_tag, arch) {
                ("macos", "aarch64") => "colima-Darwin-arm64",
                ("macos", _) => "colima-Darwin-x86_64",
                ("linux", "aarch64") => "colima-Linux-aarch64",
                _ => "colima-Linux-x86_64",
            };
            let Some(url) = find_release_asset_url(&rel, asset) else {
                return "missing".into();
            };
            let tmp = env::temp_dir().join(format!("wm-colima-{}", std::process::id()));
            let ok = curl_download(&url, &tmp) && install_atomic_binary(&tmp, &target);
            let _ = fs::remove_file(&tmp);
            if ok {
                meta.insert(
                    "colima".into(),
                    PkgRecord {
                        tag,
                        sha256: String::new(),
                        etag: String::new(),
                    },
                );
                return format!(
                    "{}:{}",
                    if existing.is_some() {
                        "updated"
                    } else {
                        "installed"
                    },
                    target.display()
                );
            }
        }
        "docker" => {
            let (base, ext) = match (os_tag, arch) {
                ("windows", _) => (
                    "https://download.docker.com/win/static/stable/x86_64/",
                    ".zip",
                ),
                ("macos", "aarch64") => (
                    "https://download.docker.com/mac/static/stable/aarch64/",
                    ".tgz",
                ),
                ("macos", _) => (
                    "https://download.docker.com/mac/static/stable/x86_64/",
                    ".tgz",
                ),
                ("linux", "aarch64") => (
                    "https://download.docker.com/linux/static/stable/aarch64/",
                    ".tgz",
                ),
                _ => (
                    "https://download.docker.com/linux/static/stable/x86_64/",
                    ".tgz",
                ),
            };
            let Some(html) = curl_text(base) else {
                return existing
                    .map(|p| format!("ok:{}", p.display()))
                    .unwrap_or_else(|| "missing".into());
            };
            let Some(archive) = latest_docker_archive(&html, ext) else {
                return "missing".into();
            };
            if let Some(ref ex) = existing {
                if meta.get("docker").is_some_and(|r| r.tag == archive) {
                    return format!("up-to-date:{}", ex.display());
                }
            }
            if check_only {
                return format!("update-available:{archive}");
            }
            let tmp = env::temp_dir().join(format!("wm-docker-{}-{}", std::process::id(), archive));
            let ok = curl_download(&format!("{base}{archive}"), &tmp)
                && unpack_single_binary(&tmp, &exe_file_name("docker"), &target);
            let _ = fs::remove_file(&tmp);
            if ok {
                meta.insert(
                    "docker".into(),
                    PkgRecord {
                        tag: archive,
                        sha256: String::new(),
                        etag: String::new(),
                    },
                );
                return format!(
                    "{}:{}",
                    if existing.is_some() {
                        "updated"
                    } else {
                        "installed"
                    },
                    target.display()
                );
            }
        }
        _ => {}
    }

    existing
        .map(|p| format!("ok:{}", p.display()))
        .unwrap_or_else(|| "missing".into())
}

fn find_release_asset_url(rel: &serde_json::Value, exact_name: &str) -> Option<String> {
    rel.get("assets")?
        .as_array()?
        .iter()
        .find(|a| a.get("name").and_then(|v| v.as_str()) == Some(exact_name))
        .and_then(|a| a.get("browser_download_url").and_then(|v| v.as_str()))
        .filter(|u| u.starts_with("https://"))
        .map(str::to_string)
}

fn find_release_asset_by_suffix(rel: &serde_json::Value, suffix: &str) -> Option<String> {
    rel.get("assets")?
        .as_array()?
        .iter()
        .find(|a| {
            a.get("name")
                .and_then(|v| v.as_str())
                .is_some_and(|n| n.ends_with(suffix))
        })
        .and_then(|a| a.get("browser_download_url").and_then(|v| v.as_str()))
        .filter(|u| u.starts_with("https://"))
        .map(str::to_string)
}

pub fn latest_docker_archive(html: &str, ext: &str) -> Option<String> {
    let mut best: Option<([u64; 3], String)> = None;
    let mut pos = 0usize;
    while let Some(rel) = html[pos..].find("docker-") {
        let start = pos + rel;
        let rest = &html[start..];
        let Some(end) = rest.find(['"', '\'', '<', '>', ' ', '\r', '\n']) else {
            break;
        };
        let cand = &rest[..end];
        pos = start + end;
        if let Some(ver) = cand
            .strip_prefix("docker-")
            .and_then(|s| s.strip_suffix(ext))
        {
            let mut nums = ver.split('.').map(|p| p.parse::<u64>().ok());
            if let (Some(Some(a)), Some(Some(b)), Some(Some(c))) =
                (nums.next(), nums.next(), nums.next())
            {
                let tuple = [a, b, c];
                if best.as_ref().is_none_or(|(prev, _)| tuple > *prev) {
                    best = Some((tuple, cand.to_string()));
                }
            }
        }
    }
    best.map(|(_, name)| name)
}

fn maybe_start_colima_headless() {
    #[cfg(not(windows))]
    if let Some(home) = home_dir() {
        let sock_exists = Path::new("/var/run/docker.sock").exists()
            || home.join(".colima/default/docker.sock").exists()
            || home.join(".orbstack/run/docker.sock").exists();
        if !sock_exists {
            if let Some(colima) = resolve_binary("colima") {
                let _ = Command::new(colima)
                    .arg("start")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();
            }
        }
    }
}

/// Update engine model packs (`inmem install` + `/v1/memory/models/replan` + warm).
pub fn sync_model_packs(check_only: bool) -> String {
    if check_only {
        let url = default_inmem_url();
        return if check_inmem_health(&url) {
            let tok = env::var("MEMORY_ADMIN_TOKEN").ok();
            if are_models_settled(&url, tok.as_deref()) {
                "settled".into()
            } else {
                "downloading-or-warming".into()
            }
        } else {
            "inmem-offline".into()
        };
    }
    if let Some(inmem) = resolve_binary("inmem") {
        let _ = Command::new(&inmem)
            .arg("install")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let url = default_inmem_url();
    if check_inmem_health(&url) {
        let tok = env::var("MEMORY_ADMIN_TOKEN").ok();
        let _ = http_json_local(
            &url,
            "POST",
            "/v1/memory/models/replan",
            None,
            tok.as_deref(),
        );
        let _ = http_json_local(&url, "POST", "/v1/memory/models/warm", None, tok.as_deref());
        "replanned".into()
    } else {
        "search-checked".into()
    }
}

/// Evaluate `/v1/memory/models/status` JSON to see if all active models finished downloading and warming.
pub fn eval_models_settled(body: &serde_json::Value) -> bool {
    let Some(models) = body.get("models").and_then(|v| v.as_array()) else {
        return true;
    };
    for m in models {
        let id = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let dl_state = m
            .get("download")
            .and_then(|d| d.get("state"))
            .and_then(|v| v.as_str())
            .unwrap_or("none");
        let is_speech = id.starts_with("speech");
        let chosen_speech = if is_speech {
            let choice = m.get("choice").and_then(|v| v.as_str()).unwrap_or("fast");
            match choice {
                "small" => id == "speech-small",
                "both" => true,
                _ => id == "speech",
            }
        } else {
            true
        };
        if !chosen_speech {
            continue;
        }
        if dl_state == "none"
            && !matches!(
                id,
                "search" | "text" | "speech" | "speech-small" | "voice" | "language"
            )
        {
            continue;
        }
        if dl_state != "ready" {
            return false;
        }
        if id != "text" {
            if let Some(warm_state) = m
                .get("warm")
                .and_then(|w| w.get("state"))
                .and_then(|v| v.as_str())
            {
                if warm_state != "warm" && warm_state != "exempt" {
                    return false;
                }
            }
        }
    }
    true
}

/// Check whether all active local models on `base_url` are downloaded & warmed up.
pub fn are_models_settled(base_url: &str, bearer_token: Option<&str>) -> bool {
    match http_json_local(
        base_url,
        "GET",
        "/v1/memory/models/status",
        None,
        bearer_token,
    ) {
        Ok((200, body)) => eval_models_settled(&body),
        Ok((404 | 405 | 501, _)) => true,
        _ => false,
    }
}

/// Wait until `/v1/memory/models/status` reports all active models downloaded & warmed, THEN check feature APIs.
pub fn wait_for_models_settled_then_check_apis(
    base_url: &str,
    bearer_token: Option<&str>,
    timeout_secs: u64,
) -> bool {
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    while Instant::now() < deadline {
        if !check_inmem_health(base_url) {
            std::thread::sleep(Duration::from_millis(500));
            continue;
        }
        if are_models_settled(base_url, bearer_token) {
            let skills_ok =
                http_json_local(base_url, "GET", "/v1/memory/skills", None, bearer_token)
                    .is_ok_and(|(code, _)| code == 200);
            let rules_ok = http_json_local(base_url, "GET", "/v1/memory/rules", None, bearer_token)
                .is_ok_and(|(code, _)| code == 200);
            if skills_ok && rules_ok {
                return true;
            }
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    false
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

    let Ok(mut child) = cmd.spawn() else {
        return false;
    };
    let deadline = Instant::now() + Duration::from_secs(300);
    while Instant::now() < deadline {
        if check_inmem_health(base_url) {
            return true;
        }
        if matches!(child.try_wait(), Ok(Some(_))) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(250));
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
    run_insi_check_stage(
        insi_bin,
        workdir,
        None,
        false,
        out_json_path,
        out_stderr_path,
    )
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
