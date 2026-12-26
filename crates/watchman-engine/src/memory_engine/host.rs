//! Local `inmem` / `inagent` binary discovery, health probes, and auto-start supervisor.

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde_json::Value;

use super::config::inmem_base_url;
use crate::{ServiceStatus, client_with_timeout, engine_api, get_json, read_owner_token};

pub(crate) fn probe_inmem(agent: &ureq::Agent, token: Option<&str>) -> ServiceStatus {
    let port = crate::inmem_port();
    let health_urls = [engine_api::memory::health(), format!("{}/health", inmem_base_url())];
    for url in health_urls {
        if let Ok(v) = get_json(agent, &url, token) {
            let version = v
                .get("version")
                .and_then(Value::as_str)
                .unwrap_or("live")
                .to_string();
            return ServiceStatus {
                name: "inmem",
                port,
                online: true,
                version,
                error: None,
            };
        }
    }
    ServiceStatus {
        name: "inmem",
        port,
        online: false,
        version: "offline".into(),
        error: Some(format!("inmem is not reachable on {}", crate::inmem_bind_addr())),
    }
}

pub(crate) fn probe_inagent(agent: &ureq::Agent, token: Option<&str>) -> ServiceStatus {
    let port = crate::inagent_port();
    let url = engine_api::inagent_health::health();
    match get_json(agent, &url, token) {
        Ok(v) => ServiceStatus {
            name: "inagent",
            port,
            online: true,
            version: v
                .get("version")
                .and_then(Value::as_str)
                .unwrap_or("live")
                .to_string(),
            error: None,
        },
        Err(_) => ServiceStatus {
            name: "inagent",
            port,
            online: false,
            version: "offline".into(),
            error: Some(format!("inagent is not reachable on {}", crate::inagent_bind_addr())),
        },
    }
}

fn env_override_keys(base_name: &str) -> &'static [&'static str] {
    match base_name {
        "inmem" => &["INMEM_BIN", "INCORD_ENGINE_BIN"],
        "inagent" => &["INAGENT_BIN"],
        "web-reader" | "inbrowse" => &["INBROWSE_BIN", "WATCHMAN_WEB_READER_BIN"],
        "incu" => &["INCU_BIN"],
        "incode" => &["INCODE_BIN"],
        "insi" => &["INSI_BIN"],
        "insbx" => &["INSBX_BIN"],
        "inveda" => &["INVEDA_BIN"],
        "mailpit" => &["MAILPIT_BIN"],
        _ => &[],
    }
}

