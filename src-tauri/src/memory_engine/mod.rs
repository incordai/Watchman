// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The Incord memory engine Watchman ships beside itself and keeps running.
//!
//! An installed Watchman carries the engine binary next to its own
//! executable (bundled through `externalBin` in `tauri.engine.conf.json`,
//! staged by `scripts/stage-engine.mjs`). At launch `init` (called from
//! `lib.rs` setup) loads the settings (`config.rs`) and runs `host::ensure`
//! on its own thread with the real actions below (`SystemOps`): the OS
//! service (`supervisor.rs`), the engine's own `install`, `setup` and `stop`
//! commands, and its health check. A development build ships no engine and
//! only reports the one it finds.
//!
//! The window reads the progress with `memory_engine_status` and the
//! `memory-engine-status` event, and asks for a fresh pass with
//! `memory_engine_repair` (Settings › Account, `src/features/account/`).
//! `origin` is where the engine answers, read by `runtime/engine.rs`.
//! The installer's hooks (`src-tauri/windows/hooks.nsh`) stop the engine
//! before its file is replaced and remove the OS task on uninstall.

/// The board for a Chat page reply (its isolated Claude): the engine's own entry, this install's script only.
pub mod chat_board;
pub mod config;
/// An acceptance test run by hand on a Mac (`#[ignore]`d): see the file.
#[cfg(all(test, target_os = "macos"))]
mod fresh_start_tests;
pub mod host;
pub mod local_models;
mod ready_window;
pub mod supervisor;

use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use tauri::{Emitter, Manager};

use config::{EngineConfig, Machine};
use host::{EngineStatus, Ops, SetupStep, Stamp};

/// The app event carrying each new `EngineStatus`.
pub const STATUS_EVENT: &str = "memory-engine-status";

static CONFIG: OnceLock<EngineConfig> = OnceLock::new();

/// The settings this launch runs with: the loaded ones once `init` ran, else
/// the shipped ones (`watchman-cli`, tests).
pub fn settings() -> &'static EngineConfig {
    CONFIG.get_or_init(|| {
        EngineConfig::load(None, &Machine::current())
            .expect("the shipped memory-engine.json is valid")
    })
}

/// Where the engine answers, `http://host:port`.
pub fn origin() -> String {
    settings().origin()
}

/// Watchman Whiteboard's MCP script in this install's resources, set once by [`init`]
/// (`resources/whiteboard`, bundled by tauri.conf.json; the board itself: its UPSTREAM file).
static WHITEBOARD_SCRIPT: OnceLock<String> = OnceLock::new();

/// Where the board's MCP script sits under the resource folder.
const WHITEBOARD_SCRIPT_IN_RESOURCES: &str = "whiteboard/skills/talk-on-board/scripts/mcp.js";

/// `sources` with `whiteboard.script` set to `script` (the engine then gives every agent the board,
/// Inmem `providers::whiteboard`), or as they are when this install ships no board. CALLED BY
/// [`write_setup_sources`]; tests in config_tests.rs.
pub(crate) fn with_whiteboard(
    sources: &serde_json::Value,
    script: Option<&str>,
) -> serde_json::Value {
    let mut out = sources.clone();
    if let (Some(script), Some(map)) = (script, out.as_object_mut()) {
        map.insert("whiteboard".into(), serde_json::json!({ "script": script }));
    }
    out
}

/// Writes `cfg.setup_sources` (with the board's script, [`with_whiteboard`]) to
/// `cfg.setup_file` whole: the engine never reads a half-written file, and an
/// unchanged file is not touched.
pub(crate) fn write_setup_sources(cfg: &EngineConfig) -> Result<(), String> {
    let sources = with_whiteboard(
        &cfg.setup_sources,
        WHITEBOARD_SCRIPT.get().map(String::as_str),
    );
    let text = serde_json::to_string_pretty(&sources).map_err(|e| e.to_string())?;
    if std::fs::read_to_string(&cfg.setup_file).is_ok_and(|now| now == text) {
        return Ok(());
    }
    let place = cfg.setup_file.display();
    if let Some(dir) = cfg.setup_file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let part = cfg.setup_file.with_extension("json.part");
    std::fs::write(&part, &text).map_err(|e| format!("{place}: {e}"))?;
    std::fs::rename(&part, &cfg.setup_file).map_err(|e| format!("{place}: {e}"))
}

/// The engine pass's state, held by the app.
pub struct EngineHost {
    status: Mutex<EngineStatus>,
    running: AtomicBool,
    /// Which start-up APIs have answered 200 (`ready_window.rs`).
    readiness: Arc<ready_window::Readiness>,
    /// Models the owner skipped via "Open without <model>" so API checks may proceed.
    skipped_models: Mutex<HashSet<String>>,
    /// The main window was brought up for this start (`show_main_window`).
    window_shown: AtomicBool,
}

