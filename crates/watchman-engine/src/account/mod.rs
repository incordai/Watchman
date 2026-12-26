//! Real backend for Settings › Account (all 3 tabs: Account · Apps · Engine):
//! - Local `inmem` sync status, link/unlink cloud sync, embedding model & pace, MCP URL, engine health
//! - Incord Cloud OAuth 2.1 + PKCE sign-in, account overview/plan, Manthan API keys CRUD,
//!   and Incord Cloud vs self-hosted Memory Server persistence.
//!
//! Uses dynamic `inmem_api_url` / `cloud_api_url` (zero hardcoded `/v1/` paths).

#![deny(unsafe_code)]

pub mod oauth;

use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub use oauth::{
    CloudSession, ensure_fresh_access_token, load_cloud_session_for, sign_in_cloud_oauth,
    sign_out_cloud,
};

use crate::providers::registry::user_home;
use crate::{
    api_version, client_with_timeout, engine_api, get_json, post_json, read_owner_token,
    url_encode,
};

pub const INCORD_CLOUD_GATEWAY: &str = crate::DEFAULT_CLOUD_GATEWAY_URL;
pub const INCORD_CLOUD_WEB: &str = crate::DEFAULT_CLOUD_WEB_URL;
pub const MAX_EMBED_PACE: u64 = 100_000;
pub const MAX_CLOUD_KEY_NAME: usize = 80;

pub fn cloud_pricing_url() -> String {
    format!("{INCORD_CLOUD_WEB}/pricing/")
}

pub fn cloud_dashboard_url() -> String {
    format!("{INCORD_CLOUD_WEB}/dashboard/")
}

pub fn link_relay_origin() -> String {
    std::env::var("WATCHMAN_LINK_RELAY_ORIGIN")
        .or_else(|_| std::env::var("VITE_LINK_RELAY_ORIGIN"))
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| INCORD_CLOUD_GATEWAY.to_string())
}

pub fn mcp_connector_url() -> String {
    engine_api::memory::mcp()
}

pub fn cloud_api_url(gateway: &str, path: &str) -> String {
    let base = gateway.trim().trim_end_matches('/');
    let clean = path.trim_start_matches('/');
    format!("{base}/{}/{clean}", api_version())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryServerConfig {
    pub kind: String,
    pub gateway: String,
    pub web: String,
}

impl Default for MemoryServerConfig {
    fn default() -> Self {
        Self {
            kind: "incord".into(),
            gateway: INCORD_CLOUD_GATEWAY.into(),
            web: INCORD_CLOUD_WEB.into(),
        }
    }
}

fn memory_server_path() -> Option<PathBuf> {
    user_home().map(|h| h.join(".incord").join("watchman").join("memory-server.json"))
}

pub fn validate_server_origin(input: &str) -> Result<String, String> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Enter the server's address.".into());
    }
    let (scheme, rest) = trimmed
        .split_once("://")
        .ok_or_else(|| "Server must start with https:// (plain http:// only on localhost/127.0.0.1).".to_string())?;
    if rest.is_empty() || rest.contains('/') || rest.contains('?') || rest.contains('#') || rest.contains('@') {
        return Err("Enter just scheme, host, and optional port (e.g. https://memory.example.com).".into());
    }
    let is_https = scheme == "https";
    let is_local_http = scheme == "http" && {
        if let Some(tail) = rest.strip_prefix("[::1]") {
            tail.is_empty() || tail.starts_with(':')
        } else {
            let host = rest.split(':').next().unwrap_or("").to_ascii_lowercase();
            host == "localhost" || host == "127.0.0.1"
        }
    };
    if !is_https && !is_local_http {
        return Err("Server must start with https:// (plain http:// only on localhost/127.0.0.1).".into());
    }
    Ok(trimmed.to_string())
}

