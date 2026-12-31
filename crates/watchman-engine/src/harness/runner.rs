//! Real CLI harness runner (`agy`, `claude`, `codex`, `grok`, `opencode`, `copilot`).
//!
//! Matches Watchman's `src-tauri/src/harness/spawn.rs`:
//! - Subscription CLIs NEVER go to `inmem`'s HTTPS-only API chat endpoint.
//! - Each turn spawns the real installed CLI binary with the active account's isolated profile env,
//!   sets `INCORD_RECORDED_BY=watchman`, brackets the run with `inmem` `run/begin` & `run/close`,
//!   snapshots edited files in `projects::checkpoint` before/after edit tools, and streams live.

#![deny(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use serde_json::json;

// Import `agy_effective_mode_args` so Orchestrator Leads and sandboxed workers avoid interactive shell prompts.
use super::protocol_agy::{AgyStreamParser, agy_effective_mode_args};
use super::protocol_claude::ClaudeStreamParser;
use super::protocol_codex::run_codex_turn;
use crate::agents::{os_sandbox, wag_runtime};
use crate::memory_engine::agents_full::{ProviderSubagentPref, load_agents_full_prefs};
use crate::projects::{checkpoint_mark_edited, checkpoint_prepare_file};
use crate::providers::{
    apply_isolated_account_env, build_cli_command, normalize_provider_id,
    provider_account_profile_dir, resolve_harness_executable,
};
use crate::sessions::memory::{
    RunEvent, inmem_run_begin, inmem_run_close, wrap_with_session_memory,
};

static ACTIVE_HARNESS_PIDS: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();
static ACTIVE_HARNESS_STDINS: OnceLock<Mutex<HashMap<String, Arc<Mutex<ChildStdin>>>>> = OnceLock::new();
static CANCELLED_SESSIONS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static SANDBOX_REQUIRED_SESSIONS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn active_harness_pids() -> &'static Mutex<HashMap<String, u32>> {
    ACTIVE_HARNESS_PIDS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn active_harness_stdins() -> &'static Mutex<HashMap<String, Arc<Mutex<ChildStdin>>>> {
    ACTIVE_HARNESS_STDINS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn register_active_harness_stdin(session_id: &str, stdin: Arc<Mutex<ChildStdin>>) {
    if !session_id.is_empty()
        && let Ok(mut guard) = active_harness_stdins().lock()
    {
        guard.insert(session_id.to_string(), stdin);
    }
}

pub(crate) fn unregister_active_harness_stdin(session_id: &str) {
    if !session_id.is_empty()
        && let Ok(mut guard) = active_harness_stdins().lock()
    {
        guard.remove(session_id);
    }
}

/// Writes an interactive line/payload directly to an active streaming harness process (`agy` / `claude`).
/// Mirrors `src-tauri/src/harness/spawn.rs::harness_write`.
pub fn write_active_harness_stdin(session_id: &str, payload: &str) -> Result<(), String> {
    if session_id.trim().is_empty() {
        return Err("Missing session id for harness_write.".into());
    }
    let handle = active_harness_stdins()
        .lock()
        .ok()
        .and_then(|g| g.get(session_id).cloned())
        .ok_or_else(|| format!("No active interactive harness stdin for session `{session_id}`."))?;
    let mut stdin = handle
        .lock()
        .map_err(|_| "Active harness stdin lock poisoned.".to_string())?;
    stdin
        .write_all(payload.as_bytes())
        .map_err(|e| format!("Failed writing to harness stdin: {e}"))?;
    if !payload.ends_with('\n') {
        stdin
            .write_all(b"\n")
            .map_err(|e| format!("Failed writing newline to harness stdin: {e}"))?;
    }
    stdin
        .flush()
        .map_err(|e| format!("Failed flushing harness stdin: {e}"))
}

/// True when `session_id` currently has an open bidirectional CLI stdin handle.
pub fn has_active_harness_stdin(session_id: &str) -> bool {
    !session_id.trim().is_empty()
        && active_harness_stdins()
            .lock()
            .ok()
            .is_some_and(|g| g.contains_key(session_id))
}

/// Topic: harness live messaging
/// Formats a live mid-turn user message line matching the interactive JSON protocol of `agy` or `claude`.
pub fn format_live_harness_user_payload(agent: &str, message: &str) -> Option<String> {
    let text = message.trim();
    if text.is_empty() {
        return None;
    }
    match normalize_provider_id(agent).as_str() {
        "antigravity" | "agy" => Some(
            json!({ "event": "user", "message": { "content": text } }).to_string(),
        ),
        "claude" | "claude-code" => Some(
            json!({ "type": "user", "message": { "role": "user", "content": text } }).to_string(),
        ),
        _ => None,
    }
}

/// Topic: harness live messaging
/// Sends a live user message directly into an active streaming CLI process (`agy` / `claude`)
/// mid-turn without queueing or stopping workers (mirrors Antigravity `Ctrl+M` messaging).
pub fn inject_live_harness_user_message(
    session_id: &str,
    agent: &str,
    message: &str,
) -> Result<(), String> {
    let payload = format_live_harness_user_payload(agent, message).ok_or_else(|| {
        format!("Provider `{agent}` does not support live mid-turn stdin injection.")
    })?;
    write_active_harness_stdin(session_id, &payload)
}

fn cancelled_sessions() -> &'static Mutex<HashSet<String>> {
    CANCELLED_SESSIONS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Clears the owner-stopped cancellation flag when starting a brand-new user turn.
pub fn clear_session_cancelled(session_id: &str) {
    if !session_id.is_empty()
        && let Ok(mut guard) = cancelled_sessions().lock()
    {
        guard.remove(session_id);
    }
}

/// True when the owner explicitly stopped/closed `session_id` (prevents ghost fallback respawns!).
pub fn is_session_cancelled(session_id: &str) -> bool {
    !session_id.is_empty()
        && cancelled_sessions()
            .lock()
            .ok()
            .is_some_and(|guard| guard.contains(session_id))
}

fn sandbox_required_sessions() -> &'static Mutex<HashSet<String>> {
    SANDBOX_REQUIRED_SESSIONS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Marks whether `session_id` (e.g., an isolated orchestration worker) strictly requires OS sandbox
/// enforcement so `run_harness_turn` returns a clear error instead of silently running unsandboxed.
pub fn set_worker_sandbox_required(session_id: &str, required: bool) {
    if session_id.trim().is_empty() {
        return;
    }
    if let Ok(mut guard) = sandbox_required_sessions().lock() {
        if required {
            guard.insert(session_id.to_string());
        } else {
            guard.remove(session_id);
        }
    }
}

pub fn is_worker_sandbox_required(session_id: &str) -> bool {
    !session_id.trim().is_empty()
        && sandbox_required_sessions()
            .lock()
            .ok()
            .is_some_and(|guard| guard.contains(session_id))
}

pub(crate) fn register_active_harness_pid(session_id: &str, pid: u32) {
    crate::app::reaper::register_child_pid(pid);
    if !session_id.is_empty()
        && pid > 0
        && let Ok(mut guard) = active_harness_pids().lock()
    {
        guard.insert(session_id.to_string(), pid);
    }
}

pub(crate) fn unregister_active_harness_pid(session_id: &str, pid: u32) {
    crate::app::reaper::unregister_child_pid(pid);
    if let Ok(mut guard) = active_harness_pids().lock()
        && guard.get(session_id).copied() == Some(pid)
    {
        guard.remove(session_id);
    }
}