/// Load the settings and start the first pass. Never fails the app: a broken
/// override file is reported in the status and the shipped settings are used.
pub fn init(app: &tauri::AppHandle) {
    let machine = Machine::current();
    let override_dir = app.path().app_config_dir().ok();
    let (cfg, problem) = match EngineConfig::load(override_dir.as_deref(), &machine) {
        Ok(cfg) => (cfg, None),
        Err(e) => (
            EngineConfig::load(None, &machine).expect("the shipped memory-engine.json is valid"),
            Some(format!("Your memory-engine.json was not used: {e}")),
        ),
    };
    let cfg = CONFIG.get_or_init(|| cfg);
    // The board's script, when this install ships it. Tauri gives the resource folder in its long
    // Windows form (\\?\C:\...), which another program may refuse, so it is passed on plain.
    if let Some(script) = app
        .path()
        .resource_dir()
        .ok()
        .map(|dir| dir.join(WHITEBOARD_SCRIPT_IN_RESOURCES))
        .filter(|p| p.is_file())
    {
        let _ = WHITEBOARD_SCRIPT.set(crate::agent_tools::plain_path(&script.to_string_lossy()));
    }
    let mut status = EngineStatus::new(cfg, bundled_engine(cfg).map(|p| p.display().to_string()));
    status.problems.extend(problem);
    // Before the first pass runs any engine command, so `setup` and `serve` both
    // read what this launch's settings say to download and connect.
    if let Err(e) = write_setup_sources(cfg) {
        status.problems.push(format!(
            "What to download and connect could not be saved: {e}"
        ));
    }
    // The app waits for memory (`ready_window.rs`); a build with no engine has
    // nothing to wait for.
    let paths = if bundled_engine(cfg).is_some() {
        cfg.ready_paths.clone()
    } else {
        Vec::new()
    };
    let readiness = Arc::new(
        ready_window::Readiness::new(paths, Duration::from_secs(cfg.timeouts.ready_overdue_secs))
            .gated_by(&cfg.health_path)
            .deferred(),
    );
    app.manage(EngineHost {
        status: Mutex::new(status),
        running: AtomicBool::new(false),
        readiness: Arc::clone(&readiness),
        skipped_models: Mutex::new(HashSet::new()),
        window_shown: AtomicBool::new(false),
    });
    spawn_pass(app.clone());
    let watch_app = app.clone();
    std::thread::spawn(move || {
        let timeout = Duration::from_millis(cfg.timeouts.ready_ms);
        let health_timeout = Duration::from_millis(cfg.timeouts.health_ms);
        let key = crate::runtime::engine::engine_key();
        let answers = |path: &str| {
            let url = format!("{}{}", cfg.origin(), path);
            // The health check also says it is our engine on that port.
            if path == cfg.health_path {
                let up = healthy(&url, timeout, &cfg.service_names(), key);
                if !up {
                    if let Some(host) = watch_app.try_state::<EngineHost>() {
                        let setup_errored = host
                            .status
                            .lock()
                            .map(|s| s.stage == host::Stage::Error)
                            .unwrap_or(false);
                        let pass_active = host.running.load(Ordering::SeqCst) && !setup_errored;
                        if pass_active {
                            readiness.defer_overdue();
                        } else {
                            readiness.arm_overdue();
                        }
                    }
                }
                up
            } else {
                answers_200(&url, timeout, key)
            }
        };
        let allow_after_gate = || {
            let Some(host) = watch_app.try_state::<EngineHost>() else {
                readiness.arm_overdue();
                return true;
            };
            let skipped = host
                .skipped_models
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone();
            match models_settled(
                &cfg.origin(),
                health_timeout,
                key,
                &cfg.setup_sources,
                &skipped,
            ) {
                ModelsGate::Settled => {
                    readiness.arm_overdue();
                    true
                }
                ModelsGate::Waiting => {
                    readiness.defer_overdue();
                    false
                }
                ModelsGate::Unreadable => {
                    let pass_active = host.running.load(Ordering::SeqCst);
                    if pass_active {
                        readiness.defer_overdue();
                    } else {
                        readiness.arm_overdue();
                    }
                    false
                }
            }
        };
        readiness.watch_with(
            answers,
            allow_after_gate,
            Duration::from_millis(cfg.timeouts.poll_ms),
            std::thread::sleep,
        );
    });
    // Should the page never ask (`memory_engine_show_window`), the window still
    // comes up. Not when it opens quietly on purpose (see `show_main_window`).
    let late = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(WINDOW_SHOWN_BY);
        show_main_window(&late);
    });
}

