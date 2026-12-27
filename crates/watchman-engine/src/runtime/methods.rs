//! Complete local & mobile RPC method catalog + dispatcher (`runtime/methods.rs`,
//! `mobile_workspace.rs`, `mobile_ops.rs`, `mobile_settings.rs`, `mobile_extras.rs`).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::devices::{DeviceAccess, add_paired_device, load_devices, revoke_paired_device};
use crate::agent_email::list_email_messages;
use crate::agents::{
    fetch_agents_live, fetch_orch_proposals, fetch_orch_runs, fetch_skills, fetch_tasks,
    orch_run_pause, orch_run_resume, orch_run_stop,
};
use crate::app::inspect_host_env;
use crate::integrations::{list_reminders, load_connectors};
use crate::memory_engine::{inspect_git, list_project_files};
use crate::sessions::{load_local_sessions, search_saved_sessions};
use crate::workspace_meta::load_notes;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RpcMethodSpec {
    pub name: &'static str,
    pub description: &'static str,
    pub owner_only: bool,
}

/// Full local + mobile RPC catalog (0 MCP, pure JSON over HTTP/WebSocket).
pub fn rpc_method_catalog() -> &'static [RpcMethodSpec] {
    &[
        RpcMethodSpec { name: "runtime.status", description: "This Watchman: pid, version, OS, and running local services.", owner_only: false },
        RpcMethodSpec { name: "host.env", description: "Host OS, arch, data directory, and installed CLIs.", owner_only: false },
        RpcMethodSpec { name: "notes.list", description: "Every workspace note, pinned & newest first.", owner_only: false },
        RpcMethodSpec { name: "notes.get", description: "One note by id: {id}.", owner_only: false },
        RpcMethodSpec { name: "notes.upsert", description: "Full access: create or update a note {id?, title, body, pinned?, project?, tags?, archived?}.", owner_only: false },
        RpcMethodSpec { name: "notes.delete", description: "Full access: delete a note by id: {id}.", owner_only: false },
        RpcMethodSpec { name: "projects.files", description: "Files in a project folder: {cwd}.", owner_only: false },
        RpcMethodSpec { name: "projects.git", description: "Git branch & changes in a project folder: {cwd}.", owner_only: false },
        RpcMethodSpec { name: "sessions.list", description: "Local sessions recorded on this machine: {cwd?}.", owner_only: false },
        RpcMethodSpec { name: "sessions.listLinked", description: "Sessions linked to inbox/tracker work items.", owner_only: false },
        RpcMethodSpec { name: "sessions.inFlight", description: "In-flight sessions awaiting recovery.", owner_only: false },
        RpcMethodSpec { name: "sessions.get", description: "One session by id: {sessionId}.", owner_only: false },
        RpcMethodSpec { name: "sessions.getTail", description: "Latest turns of one session: {sessionId, limit?}.", owner_only: false },
        RpcMethodSpec { name: "sessions.getOlder", description: "Older turns before cursor: {sessionId, before, limit?}.", owner_only: false },
        RpcMethodSpec { name: "session.answer_approval", description: "Owner only: decide an owner/proxy approval card: {token, decision}.", owner_only: true },
        RpcMethodSpec { name: "sessions.answerApproval", description: "Full access: decide an approval card: {token|sessionId, decision}.", owner_only: false },
        RpcMethodSpec { name: "sessions.search", description: "Search saved sessions by query: {query, limit?}.", owner_only: false },
        RpcMethodSpec { name: "sessions.live", description: "Live active sessions summary.", owner_only: false },
        RpcMethodSpec { name: "engine.request", description: "Proxy allowed local inmem HTTP route: {method, path, contentType?, bodyBase64?}.", owner_only: false },
        RpcMethodSpec { name: "projects.list", description: "List registered Watchman projects.", owner_only: false },
        RpcMethodSpec { name: "desk.homeDir", description: "Host user home directory.", owner_only: false },
        RpcMethodSpec { name: "desk.defaultCwd", description: "Host default working directory.", owner_only: false },
        RpcMethodSpec { name: "files.list", description: "List project directory entries: {cwd, relPath?}.", owner_only: false },
        RpcMethodSpec { name: "files.read", description: "Read a UTF-8 file inside a project: {cwd, relPath}.", owner_only: false },
        RpcMethodSpec { name: "git.status", description: "Git status for {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.diff", description: "Combined Git diff for {cwd, staged?}.", owner_only: false },
        RpcMethodSpec { name: "worktrees.list", description: "List Git worktrees for {cwd}.", owner_only: false },
        RpcMethodSpec { name: "reminders.set", description: "Full access: replace reminders list.", owner_only: false },
        RpcMethodSpec { name: "reminders.clear", description: "Full access: clear reminders list.", owner_only: false },
        RpcMethodSpec { name: "agents.live", description: "Live running agents reported by inmem.", owner_only: false },
        RpcMethodSpec { name: "agents.locate", description: "Locate a harness CLI binary on this machine: {agent}.", owner_only: false },
        RpcMethodSpec { name: "agents.binaryPaths", description: "Map of installed harness CLI binary paths.", owner_only: false },
        RpcMethodSpec { name: "agents.write", description: "Full access: write a line to an active interactive CLI harness stdin: {sessionId, data}.", owner_only: false },
        RpcMethodSpec { name: "agents.kill", description: "Full access: cancel an active CLI harness process: {sessionId}.", owner_only: false },
        RpcMethodSpec { name: "orch.runs", description: "Orchestrator runs for {cwd}.", owner_only: false },
        RpcMethodSpec { name: "orch.proposals", description: "Pending Orchestrator proposals.", owner_only: false },
        RpcMethodSpec { name: "orch.unfinished", description: "Persisted unfinished Orchestrator runs.", owner_only: false },
        RpcMethodSpec { name: "orch.control", description: "Owner only: pause|resume|stop an Orchestrator run: {runId, action}.", owner_only: true },
        RpcMethodSpec { name: "notifications.prefs", description: "Notification delivery, mute-until, and quiet-hours preferences.", owner_only: false },
        RpcMethodSpec { name: "notifications.setMute", description: "Full access: set enabled or mutedUntilUnix for notifications.", owner_only: false },
        RpcMethodSpec { name: "skills.list", description: "Skills for {cwd?}.", owner_only: false },
        RpcMethodSpec { name: "tasks.list", description: "Tasks for {cwd?}.", owner_only: false },
        RpcMethodSpec { name: "reminders.list", description: "Local reminders list.", owner_only: false },
        RpcMethodSpec { name: "email.list", description: "Email messages from inagent mailbox: {folder?, limit?}.", owner_only: false },
        RpcMethodSpec { name: "connectors.list", description: "Configured connectors metadata (no secrets).", owner_only: false },
        RpcMethodSpec { name: "devices.list", description: "Owner only: the devices allowed in.", owner_only: true },
        RpcMethodSpec { name: "devices.add", description: "Owner only: pair a device {name, access, token}.", owner_only: true },
        RpcMethodSpec { name: "devices.revoke", description: "Owner only: revoke a device {id}.", owner_only: true },
        RpcMethodSpec { name: "services.insiErrorsStatus", description: "Health status of local insi errors server.", owner_only: false },
        RpcMethodSpec { name: "maintenance.insiErrorsEnsure", description: "Owner only: ensure local insi errors server is running.", owner_only: true },
        RpcMethodSpec { name: "incode.runState", description: "Live incode run state from .incode/serve.json: {cwd}.", owner_only: false },
        RpcMethodSpec { name: "logs.tail", description: "Tail the unified Watchman combined log: {lines?}.", owner_only: false },
        RpcMethodSpec { name: "app.handoff", description: "Owner only: hand off CLI args / focus request from a secondary instance.", owner_only: true },
        RpcMethodSpec { name: "events.subscribe", description: "WebSocket only: subscribe to {topics}.", owner_only: false },
        RpcMethodSpec { name: "events.unsubscribe", description: "WebSocket only: stop subscription.", owner_only: false },
    ]
}