/// Marks `session_id` as owner-cancelled (blocking any fallback retry respawns) and kills
/// the active CLI process tree if running.
pub fn cancel_active_harness_turn(session_id: &str) -> bool {
    if !session_id.is_empty()
        && let Ok(mut guard) = cancelled_sessions().lock()
    {
        guard.insert(session_id.to_string());
    }
    unregister_active_harness_stdin(session_id);
    let pid = active_harness_pids()
        .lock()
        .ok()
        .and_then(|mut guard| guard.remove(session_id));
    let Some(pid) = pid else {
        return false;
    };
    crate::app::reaper::unregister_child_pid(pid);
    kill_process_tree(pid);
    true
}

pub(crate) fn kill_process_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

/// Reads one newline-delimited line using lossy UTF-8 decoding so invalid UTF-8 bytes
/// (e.g. Windows codepage output from subcommands) never abort reading stdout/stderr.
pub(crate) fn read_lossy_line<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> std::io::Result<Option<String>> {
    buf.clear();
    let n = reader.read_until(b'\n', buf)?;
    if n == 0 {
        return Ok(None);
    }
    while matches!(buf.last(), Some(b'\n' | b'\r')) {
        buf.pop();
    }
    Ok(Some(String::from_utf8_lossy(buf).into_owned()))
}

pub(crate) fn log_harness_spawn(
    agent: &str,
    model: &str,
    bin: &Path,
    cwd: &str,
    resume_id: Option<&str>,
    pid: u32,
) {
    crate::app::app_log_line(
        "harness.spawn",
        &format!(
            "agent={agent} model={} bin={} cwd={cwd} resume_id={} pid={pid}",
            model.trim(),
            bin.display(),
            resume_id.unwrap_or("-")
        ),
    );
}

fn is_agy_allowed_slash(trimmed_prompt: &str) -> bool {
    trimmed_prompt
        .split_whitespace()
        .next()
        .is_some_and(|cmd| cmd.eq_ignore_ascii_case("/compact"))
}

/// Resolves the effective Antigravity `--model` argument for `model` and optional `effort`.
/// Orchestrator models (`gemini-pro-orchestrator`, `gemini-pro-orchestrator-neon`) do not expose
/// `-low`/`-medium`/`-high`/`-xhigh` variants in `agy models`, so never append an effort suffix
/// to them (previously caused `Antigravity: invalid model selection (--model "gemini-pro-orchestrator-high")`).
/// Topic: harness runner
pub(crate) fn agy_effective_model(model: &str, effort: Option<&str>) -> Option<String> {
    let m = model.trim();
    if m.is_empty() || m.starts_with('-') {
        return None;
    }
    let low = m.to_ascii_lowercase();
    let has_effort_suffix = low.ends_with("-low")
        || low.ends_with("-medium")
        || low.ends_with("-high")
        || low.ends_with("-xhigh")
        || low.ends_with("-max")
        || low.ends_with("-none");
    let no_effort_variants = low.contains("orchestrator");
    if has_effort_suffix || no_effort_variants {
        return Some(m.to_string());
    }
    let eff = effort.map(str::trim).unwrap_or("").to_ascii_lowercase();
    if !eff.is_empty() && !eff.starts_with('-') {
        Some(format!("{m}-{eff}"))
    } else {
        Some(m.to_string())
    }
}

pub(crate) fn claude_subagent_settings_json(pref: Option<&ProviderSubagentPref>) -> Option<String> {
    let p = pref?;
    if !p.enabled {
        return Some(json!({ "permissions": { "deny": ["Agent"] } }).to_string());
    }
    let mut env = serde_json::Map::new();
    if !p.model.trim().is_empty() {
        env.insert(
            "CLAUDE_CODE_SUBAGENT_MODEL".into(),
            json!(p.model.trim()),
        );
    }
    if !p.effort.trim().is_empty() {
        env.insert(
            "CLAUDE_CODE_SUBAGENT_EFFORT".into(),
            json!(p.effort.trim()),
        );
    }
    if env.is_empty() {
        None
    } else {
        Some(json!({ "env": env }).to_string())
    }
}

/// Computes the effective non-interactive permission level for ALL CLI providers
/// (`antigravity`, `claude`, `codex`, `grok`, `incode`, `copilot`, `cursor`, `hermes`, `fx`,
/// `opencode`, `pi`, `omp`) so Orchestrator Leads (holding a control grant) and workers never
/// deadlock on headless shell prompts while planning turns stay strictly read-only and Codex
/// retains its `workspaceWrite` sandbox policy.
/// Topic: harness protocol
pub(crate) fn effective_orchestration_proxy_level(
    norm_provider: &str,
    proxy_level: u8,
    planning: bool,
    is_orch_worker: bool,
    is_orch_lead: bool,
) -> u8 {
    if planning || (!is_orch_worker && !is_orch_lead) {
        return proxy_level;
    }
    if norm_provider == "codex" {
        proxy_level.max(2)
    } else {
        proxy_level.max(3)
    }
}

pub(crate) fn claude_permission_args(proxy_level: u8, planning: bool) -> Vec<&'static str> {
    if planning {
        vec!["--permission-mode", "plan"]
    } else if proxy_level >= 3 {
        vec![
            "--permission-mode",
            "bypassPermissions",
            "--allow-dangerously-skip-permissions",
        ]
    } else if proxy_level >= 2 {
        vec!["--permission-mode", "acceptEdits"]
    } else {
        vec!["--permission-mode", "default"]
    }
}

/// Whether `agent` is a local CLI harness (subscription/CLI auth), not an Incode HTTPS API service.
pub fn is_cli_harness(agent: &str) -> bool {
    matches!(
        normalize_provider_id(agent).as_str(),
        "antigravity"
            | "claude"
            | "codex"
            | "grok"
            | "opencode"
            | "copilot"
            | "incode"
            | "cursor"
            | "pi"
            | "omp"
            | "fx"
            | "hermes"
    )
}

/// True ONLY when a `(agent, model)` pair belongs on `inmem`'s HTTPS API endpoint.
/// Bare `"incode"` with an installed `incode` CLI binary and non-`api:` model runs the real CLI harness.
pub fn should_use_incode_chat(agent: &str, model: &str) -> bool {
    let norm = normalize_provider_id(agent);
    if norm == "api" || agent.starts_with("api:") {
        return true;
    }
    if model.starts_with("incode:") || model.starts_with("api:") {
        return true;
    }
    if norm == "incode" {
        return resolve_harness_executable("incode").is_none();
    }
    !is_cli_harness(agent)
}

