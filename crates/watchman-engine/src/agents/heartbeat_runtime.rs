//! Heartbeat Runtime & Idle Watch Decision Engine.
//!
//! 1:1 pure-Rust (`#![forbid(unsafe_code)]`) port of:
//! - `D:\Projects\watchman\src\features\sessions\model\heartbeat.ts`
//! - `D:\Projects\watchman\src\features\sessions\model\agentWatch.ts`
//!
//! All HTTP URLs route exclusively through `crate::engine_api::*` (zero hardcoded `/v1/` literals).

#![forbid(unsafe_code)]

use std::collections::HashSet;
use std::process::{Command, Stdio};

use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

pub const STALL_BEATS: u32 = 2;
pub const MIN_UNCOMMITTED_CODE_LINES: usize = 5;
pub const LEAD_IDLE_MS: i64 = 120_000;
pub const SILENT_MS: i64 = 900_000;
pub const SILENT_WAITING_MS: i64 = 3_600_000;
pub const MAX_RESUMES: usize = 2;
pub const RESUME_WINDOW_MS: i64 = 1_800_000;

pub const HEARTBEAT_CARD_SOURCE: &str = "heartbeat";
pub const HEARTBEAT_COMMIT_CARD_SOURCE: &str = "heartbeat-commit";

const IGNORED_PATH_PARTS: &[&str] = &[
    "/.incord/",
    "/node_modules/",
    "/target/",
    "/dist/",
    "/build/",
    "/.git/",
    "/.backups/",
];

const IGNORED_BASENAMES: &[&str] = &[
    "package-lock.json",
    "cargo.lock",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lockb",
];

const CODE_EXTENSIONS: &[&str] = &[
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
    ".rs", ".py", ".go", ".java", ".kt", ".swift",
    ".c", ".cc", ".cpp", ".h", ".hpp", ".cs",
    ".rb", ".php", ".vue", ".svelte", ".sql", ".sh",
    ".css", ".scss", ".html", ".toml", ".yaml", ".yml", ".json",
];

fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// True when `file_path` is a real source/config file (excluding lockfiles, docs, logs, and build output).
pub fn is_code_file_path(file_path: &str) -> bool {
    let normalized = file_path.replace('\\', "/").to_ascii_lowercase();
    let padded = if normalized.starts_with('/') {
        normalized.clone()
    } else {
        format!("/{normalized}")
    };
    if IGNORED_PATH_PARTS.iter().any(|p| padded.contains(p)) {
        return false;
    }
    let base = normalized.rsplit('/').next().unwrap_or(&normalized);
    if base.is_empty() || IGNORED_BASENAMES.contains(&base) {
        return false;
    }
    let Some(dot) = base.rfind('.') else {
        return false;
    };
    if dot == 0 {
        return false;
    }
    CODE_EXTENSIONS.contains(&&base[dot..])
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UncommittedCodeSummary {
    pub code_files: usize,
    pub code_lines: usize,
    pub sample_files: Vec<String>,
}

/// Parses combined `git diff --numstat` output lines into `(code_files, code_lines, sample_files)`.
pub fn parse_numstat_code_summary(outputs: &[&str]) -> UncommittedCodeSummary {
    let mut seen_files: HashSet<String> = HashSet::new();
    let mut code_lines = 0usize;
    let mut sample_files: Vec<String> = Vec::new();
    for out in outputs {
        for line in out.lines() {
            let mut parts = line.splitn(3, '\t');
            let (Some(add_s), Some(del_s), Some(path)) =
                (parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            let rel = path.trim();
            if rel.is_empty() || !is_code_file_path(rel) {
                continue;
            }
            let add = add_s.trim().parse::<usize>().unwrap_or(0);
            let del = del_s.trim().parse::<usize>().unwrap_or(0);
            if seen_files.insert(rel.to_string()) && sample_files.len() < 4 {
                sample_files.push(rel.to_string());
            }
            code_lines = code_lines.saturating_add(add.saturating_add(del));
        }
    }
    UncommittedCodeSummary {
        code_files: seen_files.len(),
        code_lines,
        sample_files,
    }
}

fn run_git_numstat(cwd: &str, cached: bool) -> String {
    let mut cmd = Command::new("git");
    cmd.args(["-C", cwd, "diff"]);
    if cached {
        cmd.arg("--cached");
    }
    cmd.arg("--numstat")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_window(&mut cmd);
    cmd.output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default()
}

/// Returns the full uncommitted code diff summary for `cwd` (`git diff --numstat` + `--cached`).
/// Skips Watchman's isolated `chat-workspace`.
pub fn summarize_uncommitted_code(cwd: &str) -> UncommittedCodeSummary {
    let trimmed = cwd.trim();
    if trimmed.is_empty() {
        return UncommittedCodeSummary::default();
    }
    let norm = trimmed.replace('\\', "/").to_ascii_lowercase();
    if norm.contains("/chat-workspace/") || norm.ends_with("/chat-workspace") {
        return UncommittedCodeSummary::default();
    }
    let unstaged = run_git_numstat(trimmed, false);
    let staged = run_git_numstat(trimmed, true);
    parse_numstat_code_summary(&[&unstaged, &staged])
}

/// Runs `git diff --numstat` + `git diff --cached --numstat` (hidden window) and returns total
/// changed lines across code files (`>= MIN_UNCOMMITTED_CODE_LINES` triggers Commit/No card).
pub fn summarize_uncommitted_code_lines(cwd: &str) -> usize {
    summarize_uncommitted_code(cwd).code_lines
}

/// Enqueues a heartbeat stall or commit owner card via `engine_api::owner::enqueue()`.
pub fn enqueue_heartbeat_owner_card(
    project: &str,
    source: &str,
    severity: u8,
    title: &str,
    body: &str,
    dedup_key: &str,
) -> Result<Option<String>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::owner::enqueue(),
        json!({
            "project": project,
            "cwd": project,
            "source": source,
            "severity": severity,
            "title": title,
            "detail": body,
            "dedup_key": dedup_key,
        }),
        tok.as_deref(),
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(true) {
        Ok(v.get("token").and_then(Value::as_str).map(String::from))
    } else {
        let reason = v
            .get("reason")
            .or_else(|| v.get("error"))
            .or_else(|| v.get("result"))
            .and_then(Value::as_str)
            .unwrap_or("engine declined heartbeat owner card");
        Err(reason.to_string())
    }
}

/// Fetches recent owner decision history via `engine_api::owner::history()`.
pub fn fetch_owner_history_recent() -> Vec<Value> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let Ok(v) = get_json(&client, &engine_api::owner::history(), tok.as_deref()) else {
        return Vec::new();
    };
    v.get("cards")
        .or_else(|| v.get("history"))
        .or_else(|| v.get("items"))
        .and_then(Value::as_array)
        .or_else(|| v.as_array())
        .cloned()
        .unwrap_or_default()
}

/// Checks whether the project's roadmap requires continuing after a turn ends
/// via `engine_api::memory::project_roadmap()`.
pub fn check_roadmap_turn_end(
    cwd: &str,
    session_id: &str,
    last_assistant: &str,
    is_orchestrator_lead: bool,
) -> Option<String> {
    if cwd.trim().is_empty() {
        return None;
    }
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::memory::project_roadmap(),
        json!({
            "action": "turn_end",
            "cwd": cwd,
            "session_id": session_id,
            "last_assistant": last_assistant,
            "is_orchestrator_lead": is_orchestrator_lead,
        }),
        tok.as_deref(),
    )
    .ok()?;
    let action = v.get("action").and_then(Value::as_str).unwrap_or("");
    if action == "continue" {
        v.get("reason")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    } else {
        None
    }
}

/// Triggers the centralized `inagent` personal/email/outreach/DNA/social scheduler tick
/// via `engine_api::inagent::scheduler_trigger()`.
pub fn trigger_central_inagent_heartbeat() -> Result<(), String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::inagent::scheduler_trigger(),
        json!({}),
        tok.as_deref(),
    )
    .map(|_| ())
}

/// True when `harness` has an engine Stop hook that continues roadmaps itself.
pub fn harness_has_engine_stop_hook(harness: &str) -> bool {
    matches!(
        harness.trim().to_ascii_lowercase().as_str(),
        "claude" | "codex" | "antigravity" | "agy"
    )
}

/// True when an error/reply indicates the agent CLI process or stream died mid-turn (`agentWatch.ts`).
/// Explicitly excludes owner stops and quota/usage-limit stops (those are handled by fallback/account switch).
/// Topic: heartbeat runtime
pub fn is_agent_death_error(message: &str) -> bool {
    let low = message.to_ascii_lowercase();
    if low.contains("stopped by owner")
        || low.contains("usage limit")
        || low.contains("rate limit")
        || low.contains("quota")
        || low.contains("out of credits")
    {
        return false;
    }
    low.contains("exited")
        || low.contains("process is not running")
        || low.contains("stream disconnected")
        || low.contains("unexpected eof")
        || low.contains("broken pipe")
        || low.contains("connection reset")
        || low.contains("terminated")
        || low.contains("killed")
        || low.contains("stopped unexpectedly")
        || low.contains("channel closed")
        || low.contains("timed out")
}

