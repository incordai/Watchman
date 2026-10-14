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
//! Siblings: `actions.rs` terminals (a shell for a device, by the same
//! pattern); `desk.rs` `agents.locate` / `agents.binaryPaths` (where each agent
//! is installed, which the window asks before it starts one). Registered with
//! the others in `runtime/mod.rs` `all_methods`.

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
    ]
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
}

/// Answers the process id, as the window's `harness_spawn` does.
fn agents_spawn(host: &dyn Host, params: Spawn) -> Result<u32, RpcError> {
    validate_id(&params.session_id, "session").map_err(invalid)?;
    outside_data_dir(host, &crate::fs::expand_home(&params.cwd))?;
    let (command, configured) = program(host, &params.agent)?;
    let app = app(host)?;
    harness::harness_spawn(
        app.clone(),
        app.state(),
        params.session_id,
        command,
        params.args,
        params.cwd,
        params.account,
        Some(params.agent),
        configured,
    )
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Write {
    session_id: String,
    line: String,
}

fn agents_write(host: &dyn Host, params: Write) -> Result<(), RpcError> {
    let app = app(host)?;
    // Requests are served on plain threads, never inside the async runtime.
    tauri::async_runtime::block_on(harness::harness_write(
        app.state(),
        params.session_id,
        params.line,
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
    harness::harness_kill(app.state(), params.session_id).map_err(failed)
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
        outside_data_dir(host, &crate::fs::expand_home(cwd))?;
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
        assert_eq!(writes, ["agents.spawn", "agents.write", "agents.kill"]);
    }
}
