//! Global API key pool (`inmem /v1/memory/agents/api-pool*`), legacy CLI keychain env vars,
//! and `~/.incode/admin.json` fallback ordering & custom OpenAI/Anthropic-compatible endpoints.

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::catalog::{ApiModelModality, enrich_pool_with_live_catalogs};
use super::clis::default_true;
use super::registry::{API_POOL_PROVIDERS, user_home};
use crate::{
    client_with_timeout, delete_json, engine_api, get_json, post_json, put_json, read_owner_token,
};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiPoolModel {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub modality: ApiModelModality,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub free_available: bool,
    #[serde(default)]
    pub free_rpm: Option<u64>,
    #[serde(default)]
    pub free_rpd: Option<u64>,
    #[serde(default)]
    pub paid_rpm: u64,
    #[serde(default)]
    pub context_window: u64,
    #[serde(default)]
    pub available_now: bool,
    #[serde(default)]
    pub pricing_note: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiPoolProvider {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub env_var: String,
    #[serde(default)]
    pub has_free_tier: bool,
    #[serde(default)]
    pub has_free_key: bool,
    #[serde(default)]
    pub has_paid_key: bool,
    #[serde(default)]
    pub catalog_source: Option<String>,
    #[serde(default)]
    pub fetched_at_ms: Option<i64>,
    #[serde(default)]
    pub catalog_error: Option<String>,
    #[serde(default)]
    pub models: Vec<ApiPoolModel>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiPoolKeyStatus {
    pub id: String,
    pub provider: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub tier: String,
    #[serde(default = "default_scope_all")]
    pub scope: String,
    #[serde(default)]
    pub masked_key: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub rpm_limit: u64,
    #[serde(default)]
    pub rpd_limit: Option<u64>,
    #[serde(default)]
    pub rpm_used: u64,
    #[serde(default)]
    pub rpd_used: u64,
    #[serde(default)]
    pub cooldown_secs: u64,
    #[serde(default)]
    pub last_status: Option<u16>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub ready: bool,
}

fn default_scope_all() -> String {
    "all".into()
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GoogleVoiceServiceStatus {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub use_case: Option<String>,
    #[serde(default)]
    pub free_available: bool,
    #[serde(default)]
    pub free_limit: String,
    #[serde(default)]
    pub paid_limit: String,
    #[serde(default)]
    pub fallback: String,
    #[serde(default)]
    pub ready: bool,
    #[serde(default)]
    pub active_keys: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiPoolSnapshot {
    #[serde(default)]
    pub ok: bool,
    #[serde(default = "default_true")]
    pub serial_fallback: bool,
    #[serde(default = "default_true")]
    pub prefer_free_first: bool,
    #[serde(default = "default_true")]
    pub prefer_gemini_tts: bool,
    #[serde(default)]
    pub keys: Vec<ApiPoolKeyStatus>,
    #[serde(default)]
    pub providers: Vec<ApiPoolProvider>,
    #[serde(default)]
    pub google_voice_services: Vec<GoogleVoiceServiceStatus>,
}

#[derive(Clone, Debug, Serialize)]
pub struct AddApiPoolKeyRequest {
    pub provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub tier: String,
    pub scope: String,
    pub key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rpm_limit: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rpd_limit: Option<u64>,
}

pub fn parse_api_pool_json(value: &Value) -> Result<ApiPoolSnapshot, String> {
    serde_json::from_value::<ApiPoolSnapshot>(value.clone())
        .map_err(|e| format!("Invalid API pool payload: {e}"))
}

pub fn fetch_api_pool(force_refresh: bool) -> Result<ApiPoolSnapshot, String> {
    let client = client_with_timeout(if force_refresh { 12_000 } else { 3_000 });
    let tok = read_owner_token();
    let url = engine_api::settings::api_pool(force_refresh);
    let val = get_json(&client, &url, tok.as_deref())?;
    let mut snap = parse_api_pool_json(&val)?;
    enrich_pool_with_live_catalogs(&mut snap, force_refresh);
    Ok(snap)
}

pub fn update_api_pool_config(
    serial_fallback: Option<bool>,
    prefer_free_first: Option<bool>,
    prefer_gemini_tts: Option<bool>,
) -> Result<ApiPoolSnapshot, String> {
    let client = client_with_timeout(3_000);
    let tok = read_owner_token();
    let mut patch = serde_json::Map::new();
    if let Some(v) = serial_fallback {
        patch.insert("serial_fallback".into(), Value::Bool(v));
    }
    if let Some(v) = prefer_free_first {
        patch.insert("prefer_free_first".into(), Value::Bool(v));
    }
    if let Some(v) = prefer_gemini_tts {
        patch.insert("prefer_gemini_tts".into(), Value::Bool(v));
    }
    let url = engine_api::settings::api_pool_config();
    let val = put_json(&client, &url, Value::Object(patch), tok.as_deref())?;
    let mut snap = parse_api_pool_json(&val)?;
    enrich_pool_with_live_catalogs(&mut snap, false);
    Ok(snap)
}

pub fn add_api_pool_key(req: &AddApiPoolKeyRequest) -> Result<ApiPoolSnapshot, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let url = engine_api::settings::api_pool_keys();
    let body = serde_json::to_value(req).map_err(|e| e.to_string())?;
    let val = post_json(&client, &url, body, tok.as_deref())?;
    let mut snap = parse_api_pool_json(&val)?;
    enrich_pool_with_live_catalogs(&mut snap, true);
    Ok(snap)
}

pub fn remove_api_pool_key(id: &str) -> Result<ApiPoolSnapshot, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let url = engine_api::settings::api_pool_key(id);
    let val = delete_json(&client, &url, tok.as_deref())?;
    let mut snap = parse_api_pool_json(&val)?;
    enrich_pool_with_live_catalogs(&mut snap, false);
    Ok(snap)
}

pub fn reset_api_pool_key_cooldown(id: &str) -> Result<ApiPoolSnapshot, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let url = engine_api::settings::api_pool_key_reset(id);
    let val = post_json(&client, &url, json!({}), tok.as_deref())?;
    let mut snap = parse_api_pool_json(&val)?;
    enrich_pool_with_live_catalogs(&mut snap, false);
    Ok(snap)
}

// ── Legacy CLI keys & Incode `admin.json` (`api_fallback` + `api_models`) ────

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LegacyKeyStatus {
    pub provider: String,
    pub name: String,
    pub set: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomApiService {
    pub name: String,
    pub group: String,
    pub format: String,
    pub url: String,
    pub key_env: String,
    pub model: String,
}

fn incode_admin_path() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("INCODE_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed).join("admin.json"));
        }
    }
    user_home().map(|h| h.join(".incode").join("admin.json"))
}

