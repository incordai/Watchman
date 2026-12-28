//! Exact 1:1 Rust engine API & persistence layer for ALL 8 tabs of Settings › Agents
//! (`AgentsSettings.tsx`, `AgentTokenLimitsSettings.tsx`, `SubagentSettings.tsx`, `BtwSettings.tsx`,
//! `ModelTableSettings.tsx`, `AgentModelsSettings.tsx`, `OrchestratorRolesSettings.tsx`,
//! `WorkloadIdentitySettings.tsx`, `EveryAgentCoverage`).
//! Uses `engine_api::*` exclusively (zero hardcoded `/v1/` paths, 0 MCP).

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::providers::watchman_data_dir;
use crate::{client_with_timeout, delete_json, engine_api, get_json, post_json, read_owner_token};

fn get_inmem(url: &str, timeout_ms: u64) -> Result<Value, String> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    get_json(&client, url, tok.as_deref())
}

fn post_inmem(url: &str, body: Value, timeout_ms: u64) -> Result<Value, String> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    post_json(&client, url, body, tok.as_deref())
}

fn delete_inmem(url: &str, timeout_ms: u64) -> Result<Value, String> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    delete_json(&client, url, tok.as_deref())
}

fn data_file(name: &str) -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(name))
}

fn load_json<T: Default + for<'de> Deserialize<'de>>(name: &str) -> T {
    let Some(p) = data_file(name) else {
        return T::default();
    };
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_json<T: Serialize>(name: &str, val: &T) -> Result<(), String> {
    let p = data_file(name).ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 1: SESSIONS — Heartbeat Timeout, Roadmap, Cache, Popups
// ═══════════════════════════════════════════════════════════════════════════

pub const HEARTBEAT_MIN_CHOICES: [u32; 7] = [0, 5, 10, 15, 20, 30, 60];
pub const HEARTBEAT_IDLE_CHOICES: [u64; 6] = [60, 120, 180, 300, 600, 900];
pub const HEARTBEAT_EXTEND_CHOICES: [u64; 4] = [60, 180, 300, 600];
pub const HEARTBEAT_RETRY_CHOICES: [u32; 4] = [0, 1, 2, 3];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HeartbeatTimeoutConfig {
    pub idle_timeout_secs: u64,
    pub extend_secs: u64,
    pub retries: u32,
    pub fallback_model: String,
}

impl Default for HeartbeatTimeoutConfig {
    fn default() -> Self {
        Self {
            idle_timeout_secs: 300,
            extend_secs: 300,
            retries: 1,
            fallback_model: String::new(),
        }
    }
}

fn parse_heartbeat_timeout(v: &Value) -> HeartbeatTimeoutConfig {
    let s = v.get("settings").unwrap_or(v);
    HeartbeatTimeoutConfig {
        idle_timeout_secs: s
            .get("idle_timeout_secs")
            .and_then(Value::as_u64)
            .unwrap_or(300)
            .clamp(30, 1800),
        extend_secs: s
            .get("extend_secs")
            .and_then(Value::as_u64)
            .unwrap_or(300)
            .clamp(30, 1800),
        retries: s
            .get("retries")
            .and_then(Value::as_u64)
            .unwrap_or(1)
            .min(5) as u32,
        fallback_model: s
            .get("fallback_model")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string(),
    }
}

pub fn fetch_heartbeat_timeout_typed() -> Result<HeartbeatTimeoutConfig, String> {
    let v = get_inmem(&engine_api::settings::heartbeat_timeout(), 3_500)?;
    Ok(parse_heartbeat_timeout(&v))
}

pub fn save_heartbeat_timeout_exact(
    cfg: &HeartbeatTimeoutConfig,
) -> Result<HeartbeatTimeoutConfig, String> {
    let v = post_inmem(
        &engine_api::settings::heartbeat_timeout(),
        json!({
            "idle_timeout_secs": cfg.idle_timeout_secs,
            "extend_secs": cfg.extend_secs,
            "retries": cfg.retries,
            "fallback_model": cfg.fallback_model.trim(),
        }),
        5_000,
    )?;
    Ok(parse_heartbeat_timeout(&v))
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 2: LIMITS — Exact 7 stepped Incode token & context ceilings
// ═══════════════════════════════════════════════════════════════════════════

pub const REPLY_TOKEN_STOPS: [u32; 4] = [30_000, 50_000, 100_000, 0];
pub const CHAT_REPLY_TOKEN_STOPS: [u32; 5] = [8_000, 16_000, 30_000, 50_000, 0];
pub const CONTEXT_WINDOW_STOPS: [u32; 5] = [128_000, 200_000, 500_000, 1_000_000, 0];
pub const MAX_STEPS_STOPS: [u32; 5] = [40, 80, 150, 300, 0];
pub const KEEP_TOOL_TURNS_STOPS: [u32; 5] = [1, 3, 5, 10, 0];
pub const CLI_FOLD_PERCENT_STOPS: [u32; 5] = [60, 75, 85, 95, 0];

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IncodeTokenLimits {
    pub max_tokens: u32,
    pub sub_max_tokens: u32,
    pub chat_max_tokens: u32,
    pub context_window: u32,
    pub max_steps: u32,
    pub keep_tool_turns: u32,
    pub cli_fold_at_percent: u32,
}

impl Default for IncodeTokenLimits {
    fn default() -> Self {
        Self {
            max_tokens: 0,
            sub_max_tokens: 0,
            chat_max_tokens: 30_000,
            context_window: 200_000,
            max_steps: 0,
            keep_tool_turns: 3,
            cli_fold_at_percent: 75,
        }
    }
}

pub fn format_token_stop(value: u32) -> String {
    if value == 0 {
        "Max".into()
    } else if value >= 1_000_000 {
        format!("{}M", value / 1_000_000)
    } else {
        format!("{}K", value / 1_000)
    }
}

pub fn format_steps_stop(value: u32) -> String {
    if value == 0 {
        "Max".into()
    } else {
        format!("{value} steps")
    }
}

pub fn format_keep_turns_stop(value: u32) -> String {
    if value == 0 {
        "Max".into()
    } else if value == 1 {
        "1 turn".into()
    } else {
        format!("{value} turns")
    }
}

pub fn format_cli_fold_stop(value: u32) -> String {
    if value == 0 {
        "Max".into()
    } else {
        format!("{value}%")
    }
}

pub fn load_incode_token_limits() -> IncodeTokenLimits {
    load_json("incode-token-limits.json")
}

pub fn save_incode_token_limits(limits: &IncodeTokenLimits) -> Result<(), String> {
    save_json("incode-token-limits.json", limits)
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 3 & 6: HELPERS (Subagents + /btw) & ORCHESTRATOR ROLES + LOCAL PREFS
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SubagentLimitConfig {
    pub value: u32,
    pub min: u32,
    pub max: u32,
    pub default_val: u32,
    pub why: String,
}

impl Default for SubagentLimitConfig {
    fn default() -> Self {
        Self {
            value: 2,
            min: 1,
            max: 3,
            default_val: 2,
            why: "Each running sub-agent uses its own CLI process and RAM.".into(),
        }
    }
}

fn parse_subagent_limit(v: &Value) -> SubagentLimitConfig {
    let min = v.get("min").and_then(Value::as_u64).unwrap_or(1).max(1) as u32;
    let max = v.get("max").and_then(Value::as_u64).unwrap_or(3).max(min as u64) as u32;
    let default_val = v
        .get("default")
        .and_then(Value::as_u64)
        .unwrap_or(2) as u32;
    let value = v
        .pointer("/settings/max_running")
        .or_else(|| v.get("max_running"))
        .or_else(|| v.get("limit"))
        .and_then(Value::as_u64)
        .unwrap_or(default_val as u64) as u32;
    let why = v
        .get("why")
        .and_then(Value::as_str)
        .unwrap_or("Each running sub-agent uses its own CLI process and RAM.")
        .to_string();
    SubagentLimitConfig {
        value: value.clamp(min, max),
        min,
        max,
        default_val,
        why,
    }
}

pub fn fetch_subagent_limit_typed() -> Result<SubagentLimitConfig, String> {
    let v = get_inmem(&engine_api::settings::subagents(), 3_500)?;
    Ok(parse_subagent_limit(&v))
}

pub fn save_subagent_limit_exact(max_running: u32) -> Result<SubagentLimitConfig, String> {
    let v = post_inmem(
        &engine_api::settings::subagents(),
        json!({ "max_running": max_running }),
        5_000,
    )?;
    Ok(parse_subagent_limit(&v))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderSubagentPref {
    pub enabled: bool,
    pub model: String,
    pub effort: String,
}

impl Default for ProviderSubagentPref {
    fn default() -> Self {
        Self {
            enabled: true,
            model: String::new(),
            effort: String::new(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelEffortPair {
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrchRoleChoice {
    #[serde(default)]
    pub harness: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: String,
    #[serde(default)]
    pub account_id: String,
}

/// Default maximum automated wake attempts allowed within one sliding wake window (`3`).
/// Topic: heartbeat loop
fn default_wake_max_attempts() -> u32 {
    3
}

/// Default sliding wake-rate window length in minutes (`10` min).
/// Topic: heartbeat loop
fn default_wake_window_mins() -> u32 {
    10
}

/// Default toggle for escalating stalled wakes to Proxy when Proxy is active (`true`).
/// Topic: heartbeat loop
fn default_wake_escalate_to_proxy() -> bool {
    true
}

/// Persisted agent runtime preferences (heartbeat cadence, bounded wake caps, and orchestration roles).
///
/// Topic: heartbeat loop
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentsFullPrefs {
    pub heartbeat_mins: u32,
    #[serde(default = "default_wake_max_attempts")]
    pub wake_max_attempts: u32,
    #[serde(default = "default_wake_window_mins")]
    pub wake_window_mins: u32,
    #[serde(default = "default_wake_escalate_to_proxy")]
    pub wake_escalate_to_proxy: bool,
    pub question_popups: bool,
    pub auto_worktree: bool,
    #[serde(default)]
    pub subagent_prefs: BTreeMap<String, ProviderSubagentPref>,
    #[serde(default)]
    pub btw_prefs: BTreeMap<String, ModelEffortPair>,
    #[serde(default)]
    pub bg_cli_models: BTreeMap<String, ModelEffortPair>,
    /// Keyed by `"{lead}:{role}"` (role = `"planner" | "builder" | "reader"`).
    #[serde(default)]
    pub orch_roles: BTreeMap<String, OrchRoleChoice>,
    #[serde(default = "default_lead")]
    pub shown_orch_lead: String,
}

fn default_lead() -> String {
    String::new()
}

impl Default for AgentsFullPrefs {
    /// Builds default agent preferences including the 3-wakes-per-10m bounded wake limiter.
    ///
    /// Topic: heartbeat loop
    fn default() -> Self {
        Self {
            heartbeat_mins: 10,
            wake_max_attempts: default_wake_max_attempts(),
            wake_window_mins: default_wake_window_mins(),
            wake_escalate_to_proxy: default_wake_escalate_to_proxy(),
            question_popups: true,
            auto_worktree: true,
            subagent_prefs: BTreeMap::new(),
            btw_prefs: BTreeMap::new(),
            bg_cli_models: BTreeMap::new(),
            orch_roles: BTreeMap::new(),
            shown_orch_lead: default_lead(),
        }
    }
}

pub fn load_agents_full_prefs() -> AgentsFullPrefs {
    load_json("agents-full-prefs.json")
}

pub fn save_agents_full_prefs(prefs: &AgentsFullPrefs) -> Result<(), String> {
    save_json("agents-full-prefs.json", prefs)
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 4: MODELS — Live Orchestrator Model Table (`GET/POST /orch/models`)
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, Default, PartialEq)]
pub struct OrchModelRow {
    pub agent: String,
    pub model: String,
    pub tier: String,
    pub index: Option<f64>,
    pub price_in: Option<f64>,
    pub price_out: Option<f64>,
    pub deprecated: bool,
    pub owner: bool,
    pub source: String,
    pub efforts: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OrchModelSource {
    pub name: String,
    pub ok: bool,
    pub read: usize,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct OrchModelBars {
    pub simple: f64,
    pub standard: f64,
    pub hard: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct OrchModelTable {
    pub online: bool,
    pub benchmark: String,
    pub price_list: String,
    pub refreshed_ms: Option<i64>,
    pub bars: Option<OrchModelBars>,
    pub sources: Vec<OrchModelSource>,
    pub rows: Vec<OrchModelRow>,
}

fn parse_orch_model_table(v: &Value) -> OrchModelTable {
    let root = v.get("table").unwrap_or(v);
    let bars = root.get("bars").and_then(Value::as_object).map(|b| OrchModelBars {
        simple: b.get("simple").and_then(Value::as_f64).unwrap_or(45.0),
        standard: b.get("standard").and_then(Value::as_f64).unwrap_or(60.0),
        hard: b.get("hard").and_then(Value::as_f64).unwrap_or(72.0),
    });
    let sources = root
        .get("sources")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|s| {
                    let name = s.get("name").and_then(Value::as_str)?.to_string();
                    Some(OrchModelSource {
                        name,
                        ok: s.get("ok").and_then(Value::as_bool).unwrap_or(false),
                        read: s.get("read").and_then(Value::as_u64).unwrap_or(0) as usize,
                        error: s.get("error").and_then(Value::as_str).map(String::from),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let rows = root
        .get("rows")
        .or_else(|| root.get("models"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|r| {
                    let model = r.get("model").and_then(Value::as_str)?.to_string();
                    let agent = r
                        .get("agent")
                        .and_then(Value::as_str)
                        .unwrap_or("api")
                        .to_string();
                    let efforts = r
                        .get("efforts")
                        .and_then(Value::as_array)
                        .map(|e| {
                            e.iter()
                                .filter_map(Value::as_str)
                                .collect::<Vec<_>>()
                                .join(", ")
                        })
                        .unwrap_or_default();
                    Some(OrchModelRow {
                        agent,
                        model,
                        tier: r
                            .get("tier")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        index: r.get("index").and_then(Value::as_f64),
                        price_in: r.get("price_in").and_then(Value::as_f64),
                        price_out: r.get("price_out").and_then(Value::as_f64),
                        deprecated: r.get("deprecated").and_then(Value::as_bool).unwrap_or(false),
                        owner: r.get("owner").and_then(Value::as_bool).unwrap_or(false),
                        source: r
                            .get("source")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        efforts,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    OrchModelTable {
        online: true,
        benchmark: root
            .get("benchmark")
            .and_then(Value::as_str)
            .unwrap_or("Artificial Analysis")
            .to_string(),
        price_list: root
            .get("price_list")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        refreshed_ms: root.get("refreshed_ms").and_then(Value::as_i64),
        bars,
        sources,
        rows,
    }
}

pub fn fetch_orch_model_table() -> Result<OrchModelTable, String> {
    let v = get_inmem(&engine_api::orch::models(), 5_000)?;
    Ok(parse_orch_model_table(&v))
}

pub fn refresh_orch_model_table() -> Result<OrchModelTable, String> {
    let v = post_inmem(&engine_api::orch::models_refresh(), json!({}), 25_000)?;
    Ok(parse_orch_model_table(&v))
}

pub fn correct_orch_model_row(
    agent: &str,
    model: &str,
    index: Option<f64>,
    price_in: Option<f64>,
    price_out: Option<f64>,
    clear: bool,
) -> Result<OrchModelTable, String> {
    let mut body = serde_json::Map::new();
    body.insert("agent".into(), json!(agent));
    body.insert("model".into(), json!(model));
    if clear {
        body.insert("clear".into(), json!(true));
    } else {
        if let Some(v) = index {
            body.insert("index".into(), json!(v));
        }
        if let Some(v) = price_in {
            body.insert("price_in".into(), json!(v));
        }
        if let Some(v) = price_out {
            body.insert("price_out".into(), json!(v));
        }
    }
    let _ = post_inmem(&engine_api::orch::models(), Value::Object(body), 6_000)?;
    fetch_orch_model_table()
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 5: BACKGROUND — Engine Job Models (`GET/POST /memory/settings/agent-models`)
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EngineAgentModels {
    #[serde(default)]
    pub titles: BTreeMap<String, ModelEffortPair>,
    #[serde(default)]
    pub auditor: BTreeMap<String, ModelEffortPair>,
    #[serde(default)]
    pub proxy: BTreeMap<String, ModelEffortPair>,
}

/// Null-safe tolerant parser for `inmem`'s `/memory/settings/agent-models` payload
/// (1:1 with `AgentModelsSettings.tsx::readModels`) so a `null` field never discards the struct.
pub fn parse_engine_agent_models(v: &Value) -> EngineAgentModels {
    let root = v.get("settings").unwrap_or(v);
    let read_map = |key: &str| -> BTreeMap<String, ModelEffortPair> {
        let mut out = BTreeMap::new();
        if let Some(obj) = root.get(key).and_then(Value::as_object) {
            for (agent, entry) in obj {
                if let Some(e) = entry.as_object() {
                    let model = e
                        .get("model")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let effort = e
                        .get("effort")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    out.insert(agent.clone(), ModelEffortPair { model, effort });
                }
            }
        }
        out
    };
    EngineAgentModels {
        titles: read_map("titles"),
        auditor: read_map("auditor"),
        proxy: read_map("proxy"),
    }
}

pub fn fetch_engine_agent_models() -> Result<EngineAgentModels, String> {
    let v = get_inmem(&engine_api::settings::agent_models(), 4_000)?;
    Ok(parse_engine_agent_models(&v))
}

pub fn save_engine_agent_models(models: &EngineAgentModels) -> Result<EngineAgentModels, String> {
    let body = serde_json::to_value(models).map_err(|e| e.to_string())?;
    let v = post_inmem(&engine_api::settings::agent_models(), body, 5_000)?;
    Ok(parse_engine_agent_models(&v))
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 7: IDENTITY — Full WAG Control Plane (`/memory/wag/*`)
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WagProviderRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub issuer: String,
    #[serde(default)]
    pub token_endpoint: String,
    #[serde(default)]
    pub default_audience: String,
    #[serde(default)]
    pub default_scopes: Vec<String>,
    #[serde(default)]
    pub grant_mode: String,
    #[serde(default)]
    pub client_id: Option<String>,
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WagGrantRecord {
    pub jti: String,
    pub agent_id: String,
    pub role: String,
    pub sub: String,
    pub audience: String,
    pub scopes: Vec<String>,
    pub exp_ms: i64,
    pub revoked: bool,
    pub exchange_count: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WagAuditRecord {
    pub id: String,
    pub action: String,
    pub detail: String,
    pub agent_id: String,
    pub ok: bool,
    pub ts_ms: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WagFullSnapshot {
    pub online: bool,
    pub issuer: String,
    pub jwks_url: String,
    pub jwks_json: String,
    pub token_endpoint: String,
    pub active_kid: String,
    pub providers: Vec<WagProviderRecord>,
    pub grants: Vec<WagGrantRecord>,
    pub audit: Vec<WagAuditRecord>,
}

pub fn fetch_wag_full_snapshot() -> WagFullSnapshot {
    let mut out = WagFullSnapshot {
        issuer: crate::inmem_base_url(),
        jwks_url: engine_api::wag::jwks(),
        token_endpoint: format!("{}/oauth/token", crate::inmem_base_url()),
        ..Default::default()
    };
    if let Ok(v) = get_inmem(&engine_api::wag::status(), 3_500) {
        out.online = true;
        if let Some(s) = v.get("issuer").and_then(Value::as_str) {
            out.issuer = s.to_string();
        }
        if let Some(s) = v.get("jwks_url").and_then(Value::as_str) {
            out.jwks_url = s.to_string();
        }
        if let Some(s) = v.get("token_endpoint").and_then(Value::as_str) {
            out.token_endpoint = s.to_string();
        }
        out.active_kid = v
            .get("active_kid")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if let Some(arr) = v.get("providers").and_then(Value::as_array) {
            out.providers = arr
                .iter()
                .filter_map(|p| serde_json::from_value(p.clone()).ok())
                .collect();
        }
    }
    if let Ok(jv) = get_inmem(&out.jwks_url, 3_500)
        && let Ok(pretty) = serde_json::to_string_pretty(&jv)
    {
        out.jwks_json = pretty;
    }
    if let Ok(v) = get_inmem(&engine_api::wag::grants(), 3_500)
        && let Some(arr) = v
            .get("grants")
            .and_then(Value::as_array)
            .or_else(|| v.as_array())
    {
        for g in arr {
            let Some(jti) = g.get("jti").and_then(Value::as_str) else {
                continue;
            };
            out.grants.push(WagGrantRecord {
                jti: jti.to_string(),
                agent_id: g
                    .get("agent_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                role: g
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                sub: g
                    .get("sub")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                audience: g
                    .get("audience")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                scopes: g
                    .get("scopes")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(String::from)
                            .collect()
                    })
                    .unwrap_or_default(),
                exp_ms: g.get("exp_ms").and_then(Value::as_i64).unwrap_or(0),
                revoked: g.get("revoked").and_then(Value::as_bool).unwrap_or(false),
                exchange_count: g.get("exchange_count").and_then(Value::as_u64).unwrap_or(0),
            });
        }
    }
    if let Ok(v) = get_inmem(&engine_api::wag::audit(), 3_500)
        && let Some(arr) = v
            .get("entries")
            .or_else(|| v.get("audit"))
            .or_else(|| v.get("events"))
            .and_then(Value::as_array)
            .or_else(|| v.as_array())
    {
        for ev in arr.iter().take(30) {
            out.audit.push(WagAuditRecord {
                id: ev
                    .get("id")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .or_else(|| ev.get("id").and_then(Value::as_i64).map(|n| n.to_string()))
                    .unwrap_or_default(),
                action: ev
                    .get("action")
                    .and_then(Value::as_str)
                    .unwrap_or("event")
                    .to_string(),
                detail: ev
                    .get("detail")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                agent_id: ev
                    .get("agent_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                ok: ev.get("ok").and_then(Value::as_bool).unwrap_or(true),
                ts_ms: ev.get("ts_ms").and_then(Value::as_i64).unwrap_or(0),
            });
        }
    }
    out
}

pub fn upsert_wag_provider_typed(prov: &WagProviderRecord) -> Result<(), String> {
    let body = serde_json::to_value(prov).map_err(|e| e.to_string())?;
    post_inmem(&engine_api::wag::providers(), body, 6_000)?;
    Ok(())
}

pub fn delete_wag_provider_typed(id: &str) -> Result<(), String> {
    delete_inmem(&engine_api::wag::provider(id), 5_000)?;
    Ok(())
}

fn decode_base64url(input: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => break,
            _ => continue,
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    String::from_utf8(bytes).ok()
}

/// Decodes a compact JWT (`header.payload.sig`) into a pretty header + claims preview string.
pub fn decode_jwt_preview(token: &str) -> Option<String> {
    let mut parts = token.trim().split('.');
    let h_raw = decode_base64url(parts.next()?)?;
    let p_raw = decode_base64url(parts.next()?)?;
    let h_val: Value = serde_json::from_str(&h_raw).ok()?;
    let p_val: Value = serde_json::from_str(&p_raw).ok()?;
    let h_pretty = serde_json::to_string_pretty(&h_val).ok()?;
    let p_pretty = serde_json::to_string_pretty(&p_val).ok()?;
    Some(format!("Header:\n{h_pretty}\n\nClaims:\n{p_pretty}"))
}

pub fn mint_and_exchange_wag_typed(
    agent_id: &str,
    role: &str,
    scopes: &[String],
    ttl_secs: u64,
    provider_id: Option<&str>,
) -> Result<String, String> {
    let issued = post_inmem(
        &engine_api::wag::issue(),
        json!({
            "agent_id": agent_id.trim(),
            "role": role.trim(),
            "scopes": scopes,
            "ttl_secs": ttl_secs.clamp(30, 3600),
            "actor_sub": "urn:incord:owner:local",
        }),
        6_000,
    )?;
    let grant = issued.get("grant").unwrap_or(&issued);
    let jti = grant
        .get("jti")
        .or_else(|| issued.get("jti"))
        .and_then(Value::as_str)
        .unwrap_or("issued");
    let wag_token = grant
        .get("wag_token")
        .or_else(|| issued.get("wag_token"))
        .or_else(|| grant.get("token"))
        .or_else(|| issued.get("token"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if wag_token.is_empty() {
        return Ok(format!("Minted WAG {jti}"));
    }
    let mut ex_body = serde_json::Map::new();
    ex_body.insert("wag_token".into(), json!(wag_token));
    ex_body.insert("scope".into(), json!(scopes.join(" ")));
    if let Some(pid) = provider_id.filter(|s| !s.trim().is_empty()) {
        ex_body.insert("provider_id".into(), json!(pid));
    }
    let exchanged = post_inmem(&engine_api::wag::exchange(), Value::Object(ex_body), 8_000)?;
    let mode = exchanged
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("local");
    let scope = exchanged
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("");
    let exp = exchanged
        .get("expires_in")
        .and_then(Value::as_u64)
        .unwrap_or(ttl_secs);
    let mut out = format!(
        "Minted WAG {jti} -> exchanged via {mode} (scope: {scope}, expires_in: {exp}s)"
    );
    if let Some(preview) = decode_jwt_preview(wag_token) {
        out.push_str("\n\n");
        out.push_str(&preview);
    }
    Ok(out)
}

pub fn revoke_wag_jti_typed(jti: &str) -> Result<(), String> {
    post_inmem(&engine_api::wag::revoke(), json!({ "jti": jti }), 5_000)?;
    Ok(())
}

/// Checks whether the Windows Antigravity worktree sandbox binary (`insbx`) is installed
/// AND its run-pool actually confines writes (`insbx check -w <temp>`).
/// Delegates to the single canonical implementation in `crate::agents::os_sandbox`.
pub fn detect_windows_sandbox_status() -> (bool, bool) {
    crate::agents::os_sandbox::detect_windows_sandbox_real()
}

/// Runs `insbx setup-windows --pool 4` with UAC elevation on Windows and verifies readiness
/// via `insbx check`, guarded by a single-flight lock in `crate::agents::os_sandbox`.
pub fn run_windows_sandbox_setup_action_engine() -> Result<String, String> {
    match crate::agents::os_sandbox::run_windows_sandbox_setup()? {
        s if s == "ready" => Ok("Windows sandbox run-pool is set up and ready.".into()),
        s if s == "declined" => {
            Err("Windows' permission was not given, so nothing changed.".into())
        }
        other => Ok(other),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_engine_agent_models_handles_nulls_and_missing_fields() {
        let payload = json!({
            "settings": {
                "titles": null,
                "auditor": {
                    "codex": { "model": "gpt-6.2-sol", "effort": null },
                    "agy": { "model": null, "effort": "low" }
                },
                "proxy": {
                    "engine": { "model": "incord-mini", "effort": "low" }
                }
            }
        });
        let parsed = parse_engine_agent_models(&payload);
        assert!(parsed.titles.is_empty());
        assert_eq!(parsed.auditor["codex"].model, "gpt-6.2-sol");
        assert_eq!(parsed.auditor["codex"].effort, "");
        assert_eq!(parsed.auditor["agy"].effort, "low");
        assert_eq!(parsed.proxy["engine"].model, "incord-mini");
    }

    #[test]
    fn agents_full_prefs_default_has_no_hardcoded_claude_and_ten_min_heartbeat() {
        let prefs = AgentsFullPrefs::default();
        assert_eq!(prefs.heartbeat_mins, 10);
        assert!(prefs.shown_orch_lead.is_empty());
        assert_eq!(HEARTBEAT_MIN_CHOICES, [0, 5, 10, 15, 20, 30, 60]);
    }
}
