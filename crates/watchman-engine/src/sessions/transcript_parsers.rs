//! Per-CLI transcript event normalizers for `opencode`, `pi`, and `acp`
//! (pure-Rust counterpart to `sessions/session_events_{opencode,pi,acp}.rs`).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NormalizedTurnEvent {
    pub harness: String,
    pub role: String,
    pub kind: String,
    pub text: String,
}

/// Normalizes one JSONL event from `opencode` (`part.type`: `text` | `tool` | `reasoning`).
pub fn parse_opencode_event(line: &str) -> Option<NormalizedTurnEvent> {
    let v: Value = serde_json::from_str(line).ok()?;
    let part = v.get("part")?;
    let ptype = part.get("type").and_then(Value::as_str).unwrap_or("");
    let text = part
        .get("text")
        .or_else(|| part.get("tool"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if text.trim().is_empty() {
        return None;
    }
    let kind = match ptype {
        "tool" => "tool",
        "reasoning" => "thought",
        _ => "text",
    };
    Some(NormalizedTurnEvent {
        harness: "opencode".into(),
        role: "assistant".into(),
        kind: kind.into(),
        text,
    })
}

/// Normalizes one JSONL event from `pi` (`type`: `message` | `tool_call` | `tool_result`).
pub fn parse_pi_event(line: &str) -> Option<NormalizedTurnEvent> {
    let v: Value = serde_json::from_str(line).ok()?;
    let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
    let role = v.get("role").and_then(Value::as_str).unwrap_or("assistant");
    let text = v
        .get("text")
        .or_else(|| v.get("content"))
        .or_else(|| v.get("name"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if text.trim().is_empty() {
        return None;
    }
    let norm_kind = if kind.contains("tool") { "tool" } else { "text" };
    Some(NormalizedTurnEvent {
        harness: "pi".into(),
        role: role.into(),
        kind: norm_kind.into(),
        text,
    })
}

/// Normalizes one JSON-RPC ACP `session/update` notification (`agent_message_chunk`, `tool_call`).
pub fn parse_acp_event(line: &str) -> Option<NormalizedTurnEvent> {
    let v: Value = serde_json::from_str(line).ok()?;
    let update = v.pointer("/params/update")?;
    let utype = update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or("");
    let (kind, text) = match utype {
        "agent_message_chunk" | "user_message_chunk" => (
            "text",
            update
                .pointer("/content/text")
                .and_then(Value::as_str)
                .unwrap_or(""),
        ),
        "tool_call" | "tool_call_update" => (
            "tool",
            update.get("title").and_then(Value::as_str).unwrap_or(""),
        ),
        _ => return None,
    };
    if text.trim().is_empty() {
        return None;
    }
    Some(NormalizedTurnEvent {
        harness: "acp".into(),
        role: if utype == "user_message_chunk" {
            "user".into()
        } else {
            "assistant".into()
        },
        kind: kind.into(),
        text: text.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_opencode_pi_and_acp_events() {
        let oc = parse_opencode_event(r#"{"part":{"type":"text","text":"hi"}}"#).unwrap();
        assert_eq!(oc.harness, "opencode");
        assert_eq!(oc.text, "hi");

        let pi = parse_pi_event(r#"{"type":"tool_call","name":"read_file"}"#).unwrap();
        assert_eq!(pi.kind, "tool");
        assert_eq!(pi.text, "read_file");

        let acp = parse_acp_event(
            r#"{"params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"text":"done"}}}}"#,
        )
        .unwrap();
        assert_eq!(acp.role, "assistant");
        assert_eq!(acp.text, "done");
    }
}
