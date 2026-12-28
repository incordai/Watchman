//! Pi & Oh-My-Pi (OMP) NDJSON RPC stdio runner (`pi --mode rpc`, `omp --mode rpc`).
//! 1:1 with `src/integrations/harness/providers/pi/{piClient,piProtocol,piFamily}.ts`.

#![deny(unsafe_code)]

use std::io::{BufReader, Write};
use std::path::Path;
use std::process::Stdio;

use serde_json::{Value, json};

use super::runner::{
    HarnessStreamEvent, HarnessToolKind, HarnessTurnRequest, HarnessTurnResult, hide_window,
    is_safe_id, kill_process_tree, log_harness_spawn, read_lossy_line,
    register_active_harness_pid, scrub_parent_harness_env, unregister_active_harness_pid,
};
use crate::agents::{os_sandbox, wag_runtime};
use crate::providers::{apply_isolated_account_env, build_cli_command};

/// Parses one Pi/OMP NDJSON RPC frame into Watchman stream events + optional completion outcome.
pub fn parse_pi_rpc_line(
    line: &str,
    text_acc: &mut String,
    session_id: &mut Option<String>,
) -> (Vec<HarnessStreamEvent>, Option<Result<(), String>>) {
    let trimmed = line.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return (Vec::new(), None);
    }
    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
        return (Vec::new(), None);
    };
    let mut evs = Vec::new();
    let ty = val.get("type").and_then(Value::as_str).unwrap_or("");
    if let Some(sid) = val
        .get("sessionId")
        .or_else(|| val.get("session_id"))
        .and_then(Value::as_str)
        && !sid.is_empty()
        && session_id.is_none()
    {
        *session_id = Some(sid.to_string());
        evs.push(HarnessStreamEvent::ConversationId(sid.to_string()));
    }

    match ty {
        "message_update" => {
            let sub = val
                .get("assistantMessageEvent")
                .or_else(|| val.get("event"))
                .unwrap_or(&val);
            let sub_ty = sub.get("type").and_then(Value::as_str).unwrap_or("");
            let delta = sub
                .get("delta")
                .or_else(|| sub.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if !delta.is_empty() {
                if sub_ty == "thinking_delta" {
                    evs.push(HarnessStreamEvent::ToolStep {
                        call_id: "pi-think".into(),
                        kind: HarnessToolKind::Other,
                        verb: "Think".into(),
                        target: delta.chars().take(120).collect(),
                        detail: Some(delta.to_string()),
                        done: false,
                        failed: false,
                    });
                } else if sub_ty == "text_delta" || sub_ty.is_empty() {
                    text_acc.push_str(delta);
                    evs.push(HarnessStreamEvent::TextDelta(delta.to_string()));
                }
            }
        }
        "tool_execution_start" | "tool_execution_update" | "tool_execution_end" => {
            let call_id = val
                .get("toolCallId")
                .or_else(|| val.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("pi-tool")
                .to_string();
            let name = val
                .get("toolName")
                .or_else(|| val.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("tool");
            let low = name.to_ascii_lowercase();
            let kind = if low.contains("edit") || low.contains("write") {
                HarnessToolKind::Edit
            } else if low.contains("bash") || low.contains("run") || low.contains("exec") {
                HarnessToolKind::Run
            } else if low.contains("read") || low.contains("grep") || low.contains("find") || low.contains("glob") {
                HarnessToolKind::Research
            } else {
                HarnessToolKind::Other
            };
            let done = ty == "tool_execution_end";
            let failed = val.get("isError").and_then(Value::as_bool).unwrap_or(false);
            let detail = val
                .get("result")
                .or_else(|| val.get("partialResult"))
                .map(|r| r.as_str().map(String::from).unwrap_or_else(|| r.to_string()));
            evs.push(HarnessStreamEvent::ToolStep {
                call_id,
                kind,
                verb: name.to_string(),
                target: name.to_string(),
                detail,
                done,
                failed,
            });
        }
        "message_end" => {
            let stop_reason = val
                .get("message")
                .and_then(|m| m.get("stopReason"))
                .or_else(|| val.get("stopReason"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if stop_reason.eq_ignore_ascii_case("error") {
                let err = val
                    .get("message")
                    .and_then(|m| m.get("errorMessage"))
                    .or_else(|| val.get("error"))
                    .and_then(Value::as_str)
                    .unwrap_or("Pi agent returned an error")
                    .to_string();
                return (evs, Some(Err(err)));
            }
        }
        "agent_end" | "agent_settled" => {
            let is_terminal = val
                .get("isTerminal")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            if is_terminal {
                return (evs, Some(Ok(())));
            }
        }
        "response" => {
            let ok = val.get("success").and_then(Value::as_bool).unwrap_or(true);
            if !ok {
                let err = val
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("Pi RPC request failed")
                    .to_string();
                return (evs, Some(Err(err)));
            }
        }
        _ => {}
    }
    (evs, None)
}

/// Runs one live Pi (`pi --mode rpc`) or Oh-My-Pi (`omp --mode rpc`) turn.
pub(crate) fn run_pi_turn(
    bin: &Path,
    norm: &str,
    req: &HarnessTurnRequest,
    cwd: &str,
    profile_dir: Option<&Path>,
    on_event: &mut impl FnMut(HarnessStreamEvent),
) -> Result<HarnessTurnResult, String> {
    let mut args = vec!["--mode".to_string(), "rpc".to_string()];
    if let Some(ref sid) = req.provider_session_id
        && is_safe_id(sid)
    {
        args.push(if norm == "omp" { "--resume".into() } else { "--session".into() });
        args.push(sid.clone());
    }
    if !req.model.trim().is_empty() && !req.model.starts_with('-') {
        args.push("--model".into());
        args.push(req.model.trim().into());
    }
    if req.planning {
        args.push("--tools".into());
        args.push(if norm == "omp" {
            "read,grep,glob,lsp".into()
        } else {
            "read,grep,find,ls".into()
        });
    }

    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut cmd = build_cli_command(bin, &arg_refs);
    if !cwd.is_empty() {
        cmd.current_dir(cwd);
    }
    // Scrub parent IDE/CLI session env vars uniformly across all providers.
    scrub_parent_harness_env(&mut cmd);
    apply_isolated_account_env(&mut cmd, norm, profile_dir);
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
        .map_err(|e| format!("Failed to start {norm} RPC CLI: {e}"))?;
    let child_pid = child.id();
    register_active_harness_pid(&req.session_id, child_pid);
    log_harness_spawn(norm, &req.model, bin, cwd, req.provider_session_id.as_deref(), child_pid);

    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        kill_process_tree(child_pid);
        let _ = child.kill();
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, child_pid);
        return Err(format!("Failed to open {norm} RPC pipes."));
    };
    let stderr = child.stderr.take();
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

    let prompt_cmd = json!({
        "id": "prompt-1",
        "type": "prompt",
        "message": req.prompt
    });
    if let Err(e) = writeln!(stdin, "{prompt_cmd}") {
        drop(stdin);
        kill_process_tree(child_pid);
        let _ = child.kill();
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, child_pid);
        let _ = stderr_handle.join();
        return Err(format!("Failed to write prompt to {norm}: {e}"));
    }
    let _ = stdin.flush();

    let mut reader = BufReader::new(stdout);
    let mut line_buf = Vec::new();
    let mut text_acc = String::new();
    let mut sid_acc: Option<String> = req.provider_session_id.clone();
    let mut outcome: Option<Result<(), String>> = None;

    while let Ok(Some(line)) = read_lossy_line(&mut reader, &mut line_buf) {
        let (evs, done) = parse_pi_rpc_line(&line, &mut text_acc, &mut sid_acc);
        for ev in evs {
            on_event(ev);
        }
        if let Some(res) = done {
            outcome = Some(res);
            break;
        }
    }

    drop(stdin);
    kill_process_tree(child_pid);
    let _ = child.kill();
    let _ = child.wait();
    unregister_active_harness_pid(&req.session_id, child_pid);
    let err_tail = stderr_handle.join().unwrap_or_default();

    match outcome {
        Some(Ok(())) => Ok(HarnessTurnResult {
            text: text_acc,
            model: req.model.clone(),
            conversation_id: sid_acc,
            input_tokens: 0,
            output_tokens: 0,
        }),
        Some(Err(e)) => Err(e),
        None if !text_acc.is_empty() => Ok(HarnessTurnResult {
            text: text_acc,
            model: req.model.clone(),
            conversation_id: sid_acc,
            input_tokens: 0,
            output_tokens: 0,
        }),
        None => {
            let said = err_tail.last().cloned().unwrap_or_default();
            Err(if said.is_empty() {
                format!("{norm} exited before returning a result.")
            } else {
                format!("{norm} exited early: {said}")
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pi_ndjson_deltas_tools_and_end() {
        let mut text = String::new();
        let mut sid = None;
        let (e1, d1) = parse_pi_rpc_line(
            r#"{"type":"message_update","sessionId":"pi-s1","assistantMessageEvent":{"type":"text_delta","delta":"Hello Pi"}}"#,
            &mut text,
            &mut sid,
        );
        assert!(d1.is_none());
        assert_eq!(text, "Hello Pi");
        assert_eq!(sid.as_deref(), Some("pi-s1"));
        assert!(e1.iter().any(|e| matches!(e, HarnessStreamEvent::TextDelta(t) if t == "Hello Pi")));

        let (_, d2) = parse_pi_rpc_line(r#"{"type":"agent_end","isTerminal":true}"#, &mut text, &mut sid);
        assert!(matches!(d2, Some(Ok(()))));
    }
}
