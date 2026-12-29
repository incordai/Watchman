//! Companion Incord service probes and detached starter helpers:
//! - `inagent`  (`127.0.0.1:9186`, `agents/inagent_service.rs`)
//! - `inbrowse` (`127.0.0.1:9187`, `agents/inbrowse_service.rs`)
//! - `incu`     (`127.0.0.1:9189`, `agents/incu_service.rs`)

#![deny(unsafe_code)]

// Import Mutex/OnceLock and TcpStream for single-flight companion port checks (prevents `:9185` EADDRINUSE).
use std::net::{SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::memory_engine::config::{inagent_base_url, inbrowse_base_url, incu_base_url, inmem_base_url};
use crate::memory_engine::host::{find_local_binary, probe_inagent, probe_inmem};
use crate::{ServiceStatus, client_with_timeout, engine_api, get_json, post_json, read_owner_token};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalServiceInfo {
    pub name: String,
    pub port: u16,
    pub origin: String,
    pub online: bool,
    pub binary_found: bool,
    pub error: Option<String>,
}

fn spawn_detached_logged(service: &'static str, cmd: &mut Command) -> Result<(), String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Use CREATE_NO_WINDOW alone (never combined with DETACHED_PROCESS, which triggers visible
        // Windows Terminal popups on Windows 11).
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    match cmd.spawn() {
        Ok(mut c) => {
            let pid = c.id();
            crate::app::reaper::enroll_managed_child(&c);
            crate::app::attach_child_log_pipes(service, &mut c);
            crate::app::app_log_line(&format!("svc.{service}.spawned"), &format!("pid={pid}"));
            Ok(())
        }
        Err(e) => {
            let msg = e.to_string();
            crate::app::app_log_line(&format!("svc.{service}.spawn_err"), &msg);
            Err(msg)
        }
    }
}

fn spawn_detached_with_stderr(cmd: &mut Command, stderr: Stdio) -> Result<(), String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(stderr);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn()
        .map(|c| crate::app::reaper::enroll_managed_child(&c))
        .map_err(|e| e.to_string())
}

pub fn probe_inbrowse(agent: &ureq::Agent, token: Option<&str>) -> ServiceStatus {
    let (_, port) = crate::inbrowse_host_port();
    match get_json(agent, &engine_api::inbrowse::health(), token) {
        Ok(v) if v.get("ok").and_then(Value::as_bool) == Some(true)
            && v.get("service").and_then(Value::as_str) == Some("inbrowse") =>
        {
            ServiceStatus {
                name: "inbrowse",
                port,
                online: true,
                version: v.get("version").and_then(Value::as_str).unwrap_or("live").to_string(),
                error: None,
            }
        }
        _ => ServiceStatus {
            name: "inbrowse",
            port,
            online: false,
            version: "offline".into(),
            error: Some(format!("inbrowse is not reachable on {}", crate::inbrowse_bind_addr())),
        },
    }
}

pub fn probe_incu(agent: &ureq::Agent, token: Option<&str>) -> ServiceStatus {
    let port = crate::incu_port();
    match get_json(agent, &engine_api::incu::health(), token) {
        Ok(v)
            if v.get("ok").and_then(Value::as_bool) == Some(true)
                && v.get("service").and_then(Value::as_str) == Some("incu")
                && v.get("stopped").and_then(Value::as_bool) != Some(true) =>
        {
            ServiceStatus {
                name: "incu",
                port,
                online: true,
                version: v.get("version").and_then(Value::as_str).unwrap_or("live").to_string(),
                error: None,
            }
        }
        _ => ServiceStatus {
            name: "incu",
            port,
            online: false,
            version: "offline".into(),
            error: Some(format!("incu is not reachable on {}", crate::incu_bind_addr())),
        },
    }
}

