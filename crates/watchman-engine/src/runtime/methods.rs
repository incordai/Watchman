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
        // Extended `watchman.incord.ai` PWA wire-compatible RPC catalog (sessions, files, git, agents, prefs, services, link.phones).
        RpcMethodSpec { name: "sessions.live", description: "Live active session IDs running on desktop.", owner_only: false },
        RpcMethodSpec { name: "sessions.streamTails", description: "Newest streamed blocks of running desktop sessions.", owner_only: false },
        RpcMethodSpec { name: "sessions.upsert", description: "Full access: save or update a session from a device.", owner_only: false },
        RpcMethodSpec { name: "sessions.delete", description: "Full access: delete a saved session: {sessionId}.", owner_only: false },
        RpcMethodSpec { name: "sessions.setArchived", description: "Full access: archive or unarchive a session.", owner_only: false },
        RpcMethodSpec { name: "sessions.setPinned", description: "Full access: pin or unpin a session.", owner_only: false },
        RpcMethodSpec { name: "engine.request", description: "Proxy allowed local inmem HTTP route: {method, path, contentType?, bodyBase64?}.", owner_only: false },
        RpcMethodSpec { name: "projects.list", description: "List registered Watchman projects.", owner_only: false },
        RpcMethodSpec { name: "desk.homeDir", description: "Host user home directory.", owner_only: false },
        RpcMethodSpec { name: "desk.defaultCwd", description: "Host default working directory.", owner_only: false },
        RpcMethodSpec { name: "desk.systemResources", description: "Host CPU, memory, and disk usage.", owner_only: false },
        RpcMethodSpec { name: "desk.permissionsStatus", description: "Host OS permissions readiness.", owner_only: false },
        RpcMethodSpec { name: "desk.agentMemory", description: "Memory usage of active desktop agents.", owner_only: false },
        RpcMethodSpec { name: "app.log", description: "Record a phone app diagnostic log line.", owner_only: false },
        RpcMethodSpec { name: "chat.workspaceDir", description: "Folder Chat runs its agents in on this PC.", owner_only: false },
        RpcMethodSpec { name: "chats.push", description: "Full access: broadcast live Chat stream update.", owner_only: false },
        RpcMethodSpec { name: "files.list", description: "List directory entries: {path} or {cwd, relPath?}.", owner_only: false },
        RpcMethodSpec { name: "files.projectFiles", description: "List all indexed project files: {cwd}.", owner_only: false },
        RpcMethodSpec { name: "files.read", description: "Read a UTF-8 file: {path} or {cwd, relPath}.", owner_only: false },
        RpcMethodSpec { name: "files.preview", description: "Preview lines of a file: {path, maxLines?, startLine?}.", owner_only: false },
        RpcMethodSpec { name: "files.readBinary", description: "Read binary file as base64: {path}.", owner_only: false },
        RpcMethodSpec { name: "files.stat", description: "Stat modification times for {paths}.", owner_only: false },
        RpcMethodSpec { name: "files.locateProject", description: "Resolve a project directory: {path}.", owner_only: false },
        RpcMethodSpec { name: "files.write", description: "Full access: write a file: {path, content}.", owner_only: false },
        RpcMethodSpec { name: "git.status", description: "Git status for {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.diff", description: "Combined Git diff for {cwd, staged?}.", owner_only: false },
        RpcMethodSpec { name: "git.diffStats", description: "Working tree addition/deletion stats for {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.diffIndex", description: "Changed files and branch info for {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.diffFiles", description: "Changed files list for {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.fileDiff", description: "Original and modified content of {relative} in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.branches", description: "Local and current branches in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.headMessage", description: "Latest commit message in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.history", description: "Recent commit history in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.stageFile", description: "Full access: stage {relative} in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.unstageFile", description: "Full access: unstage {relative} in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.stageAll", description: "Full access: stage all changes in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.unstageAll", description: "Full access: unstage all changes in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.commit", description: "Full access: create a commit in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.push", description: "Full access: push branch in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.pull", description: "Full access: pull branch in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.checkout", description: "Full access: checkout {branch} in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "git.createBranch", description: "Full access: create and checkout {branch} in {cwd}.", owner_only: false },
        RpcMethodSpec { name: "worktrees.list", description: "List Git worktrees for {cwd}.", owner_only: false },
        RpcMethodSpec { name: "reminders.set", description: "Full access: replace reminders list.", owner_only: false },
        RpcMethodSpec { name: "reminders.clear", description: "Full access: clear reminders list.", owner_only: false },
        RpcMethodSpec { name: "agents.live", description: "Live running agents reported by inmem.", owner_only: false },
        RpcMethodSpec { name: "agents.locate", description: "Locate a harness CLI binary on this machine: {agent}.", owner_only: false },
        RpcMethodSpec { name: "agents.binaryPaths", description: "Map of installed harness CLI binary paths.", owner_only: false },
        RpcMethodSpec { name: "agents.spawn", description: "Full access: start a coding agent CLI on desktop for a phone session.", owner_only: false },
        RpcMethodSpec { name: "agents.exec", description: "Run a safe read-only version/model probe on an installed agent CLI.", owner_only: false },
        RpcMethodSpec { name: "agents.write", description: "Full access: write a line to an active interactive CLI harness stdin: {sessionId, line|data}.", owner_only: false },
        RpcMethodSpec { name: "agents.kill", description: "Full access: cancel an active CLI harness process: {sessionId}.", owner_only: false },
        RpcMethodSpec { name: "prefs.getAll", description: "Read synced desktop <-> phone preferences.", owner_only: false },
        RpcMethodSpec { name: "prefs.set", description: "Full access: update synced desktop <-> phone preferences.", owner_only: false },
        RpcMethodSpec { name: "link.phones.list", description: "Owner only: relay-linked phones allowed on this desktop.", owner_only: true },
        RpcMethodSpec { name: "link.phones.allow", description: "Owner only: allow a relay-linked phone {id, name, access}.", owner_only: true },
        RpcMethodSpec { name: "link.phones.forget", description: "Owner only: revoke a relay-linked phone {id}.", owner_only: true },
        RpcMethodSpec { name: "inagent.status", description: "Personal assistant service status.", owner_only: false },
        RpcMethodSpec { name: "inagent.ensure", description: "Ensure personal assistant service is ready.", owner_only: false },
        RpcMethodSpec { name: "incu.status", description: "Computer-use service status.", owner_only: false },
        RpcMethodSpec { name: "services.softwareStatus", description: "Local runtime services status.", owner_only: false },
        RpcMethodSpec { name: "services.webReaderStatus", description: "Local web-reader status.", owner_only: false },
        RpcMethodSpec { name: "providers.accountsLoad", description: "Saved multi-account provider metadata.", owner_only: false },
        RpcMethodSpec { name: "providers.keysStatus", description: "Configured API key presence for {provider}.", owner_only: false },
        RpcMethodSpec { name: "providers.incodeTokenLimits", description: "Configured token limits.", owner_only: false },
        RpcMethodSpec { name: "cloud.sessionStatus", description: "Incord Cloud sign-in status.", owner_only: false },
        RpcMethodSpec { name: "github.status", description: "GitHub tracker status.", owner_only: false },
        RpcMethodSpec { name: "linear.status", description: "Linear tracker status.", owner_only: false },
        RpcMethodSpec { name: "jira.status", description: "Jira tracker status.", owner_only: false },
        RpcMethodSpec { name: "gitlab.status", description: "GitLab tracker status.", owner_only: false },
        RpcMethodSpec { name: "azureDevops.status", description: "Azure DevOps tracker status.", owner_only: false },
        RpcMethodSpec { name: "orchestration.load", description: "Saved orchestration state for {leadId}.", owner_only: false },
        RpcMethodSpec { name: "orchestration.unfinished", description: "Unfinished orchestration runs.", owner_only: false },
        RpcMethodSpec { name: "sessionCapture.get", description: "Session capture preferences.", owner_only: false },
        RpcMethodSpec { name: "localModels.choices", description: "Local speech/LLM model slots.", owner_only: false },
        RpcMethodSpec { name: "voice.characters", description: "Installed voice characters.", owner_only: false },
        RpcMethodSpec { name: "plugins.list", description: "Installed plugins list.", owner_only: false },
        RpcMethodSpec { name: "inmetric.snapshot", description: "Local telemetry snapshot.", owner_only: false },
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
        // Use exact `"no method <name>"` message so `watchman.incord.ai` (`bridge.ts`) triggers `route.fallback`.
        .ok_or_else(|| ("not_found", format!("no method {method}")))?;
    if spec.owner_only && !is_owner {
        return Err(("unauthorized", format!("Method `{method}` requires owner authority.")));
    }
    let full = is_owner || is_full_access;
    if let Some(res) = dispatch_pwa_domain_rpc(method, params, full) {
        return res;
    }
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
                .or_else(|| params.get("requestId"))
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
        "reminders.set" | "reminders.clear" | "notes.upsert" | "notes.delete" | "notifications.setMute" => {
            dispatch_full_access_mutations(method, params, full)
        }
        _ => dispatch_core_local_rpc(method, params).map_err(|e| ("internal", e)),
    }
}