/// Resolves a bundled/installed Incord sidecar binary in production priority order:
/// 1. Explicit environment variable override (`INMEM_BIN`, `INAGENT_BIN`, etc.)
/// 2. Beside `watchman` executable (`<exe_dir>/` and `<exe_dir>/binaries/`)
/// 3. User-installed `INCORD_HOME/bin`, `%LOCALAPPDATA%/Incord/bin`, and `~/.incord/bin`
/// 4. System `PATH`
pub fn find_local_binary(base_name: &str) -> Option<PathBuf> {
    for key in env_override_keys(base_name) {
        if let Ok(raw) = std::env::var(key) {
            let p = PathBuf::from(raw.trim());
            if p.is_file() {
                return Some(p);
            }
        }
    }

    #[cfg(windows)]
    let names: [String; 2] = [
        format!("{base_name}.exe"),
        format!("{base_name}-x86_64-pc-windows-msvc.exe"),
    ];
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    let names: [String; 2] = [
        base_name.to_string(),
        format!("{base_name}-aarch64-apple-darwin"),
    ];
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    let names: [String; 2] = [
        base_name.to_string(),
        format!("{base_name}-x86_64-apple-darwin"),
    ];
    #[cfg(all(unix, not(target_os = "macos")))]
    let names: [String; 2] = [
        base_name.to_string(),
        format!("{base_name}-x86_64-unknown-linux-gnu"),
    ];

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        search_dirs.push(dir.to_path_buf());
        search_dirs.push(dir.join("binaries"));
    }
    if let Ok(incord_home) = std::env::var("INCORD_HOME")
        && !incord_home.trim().is_empty()
    {
        search_dirs.push(PathBuf::from(incord_home.trim()).join("bin"));
    }
    if let Some(local_app) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        search_dirs.push(local_app.join("Incord").join("bin"));
        search_dirs.push(local_app.join("Incord"));
    }
    if let Some(home) = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
    {
        search_dirs.push(home.join(".incord").join("bin"));
        search_dirs.push(home.join(".local").join("bin"));
    }

    for dir in &search_dirs {
        for name in &names {
            let p = dir.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in &names {
                let p = dir.join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }

    None
}

fn apply_hidden_flags(cmd: &mut Command, _detached: bool) {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // NEVER combine DETACHED_PROCESS (0x0000_0008) with CREATE_NO_WINDOW (0x0800_0000):
        // on Windows 11 with Windows Terminal as default, combining them causes Windows to pop
        // open visible translucent terminal windows for the process and its child commands!
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

pub fn start_inmem_service() -> Result<String, String> {
    let bin = find_local_binary("inmem")
        .ok_or_else(|| "inmem binary not found in Watchman binaries or PATH".to_string())?;
    let cfg = super::setup_sources::write_setup_sources()?;
    let _ = super::setup_sources::ensure_default_incode_api_models();
    let _ = fs::create_dir_all(&cfg.incord_home);

    if !cfg.incord_home.join("memory-config.toml").is_file() {
        let mut inst = Command::new(&bin);
        inst.args(&cfg.commands.install);
        for (k, v) in &cfg.env {
            inst.env(k, v);
        }
        apply_hidden_flags(&mut inst, false);
        let _ = inst.status();
    }

    let mut cmd = Command::new(&bin);
    cmd.args(&cfg.commands.serve);
    for (k, v) in &cfg.env {
        cmd.env(k, v);
    }
    apply_hidden_flags(&mut cmd, true);
    cmd.stderr(Stdio::piped());
    crate::app::app_log_line("svc.inmem.start", &format!("bin={}", bin.display()));
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start inmem: {e}"))?;
    let pid = child.id();
    crate::app::reaper::enroll_managed_child(&child);
    crate::app::attach_child_log_pipes("inmem", &mut child);
    crate::app::start_external_log_tailer("inmem.log", cfg.log_file.clone());
    crate::app::app_log_line("svc.inmem.spawned", &format!("pid={pid}"));
    Ok(bin.display().to_string())
}

static INMEM_SETUP_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
static SETUP_DISPATCHED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Runs `inmem setup --json --claude-default mod` synchronously (used by headless CLI commands
/// such as `watchman-cli setup` and `watchman-cli install-connectors --sync` so setup completes
/// before the CLI exits). Serialized via `INMEM_SETUP_LOCK` so it never races a background setup.
pub fn run_inmem_setup_sync() -> Result<(), String> {
    SETUP_DISPATCHED.store(true, std::sync::atomic::Ordering::Release);
    let _guard = INMEM_SETUP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let bin = find_local_binary("inmem")
        .ok_or_else(|| "inmem binary not found in Watchman binaries or PATH".to_string())?;
    let cfg = super::setup_sources::write_setup_sources()?;
    execute_inmem_setup(&bin, &cfg.commands.setup, &cfg.env)
}

fn execute_inmem_setup(
    bin: &std::path::Path,
    setup_args: &[String],
    env: &[(String, String)],
) -> Result<(), String> {
    crate::app::app_log_line("svc.inmem.setup.start", &format!("bin={}", bin.display()));
    let mut cmd = Command::new(bin);
    cmd.args(setup_args);
    for (k, v) in env {
        cmd.env(k, v);
    }
    apply_hidden_flags(&mut cmd, false);
    let status = cmd
        .status()
        .map_err(|e| format!("Failed spawning `{}` setup: {e}", bin.display()))?;
    crate::app::app_log_line(
        "svc.inmem.setup.done",
        &format!("status={:?}", status.code()),
    );
    if !status.success() {
        return Err(format!(
            "`inmem setup` exited with status {:?}",
            status.code()
        ));
    }
    sync_isolated_agy_profile_hooks();
    let _ = crate::providers::sync_incode_keys_to_engine();
    let _ = super::setup_sources::trigger_inmem_models_replan();
    Ok(())
}

/// Runs `inmem setup --json --claude-default mod` in a background thread (once per app boot)
/// so pre-install backups are saved to `~/.incord/pre-install-backup/` and ALL installed agent
/// CLIs (Claude, Codex, Antigravity/agy, Cursor, Windsurf, VS Code, Copilot, OpenCode, Hermes)
/// are wired simultaneously — identical to a fresh production Watchman installation.
pub fn run_inmem_setup_background() {
    use std::sync::atomic::Ordering;
    if SETUP_DISPATCHED.swap(true, Ordering::AcqRel) {
        return;
    }
    let Some(bin) = find_local_binary("inmem") else {
        SETUP_DISPATCHED.store(false, Ordering::Release);
        return;
    };
    let Ok(cfg) = super::setup_sources::write_setup_sources() else {
        SETUP_DISPATCHED.store(false, Ordering::Release);
        return;
    };
    std::thread::spawn(move || {
        let _guard = INMEM_SETUP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = execute_inmem_setup(&bin, &cfg.commands.setup, &cfg.env);
    });
}

fn sync_isolated_agy_profile_hooks() {
    let Some(host_home) = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from)
    else {
        return;
    };
    let host_hooks = host_home
        .join(".gemini")
        .join("antigravity-cli")
        .join("hooks.json");
    if !host_hooks.is_file() {
        return;
    }
    let Some(data_dir) = crate::providers::watchman_data_dir() else {
        return;
    };
    let agy_root = data_dir.join("provider-accounts").join("antigravity");
    let Ok(entries) = std::fs::read_dir(&agy_root) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let target_dir = p.join(".gemini").join("antigravity-cli");
        if std::fs::create_dir_all(&target_dir).is_ok() {
            let _ = std::fs::copy(&host_hooks, target_dir.join("hooks.json"));
        }
    }
}

/// Cleanly stops `inmem` using `inmem stop --wait-secs 25`, rewrites `~/.incord/setup-sources.json`,
/// restarts `inmem` with all 14 environment variables (including `MEMORY_P2P_ENABLED=1`), and
/// triggers model download/replan.
pub fn restart_inmem_engine() -> Result<(), String> {
    let bin = find_local_binary("inmem")
        .ok_or_else(|| "inmem binary not found in Watchman binaries or PATH".to_string())?;
    let cfg = super::setup_sources::write_setup_sources()?;
    let _ = super::setup_sources::ensure_default_incode_api_models();

    let mut stop_cmd = Command::new(&bin);
    stop_cmd.args(&cfg.commands.stop);
    for (k, v) in &cfg.env {
        stop_cmd.env(k, v);
    }
    apply_hidden_flags(&mut stop_cmd, false);
    let _ = stop_cmd.status();

    let client = client_with_timeout(450);
    let tok = read_owner_token();
    for _ in 0..20 {
        if !probe_inmem(&client, tok.as_deref()).online {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
    }

    start_inmem_service()?;
    for _ in 0..30 {
        std::thread::sleep(Duration::from_millis(400));
        if probe_inmem(&client, tok.as_deref()).online {
            let _ = super::setup_sources::trigger_inmem_models_replan();
            return Ok(());
        }
    }
    Err("inmem restarted but did not answer health check in time".into())
}

pub fn ensure_inmem_running() -> bool {
    if let Ok(cfg) = super::setup_sources::write_setup_sources() {
        crate::app::start_external_log_tailer("inmem.log", cfg.log_file);
    }
    let _ = super::setup_sources::ensure_default_incode_api_models();
    let client = client_with_timeout(500);
    let tok = read_owner_token();
    const INMEM_IMAGES: &[&str] = &[
        "inmem.exe",
        "inmem-x86_64-pc-windows-msvc.exe",
        "incord-memory-service.exe",
    ];
    if probe_inmem(&client, tok.as_deref()).online {
        // If `inmem` is already a managed child inside THIS Watchman process tree, keep it!
        // If it is a detached/orphaned `inmem` from an older Watchman launch (outside our
        // process tree) AND we have our bundled binary beside `watchman.exe`, gracefully stop
        // the detached daemon (`inmem stop`) and respawn it directly inside Watchman so all
        // sub-apps stay grouped under Watchman in Task Manager and close/relaunch together.
        let owned_by_us = crate::app::reaper::has_managed_child_named(INMEM_IMAGES);
        if owned_by_us || find_local_binary("inmem").is_none() {
            run_inmem_setup_background();
            return true;
        }
        if let Some(bin) = find_local_binary("inmem")
            && let Ok(cfg) = super::setup_sources::load_engine_config()
        {
            let mut stop_cmd = Command::new(&bin);
            stop_cmd.args(&cfg.commands.stop);
            for (k, v) in &cfg.env {
                stop_cmd.env(k, v);
            }
            apply_hidden_flags(&mut stop_cmd, false);
            let _ = stop_cmd.status();
        }
        for _ in 0..16 {
            if !probe_inmem(&client, tok.as_deref()).online {
                break;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        if probe_inmem(&client, tok.as_deref()).online {
            let _ = crate::app::reaper::terminate_orphaned_subapps(INMEM_IMAGES);
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    if start_inmem_service().is_err() {
        return probe_inmem(&client, tok.as_deref()).online;
    }
    for _ in 0..30 {
        std::thread::sleep(Duration::from_millis(400));
        if probe_inmem(&client, tok.as_deref()).online {
            run_inmem_setup_background();
            return true;
        }
    }
    false
}