/// How long the page has to ask for the window before it is shown anyway.
const WINDOW_SHOWN_BY: Duration = Duration::from_secs(3);

/// Show the main window, once per start: the page asks as soon as its loading
/// screen is drawn, so nobody sees it empty. Not when it opens quietly on purpose:
/// a server, or a start with the computer (`lib.rs` setup keeps those out of sight,
/// and the tray reopens it).
fn show_main_window(app: &tauri::AppHandle) {
    if crate::runtime::serve::options().is_some() || crate::autostart::launched_at_login() {
        return;
    }
    let Some(host) = app.try_state::<EngineHost>() else {
        return;
    };
    if host.window_shown.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Asked by the main window's page when its loading screen is up (`src/main.tsx`).
#[tauri::command]
pub fn memory_engine_show_window(app: tauri::AppHandle) {
    show_main_window(&app);
}

/// THE OWNER APP'S KEY for the engine's owner-only routes (engine `api/baseline_api.rs`, the owner's import into the
/// commit gates' starting point): the engine makes it at its start in its credentials folder, `<incord home>/auth/
/// owner-app.key`. The engine's guard refuses an agent's shell command, Read or Grep that names that folder in any
/// spelling it can read (engine `cli/guard_match.rs`); a path an agent builds at run time is not seen, so the key only
/// lets the app say which files are the owner's, and the engine's integration check still judges every commit an agent
/// makes. `Err` with why when it is not there yet (the
/// engine has not started). Asked by `src/features/files/model/ownerImport.ts`.
#[tauri::command]
pub fn engine_owner_key() -> Result<String, String> {
    let file = settings().incord_home.join("auth").join("owner-app.key");
    let key = std::fs::read_to_string(&file).map_err(|e| format!("{}: {e}", file.display()))?;
    let key = key.trim().to_string();
    if key.len() < 32 {
        return Err(format!("{} holds no key", file.display()));
    }
    Ok(key)
}

/// Whether the app may render: every start-up API has answered 200
/// (`src/app/engineGate.ts`).
#[tauri::command]
pub fn memory_engine_ready(host: tauri::State<'_, EngineHost>) -> ready_window::ReadyStatus {
    host.readiness.status()
}

/// Skip waiting on a model that failed to warm/download ("Open without <model>")
/// so post-model API readiness checks can proceed (`src/app/engineGate.ts`).
#[tauri::command]
pub fn memory_engine_skip_model(id: String, host: tauri::State<'_, EngineHost>) {
    host.skipped_models
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .insert(id);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ModelsGate {
    Settled,
    Waiting,
    Unreadable,
}

fn speech_ids_for(setting: &str) -> Vec<&'static str> {
    match setting.trim().to_ascii_lowercase().as_str() {
        "small" => vec!["speech-small"],
        "both" => vec!["speech", "speech-small"],
        _ => vec!["speech"],
    }
}

fn eval_models_settled(
    body: &serde_json::Value,
    setup_sources: &serde_json::Value,
    skipped: &HashSet<String>,
) -> ModelsGate {
    let Some(models) = body.get("models").and_then(|v| v.as_array()) else {
        return ModelsGate::Unreadable;
    };
    let configured_speech = speech_ids_for(
        setup_sources
            .get("speech_model")
            .and_then(|v| v.as_str())
            .unwrap_or("fast"),
    );
    let mut listed_ids: HashSet<String> = HashSet::new();
    if let Some(packs) = setup_sources.get("model_packs").and_then(|v| v.as_array()) {
        for pack in packs {
            if let Some(id) = pack.get("id").and_then(|v| v.as_str()) {
                if !id.starts_with("speech") || configured_speech.contains(&id) {
                    listed_ids.insert(id.to_string());
                }
            }
        }
    }
    for model in models {
        let Some(id) = model.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        if skipped.contains(id) {
            continue;
        }
        let dl_state = model
            .get("download")
            .and_then(|d| d.get("state"))
            .and_then(|v| v.as_str())
            .unwrap_or("none");
        let counted = if dl_state != "none" {
            true
        } else if id.starts_with("speech") {
            let active = model
                .get("choice")
                .and_then(|v| v.as_str())
                .map(speech_ids_for)
                .unwrap_or_else(|| configured_speech.clone());
            active.contains(&id)
        } else {
            listed_ids.contains(id)
        };
        if !counted {
            continue;
        }
        if dl_state != "ready" {
            return ModelsGate::Waiting;
        }
        if id != "text" {
            if let Some(warm_state) = model
                .get("warm")
                .and_then(|w| w.get("state"))
                .and_then(|v| v.as_str())
            {
                if warm_state != "warm" && warm_state != "exempt" {
                    return ModelsGate::Waiting;
                }
            }
        }
    }
    ModelsGate::Settled
}

fn models_settled(
    origin: &str,
    timeout: Duration,
    key: Option<&str>,
    setup_sources: &serde_json::Value,
    skipped: &HashSet<String>,
) -> ModelsGate {
    let url = format!("{origin}/v1/memory/models/status");
    let agent = ureq::AgentBuilder::new().timeout(timeout).build();
    match crate::runtime::engine::with_key(agent.get(&url), key).call() {
        Ok(resp) => {
            match serde_json::from_str::<serde_json::Value>(&resp.into_string().unwrap_or_default())
            {
                Ok(body) => eval_models_settled(&body, setup_sources, skipped),
                Err(_) => ModelsGate::Unreadable,
            }
        }
        Err(ureq::Error::Status(404 | 405 | 501, _)) => ModelsGate::Settled,
        Err(_) => ModelsGate::Unreadable,
    }
}

/// Whether `url` answers 200. `ureq` turns any other status into an error.
fn answers_200(url: &str, timeout: Duration, key: Option<&str>) -> bool {
    let agent = ureq::AgentBuilder::new().timeout(timeout).build();
    crate::runtime::engine::with_key(agent.get(url), key)
        .call()
        .is_ok_and(|r| r.status() == 200)
}

/// Whether the engine's pass (install, start, wiring the agents) is running now. Watchman's
/// automatic Claude Code plugin run waits for it (`claude_plugins::may_start`).
pub fn pass_running(app: &tauri::AppHandle) -> bool {
    app.try_state::<EngineHost>()
        .is_some_and(|host| host.running.load(Ordering::SeqCst))
}

/// Run one pass on its own thread, unless one is running.
fn spawn_pass(app: tauri::AppHandle) -> bool {
    let Some(host) = app.try_state::<EngineHost>() else {
        return false;
    };
    if host.running.swap(true, Ordering::SeqCst) {
        return false;
    }
    std::thread::spawn(move || {
        let cfg = settings();
        let engine = bundled_engine(cfg);
        let bundled = engine.as_deref().and_then(|p| match stamp_of(p) {
            Ok(stamp) => Some(stamp),
            Err(e) => {
                eprintln!("[memory-engine] {e}");
                None
            }
        });
        let ops = SystemOps {
            cfg,
            engine: engine.clone().unwrap_or_default(),
        };
        let host = app.state::<EngineHost>();
        let mut status = host
            .status
            .lock()
            .map(|s| s.clone())
            .unwrap_or_else(|p| p.into_inner().clone());
        let keep = status.problems.clone();
        host::ensure(&ops, cfg, bundled, &mut status, &mut |s| {
            if let Ok(mut held) = host.status.lock() {
                *held = s.clone();
            }
            let _ = app.emit(STATUS_EVENT, s.clone());
        });
        // A problem found before the pass (a broken settings file) stays shown.
        for p in keep.into_iter().rev() {
            if !status.problems.contains(&p) {
                status.problems.insert(0, p);
            }
        }
        if let Ok(mut held) = host.status.lock() {
            *held = status.clone();
        }
        let _ = app.emit(STATUS_EVENT, status);
        host.running.store(false, Ordering::SeqCst);
    });
    true
}

#[tauri::command]
pub fn memory_engine_status(host: tauri::State<'_, EngineHost>) -> EngineStatus {
    host.status
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|p| p.into_inner().clone())
}

