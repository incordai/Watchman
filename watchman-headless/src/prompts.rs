// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Topic: Watchman general-purpose orchestration prompts and verdict parser
//!
//! General engineering prompts for Watchman's worker, cold independent auditor,
//! and surgical remediation passes. Contains zero task-specific logic.

use serde::{Deserialize, Serialize};

/// Parsed structured verdict emitted by Watchman's cold independent auditor.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AuditVerdict {
    pub verdict: String,
    pub issues: Vec<String>,
    pub source: String,
    pub parsed_cleanly: bool,
}

/// Build the compact-JSON Watchman worker prompt (with live connectors and optional prior handoff).
pub fn build_worker_prompt(
    instruction: &str,
    active_connectors: &[String],
    prior_handoff: Option<&str>,
) -> String {
    let mut envelope = serde_json::json!({
        "v": 1,
        "channel": "watchman_worker",
        "connectors": active_connectors,
        "rules": [
            "inspect_repo_and_tools_first",
            "satisfy_all_requirements",
            "verify_end_to_end_including_metadata",
            "leave_no_scratch_or_leaks"
        ]
    });
    if let Some(h) = prior_handoff.map(str::trim).filter(|s| !s.is_empty()) {
        let clipped: String = h.chars().take(1500).collect();
        envelope["prior_handoff"] = serde_json::Value::String(clipped);
    }
    format!("{envelope}\n\nTASK:\n{instruction}")
}

/// Build the cold read-only independent auditor prompt with compact JSON envelope + optional `insi` JSON.
pub fn build_auditor_prompt(instruction: &str, insi_summary: &str) -> String {
    let insi_val = if insi_summary.trim().is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_str::<serde_json::Value>(insi_summary).unwrap_or_else(|_| {
            serde_json::Value::String(insi_summary.chars().take(4000).collect())
        })
    };
    let envelope = serde_json::json!({
        "v": 1,
        "channel": "watchman_auditor",
        "mode": "read_only_no_edits",
        "verify": ["files", "generated_artifacts", "structured_metadata", "non_destructive_checks"],
        "insi": insi_val,
        "reply_schema": {"verdict": "PASS|FAIL", "issues": ["concise reproducible issue"]}
    });
    format!(
        "{envelope}\n\nTASK:\n{instruction}\n\nOutput ONLY the final JSON verdict on your last line."
    )
}

/// Build the compact-JSON surgical remediation prompt when the auditor or `insi` finds concrete issues.
pub fn build_remediation_prompt(instruction: &str, issues: &[String]) -> String {
    let items: Vec<String> = if issues.is_empty() {
        vec!["Fix the verified failure reported by Watchman.".to_string()]
    } else {
        issues.to_vec()
    };
    let envelope = serde_json::json!({
        "v": 1,
        "channel": "watchman_remediation",
        "action": "surgical_fix_preserve_passing_and_reverify",
        "issues": items
    });
    format!("{envelope}\n\nORIGINAL_TASK:\n{instruction}")
}

/// Extract plain assistant text from stream-json JSONL logs (agy/claude/codex) or raw text.
pub fn extract_text_from_stream(stream_content: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for line in stream_content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
            // Antigravity / Claude stream-json assistant messages
            if let Some(msg) = val.get("message").and_then(|m| m.get("content")) {
                if let Some(arr) = msg.as_array() {
                    for block in arr {
                        if let Some(t) = block.get("text").and_then(|v| v.as_str()) {
                            parts.push(t.to_string());
                        }
                    }
                } else if let Some(s) = msg.as_str() {
                    parts.push(s.to_string());
                }
            }
            if let Some(result_val) = val.get("result") {
                if let Some(s) = result_val.as_str() {
                    parts.push(s.to_string());
                } else if let Some(resp) = result_val.get("response").and_then(|v| v.as_str()) {
                    // Antigravity (`agy >= 1.5`) stream-json final response object
                    parts.push(resp.to_string());
                }
            }
            if let Some(su) = val.get("step_update") {
                if let Some(t) = su
                    .get("text")
                    .or_else(|| su.get("message"))
                    .and_then(|v| v.as_str())
                {
                    parts.push(t.to_string());
                }
            }
            if let Some(item_text) = val
                .get("item")
                .and_then(|it| it.get("text"))
                .and_then(|v| v.as_str())
            {
                parts.push(item_text.to_string());
            }
            if let Some(text) = val.get("text").and_then(|v| v.as_str()) {
                parts.push(text.to_string());
            }
            if let Some(delta) = val
                .get("delta")
                .and_then(|d| d.get("text"))
                .and_then(|v| v.as_str())
            {
                parts.push(delta.to_string());
            }
        } else {
            parts.push(trimmed.to_string());
        }
    }
    parts.join("\n")
}

/// Parse the last `{"verdict": "PASS"|"FAIL", "issues": [...]}` JSON object from auditor text.
pub fn extract_audit_verdict(text: &str) -> AuditVerdict {
    // Scan candidate JSON slices from the end so the final verdict wins.
    let bytes = text.as_bytes();
    let mut end_positions: Vec<usize> = bytes
        .iter()
        .enumerate()
        .filter_map(|(i, &b)| (b == b'}').then_some(i))
        .collect();
    end_positions.reverse();

    for end in end_positions {
        let mut depth = 0i32;
        let mut start_opt = None;
        for i in (0..=end).rev() {
            match bytes[i] {
                b'}' => depth += 1,
                b'{' => {
                    depth -= 1;
                    if depth == 0 {
                        start_opt = Some(i);
                        break;
                    }
                }
                _ => {}
            }
        }
        if let Some(start) = start_opt {
            let slice = &text[start..=end];
            if !slice.contains("\"verdict\"") {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(slice) {
                if let Some(verdict_str) = val.get("verdict").and_then(|v| v.as_str()) {
                    let upper = verdict_str.trim().to_uppercase();
                    if upper == "PASS" || upper == "FAIL" {
                        let issues = val
                            .get("issues")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|item| {
                                        item.as_str()
                                            .map(ToString::to_string)
                                            .or_else(|| Some(item.to_string()))
                                    })
                                    .filter(|s| !s.trim().is_empty())
                                    .collect::<Vec<_>>()
                            })
                            .unwrap_or_default();
                        return AuditVerdict {
                            verdict: upper,
                            issues,
                            source: "auditor_json".to_string(),
                            parsed_cleanly: true,
                        };
                    }
                }
            }
        }
    }

    AuditVerdict {
        verdict: "UNKNOWN".to_string(),
        issues: Vec::new(),
        source: "unparsed".to_string(),
        parsed_cleanly: false,
    }
}