/// Configurable sliding-window rate limit for automated session/orchestrator wakes.
/// Topic: heartbeat runtime
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WakeBudgetConfig {
    pub max_attempts: u32,
    pub window_mins: u32,
    pub escalate_to_proxy: bool,
}

impl Default for WakeBudgetConfig {
    /// Returns the default wake cap: 3 wakes per 10 minutes, escalating to Proxy when active.
    /// Topic: heartbeat runtime
    fn default() -> Self {
        Self {
            max_attempts: 3,
            window_mins: 10,
            escalate_to_proxy: true,
        }
    }
}

/// Decision returned by [`check_wake_budget`] before Watchman sends any automated wake nudge.
/// Topic: heartbeat runtime
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WakeBudgetOutcome {
    Allow {
        attempt: usize,
        max: usize,
    },
    Exhausted {
        attempts_in_window: usize,
        window_mins: u32,
        escalate_to_proxy: bool,
    },
}

/// Evaluates whether Watchman may send an automated wake for a session/run without spamming:
/// - Resets the sliding window automatically whenever `progress_mark` advances (new commit,
///   accepted task, or fresh assistant output).
/// - Prunes attempts older than `cfg.window_mins` minutes.
/// - Permits at most `cfg.max_attempts` (default 3) wakes in the window, then returns `Exhausted`
///   so Watchman stops waking and escalates to Proxy or Owner Notification.
///
/// Topic: heartbeat runtime
pub fn check_wake_budget(
    timestamps_ms: &mut Vec<i64>,
    progress_mark: &str,
    last_progress_mark: &mut String,
    now_ms: i64,
    cfg: WakeBudgetConfig,
) -> WakeBudgetOutcome {
    if !progress_mark.is_empty() && *last_progress_mark != progress_mark {
        *last_progress_mark = progress_mark.to_string();
        timestamps_ms.clear();
    }
    let max = cfg.max_attempts.max(1) as usize;
    let window_mins = cfg.window_mins.max(1);
    let window_ms = (window_mins as i64) * 60_000;
    timestamps_ms.retain(|&at| now_ms.saturating_sub(at) < window_ms);
    if timestamps_ms.len() >= max {
        return WakeBudgetOutcome::Exhausted {
            attempts_in_window: timestamps_ms.len(),
            window_mins,
            escalate_to_proxy: cfg.escalate_to_proxy,
        };
    }
    timestamps_ms.push(now_ms);
    WakeBudgetOutcome::Allow {
        attempt: timestamps_ms.len(),
        max,
    }
}

/// Describes the concrete unfinished-work basis justifying an automated wake, or `None` when
/// there is no pending task, uncommitted work, or mid-turn crash (never wakes idle/stopped work).
/// Topic: heartbeat runtime
pub fn describe_wake_basis(
    has_pending_orch: bool,
    uncommitted_code_lines: usize,
    crashed_mid_turn: bool,
) -> Option<&'static str> {
    if has_pending_orch {
        Some("pending orchestration tasks awaiting lead review")
    } else if crashed_mid_turn {
        Some("agent process stopped mid-turn before completing work")
    } else if uncommitted_code_lines >= MIN_UNCOMMITTED_CODE_LINES {
        Some("uncommitted code changes pending verification or commit")
    } else {
        None
    }
}

/// True when a paused orchestration run can be safely auto-resumed (i.e. it paused on a transient,
/// quota, or lead-interruption error rather than an explicit owner pause or stop).
/// Topic: heartbeat runtime
pub fn is_auto_resumable_pause_reason(reason: Option<&str>) -> bool {
    let low = reason.unwrap_or("").trim().to_ascii_lowercase();
    if low.contains("owner paused")
        || low.contains("paused by owner")
        || low.contains("stopped by owner")
        || low.contains("budget")
    {
        return false;
    }
    !low.is_empty()
}

