// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The plugin library (Settings › Plugins): Claude Code plugins from
//! Anthropic's official marketplace, `claude-plugins-official`, and nothing
//! else (the owner, 2026-10-27: "all official only"; the whole marketplace,
//! partner plugins included and marked as such).
//!
//! Watchman installs nothing itself: it drives Claude Code's own CLI,
//! `claude plugin list --json --available` and `claude plugin
//! install|uninstall|enable|disable|update <name>@claude-plugins-official`,
//! found as every Claude session finds it (`harness.rs` resolve_claude) and run
//! with no shell (`harness.rs` exec_output). The window names a plugin and an
//! action; the arguments are built here from a fixed shape and a name that
//! must match `valid_name`, and the marketplace is pinned, so nothing the
//! window sends reaches the command line as written.
//!
//! The CLI's list has no author, category or homepage, so they are read from
//! the marketplace's own catalog Claude Code keeps on disk
//! (`<claude config>/plugins/marketplaces/claude-plugins-official/.claude-plugin/marketplace.json`),
//! read only; without it the list still shows.
//!
//! Claude Code has no read-only "is an update available" query, so updates are
//! one check over every installed official plugin, `claude_plugins_update`: the
//! CLI's `update --json` changes only a plugin that is behind and reports which
//! (the owner, 2026-10-27: no Update button on a plugin that has nothing newer).
//!
//! Every update run is followed by an integrity check of every installed
//! plugin, any marketplace and scope (`integrity.rs`): an update that leaves an
//! incomplete copy is reinstalled by itself, after a backup of
//! `installed_plugins.json`, and checked again (2026-10-28: "all should happen
//! auto"). The run happens without the owner — `claude_plugins_auto_update`,
//! due at launch and every `AUTO_EVERY`, asked on the app's background tick
//! (`src/app/hooks/useBackgroundTick.ts`) — and from the page's "Check for
//! updates". Its state goes to the page as `HEALTH_EVENT` and
//! `claude_plugins_health`.
//!
//! Called from the window: `claude_plugins_list`, `claude_plugin_action`,
//! `claude_plugins_update`, `claude_plugins_auto_update` and
//! `claude_plugins_health` (`src/features/plugins/model/pluginLibrary.ts`,
//! shown by `src/features/plugins/ui/PluginLibrary.tsx`).

mod integrity;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter};

pub use integrity::PluginHealth;
use integrity::{check_and_repair, check_plugin, installed_records, Fixer, InstalledRecord};

const MARKETPLACE: &str = "claude-plugins-official";
const LIST_TIMEOUT: Duration = Duration::from_secs(60);
/// An install clones a partner's repository, so it gets longer than a list.
const ACTION_TIMEOUT: Duration = Duration::from_secs(300);
const ACTIONS: &[&str] = &["install", "uninstall", "enable", "disable"];
/// How often plugins are updated and checked without the owner, after the
/// first run at launch.
const AUTO_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// Sent with every `PluginHealth` list while a check or repair runs.
const HEALTH_EVENT: &str = "claude-plugins-health";
/// Copies of `installed_plugins.json` kept from before repairs; older ones go.
const BACKUPS_KEPT: usize = 10;
const BACKUP_PREFIX: &str = "installed_plugins.json.bak-";

/// One plugin of the official marketplace, as the library shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficialPlugin {
    pub name: String,
    pub description: String,
    pub version: Option<String>,
    pub install_count: Option<u64>,
    pub author: Option<String>,
    pub category: Option<String>,
    pub homepage: Option<String>,
    /// Where a partner's plugin installs from; `None` when it lives in
    /// Anthropic's marketplace repository itself.
    pub partner_repo: Option<String>,
    pub installed: bool,
    pub enabled: bool,
}

/// A plugin name: lowercase letters, digits and dashes, starting with a letter
/// or digit, at most 64 long. Every one of the marketplace's 315 fits.
fn valid_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit())
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

/// The arguments for `action` on `name`, or why there are none.
fn action_args(name: &str, action: &str) -> Result<Vec<String>, String> {
    if !valid_name(name) {
        return Err("That is not a plugin name.".into());
    }
    if !ACTIONS.contains(&action) {
        return Err(format!("Unknown plugin action: {action}"));
    }
    Ok(vec![
        "plugin".into(),
        action.into(),
        format!("{name}@{MARKETPLACE}"),
    ])
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_string)
}