fn legacy_keys_store_path() -> Option<PathBuf> {
    user_home().map(|h| h.join(".incord").join("watchman").join("cli-keys.json"))
}

fn read_legacy_keys_store() -> BTreeMap<String, String> {
    legacy_keys_store_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn load_legacy_cli_keys() -> Vec<LegacyKeyStatus> {
    let stored = read_legacy_keys_store();
    let mut rows: Vec<(String, String)> = Vec::new();

    if let Some(path) = incode_admin_path()
        && let Ok(raw) = fs::read_to_string(&path)
        && let Ok(v) = serde_json::from_str::<Value>(&raw)
    {
        for m in v
            .get("api_models")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            for field in ["key_env", "spend_key_env"] {
                if let Some(name) = m.get(field).and_then(Value::as_str).map(str::trim)
                    && !name.is_empty()
                    && !rows.iter().any(|(p, n)| p == "incode" && n == name)
                {
                    rows.push(("incode".into(), name.into()));
                }
            }
        }
    }

    rows.push(("fx".into(), "AI_GATEWAY_API_KEY".into()));
    rows.push(("grok".into(), "XAI_API_KEY".into()));

    rows.into_iter()
        .map(|(provider, name)| {
            let store_key = format!("{provider}:{name}");
            let set = stored
                .get(&store_key)
                .is_some_and(|v| !v.trim().is_empty())
                || std::env::var(&name)
                    .ok()
                    .is_some_and(|v| !v.trim().is_empty());
            LegacyKeyStatus {
                provider,
                name,
                set,
            }
        })
        .collect()
}

pub fn load_legacy_cli_key(provider: &str, name: &str) -> Option<String> {
    let mut map = read_legacy_keys_store();
    map.remove(&format!("{provider}:{name}"))
        .filter(|v| !v.trim().is_empty())
}