/// Evaluates bounded auto-resume (`MAX_RESUMES = 2` within `RESUME_WINDOW_MS = 1_800_000`).
/// Returns `Some(attempt_number)` when a resume is permitted, or `None` when the window cap is hit.
pub fn check_auto_resume(timestamps_ms: &mut Vec<i64>, now_ms: i64) -> Option<usize> {
    timestamps_ms.retain(|&at| now_ms.saturating_sub(at) < RESUME_WINDOW_MS);
    if timestamps_ms.len() >= MAX_RESUMES {
        return None;
    }
    timestamps_ms.push(now_ms);
    Some(timestamps_ms.len())
}

#[derive(Clone, Debug, Default)]
pub struct SessionHeartbeatInput {
    pub session_id: String,
    pub title: String,
    pub cwd: String,
    pub busy: bool,
    pub progress_mark: String,
    pub has_active_workers: bool,
    pub awaiting_lead_prompt: Option<String>,
    pub awaiting_lead_key: Option<String>,
    pub uncommitted_code_files: usize,
    pub uncommitted_code_lines: usize,
    pub uncommitted_sample_files: Vec<String>,
    pub now_ms: i64,
    pub heartbeat_mins: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SessionHeartbeatState {
    pub last_mark: String,
    pub stall_beats: u32,
    pub stall_carded: bool,
    pub last_commit_sig: String,
    pub lead_idle_key: String,
    pub lead_idle_since_ms: Option<i64>,
    pub lead_woken_key: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HeartbeatDecision {
    RaiseStallCard {
        title: String,
        body: String,
        dedup_key: String,
    },
    RaiseCommitCard {
        title: String,
        body: String,
        dedup_key: String,
    },
    NudgeLead {
        prompt: String,
        key: String,
    },
}

/// Pure heartbeat decision evaluator matching `heartbeat.ts` + `agentWatch.ts` constants:
/// - `STALL_BEATS = 2`: busy session with unchanged `progress_mark` over 2 beats -> `RaiseStallCard` once.
/// - `MIN_UNCOMMITTED_CODE_LINES = 5`: idle session with `>= 5` uncommitted code lines -> `RaiseCommitCard` once per diff signature.
/// - `LEAD_IDLE_MS = 120_000`: idle orchestration lead with `awaiting_lead_prompt` and no active workers -> `NudgeLead` once per state key.
pub fn evaluate_session_heartbeat(
    input: &SessionHeartbeatInput,
    state: &mut SessionHeartbeatState,
) -> Vec<HeartbeatDecision> {
    let mut decisions = Vec::new();
    let display_name = if input.title.trim().is_empty() {
        "Session"
    } else {
        input.title.trim()
    };

    if input.busy {
        state.lead_idle_since_ms = None;
        if state.last_mark != input.progress_mark {
            state.last_mark = input.progress_mark.clone();
            state.stall_beats = 0;
            state.stall_carded = false;
        } else {
            state.stall_beats = state.stall_beats.saturating_add(1);
            if !state.stall_carded && state.stall_beats >= STALL_BEATS {
                state.stall_carded = true;
                let mins = input.heartbeat_mins.max(1) * STALL_BEATS;
                decisions.push(HeartbeatDecision::RaiseStallCard {
                    title: format!("\"{display_name}\" made no progress over {STALL_BEATS} heartbeats"),
                    body: format!(
                        "project: {}\nNothing changed in about {mins} minutes. Its turn is still running, but nothing new has arrived.\nWhat is blocking it? Answer here, or open the chat to steer or stop it.",
                        input.cwd
                    ),
                    dedup_key: format!("heartbeat:{}:{}", input.session_id, input.progress_mark),
                });
            }
        }
        return decisions;
    }

    // Idle session: reset busy-stall tracking unless work remains stuck
    state.last_mark = input.progress_mark.clone();
    state.stall_beats = 0;
    state.stall_carded = false;

    if input.uncommitted_code_files > 0 && input.uncommitted_code_lines >= MIN_UNCOMMITTED_CODE_LINES {
        let sig = format!("{}:{}", input.uncommitted_code_files, input.uncommitted_code_lines);
        if state.last_commit_sig != sig {
            state.last_commit_sig = sig;
            let plural = if input.uncommitted_code_files == 1 { "" } else { "s" };
            let files_part = if input.uncommitted_sample_files.is_empty() {
                String::new()
            } else {
                format!(": {}", input.uncommitted_sample_files.join(", "))
            };
            decisions.push(HeartbeatDecision::RaiseCommitCard {
                title: format!(
                    "Commit {} changed code file{plural} in \"{display_name}\"?",
                    input.uncommitted_code_files
                ),
                body: format!(
                    "project: {}\nUncommitted code changes are ready ({} changed lines across {} code file{plural}{files_part}).\nApprove (Commit) to ask the agent to commit these changes, or Reject (No) to leave them uncommitted.",
                    input.cwd, input.uncommitted_code_lines, input.uncommitted_code_files
                ),
                dedup_key: format!(
                    "heartbeat-commit:{}:{}:{}",
                    input.session_id, input.uncommitted_code_files, input.uncommitted_code_lines
                ),
            });
        }
    }

    if !input.has_active_workers
        && let Some(ref lead_prompt) = input.awaiting_lead_prompt
        && !lead_prompt.trim().is_empty()
    {
        let key = input
            .awaiting_lead_key
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(lead_prompt.trim())
            .to_string();
        if state.lead_idle_key != key {
            state.lead_idle_key = key.clone();
            state.lead_idle_since_ms = Some(input.now_ms);
        }
        let since = *state.lead_idle_since_ms.get_or_insert(input.now_ms);
        if input.now_ms.saturating_sub(since) >= LEAD_IDLE_MS && state.lead_woken_key != key {
            state.lead_woken_key = key.clone();
            decisions.push(HeartbeatDecision::NudgeLead {
                prompt: format!(
                    "Heartbeat check (automated, from Watchman, not the owner):\n{}",
                    lead_prompt.trim()
                ),
                key,
            });
        }
    } else {
        state.lead_idle_since_ms = None;
    }

    decisions
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raises_stall_card_exactly_at_stall_beats_2() {
        let mut st = SessionHeartbeatState::default();
        let input = SessionHeartbeatInput {
            session_id: "s1".into(),
            title: "Refactor API".into(),
            cwd: "D:/repo".into(),
            busy: true,
            progress_mark: "1:10:42".into(),
            heartbeat_mins: 5,
            now_ms: 1000,
            ..Default::default()
        };
        // Beat 0: records initial mark
        assert!(evaluate_session_heartbeat(&input, &mut st).is_empty());
        assert_eq!(st.stall_beats, 0);
        // Beat 1: unchanged (1 < STALL_BEATS)
        assert!(evaluate_session_heartbeat(&input, &mut st).is_empty());
        assert_eq!(st.stall_beats, 1);
        // Beat 2: unchanged (2 >= STALL_BEATS) -> raises card once
        let d2 = evaluate_session_heartbeat(&input, &mut st);
        assert_eq!(d2.len(), 1);
        assert!(matches!(d2[0], HeartbeatDecision::RaiseStallCard { .. }));
        // Beat 3: already carded for this mark -> does not duplicate
        assert!(evaluate_session_heartbeat(&input, &mut st).is_empty());
    }

    #[test]
    fn raises_commit_card_at_min_uncommitted_code_lines_5_once_per_sig() {
        let mut st = SessionHeartbeatState::default();
        let small = SessionHeartbeatInput {
            session_id: "s2".into(),
            title: "Fix".into(),
            cwd: "D:/repo".into(),
            busy: false,
            uncommitted_code_files: 1,
            uncommitted_code_lines: 4,
            ..Default::default()
        };
        assert!(evaluate_session_heartbeat(&small, &mut st).is_empty());

        let ready = SessionHeartbeatInput {
            uncommitted_code_lines: 5,
            uncommitted_sample_files: vec!["src/main.rs".into()],
            ..small
        };
        let d1 = evaluate_session_heartbeat(&ready, &mut st);
        assert_eq!(d1.len(), 1);
        assert!(matches!(d1[0], HeartbeatDecision::RaiseCommitCard { .. }));
        // Same diff signature does not fire again
        assert!(evaluate_session_heartbeat(&ready, &mut st).is_empty());
    }

    #[test]
    fn nudges_idle_lead_after_lead_idle_ms_and_bounds_resumes() {
        let mut st = SessionHeartbeatState::default();
        let mut input = SessionHeartbeatInput {
            session_id: "lead-1".into(),
            title: "Orch Lead".into(),
            cwd: "D:/repo".into(),
            busy: false,
            has_active_workers: false,
            awaiting_lead_prompt: Some("Review completed worker results".into()),
            awaiting_lead_key: Some("rev-5".into()),
            now_ms: 10_000,
            ..Default::default()
        };
        assert!(evaluate_session_heartbeat(&input, &mut st).is_empty());
        input.now_ms = 10_000 + LEAD_IDLE_MS - 1;
        assert!(evaluate_session_heartbeat(&input, &mut st).is_empty());
        input.now_ms = 10_000 + LEAD_IDLE_MS;
        let d = evaluate_session_heartbeat(&input, &mut st);
        assert_eq!(d.len(), 1);
        assert!(matches!(d[0], HeartbeatDecision::NudgeLead { .. }));
        // Already woken for rev-5
        input.now_ms += 60_000;
        assert!(evaluate_session_heartbeat(&input, &mut st).is_empty());

        let mut resumes = Vec::new();
        assert_eq!(check_auto_resume(&mut resumes, 1_000), Some(1));
        assert_eq!(check_auto_resume(&mut resumes, 2_000), Some(2));
        assert_eq!(check_auto_resume(&mut resumes, 3_000), None);
        assert_eq!(
            check_auto_resume(&mut resumes, 1_000 + RESUME_WINDOW_MS + 1),
            Some(2)
        );
    }

    #[test]
    fn parses_numstat_and_filters_lockfiles_and_build_dirs() {
        let summary = parse_numstat_code_summary(&[
            "10\t2\tsrc/app.rs\n500\t10\tCargo.lock\n12\t3\tnode_modules/pkg/index.js\n3\t1\tREADME.md\n",
            "4\t0\tsrc/lib.rs\n",
        ]);
        assert_eq!(summary.code_files, 2);
        assert_eq!(summary.code_lines, 16);
        assert_eq!(summary.sample_files, vec!["src/app.rs", "src/lib.rs"]);
    }

    /// Verifies Codex/CLI mid-turn death errors match while owner stops and quota limits do not.
    /// Topic: tests
    #[test]
    fn detects_codex_and_cli_death_errors_without_matching_owner_stop_or_quota() {
        assert!(is_agent_death_error("Codex exited with status 1"));
        assert!(is_agent_death_error("stream disconnected before turn completed"));
        assert!(is_agent_death_error("unexpected EOF reading harness stdout"));
        assert!(is_agent_death_error("request timed out waiting for CLI"));
        assert!(!is_agent_death_error("Stopped by owner"));
        assert!(!is_agent_death_error("Codex usage limit reached; try again later"));
        assert!(!is_agent_death_error("Completed all 3 edits cleanly."));
    }

    /// Verifies the configurable 3-wakes-per-10-min sliding window caps spam, resets immediately
    /// on real progress, re-opens after the window expires, and classifies concrete wake bases.
    /// Topic: tests
    #[test]
    fn wake_budget_caps_three_in_ten_minutes_resets_on_progress_and_escalates() {
        let cfg = WakeBudgetConfig {
            max_attempts: 3,
            window_mins: 10,
            escalate_to_proxy: true,
        };
        let mut ts = Vec::new();
        let mut mark = "t1:0".to_string();

        assert_eq!(
            check_wake_budget(&mut ts, "t1:0", &mut mark, 1_000, cfg),
            WakeBudgetOutcome::Allow { attempt: 1, max: 3 }
        );
        assert_eq!(
            check_wake_budget(&mut ts, "t1:0", &mut mark, 60_000, cfg),
            WakeBudgetOutcome::Allow { attempt: 2, max: 3 }
        );
        assert_eq!(
            check_wake_budget(&mut ts, "t1:0", &mut mark, 120_000, cfg),
            WakeBudgetOutcome::Allow { attempt: 3, max: 3 }
        );
        // 4th wake within 10 minutes without progress must stop waking and escalate.
        assert_eq!(
            check_wake_budget(&mut ts, "t1:0", &mut mark, 180_000, cfg),
            WakeBudgetOutcome::Exhausted {
                attempts_in_window: 3,
                window_mins: 10,
                escalate_to_proxy: true,
            }
        );
        // Real progress resets the wake window immediately.
        assert_eq!(
            check_wake_budget(&mut ts, "t2:commit", &mut mark, 185_000, cfg),
            WakeBudgetOutcome::Allow { attempt: 1, max: 3 }
        );
        // Concrete basis checks never wake idle/stopped sessions.
        assert!(describe_wake_basis(false, 0, false).is_none());
        assert!(describe_wake_basis(true, 0, false).is_some());
        assert!(describe_wake_basis(false, 12, false).is_some());
        assert!(is_auto_resumable_pause_reason(Some("You've hit your usage limit")));
        assert!(!is_auto_resumable_pause_reason(Some("owner paused")));
    }
}