/// Dispatches local + mobile RPC methods directly against live Watchman state.
pub fn dispatch_local_rpc(method: &str, params: &Value, is_owner: bool) -> Result<Value, String> {
    dispatch_local_rpc_with_access(method, params, is_owner, is_owner).map_err(|(_, m)| m)
}

/// Dispatches RPC methods with distinct `is_owner` and `is_full_access` tiers and typed error codes.
pub fn dispatch_local_rpc_with_access(
    method: &str,
    params: &Value,
    is_owner: bool,
    is_full_access: bool,
) -> Result<Value, (&'static str, String)> {
    let started = std::time::Instant::now();
    let res = dispatch_local_rpc_inner(method, params, is_owner, is_full_access);
    let ms = started.elapsed().as_millis();
    match &res {
        Ok(_) if method != "logs.tail" => crate::app::app_log_line(
            "rpc.ok",
            &format!("method={method} owner={is_owner} ms={ms}"),
        ),
        Ok(_) => {}
        Err((code, err)) => crate::app::app_log_line(
            "rpc.err",
            &format!("method={method} owner={is_owner} ms={ms} code={code} err={err}"),
        ),
    }
    res
}

/// Executes a local or paired-device RPC method after checking catalog existence and owner tier.
/// Topic: local rpc methods
fn dispatch_local_rpc_inner(
    method: &str,
    params: &Value,
    is_owner: bool,
    is_full_access: bool,
) -> Result<Value, (&'static str, String)> {
    let spec = rpc_method_catalog()
        .iter()
        .find(|m| m.name == method)
        .ok_or_else(|| ("not_found", format!("Unknown RPC method `{method}`.")))?;
    if spec.owner_only && !is_owner {
        return Err(("unauthorized", format!("Method `{method}` requires owner authority.")));
    }
    let full = is_owner || is_full_access;
    match method {
        "engine.request" => super::engine_proxy::dispatch_engine_request(params, full)
            .map_err(|e| {
                let code = if e.contains("full device access") { "unauthorized" } else { "invalid_params" };
                (code, e)
            }),
        "sessions.answerApproval" => {
            if !full {
                return Err(("unauthorized", "Full device access required to decide approvals.".into()));
            }
            let token = params
                .get("token")
                .or_else(|| params.get("sessionId"))
                .and_then(Value::as_str)
                .ok_or(("invalid_params", "Missing `token`.".to_string()))?;
            let decision = params.get("decision").and_then(Value::as_str).unwrap_or("approve");
            let note = params.get("note").and_then(Value::as_str).unwrap_or("");
            let pin = params.get("pin").and_then(Value::as_str).unwrap_or("");
            crate::decide_owner_card_live(token, decision, note, pin)
                .map_err(|e| ("internal", e))?;
            Ok(json!({ "ok": true, "token": token, "decision": decision }))
        }
        "sessions.live" => {
            let live: Vec<Value> = load_local_sessions()
                .into_iter()
                .take(40)
                .map(|s| json!({
                    "id": s.id,
                    "title": s.title,
                    "cwd": s.project_path,
                    "agent": s.agent,
                    "model": s.model,
                    "turns": s.turns.len(),
                }))
                .collect();
            Ok(json!({ "sessions": live }))
        }
        "projects.list" => {
            let snap = crate::poll_snapshot(None);
            let projs: Vec<Value> = snap
                .projects
                .into_iter()
                .map(|p| json!({ "name": p.name, "path": p.path, "branch": p.branch }))
                .collect();
            Ok(json!({ "projects": projs }))
        }
        "desk.homeDir" => {
            let home = std::env::var("USERPROFILE")
                .or_else(|_| std::env::var("HOME"))
                .unwrap_or_default();
            Ok(json!({ "homeDir": home }))
        }
        "desk.defaultCwd" => {
            let cwd = std::env::current_dir()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            Ok(json!({ "cwd": cwd }))
        }
        "files.list" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            let rel = params.get("relPath").and_then(Value::as_str).unwrap_or("");
            let entries = crate::projects::list_dir_entries(cwd, rel, false)
                .map_err(|e| ("invalid_params", e))?;
            serde_json::to_value(entries).map_err(|e| ("internal", e.to_string()))
        }
        "files.read" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            let rel = params.get("relPath").and_then(Value::as_str).unwrap_or("");
            let file = crate::projects::read_file_text(cwd, rel, 256 * 1024)
                .map_err(|e| ("invalid_params", e))?;
            serde_json::to_value(file).map_err(|e| ("internal", e.to_string()))
        }
        "git.status" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            let (branch, branches, changes) = inspect_git(cwd);
            let ch: Vec<Value> = changes
                .into_iter()
                .map(|c| json!({ "path": c.path, "status": c.status, "additions": c.additions, "deletions": c.deletions }))
                .collect();
            Ok(json!({ "branch": branch, "branches": branches, "changes": ch }))
        }
        "git.diff" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            let staged = params.get("staged").and_then(Value::as_bool).unwrap_or(false);
            let diff = crate::projects::git_all_changes_diff(cwd, staged)
                .map_err(|e| ("internal", e))?;
            Ok(json!({ "diff": diff }))
        }
        "worktrees.list" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            let wts = crate::projects::list_git_worktrees(cwd);
            serde_json::to_value(wts).map_err(|e| ("internal", e.to_string()))
        }
        "reminders.set" => {
            if !full {
                return Err(("unauthorized", "Full device access required.".into()));
            }
            // Reject missing or malformed `items` payloads instead of silently wiping stored reminders.
            let raw_items = params
                .get("items")
                .cloned()
                .ok_or(("invalid_params", "Missing `items` array.".to_string()))?;
            let items: Vec<crate::integrations::ReminderItem> = serde_json::from_value(raw_items)
                .map_err(|e| ("invalid_params", format!("Invalid `items` payload: {e}")))?;
            crate::integrations::save_reminders(&items).map_err(|e| ("internal", e))?;
            Ok(json!({ "ok": true, "count": items.len() }))
        }
        "reminders.clear" => {
            if !full {
                return Err(("unauthorized", "Full device access required.".into()));
            }
            crate::integrations::save_reminders(&[]).map_err(|e| ("internal", e))?;
            Ok(json!({ "ok": true }))
        }
        "notes.upsert" => {
            if !full {
                return Err(("unauthorized", "Full device access required.".into()));
            }
            let id = params.get("id").and_then(Value::as_str);
            let title = params.get("title").and_then(Value::as_str).unwrap_or("");
            let body = params.get("body").and_then(Value::as_str).unwrap_or("");
            let pinned = params.get("pinned").and_then(Value::as_bool).unwrap_or(false);
            let project = params.get("project").and_then(Value::as_str).unwrap_or("");
            let archived = params.get("archived").and_then(Value::as_bool).unwrap_or(false);
            let tags: Vec<String> = params
                .get("tags")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
            let rec = crate::workspace_meta::save_note_full(
                id, title, body, pinned, project, &tags, archived,
            )
            .map_err(|e| ("internal", e))?;
            serde_json::to_value(rec).map_err(|e| ("internal", e.to_string()))
        }
        "notes.delete" => {
            if !full {
                return Err(("unauthorized", "Full device access required.".into()));
            }
            let id = params
                .get("id")
                .and_then(Value::as_str)
                .ok_or(("invalid_params", "Missing `id`.".to_string()))?;
            let removed = crate::workspace_meta::delete_note(id).map_err(|e| ("internal", e))?;
            Ok(json!({ "removed": removed }))
        }
        "agents.write" => {
            if !full {
                return Err(("unauthorized", "Full device access required.".into()));
            }
            let sid = params
                .get("sessionId")
                .and_then(Value::as_str)
                .ok_or(("invalid_params", "Missing `sessionId`.".to_string()))?;
            let data = params
                .get("data")
                .and_then(Value::as_str)
                .ok_or(("invalid_params", "Missing `data`.".to_string()))?;
            crate::harness::write_active_harness_stdin(sid, data).map_err(|e| ("internal", e))?;
            Ok(json!({ "ok": true, "sessionId": sid }))
        }
        "agents.kill" => {
            if !full {
                return Err(("unauthorized", "Full device access required.".into()));
            }
            let sid = params
                .get("sessionId")
                .and_then(Value::as_str)
                .ok_or(("invalid_params", "Missing `sessionId`.".to_string()))?;
            let killed = crate::harness::cancel_active_harness_turn(sid);
            Ok(json!({ "ok": true, "killed": killed, "sessionId": sid }))
        }
        "notifications.setMute" => {
            if !full {
                return Err(("unauthorized", "Full device access required.".into()));
            }
            let mut prefs = crate::app::load_notification_prefs();
            if let Some(en) = params.get("enabled").and_then(Value::as_bool) {
                prefs.enabled = en;
            }
            if let Some(until) = params.get("mutedUntilUnix") {
                prefs.muted_until_unix = until.as_i64();
            }
            crate::app::save_notification_prefs(&prefs).map_err(|e| ("internal", e))?;
            serde_json::to_value(prefs).map_err(|e| ("internal", e.to_string()))
        }
        _ => dispatch_core_local_rpc(method, params).map_err(|e| ("internal", e)),
    }
}

