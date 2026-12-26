//! 1:1 port of Watchman's `memory-engine.json` loader, `~/.incord/setup-sources.json` writer,
//! `~/.incode/admin.json` API-model seeder (`incode_settings.rs`), and `local_models.rs` choice/replan/restart.
//!
//! Why this exists:
//! `inmem` reads ALL model download URLs (`https://incord.ai/dl/models/`), SHA-256 checksums,
//! 27 public service endpoints, default plugins, model ratings/prices/tiers, speech model selection,
//! and whiteboard MCP script path from `~/.incord/setup-sources.json`. Without writing this file
//! before starting/replanning `inmem`, local STT/TTS/LLM/OCR/RAG models never download!

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::{client_with_timeout, engine_api, post_json, read_owner_token};

const SHIPPED_ENGINE_JSON: &str = include_str!("../../assets/memory-engine.json");
pub const OVERRIDE_FILE: &str = "memory-engine.json";
const WHITEBOARD_SCRIPT_REL: &str = "resources/whiteboard/skills/talk-on-board/scripts/mcp.js";
const WATCHMAN_ONLY_INCODE_KEYS: [&str; 2] = ["$comment", "replaces"];

#[derive(Debug, Clone, Deserialize)]
pub struct EngineTimeouts {
    pub probe_ms: u64,
    pub health_ms: u64,
    pub start_secs: u64,
    pub stop_wait_secs: u64,
    pub poll_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EngineCommands {
    pub serve: Vec<String>,
    pub install: Vec<String>,
    pub setup: Vec<String>,
    pub stop: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct RawEngineConfig {
    binary: String,
    address: String,
    #[serde(default)]
    ready_paths: Vec<String>,
    incord_home: String,
    agent_config_dir: String,
    log_file: String,
    timeouts: EngineTimeouts,
    setup_file: String,
    model_base_url: String,
    hosts: Value,
    #[serde(default)]
    services: Value,
    agents: Value,
    tools: Value,
    watchman: Value,
    model_packs: Vec<Value>,
    #[serde(default)]
    speech_model: String,
    mcp_sources: Vec<Value>,
    retired_mcp_sources: Vec<Value>,
    env: BTreeMap<String, String>,
    commands: EngineCommands,
}

#[derive(Debug, Clone)]
pub struct ResolvedEngineConfig {
    pub binary: String,
    pub address: String,
    pub ready_paths: Vec<String>,
    pub incord_home: PathBuf,
    pub log_file: PathBuf,
    pub setup_file: PathBuf,
    pub setup_sources: Value,
    pub watchman: Value,
    pub env: Vec<(String, String)>,
    pub commands: EngineCommands,
    pub timeouts: EngineTimeouts,
}

fn user_home_dir() -> Option<String> {
    std::env::var("USERPROFILE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("HOME").ok().filter(|s| !s.trim().is_empty()))
}

fn user_os_name() -> String {
    std::env::var("USERNAME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| std::env::var("USER").ok().filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| "local".into())
}

/// Watchman config directory where user overrides (`memory-engine.json`) live.
/// Matches `agent_settings::watchman_data_dir()` (`%APPDATA%/Watchman` on Windows,
/// `~/.config/watchman` on Unix).
pub fn watchman_override_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        if let Some(app_data) = std::env::var_os("APPDATA") {
            return Some(PathBuf::from(app_data).join("Watchman"));
        }
    }
    let home = user_home_dir()?;
    Some(PathBuf::from(home).join(".config").join("watchman"))
}

fn merge_json(base: &mut Value, over: Value) {
    match (base, over) {
        (Value::Object(base), Value::Object(over)) => {
            for (k, v) in over {
                match base.get_mut(&k) {
                    Some(slot) => merge_json(slot, v),
                    None => {
                        base.insert(k, v);
                    }
                }
            }
        }
        (slot, v) => *slot = v,
    }
}

fn native_path(p: &str) -> String {
    if cfg!(windows) {
        p.replace('/', "\\")
    } else {
        p.to_string()
    }
}

fn native_if_path(v: &str) -> String {
    let rooted = v.starts_with('/') || v.as_bytes().get(1) == Some(&b':');
    if rooted {
        native_path(v)
    } else {
        v.to_string()
    }
}

fn find_bundled_whiteboard_script() -> Option<String> {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        candidates.push(dir.join(WHITEBOARD_SCRIPT_REL));
        if let Some(parent) = dir.parent() {
            candidates.push(parent.join(WHITEBOARD_SCRIPT_REL));
        }
    }
    if let Ok(incord_home) = std::env::var("INCORD_HOME")
        && !incord_home.trim().is_empty()
    {
        let root = PathBuf::from(incord_home.trim());
        candidates.push(root.join(WHITEBOARD_SCRIPT_REL));
        candidates.push(root.join("whiteboard/skills/talk-on-board/scripts/mcp.js"));
    }
    if let Some(home) = user_home_dir() {
        let root = PathBuf::from(home).join(".incord");
        candidates.push(root.join(WHITEBOARD_SCRIPT_REL));
        candidates.push(root.join("whiteboard/skills/talk-on-board/scripts/mcp.js"));
    }
    for p in candidates {
        if p.is_file() {
            let s = p.to_string_lossy().to_string();
            return Some(s.strip_prefix(r"\\?\").unwrap_or(&s).to_string());
        }
    }
    None
}

/// Loads embedded `memory-engine.json` merged with user override `%APPDATA%/Watchman/memory-engine.json`,
/// resolving all placeholders (`{home}`, `{incord_home}`, `{agent_config_dir}`, `{user}`, `{address}`,
/// `{log_file}`, `{stop_wait_secs}`) 1:1 with `D:\Projects\watchman\src-tauri\src\memory_engine\config.rs`.
pub fn load_engine_config() -> Result<ResolvedEngineConfig, String> {
    let mut val: Value =
        serde_json::from_str(SHIPPED_ENGINE_JSON).map_err(|e| format!("memory-engine.json: {e}"))?;
    let mut override_paths = Vec::new();
    if let Some(data_dir) = crate::providers::watchman_data_dir() {
        override_paths.push(data_dir.join(OVERRIDE_FILE));
    }
    if let Some(dir) = watchman_override_dir() {
        let p = dir.join(OVERRIDE_FILE);
        if !override_paths.contains(&p) {
            override_paths.push(p);
        }
    }
    for over_path in override_paths {
        if over_path.is_file() {
            let raw = fs::read_to_string(&over_path)
                .map_err(|e| format!("Could not read {}: {e}", over_path.display()))?;
            let over: Value = serde_json::from_str(&raw)
                .map_err(|e| format!("Invalid JSON in {}: {e}", over_path.display()))?;
            merge_json(&mut val, over);
            break;
        }
    }
    let raw: RawEngineConfig =
        serde_json::from_value(val).map_err(|e| format!("memory-engine config parse: {e}"))?;

    let home_raw = user_home_dir().unwrap_or_else(|| ".".into());
    let home = home_raw.trim_end_matches(['/', '\\']).to_string();
    let user = user_os_name();
    let base = |s: &str| s.replace("{home}", &home).replace("{user}", &user);

    let incord_home = std::env::var("INCORD_HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| base(&raw.incord_home));
    let agent_config_dir = std::env::var("CLAUDE_CONFIG_DIR")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| base(&raw.agent_config_dir));
    let stop_wait = raw.timeouts.stop_wait_secs.to_string();
    let log_file = base(&raw.log_file)
        .replace("{incord_home}", &incord_home)
        .replace("{agent_config_dir}", &agent_config_dir);

    let expand = |s: &str| {
        base(s)
            .replace("{incord_home}", &incord_home)
            .replace("{agent_config_dir}", &agent_config_dir)
            .replace("{address}", &raw.address)
            .replace("{stop_wait_secs}", &stop_wait)
            .replace("{log_file}", &log_file)
    };
    let to_path = |s: &str| PathBuf::from(native_path(&expand(s)));
    let to_args = |list: &[String]| list.iter().map(|a| expand(a)).collect::<Vec<_>>();

    // Filter `tools` to the exact tool entries Watchman ships to `inmem` (`inbrowse`, `geolite`, `insi`, `insbx`, `incode`, `incu`, `inagent`, `inveda`).
    let filtered_tools = match raw.tools.as_object() {
        Some(obj) => {
            let allowed = [
                "inbrowse", "geolite", "insi", "insbx", "incode", "incu", "inagent", "inveda",
            ];
            let mut clean = Map::new();
            for (k, v) in obj {
                if allowed.contains(&k.as_str()) {
                    clean.insert(k.clone(), v.clone());
                }
            }
            Value::Object(clean)
        }
        None => raw.tools.clone(),
    };

    let mut setup_sources = json!({
        "hosts": raw.hosts,
        "services": if raw.services.is_null() { json!({}) } else { raw.services.clone() },
        "agents": raw.agents,
        "tools": filtered_tools,
        "model_base_url": raw.model_base_url,
        "model_packs": raw.model_packs,
        "speech_model": if raw.speech_model.trim().is_empty() { "fast".to_string() } else { raw.speech_model.clone() },
        "mcp_sources": raw.mcp_sources,
        "retired_mcp_sources": raw.retired_mcp_sources,
        "subagent_defaults": raw.watchman.get("subagent_defaults").cloned().unwrap_or(Value::Null),
        "default_plugins": raw.watchman.get("default_plugins").cloned().unwrap_or_else(|| json!({})),
        "title_model_default": raw.watchman.get("title_model_default").cloned().unwrap_or(Value::Null),
        "audit_defaults": raw.watchman.get("audit_defaults").cloned().unwrap_or_else(|| json!({})),
        "agent_fallback": raw.watchman.get("agent_fallback").cloned().unwrap_or_else(|| json!({})),
        "github": raw.watchman.get("github").cloned().unwrap_or_else(|| json!({})),
        "model_ratings": raw.watchman.get("model_ratings").cloned().unwrap_or(Value::Null),
        "model_prices": raw.watchman.get("model_prices").cloned().unwrap_or(Value::Null),
        "model_tiers": raw.watchman.get("model_tiers").cloned().unwrap_or(Value::Null),
    });

    if let (Some(script), Some(map)) = (find_bundled_whiteboard_script(), setup_sources.as_object_mut()) {
        map.insert("whiteboard".into(), json!({ "script": script }));
    }

    Ok(ResolvedEngineConfig {
        binary: raw.binary.clone(),
        address: raw.address.clone(),
        ready_paths: raw.ready_paths,
        incord_home: PathBuf::from(native_path(&incord_home)),
        log_file: to_path(&log_file),
        setup_file: to_path(&raw.setup_file),
        setup_sources,
        watchman: raw.watchman,
        env: raw
            .env
            .iter()
            .map(|(k, v)| (k.clone(), native_if_path(&expand(v))))
            .collect(),
        commands: EngineCommands {
            serve: to_args(&raw.commands.serve),
            install: to_args(&raw.commands.install),
            setup: to_args(&raw.commands.setup),
            stop: to_args(&raw.commands.stop),
        },
        timeouts: raw.timeouts,
    })
}

/// Atomically writes `~/.incord/setup-sources.json` (never half-written; unchanged content is skipped).
/// Returns the resolved config so callers can immediately pass `cfg.env` / `cfg.commands` to `inmem`.
pub fn write_setup_sources() -> Result<ResolvedEngineConfig, String> {
    let cfg = load_engine_config()?;
    write_setup_sources_for(&cfg)?;
    Ok(cfg)
}

pub fn write_setup_sources_for(cfg: &ResolvedEngineConfig) -> Result<(), String> {
    let text = serde_json::to_string_pretty(&cfg.setup_sources).map_err(|e| e.to_string())?;
    if fs::read_to_string(&cfg.setup_file).is_ok_and(|now| now == text) {
        return Ok(());
    }
    if let Some(dir) = cfg.setup_file.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let part = cfg.setup_file.with_extension("json.part");
    fs::write(&part, &text).map_err(|e| format!("{}: {e}", part.display()))?;
    fs::rename(&part, &cfg.setup_file).map_err(|e| format!("{}: {e}", cfg.setup_file.display()))
}

/// Tells a running `inmem` to re-read `~/.incord/setup-sources.json` and start downloading any
/// missing model packs (RAG embed/rerank, STT speech, TTS voice, local LLM, OCR) from `https://incord.ai/dl/models/`.
pub fn trigger_inmem_models_replan() -> Result<Value, String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    post_json(&client, &engine_api::voice::models_replan(), json!({}), tok.as_deref())
}

// ── Incode default API services (`incode_settings.rs` 1:1 port) ─────────────

fn incode_admin_path() -> Option<PathBuf> {
    std::env::var_os("INCODE_DIR")
        .map(PathBuf::from)
        .or_else(|| user_home_dir().map(|h| PathBuf::from(h).join(".incode")))
        .map(|d| d.join("admin.json"))
}

fn move_off_replaced(have: &mut Map<String, Value>, shipped: &Map<String, Value>) -> bool {
    let Some(replaces) = shipped.get("replaces").and_then(Value::as_object) else {
        return false;
    };
    let mut changed = false;
    for (field, olds) in replaces {
        let Some(old_list) = olds.as_array() else {
            continue;
        };
        let (now, held) = match field.split_once('.') {
            Some(("aliases", alias)) => (
                shipped.get("aliases").and_then(|a| a.get(alias)).cloned(),
                have.get_mut("aliases").and_then(|a| a.get_mut(alias)),
            ),
            Some(_) => continue,
            None => (shipped.get(field).cloned(), have.get_mut(field)),
        };
        let (Some(now), Some(held)) = (now, held) else {
            continue;
        };
        let matches_old = old_list.iter().any(|old| match (&*held, old) {
            (Value::String(h), Value::String(o)) => h.trim() == o.trim(),
            (Value::Number(h), Value::Number(o)) => h.as_u64() == o.as_u64() && h.as_u64().is_some(),
            _ => false,
        });
        if matches_old && *held != now {
            *held = now;
            changed = true;
        }
    }
    changed
}

/// Ensures `~/.incode/admin.json` contains all shipped Incode API providers
/// (`Anthropic API`, `OpenAI API`, `Google Gemini API`, `Z.ai API`, `OpenRouter API`,
/// `Atlas Cloud API`, `fal API`, `Runware API`, `Manthan`) without touching user choices.
pub fn ensure_default_incode_api_models() -> Result<(), String> {
    let Some(path) = incode_admin_path() else {
        return Ok(());
    };
    let cfg = load_engine_config()?;
    let defaults = cfg.watchman["incode_api_models"]["entries"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if defaults.is_empty() {
        return Ok(());
    }
    let existing: Option<Value> = match fs::read_to_string(&path) {
        Ok(raw) => Some(
            serde_json::from_str::<Value>(&raw)
                .map_err(|e| format!("{}: {e}", path.display()))?,
        ),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    let mut settings = match existing {
        None => Map::new(),
        Some(Value::Object(m)) => m,
        Some(_) => return Err("Incode admin.json is not a JSON object".into()),
    };
    let mut changed = false;
    if matches!(settings.get("max_steps").and_then(Value::as_u64), Some(40 | 80)) {
        settings.insert("max_steps".into(), Value::Number(0.into()));
        changed = true;
    }
    let models = settings
        .entry("api_models")
        .or_insert_with(|| Value::Array(Vec::new()));
    let Some(models) = models.as_array_mut() else {
        return Err("Incode admin.json api_models is not an array".into());
    };
    let name_of = |v: &Value| {
        v.get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(str::to_string)
    };
    for entry in &defaults {
        let Some(name) = name_of(entry).filter(|n| !n.is_empty()) else {
            continue;
        };
        let Some(shipped) = entry.as_object() else {
            continue;
        };
        match models
            .iter_mut()
            .find(|have| name_of(have).as_deref() == Some(name.as_str()))
        {
            None => {
                let fresh: Map<String, Value> = shipped
                    .iter()
                    .filter(|(k, _)| !WATCHMAN_ONLY_INCODE_KEYS.contains(&k.as_str()))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect();
                models.push(Value::Object(fresh));
                changed = true;
            }
            Some(Value::Object(have)) => {
                for (k, v) in shipped {
                    if !WATCHMAN_ONLY_INCODE_KEYS.contains(&k.as_str()) && !have.contains_key(k) {
                        have.insert(k.clone(), v.clone());
                        changed = true;
                    }
                }
                changed |= move_off_replaced(have, shipped);
            }
            Some(_) => {}
        }
    }
    if !changed {
        return Ok(());
    }
    write_json_atomic(&path, &Value::Object(settings))
}

fn write_json_atomic(path: &Path, val: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let mut text = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    text.push('\n');
    let part = path.with_extension("json.watchman-new");
    fs::write(&part, text).map_err(|e| format!("{}: {e}", part.display()))?;
    fs::rename(&part, path).map_err(|e| format!("{}: {e}", path.display()))
}

/// Which Settings › Agents / Research model slot is asking for its resolved default
/// model name and reasoning effort (1:1 port of `resolvedDefaults.ts` + `apiServiceTiers.ts`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AgentModelSlot {
    Subagent,
    Btw,
    BackgroundLocal,
    EngineTitles,
    EngineAuditor,
    EngineProxy,
    OrchPlanner,
    OrchBuilder,
    OrchReader,
    Research,
}

fn watchman_defaults_table() -> &'static Value {
    static TABLE: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        serde_json::from_str::<Value>(SHIPPED_ENGINE_JSON)
            .ok()
            .and_then(|v| v.get("watchman").cloned())
            .unwrap_or(Value::Null)
    })
}

