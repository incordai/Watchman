//! Harness domain: local CLI spawning, live stream parsers (`agy`, `claude`, `codex`,
//! ACP JSON-RPC for `cursor`/`hermes`/`fx`/`grok`/`copilot`/`incode`, Pi/OMP NDJSON RPC,
//! local Incord Mini SSE), checkpoint integration, and `inmem` `run/begin` + `run/close` hooks.

#![deny(unsafe_code)]

pub mod protocol_acp;
pub mod protocol_agy;
pub mod protocol_claude;
pub mod protocol_codex;
pub mod protocol_local;
pub mod protocol_opencode;
pub mod protocol_pi;
pub mod runner;

pub use protocol_acp::{acp_args_for_harness, parse_acp_update_events};
pub use protocol_agy::AgyStreamParser;
pub use protocol_claude::ClaudeStreamParser;
pub use protocol_local::{
    LOCAL_MAX_ROUNDS, LOCAL_TIMEOUT_MS, generate_local_session_title, run_local_text_prompt,
};
pub use protocol_opencode::{
    HarnessHttpResponse, OpenCodeTextTracker, assert_opencode_loopback, opencode_http,
    parse_opencode_sse_event, read_opencode_sse_stream, run_opencode_turn,
};
pub use protocol_pi::parse_pi_rpc_line;
pub use runner::*;

/// Returns true when a CLI agent error means the resumed provider conversation/session/thread ID
/// no longer exists on the provider side (e.g. Antigravity `conversation "..." not found`, Claude
/// `no conversation found`, Codex `thread "..." not found`) so Watchman must drop the stale
/// `provider_session_id` and retry fresh with Incord's `<incord_memory>` session packet.
/// Topic: harness recovery
pub fn is_stale_provider_conversation_error(err: &str) -> bool {
    let low = err.to_ascii_lowercase();
    let has_missing = low.contains("not found")
        || low.contains("does not exist")
        || low.contains("unknown conversation")
        || low.contains("unknown session")
        || low.contains("unknown thread")
        || low.contains("invalid conversation")
        || low.contains("invalid session")
        || low.contains("no conversation found")
        || low.contains("no thread found")
        || low.contains("could not find session")
        || low.contains("could not find conversation");
    if !has_missing {
        return false;
    }
    low.contains("conversation")
        || low.contains("session")
        || low.contains("thread")
}

const EXPLAIN_MAX_SENTENCES: usize = 12;
const EXPLAIN_MAX_CHARS: usize = 300;

fn cap_explain_str(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= EXPLAIN_MAX_CHARS {
        return trimmed.to_string();
    }
    let prefix: String = trimmed.chars().take(EXPLAIN_MAX_CHARS - 1).collect();
    format!("{}…", prefix.trim_end())
}

/// Exact 1:1 `explainTool.ts::isExplainTool`: strictly allows only Watchman/memory explain
/// tool names and rejects unrelated MCP servers like `mcp__other__explain`.
pub fn is_memory_explain_tool_name(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    matches!(
        low.as_str(),
        "explain"
            | "explain_deck"
            | "mcp__memory__explain"
            | "mcp__memory__explain_deck"
            | "mcp_memory_explain"
            | "mcp_memory_explain_deck"
            | "memory:explain"
            | "memory/explain"
            | "memory.explain"
            | "memory_explain"
            | "memory:explain_deck"
            | "memory/explain_deck"
            | "memory.explain_deck"
            | "memory_explain_deck"
    )
}

fn is_incord_call_tool_name(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    matches!(
        low.as_str(),
        "incord_call"
            | "mcp__memory__incord_call"
            | "mcp_memory_incord_call"
            | "memory:incord_call"
            | "memory/incord_call"
            | "memory.incord_call"
            | "memory_incord_call"
    )
}

fn as_json_object(val: &serde_json::Value) -> Option<serde_json::Value> {
    match val {
        serde_json::Value::String(s) => {
            let parsed = serde_json::from_str::<serde_json::Value>(s).ok()?;
            parsed.is_object().then_some(parsed)
        }
        v if v.is_object() => Some(v.clone()),
        _ => None,
    }
}