pub fn save_legacy_cli_key(provider: &str, name: &str, value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("API key value cannot be empty.".into());
    }
    let path = legacy_keys_store_path().ok_or("No home directory for CLI key store")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut map = read_legacy_keys_store();
    map.insert(format!("{provider}:{name}"), trimmed.to_string());
    let json = serde_json::to_string_pretty(&map).map_err(|e| e.to_string())?;
    fs::write(&path, format!("{json}\n")).map_err(|e| e.to_string())?;
    if provider == "incode" {
        std::thread::spawn(|| {
            let _ = sync_incode_keys_to_engine();
        });
    }
    Ok(())
}

pub fn remove_legacy_cli_key(provider: &str, name: &str) -> Result<(), String> {
    let path = legacy_keys_store_path().ok_or("No home directory for CLI key store")?;
    let mut map = read_legacy_keys_store();
    map.remove(&format!("{provider}:{name}"));
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&map).map_err(|e| e.to_string())?;
    fs::write(&path, format!("{json}\n")).map_err(|e| e.to_string())?;
    if provider == "incode" {
        std::thread::spawn(|| {
            let _ = sync_incode_keys_to_engine();
        });
    }
    Ok(())
}

/// Copies all Incode BYOK provider API keys into `inmem` (`POST /v1/memory/agents/incode/keys`,
/// 1:1 port of `provider_keys.rs::share_incode_keys` + `incode_keys_engine_sync`).
pub fn sync_incode_keys_to_engine() -> Result<(), String> {
    let keys = load_legacy_cli_keys();
    let stored = read_legacy_keys_store();
    let mut body = serde_json::Map::new();
    for item in keys.into_iter().filter(|k| k.provider == "incode") {
        let store_key = format!("incode:{}", item.name);
        if let Some(val) = stored.get(&store_key).filter(|v| !v.trim().is_empty()) {
            body.insert(item.name, Value::String(val.clone()));
        } else {
            body.insert(item.name, Value::Null);
        }
    }
    if body.is_empty() {
        return Ok(());
    }
    let _ = crate::sync_incode_provider_keys(Value::Object(body))?;
    Ok(())
}

pub fn load_incode_api_fallback_from(path: &Path) -> Vec<String> {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| {
            v.get("api_fallback").and_then(Value::as_array).map(|arr| {
                arr.iter()
                    .filter_map(|e| e.as_str().map(String::from))
                    .collect()
            })
        })
        .unwrap_or_default()
}

pub fn load_incode_api_fallback() -> Vec<String> {
    incode_admin_path()
        .map(|p| load_incode_api_fallback_from(&p))
        .unwrap_or_default()
}