fn tokenize_model_id(raw: &str) -> Vec<String> {
    let tail = raw.rsplit("::").next().unwrap_or(raw);
    let leaf = tail.rsplit('/').next().unwrap_or(tail);
    leaf.to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect()
}

/// Pretty-formats a raw model ID (e.g. `gemini-4-neon` -> `Gemini 4 Neon`).
pub fn pretty_model_label(raw: &str) -> String {
    pretty_model_id(raw)
}

fn pretty_model_id(raw: &str) -> String {
    let tail = raw.rsplit("::").next().unwrap_or(raw);
    let leaf = tail.rsplit('/').next().unwrap_or(tail).trim();
    if leaf.is_empty() {
        return raw.to_string();
    }
    let lower = leaf.to_ascii_lowercase();
    if lower == "smart" {
        return "Manthan Smart".into();
    }
    if lower == "fast" {
        return "Manthan Fast".into();
    }
    if lower == "best" {
        return "Manthan Best".into();
    }
    if lower.contains("incord-mini") {
        return "Incord Mini".into();
    }
    let mut parts: Vec<String> = Vec::new();
    for seg in leaf.split(['-', '_']) {
        if seg.is_empty() {
            continue;
        }
        let s_low = seg.to_ascii_lowercase();
        let formatted = match s_low.as_str() {
            "gpt" => "GPT".into(),
            "glm" => "GLM".into(),
            "mai" => "MAI".into(),
            "r1" => "R1".into(),
            "o3" => "o3".into(),
            "ai" => "AI".into(),
            _ if seg.chars().all(|c| c.is_ascii_digit() || c == '.') => seg.to_string(),
            _ => {
                let mut ch = seg.chars();
                match ch.next() {
                    Some(first) => format!("{}{}", first.to_ascii_uppercase(), ch.as_str()),
                    None => String::new(),
                }
            }
        };
        parts.push(formatted);
    }
    // Collapse numeric version pairs like `5` `5` -> `5.5` for Claude models (`claude-opus-5-5`)
    let mut merged: Vec<String> = Vec::with_capacity(parts.len());
    let mut i = 0;
    while i < parts.len() {
        if i + 1 < parts.len()
            && parts[i].chars().all(|c| c.is_ascii_digit())
            && parts[i + 1].chars().all(|c| c.is_ascii_digit())
            && parts[i].len() == 1
            && parts[i + 1].len() == 1
        {
            merged.push(format!("{}.{}", parts[i], parts[i + 1]));
            i += 2;
        } else {
            merged.push(parts[i].clone());
            i += 1;
        }
    }
    merged.join(" ")
}

