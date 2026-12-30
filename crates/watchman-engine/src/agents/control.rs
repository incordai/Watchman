//! Orchestrator run intent/fact HTTP bridge + Lead Agent Control CLI loopback host
//! (`src-tauri/src/agents/control.rs` + `control_cli.rs` 1:1 pure-Rust counterpart, 0 MCP).

#![deny(unsafe_code)]

use std::collections::HashMap;
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock, mpsc};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::{Value, json};

use super::live::validate_orch_run_id;
use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

/// Exact 19 Lead Agent control actions matching `src-tauri/src/agents/control_cli.rs`.
pub const CONTROL_ACTIONS: [&str; 19] = [
    "list",
    "delegate",
    "get",
    "steer",
    "message",
    "retry",
    "cancel",
    "wait",
    "review",
    "finish",
    "respond",
    "answer",
    "budget",
    "owner_ask",
    "owner_wait",
    "resume",
    "jobs",
    "kill_job",
    "reap_zombies",
];

#[derive(Clone, Debug)]
struct LeadControlGrant {
    session_id: String,
    token: String,
    run_id: String,
    run_token: String,
    cwd: String,
}

#[derive(Clone, Debug)]
struct AppSessionGrant {
    session_id: String,
    token: String,
    cwd: String,
}

#[derive(Default)]
struct ControlHostInner {
    grants: HashMap<String, LeadControlGrant>,
    app_grants: HashMap<String, AppSessionGrant>,
    operator_token: String,
}

struct ControlHostState {
    endpoint: String,
    inner: Arc<Mutex<ControlHostInner>>,
}

static CONTROL_HOST: OnceLock<Option<ControlHostState>> = OnceLock::new();

fn mint_64_hex_token() -> String {
    let mut out = String::with_capacity(64);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u64;
    for i in 0..4u64 {
        let mut h = RandomState::new().build_hasher();
        h.write_u128(nanos.wrapping_add(i as u128));
        h.write_u64(pid.wrapping_mul(0x9E37_79B9_7F4A_7C15).wrapping_add(i));
        let v = h.finish();
        out.push_str(&format!("{v:016x}"));
    }
    out
}

fn incu_operator_bridge_file() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(|h| PathBuf::from(h).join(".incord").join("watchman-operator.json"))
}