/// Check the engine again: register the OS service, start or replace the
/// engine, wire the agents. Refused while a pass is running.
#[tauri::command]
pub fn memory_engine_repair(app: tauri::AppHandle) -> Result<(), String> {
    if spawn_pass(app) {
        Ok(())
    } else {
        Err("The memory engine is already being checked.".into())
    }
}

/// The engine shipped beside this executable, when there is one.
pub fn bundled_engine(cfg: &EngineConfig) -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    engine_in(exe.parent()?, cfg)
}

/// The engine file in `dir`: under its name, else under the one it had before `inmem`, which is
/// what a folder of a machine installed under the old name holds until the installer replaces it.
/// For machines installed under the old name; the old name goes in the release after this one.
fn engine_in(dir: &Path, cfg: &EngineConfig) -> Option<PathBuf> {
    [cfg.file_name(), cfg.old_file_name()]
        .into_iter()
        .filter(|name| !name.is_empty())
        .map(|name| dir.join(name))
        .find(|path| path.is_file())
}

/// Whether the engine answers its health check now. Asked by `agent_tools.rs`
/// `agent_guard` before it runs the guard: an engine that is down refuses
/// the agent's command (owner Ravi, 2026-10-24: fail closed).
pub(crate) fn engine_answering() -> bool {
    let cfg = settings();
    healthy(
        &format!("{}{}", cfg.origin(), cfg.health_path),
        Duration::from_millis(cfg.timeouts.health_ms),
        &cfg.service_names(),
        crate::runtime::engine::engine_key(),
    )
}