/// Probes all four local Incord HTTP services in one call.
pub fn discover_local_services() -> Vec<LocalServiceInfo> {
    let client = client_with_timeout(crate::DEFAULT_PROBE_TIMEOUT_MS);
    let tok = read_owner_token();
    let tok_ref = tok.as_deref();

    let s_inmem = probe_inmem(&client, tok_ref);
    let s_inagent = probe_inagent(&client, tok_ref);
    let s_inbrowse = probe_inbrowse(&client, tok_ref);
    let s_incu = probe_incu(&client, tok_ref);

    vec![
        LocalServiceInfo {
            name: s_inmem.name.into(),
            port: s_inmem.port,
            origin: inmem_base_url(),
            online: s_inmem.online,
            binary_found: find_local_binary("inmem").is_some(),
            error: s_inmem.error,
        },
        LocalServiceInfo {
            name: s_inagent.name.into(),
            port: s_inagent.port,
            origin: inagent_base_url(),
            online: s_inagent.online,
            binary_found: find_local_binary("inagent").is_some(),
            error: s_inagent.error,
        },
        LocalServiceInfo {
            name: s_inbrowse.name.into(),
            port: s_inbrowse.port,
            origin: inbrowse_base_url(),
            online: s_inbrowse.online,
            binary_found: find_local_binary("web-reader").is_some()
                || find_local_binary("inbrowse").is_some(),
            error: s_inbrowse.error,
        },
        LocalServiceInfo {
            name: s_incu.name.into(),
            port: s_incu.port,
            origin: incu_base_url(),
            online: s_incu.online,
            binary_found: find_local_binary("incu").is_some(),
            error: s_incu.error,
        },
    ]
}