fn write_incu_operator_bridge_file(endpoint: &str, token: &str) {
    let Some(path) = incu_operator_bridge_file() else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = json!({
        "endpoint": endpoint,
        "token": token,
        "pid": std::process::id(),
    });
    if let Ok(text) = serde_json::to_string_pretty(&payload) {
        let _ = std::fs::write(&path, text);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ControlWireRequest {
    token: String,
    namespace: String,
    action: String,
    input: Value,
    request_id: String,
}

/// Starts the loopback TCP Control Host (`127.0.0.1:0`) once per Watchman process and returns its
/// `ip:port` endpoint (`control.rs::init` 1:1).
pub fn ensure_control_host_started() -> Option<String> {
    CONTROL_HOST
        .get_or_init(|| {
            let listener = TcpListener::bind("127.0.0.1:0").ok()?;
            let endpoint = listener.local_addr().ok()?.to_string();
            let op_token = mint_64_hex_token();
            let inner = Arc::new(Mutex::new(ControlHostInner {
                grants: HashMap::new(),
                app_grants: HashMap::new(),
                operator_token: op_token.clone(),
            }));
            write_incu_operator_bridge_file(&endpoint, &op_token);
            let inner_bg = Arc::clone(&inner);
            let _ = std::thread::Builder::new()
                .name("watchman-control-host".into())
                .spawn(move || {
                    let (tx, rx) = mpsc::sync_channel::<TcpStream>(32);
                    let rx = Arc::new(Mutex::new(rx));
                    for _ in 0..8 {
                        let rx_w = Arc::clone(&rx);
                        let inner_w = Arc::clone(&inner_bg);
                        let _ = std::thread::Builder::new()
                            .name("watchman-control-worker".into())
                            .spawn(move || loop {
                                let stream = match rx_w.lock() {
                                    Ok(g) => g.recv(),
                                    Err(_) => return,
                                };
                                let Ok(stream) = stream else { return };
                                serve_control_stream(stream, &inner_w);
                            });
                    }
                    for stream in listener.incoming().flatten() {
                        let _ = tx.try_send(stream);
                    }
                });
            crate::app::app_log_line("control.host.init", &format!("endpoint={endpoint}"));
            Some(ControlHostState { endpoint, inner })
        })
        .as_ref()
        .map(|h| h.endpoint.clone())
}

/// Registers (or updates) the Lead Agent control grant for an active orchestration run.
/// Returns `(WATCHMAN_CONTROL_ENDPOINT, WATCHMAN_CONTROL_TOKEN)`.
pub fn register_lead_control_grant(
    session_id: &str,
    run_id: &str,
    run_token: &str,
    cwd: &str,
) -> Option<(String, String)> {
    let endpoint = ensure_control_host_started()?;
    let host = CONTROL_HOST.get()?.as_ref()?;
    let mut inner = host.inner.lock().ok()?;
    let token = inner
        .grants
        .get(session_id)
        .map(|g| g.token.clone())
        .unwrap_or_else(mint_64_hex_token);
    inner.grants.insert(
        session_id.to_string(),
        LeadControlGrant {
            session_id: session_id.to_string(),
            token: token.clone(),
            run_id: run_id.to_string(),
            run_token: run_token.to_string(),
            cwd: cwd.to_string(),
        },
    );
    Some((endpoint, token))
}

/// Revokes a Lead Agent control grant when an orchestration run finishes or stops.
pub fn revoke_lead_control_grant(session_id: &str) {
    if let Some(Some(host)) = CONTROL_HOST.get()
        && let Ok(mut inner) = host.inner.lock()
    {
        inner.grants.remove(session_id);
    }
}

/// Returns `(WATCHMAN_CONTROL_ENDPOINT, WATCHMAN_CONTROL_TOKEN)` ONLY for registered Lead sessions.
pub fn get_lead_control_env(session_id: &str) -> Option<(String, String)> {
    let host = CONTROL_HOST.get()?.as_ref()?;
    let inner = host.inner.lock().ok()?;
    let grant = inner.grants.get(session_id)?;
    Some((host.endpoint.clone(), grant.token.clone()))
}

/// Registers (or updates) an active session's `watchman-cli app` tool grant so EVERY non-worker
/// coding agent can call `terminal.*`, `browser.*`, `orchestration.propose`, `research`, etc.
/// (`control.rs::prepare_app_grant` 1:1).
pub fn register_session_app_grant(session_id: &str, cwd: &str) -> Option<(String, String)> {
    let endpoint = ensure_control_host_started()?;
    let host = CONTROL_HOST.get()?.as_ref()?;
    let mut inner = host.inner.lock().ok()?;
    let token = inner
        .app_grants
        .get(session_id)
        .map(|g| g.token.clone())
        .unwrap_or_else(mint_64_hex_token);
    inner.app_grants.insert(
        session_id.to_string(),
        AppSessionGrant {
            session_id: session_id.to_string(),
            token: token.clone(),
            cwd: cwd.to_string(),
        },
    );
    Some((endpoint, token))
}

pub fn revoke_session_app_grant(session_id: &str) {
    if let Some(Some(host)) = CONTROL_HOST.get()
        && let Ok(mut inner) = host.inner.lock()
    {
        inner.app_grants.remove(session_id);
    }
}

pub fn get_session_app_env(session_id: &str) -> Option<(String, String)> {
    let host = CONTROL_HOST.get()?.as_ref()?;
    let inner = host.inner.lock().ok()?;
    let grant = inner.app_grants.get(session_id)?;
    Some((host.endpoint.clone(), grant.token.clone()))
}

/// Injects `WATCHMAN_CONTROL_ENDPOINT`, `WATCHMAN_CONTROL_TOKEN` (for Lead runs ONLY), and
/// `WATCHMAN_APP_TOKEN` (for active non-worker coding sessions, enabling `watchman-cli app` tools).
/// Strips all Watchman control tokens from subagent worker processes!
pub fn apply_lead_control_env(cmd: &mut Command, session_id: &str) {
    let is_worker = crate::agents::os_sandbox::get_worker_scratch_dir(session_id).is_some()
        || crate::agents::wag_runtime::get_worker_wag_env(session_id).is_some();
    if is_worker {
        cmd.env_remove("WATCHMAN_CONTROL_ENDPOINT")
            .env_remove("WATCHMAN_CONTROL_TOKEN")
            .env_remove("WATCHMAN_APP_TOKEN");
        return;
    }
    let lead = get_lead_control_env(session_id);
    let app = get_session_app_env(session_id);
    if let Some((endpoint, token)) = lead {
        cmd.env("WATCHMAN_CONTROL_ENDPOINT", &endpoint)
            .env("WATCHMAN_CONTROL_TOKEN", &token);
        if let Some((_, app_tok)) = app {
            cmd.env("WATCHMAN_APP_TOKEN", app_tok);
        } else {
            cmd.env_remove("WATCHMAN_APP_TOKEN");
        }
    } else if let Some((endpoint, app_tok)) = app {
        cmd.env("WATCHMAN_CONTROL_ENDPOINT", endpoint)
            .env("WATCHMAN_APP_TOKEN", app_tok)
            .env_remove("WATCHMAN_CONTROL_TOKEN");
    } else {
        cmd.env_remove("WATCHMAN_CONTROL_ENDPOINT")
            .env_remove("WATCHMAN_CONTROL_TOKEN")
            .env_remove("WATCHMAN_APP_TOKEN");
    }
}

/// Resolves the `watchman-cli` executable path next to the running binary (or on PATH) so
/// `OrchHostInfo.cli` tells the Lead agent the exact command to invoke (`watchman-cli control ...`).
pub fn resolve_watchman_control_cli_path() -> Option<String> {
    let bin_name = if cfg!(windows) {
        "watchman-cli.exe"
    } else {
        "watchman-cli"
    };
    if let Ok(cur) = std::env::current_exe()
        && let Some(dir) = cur.parent()
    {
        let sibling = dir.join(bin_name);
        if sibling.is_file() {
            return Some(sibling.to_string_lossy().into_owned());
        }
    }
    crate::find_local_binary("watchman-cli").map(|p| p.to_string_lossy().into_owned())
}

/// Timeout budget for a single control request (`control.rs::reply_timeout` 1:1).
pub fn control_reply_timeout(namespace: &str, action: &str) -> Duration {
    match (namespace, action) {
        ("control", "wait" | "owner_wait") => Duration::from_secs(35),
        ("control", _) => Duration::from_secs(40),
        ("app", "project.create" | "project.open" | "terminal.run_admin") => {
            Duration::from_secs(300)
        }
        _ => Duration::from_secs(30),
    }
}

/// Extracts `(question, detail)` for `control owner_ask`, accepting `question` plus common
/// Lead aliases (`title`, `message`, `prompt`, `text`) so escalations succeed on the first try.
/// Topic: orchestration control
fn extract_owner_ask_fields(input: &Value) -> Result<(String, String), String> {
    let question = ["question", "title", "message", "prompt", "text"]
        .iter()
        .find_map(|k| {
            input
                .get(*k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .ok_or_else(|| {
            "owner_ask requires a non-empty `question` (or `title`/`message`).".to_string()
        })?
        .to_string();
    let detail = ["detail", "body", "context", "description"]
        .iter()
        .find_map(|k| {
            input
                .get(*k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("")
        .to_string();
    Ok((question, detail))
}

/// Dispatches an authenticated Lead control CLI action (`owner_ask`, `list`, `message`, `review`, etc.).
/// Topic: orchestration control
fn handle_control_action(
    grant: &LeadControlGrant,
    action: &str,
    request_id: &str,
    input: Value,
) -> Result<Value, String> {
    if !CONTROL_ACTIONS.contains(&action) {
        return Err(format!("Unknown control action `{action}`."));
    }
    match action {
        "owner_ask" => {
            let (question, detail) = extract_owner_ask_fields(&input)?;
            let choices: Vec<Value> = input
                .get("choices")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(|label| json!({ "label": label, "description": "" }))
                        .collect()
                })
                .unwrap_or_default();
            let client = client_with_timeout(6_000);
            let tok = read_owner_token();
            let mut body = json!({
                "title": question.chars().take(200).collect::<String>(),
                "detail": if detail.is_empty() {
                    format!("project: {}\nrun: {}", grant.cwd, grant.run_id)
                } else {
                    format!("project: {}\nrun: {}\n{detail}", grant.cwd, grant.run_id)
                },
                "severity": 3,
                "source": "orchestration",
                "project": grant.cwd,
                "cwd": grant.cwd,
                "session_id": grant.session_id,
                "dedup_key": format!("orch-ask:{}:{request_id}", grant.run_id),
            });
            if !choices.is_empty() {
                body["questions"] = json!([{ "question": question, "options": choices }]);
            }
            let ans = post_json(&client, &engine_api::owner::enqueue(), body, tok.as_deref())?;
            let token = ans
                .get("token")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Engine did not issue an owner card token.".to_string())?;
            Ok(json!({ "token": token }))
        }
        "owner_wait" => {
            let token = input
                .get("token")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "owner_wait requires `token`.".to_string())?;
            let timeout_s = input
                .get("timeoutSeconds")
                .or_else(|| input.get("timeout_seconds"))
                .and_then(Value::as_u64)
                .unwrap_or(20)
                .clamp(1, 25);
            let client = client_with_timeout((timeout_s + 5) * 1_000);
            let tok = read_owner_token();
            let ans = get_json(
                &client,
                &engine_api::owner::wait(token, timeout_s),
                tok.as_deref(),
            )?;
            Ok(ans)
        }
        "jobs" => {
            let res = crate::resources::sample_system_resources();
            Ok(json!({
                "cpuPercent": res.cpu_percent,
                "memoryPercent": res.memory_percent,
                "freeMemoryBytes": res.free_memory_bytes,
                "totalMemoryBytes": res.total_memory_bytes,
                "running": [],
                "queued": [],
                "zombies": []
            }))
        }
        "kill_job" => {
            if let Some(pid) = input.get("pid").and_then(Value::as_u64)
                && pid > 0
            {
                crate::harness::runner::kill_process_tree(pid as u32);
                return Ok(json!({ "killed": true, "pid": pid }));
            }
            Ok(json!({ "killed": false }))
        }
        "reap_zombies" => {
            let reaped = crate::app::reaper::reap_registered_children();
            Ok(json!({ "reaped": reaped }))
        }
        "resume" => {
            // B7 (`engineOrchestrator.ts:1312-1320`): route `resume` to `POST /runs/{id}/resume`
            // with full `HostBody` fields so `inmem` never rejects with HTTP 422.
            let client = client_with_timeout(12_000);
            let tok = read_owner_token();
            let cli_cmd = resolve_watchman_control_cli_path()
                .map(|p| super::orch_parity::format_orch_control_cli(&p))
                .unwrap_or_else(|| "watchman-cli control".to_string());
            let mut body = json!({
                "cwd": grant.cwd,
                "host_id": format!("watchman-cli-{}", grant.session_id),
                "lead_session_id": grant.session_id,
                "lead_cwd": grant.cwd,
                "lead_checkout_cwd": grant.cwd,
                "lead_busy": false,
                "busy_sessions": [],
                "catalog": [],
                "cli": cli_cmd,
                "max_workers": crate::orch_max_workers_cap(),
            });
            if let Some(in_obj) = input.as_object()
                && let Some(b_obj) = body.as_object_mut()
            {
                for (k, v) in in_obj {
                    b_obj.insert(k.clone(), v.clone());
                }
            }
            post_json(
                &client,
                &engine_api::orch::run_resume(&grant.run_id),
                body,
                tok.as_deref(),
            )
        }
        _ => {
            let body = json!({
                "action": action,
                "request_id": request_id,
                "input": input,
                "cwd": grant.cwd,
            });
            submit_orch_run_action(&grant.run_id, &grant.run_token, body)
        }
    }
}

fn serve_control_stream(mut stream: TcpStream, inner: &Arc<Mutex<ControlHostInner>>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(45)));
    let result = (|| -> Result<Value, String> {
        let mut raw = String::new();
        BufReader::new(&mut stream)
            .take(262_145)
            .read_line(&mut raw)
            .map_err(|e| e.to_string())?;
        if raw.len() > 262_144 {
            return Err("Request exceeds 256 KiB".into());
        }
        let req: ControlWireRequest =
            serde_json::from_str(&raw).map_err(|_| "Invalid control request".to_string())?;
        if !req.input.is_object() || req.request_id.is_empty() || req.request_id.len() > 128 {
            return Err("Invalid input or request ID".into());
        }
        let ns = req.namespace.clone();
        let act = req.action.clone();
        let rid = req.request_id.clone();
        let out = match req.namespace.as_str() {
            "control" => {
                let grant = {
                    let guard = inner
                        .lock()
                        .map_err(|_| "Control service unavailable".to_string())?;
                    guard
                        .grants
                        .values()
                        .find(|g| g.token == req.token)
                        .cloned()
                        .ok_or_else(|| "Connection revoked or unauthorized".to_string())?
                };
                handle_control_action(&grant, &req.action, &req.request_id, req.input)
            }
            "app" => {
                let (session_grant, is_operator) = {
                    let guard = inner
                        .lock()
                        .map_err(|_| "Control service unavailable".to_string())?;
                    let sg = guard
                        .app_grants
                        .values()
                        .find(|g| g.token == req.token)
                        .cloned();
                    let op = !guard.operator_token.is_empty() && guard.operator_token == req.token;
                    (sg, op)
                };
                if let Some(sg) = session_grant {
                    if super::agent_tools::is_agent_tool_action(&req.action) {
                        let ctx = super::agent_tools::AppToolContext {
                            session_id: sg.session_id,
                            cwd: sg.cwd,
                        };
                        super::agent_tools::dispatch_app_tool_action(&ctx, &req.action, req.input)
                    } else {
                        Err(format!(
                            "Action `{}` requires /operator permission or an operator token.",
                            req.action
                        ))
                    }
                } else if is_operator {
                    if super::agent_tools::is_agent_tool_action(&req.action) {
                        let ctx = super::agent_tools::AppToolContext {
                            session_id: "incu-operator".into(),
                            cwd: String::new(),
                        };
                        super::agent_tools::dispatch_app_tool_action(&ctx, &req.action, req.input)
                    } else {
                        let port = crate::discover_local_rpc_port().unwrap_or(9199);
                        crate::call_local_rpc(port, &req.action, req.input)
                    }
                } else {
                    Err("Connection revoked or unauthorized".into())
                }
            }
            _ => Err("Unknown control namespace".into()),
        };
        match &out {
            Ok(_) => crate::app::app_log_line(
                "control.ok",
                &format!("ns={ns} action={act} req={rid}"),
            ),
            Err(err) => crate::app::app_log_line(
                "control.err",
                &format!("ns={ns} action={act} req={rid} err={err}"),
            ),
        }
        out
    })();
    let response = match result {
        Ok(res) => json!({ "ok": true, "result": res }),
        Err(err) => json!({ "ok": false, "error": err }),
    };
    let _ = writeln!(stream, "{response}");
}

/// Client call used by `watchman-cli control <ACTION>` (`control_cli.rs` wire protocol 1:1).
pub fn execute_control_cli_request(
    endpoint: &str,
    token: &str,
    namespace: &str,
    action: &str,
    input: Value,
    request_id: &str,
) -> Result<Value, String> {
    let addr: SocketAddr = endpoint
        .trim()
        .parse()
        .map_err(|_| format!("Invalid WATCHMAN_CONTROL_ENDPOINT `{endpoint}`."))?;
    if !addr.ip().is_loopback() {
        return Err("Refusing non-loopback WATCHMAN_CONTROL_ENDPOINT.".into());
    }
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(3))
        .map_err(|e| format!("Could not connect to Watchman control host ({endpoint}): {e}"))?;
    let timeout = control_reply_timeout(namespace, action) + Duration::from_secs(10);
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let payload = json!({
        "token": token,
        "namespace": namespace,
        "action": action,
        "input": input,
        "requestId": request_id,
    });
    writeln!(stream, "{payload}").map_err(|e| format!("Failed writing control request: {e}"))?;
    let _ = stream.flush();
    let mut line = String::new();
    BufReader::new(stream)
        .read_line(&mut line)
        .map_err(|e| format!("Failed reading control reply (requestId={request_id}): {e}"))?;
    serde_json::from_str::<Value>(line.trim())
        .map_err(|e| format!("Invalid JSON reply from control host (requestId={request_id}): {e}"))
}

/// Fetches full orchestration run state (`GET /orch/runs/{id}?cwd=...`).
pub fn fetch_orch_run_detail(run_id: &str, cwd: &str) -> Result<Value, String> {
    let id = validate_orch_run_id(run_id)?;
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    get_json(&client, &engine_api::orch::run(id, cwd), tok.as_deref())
}

/// Long-polls an orchestration run for state changes (`GET /orch/runs/{id}/wait`).
pub fn wait_orch_run_update(
    run_id: &str,
    cwd: &str,
    rev: u64,
    timeout_s: u64,
) -> Result<Value, String> {
    let id = validate_orch_run_id(run_id)?;
    let client = client_with_timeout((timeout_s.clamp(1, 30) + 5) * 1000);
    let tok = read_owner_token();
    get_json(
        &client,
        &engine_api::orch::run_wait(id, cwd, rev, timeout_s.clamp(1, 30)),
        tok.as_deref(),
    )
}

fn normalize_orch_fact_payload(facts: Value, cwd: Option<&str>) -> Value {
    let mut body = if facts.get("fact").is_some_and(Value::is_object) {
        facts
    } else {
        json!({ "fact": facts })
    };
    if let Some(c) = cwd
        && let Some(map) = body.as_object_mut()
        && !map.contains_key("cwd")
    {
        map.insert("cwd".into(), json!(c));
    }
    body
}

/// Reports execution facts back to the engine (`POST /orch/runs/{id}/facts`).
/// Wraps raw fact objects without an outer `"fact"` object envelope automatically.
pub fn report_orch_run_facts(run_id: &str, facts: Value) -> Result<Value, String> {
    let id = validate_orch_run_id(run_id)?;
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let payload = normalize_orch_fact_payload(facts, None);
    post_json(
        &client,
        &engine_api::orch::run_facts(id),
        payload,
        tok.as_deref(),
    )
}

/// Reports an execution fact scoped to `cwd` (`POST /orch/runs/{id}/facts`).
pub fn report_orch_run_fact_cwd(run_id: &str, cwd: &str, fact: Value) -> Result<Value, String> {
    let id = validate_orch_run_id(run_id)?;
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let payload = normalize_orch_fact_payload(fact, Some(cwd));
    post_json(
        &client,
        &engine_api::orch::run_facts(id),
        payload,
        tok.as_deref(),
    )
}

/// Submits a lead action to an orchestration run with its 64-hex run token.
pub fn submit_orch_run_action(run_id: &str, run_token: &str, body: Value) -> Result<Value, String> {
    let id = validate_orch_run_id(run_id)?;
    let tok = super::live::validate_orch_run_token(run_token)?;
    let client = client_with_timeout(32_000);
    post_json(
        &client,
        &engine_api::orch::run_actions(id),
        body,
        Some(tok),
    )
}

/// Submits an owner response to a pending orchestration proposal (backward-compatible).
pub fn respond_orch_proposal(proposal_id: &str, text: &str) -> Result<Value, String> {
    let id = validate_orch_run_id(proposal_id)?;
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::orch::proposal_response(id),
        json!({ "can_repair": false, "text": text }),
        tok.as_deref(),
    )
}

/// Submits a project-scoped response to an orchestration proposal
/// (`POST /v1/orch/proposals/{id}/response` with `{ cwd, can_repair, text }`).
pub fn respond_orch_proposal_cwd(
    proposal_id: &str,
    cwd: &str,
    can_repair: bool,
    text: &str,
) -> Result<Value, String> {
    let id = validate_orch_run_id(proposal_id)?;
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::orch::proposal_response(id),
        json!({ "cwd": cwd, "can_repair": can_repair, "text": text }),
        tok.as_deref(),
    )
}

