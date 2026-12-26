//! Live agents & Orchestrator run controls against `inmem` (`engine_api::agents`, `engine_api::orch`).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveAgentEntry {
    pub id: String,
    pub name: String,
    pub harness: String,
    pub cwd: String,
    pub status: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrchRun {
    pub id: String,
    pub title: String,
    pub status: String,
    pub cwd: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrchProposal {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub status: String,
}

/// Validates an orchestration run id matching `src-tauri/src/agents/orch_runs.rs`.
pub fn validate_orch_run_id(id: &str) -> Result<&str, String> {
    let valid = !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if valid {
        Ok(id)
    } else {
        Err("Not an orchestration run id".into())
    }
}

/// Validates an orchestration run token (64 hex chars, matching `orch_runs.rs`).
pub fn validate_orch_run_token(token: &str) -> Result<&str, String> {
    if token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(token)
    } else {
        Err("Not an orchestration run token".into())
    }
}

/// Fetches live running agents from `GET /agents/live`.
pub fn fetch_agents_live() -> Result<Vec<LiveAgentEntry>, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::agents::live(), tok.as_deref())?;
    let arr = v
        .get("agents")
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let mut out = Vec::new();
    if let Some(items) = arr {
        for item in items {
            let id = item
                .get("id")
                .or_else(|| item.get("session_id"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if id.is_empty() {
                continue;
            }
            out.push(LiveAgentEntry {
                id,
                name: item
                    .get("name")
                    .or_else(|| item.get("title"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                harness: item
                    .get("harness")
                    .or_else(|| item.get("agent"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                cwd: item.get("cwd").and_then(Value::as_str).unwrap_or("").to_string(),
                status: item
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("running")
                    .to_string(),
            });
        }
    }
    Ok(out)
}

fn parse_orch_runs_value(v: &Value, cwd: &str) -> Vec<OrchRun> {
    let arr = v
        .get("runs")
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let mut out = Vec::new();
    if let Some(items) = arr {
        for item in items {
            let id = item
                .get("run_id")
                .or_else(|| item.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if id.is_empty() {
                continue;
            }
            out.push(OrchRun {
                id,
                title: item
                    .get("title")
                    .or_else(|| item.get("goal"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                status: item
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                cwd: item.get("cwd").and_then(Value::as_str).unwrap_or(cwd).to_string(),
            });
        }
    }
    out
}

/// Lists orchestration runs for `cwd` (`GET /orch/runs?cwd=...`).
pub fn fetch_orch_runs(cwd: &str) -> Result<Vec<OrchRun>, String> {
    if cwd.trim().is_empty() {
        return Ok(Vec::new());
    }
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::orch::runs(cwd), tok.as_deref())?;
    Ok(parse_orch_runs_value(&v, cwd))
}

pub fn orch_run_pause(run_id: &str) -> Result<Value, String> {
    let id = validate_orch_run_id(run_id)?;
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::orch::run_pause(id), json!({}), tok.as_deref())
}

pub fn orch_run_pause_with_cwd(run_id: &str, cwd: &str, reason: &str) -> Result<Value, String> {
    let id = validate_orch_run_id(run_id)?;
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::orch::run_pause(id),
        json!({ "cwd": cwd, "reason": reason }),
        tok.as_deref(),
    )
}

pub fn orch_run_resume(run_id: &str) -> Result<Value, String> {
    let id = validate_orch_run_id(run_id)?;
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::orch::run_resume(id), json!({}), tok.as_deref())
}

pub fn orch_run_stop(run_id: &str) -> Result<Value, String> {
    let id = validate_orch_run_id(run_id)?;
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::orch::run_stop(id), json!({}), tok.as_deref())
}

pub fn orch_run_stop_with_cwd(run_id: &str, cwd: &str) -> Result<Value, String> {
    let id = validate_orch_run_id(run_id)?;
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::orch::run_stop(id),
        json!({ "cwd": cwd }),
        tok.as_deref(),
    )
}

#[cfg(test)]
fn parse_orch_proposals_value(v: &Value) -> Vec<OrchProposal> {
    let arr = v
        .get("proposals")
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let mut out = Vec::new();
    if let Some(items) = arr {
        for item in items {
            let id = item
                .get("proposal_id")
                .or_else(|| item.get("id"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if id.is_empty() {
                continue;
            }
            out.push(OrchProposal {
                id,
                title: item.get("title").and_then(Value::as_str).unwrap_or("").to_string(),
                summary: item
                    .get("summary")
                    .or_else(|| item.get("body"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                status: item
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("pending")
                    .to_string(),
            });
        }
    }
    out
}

/// Persists an orchestration run bearer token inside the AES-256-GCM Master Vault
/// (`src-tauri/src/agents/orch_runs.rs::orch_run_token_save` 1:1).
pub fn orch_run_token_save(run_id: &str, token: &str) -> Result<(), String> {
    let id = validate_orch_run_id(run_id)?;
    let tok = validate_orch_run_token(token)?;
    crate::integrations::vault_set("orch-run-token", id, tok)
}

/// Loads a previously persisted orchestration run bearer token from the Master Vault.
pub fn orch_run_token_load(run_id: &str) -> Result<Option<String>, String> {
    let id = validate_orch_run_id(run_id)?;
    crate::integrations::vault_get("orch-run-token", id)
}

/// Removes a persisted orchestration run bearer token when a run finishes or is stopped
/// (`src-tauri/src/agents/orch_runs.rs::orch_run_token_forget` 1:1).
pub fn orch_run_token_forget(run_id: &str) -> Result<(), String> {
    let id = validate_orch_run_id(run_id)?;
    crate::integrations::vault_delete("orch-run-token", id)
}

/// `inmem`'s `/v1/orch/proposals` is `POST`-only (individual proposals are fetched by id via
/// `GET /v1/orch/proposals/{id}`), so listing globally is a clean no-op instead of HTTP 405.
pub fn fetch_orch_proposals() -> Result<Vec<OrchProposal>, String> {
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_orch_run_ids_and_tokens() {
        assert!(validate_orch_run_id("run_abc-123").is_ok());
        assert!(validate_orch_run_id("../evil").is_err());
        assert!(validate_orch_run_id("").is_err());
        assert!(validate_orch_run_token(&"a".repeat(64)).is_ok());
        assert!(validate_orch_run_token("short").is_err());
        assert!(validate_orch_run_token(&"z".repeat(64)).is_err());
    }

    #[test]
    fn parses_runs_and_proposals_with_canonical_and_legacy_ids() {
        let runs = parse_orch_runs_value(
            &json!({
                "runs": [
                    { "run_id": "run_1", "title": "Wire fix", "status": "active" },
                    { "id": "run_2", "goal": "Fallback id", "status": "paused", "cwd": "/repo" }
                ]
            }),
            "/default",
        );
        assert_eq!(runs.len(), 2);
        assert_eq!(runs[0].id, "run_1");
        assert_eq!(runs[0].cwd, "/default");
        assert_eq!(runs[1].id, "run_2");
        assert_eq!(runs[1].title, "Fallback id");
        assert_eq!(runs[1].cwd, "/repo");

        let props = parse_orch_proposals_value(&json!({
            "proposals": [
                { "proposal_id": "prop_1", "title": "Plan A", "summary": "S1", "status": "ready" },
                { "id": "prop_2", "title": "Plan B", "body": "S2" }
            ]
        }));
        assert_eq!(props.len(), 2);
        assert_eq!(props[0].id, "prop_1");
        assert_eq!(props[1].id, "prop_2");
        assert_eq!(props[1].summary, "S2");
        assert_eq!(props[1].status, "pending");
    }
}