/// Pass Watchman's app-data directory, sibling `web-reader` binary, and saved connector
/// credentials (`GITHUB_TOKEN`, `X_BEARER_TOKEN`, `INAGENT_IMAP_*`, `INAGENT_RESEND_*`, `DISCORD_*`)
/// into the child `inagent` process environment (1:1 port of `inagent_service.rs:106-297`).
/// Non-fatal if any connector or secret is absent.
fn inject_watchman_connector_env(inagent_bin: &std::path::Path, cmd: &mut Command) {
    if let Some(app_dir) = crate::providers::watchman_data_dir().or_else(|| {
        std::env::var_os("LOCALAPPDATA")
            .or_else(|| std::env::var_os("HOME"))
            .map(|p| std::path::PathBuf::from(p).join("Watchman"))
    }) {
        cmd.env("WATCHMAN_APP_DATA_DIR", app_dir);
    }
    cmd.env("INBROWSE_API_ORIGIN", inbrowse_base_url());
    if let Some(wr) = find_local_binary("web-reader").or_else(|| find_local_binary("inbrowse")) {
        cmd.env("WATCHMAN_WEB_READER_BIN", wr);
    } else if let Some(dir) = inagent_bin.parent() {
        let wr_name = if cfg!(windows) {
            "web-reader.exe"
        } else {
            "web-reader"
        };
        let wr = dir.join(wr_name);
        if wr.is_file() {
            cmd.env("WATCHMAN_WEB_READER_BIN", wr);
        }
    }

    let records = crate::integrations::load_connectors().connectors;
    let secret_of = |rec_id: &str, field: &str| -> Option<String> {
        crate::integrations::vault_get("connectors", &format!("{rec_id}:{field}"))
            .ok()
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let mut github_set = false;
    let mut email_set = false;
    let mut resend_set = false;
    let mut x_set = false;
    let mut discord_set = false;

    for rec in records {
        if !rec.enabled {
            continue;
        }
        match (rec.kind.as_str(), rec.auth.as_str()) {
            ("agent_mail", "resend") if !resend_set => {
                if let Some(key) = secret_of(&rec.id, "RESEND_API_KEY") {
                    cmd.env("INAGENT_RESEND_API_KEY", &key);
                    if let Some(domain) = rec
                        .settings
                        .get("domain")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        cmd.env("INAGENT_RESEND_DOMAIN", domain);
                    }
                    let mut addresses: Vec<String> = Vec::new();
                    if let Some(arr) = rec.settings.get("addresses").and_then(Value::as_array) {
                        for entry in arr {
                            if let Some(addr) = entry
                                .get("address")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| s.contains('@'))
                            {
                                addresses.push(addr.to_ascii_lowercase());
                            }
                        }
                    }
                    if !addresses.is_empty() {
                        cmd.env("INAGENT_RESEND_FROM", &addresses[0]);
                        cmd.env("INAGENT_RESEND_ADDRESSES", addresses.join(","));
                    } else if let Some(acc) = rec
                        .settings
                        .get("account_email")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| s.contains('@'))
                    {
                        cmd.env("INAGENT_RESEND_FROM", acc);
                    }
                    if let Ok(cfg) = crate::memory_engine::setup_sources::load_engine_config()
                        && let Some(base) = cfg
                            .setup_sources
                            .pointer("/services/resend")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                    {
                        cmd.env("INAGENT_RESEND_API_BASE", base);
                    }
                    resend_set = true;
                }
            }
            ("github", "token") if !github_set => {
                if let Some(tok) = secret_of(&rec.id, "GITHUB_TOKEN") {
                    cmd.env("GITHUB_TOKEN", &tok);
                    github_set = true;
                }
            }
            ("email", "credentials") if !email_set => {
                let host = rec
                    .settings
                    .get("host")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let username = rec
                    .settings
                    .get("username")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if !host.is_empty()
                    && !username.is_empty()
                    && let Some(pass) = secret_of(&rec.id, "EMAIL_APP_PASSWORD")
                {
                    let port = rec
                        .settings
                        .get("port")
                        .and_then(Value::as_u64)
                        .unwrap_or(993);
                    let folder = rec
                        .settings
                        .get("folder")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("INBOX");
                    let clean_pass: String = if host.to_ascii_lowercase().contains("gmail") {
                        pass.chars().filter(|c| !c.is_whitespace()).collect()
                    } else {
                        pass
                    };
                    cmd.env("INAGENT_IMAP_HOST", host)
                        .env("INAGENT_IMAP_PORT", port.to_string())
                        .env("INAGENT_IMAP_USERNAME", username)
                        .env("INAGENT_IMAP_FOLDER", folder)
                        .env("INAGENT_IMAP_PASSWORD", clean_pass);
                    email_set = true;
                }
            }
            ("x", "api") if !x_set => {
                if let Some(tok) = secret_of(&rec.id, "X_BEARER_TOKEN") {
                    cmd.env("X_BEARER_TOKEN", &tok);
                    x_set = true;
                }
            }
            ("discord", "token") if !discord_set => {
                if let Some(tok) = secret_of(&rec.id, "DISCORD_BOT_TOKEN") {
                    cmd.env("DISCORD_BOT_TOKEN", &tok);
                    let cfg_str = |key: &str| -> Option<String> {
                        rec.settings
                            .get(key)
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(String::from)
                    };
                    let cfg_csv = |key: &str| -> Option<String> {
                        match rec.settings.get(key) {
                            Some(Value::Array(arr)) => {
                                let joined: Vec<&str> = arr
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .collect();
                                (!joined.is_empty()).then(|| joined.join(","))
                            }
                            Some(Value::String(s)) => {
                                let t = s.trim();
                                (!t.is_empty()).then(|| t.to_string())
                            }
                            _ => None,
                        }
                    };
                    if let Some(v) = cfg_str("guild_id") {
                        cmd.env("DISCORD_GUILD_ID", v);
                    }
                    if let Some(v) = cfg_csv("watch_channels") {
                        cmd.env("DISCORD_WATCH_CHANNELS", v);
                    }
                    if let Some(v) = cfg_str("welcome_channel_id") {
                        cmd.env("DISCORD_WELCOME_CHANNEL_ID", v);
                    }
                    if let Some(v) = cfg_str("releases_channel_id") {
                        cmd.env("DISCORD_RELEASES_CHANNEL_ID", v);
                    }
                    if let Some(v) = cfg_str("version_stat_channel_id") {
                        cmd.env("DISCORD_VERSION_STAT_CHANNEL_ID", v);
                    }
                    if let Some(v) = cfg_csv("github_repos") {
                        cmd.env("DISCORD_GITHUB_REPOS", v);
                    }
                    if let Some(v) = cfg_str("voice_guide_url") {
                        cmd.env("DISCORD_VOICE_GUIDE_URL", v);
                    }
                    if let Some(b) = rec.settings.get("voice_replies").and_then(Value::as_bool) {
                        cmd.env("DISCORD_VOICE_REPLIES", if b { "true" } else { "false" });
                    }
                    if let Some(v) = cfg_str("tts_voice") {
                        cmd.env("DISCORD_TTS_VOICE", v);
                    }
                    discord_set = true;
                }
            }
            _ => {}
        }
    }
}

