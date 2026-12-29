//! Codex app-server JSON-RPC runner (`codex app-server`).

#![deny(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::io::{BufReader, Write};
use std::path::Path;
use std::process::Stdio;
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use super::runner::{
    HarnessStreamEvent, HarnessSubagentEvent, HarnessToolKind, HarnessTurnRequest,
    HarnessTurnResult, hide_window, is_safe_id, kill_process_tree, log_harness_spawn,
    read_lossy_line, register_active_harness_pid, scrub_parent_harness_env,
    unregister_active_harness_pid,
};
use crate::agents::{os_sandbox, wag_runtime};
use crate::memory_engine::agents_full::{ProviderSubagentPref, load_agents_full_prefs};
use crate::projects::{checkpoint_mark_edited, checkpoint_prepare_file};
use crate::providers::{apply_isolated_account_env, build_cli_command};

pub(crate) fn codex_subagent_config_args(pref: Option<&ProviderSubagentPref>) -> Vec<String> {
    let Some(p) = pref else {
        return Vec::new();
    };
    if !p.enabled {
        return vec!["-c".into(), "features.multi_agent=false".into()];
    }
    let mut args = Vec::new();
    if !p.model.trim().is_empty() {
        args.push("-c".into());
        args.push(format!("agents.default_subagent_model={}", p.model.trim()));
    }
    if !p.effort.trim().is_empty() {
        args.push("-c".into());
        args.push(format!(
            "agents.default_subagent_reasoning_effort={}",
            p.effort.trim()
        ));
    }
    args
}

/// Builds Codex's `sandboxPolicy` JSON object matching old Watchman's `codexProtocol.ts`
/// (`readOnly` / `workspaceWrite` / `dangerFullAccess`, with `networkAccess: true` whenever
/// the thread controls agents so loopback CLI calls are never blocked).
/// Topic: harness protocol
pub(crate) fn codex_sandbox_policy(proxy_level: u8, planning: bool, controls_agents: bool) -> Value {
    if planning || proxy_level <= 1 {
        if controls_agents {
            json!({ "type": "readOnly", "networkAccess": true })
        } else {
            json!({ "type": "readOnly" })
        }
    } else if proxy_level == 2 {
        if controls_agents {
            json!({ "type": "workspaceWrite", "networkAccess": true })
        } else {
            json!({ "type": "workspaceWrite" })
        }
    } else {
        json!({ "type": "dangerFullAccess" })
    }
}

pub(crate) fn codex_thread_policy(proxy_level: u8, planning: bool) -> (&'static str, &'static str) {
    if planning {
        return ("never", "read-only");
    }
    match proxy_level {
        3.. => ("on-request", "danger-full-access"),
        2 => ("on-request", "workspace-write"),
        _ => ("untrusted", "read-only"),
    }
}

/// Converts civil days since 1970-01-01 to `(year, month, day)` (Howard Hinnant's algorithm).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (y + i64::from(m <= 2), m as u32, d as u32)
}

fn current_utc_time_parts() -> (String, u64, u64) {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secs = dur.as_secs();
    let ms = dur.as_millis() as u64;
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;
    let (year, month, day) = civil_from_days(days);
    let iso = format!("{year:04}-{month:02}-{day:02}T{hour:02}:{min:02}:{sec:02}Z");
    (iso, secs, ms)
}

/// Builds a JSON-RPC response for inbound Codex app-server requests (`id` + `method`)
/// so the server never deadlocks waiting for `currentTime/read` or `*requestApproval`.
pub(crate) fn build_codex_server_response(
    msg: &Value,
    proxy_level: u8,
    planning: bool,
) -> Option<Value> {
    let id = msg.get("id").filter(|v| !v.is_null())?;
    let method = msg.get("method").and_then(Value::as_str)?;
    if method == "currentTime/read" {
        let (iso, secs, ms) = current_utc_time_parts();
        return Some(json!({
            "id": id,
            "result": {
                "iso": iso,
                "unixSeconds": secs,
                "unixMs": ms,
                "timestamp": secs,
            }
        }));
    }
    if method.contains("requestApproval") {
        let allow = !planning && proxy_level >= 2;
        if method == "item/permissions/requestApproval" {
            let payload = if allow {
                let perms = msg
                    .pointer("/params/permissions")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let scope = if proxy_level >= 3 { "session" } else { "turn" };
                json!({ "scope": scope, "permissions": perms })
            } else {
                json!({ "permissions": {} })
            };
            return Some(json!({ "id": id, "result": payload }));
        }
        let decision = if allow { "accept" } else { "decline" };
        return Some(json!({ "id": id, "result": { "decision": decision } }));
    }
    Some(json!({
        "id": id,
        "error": {
            "code": -32601,
            "message": format!("Unsupported method: {method}")
        }
    }))
}

pub(crate) fn approval_request_event(
    msg: &Value,
    proxy_level: u8,
    planning: bool,
) -> Option<HarnessStreamEvent> {
    let id = msg.get("id").filter(|v| !v.is_null())?;
    let method = msg.get("method").and_then(Value::as_str)?;
    if !method.contains("requestApproval") {
        return None;
    }
    let allow = !planning && proxy_level >= 2;
    if allow {
        return None;
    }
    let params = msg.get("params");
    let target = params
        .and_then(|p| {
            p.get("command")
                .and_then(Value::as_str)
                .map(String::from)
                .or_else(|| {
                    p.get("command")
                        .and_then(Value::as_array)
                        .map(|_| extract_codex_command(p))
                })
                .or_else(|| p.get("path").and_then(Value::as_str).map(String::from))
                .or_else(|| p.get("reason").and_then(Value::as_str).map(String::from))
        })
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| method.to_string());
    let mode_label = if planning {
        "Plan"
    } else if proxy_level == 0 {
        "Ask me"
    } else {
        "Supervised"
    };
    Some(HarnessStreamEvent::ToolStep {
        call_id: format!("codex-approval-{id}"),
        kind: HarnessToolKind::Other,
        verb: "Approval".into(),
        target,
        detail: Some(format!(
            "Codex requested approval ({method}), declined automatically in {mode_label} mode. Switch to Proxy 2 (Auto-accept edits) or Proxy 3 (Full access) to allow."
        )),
        done: true,
        failed: true,
    })
}