/// The engine executable whose `hook pre-tool` is the guard
/// (`agent_tools.rs`): the one shipped beside Watchman. Only a debug build
/// (which ships none) may fall back to one on `PATH`.
pub(crate) fn engine_cli() -> Option<PathBuf> {
    let cfg = settings();
    engine_cli_from(bundled_engine(cfg), cfg!(debug_assertions), || {
        std::env::split_paths(&std::env::var_os("PATH")?).find_map(|dir| engine_in(&dir, cfg))
    })
}

/// Security review, 2026-10-24: the guard decides what an agent may type, so
/// a release build never takes it from `PATH`, where any folder earlier in the
/// list could plant an "engine" that allows everything. Only a debug build
/// may, and it says so on stderr.
fn engine_cli_from(
    bundled: Option<PathBuf>,
    allow_path: bool,
    on_path: impl FnOnce() -> Option<PathBuf>,
) -> Option<PathBuf> {
    if bundled.is_some() || !allow_path {
        return bundled;
    }
    let found = on_path()?;
    eprintln!(
        "warning: debug build using the memory engine on PATH as the agent guard: {}",
        found.display()
    );
    Some(found)
}

/// Where `engine` is and its SHA-256.
pub fn stamp_of(engine: &Path) -> Result<Stamp, String> {
    let mut file = std::fs::File::open(engine).map_err(|e| format!("{}: {e}", engine.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("{}: {e}", engine.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let sha256 = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    Ok(Stamp {
        engine: engine.display().to_string(),
        sha256,
    })
}

/// Which stream a line of a command's output came from.
enum Line {
    Out(String),
    Err(String),
}

/// The real actions, for the bundled engine at `engine`.
pub struct SystemOps<'a> {
    pub cfg: &'a EngineConfig,
    pub engine: PathBuf,
}

impl SystemOps<'_> {
    fn command(&self, args: &[String]) -> Command {
        let mut cmd = Command::new(&self.engine);
        cmd.args(args)
            .envs(self.cfg.env.iter().map(|(k, v)| (k, v)));
        crate::hide_window_console(&mut cmd);
        cmd
    }

    /// Run `cmd` to its end, each output line to `line` as it comes.
    fn stream(
        &self,
        mut cmd: Command,
        line: &mut dyn FnMut(Line),
    ) -> Result<std::process::ExitStatus, String> {
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("{}: {e}", self.engine.display()))?;
        let (tx, rx) = std::sync::mpsc::channel();
        let err_tx = tx.clone();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let readers = [
            stdout.map(|out| {
                std::thread::spawn(move || {
                    for l in BufReader::new(out).lines().map_while(Result::ok) {
                        let _ = tx.send(Line::Out(l));
                    }
                })
            }),
            stderr.map(|err| {
                std::thread::spawn(move || {
                    for l in BufReader::new(err).lines().map_while(Result::ok) {
                        let _ = err_tx.send(Line::Err(l));
                    }
                })
            }),
        ];
        for l in rx {
            line(l);
        }
        for reader in readers.into_iter().flatten() {
            let _ = reader.join();
        }
        child
            .wait()
            .map_err(|e| format!("{}: {e}", self.engine.display()))
    }

    fn health(&self) -> bool {
        let url = format!("{}{}", self.cfg.origin(), self.cfg.health_path);
        healthy(
            &url,
            Duration::from_millis(self.cfg.timeouts.health_ms),
            &self.cfg.service_names(),
            crate::runtime::engine::engine_key(),
        )
    }
}

/// Whether the engine at `url` answers its health check as one of `services` (its name, and
/// the old one an engine installed under it still answers, `EngineConfig::service_names`). A
/// cloud box's engine wants its key on every route, this one too, so it goes
/// the way the runtime's engine calls send it (`runtime/engine.rs` `with_key`).
fn healthy(url: &str, timeout: Duration, services: &[&str], key: Option<&str>) -> bool {
    health_body(url, timeout, key)
        .map(|body| {
            body.get("ok").and_then(|v| v.as_bool()) == Some(true)
                && body
                    .get("service")
                    .and_then(|v| v.as_str())
                    .is_some_and(|s| services.contains(&s))
        })
        .unwrap_or(false)
}

/// How often a session start asks the engine to look for agents installed since
/// its last pass: starts closer together than this share one ask.
const WIRE_AGENTS_GAP_MS: u64 = 5_000;
/// When each agent (and "no agent in particular", under "") was last asked about:
/// starting a second agent right after the first still asks for the second.
static LAST_WIRE_AGENTS_MS: Mutex<std::collections::BTreeMap<String, u64>> =
    Mutex::new(std::collections::BTreeMap::new());