fn dispatch_core_local_rpc(method: &str, params: &Value) -> Result<Value, String> {
    match method {
        "runtime.status" => Ok(json!({
            "pid": std::process::id(),
            "version": env!("CARGO_PKG_VERSION"),
            "os": std::env::consts::OS,
            "services": super::discovery::discover_runtime_services(),
        })),
        "host.env" => serde_json::to_value(inspect_host_env()).map_err(|e| e.to_string()),
        "notes.list" => serde_json::to_value(load_notes()).map_err(|e| e.to_string()),
        "notes.get" => {
            let id = params.get("id").and_then(Value::as_str).ok_or("Missing `id`.")?;
            let note = load_notes()
                .into_iter()
                .find(|n| n.id == id)
                .ok_or_else(|| format!("Note `{id}` not found."))?;
            serde_json::to_value(note).map_err(|e| e.to_string())
        }
        "projects.files" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            let files: Vec<Value> = list_project_files(cwd)
                .into_iter()
                .map(|f| json!({ "path": f.rel_path, "name": f.name, "isDir": f.is_dir, "ext": f.ext }))
                .collect();
            Ok(json!({ "files": files }))
        }
        "projects.git" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            let (branch, branches, changes) = inspect_git(cwd);
            let ch: Vec<Value> = changes
                .into_iter()
                .map(|c| json!({ "path": c.path, "status": c.status, "additions": c.additions, "deletions": c.deletions }))
                .collect();
            Ok(json!({ "branch": branch, "branches": branches, "changes": ch }))
        }
        "sessions.list" => {
            let cwd_filter = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            let sessions: Vec<_> = load_local_sessions()
                .into_iter()
                .filter(|s| cwd_filter.is_empty() || s.project_path == cwd_filter)
                .collect();
            serde_json::to_value(sessions).map_err(|e| e.to_string())
        }
        "sessions.listLinked" => {
            let idx = crate::sessions::load_session_index();
            serde_json::to_value(crate::sessions::session_list_linked(&idx)).map_err(|e| e.to_string())
        }
        "sessions.inFlight" => {
            let idx = crate::sessions::load_session_index();
            serde_json::to_value(crate::sessions::session_list_in_flight(&idx)).map_err(|e| e.to_string())
        }
        "sessions.get" => {
            let sid = params
                .get("sessionId")
                .and_then(Value::as_str)
                .ok_or("Missing `sessionId`.")?;
            let found = load_local_sessions()
                .into_iter()
                .find(|s| s.id == sid)
                .ok_or_else(|| format!("Session `{sid}` not found."))?;
            serde_json::to_value(found).map_err(|e| e.to_string())
        }
        "sessions.getTail" => {
            let sid = params
                .get("sessionId")
                .and_then(Value::as_str)
                .ok_or("Missing `sessionId`.")?;
            let limit = params.get("limit").and_then(Value::as_u64).unwrap_or(20) as usize;
            let found = load_local_sessions()
                .into_iter()
                .find(|s| s.id == sid)
                .ok_or_else(|| format!("Session `{sid}` not found."))?;
            let total = found.turns.len();
            let start = total.saturating_sub(limit);
            Ok(json!({
                "sessionId": found.id,
                "total": total,
                "start": start,
                "hasMore": start > 0,
                "turns": &found.turns[start..],
            }))
        }
        "sessions.getOlder" => {
            let sid = params
                .get("sessionId")
                .and_then(Value::as_str)
                .ok_or("Missing `sessionId`.")?;
            let before = params.get("before").and_then(Value::as_u64).unwrap_or(0) as usize;
            let limit = params.get("limit").and_then(Value::as_u64).unwrap_or(20) as usize;
            let found = load_local_sessions()
                .into_iter()
                .find(|s| s.id == sid)
                .ok_or_else(|| format!("Session `{sid}` not found."))?;
            let end = before.min(found.turns.len());
            let start = end.saturating_sub(limit);
            Ok(json!({
                "sessionId": found.id,
                "total": found.turns.len(),
                "start": start,
                "hasMore": start > 0,
                "turns": &found.turns[start..end],
            }))
        }
        "session.answer_approval" => {
            let token = params.get("token").and_then(Value::as_str).ok_or("Missing `token`.")?;
            let decision = params.get("decision").and_then(Value::as_str).unwrap_or("approve");
            let note = params.get("note").and_then(Value::as_str).unwrap_or("");
            let pin = params.get("pin").and_then(Value::as_str).unwrap_or("");
            crate::decide_owner_card_live(token, decision, note, pin)?;
            Ok(json!({ "ok": true, "token": token, "decision": decision }))
        }
        "sessions.search" => {
            let q = params
                .get("query")
                .or_else(|| params.pointer("/options/query"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let limit = params
                .get("limit")
                .or_else(|| params.pointer("/options/limit"))
                .and_then(Value::as_u64)
                .unwrap_or(20) as usize;
            let hits = search_saved_sessions(&load_local_sessions(), q, limit);
            serde_json::to_value(hits).map_err(|e| e.to_string())
        }
        "agents.live" => serde_json::to_value(fetch_agents_live().unwrap_or_default()).map_err(|e| e.to_string()),
        "agents.locate" => {
            let agent = params
                .get("agent")
                .and_then(Value::as_str)
                .ok_or("Missing `agent`.")?;
            let path = crate::providers::resolve_harness_executable(agent)
                .map(|p| p.display().to_string());
            Ok(json!({ "agent": agent, "path": path, "found": path.is_some() }))
        }
        "agents.binaryPaths" => {
            let mut map = serde_json::Map::new();
            for h in crate::providers::HARNESS_DEFS {
                if let Some(p) = crate::providers::resolve_harness_executable(h.id) {
                    map.insert(h.id.to_string(), json!(p.display().to_string()));
                }
            }
            Ok(Value::Object(map))
        }
        "orch.runs" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            serde_json::to_value(fetch_orch_runs(cwd).unwrap_or_default()).map_err(|e| e.to_string())
        }
        "orch.proposals" => serde_json::to_value(fetch_orch_proposals().unwrap_or_default()).map_err(|e| e.to_string()),
        "orch.unfinished" => {
            serde_json::to_value(crate::agents::control_unfinished()).map_err(|e| e.to_string())
        }
        "notifications.prefs" => {
            serde_json::to_value(crate::app::load_notification_prefs()).map_err(|e| e.to_string())
        }
        "orch.control" => {
            let id = params.get("runId").and_then(Value::as_str).ok_or("Missing `runId`.")?;
            let action = params.get("action").and_then(Value::as_str).ok_or("Missing `action`.")?;
            match action {
                "pause" => orch_run_pause(id),
                "resume" => orch_run_resume(id),
                "stop" => orch_run_stop(id),
                other => Err(format!("Unsupported action `{other}`.")),
            }
        }
        "skills.list" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            serde_json::to_value(fetch_skills(cwd).unwrap_or_default()).map_err(|e| e.to_string())
        }
        "tasks.list" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            serde_json::to_value(fetch_tasks(cwd).unwrap_or_default()).map_err(|e| e.to_string())
        }
        "reminders.list" => serde_json::to_value(list_reminders()).map_err(|e| e.to_string()),
        "email.list" => {
            let folder = params.get("folder").and_then(Value::as_str).unwrap_or("incoming");
            let limit = params.get("limit").and_then(Value::as_u64).unwrap_or(25) as usize;
            let msgs: Vec<Value> = list_email_messages(folder, limit)
                .unwrap_or_default()
                .into_iter()
                .map(|m| json!({ "id": m.id, "from": m.from, "to": m.to, "subject": m.subject, "preview": m.preview, "timestamp": m.timestamp }))
                .collect();
            Ok(json!({ "messages": msgs }))
        }
        "connectors.list" => serde_json::to_value(load_connectors()).map_err(|e| e.to_string()),
        "devices.list" => {
            let safe: Vec<Value> = load_devices()
                .devices
                .into_iter()
                .map(|d| json!({
                    "id": d.id,
                    "name": d.name,
                    "access": d.access,
                    "created_at_ms": d.created_at_ms,
                }))
                .collect();
            Ok(json!({ "devices": safe }))
        }
        "devices.add" => {
            let name = params.get("name").and_then(Value::as_str).ok_or("Missing `name`.")?;
            let token = params.get("token").and_then(Value::as_str).ok_or("Missing `token`.")?;
            let access = match params.get("access").and_then(Value::as_str) {
                Some("full") => DeviceAccess::Full,
                _ => DeviceAccess::Read,
            };
            let rec = add_paired_device(name, access, token)?;
            serde_json::to_value(rec).map_err(|e| e.to_string())
        }
        "devices.revoke" => {
            let id = params.get("id").and_then(Value::as_str).ok_or("Missing `id`.")?;
            let removed = revoke_paired_device(id)?;
            Ok(json!({ "removed": removed }))
        }
        "services.insiErrorsStatus" => {
            let client = crate::client_with_timeout(1_200);
            let url = crate::engine_api::insi_errors::health();
            let online = crate::get_json(&client, &url, None).is_ok();
            Ok(json!({ "online": online, "url": crate::insi_errors_base_url() }))
        }
        "maintenance.insiErrorsEnsure" => {
            crate::agents::ensure_insi_errors_running()?;
            Ok(json!({ "ok": true, "url": crate::insi_errors_base_url() }))
        }
        "incode.runState" => {
            let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("");
            if cwd.trim().is_empty() {
                return Err("Missing `cwd`.".into());
            }
            crate::fetch_incode_run_state(std::path::Path::new(cwd))
        }
        "logs.tail" => {
            let limit = params
                .get("lines")
                .and_then(Value::as_u64)
                .unwrap_or(200)
                .clamp(1, 2_000) as usize;
            let path = crate::app::app_log_path()
                .map(|p| p.display().to_string())
                .unwrap_or_default();
            let lines = crate::app::read_combined_log_tail(limit);
            Ok(json!({ "path": path, "count": lines.len(), "lines": lines }))
        }
        "app.handoff" => {
            let args: Vec<String> = params
                .get("args")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let count = args.len();
            crate::app::record_handoff_args(args);
            Ok(json!({ "ok": true, "received": count }))
        }
        "events.subscribe" | "events.unsubscribe" => {
            Err("Use WebSocket `/ws` for live event subscriptions.".into())
        }
        _ => Err(format!("Method `{method}` not implemented.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_owner_only_rpc_methods_and_exposes_mobile_catalog() {
        assert!(dispatch_local_rpc("devices.list", &json!({}), false).is_err());
        assert!(dispatch_local_rpc("orch.control", &json!({}), false).is_err());
        assert!(dispatch_local_rpc("agents.write", &json!({"sessionId":"s1","data":"hi"}), false).is_err());
        assert!(dispatch_local_rpc("notes.delete", &json!({"id":"n1"}), false).is_err());
        assert!(dispatch_local_rpc("nonexistent.method", &json!({}), true).is_err());
        assert!(rpc_method_catalog().len() >= 50);
        let env = dispatch_local_rpc("host.env", &json!({}), false).unwrap();
        assert_eq!(env.get("os").and_then(Value::as_str), Some(std::env::consts::OS));
        let prefs = dispatch_local_rpc("notifications.prefs", &json!({}), false).unwrap();
        assert!(prefs.get("enabled").is_some());
        assert!(dispatch_local_rpc("app.handoff", &json!({"args": ["a.rs"]}), false).is_err());
        let ho = dispatch_local_rpc("app.handoff", &json!({"args": ["a.rs"]}), true).unwrap();
        assert_eq!(ho.get("received").and_then(Value::as_u64), Some(1));
        let drained = crate::app::take_pending_handoffs();
        assert!(drained.iter().any(|a| a == &vec!["a.rs".to_string()]));
    }
}
