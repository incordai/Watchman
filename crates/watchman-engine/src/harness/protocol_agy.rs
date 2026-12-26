//! Pure Antigravity (`agy`) stream-json parser and tool/mode helpers.
//! Exact Rust port of `AgyCliTranslator` (`antigravityCliProtocol.ts`).

#![deny(unsafe_code)]

use std::collections::HashSet;

use serde_json::{Value, json};

use super::runner::{HarnessStreamEvent, HarnessSubagentEvent, HarnessToolKind, is_safe_id};

pub(crate) fn agy_mode_args(proxy_level: u8, planning: bool) -> Vec<&'static str> {
    if planning {
        return vec!["--mode", "plan", "--sandbox"];
    }
    match proxy_level {
        3.. => vec!["--dangerously-skip-permissions"],
        2 => vec!["--mode", "accept-edits"],
        // Ask me (0) and Supervised (1) must never pass `--mode accept-edits` (`antigravityCliProtocol.ts`).
        _ => Vec::new(),
    }
}

pub(crate) fn agy_tool_kind_and_verb(name: &str) -> (HarnessToolKind, &'static str) {
    let low = name.to_ascii_lowercase();
    if low.starts_with("view_file") || low.starts_with("read_") || low.starts_with("list_dir") {
        (HarnessToolKind::Research, "Read")
    } else if low.contains("replace_file_content")
        || low.contains("write_to_file")
        || low.contains("edit")
        || low.contains("create_file")
    {
        (HarnessToolKind::Edit, "Edit")
    } else if low.starts_with("run_command")
        || low.starts_with("command_status")
        || low.starts_with("send_command_input")
    {
        (HarnessToolKind::Run, "Run")
    } else if low.contains("search")
        || low.contains("grep")
        || low.contains("find_by_name")
        || low.contains("codebase")
        || low.contains("read_url")
    {
        (HarnessToolKind::Research, "Find")
    } else if low.contains("subagent") || low == "task" || low == "agent" {
        (HarnessToolKind::Agent, "Agent")
    } else {
        (HarnessToolKind::Other, "Tool")
    }
}

pub(crate) fn extract_edit_path(params: Option<&Value>) -> Option<String> {
    let obj = params.and_then(Value::as_object)?;
    for key in [
        "TargetFile",
        "AbsolutePath",
        "file_path",
        "notebook_path",
        "Path",
        "path",
    ] {
        if let Some(p) = obj.get(key).and_then(Value::as_str)
            && !p.trim().is_empty()
        {
            return Some(p.trim().to_string());
        }
    }
    None
}

pub(crate) fn tool_target_from_params(name: &str, params: Option<&Value>) -> String {
    if let Some(obj) = params.and_then(Value::as_object) {
        if let Some(cmd) = obj
            .get("CommandLine")
            .or_else(|| obj.get("command"))
            .and_then(Value::as_str)
        {
            return cmd.chars().take(120).collect();
        }
        for key in [
            "AbsolutePath",
            "TargetFile",
            "Path",
            "DirectoryPath",
            "file_path",
            "notebook_path",
            "path",
        ] {
            if let Some(p) = obj.get(key).and_then(Value::as_str)
                && !p.trim().is_empty()
            {
                return p.rsplit(['/', '\\']).next().unwrap_or(p).to_string();
            }
        }
        if let Some(q) = obj.get("Query").or_else(|| obj.get("pattern")).and_then(Value::as_str) {
            return q.chars().take(80).collect();
        }
        if name == "call_mcp_tool"
            && let Some(tool) = obj.get("ToolName").and_then(Value::as_str)
        {
            let srv = obj.get("ServerName").and_then(Value::as_str).unwrap_or("");
            return if srv.is_empty() {
                tool.to_string()
            } else {
                format!("{srv}: {tool}")
            };
        }
    }
    name.to_string()
}

/// Pure parser for one stdout JSON line from `agy --input-format=stream-json --output-format=stream-json`.
#[derive(Default)]
pub struct AgyStreamParser {
    pub streamed: bool,
    pub conversation_id: Option<String>,
    pub opened: HashSet<String>,
    pub text: String,
    pub plan_artifact_path: Option<String>,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub run_events: Vec<Value>,
}