/// A partner plugin's repository: a catalog `source` that is an object (`url`
/// or `repo`). A path string is Anthropic's own repository.
fn partner_repo(source: Option<&Value>) -> Option<String> {
    let source = source?.as_object()?;
    source
        .get("url")
        .or_else(|| source.get("repo"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

/// `name@claude-plugins-official` → `name`; anything else → `None`.
fn official_name(id: &str) -> Option<&str> {
    id.strip_suffix(&format!("@{MARKETPLACE}"))
}

fn blank(name: &str) -> OfficialPlugin {
    OfficialPlugin {
        name: name.to_string(),
        description: String::new(),
        version: None,
        install_count: None,
        author: None,
        category: None,
        homepage: None,
        partner_repo: None,
        installed: false,
        enabled: false,
    }
}

/// The library's list: the CLI's `list` (installed and available, every
/// marketplace) kept to the official one, with author, category and homepage
/// from the marketplace's catalog when there is one. Sorted by name.
pub(crate) fn official_plugins(list: &Value, catalog: Option<&Value>) -> Vec<OfficialPlugin> {
    let mut plugins: BTreeMap<String, OfficialPlugin> = BTreeMap::new();

    if let Some(entries) = catalog
        .and_then(|c| c.get("plugins"))
        .and_then(Value::as_array)
    {
        for entry in entries {
            let Some(name) = text(entry, "name").filter(|n| valid_name(n)) else {
                continue;
            };
            let plugin = plugins.entry(name.clone()).or_insert_with(|| blank(&name));
            plugin.description = text(entry, "description").unwrap_or_default();
            plugin.author = entry.get("author").and_then(|a| text(a, "name"));
            plugin.category = text(entry, "category");
            plugin.homepage = text(entry, "homepage");
            plugin.partner_repo = partner_repo(entry.get("source"));
        }
    }

    for entry in list
        .get("available")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(name) = text(entry, "pluginId")
            .as_deref()
            .and_then(official_name)
            .filter(|n| valid_name(n))
            .map(str::to_string)
        else {
            continue;
        };
        let plugin = plugins.entry(name.clone()).or_insert_with(|| blank(&name));
        if plugin.description.is_empty() {
            plugin.description = text(entry, "description").unwrap_or_default();
        }
        plugin.version = text(entry, "version");
        plugin.install_count = entry.get("installCount").and_then(Value::as_u64);
        if plugin.partner_repo.is_none() {
            plugin.partner_repo = partner_repo(entry.get("source"));
        }
    }

    for entry in list
        .get("installed")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(name) = text(entry, "id")
            .as_deref()
            .and_then(official_name)
            .filter(|n| valid_name(n))
            .map(str::to_string)
        else {
            continue;
        };
        let plugin = plugins.entry(name.clone()).or_insert_with(|| blank(&name));
        plugin.installed = true;
        plugin.enabled = entry
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if plugin.version.is_none() {
            plugin.version = text(entry, "version");
        }
    }

    plugins.into_values().collect()
}

fn claude() -> Result<PathBuf, String> {
    crate::harness::resolve_claude()
        .ok_or_else(|| "Claude Code is not installed, so its plugins cannot be managed.".into())
}

fn run(args: &[String], timeout: Duration) -> Result<String, String> {
    run_in(args, None, timeout)
}

/// `run` in `cwd`: a `project` or `local` install is changed from its project.
fn run_in(args: &[String], cwd: Option<&str>, timeout: Duration) -> Result<String, String> {
    let binary = claude()?;
    let output = crate::harness::exec_output(&binary.to_string_lossy(), args, cwd, timeout)?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    if output.status.success() {
        return Ok(stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let reason = if stderr.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    Err(if reason.is_empty() {
        format!("claude {} failed", args.join(" "))
    } else {
        reason.to_string()
    })
}

fn read_catalog() -> Option<Value> {
    let path = crate::agents_live::claude_config_dir()?
        .join("plugins")
        .join("marketplaces")
        .join(MARKETPLACE)
        .join(".claude-plugin")
        .join("marketplace.json");
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// Every official plugin, installed or not.
#[tauri::command(async)]
pub fn claude_plugins_list() -> Result<Vec<OfficialPlugin>, String> {
    let raw = run(
        &[
            "plugin".into(),
            "list".into(),
            "--json".into(),
            "--available".into(),
        ],
        LIST_TIMEOUT,
    )?;
    let list: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Claude Code's plugin list was unreadable: {e}"))?;
    Ok(official_plugins(&list, read_catalog().as_ref()))
}

/// Installs, uninstalls, enables or disables one official plugin.
#[tauri::command(async)]
pub fn claude_plugin_action(name: String, action: String) -> Result<(), String> {
    let args = action_args(&name, &action)?;
    // Not while an update or repair rewrites the same record.
    let _run = hold(&RUN);
    run(&args, ACTION_TIMEOUT).map(|_| ())
}

/// What one plugin's update did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateOutcome {
    Updated,
    UpToDate,
    Failed,
}

/// One installed plugin's result from `claude_plugins_update`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginUpdate {
    pub name: String,
    pub outcome: UpdateOutcome,
    pub old_version: Option<String>,
    pub new_version: Option<String>,
    /// The CLI's own sentence, or why the update failed.
    pub message: String,
}

/// The installed entries of a CLI list: `claude plugin list --json` prints a
/// bare array of them (Claude Code 2.1.312); with `--available`, an object
/// whose `installed` is that array.
fn installed_entries(list: &Value) -> impl Iterator<Item = &Value> {
    list.as_array()
        .or_else(|| list.get("installed").and_then(Value::as_array))
        .into_iter()
        .flatten()
}

/// The installed official plugins in `list` (`claude plugin list --json`), by name.
fn installed_official(list: &Value) -> Vec<String> {
    let mut names: Vec<String> = installed_entries(list)
        .filter_map(|entry| text(entry, "id"))
        .filter_map(|id| {
            official_name(&id)
                .filter(|n| valid_name(n))
                .map(str::to_string)
        })
        .collect();
    names.sort();
    names.dedup();
    names
}

/// Reads `claude plugin update --json`: one result line on stdout, whatever the
/// exit code. A plugin counts as updated only when the CLI says `ok` and the
/// version moved; `failure` is the stderr to report when there is no line.
fn update_result(name: &str, stdout: &str, failure: Option<&str>) -> PluginUpdate {
    let line = stdout.lines().rev().find_map(|line| {
        serde_json::from_str::<Value>(line.trim())
            .ok()
            .filter(Value::is_object)
    });
    let Some(line) = line else {
        let reason = failure
            .map(str::trim)
            .filter(|r| !r.is_empty())
            .unwrap_or("Claude Code gave no result");
        return PluginUpdate {
            name: name.to_string(),
            outcome: UpdateOutcome::Failed,
            old_version: None,
            new_version: None,
            message: reason.to_string(),
        };
    };
    let old_version = text(&line, "oldVersion");
    let new_version = text(&line, "newVersion");
    let outcome = if text(&line, "outcome").as_deref() != Some("ok") {
        UpdateOutcome::Failed
    } else if text(&line, "updateOutcome").as_deref() == Some("up_to_date")
        || old_version == new_version
    {
        UpdateOutcome::UpToDate
    } else {
        UpdateOutcome::Updated
    };
    PluginUpdate {
        name: name.to_string(),
        outcome,
        old_version,
        new_version,
        message: text(&line, "message").unwrap_or_default(),
    }
}

/// `claude plugin list --json`: every installed plugin, every scope.
fn installed_list() -> Result<Value, String> {
    let raw = run(
        &["plugin".into(), "list".into(), "--json".into()],
        LIST_TIMEOUT,
    )?;
    serde_json::from_str(&raw).map_err(|e| format!("Claude Code's plugin list was unreadable: {e}"))
}

/// The installs `list` says are turned off, by id, scope and project, so a
/// reinstall leaves them off.
fn disabled_installs(list: &Value) -> Vec<(String, String, Option<String>)> {
    installed_entries(list)
        .filter(|entry| entry.get("enabled").and_then(Value::as_bool) == Some(false))
        .filter_map(|entry| {
            Some((
                text(entry, "id")?,
                text(entry, "scope").unwrap_or_else(|| "user".into()),
                text(entry, "projectPath"),
            ))
        })
        .collect()
}

/// The CLI runs that reinstall `record` — uninstall (keeping the plugin's
/// data), install, and disable again when it was off — and the folder they run
/// in: the project's, for a `project` or `local` install. Only an id of two
/// plain names and a scope the CLI can install to get this far.
fn reinstall_plan(
    record: &InstalledRecord,
    disabled: bool,
) -> Result<(Option<String>, Vec<Vec<String>>), String> {
    let (name, marketplace) = record
        .id
        .rsplit_once('@')
        .filter(|(name, marketplace)| valid_name(name) && valid_name(marketplace))
        .ok_or_else(|| format!("{} is not a plugin id Watchman can reinstall.", record.id))?;
    let scope = record.scope.as_str();
    let cwd = match scope {
        "user" => None,
        "project" | "local" => Some(
            record
                .project_path
                .clone()
                .filter(|path| Path::new(path).is_dir())
                .ok_or_else(|| {
                    format!(
                        "The project it is installed in is gone: {}",
                        record.project_path.as_deref().unwrap_or("(none recorded)")
                    )
                })?,
        ),
        other => {
            return Err(format!(
                "Watchman can't reinstall a plugin installed in the {other} scope."
            ))
        }
    };
    let id = format!("{name}@{marketplace}");
    let id = id.as_str();
    let args = |words: &[&str]| words.iter().map(|w| w.to_string()).collect::<Vec<String>>();
    let mut runs = vec![
        args(&["plugin", "uninstall", id, "--scope", scope, "--keep-data"]),
        args(&["plugin", "install", id, "--scope", scope]),
    ];
    if disabled {
        runs.push(args(&["plugin", "disable", id, "--scope", scope]));
    }
    Ok((cwd, runs))
}

fn plugins_dir() -> Option<PathBuf> {
    Some(crate::agents_live::claude_config_dir()?.join("plugins"))
}

/// Claude Code's record of installed plugins, read fresh.
fn read_installed(plugins_dir: &Path) -> Vec<InstalledRecord> {
    std::fs::read(plugins_dir.join("installed_plugins.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .map(|file| installed_records(&file))
        .unwrap_or_default()
}

/// Copies `installed_plugins.json` next to itself, named with the time in
/// milliseconds, and keeps only the newest `BACKUPS_KEPT` copies.
fn backup_installed(plugins_dir: &Path, now_ms: u128) -> Result<PathBuf, String> {
    let source = plugins_dir.join("installed_plugins.json");
    let target = plugins_dir.join(format!("{BACKUP_PREFIX}{now_ms}"));
    std::fs::copy(&source, &target).map_err(|e| format!("{}: {e}", source.display()))?;
    let mut stamps: Vec<u128> = std::fs::read_dir(plugins_dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            entry
                .file_name()
                .to_str()?
                .strip_prefix(BACKUP_PREFIX)?
                .parse::<u128>()
                .ok()
        })
        .collect();
    stamps.sort_unstable();
    let excess = stamps.len().saturating_sub(BACKUPS_KEPT);
    for stamp in &stamps[..excess] {
        let _ = std::fs::remove_file(plugins_dir.join(format!("{BACKUP_PREFIX}{stamp}")));
    }
    Ok(target)
}

/// The integrity check's hands: Claude Code's record on disk, its CLI, and
/// the window that shows the result.
struct CliFixer<'a> {
    app: &'a AppHandle,
    plugins_dir: PathBuf,
    disabled: Vec<(String, String, Option<String>)>,
}

impl Fixer for CliFixer<'_> {
    fn check(&self, record: &InstalledRecord) -> Vec<String> {
        match read_installed(&self.plugins_dir)
            .into_iter()
            .find(|current| current.same_install(record))
        {
            Some(current) => check_plugin(&current.install_path),
            None => vec!["its install record".to_string()],
        }
    }

    fn backup(&mut self) -> Result<(), String> {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_millis();
        backup_installed(&self.plugins_dir, now_ms).map(|_| ())
    }

    fn reinstall(&mut self, record: &InstalledRecord) -> Result<(), String> {
        let disabled = self.disabled.iter().any(|(id, scope, project)| {
            *id == record.id && *scope == record.scope && *project == record.project_path
        });
        let (cwd, runs) = reinstall_plan(record, disabled)?;
        for (index, args) in runs.iter().enumerate() {
            match run_in(args, cwd.as_deref(), ACTION_TIMEOUT) {
                Ok(_) => {}
                // An uninstall the broken copy refuses still leaves the install to try.
                Err(_) if index == 0 => {}
                Err(reason) => return Err(reason),
            }
        }
        Ok(())
    }

    fn report(&mut self, health: &[PluginHealth]) {
        hold(&STATE).health = health.to_vec();
        let _ = self.app.emit(HEALTH_EVENT, health);
    }
}

/// When the last update run started, and what its check found.
struct Maintenance {
    last_started: Option<Instant>,
    health: Vec<PluginHealth>,
}

static STATE: Mutex<Maintenance> = Mutex::new(Maintenance {
    last_started: None,
    health: Vec::new(),
});
/// One update, repair or plugin action at a time: each rewrites Claude Code's
/// record of installed plugins.
static RUN: Mutex<()> = Mutex::new(());

fn hold<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// An automatic run is due at launch and `AUTO_EVERY` after the last one started.
fn due(last_started: Option<Instant>, now: Instant) -> bool {
    match last_started {
        None => true,
        Some(last) => now.saturating_duration_since(last) >= AUTO_EVERY,
    }
}

/// Whether the automatic run starts now: it is [`due`] and the engine is not wiring the agents.
/// Both use Claude Code's CLI, and the engine's pass installs Claude Code's default plugins: run
/// together on a first launch, this run's `claude plugin list` timed out (live 2026-11-15).
fn may_start(engine_busy: bool, last_started: Option<Instant>, now: Instant) -> bool {
    !engine_busy && due(last_started, now)
}

/// Updates every installed official plugin, then checks every installed
/// plugin and repairs the broken ones. A failed update does not stop the check.
fn maintain(app: &AppHandle) -> (Result<Vec<PluginUpdate>, String>, Vec<PluginHealth>) {
    // Inbrowse ships with Watchman and is on by default
    // (`inbrowse_plugin.rs`); a failure is logged AND shown on the Plugins page
    // (as a repair that failed, with its reason), and the upkeep goes on. It is
    // tried again at the next launch and six hours on, so the notice goes once the
    // plugin is set up.
    let mut notices = Vec::new();
    match installed_list() {
        Ok(list) => match crate::inbrowse_plugin::ensure(app, &list) {
            Ok(did) => crate::app_log::line("plugins.inbrowse", &did),
            Err(why) => {
                crate::app_log::line("plugins.inbrowse", &format!("not set up: {why}"));
                notices.push(not_set_up(&crate::inbrowse_plugin::id(), &why));
            }
        },
        Err(why) => {
            crate::app_log::line(
                "plugins.inbrowse",
                &format!("not set up: Claude Code's plugin list was not read: {why}"),
            );
        }
    }
    let list = installed_list();
    let updates = match &list {
        Ok(list) => claude().map(|binary| update_official(&binary, list)),
        Err(reason) => Err(reason.clone()),
    };
    let mut health = match plugins_dir() {
        Some(plugins_dir) => {
            let records = read_installed(&plugins_dir);
            let mut fixer = CliFixer {
                app,
                plugins_dir,
                disabled: list.as_ref().map(disabled_installs).unwrap_or_default(),
            };
            check_and_repair(&records, &mut fixer)
        }
        None => Vec::new(),
    };
    health.extend(notices);
    (updates, health)
}

/// A shipped plugin that could not be set up, in the Plugins page's own terms: a
/// repair that failed, with `why` in words.
pub(crate) fn not_set_up(id: &str, why: &str) -> PluginHealth {
    PluginHealth {
        id: id.to_string(),
        scope: "user".to_string(),
        project_path: None,
        status: integrity::HealthStatus::RepairFailed,
        missing: Vec::new(),
        reason: Some(why.to_string()),
    }
}

/// The page's "Check for updates": updates every installed official plugin
/// that has a newer version, then checks and repairs every installed plugin
/// (`claude_plugins_health` has the outcome), and reports each update.
#[tauri::command(async)]
pub fn claude_plugins_update(app: AppHandle) -> Result<Vec<PluginUpdate>, String> {
    let _run = hold(&RUN);
    hold(&STATE).last_started = Some(Instant::now());
    maintain(&app).0
}

/// What one run without the owner did.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoMaintenance {
    pub updates: Vec<PluginUpdate>,
    /// Why no update could run (Claude Code missing, its list unreadable).
    pub update_error: Option<String>,
    pub health: Vec<PluginHealth>,
}