#[derive(Clone, Debug)]
pub struct HarnessTurnRequest {
    pub session_id: String,
    pub agent: String,
    pub model: String,
    pub effort: Option<String>,
    pub account_id: String,
    pub cwd: String,
    pub prompt: String,
    /// Optional `<incord_memory>` block fetched on session start / agent switch / compaction.
    /// Sent ONLY to the agent; `prompt` stays clean in the UI and `RunEvent::Request`.
    pub memory_block: Option<String>,
    pub proxy_level: u8,
    pub planning: bool,
    pub provider_session_id: Option<String>,
    /// When `true` (e.g. blank New Project session running in `~/Projects`), skips `inmem_run_begin`
    /// and `inmem_run_close` so `~/Projects` is NEVER auto-registered as a project!
    pub skip_memory_record: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HarnessToolKind {
    Research,
    Edit,
    Run,
    Agent,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HarnessSubagentEvent {
    pub id: String,
    pub name: String,
    pub type_name: String,
    pub brief: String,
    pub done: bool,
    pub failed: bool,
}

/// Normalized live streaming event emitted by any coding CLI harness (Agy, Claude, Codex, etc.).
/// Topic: harness runner
#[derive(Clone, Debug)]
pub enum HarnessStreamEvent {
    ConversationId(String),
    TextDelta(String),
    ToolStep {
        call_id: String,
        kind: HarnessToolKind,
        verb: String,
        target: String,
        detail: Option<String>,
        done: bool,
        failed: bool,
    },
    /// Individual real edited file path (never a collapsed `"file (+3)"` UI label), used by
    /// the Orchestrator host to report `write_observed` facts with exact scope matching.
    FileWrite {
        path: String,
        done: bool,
        failed: bool,
    },
    Subagent(HarnessSubagentEvent),
    Metrics {
        input_tokens: u64,
        output_tokens: u64,
        context_used: Option<u64>,
    },
}

/// Splits `<watchman_tools>...</watchman_tools>` out of an optional memory/tools payload so that
/// real project memory is wrapped in `<incord_memory>` BEFORE `prompt` (1:1 `withSessionMemory`),
/// while `<watchman_tools>` is ALWAYS appended AFTER `prompt` (1:1 `submitSessionPromptTails.ts`)
/// and NEVER wrapped inside `<incord_memory>` on a brand-new project.
pub(crate) fn assemble_harness_prompt(prompt: &str, block: Option<&str>) -> String {
    let Some(raw) = block.map(str::trim).filter(|s| !s.is_empty()) else {
        return prompt.to_string();
    };
    let (mem_part, tools_part) = if let Some(start) = raw.find("<watchman_tools>") {
        let end = raw[start..]
            .find("</watchman_tools>")
            .map(|rel| start + rel + "</watchman_tools>".len())
            .unwrap_or(raw.len());
        let tools = raw[start..end].trim().to_string();
        let mut rest = String::new();
        rest.push_str(raw[..start].trim());
        let after = raw[end..].trim();
        if !after.is_empty() {
            if !rest.is_empty() {
                rest.push_str("\n\n");
            }
            rest.push_str(after);
        }
        (rest, Some(tools))
    } else {
        (raw.to_string(), None)
    };
    let mut out = if mem_part.is_empty() {
        prompt.to_string()
    } else {
        wrap_with_session_memory(prompt, &mem_part)
    };
    if let Some(tools) = tools_part.filter(|t| !t.is_empty()) {
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(&tools);
    }
    out
}

#[derive(Clone, Debug, Default)]
pub struct HarnessTurnResult {
    pub text: String,
    pub model: String,
    pub conversation_id: Option<String>,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

/// Scrubs stale parent IDE/CLI session variables and redirects Windows PowerShell's
/// `ModuleAnalysisCache` out of project workspaces so every harness starts isolated.
/// Called uniformly by every provider runner (`agy`, `claude`, `codex`, `acp`, `opencode`, `pi`, `simple_cli`).
/// Topic: harness runner
pub(crate) fn scrub_parent_harness_env(cmd: &mut Command) {
    for stale_var in [
        "INCORD_SESSION_ID",
        "ANTIGRAVITY_SESSION_ID",
        "ANTIGRAVITY_CONVERSATION_ID",
        "CLAUDECODE",
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_CODE_SSE_PORT",
        "CODEX_SESSION_ID",
    ] {
        cmd.env_remove(stale_var);
    }
    #[cfg(windows)]
    {
        let ps_cache = std::env::temp_dir().join("watchman-ps-module-cache");
        cmd.env("PSModuleAnalysisCachePath", ps_cache);
    }
}

pub(crate) fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

fn canonical_run_harness(norm: &str) -> &'static str {
    match norm {
        "antigravity" => "agy",
        "claude" => "claude",
        "codex" => "codex",
        "grok" => "grok",
        "opencode" => "opencode",
        "copilot" => "copilot",
        "cursor" => "cursor",
        "pi" => "pi",
        "omp" => "omp",
        "fx" => "fx",
        "hermes" => "hermes",
        _ => "other",
    }
}

pub(crate) fn is_safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

/// Runs ONE real CLI turn on the active subscription/CLI harness and streams every event live.
pub fn run_harness_turn(
    req: &HarnessTurnRequest,
    mut on_event: impl FnMut(HarnessStreamEvent),
) -> Result<HarnessTurnResult, String> {
    let norm = normalize_provider_id(&req.agent);
    if norm == "local" {
        return Err(
            "Incord Mini answers in the Chat window only; pick Claude, Codex or agy for a session."
                .into(),
        );
    }
    let bin = resolve_harness_executable(&norm).ok_or_else(|| {
        format!(
            "{} CLI not found on PATH. Install it or set its path in Settings › Providers › CLIs.",
            crate::harness_title(&norm)
        )
    })?;
    let profile_dir = if req.account_id.is_empty() || req.account_id == "default" {
        None
    } else {
        provider_account_profile_dir(&norm, &req.account_id).ok().flatten()
    };
    if is_session_cancelled(&req.session_id) {
        return Err("Stopped by owner".into());
    }
    let cwd = if !req.cwd.trim().is_empty() && Path::new(&req.cwd).is_dir() {
        req.cwd.clone()
    } else {
        // HARD STOP — ZERO FALLBACK: never run any agent without an existing project folder!
        return Err(
            "No valid project folder exists yet. Create or select a project folder before running an agent."
                .into(),
        );
    };

    if !req.skip_memory_record {
        let _ = inmem_run_begin(&req.session_id, &cwd);
    }
    let started_instant = Instant::now();
    let started_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let mut run_events: Vec<RunEvent> = vec![RunEvent::Request {
        id: format!("{}-req", req.session_id),
        at: started_secs,
        text: req.prompt.clone(),
    }];

    // Elevate headless shell permissions uniformly across ALL 12 CLI providers when running as
    // an Orchestrator Lead or worker (never during planning), while Incord PreToolUse hooks
    // and OS/worktree sandboxes remain enforced.
    let is_orch_worker = os_sandbox::get_worker_scratch_dir(&req.session_id).is_some()
        || wag_runtime::get_worker_wag_env(&req.session_id).is_some();
    let is_orch_lead = crate::agents::control::get_lead_control_env(&req.session_id).is_some();
    let effective_proxy_level = effective_orchestration_proxy_level(
        &norm,
        req.proxy_level,
        req.planning,
        is_orch_worker,
        is_orch_lead,
    );
    let effective_req = HarnessTurnRequest {
        prompt: assemble_harness_prompt(&req.prompt, req.memory_block.as_deref()),
        proxy_level: effective_proxy_level,
        ..req.clone()
    };

    let mut track_event = |ev: HarnessStreamEvent| {
        match &ev {
            HarnessStreamEvent::ToolStep {
                kind,
                target,
                detail,
                done: true,
                failed,
                ..
            } => match kind {
                HarnessToolKind::Research => {
                    if !target.trim().is_empty() {
                        run_events.push(RunEvent::Read {
                            file: target.clone(),
                        });
                    }
                }
                HarnessToolKind::Run => {
                    run_events.push(RunEvent::Command {
                        at: started_secs,
                        command: target.clone(),
                        failed: *failed,
                        output: detail
                            .as_deref()
                            .unwrap_or("")
                            .chars()
                            .rev()
                            .take(4_000)
                            .collect::<String>()
                            .chars()
                            .rev()
                            .collect(),
                    });
                }
                _ => {}
            },
            HarnessStreamEvent::Subagent(sub) if sub.done => {
                run_events.push(RunEvent::Agent {
                    at: started_secs,
                    task: sub.name.clone(),
                    conv: sub.id.clone(),
                });
            }
            _ => {}
        }
        on_event(ev);
    };

    let res = match norm.as_str() {
        "antigravity" => run_agy_turn(
            &bin,
            &effective_req,
            &cwd,
            profile_dir.as_deref(),
            &mut track_event,
        ),
        "claude" => run_claude_turn(
            &bin,
            &effective_req,
            &cwd,
            profile_dir.as_deref(),
            &mut track_event,
        ),
        "codex" => run_codex_turn(
            &bin,
            &effective_req,
            &cwd,
            profile_dir.as_deref(),
            &mut track_event,
        ),
        "cursor" | "hermes" | "fx" => super::protocol_acp::run_acp_turn(
            &bin,
            &norm,
            &effective_req,
            &cwd,
            profile_dir.as_deref(),
            &mut track_event,
        ),
        "pi" | "omp" => super::protocol_pi::run_pi_turn(
            &bin,
            &norm,
            &effective_req,
            &cwd,
            profile_dir.as_deref(),
            &mut track_event,
        ),
        "grok" | "copilot" | "incode" => {
            match super::protocol_acp::run_acp_turn(
                &bin,
                &norm,
                &effective_req,
                &cwd,
                profile_dir.as_deref(),
                &mut track_event,
            ) {
                Ok(out) => Ok(out),
                Err(_) => run_simple_cli_turn(
                    &bin,
                    &norm,
                    &effective_req,
                    &cwd,
                    profile_dir.as_deref(),
                    &mut track_event,
                ),
            }
        }
        "opencode" => super::protocol_opencode::run_opencode_turn(
            &bin,
            &effective_req,
            &cwd,
            profile_dir.as_deref(),
            &mut track_event,
        ),
        other => Err(format!("Unsupported CLI harness `{other}`.")),
    };

    let elapsed_ms = started_instant.elapsed().as_millis();
    match &res {
        Ok(out) => {
            crate::app::app_log_line(
                "harness.done",
                &format!(
                    "agent={norm} elapsed_ms={elapsed_ms} text_len={} conv_id={} error=-",
                    out.text.len(),
                    out.conversation_id.as_deref().unwrap_or("-")
                ),
            );
            if !out.text.trim().is_empty() {
                run_events.push(RunEvent::Said {
                    id: format!("{}-say", req.session_id),
                    at: std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs() as i64)
                        .unwrap_or(started_secs),
                    text: out.text.clone(),
                });
            }
        }
        Err(err) => {
            crate::app::app_log_line(
                "harness.err",
                &format!(
                    "agent={norm} elapsed_ms={elapsed_ms} text_len=0 conv_id={} error={err}",
                    req.provider_session_id.as_deref().unwrap_or("-")
                ),
            );
        }
    }
    let latency_us = started_instant.elapsed().as_micros().min(u64::MAX as u128) as u64;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let (in_tok, out_tok, turn_ok) = match &res {
        Ok(out) => (out.input_tokens, out.output_tokens, true),
        Err(_) => (0, 0, false),
    };
    crate::agents::record_metric_sample(crate::agents::MetricSample {
        at_ms: now_ms,
        kind: "agent_turn".into(),
        name: if req.model.trim().is_empty() {
            norm.clone()
        } else {
            format!("{norm}/{}", req.model.trim())
        },
        latency_us,
        input_tokens: in_tok,
        output_tokens: out_tok,
        ok: turn_ok,
    });
    let bench_source = if req.session_id.starts_with("chat-") {
        "chat"
    } else if req.session_id.starts_with("worker-") || req.planning {
        "orchestrator"
    } else {
        "session"
    };
    crate::agents::record_auto_task_benchmark(
        bench_source,
        &norm,
        if req.model.trim().is_empty() { "default" } else { req.model.trim() },
        &req.prompt,
        if turn_ok { "pass" } else { "fail" },
        latency_us / 1_000,
        in_tok,
        0,
        out_tok,
        0.0,
    );
    if !req.skip_memory_record {
        let _ = inmem_run_close(&req.session_id, canonical_run_harness(&norm), &run_events);
    }
    res
}

/// Runs one Antigravity CLI turn, streaming events and tracking file edits and context usage.
/// Topic: harness runner
fn run_agy_turn(
    bin: &Path,
    req: &HarnessTurnRequest,
    cwd: &str,
    profile_dir: Option<&Path>,
    on_event: &mut impl FnMut(HarnessStreamEvent),
) -> Result<HarnessTurnResult, String> {
    let trimmed_prompt = req.prompt.trim_start();
    if trimmed_prompt.starts_with('/') && !is_agy_allowed_slash(trimmed_prompt) {
        return Err(
            "Antigravity cannot run slash commands in this mode — send it as plain text.".into(),
        );
    }
    let mut args = vec![
        "--input-format=stream-json".to_string(),
        "--output-format=stream-json".to_string(),
        "--add-dir".to_string(),
        cwd.to_string(),
    ];
    let effective_model = agy_effective_model(&req.model, req.effort.as_deref());
    if let Some(ref model) = effective_model {
        args.push("--model".into());
        args.push(model.clone());
    }
    // Detect whether this turn runs an `insbx`-confined worker or an Orchestrator Lead holding a
    // control grant; previously both inherited `--mode accept-edits` (proxy_level 2), which caused
    // headless `agy` to auto-deny `run_command` (`watchman-cli.exe control` / `cargo test`).
    let is_worker = os_sandbox::get_worker_scratch_dir(&req.session_id).is_some()
        || wag_runtime::get_worker_wag_env(&req.session_id).is_some();
    let is_lead_orchestrator =
        crate::agents::control::get_lead_control_env(&req.session_id).is_some();
    for flag in agy_effective_mode_args(
        req.proxy_level,
        req.planning,
        is_worker,
        is_lead_orchestrator,
    ) {
        args.push(flag.into());
    }
    if let Some(ref cid) = req.provider_session_id
        && is_safe_id(cid)
    {
        args.push("--conversation".into());
        args.push(cid.clone());
    }
    let sandbox_required = is_worker_sandbox_required(&req.session_id);
    // 1:1 with original Watchman (`antigravityCli.ts:84-99` + `sandbox_pool.rs`):
    // ONLY orchestration workers (`is_worker` or `sandbox_required`, non-planning) run inside
    // Windows `insbx` (`insbx-run-N` isolated account confined to worktree + `.git`).
    // The owner's own session and Orchestrator Lead run directly under the user's Windows account
    // (with isolated account `HOME`/`USERPROFILE` + real `INCORD_HOME`) so `inmem hook session-start`
    // (`PreInvocation`: Tools/Skills Index, `new_project.rs`, commit baseline) and `inmem hook pre-tool`
    // (`ask_question` visual cards) read `~/.incord/memory-config.toml` and fire 100% reliably.
    let wants_sandbox = !req.planning && (is_worker || sandbox_required);
    let insbx_opt = (wants_sandbox && !cwd.trim().is_empty() && Path::new(cwd).is_dir())
        .then(|| os_sandbox::sandbox_pool_available().then(os_sandbox::resolve_insbx).flatten())
        .flatten();
    let use_sandbox = insbx_opt.is_some();
    if !req.planning
        && !args
            .iter()
            .any(|a| a == "--mode" || a == "--dangerously-skip-permissions")
    {
        args.push("--mode".into());
        args.push("accept-edits".into());
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut cmd = if let Some(insbx) = insbx_opt {
        let git_common = os_sandbox::git_common_dir(cwd);
        let (wrapped_bin, wrapped_args) = os_sandbox::wrap_agy_sandbox_args_with_profile(
            &insbx,
            cwd,
            git_common.as_deref(),
            profile_dir,
            bin,
            &args,
        );
        let mut c = Command::new(wrapped_bin);
        c.args(wrapped_args);
        if let Some(git_bash_path) = os_sandbox::prefer_git_bash_path() {
            c.env("PATH", git_bash_path);
        }
        c
    } else if sandbox_required || (is_worker && cfg!(windows) && os_sandbox::sandbox_pool_can_set_up()) {
        return Err(
            "Sandboxed execution was requested for this agent, but the OS sandbox (`insbx`) run pool is not ready. Run sandbox setup in Settings › Agents › Orchestrator instead of falling back unsandboxed."
                .into(),
        );
    } else {
        build_cli_command(bin, &arg_refs)
    };
    if !cwd.is_empty() {
        cmd.current_dir(cwd);
    }
    scrub_parent_harness_env(&mut cmd);
    apply_isolated_account_env(&mut cmd, "antigravity", profile_dir);
    let agy_sub_pref = load_agents_full_prefs();
    let agy_sub_disabled = agy_sub_pref
        .subagent_prefs
        .get("antigravity")
        .or_else(|| agy_sub_pref.subagent_prefs.get("agy"))
        .is_some_and(|p| !p.enabled);
    if agy_sub_disabled {
        cmd.env("INCORD_SUBAGENTS", "off");
    } else {
        cmd.env_remove("INCORD_SUBAGENTS");
    }
    wag_runtime::apply_worker_wag_env(&mut cmd, &req.session_id);
    os_sandbox::apply_worker_scratch_env(&mut cmd, &req.session_id);
    crate::agents::control::apply_lead_control_env(&mut cmd, &req.session_id);
    cmd.env("INCORD_RECORDED_BY", "watchman")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start Antigravity (`agy`): {e}"))?;
    let child_pid = child.id();
    register_active_harness_pid(&req.session_id, child_pid);
    crate::app::app_log_line(
        "harness.sandbox",
        &format!("agent=antigravity sid={} sandboxed={use_sandbox} is_worker={is_worker}", req.session_id),
    );
    log_harness_spawn(
        "antigravity",
        effective_model.as_deref().unwrap_or(&req.model),
        bin,
        cwd,
        req.provider_session_id.as_deref(),
        child_pid,
    );

    let stdin_opt = child.stdin.take();
    let stdout_opt = child.stdout.take();
    let stderr = child.stderr.take();
    let (Some(mut stdin), Some(stdout)) = (stdin_opt, stdout_opt) else {
        kill_process_tree(child_pid);
        let _ = child.kill();
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, child_pid);
        return Err("Failed to open agy stdio pipes.".into());
    };

    let stderr_handle = std::thread::spawn(move || {
        let mut tail = Vec::new();
        if let Some(err) = stderr {
            let mut reader = BufReader::new(err);
            let mut buf = Vec::new();
            while let Ok(Some(line)) = read_lossy_line(&mut reader, &mut buf) {
                let t = line.trim().to_string();
                if !t.is_empty() {
                    tail.push(t);
                    if tail.len() > 20 {
                        tail.remove(0);
                    }
                }
            }
        }
        tail
    });

    let user_line = json!({
        "event": "user",
        "message": { "content": req.prompt }
    });
    if let Err(e) = writeln!(stdin, "{user_line}") {
        drop(stdin);
        kill_process_tree(child_pid);
        let _ = child.kill();
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, child_pid);
        let _ = stderr_handle.join();
        return Err(format!("Failed to write prompt to agy: {e}"));
    }
    let _ = stdin.flush();
    let shared_stdin = Arc::new(Mutex::new(stdin));
    register_active_harness_stdin(&req.session_id, Arc::clone(&shared_stdin));

