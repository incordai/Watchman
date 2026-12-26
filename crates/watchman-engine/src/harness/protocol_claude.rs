//! Pure Claude Code stream-json parser (`claude --output-format stream-json --verbose`).

#![deny(unsafe_code)]

use std::collections::HashMap;

use serde_json::Value;

use super::protocol_agy::{agy_tool_kind_and_verb, extract_edit_path, tool_target_from_params};
use super::runner::{HarnessStreamEvent, HarnessSubagentEvent, HarnessToolKind, is_safe_id};

/// Tracks an in-flight Claude stream tool invocation until its tool_result arrives.
/// Topic: harness protocol
#[derive(Clone, Debug)]
struct OpenedClaudeTool {
    kind: HarnessToolKind,
    verb: String,
    target: String,
    edit_path: Option<String>,
    explain_detail: Option<String>,
}

#[derive(Clone, Debug)]
struct OpenedClaudeSubagent {
    name: String,
    type_name: String,
    brief: String,
}

pub(crate) fn claude_tool_kind_and_verb(name: &str) -> (HarnessToolKind, &'static str) {
    match name.to_ascii_lowercase().as_str() {
        "bash" | "killshell" | "bashoutput" => (HarnessToolKind::Run, "Run"),
        "read" | "ls" | "webfetch" => (HarnessToolKind::Research, "Read"),
        "glob" | "grep" | "websearch" => (HarnessToolKind::Research, "Find"),
        "edit" | "write" | "multiedit" | "notebookedit" => (HarnessToolKind::Edit, "Edit"),
        "task" | "agent" => (HarnessToolKind::Agent, "Agent"),
        _ => agy_tool_kind_and_verb(name),
    }
}

fn extract_tool_result_detail(content: Option<&Value>) -> Option<String> {
    let val = content?;
    if let Some(s) = val.as_str() {
        let t = s.trim();
        return (!t.is_empty()).then(|| t.chars().take(1_200).collect());
    }
    if let Some(arr) = val.as_array() {
        let joined = arr
            .iter()
            .filter_map(|item| {
                item.as_str()
                    .or_else(|| item.get("text").and_then(Value::as_str))
            })
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if !joined.is_empty() {
            return Some(joined.chars().take(1_200).collect());
        }
    }
    None
}

/// Pure parser for one stdout JSON line from `claude --output-format stream-json --verbose --input-format stream-json`.
#[derive(Default)]
pub struct ClaudeStreamParser {
    pub session_id: Option<String>,
    pub text: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub streamed: bool,
    opened_tools: HashMap<String, OpenedClaudeTool>,
    opened_subagents: HashMap<String, OpenedClaudeSubagent>,
    thinking_bufs: HashMap<u64, String>,
}

fn summarize_thinking_target(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(|l| l.chars().take(80).collect())
        .unwrap_or_else(|| "Thinking".to_string())
}