pub fn save_incode_api_fallback_to(path: &Path, entries: &[String]) -> Result<(), String> {
    let mut root = fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .unwrap_or_else(|| json!({}));
    if !root.is_object() {
        root = json!({});
    }
    if let Some(obj) = root.as_object_mut() {
        obj.insert(
            "api_fallback".into(),
            Value::Array(entries.iter().map(|s| Value::String(s.clone())).collect()),
        );
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let out = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    fs::write(path, format!("{out}\n")).map_err(|e| e.to_string())
}

pub fn save_incode_api_fallback(entries: &[String]) -> Result<(), String> {
    let path = incode_admin_path().ok_or("No home directory for Incode admin.json")?;
    save_incode_api_fallback_to(&path, entries)
}

/// Topic: api provider models
/// Registers a user-supplied OpenAI- or Anthropic-compatible custom API endpoint into `admin.json`.
/// Only `url` is strictly required; `group`, `name`, `model`, and `key_env` are optional so local
/// or keyless custom APIs work without forcing dummy parameters.
pub fn add_incode_api_service_to(path: &Path, svc: &CustomApiService) -> Result<(), String> {
    let url = svc.url.trim();
    if url.is_empty() {
        return Err("Endpoint Address (https:// or local http://) is required.".into());
    }
    if !url.starts_with("https://")
        && !url.starts_with("http://127.0.0.1")
        && !url.starts_with("http://localhost")
        && !url.starts_with("http://[::1]")
    {
        return Err("Address must start with https:// (or local loopback http://).".into());
    }
    let host_fallback = url
        .split("://")
        .nth(1)
        .unwrap_or("custom-api")
        .split(['/', ':'])
        .next()
        .filter(|h| !h.is_empty())
        .unwrap_or("custom-api");
    let group = if svc.group.trim().is_empty() {
        host_fallback.to_string()
    } else {
        svc.group.trim().to_string()
    };
    let name = if svc.name.trim().is_empty() {
        let slug: String = group
            .to_ascii_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect();
        let trimmed = slug.trim_matches('-').to_string();
        if trimmed.is_empty() {
            "custom-api".to_string()
        } else {
            trimmed
        }
    } else {
        svc.name.trim().to_ascii_lowercase()
    };
    if !name
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return Err("Service name must be lower-case letters, digits, '-' or '_'.".into());
    }
    // Never let a custom endpoint reuse a built-in provider id so `auth: "none"` cannot apply to built-in routes.
    if API_POOL_PROVIDERS.iter().any(|(id, _, _)| *id == name) {
        return Err(format!(
            "'{name}' is a built-in provider name; pick a distinct custom service name."
        ));
    }
    let key_env = svc.key_env.trim();
    let model = if svc.model.trim().is_empty() {
        "default"
    } else {
        svc.model.trim()
    };
    let fmt = if svc.format == "anthropic" {
        "anthropic"
    } else {
        "openai"
    };

    let mut root = fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .unwrap_or_else(|| json!({}));
    if !root.is_object() {
        root = json!({});
    }
    let models = root
        .as_object_mut()
        .unwrap()
        .entry("api_models")
        .or_insert_with(|| Value::Array(Vec::new()));
    if !models.is_array() {
        *models = Value::Array(Vec::new());
    }
    let arr = models.as_array_mut().unwrap();
    if arr
        .iter()
        .any(|m| m.get("name").and_then(Value::as_str) == Some(name.as_str()))
    {
        return Err(format!("An API service named '{name}' already exists."));
    }
    let mut entry = json!({
        "name": name,
        "group": group,
        "custom": true,
        "format": fmt,
        "url": url,
        "model": model,
        "max_tokens": 0,
        "max_steps": 0,
    });
    // `auth: "none"` is only emitted for custom endpoints (`custom: true`), never built-in providers.
    if key_env.is_empty() {
        entry["auth"] = Value::String("none".into());
    } else {
        entry["key_env"] = Value::String(key_env.into());
    }
    arr.push(entry);

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let out = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    fs::write(path, format!("{out}\n")).map_err(|e| e.to_string())
}

/// Topic: api provider models
/// Saves a custom API service into the user's default `~/.incode/admin.json`.
pub fn add_incode_api_service(svc: &CustomApiService) -> Result<(), String> {
    let path = incode_admin_path().ok_or("No home directory for Incode admin.json")?;
    add_incode_api_service_to(&path, svc)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Topic: tests
    /// Verifies custom API endpoints work with only a URL (optional name, model, and key_env).
    #[test]
    fn custom_api_service_allows_keyless_and_minimal_params() {
        let dir = std::env::temp_dir().join(format!(
            "watchman-custom-api-test-{}",
            std::process::id()
        ));
        let path = dir.join("admin.json");
        let _ = fs::remove_file(&path);
        let svc = CustomApiService {
            name: String::new(),
            group: String::new(),
            format: "openai".into(),
            url: "http://127.0.0.1:11434/v1/chat/completions".into(),
            key_env: String::new(),
            model: String::new(),
        };
        add_incode_api_service_to(&path, &svc).expect("keyless local custom endpoint must save");
        let saved: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        let entry = &saved["api_models"][0];
        assert_eq!(entry["custom"], true);
        assert_eq!(entry["auth"], "none");
        assert_eq!(entry["model"], "default");
        assert!(entry.get("key_env").is_none());
        // Verify custom endpoints cannot collide with a built-in provider id like "openai".
        let builtin_collision = CustomApiService {
            name: "openai".into(),
            group: "OpenAI".into(),
            format: "openai".into(),
            url: "https://api.openai.com/v1/chat/completions".into(),
            key_env: String::new(),
            model: String::new(),
        };
        assert!(
            add_incode_api_service_to(&path, &builtin_collision).is_err(),
            "custom endpoints must never shadow built-in provider names"
        );
        let _ = fs::remove_dir_all(&dir);
    }
}

