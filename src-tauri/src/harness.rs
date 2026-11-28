// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;
#[cfg(not(windows))]
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::dirs_home;
use crate::fs::expand_home;
use crate::passwd_identity;

const STDOUT_EVENT: &str = "harness-stdout";
const STDERR_EVENT: &str = "harness-stderr";
const EXIT_EVENT: &str = "harness-exit";
const SSE_EVENT: &str = "harness-sse";
/// The engine's subagent switch (engine `cli/subagent_switch.rs` ENV).
const SUBAGENTS_ENV: &str = "INCORD_SUBAGENTS";
/// Who records an agent's run. Read by the engine's hooks (`run_log.rs`).
const RECORDED_BY_ENV: &str = "INCORD_RECORDED_BY";
const SSE_END_EVENT: &str = "harness-sse-end";

const DEFAULT_PROVIDER_ACCOUNT_ID: &str = "default";

/// How long the exit event waits for the child's last stderr lines. A child
/// that dies on startup explains itself on stderr, and the listener has to see
/// that explanation before the exit that ends the startup attempt. The pipe
/// closes with the child, so the wait only reaches this bound when something
/// the child spawned is still holding stderr open.
const STDERR_DRAIN: Duration = Duration::from_millis(200);

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HarnessAccount {
    provider: String,
    id: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HarnessLine {
    session_id: String,
    line: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HarnessExit {
    session_id: String,
    code: Option<i32>,
    pid: u32,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HarnessSse {
    session_id: String,
    data: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HarnessSseEnd {
    session_id: String,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessHttpResponse {
    pub status: u16,
    pub body: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorBinary {
    pub path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfiguredBinary {
    pub path: String,
    pub args: Option<Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AntigravityBinary {
    pub path: String,
    pub args: Vec<String>,
}

fn antigravity_args() -> Vec<String> {
    if cfg!(target_os = "linux") {
        vec!["--uid=".into()]
    } else {
        Vec::new()
    }
}

struct LiveChild {
    cwd: PathBuf,
    stdin: Mutex<ChildStdin>,
    pid: u32,
    account: Option<HarnessAccount>,
}

struct LiveSse {
    stop: Arc<AtomicBool>,
}

struct HarnessInner {
    children: HashMap<String, Arc<LiveChild>>,
    epochs: HashMap<String, u64>,
}

pub struct HarnessHost {
    inner: Mutex<HarnessInner>,
    sse: Mutex<HashMap<String, Arc<LiveSse>>>,
    runtime_binary_paths: Mutex<Option<HashMap<String, String>>>,
    /// Bumped by `kill_all` so a spawn that started before quit cannot reinsert.
    kill_all_gen: AtomicU64,
}

impl HarnessHost {
    pub(crate) fn has_working_dir(&self, path: &Path) -> bool {
        self.lock_inner()
            .children
            .values()
            .any(|child| crate::worktrees::contains_working_dir(path, &child.cwd))
    }

    /// The agent paths the window set at start (`harness_runtime_binary_paths`),
    /// empty before it has. Read by a device (`runtime/desk.rs`), which never
    /// sets them.
    pub(crate) fn active_binary_paths(&self) -> HashMap<String, String> {
        self.runtime_binary_paths
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
            .unwrap_or_default()
    }

    pub fn new() -> Self {
        Self {
            inner: Mutex::new(HarnessInner {
                children: HashMap::new(),
                epochs: HashMap::new(),
            }),
            sse: Mutex::new(HashMap::new()),
            runtime_binary_paths: Mutex::new(None),
            kill_all_gen: AtomicU64::new(0),
        }
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, HarnessInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn get(&self, session_id: &str) -> Option<Arc<LiveChild>> {
        self.lock_inner().children.get(session_id).cloned()
    }

    /// Whether an agent is running for `session_id` (`runtime/agents.rs`
    /// lets a device reach an OpenCode server only while it runs).
    pub(crate) fn is_running(&self, session_id: &str) -> bool {
        self.get(session_id).is_some()
    }

    /// Each running agent's session and pid, its process group's leader
    /// (`isolate_child`): whose memory `agent_memory.rs` reads.
    pub(crate) fn running_pids(&self) -> Vec<(String, u32)> {
        self.lock_inner()
            .children
            .iter()
            .map(|(session_id, child)| (session_id.clone(), child.pid))
            .collect()
    }

    /// Agents running now: what a shutdown would stop (`shutdown_guard`).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(crate) fn running_count(&self) -> usize {
        self.lock_inner().children.len()
    }

    /// Stamp this spawn and drop any child already registered under the id.
    fn begin_spawn(&self, session_id: &str) -> (u64, u64, Option<Arc<LiveChild>>) {
        let stamped = {
            let mut inner = self.lock_inner();
            let kill_all = self.kill_all_gen.load(Ordering::SeqCst);
            let epoch = inner.epochs.entry(session_id.to_string()).or_insert(0);
            *epoch += 1;
            let epoch = *epoch;
            let prev = inner.children.remove(session_id);
            (epoch, kill_all, prev)
        };
        if stamped.2.is_some() {
            crate::shutdown_guard::changed();
        }
        stamped
    }

    #[cfg(all(test, unix))]
    fn spawn_stamp_current(&self, session_id: &str, epoch: u64, kill_all: u64) -> bool {
        let inner = self.lock_inner();
        self.kill_all_gen.load(Ordering::SeqCst) == kill_all
            && inner.epochs.get(session_id) == Some(&epoch)
    }

    /// Keep the child only if nothing cancelled this spawn while it was forking.
    fn install_spawn(
        &self,
        session_id: String,
        epoch: u64,
        kill_all: u64,
        live: Arc<LiveChild>,
    ) -> Option<Arc<LiveChild>> {
        {
            let mut inner = self.lock_inner();
            if self.kill_all_gen.load(Ordering::SeqCst) != kill_all {
                return Some(live);
            }
            if inner.epochs.get(&session_id) != Some(&epoch) {
                return Some(live);
            }
            if let Some(prev) = inner.children.insert(session_id, live) {
                terminate(prev.pid);
            }
        }
        crate::shutdown_guard::changed();
        None
    }

    fn kill_session(&self, session_id: &str) -> Option<Arc<LiveChild>> {
        let removed = {
            let mut inner = self.lock_inner();
            *inner.epochs.entry(session_id.to_string()).or_insert(0) += 1;
            inner.children.remove(session_id)
        };
        if removed.is_some() {
            crate::shutdown_guard::changed();
        }
        removed
    }

    fn remove_if_pid(&self, session_id: &str, pid: u32) -> Option<Arc<LiveChild>> {
        let removed = {
            let mut inner = self.lock_inner();
            if inner.children.get(session_id).map(|live| live.pid) != Some(pid) {
                return None;
            }
            inner.children.remove(session_id)
        };
        crate::shutdown_guard::changed();
        removed
    }

    fn kill_account(&self, provider: &str, account_id: &str) {
        let children: Vec<(String, Arc<LiveChild>)> = {
            let mut inner = self.lock_inner();
            let session_ids: Vec<String> = inner
                .children
                .iter()
                .filter_map(|(session_id, live)| {
                    let account = live.account.as_ref()?;
                    (account.provider == provider && account.id == account_id)
                        .then(|| session_id.clone())
                })
                .collect();
            session_ids
                .into_iter()
                .filter_map(|session_id| {
                    *inner.epochs.entry(session_id.clone()).or_insert(0) += 1;
                    inner
                        .children
                        .remove(&session_id)
                        .map(|child| (session_id, child))
                })
                .collect()
        };
        for (session_id, _) in &children {
            self.stop_sse(session_id);
        }
        let pids: Vec<u32> = children.iter().map(|(_, child)| child.pid).collect();
        drop(children);
        terminate_all(&pids);
        crate::shutdown_guard::changed();
    }

    pub(crate) fn kill_all(&self) {
        let kids: Vec<Arc<LiveChild>> = {
            let mut inner = self.lock_inner();
            self.kill_all_gen.fetch_add(1, Ordering::SeqCst);
            inner.children.drain().map(|(_, child)| child).collect()
        };
        self.stop_all_sse();
        let pids: Vec<u32> = kids.iter().map(|live| live.pid).collect();
        // Drop stdin before signaling so ACP CLIs that watch the pipe can exit.
        drop(kids);
        terminate_all(&pids);
        crate::shutdown_guard::changed();
    }

    fn insert_sse(&self, session_id: String, live: Arc<LiveSse>) -> Option<Arc<LiveSse>> {
        self.sse
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(session_id, live)
    }

    fn stop_sse(&self, session_id: &str) {
        if let Some(live) = self
            .sse
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id)
        {
            live.stop.store(true, Ordering::SeqCst);
        }
    }

    fn stop_all_sse(&self) {
        let streams: Vec<Arc<LiveSse>> = {
            let mut map = self.sse.lock().unwrap_or_else(|e| e.into_inner());
            map.drain().map(|(_, live)| live).collect()
        };
        for live in streams {
            live.stop.store(true, Ordering::SeqCst);
        }
    }
}

impl Drop for HarnessHost {
    fn drop(&mut self) {
        self.kill_all();
    }
}

/// Resolve the Cursor CLI (`cursor-agent`), never Grok's `agent` shim.
#[tauri::command(async)]
pub fn harness_resolve_cursor() -> Result<CursorBinary, String> {
    resolve_cursor_agent()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| "Cursor CLI not found. Install it and run `agent login`, then retry.".into())
}

/// Resolve the Codex CLI (`codex`).
#[tauri::command(async)]
pub fn harness_resolve_codex() -> Result<CursorBinary, String> {
    resolve_codex()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("codex"))
}

/// "<name> not found. Install it …, then retry." for an agent CLI, from the
/// settings file's `watchman.agent_cli`: the name, where to get it (its address,
/// else its install command) and how to sign in.
pub(crate) fn cli_not_found(id: &str) -> String {
    let entry = &crate::memory_engine::settings().watchman["agent_cli"][id];
    let name = entry["name"].as_str().unwrap_or(id);
    let how = match (entry["install_url"].as_str(), entry["install_command"].as_str()) {
        (Some(url), _) => format!(" from {url}"),
        (None, Some(command)) => format!(" with `{command}`"),
        _ => String::new(),
    };
    let then = match entry["login"].as_str() {
        Some(login) => format!(" and run `{login}`"),
        None => " and authenticate".to_string(),
    };
    format!("{name} not found. Install it{how}{then}, then retry.")
}

/// Resolve the OpenCode CLI (`opencode`).
#[tauri::command(async)]
pub fn harness_resolve_opencode() -> Result<CursorBinary, String> {
    resolve_opencode()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("opencode"))
}

#[tauri::command(async)]
pub fn harness_resolve_configured(
    provider: String,
    binary_path: String,
) -> Result<ConfiguredBinary, String> {
    resolve_harness_binary_override(&provider, &binary_path).map(|path| ConfiguredBinary {
        path: path.to_string_lossy().into_owned(),
        args: (provider == "antigravity").then(antigravity_args),
    })
}

fn initialize_runtime_binary_paths(
    runtime: &Mutex<Option<HashMap<String, String>>>,
    paths: HashMap<String, String>,
) -> HashMap<String, String> {
    let mut runtime = runtime
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if runtime.is_none() {
        *runtime = Some(paths);
    }
    runtime.clone().unwrap_or_default()
}

#[tauri::command]
pub fn harness_runtime_binary_paths(
    host: State<'_, HarnessHost>,
    paths: HashMap<String, String>,
) -> HashMap<String, String> {
    initialize_runtime_binary_paths(&host.runtime_binary_paths, paths)
}

/// Resolve the Claude Code CLI (`claude`).
#[tauri::command(async)]
pub fn harness_resolve_claude() -> Result<CursorBinary, String> {
    resolve_claude()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("claude"))
}

/// Resolve the Pi coding agent CLI (`pi`).
#[tauri::command(async)]
pub fn harness_resolve_pi() -> Result<CursorBinary, String> {
    resolve_pi()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("pi"))
}

/// Resolve the omp (oh-my-pi) coding agent CLI.
#[tauri::command(async)]
pub fn harness_resolve_omp() -> Result<CursorBinary, String> {
    resolve_omp()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("omp"))
}

/// Resolve the Vercel fx coding agent CLI (`fx`), never the JSON viewer of the same name.
#[tauri::command(async)]
pub fn harness_resolve_fx() -> Result<CursorBinary, String> {
    resolve_fx()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("fx"))
}

/// Resolve xAI Grok Build (`grok`).
#[tauri::command(async)]
pub fn harness_resolve_grok() -> Result<CursorBinary, String> {
    resolve_grok()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("grok"))
}

/// Resolve GitHub Copilot CLI (`copilot`), which speaks ACP under `--acp`.
#[tauri::command(async)]
pub fn harness_resolve_copilot() -> Result<CursorBinary, String> {
    resolve_copilot()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("copilot"))
}

/// Resolve Nous Research Hermes Agent (`hermes`).
#[tauri::command(async)]
pub fn harness_resolve_hermes() -> Result<CursorBinary, String> {
    resolve_hermes()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| cli_not_found("hermes"))
}

/// Resolve Incord Code (`incode`), which speaks ACP under `--acp`.
#[tauri::command(async)]
pub fn harness_resolve_incode() -> Result<CursorBinary, String> {
    resolve_incode()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| {
            "Incord Code CLI (`incode`) not found. Install it so `incode --version` runs, then retry."
                .into()
        })
}

/// Antigravity's ACP server is separate from the interactive agy CLI.
#[tauri::command(async)]
pub fn harness_resolve_antigravity() -> Result<AntigravityBinary, String> {
    resolve_antigravity()
        .map(|path| AntigravityBinary {
            path: path.to_string_lossy().into_owned(),
            args: antigravity_args(),
        })
        .ok_or_else(|| {
            "Antigravity ACP server (agy_acp_server.par) not found. Install Antigravity and run `agy` once in Terminal.".into()
        })
}

/// The interactive `agy` CLI, used for one-shot chat replies (its stream-json
/// print mode). Separate from the ACP server above, which Antigravity does not
/// ship for Windows; the CLI it does.
#[tauri::command(async)]
pub fn harness_resolve_agy() -> Result<CursorBinary, String> {
    resolve_agy_cli()
        .map(|path| CursorBinary {
            path: path.to_string_lossy().into_owned(),
        })
        .ok_or_else(|| {
            "Antigravity CLI (agy) not found. Install Antigravity, run `agy` once to sign in, then retry.".into()
        })
}

/// Bind an ephemeral loopback port for `opencode serve`.
#[tauri::command]
pub fn harness_free_port() -> Result<u16, String> {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .map(|addr| addr.port())
        .map_err(|e| format!("Failed to reserve a local port: {e}"))
}

/// A command's whole argument object, read as one `T`. `T`'s fields are the
/// keys the page sends (camelCase, as for plain command arguments), so a
/// command with many arguments takes them as one struct and the call from the
/// page is the same as if each were its own argument.
pub struct Arguments<T>(pub T);

impl<'de, T: serde::de::DeserializeOwned, R: tauri::Runtime> tauri::ipc::CommandArg<'de, R>
    for Arguments<T>
{
    fn from_command(
        command: tauri::ipc::CommandItem<'de, R>,
    ) -> Result<Self, tauri::ipc::InvokeError> {
        let tauri::ipc::InvokeBody::Json(value) = command.message.payload() else {
            return Err(format!("command {} takes JSON arguments", command.name).into());
        };
        T::deserialize(value)
            .map(Arguments)
            .map_err(|e| tauri::Error::InvalidArgs(command.name, command.key, e).into())
    }
}

/// What `harness_spawn` is asked to start: by the page (`child.ts` spawnChild)
/// and by the control interface (`runtime/agents.rs` agents_spawn).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnRequest {
    pub(crate) session_id: String,
    pub(crate) command: String,
    pub(crate) args: Vec<String>,
    pub(crate) cwd: String,
    pub(crate) account: Option<HarnessAccount>,
    pub(crate) binary_provider: Option<String>,
    pub(crate) binary_path: Option<String>,
    pub(crate) subagents_off: Option<bool>,
    /// Set for a chat's agent: everything it says, and what Watchman sends it, goes to the
    /// session event log (`session_events.rs`). Helper spawns (titles, model probes) leave it
    /// out, so they are not logged as sessions.
    #[serde(default)]
    pub(crate) event_log: Option<crate::session_events::EventLogRequest>,
    /// A Chat page agy reply (`antigravityText.ts`): it runs in its own home, whose MCP config holds the chat's
    /// set alone (`memory_engine/chat_board.rs` chat_agy_home; the owner, 2026-11-17: every Chat page agent gets
    /// the same set). agy has no per-run MCP switch. Ignored for any other agent.
    #[serde(default)]
    pub(crate) chat_home: Option<bool>,
    /// An orchestration worker's agy, whose CLI cannot ask before an edit: it runs inside our sandbox's run pool, written
    /// only in its worktree and its own folders (`sandbox_pool.rs` `agy_launch`; the owner, 2026-11-25). Only the window's
    /// wish is carried: the program, the writable folders and the sign-in are decided here, never by the window. Refused
    /// for any other agent, and refused (never started unconfined) when the pool is not set up.
    #[serde(default)]
    pub(crate) sandboxed: Option<bool>,
}

