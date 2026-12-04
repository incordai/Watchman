// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Running an agent on the desktop for a device: the phone app's chat sends
//! its turn here and the agent runs on this computer, as it does for the
//! window. The web client (`src/platform/web/bridge.ts` ROUTES) carries the
//! window's `harness_spawn`, `harness_write`, `harness_kill` and
//! `harness_exec` to these methods; the agent's output comes back as the
//! window gets it, the `harness-stdout`, `harness-stderr` and `harness-exit`
//! events, on the `agents` topic (`events.rs`).
//!
//! A device names the agent (`claude`, `codex`, ...), never the program: the
//! desktop picks the program itself (`harness.rs` `desktop_harness_binary`),
//! the one its window would run, and `harness_spawn` checks it again. Each
//! calls the window's own command, so a turn from a phone is started, fed and
//! stopped exactly as one from the window. Starting, feeding and stopping an
//! agent changes things: a device needs full access (`rpc.rs` `dispatch`).
//! `agents.exec` only asks an agent program its version or its models
//! (`harness.rs` `EXEC_ALLOWED_ARGS`), which changes nothing.
//!
//! OpenCode runs as a server on loopback (`opencode serve --port=N`), which
//! the window then calls over HTTP and an event stream (`harness_free_port`,
//! `harness_http`, `harness_sse_open`). A device gets those too, but only to
//! the port of an OpenCode server it started here (`SERVERS`) and only while
//! that server runs: never the memory engine or anything else on this
//! computer's loopback. The stream's events (`harness-sse`,
//! `harness-sse-end`) come on the `agents` topic as well.
//!
//! Siblings: `actions.rs` terminals (a shell for a device, by the same
//! pattern); `desk.rs` `agents.locate` / `agents.binaryPaths` (where each agent
//! is installed, which the window asks before it starts one). Registered with
//! the others in `runtime/mod.rs` `all_methods`.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde::Deserialize;
use tauri::Manager;

use super::actions::app;
use super::code::outside_data_dir;
use super::rpc::{method, write_method, ErrorCode, Host, Method, RpcError};
use crate::harness::{self, HarnessAccount, HarnessHost};
use crate::session_store::validate_id;

/// The agents a device may start: the window's configurable providers, and
/// `agy`, Antigravity's chat CLI (`harness.rs` `resolve_harness_binary_default`).
const AGENTS: &[&str] = &[
    "claude",
    "codex",
    "incode",
    "cursor",
    "grok",
    "opencode",
    "pi",
    "omp",
    "fx",
    "hermes",
    "copilot",
    "antigravity",
    "agy",
];

pub fn all() -> Vec<Method> {
    vec![
        write_method(
            "agents.spawn",
            "Start agent {agent} for session {sessionId} in {cwd} with {args} and {account?}; the desktop picks the program. Its output comes as harness-stdout, harness-stderr and harness-exit events on the agents topic. Answers the process id.",
            agents_spawn,
        ),
        write_method(
            "agents.write",
            "Send {line} to the agent running for session {sessionId}.",
            agents_write,
        ),
        write_method(
            "agents.kill",
            "Stop the agent running for session {sessionId}.",
            agents_kill,
        ),
        method(
            "agents.exec",
            "Ask agent {agent} its version or its models: {args} is one of the window's fixed queries; {cwd?}. Answers its output.",
            agents_exec,
        ),
        write_method(
            "agents.freePort",
            "A free loopback port for an OpenCode server to listen on.",
            agents_free_port,
        ),
        write_method(
            "agents.http",
            "Call an OpenCode server this device started: {url, method, headers?, body?, timeoutMs?}. Answers {status, body}.",
            agents_http,
        ),
        write_method(
            "agents.sseOpen",
            "Follow the event stream of an OpenCode server this device started, for session {sessionId}: {url, headers?}. Events come as harness-sse on the agents topic.",
            agents_sse_open,
        ),
        write_method(
            "chat.workspaceDir",
            "The folder Chat runs its agents in on this computer (`chat_workspace.rs`), made if missing.",
            chat_workspace_dir,
        ),
        write_method(
            "agents.sseClose",
            "Stop following session {sessionId}'s OpenCode event stream.",
            agents_sse_close,
        ),
    ]
}