/// Returns `true` when a Codex JSON-RPC approval request belongs to an active
/// orchestration lead or worker outside planning mode at `proxy_level >= 2`, so
/// it auto-approves directly instead of stalling on interactive Owner/Proxy cards
/// while Incord's `PreToolUse` hooks still enforce real code and secret guards.
/// Topic: codex orchestration
fn should_auto_approve_codex_orchestration_request(
    method: &str,
    proxy_level: u8,
    planning: bool,
    is_orch: bool,
) -> bool {
    method.contains("requestApproval") && !planning && proxy_level >= 2 && is_orch
}

/// Responds to Codex JSON-RPC server requests (approvals, dynamic tool calls, clock queries),
/// routing interactive approvals through Owner Console / Proxy while letting active
/// orchestration leads and workers auto-approve outside planning mode.
/// Topic: codex orchestration
fn respond_if_server_request(
    stdin: &mut impl Write,
    msg: &Value,
    proxy_level: u8,
    planning: bool,
    cwd: &str,
    session_id: &str,
    on_event: Option<&mut dyn FnMut(HarnessStreamEvent)>,
) -> bool {
    let Some(id) = msg.get("id").filter(|v| !v.is_null()) else {
        return false;
    };
    let Some(method) = msg.get("method").and_then(Value::as_str) else {
        return false;
    };
    let is_orch = crate::agents::control::get_lead_control_env(session_id).is_some()
        || crate::agents::os_sandbox::get_worker_scratch_dir(session_id).is_some()
        || crate::agents::wag_runtime::get_worker_wag_env(session_id).is_some();
    // Risk Guard & Channel 2 (`proxyReviewer.ts` 1:1):
    // - In Ask Me (`0`) / Supervised (`1`): raise an interactive Owner Console approval card and
    //   wait for the owner's decision (fail-closed `false` on timeout!).
    // - In Auto-accept edits (`2`) for interactive sessions: hand Codex approval requests to
    //   `inmem`'s Proxy (`source: "forward"`).
    // - For active orchestration leads/workers (`is_orch && proxy_level >= 2 && !planning`): fall
    //   through to `build_codex_server_response` so `watchman-cli control` and worker build/test
    //   commands never deadlock while Incord `PreToolUse` hooks remain enforced.
    let resp = if method.contains("requestApproval")
        && !planning
        && proxy_level <= 2
        && !should_auto_approve_codex_orchestration_request(method, proxy_level, planning, is_orch)
    {
        let params = msg.get("params");
        let target = params
            .and_then(|p| {
                p.get("command")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .or_else(|| {
                        p.get("command")
                            .and_then(Value::as_array)
                            .map(|_| extract_codex_command(p))
                    })
                    .or_else(|| p.get("path").and_then(Value::as_str).map(String::from))
                    .or_else(|| p.get("reason").and_then(Value::as_str).map(String::from))
            })
            .unwrap_or_else(|| method.to_string());
        let preview = params
            .map(|p| p.to_string())
            .unwrap_or_default();
        let allowed = if proxy_level == 2
            && crate::agents::uses_proxy_review("codex", proxy_level, planning)
        {
            crate::agents::review_coding_approval_via_proxy(
                "codex",
                proxy_level,
                planning,
                cwd,
                session_id,
                &target,
                method,
                &preview,
            )
            .unwrap_or(false)
        } else {
            // Ask Me / Supervised: enqueue an Owner Console approval card and await verdict.
            let title = format!("Codex asks approval: {target}");
            match crate::agents::raise_proxy_card(&title, &preview, cwd, session_id) {
                Ok(Some(card_tok)) => {
                    let verdict = crate::agents::await_proxy_verdict(&card_tok, 120);
                    verdict
                        .ok()
                        .flatten()
                        .and_then(|v| crate::agents::proxy_verdict_decision(&v.verb))
                        == Some("allow")
                }
                _ => false,
            }
        };
        if method == "item/permissions/requestApproval" {
            let payload = if allowed {
                let perms = msg
                    .pointer("/params/permissions")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                json!({ "scope": "turn", "permissions": perms })
            } else {
                json!({ "permissions": {} })
            };
            json!({ "id": id, "result": payload })
        } else {
            let decision = if allowed { "accept" } else { "decline" };
            json!({ "id": id, "result": { "decision": decision } })
        }
    } else if let Some(r) = build_codex_server_response(msg, proxy_level, planning) {
        r
    } else {
        return false;
    };
    if let Some(cb) = on_event
        && let Some(ev) = approval_request_event(msg, proxy_level, planning)
    {
        cb(ev);
    }
    let _ = writeln!(stdin, "{resp}");
    let _ = stdin.flush();
    true
}

fn matches_shell_command_flag(launcher: &str, flag: &str) -> bool {
    let low = flag.to_ascii_lowercase();
    match launcher {
        "sh" | "bash" | "zsh" | "dash" | "ksh" => {
            low == "--command"
                || (low.starts_with('-')
                    && !low.starts_with("--")
                    && low.len() >= 2
                    && low[1..].bytes().all(|b| b.is_ascii_alphabetic())
                    && low[1..].contains('c'))
        }
        "pwsh" | "pwsh.exe" | "powershell" | "powershell.exe" => {
            low == "-c" || low == "-command"
        }
        "cmd" | "cmd.exe" => low == "/c",
        _ => false,
    }
}

pub(crate) fn extract_codex_command(item: &Value) -> String {
    if let Some(s) = item.get("command").and_then(Value::as_str)
        && !s.trim().is_empty()
    {
        return s.trim().to_string();
    }
    if let Some(arr) = item.get("command").and_then(Value::as_array) {
        let parts: Vec<&str> = arr
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        if !parts.is_empty() {
            let launcher = parts[0]
                .trim_matches(['\'', '"'])
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            let is_ps = matches!(
                launcher.as_str(),
                "pwsh" | "pwsh.exe" | "powershell" | "powershell.exe"
            );
            for i in 1..parts.len().saturating_sub(1) {
                let flag = parts[i];
                if is_ps && (flag.eq_ignore_ascii_case("-file") || flag.eq_ignore_ascii_case("-f"))
                {
                    break;
                }
                if matches_shell_command_flag(&launcher, flag) {
                    return parts[i + 1].to_string();
                }
            }
            return parts.join(" ");
        }
    }
    for key in ["commandActions", "parsed_cmd", "parsedCmd"] {
        if let Some(actions) = item.get(key).and_then(Value::as_array) {
            for act in actions {
                for field in ["command", "cmd"] {
                    if let Some(s) = act.get(field).and_then(Value::as_str)
                        && !s.trim().is_empty()
                    {
                        return s.trim().to_string();
                    }
                }
            }
        }
    }
    "command".to_string()
}