    let mut parser = AgyStreamParser::default();
    let mut pending_edits: HashMap<String, String> = HashMap::new();
    let mut outcome: Option<Result<(), String>> = None;
    let mut out_reader = BufReader::new(stdout);
    let mut out_buf = Vec::new();
    while let Ok(Some(line)) = read_lossy_line(&mut out_reader, &mut out_buf) {
        let (evs, edit_ev, end) = parser.read_line_with_edit_path(&line);
        if let Some((call_id, path_opt, done, failed)) = edit_ev {
            if !done {
                if let Some(p) = path_opt {
                    let _ = checkpoint_prepare_file(&req.session_id, cwd, &p);
                    pending_edits.insert(call_id, p);
                }
            } else if !failed {
                let target_p = path_opt.or_else(|| pending_edits.remove(&call_id));
                if let Some(p) = target_p {
                    let _ = checkpoint_mark_edited(&req.session_id, cwd, &p);
                }
            } else {
                pending_edits.remove(&call_id);
            }
        }
        for ev in evs {
            on_event(ev);
        }
        if let Some(done) = end {
            outcome = Some(done);
            break;
        }
    }

    unregister_active_harness_stdin(&req.session_id);
    drop(shared_stdin);
    kill_process_tree(child_pid);
    let _ = child.kill();
    let _ = child.wait();
    unregister_active_harness_pid(&req.session_id, child_pid);
    let err_tail = stderr_handle.join().unwrap_or_default();