/// Ensures local `inagent :9186` is running as a managed child of Watchman when its binary exists.
pub fn ensure_inagent_running() -> Result<(), String> {
    const IMAGES: &[&str] = &["inagent.exe", "inagent-x86_64-pc-windows-msvc.exe"];
    let client = client_with_timeout(450);
    let tok = read_owner_token();
    let bin = find_local_binary("inagent");
    if probe_inagent(&client, tok.as_deref()).online {
        if crate::app::reaper::has_managed_child_named(IMAGES) || bin.is_none() {
            return Ok(());
        }
        let _ = crate::app::reaper::terminate_orphaned_subapps(IMAGES);
        std::thread::sleep(Duration::from_millis(200));
    }
    let bin = bin
        .ok_or_else(|| "inagent binary not found in Watchman binaries or PATH".to_string())?;
    let mut cmd = Command::new(&bin);
    let addr = crate::inagent_bind_addr();
    cmd.args(["serve", "--addr", &addr, "--inmem", &inmem_base_url()]);
    if let Some(key) = tok.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cmd.env("INMEM_API_KEY", key);
    }
    inject_watchman_connector_env(&bin, &mut cmd);
    spawn_detached_logged("inagent", &mut cmd)?;
    for _ in 0..20 {
        std::thread::sleep(Duration::from_millis(250));
        if probe_inagent(&client, tok.as_deref()).online {
            return Ok(());
        }
    }
    Err("inagent started but did not answer /health in time".into())
}

/// Ensures local `inbrowse :9187` (`web-reader --stealth api`) is running as a managed child of Watchman.
pub fn ensure_inbrowse_running() -> Result<(), String> {
    const IMAGES: &[&str] = &[
        "web-reader.exe",
        "web-reader-x86_64-pc-windows-msvc.exe",
        "inbrowse.exe",
        "inbrowse-x86_64-pc-windows-msvc.exe",
    ];
    let client = client_with_timeout(450);
    let tok = read_owner_token();
    let bin = find_local_binary("web-reader").or_else(|| find_local_binary("inbrowse"));
    if probe_inbrowse(&client, tok.as_deref()).online {
        if crate::app::reaper::has_managed_child_named(IMAGES) || bin.is_none() {
            return Ok(());
        }
        let _ = crate::app::reaper::terminate_orphaned_subapps(IMAGES);
        std::thread::sleep(Duration::from_millis(200));
    }
    let bin = bin
        .ok_or_else(|| "web-reader/inbrowse binary not found in Watchman binaries or PATH".to_string())?;
    let (host, port) = crate::inbrowse_host_port();
    let port_str = port.to_string();
    let mut cmd = Command::new(bin);
    cmd.args(["--stealth", "api", "--host", &host, "--port", &port_str])
        .env("INBROWSE_OCR_URL", inmem_base_url())
        .env("INBROWSE_ALLOW_PRIVATE_NETWORK", "1");
    if let Some(key) = tok.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cmd.env("INBROWSE_OCR_KEY", key);
    }
    spawn_detached_logged("inbrowse", &mut cmd)?;
    for _ in 0..10 {
        std::thread::sleep(Duration::from_millis(250));
        if probe_inbrowse(&client, tok.as_deref()).online {
            return Ok(());
        }
    }
    Err("inbrowse started but did not answer /health in time".into())
}