/// Whether a start at `now_ms` should ask, the last ask having been at `last_ms`
/// (0: never).
fn wire_agents_due(last_ms: u64, now_ms: u64) -> bool {
    last_ms == 0 || now_ms < last_ms || now_ms - last_ms >= WIRE_AGENTS_GAP_MS
}

/// One `POST /v1/memory/agents/heal` to the engine at `origin`: it runs a self-heal
/// pass now, which wires any installed agent that is missing something. `true`
/// when the engine answered 2xx; an engine that is not up, or any refusal, changes
/// nothing here: the session starts regardless.
///
/// `starting` names the agent being launched (`{"agent": "claude"}`): the engine then
/// makes and wires its config folder even if the agent has never run, so its FIRST
/// session already has memory. No name: only agents whose folder already exists.
fn ask_engine_to_wire_agents(
    origin: &str,
    key: Option<&str>,
    timeout: Duration,
    starting: Option<&str>,
) -> bool {
    let body = match starting {
        Some(id) => serde_json::json!({ "agent": id }),
        None => serde_json::json!({}),
    };
    let agent = ureq::AgentBuilder::new().timeout(timeout).build();
    crate::runtime::engine::with_key(agent.post(&format!("{origin}/v1/memory/agents/heal")), key)
        .set("Content-Type", "application/json")
        .send_string(&body.to_string())
        .is_ok()
}

/// Before an agent's session starts (`harness_spawn`): have the engine wire any
/// agent that was installed since its last pass, so that agent's FIRST session
/// already has memory — the timed self-heal runs only every few minutes. Cheap (a
/// loopback call that reads a few files), never starts an agent, never fails the
/// session, and says nothing when the engine is not up or there is nothing to do.
///
/// `starting` is the agent being launched, when known (`harness_spawn`'s
/// `binary_provider`): the engine makes and wires that one's folder even on its very
/// first run.
pub(crate) fn wire_agents_before_start(starting: Option<&str>) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let key = starting.unwrap_or("").to_string();
    {
        let mut asked = LAST_WIRE_AGENTS_MS
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !wire_agents_due(asked.get(&key).copied().unwrap_or(0), now) {
            return;
        }
        asked.insert(key, now);
    }
    let cfg = settings();
    let _ = ask_engine_to_wire_agents(
        &cfg.origin(),
        crate::runtime::engine::engine_key(),
        Duration::from_millis(cfg.timeouts.health_ms),
        starting,
    );
}

#[cfg(test)]
#[path = "wire_agents_tests.rs"]
mod wire_agents_tests;

/// The engine's health answer at `url`, or `None` when it does not answer.
fn health_body(url: &str, timeout: Duration, key: Option<&str>) -> Option<serde_json::Value> {
    let agent = ureq::AgentBuilder::new().timeout(timeout).build();
    let response = crate::runtime::engine::with_key(agent.get(url), key)
        .call()
        .ok()?;
    serde_json::from_str(&response.into_string().ok()?).ok()
}