    match outcome {
        Some(Ok(())) => Ok(HarnessTurnResult {
            text: parser.text,
            model: req.model.clone(),
            conversation_id: parser.conversation_id,
            input_tokens: parser.input_tokens,
            output_tokens: parser.output_tokens,
        }),
        Some(Err(e)) => Err(e),
        None => {
            let said = err_tail.last().cloned().unwrap_or_default();
            if said.is_empty() {
                Err("Antigravity exited before returning a result.".into())
            } else {
                Err(format!("Antigravity exited early: {said}"))
            }
        }
    }
}

/// Executes a Claude Code turn over `stream-json` stdio with isolated credentials and tool hooks.
/// Topic: harness protocol
fn run_claude_turn(
    bin: &Path,
    req: &HarnessTurnRequest,
    cwd: &str,
    profile_dir: Option<&Path>,
    on_event: &mut impl FnMut(HarnessStreamEvent),
) -> Result<HarnessTurnResult, String> {
    let mut args = vec![
        "--output-format".to_string(),
        "stream-json".to_string(),
        "--verbose".to_string(),
        "--input-format".to_string(),
        "stream-json".to_string(),
        "--include-partial-messages".to_string(),
    ];
    if !req.model.trim().is_empty() && !req.model.starts_with('-') {
        args.push("--model".into());
        args.push(req.model.trim().into());
    }
    if let Some(ref eff) = req.effort
        && !eff.trim().is_empty()
    {
        args.push("--effort".into());
        args.push(eff.trim().into());
    }
    for flag in claude_permission_args(req.proxy_level, req.planning) {
        args.push(flag.into());
    }
    if let Some(ref sid) = req.provider_session_id
        && is_safe_id(sid)
    {
        args.push("--resume".into());
        args.push(sid.clone());
    }
    let full_prefs = load_agents_full_prefs();
    if let Some(settings_json) = claude_subagent_settings_json(full_prefs.subagent_prefs.get("claude"))
    {
        args.push("--settings".into());
        args.push(settings_json);
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut cmd = build_cli_command(bin, &arg_refs);
    if !cwd.is_empty() {
        cmd.current_dir(cwd);
    }
    scrub_parent_harness_env(&mut cmd);
    apply_isolated_account_env(&mut cmd, "claude", profile_dir);
    wag_runtime::apply_worker_wag_env(&mut cmd, &req.session_id);
    os_sandbox::apply_worker_scratch_env(&mut cmd, &req.session_id);
    crate::agents::control::apply_lead_control_env(&mut cmd, &req.session_id);
    cmd.env("INCORD_RECORDED_BY", "watchman")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start Claude CLI: {e}"))?;
    let child_pid = child.id();
    register_active_harness_pid(&req.session_id, child_pid);
    log_harness_spawn(
        "claude",
        &req.model,
        bin,
        cwd,
        req.provider_session_id.as_deref(),
        child_pid,
    );

    let stdin_opt = child.stdin.take();
    let stdout_opt = child.stdout.take();
    let stderr = child.stderr.take();
    let (Some(mut stdin), Some(stdout)) = (stdin_opt, stdout_opt) else {
        kill_process_tree(child_pid);
        let _ = child.kill();
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, child_pid);
        return Err("Failed to open claude stdio pipes.".into());
    };

    let stderr_handle = std::thread::spawn(move || {
        let mut tail = Vec::new();
        if let Some(err) = stderr {
            let mut reader = BufReader::new(err);
            let mut buf = Vec::new();
            while let Ok(Some(line)) = read_lossy_line(&mut reader, &mut buf) {
                let t = line.trim().to_string();
                if !t.is_empty() {
                    tail.push(t);
                    if tail.len() > 20 {
                        tail.remove(0);
                    }
                }
            }
        }
        tail
    });

    let user_line = json!({
        "type": "user",
        "message": { "role": "user", "content": req.prompt }
    });
    if let Err(e) = writeln!(stdin, "{user_line}") {
        drop(stdin);
        kill_process_tree(child_pid);
        let _ = child.kill();
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, child_pid);
        let _ = stderr_handle.join();
        return Err(format!("Failed to write to claude: {e}"));
    }
    let _ = stdin.flush();
    let shared_stdin = Arc::new(Mutex::new(stdin));
    register_active_harness_stdin(&req.session_id, Arc::clone(&shared_stdin));

    let mut parser = ClaudeStreamParser::default();
    let mut touched_edits: Vec<String> = Vec::new();
    let mut outcome: Option<Result<(), String>> = None;
    let mut out_reader = BufReader::new(stdout);
    let mut out_buf = Vec::new();
    while let Ok(Some(line)) = read_lossy_line(&mut out_reader, &mut out_buf) {
        let (evs, edit_paths, end) = parser.read_line_with_edit_paths(&line);
        for p in edit_paths {
            let _ = checkpoint_prepare_file(&req.session_id, cwd, &p);
            if !touched_edits.iter().any(|existing| existing == &p) {
                touched_edits.push(p);
            }
        }
        for ev in evs {
            on_event(ev);
        }
        if let Some(done) = end {
            outcome = Some(done);
            break;
        }
    }
    unregister_active_harness_stdin(&req.session_id);
    drop(shared_stdin);
    kill_process_tree(child_pid);
    let _ = child.kill();
    let _ = child.wait();
    unregister_active_harness_pid(&req.session_id, child_pid);
    let err_tail = stderr_handle.join().unwrap_or_default();

    // Mark edited files even on partial/error exit so checkpoint reflects actual disk edits.
    for p in &touched_edits {
        let _ = checkpoint_mark_edited(&req.session_id, cwd, p);
    }

    match outcome {
        Some(Ok(())) => Ok(HarnessTurnResult {
            text: parser.text,
            model: req.model.clone(),
            conversation_id: parser.session_id,
            input_tokens: parser.input_tokens,
            output_tokens: parser.output_tokens,
        }),
        Some(Err(e)) => Err(e),
        None => {
            let start = err_tail.len().saturating_sub(5);
            let said = err_tail[start..].join(" | ");
            Err(if said.trim().is_empty() {
                "Claude exited before returning a result.".into()
            } else {
                format!("Claude exited early: {}", said.trim())
            })
        }
    }
}