fn match_spec_in_catalog(spec: &str, catalog: &[(String, String)]) -> Option<String> {
    for part in spec.split('|') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if let Some(words_raw) = lower
            .strip_prefix("newest:")
            .or_else(|| lower.strip_prefix("top:"))
        {
            let words = tokenize_model_id(words_raw);
            if words.is_empty() {
                continue;
            }
            let mut best: Option<(usize, Vec<u32>, usize, String)> = None;
            for (val, label) in catalog {
                let have = tokenize_model_id(val);
                let have_lbl = tokenize_model_id(label);
                let matches_all = words.iter().all(|w| have.contains(w) || have_lbl.contains(w));
                if !matches_all {
                    continue;
                }
                let extra = have
                    .iter()
                    .filter(|tok| !tok.chars().all(|c| c.is_ascii_digit()) && !words.contains(tok))
                    .count();
                let ver: Vec<u32> = have.iter().filter_map(|t| t.parse::<u32>().ok()).collect();
                let len = val.len();
                let better = match &best {
                    None => true,
                    Some((b_extra, b_ver, b_len, _)) => {
                        if extra != *b_extra {
                            extra < *b_extra
                        } else if ver != *b_ver {
                            ver > *b_ver
                        } else {
                            len < *b_len
                        }
                    }
                };
                if better {
                    best = Some((extra, ver, len, label.clone()));
                }
            }
            if let Some((_, _, _, label)) = best {
                return Some(label);
            }
        } else {
            if let Some((_, label)) = catalog.iter().find(|(val, lbl)| {
                let tail = val.rsplit("::").next().unwrap_or(val);
                tail.eq_ignore_ascii_case(trimmed)
                    || val.eq_ignore_ascii_case(trimmed)
                    || lbl.to_ascii_lowercase().contains(&lower)
            }) {
                return Some(label.clone());
            }
        }
    }
    None
}

