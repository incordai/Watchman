//! OpenCode local HTTP + SSE streaming protocol (`harness/http.rs` 1:1 port).
//!
//! Strictly limits HTTP/SSE traffic to loopback (`127.0.0.1` / `localhost`) and streams
//! `text/event-stream` SSE payloads live into `HarnessStreamEvent` while supporting
//! cooperative cancellation via `is_session_cancelled`.

#![deny(unsafe_code)]

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::runner::{
    HarnessStreamEvent, HarnessToolKind, HarnessTurnRequest, HarnessTurnResult, hide_window,
    is_safe_id, is_session_cancelled, kill_process_tree, log_harness_spawn,
    register_active_harness_pid, scrub_parent_harness_env, unregister_active_harness_pid,
};
use crate::agents::{apply_lead_control_env, os_sandbox, wag_runtime};
use crate::providers::{apply_isolated_account_env, build_cli_command};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessHttpResponse {
    pub status: u16,
    pub body: String,
}

/// Strictly enforces loopback-only URLs (`http://127.0.0.1[:port]/...` or `http://localhost[:port]/...`)
/// and rejects userinfo (`@`), non-loopback hosts, or non-HTTP schemes to prevent SSRF bypasses.
pub fn assert_opencode_loopback(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    let rest = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("HTTP://"))
        .ok_or_else(|| "OpenCode HTTP is limited to localhost".to_string())?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("OpenCode HTTP is limited to localhost".into());
    }
    let (host, port_opt) = match authority.split_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (authority, None),
    };
    if let Some(p) = port_opt
        && (p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) || p.parse::<u16>().is_err())
    {
        return Err("OpenCode HTTP port is invalid".into());
    }
    if host.eq_ignore_ascii_case("127.0.0.1") || host.eq_ignore_ascii_case("localhost") {
        return Ok(());
    }
    Err("OpenCode HTTP is limited to localhost".into())
}

fn loopback_no_redirect_agent(timeout_ms: u64) -> ureq::Agent {
    ureq::Agent::new_with_config(
        ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_millis(timeout_ms.max(1))))
            .max_redirects(0)
            .http_status_as_error(false)
            .build(),
    )
}

/// Performs a single loopback HTTP call against an OpenCode server (`harness_http` 1:1).
pub fn opencode_http(
    url: &str,
    method: &str,
    headers: Option<&HashMap<String, String>>,
    body: Option<&str>,
    timeout_ms: Option<u64>,
) -> Result<HarnessHttpResponse, String> {
    assert_opencode_loopback(url)?;
    let agent = loopback_no_redirect_agent(timeout_ms.unwrap_or(30_000));
    let m = method.trim().to_ascii_uppercase();
    let res = match m.as_str() {
        "GET" => {
            let mut req = agent.get(url);
            if let Some(hdrs) = headers {
                for (k, v) in hdrs {
                    req = req.header(k.as_str(), v.as_str());
                }
            }
            req.call()
        }
        "DELETE" => {
            let mut req = agent.delete(url);
            if let Some(hdrs) = headers {
                for (k, v) in hdrs {
                    req = req.header(k.as_str(), v.as_str());
                }
            }
            req.call()
        }
        "POST" => {
            let mut req = agent.post(url);
            if let Some(hdrs) = headers {
                for (k, v) in hdrs {
                    req = req.header(k.as_str(), v.as_str());
                }
            }
            match body {
                Some(payload) => req
                    .header("Content-Type", "application/json")
                    .send(payload),
                None => req.send_empty(),
            }
        }
        "PUT" => {
            let mut req = agent.put(url);
            if let Some(hdrs) = headers {
                for (k, v) in hdrs {
                    req = req.header(k.as_str(), v.as_str());
                }
            }
            match body {
                Some(payload) => req
                    .header("Content-Type", "application/json")
                    .send(payload),
                None => req.send_empty(),
            }
        }
        "PATCH" => {
            let mut req = agent.patch(url);
            if let Some(hdrs) = headers {
                for (k, v) in hdrs {
                    req = req.header(k.as_str(), v.as_str());
                }
            }
            match body {
                Some(payload) => req
                    .header("Content-Type", "application/json")
                    .send(payload),
                None => req.send_empty(),
            }
        }
        other => return Err(format!("Unsupported OpenCode HTTP method: {other}")),
    };
    match res {
        Ok(mut response) => {
            let status = response.status().as_u16();
            let text = response
                .body_mut()
                .read_to_string()
                .map_err(|e| format!("Failed to read OpenCode response: {e}"))?;
            Ok(HarnessHttpResponse { status, body: text })
        }
        Err(ureq::Error::StatusCode(status)) => Ok(HarnessHttpResponse {
            status,
            body: String::new(),
        }),
        Err(err) => Err(format!("OpenCode HTTP failed: {err}")),
    }
}

