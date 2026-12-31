//! Phone-driven agent spawning (`agents.spawn` / `agents.write` / `agents.kill` / `agents.exec` /
//! `agents.locate`) for `watchman.incord.ai`.

#![deny(unsafe_code)]

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::thread;

use serde_json::{Value, json};

use super::events::publish_runtime_event;
use super::pwa_files::{ensure_outside_data_dir, expand_user_path};

/// Tracks an active coding-agent child spawned on behalf of a connected phone session.
/// Topic: pwa phone link
struct PwaAgentHandle {
    child: Child,
    stdin: Option<ChildStdin>,
}

/// Process-wide map of active coding-agent child processes spawned by connected phones.
/// Topic: pwa phone link
static PWA_AGENTS: OnceLock<Mutex<HashMap<String, PwaAgentHandle>>> = OnceLock::new();

/// Returns the singleton map of active phone-spawned coding agent processes.
/// Topic: pwa phone link
fn agents_cell() -> &'static Mutex<HashMap<String, PwaAgentHandle>> {
    PWA_AGENTS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Allowlist of coding-agent CLI names that a connected phone may locate, probe, or spawn.
/// Topic: pwa phone link
const ALLOWED_AGENTS: &[&str] = &[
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

/// Validates that a phone-requested agent provider is one of the allowed coding CLIs.
/// Topic: pwa phone link
fn normalize_agent_id(raw: &str) -> Result<&'static str, (&'static str, String)> {
    let low = raw.trim().to_ascii_lowercase();
    ALLOWED_AGENTS
        .iter()
        .copied()
        .find(|a| *a == low)
        .ok_or(("invalid_params", format!("Unsupported agent `{raw}`.")))
}

/// Streams stdout/stderr lines from a spawned agent CLI onto the `agents` runtime event topic.
/// Topic: pwa phone link
fn spawn_line_pump<R: std::io::Read + Send + 'static>(
    reader: R,
    session_id: String,
    event_name: &'static str,
) {
    thread::spawn(move || {
        let buf = BufReader::new(reader);
        for line in buf.lines().map_while(Result::ok) {
            publish_runtime_event(
                "agents",
                event_name,
                json!({ "sessionId": session_id, "line": line }),
            );
        }
    });
}

/// Locates an installed harness binary in the exact `{path, args}` or `null` PWA shape.
/// Topic: pwa phone link
pub fn rpc_agents_locate(params: &Value) -> Result<Value, (&'static str, String)> {
    let agent = params
        .get("agent")
        .and_then(Value::as_str)
        .ok_or(("invalid_params", "Missing `agent`.".into()))?;
    match crate::providers::resolve_harness_executable(agent) {
        Some(path) => Ok(json!({ "path": path.display().to_string(), "args": [] })),
        None => Ok(Value::Null),
    }
}

/// Spawns an allowed coding agent CLI on the desktop for a phone session and streams output events.
/// Topic: pwa phone link
pub fn rpc_agents_spawn(params: &Value) -> Result<Value, (&'static str, String)> {
    let sid = params
        .get("sessionId")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or(("invalid_params", "Missing `sessionId`.".into()))?
        .to_string();
    let agent = normalize_agent_id(params.get("agent").and_then(Value::as_str).unwrap_or(""))?;
    let exe = crate::providers::resolve_harness_executable(agent)
        .ok_or(("not_found", format!("Agent `{agent}` is not installed on this computer.")))?;
    let cwd = expand_user_path(params.get("cwd").and_then(Value::as_str).unwrap_or("."));
    ensure_outside_data_dir(&cwd)?;
    let args: Vec<String> = params
        .get("args")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();

    let mut cmd = Command::new(&exe);
    cmd.args(&args)
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| ("internal", format!("Could not start {agent}: {e}")))?;
    let pid = child.id();
    let stdin = child.stdin.take();
    if let Some(stdout) = child.stdout.take() {
        spawn_line_pump(stdout, sid.clone(), "harness-stdout");
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_line_pump(stderr, sid.clone(), "harness-stderr");
    }
    if let Ok(mut g) = agents_cell().lock() {
        if let Some(mut old) = g.remove(&sid) {
            let _ = old.child.kill();
        }
        g.insert(sid.clone(), PwaAgentHandle { child, stdin });
    }
    let watch_sid = sid;
    thread::spawn(move || {
        loop {
            thread::sleep(std::time::Duration::from_millis(120));
            let done_code = {
                let Ok(mut g) = agents_cell().lock() else {
                    break;
                };
                let Some(handle) = g.get_mut(&watch_sid) else {
                    break;
                };
                match handle.child.try_wait() {
                    Ok(Some(status)) => {
                        g.remove(&watch_sid);
                        Some(status.code().unwrap_or(-1))
                    }
                    Ok(None) => None,
                    Err(_) => {
                        g.remove(&watch_sid);
                        Some(-1)
                    }
                }
            };
            if let Some(code) = done_code {
                publish_runtime_event(
                    "agents",
                    "harness-exit",
                    json!({ "sessionId": watch_sid, "code": code }),
                );
                break;
            }
        }
    });
    Ok(json!(pid))
}