fn match_spec_in_ratings(cli: &str, spec: &str, wm: &Value) -> Option<String> {
    let ratings = wm.pointer("/model_ratings/models")?.as_array()?;
    let target_agent = cli.strip_prefix("api:").unwrap_or(cli).to_ascii_lowercase();
    for part in spec.split('|') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        let needle = lower
            .strip_prefix("newest:")
            .or_else(|| lower.strip_prefix("top:"))
            .unwrap_or(&lower)
            .trim();
        for row in ratings {
            let row_spec = row.get("spec").and_then(Value::as_str).unwrap_or("");
            let row_model = row.get("model").and_then(Value::as_str).unwrap_or("");
            let row_agent = row.get("agent").and_then(Value::as_str).unwrap_or("");
            let same_agent = target_agent == "incode"
                || target_agent == "anthropic" && row_agent == "claude"
                || target_agent == "openai" && row_agent == "codex"
                || (target_agent == "gemini" || target_agent == "google") && row_agent == "antigravity"
                || row_agent.eq_ignore_ascii_case(&target_agent);
            if !same_agent {
                continue;
            }
            let r_spec_low = row_spec.to_ascii_lowercase();
            let r_spec_tail = r_spec_low
                .strip_prefix("newest:")
                .or_else(|| r_spec_low.strip_prefix("top:"))
                .unwrap_or(&r_spec_low);
            if (r_spec_low == lower
                || r_spec_tail == needle
                || (!needle.is_empty() && row_model.to_ascii_lowercase().contains(needle)))
                && !row_model.is_empty() {
                    return Some(pretty_model_id(row_model));
                }
        }
    }
    None
}