impl Ops for SystemOps<'_> {
    fn engine_up(&self) -> bool {
        self.health()
    }

    fn running_sha256(&self, wait_secs: u64) -> Option<String> {
        let url = format!("{}{}", self.cfg.origin(), self.cfg.health_path);
        let deadline = Instant::now() + Duration::from_secs(wait_secs);
        loop {
            let sha = health_body(
                &url,
                Duration::from_millis(self.cfg.timeouts.health_ms),
                crate::runtime::engine::engine_key(),
            )
            .and_then(|body| {
                body.get("exe_sha256")
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
            });
            if sha.is_some() || Instant::now() >= deadline {
                return sha;
            }
            std::thread::sleep(Duration::from_millis(self.cfg.timeouts.poll_ms));
        }
    }

    fn wait_up(&self, secs: u64) -> bool {
        let deadline = Instant::now() + Duration::from_secs(secs);
        loop {
            if self.health() {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(self.cfg.timeouts.poll_ms));
        }
    }

    fn register(&self) -> Result<(), String> {
        supervisor::register(self.cfg, &self.engine)
    }

    fn start_supervised(&self) -> Result<(), String> {
        supervisor::start(self.cfg)
    }

    /// The engine on its own, outside the app's process tree so it outlives
    /// the window, its output appended to the log.
    fn start_direct(&self) -> Result<(), String> {
        let log = |path: &Path| {
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .map_err(|e| format!("{}: {e}", path.display()))
        };
        let out = log(&self.cfg.console_log)?;
        let err = out.try_clone().map_err(|e| e.to_string())?;
        let mut cmd = self.command(&self.cfg.commands.serve);
        cmd.stdin(Stdio::null()).stdout(out).stderr(err);
        cmd.spawn()
            .map(drop)
            .map_err(|e| format!("{}: {e}", self.engine.display()))
    }

    fn stop(&self) -> Result<(), String> {
        let mut said = Vec::new();
        let status = self.stream(self.command(&self.cfg.commands.stop), &mut |l| match l {
            Line::Out(l) | Line::Err(l) => said.push(l),
        })?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("{} ({status})", said.join(" ").trim()))
        }
    }

    fn install(&self, line: &mut dyn FnMut(String)) -> Result<(), String> {
        let mut cmd = self.command(&self.cfg.commands.install);
        for model in &self.cfg.models {
            cmd.env(&model.url_env, &model.url)
                .env(&model.sha256_env, &model.sha256);
        }
        let mut last = String::new();
        let status = self.stream(cmd, &mut |l| {
            let text = match l {
                Line::Out(t) | Line::Err(t) => t,
            };
            if !text.trim().is_empty() {
                last = text.clone();
                line(text);
            }
        })?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("{last} ({status})"))
        }
    }

    fn setup(
        &self,
        step: &mut dyn FnMut(SetupStep),
        line: &mut dyn FnMut(String),
    ) -> Result<(), String> {
        let status = self.stream(self.command(&self.cfg.commands.setup), &mut |l| match l {
            Line::Out(text) => match serde_json::from_str::<SetupStep>(text.trim()) {
                Ok(s) => step(s),
                Err(_) if !text.trim().is_empty() => line(text),
                Err(_) => {}
            },
            Line::Err(text) if !text.trim().is_empty() => line(text),
            Line::Err(_) => {}
        })?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("setup exited with {status}"))
        }
    }

    fn read_stamp(&self) -> Option<Stamp> {
        let text = std::fs::read_to_string(&self.cfg.stamp_file).ok()?;
        serde_json::from_str(&text).ok()
    }

    fn write_stamp(&self, stamp: &Stamp) -> Result<(), String> {
        let path = &self.cfg.stamp_file;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        }
        let body = serde_json::to_vec_pretty(stamp).map_err(|e| e.to_string())?;
        // Written whole, then moved into place, so a crash leaves the old stamp.
        let tmp = path.with_extension("tmp");
        let mut file =
            std::fs::File::create(&tmp).map_err(|e| format!("{}: {e}", tmp.display()))?;
        file.write_all(&body)
            .map_err(|e| format!("{}: {e}", tmp.display()))?;
        drop(file);
        std::fs::rename(&tmp, path).map_err(|e| format!("{}: {e}", path.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    /// Security review, 2026-10-24. Fails if a release build (allow_path
    /// false) ever takes the guard from PATH, or if the bundled one loses.
    #[test]
    fn a_release_build_takes_the_guard_only_from_the_bundle() {
        let bundled = PathBuf::from("/app/engine");
        let planted = || Some(PathBuf::from("/tmp/evil/engine"));
        assert_eq!(engine_cli_from(None, false, planted), None);
        assert_eq!(
            engine_cli_from(Some(bundled.clone()), false, planted),
            Some(bundled.clone())
        );
        assert_eq!(
            engine_cli_from(Some(bundled.clone()), true, planted),
            Some(bundled)
        );
        assert_eq!(
            engine_cli_from(None, true, planted),
            Some(PathBuf::from("/tmp/evil/engine"))
        );
    }

    /// An engine answering one health check as `service`, handing back what it was asked.
    fn engine(status: &str, service: &str) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/memory/health", listener.local_addr().unwrap());
        let status = status.to_string();
        let service = service.to_string();
        let served = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut asked = Vec::new();
            let mut buf = [0u8; 1024];
            while !asked.ends_with(b"\r\n\r\n") {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                asked.extend_from_slice(&buf[..n]);
            }
            let body = format!(r#"{{"ok":true,"service":"{service}"}}"#);
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            String::from_utf8_lossy(&asked).to_ascii_lowercase()
        });
        (url, served)
    }

    #[test]
    fn the_health_check_carries_the_box_key_and_a_desktop_sends_none() {
        let wait = Duration::from_secs(5);
        let (url, served) = engine("200 OK", "inmem");
        assert!(healthy(&url, wait, &["inmem"], Some("box-key-123")));
        let asked = served.join().unwrap();
        assert!(
            asked.contains("authorization: bearer box-key-123\r\n"),
            "{asked}"
        );

        let (url, served) = engine("200 OK", "inmem");
        assert!(healthy(&url, wait, &["inmem"], None));
        assert!(!served.join().unwrap().contains("authorization"));

        // An engine that refuses the call is not up, whatever its body says.
        let (url, served) = engine("401 Unauthorized", "inmem");
        assert!(!healthy(&url, wait, &["inmem"], None));
        served.join().unwrap();
    }

    /// WATCHMAN FINDS THE ENGINE UNDER EITHER NAME. An engine started before the rename answers its
    /// health check as `incord-memory-service`; taking it for nothing would install and start a
    /// second engine beside it. Any other answer is not this engine.
    #[test]
    fn the_health_check_accepts_the_engines_name_and_the_old_one() {
        let wait = Duration::from_secs(5);
        let cfg = EngineConfig::load(
            None,
            &Machine {
                home: "/home/ada".into(),
                user: "ada".into(),
                incord_home: None,
                agent_config_dir: None,
            },
        )
        .unwrap();
        assert_eq!(cfg.service_names(), vec!["inmem", "incord-memory-service"]);
        for (service, accepted) in [
            ("inmem", true),
            ("incord-memory-service", true),
            ("another-engine", false),
        ] {
            let (url, served) = engine("200 OK", service);
            assert_eq!(
                healthy(&url, wait, &cfg.service_names(), None),
                accepted,
                "{service}"
            );
            served.join().unwrap();
        }
    }

    /// WATCHMAN FINDS THE ENGINE FILE UNDER EITHER NAME: a folder of a machine installed under the old
    /// name holds only the old file until the installer replaces it, and with both the new name wins.
    #[test]
    fn the_engine_file_is_found_under_its_name_or_the_old_one() {
        let dir = crate::test_dir::TestDir::new("engine-lookup");
        let cfg = EngineConfig::load(
            None,
            &Machine {
                home: "/home/ada".into(),
                user: "ada".into(),
                incord_home: None,
                agent_config_dir: None,
            },
        )
        .unwrap();
        assert_eq!(engine_in(&dir, &cfg), None, "no engine shipped");
        std::fs::write(dir.join(cfg.old_file_name()), b"old").unwrap();
        assert_eq!(
            engine_in(&dir, &cfg),
            Some(dir.join(cfg.old_file_name())),
            "only the old name is there"
        );
        std::fs::write(dir.join(cfg.file_name()), b"new").unwrap();
        assert_eq!(
            engine_in(&dir, &cfg),
            Some(dir.join(cfg.file_name())),
            "both: the new name wins"
        );
    }

    #[test]
    fn models_gate_holds_until_voice_and_all_counted_models_download_and_warm() {
        let sources = serde_json::json!({
            "speech_model": "fast",
            "model_packs": [
                { "id": "search" },
                { "id": "text" },
                { "id": "speech" },
                { "id": "speech-small" },
                { "id": "voice" },
                { "id": "language" }
            ]
        });
        let report = |voice_dl: &str, voice_warm: &str, lang_dl: &str, lang_warm: &str| {
            serde_json::json!({
                "models": [
                    { "id": "search", "download": { "state": "ready" }, "warm": { "state": "warm" } },
                    { "id": "text", "download": { "state": "ready" }, "warm": { "state": "exempt" } },
                    { "id": "speech", "choice": "fast", "download": { "state": "ready" }, "warm": { "state": "warm" } },
                    { "id": "speech-small", "choice": "fast", "download": { "state": "none" } },
                    { "id": "voice", "download": { "state": voice_dl }, "warm": { "state": voice_warm } },
                    { "id": "language", "download": { "state": lang_dl }, "warm": { "state": lang_warm } }
                ]
            })
        };
        let empty_skip = HashSet::new();
        assert_eq!(
            eval_models_settled(
                &report("downloading", "none", "queued", "none"),
                &sources,
                &empty_skip
            ),
            ModelsGate::Waiting
        );
        assert_eq!(
            eval_models_settled(
                &report("ready", "warming", "ready", "warm"),
                &sources,
                &empty_skip
            ),
            ModelsGate::Waiting
        );
        assert_eq!(
            eval_models_settled(
                &report("ready", "warm", "ready", "none"),
                &sources,
                &empty_skip
            ),
            ModelsGate::Waiting
        );
        assert_eq!(
            eval_models_settled(
                &report("ready", "warm", "ready", "warm"),
                &sources,
                &empty_skip
            ),
            ModelsGate::Settled
        );
        let skip_lang = HashSet::from(["language".to_string()]);
        assert_eq!(
            eval_models_settled(
                &report("ready", "warm", "ready", "failed"),
                &sources,
                &skip_lang
            ),
            ModelsGate::Settled
        );
        assert_eq!(
            eval_models_settled(&serde_json::json!({ "models": [] }), &sources, &empty_skip),
            ModelsGate::Settled
        );
    }
}