/// Parses an SSE stream reader into `data:` blocks (`harness/http.rs::read_sse` 1:1).
pub fn read_opencode_sse_stream<R: BufRead>(
    reader: R,
    stop: &AtomicBool,
    mut on_payload: impl FnMut(&str) -> bool,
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
            if !on_payload(&payload) {
                break;
            }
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

#[derive(Default)]
pub struct OpenCodeTextTracker {
    pub total_text: String,
    last_part_id: Option<String>,
    last_part_text: String,
}

/// Parses one OpenCode SSE JSON event payload and emits matching `HarnessStreamEvent`s.
/// Returns `true` when the event signals session completion/idle.
pub fn parse_opencode_sse_event(
    payload: &str,
    session_filter: Option<&str>,
    tracker: &mut OpenCodeTextTracker,
    on_event: &mut impl FnMut(HarnessStreamEvent),
) -> bool {
    let Ok(val) = serde_json::from_str::<Value>(payload) else {
        return false;
    };
    let ev_type = val.get("type").and_then(Value::as_str).unwrap_or("");
    let props = val.get("properties").unwrap_or(&val);
    if let Some(filter) = session_filter
        && let Some(ev_sid) = props
            .get("sessionID")
            .or_else(|| props.pointer("/part/sessionID"))
            .or_else(|| props.pointer("/info/sessionID"))
            .and_then(Value::as_str)
        && ev_sid != filter
    {
        return false;
    }

    match ev_type {
        "message.part.updated" => {
            let part = props.get("part").unwrap_or(props);
            let ptype = part.get("type").and_then(Value::as_str).unwrap_or("");
            if ptype == "text" {
                let part_id = part
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                if part_id.is_some() && part_id != tracker.last_part_id {
                    tracker.last_part_id = part_id;
                    tracker.last_part_text.clear();
                }
                if let Some(delta) = props.get("delta").and_then(Value::as_str)
                    && !delta.is_empty()
                {
                    tracker.last_part_text.push_str(delta);
                    tracker.total_text.push_str(delta);
                    on_event(HarnessStreamEvent::TextDelta(delta.to_string()));
                } else if let Some(full) = part.get("text").and_then(Value::as_str) {
                    if let Some(suffix) = full.strip_prefix(tracker.last_part_text.as_str()) {
                        if !suffix.is_empty() {
                            tracker.last_part_text.push_str(suffix);
                            tracker.total_text.push_str(suffix);
                            on_event(HarnessStreamEvent::TextDelta(suffix.to_string()));
                        }
                    } else if !full.is_empty() {
                        tracker.last_part_text = full.to_string();
                        tracker.total_text.push_str(full);
                        on_event(HarnessStreamEvent::TextDelta(full.to_string()));
                    }
                }
            } else if ptype == "tool" {
                let call_id = part
                    .get("callID")
                    .or_else(|| part.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("opencode-tool")
                    .to_string();
                let tool_name = part
                    .get("tool")
                    .and_then(Value::as_str)
                    .unwrap_or("tool")
                    .to_string();
                let state = part.get("state");
                let status = state
                    .and_then(|s| s.get("status"))
                    .and_then(Value::as_str)
                    .unwrap_or("running");
                let done = matches!(status, "completed" | "error");
                let failed = status == "error";
                let explain = super::extract_explain_tool_payload_json(
                    &tool_name,
                    state
                        .and_then(|s| s.get("input"))
                        .or_else(|| part.get("input")),
                );
                let (verb, target, detail) = if let Some((ex_title, ex_json)) = explain {
                    ("explain".to_string(), ex_title, Some(ex_json))
                } else {
                    let detail = state
                        .and_then(|s| s.get("output").or_else(|| s.get("error")))
                        .and_then(Value::as_str)
                        .map(|s| s.chars().take(1_200).collect());
                    (tool_name.clone(), tool_name.clone(), detail)
                };
                let kind = match tool_name.to_ascii_lowercase().as_str() {
                    "bash" | "shell" | "run" => HarnessToolKind::Run,
                    "edit" | "write" | "patch" => HarnessToolKind::Edit,
                    "read" | "glob" | "grep" | "list" => HarnessToolKind::Research,
                    _ => HarnessToolKind::Other,
                };
                on_event(HarnessStreamEvent::ToolStep {
                    call_id,
                    kind,
                    verb,
                    target,
                    detail,
                    done,
                    failed,
                });
            }
            false
        }
        "session.idle" => true,
        "session.status" => props
            .pointer("/status/type")
            .and_then(Value::as_str)
            .is_some_and(|s| s == "idle"),
        _ => false,
    }
}

fn find_free_loopback_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed binding loopback port for opencode serve: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();
    drop(listener);
    Ok(port)
}

enum OpenCodeServeError {
    /// Server failed to spawn or become ready before any prompt was sent — safe to fall back to `opencode run`.
    BootUnavailable(String),
    /// Prompt was already dispatched or turn failed/cancelled mid-stream — never re-execute via `opencode run`.
    TurnFailed(String),
}

/// Runs an OpenCode turn over live `opencode serve` loopback HTTP + SSE streaming (`GAP-P1-02`).
/// Falls back cleanly to `opencode run` only if `opencode serve` is unavailable or fails to boot.
pub fn run_opencode_turn(
    bin: &Path,
    req: &HarnessTurnRequest,
    cwd: &str,
    profile_dir: Option<&Path>,
    on_event: &mut impl FnMut(HarnessStreamEvent),
) -> Result<HarnessTurnResult, String> {
    match run_opencode_serve_sse_turn(bin, req, cwd, profile_dir, on_event) {
        Ok(res) => Ok(res),
        Err(OpenCodeServeError::TurnFailed(err)) => Err(err),
        Err(OpenCodeServeError::BootUnavailable(serve_err)) => {
            if is_session_cancelled(&req.session_id) {
                return Err("Stopped by owner".into());
            }
            crate::app::app_log_line(
                "harness.opencode.fallback",
                &format!("serve_err={serve_err}; falling back to opencode run"),
            );
            run_opencode_cli_fallback(bin, req, cwd, profile_dir, on_event)
        }
    }
}

/// Runs an OpenCode turn over loopback `opencode serve` HTTP + SSE streaming with account isolation.
/// Topic: harness protocol
fn run_opencode_serve_sse_turn(
    bin: &Path,
    req: &HarnessTurnRequest,
    cwd: &str,
    profile_dir: Option<&Path>,
    on_event: &mut impl FnMut(HarnessStreamEvent),
) -> Result<HarnessTurnResult, OpenCodeServeError> {
    let port = find_free_loopback_port().map_err(OpenCodeServeError::BootUnavailable)?;
    let port_str = port.to_string();
    let args = ["serve", "--hostname", "127.0.0.1", "--port", &port_str];
    let mut cmd = build_cli_command(bin, &args);
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Scrub parent IDE/CLI session env vars uniformly across all providers.
    scrub_parent_harness_env(&mut cmd);
    apply_isolated_account_env(&mut cmd, "opencode", profile_dir);
    cmd.env("INCORD_RECORDED_BY", "watchman");
    wag_runtime::apply_worker_wag_env(&mut cmd, &req.session_id);
    os_sandbox::apply_worker_scratch_env(&mut cmd, &req.session_id);
    apply_lead_control_env(&mut cmd, &req.session_id);
    hide_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| OpenCodeServeError::BootUnavailable(format!("Failed spawning opencode serve: {e}")))?;
    let pid = child.id();
    register_active_harness_pid(&req.session_id, pid);
    log_harness_spawn(
        "opencode",
        &req.model,
        bin,
        cwd,
        req.provider_session_id.as_deref(),
        pid,
    );

    let base = format!("http://127.0.0.1:{port}");
    let ready_deadline = Instant::now() + Duration::from_secs(6);
    let mut ready = false;
    while Instant::now() < ready_deadline {
        if is_session_cancelled(&req.session_id) {
            kill_process_tree(pid);
            let _ = child.wait();
            unregister_active_harness_pid(&req.session_id, pid);
            return Err(OpenCodeServeError::TurnFailed("Stopped by owner".into()));
        }
        if let Ok(resp) = opencode_http(&format!("{base}/session"), "GET", None, None, Some(500))
            && resp.status < 500
        {
            ready = true;
            break;
        }
        if child.try_wait().ok().flatten().is_some() {
            break;
        }
        std::thread::sleep(Duration::from_millis(120));
    }

    if !ready {
        kill_process_tree(pid);
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, pid);
        return Err(OpenCodeServeError::BootUnavailable(
            "opencode serve did not become ready on loopback".into(),
        ));
    }

    let result = (|| -> Result<HarnessTurnResult, OpenCodeServeError> {
        let session_id = if let Some(ref existing) = req.provider_session_id
            && is_safe_id(existing.trim())
        {
            existing.trim().to_string()
        } else {
            let created = opencode_http(
                &format!("{base}/session"),
                "POST",
                None,
                Some("{}"),
                Some(10_000),
            )
            .map_err(OpenCodeServeError::BootUnavailable)?;
            let val: Value = serde_json::from_str(&created.body).map_err(|e| {
                OpenCodeServeError::BootUnavailable(format!("Invalid OpenCode session JSON: {e}"))
            })?;
            let id = val
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .ok_or_else(|| {
                    OpenCodeServeError::BootUnavailable(
                        "OpenCode /session response missing id".to_string(),
                    )
                })?;
            if !is_safe_id(&id) {
                return Err(OpenCodeServeError::BootUnavailable(
                    "OpenCode /session returned an invalid session id".into(),
                ));
            }
            id
        };
        on_event(HarnessStreamEvent::ConversationId(session_id.clone()));

        let sse_url = format!("{base}/event");
        assert_opencode_loopback(&sse_url).map_err(OpenCodeServeError::TurnFailed)?;
        let sse_agent = loopback_no_redirect_agent(600_000);
        let sse_resp = sse_agent
            .get(&sse_url)
            .header("Accept", "text/event-stream")
            .call()
            .map_err(|e| {
                OpenCodeServeError::BootUnavailable(format!("OpenCode SSE open failed: {e}"))
            })?;

        let mut payload = json!({
            "parts": [{ "type": "text", "text": req.prompt }]
        });
        if !req.model.trim().is_empty()
            && let Some((prov, model)) = req.model.trim().split_once('/')
        {
            payload["model"] = json!({ "providerID": prov, "modelID": model });
        }
        let prompt_url = format!("{base}/session/{session_id}/prompt_async");
        let prompt_body = payload.to_string();
        let post_resp = opencode_http(
            &prompt_url,
            "POST",
            None,
            Some(&prompt_body),
            Some(15_000),
        )
        .map_err(OpenCodeServeError::TurnFailed)?;
        if post_resp.status >= 400 {
            return Err(OpenCodeServeError::TurnFailed(format!(
                "OpenCode prompt_async failed ({})",
                post_resp.status
            )));
        }

        let stop = Arc::new(AtomicBool::new(false));
        let mut tracker = OpenCodeTextTracker::default();
        let mut reached_idle = false;
        let reader = BufReader::new(sse_resp.into_body().into_reader());
        read_opencode_sse_stream(reader, &stop, |data| {
            if is_session_cancelled(&req.session_id) {
                stop.store(true, Ordering::SeqCst);
                return false;
            }
            let done =
                parse_opencode_sse_event(data, Some(&session_id), &mut tracker, on_event);
            if done {
                reached_idle = true;
                false
            } else {
                true
            }
        });

        if is_session_cancelled(&req.session_id) {
            return Err(OpenCodeServeError::TurnFailed("Stopped by owner".into()));
        }
        if !reached_idle {
            return Err(OpenCodeServeError::TurnFailed(
                "OpenCode event stream ended before session became idle".into(),
            ));
        }

        Ok(HarnessTurnResult {
            text: tracker.total_text,
            model: req.model.clone(),
            conversation_id: Some(session_id),
            input_tokens: 0,
            output_tokens: 0,
        })
    })();

    kill_process_tree(pid);
    let _ = child.wait();
    unregister_active_harness_pid(&req.session_id, pid);
    result
}