/// Ensures local `incu :9189` is running as a managed child of Watchman when its binary exists.
pub fn ensure_incu_running() -> Result<(), String> {
    const IMAGES: &[&str] = &["incu.exe", "incu-x86_64-pc-windows-msvc.exe"];
    let client = client_with_timeout(450);
    let tok = read_owner_token();
    let bin = find_local_binary("incu");
    if probe_incu(&client, tok.as_deref()).online {
        if crate::app::reaper::has_managed_child_named(IMAGES) || bin.is_none() {
            return Ok(());
        }
        let _ = crate::app::reaper::terminate_orphaned_subapps(IMAGES);
        std::thread::sleep(Duration::from_millis(200));
    }
    let bin = bin
        .ok_or_else(|| "incu binary not found in Watchman binaries or PATH".to_string())?;
    let addr = crate::incu_bind_addr();
    let mut cmd = Command::new(bin);
    cmd.args(["http", "--addr", &addr]);
    let incu_log_path = std::env::var_os("INCORD_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(|h| std::path::PathBuf::from(h).join(".incord"))
        })
        .map(|dir| dir.join("incu.log"));
    if let Some(ref p) = incu_log_path {
        crate::app::start_external_log_tailer("incu.log", p.clone());
    }
    let incu_stderr = incu_log_path
        .and_then(|p| {
            if let Some(parent) = p.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(p)
                .ok()
        })
        .map(Stdio::from)
        .unwrap_or_else(Stdio::null);
    spawn_detached_with_stderr(&mut cmd, incu_stderr)?;
    crate::app::app_log_line("svc.incu.spawned", &format!("addr={addr}"));
    for _ in 0..10 {
        std::thread::sleep(Duration::from_millis(250));
        if probe_incu(&client, tok.as_deref()).online {
            return Ok(());
        }
    }
    Err("incu started but did not answer health check in time".into())
}

/// Single-flight guard preventing concurrent threads from spawning duplicate `insi errors serve` instances.
/// Topic: companion services
static INSI_ERRORS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

/// Returns true when a loopback TCP listener is already bound at `addr` (e.g. `127.0.0.1:9185`).
/// Topic: companion services
fn loopback_port_is_listening(addr: &str) -> bool {
    addr.parse::<SocketAddr>()
        .ok()
        .is_some_and(|sa| TcpStream::connect_timeout(&sa, Duration::from_millis(180)).is_ok())
}

