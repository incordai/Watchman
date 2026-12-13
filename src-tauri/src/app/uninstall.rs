// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Clean disconnect & uninstall helper for Watchman across Windows, macOS, and Linux.
//!
//! Used by:
//! - `watchman-cli uninstall [--restore-originals] [--remove-data] [--dry-run]`
//! - Settings › General › About › Disconnect & Uninstall (`watchman_disconnect_and_uninstall`)
//! - Linux `.deb`/`.rpm` `prerm.sh` and Windows WiX/NSIS uninstall hooks.
//!
//! Order matters:
//! 1. Stop `inagent` so no personal-assistant sidecar keeps talking to `inmem`.
//! 2. Remove Watchman's login autostart entry.
//! 3. Stop, disable, and delete the OS supervisor for `inmem` (Task Scheduler /
//!    LaunchAgent / systemd user unit) BEFORE stopping `inmem`, so the OS does
//!    not respawn the engine mid-unsetup.
//! 4. Run `inmem unsetup --force-stop` (plus `--restore-originals` when asked)
//!    to disconnect every coding agent (Codex, Claude, Antigravity, Cursor,
//!    Windsurf, Copilot, OpenCode, Hermes, etc.) and restore git `core.hooksPath`
//!    in every tracked repository.
//! 5. On Windows, remove Watchman's folder from the user's `PATH`.
//! 6. Keep `~/.incord/data` by default, deleting it only when `remove_data` is true.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UninstallOptions {
    pub restore_originals: bool,
    pub remove_data: bool,
    pub dry_run: bool,
    #[serde(skip)]
    pub engine_bin: Option<PathBuf>,
    #[serde(skip)]
    pub home_dir: Option<PathBuf>,
    #[serde(skip)]
    pub install_dir: Option<PathBuf>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UninstallStep {
    pub id: String,
    pub label: String,
    pub status: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UninstallReport {
    pub ok: bool,
    pub dry_run: bool,
    pub restore_originals: bool,
    pub remove_data: bool,
    pub steps: Vec<UninstallStep>,
    pub next_step: String,
}

fn step(id: &str, label: &str, status: &str, detail: impl Into<String>) -> UninstallStep {
    UninstallStep {
        id: id.into(),
        label: label.into(),
        status: status.into(),
        detail: detail.into(),
    }
}

fn run_quiet(program: &str, args: &[&str]) -> Result<std::process::Output, String> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    crate::hide_window_console(&mut cmd);
    cmd.output().map_err(|e| format!("{program}: {e}"))
}

fn resolve_home(opts: &UninstallOptions) -> Option<PathBuf> {
    opts.home_dir
        .clone()
        .or_else(|| crate::dirs_home().map(PathBuf::from))
}

fn resolve_incord_home(home: Option<&Path>) -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os("INCORD_HOME").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(custom));
    }
    home.map(|h| h.join(".incord"))
}

fn engine_file_name() -> &'static str {
    if cfg!(windows) {
        "inmem.exe"
    } else {
        "inmem"
    }
}