/// Persisted per-session orchestration control state (`control_save`/`control_load`/`control_unfinished` 1:1).
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, Deserialize)]
pub struct SavedControlState {
    pub session_id: String,
    pub run_id: String,
    pub cwd: String,
    pub status: String,
    pub updated_at_ms: i64,
    #[serde(default)]
    pub snapshot: Value,
}

fn control_store_path() -> Option<PathBuf> {
    Some(crate::providers::watchman_data_dir()?.join("session-store").join("control-runs.json"))
}

fn load_control_store_in(path: &std::path::Path) -> HashMap<String, SavedControlState> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_control_store_in(
    path: &std::path::Path,
    map: &HashMap<String, SavedControlState>,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &body).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).or_else(|_| {
        let _ = std::fs::remove_file(&tmp);
        std::fs::write(path, body).map_err(|e| e.to_string())
    })
}

pub fn control_save(state: SavedControlState) -> Result<(), String> {
    let path = control_store_path().ok_or("Watchman data directory unavailable")?;
    let mut map = load_control_store_in(&path);
    map.insert(state.session_id.clone(), state);
    save_control_store_in(&path, &map)
}

pub fn control_load(session_id: &str) -> Option<SavedControlState> {
    let path = control_store_path()?;
    load_control_store_in(&path).remove(session_id)
}