/// Ensures local `insi errors serve` (`127.0.0.1:9185`) is running as a managed child of Watchman
/// (`insiErrors.ts::ensureInsiErrorsServer` 1:1), serialized with a single-flight lock so concurrent
/// callers never race and fail with `os error 10048` (address already in use).
/// Topic: companion services
pub fn ensure_insi_errors_running() -> Result<(), String> {
    let _guard = INSI_ERRORS_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    const IMAGES: &[&str] = &["insi.exe", "insi-x86_64-pc-windows-msvc.exe"];
    let client = client_with_timeout(crate::DEFAULT_PROBE_TIMEOUT_MS);
    let health = engine_api::insi_errors::health();
    let addr = crate::insi_errors_bind_addr();
    let bin = find_local_binary("insi");
    let health_ok = client
        .get(&health)
        .call()
        .is_ok_and(|r| r.status().as_u16() < 500);
    if health_ok || loopback_port_is_listening(&addr) {
        // Reuse an already-healthy `insi errors serve` listener instead of spawning a second
        // process on the same loopback port (fixes `bind 127.0.0.1:9185: os error 10048`).
        if health_ok || crate::app::reaper::has_managed_child_named(IMAGES) || bin.is_none() {
            return Ok(());
        }
        let _ = crate::app::reaper::terminate_orphaned_subapps(IMAGES);
        for _ in 0..8 {
            if !loopback_port_is_listening(&addr) {
                break;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        if loopback_port_is_listening(&addr) {
            return Ok(());
        }
    }
    let bin = bin
        .ok_or_else(|| "insi binary not found in Watchman binaries or PATH".to_string())?;
    let mut cmd = Command::new(bin);
    cmd.args(["errors", "serve", "--addr", &addr]);
    spawn_detached_logged("insi", &mut cmd)?;
    for _ in 0..10 {
        std::thread::sleep(Duration::from_millis(200));
        if client
            .get(&health)
            .call()
            .is_ok_and(|r| r.status().as_u16() < 500)
        {
            return Ok(());
        }
    }
    Err(format!("insi errors server started but did not bind {addr} in time"))
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BackendBootReport {
    pub inmem_online: bool,
    pub inagent_online: bool,
    pub inbrowse_online: bool,
    pub incu_online: bool,
    pub mailpit_online: bool,
}

/// Ensures ALL bundled Incord backend services are running on startup:
/// 1. `inmem :9180` first (required by `inagent` and all workspace APIs)
/// 2. `inbrowse :9187`, `inagent :9186`, `incu :9189`, and `mailpit :8025` in parallel!
pub fn ensure_all_backend_services() -> BackendBootReport {
    let inmem_online = crate::memory_engine::host::ensure_inmem_running();
    let t_browse = std::thread::spawn(|| ensure_inbrowse_running().is_ok());
    let t_agent = std::thread::spawn(|| ensure_inagent_running().is_ok());
    let t_cu = std::thread::spawn(|| ensure_incu_running().is_ok());
    let t_mail = std::thread::spawn(|| crate::agent_email::ensure_mailpit_running().is_ok());
    let _t_insi = std::thread::spawn(|| ensure_insi_errors_running().is_ok());

    let report = BackendBootReport {
        inmem_online,
        inbrowse_online: t_browse.join().unwrap_or(false),
        inagent_online: t_agent.join().unwrap_or(false),
        incu_online: t_cu.join().unwrap_or(false),
        mailpit_online: t_mail.join().unwrap_or(false),
    };
    crate::app::app_log_line(
        "svc.boot.summary",
        &format!(
            "inmem={} inagent={} inbrowse={} incu={} mailpit={}",
            report.inmem_online,
            report.inagent_online,
            report.inbrowse_online,
            report.incu_online,
            report.mailpit_online
        ),
    );
    report
}

/// Verified `incu :9189` HTTP helpers (`src-tauri/src/agents/incu_service.rs`).
pub fn incu_doctor() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::incu::doctor(), tok.as_deref())
}

pub fn incu_mode() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::incu::mode(), tok.as_deref())
}

pub fn incu_set_mode(payload: Value) -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::incu::mode(), payload, tok.as_deref())
}

pub fn incu_call(payload: Value) -> Result<Value, String> {
    let client = client_with_timeout(30_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::incu::call(), payload, tok.as_deref())
}

pub fn incu_stop() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::incu::stop(), serde_json::json!({}), tok.as_deref())
}

pub fn incu_telemetry() -> Result<Value, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::incu::telemetry(), tok.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies loopback port probe rejects invalid addresses and detects an active listener.
    /// Topic: tests
    #[test]
    fn loopback_port_probe_detects_bound_listener() {
        assert!(!loopback_port_is_listening("not-a-socket-addr"));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
        let addr = listener.local_addr().expect("local addr").to_string();
        assert!(loopback_port_is_listening(&addr));
        drop(listener);
    }
}