fn format_effort_label(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "min" | "minimal" | "low" => "Low".into(),
        "medium" | "med" | "standard" => "Medium".into(),
        "high" => "High".into(),
        "xhigh" | "extra_high" => "XHigh".into(),
        "max" => "Max".into(),
        _ => "High".into(),
    }
}

/// Resolves the REAL default `(model_name, effort_label)` for any CLI or API service slot
/// from `memory-engine.json` (`watchman.subagent_defaults`, `btw_defaults`, `audit_defaults`,
/// `orchestrator_roles`, `model_tiers`, `title_model_default`, `model_ratings`) + the live
/// catalog for `cli`. NEVER returns the word `"Default"` or raw `newest:`/`top:` tokens!
pub fn resolve_agent_slot_default(
    cli: &str,
    slot: AgentModelSlot,
    catalog: &[(String, String)],
) -> (String, String) {
    let wm = watchman_defaults_table();
    let cli_low = cli.trim().to_ascii_lowercase();

    if cli_low == "local" {
        let model = catalog
            .first()
            .map(|(_, l)| l.clone())
            .unwrap_or_else(|| "Incord Mini".into());
        return (model, "Low".into());
    }
    if cli_low == "copilot" {
        // GitHub Copilot free & paid accounts support Copilot's native `Auto` router when no
        // explicit paid model is listed in the live catalog — NEVER fall back to local Incord Mini!
        let model = catalog
            .first()
            .map(|(_, l)| l.clone())
            .filter(|l| !l.trim().is_empty())
            .unwrap_or_else(|| "Auto".into());
        return (model, "Low".into());
    }

    let tier_key = match slot {
        AgentModelSlot::EngineAuditor | AgentModelSlot::OrchPlanner => "auditor",
        AgentModelSlot::Subagent | AgentModelSlot::EngineProxy | AgentModelSlot::OrchBuilder => {
            "coder"
        }
        AgentModelSlot::Btw | AgentModelSlot::OrchReader | AgentModelSlot::Research => "reader",
        AgentModelSlot::BackgroundLocal | AgentModelSlot::EngineTitles => "background",
    };

    // 1. Resolve raw spec + effort from the exact `memory-engine.json` table for this slot
    let (spec, raw_effort): (String, String) = if let Some(pid) = cli_low.strip_prefix("api:") {
        // API provider: look up company via `watchman.model_tiers.services`
        let services = wm.pointer("/model_tiers/services").and_then(Value::as_object);
        let company = services
            .and_then(|map| {
                map.iter()
                    .filter(|(k, _)| pid.starts_with(&k.to_ascii_lowercase()))
                    .max_by_key(|(k, _)| k.len())
                    .and_then(|(_, v)| v.as_str())
            })
            .unwrap_or("by-model");
        let tier_spec = if company != "by-model" {
            wm.pointer(&format!("/model_tiers/companies/{company}/{tier_key}"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        } else {
            // Router (`openrouter`, `atlascloud`, `fal`, `runware`): use `incode_api_models` entry
            wm.pointer("/incode_api_models/entries")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter().find(|e| {
                        e.get("name")
                            .and_then(Value::as_str)
                            .is_some_and(|n| n.eq_ignore_ascii_case(pid))
                    })
                })
                .and_then(|e| {
                    let field = match tier_key {
                        "reader" | "background" => "sub_model",
                        _ => "model",
                    };
                    e.get(field).and_then(Value::as_str)
                })
                .unwrap_or("")
                .to_string()
        };
        // Owner policy: Auditor defaults to High (never Low); Proxy, Titles, and local
        // background jobs default to Low.
        let eff = match slot {
            AgentModelSlot::EngineAuditor => "high".to_string(),
            AgentModelSlot::BackgroundLocal
            | AgentModelSlot::EngineTitles
            | AgentModelSlot::EngineProxy => "low".to_string(),
            _ => wm
                .pointer(&format!("/model_tiers/efforts/{tier_key}"))
                .and_then(Value::as_str)
                .unwrap_or(match tier_key {
                    "auditor" => "high",
                    "coder" => "high",
                    _ => "low",
                })
                .to_string(),
        };
        (tier_spec, eff)
    } else {
        // CLI provider (`claude`, `codex`, `antigravity`, `copilot`, `incode`)
        let lookup_pair = |ptr: &str| -> (String, String) {
            let m = wm
                .pointer(&format!("{ptr}/model"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let e = wm
                .pointer(&format!("{ptr}/effort"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            (m, e)
        };
        let (mut m, mut e) = match slot {
            AgentModelSlot::Subagent => lookup_pair(&format!("/subagent_defaults/{cli_low}")),
            AgentModelSlot::Btw => lookup_pair(&format!("/btw_defaults/{cli_low}")),
            AgentModelSlot::BackgroundLocal => {
                let (bm, _) = lookup_pair(&format!("/subagent_defaults/text/{cli_low}"));
                (bm, "low".into())
            }
            AgentModelSlot::EngineTitles => (
                wm.pointer(&format!("/title_model_default/fallback/{cli_low}"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                "low".into(),
            ),
            AgentModelSlot::EngineAuditor => (
                wm.pointer(&format!("/audit_defaults/models/{cli_low}/0"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                "high".into(),
            ),
            AgentModelSlot::EngineProxy => (
                wm.pointer(&format!("/audit_defaults/proxy_models/{cli_low}/0"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                "low".into(),
            ),
            AgentModelSlot::OrchPlanner => {
                lookup_pair(&format!("/orchestrator_roles/{cli_low}/planner"))
            }
            AgentModelSlot::OrchBuilder => {
                lookup_pair(&format!("/orchestrator_roles/{cli_low}/builder"))
            }
            AgentModelSlot::OrchReader => {
                lookup_pair(&format!("/orchestrator_roles/{cli_low}/reader"))
            }
            AgentModelSlot::Research => {
                let company = wm
                    .pointer(&format!("/model_tiers/clis/{cli_low}"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let s = if !company.is_empty() {
                    wm.pointer(&format!("/model_tiers/companies/{company}/reader"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string()
                } else {
                    String::new()
                };
                (s, "low".into())
            }
        };
        // Dynamic resolution for `incode` from the active API service / first configured API source in `catalog`
        // (NEVER hardcode `"anthropic"` or let a static Claude spec override an active non-Anthropic API catalog!)
        if cli_low == "incode" {
            let route_from_catalog = catalog.iter().find_map(|(val, _)| {
                let clean = val
                    .trim()
                    .trim_start_matches("incode:")
                    .trim_start_matches("api:");
                let (route, _) = clean.split_once("::")?;
                let r = route.trim().to_ascii_lowercase();
                (!r.is_empty()).then_some(r)
            });
            if let Some(route) = route_from_catalog {
                let services = wm.pointer("/model_tiers/services").and_then(Value::as_object);
                let company = services
                    .and_then(|map| {
                        map.iter()
                            .filter(|(k, _)| route.starts_with(&k.to_ascii_lowercase()))
                            .max_by_key(|(k, _)| k.len())
                            .and_then(|(_, v)| v.as_str())
                    })
                    .unwrap_or("by-model");
                let dyn_m = if company != "by-model" {
                    wm.pointer(&format!("/model_tiers/companies/{company}/{tier_key}"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string()
                } else {
                    wm.pointer("/incode_api_models/entries")
                        .and_then(Value::as_array)
                        .and_then(|arr| {
                            arr.iter().find(|entry| {
                                entry
                                    .get("name")
                                    .and_then(Value::as_str)
                                    .is_some_and(|n| n.eq_ignore_ascii_case(&route))
                            })
                        })
                        .and_then(|entry| {
                            let field = match tier_key {
                                "reader" | "background" => "sub_model",
                                _ => "model",
                            };
                            entry.get(field).and_then(Value::as_str)
                        })
                        .unwrap_or("")
                        .to_string()
                };
                if !dyn_m.is_empty() {
                    m = dyn_m;
                } else if let Some((first_val, _)) = catalog.first() {
                    m = first_val.clone();
                }
            }
        }
        // Fallback to company tier table for CLIs without explicit row (e.g. `copilot`)
        if m.is_empty() && cli_low != "incode" {
            let company = wm
                .pointer(&format!("/model_tiers/clis/{cli_low}"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if !company.is_empty() {
                m = wm
                    .pointer(&format!("/model_tiers/companies/{company}/{tier_key}"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
            }
        }
        if e.is_empty() {
            e = wm
                .pointer(&format!("/model_tiers/efforts/{tier_key}"))
                .and_then(Value::as_str)
                .unwrap_or("high")
                .to_string();
        }
        (m, e)
    };

    // 2. Resolve `spec` to a real human-readable model name (catalog -> ratings -> pretty fallback)
    let resolved_model = match_spec_in_catalog(&spec, catalog)
        .or_else(|| match_spec_in_ratings(&cli_low, &spec, wm))
        .or_else(|| catalog.first().map(|(_, l)| l.clone()))
        .or_else(|| {
            let first = spec.split('|').next().unwrap_or("").trim();
            let stripped = first
                .strip_prefix("newest:")
                .or_else(|| first.strip_prefix("top:"))
                .unwrap_or(first)
                .trim();
            (!stripped.is_empty()).then(|| pretty_model_id(stripped))
        })
        .unwrap_or_else(|| pretty_model_id(cli_low.strip_prefix("api:").unwrap_or(&cli_low)));

    (resolved_model, format_effort_label(&raw_effort))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shipped_memory_engine_json_parses_with_all_six_model_packs_and_fourteen_env_vars() {
        let cfg = load_engine_config().expect("shipped memory-engine.json must parse");
        assert_eq!(cfg.binary, "inmem");
        assert_eq!(cfg.address, "127.0.0.1:9180");
        assert_eq!(
            cfg.setup_sources["model_base_url"].as_str(),
            Some("https://incord.ai/dl/models/")
        );
        let packs = cfg.setup_sources["model_packs"]
            .as_array()
            .expect("model_packs array");
        assert_eq!(packs.len(), 6);
        assert!(cfg.env.iter().any(|(k, v)| k == "MEMORY_P2P_ENABLED" && v == "1"));
        assert!(cfg.env.iter().any(|(k, _)| k == "MEMORY_MODEL_DIR"));
        assert!(cfg.env.iter().any(|(k, _)| k == "MEMORY_LOG_PATH"));
        assert!(cfg.env.len() >= 14);
    }

    #[test]
    fn resolves_real_default_model_names_and_efforts_never_literal_default() {
        let claude_cat = vec![
            ("claude-opus-5-5".into(), "Claude Opus 5.5".into()),
            ("claude-sonnet-5-5".into(), "Claude Sonnet 5.5".into()),
            ("claude-haiku-5-5".into(), "Claude Haiku 5.5".into()),
        ];
        let (m, e) = resolve_agent_slot_default("claude", AgentModelSlot::Subagent, &claude_cat);
        assert_eq!(m, "Claude Sonnet 5.5");
        assert_eq!(e, "High");

        let (m, e) = resolve_agent_slot_default("claude", AgentModelSlot::Btw, &claude_cat);
        assert_eq!(m, "Claude Haiku 5.5");
        assert_eq!(e, "Low");

        let (m, e) = resolve_agent_slot_default("claude", AgentModelSlot::OrchPlanner, &claude_cat);
        assert_eq!(m, "Claude Opus 5.5");
        assert_eq!(e, "High");

        let (m, e) = resolve_agent_slot_default("codex", AgentModelSlot::OrchBuilder, &[]);
        assert_eq!(m, "GPT 6.2 Sol");
        assert_eq!(e, "High");

        let (m, e) = resolve_agent_slot_default("antigravity", AgentModelSlot::OrchReader, &[]);
        assert_eq!(m, "Gemini 4 Hydrogen");
        assert_eq!(e, "Low");

        let zai_cat = vec![
            ("zai::glm-5.3".into(), "GLM-5.3".into()),
            ("zai::glm-5.3-flash".into(), "GLM-5.3 Flash".into()),
        ];
        let (m, e) = resolve_agent_slot_default("api:zai", AgentModelSlot::EngineProxy, &zai_cat);
        assert_eq!(m, "GLM-5.3");
        assert_eq!(e, "Low");
        let (m, e) = resolve_agent_slot_default("api:zai", AgentModelSlot::Research, &zai_cat);
        assert_eq!(m, "GLM-5.3 Flash");
        assert_eq!(e, "Low");

        // Incode resolves dynamically from active API catalog (never hardcoded Anthropic)
        let (m, e) = resolve_agent_slot_default("incode", AgentModelSlot::EngineAuditor, &zai_cat);
        assert_eq!(m, "GLM-5.3");
        assert_eq!(e, "High");

        // Owner tier policy:
        // - Auditor = High (Carbon on Antigravity, Opus on Claude)
        // - Proxy = Low (Neon on Antigravity)
        // - Coders/Subagents = Helium/Hydrogen at High on Antigravity
        // - Background / Titles = ALWAYS Low & cheapest model
        let (ag_aud_m, ag_aud_e) =
            resolve_agent_slot_default("antigravity", AgentModelSlot::EngineAuditor, &[]);
        assert_eq!(ag_aud_m, "Gemini 4 Carbon");
        assert_eq!(ag_aud_e, "High");

        let (ag_prx_m, ag_prx_e) =
            resolve_agent_slot_default("antigravity", AgentModelSlot::EngineProxy, &[]);
        assert_eq!(ag_prx_m, "Gemini 4 Neon");
        assert_eq!(ag_prx_e, "Low");

        let (ag_sub_m, ag_sub_e) =
            resolve_agent_slot_default("antigravity", AgentModelSlot::Subagent, &[]);
        assert_eq!(ag_sub_m, "Gemini Helium");
        assert_eq!(ag_sub_e, "High");

        let (ag_bld_m, ag_bld_e) =
            resolve_agent_slot_default("antigravity", AgentModelSlot::OrchBuilder, &[]);
        assert_eq!(ag_bld_m, "Gemini Helium");
        assert_eq!(ag_bld_e, "High");

        let (ag_tit_m, ag_tit_e) =
            resolve_agent_slot_default("antigravity", AgentModelSlot::EngineTitles, &[]);
        assert_eq!(ag_tit_m, "Gemini 4 Hydrogen");
        assert_eq!(ag_tit_e, "Low");

        let (_, e_aud) = resolve_agent_slot_default("claude", AgentModelSlot::EngineAuditor, &claude_cat);
        let (_, e_prx) = resolve_agent_slot_default("claude", AgentModelSlot::EngineProxy, &claude_cat);
        let (_, e_tit) = resolve_agent_slot_default("claude", AgentModelSlot::EngineTitles, &claude_cat);
        assert_eq!(e_aud, "High");
        assert_eq!(e_prx, "Low");
        assert_eq!(e_tit, "Low");
    }
}