pub(crate) fn extract_codex_file_change_paths(obj: &Value) -> Vec<String> {
    let mut paths = Vec::new();
    if let Some(changes) = obj.get("changes").and_then(Value::as_array) {
        for ch in changes {
            if let Some(p) = ch.get("path").and_then(Value::as_str) {
                let t = p.trim();
                if !t.is_empty() && !paths.iter().any(|existing| existing == t) {
                    paths.push(t.to_string());
                }
            }
        }
    }
    if paths.is_empty()
        && let Some(p) = obj.get("path").and_then(Value::as_str)
    {
        let t = p.trim();
        if !t.is_empty() {
            paths.push(t.to_string());
        }
    }
    paths
}

fn file_change_target_label(paths: &[String]) -> String {
    let Some(first) = paths.first() else {
        return "files".to_string();
    };
    let name = first.rsplit(['/', '\\']).next().unwrap_or(first);
    if paths.len() > 1 {
        format!("{name} (+{})", paths.len() - 1)
    } else {
        name.to_string()
    }
}

fn with_stderr_tail(msg: &str, err_tail: &[String]) -> String {
    if err_tail.is_empty() {
        return msg.to_string();
    }
    let start = err_tail.len().saturating_sub(5);
    let tail = err_tail[start..].join(" | ");
    if tail.is_empty() {
        msg.to_string()
    } else {
        format!("{msg} (stderr: {tail})")
    }
}

pub(crate) struct CodexTurnState {
    pub thread_id: String,
    pub text: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub completed: bool,
    streamed_item_ids: HashSet<String>,
    streamed_any: bool,
    last_thread_total: Option<u64>,
    pending_file_changes: HashMap<String, Vec<String>>,
    pub touched_file_changes: Vec<String>,
    pub failed_file_changes: HashSet<String>,
}

impl CodexTurnState {
    pub(crate) fn new(thread_id: String) -> Self {
        Self {
            thread_id,
            text: String::new(),
            input_tokens: 0,
            output_tokens: 0,
            completed: false,
            streamed_item_ids: HashSet::new(),
            streamed_any: false,
            last_thread_total: None,
            pending_file_changes: HashMap::new(),
            touched_file_changes: Vec::new(),
            failed_file_changes: HashSet::new(),
        }
    }

    fn record_touched(&mut self, path: &str) {
        if !self.touched_file_changes.iter().any(|p| p == path) {
            self.touched_file_changes.push(path.to_string());
        }
    }