/// Writes one line to a phone-spawned or desktop-owned agent stdin (`agents.write`).
/// Topic: pwa phone link
pub fn rpc_agents_write(params: &Value) -> Result<Value, (&'static str, String)> {
    let sid = params
        .get("sessionId")
        .and_then(Value::as_str)
        .ok_or(("invalid_params", "Missing `sessionId`.".into()))?;
    // Accept both `line` (watchman.incord.ai bridge.ts) and `data` (Watchman-RUST CLI).
    let line = params
        .get("line")
        .or_else(|| params.get("data"))
        .and_then(Value::as_str)
        .ok_or(("invalid_params", "Missing `line` or `data`.".into()))?;
    if let Ok(mut g) = agents_cell().lock()
        && let Some(handle) = g.get_mut(sid)
        && let Some(stdin) = handle.stdin.as_mut()
    {
        stdin
            .write_all(line.as_bytes())
            .and_then(|_| {
                if !line.ends_with('\n') {
                    stdin.write_all(b"\n")?;
                }
                stdin.flush()
            })
            .map_err(|e| ("internal", e.to_string()))?;
        return Ok(json!({ "ok": true, "sessionId": sid }));
    }
    crate::harness::write_active_harness_stdin(sid, line).map_err(|e| ("internal", e))?;
    Ok(json!({ "ok": true, "sessionId": sid }))
}

/// Stops a phone-spawned or desktop-owned agent process (`agents.kill`).
/// Topic: pwa phone link
pub fn rpc_agents_kill(params: &Value) -> Result<Value, (&'static str, String)> {
    let sid = params
        .get("sessionId")
        .and_then(Value::as_str)
        .ok_or(("invalid_params", "Missing `sessionId`.".into()))?;
    let mut killed = false;
    if let Ok(mut g) = agents_cell().lock()
        && let Some(mut handle) = g.remove(sid)
    {
        let _ = handle.child.kill();
        killed = true;
    }
    if !killed {
        killed = crate::harness::cancel_active_harness_turn(sid);
    }
    Ok(json!({ "ok": true, "killed": killed, "sessionId": sid }))
}

/// Runs a fixed read-only probe (`--version`, `models`, `auth status`) on an installed agent CLI.
/// Topic: pwa phone link
pub fn rpc_agents_exec(params: &Value) -> Result<Value, (&'static str, String)> {
    let agent = normalize_agent_id(params.get("agent").and_then(Value::as_str).unwrap_or(""))?;
    let args: Vec<String> = params
        .get("args")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let allowed_probe = matches!(
        args.first().map(String::as_str),
        Some("--version" | "-v" | "-V" | "version" | "models" | "auth" | "whoami" | "--help")
    );
    if !allowed_probe {
        return Err(("forbidden", "Only read-only version/model probes are allowed via agents.exec.".into()));
    }
    let exe = crate::providers::resolve_harness_executable(agent)
        .ok_or(("not_found", format!("Agent `{agent}` is not installed.")))?;
    let mut cmd = Command::new(&exe);
    cmd.args(&args).stdin(Stdio::null());
    if let Some(cwd) = params.get("cwd").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        cmd.current_dir(expand_user_path(cwd));
    }
    let out = cmd.output().map_err(|e| ("internal", e.to_string()))?;
    Ok(json!({
        "code": out.status.code().unwrap_or(-1),
        "stdout": String::from_utf8_lossy(&out.stdout),
        "stderr": String::from_utf8_lossy(&out.stderr),
    }))
}

#[cfg(test)]
mod pwa_agents_git_tests {
    use super::*;

    /// Verifies `pwa_agents_git` refuses disallowed agents, non-probe exec args, and unknown session writes/kills.
    /// Topic: tests
    #[test]
    fn pwa_agents_git_enforces_allowlist_probe_guard_and_session_lookup() {
        assert_eq!(
            rpc_agents_locate(&json!({ "agent": "rm" })).unwrap(),
            Value::Null
        );
        let exec_err =
            rpc_agents_exec(&json!({ "agent": "claude", "args": ["-p", "evil"] })).unwrap_err();
        assert_eq!(exec_err.0, "forbidden");
        let write_err =
            rpc_agents_write(&json!({ "sessionId": "missing-sid", "line": "hi" })).unwrap_err();
        assert_eq!(write_err.0, "internal");
        let killed = rpc_agents_kill(&json!({ "sessionId": "missing-sid" })).unwrap();
        assert_eq!(killed["killed"], false);
    }
}