/// Executes a single-shot CLI provider turn (Copilot, OpenCode fallback, or generic CLI) and streams output.
/// Topic: harness protocol
fn run_simple_cli_turn(
    bin: &Path,
    norm: &str,
    req: &HarnessTurnRequest,
    cwd: &str,
    profile_dir: Option<&Path>,
    on_event: &mut impl FnMut(HarnessStreamEvent),
) -> Result<HarnessTurnResult, String> {
    let eff_prompt = if req.planning {
        format!(
            "READ-ONLY PLANNING MODE: Investigate and plan only. Do NOT edit, create, or delete any project files.\n\n{}",
            req.prompt
        )
    } else {
        req.prompt.clone()
    };
    let mut args = match norm {
        "opencode" => vec!["run".to_string(), eff_prompt],
        "copilot" => vec!["-p".to_string(), eff_prompt],
        _ => vec!["-p".to_string(), eff_prompt],
    };
    if !req.model.trim().is_empty() && !req.model.starts_with('-') {
        args.push("--model".into());
        args.push(req.model.trim().into());
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut cmd = build_cli_command(bin, &arg_refs);
    if !cwd.is_empty() {
        cmd.current_dir(cwd);
    }
    scrub_parent_harness_env(&mut cmd);
    apply_isolated_account_env(&mut cmd, norm, profile_dir);
    wag_runtime::apply_worker_wag_env(&mut cmd, &req.session_id);
    os_sandbox::apply_worker_scratch_env(&mut cmd, &req.session_id);
    crate::agents::control::apply_lead_control_env(&mut cmd, &req.session_id);
    if norm == "incode" {
        let sbx_ready = os_sandbox::sandbox_pool_available();
        if is_worker_sandbox_required(&req.session_id) && !sbx_ready {
            return Err(
                "Sandboxed execution was requested for this worker, but the OS sandbox (`insbx`) is not ready."
                    .into(),
            );
        }
        os_sandbox::apply_incode_host_env(&mut cmd, sbx_ready);
    }
    cmd.env("INCORD_RECORDED_BY", "watchman")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start {norm} CLI: {e}"))?;
    let child_pid = child.id();
    register_active_harness_pid(&req.session_id, child_pid);
    log_harness_spawn(
        norm,
        &req.model,
        bin,
        cwd,
        req.provider_session_id.as_deref(),
        child_pid,
    );

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stderr_handle = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut r) = stderr_pipe {
            let _ = r.read_to_end(&mut bytes);
        }
        String::from_utf8_lossy(&bytes).into_owned()
    });

    let mut stdout_bytes = Vec::new();
    if let Some(mut r) = stdout_pipe {
        let _ = r.read_to_end(&mut stdout_bytes);
    }
    let stdout = String::from_utf8_lossy(&stdout_bytes).into_owned();
    let status = child.wait();
    if status.is_err() {
        kill_process_tree(child_pid);
        let _ = child.kill();
    }
    unregister_active_harness_pid(&req.session_id, child_pid);
    let stderr = stderr_handle.join().unwrap_or_default();

    let status = status.map_err(|e| format!("Failed waiting on {norm} CLI: {e}"))?;
    if !status.success() {
        let msg = stderr
            .lines()
            .chain(stdout.lines())
            .find(|l| !l.trim().is_empty())
            .unwrap_or("CLI returned an error.");
        return Err(msg.trim().to_string());
    }
    if !stdout.is_empty() {
        on_event(HarnessStreamEvent::TextDelta(stdout.clone()));
    }
    Ok(HarnessTurnResult {
        text: stdout,
        model: req.model.clone(),
        conversation_id: None,
        input_tokens: 0,
        output_tokens: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::protocol_agy::agy_mode_args;

    #[test]
    fn routes_cli_harnesses_locally_and_incode_apis_to_inmem() {
        assert!(!should_use_incode_chat("agy", "gemini-neon-high"));
        assert!(!should_use_incode_chat("antigravity", "claude-sonnet-4-6"));
        assert!(!should_use_incode_chat("claude", "claude-sonnet-4-6"));
        assert!(!should_use_incode_chat("codex", "gpt-5.4"));
        assert!(!should_use_incode_chat("grok", "grok-4.6"));
        assert!(should_use_incode_chat("incode", "incode:gemini::gemini-2.5-flash"));
        assert!(should_use_incode_chat("api:openai", "gpt-5.4"));
        assert!(should_use_incode_chat("agy", "incode:openai::gpt-5.4"));
    }

    /// Verifies ALL CLI providers elevate cleanly for Orchestrator Leads & workers while keeping
    /// planning turns read-only and Codex on `workspaceWrite` (`>= 2`).
    /// Topic: tests
    #[test]
    fn all_providers_elevate_orchestration_lead_and_worker_permissions_uniformly() {
        for prov in ["antigravity", "claude", "grok", "incode", "copilot", "cursor", "hermes", "fx", "opencode", "pi", "omp"] {
            assert_eq!(effective_orchestration_proxy_level(prov, 2, false, false, true), 3, "{prov} lead");
            assert_eq!(effective_orchestration_proxy_level(prov, 2, false, true, false), 3, "{prov} worker");
            assert_eq!(effective_orchestration_proxy_level(prov, 2, true, true, true), 2, "{prov} planning");
            assert_eq!(effective_orchestration_proxy_level(prov, 2, false, false, false), 2, "{prov} user");
        }
        assert_eq!(effective_orchestration_proxy_level("codex", 2, false, false, true), 2);
        assert_eq!(effective_orchestration_proxy_level("codex", 2, false, true, false), 2);
        assert_eq!(
            claude_permission_args(effective_orchestration_proxy_level("claude", 2, false, false, true), false),
            vec!["--permission-mode", "bypassPermissions", "--allow-dangerously-skip-permissions"]
        );
    }

    #[test]
    fn read_lossy_line_survives_invalid_utf8_bytes() {
        let raw: &[u8] = b"first line\r\nbad \xFF\xFE bytes\nthird line\n";
        let mut reader = BufReader::new(raw);
        let mut buf = Vec::new();
        assert_eq!(read_lossy_line(&mut reader, &mut buf).unwrap().as_deref(), Some("first line"));
        let second = read_lossy_line(&mut reader, &mut buf).unwrap().unwrap();
        assert!(second.starts_with("bad "));
        assert!(second.ends_with(" bytes"));
        assert_eq!(read_lossy_line(&mut reader, &mut buf).unwrap().as_deref(), Some("third line"));
        assert_eq!(read_lossy_line(&mut reader, &mut buf).unwrap(), None);
    }

    #[test]
    fn agy_slash_and_effort_model_helpers() {
        assert!(is_agy_allowed_slash("/compact"));
        assert!(is_agy_allowed_slash("/compact focus on tests"));
        assert!(!is_agy_allowed_slash("/clear"));
        assert!(!is_agy_allowed_slash("/compactfoo"));

        assert_eq!(
            agy_effective_model("gemini-neon", Some("high")).as_deref(),
            Some("gemini-neon-high")
        );
        assert_eq!(
            agy_effective_model("gemini-neon-medium", Some("high")).as_deref(),
            Some("gemini-neon-medium")
        );
        assert_eq!(
            agy_effective_model("gemini-neon", None).as_deref(),
            Some("gemini-neon")
        );
        // Orchestrator models do not expose `-low/-medium/-high` variants in `agy models`.
        assert_eq!(
            agy_effective_model("gemini-pro-orchestrator", Some("high")).as_deref(),
            Some("gemini-pro-orchestrator")
        );
        assert_eq!(
            agy_effective_model("gemini-pro-orchestrator-neon", Some("high")).as_deref(),
            Some("gemini-pro-orchestrator-neon")
        );

        assert_eq!(claude_permission_args(1, false), vec!["--permission-mode", "default"]);
        assert_eq!(claude_permission_args(2, false), vec!["--permission-mode", "acceptEdits"]);
        assert_eq!(claude_permission_args(0, true), vec!["--permission-mode", "plan"]);

        assert!(agy_mode_args(0, false).is_empty());
        assert!(agy_mode_args(1, false).is_empty());
        assert_eq!(agy_mode_args(2, false), vec!["--mode", "accept-edits"]);
        assert_eq!(agy_mode_args(3, false), vec!["--dangerously-skip-permissions"]);
        assert_eq!(agy_mode_args(0, true), vec!["--mode", "plan", "--sandbox"]);
    }

    #[test]
    fn parses_agy_stream_json_deltas_tools_subagents_and_result() {
        let mut p = AgyStreamParser::default();
        let (e1, end1) = p.read_line(
            r#"{"event":"step_update","conversation_id":"conv-abc-123","step_update":{"step_index":1,"state":"ACTIVE","step_type":"tool","tool_name":"view_file","tool_info":{"name":"view_file","parameters":{"AbsolutePath":"D:/repo/src/main.rs"}}}}"#,
        );
        assert!(end1.is_none());
        assert!(e1.iter().any(|e| matches!(e, HarnessStreamEvent::ConversationId(id) if id == "conv-abc-123")));
        assert!(e1.iter().any(|e| matches!(e, HarnessStreamEvent::ToolStep { verb, target, done: false, .. } if verb == "Read" && target == "main.rs")));

        let (e2_pending, _) = p.read_line(
            r#"{"event":"step_update","step_update":{"step_index":2,"state":"PENDING","subagent_info":{"subagents":[{"type_name":"scout","role":"Sidebar Auditor","conversation_id":"sub-42"}]}}}"#,
        );
        assert!(e2_pending.iter().any(|e| matches!(e, HarnessStreamEvent::Subagent(s) if s.name == "Sidebar Auditor" && !s.done && !s.failed)));

        let (e2_done, _) = p.read_line(
            r#"{"event":"step_update","step_update":{"step_index":2,"state":"DONE","subagent_info":{"subagents":[{"type_name":"scout","role":"Sidebar Auditor","conversation_id":"sub-42"}]}}}"#,
        );
        assert!(e2_done.iter().any(|e| matches!(e, HarnessStreamEvent::Subagent(s) if s.name == "Sidebar Auditor" && s.done && !s.failed)));

        let (e3, _) = p.read_line(
            r#"{"event":"step_update","step_update":{"step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"Hello ","usage":{"input_tokens":100,"cache_read_tokens":40,"output_tokens":5}}}"#,
        );
        assert!(e3.iter().any(|e| matches!(e, HarnessStreamEvent::TextDelta(t) if t == "Hello ")));
        assert!(e3.iter().any(|e| matches!(e, HarnessStreamEvent::Metrics { input_tokens: 100, output_tokens: 5, context_used: Some(140) })));
        assert_eq!(p.input_tokens, 100);
        assert_eq!(p.output_tokens, 5);

        let (e4, end4) = p.read_line(
            r#"{"event":"result","result":{"status":"OK","response":"Hello world","usage":{"input_tokens":120000,"cache_read_tokens":30000,"output_tokens":15}}}"#,
        );
        assert!(matches!(end4, Some(Ok(()))));
        assert!(e4.iter().any(|e| matches!(e, HarnessStreamEvent::TextDelta(t) if t == "world")));
        // Cumulative `result.usage` must NOT overwrite the real single-step `context_used` (140)!
        assert!(e4.iter().any(|e| matches!(e, HarnessStreamEvent::Metrics { input_tokens: 120000, output_tokens: 15, context_used: Some(140) })));
        assert_eq!(p.text, "Hello world");
    }

    #[test]
    fn parses_claude_stream_json_and_subagent_task() {
        let mut p = ClaudeStreamParser::default();
        // Hook system events & child tool events must not hijack session_id or text stream.
        let (eh, _) = p.read_line(
            r#"{"type":"system","subtype":"hook_started","session_id":"hook-sess-1"}"#,
        );
        assert!(eh.is_empty());
        assert_eq!(p.session_id, None);

        // Child tool events emit visible subagent steps without hijacking session_id or main text.
        let (ec, _) = p.read_line(
            r#"{"type":"stream_event","session_id":"child-sess","parent_tool_use_id":"t1","event":{"delta":{"text":"child progress"}}}"#,
        );
        assert!(ec.iter().any(|e| matches!(e, HarnessStreamEvent::ToolStep { kind: HarnessToolKind::Agent, verb, .. } if verb == "Subagent")));
        assert_eq!(p.session_id, None);
        assert!(p.text.is_empty());

        // Top-level thinking_delta is parsed as a visible Think step without corrupting reply text.
        let (eth, _) = p.read_line(
            r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Checking invariants..."}}}"#,
        );
        assert!(eth.iter().any(|e| matches!(e, HarnessStreamEvent::ToolStep { verb, .. } if verb == "Think")));
        assert!(p.text.is_empty());

        let (e1, _) = p.read_line(
            r#"{"type":"stream_event","session_id":"sess-99","event":{"delta":{"text":"Hi!"}}}"#,
        );
        assert!(e1.iter().any(|e| matches!(e, HarnessStreamEvent::ConversationId(id) if id == "sess-99")));
        assert!(e1.iter().any(|e| matches!(e, HarnessStreamEvent::TextDelta(t) if t == "Hi!")));

        let (e2, _) = p.read_line(
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Task","input":{"subagent_type":"reviewer","description":"Audit API"}},{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"cargo test"}}]}}"#,
        );
        assert!(e2.iter().any(|e| matches!(e, HarnessStreamEvent::Subagent(s) if s.name == "Audit API" && s.type_name == "reviewer" && !s.done)));
        assert!(e2.iter().any(|e| matches!(e, HarnessStreamEvent::ToolStep { call_id, kind: HarnessToolKind::Run, verb, done: false, .. } if call_id == "t2" && verb == "Run")));

        let (e3, _) = p.read_line(
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":false,"content":"ok"},{"type":"tool_result","tool_use_id":"t2","is_error":true,"content":"failed test"}]}}"#,
        );
        assert!(e3.iter().any(|e| matches!(e, HarnessStreamEvent::Subagent(s) if s.id == "t1" && s.done && !s.failed)));
        assert!(e3.iter().any(|e| matches!(e, HarnessStreamEvent::ToolStep { call_id, done: true, failed: true, .. } if call_id == "t2")));

        // Subsequent assistant message without stream_event deltas still emits text!
        let (e4, _) = p.read_line(
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":" All done."}]}}"#,
        );
        assert!(e4.iter().any(|e| matches!(e, HarnessStreamEvent::TextDelta(t) if t == " All done.")));

        let (e5, end) = p.read_line(
            r#"{"type":"result","subtype":"success","is_error":false,"usage":{"input_tokens":50,"cache_read_input_tokens":100,"cache_creation_input_tokens":20,"output_tokens":10}}"#,
        );
        assert!(matches!(end, Some(Ok(()))));
        assert!(e5.iter().any(|e| matches!(e, HarnessStreamEvent::Metrics { input_tokens: 50, output_tokens: 10, context_used: Some(170) })));
        assert_eq!(p.text, "Hi! All done.");

        // Non-success subtype with errors[] returns Err.
        let mut p_err = ClaudeStreamParser::default();
        let (_, end_err) = p_err.read_line(
            r#"{"type":"result","subtype":"error_max_turns","is_error":false,"errors":["Max turns reached"]}"#,
        );
        assert_eq!(end_err, Some(Err("Max turns reached".to_string())));
    }

    #[test]
    fn builds_claude_subagent_settings_for_disabled_and_overrides() {
        let disabled = ProviderSubagentPref {
            enabled: false,
            model: "haiku".into(),
            effort: "low".into(),
        };
        let s_off = claude_subagent_settings_json(Some(&disabled)).unwrap();
        let v_off: serde_json::Value = serde_json::from_str(&s_off).unwrap();
        assert_eq!(v_off["permissions"]["deny"], json!(["Agent"]));

        let custom = ProviderSubagentPref {
            enabled: true,
            model: "claude-haiku-4-5".into(),
            effort: "low".into(),
        };
        let s_on = claude_subagent_settings_json(Some(&custom)).unwrap();
        let v_on: serde_json::Value = serde_json::from_str(&s_on).unwrap();
        assert_eq!(v_on["env"]["CLAUDE_CODE_SUBAGENT_MODEL"], "claude-haiku-4-5");
        assert_eq!(v_on["env"]["CLAUDE_CODE_SUBAGENT_EFFORT"], "low");

        assert!(claude_subagent_settings_json(Some(&ProviderSubagentPref::default())).is_none());
    }

    /// Topic: tests
    /// Verifies live mid-turn JSON payloads for `antigravity` (`agy`) and `claude`, and rejects unsupported providers.
    #[test]
    fn formats_live_mid_turn_harness_user_payloads() {
        let agy: serde_json::Value = serde_json::from_str(
            &format_live_harness_user_payload("antigravity", "check roadmap").expect("agy payload"),
        )
        .unwrap();
        assert_eq!(agy["event"], "user");
        assert_eq!(agy["message"]["content"], "check roadmap");

        let claude: serde_json::Value = serde_json::from_str(
            &format_live_harness_user_payload("claude-code", "run research").expect("claude payload"),
        )
        .unwrap();
        assert_eq!(claude["type"], "user");
        assert_eq!(claude["message"]["role"], "user");
        assert_eq!(claude["message"]["content"], "run research");

        assert!(format_live_harness_user_payload("codex", "hi").is_none());
        assert!(format_live_harness_user_payload("antigravity", "   ").is_none());
    }
}
