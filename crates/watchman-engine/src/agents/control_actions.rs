//! Lead Agent Control CLI action handlers extracted from `control.rs` to keep host transport
//! decoupled from owner cards, resource/reaper tools, on-demand research, and roadmap management.

#![deny(unsafe_code)]

use serde_json::{Value, json};

use super::control::{
    CONTROL_ACTIONS, LeadControlGrant, resolve_watchman_control_cli_path, submit_orch_run_action,
};
use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

/// Extracts `(question, detail)` for `control owner_ask`, accepting `question` plus common
/// Lead aliases (`title`, `message`, `prompt`, `text`) so escalations succeed on the first try.
/// Topic: orchestration control
pub(crate) fn extract_owner_ask_fields(input: &Value) -> Result<(String, String), String> {
    let question = ["question", "title", "message", "prompt", "text"]
        .iter()
        .find_map(|k| {
            input
                .get(*k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .ok_or_else(|| {
            "owner_ask requires a non-empty `question` (or `title`/`message`).".to_string()
        })?
        .to_string();
    let detail = ["detail", "body", "context", "description"]
        .iter()
        .find_map(|k| {
            input
                .get(*k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("")
        .to_string();
    Ok((question, detail))
}

/// Executes on-demand `roadmap` control actions (`list` or `add`) strictly against `<cwd>/docs/ROADMAP.md`.
/// Topic: orchestration control
pub(crate) fn handle_control_roadmap_action(cwd: &str, input: &Value) -> Result<Value, String> {
    let op = input
        .get("op")
        .or_else(|| input.get("action"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("list")
        .to_ascii_lowercase();
    let roadmap_path = std::path::Path::new(cwd).join("docs").join("ROADMAP.md");
    let existing = std::fs::read_to_string(&roadmap_path).unwrap_or_default();
    let milestones: Vec<String> = existing
        .lines()
        .filter(|l| l.trim_start().starts_with("## "))
        .map(|l| l.trim().to_string())
        .collect();
    if op == "list" || op == "read" || op == "get" {
        return Ok(json!({
            "path": roadmap_path.to_string_lossy(),
            "exists": roadmap_path.is_file(),
            "milestones": milestones,
            "content": existing,
        }));
    }
    if op == "add" || op == "append" {
        let title = input
            .get("title")
            .or_else(|| input.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "roadmap add requires a non-empty `title`.".to_string())?;
        let next_num = milestones.len() + 1;
        let id = input
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("m{next_num}"));
        let summary = input
            .get("summary")
            .or_else(|| input.get("description"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let items: Vec<String> = input
            .get("items")
            .or_else(|| input.get("tasks"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default();
        if let Some(parent) = roadmap_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed creating docs directory: {e}"))?;
        }
        let mut out = if existing.trim().is_empty() {
            "# Roadmap\n\n## Index\n".to_string()
        } else if existing.ends_with('\n') {
            existing
        } else {
            format!("{existing}\n")
        };
        out.push_str(&format!("\n## {id}: {title}\n"));
        if !summary.is_empty() {
            out.push_str(&format!("{summary}\n"));
        }
        for item in &items {
            out.push_str(&format!("- [ ] {item}\n"));
        }
        std::fs::write(&roadmap_path, out)
            .map_err(|e| format!("Failed writing docs/ROADMAP.md: {e}"))?;
        return Ok(json!({
            "added": true,
            "id": id,
            "title": title,
            "itemsCount": items.len(),
            "path": roadmap_path.to_string_lossy(),
        }));
    }
    Err(format!(
        "Unsupported roadmap op `{op}`. Use `list` or `add`."
    ))
}

/// Runs on-demand proven web/technical research directly via Inmem's owner research endpoint.
/// Topic: orchestration control
fn handle_control_research_action(cwd: &str, input: &Value) -> Result<Value, String> {
    let question = ["question", "query", "prompt", "topic"]
        .iter()
        .find_map(|k| {
            input
                .get(*k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .ok_or_else(|| "research requires a non-empty `question` (or `query`).".to_string())?;
    let res = super::orchestrator::proxy_research_with_proof(cwd, question)?;
    Ok(json!({
        "question": question,
        "proven": res.has_proven_findings(),
        "findingsCount": res.findings_count,
        "sourcesCount": res.sources_count,
        "filed": res.filed,
        "viaProxy": res.via_proxy,
        "markdown": res.markdown,
    }))
}

/// Dispatches an authenticated Lead control CLI action (`owner_ask`, `research`, `roadmap`, `resume`, etc.).
/// Topic: orchestration control
pub(crate) fn dispatch_control_action(
    grant: &LeadControlGrant,
    action: &str,
    request_id: &str,
    input: Value,
) -> Result<Value, String> {
    if !CONTROL_ACTIONS.contains(&action) {
        return Err(format!("Unknown control action `{action}`."));
    }
    match action {
        "owner_ask" => {
            let (question, detail) = extract_owner_ask_fields(&input)?;
            let choices: Vec<Value> = input
                .get("choices")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(|label| json!({ "label": label, "description": "" }))
                        .collect()
                })
                .unwrap_or_default();
            // Use centralized fast HTTP timeout from `memory_engine::config`.
            let client =
                client_with_timeout(crate::memory_engine::config::control_http_fast_timeout_ms());
            let tok = read_owner_token();
            let mut body = json!({
                "title": question.chars().take(200).collect::<String>(),
                "detail": if detail.is_empty() {
                    format!("project: {}\nrun: {}", grant.cwd, grant.run_id)
                } else {
                    format!("project: {}\nrun: {}\n{detail}", grant.cwd, grant.run_id)
                },
                "severity": 3,
                "source": "orchestration",
                "project": grant.cwd,
                "cwd": grant.cwd,
                "session_id": grant.session_id,
                "dedup_key": format!("orch-ask:{}:{request_id}", grant.run_id),
            });
            if !choices.is_empty() {
                body["questions"] = json!([{ "question": question, "options": choices }]);
            }
            let ans = post_json(&client, &engine_api::owner::enqueue(), body, tok.as_deref())?;
            let token = ans
                .get("token")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Engine did not issue an owner card token.".to_string())?;
            Ok(json!({ "token": token }))
        }
        "owner_wait" => {
            let token = input
                .get("token")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "owner_wait requires `token`.".to_string())?;
            // Use centralized long-poll hold/max/margin constants from `memory_engine::config`.
            let timeout_s = input
                .get("timeoutSeconds")
                .or_else(|| input.get("timeout_seconds"))
                .and_then(Value::as_u64)
                .unwrap_or(crate::memory_engine::config::DEFAULT_ORCH_LONG_POLL_HOLD_S)
                .clamp(1, crate::memory_engine::config::DEFAULT_ORCH_LONG_POLL_MAX_S);
            let client = client_with_timeout(
                (timeout_s + crate::memory_engine::config::DEFAULT_CONTROL_WAIT_MARGIN_S) * 1_000,
            );
            let tok = read_owner_token();
            get_json(
                &client,
                &engine_api::owner::wait(token, timeout_s),
                tok.as_deref(),
            )
        }
        "jobs" => {
            let res = crate::resources::sample_system_resources();
            Ok(json!({
                "cpuPercent": res.cpu_percent,
                "memoryPercent": res.memory_percent,
                "freeMemoryBytes": res.free_memory_bytes,
                "totalMemoryBytes": res.total_memory_bytes,
                "running": [],
                "queued": [],
                "zombies": []
            }))
        }
        "kill_job" => {
            if let Some(pid) = input.get("pid").and_then(Value::as_u64)
                && pid > 0
            {
                crate::harness::runner::kill_process_tree(pid as u32);
                return Ok(json!({ "killed": true, "pid": pid }));
            }
            Ok(json!({ "killed": false }))
        }
        "reap_zombies" => {
            let reaped = crate::app::reaper::reap_registered_children();
            Ok(json!({ "reaped": reaped }))
        }
        "research" => handle_control_research_action(&grant.cwd, &input),
        "roadmap" => handle_control_roadmap_action(&grant.cwd, &input),
        "resume" => {
            // B7 (`engineOrchestrator.ts:1312-1320`): route `resume` to `POST /runs/{id}/resume`
            // with full `HostBody` fields so `inmem` never rejects with HTTP 422.
            let client =
                client_with_timeout(crate::memory_engine::config::control_http_resume_timeout_ms());
            let tok = read_owner_token();
            let cli_cmd = resolve_watchman_control_cli_path()
                .map(|p| super::orch_parity::format_orch_control_cli(&p))
                .unwrap_or_else(|| "watchman-cli control".to_string());
            let mut body = json!({
                "cwd": grant.cwd,
                "host_id": format!("watchman-cli-{}", grant.session_id),
                "lead_session_id": grant.session_id,
                "lead_cwd": grant.cwd,
                "lead_checkout_cwd": grant.cwd,
                "lead_busy": false,
                "busy_sessions": [],
                "catalog": [],
                "cli": cli_cmd,
                "max_workers": crate::orch_max_workers_cap(),
            });
            if let Some(in_obj) = input.as_object()
                && let Some(b_obj) = body.as_object_mut()
            {
                for (k, v) in in_obj {
                    b_obj.insert(k.clone(), v.clone());
                }
            }
            post_json(
                &client,
                &engine_api::orch::run_resume(&grant.run_id),
                body,
                tok.as_deref(),
            )
        }
        _ => {
            let body = json!({
                "action": action,
                "request_id": request_id,
                "input": input,
                "cwd": grant.cwd,
            });
            submit_orch_run_action(&grant.run_id, &grant.run_token, body)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies `handle_control_research_action` validates non-empty queries and `handle_control_roadmap_action`
    /// rejects unsupported ops while allowing `list`.
    /// Topic: tests
    #[test]
    fn validates_research_and_roadmap_control_inputs() {
        assert!(handle_control_research_action(".", &json!({})).is_err());
        assert!(handle_control_roadmap_action(".", &json!({ "op": "delete_all" })).is_err());
        let listed = handle_control_roadmap_action(".", &json!({ "op": "list" }))
            .expect("list returns json");
        assert!(listed.get("milestones").is_some());
    }
}
