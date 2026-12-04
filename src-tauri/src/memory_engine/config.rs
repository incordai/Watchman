// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The memory engine's settings: `src-tauri/memory-engine.json`, compiled in,
//! with `memory-engine.json` in Watchman's app config folder laid over it key
//! by key. Nothing about the engine (its address, file names, models, the
//! environment it runs with, the OS supervisor's names, wait times) is written
//! in code; it is all read from here, placeholders resolved.
//!
//! Read by `memory_engine/host.rs` (install, start, stop, provisioning),
//! `memory_engine/supervisor.rs` (the OS service definition) and
//! `runtime/engine.rs` `default_origin` (where devices' engine requests go).
//! Sibling: `scripts/stage-engine.mjs` reads the same file's `build` section
//! to stage the binary for the installer, and writes `windows/engine.nsh` from
//! its `binary`, `supervisor.windows_task` and `commands.stop` / `commands.unsetup`
//! for the installer hooks (`windows/hooks.nsh`); `unsetup` is run only there,
//! so `Commands` here does not read it. The window's own engine address is
//! still `src/config/engineApi.ts` `ENGINE_ORIGIN` (a build-time setting) and
//! the CSP in `tauri.conf.json`; both must name the same address.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::Value;

/// The shipped settings.
const DEFAULTS: &str = include_str!("../../memory-engine.json");
/// The override's file name in Watchman's app config folder.
pub const OVERRIDE_FILE: &str = "memory-engine.json";

#[derive(Debug, Clone, Deserialize)]
pub struct Timeouts {
    pub probe_ms: u64,
    pub health_ms: u64,
    pub start_secs: u64,
    pub stop_wait_secs: u64,
    pub poll_ms: u64,
    /// How long one start-up API may take to answer before it is asked again.
    pub ready_ms: u64,
    /// How long the loading screen waits before it says which APIs are not
    /// answering and offers to open anyway.
    pub ready_overdue_secs: u64,
}