/// Off the main thread: fork/exec, and `apply_gui_env` can wait on the first
/// login-shell read. Callers await this before writing to the child. Kill can
/// still race the fork, so a cancelled spawn must not reinsert the child.
#[tauri::command(async)]
pub fn harness_spawn(
    app: AppHandle,
    host: State<'_, HarnessHost>,
    request: Arguments<SpawnRequest>,
) -> Result<u32, String> {
    let SpawnRequest {
        session_id,
        command,
        args,
        cwd,
        account,
        binary_provider,
        binary_path,
        subagents_off,
        event_log,
        chat_home,
        sandboxed,
    } = request.0;
    let workdir = expand_home(&cwd);
    if !workdir.is_dir() {
        return Err(format!(
            "Working directory does not exist: {}",
            workdir.display()
        ));
    }
    if !is_resolved_harness_binary(&command, binary_provider.as_deref(), binary_path.as_deref()) {
        return Err("harness_spawn: not a resolved harness CLI".to_string());
    }
    // Decided before anything starts: a sandboxed spawn that cannot be confined is not started at all.
    let mut cmd = agent_command(
        &command,
        &args,
        binary_provider.as_deref(),
        sandboxed == Some(true),
        &workdir,
    )?;

    // FIRST, have the engine wire any agent installed since its last pass, and this
    // one even if it has never run (it is named), so its first session already has
    // memory (it waits for no timed pass). Quiet, bounded, and never fails the start
    // (`memory_engine::wire_agents_before_start`).
    crate::memory_engine::wire_agents_before_start(binary_provider.as_deref());

    let _reservation = crate::worktree_lifecycle::reserve_spawn(&workdir)?;
    let (epoch, kill_all, prev) = host.begin_spawn(&session_id);
    if let Some(prev) = prev {
        terminate(prev.pid);
    }

    cmd.current_dir(&workdir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Keyed on the agent's own name, which a sandboxed start keeps.
    prepare_child(&mut cmd, &command);
    if sandboxed == Some(true) {
        prefer_git_bash(&mut cmd);
    }
    if command_basename(&command) == "incode" {
        apply_incode_host_env(
            &mut cmd,
            crate::web_reader::reader_path(&app).as_deref(),
            crate::sandbox_pool::sandbox_pool_available(),
        );
    }
    apply_provider_account(&app, &mut cmd, account.as_ref())?;
    if subagents_off == Some(true) {
        // Settings › Providers › Subagents off, for an agent with no switch of
        // its own (agy): the engine's pre-tool hook, which agy runs with this
        // environment, refuses its subagent tools (engine `cli/subagent_switch.rs`;
        // set from `subagentPrefs.ts` through `child.ts` spawnChild).
        cmd.env(SUBAGENTS_ENV, "off");
    }
    if chat_home == Some(true) && binary_provider.as_deref() == Some("agy") {
        let home = crate::memory_engine::chat_board::agy_chat_home(&app)?;
        std::fs::create_dir_all(&home).map_err(|e| format!("{}: {e}", home.display()))?;
        // agy finds its config under the home (os.UserHomeDir: USERPROFILE on Windows, HOME elsewhere).
        cmd.env("HOME", &home).env("USERPROFILE", &home);
    }
    // An agent running here is recorded by Watchman, so the engine's hooks stay out of the way
    // (engine `run_log.rs` `watchman_records`, `sessionRunLog.ts`).
    cmd.env(RECORDED_BY_ENV, "watchman");

    crate::control::configure_child(&app, &session_id, &mut cmd);

    let mut child =
        spawn_managed(&mut cmd).map_err(|e| format!("Failed to start {command}: {e}"))?;
    let pid = child.id();
    // Its own group (`isolate_child`); stopped with Watchman if Watchman dies,
    // and so is whatever it leaves running.
    let watched = crate::reaper::watch_agent(pid);

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to open harness stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to open harness stdout".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to open harness stderr".to_string())?;

    let live = Arc::new(LiveChild {
        cwd: workdir.clone(),
        stdin: Mutex::new(stdin),
        pid,
        account,
    });
    if let Some(rejected) = host.install_spawn(session_id.clone(), epoch, kill_all, live) {
        // A kill, or a newer spawn, won the race while this one was forking.
        // Returning `Ok` here would hand the caller a dead pid to store as the
        // session's live child, and this child's stdout would be parsed as the
        // stream that replaced it. Reap it without emitting anything.
        terminate(rejected.pid);
        thread::spawn(move || {
            let _ = child.wait();
            drop(watched);
        });
        return Err(SPAWN_CANCELLED.to_string());
    }

    // A chat's agent is logged in full as its output is read, here and not in the window, so
    // the record does not depend on the window being open, visible or keeping up
    // (`session_events.rs`).
    let event_log = event_log
        .as_ref()
        .and_then(|request| crate::session_events::register(&session_id, request));

    let stdout_app = app.clone();
    let stdout_id = session_id.clone();
    thread::spawn(move || {
        for_each_line(BufReader::new(stdout), |line| {
            if event_log.is_some() {
                crate::session_events::record_line(&stdout_id, &line);
            }
            let _ = stdout_app.emit(
                STDOUT_EVENT,
                HarnessLine {
                    session_id: stdout_id.clone(),
                    line,
                },
            );
        });
        // The output has ended: what has gathered is written before this thread does.
        if let Some(token) = event_log {
            crate::session_events::finish(&stdout_id, token);
        }
    });

    let stderr_app = app.clone();
    let stderr_id = session_id.clone();
    let (stderr_drained, stderr_done) = mpsc::channel::<()>();
    thread::spawn(move || {
        for_each_line(BufReader::new(stderr), |line| {
            let _ = stderr_app.emit(
                STDERR_EVENT,
                HarnessLine {
                    session_id: stderr_id.clone(),
                    line,
                },
            );
        });
        drop(stderr_drained);
    });

    let wait_app = app.clone();
    let wait_id = session_id;
    let wait_pid = pid;
    thread::spawn(move || {
        let code = child.wait().ok().and_then(|status| status.code());
        drop(watched);
        if let Some(host) = wait_app.try_state::<HarnessHost>() {
            if host.remove_if_pid(&wait_id, wait_pid).is_some() {
                host.stop_sse(&wait_id);
            }
        }
        // Dropping the sender ends this wait, so it returns as soon as stderr
        // has run dry rather than always costing the full bound.
        let _ = stderr_done.recv_timeout(STDERR_DRAIN);
        let _ = wait_app.emit(
            EXIT_EVENT,
            HarnessExit {
                session_id: wait_id,
                code,
                pid: wait_pid,
            },
        );
    });

    Ok(pid)
}

/// Hands each line of a child's output to `each`, without its line ending. A line that is not
/// valid UTF-8 is decoded with replacement characters instead of ending the read: `lines()`
/// returns an error for it, and stopping there meant every later line of the child (its tool
/// calls, its end-of-turn result) was never read, with nothing to say so. Only a read that
/// really fails (the pipe closed) ends it.
fn for_each_line<R: BufRead>(mut reader: R, mut each: impl FnMut(String)) {
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        match reader.read_until(b'\n', &mut bytes) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if bytes.last() == Some(&b'\n') {
            bytes.pop();
            if bytes.last() == Some(&b'\r') {
                bytes.pop();
            }
        }
        each(String::from_utf8_lossy(&bytes).into_owned());
    }
}

/// A named account's own config folder, made if missing: what its CLI runs with
/// as `CODEX_HOME` / `CLAUDE_CONFIG_DIR`. The UI hands it to the memory engine,
/// which installs Incord's hooks and memory into it
/// (`features/providers/model/accountFolders.ts`). `None` for the default account.
#[tauri::command]
pub fn provider_account_folder(app: AppHandle, provider: String, account_id: String) -> Result<Option<String>, String> {
    Ok(provider_account_dir(&app, &provider, Some(&account_id))?.map(|d| d.to_string_lossy().into_owned()))
}

pub(crate) fn provider_account_dir(
    app: &AppHandle,
    provider: &str,
    account_id: Option<&str>,
) -> Result<Option<PathBuf>, String> {
    let Some(account_id) = account_id.filter(|id| *id != DEFAULT_PROVIDER_ACCOUNT_ID) else {
        return Ok(None);
    };
    let dir = provider_account_path(app, provider, account_id)?;
    std::fs::create_dir_all(&dir).map_err(|error| {
        format!(
            "Could not create the {provider} account directory {}: {error}",
            dir.display()
        )
    })?;
    Ok(Some(dir))
}

pub(crate) fn provider_account_path(
    app: &AppHandle,
    provider: &str,
    account_id: &str,
) -> Result<PathBuf, String> {
    validate_provider_account(provider, account_id)?;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("provider-accounts")
        .join(provider)
        .join(account_id))
}

/// A named (non-default) account of a provider that has account profiles.
pub(crate) fn validate_provider_account(provider: &str, account_id: &str) -> Result<(), String> {
    if provider != "claude" && provider != "codex" {
        return Err("Provider account profiles are not supported for this provider".into());
    }
    if account_id == DEFAULT_PROVIDER_ACCOUNT_ID {
        return Err("The default provider account cannot be removed".into());
    }
    if account_id.is_empty()
        || account_id.len() > 80
        || !account_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("Invalid provider account id".into());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn provider_account_remove(
    app: AppHandle,
    host: State<'_, HarnessHost>,
    provider: String,
    account_id: String,
) -> Result<(), String> {
    let dir = provider_account_path(&app, &provider, &account_id)?;
    host.kill_account(&provider, &account_id);

    #[cfg(target_os = "macos")]
    if provider == "claude" {
        crate::rate_limits::delete_claude_keychain_credentials(&dir)?;
    }
    // An API-key account's key lives in the OS store, not in the profile.
    // (Codex keeps its own in the profile's auth.json, removed below.)
    if provider == "claude" {
        crate::provider_keys::delete_account_key(&provider, &account_id)?;
    }

    let metadata = match std::fs::symlink_metadata(&dir) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(format!(
                "Could not inspect the {provider} account directory {}: {error}",
                dir.display()
            ));
        }
    };
    if metadata.file_type().is_symlink() || metadata.is_file() {
        std::fs::remove_file(&dir)
    } else {
        std::fs::remove_dir_all(&dir)
    }
    .map_err(|error| {
        format!(
            "Could not remove the {provider} account directory {}: {error}",
            dir.display()
        )
    })
}

fn apply_provider_account(
    app: &AppHandle,
    cmd: &mut Command,
    account: Option<&HarnessAccount>,
) -> Result<(), String> {
    let Some(account) = account else {
        return Ok(());
    };
    let Some(dir) = provider_account_dir(app, &account.provider, Some(&account.id))? else {
        return Ok(());
    };
    let api_key = account_api_key(&account.provider, &account.id);
    apply_account_env(cmd, &account.provider, &dir, api_key.as_deref());
    Ok(())
}

/// The key a Claude API-key account runs on. Codex keeps its own in the
/// profile, so it has none here. A store that can't be read leaves the
/// account on its profile's sign-in, and says so.
fn account_api_key(provider: &str, account_id: &str) -> Option<String> {
    if provider != "claude" {
        return None;
    }
    crate::provider_keys::account_key(provider, account_id).unwrap_or_else(|e| {
        eprintln!("[watchman] couldn't read the API key for this Claude account: {e}");
        None
    })
}

/// Point a provider CLI at an account profile. `api_key` is the account's own
/// key (Claude API-key accounts): it goes in after the inherited credentials
/// are stripped, so it is the only one Claude sees.
fn apply_account_env(cmd: &mut Command, provider: &str, dir: &Path, api_key: Option<&str>) {
    match provider {
        "claude" => {
            // Claude scopes both its ordinary config and its macOS Keychain
            // credential to these exact strings. Setting both keeps profiles
            // isolated on every supported platform.
            cmd.env("CLAUDE_CONFIG_DIR", dir)
                .env("CLAUDE_SECURESTORAGE_CONFIG_DIR", dir)
                .env_remove("ANTHROPIC_API_KEY")
                .env_remove("ANTHROPIC_AUTH_TOKEN")
                .env_remove("CLAUDE_CODE_OAUTH_TOKEN");
            if let Some(key) = api_key {
                cmd.env("ANTHROPIC_API_KEY", key);
            }
        }
        "codex" => {
            cmd.env("CODEX_HOME", dir)
                .env_remove("OPENAI_API_KEY")
                .env_remove("CODEX_API_KEY")
                .env_remove("CODEX_ACCESS_TOKEN");
        }
        _ => unreachable!("provider_account_dir validates the provider"),
    }
}

/// A child that stops draining stdin can block `write_all` for minutes, so the
/// write runs on the blocking pool — never on an async worker or the IPC path,
/// where it would starve `harness_kill` and make the wedged child unrecoverable.
#[tauri::command]
pub async fn harness_write(
    host: State<'_, HarnessHost>,
    session_id: String,
    line: String,
    origin: Option<Vec<crate::session_events::PromptPart>>,
) -> Result<(), String> {
    let live = host
        .get(&session_id)
        .ok_or_else(|| "Harness process is not running".to_string())?;
    // What Watchman tells a logged agent (the owner's prompt, a permission answer, an
    // interrupt) is recorded before it is written: the agent may answer before this returns,
    // and the log keeps the order things happened in. The agent does not echo any of it.
    // `origin` says who wrote each part of a prompt (the owner, or Watchman and why); a write
    // that does not say is logged as Watchman's, never as the owner's.
    crate::session_events::record_sent(&session_id, &line, origin);
    tauri::async_runtime::spawn_blocking(move || {
        let mut stdin = live.stdin.lock().unwrap_or_else(|e| e.into_inner());
        stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.write_all(b"\n"))
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("Failed to write to harness: {e}"))
    })
    .await
    .map_err(|e| format!("Harness write task failed: {e}"))?
}

/// `async` dispatch keeps kill executable while a sibling `harness_write` is
/// blocked on a wedged child's stdin.
#[tauri::command(async)]
pub fn harness_kill(host: State<'_, HarnessHost>, session_id: String) -> Result<(), String> {
    host.stop_sse(&session_id);
    if let Some(live) = host.kill_session(&session_id) {
        terminate(live.pid);
    }
    Ok(())
}

/// Off the main thread: `kill_all` waits for the children to die before it
/// returns, and a window close calls this while the app keeps running.
#[tauri::command(async)]
pub fn harness_kill_all(host: State<'_, HarnessHost>) -> Result<(), String> {
    host.kill_all();
    Ok(())
}

/// Marks a request of a chat's OpenCode server for the session event log (`session_events.rs`):
/// the Watchman session it is for and, for a prompt, who wrote each part of it. Without it the
/// request is not logged (a model list, a read).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpLog {
    pub session_id: String,
    #[serde(default)]
    pub origin: Option<Vec<crate::session_events::PromptPart>>,
}