    /// Processes one Codex app-server JSON-RPC notification into Watchman stream events.
    /// Topic: harness protocol
    pub(crate) fn handle_notification(
        &mut self,
        msg: &Value,
        on_event: &mut impl FnMut(HarnessStreamEvent),
        mut on_prepare_file: impl FnMut(&str),
        mut on_mark_edited: impl FnMut(&str),
    ) -> Option<Result<(), String>> {
        if let Some(msg_tid) = msg.pointer("/params/threadId").and_then(Value::as_str)
            && !msg_tid.is_empty()
            && msg_tid != self.thread_id
        {
            return None;
        }
        let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
        match method {
            "item/agentMessage/delta" => {
                if let Some(d) = msg.pointer("/params/delta").and_then(Value::as_str)
                    && !d.is_empty()
                {
                    self.streamed_any = true;
                    if let Some(iid) = msg.pointer("/params/itemId").and_then(Value::as_str)
                        && !iid.is_empty()
                    {
                        self.streamed_item_ids.insert(iid.to_string());
                    }
                    self.text.push_str(d);
                    on_event(HarnessStreamEvent::TextDelta(d.to_string()));
                }
            }
            "item/fileChange/patchUpdated" => {
                if let Some(params) = msg.get("params") {
                    let item_id = params
                        .get("itemId")
                        .and_then(Value::as_str)
                        .unwrap_or("edit")
                        .to_string();
                    let paths = extract_codex_file_change_paths(params);
                    let entry = self.pending_file_changes.entry(item_id).or_default();
                    for p in paths {
                        if !entry.iter().any(|existing| existing == &p) {
                            on_prepare_file(&p);
                            entry.push(p.clone());
                        }
                        if !self.touched_file_changes.iter().any(|existing| existing == &p) {
                            self.touched_file_changes.push(p);
                        }
                    }
                }
            }
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                if let Some(d) = msg.pointer("/params/delta").and_then(Value::as_str)
                    && !d.trim().is_empty()
                {
                    let id = msg
                        .pointer("/params/itemId")
                        .and_then(Value::as_str)
                        .unwrap_or("reasoning")
                        .to_string();
                    let target = d
                        .lines()
                        .map(str::trim)
                        .find(|l| !l.is_empty())
                        .map(|l| l.chars().take(80).collect())
                        .unwrap_or_else(|| "Reasoning".to_string());
                    on_event(HarnessStreamEvent::ToolStep {
                        call_id: id,
                        kind: HarnessToolKind::Research,
                        verb: "Think".into(),
                        target,
                        detail: Some(d.chars().take(1_200).collect()),
                        done: false,
                        failed: false,
                    });
                }
            }
            "turn/plan/updated" => {
                if let Some(params) = msg.get("params") {
                    let explanation = params
                        .get("explanation")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    let steps: Vec<String> = params
                        .get("plan")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|step| {
                                    let s = step.get("step").and_then(Value::as_str)?.trim();
                                    let st = step
                                        .get("status")
                                        .and_then(Value::as_str)
                                        .unwrap_or("pending");
                                    Some(format!("[{st}] {s}"))
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    let detail_txt = if !steps.is_empty() {
                        if explanation.is_empty() {
                            steps.join("\n")
                        } else {
                            format!("{explanation}\n{}", steps.join("\n"))
                        }
                    } else {
                        explanation.to_string()
                    };
                    if !detail_txt.trim().is_empty() {
                        let target = if !explanation.is_empty() {
                            explanation.chars().take(80).collect()
                        } else {
                            format!("Plan ({} steps)", steps.len())
                        };
                        on_event(HarnessStreamEvent::ToolStep {
                            call_id: "codex-turn-plan".into(),
                            kind: HarnessToolKind::Other,
                            verb: "Plan".into(),
                            target,
                            detail: Some(detail_txt.chars().take(1_200).collect()),
                            done: true,
                            failed: false,
                        });
                    }
                }
            }
            "item/started" | "item/completed" => {
                let done = method == "item/completed";
                if let Some(item) = msg.pointer("/params/item") {
                    let itype = item.get("type").and_then(Value::as_str).unwrap_or("");
                    match itype {
                        "agentMessage" if done => {
                            let item_id = item.get("id").and_then(Value::as_str).unwrap_or("");
                            let already_streamed = (!item_id.is_empty()
                                && self.streamed_item_ids.contains(item_id))
                                || (item_id.is_empty() && self.streamed_any);
                            if !already_streamed
                                && let Some(t) = item.get("text").and_then(Value::as_str)
                                && !t.is_empty()
                            {
                                self.text.push_str(t);
                                on_event(HarnessStreamEvent::TextDelta(t.to_string()));
                            }
                        }
                        "exitedReviewMode" if done => {
                            if let Some(review) = item.get("review").and_then(Value::as_str)
                                && !review.trim().is_empty()
                                && (self.text.is_empty() || !self.text.ends_with(review))
                            {
                                if !self.text.is_empty() {
                                    self.text.push_str("\n\n");
                                    on_event(HarnessStreamEvent::TextDelta("\n\n".into()));
                                }
                                self.text.push_str(review);
                                on_event(HarnessStreamEvent::TextDelta(review.to_string()));
                            }
                        }
                        "commandExecution" => {
                            let id = item
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("cmd")
                                .to_string();
                            let cmd_s = extract_codex_command(item);
                            let status = item.get("status").and_then(Value::as_str).unwrap_or("");
                            let failed = done
                                && (matches!(status, "failed" | "declined")
                                    || item
                                        .get("exitCode")
                                        .and_then(Value::as_i64)
                                        .is_some_and(|c| c != 0));
                            let detail = if done {
                                item.get("aggregatedOutput")
                                    .or_else(|| item.get("output"))
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.trim().is_empty())
                                    .map(|s| s.chars().take(1_200).collect())
                            } else {
                                None
                            };
                            on_event(HarnessStreamEvent::ToolStep {
                                call_id: id,
                                kind: HarnessToolKind::Run,
                                verb: "Run".into(),
                                target: cmd_s,
                                detail,
                                done,
                                failed,
                            });
                        }
                        "fileChange" => {
                            let id = item
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("edit")
                                .to_string();
                            let mut paths = extract_codex_file_change_paths(item);
                            let status = item.get("status").and_then(Value::as_str).unwrap_or("");
                            let failed = done && matches!(status, "failed" | "declined");
                            if !done {
                                let mut prepared = Vec::new();
                                for p in &paths {
                                    on_prepare_file(p);
                                    prepared.push(p.clone());
                                    self.record_touched(p);
                                }
                                if !prepared.is_empty() {
                                    self.pending_file_changes.insert(id.clone(), prepared);
                                }
                            } else {
                                if let Some(prev) = self.pending_file_changes.remove(&id) {
                                    for p in prev {
                                        if !paths.iter().any(|existing| existing == &p) {
                                            paths.push(p);
                                        }
                                    }
                                }
                                for p in &paths {
                                    self.record_touched(p);
                                    if failed {
                                        self.failed_file_changes.insert(p.clone());
                                    } else {
                                        on_prepare_file(p);
                                        on_mark_edited(p);
                                    }
                                }
                            }
                            for p in &paths {
                                on_event(HarnessStreamEvent::FileWrite {
                                    path: p.clone(),
                                    done,
                                    failed,
                                });
                            }
                            let target = file_change_target_label(&paths);
                            on_event(HarnessStreamEvent::ToolStep {
                                call_id: id,
                                kind: HarnessToolKind::Edit,
                                verb: "Edit".into(),
                                target,
                                detail: None,
                                done,
                                failed,
                            });
                        }
                        "reasoning" => {
                            let id = item
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("reasoning")
                                .to_string();
                            let summary_text = item
                                .get("summary")
                                .and_then(Value::as_array)
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|part| {
                                            part.as_str().or_else(|| {
                                                part.get("text").and_then(Value::as_str)
                                            })
                                        })
                                        .map(str::trim)
                                        .filter(|s| !s.is_empty())
                                        .collect::<Vec<_>>()
                                        .join("\n")
                                })
                                .filter(|s| !s.is_empty())
                                .or_else(|| {
                                    item.get("text")
                                        .and_then(Value::as_str)
                                        .map(str::trim)
                                        .filter(|s| !s.is_empty())
                                        .map(String::from)
                                });
                            if done || summary_text.is_some() {
                                let target = summary_text
                                    .as_deref()
                                    .and_then(|s| s.lines().map(str::trim).find(|l| !l.is_empty()))
                                    .map(|l| l.chars().take(80).collect())
                                    .unwrap_or_else(|| "Reasoning".to_string());
                                on_event(HarnessStreamEvent::ToolStep {
                                    call_id: id,
                                    kind: HarnessToolKind::Research,
                                    verb: "Think".into(),
                                    target,
                                    detail: summary_text
                                        .map(|s| s.chars().take(1_200).collect()),
                                    done,
                                    failed: false,
                                });
                            }
                        }
                        "mcpToolCall" => {
                            let id = item
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("mcp")
                                .to_string();
                            let server = item
                                .get("server")
                                .and_then(Value::as_str)
                                .unwrap_or("mcp");
                            let tool = item
                                .get("tool")
                                .and_then(Value::as_str)
                                .unwrap_or("tool");
                            let status = item.get("status").and_then(Value::as_str).unwrap_or("");
                            let failed = done && matches!(status, "failed" | "declined" | "error");
                            let full_name = format!("{server}:{tool}");
                            let explain = super::extract_explain_tool_payload_json(
                                &full_name,
                                item.get("arguments").or_else(|| item.get("input")),
                            );
                            let (verb, target, detail) = if let Some((ex_title, ex_json)) = explain {
                                ("explain".to_string(), ex_title, Some(ex_json))
                            } else {
                                let detail = if done {
                                    item.get("error")
                                        .and_then(|e| {
                                            e.as_str().map(String::from).or_else(|| {
                                                e.get("message")
                                                    .and_then(Value::as_str)
                                                    .map(String::from)
                                            })
                                        })
                                        .or_else(|| {
                                            item.get("result")
                                                .or_else(|| item.get("output"))
                                                .and_then(|v| {
                                                    v.as_str()
                                                        .map(String::from)
                                                        .or_else(|| serde_json::to_string(v).ok())
                                                })
                                        })
                                        .filter(|s| !s.trim().is_empty())
                                        .map(|s| s.chars().take(1_200).collect())
                                } else {
                                    None
                                };
                                ("MCP".to_string(), full_name, detail)
                            };
                            on_event(HarnessStreamEvent::ToolStep {
                                call_id: id,
                                kind: HarnessToolKind::Other,
                                verb,
                                target,
                                detail,
                                done,
                                failed,
                            });
                        }
                        "webSearch" => {
                            let id = item
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("search")
                                .to_string();
                            let query = item
                                .get("query")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .unwrap_or("Search")
                                .to_string();
                            let status = item.get("status").and_then(Value::as_str).unwrap_or("");
                            let failed = done && matches!(status, "failed" | "declined" | "error");
                            let detail = if done {
                                item.get("output")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.trim().is_empty())
                                    .map(|s| s.chars().take(1_200).collect())
                            } else {
                                None
                            };
                            on_event(HarnessStreamEvent::ToolStep {
                                call_id: id,
                                kind: HarnessToolKind::Research,
                                verb: "Search".into(),
                                target: query,
                                detail,
                                done,
                                failed,
                            });
                        }
                        "subagent" | "subAgentActivity" | "collabAgentToolCall" => {
                            let id = item
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("subagent")
                                .to_string();
                            let status = item.get("status").and_then(Value::as_str).unwrap_or("");
                            let failed = done && matches!(status, "failed" | "declined" | "error");
                            let type_name = item
                                .get("agentType")
                                .or_else(|| item.get("subagentType"))
                                .or_else(|| item.get("type_name"))
                                .and_then(Value::as_str)
                                .unwrap_or("subagent")
                                .to_string();
                            let name = item
                                .get("role")
                                .or_else(|| item.get("name"))
                                .or_else(|| item.get("title"))
                                .or_else(|| item.get("tool"))
                                .or_else(|| item.get("description"))
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .unwrap_or(&type_name)
                                .to_string();
                            let brief = item
                                .get("prompt")
                                .or_else(|| item.get("brief"))
                                .or_else(|| item.get("description"))
                                .or_else(|| item.get("summary"))
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .unwrap_or(&name)
                                .chars()
                                .take(240)
                                .collect();
                            on_event(HarnessStreamEvent::Subagent(HarnessSubagentEvent {
                                id,
                                name,
                                type_name,
                                brief,
                                done,
                                failed,
                            }));
                        }
                        "plan" => {
                            let id = item
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("plan")
                                .to_string();
                            let plan_text = item
                                .get("text")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(String::from);
                            let target = plan_text
                                .as_deref()
                                .and_then(|s| s.lines().map(str::trim).find(|l| !l.is_empty()))
                                .map(|l| l.chars().take(80).collect())
                                .unwrap_or_else(|| "Plan".to_string());
                            on_event(HarnessStreamEvent::ToolStep {
                                call_id: id,
                                kind: HarnessToolKind::Other,
                                verb: "Plan".into(),
                                target,
                                detail: plan_text.map(|s| s.chars().take(1_200).collect()),
                                done,
                                failed: false,
                            });
                        }
                        _ => {}
                    }
                }
            }
            "thread/tokenUsage/updated" => {
                if let Some(usage) = msg.pointer("/params/tokenUsage") {
                    let thread_total = usage.pointer("/total/totalTokens").and_then(Value::as_u64);
                    if thread_total.is_none() || thread_total != self.last_thread_total {
                        if let Some(t) = thread_total {
                            self.last_thread_total = Some(t);
                        }
                        if let Some(last) = usage.get("last") {
                            let inp = last.get("inputTokens").and_then(Value::as_u64).unwrap_or(0);
                            let out = last
                                .get("outputTokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let ctx = last
                                .get("totalTokens")
                                .and_then(Value::as_u64)
                                .filter(|&c| c > 0);
                            if inp > 0 || out > 0 || ctx.is_some() {
                                self.input_tokens = self.input_tokens.saturating_add(inp);
                                self.output_tokens = self.output_tokens.saturating_add(out);
                                on_event(HarnessStreamEvent::Metrics {
                                    input_tokens: self.input_tokens,
                                    output_tokens: self.output_tokens,
                                    context_used: ctx,
                                });
                            }
                        }
                    }
                }
            }
            "turn/completed" => {
                let status = msg
                    .pointer("/params/turn/status")
                    .and_then(Value::as_str)
                    .unwrap_or("completed");
                match status {
                    "failed" => {
                        let e = msg
                            .pointer("/params/turn/error/message")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or("Codex turn failed.");
                        return Some(Err(e.to_string()));
                    }
                    "interrupted" | "cancelled" | "canceled" => {
                        let e = msg
                            .pointer("/params/turn/error/message")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or("Codex turn was interrupted.");
                        return Some(Err(e.to_string()));
                    }
                    _ => {
                        self.completed = true;
                        return Some(Ok(()));
                    }
                }
            }
            "turn/aborted" => {
                let e = msg
                    .pointer("/params/turn/error/message")
                    .or_else(|| msg.pointer("/params/reason"))
                    .or_else(|| msg.pointer("/params/message"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("Codex turn was aborted.");
                return Some(Err(e.to_string()));
            }
            "error" => {
                if msg.pointer("/params/willRetry").and_then(Value::as_bool) == Some(true) {
                    return None;
                }
                let e = msg
                    .pointer("/params/error/message")
                    .or_else(|| msg.pointer("/params/message"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("Codex returned an error.");
                return Some(Err(e.to_string()));
            }
            _ => {}
        }
        None
    }
}

/// Runs one Codex turn via `codex app-server` JSON-RPC with isolated account env and streaming events.
/// Topic: harness protocol
pub(crate) fn run_codex_turn(
    bin: &Path,
    req: &HarnessTurnRequest,
    cwd: &str,
    profile_dir: Option<&Path>,
    on_event: &mut impl FnMut(HarnessStreamEvent),
) -> Result<HarnessTurnResult, String> {
    let full_prefs = load_agents_full_prefs();
    let mut args = codex_subagent_config_args(full_prefs.subagent_prefs.get("codex"));
    args.push("app-server".into());
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut cmd = build_cli_command(bin, &arg_refs);
    if !cwd.is_empty() {
        cmd.current_dir(cwd);
    }
    // Isolate every Codex app-server spawn from outer IDE/CLI session env vars and PS cache paths.
    scrub_parent_harness_env(&mut cmd);
    apply_isolated_account_env(&mut cmd, "codex", profile_dir);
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
        .map_err(|e| format!("Failed to start Codex app-server: {e}"))?;
    let child_pid = child.id();
    register_active_harness_pid(&req.session_id, child_pid);
    log_harness_spawn(
        "codex",
        &req.model,
        bin,
        cwd,
        req.provider_session_id.as_deref(),
        child_pid,
    );

    let stdin_opt = child.stdin.take();
    let stdout_opt = child.stdout.take();
    let stderr_opt = child.stderr.take();
    let (Some(mut stdin), Some(stdout)) = (stdin_opt, stdout_opt) else {
        kill_process_tree(child_pid);
        let _ = child.kill();
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, child_pid);
        return Err("Failed to open codex stdio pipes.".into());
    };

    let stderr_handle = std::thread::spawn(move || {
        let mut tail = Vec::new();
        if let Some(err) = stderr_opt {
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

    let (tx, rx) = mpsc::channel::<Value>();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut buf = Vec::new();
        while let Ok(Some(line)) = read_lossy_line(&mut reader, &mut buf) {
            if let Ok(v) = serde_json::from_str::<Value>(&line)
                && tx.send(v).is_err()
            {
                break;
            }
        }
    });

    let proxy_level = req.proxy_level;
    let planning = req.planning;
    let wait_id = |stdin: &mut std::process::ChildStdin, target: i64, timeout: Duration| -> Option<Value> {
        let deadline = Instant::now() + timeout;
        loop {
            let left = deadline.checked_duration_since(Instant::now())?;
            let msg = rx.recv_timeout(left).ok()?;
            if respond_if_server_request(
                stdin,
                &msg,
                proxy_level,
                planning,
                cwd,
                &req.session_id,
                None,
            ) {
                continue;
            }
            if msg.get("method").is_none() && msg.get("id").and_then(Value::as_i64) == Some(target)
            {
                return Some(msg);
            }
        }
    };

    let cleanup = |mut stdin: Option<std::process::ChildStdin>,
                   mut child: std::process::Child,
                   stderr_handle: std::thread::JoinHandle<Vec<String>>|
     -> Vec<String> {
        drop(stdin.take());
        kill_process_tree(child_pid);
        let _ = child.kill();
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, child_pid);
        stderr_handle.join().unwrap_or_default()
    };

    let init_req = json!({
        "id": 1,
        "method": "initialize",
        "params": {
            "clientInfo": { "name": "watchman", "title": "Watchman", "version": "0.1.0" },
            "capabilities": { "experimentalApi": true }
        }
    });
    if writeln!(stdin, "{init_req}").is_err() || stdin.flush().is_err() {
        let err_tail = cleanup(Some(stdin), child, stderr_handle);
        return Err(with_stderr_tail(
            "Failed to write initialize to Codex app-server.",
            &err_tail,
        ));
    }
    if wait_id(&mut stdin, 1, Duration::from_secs(10)).is_none() {
        let err_tail = cleanup(Some(stdin), child, stderr_handle);
        return Err(with_stderr_tail(
            "Codex app-server did not respond to initialize.",
            &err_tail,
        ));
    }
    let _ = writeln!(stdin, "{}", json!({ "method": "initialized" }));

    // Pass full `codexProtocol.ts` thread policy (`sandboxPolicy` with loopback `networkAccess`
    // for lead/operator/app-grant sessions, plus `approvalsReviewer: "user"`) so Watchman's Proxy handles approvals.
    let (approval_policy, sandbox) = codex_thread_policy(req.proxy_level, req.planning);
    let controls_agents = crate::agents::control::get_lead_control_env(&req.session_id).is_some()
        || crate::agents::control::get_session_app_env(&req.session_id).is_some();
    let sandbox_policy = codex_sandbox_policy(req.proxy_level, req.planning, controls_agents);
    let mut thread_params = json!({
        "cwd": cwd,
        "approvalPolicy": approval_policy,
        "sandbox": sandbox,
        "sandboxPolicy": sandbox_policy,
        "approvalsReviewer": "user",
    });
    if !req.model.trim().is_empty() {
        thread_params["model"] = json!(req.model.trim());
    }
    let thread_req = if let Some(ref tid) = req.provider_session_id
        && is_safe_id(tid)
    {
        thread_params["threadId"] = json!(tid);
        json!({ "id": 2, "method": "thread/resume", "params": thread_params })
    } else {
        json!({ "id": 2, "method": "thread/start", "params": thread_params })
    };
    if writeln!(stdin, "{thread_req}").is_err() || stdin.flush().is_err() {
        let err_tail = cleanup(Some(stdin), child, stderr_handle);
        return Err(with_stderr_tail(
            "Failed to start Codex thread.",
            &err_tail,
        ));
    }
    let thread_resp = wait_id(&mut stdin, 2, Duration::from_secs(15));
    let thread_id = thread_resp
        .as_ref()
        .and_then(|v| v.pointer("/result/thread/id").and_then(Value::as_str))
        .map(String::from);
    let Some(tid) = thread_id else {
        let err = thread_resp
            .as_ref()
            .and_then(|v| v.pointer("/error/message").and_then(Value::as_str))
            .unwrap_or("Codex did not return a thread id.");
        let err_tail = cleanup(Some(stdin), child, stderr_handle);
        return Err(with_stderr_tail(err, &err_tail));
    };
    on_event(HarnessStreamEvent::ConversationId(tid.clone()));

    let mut turn_params = json!({
        "threadId": tid,
        "input": [{ "type": "text", "text": req.prompt }],
        "approvalPolicy": approval_policy,
    });
    if !req.model.trim().is_empty() {
        turn_params["model"] = json!(req.model.trim());
    }
    if let Some(ref eff) = req.effort
        && !eff.trim().is_empty()
    {
        turn_params["effort"] = json!(eff.trim());
    }
    if writeln!(
        stdin,
        "{}",
        json!({ "id": 3, "method": "turn/start", "params": turn_params })
    )
    .is_err()
        || stdin.flush().is_err()
    {
        let err_tail = cleanup(Some(stdin), child, stderr_handle);
        return Err(with_stderr_tail("Failed to start Codex turn.", &err_tail));
    }

    let mut state = CodexTurnState::new(tid.clone());
    let mut err_msg: Option<String> = None;
    loop {
        match rx.recv_timeout(Duration::from_secs(300)) {
            Ok(msg) => {
                if respond_if_server_request(
                    &mut stdin,
                    &msg,
                    proxy_level,
                    planning,
                    cwd,
                    &req.session_id,
                    Some(&mut *on_event),
                ) {
                    continue;
                }
                if msg.get("method").is_none()
                    && msg.get("id").and_then(Value::as_i64) == Some(3)
                    && let Some(e) = msg.pointer("/error/message").and_then(Value::as_str)
                {
                    err_msg = Some(e.to_string());
                    break;
                }
                if let Some(done) = state.handle_notification(
                    &msg,
                    on_event,
                    |p| {
                        let _ = checkpoint_prepare_file(&req.session_id, cwd, p);
                    },
                    |p| {
                        let _ = checkpoint_mark_edited(&req.session_id, cwd, p);
                    },
                ) {
                    if let Err(e) = done {
                        err_msg = Some(e);
                    }
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                err_msg = Some("Codex turn timed out after 300s without completing.".to_string());
                break;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                err_msg = Some("Codex app-server exited before completing the turn.".to_string());
                break;
            }
        }
    }

    let err_tail = cleanup(Some(stdin), child, stderr_handle);

    // Ensure any prepared file edits are marked even on partial/error exit.
    for p in &state.touched_file_changes {
        if !state.failed_file_changes.contains(p) {
            let _ = checkpoint_mark_edited(&req.session_id, cwd, p);
        }
    }

    if let Some(e) = err_msg {
        return Err(with_stderr_tail(&e, &err_tail));
    }
    if !state.completed {
        return Err(with_stderr_tail(
            "Codex exited before completing the turn.",
            &err_tail,
        ));
    }
    Ok(HarnessTurnResult {
        text: state.text,
        model: req.model.clone(),
        conversation_id: Some(tid),
        input_tokens: state.input_tokens,
        output_tokens: state.output_tokens,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_codex_thread_policy_from_proxy_level_and_planning() {
        assert_eq!(codex_thread_policy(3, true), ("never", "read-only"));
        assert_eq!(codex_thread_policy(0, false), ("untrusted", "read-only"));
        assert_eq!(codex_thread_policy(1, false), ("untrusted", "read-only"));
        assert_eq!(codex_thread_policy(2, false), ("on-request", "workspace-write"));
        assert_eq!(
            codex_thread_policy(3, false),
            ("on-request", "danger-full-access")
        );
    }

    #[test]
    fn builds_codex_server_responses_for_time_and_approvals() {
        let time_req = json!({ "id": 7, "method": "currentTime/read", "params": {} });
        let time_resp = build_codex_server_response(&time_req, 1, false).unwrap();
        assert_eq!(time_resp["id"], 7);
        assert!(time_resp.pointer("/result/iso").and_then(Value::as_str).unwrap().ends_with('Z'));
        assert!(time_resp.pointer("/result/unixSeconds").and_then(Value::as_u64).unwrap() > 0);

        let appr_req = json!({
            "id": 9,
            "method": "item/commandExecution/requestApproval",
            "params": { "itemId": "cmd-1", "command": "cargo test" }
        });
        assert_eq!(
            build_codex_server_response(&appr_req, 2, false).unwrap()["result"]["decision"],
            "accept"
        );
        assert_eq!(
            build_codex_server_response(&appr_req, 1, false).unwrap()["result"]["decision"],
            "decline"
        );
        assert_eq!(
            build_codex_server_response(&appr_req, 3, true).unwrap()["result"]["decision"],
            "decline"
        );
        assert!(approval_request_event(&appr_req, 2, false).is_none());
        assert!(matches!(
            approval_request_event(&appr_req, 1, false),
            Some(HarnessStreamEvent::ToolStep { verb, failed: true, .. }) if verb == "Approval"
        ));
    }

    #[test]
    fn parses_codex_array_commands_and_notifications() {
        assert_eq!(
            extract_codex_command(&json!({ "command": ["/bin/zsh", "-lc", "rg --files"] })),
            "rg --files"
        );
        assert_eq!(
            extract_codex_command(&json!({ "command": ["cmd.exe", "/C", "cargo check"] })),
            "cargo check"
        );

        let mut st = CodexTurnState::new("thr-1".into());
        let mut events = Vec::new();
        let mut prepared = Vec::new();
        let mut marked = Vec::new();

        // Wrong threadId is ignored.
        assert!(
            st.handle_notification(
                &json!({
                    "method": "item/agentMessage/delta",
                    "params": { "threadId": "thr-other", "delta": "ignored" }
                }),
                &mut |e| events.push(e),
                |_| {},
                |_| {},
            )
            .is_none()
        );
        assert!(st.text.is_empty());

        // willRetry error is ignored.
        assert!(
            st.handle_notification(
                &json!({
                    "method": "error",
                    "params": { "threadId": "thr-1", "willRetry": true, "error": { "message": "transient" } }
                }),
                &mut |e| events.push(e),
                |_| {},
                |_| {},
            )
            .is_none()
        );

        // Non-streaming completed agentMessage & exitedReviewMode.
        assert!(
            st.handle_notification(
                &json!({
                    "method": "item/completed",
                    "params": { "threadId": "thr-1", "item": { "id": "m1", "type": "agentMessage", "text": "Done." } }
                }),
                &mut |e| events.push(e),
                |_| {},
                |_| {},
            )
            .is_none()
        );
        assert_eq!(st.text, "Done.");

        assert!(
            st.handle_notification(
                &json!({
                    "method": "item/completed",
                    "params": { "threadId": "thr-1", "item": { "id": "r1", "type": "exitedReviewMode", "review": "Looks good." } }
                }),
                &mut |e| events.push(e),
                |_| {},
                |_| {},
            )
            .is_none()
        );
        assert_eq!(st.text, "Done.\n\nLooks good.");

        // Token usage with duplicate suppression.
        let usage_msg = json!({
            "method": "thread/tokenUsage/updated",
            "params": {
                "threadId": "thr-1",
                "tokenUsage": {
                    "last": { "inputTokens": 400, "outputTokens": 50, "totalTokens": 450 },
                    "total": { "totalTokens": 450 }
                }
            }
        });
        st.handle_notification(&usage_msg, &mut |e| events.push(e), |_| {}, |_| {});
        st.handle_notification(&usage_msg, &mut |e| events.push(e), |_| {}, |_| {});
        assert_eq!(st.input_tokens, 400);
        assert_eq!(st.output_tokens, 50);

        // fileChange prepare & mark_edited.
        st.handle_notification(
            &json!({
                "method": "item/started",
                "params": { "threadId": "thr-1", "item": { "id": "fc1", "type": "fileChange", "changes": [{ "path": "src/lib.rs" }] } }
            }),
            &mut |e| events.push(e),
            |p| prepared.push(p.to_string()),
            |p| marked.push(p.to_string()),
        );
        st.handle_notification(
            &json!({
                "method": "item/completed",
                "params": { "threadId": "thr-1", "item": { "id": "fc1", "type": "fileChange", "status": "completed", "changes": [{ "path": "src/lib.rs" }] } }
            }),
            &mut |e| events.push(e),
            |p| prepared.push(p.to_string()),
            |p| marked.push(p.to_string()),
        );
        assert!(prepared.contains(&"src/lib.rs".to_string()));
        assert!(marked.contains(&"src/lib.rs".to_string()));

        // reasoning, mcpToolCall, webSearch, subagent, plan items are emitted instead of dropped.
        st.handle_notification(
            &json!({
                "method": "item/completed",
                "params": { "threadId": "thr-1", "item": { "id": "rsn1", "type": "reasoning", "summary": ["Checking error paths"] } }
            }),
            &mut |e| events.push(e),
            |_| {},
            |_| {},
        );
        st.handle_notification(
            &json!({
                "method": "item/completed",
                "params": { "threadId": "thr-1", "item": { "id": "mcp1", "type": "mcpToolCall", "server": "github", "tool": "list_prs", "status": "completed", "result": "ok" } }
            }),
            &mut |e| events.push(e),
            |_| {},
            |_| {},
        );
        st.handle_notification(
            &json!({
                "method": "item/started",
                "params": { "threadId": "thr-1", "item": { "id": "ws1", "type": "webSearch", "query": "rust 1.85 release" } }
            }),
            &mut |e| events.push(e),
            |_| {},
            |_| {},
        );
        st.handle_notification(
            &json!({
                "method": "item/started",
                "params": { "threadId": "thr-1", "item": { "id": "sub1", "type": "subagent", "role": "Code Reviewer", "agentType": "reviewer", "brief": "Audit diff" } }
            }),
            &mut |e| events.push(e),
            |_| {},
            |_| {},
        );
        st.handle_notification(
            &json!({
                "method": "item/completed",
                "params": { "threadId": "thr-1", "item": { "id": "pln1", "type": "plan", "text": "1. Fix parser\n2. Add tests" } }
            }),
            &mut |e| events.push(e),
            |_| {},
            |_| {},
        );
        assert!(events.iter().any(|e| matches!(e, HarnessStreamEvent::ToolStep { verb, .. } if verb == "Think")));
        assert!(events.iter().any(|e| matches!(e, HarnessStreamEvent::ToolStep { verb, target, .. } if verb == "MCP" && target == "github:list_prs")));
        assert!(events.iter().any(|e| matches!(e, HarnessStreamEvent::ToolStep { verb, target, .. } if verb == "Search" && target == "rust 1.85 release")));
        assert!(events.iter().any(|e| matches!(e, HarnessStreamEvent::Subagent(s) if s.name == "Code Reviewer" && s.type_name == "reviewer")));
        assert!(events.iter().any(|e| matches!(e, HarnessStreamEvent::ToolStep { verb, .. } if verb == "Plan")));

        // Failed turn/completed returns Err.
        let end = st.handle_notification(
            &json!({
                "method": "turn/completed",
                "params": { "threadId": "thr-1", "turn": { "status": "failed", "error": { "message": "quota exceeded" } } }
            }),
            &mut |e| events.push(e),
            |_| {},
            |_| {},
        );
        assert_eq!(end, Some(Err("quota exceeded".to_string())));
    }

    #[test]
    fn builds_codex_subagent_config_args_for_disabled_and_overrides() {
        let disabled = ProviderSubagentPref {
            enabled: false,
            model: "gpt-5-mini".into(),
            effort: "low".into(),
        };
        assert_eq!(
            codex_subagent_config_args(Some(&disabled)),
            vec!["-c", "features.multi_agent=false"]
        );

        let custom = ProviderSubagentPref {
            enabled: true,
            model: "gpt-5.4-mini".into(),
            effort: "medium".into(),
        };
        assert_eq!(
            codex_subagent_config_args(Some(&custom)),
            vec![
                "-c",
                "agents.default_subagent_model=gpt-5.4-mini",
                "-c",
                "agents.default_subagent_reasoning_effort=medium"
            ]
        );

        assert!(codex_subagent_config_args(Some(&ProviderSubagentPref::default())).is_empty());
    }

    /// Orchestration leads and workers on Codex auto-approve JSON-RPC approval requests at
    /// `proxy_level >= 2` outside planning mode, while interactive sessions and planning
    /// mode stay strictly gated.
    /// Topic: tests
    #[test]
    fn codex_orchestration_auto_approval_respects_mode_and_planning() {
        assert!(should_auto_approve_codex_orchestration_request(
            "item/commandExecution/requestApproval",
            2,
            false,
            true,
        ));
        assert!(should_auto_approve_codex_orchestration_request(
            "item/permissions/requestApproval",
            3,
            false,
            true,
        ));
        assert!(!should_auto_approve_codex_orchestration_request(
            "item/commandExecution/requestApproval",
            2,
            true,
            true,
        ));
        assert!(!should_auto_approve_codex_orchestration_request(
            "item/commandExecution/requestApproval",
            1,
            false,
            true,
        ));
        assert!(!should_auto_approve_codex_orchestration_request(
            "item/commandExecution/requestApproval",
            2,
            false,
            false,
        ));
    }
}