/// Exact 1:1 `explainTool.ts::explainFromTool(name, input)`:
/// Returns `Some((title, normalized_json))` when a harness tool call invokes Watchman's
/// `memory.explain` tool (directly, via Antigravity `call_mcp_tool`, or via `incord_call`).
pub fn extract_explain_tool_payload_json(
    name: &str,
    input: Option<&serde_json::Value>,
) -> Option<(String, String)> {
    let raw_input = input?;
    let mut args = as_json_object(raw_input)?;
    let trimmed = name.trim();
    if trimmed.eq_ignore_ascii_case("call_mcp_tool") {
        let server = args
            .get("ServerName")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        let tool_name = args
            .get("ToolName")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        if server != "memory" || !is_memory_explain_tool_name(tool_name) {
            return None;
        }
        args = as_json_object(args.get("Arguments")?)?;
    } else if is_incord_call_tool_name(trimmed) {
        let inner = args
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim();
        if !is_memory_explain_tool_name(inner) {
            return None;
        }
        args = as_json_object(args.get("arguments")?)?;
    } else if !is_memory_explain_tool_name(trimmed) {
        return None;
    }

    let sentences: Vec<String> = match args.get("sentences") {
        Some(serde_json::Value::Array(arr)) => arr
            .iter()
            .filter_map(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .take(EXPLAIN_MAX_SENTENCES)
            .map(cap_explain_str)
            .collect(),
        Some(serde_json::Value::String(s)) => s
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .take(EXPLAIN_MAX_SENTENCES)
            .map(cap_explain_str)
            .collect(),
        _ => Vec::new(),
    };
    if sentences.is_empty() {
        return None;
    }
    let title = args
        .get("title")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(cap_explain_str)
        .unwrap_or_else(|| "Interactive Explanation".to_string());
    let payload = serde_json::json!({
        "title": title,
        "sentences": sentences,
    });
    Some((title, payload.to_string()))
}

#[cfg(test)]
mod explain_bridge_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_all_memory_explain_variants_and_rejects_other_servers() {
        assert!(!is_memory_explain_tool_name("mcp__other__explain"));
        assert!(!is_memory_explain_tool_name("mcp__other__explain_deck"));
        for name in [
            "explain",
            "mcp__memory__explain",
            "memory:explain",
            "memory/explain",
            "memory.explain",
            "memory_explain",
            "mcp_memory_explain",
        ] {
            let (title, raw) = extract_explain_tool_payload_json(
                name,
                Some(&json!({"title": "DNS", "sentences": ["Step 1", "Step 2"]})),
            )
            .expect(name);
            assert_eq!(title, "DNS");
            assert!(raw.contains("Step 1"));
        }
        assert!(
            extract_explain_tool_payload_json(
                "mcp__other__explain",
                Some(&json!({"sentences": ["Blocked"]})),
            )
            .is_none()
        );
        let (t_agy, _) = extract_explain_tool_payload_json(
            "call_mcp_tool",
            Some(&json!({
                "ServerName": "memory",
                "ToolName": "explain",
                "Arguments": {"title": "Agy", "sentences": "One\nTwo"}
            })),
        )
        .expect("agy");
        assert_eq!(t_agy, "Agy");
        assert!(
            extract_explain_tool_payload_json(
                "call_mcp_tool",
                Some(&json!({
                    "ServerName": "other",
                    "ToolName": "explain",
                    "Arguments": {"sentences": ["No"]}
                })),
            )
            .is_none()
        );
        let (_, bridge_json) = extract_explain_tool_payload_json(
            "mcp__memory__incord_call",
            Some(&json!({
                "name": "memory.explain",
                "arguments": {"sentences": (0..20).map(|i| format!("S{i}")).collect::<Vec<_>>()}
            })),
        )
        .expect("bridge");
        let parsed: serde_json::Value = serde_json::from_str(&bridge_json).unwrap();
        assert_eq!(parsed["sentences"].as_array().unwrap().len(), 12);
    }

    /// Verifies stale provider conversation detection matches Antigravity/Claude/Codex/OpenCode
    /// missing-conversation errors without false positives on file/auth/rate-limit errors.
    /// Topic: tests
    #[test]
    fn detects_stale_provider_conversation_errors_across_clis() {
        assert!(is_stale_provider_conversation_error(
            r#"Antigravity: conversation "604fed1f-f36b-49b7-afe8-375928d76419" not found"#
        ));
        assert!(is_stale_provider_conversation_error(
            "Claude: no conversation found with session ID abc-123"
        ));
        assert!(is_stale_provider_conversation_error(
            "Codex: thread \"thr_99\" not found"
        ));
        assert!(is_stale_provider_conversation_error(
            "OpenCode: session does not exist"
        ));
        assert!(!is_stale_provider_conversation_error(
            "No such file or directory: foo.rs not found"
        ));
        assert!(!is_stale_provider_conversation_error(
            "HTTP 429 rate limit exceeded"
        ));
    }
}