pub fn load_memory_server() -> MemoryServerConfig {
    let Some(path) = memory_server_path() else {
        return MemoryServerConfig::default();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return MemoryServerConfig::default();
    };
    let Ok(cfg) = serde_json::from_str::<MemoryServerConfig>(&raw) else {
        return MemoryServerConfig::default();
    };
    if cfg.kind == "own" && validate_server_origin(&cfg.gateway).is_ok() {
        cfg
    } else {
        MemoryServerConfig::default()
    }
}

pub fn save_memory_server(cfg: &MemoryServerConfig) -> Result<MemoryServerConfig, String> {
    let normalized = if cfg.kind == "own" {
        let gw = validate_server_origin(&cfg.gateway)?;
        let web = if cfg.web.trim().is_empty() {
            String::new()
        } else {
            validate_server_origin(&cfg.web).map_err(|e| format!("Website: {e}"))?
        };
        MemoryServerConfig {
            kind: "own".into(),
            gateway: gw,
            web,
        }
    } else {
        MemoryServerConfig::default()
    };
    let path = memory_server_path().ok_or("No home directory for memory server config")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    fs::write(path, text).map_err(|e| e.to_string())?;
    Ok(normalized)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SyncHealth {
    pub state: String,
    pub last_ok_ms: Option<i64>,
    pub last_fail_ms: Option<i64>,
    pub fails_in_a_row: u64,
    pub last_error: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SyncStatus {
    pub linked: bool,
    pub account: String,
    pub health: Option<SyncHealth>,
    /// Live sync completion percentage (`0..=100`) reported by `inmem` or derived from sync health.
    pub sync_percent: u8,
    pub pending_items: u64,
}

impl SyncStatus {
    /// True when desktop has finished syncing (`100%`) or cloud sync is off (pure local mode).
    pub fn ready_for_work(&self) -> bool {
        !self.linked || self.sync_percent >= 100
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CloudBoxStatus {
    /// `"none" | "creating" | "ready" | "failed"` from `GET {gateway}/{ver}/me/cloud-box`.
    pub state: String,
    pub detail: String,
    pub updated_at: Option<i64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CloudBoxPhoneRecord {
    pub device_id: String,
    pub name: String,
    pub last_seen: Option<i64>,
    /// `"full"` | `"read"` | `None` (paired, not let in yet)
    pub access: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StopSyncResult {
    pub stopped: bool,
    pub error: String,
    pub teams_unbound: Vec<String>,
    pub recovery_copy: String,
    pub tokens_revoked: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LinkSyncResult {
    pub linked: bool,
    pub error: String,
    pub account: String,
    pub email: String,
    pub note: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EmbedSettings {
    pub mode: String,
    pub mode_locked: bool,
    pub local_available: bool,
    pub api_available: bool,
    pub pace: Option<u64>,
}

impl Default for EmbedSettings {
    fn default() -> Self {
        Self {
            mode: "local".into(),
            mode_locked: false,
            local_available: false,
            api_available: false,
            pace: None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CloudOverview {
    pub email: String,
    pub tier: String,
    pub has_memory_plan: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CloudApiKey {
    pub id: String,
    pub name: String,
    pub created_at: Option<i64>,
    pub last_used_at: Option<i64>,
    pub is_active: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CloudKeyList {
    pub keys: Vec<CloudApiKey>,
    pub active_count: usize,
    pub max: Option<usize>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CreatedCloudKey {
    pub id: String,
    pub name: String,
    pub secret: String,
}

#[derive(Clone, Debug, Default)]
pub struct AccountSnapshot {
    pub server: MemoryServerConfig,
    pub cloud_signed_in: bool,
    pub cloud_overview: Option<CloudOverview>,
    pub cloud_box: Option<CloudBoxStatus>,
    pub cloud_keys: Option<CloudKeyList>,
    pub sync_status: Option<SyncStatus>,
    pub embed_settings: Option<EmbedSettings>,
    pub engine_online: bool,
    pub engine_version: String,
    pub log_dir: Option<String>,
}

pub fn parse_sync_status(v: &Value) -> SyncStatus {
    let health = v.get("health").and_then(Value::as_object).map(|h| {
        let raw_st = h.get("state").and_then(Value::as_str).unwrap_or("unknown");
        let state = if raw_st == "ok" || raw_st == "failing" {
            raw_st.to_string()
        } else {
            "unknown".to_string()
        };
        SyncHealth {
            state,
            last_ok_ms: h.get("last_ok_ms").and_then(Value::as_i64),
            last_fail_ms: h.get("last_fail_ms").and_then(Value::as_i64),
            fails_in_a_row: h.get("fails_in_a_row").and_then(Value::as_u64).unwrap_or(0),
            last_error: h
                .get("last_error")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        }
    });
    let linked = v.get("linked").and_then(Value::as_bool).unwrap_or(false);
    let pending_items = v
        .get("pending_items")
        .or_else(|| v.get("pending_push"))
        .or_else(|| v.get("pending"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let explicit_pct = v
        .get("sync_percent")
        .or_else(|| v.get("progress_pct"))
        .and_then(Value::as_u64)
        .map(|n| n.min(100) as u8);
    let sync_percent = if !linked {
        0
    } else if let Some(pct) = explicit_pct {
        pct
    } else {
        match health.as_ref().map(|h| h.state.as_str()) {
            Some("ok") if pending_items == 0 => 100,
            Some("ok") => 85,
            Some("failing") => 0,
            _ => 50,
        }
    };
    SyncStatus {
        linked,
        account: v
            .get("account")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        health,
        sync_percent,
        pending_items,
    }
}

pub fn parse_cloud_box(v: &Value) -> CloudBoxStatus {
    let raw = v.get("state").and_then(Value::as_str).unwrap_or("none");
    let state = match raw {
        "none" | "creating" | "ready" | "failed" => raw.to_string(),
        _ => "none".to_string(),
    };
    CloudBoxStatus {
        state,
        detail: v
            .get("detail")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        updated_at: v.get("updated_at").and_then(Value::as_i64),
    }
}

pub fn fetch_cloud_box(gateway: &str) -> Result<CloudBoxStatus, String> {
    let token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(8_000);
    let url = cloud_api_url(gateway, "me/cloud-box");
    let v = get_json(&client, &url, Some(&token))?;
    Ok(parse_cloud_box(&v))
}

pub fn provision_cloud_box(gateway: &str) -> Result<CloudBoxStatus, String> {
    let token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(12_000);
    let url = cloud_api_url(gateway, "me/cloud-box");
    let v = post_json(&client, &url, json!({}), Some(&token))?;
    Ok(parse_cloud_box(&v))
}

pub fn pair_cloud_box(gateway: &str) -> Result<crate::runtime::RelayPairing, String> {
    let token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(12_000);
    let url = cloud_api_url(gateway, "me/cloud-box/pair");
    let v = post_json(&client, &url, json!({}), Some(&token))?;
    serde_json::from_value(v).map_err(|e| format!("Invalid cloud box pairing response: {e}"))
}

pub fn fetch_cloud_box_devices(gateway: &str) -> Result<Vec<CloudBoxPhoneRecord>, String> {
    let token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(8_000);
    let url = cloud_api_url(gateway, "me/cloud-box/devices");
    let v = get_json(&client, &url, Some(&token))?;
    let devices = v
        .get("devices")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let device_id = item.get("device_id").and_then(Value::as_str)?.trim();
                    if device_id.is_empty() {
                        return None;
                    }
                    let name = item
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or("Phone")
                        .to_string();
                    let access = item
                        .get("access")
                        .and_then(Value::as_str)
                        .filter(|a| *a == "full" || *a == "read")
                        .map(String::from);
                    Some(CloudBoxPhoneRecord {
                        device_id: device_id.to_string(),
                        name,
                        last_seen: item.get("last_seen").and_then(Value::as_i64),
                        access,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(devices)
}

pub fn allow_cloud_box_device(gateway: &str, device_id: &str, access: &str) -> Result<(), String> {
    let clean_access = if access == "read" { "read" } else { "full" };
    let token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(8_000);
    let url = cloud_api_url(
        gateway,
        &format!("me/cloud-box/devices/{}/allow", url_encode(device_id)),
    );
    let _ = post_json(&client, &url, json!({ "access": clean_access }), Some(&token))?;
    Ok(())
}

pub fn remove_cloud_box_device(gateway: &str, device_id: &str) -> Result<(), String> {
    let token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(8_000);
    let url = cloud_api_url(
        gateway,
        &format!("me/cloud-box/devices/{}", url_encode(device_id)),
    );
    let _ = crate::delete_json(&client, &url, Some(&token))?;
    Ok(())
}

pub fn parse_embed_settings(v: &Value) -> EmbedSettings {
    let settings = v.get("settings").unwrap_or(v);
    let mode = if settings.get("mode").and_then(Value::as_str) == Some("api") {
        "api".to_string()
    } else {
        "local".to_string()
    };
    EmbedSettings {
        mode,
        mode_locked: v
            .get("env_locks")
            .and_then(|e| e.get("mode"))
            .and_then(Value::as_bool)
            .unwrap_or(false),
        local_available: v
            .get("local_available")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        api_available: v
            .get("api_available")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        pace: settings.get("backfill_rows_per_min").and_then(Value::as_u64),
    }
}

pub fn fetch_sync_status() -> Result<SyncStatus, String> {
    let client = client_with_timeout(2_500);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::memory::sync_status(), tok.as_deref())?;
    Ok(parse_sync_status(&v))
}

pub fn fetch_embed_settings() -> Result<EmbedSettings, String> {
    let client = client_with_timeout(2_500);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::settings::embed(), tok.as_deref())?;
    Ok(parse_embed_settings(&v))
}

pub fn save_embed_api_config(
    api_url: &str,
    api_key: &str,
    mode: Option<&str>,
) -> Result<EmbedSettings, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let mut body = json!({ "api_url": api_url.trim(), "api_key": api_key.trim() });
    if let Some(m) = mode
        && let Some(obj) = body.as_object_mut()
    {
        obj.insert("mode".into(), Value::String(m.to_string()));
    }
    let _ = post_json(&client, &engine_api::settings::embed(), body, tok.as_deref())?;
    fetch_embed_settings()
}

/// Auto-provisions (idempotently once per gateway per run) this account's free Manthan
/// embeddings key (`POST /v1/me/manthan-key`) and pushes it into local `inmem` embed settings
/// (`cloudAuth.ts::provisionFreeManthanEmbedKey` 1:1).
pub fn provision_free_manthan_embed_key(gateway: &str) -> Result<bool, String> {
    use std::collections::HashSet;
    use std::sync::{Mutex, OnceLock};

    static PROVISIONED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let gw = gateway.trim().trim_end_matches('/').to_string();
    if gw.is_empty() {
        return Ok(false);
    }
    let set = PROVISIONED.get_or_init(|| Mutex::new(HashSet::new()));
    if !set.lock().unwrap_or_else(|e| e.into_inner()).insert(gw.clone()) {
        return Ok(false);
    }
    let res = (|| -> Result<bool, String> {
        let token = oauth::ensure_fresh_access_token(&gw)?;
        let client = client_with_timeout(8_000);
        let url = cloud_api_url(&gw, "me/manthan-key");
        let body = post_json(&client, &url, json!({}), Some(&token))?;
        let raw_key = body
            .get("raw_key")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if raw_key.is_empty() {
            return Ok(false);
        }
        let endpoint = body
            .get("endpoint")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("{gw}/v1/embeddings"));
        let api_base = endpoint
            .trim_end_matches('/')
            .strip_suffix("/v1/embeddings")
            .unwrap_or(&endpoint);
        let _ = save_embed_api_config(api_base, raw_key, Some("api"))?;
        Ok(true)
    })();
    if res.is_err() {
        set.lock().unwrap_or_else(|e| e.into_inner()).remove(&gw);
    }
    res
}

/* ── Footer Feedback / Issue Report (`features/feedback/model/feedback.ts` + `cloud_contact`) ─ */

pub const FEEDBACK_MAX_TEXT: usize = 4_500;

/// Structural email check matching `feedback.ts::looksLikeEmail`.
pub fn looks_like_email(value: &str) -> bool {
    let email = value.trim();
    if email.len() < 3 || email.len() > 254 || email.chars().any(char::is_whitespace) {
        return false;
    }
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    if domain.contains('@') {
        return false;
    }
    !local.is_empty()
        && domain.len() >= 3
        && domain.contains('.')
        && !domain.starts_with('.')
        && !domain.ends_with('.')
}

pub fn format_feedback_message(kind: &str, text: &str, include_system: bool) -> String {
    let label = match kind {
        "idea" => "Idea",
        "question" => "Question",
        _ => "Problem",
    };
    let clean: String = text.trim().chars().take(FEEDBACK_MAX_TEXT).collect();
    let mut parts = vec![format!("[Watchman · {label}]"), clean];
    if include_system {
        let os_name = match std::env::consts::OS {
            "windows" => "Windows",
            "macos" => "macOS",
            "linux" => "Linux",
            other => other,
        };
        parts.push(format!("— Watchman {} on {os_name}", env!("CARGO_PKG_VERSION")));
    }
    parts.join("\n\n")
}

fn feedback_email_path() -> Option<PathBuf> {
    Some(crate::providers::watchman_data_dir()?.join("feedback-email.txt"))
}

pub fn load_feedback_email() -> String {
    feedback_email_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

pub fn save_feedback_email(email: &str) {
    if let Some(p) = feedback_email_path() {
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(p, email.trim());
    }
}

/// Sends a feedback / issue report to `{gateway}/v1/contact` (`cloud_session.rs::cloud_contact` 1:1).
/// No sign-in required; mails the Incord team through the gateway's open contact endpoint.
pub fn send_cloud_feedback(
    gateway: &str,
    kind: &str,
    text: &str,
    email: &str,
    include_system: bool,
) -> Result<(), String> {
    let base = validate_server_origin(gateway)?;
    let clean_email = email.trim();
    if !looks_like_email(clean_email) {
        return Err("Enter a valid email address so the team can reply.".into());
    }
    let clean_text = text.trim();
    if clean_text.is_empty() {
        return Err("Describe what happened before sending.".into());
    }
    let message = format_feedback_message(kind, clean_text, include_system);
    let url = cloud_api_url(&base, "contact");
    let client = client_with_timeout(12_000);
    let _ = post_json(
        &client,
        &url,
        json!({
            "name": "",
            "email": clean_email,
            "message": message,
        }),
        None,
    )?;
    save_feedback_email(clean_email);
    Ok(())
}

pub fn save_embed_mode(mode: &str) -> Result<EmbedSettings, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let _ = post_json(
        &client,
        &engine_api::settings::embed(),
        json!({ "mode": mode }),
        tok.as_deref(),
    )?;
    fetch_embed_settings()
}

pub fn save_embed_pace(rows_per_min: u64) -> Result<EmbedSettings, String> {
    if rows_per_min > MAX_EMBED_PACE {
        return Err(format!("Pace must be between 0 and {MAX_EMBED_PACE}."));
    }
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let _ = post_json(
        &client,
        &engine_api::settings::embed(),
        json!({ "backfill_rows_per_min": rows_per_min }),
        tok.as_deref(),
    )?;
    fetch_embed_settings()
}

pub fn start_cloud_sync(gateway: &str) -> Result<LinkSyncResult, String> {
    let access_token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(12_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::memory::link_account(),
        json!({
            "access_token": access_token,
            "gateway_url": gateway.trim().trim_end_matches('/'),
        }),
        tok.as_deref(),
    )?;
    let error = v
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let linked = error.is_empty() && v.get("linked").and_then(Value::as_bool).unwrap_or(false);
    Ok(LinkSyncResult {
        linked,
        error: if !error.is_empty() {
            error
        } else if linked {
            String::new()
        } else {
            "The engine did not confirm cloud sync linked.".into()
        },
        account: v.get("account").and_then(Value::as_str).unwrap_or("").to_string(),
        email: v.get("email").and_then(Value::as_str).unwrap_or("").to_string(),
        note: v.get("note").and_then(Value::as_str).unwrap_or("").to_string(),
    })
}

pub fn stop_cloud_sync() -> Result<StopSyncResult, String> {
    let client = client_with_timeout(10_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::memory::unlink_account(),
        json!({}),
        tok.as_deref(),
    )?;
    let error = v
        .get("error")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let teams_unbound = v
        .get("teams_unbound")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    Ok(StopSyncResult {
        stopped: error.is_empty(),
        error,
        teams_unbound,
        recovery_copy: v
            .get("recovery_copy")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        tokens_revoked: v.get("tokens_revoked").and_then(Value::as_u64),
    })
}

pub fn fetch_cloud_overview(gateway: &str) -> Result<CloudOverview, String> {
    let token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(8_000);
    let url = cloud_api_url(gateway, "me/overview");
    let v = get_json(&client, &url, Some(&token))?;
    let user = v.get("user").unwrap_or(&v);
    let email = user
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let tier = user
        .get("tier")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let has_memory_plan = v
        .get("subscriptions")
        .and_then(Value::as_array)
        .is_some_and(|subs| {
            subs.iter().any(|s| {
                s.get("service").and_then(Value::as_str) == Some("memory")
                    && s.get("status").and_then(Value::as_str) == Some("active")
                    && s.get("tier")
                        .and_then(Value::as_str)
                        .is_some_and(|t| !t.is_empty())
            })
        });
    Ok(CloudOverview {
        email,
        tier,
        has_memory_plan,
    })
}

pub fn fetch_cloud_keys(gateway: &str) -> Result<CloudKeyList, String> {
    let token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(8_000);
    let url = cloud_api_url(gateway, "keys");
    let v = get_json(&client, &url, Some(&token))?;
    let keys: Vec<CloudApiKey> = v
        .get("data")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let id = item.get("id").and_then(Value::as_str)?.to_string();
                    Some(CloudApiKey {
                        id,
                        name: item
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        created_at: item.get("created_at").and_then(Value::as_i64),
                        last_used_at: item.get("last_used_at").and_then(Value::as_i64),
                        is_active: item
                            .get("is_active")
                            .and_then(Value::as_bool)
                            .unwrap_or(true),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let active_count = v
        .get("key_count_active")
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or_else(|| keys.iter().filter(|k| k.is_active).count());
    let max = v
        .get("key_count_max")
        .and_then(Value::as_u64)
        .map(|n| n as usize);
    Ok(CloudKeyList {
        keys,
        active_count,
        max,
    })
}

pub fn create_cloud_api_key(gateway: &str, name: &str) -> Result<CreatedCloudKey, String> {
    let clean = name.trim();
    if clean.is_empty() {
        return Err("Enter a key name first.".into());
    }
    if clean.chars().count() > MAX_CLOUD_KEY_NAME {
        return Err(format!("Key name must be at most {MAX_CLOUD_KEY_NAME} characters."));
    }
    let token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(10_000);
    let url = cloud_api_url(gateway, "keys");
    let v = post_json(
        &client,
        &url,
        json!({ "name": clean, "service": "llm" }),
        Some(&token),
    )?;
    let secret = v
        .get("raw_key")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if secret.is_empty() {
        return Err("Gateway did not return the new API key secret.".into());
    }
    Ok(CreatedCloudKey {
        id: v.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
        name: v
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(clean)
            .to_string(),
        secret,
    })
}

pub fn revoke_cloud_api_key(gateway: &str, id: &str) -> Result<(), String> {
    let token = oauth::ensure_fresh_access_token(gateway)?;
    let client = client_with_timeout(8_000);
    let url = cloud_api_url(gateway, &format!("keys/{}", url_encode(id)));
    let _ = crate::delete_json(&client, &url, Some(&token))?;
    Ok(())
}

pub fn poll_account_snapshot() -> AccountSnapshot {
    let server = load_memory_server();
    let mut cloud_signed_in = load_cloud_session_for(&server.gateway).is_some();
    let gw = server.gateway.clone();

    let (health, sync_status, embed_settings, overview_res, cloud_box, cloud_keys) =
        std::thread::scope(|s| {
            let h_health = s.spawn(|| {
                let client = client_with_timeout(2_000);
                let tok = read_owner_token();
                get_json(&client, &engine_api::memory::health(), tok.as_deref()).ok()
            });
            let h_sync = s.spawn(|| fetch_sync_status().ok());
            let h_embed = s.spawn(|| fetch_embed_settings().ok());
            let h_overview = s.spawn({
                let gw = gw.clone();
                move || {
                    if cloud_signed_in {
                        Some(fetch_cloud_overview(&gw))
                    } else {
                        None
                    }
                }
            });
            let h_box = s.spawn({
                let gw = gw.clone();
                move || {
                    if cloud_signed_in {
                        fetch_cloud_box(&gw).ok()
                    } else {
                        None
                    }
                }
            });
            let h_keys = s.spawn({
                let gw = gw.clone();
                move || {
                    if cloud_signed_in {
                        fetch_cloud_keys(&gw).ok()
                    } else {
                        None
                    }
                }
            });
            (
                h_health.join().ok().flatten(),
                h_sync.join().ok().flatten(),
                h_embed.join().ok().flatten(),
                h_overview.join().ok().flatten(),
                h_box.join().ok().flatten(),
                h_keys.join().ok().flatten(),
            )
        });

    let cloud_overview = match overview_res {
        Some(Ok(ov)) => {
            // Auto-enable free Manthan embeddings once per gateway per session when signed in
            let gw_bg = gw.clone();
            let _ = std::thread::Builder::new()
                .name("watchman-manthan-embed".into())
                .spawn(move || {
                    let _ = provision_free_manthan_embed_key(&gw_bg);
                });
            Some(ov)
        }
        Some(Err(err))
            if err.contains("HTTP 401")
                || err.contains("sign in again")
                || err.contains("invalid_grant") =>
        {
            cloud_signed_in = false;
            None
        }
        _ => None,
    };

    let engine_online = health.is_some();
    let engine_version = health
        .as_ref()
        .and_then(|v| v.get("version").and_then(Value::as_str))
        .unwrap_or("offline")
        .to_string();
    let log_dir = user_home().map(|h| h.join(".incord").to_string_lossy().into_owned());

    AccountSnapshot {
        server,
        cloud_signed_in,
        cloud_overview,
        cloud_box,
        cloud_keys,
        sync_status,
        embed_settings,
        engine_online,
        engine_version,
        log_dir,
    }
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Only http/https URLs can be opened.".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // NEVER pass a URL through `cmd.exe /C start` on Windows: `cmd.exe` splits unescaped `&`
        // query separators, truncating OAuth PKCE `code_challenge` & `code_challenge_method=S256`!
        // Passing via environment variable to hidden PowerShell `Start-Process` calls native
        // ShellExecuteW with zero shell-escaping bugs and zero console window flash.
        Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                "Start-Process -FilePath $env:WATCHMAN_OPEN_URL",
            ])
            .env("WATCHMAN_OPEN_URL", trimmed)
            .creation_flags(0x0800_0000)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Could not open browser: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Could not open browser: {e}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Could not open browser: {e}"))?;
        Ok(())
    }
}

pub fn open_folder_in_explorer(path: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Could not open folder: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Ok(())
    }
}

/// Opens the native modern OS File Explorer folder picker dialog (`IFileOpenDialog` with
/// `FOS_PICKFOLDERS`, matching Tauri's `plugin-dialog` / `rfd` — NOT legacy `BrowseForFolder`).
pub fn pick_folder_dialog(title: &str) -> Option<String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let safe_title = title.replace('\'', "''");
        let ps = format!(
            r#"
$code = @'
using System;
using System.Runtime.InteropServices;
public static class ModernFolderPicker {{
    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    private class FileOpenDialog {{}}
    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileOpenDialog {{
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(); void SetFileTypeIndex(uint i); void GetFileTypeIndex(out uint i);
        void Advise(); void Unadvise(uint c);
        void SetOptions(uint fos); void GetOptions(out uint fos);
        void SetDefaultFolder(IShellItem psi); void SetFolder(IShellItem psi); void GetFolder(out IShellItem psi);
        void GetCurrentSelection(out IShellItem psi); void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
    }}
    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem {{
        void BindToHandler(); void GetParent();
        void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
    }}
    public static string Pick(string title) {{
        var dlg = (IFileOpenDialog)new FileOpenDialog();
        uint opts;
        dlg.GetOptions(out opts);
        dlg.SetOptions(opts | 0x00000020u | 0x00000040u); // FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM
        if (!string.IsNullOrEmpty(title)) dlg.SetTitle(title);
        if (dlg.Show(IntPtr.Zero) == 0) {{
            IShellItem item;
            dlg.GetResult(out item);
            string path;
            item.GetDisplayName(0x80058000u, out path); // SIGDN_FILESYSPATH
            return path;
        }}
        return null;
    }}
}}
'@
Add-Type -TypeDefinition $code -Language CSharp | Out-Null
$p = [ModernFolderPicker]::Pick('{safe_title}')
if ($p) {{ Write-Output $p }}
"#
        );
        let out = Command::new("powershell.exe")
            .args(["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", &ps])
            .creation_flags(0x0800_0000)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let picked = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if picked.is_empty() { None } else { Some(picked) }
    }
    #[cfg(not(windows))]
    {
        let _ = title;
        None
    }
}

pub fn copy_to_clipboard(text: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::io::Write;
        use std::os::windows::process::CommandExt;
        let mut child = Command::new("cmd.exe")
            .args(["/C", "clip"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| format!("Could not run clip: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        }
        let _ = child.wait();
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = text;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_live_sync_status_and_embed_settings() {
        let sync = parse_sync_status(&json!({
            "linked": true,
            "account": "acc_123",
            "health": { "state": "ok", "fails_in_a_row": 0, "last_ok_ms": 1790000000 }
        }));
        assert!(sync.linked);
        assert_eq!(sync.account, "acc_123");
        assert_eq!(sync.health.unwrap().state, "ok");

        let embed = parse_embed_settings(&json!({
            "api_available": true,
            "local_available": false,
            "env_locks": { "mode": false },
            "settings": { "mode": "api", "backfill_rows_per_min": 60 }
        }));
        assert_eq!(embed.mode, "api");
        assert!(embed.api_available);
        assert_eq!(embed.pace, Some(60));
    }

    #[test]
    fn validates_memory_server_origins_and_pkce_sha256() {
        assert_eq!(
            validate_server_origin("https://memory.example.com/").unwrap(),
            "https://memory.example.com"
        );
        assert!(validate_server_origin("http://127.0.0.1:8787").is_ok());
        assert!(validate_server_origin("http://evil.example.com").is_err());
        assert!(validate_server_origin("https://a.com/path").is_err());

        // Official RFC 7636 Appendix B PKCE S256 test vector
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = oauth::b64url_encode(&oauth::sha256(verifier.as_bytes()));
        assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }
}
