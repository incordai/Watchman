//! Agent hook wiring (`GET/POST /v1/memory/providers`) and Claude Code delivery mode
//! (`GET/POST /v1/memory/claude-mod`: Incord mod vs Settings hooks).

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;

use serde_json::{Value, json};

use super::clis::resolve_on_path;
use super::registry::{harness_sort_rank, is_supported_harness, user_home};
use crate::{client_with_timeout, get_json, post_json, read_owner_token};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderHooksItem {
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub on: bool,
    pub wired: Vec<String>,
    pub delivery: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ClaudeModProfile {
    pub profile: String,
    pub dir: String,
    pub installed: bool,
    pub version: Option<String>,
    pub current: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ClaudeModStatus {
    pub delivery: String,
    pub files_dir: String,
    pub files_version: Option<String>,
    pub files_current: bool,
    pub profiles: Vec<ClaudeModProfile>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstallStep {
    pub id: String,
    pub label: String,
    pub status: String,
    pub detail: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderHooksChange {
    pub ok: bool,
    pub provider: Option<ProviderHooksItem>,
    pub steps: Vec<InstallStep>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClaudeDeliveryChange {
    pub ok: bool,
    pub status: ClaudeModStatus,
    pub steps: Vec<InstallStep>,
}

fn parse_provider_hook(v: &Value) -> Option<ProviderHooksItem> {
    let id = v.get("id").and_then(Value::as_str)?.trim();
    if id.is_empty() {
        return None;
    }
    let mut label = v
        .get("label")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(id)
        .to_string();
    if id == "grok" {
        label = "Grok Build hooks".to_string();
    }
    let installed = v.get("installed").and_then(Value::as_bool).unwrap_or(false);
    let on = v.get("on").and_then(Value::as_bool).unwrap_or(true);
    let wired = v
        .get("wired")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().filter(|s| !s.is_empty()).map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let delivery = v
        .get("delivery")
        .and_then(Value::as_str)
        .filter(|s| *s == "mod" || *s == "hooks")
        .map(String::from);
    Some(ProviderHooksItem {
        id: id.to_string(),
        label,
        installed,
        on,
        wired,
        delivery,
    })
}

pub fn parse_provider_hooks_list(v: &Value) -> Vec<ProviderHooksItem> {
    v.get("providers")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(parse_provider_hook).collect())
        .unwrap_or_default()
}

pub fn parse_install_steps(v: &Value) -> Vec<InstallStep> {
    v.get("steps")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .enumerate()
                .map(|(i, s)| {
                    let id = s
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|x| !x.is_empty())
                        .map(String::from)
                        .unwrap_or_else(|| format!("step-{i}"));
                    let label = s
                        .get("label")
                        .and_then(Value::as_str)
                        .filter(|x| !x.is_empty())
                        .map(String::from)
                        .unwrap_or_else(|| id.clone());
                    let raw_status = s.get("status").and_then(Value::as_str).unwrap_or("failed");
                    let status = if raw_status == "ok" || raw_status == "skipped" {
                        raw_status.to_string()
                    } else {
                        "failed".to_string()
                    };
                    let detail = s
                        .get("detail")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    InstallStep {
                        id,
                        label,
                        status,
                        detail,
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_claude_mod(v: &Value) -> ClaudeModStatus {
    let delivery = if v.get("delivery").and_then(Value::as_str) == Some("mod") {
        "mod".to_string()
    } else {
        "hooks".to_string()
    };
    let files = v.get("files");
    let files_dir = files
        .and_then(|f| f.get("dir"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let files_version = files
        .and_then(|f| f.get("version"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let files_current = files
        .and_then(|f| f.get("current"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let profiles = v
        .get("profiles")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|p| {
                    let dir = p.get("dir").and_then(Value::as_str)?.trim();
                    if dir.is_empty() {
                        return None;
                    }
                    let profile = p
                        .get("profile")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(dir)
                        .to_string();
                    Some(ClaudeModProfile {
                        profile,
                        dir: dir.to_string(),
                        installed: p.get("installed").and_then(Value::as_bool).unwrap_or(false),
                        version: p
                            .get("version")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(String::from),
                        current: p.get("current").and_then(Value::as_bool).unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    ClaudeModStatus {
        delivery,
        files_dir,
        files_version,
        files_current,
        profiles,
    }
}

fn grok_hooks_file() -> Option<PathBuf> {
    user_home().map(|h| h.join(".grok").join("hooks.json"))
}

fn inspect_local_grok_hooks() -> ProviderHooksItem {
    let installed = resolve_on_path("grok").is_some();
    let mut wired = Vec::new();
    let mut on = false;
    if let Some(p) = grok_hooks_file()
        && p.is_file()
        && let Ok(raw) = fs::read_to_string(&p)
    {
        let low = raw.to_ascii_lowercase();
        if low.contains("incord") || low.contains("inmem hook") {
            on = true;
            wired.push(p.to_string_lossy().replace('\\', "/"));
        }
    }
    ProviderHooksItem {
        id: "grok".into(),
        label: "Grok Build hooks".into(),
        installed,
        on,
        wired,
        delivery: None,
    }
}

fn toggle_local_grok_hooks(on: bool) -> Result<ProviderHooksChange, String> {
    let path = grok_hooks_file().ok_or("No home directory for Grok Build hooks")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if path.is_file() {
        let bak = path.with_extension("json.bak");
        let _ = fs::copy(&path, &bak);
    }
    if on {
        let payload = json!({
            "version": 1,
            "managed_by": "incord",
            "hooks": {
                "SessionStart": [{ "matcher": "", "hooks": [{ "type": "command", "command": "inmem hook session-start --grok" }] }],
                "PreToolUse": [{ "matcher": "", "hooks": [{ "type": "command", "command": "inmem hook pre-tool --grok" }] }]
            }
        });
        let text = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
        fs::write(&path, text).map_err(|e| e.to_string())?;
    } else if path.is_file() {
        fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    let item = inspect_local_grok_hooks();
    Ok(ProviderHooksChange {
        ok: true,
        provider: Some(item),
        steps: vec![InstallStep {
            id: "grok-hooks".into(),
            label: "Grok Build hooks".into(),
            status: "ok".into(),
            detail: if on {
                format!("Wired {}", path.display())
            } else {
                format!("Removed Incord hooks from {}", path.display())
            },
        }],
    })
}

pub fn fetch_provider_hooks() -> Result<Vec<ProviderHooksItem>, String> {
    let client = client_with_timeout(2_500);
    let tok = read_owner_token();
    let url = crate::engine_api::memory::providers();
    let v = get_json(&client, &url, tok.as_deref())?;
    let mut items: Vec<ProviderHooksItem> = parse_provider_hooks_list(&v)
        .into_iter()
        .filter(|p| is_supported_harness(&p.id))
        .collect();
    if !items.iter().any(|p| p.id == "grok") {
        items.push(inspect_local_grok_hooks());
    }
    items.sort_by_key(|p| harness_sort_rank(&p.id));
    Ok(items)
}

pub fn set_provider_hooks(id: &str, on: bool) -> Result<ProviderHooksChange, String> {
    let client = client_with_timeout(10_000);
    let tok = read_owner_token();
    let url = crate::engine_api::memory::provider_hooks(id);
    match post_json(&client, &url, json!({ "on": on }), tok.as_deref()) {
        Ok(v) => Ok(ProviderHooksChange {
            ok: v.get("ok").and_then(Value::as_bool).unwrap_or(false),
            provider: v.get("provider").and_then(parse_provider_hook),
            steps: parse_install_steps(&v),
        }),
        Err(_) if id == "grok" => toggle_local_grok_hooks(on),
        Err(e) => Err(e),
    }
}

pub fn fetch_claude_mod() -> Result<ClaudeModStatus, String> {
    let client = client_with_timeout(2_500);
    let tok = read_owner_token();
    let url = crate::engine_api::memory::claude_mod();
    let v = get_json(&client, &url, tok.as_deref())?;
    Ok(parse_claude_mod(&v))
}

pub fn set_claude_delivery(delivery: &str) -> Result<ClaudeDeliveryChange, String> {
    let client = client_with_timeout(10_000);
    let tok = read_owner_token();
    let url = crate::engine_api::memory::claude_mod();
    let v = post_json(&client, &url, json!({ "delivery": delivery }), tok.as_deref())?;
    Ok(ClaudeDeliveryChange {
        ok: v.get("ok").and_then(Value::as_bool).unwrap_or(false),
        status: parse_claude_mod(&v),
        steps: parse_install_steps(&v),
    })
}