/// The OpenCode servers devices started, by session: the one port each
/// listens on. A session started again replaces its port; `agents.kill`
/// forgets it. Asked by `server_session`, with the session still running.
fn servers() -> &'static Mutex<HashMap<String, u16>> {
    static SERVERS: OnceLock<Mutex<HashMap<String, u16>>> = OnceLock::new();
    SERVERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock_servers() -> std::sync::MutexGuard<'static, HashMap<String, u16>> {
    servers().lock().unwrap_or_else(|e| e.into_inner())
}

/// The port of an `opencode serve` a device asks for, which must listen on
/// loopback only; `None` for any other start. A server told to listen
/// anywhere else is refused, so a device can't open it to the network.
fn serve_port(agent: &str, args: &[String]) -> Result<Option<u16>, String> {
    if agent != "opencode" || args.first().map(String::as_str) != Some("serve") {
        return Ok(None);
    }
    let mut port = None;
    let mut loopback = false;
    for arg in &args[1..] {
        if let Some(value) = arg.strip_prefix("--port=") {
            port = Some(
                value
                    .parse::<u16>()
                    .map_err(|_| format!("{arg:?} is not a port"))?,
            );
        } else if let Some(value) = arg.strip_prefix("--hostname=") {
            loopback = value == "127.0.0.1";
            if !loopback {
                return Err("an OpenCode server from a device listens on 127.0.0.1 only".into());
            }
        } else {
            return Err(format!(
                "{arg:?} is not an OpenCode server option a device may set"
            ));
        }
    }
    match (port, loopback) {
        (Some(port), true) => Ok(Some(port)),
        _ => Err("an OpenCode server from a device needs --hostname=127.0.0.1 and --port".into()),
    }
}

/// The session whose OpenCode server `url` is: plain http on loopback, at a
/// port a device's server listens on, while `running` says it runs.
fn server_session(
    url: &str,
    servers: &HashMap<String, u16>,
    running: impl Fn(&str) -> bool,
) -> Result<String, RpcError> {
    let refused = || {
        RpcError::new(
            ErrorCode::Forbidden,
            "a device reaches only an OpenCode server it started on this computer",
        )
    };
    let parsed = url::Url::parse(url).map_err(|_| refused())?;
    let local = matches!(parsed.host_str(), Some("127.0.0.1" | "localhost"));
    if parsed.scheme() != "http" || !local || !parsed.username().is_empty() {
        return Err(refused());
    }
    let port = parsed.port().ok_or_else(refused)?;
    servers
        .iter()
        .find(|(session, listens)| **listens == port && running(session))
        .map(|(session, _)| session.clone())
        .ok_or_else(refused)
}

fn checked_server(host: &dyn Host, url: &str) -> Result<String, RpcError> {
    let harness = app(host)?.state::<HarnessHost>();
    let servers = lock_servers();
    server_session(url, &servers, |session| harness.is_running(session))
}

fn invalid(error: String) -> RpcError {
    RpcError::new(ErrorCode::InvalidParams, error)
}

fn failed(error: String) -> RpcError {
    RpcError::new(ErrorCode::Internal, error)
}

fn known_agent(agent: &str) -> Result<(), RpcError> {
    if AGENTS.contains(&agent) {
        Ok(())
    } else {
        Err(invalid(format!("no agent called {agent:?}")))
    }
}

/// A folder a device's agent may run in: anywhere but Watchman's own data
/// folder (`code.rs` `outside_data_dir`, which holds the owner token), with
/// one exception inside it, the folder Chat runs its agents in
/// (`chat_workspace.rs`), compared resolved so neither `..` nor a link stands
/// in for it; and never the folder Watchman is installed in (`lib.rs`
/// `in_watchman_install_dir`), which a phone may still remember from before
/// the default folder stopped being it. Also checks a session's snapshots
/// (`session_writes.rs`).
pub(super) fn agent_folder(host: &dyn Host, cwd: &str) -> Result<(), RpcError> {
    let path = crate::fs::expand_home(cwd);
    if is_chat_workspace(host.data_dir(), &path) {
        return Ok(());
    }
    if crate::in_watchman_install_dir(&path) {
        return Err(RpcError::new(
            ErrorCode::Forbidden,
            "Watchman's own install folder can't hold a session. Pick a project folder.",
        ));
    }
    outside_data_dir(host, &path)
}

