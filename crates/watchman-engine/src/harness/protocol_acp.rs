//! Shared Agent Client Protocol (ACP) JSON-RPC stdio runner for `cursor`, `hermes`, `fx`,
//! `grok`, `copilot`, and `incode` (1:1 with `src/integrations/harness/core/acp.ts`).

#![deny(unsafe_code)]

use std::io::{BufReader, Write};
use std::path::Path;
use std::process::Stdio;

use serde_json::{Value, json};

use super::runner::{
    HarnessStreamEvent, HarnessToolKind, HarnessTurnRequest, HarnessTurnResult, hide_window,
    is_safe_id, is_worker_sandbox_required, kill_process_tree, log_harness_spawn, read_lossy_line,
    register_active_harness_pid, scrub_parent_harness_env, unregister_active_harness_pid,
};
use crate::agents::{os_sandbox, wag_runtime};
use crate::providers::{apply_isolated_account_env, build_cli_command};

/// Builds the ACP spawn arguments for each ACP-capable CLI harness.
pub fn acp_args_for_harness(norm: &str, req: &HarnessTurnRequest) -> Vec<String> {
    let mut args = Vec::new();
    match norm {
        "cursor" | "hermes" => {
            args.push("acp".into());
        }
        "fx" => {
            args.push("acp".into());
            if !req.model.trim().is_empty() && !req.model.starts_with('-') {
                args.push("--model".into());
                args.push(req.model.trim().into());
            }
        }
        "grok" => {
            args.extend([
                "--no-auto-update".into(),
                "agent".into(),
                "--no-leader".into(),
            ]);
            if !req.model.trim().is_empty() && !req.model.starts_with('-') {
                args.push("--model".into());
                args.push(req.model.trim().into());
            }
            if let Some(ref eff) = req.effort
                && !eff.trim().is_empty()
            {
                args.push("--reasoning-effort".into());
                args.push(eff.trim().into());
            }
            if req.proxy_level >= 3 && !req.planning {
                args.push("--always-approve".into());
            }
            args.push("stdio".into());
        }
        "copilot" => {
            args.push("--acp".into());
            if !req.model.trim().is_empty() && !req.model.starts_with('-') {
                args.push("--model".into());
                args.push(req.model.trim().into());
            }
            if let Some(ref eff) = req.effort
                && !eff.trim().is_empty()
            {
                args.push("--reasoning-effort".into());
                args.push(eff.trim().into());
            }
        }
        "incode" => {
            args.push("--acp".into());
            args.push("-p".into());
            args.push(if req.planning {
                "plan".into()
            } else if req.proxy_level >= 3 {
                "full".into()
            } else {
                "default".into()
            });
        }
        _ => {
            args.push("acp".into());
        }
    }
    args
}