/// Routes `watchman.incord.ai` PWA session/project/file/git/prefs methods to domain helpers.
/// Topic: pwa phone link
fn dispatch_pwa_domain_rpc(
    method: &str,
    params: &Value,
    full: bool,
) -> Option<Result<Value, (&'static str, String)>> {
    // Import split PWA sessions, files/prefs/phones, and status handlers from their focused modules.
    use super::pwa_compat::{
        live_desktop_sessions, rpc_projects_list, rpc_sessions_get, rpc_sessions_get_older,
        rpc_sessions_get_tail, rpc_sessions_list, rpc_sessions_mutate, rpc_sessions_upsert,
        session_stream_tails,
    };
    use super::pwa_files::{rpc_files, rpc_link_phones, rpc_prefs_get_all, rpc_prefs_set};
    if let Some(res) = dispatch_pwa_agents_and_git_rpc(method, params, full) {
        return Some(res);
    }
    if let Some(res) = dispatch_pwa_status_rpc(method, params) {
        return Some(res);
    }
    match method {
        "projects.list" => Some(Ok(rpc_projects_list())),
        "sessions.list" => Some(Ok(rpc_sessions_list(params))),
        "sessions.get" => Some(rpc_sessions_get(params)),
        "sessions.getTail" => Some(rpc_sessions_get_tail(params)),
        "sessions.getOlder" => Some(rpc_sessions_get_older(params)),
        "sessions.live" => Some(Ok(json!(live_desktop_sessions()))),
        "sessions.streamTails" => Some(Ok(Value::Array(session_stream_tails()))),
        "sessions.upsert" => Some(require_full(full, || rpc_sessions_upsert(params))),
        "sessions.delete" | "sessions.setArchived" | "sessions.setPinned" => {
            Some(require_full(full, || rpc_sessions_mutate(method, params)))
        }
        "prefs.getAll" => Some(Ok(rpc_prefs_get_all())),
        "prefs.set" => Some(require_full(full, || rpc_prefs_set(params))),
        "link.phones.list" | "link.phones.allow" | "link.phones.forget" => {
            Some(rpc_link_phones(method, params))
        }
        m if m.starts_with("files.") => Some(rpc_files(m, params, full)),
        _ => None,
    }
}