/// A model bundle `install` downloads, passed to it through its environment.
#[derive(Debug, Clone, Deserialize)]
pub struct Model {
    pub name: String,
    pub url: String,
    pub sha256: String,
    pub url_env: String,
    pub sha256_env: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Commands {
    pub serve: Vec<String>,
    pub install: Vec<String>,
    pub setup: Vec<String>,
    pub stop: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Supervisor {
    pub windows_task: String,
    pub windows_launcher: String,
    pub windows_hidden_launcher: String,
    pub windows_task_xml: String,
    pub windows_repeat: String,
    pub windows_repeat_from: String,
    pub windows_restart_count: u32,
    pub macos_label: String,
    pub macos_plist: String,
    pub linux_unit: String,
    pub linux_unit_file: String,
    pub linux_restart_secs: u64,
}

/// What the engine and its OS service were called before the engine was `inmem`,
/// as the file writes them (`old_names`). Every name may be empty: nothing to look for or
/// remove. For machines installed under the old name; goes in the release after this one.
#[derive(Debug, Clone, Default, Deserialize)]
struct OldNamesRaw {
    #[serde(default)]
    binary: String,
    #[serde(default)]
    windows_task: String,
    #[serde(default)]
    windows_launcher: String,
    #[serde(default)]
    windows_hidden_launcher: String,
    #[serde(default)]
    windows_task_xml: String,
    #[serde(default)]
    macos_label: String,
    #[serde(default)]
    macos_plist: String,
    #[serde(default)]
    linux_unit: String,
    #[serde(default)]
    linux_unit_file: String,
}

/// The names of `OldNamesRaw`, placeholders resolved. A machine installed under the old
/// name has the old engine file and OS service; the new service replaces that one
/// (`supervisor.rs` `remove_old`), and the engine is found under either file name
/// (`mod.rs` `bundled_engine`, `healthy`). For machines installed under the old name;
/// goes in the release after this one.
#[derive(Debug, Clone, Default)]
pub struct OldNames {
    pub binary: String,
    pub windows_task: String,
    pub windows_launcher: PathBuf,
    pub windows_hidden_launcher: PathBuf,
    pub windows_task_xml: PathBuf,
    pub macos_label: String,
    pub macos_plist: PathBuf,
    pub linux_unit: String,
    pub linux_unit_file: PathBuf,
}

/// The file as written, placeholders unresolved.
#[derive(Debug, Clone, Deserialize)]
struct Raw {
    binary: String,
    address: String,
    health_path: String,
    ready_paths: Vec<String>,
    incord_home: String,
    agent_config_dir: String,
    log_file: String,
    console_log: String,
    log_roll_bytes: u64,
    stamp_file: String,
    timeouts: Timeouts,
    setup_file: String,
    model_base_url: String,
    hosts: Value,
    /// The public services the engine reaches, by id (`services` in the file).
    #[serde(default)]
    services: Value,
    agents: Value,
    tools: Value,
    watchman: Value,
    models: Vec<Model>,
    model_packs: Vec<Value>,
    /// `fast`, `small` or `both`: which speech model(s) the engine fetches
    /// (the engine's `voice_models::speech_models`).
    #[serde(default)]
    speech_model: String,
    mcp_sources: Vec<Value>,
    retired_mcp_sources: Vec<Value>,
    env: BTreeMap<String, String>,
    commands: Commands,
    supervisor: Supervisor,
    #[serde(default)]
    old_names: OldNamesRaw,
}

/// The settings with every placeholder resolved for this machine.
#[derive(Debug, Clone)]
pub struct EngineConfig {
    /// The engine's file name without the platform's extension.
    pub binary: String,
    /// `host:port` the engine answers on, for Watchman.
    pub address: String,
    pub health_path: String,
    /// The engine's APIs the app needs at start: its window renders only once
    /// each has answered 200 (`ready_window.rs`).
    pub ready_paths: Vec<String>,
    pub incord_home: PathBuf,
    /// The engine's own log: it writes it itself, where `MEMORY_LOG_PATH`
    /// (set from this) says. The file to read when something went wrong.
    pub log_file: PathBuf,
    /// What the engine prints, which the starters capture: only a crash's
    /// output, since everything else goes to `log_file`.
    pub console_log: PathBuf,
    /// The size past which the launcher rolls `console_log`.
    pub log_roll_bytes: u64,
    /// Watchman's record of the engine it last handed the supervisor.
    pub stamp_file: PathBuf,
    pub timeouts: Timeouts,
    pub models: Vec<Model>,
    /// Where the engine reads what to download and connect from.
    pub setup_file: PathBuf,
    /// What is written there: the model packs, their base address and the MCP
    /// sources, with the owner's override already laid over them.
    pub setup_sources: Value,
    /// What only Watchman uses (the Inbrowse plugin's names, the agents' install
    /// hints, how an agent is updated): the engine is not given it.
    pub watchman: Value,
    /// The environment the engine runs with, for every starter.
    pub env: Vec<(String, String)>,
    pub commands: Commands,
    pub supervisor: ResolvedSupervisor,
    /// The names before `inmem`, for machines installed under them.
    pub old: OldNames,
}

#[derive(Debug, Clone)]
pub struct ResolvedSupervisor {
    pub windows_task: String,
    pub windows_launcher: PathBuf,
    pub windows_hidden_launcher: PathBuf,
    pub windows_task_xml: PathBuf,
    pub windows_repeat: String,
    /// When the task's clock repeat counts from (a local date-time, any time in
    /// the past): Windows schedules every `windows_repeat` after it.
    pub windows_repeat_from: String,
    pub windows_restart_count: u32,
    pub macos_label: String,
    pub macos_plist: PathBuf,
    pub linux_unit: String,
    pub linux_unit_file: PathBuf,
    pub linux_restart_secs: u64,
}

/// What the placeholders stand for on this machine.
#[derive(Debug, Clone)]
pub struct Machine {
    pub home: String,
    pub user: String,
    /// `INCORD_HOME`, when set.
    pub incord_home: Option<String>,
    /// `CLAUDE_CONFIG_DIR`, when set.
    pub agent_config_dir: Option<String>,
}

impl Machine {
    /// This machine, from the process environment.
    pub fn current() -> Self {
        let set = |key: &str| std::env::var(key).ok().filter(|v| !v.trim().is_empty());
        Machine {
            home: crate::dirs_home().unwrap_or_else(|| ".".into()),
            user: set("USERNAME")
                .or_else(|| set("USER"))
                .unwrap_or_else(|| "local".into()),
            incord_home: set("INCORD_HOME"),
            agent_config_dir: set("CLAUDE_CONFIG_DIR"),
        }
    }
}

impl EngineConfig {
    /// The shipped settings with `override_dir`'s file laid over them. A
    /// broken override is an error, never silently ignored.
    pub fn load(override_dir: Option<&Path>, machine: &Machine) -> Result<Self, String> {
        let mut value: Value =
            serde_json::from_str(DEFAULTS).map_err(|e| format!("memory-engine.json: {e}"))?;
        if let Some(dir) = override_dir {
            let path = dir.join(OVERRIDE_FILE);
            match std::fs::read_to_string(&path) {
                Ok(text) => {
                    let over: Value = serde_json::from_str(&text)
                        .map_err(|e| format!("{}: {e}", path.display()))?;
                    merge(&mut value, over);
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("{}: {e}", path.display())),
            }
        }
        let raw: Raw =
            serde_json::from_value(value).map_err(|e| format!("memory-engine settings: {e}"))?;
        Ok(resolve(raw, machine))
    }

    /// `http://<address>`, the engine's origin.
    pub fn origin(&self) -> String {
        format!("http://{}", self.address)
    }

    /// The engine's file name on this platform.
    pub fn file_name(&self) -> String {
        file_name_of(&self.binary)
    }

    /// The engine's file name before `inmem`, on this platform; empty when the settings name none.
    /// For machines installed under the old name; goes in the release after this one.
    pub fn old_file_name(&self) -> String {
        file_name_of(&self.old.binary)
    }

    /// The names the engine's health check answers as: its own, and the old one an engine
    /// installed under it still answers. For machines installed under the old name; the old one
    /// goes in the release after this one.
    pub fn service_names(&self) -> Vec<&str> {
        std::iter::once(self.binary.as_str())
            .chain(Some(self.old.binary.as_str()).filter(|n| !n.is_empty()))
            .collect()
    }
}

/// `binary` with this platform's executable extension; empty stays empty.
fn file_name_of(binary: &str) -> String {
    if binary.is_empty() {
        String::new()
    } else if cfg!(windows) {
        format!("{binary}.exe")
    } else {
        binary.to_string()
    }
}

/// Lay `over` onto `base`: objects merge key by key, anything else replaces.
fn merge(base: &mut Value, over: Value) {
    match (base, over) {
        (Value::Object(base), Value::Object(over)) => {
            for (key, value) in over {
                match base.get_mut(&key) {
                    Some(slot) => merge(slot, value),
                    None => {
                        base.insert(key, value);
                    }
                }
            }
        }
        (slot, value) => *slot = value,
    }
}

fn resolve(raw: Raw, machine: &Machine) -> EngineConfig {
    let home = machine.home.trim_end_matches(['/', '\\']).to_string();
    let base = |s: &str| s.replace("{home}", &home).replace("{user}", &machine.user);
    let incord_home = machine
        .incord_home
        .clone()
        .unwrap_or_else(|| base(&raw.incord_home));
    let agent_config_dir = machine
        .agent_config_dir
        .clone()
        .unwrap_or_else(|| base(&raw.agent_config_dir));
    let stop_wait = raw.timeouts.stop_wait_secs.to_string();
    // `{log_file}` is itself written with the placeholders above, so it is
    // resolved first and then offered to the other values.
    let log_file = base(&raw.log_file)
        .replace("{incord_home}", &incord_home)
        .replace("{agent_config_dir}", &agent_config_dir);
    let text = |s: &str| {
        base(s)
            .replace("{incord_home}", &incord_home)
            .replace("{agent_config_dir}", &agent_config_dir)
            .replace("{address}", &raw.address)
            .replace("{stop_wait_secs}", &stop_wait)
            .replace("{log_file}", &log_file)
    };
    let path = |s: &str| PathBuf::from(native(&text(s)));
    let args = |list: &[String]| list.iter().map(|a| text(a)).collect::<Vec<_>>();
    let s = &raw.supervisor;
    EngineConfig {
        binary: raw.binary.clone(),
        address: raw.address.clone(),
        health_path: raw.health_path.clone(),
        ready_paths: raw.ready_paths.clone(),
        incord_home: PathBuf::from(native(&incord_home)),
        log_file: path(&log_file),
        console_log: path(&raw.console_log),
        log_roll_bytes: raw.log_roll_bytes,
        stamp_file: path(&raw.stamp_file),
        timeouts: raw.timeouts.clone(),
        models: raw
            .models
            .iter()
            .map(|m| Model {
                url: m.url.replace("{model_base_url}", &raw.model_base_url),
                ..m.clone()
            })
            .collect(),
        setup_file: path(&raw.setup_file),
        setup_sources: serde_json::json!({
            "hosts": raw.hosts,
            // The public services the engine reaches (research, the GitHub client): the engine's
            // `providers::setup_sources::service`; no address is written into its code.
            "services": if raw.services.is_null() { serde_json::json!({}) } else { raw.services.clone() },
            "agents": raw.agents,
            "tools": raw.tools,
            "model_base_url": raw.model_base_url,
            "model_packs": raw.model_packs,
            "speech_model": raw.speech_model,
            "mcp_sources": raw.mcp_sources,
            "retired_mcp_sources": raw.retired_mcp_sources,
            // The sub-agent models when the owner chose none (the owner, 2026-11-07): the engine
            // writes them into each agent's own files (`providers::setup_sources::SubagentDefaults`)
            // so a terminal session runs as a Watchman one does (`subagentPrefs.ts`).
            "subagent_defaults": raw.watchman.get("subagent_defaults").cloned().unwrap_or(Value::Null),
            // The plugins every machine gets, installed and on at each engine setup (the owner,
            // 2026-11-13): `providers::setup_sources::DefaultPlugins`. An empty object when the file
            // names none, which the engine reads as no default plugins.
            "default_plugins": raw.watchman.get("default_plugins").cloned().unwrap_or_else(|| serde_json::json!({})),
            // What the session title job runs on when the owner chose nothing, and the cheapest model
            // of each agent it falls back to (the owner, 2026-11-10): the engine's own title job reads
            // the same entry as Watchman's (`title_model_default`, `src/integrations/harness/core/textHarness.ts`).
            // Passed as the file has it, plain strings only (a family alias, `newest:<family>`, or a pinned id).
            "title_model_default": raw.watchman.get("title_model_default").cloned().unwrap_or(Value::Null),
            // The auditor's agent and model when the owner chose none (the owner, 2026-11-17: every agent
            // equal, the strongest available): `providers::setup_sources::AuditDefaults`. An empty object when
            // the file names none, which the engine reads as the first installed agent on its CLI's default.
            "audit_defaults": raw.watchman.get("audit_defaults").cloned().unwrap_or_else(|| serde_json::json!({})),
            // What a run does when its agent cannot go on (the owner, 2026-11-22): the agents in the order they take
            // over and each one's model list, `providers::setup_sources::AgentFallback`. An empty object when the
            // file names none: the engine then takes the four agents in their default order, on their own models.
            "agent_fallback": raw.watchman.get("agent_fallback").cloned().unwrap_or_else(|| serde_json::json!({})),
            // The GitHub App's public client id and slug (the owner, 2026-11-18: a user only clicks Connect
            // GitHub): `providers::setup_sources::GithubDefaults`, the engine's last default for the sign-in.
            // An empty object when the file names none, which leaves GitHub off until one is set.
            "github": raw.watchman.get("github").cloned().unwrap_or_else(|| serde_json::json!({})),
            // The orchestrator's model table (the owner, 2026-11-23: every task to the cheapest model that can do it): its
            // seed, bars and refresh schedule, and the list prices it takes every price from (the same table the turn
            // prices read, never written twice); the engine's `orchestration::model_table::Seed`. Null when the file
            // names none: then no task is priced.
            "model_ratings": raw.watchman.get("model_ratings").cloned().unwrap_or(Value::Null),
            "model_prices": raw.watchman.get("model_prices").cloned().unwrap_or(Value::Null),
            // Every company's model at four levels (auditor, coder/proxy, reader, background/titles; the owner,
            // 2026-11-27): `providers::setup_sources::SetupSources::model_tiers`, read by `providers::incode::models`
            // so unpinned background jobs on an API route run at each job's own tier instead of falling back to the
            // active session's model.
            "model_tiers": raw.watchman.get("model_tiers").cloned().unwrap_or(Value::Null),
        }),
        watchman: raw.watchman.clone(),
        env: raw
            .env
            .iter()
            .map(|(k, v)| (k.clone(), native_if_path(&text(v))))
            .collect(),
        commands: Commands {
            serve: args(&raw.commands.serve),
            install: args(&raw.commands.install),
            setup: args(&raw.commands.setup),
            stop: args(&raw.commands.stop),
        },
        supervisor: ResolvedSupervisor {
            windows_task: text(&s.windows_task),
            windows_launcher: path(&s.windows_launcher),
            windows_hidden_launcher: path(&s.windows_hidden_launcher),
            windows_task_xml: path(&s.windows_task_xml),
            windows_repeat: s.windows_repeat.clone(),
            windows_repeat_from: s.windows_repeat_from.clone(),
            windows_restart_count: s.windows_restart_count,
            macos_label: text(&s.macos_label),
            macos_plist: path(&s.macos_plist),
            linux_unit: text(&s.linux_unit),
            linux_unit_file: path(&s.linux_unit_file),
            linux_restart_secs: s.linux_restart_secs,
        },
        old: OldNames {
            binary: raw.old_names.binary.clone(),
            windows_task: text(&raw.old_names.windows_task),
            windows_launcher: path(&raw.old_names.windows_launcher),
            windows_hidden_launcher: path(&raw.old_names.windows_hidden_launcher),
            windows_task_xml: path(&raw.old_names.windows_task_xml),
            macos_label: text(&raw.old_names.macos_label),
            macos_plist: path(&raw.old_names.macos_plist),
            linux_unit: text(&raw.old_names.linux_unit),
            linux_unit_file: path(&raw.old_names.linux_unit_file),
        },
    }
}

/// `p` with this platform's separator, so a path written `{home}/.incord`
/// reads `C:\Users\me\.incord` on Windows.
fn native(p: &str) -> String {
    if cfg!(windows) {
        p.replace('/', "\\")
    } else {
        p.to_string()
    }
}

/// An environment value that is a path (it starts at a drive or the root, or
/// holds a resolved home) gets native separators; anything else is left as is.
fn native_if_path(v: &str) -> String {
    let rooted = v.starts_with('/') || v.as_bytes().get(1) == Some(&b':');
    if rooted {
        native(v)
    } else {
        v.to_string()
    }
}

#[cfg(test)]
#[path = "config_tests.rs"]
mod tests;