fn is_chat_workspace(data_dir: &std::path::Path, path: &std::path::Path) -> bool {
    let Ok(chat) = crate::chat_workspace::prepare(data_dir) else {
        return false;
    };
    match (std::fs::canonicalize(path), std::fs::canonicalize(chat)) {
        (Ok(path), Ok(chat)) => path == chat,
        _ => false,
    }
}

/// The phone's Chat runs in the same folder as the window's.
fn chat_workspace_dir(host: &dyn Host, _: super::rpc::NoParams) -> Result<String, RpcError> {
    crate::chat_workspace::prepare(host.data_dir())
        .map(|dir| crate::fs::path_to_js(&dir))
        .map_err(failed)
}

/// The program the desktop runs for `agent`, and its configured path.
fn program(host: &dyn Host, agent: &str) -> Result<(String, Option<String>), RpcError> {
    known_agent(agent)?;
    let harness = app(host)?.state::<HarnessHost>();
    harness::desktop_harness_binary(&harness, agent)
        .map_err(|error| RpcError::new(ErrorCode::Unavailable, error))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Spawn {
    session_id: String,
    agent: String,
    args: Vec<String>,
    cwd: String,
    #[serde(default)]
    account: Option<HarnessAccount>,
    /// Subagents off for agy, as the window's `harness_spawn` takes it.
    #[serde(default)]
    subagents_off: Option<bool>,
    /// Log what the agent says in this chat, as the window's `harness_spawn` takes it: a
    /// chat run from a phone is logged on the desktop, where its row is saved.
    #[serde(default)]
    event_log: Option<crate::session_events::EventLogRequest>,
    /// An orchestration worker's agy in the sandbox run pool, as the window's `harness_spawn` takes it: wrapped there or
    /// refused, never started unconfined.
    #[serde(default)]
    sandboxed: Option<bool>,
}

/// Answers the process id, as the window's `harness_spawn` does.
fn agents_spawn(host: &dyn Host, params: Spawn) -> Result<u32, RpcError> {
    validate_id(&params.session_id, "session").map_err(invalid)?;
    agent_folder(host, &params.cwd)?;
    let port = serve_port(&params.agent, &params.args).map_err(invalid)?;
    let (command, configured) = program(host, &params.agent)?;
    let app = app(host)?;
    let session_id = params.session_id.clone();
    let request = harness::SpawnRequest {
        session_id: params.session_id,
        command,
        args: params.args,
        cwd: params.cwd,
        account: params.account,
        binary_provider: Some(params.agent),
        binary_path: configured,
        subagents_off: params.subagents_off,
        event_log: params.event_log,
        // A device starts agents for sessions, never a Chat page reply.
        chat_home: None,
        sandboxed: params.sandboxed,
    };
    let pid = harness::harness_spawn(app.clone(), app.state(), harness::Arguments(request))
        .map_err(failed)?;
    let mut servers = lock_servers();
    match port {
        Some(port) => servers.insert(session_id, port),
        None => servers.remove(&session_id),
    };
    Ok(pid)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Write {
    session_id: String,
    line: String,
    /// Who wrote each part of a prompt, as the window's `harness_write` takes it; a write
    /// without it is logged as automated.
    #[serde(default)]
    origin: Option<Vec<crate::session_events::PromptPart>>,
}

fn agents_write(host: &dyn Host, params: Write) -> Result<(), RpcError> {
    let app = app(host)?;
    // Requests are served on plain threads, never inside the async runtime.
    tauri::async_runtime::block_on(harness::harness_write(
        app.state(),
        params.session_id,
        params.line,
        params.origin,
    ))
    .map_err(not_running)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Session {
    session_id: String,
}

fn agents_kill(host: &dyn Host, params: Session) -> Result<(), RpcError> {
    let app = app(host)?;
    lock_servers().remove(&params.session_id);
    harness::harness_kill(app.state(), params.session_id).map_err(failed)
}

fn agents_free_port(_: &dyn Host, _: super::rpc::NoParams) -> Result<u16, RpcError> {
    harness::harness_free_port().map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Http {
    url: String,
    method: String,
    #[serde(default)]
    headers: Option<HashMap<String, String>>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
    /// Marks the request for the session event log, as the window's `harness_http` takes it.
    #[serde(default)]
    log: Option<harness::HttpLog>,
}

fn agents_http(host: &dyn Host, params: Http) -> Result<harness::HarnessHttpResponse, RpcError> {
    checked_server(host, &params.url)?;
    tauri::async_runtime::block_on(harness::harness_http(
        params.url,
        params.method,
        params.headers,
        params.body,
        params.timeout_ms,
        params.log,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SseOpen {
    session_id: String,
    url: String,
    #[serde(default)]
    headers: Option<HashMap<String, String>>,
    /// Logs what the stream says in this chat, as the window's `harness_sse_open` takes it.
    #[serde(default)]
    event_log: Option<crate::session_events::EventLogRequest>,
}

/// The stream is followed under the server's own session, whatever the
/// device names, so it can't take over another session's stream.
fn agents_sse_open(host: &dyn Host, params: SseOpen) -> Result<(), RpcError> {
    let session = checked_server(host, &params.url)?;
    if session != params.session_id {
        return Err(RpcError::new(
            ErrorCode::Forbidden,
            "that OpenCode server belongs to another session",
        ));
    }
    let app = app(host)?;
    harness::harness_sse_open(
        app.clone(),
        app.state(),
        params.session_id,
        params.url,
        params.headers,
        params.event_log,
    )
    .map_err(failed)
}

fn agents_sse_close(host: &dyn Host, params: Session) -> Result<(), RpcError> {
    let app = app(host)?;
    harness::harness_sse_close(app.state(), params.session_id).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Exec {
    agent: String,
    args: Vec<String>,
    #[serde(default)]
    cwd: Option<String>,
}

fn agents_exec(host: &dyn Host, params: Exec) -> Result<String, RpcError> {
    if let Some(cwd) = &params.cwd {
        agent_folder(host, cwd)?;
    }
    let (command, configured) = program(host, &params.agent)?;
    tauri::async_runtime::block_on(harness::harness_exec(
        command,
        params.args,
        params.cwd,
        Some(params.agent),
        configured,
    ))
    .map_err(failed)
}

/// `harness.rs` says an agent that isn't there is "not running".
fn not_running(error: String) -> RpcError {
    if error.contains("not running") {
        RpcError::new(ErrorCode::NotFound, error)
    } else {
        failed(error)
    }
}

#[cfg(test)]
mod tests {
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::Registry;
    use super::*;
    use serde_json::{json, Value};

    fn call(host: &TestHost, name: &str, params: Value) -> Result<Value, RpcError> {
        Registry::new(all()).unwrap().call(host, name, params)
    }

    #[test]
    fn never_runs_a_phone_session_in_watchmans_install_folder() {
        let host = TestHost::new();
        // The folder this program runs from stands in for the install folder.
        let install = std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let refused = agent_folder(&host, &crate::fs::path_to_js(&install)).unwrap_err();
        assert_eq!(refused.code, ErrorCode::Forbidden);
        assert!(
            refused.message.contains("install folder"),
            "{}",
            refused.message
        );
        // A folder outside it is still a session's to use.
        let elsewhere = std::env::temp_dir();
        assert!(!elsewhere.starts_with(&install));
        agent_folder(&host, &crate::fs::path_to_js(&elsewhere)).unwrap();
    }

    #[test]
    fn names_an_agent_never_a_program() {
        let host = TestHost::new();
        // A program path where the agent goes is refused before anything runs.
        let error = call(
            &host,
            "agents.spawn",
            json!({"sessionId": "s-1", "agent": "C:/Windows/System32/cmd.exe", "args": [], "cwd": "/work"}),
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidParams);
        assert!(
            error.message.contains("no agent called"),
            "{}",
            error.message
        );
        // And so is a field naming one.
        let error = call(
            &host,
            "agents.spawn",
            json!({"sessionId": "s-1", "agent": "claude", "command": "/bin/sh", "args": [], "cwd": "/work"}),
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidParams);
        let error = call(
            &host,
            "agents.exec",
            json!({"agent": "sh", "args": ["--version"]}),
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidParams);
    }

    #[test]
    fn refuses_a_session_id_that_is_not_one() {
        let host = TestHost::new();
        let error = call(
            &host,
            "agents.spawn",
            json!({"sessionId": "../s", "agent": "claude", "args": [], "cwd": "/work"}),
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidParams);
    }

    #[test]
    fn starting_feeding_and_stopping_an_agent_need_full_access() {
        let methods = all();
        let writes: Vec<&str> = methods
            .iter()
            .filter(|m| m.writes)
            .map(|m| m.name)
            .collect();
        assert_eq!(
            writes,
            [
                "agents.spawn",
                "agents.write",
                "agents.kill",
                "agents.freePort",
                "agents.http",
                "agents.sseOpen",
                "chat.workspaceDir",
                "agents.sseClose"
            ]
        );
    }

    #[test]
    fn a_device_agent_runs_in_the_chat_folder_and_nowhere_else_of_watchmans() {
        let mut host = TestHost::new();
        host.data_dir =
            std::env::temp_dir().join(format!("wm-agent-folder-{}", std::process::id()));
        std::fs::create_dir_all(&host.data_dir).unwrap();
        std::fs::write(host.data_dir.join("runtime.json"), "{}").unwrap();
        let chat = call(&host, "chat.workspaceDir", json!({})).unwrap();
        let chat = chat.as_str().unwrap().to_string();
        assert!(std::path::Path::new(&chat).is_dir(), "{chat}");
        assert!(agent_folder(&host, &chat).is_ok());
        let data = host.data_dir.to_string_lossy().into_owned();
        // Watchman's own folder, and a way back into it from the chat folder,
        // stay out of a device's reach.
        for refused in [
            data.clone(),
            format!("{chat}/.."),
            format!("{data}/checkpoints"),
        ] {
            std::fs::create_dir_all(&refused).ok();
            let error = agent_folder(&host, &refused).unwrap_err();
            assert_eq!(error.code, ErrorCode::Forbidden, "{refused}");
        }
        std::fs::remove_dir_all(&host.data_dir).unwrap();
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn an_opencode_server_from_a_device_listens_on_loopback_only() {
        let serve = args(&["serve", "--hostname=127.0.0.1", "--port=4123"]);
        assert_eq!(serve_port("opencode", &serve), Ok(Some(4123)));
        // Any other start of any agent is not a server.
        assert_eq!(serve_port("opencode", &args(&["run", "x"])), Ok(None));
        assert_eq!(serve_port("claude", &serve), Ok(None));
        for bad in [
            &["serve", "--hostname=0.0.0.0", "--port=4123"][..],
            &["serve", "--port=4123"][..],
            &["serve", "--hostname=127.0.0.1"][..],
            &["serve", "--hostname=127.0.0.1", "--port=4123", "--cors=*"][..],
            &["serve", "--hostname=127.0.0.1", "--port=99999"][..],
        ] {
            assert!(serve_port("opencode", &args(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn reaches_only_a_running_server_a_device_started() {
        let servers = HashMap::from([("s-1".to_string(), 4123u16), ("s-2".to_string(), 4555)]);
        let running = |session: &str| session == "s-1";
        assert_eq!(
            server_session("http://127.0.0.1:4123/session/x/message", &servers, running).unwrap(),
            "s-1"
        );
        assert_eq!(
            server_session("http://localhost:4123/event", &servers, running).unwrap(),
            "s-1"
        );
        for refused in [
            // The memory engine, or any other local service.
            "http://127.0.0.1:9180/v1/owner/key",
            // A server whose agent has stopped: its port may be anyone's now.
            "http://127.0.0.1:4555/event",
            // Not loopback, not plain http, or dressed up as loopback.
            "http://192.168.1.3:4123/event",
            "https://127.0.0.1:4123/event",
            "http://127.0.0.1.example.com:4123/event",
            "http://user@127.0.0.1:4123/event",
            "not a url",
        ] {
            let error = server_session(refused, &servers, running).unwrap_err();
            assert_eq!(error.code, ErrorCode::Forbidden, "{refused}");
        }
    }
}
