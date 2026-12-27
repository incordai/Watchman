//! Complete typed HTTP & persistence layer for all 11 Agent-section Settings pages:
//! Agents, Chat, Design, Research, Voice, Local Models, Skills, Plugins, Guards, and Rules.
//! Uses `engine_api::*` exclusively (zero hardcoded `/v1/` paths, zero mocks, 0 MCP).

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::providers::watchman_data_dir;
use crate::{
    client_with_timeout, delete_json_body, engine_api, get_json, patch_json, post_json,
    read_owner_token,
};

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

fn delete_inmem_body(url: &str, body: Value, timeout_ms: u64) -> Result<Value, String> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    delete_json_body(&client, url, body, tok.as_deref())
}

fn patch_inmem(url: &str, body: Value, timeout_ms: u64) -> Result<Value, String> {
    let client = client_with_timeout(timeout_ms);
    let tok = read_owner_token();
    patch_json(&client, url, body, tok.as_deref())
}

fn prefs_path(file: &str) -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(file))
}

fn load_prefs_json<T: Default + for<'de> Deserialize<'de>>(file: &str) -> T {
    let Some(p) = prefs_path(file) else {
        return T::default();
    };
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_prefs_json<T: Serialize>(file: &str, val: &T) -> Result<(), String> {
    let p = prefs_path(file).ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. SETTINGS › AGENTS
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentPrefs {
    pub heartbeat_mins: u32,
    pub question_popups: bool,
    pub auto_worktree: bool,
    pub coding_max_tokens: String,
    pub subagent_max_tokens: String,
    pub chat_max_tokens: String,
    pub context_window: String,
    pub max_tool_steps: u32,
    pub keep_tool_turns: u32,
    pub subagent_model: String,
    pub btw_model: String,
}

impl Default for AgentPrefs {
    fn default() -> Self {
        Self {
            heartbeat_mins: 5,
            question_popups: true,
            auto_worktree: true,
            coding_max_tokens: "max".into(),
            subagent_max_tokens: "16000".into(),
            chat_max_tokens: "30000".into(),
            context_window: "auto".into(),
            max_tool_steps: 40,
            keep_tool_turns: 8,
            subagent_model: "auto".into(),
            btw_model: "auto".into(),
        }
    }
}

pub fn load_agent_prefs() -> AgentPrefs {
    load_prefs_json("agent-settings.json")
}

pub fn save_agent_prefs(prefs: &AgentPrefs) -> Result<(), String> {
    save_prefs_json("agent-settings.json", prefs)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AgentEngineStatus {
    pub subagent_limit: u32,
    pub roadmap_on: bool,
    pub heartbeat_idle_secs: u64,
    pub heartbeat_extend_secs: u64,
    pub heartbeat_retries: u32,
    pub wag_issuer: String,
    pub wag_jwks_url: String,
    pub wag_active_grants: usize,
    pub orch_models_count: usize,
}

pub fn fetch_agent_engine_status() -> AgentEngineStatus {
    let mut out = AgentEngineStatus {
        subagent_limit: 4,
        roadmap_on: true,
        heartbeat_idle_secs: 180,
        heartbeat_extend_secs: 120,
        heartbeat_retries: 2,
        ..Default::default()
    };
    if let Ok(v) = get_inmem(&engine_api::settings::subagents(), 3_000)
        && let Some(n) = v
            .pointer("/settings/max_running")
            .or_else(|| v.get("max_running"))
            .or_else(|| v.get("max_concurrent"))
            .or_else(|| v.get("limit"))
            .and_then(Value::as_u64)
    {
        out.subagent_limit = (n as u32).clamp(1, 16);
    }
    if let Ok(v) = get_inmem(&engine_api::settings::roadmap(), 3_000)
        && let Some(on) = v.get("on").or_else(|| v.get("enabled")).and_then(Value::as_bool)
    {
        out.roadmap_on = on;
    }
    if let Ok(v) = get_inmem(&engine_api::settings::heartbeat_timeout(), 3_000) {
        let s = v.get("settings").unwrap_or(&v);
        if let Some(n) = s
            .get("idle_timeout_secs")
            .or_else(|| s.get("idle_secs"))
            .and_then(Value::as_u64)
        {
            out.heartbeat_idle_secs = n;
        }
        if let Some(n) = s.get("extend_secs").and_then(Value::as_u64) {
            out.heartbeat_extend_secs = n;
        }
        if let Some(n) = s
            .get("retries")
            .or_else(|| s.get("max_retries"))
            .and_then(Value::as_u64)
        {
            out.heartbeat_retries = n as u32;
        }
    }
    if let Ok(v) = get_inmem(&engine_api::wag::status(), 3_000) {
        out.wag_issuer = v
            .get("issuer")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        out.wag_jwks_url = v
            .get("jwks_url")
            .or_else(|| v.get("jwks"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        out.wag_active_grants = v
            .get("active_grant_count")
            .or_else(|| v.get("active_grants"))
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize;
    }
    if let Ok(v) = get_inmem(&engine_api::orch::models(), 3_000) {
        out.orch_models_count = v
            .get("rows")
            .or_else(|| v.get("models"))
            .and_then(Value::as_array)
            .map(Vec::len)
            .unwrap_or(0);
    }
    out
}

pub fn save_subagent_limit_typed(limit: u32) -> Result<(), String> {
    let clamped = limit.clamp(1, 16);
    post_inmem(
        &engine_api::settings::subagents(),
        json!({ "max_running": clamped }),
        5_000,
    )?;
    Ok(())
}

pub fn save_heartbeat_timeout_typed(
    idle_secs: u64,
    extend_secs: u64,
    max_retries: u32,
) -> Result<(), String> {
    post_inmem(
        &engine_api::settings::heartbeat_timeout(),
        json!({
            "idle_timeout_secs": idle_secs,
            "extend_secs": extend_secs,
            "retries": max_retries,
        }),
        5_000,
    )?;
    Ok(())
}

pub fn wag_issue_typed(subject: &str, scope: &str) -> Result<String, String> {
    let scopes: Vec<&str> = scope
        .split(|c: char| c.is_whitespace() || c == ',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let val = post_inmem(
        &engine_api::wag::issue(),
        json!({ "agent_id": subject.trim(), "scopes": scopes }),
        5_000,
    )?;
    let grant = val.get("grant").unwrap_or(&val);
    Ok(grant
        .get("wag_token")
        .or_else(|| grant.get("jti"))
        .or_else(|| val.get("token"))
        .or_else(|| val.get("id"))
        .and_then(Value::as_str)
        .unwrap_or("issued")
        .to_string())
}

pub fn fetch_mcp_sources_list() -> Vec<String> {
    let Ok(val) = crate::agents::fetch_mcp_sources() else {
        return Vec::new();
    };
    val.get("sources")
        .and_then(Value::as_array)
        .or_else(|| val.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    item.as_str()
                        .map(String::from)
                        .or_else(|| {
                            item.get("name")
                                .or_else(|| item.get("id"))
                                .and_then(Value::as_str)
                                .map(String::from)
                        })
                })
                .collect()
        })
        .unwrap_or_default()
}

// ═══════════════════════════════════════════════════════════════════════════
// 2. SETTINGS › CHAT
// ═══════════════════════════════════════════════════════════════════════════

/// Persisted Settings > Chat preferences including UMA Chat's isolated default agent/model.
/// Topic: chat prefs
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatPrefs {
    /// `"full"` | `"chat"`
    pub transcript_layout: String,
    pub anchor_prompts: bool,
    pub paced_reveal: bool,
    pub read_attachments_locally: bool,
    pub open_links_in_watchman: bool,
    pub chat_agent_tools: bool,
    #[serde(default = "default_true")]
    pub chat_incord_tools: bool,
    /// `"auto"` | `"steer"` | `"queue"`
    pub follow_up_behavior: String,
    /// `"inline"` | `"compact"`
    pub model_controls: String,
    pub format_on_save: bool,
    /// `"split"` | `"unified"`
    pub diff_viewer: String,
    pub composer_mascot: bool,
    pub minibar_pet: bool,
    #[serde(default = "default_true")]
    pub minibar_pet_toggle: bool,
    #[serde(default = "default_true")]
    pub minibar_grip: bool,
    pub empty_games: bool,
    pub browser_auto_snapshot: bool,
    /// Comma-separated UI file extensions for auto-snapshot (empty = default list).
    #[serde(default = "default_browser_ui_kinds")]
    pub browser_ui_kinds: String,
    /// Optional non-localhost dev server URL (Docker/LAN) + allowed `browser.eval` origin.
    #[serde(default)]
    pub browser_dev_url: String,
    pub capture_enabled: bool,
    pub capture_send: bool,
    pub capture_keep_days: u32,
    // Persisted UMA Chat-page-only agent & model so Chat never shares or overwrites Workspace project models.
    #[serde(default)]
    pub uma_chat_agent: String,
    #[serde(default)]
    pub uma_chat_model: String,
}

fn default_true() -> bool {
    true
}

fn default_browser_ui_kinds() -> String {
    ".tsx, .jsx, .css, .scss, .html, .svg, .vue, .svelte".into()
}

impl Default for ChatPrefs {
    /// Returns the baseline Settings > Chat preferences with isolated empty UMA Chat model overrides.
    /// Topic: chat prefs
    fn default() -> Self {
        Self {
            transcript_layout: "full".into(),
            anchor_prompts: false,
            paced_reveal: true,
            read_attachments_locally: true,
            open_links_in_watchman: true,
            chat_agent_tools: true,
            chat_incord_tools: true,
            follow_up_behavior: "auto".into(),
            model_controls: "menu".into(),
            format_on_save: false,
            diff_viewer: "editor".into(),
            composer_mascot: true,
            minibar_pet: true,
            minibar_pet_toggle: true,
            minibar_grip: true,
            empty_games: true,
            browser_auto_snapshot: true,
            browser_ui_kinds: default_browser_ui_kinds(),
            browser_dev_url: String::new(),
            capture_enabled: true,
            capture_send: true,
            capture_keep_days: 7,
            // Default UMA Chat page agent/model starts empty until the user picks one for Chat.
            uma_chat_agent: String::new(),
            uma_chat_model: String::new(),
        }
    }
}

pub fn load_chat_prefs() -> ChatPrefs {
    load_prefs_json("chat-settings.json")
}

pub fn save_chat_prefs(prefs: &ChatPrefs) -> Result<(), String> {
    save_prefs_json("chat-settings.json", prefs)
}

// ═══════════════════════════════════════════════════════════════════════════
// 3. SETTINGS › DESIGN
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StudioModelRecord {
    pub id: String,
    pub label: String,
    pub provider_label: String,
    /// `"image"` | `"video"` | `"3d"` | `"audio"`
    pub modality: String,
    #[serde(default)]
    pub custom: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DesignPrefs {
    pub assistant_model: String,
    pub default_image_model: String,
    pub default_video_model: String,
    pub default_3d_model: String,
    pub default_audio_model: String,
    #[serde(default)]
    pub disabled_model_ids: Vec<String>,
    #[serde(default)]
    pub custom_models: Vec<StudioModelRecord>,
}

impl Default for DesignPrefs {
    fn default() -> Self {
        Self {
            assistant_model: "auto".into(),
            default_image_model: "auto".into(),
            default_video_model: "auto".into(),
            default_3d_model: "auto".into(),
            default_audio_model: "auto".into(),
            disabled_model_ids: Vec::new(),
            custom_models: Vec::new(),
        }
    }
}

pub fn load_design_prefs() -> DesignPrefs {
    load_prefs_json("design-models.json")
}

pub fn save_design_prefs(prefs: &DesignPrefs) -> Result<(), String> {
    save_prefs_json("design-models.json", prefs)
}

pub fn fetch_studio_models_typed() -> Result<Vec<StudioModelRecord>, String> {
    let val = get_inmem(&engine_api::studio::models(), 5_000)?;
    let arr = val
        .get("models")
        .or_else(|| val.get("data"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for item in arr {
        let Some(id) = item.get("id").and_then(Value::as_str) else {
            continue;
        };
        let label = item
            .get("label")
            .or_else(|| item.get("name"))
            .and_then(Value::as_str)
            .unwrap_or(id)
            .to_string();
        let provider_label = item
            .get("providerLabel")
            .or_else(|| item.get("provider"))
            .and_then(Value::as_str)
            .unwrap_or("Studio")
            .to_string();
        let modality = item
            .get("modality")
            .and_then(Value::as_str)
            .map(String::from)
            .or_else(|| {
                item.get("categories")
                    .and_then(Value::as_array)
                    .and_then(|c| c.first())
                    .and_then(Value::as_str)
                    .map(|c| match c {
                        "video" => "video".into(),
                        "audio" => "audio".into(),
                        "3d" | "other" => "3d".into(),
                        _ => "image".into(),
                    })
            })
            .unwrap_or_else(|| "image".into());
        out.push(StudioModelRecord {
            id: id.to_string(),
            label,
            provider_label,
            modality,
            custom: false,
        });
    }
    Ok(out)
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. SETTINGS › RESEARCH
// ═══════════════════════════════════════════════════════════════════════════

pub const RESEARCH_SOURCES: [(&str, &str, &str); 12] = [
    ("web", "Web Search", "Search results from the web engine chosen below."),
    ("news", "Curated News", "Category-isolated RSS news within your timing window."),
    ("markets", "Markets", "Live stocks, ETFs, forex, and commodities (0 MCP)."),
    ("crypto", "Crypto", "Live spot quotes, technicals, funding rates & on-chain stats."),
    ("edgar", "SEC EDGAR", "Live 10-K, 10-Q, 8-K, Form 4 filings and submissions."),
    ("docs", "Official Docs", "Live docs.rs, PyPI, npm, MDN, and Go documentation."),
    ("reddit", "Reddit", "Threads and top comments directly from Reddit."),
    ("hackernews", "Hacker News", "Stories, points, and comments from HN search."),
    ("youtube", "YouTube", "Videos, views, and available captions."),
    ("polymarket", "Polymarket", "Open prediction markets and live odds."),
    ("github", "GitHub", "Issues and pull requests sorted by reactions."),
    ("x", "X / Twitter", "Posts and replies through your X connector."),
];

pub const RESEARCH_KEY_PROVIDERS: [(&str, &str); 10] = [
    ("semantic_scholar", "Semantic Scholar"),
    ("openalex", "OpenAlex"),
    ("perplexity", "Perplexity"),
    ("exa", "Exa"),
    ("google", "Google Search API Key"),
    ("google_engine_id", "Google Search Engine ID"),
    ("brave", "Brave Search"),
    ("tavily", "Tavily"),
    ("serpapi", "SerpAPI"),
    ("jina", "Jina Reader"),
];

pub const RESEARCH_NEWS_CATEGORIES: [(&str, &str); 16] = [
    ("auto", "Auto (isolated by topic)"),
    ("news", "World & General News"),
    ("finance", "Finance & Markets"),
    ("tech", "Tech & AI"),
    ("crypto", "Crypto & Web3"),
    ("geopolitics", "Geopolitics"),
    ("central_bank", "Central Banks & Macro"),
    ("science", "Science & Space"),
    ("health", "Health & Biotech"),
    ("environment", "Climate & Environment"),
    ("politics", "Politics & Policy"),
    ("entertainment", "Entertainment & Media"),
    ("sports", "Sports"),
    ("automotive", "Automotive & EVs"),
    ("real_estate", "Real Estate & Housing"),
    ("all", "All Categories"),
];

pub const RESEARCH_WINDOW_CHOICES: [(&str, &str); 7] = [
    ("4h", "4h"),
    ("12h", "12h"),
    ("24h", "24h"),
    ("7d", "7d"),
    ("14d", "14d"),
    ("30d", "30d"),
    ("90d", "90d"),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResearchWebProviderSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub free_searches: u32,
    /// `"day"` | `"month"` | `"once"` | `""` (builtin)
    pub quota_period: &'static str,
    pub filters_by_date: bool,
    pub max_days: Option<u32>,
    pub words: &'static str,
    pub note: Option<&'static str>,
}

pub const RESEARCH_WEB_PROVIDERS: [ResearchWebProviderSpec; 8] = [
    ResearchWebProviderSpec {
        id: "builtin",
        name: "Built-in",
        free_searches: 0,
        quota_period: "",
        filters_by_date: true,
        max_days: None,
        words: "The memory engine's own web search (free).",
        note: None,
    },
    ResearchWebProviderSpec {
        id: "perplexity",
        name: "Perplexity",
        free_searches: 0,
        quota_period: "month",
        filters_by_date: true,
        max_days: None,
        words: "Every search is paid ($5 per 1,000), so it runs only with paid use allowed. Up to 50 searches a second.",
        note: None,
    },
    ResearchWebProviderSpec {
        id: "exa",
        name: "Exa",
        free_searches: 1_428,
        quota_period: "month",
        filters_by_date: true,
        max_days: None,
        words: "About 1,400 free searches a month ($10 of credits), then $7 per 1,000. Up to 10 a second.",
        note: None,
    },
    ResearchWebProviderSpec {
        id: "google",
        name: "Google Programmable Search",
        free_searches: 100,
        quota_period: "day",
        filters_by_date: true,
        max_days: None,
        words: "100 free searches a day, then $5 per 1,000 (up to 10,000 a day). Paced at 60 a minute.",
        note: Some("Google closed this API to new customers; existing ones can use it until January 1, 2027."),
    },
    ResearchWebProviderSpec {
        id: "brave",
        name: "Brave Search",
        free_searches: 1_000,
        quota_period: "month",
        filters_by_date: true,
        max_days: None,
        words: "About 1,000 free searches a month ($5 of credits), then $5 per 1,000. Up to 50 a second.",
        note: None,
    },
    ResearchWebProviderSpec {
        id: "tavily",
        name: "Tavily",
        free_searches: 1_000,
        quota_period: "month",
        filters_by_date: true,
        max_days: None,
        words: "1,000 free searches a month, then pay as you go ($0.008 each) if enabled. Up to 100 a minute.",
        note: None,
    },
    ResearchWebProviderSpec {
        id: "serpapi",
        name: "SerpApi",
        free_searches: 250,
        quota_period: "month",
        filters_by_date: true,
        max_days: Some(365),
        words: "250 free searches a month, 50 an hour; paid plans add searches, they don't bill past the plan.",
        note: None,
    },
    ResearchWebProviderSpec {
        id: "jina",
        name: "Jina",
        free_searches: 1_000,
        quota_period: "once",
        filters_by_date: false,
        max_days: None,
        words: "About 1,000 free searches once (10M tokens), then paid tokens. Up to 100 a minute. Can't search by date.",
        note: Some("Jina cannot search by date: its results are dated where the page says, and filtered to the window after."),
    },
];

pub fn research_web_provider_spec(id: &str) -> &'static ResearchWebProviderSpec {
    RESEARCH_WEB_PROVIDERS
        .iter()
        .find(|p| p.id.eq_ignore_ascii_case(id))
        .unwrap_or(&RESEARCH_WEB_PROVIDERS[0])
}

/// Exact 1:1 port of `ResearchWebSearch.tsx::webWindowNote`: returns a hint when the selected
/// paid web search provider cannot filter by date or covers fewer days than `prefs.window`.
pub fn research_web_window_note(prefs: &ResearchPrefs) -> Option<String> {
    if prefs.web_search == "builtin" {
        return None;
    }
    let spec = research_web_provider_spec(&prefs.web_search);
    if !spec.filters_by_date {
        return Some(format!(
            "{} can't search by date: its results are filtered to the window afterwards.",
            spec.name
        ));
    }
    let window_days = match prefs.window.as_str() {
        "4h" | "12h" | "24h" => 1u32,
        "7d" => 7,
        "14d" => 14,
        "30d" => 30,
        "90d" => 90,
        other => other.trim_end_matches('d').parse::<u32>().unwrap_or(1),
    };
    if let Some(max_days) = spec.max_days
        && max_days < window_days
    {
        return Some(format!(
            "{} searches back {max_days} days at most, so its part covers {max_days} of the {window_days} days.",
            spec.name
        ));
    }
    None
}

/// Exact `researchSettings.ts:60-74`: ONLY these 7 sources start ON by default
/// (`markets`, `crypto`, `edgar`, `docs`, and `x` default OFF).
fn default_research_sources() -> Vec<String> {
    ["web", "news", "reddit", "hackernews", "youtube", "polymarket", "github"]
        .into_iter()
        .map(String::from)
        .collect()
}

fn default_auto_str() -> String {
    "auto".into()
}

fn default_builtin_str() -> String {
    "builtin".into()
}

fn default_window_str() -> String {
    "24h".into()
}

fn default_depth_str() -> String {
    "default".into()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResearchPrefs {
    #[serde(default)]
    pub provider: String,
    /// Legacy single-provider model field kept for backward-compat deserialization.
    #[serde(default)]
    pub model: String,
    /// Legacy single-provider effort field kept for backward-compat deserialization.
    #[serde(default)]
    pub effort: String,
    /// Per-CLI / per-API-source research model selection (1:1 with `ResearchSettings.tsx`).
    #[serde(default)]
    pub models: BTreeMap<String, String>,
    /// Per-CLI / per-API-source research effort selection.
    #[serde(default)]
    pub efforts: BTreeMap<String, String>,
    #[serde(default = "default_research_sources")]
    pub enabled_sources: Vec<String>,
    #[serde(default = "default_auto_str")]
    pub news_category: String,
    #[serde(default = "default_builtin_str")]
    pub web_search: String,
    #[serde(default)]
    pub allow_paid: Vec<String>,
    /// Connector IDs bound per site (`"reddit"`, `"x"`, `"github"`), 1:1 with `researchSettings.ts`.
    #[serde(default)]
    pub connectors: BTreeMap<String, String>,
    /// `"4h"` | `"12h"` | `"24h"` | `"7d"` | `"14d"` | `"30d"` | `"90d"`
    #[serde(default = "default_window_str")]
    pub window: String,
    /// `"quick"` | `"default"` | `"deep"`
    #[serde(default = "default_depth_str")]
    pub depth: String,
}

impl Default for ResearchPrefs {
    fn default() -> Self {
        Self {
            provider: String::new(),
            model: String::new(),
            effort: String::new(),
            models: BTreeMap::new(),
            efforts: BTreeMap::new(),
            enabled_sources: default_research_sources(),
            news_category: default_auto_str(),
            web_search: default_builtin_str(),
            allow_paid: Vec::new(),
            connectors: BTreeMap::new(),
            window: default_window_str(),
            depth: default_depth_str(),
        }
    }
}

impl ResearchPrefs {
    /// Returns the saved research model for `prov`, migrating from legacy single `model` if needed.
    pub fn model_for(&self, prov: &str) -> String {
        if let Some(m) = self.models.get(prov) {
            return m.clone();
        }
        if !self.model.is_empty() && self.provider.eq_ignore_ascii_case(prov) {
            return self.model.clone();
        }
        String::new()
    }

    /// Returns the saved research effort for `prov`, migrating from legacy single `effort` if needed.
    pub fn effort_for(&self, prov: &str) -> String {
        if let Some(e) = self.efforts.get(prov) {
            return e.clone();
        }
        if !self.effort.is_empty() && self.provider.eq_ignore_ascii_case(prov) {
            return self.effort.clone();
        }
        String::new()
    }

    pub fn set_model_for(&mut self, prov: &str, model: String) {
        let trimmed = model.trim().to_string();
        if trimmed.is_empty() {
            self.models.remove(prov);
        } else {
            self.models.insert(prov.to_string(), trimmed.clone());
        }
        if self.provider.eq_ignore_ascii_case(prov) {
            self.model = trimmed;
        }
    }

    pub fn set_effort_for(&mut self, prov: &str, effort: String) {
        let trimmed = effort.trim().to_string();
        if trimmed.is_empty() {
            self.efforts.remove(prov);
        } else {
            self.efforts.insert(prov.to_string(), trimmed.clone());
        }
        if self.provider.eq_ignore_ascii_case(prov) {
            self.effort = trimmed;
        }
    }

    /// Migrates legacy single `(provider, model, effort)` fields into per-CLI maps in place.
    pub fn migrate_legacy_maps(&mut self) {
        let p = self.provider.trim().to_string();
        if !p.is_empty() && p != "auto" {
            if !self.model.trim().is_empty() && !self.models.contains_key(&p) {
                self.models.insert(p.clone(), self.model.trim().to_string());
            }
            if !self.effort.trim().is_empty() && !self.efforts.contains_key(&p) {
                self.efforts.insert(p, self.effort.trim().to_string());
            }
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ResearchKeyStatus {
    pub id: String,
    pub label: String,
    pub saved: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResearchProviderUsage {
    pub day_count: u64,
    pub month_count: u64,
    pub total: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ResearchEngineSettingsSnapshot {
    pub web_search: String,
    pub allow_paid: Vec<String>,
    pub usage: BTreeMap<String, ResearchProviderUsage>,
}

pub fn load_research_prefs() -> ResearchPrefs {
    let mut prefs: ResearchPrefs = load_prefs_json("research-settings.json");
    prefs.migrate_legacy_maps();
    prefs
}

pub fn save_research_prefs(prefs: &ResearchPrefs) -> Result<(), String> {
    save_prefs_json("research-settings.json", prefs)
}

/// Exact 2-field payload accepted by `POST /v1/memory/research/settings` (`researchEngineSync.ts::engineChoices`).
pub fn research_settings_engine_payload(prefs: &ResearchPrefs) -> Value {
    json!({
        "web_search": prefs.web_search,
        "allow_paid": prefs.allow_paid,
    })
}

pub fn sync_research_settings_to_engine(prefs: &ResearchPrefs) -> Result<(), String> {
    post_inmem(
        &engine_api::research::settings(),
        research_settings_engine_payload(prefs),
        4_000,
    )?;
    Ok(())
}

/// Fetches `GET /v1/memory/research/settings` (active web search provider, allow_paid, and live usage counts).
pub fn fetch_research_settings_from_engine() -> Result<ResearchEngineSettingsSnapshot, String> {
    let val = get_inmem(&engine_api::research::settings(), 4_000)?;
    let web_search = val
        .get("web_search")
        .and_then(Value::as_str)
        .unwrap_or("builtin")
        .to_string();
    let allow_paid = val
        .get("allow_paid")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    let mut usage = BTreeMap::new();
    if let Some(obj) = val.get("usage").and_then(Value::as_object) {
        for (k, u) in obj {
            let day_count = u.get("day_count").and_then(Value::as_u64).unwrap_or(0);
            let month_count = u.get("month_count").and_then(Value::as_u64).unwrap_or(0);
            let total = u.get("total").and_then(Value::as_u64).unwrap_or(0);
            usage.insert(
                k.clone(),
                ResearchProviderUsage {
                    day_count,
                    month_count,
                    total,
                },
            );
        }
    }
    Ok(ResearchEngineSettingsSnapshot {
        web_search,
        allow_paid,
        usage,
    })
}

/// Fetches `GET /v1/memory/research/keys` without swallowing transport or engine errors.
pub fn fetch_research_keys_typed() -> Result<Vec<ResearchKeyStatus>, String> {
    let map = get_inmem(&engine_api::research::keys(), 4_000)?;
    Ok(RESEARCH_KEY_PROVIDERS
        .iter()
        .map(|(id, label)| {
            let saved = map.get(*id).and_then(Value::as_bool).unwrap_or(false);
            ResearchKeyStatus {
                id: (*id).into(),
                label: (*label).into(),
                saved,
            }
        })
        .collect())
}

pub fn save_research_key(id: &str, value: Option<&str>) -> Result<(), String> {
    let mut obj = serde_json::Map::new();
    match value.map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) => {
            let _ = crate::integrations::vault_set("research_keys", id, v);
            obj.insert(id.to_string(), Value::String(v.to_string()));
        }
        None => {
            let _ = crate::integrations::vault_delete("research_keys", id);
            obj.insert(id.to_string(), Value::Null);
        }
    }
    post_inmem(&engine_api::research::keys(), Value::Object(obj), 5_000)?;
    Ok(())
}

/// Syncs saved vault research keys + bound GitHub/X connector credentials (`github_token`,
/// `x_bearer_token`, `x_session`) to `POST /v1/memory/research/keys` (1:1 port of `research_engine.rs`).
pub fn sync_research_connectors_to_engine(
    connectors: &BTreeMap<String, String>,
) -> Result<(), String> {
    let mut obj = serde_json::Map::new();

    // 1. Copy locally saved research keys (non-empty) so inmem stays in sync across restarts.
    for (id, _) in RESEARCH_KEY_PROVIDERS {
        if let Ok(Some(v)) = crate::integrations::vault_get("research_keys", id) {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                obj.insert(id.to_string(), Value::String(trimmed.to_string()));
            }
        }
    }

    // 2. Copy picked GitHub & X connector access (or null when none is bound).
    let all = crate::integrations::load_connectors().connectors;
    let gh_picked = connectors.get("github").map(String::as_str);
    let gh_rec = all
        .iter()
        .filter(|c| c.kind == "github" && c.auth == "token")
        .find(|c| Some(c.id.as_str()) == gh_picked)
        .or_else(|| {
            all.iter()
                .find(|c| c.kind == "github" && c.auth == "token")
        });
    match gh_rec.and_then(|r| {
        crate::integrations::vault_get("connectors", &format!("{}:GITHUB_TOKEN", r.id))
            .ok()
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }) {
        Some(tok) => {
            obj.insert("github_token".into(), Value::String(tok));
        }
        None => {
            obj.insert("github_token".into(), Value::Null);
        }
    }

    let x_rec = connectors
        .get("x")
        .and_then(|picked| all.iter().find(|c| c.id == *picked && c.kind == "x"));
    match x_rec {
        Some(r) if r.auth == "api" => {
            let tok = crate::integrations::vault_get("connectors", &format!("{}:X_BEARER_TOKEN", r.id))
                .ok()
                .flatten()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            obj.insert(
                "x_bearer_token".into(),
                tok.map(Value::String).unwrap_or(Value::Null),
            );
            obj.insert("x_session".into(), Value::Null);
        }
        Some(r) if r.auth == "login-window" => {
            let prof = r
                .settings
                .get("profile")
                .and_then(Value::as_str)
                .unwrap_or("default");
            let cookies_val = crate::integrations::vault_get(
                "social_sessions",
                &format!("x:{}", prof.trim()),
            )
            .ok()
            .flatten()
            .or_else(|| crate::integrations::vault_get("social_sessions", "x:default").ok().flatten())
            .and_then(|raw| {
                serde_json::from_str::<Vec<crate::integrations::SocialCookieRecord>>(&raw).ok()
            })
            .filter(|list| !list.is_empty())
            .map(|list| {
                Value::Array(
                    list.into_iter()
                        .map(|c| {
                            json!({
                                "name": c.name,
                                "value": c.value,
                                "domain": c.domain,
                                "path": c.path,
                                "secure": c.secure,
                                "httpOnly": c.http_only,
                            })
                        })
                        .collect(),
                )
            })
            .unwrap_or(Value::Null);
            obj.insert("x_bearer_token".into(), Value::Null);
            obj.insert("x_session".into(), cookies_val);
        }
        _ => {
            obj.insert("x_bearer_token".into(), Value::Null);
            obj.insert("x_session".into(), Value::Null);
        }
    }

    post_inmem(&engine_api::research::keys(), Value::Object(obj), 6_000)?;
    Ok(())
}

// ═══════════════════════════════════════════════════════════════════════════
// 5. SETTINGS › VOICE
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoicePrefs {
    pub language: String,
    pub spoken_send: bool,
    pub auto_send: bool,
    pub auto_send_ms: u32,
    pub read_aloud: bool,
    /// `"engine"` | `"system"`
    pub voice_source: String,
    pub engine_voice: String,
    pub system_voice: String,
    pub avatar_id: String,
    #[serde(default = "default_wake_name")]
    pub wake_name: String,
    /// `"blob"` (3D Expressive Uma) | `"vroid"`
    #[serde(default = "default_avatar_kind")]
    pub avatar_kind: String,
    /// `"small"` | `"medium"` | `"large"`
    #[serde(default = "default_avatar_size")]
    pub avatar_size: String,
    #[serde(default = "default_true")]
    pub clip_sounds: bool,
    #[serde(default)]
    pub vroid_paths: Vec<String>,
    #[serde(default = "default_true")]
    pub wake_word_enabled: bool,
    #[serde(default = "default_true")]
    pub haru_filter: bool,
    #[serde(default)]
    pub live_narration: bool,
    #[serde(default = "default_true")]
    pub noise_suppression: bool,
    #[serde(default)]
    pub hands_free_greeted: bool,
}

fn default_wake_name() -> String {
    "Uma".into()
}

fn default_avatar_kind() -> String {
    "blob".into()
}

fn default_avatar_size() -> String {
    "medium".into()
}

impl Default for VoicePrefs {
    fn default() -> Self {
        Self {
            language: "system".into(),
            spoken_send: true,
            auto_send: false,
            auto_send_ms: 2000,
            read_aloud: false,
            voice_source: "engine".into(),
            engine_voice: "af_heart".into(),
            system_voice: String::new(),
            avatar_id: "aria".into(),
            wake_name: default_wake_name(),
            avatar_kind: default_avatar_kind(),
            avatar_size: default_avatar_size(),
            clip_sounds: true,
            vroid_paths: Vec::new(),
            wake_word_enabled: true,
            haru_filter: true,
            live_narration: false,
            noise_suppression: true,
            hands_free_greeted: false,
        }
    }
}

pub fn load_voice_prefs() -> VoicePrefs {
    load_prefs_json("voice-settings.json")
}

pub fn save_voice_prefs(prefs: &VoicePrefs) -> Result<(), String> {
    save_prefs_json("voice-settings.json", prefs)
}

// ═══════════════════════════════════════════════════════════════════════════
// 6. SETTINGS › LOCAL MODELS
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalModelSlotRecord {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub state: String,
    pub detail: String,
    pub percent: Option<u8>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocalModelsSnapshot {
    pub online: bool,
    pub llm_status: String,
    pub llm_model: String,
    pub llm_device: String,
    pub restart_needed: bool,
    pub slots: Vec<LocalModelSlotRecord>,
}

pub fn fetch_local_models_snapshot() -> LocalModelsSnapshot {
    let mut snap = LocalModelsSnapshot::default();
    if let Ok(v) = get_inmem(&engine_api::llm::status(), 3_000) {
        snap.online = true;
        snap.llm_status = v
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("ready")
            .to_string();
        snap.llm_model = v
            .get("model")
            .or_else(|| v.get("active_model"))
            .and_then(Value::as_str)
            .unwrap_or("Haru")
            .to_string();
        snap.llm_device = v
            .get("device")
            .and_then(Value::as_str)
            .unwrap_or("local")
            .to_string();
    }
    if let Ok(v) = get_inmem(&engine_api::voice::models_status(), 3_000) {
        snap.online = true;
        snap.restart_needed = v
            .get("restart_needed")
            .or_else(|| v.get("restartNeeded"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if let Some(arr) = v.get("models").and_then(Value::as_array) {
            for m in arr {
                let id = m
                    .get("id")
                    .or_else(|| m.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("model")
                    .to_string();
                let name = m
                    .get("label")
                    .or_else(|| m.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or(&id)
                    .to_string();
                let kind = m
                    .get("choice")
                    .or_else(|| m.get("kind"))
                    .or_else(|| m.get("role"))
                    .and_then(Value::as_str)
                    .unwrap_or("q4")
                    .to_string();
                let dl = m.get("download");
                let state = dl
                    .and_then(|d| d.get("state"))
                    .or_else(|| m.get("state"))
                    .or_else(|| m.get("status"))
                    .and_then(Value::as_str)
                    .unwrap_or("unknown")
                    .to_string();
                let installed = m
                    .get("installed")
                    .and_then(Value::as_str)
                    .unwrap_or("not installed");
                let offered_txt = m
                    .get("offered")
                    .and_then(Value::as_array)
                    .map(|offs| {
                        offs.iter()
                            .filter_map(|o| {
                                let ab = o.get("archive_bytes").and_then(Value::as_u64).unwrap_or(0);
                                let ub = o.get("unpacked_bytes").and_then(Value::as_u64).unwrap_or(0);
                                if ab > 0 || ub > 0 {
                                    Some(format!(
                                        "{} download, {} on disk",
                                        crate::format_bytes(ab),
                                        crate::format_bytes(ub)
                                    ))
                                } else {
                                    None
                                }
                            })
                            .collect::<Vec<_>>()
                            .join("; ")
                    })
                    .unwrap_or_default();
                let reason = dl
                    .and_then(|d| d.get("reason"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let detail = if !reason.is_empty() {
                    format!("Installed: {installed} · {reason}")
                } else if !offered_txt.is_empty() {
                    format!("Installed: {installed} · Offered: {offered_txt}")
                } else {
                    format!("Installed: {installed}")
                };
                let percent = dl
                    .and_then(|d| {
                        let rec = d.get("received_bytes").and_then(Value::as_u64)?;
                        let tot = d.get("total_bytes").and_then(Value::as_u64)?;
                        (rec * 100).checked_div(tot).map(|v| v.min(100) as u8)
                    })
                    .or_else(|| m.get("percent").and_then(Value::as_u64).map(|n| n.min(100) as u8));
                snap.slots.push(LocalModelSlotRecord {
                    id,
                    name,
                    kind,
                    state,
                    detail,
                    percent,
                });
            }
        }
    }
    snap
}

pub fn test_local_llm_prompt(prompt: &str) -> Result<String, String> {
    let val = post_inmem(
        &engine_api::llm::generate(),
        json!({ "prompt": prompt.trim(), "max_tokens": 120 }),
        15_000,
    )?;
    let reply = val
        .get("text")
        .or_else(|| val.get("response"))
        .or_else(|| val.get("output"))
        .and_then(Value::as_str)
        .unwrap_or("(empty reply)")
        .to_string();
    Ok(reply)
}

/// Reads the persisted speech-to-text local model choice (`"fast"`, `"small"`, or `"both"`)
/// from `memory-engine.json` matching `local_models.rs`.
pub fn load_local_speech_choice() -> String {
    let Some(path) = prefs_path("memory-engine.json") else {
        return "fast".into();
    };
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return "fast".into();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return "fast".into();
    };
    match val
        .get("speech_model")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("fast")
    {
        "small" => "small".into(),
        "both" => "both".into(),
        _ => "fast".into(),
    }
}

/// Persists `speech_model` (`"fast"`, `"small"`, or `"both"`) in `memory-engine.json`
/// and triggers `POST /memory/models/replan` so `inmem` fetches/switches immediately.
pub fn save_local_speech_choice(value: &str) -> Result<LocalModelsSnapshot, String> {
    let choice = match value {
        "fast" | "small" | "both" => value,
        other => {
            return Err(format!(
                "\"{other}\" is not a choice for speech; use fast, small, or both."
            ));
        }
    };
    let Some(dir) = watchman_data_dir() else {
        return Err("Could not locate Watchman config directory".into());
    };
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = dir.join("memory-engine.json");
    let mut map = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    map.insert("speech_model".into(), Value::String(choice.into()));
    let mut text = serde_json::to_string_pretty(&Value::Object(map)).map_err(|e| e.to_string())?;
    text.push('\n');
    std::fs::write(&path, text).map_err(|e| format!("{}: {e}", path.display()))?;
    let _ = crate::memory_engine::setup_sources::write_setup_sources();
    let _ = post_inmem(&engine_api::voice::models_replan(), json!({}), 6_000);
    Ok(fetch_local_models_snapshot())
}

// ═══════════════════════════════════════════════════════════════════════════
// 7. SETTINGS › SKILLS & PLUGINS
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SkillFullRecord {
    pub name: String,
    pub description: String,
    pub category: String,
    pub path: String,
    pub enabled: bool,
}

pub fn fetch_skills_full(cwd: &str) -> Vec<SkillFullRecord> {
    let Ok(v) = get_inmem(&engine_api::memory::skills(cwd), 4_000) else {
        return Vec::new();
    };
    let arr = v
        .get("skills")
        .or_else(|| v.get("catalog"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    arr.into_iter()
        .filter_map(|item| {
            let name = item.get("name").and_then(Value::as_str)?.to_string();
            Some(SkillFullRecord {
                name,
                description: item
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                category: item
                    .get("category")
                    .and_then(Value::as_str)
                    .unwrap_or("general")
                    .to_string(),
                path: item
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                enabled: item
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
            })
        })
        .collect()
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PluginAuthRecord {
    pub server: String,
    pub kind: String,
    pub configured: bool,
}

pub fn fetch_plugin_auth_list() -> Vec<PluginAuthRecord> {
    let Ok(v) = get_inmem(&engine_api::plugin_auth::list(), 3_500) else {
        return Vec::new();
    };
    let arr = v
        .get("servers")
        .or_else(|| v.get("plugins"))
        .and_then(Value::as_array)
        .or_else(|| v.as_array())
        .cloned()
        .unwrap_or_default();
    arr.into_iter()
        .filter_map(|item| {
            let server = item
                .get("server")
                .or_else(|| item.get("name"))
                .and_then(Value::as_str)?
                .to_string();
            Some(PluginAuthRecord {
                server,
                kind: item
                    .get("kind")
                    .or_else(|| item.get("auth"))
                    .and_then(Value::as_str)
                    .unwrap_or("api_key")
                    .to_string(),
                configured: item
                    .get("configured")
                    .or_else(|| item.get("signed_in"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            })
        })
        .collect()
}

pub fn sign_out_plugin_auth(server: &str) -> Result<(), String> {
    post_inmem(
        &engine_api::plugin_auth::sign_out(),
        json!({ "server": server }),
        5_000,
    )?;
    Ok(())
}

// ═══════════════════════════════════════════════════════════════════════════
// 8. SETTINGS › GUARDS
// ═══════════════════════════════════════════════════════════════════════════

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GuardCheckRecord {
    pub key: String,
    pub label: String,
    pub description: String,
    pub always: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ApprovedEditRecord {
    pub id: String,
    pub path: String,
    pub symbol: String,
    pub gate: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AuditFindingRecord {
    pub id: String,
    pub severity: String,
    pub file: String,
    pub message: String,
    pub status: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GuardsFullSnapshot {
    pub online: bool,
    pub autopilot: bool,
    pub owner_approval_off: bool,
    pub checks: Vec<GuardCheckRecord>,
    pub approvals: Vec<ApprovedEditRecord>,
    pub findings: Vec<AuditFindingRecord>,
}

pub fn fetch_guards_full(cwd: &str) -> GuardsFullSnapshot {
    let mut snap = GuardsFullSnapshot::default();
    if let Ok(v) = get_inmem(&engine_api::guard::enforcement(), 4_000) {
        snap.online = true;
        snap.autopilot = v.get("autopilot").and_then(Value::as_bool).unwrap_or(false);
        snap.owner_approval_off = v
            .get("owner_approval_off")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if let Some(arr) = v
            .get("rules")
            .or_else(|| v.get("checks"))
            .and_then(Value::as_array)
        {
            for item in arr {
                let Some(key) = item.get("key").or_else(|| item.get("id")).and_then(Value::as_str)
                else {
                    continue;
                };
                snap.checks.push(GuardCheckRecord {
                    key: key.to_string(),
                    label: item
                        .get("title")
                        .or_else(|| item.get("label"))
                        .and_then(Value::as_str)
                        .unwrap_or(key)
                        .to_string(),
                    description: item
                        .get("desc")
                        .or_else(|| item.get("description"))
                        .or_else(|| item.get("summary"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    always: item.get("always").and_then(Value::as_bool).unwrap_or(false),
                });
            }
        }
    }
    if let Ok(v) = get_inmem(&engine_api::guard::approvals(cwd), 4_000)
        && let Some(arr) = v
            .get("entries")
            .or_else(|| v.get("approvals"))
            .and_then(Value::as_array)
    {
        for item in arr {
            let id = item
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let path = item
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if path.is_empty() && id.is_empty() {
                continue;
            }
            snap.approvals.push(ApprovedEditRecord {
                id: if id.is_empty() { path.clone() } else { id },
                path,
                symbol: item
                    .get("symbol")
                    .and_then(Value::as_str)
                    .unwrap_or("*")
                    .to_string(),
                gate: item
                    .get("gate")
                    .and_then(Value::as_str)
                    .unwrap_or("*")
                    .to_string(),
            });
        }
    }
    if !cwd.is_empty()
        && let Ok(v) = get_inmem(&engine_api::audit::findings(cwd), 4_000)
        && let Some(arr) = v.get("findings").and_then(Value::as_array)
    {
        for item in arr {
            let Some(id) = item.get("id").and_then(Value::as_str) else {
                continue;
            };
            snap.findings.push(AuditFindingRecord {
                id: id.to_string(),
                severity: item
                    .get("severity")
                    .and_then(Value::as_str)
                    .unwrap_or("medium")
                    .to_string(),
                file: item
                    .get("file")
                    .or_else(|| item.get("path"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                message: item
                    .get("message")
                    .or_else(|| item.get("title"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                status: item
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("open")
                    .to_string(),
            });
        }
    }
    snap
}

pub fn set_guard_check_typed(key: &str, always: bool) -> Result<(), String> {
    post_inmem(
        &engine_api::guard::enforcement(),
        json!({ "key": key, "always": always }),
        5_000,
    )?;
    Ok(())
}

pub fn set_all_guard_checks_typed(always: bool) -> Result<(), String> {
    post_inmem(
        &engine_api::guard::enforcement(),
        json!({ "all": always }),
        5_000,
    )?;
    Ok(())
}

pub fn set_owner_approval_off_typed(off: bool) -> Result<(), String> {
    post_inmem(
        &engine_api::guard::enforcement(),
        json!({ "owner_approval_off": off }),
        5_000,
    )?;
    Ok(())
}

pub fn arm_guard_once_typed() -> Result<(), String> {
    post_inmem(
        &engine_api::guard::enforcement(),
        json!({ "once": true }),
        5_000,
    )?;
    Ok(())
}

pub fn set_guard_escalation_limits_typed(
    repeat_block_limit: Option<u32>,
    max_revise_rounds: Option<u32>,
) -> Result<(), String> {
    let mut map = serde_json::Map::new();
    if let Some(n) = repeat_block_limit {
        map.insert("repeat_block_limit".into(), json!(n));
    }
    if let Some(n) = max_revise_rounds {
        map.insert("max_revise_rounds".into(), json!(n));
    }
    post_inmem(&engine_api::guard::enforcement(), Value::Object(map), 5_000)?;
    Ok(())
}

pub fn add_approved_edit_typed(
    cwd: &str,
    path: &str,
    symbol: &str,
    gate: &str,
) -> Result<(), String> {
    post_inmem(
        &engine_api::guard::approvals(""),
        json!({
            "cwd": cwd,
            "path": path.trim(),
            "symbol": if symbol.trim().is_empty() { "*" } else { symbol.trim() },
            "gate": if gate.trim().is_empty() { "*" } else { gate.trim() },
        }),
        5_000,
    )?;
    Ok(())
}

pub fn revoke_approved_edit_typed(cwd: &str, id: &str) -> Result<(), String> {
    delete_inmem_body(
        &engine_api::guard::approvals(""),
        json!({ "cwd": cwd, "id": id }),
        5_000,
    )?;
    Ok(())
}

// ═══════════════════════════════════════════════════════════════════════════
// 9. SETTINGS › RULES (`guardRules.ts` exact 1:1 port)
// ═══════════════════════════════════════════════════════════════════════════

pub const RULE_ACTIONS: [(&str, &str); 16] = [
    ("git_commit", "Git commit"),
    ("git_push", "Git push"),
    ("git_destructive", "Destructive git"),
    ("file_delete", "Delete files"),
    ("db_destructive", "Destructive database"),
    ("deploy", "Deploy / publish"),
    ("remote_transfer", "Remote transfer"),
    ("ssh_mutation", "Remote server (SSH)"),
    ("sudo", "Privileged (sudo)"),
    ("chmod", "World-writable chmod"),
    ("stage_data", "Stage data files"),
    ("shell_source_edit", "Edit source via the shell"),
    ("own_config_write", "Overwrite the owner's own settings"),
    ("package_install", "Install a dependency"),
    ("test_run", "Run the tests"),
    ("build_release", "Release build"),
];

pub fn parse_rule_tags(text: &str) -> (bool, Vec<String>) {
    let lower = text.to_lowercase();
    let always = lower.contains("[always]");
    let mut actions = Vec::new();
    if let Some(start) = lower.find("[on:") {
        let rest = &lower[start + 4..];
        if let Some(end) = rest.find(']') {
            for part in rest[..end].split(',') {
                let p = part.trim();
                if !p.is_empty() {
                    actions.push(p.to_string());
                }
            }
        }
    }
    (always, actions)
}

pub fn rule_body_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;
    let bytes = text.as_bytes();
    while i < bytes.len() {
        let rest = &text[i..];
        let lower = rest.to_lowercase();
        if lower.starts_with("[always]") {
            i += 8;
            continue;
        }
        if lower.starts_with("[on:")
            && let Some(end) = rest.find(']')
        {
            i += end + 1;
            continue;
        }
        if let Some(ch) = rest.chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out.trim().to_string()
}

pub fn with_rule_tags(text: &str, always: bool, actions: &[String]) -> String {
    let body = rule_body_text(text);
    let mut tags: Vec<String> = Vec::new();
    if always {
        tags.push("[always]".into());
    }
    if !actions.is_empty() {
        tags.push(format!("[on: {}]", actions.join(", ")));
    }
    if tags.is_empty() {
        body
    } else {
        format!("{body}\n{}", tags.join(" "))
    }
}

pub fn rule_heading_parts(text: &str) -> (String, String) {
    let body = rule_body_text(text);
    let upper = body.to_uppercase();
    if upper.starts_with("GLOBAL RULE ") {
        let rest = body[12..].trim_start();
        let num_len = rest.chars().take_while(|c| c.is_ascii_digit()).count();
        if num_len > 0 {
            let num = rest[..num_len].to_string();
            let after = rest[num_len..]
                .trim_start()
                .trim_start_matches(['—', '-', ':'])
                .trim_start();
            let title = after
                .split([':', '.', '\n'])
                .next()
                .unwrap_or("")
                .trim()
                .chars()
                .take(56)
                .collect();
            return (num, title);
        }
    }
    if upper.starts_with("MASTER RULE") {
        let after = body[11..]
            .trim_start()
            .trim_start_matches(['—', '-', ':'])
            .trim_start();
        let title = after
            .split([':', '.', '\n'])
            .next()
            .unwrap_or("")
            .trim()
            .chars()
            .take(56)
            .collect();
        return ("★".into(), title);
    }
    let first_line = body
        .split([':', '.', '\n'])
        .next()
        .unwrap_or("")
        .trim()
        .chars()
        .take(56)
        .collect();
    ("•".into(), first_line)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RuleFullRecord {
    pub id: String,
    pub text: String,
    pub always: bool,
    pub actions: Vec<String>,
}

pub fn fetch_rules_full() -> Vec<RuleFullRecord> {
    let Ok(v) = get_inmem(&engine_api::rules::list(), 4_000) else {
        return Vec::new();
    };
    let arr = v
        .get("rules")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    arr.into_iter()
        .filter_map(|item| {
            let id = item
                .get("id")
                .and_then(Value::as_str)
                .map(String::from)
                .or_else(|| item.get("id").and_then(Value::as_i64).map(|n| n.to_string()))?;
            let text = item
                .get("text")
                .or_else(|| item.get("body"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let (always, actions) = parse_rule_tags(&text);
            Some(RuleFullRecord {
                id,
                text,
                always,
                actions,
            })
        })
        .collect()
}

pub fn save_rule_full(text: &str, always: bool, actions: &[String]) -> Result<(), String> {
    let tagged = with_rule_tags(text, always, actions);
    if tagged.trim().is_empty() {
        return Err("Rule text cannot be empty.".into());
    }
    post_inmem(&engine_api::rules::edit(), json!({ "text": tagged }), 5_000)?;
    Ok(())
}

pub fn edit_rule_full(id: &str, text: &str, always: bool, actions: &[String]) -> Result<(), String> {
    let tagged = with_rule_tags(text, always, actions);
    if tagged.trim().is_empty() {
        return Err("Rule text cannot be empty.".into());
    }
    patch_inmem(
        &engine_api::rules::edit(),
        json!({ "id": id, "text": tagged }),
        5_000,
    )?;
    Ok(())
}

pub fn delete_rule_full(id: &str) -> Result<(), String> {
    delete_inmem_body(&engine_api::rules::edit(), json!({ "id": id }), 5_000)?;
    Ok(())
}

pub fn test_rules_query(action: &str, query: &str, top_k: usize) -> Result<Vec<String>, String> {
    let v = get_inmem(&engine_api::rules::select(top_k.clamp(1, 20), action, query), 5_000)?;
    let arr = v
        .get("rules")
        .or_else(|| v.get("selected"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(arr
        .into_iter()
        .filter_map(|item| {
            item.as_str()
                .map(String::from)
                .or_else(|| item.get("text").and_then(Value::as_str).map(String::from))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn research_prefs_per_cli_map_roundtrip_and_legacy_compat() {
        // 1. Default never hardcodes `"claude"`
        let def = ResearchPrefs::default();
        assert!(def.provider.is_empty());
        assert!(def.models.is_empty());
        assert!(def.efforts.is_empty());

        // 2. Per-CLI map roundtrip
        let mut prefs = ResearchPrefs {
            provider: "codex".into(),
            ..Default::default()
        };
        prefs.set_model_for("codex", "gpt-6.2-sol".into());
        prefs.set_effort_for("codex", "low".into());
        prefs.set_model_for("antigravity", "gemini-4-hydrogen".into());
        prefs.set_effort_for("antigravity", "medium".into());

        let json_str = serde_json::to_string(&prefs).expect("serialize ResearchPrefs");
        let back: ResearchPrefs = serde_json::from_str(&json_str).expect("deserialize ResearchPrefs");
        assert_eq!(back.model_for("codex"), "gpt-6.2-sol");
        assert_eq!(back.effort_for("codex"), "low");
        assert_eq!(back.model_for("antigravity"), "gemini-4-hydrogen");
        assert_eq!(back.effort_for("antigravity"), "medium");

        // 3. Backward-compat deserialization of legacy single-provider JSON without `models`/`efforts`
        let legacy_json = r#"{
            "provider": "antigravity",
            "model": "gemini-4-neon",
            "effort": "low",
            "enabled_sources": ["web", "docs"],
            "news_category": "tech",
            "web_search": "builtin",
            "window": "24h",
            "depth": "default"
        }"#;
        let mut legacy: ResearchPrefs =
            serde_json::from_str(legacy_json).expect("deserialize legacy ResearchPrefs");
        legacy.migrate_legacy_maps();
        assert_eq!(legacy.model_for("antigravity"), "gemini-4-neon");
        assert_eq!(legacy.effort_for("antigravity"), "low");
        assert_eq!(legacy.model_for("codex"), "");
    }

    #[test]
    fn canonical_research_keys_defaults_and_engine_settings_payload() {
        // Exact 10 keys from research_engine.rs (no serper, no firecrawl)
        assert_eq!(RESEARCH_KEY_PROVIDERS.len(), 10);
        let ids: Vec<&str> = RESEARCH_KEY_PROVIDERS.iter().map(|(id, _)| *id).collect();
        assert_eq!(
            ids,
            vec![
                "semantic_scholar",
                "openalex",
                "perplexity",
                "exa",
                "google",
                "google_engine_id",
                "brave",
                "tavily",
                "serpapi",
                "jina",
            ]
        );
        assert!(!ids.contains(&"serper"));
        assert!(!ids.contains(&"firecrawl"));

        // Exact 7 default enabled sources
        let def = ResearchPrefs::default();
        assert_eq!(
            def.enabled_sources,
            vec![
                "web",
                "news",
                "reddit",
                "hackernews",
                "youtube",
                "polymarket",
                "github"
            ]
        );
        assert!(!def.enabled_sources.contains(&"markets".to_string()));
        assert!(!def.enabled_sources.contains(&"crypto".to_string()));
        assert!(!def.enabled_sources.contains(&"edgar".to_string()));
        assert!(!def.enabled_sources.contains(&"docs".to_string()));
        assert!(!def.enabled_sources.contains(&"x".to_string()));

        // Exact 2-field POST /memory/research/settings payload
        let mut prefs = ResearchPrefs {
            web_search: "exa".into(),
            allow_paid: vec!["exa".into()],
            ..Default::default()
        };
        let payload = research_settings_engine_payload(&prefs);
        let obj = payload.as_object().expect("json object");
        assert_eq!(obj.len(), 2);
        assert_eq!(obj.get("web_search").and_then(Value::as_str), Some("exa"));
        assert_eq!(
            obj.get("allow_paid").and_then(Value::as_array).map(Vec::len),
            Some(1)
        );

        // Window note for Jina (no date filter)
        prefs.web_search = "jina".into();
        assert!(research_web_window_note(&prefs).is_some());
        prefs.web_search = "builtin".into();
        assert!(research_web_window_note(&prefs).is_none());
    }
}