impl AgyStreamParser {
    /// Returns `(events, terminal_outcome)` and optional edited file path for checkpoint tracking.
    #[allow(clippy::type_complexity)]
    pub fn read_line_with_edit_path(
        &mut self,
        line: &str,
    ) -> (Vec<HarnessStreamEvent>, Option<(String, Option<String>, bool, bool)>, Option<Result<(), String>>) {
        let Ok(msg) = serde_json::from_str::<Value>(line) else {
            return (Vec::new(), None, None);
        };
        let mut events = Vec::new();
        let step = msg.get("step_update");
        let result = msg.get("result");
        for cid_opt in [
            msg.get("conversation_id"),
            step.and_then(|s| s.get("conversation_id")),
            result.and_then(|r| r.get("conversation_id")),
        ] {
            if let Some(cid) = cid_opt.and_then(Value::as_str)
                && is_safe_id(cid)
                && self.conversation_id.as_deref() != Some(cid)
            {
                self.conversation_id = Some(cid.to_string());
                events.push(HarnessStreamEvent::ConversationId(cid.to_string()));
            }
        }

        let event_kind = msg.get("event").and_then(Value::as_str).unwrap_or("");
        if event_kind == "step_update"
            && let Some(step) = step
        {
            let step_idx = step.get("step_index").and_then(Value::as_u64).unwrap_or(0);
            let call_id = format!("agy-{step_idx}");
            let state = step.get("state").and_then(Value::as_str).unwrap_or("ACTIVE");
            let done = matches!(state, "DONE" | "ERROR" | "CANCELED" | "CANCELLED");

            if let Some(subs) = step
                .pointer("/subagent_info/subagents")
                .and_then(Value::as_array)
                && !subs.is_empty()
            {
                let sub_done = state == "DONE" || state == "ERROR";
                let failed = state == "ERROR";
                for sub in subs {
                    let type_name = sub
                        .get("type_name")
                        .and_then(Value::as_str)
                        .unwrap_or("agent")
                        .to_string();
                    let role = sub
                        .get("role")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&type_name)
                        .to_string();
                    let sub_id = sub
                        .get("conversation_id")
                        .and_then(Value::as_str)
                        .map(|id| format!("agy-sub-{id}"))
                        .unwrap_or_else(|| format!("agy-sub-{step_idx}-{type_name}"));
                    events.push(HarnessStreamEvent::Subagent(HarnessSubagentEvent {
                        id: sub_id,
                        name: role.clone(),
                        type_name,
                        brief: role,
                        done: sub_done,
                        failed,
                    }));
                }
                return (events, None, None);
            }

            let step_type = step.get("step_type").and_then(Value::as_str).unwrap_or("");
            if step_type == "agent_response" {
                let delta_opt = step
                    .get("text_delta")
                    .or_else(|| step.get("text"))
                    .or_else(|| step.get("content"))
                    .and_then(Value::as_str);
                if let Some(delta) = delta_opt
                    && !delta.is_empty()
                {
                    self.streamed = true;
                    self.text.push_str(delta);
                    events.push(HarnessStreamEvent::TextDelta(delta.to_string()));
                }
                if let Some(usage) = step.get("usage") {
                    let inp = usage.get("input_tokens").and_then(Value::as_u64);
                    let cache = usage
                        .get("cache_read_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    let out = usage.get("output_tokens").and_then(Value::as_u64);
                    if inp.is_some() || out.is_some() || cache > 0 {
                        let i = inp.unwrap_or(self.input_tokens);
                        let o = out.unwrap_or(self.output_tokens);
                        self.input_tokens = i;
                        self.output_tokens = o;
                        events.push(HarnessStreamEvent::Metrics {
                            input_tokens: i,
                            output_tokens: o,
                            context_used: Some(i + cache),
                        });
                    }
                }
                return (events, None, None);
            }

            if step_type == "tool" {
                let info = step.get("tool_info");
                let name = info
                    .and_then(|i| i.get("name"))
                    .or_else(|| step.get("tool_name"))
                    .and_then(Value::as_str)
                    .unwrap_or("tool");
                let params = info.and_then(|i| i.get("parameters"));
                let explain = super::extract_explain_tool_payload_json(name, params);
                let (kind, verb_str, target) = if let Some((ref ex_title, _)) = explain {
                    (HarnessToolKind::Other, "explain".to_string(), ex_title.clone())
                } else {
                    let (kind, verb) = agy_tool_kind_and_verb(name);
                    let target = tool_target_from_params(name, params);
                    (kind, verb.to_string(), target)
                };
                let edit_path = extract_edit_path(params);
                if kind == HarnessToolKind::Edit
                    && let Some(ref ep) = edit_path
                    && (ep.ends_with("implementation_plan.md") || ep.contains("\\brain\\") || ep.contains("/brain/"))
                    && ep.ends_with(".md")
                {
                    self.plan_artifact_path = Some(ep.clone());
                }
                let edit_info = (kind == HarnessToolKind::Edit)
                    .then(|| (call_id.clone(), edit_path, done));
                let err_msg = info.and_then(|i| {
                    i.get("error").and_then(|e| {
                        e.as_str()
                            .map(String::from)
                            .or_else(|| e.get("message").and_then(Value::as_str).map(String::from))
                    })
                });
                let failed = done && (err_msg.is_some() || state != "DONE");
                let detail = if let Some((_, ex_json)) = explain {
                    Some(ex_json)
                } else if done {
                    err_msg.or_else(|| {
                        info.and_then(|i| i.get("output"))
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                            .map(|s| s.chars().take(1_200).collect())
                    })
                } else {
                    None
                };
                self.opened.insert(call_id.clone());
                if done {
                    self.run_events.push(json!({
                        "kind": "tool",
                        "name": name,
                        "target": target,
                        "failed": failed,
                    }));
                }
                events.push(HarnessStreamEvent::ToolStep {
                    call_id,
                    kind,
                    verb: verb_str,
                    target,
                    detail,
                    done,
                    failed,
                });
                let edit_ev = edit_info.map(|(cid, path, d)| (cid, path, d, failed));
                return (events, edit_ev, None);
            }
            return (events, None, None);
        }

        if event_kind != "result" {
            return (events, None, None);
        }

        let res = result.unwrap_or(&Value::Null);
        let status = res
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_uppercase();
        if matches!(status.as_str(), "CANCELED" | "CANCELLED" | "INTERRUPTED") {
            return (events, None, Some(Err("Antigravity stopped the reply.".into())));
        }
        if matches!(status.as_str(), "ERROR" | "INVALID") {
            let msg = res
                .get("error")
                .and_then(Value::as_str)
                .and_then(|s| s.lines().next())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Antigravity could not answer.");
            return (events, None, Some(Err(format!("Antigravity: {msg}"))));
        }
        if let Some(resp) = res.get("response").and_then(Value::as_str)
            && !resp.trim().is_empty()
            && (self.text.is_empty() || resp.len() > self.text.len())
        {
            if !self.streamed || self.text.is_empty() {
                events.push(HarnessStreamEvent::TextDelta(resp.to_string()));
            } else if let Some(suffix) = resp.strip_prefix(&self.text)
                && !suffix.is_empty()
            {
                events.push(HarnessStreamEvent::TextDelta(suffix.to_string()));
            }
            self.text = resp.to_string();
        } else if self.text.trim().is_empty()
            && let Some(ref artifact) = self.plan_artifact_path
            && let Ok(plan_body) = std::fs::read_to_string(artifact)
            && !plan_body.trim().is_empty()
        {
            // When `agy --mode plan` writes its plan into `implementation_plan.md` and finishes
            // with an empty `result.response`, recover that plan text so Orchestrator / Plan Mode
            // receives the lead's full proposal instead of `text_len=0`.
            events.push(HarnessStreamEvent::TextDelta(plan_body.clone()));
            self.text = plan_body;
        }
        if let Some(usage) = res.get("usage") {
            let inp = usage
                .get("input_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(self.input_tokens);
            let cache = usage
                .get("cache_read_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let out = usage
                .get("output_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(self.output_tokens);
            self.input_tokens = inp;
            self.output_tokens = out;
            events.push(HarnessStreamEvent::Metrics {
                input_tokens: self.input_tokens,
                output_tokens: self.output_tokens,
                context_used: (inp + cache > 0).then_some(inp + cache),
            });
        }
        (events, None, Some(Ok(())))
    }

    /// Returns `(events, terminal_outcome)`.
    pub fn read_line(&mut self, line: &str) -> (Vec<HarnessStreamEvent>, Option<Result<(), String>>) {
        let (events, _, outcome) = self.read_line_with_edit_path(line);
        (events, outcome)
    }
}