pub fn control_unfinished() -> Vec<SavedControlState> {
    let Some(path) = control_store_path() else {
        return Vec::new();
    };
    load_control_store_in(&path)
        .into_values()
        .filter(|s| !matches!(s.status.as_str(), "finished" | "stopped" | "cancelled"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_raw_and_wrapped_orch_fact_payloads() {
        let raw = json!({ "fact": "turn_started", "session_id": "s1" });
        let wrapped = normalize_orch_fact_payload(raw.clone(), None);
        assert_eq!(wrapped, json!({ "fact": raw }));

        let raw_no_key = json!({ "session_id": "s1", "status": "completed" });
        let with_cwd = normalize_orch_fact_payload(raw_no_key.clone(), Some("/repo"));
        assert_eq!(with_cwd, json!({ "cwd": "/repo", "fact": raw_no_key }));

        let already = json!({ "cwd": "/a", "fact": { "fact": "turn_started" } });
        let preserved = normalize_orch_fact_payload(already.clone(), Some("/b"));
        assert_eq!(preserved, already);
    }

    #[test]
    fn control_host_roundtrips_authenticated_lead_request_and_rejects_bad_token() {
        let run_tok = "a".repeat(64);
        let (ep, tok) = register_lead_control_grant("lead-test-1", "run-test-1", &run_tok, "D:/repo")
            .expect("control host starts");
        let ok_res = execute_control_cli_request(&ep, &tok, "control", "jobs", json!({}), "req-1")
            .expect("roundtrip");
        assert_eq!(ok_res.get("ok").and_then(Value::as_bool), Some(true));

        let bad_res = execute_control_cli_request(
            &ep,
            "wrong-token",
            "control",
            "jobs",
            json!({}),
            "req-2",
        )
        .expect("roundtrip");
        assert_eq!(bad_res.get("ok").and_then(Value::as_bool), Some(false));
        revoke_lead_control_grant("lead-test-1");
        assert!(get_lead_control_env("lead-test-1").is_none());
    }

    /// Verifies `extract_owner_ask_fields` accepts `question` and common Lead aliases (`title`/`message`).
    /// Topic: tests
    #[test]
    fn owner_ask_accepts_question_and_common_lead_aliases() {
        let (q, d) = extract_owner_ask_fields(&json!({ "question": "Approve budget?", "detail": "606k tokens" }))
            .expect("question accepted");
        assert_eq!(q, "Approve budget?");
        assert_eq!(d, "606k tokens");

        let (q2, d2) = extract_owner_ask_fields(&json!({ "message": "Continue run?", "body": "Near estimate" }))
            .expect("message alias accepted");
        assert_eq!(q2, "Continue run?");
        assert_eq!(d2, "Near estimate");

        assert!(extract_owner_ask_fields(&json!({})).is_err());
    }

    #[test]
    fn app_project_create_and_admin_timeouts_match_owner_dialog_window() {
        assert_eq!(control_reply_timeout("control", "wait"), Duration::from_secs(35));
        assert_eq!(control_reply_timeout("control", "list"), Duration::from_secs(40));
        assert_eq!(
            control_reply_timeout("app", "project.create"),
            Duration::from_secs(300)
        );
        assert_eq!(
            control_reply_timeout("app", "project.open"),
            Duration::from_secs(300)
        );
        assert_eq!(
            control_reply_timeout("app", "terminal.run_admin"),
            Duration::from_secs(300)
        );
        assert_eq!(control_reply_timeout("app", "browser.open"), Duration::from_secs(30));
    }
}