/// Parses one ACP JSON-RPC `session/update` notification into Watchman stream events.
pub fn parse_acp_update_events(params: &Value, text_acc: &mut String) -> Vec<HarnessStreamEvent> {
    let mut out = Vec::new();
    let update = params.get("update").unwrap_or(params);
    let kind = update
        .get("sessionUpdate")
        .or_else(|| update.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("");
    match kind {
        "agent_message_chunk" | "agent_thought_chunk" | "text_delta" => {
            let delta = update
                .get("content")
                .and_then(|c| c.get("text").and_then(Value::as_str).or_else(|| c.as_str()))
                .or_else(|| update.get("text").and_then(Value::as_str))
                .or_else(|| update.get("delta").and_then(Value::as_str))
                .unwrap_or("");
            if !delta.is_empty() {
                if kind == "agent_thought_chunk" {
                    out.push(HarnessStreamEvent::ToolStep {
                        call_id: "acp-think".into(),
                        kind: HarnessToolKind::Other,
                        verb: "Think".into(),
                        target: delta.chars().take(120).collect(),
                        detail: Some(delta.to_string()),
                        done: false,
                        failed: false,
                    });
                } else {
                    text_acc.push_str(delta);
                    out.push(HarnessStreamEvent::TextDelta(delta.to_string()));
                }
            }
        }
        "tool_call" | "tool_call_update" => {
            let call_id = update
                .get("toolCallId")
                .or_else(|| update.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("acp-tool")
                .to_string();
            let title = update
                .get("title")
                .or_else(|| update.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("Tool")
                .to_string();
            let raw_kind = update
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let status = update
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let done = matches!(status.as_str(), "completed" | "failed" | "error" | "done");
            let failed = matches!(status.as_str(), "failed" | "error");
            let tool_kind = if raw_kind.contains("edit") || raw_kind.contains("write") {
                HarnessToolKind::Edit
            } else if raw_kind.contains("exec") || raw_kind.contains("run") || raw_kind.contains("shell") {
                HarnessToolKind::Run
            } else if raw_kind.contains("read") || raw_kind.contains("search") || raw_kind.contains("fetch") {
                HarnessToolKind::Research
            } else {
                HarnessToolKind::Other
            };
            let verb = match tool_kind {
                HarnessToolKind::Edit => "Edit",
                HarnessToolKind::Run => "Run",
                HarnessToolKind::Research => "Read",
                _ => "Tool",
            };
            let acp_name = update
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(title.as_str());
            let acp_input = update
                .get("rawInput")
                .or_else(|| update.get("input"))
                .or_else(|| update.get("arguments"));
            let explain = super::extract_explain_tool_payload_json(acp_name, acp_input)
                .or_else(|| super::extract_explain_tool_payload_json(&title, acp_input));
            let (out_verb, out_target, detail) = if let Some((ex_title, ex_json)) = explain {
                ("explain".to_string(), ex_title, Some(ex_json))
            } else {
                let detail = update
                    .get("content")
                    .and_then(|c| c.as_str().map(String::from).or_else(|| Some(c.to_string())));
                (verb.into(), title, detail)
            };
            out.push(HarnessStreamEvent::ToolStep {
                call_id,
                kind: tool_kind,
                verb: out_verb,
                target: out_target,
                detail,
                done,
                failed,
            });
        }
        _ => {}
    }
    out
}

fn pick_auto_permission_option(params: &Value, proxy_level: u8, planning: bool) -> Option<String> {
    let opts = params.get("options").and_then(Value::as_array)?;
    let prefer_allow = !planning && proxy_level >= 2;
    if prefer_allow {
        for kind in ["allow_once", "allow_always", "allow"] {
            if let Some(o) = opts.iter().find(|o| {
                o.get("kind")
                    .and_then(Value::as_str)
                    .is_some_and(|k| k.eq_ignore_ascii_case(kind))
            }) && let Some(id) = o.get("optionId").or_else(|| o.get("id")).and_then(Value::as_str)
            {
                return Some(id.to_string());
            }
        }
    }
    opts.first()
        .and_then(|o| o.get("optionId").or_else(|| o.get("id")).and_then(Value::as_str))
        .map(String::from)
}

/// Runs one live ACP JSON-RPC turn over stdio for `cursor`, `hermes`, `fx`, `grok`, `copilot`, or `incode`.
pub(crate) fn run_acp_turn(
    bin: &Path,
    norm: &str,
    req: &HarnessTurnRequest,
    cwd: &str,
    profile_dir: Option<&Path>,
    on_event: &mut impl FnMut(HarnessStreamEvent),
) -> Result<HarnessTurnResult, String> {
    let args = acp_args_for_harness(norm, req);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut cmd = build_cli_command(bin, &arg_refs);
    if !cwd.is_empty() {
        cmd.current_dir(cwd);
    }
    scrub_parent_harness_env(&mut cmd);
    apply_isolated_account_env(&mut cmd, norm, profile_dir);
    wag_runtime::apply_worker_wag_env(&mut cmd, &req.session_id);
    os_sandbox::apply_worker_scratch_env(&mut cmd, &req.session_id);
    crate::agents::control::apply_lead_control_env(&mut cmd, &req.session_id);
    if norm == "incode" {
        let sbx_ready = os_sandbox::sandbox_pool_available();
        if is_worker_sandbox_required(&req.session_id) && !sbx_ready {
            return Err("Sandboxed execution requested, but OS sandbox (`insbx`) is not ready.".into());
        }
        os_sandbox::apply_incode_host_env(&mut cmd, sbx_ready);
    }
    cmd.env("INCORD_RECORDED_BY", "watchman")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start {norm} ACP CLI: {e}"))?;
    let child_pid = child.id();
    register_active_harness_pid(&req.session_id, child_pid);
    log_harness_spawn(norm, &req.model, bin, cwd, req.provider_session_id.as_deref(), child_pid);

    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        kill_process_tree(child_pid);
        let _ = child.kill();
        let _ = child.wait();
        unregister_active_harness_pid(&req.session_id, child_pid);
        return Err(format!("Failed to open {norm} ACP pipes."));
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

    let mut reader = BufReader::new(stdout);
    let mut line_buf = Vec::new();
    let mut text_acc = String::new();
    let mut rpc_err: Option<String> = None;

    let send_rpc = |w: &mut std::process::ChildStdin, msg: Value| -> Result<(), String> {
        writeln!(w, "{msg}").map_err(|e| format!("ACP write failed: {e}"))?;
        w.flush().map_err(|e| format!("ACP flush failed: {e}"))
    };

    // 1. initialize
    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": { "readTextFile": false, "writeTextFile": false },
                "terminal": false,
                "_meta": { "parameterizedModelPicker": true }
            }
        }
    });
    if let Err(e) = send_rpc(&mut stdin, init_req) {
        rpc_err = Some(e);
    }

    let mut stage = 1u8; // 1=wait init, 2=wait session, 3=wait prompt
    let mut acp_session_id: Option<String> = None;
    let mut prompt_done = false;

    while rpc_err.is_none() && !prompt_done {
        let Ok(Some(line)) = read_lossy_line(&mut reader, &mut line_buf) else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };

        // Handle incoming server->client requests (e.g. session/request_permission)
        if let Some(method) = val.get("method").and_then(Value::as_str) {
            let params = val.get("params").unwrap_or(&Value::Null);
            if method == "session/update" {
                for ev in parse_acp_update_events(params, &mut text_acc) {
                    on_event(ev);
                }
            } else if method == "session/request_permission"
                && let Some(req_id) = val.get("id")
            {
                let resp = if let Some(opt_id) =
                    pick_auto_permission_option(params, req.proxy_level, req.planning)
                {
                    json!({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": { "outcome": { "outcome": "selected", "optionId": opt_id } }
                    })
                } else {
                    json!({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": { "outcome": { "outcome": "cancelled" } }
                    })
                };
                let _ = send_rpc(&mut stdin, resp);
            }
            continue;
        }

        let resp_id = val.get("id").and_then(Value::as_u64).unwrap_or(0);
        if let Some(err) = val.get("error") {
            let msg = err
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("ACP error")
                .to_string();
            // If session/load failed, fall back to session/new
            if stage == 2 && resp_id == 2 && req.provider_session_id.is_some() {
                let new_req = json!({
                    "jsonrpc": "2.0",
                    "id": 20,
                    "method": "session/new",
                    "params": { "cwd": cwd, "mcpServers": [] }
                });
                if let Err(e) = send_rpc(&mut stdin, new_req) {
                    rpc_err = Some(e);
                }
                continue;
            }
            rpc_err = Some(msg);
            break;
        }

        let result = val.get("result").unwrap_or(&Value::Null);
        match (stage, resp_id) {
            (1, 1) => {
                stage = 2;
                let sess_req = if let Some(ref sid) = req.provider_session_id
                    && is_safe_id(sid)
                {
                    json!({
                        "jsonrpc": "2.0",
                        "id": 2,
                        "method": "session/load",
                        "params": { "sessionId": sid, "cwd": cwd, "mcpServers": [] }
                    })
                } else {
                    json!({
                        "jsonrpc": "2.0",
                        "id": 2,
                        "method": "session/new",
                        "params": { "cwd": cwd, "mcpServers": [] }
                    })
                };
                if let Err(e) = send_rpc(&mut stdin, sess_req) {
                    rpc_err = Some(e);
                }
            }
            (2, 2 | 20) => {
                let sid = result
                    .get("sessionId")
                    .or_else(|| result.get("session_id"))
                    .and_then(Value::as_str)
                    .or(req.provider_session_id.as_deref())
                    .unwrap_or("")
                    .to_string();
                if !sid.is_empty() {
                    acp_session_id = Some(sid.clone());
                    on_event(HarnessStreamEvent::ConversationId(sid.clone()));
                }
                if !req.model.trim().is_empty() && !req.model.starts_with('-') {
                    let _ = send_rpc(
                        &mut stdin,
                        json!({
                            "jsonrpc": "2.0",
                            "id": 3,
                            "method": "session/set_model",
                            "params": { "sessionId": sid, "modelId": req.model.trim() }
                        }),
                    );
                }
                stage = 3;
                let prompt_req = json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "session/prompt",
                    "params": {
                        "sessionId": sid,
                        "prompt": [{ "type": "text", "text": req.prompt }]
                    }
                });
                if let Err(e) = send_rpc(&mut stdin, prompt_req) {
                    rpc_err = Some(e);
                }
            }
            (3, 4) => {
                if text_acc.is_empty()
                    && let Some(t) = result.get("text").and_then(Value::as_str)
                    && !t.is_empty()
                {
                    text_acc.push_str(t);
                    on_event(HarnessStreamEvent::TextDelta(t.to_string()));
                }
                prompt_done = true;
            }
            _ => {}
        }
    }

    drop(stdin);
    kill_process_tree(child_pid);
    let _ = child.kill();
    let _ = child.wait();
    unregister_active_harness_pid(&req.session_id, child_pid);
    let err_tail = stderr_handle.join().unwrap_or_default();

    if let Some(err) = rpc_err {
        return Err(err);
    }
    if !prompt_done && text_acc.is_empty() {
        let said = err_tail.last().cloned().unwrap_or_default();
        return Err(if said.is_empty() {
            format!("{norm} ACP exited before returning a result.")
        } else {
            format!("{norm} ACP exited early: {said}")
        });
    }
    Ok(HarnessTurnResult {
        text: text_acc,
        model: req.model.clone(),
        conversation_id: acp_session_id,
        input_tokens: 0,
        output_tokens: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_acp_text_and_tool_updates() {
        let mut acc = String::new();
        let evs = parse_acp_update_events(
            &json!({"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Hello ACP"}}}),
            &mut acc,
        );
        assert_eq!(acc, "Hello ACP");
        assert!(matches!(evs.first(), Some(HarnessStreamEvent::TextDelta(t)) if t == "Hello ACP"));

        let tevs = parse_acp_update_events(
            &json!({"update":{"sessionUpdate":"tool_call","toolCallId":"c1","title":"Edit main.rs","kind":"edit","status":"completed"}}),
            &mut acc,
        );
        assert!(matches!(
            tevs.first(),
            Some(HarnessStreamEvent::ToolStep { verb, done: true, failed: false, .. }) if verb == "Edit"
        ));
    }
}