#[tauri::command]
pub async fn harness_http(
    url: String,
    method: String,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout_ms: Option<u64>,
    log: Option<HttpLog>,
) -> Result<HarnessHttpResponse, String> {
    // What Watchman asks a logged agent is recorded before it is sent, in the order it
    // happened, as `harness_write` does; the line holds the method, path and body, never a
    // header (`session_events_opencode.rs` `http_line`).
    if let Some(log) = log {
        assert_loopback(&url)?;
        let line = crate::session_events_opencode::http_line(&method, &url, body.as_deref());
        crate::session_events::record_sent(&log.session_id, &line, log.origin);
    }
    tauri::async_runtime::spawn_blocking(move || {
        assert_loopback(&url)?;
        let timeout = Duration::from_millis(timeout_ms.unwrap_or(30_000).max(1));
        let agent = ureq::AgentBuilder::new().timeout(timeout).build();
        let mut request = agent.request(&method, &url);
        if let Some(headers) = &headers {
            for (key, value) in headers {
                request = request.set(key, value);
            }
        }
        let result = match body {
            Some(payload) => request.send_string(&payload),
            None => request.call(),
        };
        match result {
            Ok(response) => read_http_response(response),
            Err(ureq::Error::Status(status, response)) => {
                let body = response.into_string().unwrap_or_default();
                Ok(HarnessHttpResponse { status, body })
            }
            Err(error) => Err(format!("OpenCode HTTP failed: {error}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn harness_sse_open(
    app: AppHandle,
    host: State<HarnessHost>,
    session_id: String,
    url: String,
    headers: Option<HashMap<String, String>>,
    event_log: Option<crate::session_events::EventLogRequest>,
) -> Result<(), String> {
    assert_loopback(&url)?;
    host.stop_sse(&session_id);
    let stop = Arc::new(AtomicBool::new(false));
    host.insert_sse(
        session_id.clone(),
        Arc::new(LiveSse {
            stop: Arc::clone(&stop),
        }),
    );

    // A chat's OpenCode events are logged in full as they are read here, and not in the window,
    // so the record does not depend on the window being open (`session_events_opencode.rs`).
    let logged = event_log
        .as_ref()
        .and_then(|request| crate::session_events::register(&session_id, request));

    thread::spawn(move || {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(10))
            .timeout_read(Duration::from_secs(60 * 60 * 6))
            .timeout_write(Duration::from_secs(30))
            .build();
        let mut request = agent.get(&url).set("Accept", "text/event-stream");
        if let Some(headers) = &headers {
            for (key, value) in headers {
                request = request.set(key, value);
            }
        }
        let result = request.call();
        if stop.load(Ordering::SeqCst) {
            emit_sse_end(&app, &session_id, None);
        } else {
            match result {
                Ok(response) => {
                    let reader = BufReader::new(response.into_reader());
                    read_sse(reader, &app, &session_id, &stop, logged.is_some());
                    emit_sse_end(&app, &session_id, None);
                }
                Err(error) => {
                    emit_sse_end(
                        &app,
                        &session_id,
                        Some(format!("OpenCode event stream failed: {error}")),
                    );
                }
            }
        }
        // The stream has ended: what has gathered is written before this thread does.
        if let Some(token) = logged {
            crate::session_events::finish(&session_id, token);
        }
    });

    Ok(())
}

#[tauri::command]
pub fn harness_sse_close(host: State<HarnessHost>, session_id: String) -> Result<(), String> {
    host.stop_sse(&session_id);
    Ok(())
}

fn read_http_response(response: ureq::Response) -> Result<HarnessHttpResponse, String> {
    let status = response.status();
    let body = response
        .into_string()
        .map_err(|e| format!("Failed to read OpenCode response: {e}"))?;
    Ok(HarnessHttpResponse { status, body })
}

fn read_sse<R: BufRead>(
    reader: R,
    app: &AppHandle,
    session_id: &str,
    stop: &AtomicBool,
    logged: bool,
) {
    let mut data = String::new();
    for line in reader.lines() {
        if stop.load(Ordering::SeqCst) {
            break;
        }
        let Ok(line) = line else { break };
        if line.starts_with(':') {
            continue;
        }
        if line.is_empty() {
            if data.is_empty() {
                continue;
            }
            let payload = std::mem::take(&mut data);
            if logged {
                crate::session_events::record_line(session_id, &payload);
            }
            let _ = app.emit(
                SSE_EVENT,
                HarnessSse {
                    session_id: session_id.to_string(),
                    data: payload,
                },
            );
            continue;
        }
        if let Some(rest) = line.strip_prefix("data:") {
            let piece = rest.strip_prefix(' ').unwrap_or(rest);
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(piece);
        }
    }
}

fn emit_sse_end(app: &AppHandle, session_id: &str, error: Option<String>) {
    let _ = app.emit(
        SSE_END_EVENT,
        HarnessSseEnd {
            session_id: session_id.to_string(),
            error,
        },
    );
}

fn assert_loopback(url: &str) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("http://127.0.0.1:")
        || lower.starts_with("http://127.0.0.1/")
        || lower.starts_with("http://localhost:")
        || lower.starts_with("http://localhost/")
    {
        return Ok(());
    }
    Err("OpenCode HTTP is limited to localhost".into())
}

const EXEC_ALLOWED_ARGS: &[&[&str]] = &[
    &["--version"],
    &["--list-models"],
    &["models", "--verbose"],
    &["models", "--json"],
    &["models"],
    &["status", "--json"],
    &["agent", "list"],
];

// OpenCode 2.x runs as a background service; other providers' CLIs may give
// these subcommands unrelated meanings, so they stay OpenCode-only. Asked by
// src/integrations/harness/providers/opencode/opencodeService.ts.
const OPENCODE_EXEC_ALLOWED_ARGS: &[&[&str]] = &[
    &["service", "status"],
    &["service", "start"],
    &["service", "get", "password"],
];

fn exec_args_allowed(binary_provider: Option<&str>, args: &[String]) -> bool {
    let matches = |a: &&[&str]| a.len() == args.len() && a.iter().zip(args).all(|(x, y)| x == y);
    EXEC_ALLOWED_ARGS.iter().any(matches)
        || (binary_provider == Some("opencode") && OPENCODE_EXEC_ALLOWED_ARGS.iter().any(matches))
}

/// Incode run by Watchman (the owner, 2026-11-26: Incode is Watchman's own coder, its features that Watchman already has
/// are off): `INCODE_HOST=watchman` turns off Incode's own orchestrator (`/run`, `/roadmap`), worktrees (`/worktree`)
/// and web tools, since Watchman's run; its `/undo` and `/rewind` stay (the owner, 2026-11-26: they put files back as a
/// turn found them, which Watchman's rewind does not). `INCODE_HOST_INBROWSE` names the browser Watchman ships
/// (its web reader, started by Incode as an MCP server, `<reader> mcp`) with the engine for its OCR. The reader's path is
/// set here, never by the webview, so the window cannot name a program for Incode to run. Incode side:
/// incord-code `src/hosted.rs`. Where Watchman's sandbox run pool is set up and confines writes (`pool`), Incode runs
/// every command through that same insbx (`INCODE_SANDBOX_ENGINE=insbx`, found beside Incode, both shipped beside
/// Watchman), confined to the session's folders like agy's workers; elsewhere Incode keeps its own built-in sandbox.
/// Called by `harness_spawn` for an `incode` command.
fn apply_incode_host_env(cmd: &mut Command, reader: Option<&Path>, pool: bool) {
    cmd.env(INCODE_HOST_ENV, INCODE_HOST_WATCHMAN);
    if let Some(engine) = crate::memory_engine::engine_cli() {
        cmd.env("INCORD_ENGINE_BIN", engine);
    }
    if pool {
        cmd.env(INCODE_SANDBOX_ENGINE_ENV, "insbx");
    } else {
        cmd.env_remove(INCODE_SANDBOX_ENGINE_ENV);
    }
    match reader {
        Some(reader) => {
            cmd.env(INCODE_HOST_INBROWSE_ENV, reader)
                .env("INBROWSE_OCR_URL", crate::runtime::engine::default_origin());
        }
        None => {
            cmd.env_remove(INCODE_HOST_INBROWSE_ENV);
        }
    }
}

const INCODE_HOST_ENV: &str = "INCODE_HOST";
const INCODE_HOST_WATCHMAN: &str = "watchman";
const INCODE_HOST_INBROWSE_ENV: &str = "INCODE_HOST_INBROWSE";
/// incord-code `src/sandbox/mod.rs` `SANDBOX_ENGINE_ENV`.
const INCODE_SANDBOX_ENGINE_ENV: &str = "INCODE_SANDBOX_ENGINE";

/// A sandboxed agent's `bash` is Git Bash: Git for Windows' `bin` folder goes ahead of the rest of its PATH. On the PATH
/// Windows gives, `bash` is `System32\bash.exe`, the WSL launcher, which a sandbox account may not use (measured
/// 2026-11-26: a sandboxed agy's `bash -c` failed with "Access is denied", Bash/E_ACCESSDENIED, while Git Bash works in
/// the sandbox). Git's root is found from `git.exe` on the agent's PATH (`<root>\cmd\git.exe`). Nothing changes when
/// Git for Windows is not there. Called by `harness_spawn` after `prepare_child` set the PATH.
fn prefer_git_bash(cmd: &mut Command) {
    #[cfg(windows)]
    {
        let current: std::ffi::OsString = cmd
            .get_envs()
            .find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
            .and_then(|(_, v)| v.map(std::ffi::OsStr::to_os_string))
            .unwrap_or_default();
        let Some(git) = which_in_path(&current.to_string_lossy(), "git") else {
            return;
        };
        let Some(bin) = git.parent().and_then(Path::parent).map(|root| root.join("bin")) else {
            return;
        };
        if !bin.join("bash.exe").is_file() {
            return;
        }
        let mut parts = vec![bin];
        parts.extend(std::env::split_paths(&current));
        if let Ok(joined) = std::env::join_paths(parts) {
            cmd.env("PATH", joined);
        }
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// The agent's process for `harness_spawn`: the verified `command` itself, or, for a `sandboxed` agy worker, that
/// command run by insbx inside the run pool (`sandbox_pool.rs` `agy_launch`), whose pipes are the agent's. A sandboxed
/// spawn of any other agent, or one this machine cannot confine, is refused rather than started unconfined.
fn agent_command(
    command: &str,
    args: &[String],
    binary_provider: Option<&str>,
    sandboxed: bool,
    workdir: &Path,
) -> Result<Command, String> {
    if !sandboxed {
        let mut cmd = Command::new(command);
        cmd.args(args);
        return Ok(cmd);
    }
    if binary_provider != Some("agy") {
        return Err("harness_spawn: only an agy worker runs in the sandbox pool".to_string());
    }
    let launch = crate::sandbox_pool::agy_launch(&workdir.to_string_lossy())?;
    let mut cmd = Command::new(&launch.program);
    cmd.args(&launch.args).arg(command).args(args);
    Ok(cmd)
}

/// Must be a path a resolver would hand back, not an arbitrary binary
/// that merely shares a file name.
pub(crate) fn is_resolved_harness_binary(
    command: &str,
    binary_provider: Option<&str>,
    binary_path: Option<&str>,
) -> bool {
    let Some(provider) = binary_provider else {
        return false;
    };
    let resolved = match binary_path {
        Some(binary_path) => resolve_harness_binary_override(provider, binary_path),
        None => resolve_harness_binary_default(provider)
            .ok_or_else(|| format!("Unsupported configured harness provider: {provider}")),
    };
    resolved.is_ok_and(|path| path == Path::new(command))
}

/// The program the desktop runs for `provider`, and the configured path it
/// came from: the path the window chose at start (`active_binary_paths`),
/// else where the agent is installed. For a device (`runtime/agents.rs`),
/// which names the agent and never the program; `harness_spawn` and
/// `harness_exec` check the answer again with `is_resolved_harness_binary`.
pub(crate) fn desktop_harness_binary(
    host: &HarnessHost,
    provider: &str,
) -> Result<(String, Option<String>), String> {
    let configured = host
        .active_binary_paths()
        .get(provider)
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty());
    let path = match configured.as_deref() {
        Some(binary_path) => resolve_harness_binary_override(provider, binary_path)?,
        None => resolve_harness_binary_default(provider)
            .ok_or_else(|| format!("{provider} isn't installed on this computer"))?,
    };
    Ok((path.to_string_lossy().into_owned(), configured))
}

/// One-shot capture of stdout (used for `cursor-agent --list-models`).
#[tauri::command]
pub async fn harness_exec(
    command: String,
    args: Vec<String>,
    cwd: Option<String>,
    binary_provider: Option<String>,
    binary_path: Option<String>,
) -> Result<String, String> {
    if !exec_args_allowed(binary_provider.as_deref(), &args) {
        return Err("harness_exec: unsupported arguments".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        if !is_resolved_harness_binary(&command, binary_provider.as_deref(), binary_path.as_deref())
        {
            return Err("harness_exec: not a resolved harness CLI".to_string());
        }
        exec_capture(&command, &args, cwd.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn exec_capture(command: &str, args: &[String], cwd: Option<&str>) -> Result<String, String> {
    let output = exec_output(command, args, cwd, EXEC_TIMEOUT)?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    if output.status.success() || !stdout.trim().is_empty() {
        return Ok(stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    Err(stderr.trim().to_string())
}

const EXEC_TIMEOUT: Duration = Duration::from_secs(15);

/// [`exec_output`], with `input` written to the command's stdin and stdin
/// then closed: for a CLI that reads a value it must not see on its command
/// line (`claude plugin configure --values-stdin`, `inbrowse_plugin.rs`).
pub(crate) fn exec_output_with_input(
    command: &str,
    args: &[String],
    input: &[u8],
    timeout: Duration,
) -> Result<std::process::Output, String> {
    use std::io::Write;
    let mut cmd = Command::new(command);
    cmd.args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    prepare_child(&mut cmd, command);
    let mut child = spawn_managed(&mut cmd).map_err(|e| format!("Failed to run {command}: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(input).map_err(|e| format!("Failed to write to {command}: {e}"))?;
    }
    let pid = child.id();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    match rx.recv_timeout(timeout) {
        Ok(Ok(output)) => Ok(output),
        Ok(Err(e)) => Err(format!("Failed to run {command}: {e}")),
        Err(_) => {
            terminate(pid);
            Err(format!("{command} timed out"))
        }
    }
}

pub(crate) fn exec_output(
    command: &str,
    args: &[String],
    cwd: Option<&str>,
    timeout: Duration,
) -> Result<std::process::Output, String> {
    let mut cmd = Command::new(command);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    prepare_child(&mut cmd, command);
    if let Some(dir) = cwd {
        let workdir = expand_home(dir);
        if workdir.is_dir() {
            cmd.current_dir(workdir);
        }
    }
    output_within(&mut cmd, command, timeout)
}

/// Runs the prepared `cmd` (named `command` in errors) to the end, or stops it after `timeout`.
fn output_within(
    cmd: &mut Command,
    command: &str,
    timeout: Duration,
) -> Result<std::process::Output, String> {
    let child = spawn_managed(cmd).map_err(|e| format!("Failed to run {command}: {e}"))?;
    let pid = child.id();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });

    match rx.recv_timeout(timeout) {
        Ok(Ok(output)) => Ok(output),
        Ok(Err(e)) => Err(format!("Failed to run {command}: {e}")),
        Err(_) => {
            terminate(pid);
            Err(format!("{command} timed out"))
        }
    }
}

/// What a Chat page Codex reply may keep of Codex's own MCP setup (the owner, 2026-11-17: every Chat page agent
/// gets the same set, the board, memory and the enabled news sources, nothing else): the servers Codex has for this
/// account and folder, as `codex mcp list --json` reads them (its config, profile and project files), and whether
/// its `whiteboard` is this install's board (`chat_board.rs` codex_chat_servers). `codexChat.ts` turns that into
/// the `-c` overrides the reply's `codex app-server` starts with.
#[tauri::command]
pub async fn chat_codex_servers(
    app: AppHandle,
    command: String,
    binary_path: Option<String>,
    cwd: String,
    account: Option<HarnessAccount>,
) -> Result<crate::memory_engine::chat_board::CodexChatServers, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !is_resolved_harness_binary(&command, Some("codex"), binary_path.as_deref()) {
            return Err("chat_codex_servers: not a resolved Codex CLI".to_string());
        }
        let mut cmd = Command::new(&command);
        cmd.args(["mcp", "list", "--json"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        prepare_child(&mut cmd, &command);
        let workdir = expand_home(&cwd);
        if workdir.is_dir() {
            cmd.current_dir(workdir);
        }
        apply_provider_account(&app, &mut cmd, account.as_ref())?;
        let output = output_within(&mut cmd, &command, EXEC_TIMEOUT)?;
        if !output.status.success() {
            let said = String::from_utf8_lossy(&output.stderr);
            return Err(format!("codex mcp list failed: {}", said.trim()));
        }
        let list: serde_json::Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| format!("codex mcp list --json was not JSON: {e}"))?;
        Ok(crate::memory_engine::chat_board::codex_chat_servers(&list))
    })
    .await
    .map_err(|e| e.to_string())?
}

const KILL_ESCALATE: Duration = Duration::from_secs(2);
/// Quit and `Drop` cannot wait on a detached escalate thread — the process
/// exits first and isolated harness groups stay behind as PID-1 orphans.
#[cfg(not(windows))]
const KILL_ALL_GRACE: Duration = Duration::from_millis(300);
#[cfg(not(windows))]
const KILL_ALL_KILL_WAIT: Duration = Duration::from_millis(150);
const HARNESS_PARENT_ENV: &str = "WATCHMAN_HARNESS_PARENT";

/// An interactive shell has to source the user's whole rc file; nvm alone can
/// take a second.
#[cfg(not(windows))]
const LOGIN_SHELL_TIMEOUT: Duration = Duration::from_secs(5);

/// A spawn that was cancelled mid-fork. The session it was starting is already
/// gone or already replaced, so callers must not register this child.
const SPAWN_CANCELLED: &str = "Harness start was cancelled";

/// Its own process group, so one signal reaches the whole tree, plus the
/// marker a later launch reads to recognise what this run left behind. Every
/// harness spawn goes through here, probes included: a `--help` probe that
/// hangs is a `node` process too, and an unmarked one is unreapable.
fn isolate_child(cmd: &mut Command) {
    cmd.env(HARNESS_PARENT_ENV, std::process::id().to_string());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = cmd;
    }
}

pub(crate) fn spawn_managed(cmd: &mut Command) -> std::io::Result<std::process::Child> {
    #[cfg(windows)]
    {
        crate::windows::spawn_managed(cmd)
    }
    #[cfg(unix)]
    {
        spawn_retrying_text_file_busy(cmd)
    }
    #[cfg(not(any(unix, windows)))]
    {
        cmd.spawn()
    }
}

/// Linux refuses to `execve` a file that any process holds open for writing,
/// and whether one does is not ours to decide: a sibling thread's spawn
/// inherits our write handles for the moment before it execs its own program.
/// So a binary written seconds ago — a CLI mid-upgrade, or a `--version` probe
/// of a path the user just pointed us at — can be briefly unrunnable rather
/// than wrong, and reporting it as invalid is the wrong answer.
#[cfg(unix)]
fn spawn_retrying_text_file_busy(cmd: &mut Command) -> std::io::Result<std::process::Child> {
    const ATTEMPTS: u32 = 4;
    for attempt in 1..ATTEMPTS {
        match cmd.spawn() {
            Err(e) if is_text_file_busy(&e) => thread::sleep(Duration::from_millis(20) * attempt),
            settled => return settled,
        }
    }
    cmd.spawn()
}

#[cfg(unix)]
fn is_text_file_busy(error: &std::io::Error) -> bool {
    error.raw_os_error() == Some(libc::ETXTBSY)
}

fn terminate(pid: u32) {
    terminate_after(pid, KILL_ESCALATE);
}

fn terminate_after(pid: u32, escalate: Duration) {
    if pid == 0 || pid == 1 {
        return;
    }
    #[cfg(windows)]
    {
        let _ = escalate;
        signal_tree(pid, TreeSignal::Kill);
    }
    #[cfg(not(windows))]
    {
        signal_tree(pid, TreeSignal::Term);
        thread::spawn(move || {
            thread::sleep(escalate);
            if tree_alive(pid) {
                signal_tree(pid, TreeSignal::Kill);
            }
        });
    }
}

/// SIGTERM every tree, then SIGKILL whatever is still standing, before return.
pub(crate) fn terminate_all(pids: &[u32]) {
    let pids: Vec<u32> = pids.iter().copied().filter(|pid| *pid > 1).collect();
    #[cfg(windows)]
    for pid in pids {
        signal_tree(pid, TreeSignal::Kill);
    }
    #[cfg(not(windows))]
    {
        if pids.is_empty() {
            return;
        }
        for pid in &pids {
            signal_tree(*pid, TreeSignal::Term);
        }
        wait_until_dead(&pids, Instant::now() + KILL_ALL_GRACE);
        let remaining: Vec<u32> = pids
            .iter()
            .copied()
            .filter(|pid| tree_alive(*pid))
            .collect();
        if remaining.is_empty() {
            return;
        }
        for pid in &remaining {
            signal_tree(*pid, TreeSignal::Kill);
        }
        wait_until_dead(&remaining, Instant::now() + KILL_ALL_KILL_WAIT);
    }
}

/// The thread that owns each `Child` reaps it, so a killed leader stops
/// answering `kill(pid, 0)` within a poll or two. Reaping here instead would
/// race that thread for the exit status and free the pid while we still signal
/// it.
#[cfg(not(windows))]
fn wait_until_dead(pids: &[u32], until: Instant) {
    while Instant::now() < until {
        if pids.iter().all(|pid| !tree_alive(*pid)) {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
}

enum TreeSignal {
    #[cfg(not(windows))]
    Term,
    Kill,
}

fn signal_tree(pid: u32, signal: TreeSignal) {
    #[cfg(unix)]
    {
        let sig = match signal {
            TreeSignal::Term => libc::SIGTERM,
            TreeSignal::Kill => libc::SIGKILL,
        };
        let ipid = pid as i32;
        unsafe {
            // Every child is isolated with process_group(0), so its pid is the
            // stable group id even after the leader exits. Signal the group
            // first; looking it up through a dead leader loses descendants
            // that ignored SIGTERM and prevents the SIGKILL escalation.
            libc::kill(-ipid, sig);
            libc::kill(ipid, sig);
        }
    }
    #[cfg(windows)]
    {
        let _ = signal;
        let _ = crate::windows::kill_tree(pid);
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = signal;
        let _ = Command::new("kill").arg(pid.to_string()).status();
    }
}

#[cfg(not(windows))]
fn tree_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let ipid = pid as i32;
        unsafe { libc::kill(ipid, 0) == 0 || libc::kill(-ipid, 0) == 0 }
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

#[cfg(unix)]
fn process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        unsafe { libc::kill(pid as i32, 0) == 0 }
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

#[cfg(any(unix, test))]
#[derive(Debug, Clone)]
struct ProcessSnapshot {
    pid: u32,
    ppid: u32,
    args: String,
    harness_parent: Option<u32>,
}

/// Kill harness trees left behind by a previous Watchman that exited
/// before SIGKILL ran (crash, force-quit, or the detached escalate thread).
/// Off-thread: the sweep shells out to `ps` and then waits on a SIGKILL, and
/// launch would otherwise hold the first window for both. Nothing this run
/// spawns can be caught by it — our own children carry our pid as the marker.
pub(crate) fn reap_orphaned_harness_processes() {
    #[cfg(unix)]
    {
        let our_pid = std::process::id();
        thread::spawn(move || reap_snapshots(&snapshot_processes(), our_pid));
    }
}

#[cfg(unix)]
fn reap_snapshots(rows: &[ProcessSnapshot], our_pid: u32) {
    let pids: Vec<u32> = rows
        .iter()
        .filter(|row| should_reap_process(row, our_pid, process_alive))
        .map(|row| row.pid)
        .collect();
    terminate_all(&pids);
}

#[cfg(any(unix, test))]
fn should_reap_process(
    proc: &ProcessSnapshot,
    our_pid: u32,
    parent_alive: impl Fn(u32) -> bool,
) -> bool {
    if proc.pid == our_pid || proc.pid <= 1 || proc.ppid == our_pid {
        return false;
    }
    if let Some(parent) = proc.harness_parent {
        return looks_like_harness_argv(&proc.args) && parent != our_pid && !parent_alive(parent);
    }
    proc.ppid == 1 && is_legacy_orphaned_cursor_acp(&proc.args)
}

/// Pre-marker leftovers: `cursor-agent acp` reparented to launchd.
#[cfg(any(unix, test))]
fn is_legacy_orphaned_cursor_acp(args: &str) -> bool {
    if !args.contains("cursor-agent") {
        return false;
    }
    args.split_whitespace().any(|part| part == "acp")
}

/// Argv of an agent CLI we spawned — not a shell, tmux, or `npm start`.
/// Used to decide whose environment is worth opening; the marker still
/// decides what actually dies.
#[cfg(any(unix, test))]
fn looks_like_harness_argv(args: &str) -> bool {
    if is_legacy_orphaned_cursor_acp(args) {
        return true;
    }
    args.split_whitespace().any(is_harness_argv_token)
}

#[cfg(any(unix, test))]
fn is_harness_argv_token(part: &str) -> bool {
    let name = Path::new(part)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(part);
    matches!(
        name,
        "cursor-agent"
            | "pi-coding-agent"
            | "claude"
            | "codex"
            | "opencode"
            | "grok"
            | "omp"
            | "fx"
            | "hermes"
            | "copilot"
            | "incode"
            | "agy_acp_server.par"
            | "pi"
            | "worker-server"
            | "app-server"
    )
}

#[cfg(any(all(unix, not(target_os = "linux")), test))]
fn parse_ps_row(line: &str) -> Option<ProcessSnapshot> {
    let s = line.trim();
    let pid_end = s.find(char::is_whitespace)?;
    let pid: u32 = s[..pid_end].parse().ok()?;
    let rest = s[pid_end..].trim_start();
    let ppid_end = rest.find(char::is_whitespace)?;
    let ppid: u32 = rest[..ppid_end].parse().ok()?;
    let args = rest[ppid_end..].trim_start();
    if args.is_empty() {
        return None;
    }
    Some(ProcessSnapshot {
        pid,
        ppid,
        args: args.to_string(),
        harness_parent: harness_parent_from_bytes(args.as_bytes()),
    })
}

#[cfg(any(unix, test))]
fn harness_parent_from_bytes(buf: &[u8]) -> Option<u32> {
    let mut needle = Vec::with_capacity(HARNESS_PARENT_ENV.len() + 1);
    needle.extend_from_slice(HARNESS_PARENT_ENV.as_bytes());
    needle.push(b'=');
    let pos = buf
        .windows(needle.len())
        .position(|chunk| chunk == needle)?;
    let start = pos + needle.len();
    let digits = buf[start..]
        .iter()
        .take_while(|b| b.is_ascii_digit())
        .count();
    std::str::from_utf8(&buf[start..start + digits])
        .ok()?
        .parse()
        .ok()
}

/// List processes by argv, then open environ only for agent CLIs. Linux
/// orphans sit under `systemd --user`, not pid 1, so the marker (not ppid)
/// is what identifies them.
#[cfg(unix)]
fn snapshot_processes() -> Vec<ProcessSnapshot> {
    #[cfg(target_os = "linux")]
    {
        snapshot_from_proc()
    }
    #[cfg(not(target_os = "linux"))]
    {
        snapshot_from_ps()
    }
}

/// `ps -E`/`-e` dumps every process environment; skip that. List argv only,
/// then open environ for agent CLIs. Linux orphans sit under `systemd --user`,
/// not pid 1, so the marker (not ppid) is what identifies them.
#[cfg(all(unix, not(target_os = "linux")))]
fn snapshot_from_ps() -> Vec<ProcessSnapshot> {
    let mut cmd = Command::new("ps");
    #[cfg(target_os = "macos")]
    {
        cmd.args(["-axww", "-o", "pid=", "-o", "ppid=", "-o", "command="]);
    }
    #[cfg(not(target_os = "macos"))]
    {
        cmd.args(["-axww", "-o", "pid=", "-o", "ppid=", "-o", "args="]);
    }
    let Ok(output) = cmd.output() else {
        return Vec::new();
    };
    let mut rows: Vec<ProcessSnapshot> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(parse_ps_row)
        .collect();
    attach_markers_from_env(&mut rows);
    rows
}

#[cfg(target_os = "linux")]
fn snapshot_from_proc() -> Vec<ProcessSnapshot> {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    let mut rows: Vec<ProcessSnapshot> = entries
        .flatten()
        .filter_map(|entry| {
            let pid: u32 = entry.file_name().to_str()?.parse().ok()?;
            let dir = entry.path();
            let cmdline = std::fs::read(dir.join("cmdline")).ok()?;
            if cmdline.is_empty() {
                return None;
            }
            Some(ProcessSnapshot {
                pid,
                ppid: proc_ppid(&dir)?,
                args: String::from_utf8_lossy(&cmdline).replace('\0', " "),
                harness_parent: None,
            })
        })
        .collect();
    attach_markers_from_env(&mut rows);
    rows
}

#[cfg(unix)]
fn attach_markers_from_env(rows: &mut [ProcessSnapshot]) {
    let pids: Vec<u32> = rows
        .iter()
        .filter(|row| row.harness_parent.is_none() && looks_like_harness_argv(&row.args))
        .map(|row| row.pid)
        .collect();
    if pids.is_empty() {
        return;
    }
    let parents = read_harness_parents(&pids);
    for row in rows {
        if row.harness_parent.is_some() {
            continue;
        }
        if let Some(parent) = parents.get(&row.pid).copied() {
            row.harness_parent = Some(parent);
        }
    }
}

#[cfg(all(unix, not(target_os = "linux")))]
fn read_harness_parents(pids: &[u32]) -> HashMap<u32, u32> {
    let mut found = HashMap::new();
    if pids.is_empty() {
        return found;
    }
    let list = pids
        .iter()
        .map(|pid| pid.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let mut cmd = Command::new("ps");
    #[cfg(target_os = "macos")]
    {
        cmd.args(["-Eww", "-p", &list, "-o", "pid=", "-o", "command="]);
    }
    #[cfg(not(target_os = "macos"))]
    {
        cmd.args(["-eww", "-p", &list, "-o", "pid=", "-o", "args="]);
    }
    let Ok(output) = cmd.output() else {
        return found;
    };
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some((pid, command)) = parse_ps_pid_command(line) else {
            continue;
        };
        if let Some(parent) = harness_parent_from_bytes(command.as_bytes()) {
            found.insert(pid, parent);
        }
    }
    found
}

#[cfg(any(all(unix, not(target_os = "linux")), test))]
fn parse_ps_pid_command(line: &str) -> Option<(u32, String)> {
    let s = line.trim();
    let pid_end = s.find(char::is_whitespace)?;
    let pid: u32 = s[..pid_end].parse().ok()?;
    let command = s[pid_end..].trim_start();
    if command.is_empty() {
        return None;
    }
    Some((pid, command.to_string()))
}

#[cfg(target_os = "linux")]
fn read_harness_parents(pids: &[u32]) -> HashMap<u32, u32> {
    pids.iter()
        .filter_map(|pid| {
            let buf = std::fs::read(format!("/proc/{pid}/environ")).ok()?;
            Some((*pid, harness_parent_from_bytes(&buf)?))
        })
        .collect()
}

#[cfg(target_os = "linux")]
fn proc_ppid(dir: &Path) -> Option<u32> {
    parse_proc_ppid(&std::fs::read_to_string(dir.join("stat")).ok()?)
}

/// Field 4 of `stat`, counted from the last closing paren: `comm` is unquoted
/// and can hold spaces and parens of its own.
#[cfg(any(target_os = "linux", test))]
fn parse_proc_ppid(stat: &str) -> Option<u32> {
    stat.get(stat.rfind(')')? + 1..)?
        .split_whitespace()
        .nth(1)?
        .parse()
        .ok()
}

fn resolve_cursor_agent() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    // Stable shims first. `command -v` often returns a versioned path
    // (`…/versions/<build>/cursor-agent`); macOS TCC then treats each
    // upgrade as a new binary.
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/cursor-agent"));
        candidates.push(home.join(".local/bin/agent"));
        candidates.push(home.join(".cargo/bin/cursor-agent"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/cursor-agent"));
    candidates.push(PathBuf::from("/usr/local/bin/cursor-agent"));
    candidates.push(PathBuf::from("/usr/bin/cursor-agent"));
    candidates.push(PathBuf::from("/snap/bin/cursor-agent"));
    if let Some(from_shell) = which_via_login_shell("cursor-agent") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_cursor_agent)
}

fn resolve_harness_binary_default(provider: &str) -> Option<PathBuf> {
    match provider {
        "claude" => resolve_claude(),
        "codex" => resolve_codex(),
        "cursor" => resolve_cursor_agent(),
        "grok" => resolve_grok(),
        "opencode" => resolve_opencode(),
        "pi" => resolve_pi(),
        "omp" => resolve_omp(),
        "fx" => resolve_fx(),
        "hermes" => resolve_hermes(),
        "copilot" => resolve_copilot(),
        "incode" => resolve_incode(),
        "antigravity" => resolve_antigravity(),
        "agy" => resolve_agy_cli(),
        _ => None,
    }
}

const MAX_CONFIGURED_BINARY_VALIDATIONS: usize = 32;
type ConfiguredBinaryValidation = (String, PathBuf);
type ConfiguredBinaryValidationCache = HashMap<(String, String), ConfiguredBinaryValidation>;

static CONFIGURED_BINARY_VALIDATIONS: OnceLock<Mutex<ConfiguredBinaryValidationCache>> =
    OnceLock::new();

/// A modification time is only as fine as the filesystem's clock (a few
/// milliseconds on Linux, two seconds on FAT), so a binary rewritten within
/// that tick of its check keeps its fingerprint. As git does for its index, a
/// check is cached only once the binary is this much older than the check.
const CONFIGURED_BINARY_SETTLED: Duration = Duration::from_secs(2);

/// Whether `path` last changed at least `CONFIGURED_BINARY_SETTLED` before
/// `checked_at`, so any later change moves its modification time.
fn configured_binary_settled(path: &Path, checked_at: std::time::SystemTime) -> bool {
    std::fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .is_ok_and(|modified| {
            modified
                .checked_add(CONFIGURED_BINARY_SETTLED)
                .is_some_and(|settled| settled <= checked_at)
        })
}

fn configured_binary_fingerprint(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(format!(
            "{}:{}:{}:{:?}",
            metadata.len(),
            metadata.dev(),
            metadata.ino(),
            metadata.modified().ok()
        ))
    }
    #[cfg(not(unix))]
    {
        Some(format!("{}:{:?}", metadata.len(), metadata.modified().ok()))
    }
}

fn resolve_harness_binary_override(provider: &str, binary_path: &str) -> Result<PathBuf, String> {
    if provider == "antigravity" && cfg!(windows) {
        return Err("Antigravity ACP server overrides are not supported on Windows.".into());
    }
    let names: &[&str] = match provider {
        "claude" => &["claude"],
        "codex" => &["codex"],
        "cursor" => &["cursor-agent", "agent"],
        "grok" => &["grok"],
        "opencode" => &["opencode"],
        "pi" => &["pi", "pi-coding-agent"],
        "omp" => &["omp"],
        "fx" => &["fx"],
        "hermes" => &["hermes"],
        "copilot" => &["copilot"],
        "incode" => &["incode"],
        "antigravity" => &["agy_acp_server.par"],
        _ => {
            return Err(format!(
                "Unsupported configured harness provider: {provider}"
            ))
        }
    };
    let path = resolve_configured_harness_binary(binary_path, provider, names)?;
    let checked_at = std::time::SystemTime::now();
    let fingerprint = configured_binary_fingerprint(&path);
    let key = (provider.to_string(), binary_path.to_string());
    let cache = CONFIGURED_BINARY_VALIDATIONS.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(fingerprint) = fingerprint.as_deref() {
        if let Ok(cache) = cache.lock() {
            if cache
                .get(&key)
                .is_some_and(|(cached, _)| Some(cached.as_str()) == Some(fingerprint))
            {
                return Ok(path);
            }
        }
    }
    validate_configured_harness_binary_identity(provider, &path, binary_path)?;
    validate_harness_binary_version(provider, &path)?;
    if let Some(fingerprint) = fingerprint.filter(|_| configured_binary_settled(&path, checked_at))
    {
        if let Ok(mut cache) = cache.lock() {
            if cache.len() >= MAX_CONFIGURED_BINARY_VALIDATIONS {
                if let Some(oldest) = cache.keys().next().cloned() {
                    cache.remove(&oldest);
                }
            }
            cache.insert(key, (fingerprint, path.clone()));
        }
    }
    Ok(path)
}

fn is_supported_harness_version(version: &str) -> bool {
    version.split_whitespace().any(|token| {
        let token = token
            .strip_prefix('v')
            .or_else(|| token.strip_prefix('V'))
            .unwrap_or(token);
        let (version, build) = match token.split_once('-') {
            Some((version, build)) => (version, Some(build)),
            None => (token, None),
        };
        let mut parts = version.split('.');
        let digits = |part: &str| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit());
        let valid = parts.next().is_some_and(digits)
            && parts.next().is_some_and(digits)
            && parts.next().is_some_and(digits)
            && parts.next().is_none();
        let valid_build = build.is_none_or(|build| {
            !build.is_empty()
                && build
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-'))
        });
        valid && valid_build
    })
}

fn validate_harness_binary_version(provider: &str, path: &Path) -> Result<(), String> {
    if provider == "antigravity" {
        return Ok(());
    }
    let version = exec_capture(&path.to_string_lossy(), &["--version".to_string()], None)?;
    let lower = version.to_ascii_lowercase();
    let has_version = is_supported_harness_version(&version);
    let provider_marker = match provider {
        "claude" => lower.contains("claude"),
        "codex" => lower.contains("codex"),
        "hermes" => lower.contains("hermes"),
        // `GitHub Copilot CLI 1.0.114.`
        "copilot" => lower.contains("copilot"),
        "incode" => lower.contains("incode"),
        _ => true,
    };
    if has_version && provider_marker {
        Ok(())
    } else {
        Err(format!(
            "Configured {provider} binary returned an invalid version."
        ))
    }
}

fn resolve_configured_harness_binary(
    binary_path: &str,
    provider: &str,
    names: &[&str],
) -> Result<PathBuf, String> {
    let binary_path = binary_path.trim();
    if binary_path.is_empty() {
        return Err(format!("Configured {provider} binary path is empty."));
    }
    if binary_path.contains('\0') {
        return Err(format!("Invalid configured {provider} binary path."));
    }
    if !Path::new(binary_path).is_absolute() {
        return Err(format!(
            "Configured {provider} binary path must be absolute."
        ));
    }
    let path = existing_binary(expand_home(binary_path))
        .ok_or_else(|| format!("Configured {provider} binary is not executable: {binary_path}"))?;
    if !names
        .iter()
        .any(|name| configured_binary_name_eq(&path, name))
    {
        return Err(format!(
            "Configured path is not a {provider} binary: {binary_path}"
        ));
    }
    Ok(path)
}

fn validate_configured_harness_binary_identity(
    provider: &str,
    path: &Path,
    binary_path: &str,
) -> Result<(), String> {
    let identity_valid = match provider {
        "cursor" => is_cursor_agent(path),
        "pi" => is_pi_coding_agent(path),
        "omp" => is_omp_agent(path),
        "fx" => is_fx_agent(path),
        "grok" => is_grok_agent(path),
        _ => true,
    };
    if identity_valid {
        Ok(())
    } else {
        Err(format!(
            "Configured path is not a valid {provider} binary: {binary_path}"
        ))
    }
}

/// Prefers whatever `codex` the user's own shell resolves, like
/// `resolve_claude`. Trying `~/.local/bin/codex` first picks a desktop app's
/// wrapper, pinned to an older bundled CLI, over a newer Homebrew or npm install.
///
/// Callers: `harness_resolve_codex` (UI probe, `runtime/desk.rs`),
/// `resolve_harness_binary_default`, `codex_api_login.rs`.
pub(crate) fn resolve_codex() -> Option<PathBuf> {
    // Windows: the native codex.exe from OpenAI's installer, ahead of PATH.
    // PATH usually finds npm's `codex.cmd` first, a wrapper that needs `node`
    // on the child's PATH and exits at once without it ("'node' is not
    // recognized"), so the model list and every turn fail.
    #[cfg(windows)]
    let native = std::env::var_os("LOCALAPPDATA")
        .map(|local| PathBuf::from(local).join(r"Programs\OpenAI\Codex\bin\codex.exe"));
    #[cfg(not(windows))]
    let native = None;
    let from_shell = which_via_login_shell("codex");
    // The real program inside an npm install, in place of its wrapper, for the reason above.
    let packaged = from_shell
        .as_deref()
        .filter(|_| cfg!(windows))
        .and_then(Path::parent)
        .and_then(|bin| codex_exe_in_package(&bin.join("node_modules").join("@openai").join("codex")));
    let mut candidates = codex_candidates(dirs_home().map(PathBuf::from), native, from_shell);
    if let Some(exe) = packaged {
        candidates.insert(0, exe);
    }
    // THE OLD INSTALL MUST NOT SHADOW THE NEW ONE, as for Claude: the native 0.145 from July
    // won over the 0.167 the terminal runs, so Watchman offered 3 models where the CLI offers
    // 8 (the owner, 2026-11-06). The newest wins, wherever it is listed.
    static CACHE: NewestCache = std::sync::Mutex::new(None);
    newest_install(&CACHE, candidates)
}

/// The `bin/codex.exe` inside an npm install of Codex: npm keeps it in a platform package
/// a few folders down, whose name holds the platform, so it is found rather than spelled out.
fn codex_exe_in_package(root: &Path) -> Option<PathBuf> {
    /// Far enough for `node_modules/@openai/<platform>/vendor/<triple>/bin`.
    const DEPTH: usize = 7;
    let mut stack = vec![(root.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        let exe = dir.join("bin").join("codex.exe");
        if exe.is_file() {
            return Some(exe);
        }
        if depth < DEPTH {
            let entries = std::fs::read_dir(&dir).into_iter().flatten().flatten();
            stack.extend(entries.map(|e| e.path()).filter(|p| p.is_dir()).map(|p| (p, depth + 1)));
        }
    }
    None
}

/// `resolve_codex`'s search order, apart from the environment it reads.
fn codex_candidates(
    home: Option<PathBuf>,
    native: Option<PathBuf>,
    from_shell: Option<PathBuf>,
) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    candidates.extend(native);
    // The shell's answer before the fixed paths, which remain for a GUI launch
    // that never sees a shell.
    candidates.extend(from_shell);
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/codex"));
        candidates.push(home.join(".bun/bin/codex"));
        candidates.push(home.join(".npm-global/bin/codex"));
        candidates.push(home.join(".cargo/bin/codex"));
        candidates.push(home.join("n/bin/codex"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/codex"));
    candidates.push(PathBuf::from("/usr/local/bin/codex"));
    candidates.push(PathBuf::from("/usr/bin/codex"));
    candidates.push(PathBuf::from("/snap/bin/codex"));

    // Last resort: the Codex app bundles its own CLI, but never puts it on
    // PATH. It is pinned to the app release (often a prerelease), so a real
    // CLI install always wins.
    if let Some(home) = &home {
        candidates.push(home.join("Applications/Codex.app/Contents/Resources/codex"));
    }
    candidates.push(PathBuf::from(
        "/Applications/Codex.app/Contents/Resources/codex",
    ));

    candidates
}

fn resolve_opencode() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        candidates.push(home.join(".opencode/bin/opencode"));
        candidates.push(home.join(".local/bin/opencode"));
        candidates.push(home.join(".npm-global/bin/opencode"));
        candidates.push(home.join(".cargo/bin/opencode"));
        candidates.push(home.join("n/bin/opencode"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/opencode"));
    candidates.push(PathBuf::from("/usr/local/bin/opencode"));
    candidates.push(PathBuf::from("/usr/bin/opencode"));
    candidates.push(PathBuf::from("/snap/bin/opencode"));
    if let Some(from_shell) = which_via_login_shell("opencode") {
        candidates.push(from_shell);
    }

    first_binary(candidates)
}

/// Prefers whatever `claude` the user's own shell resolves.
///
/// The fixed paths below are a fallback for a GUI launch that never sees the
/// shell. Trying them first picks an install the user may have long since
/// replaced: an abandoned `~/.local/bin/claude` silently wins over the one on
/// their PATH, and the app then runs a different, older CLI than the terminal
/// does — with features the newer one has simply absent.
/// Also how `claude_plugins.rs` finds the CLI it drives for the plugin library.
pub(crate) fn resolve_claude() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(from_shell) = which_via_login_shell("claude") {
        candidates.push(from_shell);
    }
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/claude"));
        candidates.push(home.join(".claude/local/claude"));
        candidates.push(home.join(".local/share/claude/claude"));
        candidates.push(home.join(".npm-global/bin/claude"));
        candidates.push(home.join(".cargo/bin/claude"));
        candidates.push(home.join("n/bin/claude"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/claude"));
    candidates.push(PathBuf::from("/usr/local/bin/claude"));
    candidates.push(PathBuf::from("/usr/bin/claude"));
    candidates.push(PathBuf::from("/snap/bin/claude"));

    newest_claude(candidates)
}

/// A `claude` version as numbers: `2.1.318 (Claude Code)` is `[2, 1, 318]`.
pub(crate) fn parse_claude_version(said: &str) -> Option<[u64; 3]> {
    let word = said.split_whitespace().find(|w| w.chars().next().is_some_and(|c| c.is_ascii_digit()) && w.contains('.'))?;
    let mut parts = word.split('.').map(|p| p.chars().take_while(char::is_ascii_digit).collect::<String>().parse::<u64>().ok());
    Some([parts.next()??, parts.next()??, parts.next().flatten().unwrap_or(0)])
}

/// The install to use among several: the one with the highest version, and the
/// earliest listed of equals. One whose version could not be read only wins when none
/// could. THE OLD INSTALL MUST NOT SHADOW THE NEW ONE: an npm `claude` 2.1.88 in
/// `/usr/local/bin` kept winning over a native 2.1.318 in `~/.local/bin`, and it has no
/// `plugin configure`, so Inbrowse could not be set up (macOS, 2026-11-05).
pub(crate) fn pick_newest_claude(found: &[(PathBuf, Option<[u64; 3]>)]) -> Option<PathBuf> {
    let mut best: Option<&(PathBuf, Option<[u64; 3]>)> = None;
    for entry in found {
        if best.map_or(true, |b| entry.1 > b.1) {
            best = Some(entry);
        }
    }
    best.map(|(path, _)| path.clone())
}

/// One agent's last answer from [`newest_install`] and when it was found.
type NewestCache = std::sync::Mutex<Option<(std::time::Instant, Option<PathBuf>)>>;

/// The newest `claude` of those listed. Called by `resolve_claude`.
fn newest_claude(candidates: Vec<PathBuf>) -> Option<PathBuf> {
    static CACHE: NewestCache = std::sync::Mutex::new(None);
    newest_install(&CACHE, candidates)
}

/// [`pick_newest_claude`] over the installs that exist, each asked its version (a few
/// seconds at most each), the answer kept for ten minutes so the many callers of a
/// resolver ask once. `claude --version` and `codex --version` both read through
/// [`parse_claude_version`]. Called by `newest_claude` and `resolve_codex`.
fn newest_install(cache: &NewestCache, candidates: Vec<PathBuf>) -> Option<PathBuf> {
    if let Ok(cache) = cache.lock() {
        if let Some((at, found)) = cache.as_ref() {
            if at.elapsed() < Duration::from_secs(600) && found.as_ref().map_or(true, |p| p.is_file()) {
                return found.clone();
            }
        }
    }
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut found: Vec<(PathBuf, Option<[u64; 3]>)> = Vec::new();
    // Through `existing_binary`: on Windows a listed `codex` is really `codex.exe` or `codex.cmd`.
    for path in candidates.into_iter().filter_map(existing_binary) {
        let real = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        if seen.contains(&real) {
            continue;
        }
        seen.push(real);
        let version = exec_output(&path.to_string_lossy(), &["--version".to_string()], None, Duration::from_secs(8))
            .ok()
            .and_then(|out| parse_claude_version(&String::from_utf8_lossy(&out.stdout)));
        found.push((path, version));
    }
    let picked = pick_newest_claude(&found);
    // Only an install that was found is kept: one installed a minute later is found next time.
    if picked.is_some() {
        if let Ok(mut cache) = cache.lock() {
            *cache = Some((std::time::Instant::now(), picked.clone()));
        }
    }
    picked
}

#[cfg(test)]
#[path = "harness_claude_tests.rs"]
mod claude_pick_tests;

#[cfg(test)]
mod line_reading_tests {
    use super::for_each_line;
    use std::io::Cursor;

    fn read(bytes: &[u8]) -> Vec<String> {
        let mut lines = Vec::new();
        for_each_line(Cursor::new(bytes.to_vec()), |line| lines.push(line));
        lines
    }

    /// A line that is not valid UTF-8 must not end the read: `BufRead::lines()` failed on it
    /// and the loop stopped, so every later line of the child was lost without a word.
    /// FAILS if the lines after the bad one are not read, or the bad one is dropped.
    #[test]
    fn a_line_that_is_not_utf8_does_not_end_the_read() {
        let lines = read(b"{\"n\":1}\n{\"bad\":\"\xff\xfe\"}\n{\"n\":3}\n");
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], "{\"n\":1}");
        assert!(lines[1].contains('\u{fffd}'));
        assert_eq!(lines[2], "{\"n\":3}");
    }

    /// Line endings are removed as `lines()` removed them, and a last line with none is kept.
    /// FAILS if a carriage return stays on a line, or the unterminated last line is lost.
    #[test]
    fn line_endings_are_removed_and_the_last_line_is_kept() {
        assert_eq!(read(b"a\r\nb\n\nc"), vec!["a", "b", "", "c"]);
        assert!(read(b"").is_empty());
    }

    /// A long line comes back whole, as a 177,184-character tool result does in the stream.
    /// FAILS if a long line is split or cut.
    #[test]
    fn a_long_line_is_not_cut() {
        let mut bytes = vec![b'x'; 177_184];
        bytes.push(b'\n');
        assert_eq!(read(&bytes)[0].len(), 177_184);
    }
}

fn resolve_pi() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        for name in ["pi-coding-agent", "pi"] {
            candidates.push(home.join(".local/bin").join(name));
            candidates.push(home.join(".npm-global/bin").join(name));
            candidates.push(home.join(".cargo/bin").join(name));
            candidates.push(home.join("n/bin").join(name));
        }
    }
    for name in ["pi-coding-agent", "pi"] {
        #[cfg(target_os = "macos")]
        candidates.push(PathBuf::from("/opt/homebrew/bin").join(name));
        candidates.push(PathBuf::from("/usr/local/bin").join(name));
        candidates.push(PathBuf::from("/usr/bin").join(name));
        candidates.push(PathBuf::from("/snap/bin").join(name));
    }
    if let Some(from_shell) = which_via_login_shell("pi-coding-agent") {
        candidates.push(from_shell);
    }
    if let Some(from_shell) = which_via_login_shell("pi") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_pi_coding_agent)
}

fn resolve_omp() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    // Installer default first, then bun/brew, then anything on the login PATH.
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/omp"));
        candidates.push(home.join(".bun/bin/omp"));
        candidates.push(home.join(".npm-global/bin/omp"));
        candidates.push(home.join(".cargo/bin/omp"));
        candidates.push(home.join("n/bin/omp"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/omp"));
    candidates.push(PathBuf::from("/usr/local/bin/omp"));
    candidates.push(PathBuf::from("/usr/bin/omp"));
    candidates.push(PathBuf::from("/snap/bin/omp"));
    if let Some(from_shell) = which_via_login_shell("omp") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_omp_agent)
}

/// omp ships as a ~126MB compiled binary, so the cheap string scan that
/// identifies the npm-installed Pi CLI finds nothing in its Mach-O header.
/// Identify it by name plus a `--help` probe instead.
fn is_omp_agent(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if !binary_name_eq(path, "omp") {
        return false;
    }
    help_mentions_rpc_mode(path)
}

fn resolve_fx() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    // Installer default first so a Homebrew JSON-viewer `fx` does not win.
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/fx"));
        candidates.push(home.join(".fx/bin/fx"));
        candidates.push(home.join(".npm-global/bin/fx"));
        candidates.push(home.join(".cargo/bin/fx"));
        candidates.push(home.join("n/bin/fx"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/fx"));
    candidates.push(PathBuf::from("/usr/local/bin/fx"));
    candidates.push(PathBuf::from("/usr/bin/fx"));
    candidates.push(PathBuf::from("/snap/bin/fx"));
    if let Some(from_shell) = which_via_login_shell("fx") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_fx_agent)
}

fn resolve_grok() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        candidates.push(home.join(".grok/bin/grok"));
        candidates.push(home.join(".local/bin/grok"));
        candidates.push(home.join(".npm-global/bin/grok"));
        candidates.push(home.join(".cargo/bin/grok"));
        candidates.push(home.join("n/bin/grok"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/grok"));
    candidates.push(PathBuf::from("/usr/local/bin/grok"));
    candidates.push(PathBuf::from("/usr/bin/grok"));
    candidates.push(PathBuf::from("/snap/bin/grok"));
    if let Some(from_shell) = which_via_login_shell("grok") {
        candidates.push(from_shell);
    }

    first_binary_matching(candidates, is_grok_agent)
}

/// GitHub Copilot CLI. On Windows npm installs it as `copilot.cmd`, a wrapper that needs `node` on the child's PATH;
/// the real program is the `copilot.exe` npm keeps inside the package (its ACP `initialize` names it as the login
/// command, Copilot CLI 1.0.114), so that is taken first, as for Codex (`resolve_codex`).
pub(crate) fn resolve_copilot() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let from_shell = which_via_login_shell("copilot");
    let mut candidates: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    {
        let npm_bins = [
            from_shell.as_deref().and_then(Path::parent).map(Path::to_path_buf),
            std::env::var_os("APPDATA").map(|appdata| PathBuf::from(appdata).join("npm")),
        ];
        for bin in npm_bins.into_iter().flatten() {
            if let Some(exe) = copilot_exe_in_package(&bin.join("node_modules").join("@github").join("copilot")) {
                candidates.push(exe);
            }
        }
    }
    if let Some(home) = &home {
        candidates.push(home.join(".local/bin/copilot"));
        candidates.push(home.join(".npm-global/bin/copilot"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/copilot"));
    candidates.push(PathBuf::from("/usr/local/bin/copilot"));
    candidates.push(PathBuf::from("/usr/bin/copilot"));
    if let Some(found) = from_shell {
        candidates.push(found);
    }
    first_binary(candidates)
}

/// The `copilot.exe` inside an npm install of Copilot: npm keeps it in a platform package
/// (`node_modules/@github/copilot-win32-x64/copilot.exe`), whose name holds the platform, so it is found.
#[cfg(windows)]
fn copilot_exe_in_package(root: &Path) -> Option<PathBuf> {
    /// Far enough for `node_modules/@github/<platform>/copilot.exe`.
    const DEPTH: usize = 4;
    let mut stack = vec![(root.to_path_buf(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        let exe = dir.join("copilot.exe");
        if exe.is_file() {
            return Some(exe);
        }
        if depth < DEPTH {
            for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                    stack.push((entry.path(), depth + 1));
                }
            }
        }
    }
    None
}

fn resolve_hermes() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(home) = &home {
        // Official per-user installer, then its underlying virtualenv in case
        // the launcher symlink has not been added to PATH yet.
        candidates.push(home.join(".local/bin/hermes"));
        candidates.push(home.join(".hermes/hermes-agent/venv/bin/hermes"));
        candidates.push(home.join(".hermes/hermes-agent/.venv/bin/hermes"));
        candidates.push(home.join(".npm-global/bin/hermes"));
        candidates.push(home.join(".cargo/bin/hermes"));
        candidates.push(home.join("n/bin/hermes"));
    }
    #[cfg(windows)]
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        // Native Windows installer launchers, then the underlying virtualenv.
        candidates.push(local_app_data.join("hermes/bin/hermes"));
        candidates.push(local_app_data.join("hermes/hermes-agent/venv/Scripts/hermes"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/hermes"));
    candidates.push(PathBuf::from("/usr/local/bin/hermes"));
    candidates.push(PathBuf::from("/usr/bin/hermes"));
    candidates.push(PathBuf::from("/snap/bin/hermes"));
    if let Some(from_shell) = which_via_login_shell("hermes") {
        candidates.push(from_shell);
    }

    first_binary(candidates)
}

/// Incode, Watchman's own coder: the copy Watchman ships beside itself first (installed with it:
/// scripts/stage-built-tool.mjs incode, the owner, 2026-11-26), then one the user installed (the shell's PATH, cargo,
/// incode's own installer folders). Sibling: `sandbox_pool.rs` `resolve_insbx`, the same order for the sandbox.
fn resolve_incode() -> Option<PathBuf> {
    let home = dirs_home().map(PathBuf::from);
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)) {
        candidates.push(dir.join(format!("incode{}", std::env::consts::EXE_SUFFIX)));
    }
    if let Some(from_shell) = which_via_login_shell("incode") {
        candidates.push(from_shell);
    }
    if let Some(home) = &home {
        // `cargo install` first: that is how incode is built and installed.
        candidates.push(home.join(".cargo/bin/incode"));
        candidates.push(home.join(".local/bin/incode"));
        candidates.push(home.join(".incode/bin/incode"));
        candidates.push(home.join(".incord-code/bin/incode"));
    }
    // Where incode's own Windows installer puts it (incord-code scripts/install.ps1).
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("incode").join("bin").join("incode.exe"));
    }
    #[cfg(target_os = "macos")]
    candidates.push(PathBuf::from("/opt/homebrew/bin/incode"));
    candidates.push(PathBuf::from("/usr/local/bin/incode"));

    first_binary(candidates)
}

fn resolve_antigravity() -> Option<PathBuf> {
    // The .par wrapper is a POSIX self-extracting archive — Antigravity ships
    // no Windows ACP binary, so report the provider unavailable there instead
    // of probing paths that can never be executable.
    if cfg!(windows) {
        return None;
    }
    let mut candidates = Vec::new();
    if let Some(home) = dirs_home().map(PathBuf::from) {
        // Prefer the wrapper: it sets the server's required resource directory.
        candidates.push(home.join(".local/bin/agy_acp_server.par"));
        candidates.push(home.join(".local/share/agy-acp/agy_acp_server.par"));
    }
    if let Some(from_shell) = which_via_login_shell("agy_acp_server.par") {
        candidates.push(from_shell);
    }
    first_binary(candidates)
}

/// The `agy` CLI: on PATH, or where its installer puts it
/// (`%LOCALAPPDATA%\agy\bin` on Windows, `~/.local/bin` elsewhere).
fn resolve_agy_cli() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(from_shell) = which_via_login_shell("agy") {
        candidates.push(from_shell);
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("agy").join("bin").join("agy"));
    }
    if let Some(home) = dirs_home().map(PathBuf::from) {
        candidates.push(home.join("AppData/Local/agy/bin/agy"));
        candidates.push(home.join(".local/bin/agy"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/agy"));
    candidates.push(PathBuf::from("/usr/local/bin/agy"));
    // Where the session's own Antigravity (the ACP server) is found, its CLI is found too: one install puts both in
    // one folder. A chat finds agy wherever a session finds Antigravity (the owner, 2026-11-20: Codex and agy did not
    // work on the Chat page, sessions did).
    candidates.extend(agy_beside(resolve_antigravity()));
    first_binary(candidates)
}

/// The `agy` CLI in the folder of the ACP server `acp` (`resolve_antigravity`), for `resolve_agy_cli`.
fn agy_beside(acp: Option<PathBuf>) -> Option<PathBuf> {
    acp.as_deref().and_then(Path::parent).map(|dir| dir.join("agy"))
}

fn is_pi_coding_agent(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if binary_name_eq(path, "pi-coding-agent") {
        return true;
    }
    if !binary_name_eq(path, "pi") {
        return false;
    }
    file_mentions_pi_coding_agent(path) || help_mentions_rpc_mode(path)
}

fn file_mentions_pi_coding_agent(path: &Path) -> bool {
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut buf = vec![0u8; 64 * 1024];
    let Ok(n) = file.read(&mut buf) else {
        return false;
    };
    let text = String::from_utf8_lossy(&buf[..n]);
    text.contains("pi-coding-agent")
        || text.contains("@earendil-works/pi")
        || text.contains("@mariozechner/pi-coding-agent")
        || text.contains("PI_CODING_AGENT")
}

fn help_mentions_rpc_mode(path: &Path) -> bool {
    let mut cmd = Command::new(path);
    cmd.arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // npm-installed harnesses are `#!/usr/bin/env node` scripts, so this probe
    // fails outright without a PATH that has node on it.
    apply_gui_env(&mut cmd);
    isolate_child(&mut cmd);
    let Ok(child) = spawn_managed(&mut cmd) else {
        return false;
    };
    let pid = child.id();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    match rx.recv_timeout(Duration::from_secs(2)) {
        Ok(Ok(output)) => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
            .to_ascii_lowercase();
            text.contains("--mode") && text.contains("rpc")
        }
        _ => {
            terminate(pid);
            false
        }
    }
}

fn is_fx_agent(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if !binary_name_eq(path, "fx") {
        return false;
    }
    file_mentions_fx_agent(path) || fx_help_mentions_acp(path)
}

fn is_grok_agent(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if !binary_name_eq(path, "grok") {
        return false;
    }
    // Official installer: ~/.grok/bin/grok
    if path_has_component(path, ".grok") {
        return true;
    }
    file_mentions_grok_agent(path) || grok_help_mentions_agent(path)
}

/// The fx markers sit megabytes into the compiled binary, so a small head-read
/// never matched and every resolve fell through to spawning `fx --help`. Scan
/// the whole file in chunks instead, overlapping enough to catch a marker that
/// straddles a boundary.
fn file_mentions_fx_agent(path: &Path) -> bool {
    const MARKERS: [&str; 4] = ["vercel-labs/fx", "FX_MODEL", "createFxAgent", "fx acp"];
    const CHUNK: usize = 1024 * 1024;
    const OVERLAP: usize = 64;

    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let mut reader = BufReader::new(file);
    let mut buf = vec![0u8; CHUNK + OVERLAP];
    let mut carry = 0usize;
    loop {
        let Ok(n) = reader.read(&mut buf[carry..]) else {
            return false;
        };
        if n == 0 {
            return false;
        }
        let filled = carry + n;
        let text = String::from_utf8_lossy(&buf[..filled]);
        if MARKERS.iter().any(|marker| text.contains(marker)) {
            return true;
        }
        carry = filled.min(OVERLAP);
        buf.copy_within(filled - carry..filled, 0);
    }
}

fn fx_help_mentions_acp(path: &Path) -> bool {
    let mut cmd = Command::new(path);
    cmd.arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // npm-installed harnesses are `#!/usr/bin/env node` scripts, so this probe
    // fails outright without a PATH that has node on it.
    apply_gui_env(&mut cmd);
    isolate_child(&mut cmd);
    let Ok(child) = spawn_managed(&mut cmd) else {
        return false;
    };
    let pid = child.id();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    match rx.recv_timeout(Duration::from_secs(2)) {
        Ok(Ok(output)) => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
            .to_ascii_lowercase();
            text.contains("acp") && (text.contains("ask") || text.contains("gateway"))
        }
        _ => {
            terminate(pid);
            false
        }
    }
}

fn file_mentions_grok_agent(path: &Path) -> bool {
    const MARKERS: [&str; 4] = ["xai-grok", "Grok Build", "docs.x.ai/build", "grok agent"];
    const CHUNK: usize = 1024 * 1024;
    const OVERLAP: usize = 64;

    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let mut reader = BufReader::new(file);
    let mut buf = vec![0u8; CHUNK + OVERLAP];
    let mut carry = 0usize;
    loop {
        let Ok(n) = reader.read(&mut buf[carry..]) else {
            return false;
        };
        if n == 0 {
            return false;
        }
        let filled = carry + n;
        let text = String::from_utf8_lossy(&buf[..filled]);
        if MARKERS.iter().any(|marker| text.contains(marker)) {
            return true;
        }
        carry = filled.min(OVERLAP);
        buf.copy_within(filled - carry..filled, 0);
    }
}

fn grok_help_mentions_agent(path: &Path) -> bool {
    let mut cmd = Command::new(path);
    cmd.arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_gui_env(&mut cmd);
    isolate_child(&mut cmd);
    let Ok(child) = spawn_managed(&mut cmd) else {
        return false;
    };
    let pid = child.id();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    match rx.recv_timeout(Duration::from_secs(2)) {
        Ok(Ok(output)) => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
            .to_ascii_lowercase();
            text.contains("grok build") || (text.contains("agent") && text.contains("stdio"))
        }
        _ => {
            terminate(pid);
            false
        }
    }
}

fn is_cursor_agent(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    if path_has_component(path, ".grok") {
        return false;
    }
    if binary_name_eq(path, "cursor-agent") {
        return true;
    }
    if binary_name_eq(path, "agent") {
        // One symlink hop. canonicalize() can walk into another .app
        // and trip macOS "data from other apps" TCC.
        if let Ok(target) = std::fs::read_link(path) {
            let resolved = if target.is_absolute() {
                target
            } else {
                path.parent().unwrap_or(path).join(target)
            };
            return path_has_component(&resolved, "cursor-agent")
                || resolved
                    .to_string_lossy()
                    .to_ascii_lowercase()
                    .contains("cursor-agent");
        }
    }
    false
}

/// Look `name` up in the interactive login shell's PATH.
///
/// Reads the cached PATH rather than spawning a shell per lookup: six
/// resolvers each asking `command -v` meant six shell startups per probe.
pub(crate) fn which_via_login_shell(name: &str) -> Option<PathBuf> {
    which_in_path(&gui_search_path(), name)
}

fn which_in_path(path: &str, name: &str) -> Option<PathBuf> {
    std::env::split_paths(std::ffi::OsStr::new(path)).find_map(|dir| {
        if dir.as_os_str().is_empty() {
            return None;
        }
        existing_binary(dir.join(name))
    })
}

fn first_binary(candidates: Vec<PathBuf>) -> Option<PathBuf> {
    candidates.into_iter().find_map(existing_binary)
}

fn first_binary_matching(
    candidates: Vec<PathBuf>,
    pred: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    candidates.into_iter().find_map(|path| {
        let path = existing_binary(path)?;
        pred(&path).then_some(path)
    })
}

fn existing_binary(path: PathBuf) -> Option<PathBuf> {
    #[cfg(windows)]
    if path.extension().is_none() {
        for ext in ["exe", "cmd", "bat", "com"] {
            let candidate = path.with_extension(ext);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    is_executable_file(&path).then_some(path)
}

#[cfg(all(test, windows))]
mod windows_launcher_tests {
    use super::*;

    #[test]
    fn npm_shell_shim_does_not_hide_windows_launcher() {
        let dir = std::env::temp_dir().join(format!("watchman-launcher-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let bare = dir.join("agent");
        let cmd = dir.join("agent.cmd");
        std::fs::write(&bare, b"#!/bin/sh\n").unwrap();
        std::fs::write(&cmd, b"@echo off\n").unwrap();
        assert_eq!(existing_binary(bare.clone()), Some(cmd.clone()));
        std::fs::remove_file(&cmd).unwrap();
        assert_eq!(existing_binary(bare.clone()), None);
        std::fs::remove_file(bare).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}

#[cfg(test)]
mod agy_resolution_tests {
    use super::*;

    // Fails if a sandboxed spawn could start another agent, or if an ordinary spawn were changed: the window only asks
    // `sandboxed`, and only an agy worker may be wrapped (`agent_command`).
    #[test]
    fn only_an_agy_worker_is_started_in_the_sandbox() {
        let dir = std::env::temp_dir();
        let plain = agent_command("/bin/agent", &["--x".to_string()], Some("claude"), false, &dir).unwrap();
        assert_eq!(plain.get_program(), "/bin/agent");
        assert_eq!(plain.get_args().collect::<Vec<_>>(), ["--x"]);
        let refused = agent_command("/bin/agent", &[], Some("claude"), true, &dir);
        assert!(refused.unwrap_err().contains("only an agy worker"));
    }

    // Fails if an agy worker could start unconfined: off Windows there is no run pool, so the sandboxed spawn is refused.
    #[cfg(not(windows))]
    #[test]
    fn a_sandboxed_agy_with_no_pool_is_not_started() {
        let refused = agent_command("/bin/agy", &[], Some("agy"), true, &std::env::temp_dir());
        assert!(refused.unwrap_err().contains("not set up"));
    }

    // Live, on a Windows machine whose run pool is set up: the agy worker's process is insbx, with the worker folder,
    // agy's folders and its sign-in, then the agent command after `--`.
    #[cfg(windows)]
    #[test]
    fn a_sandboxed_agy_runs_through_insbx_with_its_folders() {
        if !crate::sandbox_pool::sandbox_pool_available() {
            let refused = agent_command("C:/agy.exe", &[], Some("agy"), true, &std::env::temp_dir());
            assert!(refused.unwrap_err().contains("not set up"));
            return;
        }
        let dir = std::env::temp_dir();
        let cmd = agent_command("C:/agy.exe", &["--mode".to_string()], Some("agy"), true, &dir).unwrap();
        assert!(cmd.get_program().to_string_lossy().to_lowercase().ends_with("insbx.exe"));
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let dash = args.iter().position(|a| a == "--").expect("--");
        assert_eq!(&args[dash + 1..], ["C:/agy.exe", "--mode"]);
        assert_eq!(args[0], "run");
        assert!(args.iter().any(|a| a.replace('\\', "/").ends_with(".gemini/antigravity-cli")), "{args:?}");
        assert!(args.windows(2).any(|w| w == ["--set-env", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1"]), "{args:?}");
    }

    // Fails if an agent's PATH repeats the user's PATH: on Windows a PATH past 8,191 characters is empty to cmd.exe, and
    // npm and the other `.cmd` shims stop starting (2026-11-25).
    #[cfg(windows)]
    #[test]
    fn the_agent_path_lists_each_folder_once() {
        let user = r"C:\Tools\bin;C:\Program Files\nodejs\;C:\Users\me\AppData\Roaming\npm";
        let path = gui_search_path_from(
            Some(user.into()),
            Some(r"C:\Users\me".into()),
            Some(format!(r"{user};c:\tools\BIN\;C:/Users/me/AppData/Roaming/npm")),
        );
        let parts: Vec<String> = std::env::split_paths(&path).map(|p| path_identity(&p)).collect();
        let mut unique = parts.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(parts.len(), unique.len(), "{path}");
        assert_eq!(parts[0], r"c:\tools\bin", "the first place is kept");
        assert!(!path.contains("/usr/bin") && !path.contains("homebrew"), "{path}");
    }

    /// Incode run by Watchman is told so, and is given Watchman's browser and the engine for its OCR; without a
    /// bundled reader it is given no browser path, never a stale one from Watchman's own environment.
    #[test]
    fn incode_is_told_watchman_hosts_it_and_given_the_browser() {
        let env_of = |cmd: &Command, key: &str| -> Option<Option<String>> {
            cmd.get_envs()
                .find(|(k, _)| *k == std::ffi::OsStr::new(key))
                .map(|(_, v)| v.map(|v| v.to_string_lossy().into_owned()))
        };
        let mut cmd = Command::new("incode");
        apply_incode_host_env(&mut cmd, Some(Path::new("C:/W/web-reader.exe")), true);
        assert_eq!(env_of(&cmd, "INCODE_HOST"), Some(Some("watchman".into())));
        assert_eq!(env_of(&cmd, "INCODE_HOST_INBROWSE"), Some(Some("C:/W/web-reader.exe".into())));
        assert!(env_of(&cmd, "INBROWSE_OCR_URL").flatten().is_some_and(|u| u.starts_with("http://")));
        assert_eq!(env_of(&cmd, "INCODE_SANDBOX_ENGINE"), Some(Some("insbx".into())));
        let mut cmd = Command::new("incode");
        apply_incode_host_env(&mut cmd, None, false);
        assert_eq!(env_of(&cmd, "INCODE_HOST"), Some(Some("watchman".into())));
        assert_eq!(env_of(&cmd, "INCODE_HOST_INBROWSE"), Some(None));
        assert_eq!(env_of(&cmd, "INCODE_SANDBOX_ENGINE"), Some(None));
    }

    // Live, on a Windows machine with Git for Windows and the run pool: a sandboxed agent's `bash` is Git Bash, not the
    // WSL launcher a sandbox account may not use (2026-11-26: agy's `bash -c` failed with Access is denied).
    #[cfg(windows)]
    #[test]
    fn a_sandboxed_agents_bash_is_git_bash() {
        use std::io::Read as _;
        if !crate::sandbox_pool::sandbox_pool_available() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("watchman-sandboxed-bash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cmd_exe = r"C:\Windows\System32\cmd.exe";
        // Single quotes: Rust escapes an inner `"` as `\"`, which cmd does not read.
        let args = ["/c".to_string(), "bash -c 'echo git-bash-ok'".to_string()];
        let mut cmd = agent_command(cmd_exe, &args, Some("agy"), true, &dir).unwrap();
        cmd.current_dir(&dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        prepare_child(&mut cmd, cmd_exe);
        prefer_git_bash(&mut cmd);
        let mut child = cmd.spawn().unwrap();
        let started = std::time::Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if started.elapsed() > Duration::from_secs(60) {
                let _ = child.kill();
                panic!("the sandboxed bash did not finish within a minute");
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let mut out = String::new();
        child.stdout.take().unwrap().read_to_string(&mut out).unwrap();
        let mut err = String::new();
        child.stderr.take().unwrap().read_to_string(&mut err).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(status.success() && out.contains("git-bash-ok"), "{status:?} out: {out} err: {err}");
    }

    // Live, on a Windows machine whose run pool is set up: a sandboxed spawn started the way `harness_spawn` starts one
    // (the command from `agent_command`, `prepare_child`, all three pipes) runs as a pool account and answers on its
    // pipes, within a minute. Fails if Watchman's own launch hangs or loses the agent's output.
    #[cfg(windows)]
    #[test]
    fn a_sandboxed_spawn_runs_and_answers_on_its_pipes() {
        use std::io::Read as _;
        if !crate::sandbox_pool::sandbox_pool_available() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("watchman-sandboxed-spawn-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let cmd_exe = r"C:\Windows\System32\cmd.exe";
        let args = ["/c".to_string(), "whoami".to_string()];
        let mut cmd = agent_command(cmd_exe, &args, Some("agy"), true, &dir).unwrap();
        cmd.current_dir(&dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        prepare_child(&mut cmd, cmd_exe);
        let mut child = cmd.spawn().unwrap();
        drop(child.stdin.take());
        let started = std::time::Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if started.elapsed() > Duration::from_secs(60) {
                let _ = child.kill();
                panic!("the sandboxed spawn did not finish within a minute");
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let mut out = String::new();
        child.stdout.take().unwrap().read_to_string(&mut out).unwrap();
        let mut err = String::new();
        child.stderr.take().unwrap().read_to_string(&mut err).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(status.success(), "{status:?} out: {out} err: {err}");
        assert!(out.to_lowercase().contains("insbx-run-"), "ran as {out:?}");
    }

    // Fails if a chat cannot find agy where the session's Antigravity is: the CLI is looked for beside the ACP server.
    #[test]
    fn agy_is_looked_for_beside_the_acp_server() {
        let acp = PathBuf::from("/home/me/.local/share/agy-acp/agy_acp_server.par");
        assert_eq!(
            agy_beside(Some(acp)),
            Some(PathBuf::from("/home/me/.local/share/agy-acp/agy"))
        );
        assert_eq!(agy_beside(None), None);
    }
}

#[cfg(test)]
mod codex_resolution_tests {
    use super::*;

    /// A `codex` that `existing_binary` accepts on this platform.
    fn fake_codex(dir: &Path) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        let path = dir.join(if cfg!(windows) { "codex.exe" } else { "codex" });
        std::fs::write(&path, b"#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        path
    }

    #[test]
    fn the_shell_codex_wins_over_an_older_one_in_local_bin() {
        let dir = std::env::temp_dir().join(format!("watchman-codex-order-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let home = dir.join("home");
        let local_bin = fake_codex(&home.join(".local/bin"));
        let from_shell = fake_codex(&dir.join("brew/bin"));

        let resolved = first_binary(codex_candidates(Some(home.clone()), None, Some(from_shell.clone())));
        assert_eq!(resolved, Some(from_shell), "the codex the shell resolves must win");

        // A GUI launch that never sees a shell still finds the fixed install.
        let resolved = first_binary(codex_candidates(Some(home), None, None));
        assert_eq!(resolved, Some(local_bin));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A runnable stand-in that answers `--version` as the real one does.
    fn fake_codex_version(dir: &Path, version: &str) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        #[cfg(windows)]
        let path = {
            let path = dir.join("codex.cmd");
            std::fs::write(&path, format!("@echo codex-cli {version}\r\n")).unwrap();
            path
        };
        #[cfg(not(windows))]
        let path = {
            use std::os::unix::fs::PermissionsExt;
            let path = dir.join("codex");
            std::fs::write(&path, format!("#!/bin/sh\necho codex-cli {version}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        path
    }

    /// The owner, 2026-11-06: Watchman ran the 0.145 listed first and offered 3 models, while
    /// the terminal ran 0.167 and offered 8.
    #[test]
    fn the_newest_codex_wins_wherever_it_is_listed() {
        let dir = std::env::temp_dir().join(format!("watchman-codex-newest-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let old = fake_codex_version(&dir.join("native"), "0.145.0");
        let new = fake_codex_version(&dir.join("npm"), "0.167.0");
        let cache: NewestCache = std::sync::Mutex::new(None);
        assert_eq!(newest_install(&cache, vec![old.clone(), new.clone()]), Some(new.clone()));
        let cache: NewestCache = std::sync::Mutex::new(None);
        assert_eq!(newest_install(&cache, vec![new.clone(), old]), Some(new.clone()));
        // Nothing listed exists: found next time, not remembered as missing.
        let cache: NewestCache = std::sync::Mutex::new(None);
        assert_eq!(newest_install(&cache, vec![dir.join("gone").join("codex")]), None);
        assert_eq!(newest_install(&cache, vec![new.clone()]), Some(new));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The folders of a real npm install on Windows, 0.167.
    #[test]
    fn the_real_exe_is_found_inside_an_npm_package() {
        let dir = std::env::temp_dir().join(format!("watchman-codex-package-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(codex_exe_in_package(&dir), None, "no package");
        let bin = dir.join("node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        std::fs::write(dir.join("bin/codex.js"), "").unwrap();
        assert_eq!(codex_exe_in_package(&dir), None, "the package's own bin holds only the wrapper script");
        std::fs::write(bin.join("codex.exe"), "").unwrap();
        assert_eq!(codex_exe_in_package(&dir), Some(bin.join("codex.exe")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_native_windows_codex_still_wins_over_path() {
        let dir = std::env::temp_dir().join(format!("watchman-codex-native-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let native = fake_codex(&dir.join("native"));
        let from_shell = fake_codex(&dir.join("npm"));

        let resolved = first_binary(codex_candidates(None, Some(native.clone()), Some(from_shell)));
        assert_eq!(resolved, Some(native));

        let _ = std::fs::remove_dir_all(&dir);
    }
}

fn configured_binary_name_eq(path: &Path, expected: &str) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    if cfg!(windows) {
        return binary_name_eq(path, expected);
    }
    name == expected
}

fn binary_name_eq(path: &Path, expected: &str) -> bool {
    path.file_stem()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            if cfg!(windows) {
                name.eq_ignore_ascii_case(expected)
            } else {
                name == expected
            }
        })
}

fn path_has_component(path: &Path, needle: &str) -> bool {
    path.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .is_some_and(|name| name == needle)
    })
}

fn is_executable_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path)
            .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
            && path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| {
                    ["exe", "cmd", "bat", "com"]
                        .iter()
                        .any(|allowed| ext.eq_ignore_ascii_case(allowed))
                })
    }
}

/// Resolve `name` the way a terminal would, then fall back to common install
/// dirs. Finder-launched apps inherit launchd's PATH (`/usr/bin:/bin/…`), so
/// Homebrew / mise / `~/.local/bin` tools look missing unless we search here.
pub(crate) fn resolve_gui_binary(name: &str) -> Option<PathBuf> {
    which_in_path(&gui_search_path(), name)
}

pub(crate) fn gui_search_path() -> String {
    gui_search_path_from(login_shell_path(), dirs_home(), std::env::var("PATH").ok())
}

fn gui_search_path_from(
    login_path: Option<String>,
    home: Option<String>,
    existing: Option<String>,
) -> String {
    let mut parts: Vec<PathBuf> = Vec::new();
    // Login-shell PATH first so Homebrew, mise, nvm, and custom dirs match
    // the user's terminal. Our own PATH next: that read can fail or time out,
    // and an app started from a terminal still inherits the real thing, which
    // beats guessing. The fixed dirs come last — they are all a Finder launch
    // has, since launchd hands it a bare PATH, and preferring them over an
    // inherited PATH is how an abandoned `~/.local/bin` install wins.
    if let Some(path) = login_path {
        parts.extend(std::env::split_paths(&path));
    }
    if let Some(existing) = existing {
        parts.extend(std::env::split_paths(&existing));
    }
    if let Some(home) = home {
        parts.push(format!("{home}/.local/bin").into());
        parts.push(format!("{home}/.cargo/bin").into());
        parts.push(format!("{home}/.claude/local").into());
        parts.push(format!("{home}/.local/share/claude").into());
        parts.push(format!("{home}/.opencode/bin").into());
        parts.push(format!("{home}/.grok/bin").into());
        parts.push(format!("{home}/.npm-global/bin").into());
        parts.push(format!("{home}/.bun/bin").into());
        parts.push(format!("{home}/AppData/Roaming/npm").into());
        parts.push(format!("{home}/AppData/Local/Yarn/bin").into());
        parts.push(format!("{home}/scoop/shims").into());
    }
    // Unix folders only where they mean something: on Windows `/usr/bin` is a folder of whatever drive is current.
    #[cfg(not(windows))]
    {
        parts.push("/opt/homebrew/bin".into());
        parts.push("/usr/local/bin".into());
        parts.push("/usr/bin".into());
        parts.push("/bin".into());
        parts.push("/snap/bin".into());
    }
    #[cfg(windows)]
    {
        parts.push(r"C:\Program Files\Git\cmd".into());
        parts.push(r"C:\Program Files\nodejs".into());
    }
    // EACH FOLDER ONCE, in its first place: the login PATH and the inherited one are usually the same list, so the
    // joined PATH was twice the user's. On Windows cmd.exe ignores a PATH longer than 8,191 characters outright
    // (measured 2026-11-25: a 10,499-character PATH reads as empty in cmd), and every `.cmd` shim an agent runs (npm,
    // yarn, pnpm) starts through cmd.exe, so it then failed to start at all.
    let mut seen = std::collections::HashSet::new();
    parts.retain(|part| seen.insert(path_identity(part)));
    std::env::join_paths(parts)
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

/// What makes two PATH entries the same folder: on Windows case and either slash do not matter; a trailing separator
/// never does.
fn path_identity(part: &Path) -> String {
    let text = part.to_string_lossy();
    let text = text.trim_end_matches(['/', '\\']);
    if cfg!(windows) {
        text.replace('/', "\\").to_lowercase()
    } else {
        text.to_string()
    }
}

fn apply_gui_path(cmd: &mut Command) {
    cmd.env("PATH", gui_search_path());
}

pub(crate) fn apply_gui_env(cmd: &mut Command) {
    // First: it loads the login-shell snapshot the forwarded keys come from.
    apply_gui_path(cmd);
    apply_forwarded_shell_env(cmd);
    // Watchman itself may be started from inside a Claude Code session, and the
    // inherited marker makes a spawned Claude Code refuse to run at all
    // ("cannot be launched inside another Claude Code session"). The child dies
    // before it reads a byte of stdin, leaving only a generic write failure.
    for key in [
        "CLAUDECODE",
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_CODE_SSE_PORT",
    ] {
        cmd.env_remove(key);
    }
    crate::hide_window_console(cmd);
    if let Some(id) = passwd_identity() {
        if std::env::var_os("HOME").is_none() {
            cmd.env("HOME", &id.home);
        }
        if std::env::var_os("USER").is_none() {
            cmd.env("USER", &id.user);
            cmd.env("LOGNAME", &id.user);
        }
        if std::env::var_os("SHELL").is_none() && !id.shell.is_empty() {
            cmd.env("SHELL", &id.shell);
        }
    } else if let Some(home) = dirs_home() {
        cmd.env("HOME", &home);
        if std::env::var_os("USERPROFILE").is_none() {
            cmd.env("USERPROFILE", &home);
        }
        if std::env::var_os("USER").is_none() {
            if let Ok(username) = std::env::var("USERNAME") {
                cmd.env("USER", username);
            }
        }
    }
    if std::env::var_os("LANG").is_none() && std::env::var_os("LC_ALL").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
}

pub(crate) fn prepare_child(cmd: &mut Command, command: &str) {
    apply_gui_env(cmd);
    if command_basename(command) == "fx" {
        apply_fx_env(cmd);
    }
    if command_basename(command) == "grok" {
        apply_grok_env(cmd);
    }
    // Keys saved in Settings › Providers, after the shell's so a saved one wins.
    // Only these CLIs: Claude/Codex must never get an API key (billing).
    if let name @ ("incode" | "fx" | "grok") = command_basename(command) {
        crate::provider_keys::apply(cmd, name);
    }
    // NO PROJECT SECRET IN AN AGENT CLI'S ENVIRONMENT (the owner, 2026-11-23: an agent uses a secret, never sees it): its
    // own shell inherits this environment and prints straight to the model, past Watchman's redaction. Secrets reach only
    // the Watchman terminal (`pty.rs`), whose output an agent reads redacted (`project_secrets.rs`).
    isolate_child(cmd);
}

/// fx keeps its Gateway credential in the macOS Keychain and reads it by
/// shelling out to `osascript`. From a bundled app that read can block on a
/// SecurityAgent prompt nobody ever sees, and fx then rejects `initialize`
/// outright. Forwarding an API key from the login shell skips the Keychain
/// entirely for users who have one set.
fn apply_fx_env(cmd: &mut Command) {
    for key in [
        "AI_GATEWAY_API_KEY",
        "FX_AI_GATEWAY_API_KEY",
        "VERCEL_OIDC_TOKEN",
    ] {
        if std::env::var_os(key).is_some() {
            continue;
        }
        if let Some(value) = login_shell_env(key) {
            cmd.env(key, value);
        }
    }
}

fn apply_grok_env(cmd: &mut Command) {
    for key in ["XAI_API_KEY", "GROK_CODE_XAI_API_KEY"] {
        if std::env::var_os(key).is_some() {
            continue;
        }
        if let Some(value) = login_shell_env(key) {
            cmd.env(key, value);
        }
    }
}

static LOGIN_SHELL_ENV: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

/// Keys worth keeping out of `printenv`. PATH is the important one: a
/// Finder-launched app inherits only launchd's bare PATH.
const LOGIN_SHELL_KEYS: [&str; 6] = [
    "PATH",
    "AI_GATEWAY_API_KEY",
    "FX_AI_GATEWAY_API_KEY",
    "VERCEL_OIDC_TOKEN",
    "XAI_API_KEY",
    "GROK_CODE_XAI_API_KEY",
];

/// Cloud-routing, proxy and certificate settings a terminal-launched app
/// inherits but a desktop launch never sees: Codex on Bedrock fails with
/// "AWS SDK config did not resolve a region" without them (upstream #468).
/// An allow-list, not the whole shell: a stray `ANTHROPIC_API_KEY` from a
/// shell profile would switch Claude from the subscription to API billing.
const FORWARDED_SHELL_KEYS: [&str; 17] = [
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "ANTHROPIC_VERTEX_PROJECT_ID",
    "CLOUD_ML_REGION",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_PROJECT",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "all_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
];
const FORWARDED_SHELL_PREFIXES: [&str; 1] = ["AWS_"];

fn forwarded_shell_key(key: &str) -> bool {
    FORWARDED_SHELL_KEYS.contains(&key)
        || FORWARDED_SHELL_PREFIXES
            .iter()
            .any(|prefix| key.starts_with(prefix))
}

#[cfg(not(windows))]
fn kept_shell_key(key: &str) -> bool {
    LOGIN_SHELL_KEYS.contains(&key) || forwarded_shell_key(key)
}

/// The forwarded keys the login shell has and this process lacks. A key the
/// process already has reaches the child by inheritance, and it wins.
fn forwarded_shell_env(
    shell: &HashMap<String, String>,
    inherited: impl Fn(&str) -> bool,
) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = shell
        .iter()
        .filter(|(key, _)| forwarded_shell_key(key) && !inherited(key))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    out.sort();
    out
}

fn apply_forwarded_shell_env(cmd: &mut Command) {
    let Some(shell) = LOGIN_SHELL_ENV.lock().ok().and_then(|cache| cache.clone()) else {
        return;
    };
    for (key, value) in forwarded_shell_env(&shell, |key| std::env::var_os(key).is_some()) {
        cmd.env(key, value);
    }
}

fn login_shell_path() -> Option<String> {
    login_shell_env("PATH")
}

fn login_shell_env(name: &str) -> Option<String> {
    let mut cache = LOGIN_SHELL_ENV.lock().ok()?;
    if cache.is_none() {
        *cache = Some(load_login_shell_env());
    }
    cache
        .as_ref()
        .and_then(|map| map.get(name).cloned())
        .filter(|value| !value.is_empty())
}

fn load_login_shell_env() -> HashMap<String, String> {
    #[cfg(windows)]
    {
        LOGIN_SHELL_KEYS
            .into_iter()
            .filter_map(|key| {
                let value = std::env::var(key).ok()?;
                (!value.is_empty()).then(|| (key.to_string(), value))
            })
            .collect()
    }
    #[cfg(not(windows))]
    load_unix_login_shell_env()
}

/// Read the environment the user actually gets in a terminal.
///
/// `-lic`, not `-lc`: zsh reads `.zshrc` only for *interactive* shells, and
/// version managers (nvm, fnm, mise, volta) all initialize from there. A
/// login-but-not-interactive shell sees `.zshenv`/`.zprofile` only, so every
/// nvm-managed CLI looks uninstalled.
#[cfg(not(windows))]
fn load_unix_login_shell_env() -> HashMap<String, String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| {
        if cfg!(target_os = "macos") {
            "/bin/zsh".into()
        } else {
            "/bin/bash".into()
        }
    });
    let mut cmd = Command::new(&shell);
    cmd.args(["-lic", "printenv"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    isolate_child(&mut cmd);
    let Ok(child) = cmd.spawn() else {
        return HashMap::new();
    };
    let pid = child.id();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });
    let output = match rx.recv_timeout(LOGIN_SHELL_TIMEOUT) {
        Ok(Ok(output)) => output,
        _ => {
            terminate(pid);
            return HashMap::new();
        }
    };
    let mut map = HashMap::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if kept_shell_key(key) && !value.is_empty() {
            map.insert(key.to_string(), value.to_string());
        }
    }
    map
}

fn command_basename(command: &str) -> &str {
    Path::new(command)
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or(command)
}

#[cfg(unix)]
#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::process::CommandExt;

    fn spawn_group(script: &str) -> std::process::Child {
        Command::new("sh")
            .args(["-c", script])
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn test process")
    }

    fn wait_dead(pid: u32, child: &mut std::process::Child) -> bool {
        for _ in 0..40 {
            let _ = child.try_wait();
            let leader_gone = unsafe { libc::kill(pid as i32, 0) != 0 };
            let group_gone = unsafe { libc::kill(-(pid as i32), 0) != 0 };
            if leader_gone && group_gone {
                return true;
            }
            thread::sleep(Duration::from_millis(50));
        }
        false
    }

    /// A real child so `install_spawn` can be exercised directly, rather than
    /// through a helper that re-states its condition.
    fn live_child() -> (Arc<LiveChild>, std::process::Child) {
        let mut child = Command::new("sleep")
            .arg("30")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn test process");
        let pid = child.id();
        let stdin = child.stdin.take().expect("test child stdin");
        (
            Arc::new(LiveChild {
                cwd: PathBuf::from("/test"),
                stdin: Mutex::new(stdin),
                pid,
                account: None,
            }),
            child,
        )
    }

    fn reap(mut child: std::process::Child) {
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn install_spawn_keeps_a_child_nothing_cancelled() {
        let host = HarnessHost::new();
        let (epoch, kill_all, _) = host.begin_spawn("s1");
        let (live, child) = live_child();
        let pid = live.pid;
        assert!(host
            .install_spawn("s1".into(), epoch, kill_all, live)
            .is_none());
        assert_eq!(host.get("s1").map(|live| live.pid), Some(pid));
        reap(child);
    }

    #[test]
    fn install_spawn_rejects_a_child_killed_mid_spawn() {
        let host = HarnessHost::new();
        let (epoch, kill_all, _) = host.begin_spawn("s1");
        host.kill_session("s1");
        let (live, child) = live_child();
        assert!(host
            .install_spawn("s1".into(), epoch, kill_all, live)
            .is_some());
        assert!(host.get("s1").is_none());
        reap(child);
    }

    #[test]
    fn install_spawn_rejects_a_child_after_kill_all() {
        let host = HarnessHost::new();
        let (epoch, kill_all, _) = host.begin_spawn("s1");
        host.kill_all();
        let (live, child) = live_child();
        assert!(host
            .install_spawn("s1".into(), epoch, kill_all, live)
            .is_some());
        assert!(host.get("s1").is_none());
        reap(child);
    }

    #[test]
    fn kill_during_spawn_invalidates_the_stamp() {
        let host = HarnessHost::new();
        let (epoch, kill_all, prev) = host.begin_spawn("s1");
        assert!(prev.is_none());
        assert!(host.spawn_stamp_current("s1", epoch, kill_all));
        host.kill_session("s1");
        assert!(!host.spawn_stamp_current("s1", epoch, kill_all));
    }

    #[test]
    fn overlapping_spawn_invalidates_the_earlier_one() {
        let host = HarnessHost::new();
        let first = host.begin_spawn("s1");
        let second = host.begin_spawn("s1");
        assert!(!host.spawn_stamp_current("s1", first.0, first.1));
        assert!(host.spawn_stamp_current("s1", second.0, second.1));
    }

    #[test]
    fn kill_all_rejects_an_in_flight_spawn() {
        let host = HarnessHost::new();
        let (epoch, kill_all, _) = host.begin_spawn("s1");
        host.kill_all();
        assert!(!host.spawn_stamp_current("s1", epoch, kill_all));
    }

    #[test]
    fn terminate_reaps_the_process_group() {
        let mut child = spawn_group("sleep 30 & sleep 30");
        let pid = child.id();
        assert!(tree_alive(pid));
        terminate_after(pid, Duration::from_millis(100));
        if !wait_dead(pid, &mut child) {
            let _ = child.kill();
            panic!("process group survived terminate");
        }
    }

    #[test]
    fn kill_completes_while_a_stdin_write_is_blocked() {
        use std::io::Write;
        let host = HarnessHost::new();
        // `sleep` never drains stdin: filling the pipe wedges the writer while
        // it holds the stdin mutex — the worst case recovery must survive.
        let (live, mut child) = live_child();
        host.lock_inner()
            .children
            .insert("wedged".to_string(), live.clone());
        let writer = thread::spawn(move || {
            let payload = vec![b'x'; 8 * 1024 * 1024];
            let mut stdin = live.stdin.lock().unwrap_or_else(|e| e.into_inner());
            let _ = stdin.write_all(&payload);
        });
        thread::sleep(Duration::from_millis(200));
        // Kill needs neither the stdin mutex nor the writer's thread.
        let live = host
            .kill_session("wedged")
            .expect("wedged child registered");
        terminate(live.pid);
        let deadline = Instant::now() + Duration::from_secs(15);
        while !writer.is_finished() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(50));
        }
        assert!(writer.is_finished(), "blocked write survived the kill");
        let _ = writer.join();
        let _ = child.wait();
    }

    #[test]
    fn terminate_escalates_to_sigkill() {
        let mut child = spawn_group("trap '' TERM; while true; do sleep 1; done");
        let pid = child.id();
        assert!(tree_alive(pid));
        terminate_after(pid, Duration::from_millis(150));
        if !wait_dead(pid, &mut child) {
            let _ = child.kill();
            panic!("SIGTERM-ignoring process survived SIGKILL escalate");
        }
    }

    #[test]
    fn terminate_escalates_after_group_leader_exits() {
        let mut child = spawn_group(
            "trap 'exit 0' TERM; sh -c 'trap \"\" TERM; while true; do sleep 1; done' & wait",
        );
        let pid = child.id();
        assert!(tree_alive(pid));
        terminate_after(pid, Duration::from_millis(150));
        if !wait_dead(pid, &mut child) {
            let _ = child.kill();
            panic!("process group survived after its leader exited");
        }
    }

    fn live_group(script: &str) -> (Arc<LiveChild>, std::process::Child) {
        let mut child = Command::new("sh")
            .args(["-c", script])
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn grouped child");
        let pid = child.id();
        let stdin = child.stdin.take().expect("grouped child stdin");
        (
            Arc::new(LiveChild {
                cwd: PathBuf::from("/test"),
                stdin: Mutex::new(stdin),
                pid,
                account: None,
            }),
            child,
        )
    }

    #[test]
    fn kill_all_reaps_term_ignoring_children_before_return() {
        let host = HarnessHost::new();
        let (epoch, kill_all, _) = host.begin_spawn("s1");
        let (live, child) = live_group("trap '' TERM; while true; do sleep 1; done");
        let pid = live.pid;
        // `harness_spawn` always leaves a thread owning the `Child`. Without one
        // the SIGKILLed leader lingers as a zombie that `kill(pid, 0)` still
        // answers, so the test would not be exercising the real shutdown.
        let waiter = thread::spawn(move || {
            let mut child = child;
            let _ = child.wait();
        });
        assert!(host
            .install_spawn("s1".into(), epoch, kill_all, live)
            .is_none());
        host.kill_all();
        let alive = tree_alive(pid);
        let _ = waiter.join();
        assert!(
            !alive,
            "kill_all returned while the harness tree was still alive"
        );
    }

    #[test]
    fn reap_snapshots_kills_a_marked_orphan() {
        let mut child = Command::new("sh")
            .args(["-c", "trap '' TERM; while true; do sleep 1; done"])
            .process_group(0)
            .env(HARNESS_PARENT_ENV, "2147483646")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn marked orphan");
        let pid = child.id();
        reap_snapshots(
            &[ProcessSnapshot {
                pid,
                ppid: 1,
                args: "/Users/n/.local/bin/cursor-agent acp".into(),
                harness_parent: Some(2_147_483_646),
            }],
            std::process::id(),
        );
        if !wait_dead(pid, &mut child) {
            let _ = child.kill();
            panic!("marked orphan survived reap_snapshots");
        }
    }

    #[test]
    fn reap_snapshots_spares_children_of_this_process() {
        let mut child = Command::new("sleep")
            .arg("30")
            .process_group(0)
            .env(HARNESS_PARENT_ENV, std::process::id().to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn live child");
        let pid = child.id();
        reap_snapshots(
            &[ProcessSnapshot {
                pid,
                ppid: std::process::id(),
                args: "sleep 30".into(),
                harness_parent: Some(std::process::id()),
            }],
            std::process::id(),
        );
        if !tree_alive(pid) {
            let _ = child.try_wait();
            panic!("reap_snapshots killed a child of this process");
        }
        reap(child);
    }

    /// The marker is what lets the next launch tell a crashed run's leftovers
    /// from a live instance's children. Every spawn funnels through
    /// `isolate_child`, so losing it here silently un-reaps probes and shells.
    #[cfg(unix)]
    #[test]
    fn only_text_file_busy_is_worth_respawning_for() {
        assert!(is_text_file_busy(&std::io::Error::from_raw_os_error(
            libc::ETXTBSY
        )));
        assert!(!is_text_file_busy(&std::io::Error::from_raw_os_error(
            libc::ENOENT
        )));
        assert!(!is_text_file_busy(&std::io::Error::other("no errno")));
    }

    #[test]
    fn isolate_child_stamps_the_reap_marker() {
        let pid = std::process::id().to_string();
        let mut cmd = Command::new("true");
        isolate_child(&mut cmd);
        assert!(cmd.get_envs().any(|(key, value)| {
            key == std::ffi::OsStr::new(HARNESS_PARENT_ENV)
                && value == Some(std::ffi::OsStr::new(pid.as_str()))
        }));
    }

    #[test]
    fn runtime_binary_paths_stay_fixed_for_the_process() {
        let runtime = Mutex::new(None);
        let old = HashMap::from([("cursor".to_string(), "/old".to_string())]);
        let new = HashMap::from([("cursor".to_string(), "/new".to_string())]);

        assert_eq!(initialize_runtime_binary_paths(&runtime, old.clone()), old);
        assert_eq!(initialize_runtime_binary_paths(&runtime, new), old);
    }

    #[cfg(unix)]
    #[test]
    fn configured_binary_paths_fail_closed_and_stay_exact() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!(
            "watchman-configured-binaries-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let codex = dir.join("codex");
        let opencode = dir.join("opencode");
        let cursor_agent = dir.join("cursor-agent");
        let decoy = dir.join("codex.sh");
        let antigravity = dir.join("agy_acp_server");
        let antigravity_wrapper = dir.join("agy_acp_server.par");
        for path in [
            &codex,
            &opencode,
            &cursor_agent,
            &decoy,
            &antigravity,
            &antigravity_wrapper,
        ] {
            let script: &[u8] =
                if path == &decoy || path == &antigravity || path == &antigravity_wrapper {
                    b"#!/bin/sh\n"
                } else if path == &codex {
                    b"#!/bin/sh\necho 'codex-cli 0.156.1'\n"
                } else if path == &cursor_agent {
                    b"#!/bin/sh\necho '2026.09.23-86fc751'\n"
                } else {
                    b"#!/bin/sh\necho '1.18.32-beta'\n"
                };
            std::fs::write(path, script).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let codex_path = codex.to_string_lossy().into_owned();
        let version_log = dir.join("version.log");
        std::fs::write(
            &codex,
            format!(
                "#!/bin/sh\necho check >> '{}'\necho 'codex-cli 0.156.1'\n",
                version_log.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&codex, std::fs::Permissions::from_mode(0o755)).unwrap();
        // Installed a while ago, as a real binary is: its check is kept.
        std::fs::File::options()
            .write(true)
            .open(&codex)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(3600))
            .unwrap();

        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        let _ = std::fs::remove_file(&version_log);
        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        assert!(!version_log.exists());
        std::fs::write(
            &codex,
            format!(
                "#!/bin/sh\necho check >> '{}'\necho 'codex-cli 0.157.0'\n",
                version_log.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&codex, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        assert!(version_log.exists());
        // Just written, it could change again within the same clock tick and
        // keep its fingerprint, so it is checked again each time until then.
        std::fs::remove_file(&version_log).unwrap();
        assert_eq!(
            resolve_harness_binary_override("codex", &codex_path),
            Ok(codex.clone())
        );
        assert!(version_log.exists());
        assert_eq!(
            resolve_harness_binary_override("opencode", &opencode.to_string_lossy()),
            Ok(opencode.clone())
        );
        assert_eq!(
            resolve_harness_binary_override("cursor", &cursor_agent.to_string_lossy()),
            Ok(cursor_agent.clone())
        );
        assert!(is_resolved_harness_binary(
            &codex_path,
            Some("codex"),
            Some(&codex_path)
        ));
        assert!(!is_resolved_harness_binary(
            &codex_path,
            Some("opencode"),
            Some(&codex_path)
        ));
        assert!(resolve_harness_binary_override("codex", &opencode.to_string_lossy()).is_err());
        assert!(resolve_harness_binary_override(
            "opencode",
            &dir.join("missing").to_string_lossy()
        )
        .is_err());
        assert!(resolve_harness_binary_override("codex", "codex").is_err());
        assert!(resolve_harness_binary_override("codex", &decoy.to_string_lossy()).is_err());
        assert!(
            resolve_harness_binary_override("antigravity", &antigravity.to_string_lossy()).is_err()
        );
        assert_eq!(
            resolve_harness_binary_override("antigravity", &antigravity_wrapper.to_string_lossy()),
            Ok(antigravity_wrapper.clone())
        );

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn which_in_path_takes_the_first_executable_hit() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("watchman-which-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (empty, unreadable, real) = (dir.join("a"), dir.join("b"), dir.join("c"));
        for sub in [&empty, &unreadable, &real] {
            std::fs::create_dir_all(sub).unwrap();
        }

        // A same-named file that is not executable must not win.
        let decoy = unreadable.join("claude");
        std::fs::write(&decoy, b"not a program\n").unwrap();
        std::fs::set_permissions(&decoy, std::fs::Permissions::from_mode(0o644)).unwrap();

        let target = real.join("claude");
        std::fs::write(&target, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755)).unwrap();

        let path = format!(
            "{}::{}:{}",
            empty.display(),
            unreadable.display(),
            real.display()
        );
        assert_eq!(which_in_path(&path, "claude"), Some(target));
        assert_eq!(which_in_path(&path, "codex"), None);
        assert_eq!(which_in_path("", "claude"), None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn gui_search_path_puts_login_path_ahead_of_fallbacks() {
        let path = gui_search_path_from(
            Some("/custom/gh-dir:/usr/bin".into()),
            Some("/tmp/home".into()),
            Some("/inherited/bin".into()),
        );
        let parts: Vec<&str> = path.split(':').collect();
        let at = |dir: &str| parts.iter().position(|part| *part == dir).unwrap();
        assert_eq!(parts[0], "/custom/gh-dir");
        assert!(parts.contains(&"/tmp/home/.grok/bin"));
        assert!(parts.contains(&"/usr/local/bin"));
        assert!(at("/custom/gh-dir") < at("/inherited/bin"));
        assert!(at("/inherited/bin") < at("/tmp/home/.local/bin"));
        assert!(at("/tmp/home/.local/bin") < at("/opt/homebrew/bin"));
    }

    /// The login read can fail or time out, and the fixed dirs are guesses: a
    /// `claude` the user actually installed, on the PATH we were launched with,
    /// has to win over an abandoned `~/.local/bin` one.
    #[test]
    fn inherited_path_beats_fixed_dirs_when_the_login_read_fails() {
        let path = gui_search_path_from(
            None,
            Some("/tmp/home".into()),
            Some("/opt/mise/shims:/usr/bin".into()),
        );
        let parts: Vec<&str> = path.split(':').collect();
        let at = |dir: &str| parts.iter().position(|part| *part == dir).unwrap();
        assert_eq!(parts[0], "/opt/mise/shims");
        assert!(at("/opt/mise/shims") < at("/tmp/home/.local/bin"));
        assert!(at("/tmp/home/.local/bin") < at("/opt/homebrew/bin"));
    }

    #[test]
    fn resolve_gui_binary_finds_a_binary_on_the_gui_path() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("watchman-gui-bin-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("gh");
        std::fs::write(&target, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755)).unwrap();

        let path = gui_search_path_from(Some(dir.to_string_lossy().into_owned()), None, None);
        assert_eq!(which_in_path(&path, "gh"), Some(target));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cursor_agent_accepts_symlink_named_agent() {
        let dir = std::env::temp_dir().join(format!("watchman-agent-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("cursor-agent-pack")).unwrap();
        let target = dir.join("cursor-agent-pack/cursor-agent");
        std::fs::write(&target, b"#!/bin/sh\n").unwrap();
        let agent = dir.join("agent");
        std::os::unix::fs::symlink(&target, &agent).unwrap();
        assert!(is_cursor_agent(&agent));
        assert!(!is_cursor_agent(&dir.join("missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pi_accepts_coding_agent_and_rejects_other_pi() {
        let dir = std::env::temp_dir().join(format!("watchman-pi-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let named = dir.join("pi-coding-agent");
        std::fs::write(&named, b"#!/bin/sh\n").unwrap();
        assert!(is_pi_coding_agent(&named));

        let shim = dir.join("pi");
        std::fs::write(
            &shim,
            b"#!/usr/bin/env node\nrequire('@earendil-works/pi-coding-agent/cli.js');\n",
        )
        .unwrap();
        assert!(is_pi_coding_agent(&shim));

        let other = dir.join("pi");
        std::fs::write(&other, b"#!/bin/sh\necho 3.14159\n").unwrap();
        // Overwrite the shim: a calculator named `pi` must not match.
        assert!(!file_mentions_pi_coding_agent(&other));
        assert!(!is_pi_coding_agent(&other));

        assert!(!is_pi_coding_agent(&dir.join("missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn omp_accepts_rpc_capable_binary_and_rejects_other_names() {
        let dir = std::env::temp_dir().join(format!("watchman-omp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // omp is a compiled binary, so identification leans on the --help probe.
        // A shell stub that answers `--help` the same way stands in for it here.
        let agent = dir.join("omp");
        std::fs::write(
            &agent,
            b"#!/bin/sh\necho '--mode=<value> Output mode: text, json, rpc, or rpc-ui'\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&agent, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        #[cfg(unix)]
        assert!(is_omp_agent(&agent));

        // oh-my-posh and friends must not win the name.
        let other = dir.join("oh-my-posh");
        std::fs::write(&other, b"#!/bin/sh\necho prompt theme engine\n").unwrap();
        assert!(!is_omp_agent(&other));

        assert!(!is_omp_agent(&dir.join("missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fx_accepts_vercel_agent_and_rejects_json_viewer() {
        let dir = std::env::temp_dir().join(format!("watchman-fx-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let agent = dir.join("fx");
        std::fs::write(&agent, b"#!/bin/sh\necho vercel-labs/fx\n# FX_MODEL\n").unwrap();
        assert!(is_fx_agent(&agent));

        let viewer = dir.join("fx-viewer");
        std::fs::write(&viewer, b"#!/bin/sh\necho Terminal JSON viewer\n").unwrap();
        assert!(!is_fx_agent(&viewer));

        let other = dir.join("fx");
        std::fs::write(&other, b"#!/bin/sh\necho json viewer\n").unwrap();
        assert!(!file_mentions_fx_agent(&other));
        assert!(!is_fx_agent(&other));

        assert!(!is_fx_agent(&dir.join("missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The real fx binary carries its markers megabytes in. A head-only read
    /// missed them and silently fell back to spawning `fx --help`.
    #[test]
    fn fx_marker_is_found_past_the_first_chunk() {
        let dir = std::env::temp_dir().join(format!("watchman-fx-deep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let agent = dir.join("fx");
        let mut blob = vec![b'\0'; 6 * 1024 * 1024];
        blob.extend_from_slice(b"https://github.com/vercel-labs/fx");
        std::fs::write(&agent, &blob).unwrap();
        assert!(file_mentions_fx_agent(&agent));

        // A marker straddling a chunk boundary must still be caught.
        let split = dir.join("fx-split");
        let mut edge = vec![b'\0'; 1024 * 1024 - 4];
        edge.extend_from_slice(b"vercel-labs/fx");
        std::fs::write(&split, &edge).unwrap();
        assert!(file_mentions_fx_agent(&split));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn grok_accepts_official_install_path_and_markers() {
        let dir = std::env::temp_dir().join(format!("watchman-grok-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let home = dir.join(".grok/bin");
        std::fs::create_dir_all(&home).unwrap();

        let agent = home.join("grok");
        std::fs::write(&agent, b"#!/bin/sh\necho other grok\n").unwrap();
        assert!(is_grok_agent(&agent));

        let marked = dir.join("grok");
        std::fs::write(&marked, b"#!/bin/sh\n# Grok Build\n# xai-grok\n").unwrap();
        assert!(is_grok_agent(&marked));

        let other = dir.join("grok-cli");
        std::fs::write(&other, b"#!/bin/sh\necho not grok\n").unwrap();
        assert!(!is_grok_agent(&other));

        assert!(!is_grok_agent(&dir.join("missing")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[cfg(unix)]
    fn antigravity_resolver_prefers_executable_wrapper_and_tracks_orphans() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("watchman-agy-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        let wrapper = dir.join("bin/agy_acp_server.par");
        let server = dir.join("agy_acp_server.par");
        std::fs::write(&wrapper, b"#!/bin/sh\nexit 0\n").unwrap();
        std::fs::write(&server, b"#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&server, std::fs::Permissions::from_mode(0o755)).unwrap();
        let candidates = vec![wrapper.clone(), server.clone()];
        assert_eq!(first_binary(candidates.clone()), Some(server));
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(first_binary(candidates), Some(wrapper));
        assert!(looks_like_harness_argv(
            "/home/user/.local/share/agy-acp/agy_acp_server.par"
        ));
        assert!(!looks_like_harness_argv("agy --help"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn antigravity_launch_args_match_the_platform_registry() {
        if cfg!(target_os = "linux") {
            assert_eq!(antigravity_args(), vec!["--uid="]);
        } else {
            assert!(antigravity_args().is_empty());
        }
    }

    #[test]
    fn command_basename_strips_path() {
        assert_eq!(command_basename("/Users/me/.local/bin/fx"), "fx");
        assert_eq!(command_basename("fx"), "fx");
        assert_eq!(command_basename("/Users/me/.grok/bin/grok"), "grok");
        assert_eq!(command_basename("fx.exe"), "fx");
    }

    #[test]
    fn passwd_identity_resolves_the_current_user() {
        let id = passwd_identity().expect("passwd");
        assert!(!id.user.is_empty());
        assert!(PathBuf::from(&id.home).is_dir());
    }
}

#[cfg(test)]
mod exec_allowlist_tests {
    use super::*;

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn allows_known_catalog_args() {
        for provider in [None, Some("cursor"), Some("opencode")] {
            assert!(exec_args_allowed(provider, &args(&["--version"])));
            assert!(exec_args_allowed(provider, &args(&["--list-models"])));
            assert!(exec_args_allowed(provider, &args(&["models", "--verbose"])));
            assert!(exec_args_allowed(provider, &args(&["models", "--json"])));
            assert!(exec_args_allowed(provider, &args(&["models"])));
            assert!(exec_args_allowed(provider, &args(&["status", "--json"])));
            assert!(exec_args_allowed(provider, &args(&["agent", "list"])));
        }
    }

    #[test]
    fn allows_service_args_only_for_opencode() {
        for service in [
            &["service", "status"][..],
            &["service", "start"][..],
            &["service", "get", "password"][..],
        ] {
            assert!(exec_args_allowed(Some("opencode"), &args(service)));
            assert!(!exec_args_allowed(None, &args(service)));
            assert!(!exec_args_allowed(Some("cursor"), &args(service)));
        }
    }

    #[test]
    fn rejects_other_args() {
        for rejected in [
            &[][..],
            &["--help"][..],
            &["--version", "--json"][..],
            &["-c", "id"][..],
            &["agent", "list", "--json"][..],
            &["service", "stop"][..],
            &["service", "get"][..],
            &["service", "status", "--json"][..],
        ] {
            assert!(!exec_args_allowed(Some("opencode"), &args(rejected)));
        }
    }
}

#[cfg(all(windows, test))]
mod windows_binary_tests {
    use super::*;

    #[test]
    fn configured_binary_path_accepts_windows_shim_extension() {
        let dir = std::env::temp_dir().join(format!(
            "watchman-configured-windows-binary-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let shim = dir.join("codex.cmd");
        std::fs::write(&shim, b"@echo off\r\necho codex-cli 0.156.1\r\n").unwrap();
        let shim_path = shim.to_string_lossy().into_owned();

        assert_eq!(
            resolve_harness_binary_override("codex", &shim_path),
            Ok(shim.clone())
        );
        assert!(is_resolved_harness_binary(
            &shim_path,
            Some("codex"),
            Some(&shim_path)
        ));

        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod reap_logic_tests {
    use super::*;

    fn row(pid: u32, ppid: u32, args: &str, parent: Option<u32>) -> ProcessSnapshot {
        ProcessSnapshot {
            pid,
            ppid,
            args: args.into(),
            harness_parent: parent,
        }
    }

    #[test]
    fn parse_ps_row_reads_pid_ppid_and_args() {
        let parsed = parse_ps_row(
            " 2436     1 /Users/n/.local/bin/cursor-agent --use-system-ca index.js acp",
        )
        .unwrap();
        assert_eq!(parsed.pid, 2436);
        assert_eq!(parsed.ppid, 1);
        assert!(parsed.args.contains("cursor-agent"));
        assert!(parsed.args.ends_with(" acp") || parsed.args.ends_with("acp"));
        assert_eq!(parsed.harness_parent, None);
    }

    #[test]
    fn parse_ps_row_reads_harness_parent_from_env_tail() {
        let parsed = parse_ps_row(
            " 27129 21504 /Users/n/cursor-agent acp PATH=/usr/bin WATCHMAN_HARNESS_PARENT=21504 HOME=/tmp",
        )
        .unwrap();
        assert_eq!(parsed.pid, 27129);
        assert_eq!(parsed.ppid, 21504);
        assert_eq!(parsed.harness_parent, Some(21504));
    }

    #[test]
    fn parse_proc_ppid_skips_a_comm_holding_spaces_and_parens() {
        assert_eq!(
            parse_proc_ppid("2436 (cursor-agent) S 1 2436 2436 0 -1"),
            Some(1)
        );
        assert_eq!(
            parse_proc_ppid("2436 (Web Content (x)) S 21504 2436 0 -1"),
            Some(21504)
        );
        assert_eq!(parse_proc_ppid("2436 no-parens S 1"), None);
    }

    #[test]
    fn harness_parent_from_bytes_reads_the_marker() {
        let mut buf = b"PATH=/usr/bin\0".to_vec();
        buf.extend_from_slice(HARNESS_PARENT_ENV.as_bytes());
        buf.extend_from_slice(b"=21504\0HOME=/tmp\0");
        assert_eq!(harness_parent_from_bytes(&buf), Some(21504));
    }

    #[test]
    fn should_reap_marked_child_of_a_dead_parent() {
        let proc = row(
            10,
            1,
            "/Users/n/.local/bin/cursor-agent --use-system-ca index.js acp",
            Some(999),
        );
        assert!(should_reap_process(&proc, 42, |_| false));
        assert!(!should_reap_process(&proc, 42, |_| true));
    }

    #[test]
    fn should_not_reap_our_own_marked_child() {
        let proc = row(10, 42, "/Users/n/.local/bin/cursor-agent acp", Some(42));
        assert!(!should_reap_process(&proc, 42, |_| true));
    }

    #[test]
    fn should_not_reap_a_terminal_program_even_if_marked() {
        assert!(!should_reap_process(
            &row(10, 1, "tmux new -s work", Some(999)),
            42,
            |_| false,
        ));
        assert!(!should_reap_process(
            &row(11, 1, "npm start", Some(999)),
            42,
            |_| false,
        ));
        assert!(!should_reap_process(
            &row(12, 1, "-zsh", Some(999)),
            42,
            |_| false,
        ));
    }

    #[test]
    fn looks_like_harness_argv_accepts_agent_clis_only() {
        assert!(looks_like_harness_argv(
            "/Users/n/.local/bin/cursor-agent --use-system-ca index.js acp"
        ));
        assert!(looks_like_harness_argv(
            "/opt/homebrew/bin/node /Users/n/.local/share/cursor-agent/versions/x/index.js worker-server"
        ));
        assert!(looks_like_harness_argv("/Users/n/.local/bin/claude --help"));
        assert!(looks_like_harness_argv("/Users/n/.local/bin/hermes acp"));
        assert!(!looks_like_harness_argv("tmux new -s work"));
        assert!(!looks_like_harness_argv("npm start"));
        assert!(!looks_like_harness_argv(
            "node /Users/n/code/app/node_modules/typescript/lib/tsserver.js"
        ));
    }

    #[test]
    fn parse_ps_pid_command_does_not_treat_the_binary_as_ppid() {
        let (pid, command) = parse_ps_pid_command(
            " 27129 /Users/n/cursor-agent acp PATH=/usr/bin WATCHMAN_HARNESS_PARENT=21504 HOME=/tmp",
        )
        .unwrap();
        assert_eq!(pid, 27129);
        assert_eq!(harness_parent_from_bytes(command.as_bytes()), Some(21504));
    }

    #[test]
    fn should_reap_legacy_cursor_acp_orphaned_to_launchd() {
        let args = "/Users/n/.local/bin/cursor-agent --use-system-ca /Users/n/index.js acp";
        assert!(should_reap_process(&row(10, 1, args, None), 42, |_| false));
        assert!(!should_reap_process(&row(10, 42, args, None), 42, |_| true));
        assert!(!is_legacy_orphaned_cursor_acp(
            "node /usr/local/bin/typescript-language-server --stdio"
        ));
    }
}

#[cfg(test)]
mod provider_account_env_tests {
    use super::*;
    use std::ffi::OsStr;

    /// `Some(None)`: removed; `Some(Some(v))`: set; `None`: left alone.
    fn env_of<'a>(cmd: &'a Command, name: &str) -> Option<Option<&'a OsStr>> {
        cmd.get_envs()
            .find(|(key, _)| *key == OsStr::new(name))
            .map(|(_, value)| value)
    }

    fn placeholder_key() -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        format!("probe-{nanos}")
    }

    #[test]
    fn claude_gets_an_api_key_only_when_the_account_has_one() {
        let dir = Path::new("profile");
        let mut subscription = Command::new("claude");
        apply_account_env(&mut subscription, "claude", dir, None);
        // Stripped and never set: the profile's own sign-in is all it sees.
        assert_eq!(env_of(&subscription, "ANTHROPIC_API_KEY"), Some(None));
        assert_eq!(
            env_of(&subscription, "CLAUDE_CONFIG_DIR"),
            Some(Some(dir.as_os_str()))
        );

        let key = placeholder_key();
        let mut api = Command::new("claude");
        apply_account_env(&mut api, "claude", dir, Some(&key));
        assert_eq!(
            env_of(&api, "ANTHROPIC_API_KEY"),
            Some(Some(OsStr::new(&key)))
        );
        assert_eq!(env_of(&api, "ANTHROPIC_AUTH_TOKEN"), Some(None));
        assert_eq!(env_of(&api, "CLAUDE_CODE_OAUTH_TOKEN"), Some(None));
        assert_eq!(
            env_of(&api, "CLAUDE_CONFIG_DIR"),
            Some(Some(dir.as_os_str()))
        );
    }

    #[test]
    fn codex_accounts_never_get_a_key_from_the_environment() {
        let mut cmd = Command::new("codex");
        apply_account_env(
            &mut cmd,
            "codex",
            Path::new("profile"),
            Some(&placeholder_key()),
        );
        assert_eq!(env_of(&cmd, "OPENAI_API_KEY"), Some(None));
        assert_eq!(env_of(&cmd, "CODEX_API_KEY"), Some(None));
        assert_eq!(env_of(&cmd, "ANTHROPIC_API_KEY"), None);
        assert_eq!(account_api_key("codex", "account-1"), None);
    }

    #[test]
    fn account_ids_are_validated_like_profile_dirs() {
        assert!(validate_provider_account("claude", "account-1_A").is_ok());
        assert!(validate_provider_account("codex", "account-1").is_ok());
        for (provider, id) in [
            ("claude", DEFAULT_PROVIDER_ACCOUNT_ID),
            ("claude", ""),
            ("claude", "../x"),
            ("claude", "a/b"),
            ("claude", "a.b"),
            ("grok", "account-1"),
        ] {
            assert!(
                validate_provider_account(provider, id).is_err(),
                "{provider}:{id:?}"
            );
        }
        assert!(validate_provider_account("claude", &"a".repeat(81)).is_err());
    }

    /// Live: a placeholder key stored for a throwaway account reaches Claude
    /// through the same lookup and env a spawn uses, and Claude rejects it as
    /// an invalid API key — so the key, not a sign-in, is what it ran on.
    /// Opt-in (`-- --ignored`); calls the Anthropic API with the placeholder.
    #[test]
    #[ignore = "live: needs the Claude Code CLI installed; calls its API with a placeholder key"]
    fn a_stored_account_key_reaches_claude() {
        let claude = resolve_claude().expect("claude installed");
        let id = format!("account-probe-{}", std::process::id());
        let dir =
            std::env::temp_dir().join(format!("watchman-claude-apikey-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        crate::provider_keys::provider_account_key_set(
            "claude".into(),
            id.clone(),
            placeholder_key(),
        )
        .expect("save");

        let mut cmd = Command::new(&claude);
        cmd.args(["-p", "hi", "--output-format", "json"])
            .current_dir(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        prepare_child(&mut cmd, &claude.to_string_lossy());
        let api_key = account_api_key("claude", &id);
        let had_key = api_key.is_some();
        apply_account_env(&mut cmd, "claude", &dir, api_key.as_deref());
        let out = cmd.output();

        crate::provider_keys::delete_account_key("claude", &id).expect("remove");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(had_key, "the stored key was read back for the spawn");
        let out = out.expect("claude ran");
        let stdout = String::from_utf8_lossy(&out.stdout);
        let reply: serde_json::Value = serde_json::from_str(stdout.trim()).expect("json reply");
        println!(
            "claude -> is_error: {}, result: {}",
            reply["is_error"], reply["result"]
        );
        assert_eq!(reply["is_error"], true);
        assert!(reply["result"]
            .as_str()
            .unwrap_or("")
            .contains("Invalid API key"));
        assert!(!crate::provider_keys::provider_account_key_status("claude".into(), id).unwrap());
    }
}

#[cfg(test)]
mod forwarded_shell_env_tests {
    use super::*;

    fn shell(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn a_desktop_launch_gets_the_shells_aws_and_proxy_settings() {
        let env = shell(&[
            ("AWS_REGION", "eu-west-1"),
            ("AWS_PROFILE", "work"),
            ("HTTPS_PROXY", "http://proxy:3128"),
            ("CLAUDE_CODE_USE_BEDROCK", "1"),
        ]);
        let names: Vec<String> = forwarded_shell_env(&env, |_| false)
            .into_iter()
            .map(|(k, _)| k)
            .collect();
        assert_eq!(
            names,
            [
                "AWS_PROFILE",
                "AWS_REGION",
                "CLAUDE_CODE_USE_BEDROCK",
                "HTTPS_PROXY"
            ]
        );
    }

    #[test]
    fn billing_credentials_and_unlisted_keys_stay_in_the_shell() {
        let env = shell(&[
            ("ANTHROPIC_API_KEY", "x"),
            ("ANTHROPIC_AUTH_TOKEN", "x"),
            ("OPENAI_API_KEY", "x"),
            ("CODEX_API_KEY", "x"),
            ("EDITOR", "vim"),
            ("PATH", "/usr/bin"),
        ]);
        assert!(forwarded_shell_env(&env, |_| false).is_empty());
    }

    #[test]
    fn a_key_the_app_already_has_is_left_to_inheritance() {
        let env = shell(&[("AWS_REGION", "from-shell"), ("AWS_PROFILE", "work")]);
        let out = forwarded_shell_env(&env, |key| key == "AWS_REGION");
        assert_eq!(out, [("AWS_PROFILE".to_string(), "work".to_string())]);
    }
}