/// The run without the owner, asked on the app's background tick: `None` at
/// once unless one is due (`due`) and none is running; otherwise updates,
/// checks and repairs, as "Check for updates" does.
#[tauri::command(async)]
pub fn claude_plugins_auto_update(app: AppHandle) -> Option<AutoMaintenance> {
    let _run = match RUN.try_lock() {
        Ok(guard) => guard,
        Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(TryLockError::WouldBlock) => return None,
    };
    {
        let mut state = hold(&STATE);
        let now = Instant::now();
        // Held back while the engine wires the agents, and not counted as started.
        if !may_start(
            crate::memory_engine::pass_running(&app),
            state.last_started,
            now,
        ) {
            return None;
        }
        state.last_started = Some(now);
    }
    let (updates, health) = maintain(&app);
    let (updates, update_error) = match updates {
        Ok(updates) => (updates, None),
        Err(reason) => (Vec::new(), Some(reason)),
    };
    Some(AutoMaintenance {
        updates,
        update_error,
        health,
    })
}

/// What the last check found, install by install (empty before the first).
#[tauri::command]
pub fn claude_plugins_health() -> Vec<PluginHealth> {
    hold(&STATE).health.clone()
}

/// Runs `claude plugin update` on each installed official plugin, one at a
/// time (each run rewrites Claude Code's record of installed plugins).
fn update_official(binary: &Path, list: &Value) -> Vec<PluginUpdate> {
    installed_official(list)
        .iter()
        .map(|name| {
            let args: Vec<String> = vec![
                "plugin".into(),
                "update".into(),
                format!("{name}@{MARKETPLACE}"),
                "--json".into(),
            ];
            match crate::harness::exec_output(
                &binary.to_string_lossy(),
                &args,
                None,
                ACTION_TIMEOUT,
            ) {
                Ok(output) => update_result(
                    name,
                    &String::from_utf8_lossy(&output.stdout),
                    Some(&String::from_utf8_lossy(&output.stderr)),
                ),
                Err(reason) => update_result(name, "", Some(&reason)),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_plain_plugin_names_reach_the_command_line() {
        assert!(valid_name("agent-sdk-dev"));
        assert!(valid_name("42crunch-api-security-testing"));
        for bad in [
            "",
            "-x",
            "Agent",
            "a b",
            "a;rm",
            "a@other",
            "../x",
            &"a".repeat(65),
        ] {
            assert!(!valid_name(bad), "{bad:?} must be refused");
        }
    }

    #[test]
    fn an_action_pins_the_official_marketplace() {
        assert_eq!(
            action_args("security-guidance", "install").unwrap(),
            [
                "plugin",
                "install",
                "security-guidance@claude-plugins-official"
            ]
        );
        assert!(action_args("security-guidance", "marketplace").is_err());
        assert!(
            action_args("security-guidance", "update").is_err(),
            "updates go through claude_plugins_update"
        );
        assert!(action_args("x; del", "install").is_err());
    }

    #[test]
    fn an_update_reads_the_clis_result_line() {
        // As `claude plugin update code-review@claude-plugins-official --json` printed it, 2026-10-27.
        let current = r#"{"command":"update","outcome":"ok","plugin":"code-review@claude-plugins-official","pluginId":"code-review@claude-plugins-official","scope":"user","message":"code-review is already at the latest version (41f619d61b99).","updateOutcome":"up_to_date","oldVersion":"41f619d61b99","newVersion":"41f619d61b99"}"#;
        let result = update_result("code-review", &format!("Checking…\n{current}\n"), None);
        assert_eq!(result.outcome, UpdateOutcome::UpToDate);
        assert_eq!(
            result.message,
            "code-review is already at the latest version (41f619d61b99)."
        );

        let moved =
            r#"{"outcome":"ok","message":"Updated.","oldVersion":"1.2.3","newVersion":"1.2.4"}"#;
        let result = update_result("greptile", moved, None);
        assert_eq!(result.outcome, UpdateOutcome::Updated);
        assert_eq!(
            (result.old_version.as_deref(), result.new_version.as_deref()),
            (Some("1.2.3"), Some("1.2.4"))
        );

        let refused = r#"{"outcome":"error","message":"Plugin not found"}"#;
        assert_eq!(
            update_result("gone", refused, Some("")).outcome,
            UpdateOutcome::Failed
        );

        let silent = update_result("x", "", Some("  timed out  "));
        assert_eq!(
            (silent.outcome, silent.message.as_str()),
            (UpdateOutcome::Failed, "timed out")
        );
    }

    #[test]
    fn the_update_check_covers_installed_official_plugins_only() {
        let list = json!({"installed": [
            {"id": "superpowers@claude-plugins-official"},
            {"id": "code-review@claude-plugins-official"},
            {"id": "incord-memory@incord"},
            {"id": "Bad Name@claude-plugins-official"}
        ]});
        assert_eq!(installed_official(&list), ["code-review", "superpowers"]);
    }

    /// `claude plugin list --json` (no `--available`) prints a bare array, as
    /// Claude Code 2.1.312 did on 2026-10-28; reading only `.installed` made
    /// every update check update nothing.
    #[test]
    fn the_update_check_reads_the_clis_bare_list() {
        let list = json!([
            {"id": "security-guidance@claude-plugins-official", "version": "2.0.17", "scope": "user", "enabled": true},
            {"id": "liquid-glass@liquid-glass-skills", "scope": "project", "enabled": false,
             "projectPath": "/p/chat"}
        ]);
        assert_eq!(installed_official(&list), ["security-guidance"]);
        assert_eq!(
            disabled_installs(&list),
            [(
                "liquid-glass@liquid-glass-skills".to_string(),
                "project".to_string(),
                Some("/p/chat".to_string())
            )]
        );
    }

    fn record(id: &str, scope: &str, project: Option<&str>) -> InstalledRecord {
        InstalledRecord {
            id: id.into(),
            scope: scope.into(),
            project_path: project.map(str::to_string),
            install_path: PathBuf::from("/cache/x/1.0"),
        }
    }

    #[test]
    fn a_repair_reinstalls_the_same_id_and_scope() {
        let (cwd, runs) = reinstall_plan(
            &record("security-guidance@claude-plugins-official", "user", None),
            false,
        )
        .unwrap();
        assert_eq!(cwd, None);
        assert_eq!(
            runs,
            [
                vec![
                    "plugin",
                    "uninstall",
                    "security-guidance@claude-plugins-official",
                    "--scope",
                    "user",
                    "--keep-data"
                ],
                vec![
                    "plugin",
                    "install",
                    "security-guidance@claude-plugins-official",
                    "--scope",
                    "user"
                ],
            ]
        );

        let project = crate::test_dir::TestDir::new("plugin-project");
        let project_path = project.to_string_lossy().into_owned();
        let (cwd, runs) = reinstall_plan(
            &record(
                "liquid-glass@liquid-glass-skills",
                "project",
                Some(&project_path),
            ),
            true,
        )
        .unwrap();
        assert_eq!(
            cwd.as_deref(),
            Some(project_path.as_str()),
            "run from the project it belongs to"
        );
        assert_eq!(runs[1][4], "project");
        assert_eq!(
            runs[2],
            [
                "plugin",
                "disable",
                "liquid-glass@liquid-glass-skills",
                "--scope",
                "project"
            ],
            "a plugin that was off stays off"
        );
    }

    #[test]
    fn a_repair_refuses_what_it_cannot_reinstall_as_it_was() {
        for (id, scope, project) in [
            ("x; del@m", "user", None),
            ("noat", "user", None),
            ("a@m", "managed", None),
            ("a@m", "project", None),
            ("a@m", "local", Some("/no/such/project/folder")),
        ] {
            assert!(
                reinstall_plan(&record(id, scope, project), false).is_err(),
                "{id} {scope}"
            );
        }
    }

    #[test]
    fn an_automatic_run_is_due_at_launch_and_every_six_hours() {
        let now = Instant::now();
        assert!(due(None, now));
        assert!(!due(Some(now), now + Duration::from_secs(60)));
        assert!(due(Some(now), now + AUTO_EVERY));
    }

    /// Fails if the automatic run starts while the engine is still wiring the agents (live
    /// 2026-11-15, first launch on the 8 GB Mac: the engine installed Claude Code's default
    /// plugins while this run's `claude plugin list` waited 120 s and timed out, and the first
    /// launch showed "An agent was not fully connected"). A run held back is not counted as
    /// started, so it starts on the first tick after the engine is done.
    #[test]
    fn the_automatic_run_waits_for_the_engine_to_finish_wiring_the_agents() {
        let now = Instant::now();
        assert!(
            !may_start(true, None, now),
            "launch, engine busy: held back"
        );
        assert!(may_start(false, None, now), "launch, engine done: starts");
        assert!(
            !may_start(true, Some(now), now + AUTO_EVERY),
            "due, engine busy: held back"
        );
        assert!(
            !may_start(false, Some(now), now + Duration::from_secs(60)),
            "not due: as before"
        );
    }

    #[test]
    fn a_backup_sits_next_to_the_record_and_old_ones_go() {
        let dir = crate::test_dir::TestDir::new("plugin-backup");
        std::fs::write(dir.join("installed_plugins.json"), r#"{"version":2}"#).unwrap();
        std::fs::write(dir.join("unrelated.json"), "keep").unwrap();
        for stamp in 1..=(BACKUPS_KEPT as u128 + 2) {
            backup_installed(&dir, stamp).unwrap();
        }
        let copy = backup_installed(&dir, 1_000).unwrap();
        assert_eq!(copy, dir.join(format!("{BACKUP_PREFIX}1000")));
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), r#"{"version":2}"#);
        let backups = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with(BACKUP_PREFIX))
            .count();
        assert_eq!(backups, BACKUPS_KEPT);
        assert!(
            !dir.join(format!("{BACKUP_PREFIX}1")).exists(),
            "the oldest goes first"
        );
        assert!(dir.join("unrelated.json").exists());
        assert!(dir.join("installed_plugins.json").exists());

        let empty = crate::test_dir::TestDir::new("plugin-backup-none");
        assert!(
            backup_installed(&empty, 1).is_err(),
            "no record, no backup, no repair"
        );
    }

    /// Read-only, on this machine's own Claude Code: what the check says of
    /// every installed plugin. `cargo test -- --ignored --nocapture live_`.
    #[test]
    #[ignore = "reads this machine's ~/.claude"]
    fn live_installed_plugins_check() {
        let dir = plugins_dir().expect("claude config dir");
        let records = read_installed(&dir);
        assert!(!records.is_empty());
        for record in records {
            println!(
                "{} [{}] {:?}",
                record.id,
                record.scope,
                check_plugin(&record.install_path)
            );
        }
    }

    #[test]
    fn the_list_keeps_the_official_marketplace_and_merges_its_catalog() {
        let list = json!({
            "installed": [
                {"id": "agent-sdk-dev@claude-plugins-official", "enabled": true, "version": "41f6"},
                {"id": "skills@anthropic-plugin-directory", "enabled": true}
            ],
            "available": [
                {"pluginId": "agentforce-adlc@claude-plugins-official", "name": "agentforce-adlc",
                 "description": "Agentforce ADLC", "installCount": 1536, "version": "1.0",
                 "source": {"source": "url", "url": "https://github.com/SalesforceAIResearch/agentforce-adlc.git"}},
                {"pluginId": "other@anthropic-plugin-directory", "name": "other"}
            ]
        });
        let catalog = json!({"plugins": [
            {"name": "agent-sdk-dev", "description": "Agent SDK kit", "author": {"name": "Anthropic"},
             "category": "development", "homepage": "https://example.test/sdk", "source": "./plugins/agent-sdk-dev"},
            {"name": "agentforce-adlc", "description": "Agentforce", "category": "development",
             "source": {"source": "url", "url": "https://github.com/SalesforceAIResearch/agentforce-adlc.git"}}
        ]});
        let plugins = official_plugins(&list, Some(&catalog));
        assert_eq!(
            plugins.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(),
            ["agent-sdk-dev", "agentforce-adlc"],
            "other marketplaces are left out"
        );
        let sdk = &plugins[0];
        assert!(sdk.installed && sdk.enabled);
        assert_eq!(sdk.author.as_deref(), Some("Anthropic"));
        assert_eq!(sdk.partner_repo, None, "Anthropic's own repository");
        let adlc = &plugins[1];
        assert!(!adlc.installed);
        assert_eq!(adlc.install_count, Some(1536));
        assert_eq!(
            adlc.partner_repo.as_deref(),
            Some("https://github.com/SalesforceAIResearch/agentforce-adlc.git")
        );
    }

    #[test]
    fn the_list_still_shows_without_the_catalog() {
        let list = json!({"available": [
            {"pluginId": "code-review@claude-plugins-official", "description": "Review code"}
        ]});
        let plugins = official_plugins(&list, None);
        assert_eq!(plugins.len(), 1);
        assert_eq!(plugins[0].description, "Review code");
    }
}
