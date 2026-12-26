//! Typed Phase 3 Automations snapshot and HTTP mutations (`inmem :9180` background jobs,
//! code auditor, Insi reports, and GitHub device flow — `0 MCP`, zero mocks).

#![deny(unsafe_code)]

use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, get_json, post_json, read_owner_token};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BackgroundJobItem {
    pub id: String,
    pub name: String,
    pub schedule: String,
    pub enabled: bool,
    pub model: String,
    pub last_status: String,
    pub last_run_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InsiReportSummary {
    pub status: String,
    pub summary: String,
    pub errors: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GithubConnectionStatus {
    pub connected: bool,
    pub username: String,
    pub user_code: String,
    pub verification_uri: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AutomationsSnapshot {
    pub jobs: Vec<BackgroundJobItem>,
    pub audit_enabled: bool,
    pub roadmap_enabled: bool,
    pub insi: InsiReportSummary,
    pub github: GithubConnectionStatus,
}

fn str_field(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(Value::as_str)
            && !s.trim().is_empty()
        {
            return s.trim().to_string();
        }
    }
    String::new()
}

pub(crate) fn parse_jobs_value(v: &Value) -> Vec<BackgroundJobItem> {
    let mut out = Vec::new();
    if let Some(arr) = v
        .get("jobs")
        .or_else(|| v.get("items"))
        .and_then(Value::as_array)
        .or_else(|| v.as_array())
    {
        for (i, j) in arr.iter().enumerate() {
            let id = str_field(j, &["id", "job", "name"]);
            let name = str_field(j, &["name", "label", "title", "id"]);
            out.push(BackgroundJobItem {
                id: if id.is_empty() { format!("job-{i}") } else { id },
                name: if name.is_empty() {
                    format!("Background Job {}", i + 1)
                } else {
                    name
                },
                schedule: {
                    let s = str_field(j, &["schedule", "cron", "interval"]);
                    if s.is_empty() { "periodic".into() } else { s }
                },
                enabled: j.get("enabled").or_else(|| j.get("on")).and_then(Value::as_bool).unwrap_or(true),
                model: str_field(j, &["model", "provider"]),
                last_status: str_field(j, &["last_status", "status"]),
                last_run_at: str_field(j, &["last_run_at", "lastRunAt", "updated_at"]),
            });
        }
    } else if let Some(obj) = v.get("jobs").and_then(Value::as_object).or_else(|| v.as_object()) {
        for (k, j) in obj {
            if !j.is_object() {
                continue;
            }
            out.push(BackgroundJobItem {
                id: k.clone(),
                name: {
                    let s = str_field(j, &["name", "label"]);
                    if s.is_empty() { k.clone() } else { s }
                },
                schedule: {
                    let s = str_field(j, &["schedule", "cron", "interval"]);
                    if s.is_empty() { "periodic".into() } else { s }
                },
                enabled: j.get("enabled").or_else(|| j.get("on")).and_then(Value::as_bool).unwrap_or(true),
                model: str_field(j, &["model", "provider"]),
                last_status: str_field(j, &["last_status", "status"]),
                last_run_at: str_field(j, &["last_run_at", "lastRunAt"]),
            });
        }
    }
    out
}

pub fn fetch_automations_snapshot(cwd: &str) -> AutomationsSnapshot {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();

    let jobs = get_json(&client, &engine_api::settings::jobs(), tok.as_deref())
        .ok()
        .map(|v| parse_jobs_value(&v))
        .unwrap_or_default();

    let audit_enabled = get_json(&client, &engine_api::settings::audit(), tok.as_deref())
        .ok()
        .and_then(|v| v.get("enabled").or_else(|| v.get("on")).and_then(Value::as_bool))
        .unwrap_or(false);

    let roadmap_enabled = get_json(&client, &engine_api::settings::roadmap(), tok.as_deref())
        .ok()
        .and_then(|v| v.get("on").or_else(|| v.get("enabled")).and_then(Value::as_bool))
        .unwrap_or(false);

    let insi = if !cwd.trim().is_empty() {
        get_json(&client, &engine_api::settings::insi_report(cwd), tok.as_deref())
            .ok()
            .map(|v| {
                let errors = v
                    .get("errors")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|e| {
                                e.as_str().map(String::from).or_else(|| {
                                    let s = str_field(e, &["message", "error", "title"]);
                                    (!s.is_empty()).then_some(s)
                                })
                            })
                            .take(20)
                            .collect()
                    })
                    .unwrap_or_default();
                InsiReportSummary {
                    status: str_field(&v, &["status", "state"]),
                    summary: str_field(&v, &["summary", "report", "message"]),
                    errors,
                }
            })
            .unwrap_or_default()
    } else {
        InsiReportSummary::default()
    };

    let github = get_json(&client, &engine_api::github::status(), tok.as_deref())
        .ok()
        .map(|v| GithubConnectionStatus {
            connected: v.get("connected").and_then(Value::as_bool).unwrap_or(false),
            username: str_field(&v, &["login", "username", "user"]),
            user_code: str_field(&v, &["user_code", "userCode"]),
            verification_uri: str_field(&v, &["verification_uri", "verificationUri"]),
        })
        .unwrap_or_default();

    AutomationsSnapshot {
        jobs,
        audit_enabled,
        roadmap_enabled,
        insi,
        github,
    }
}

pub fn set_background_job_enabled(job_id: &str, enabled: bool) -> Result<(), String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::settings::jobs(),
        json!({ "id": job_id, "job": job_id, "enabled": enabled }),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn run_background_job_now(job_id: &str, cwd: &str) -> Result<String, String> {
    let client = client_with_timeout(12_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::settings::jobs_run(),
        json!({ "id": job_id, "job": job_id, "cwd": cwd }),
        tok.as_deref(),
    )?;
    Ok(str_field(&v, &["status", "message", "ok"]))
}

pub fn set_auditor_enabled(enabled: bool) -> Result<(), String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::settings::audit(),
        json!({ "enabled": enabled, "on": enabled }),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn start_github_device_login() -> Result<(String, String), String> {
    let v = crate::memory_engine::extra_writes::github_device_start()?;
    let code = str_field(&v, &["user_code", "userCode"]);
    let uri = str_field(&v, &["verification_uri", "verificationUri"]);
    Ok((code, uri))
}

pub fn poll_github_device_login() -> Result<bool, String> {
    let v = crate::memory_engine::extra_writes::github_device_poll()?;
    Ok(v.get("connected").and_then(Value::as_bool).unwrap_or(false))
}

pub fn disconnect_github_account() -> Result<(), String> {
    crate::memory_engine::extra_writes::github_disconnect()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_array_and_map_job_payloads() {
        let a = parse_jobs_value(&json!({
            "jobs": [{ "id": "dna_watch", "name": "DNA Watch", "cron": "*/30 * * * *", "enabled": true }]
        }));
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].id, "dna_watch");
        assert_eq!(a[0].schedule, "*/30 * * * *");

        let m = parse_jobs_value(&json!({
            "jobs": { "audit": { "enabled": false, "model": "claude" } }
        }));
        assert_eq!(m.len(), 1);
        assert!(!m[0].enabled);
        assert_eq!(m[0].model, "claude");
    }
}