/// Runs an OpenCode turn via one-shot `opencode run` CLI fallback when loopback `serve` is unavailable.
/// Topic: harness protocol
fn run_opencode_cli_fallback(
    bin: &Path,
    req: &HarnessTurnRequest,
    cwd: &str,
    profile_dir: Option<&Path>,
    on_event: &mut impl FnMut(HarnessStreamEvent),
) -> Result<HarnessTurnResult, String> {
    let mut args = vec!["run".to_string()];
    if !req.model.trim().is_empty() {
        args.push("--model".into());
        args.push(req.model.trim().to_string());
    }
    args.push(req.prompt.clone());
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut cmd = build_cli_command(bin, &arg_refs);
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Scrub parent IDE/CLI session env vars uniformly across all providers.
    scrub_parent_harness_env(&mut cmd);
    apply_isolated_account_env(&mut cmd, "opencode", profile_dir);
    cmd.env("INCORD_RECORDED_BY", "watchman");
    wag_runtime::apply_worker_wag_env(&mut cmd, &req.session_id);
    os_sandbox::apply_worker_scratch_env(&mut cmd, &req.session_id);
    apply_lead_control_env(&mut cmd, &req.session_id);
    hide_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed spawning opencode run: {e}"))?;
    let pid = child.id();
    register_active_harness_pid(&req.session_id, pid);
    let Some(stdout) = child.stdout.take() else {
        kill_process_tree(pid);
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, pid);
        return Err("OpenCode stdout pipe unavailable".to_string());
    };
    let stderr_handle = child.stderr.take().map(|err_pipe| {
        std::thread::spawn(move || {
            use std::io::Read;
            let mut buf = Vec::new();
            let _ = err_pipe.take(65_536).read_to_end(&mut buf);
            String::from_utf8_lossy(&buf).trim().to_string()
        })
    });
    let mut reader = BufReader::new(stdout);
    let mut line_buf = Vec::new();
    let mut text = String::new();
    while let Ok(Some(line)) = super::runner::read_lossy_line(&mut reader, &mut line_buf) {
        if is_session_cancelled(&req.session_id) {
            kill_process_tree(pid);
            let _ = child.wait();
            unregister_active_harness_pid(&req.session_id, pid);
            return Err("Stopped by owner".into());
        }
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&line);
        on_event(HarnessStreamEvent::TextDelta(format!("{line}\n")));
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    unregister_active_harness_pid(&req.session_id, pid);
    let stderr_text = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    if is_session_cancelled(&req.session_id) {
        return Err("Stopped by owner".into());
    }
    if !status.success() && text.trim().is_empty() {
        return Err(if !stderr_text.is_empty() {
            format!("opencode exited with status {status}: {stderr_text}")
        } else {
            format!("opencode exited with status {status}")
        });
    }
    Ok(HarnessTurnResult {
        text,
        model: req.model.clone(),
        conversation_id: req.provider_session_id.clone(),
        input_tokens: 0,
        output_tokens: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn enforces_loopback_only_urls() {
        assert!(assert_opencode_loopback("http://127.0.0.1:4096/event").is_ok());
        assert!(assert_opencode_loopback("http://localhost:4096/session").is_ok());
        assert!(assert_opencode_loopback("https://example.com/event").is_err());
        assert!(assert_opencode_loopback("http://192.168.1.5:4096/event").is_err());
        assert!(assert_opencode_loopback("http://127.0.0.1:4096@evil.com/steal").is_err());
        assert!(assert_opencode_loopback("http://localhost@169.254.169.254/latest").is_err());
    }

    #[test]
    fn parses_opencode_sse_stream_text_tools_and_idle() {
        let sse = concat!(
            ": heartbeat\n\n",
            "data: {\"type\":\"message.part.updated\",\"properties\":{\"sessionID\":\"s1\",\"delta\":\"Hello \",\"part\":{\"id\":\"p1\",\"type\":\"text\",\"sessionID\":\"s1\"}}}\n\n",
            "data: {\"type\":\"message.part.updated\",\"properties\":{\"sessionID\":\"other\",\"delta\":\"IGNORED\",\"part\":{\"id\":\"p2\",\"type\":\"text\",\"sessionID\":\"other\"}}}\n\n",
            "data: {\"type\":\"message.part.updated\",\"properties\":{\"sessionID\":\"s1\",\"part\":{\"type\":\"tool\",\"callID\":\"c1\",\"tool\":\"bash\",\"state\":{\"status\":\"completed\",\"output\":\"ok\"}}}}\n\n",
            "data: {\"type\":\"message.part.updated\",\"properties\":{\"sessionID\":\"s1\",\"part\":{\"id\":\"p3\",\"type\":\"text\",\"sessionID\":\"s1\",\"text\":\"world!\"}}}\n\n",
            "data: {\"type\":\"session.idle\",\"properties\":{\"sessionID\":\"s1\"}}\n\n",
        );
        let stop = AtomicBool::new(false);
        let mut tracker = OpenCodeTextTracker::default();
        let mut tools = 0usize;
        let mut reached_idle = false;
        read_opencode_sse_stream(Cursor::new(sse.as_bytes()), &stop, |payload| {
            let done = parse_opencode_sse_event(payload, Some("s1"), &mut tracker, &mut |ev| {
                if matches!(ev, HarnessStreamEvent::ToolStep { done: true, .. }) {
                    tools += 1;
                }
            });
            if done {
                reached_idle = true;
                false
            } else {
                true
            }
        });
        assert_eq!(tracker.total_text, "Hello world!");
        assert_eq!(tools, 1);
        assert!(reached_idle);
    }
}