/// Enforces full device access for mutating PWA RPC methods without repeating auth branches.
/// Topic: pwa phone link
fn require_full<F>(full: bool, f: F) -> Result<Value, (&'static str, String)>
where
    F: FnOnce() -> Result<Value, (&'static str, String)>,
{
    if full {
        f()
    } else {
        Err(("unauthorized", "Full device access required.".into()))
    }
}

/// Dispatches phone-driven `agents.*` and `git.*` compatibility methods.
/// Topic: pwa phone link
fn dispatch_pwa_agents_and_git_rpc(
    method: &str,
    params: &Value,
    full: bool,
) -> Option<Result<Value, (&'static str, String)>> {
    use super::pwa_agents_git::{
        rpc_agents_exec, rpc_agents_kill, rpc_agents_locate, rpc_agents_spawn, rpc_agents_write,
    };
    match method {
        "agents.locate" => Some(rpc_agents_locate(params)),
        "agents.exec" => Some(rpc_agents_exec(params)),
        "agents.spawn" => Some(require_full(full, || rpc_agents_spawn(params))),
        "agents.write" => Some(require_full(full, || rpc_agents_write(params))),
        "agents.kill" => Some(require_full(full, || rpc_agents_kill(params))),
        m if m.starts_with("git.") && m != "git.status" && m != "git.diff" => {
            Some(super::pwa_git::rpc_git_compat(m, params, full))
        }
        _ => None,
    }
}

/// Dispatches read-only desktop status, provider, and service probe methods for the PWA.
/// Topic: pwa phone link
fn dispatch_pwa_status_rpc(
    method: &str,
    params: &Value,
) -> Option<Result<Value, (&'static str, String)>> {
    const STATUS_METHODS: &[&str] = &[
        "desk.homeDir",
        "desk.defaultCwd",
        "desk.systemResources",
        "desk.permissionsStatus",
        "desk.agentMemory",
        "app.log",
        "chat.workspaceDir",
        "chats.push",
        "inagent.status",
        "inagent.ensure",
        "incu.status",
        "services.softwareStatus",
        "services.webReaderStatus",
        "providers.accountsLoad",
        "providers.keysStatus",
        "providers.incodeTokenLimits",
        "cloud.sessionStatus",
        "github.status",
        "linear.status",
        "jira.status",
        "gitlab.status",
        "azureDevops.status",
        "orchestration.load",
        "orchestration.unfinished",
        "sessionCapture.get",
        "localModels.choices",
        "voice.characters",
        "plugins.list",
        "inmetric.snapshot",
    ];
    // Route status probes to the dedicated `pwa_status` module.
    STATUS_METHODS
        .contains(&method)
        .then(|| super::pwa_status::rpc_status_and_services(method, params))
}

/// Handles full-access reminders, notes, and notification mute mutations.
/// Topic: local rpc methods
fn dispatch_full_access_mutations(
    method: &str,
    params: &Value,
    full: bool,
) -> Result<Value, (&'static str, String)> {
    if !full {
        return Err(("unauthorized", "Full device access required.".into()));
    }
    match method {
        "reminders.set" => {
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
            crate::integrations::save_reminders(&[]).map_err(|e| ("internal", e))?;
            Ok(json!({ "ok": true }))
        }
        "notes.upsert" => {
            let id = params.get("id").and_then(Value::as_str);
            let title = params.get("title").and_then(Value::as_str).unwrap_or("");
            let body = params.get("body").and_then(Value::as_str).unwrap_or("");
            let pinned = params.get("pinned").and_then(Value::as_bool).unwrap_or(false);
            let project = params.get("project").and_then(Value::as_str).unwrap_or("");
            let archived = params.get("archived").and_then(Value::as_bool).unwrap_or(false);
            let tags: Vec<String> = params
                .get("tags")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(Value::as_str).map(String::from).collect())
                .unwrap_or_default();
            let rec = crate::workspace_meta::save_note_full(
                id, title, body, pinned, project, &tags, archived,
            )
            .map_err(|e| ("internal", e))?;
            serde_json::to_value(rec).map_err(|e| ("internal", e.to_string()))
        }
        "notes.delete" => {
            let id = params
                .get("id")
                .and_then(Value::as_str)
                .ok_or(("invalid_params", "Missing `id`.".to_string()))?;
            let removed = crate::workspace_meta::delete_note(id).map_err(|e| ("internal", e))?;
            Ok(json!({ "removed": removed }))
        }
        "notifications.setMute" => {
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
        _ => Err(("not_found", format!("no method {method}"))),
    }
}

/// Dispatches core local Watchman RPC methods (`status`, `projects`, `notes`, `git`, `files`).
/// Topic: local rpc methods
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
        // `sessions.list`, `sessions.get`, `sessions.getTail`, `sessions.getOlder`, and `agents.locate`
        // are now served by `dispatch_pwa_domain_rpc` in exact `watchman.incord.ai` wire shapes.
        "sessions.listLinked" => {
            let idx = crate::sessions::load_session_index();
            serde_json::to_value(crate::sessions::session_list_linked(&idx)).map_err(|e| e.to_string())
        }
        "sessions.inFlight" => {
            let idx = crate::sessions::load_session_index();
            serde_json::to_value(crate::sessions::session_list_in_flight(&idx)).map_err(|e| e.to_string())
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