impl ClaudeStreamParser {
    fn subagent_label(&self, parent_id: &str) -> String {
        self.opened_subagents
            .get(parent_id)
            .map(|s| s.name.clone())
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| format!("Subagent ({parent_id})"))
    }

    /// Returns `(events, edit_paths_started, terminal_outcome)` so checkpoints snapshot files pre-edit.
    pub fn read_line_with_edit_paths(
        &mut self,
        line: &str,
    ) -> (Vec<HarnessStreamEvent>, Vec<String>, Option<Result<(), String>>) {
        let Ok(msg) = serde_json::from_str::<Value>(line) else {
            return (Vec::new(), Vec::new(), None);
        };
        let mut events = Vec::new();
        let mut edit_paths = Vec::new();
        let parent_tool_id = msg
            .get("parent_tool_use_id")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty());
        let has_parent_tool = parent_tool_id.is_some();
        let kind = msg.get("type").and_then(Value::as_str).unwrap_or("");
        let subtype = msg.get("subtype").and_then(Value::as_str).unwrap_or("");
        let is_hook_system = kind == "system" && subtype.starts_with("hook_");

        if !has_parent_tool
            && !is_hook_system
            && let Some(sid) = msg.get("session_id").and_then(Value::as_str)
            && is_safe_id(sid)
            && self.session_id.as_deref() != Some(sid)
        {
            self.session_id = Some(sid.to_string());
            events.push(HarnessStreamEvent::ConversationId(sid.to_string()));
        }

        match kind {
            "stream_event" => {
                let ev_type = msg.pointer("/event/type").and_then(Value::as_str).unwrap_or("");
                let block_idx = msg.pointer("/event/index").and_then(Value::as_u64).unwrap_or(0);
                let delta_type = msg
                    .pointer("/event/delta/type")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let thinking_delta = msg
                    .pointer("/event/delta/thinking")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());
                let text_delta = msg
                    .pointer("/event/delta/text")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());

                if let Some(parent_id) = parent_tool_id {
                    // Emit subagent child streaming text/thinking as a visible subagent tool step
                    // without polluting the top-level reply (`self.text`) or hijacking `session_id`.
                    if let Some(th) = thinking_delta {
                        events.push(HarnessStreamEvent::ToolStep {
                            call_id: format!("sub-think-{parent_id}-{block_idx}"),
                            kind: HarnessToolKind::Agent,
                            verb: "Subagent".into(),
                            target: self.subagent_label(parent_id),
                            detail: Some(th.chars().take(1_200).collect()),
                            done: false,
                            failed: false,
                        });
                    } else if let Some(delta) = text_delta {
                        events.push(HarnessStreamEvent::ToolStep {
                            call_id: format!("sub-text-{parent_id}-{block_idx}"),
                            kind: HarnessToolKind::Agent,
                            verb: "Subagent".into(),
                            target: self.subagent_label(parent_id),
                            detail: Some(delta.chars().take(1_200).collect()),
                            done: false,
                            failed: false,
                        });
                    }
                    return (events, edit_paths, None);
                }

                if ev_type == "message_start" {
                    self.streamed = false;
                    self.thinking_bufs.clear();
                }
                if ev_type == "content_block_stop"
                    && let Some(buf) = self.thinking_bufs.remove(&block_idx)
                    && !buf.trim().is_empty()
                {
                    events.push(HarnessStreamEvent::ToolStep {
                        call_id: format!("claude-think-{block_idx}"),
                        kind: HarnessToolKind::Research,
                        verb: "Think".into(),
                        target: summarize_thinking_target(&buf),
                        detail: Some(buf.chars().take(1_200).collect()),
                        done: true,
                        failed: false,
                    });
                }
                if delta_type == "thinking_delta"
                    || thinking_delta.is_some()
                {
                    if let Some(th) = thinking_delta {
                        let buf = self.thinking_bufs.entry(block_idx).or_default();
                        buf.push_str(th);
                        events.push(HarnessStreamEvent::ToolStep {
                            call_id: format!("claude-think-{block_idx}"),
                            kind: HarnessToolKind::Research,
                            verb: "Think".into(),
                            target: summarize_thinking_target(buf),
                            detail: Some(buf.chars().take(1_200).collect()),
                            done: false,
                            failed: false,
                        });
                    }
                } else if let Some(delta) = text_delta {
                    self.streamed = true;
                    self.text.push_str(delta);
                    events.push(HarnessStreamEvent::TextDelta(delta.to_string()));
                }
            }
            "assistant" => {
                if let Some(blocks) = msg.pointer("/message/content").and_then(Value::as_array) {
                    for (idx, b) in blocks.iter().enumerate() {
                        let btype = b.get("type").and_then(Value::as_str).unwrap_or("");
                        if btype == "thinking" {
                            if let Some(th) = b
                                .get("thinking")
                                .or_else(|| b.get("text"))
                                .and_then(Value::as_str)
                                .filter(|s| !s.trim().is_empty())
                            {
                                let (call_id, tkind, verb, target) = if let Some(pid) = parent_tool_id {
                                    (
                                        format!("sub-think-{pid}-{idx}"),
                                        HarnessToolKind::Agent,
                                        "Subagent",
                                        self.subagent_label(pid),
                                    )
                                } else {
                                    (
                                        format!("claude-think-blk-{idx}"),
                                        HarnessToolKind::Research,
                                        "Think",
                                        summarize_thinking_target(th),
                                    )
                                };
                                events.push(HarnessStreamEvent::ToolStep {
                                    call_id,
                                    kind: tkind,
                                    verb: verb.to_string(),
                                    target,
                                    detail: Some(th.chars().take(1_200).collect()),
                                    done: true,
                                    failed: false,
                                });
                            }
                        } else if btype == "text" {
                            if let Some(t) = b.get("text").and_then(Value::as_str)
                                && !t.is_empty()
                            {
                                if let Some(pid) = parent_tool_id {
                                    events.push(HarnessStreamEvent::ToolStep {
                                        call_id: format!("sub-text-{pid}-{idx}"),
                                        kind: HarnessToolKind::Agent,
                                        verb: "Subagent".into(),
                                        target: self.subagent_label(pid),
                                        detail: Some(t.chars().take(1_200).collect()),
                                        done: true,
                                        failed: false,
                                    });
                                } else if !self.streamed {
                                    self.text.push_str(t);
                                    events.push(HarnessStreamEvent::TextDelta(t.to_string()));
                                }
                            }
                        } else if btype == "tool_use" {
                            let id = b
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("tool")
                                .to_string();
                            let name = b.get("name").and_then(Value::as_str).unwrap_or("tool");
                            let input = b.get("input");
                            if matches!(name, "Task" | "Agent") {
                                let desc = input
                                    .and_then(|i| {
                                        i.get("description").or_else(|| i.get("subagent_type"))
                                    })
                                    .and_then(Value::as_str)
                                    .unwrap_or("Subagent")
                                    .to_string();
                                let tname = input
                                    .and_then(|i| i.get("subagent_type"))
                                    .and_then(Value::as_str)
                                    .unwrap_or("agent")
                                    .to_string();
                                self.opened_subagents.insert(
                                    id.clone(),
                                    OpenedClaudeSubagent {
                                        name: desc.clone(),
                                        type_name: tname.clone(),
                                        brief: desc.clone(),
                                    },
                                );
                                events.push(HarnessStreamEvent::Subagent(HarnessSubagentEvent {
                                    id,
                                    name: desc.clone(),
                                    type_name: tname,
                                    brief: desc,
                                    done: false,
                                    failed: false,
                                }));
                            } else {
                                let explain = super::extract_explain_tool_payload_json(name, input);
                                let (tkind, verb, target, edit_path_opt, init_detail, explain_detail) =
                                    if let Some((ex_title, ex_json)) = explain {
                                        (
                                            HarnessToolKind::Other,
                                            "explain".to_string(),
                                            ex_title,
                                            None,
                                            Some(ex_json.clone()),
                                            Some(ex_json),
                                        )
                                    } else {
                                        let (tkind, verb) = claude_tool_kind_and_verb(name);
                                        let ep = if tkind == HarnessToolKind::Edit {
                                            extract_edit_path(input)
                                        } else {
                                            None
                                        };
                                        if let Some(ref p) = ep {
                                            edit_paths.push(p.clone());
                                            events.push(HarnessStreamEvent::FileWrite {
                                                path: p.clone(),
                                                done: false,
                                                failed: false,
                                            });
                                        }
                                        let target = tool_target_from_params(name, input);
                                        (tkind, verb.to_string(), target, ep, None, None)
                                    };
                                self.opened_tools.insert(
                                    id.clone(),
                                    OpenedClaudeTool {
                                        kind: tkind.clone(),
                                        verb: verb.clone(),
                                        target: target.clone(),
                                        edit_path: edit_path_opt,
                                        explain_detail,
                                    },
                                );
                                events.push(HarnessStreamEvent::ToolStep {
                                    call_id: id,
                                    kind: tkind,
                                    verb,
                                    target,
                                    detail: init_detail,
                                    done: false,
                                    failed: false,
                                });
                            }
                        }
                    }
                }
                if !has_parent_tool {
                    self.streamed = false;
                }
            }
            "user" => {
                if let Some(blocks) = msg.pointer("/message/content").and_then(Value::as_array) {
                    for b in blocks {
                        if b.get("type").and_then(Value::as_str) != Some("tool_result") {
                            continue;
                        }
                        let tool_use_id = b
                            .get("tool_use_id")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        if tool_use_id.is_empty() {
                            continue;
                        }
                        let is_error = b.get("is_error").and_then(Value::as_bool).unwrap_or(false);
                        let detail = extract_tool_result_detail(b.get("content"));
                        if let Some(sub) = self.opened_subagents.remove(tool_use_id) {
                            events.push(HarnessStreamEvent::Subagent(HarnessSubagentEvent {
                                id: tool_use_id.to_string(),
                                name: sub.name,
                                type_name: sub.type_name,
                                brief: sub.brief,
                                done: true,
                                failed: is_error,
                            }));
                        } else if let Some(tool) = self.opened_tools.remove(tool_use_id) {
                            if let Some(ep) = tool.edit_path {
                                events.push(HarnessStreamEvent::FileWrite {
                                    path: ep,
                                    done: true,
                                    failed: is_error,
                                });
                            }
                            events.push(HarnessStreamEvent::ToolStep {
                                call_id: tool_use_id.to_string(),
                                kind: tool.kind,
                                verb: tool.verb,
                                target: tool.target,
                                detail: tool.explain_detail.or(detail),
                                done: true,
                                failed: is_error,
                            });
                        }
                    }
                }
            }
            "result" => {
                if let Some(usage) = msg.get("usage") {
                    self.input_tokens = usage
                        .get("input_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    self.output_tokens = usage
                        .get("output_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    let cache_read = usage
                        .get("cache_read_input_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    let cache_creation = usage
                        .get("cache_creation_input_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    let ctx = self.input_tokens + cache_read + cache_creation;
                    events.push(HarnessStreamEvent::Metrics {
                        input_tokens: self.input_tokens,
                        output_tokens: self.output_tokens,
                        context_used: (ctx > 0).then_some(ctx),
                    });
                }
                let errors_text = msg
                    .get("errors")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .collect::<Vec<_>>()
                            .join("; ")
                    })
                    .filter(|s| !s.is_empty());
                let bad_subtype = !subtype.is_empty() && subtype != "success";
                let is_err = msg.get("is_error").and_then(Value::as_bool).unwrap_or(false)
                    || bad_subtype
                    || errors_text.is_some();
                if is_err {
                    let err = errors_text
                        .or_else(|| {
                            msg.get("result")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(String::from)
                        })
                        .unwrap_or_else(|| {
                            if bad_subtype {
                                format!("Claude stopped ({subtype}).")
                            } else {
                                "Claude could not answer.".to_string()
                            }
                        });
                    return (events, edit_paths, Some(Err(err)));
                }
                if self.text.is_empty()
                    && let Some(r) = msg.get("result").and_then(Value::as_str)
                    && !r.trim().is_empty()
                {
                    self.text.push_str(r);
                    events.push(HarnessStreamEvent::TextDelta(r.to_string()));
                }
                return (events, edit_paths, Some(Ok(())));
            }
            _ => {}
        }
        (events, edit_paths, None)
    }

    pub fn read_line(&mut self, line: &str) -> (Vec<HarnessStreamEvent>, Option<Result<(), String>>) {
        let (events, _, outcome) = self.read_line_with_edit_paths(line);
        (events, outcome)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emits_file_write_on_claude_edit_tool_use_and_result() {
        let mut p = ClaudeStreamParser::default();
        let use_line = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"tu1","name":"Edit","input":{"file_path":"src/lib.rs","old_string":"a","new_string":"b"}}]}}"#;
        let (evs1, _) = p.read_line(use_line);
        assert!(evs1.iter().any(|e| matches!(
            e,
            HarnessStreamEvent::FileWrite { path, done: false, failed: false } if path == "src/lib.rs"
        )));
        let res_line = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tu1","content":"ok","is_error":false}]}}"#;
        let (evs2, _) = p.read_line(res_line);
        assert!(evs2.iter().any(|e| matches!(
            e,
            HarnessStreamEvent::FileWrite { path, done: true, failed: false } if path == "src/lib.rs"
        )));
    }
}