pub(crate) fn locate_inmem(opts: &UninstallOptions, incord_home: Option<&Path>) -> Option<PathBuf> {
    if let Some(explicit) = &opts.engine_bin {
        if explicit.is_file() {
            return Some(explicit.clone());
        }
        return None;
    }

    let name = engine_file_name();
    if let Some(dir) = opts.install_dir.as_deref() {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if let Some(incord) = incord_home {
        for sub in [incord.join(name), incord.join("bin").join(name)] {
            if sub.is_file() {
                return Some(sub);
            }
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub(crate) fn build_inmem_unsetup_args(
    opts: &UninstallOptions,
    supports_force_stop: bool,
    supports_restore_originals: bool,
) -> Vec<String> {
    let mut args = vec!["unsetup".to_string(), "--json".to_string()];
    if supports_force_stop {
        args.push("--force-stop".to_string());
    }
    if opts.restore_originals && supports_restore_originals {
        args.push("--restore-originals".to_string());
    }
    if opts.dry_run {
        args.push("--dry-run".to_string());
    }
    args
}

fn probe_unsetup_flags(inmem: &Path) -> (bool, bool, bool) {
    let mut cmd = Command::new(inmem);
    cmd.args(["unsetup", "--help"]);
    crate::hide_window_console(&mut cmd);
    let Ok(out) = cmd.output() else {
        return (false, false, false);
    };
    if !out.status.success() {
        return (false, false, false);
    }
    let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    (
        true,
        text.contains("--force-stop"),
        text.contains("--restore-originals"),
    )
}

fn stop_inagent_step(dry_run: bool) -> UninstallStep {
    if dry_run {
        return step(
            "stop_inagent",
            "Stop assistant sidecar",
            "dry_run",
            "Would stop running inagent process if active.",
        );
    }
    #[cfg(windows)]
    {
        let _ = run_quiet("taskkill", &["/F", "/IM", "inagent.exe"]);
    }
    #[cfg(not(windows))]
    {
        let _ = run_quiet("pkill", &["-x", "inagent"]);
    }
    step(
        "stop_inagent",
        "Stop assistant sidecar",
        "ok",
        "Stopped inagent (or it was not running).",
    )
}

fn disable_autostart_step(dry_run: bool) -> UninstallStep {
    if dry_run {
        return step(
            "autostart",
            "Remove login autostart",
            "dry_run",
            "Would remove Watchman's login autostart entry.",
        );
    }
    match crate::autostart::autostart_set(false) {
        Ok(()) => step(
            "autostart",
            "Remove login autostart",
            "ok",
            "Removed Watchman login autostart entry.",
        ),
        Err(e) => step("autostart", "Remove login autostart", "error", e),
    }
}

pub(crate) fn supervisor_cleanup_targets(home: &Path, incord_home: &Path) -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        let _ = home;
        vec![
            incord_home.join("start-inmem.vbs"),
            incord_home.join("start-inmem.cmd"),
            incord_home.join("inmem-task.xml"),
            incord_home.join("start-memory.vbs"),
            incord_home.join("start-memory.cmd"),
            incord_home.join("incord-memory-task.xml"),
        ]
    }
    #[cfg(target_os = "macos")]
    {
        let _ = incord_home;
        let agents = home.join("Library/LaunchAgents");
        vec![
            agents.join("ai.incord.inmem.plist"),
            agents.join("ai.incord.memory.plist"),
            agents.join("ai.incord.watchman.plist"),
            agents.join("ai.incord.inagent.plist"),
        ]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = incord_home;
        let xdg = std::env::var_os("XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"));
        vec![
            home.join(".config/systemd/user/inmem.service"),
            home.join(".config/systemd/user/incord-memory.service"),
            xdg.join("autostart/ai.incord.watchman.desktop"),
        ]
    }
}

fn remove_supervisor_step(
    home: Option<&Path>,
    incord_home: Option<&Path>,
    dry_run: bool,
) -> UninstallStep {
    let files = match (home, incord_home) {
        (Some(h), Some(ih)) => supervisor_cleanup_targets(h, ih),
        _ => Vec::new(),
    };
    if dry_run {
        return step(
            "supervisor",
            "Remove background service",
            "dry_run",
            format!(
                "Would stop and remove OS background service entries ({} file target(s)).",
                files.len()
            ),
        );
    }

    #[cfg(windows)]
    {
        for task in ["Inmem", "Incord Memory"] {
            let _ = run_quiet("schtasks", &["/End", "/TN", task]);
            let _ = run_quiet("schtasks", &["/Change", "/TN", task, "/DISABLE"]);
            let _ = run_quiet("schtasks", &["/Delete", "/TN", task, "/F"]);
        }
    }
    #[cfg(target_os = "macos")]
    {
        // SAFETY: getuid has no preconditions and cannot fail.
        let uid = unsafe { libc::getuid() };
        for label in [
            "ai.incord.inmem",
            "ai.incord.memory",
            "ai.incord.watchman",
            "ai.incord.inagent",
        ] {
            let domain = format!("gui/{uid}/{label}");
            let _ = run_quiet("launchctl", &["bootout", &domain]);
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = run_quiet(
            "systemctl",
            &["--user", "disable", "--now", "inmem.service"],
        );
        let _ = run_quiet(
            "systemctl",
            &["--user", "disable", "--now", "incord-memory.service"],
        );
    }

    let mut removed = 0usize;
    let mut errors = Vec::new();
    for file in &files {
        match std::fs::remove_file(file) {
            Ok(()) => removed += 1,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => errors.push(format!("{}: {e}", file.display())),
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = run_quiet("systemctl", &["--user", "daemon-reload"]);
    }

    if errors.is_empty() {
        step(
            "supervisor",
            "Remove background service",
            "ok",
            format!("Removed OS background services and {removed} launcher/unit file(s)."),
        )
    } else {
        step(
            "supervisor",
            "Remove background service",
            "error",
            errors.join("; "),
        )
    }
}

fn summarize_unsetup_json(stdout: &str, restore_originals: bool, dry_run: bool) -> Option<String> {
    let mut changed = 0usize;
    let mut errors = 0usize;
    let mut parsed_any = false;
    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if let Some(err) = val.get("error").and_then(Value::as_str) {
            return Some(err.to_string());
        }
        if let Some(outcome) = val.get("outcome") {
            parsed_any = true;
            if outcome.as_object().and_then(|o| o.get("failed")).is_some() {
                errors += 1;
            } else {
                changed += 1;
            }
        }
    }
    if !parsed_any {
        return None;
    }
    let mode = if restore_originals {
        "restoring untouched pre-install originals"
    } else {
        "stripping Incord hooks/MCP/rules"
    };
    let verb = if dry_run { "Previewed" } else { "Completed" };
    Some(format!(
        "{verb} agent & git hook cleanup ({mode}): {changed} item(s) updated, {errors} error(s)."
    ))
}

fn run_inmem_unsetup_step(opts: &UninstallOptions, incord_home: Option<&Path>) -> UninstallStep {
    let Some(inmem) = locate_inmem(opts, incord_home) else {
        return if opts.dry_run {
            step(
                "inmem_unsetup",
                "Disconnect coding agents & git hooks",
                "dry_run",
                "Would run inmem unsetup --force-stop (inmem binary not found in this environment).",
            )
        } else {
            step(
                "inmem_unsetup",
                "Disconnect coding agents & git hooks",
                "skipped",
                "inmem binary was not found beside Watchman or on PATH.",
            )
        };
    };

    let (known, supports_force_stop, supports_restore_originals) = probe_unsetup_flags(&inmem);
    if !known {
        return step(
            "inmem_unsetup",
            "Disconnect coding agents & git hooks",
            "error",
            format!(
                "{} does not support `unsetup`; update inmem or remove hooks manually.",
                inmem.display()
            ),
        );
    }

    if !opts.dry_run && !supports_force_stop {
        let mut stop_cmd = Command::new(&inmem);
        stop_cmd.args(["stop", "--wait-secs", "8"]);
        crate::hide_window_console(&mut stop_cmd);
        let _ = stop_cmd.output();
    }

    let args = build_inmem_unsetup_args(opts, supports_force_stop, supports_restore_originals);
    let mut cmd = Command::new(&inmem);
    cmd.args(&args);
    crate::hide_window_console(&mut cmd);
    let out = match cmd.output() {
        Ok(o) => o,
        Err(e) => {
            return step(
                "inmem_unsetup",
                "Disconnect coding agents & git hooks",
                "error",
                format!("Failed to run {}: {e}", inmem.display()),
            );
        }
    };

    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let summary = summarize_unsetup_json(&stdout, opts.restore_originals, opts.dry_run);

    if out.status.success() {
        let status = if opts.dry_run { "dry_run" } else { "ok" };
        let detail = summary.unwrap_or_else(|| {
            if !stdout.is_empty() {
                stdout
            } else {
                "Disconnected coding agents and restored tracked git hooks.".to_string()
            }
        });
        step(
            "inmem_unsetup",
            "Disconnect coding agents & git hooks",
            status,
            detail,
        )
    } else {
        let detail = summary.unwrap_or_else(|| {
            if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("inmem unsetup exited with {}", out.status)
            }
        });
        step(
            "inmem_unsetup",
            "Disconnect coding agents & git hooks",
            "error",
            detail,
        )
    }
}

fn remove_user_path_step(opts: &UninstallOptions) -> UninstallStep {
    #[cfg(windows)]
    {
        let dir = opts.install_dir.clone().or_else(|| {
            std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(Path::to_path_buf))
        });
        let Some(dir) = dir else {
            return step(
                "user_path",
                "Remove CLI from PATH",
                "skipped",
                "Could not determine Watchman install folder.",
            );
        };
        if opts.dry_run {
            return step(
                "user_path",
                "Remove CLI from PATH",
                "dry_run",
                format!("Would remove {} from your user PATH.", dir.display()),
            );
        }
        match crate::runtime::user_path::apply(crate::runtime::user_path::Change::Remove, &dir) {
            Ok(msg) => step("user_path", "Remove CLI from PATH", "ok", msg),
            Err(err) => step("user_path", "Remove CLI from PATH", "error", err),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = opts;
        step(
            "user_path",
            "Remove CLI from PATH",
            "skipped",
            "PATH is managed by your shell profile on this platform.",
        )
    }
}

fn memory_data_step(incord_home: Option<&Path>, opts: &UninstallOptions) -> UninstallStep {
    let Some(incord_home) = incord_home else {
        return step(
            "memory_data",
            "Local memory database",
            "skipped",
            "Could not locate ~/.incord directory.",
        );
    };
    let data_dir = incord_home.join("data");
    if !opts.remove_data {
        return step(
            "memory_data",
            "Local memory database",
            "skipped",
            format!("Kept your local memory data at {}.", data_dir.display()),
        );
    }
    if opts.dry_run {
        return step(
            "memory_data",
            "Local memory database",
            "dry_run",
            format!("Would delete local memory data at {}.", data_dir.display()),
        );
    }
    if !data_dir.exists() {
        return step(
            "memory_data",
            "Local memory database",
            "ok",
            format!(
                "No local memory data directory found at {}.",
                data_dir.display()
            ),
        );
    }
    match std::fs::remove_dir_all(&data_dir) {
        Ok(()) => step(
            "memory_data",
            "Local memory database",
            "ok",
            format!("Deleted local memory data at {}.", data_dir.display()),
        ),
        Err(e) => step(
            "memory_data",
            "Local memory database",
            "error",
            format!("Could not delete {}: {e}", data_dir.display()),
        ),
    }
}

fn platform_next_step() -> String {
    #[cfg(target_os = "macos")]
    {
        "All coding agents and background services are disconnected. Quit Watchman and drag Watchman.app to Trash to finish uninstalling.".into()
    }
    #[cfg(windows)]
    {
        "All coding agents and background services are disconnected. You can now remove Watchman from Windows Installed Apps.".into()
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        "All coding agents and background services are disconnected. You can now remove the Watchman package or AppImage.".into()
    }
}

/// Disconnect coding agents, restore git hooks, stop background services, and
/// optionally remove `~/.incord/data`.
pub fn run_uninstall(opts: UninstallOptions) -> UninstallReport {
    let home = resolve_home(&opts);
    let incord_home = resolve_incord_home(home.as_deref());

    let steps = vec![
        stop_inagent_step(opts.dry_run),
        disable_autostart_step(opts.dry_run),
        remove_supervisor_step(home.as_deref(), incord_home.as_deref(), opts.dry_run),
        run_inmem_unsetup_step(&opts, incord_home.as_deref()),
        remove_user_path_step(&opts),
        memory_data_step(incord_home.as_deref(), &opts),
    ];

    let ok = steps.iter().all(|s| s.status != "error");
    UninstallReport {
        ok,
        dry_run: opts.dry_run,
        restore_originals: opts.restore_originals,
        remove_data: opts.remove_data,
        steps,
        next_step: platform_next_step(),
    }
}

#[tauri::command]
pub async fn watchman_disconnect_and_uninstall(
    restore_originals: bool,
    remove_data: bool,
    dry_run: Option<bool>,
) -> Result<UninstallReport, String> {
    let opts = UninstallOptions {
        restore_originals,
        remove_data,
        dry_run: dry_run.unwrap_or(false),
        ..Default::default()
    };
    tokio::task::spawn_blocking(move || run_uninstall(opts))
        .await
        .map_err(|e| format!("uninstall task failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_unsetup_args_matching_engine_capabilities() {
        let opts = UninstallOptions {
            restore_originals: true,
            remove_data: false,
            dry_run: true,
            ..Default::default()
        };
        assert_eq!(
            build_inmem_unsetup_args(&opts, true, true),
            vec![
                "unsetup",
                "--json",
                "--force-stop",
                "--restore-originals",
                "--dry-run"
            ]
        );
        assert_eq!(
            build_inmem_unsetup_args(&opts, false, false),
            vec!["unsetup", "--json", "--dry-run"]
        );
    }

    #[test]
    fn summarizes_unsetup_json_counts() {
        let raw = concat!(
            r#"{"what":"codex config","path":"/u/.codex/config.toml","outcome":"removed"}"#,
            "\n",
            r#"{"what":"project git core.hooksPath","path":"/repo","outcome":{"failed":"denied"}}"#
        );
        let text = summarize_unsetup_json(raw, true, false).expect("valid ndjson summary");
        assert!(text.contains("restoring untouched pre-install originals"));
        assert!(text.contains("1 item(s) updated, 1 error(s)"));

        let running_err = r#"{"error":"the engine is running","exit":2}"#;
        assert_eq!(
            summarize_unsetup_json(running_err, false, false).as_deref(),
            Some("the engine is running")
        );
    }

    #[test]
    fn dry_run_leaves_host_and_data_untouched() {
        let dir = crate::test_dir::TestDir::new("uninstall-dry-run");
        let fake_home = dir.join("home");
        let fake_data = fake_home.join(".incord/data");
        std::fs::create_dir_all(&fake_data).unwrap();
        std::fs::write(fake_data.join("keep.txt"), "memory").unwrap();

        let report = run_uninstall(UninstallOptions {
            restore_originals: true,
            remove_data: true,
            dry_run: true,
            engine_bin: Some(dir.join("missing-inmem")),
            home_dir: Some(fake_home.clone()),
            install_dir: Some(dir.to_path_buf()),
        });

        assert!(report.ok);
        assert!(report.dry_run);
        assert!(fake_data.join("keep.txt").is_file());
        assert_eq!(report.steps.len(), 6);
        assert!(report
            .steps
            .iter()
            .any(|s| s.id == "inmem_unsetup" && s.status == "dry_run"));
        assert!(report
            .steps
            .iter()
            .any(|s| s.id == "memory_data" && s.status == "dry_run"));
    }

    #[test]
    fn memory_data_step_preserves_by_default_and_deletes_only_when_opted_in() {
        let dir = crate::test_dir::TestDir::new("uninstall-data");
        let incord_home = dir.join(".incord");
        let data = incord_home.join("data");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("db.sqlite"), "x").unwrap();

        let keep = memory_data_step(
            Some(&incord_home),
            &UninstallOptions {
                remove_data: false,
                ..Default::default()
            },
        );
        assert_eq!(keep.status, "skipped");
        assert!(data.join("db.sqlite").is_file());

        let del = memory_data_step(
            Some(&incord_home),
            &UninstallOptions {
                remove_data: true,
                ..Default::default()
            },
        );
        assert_eq!(del.status, "ok");
        assert!(!data.exists());
    }
}
