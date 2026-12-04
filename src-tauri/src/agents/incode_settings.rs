// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! INCODE'S API SERVICES ARE THERE FROM A FRESH INSTALL (the owner's Mac, 2026-11-27: Settings › Providers showed no
//! Incode API key fields, because a fresh install has no Incode settings file, and those fields are read from it).
//! Watchman ships the API services Incode runs jobs on (`memory-engine.json` `watchman.incode_api_models`: the
//! Anthropic API, Z.ai, OpenRouter and Manthan) and, at every start, adds each one missing from Incode's own settings
//! file (`INCODE_DIR`, else `~/.incode/admin.json`), creating the file when there is none. An entry the user already
//! has, by name, is never changed or removed, and every other setting in the file is kept.
//!
//! Called by `lib.rs` at start and by `provider_keys.rs` before it lists Incode's key variables; the file's path is
//! [`admin_path`], which `provider_keys.rs` reads too. Incode reads the same file (incord-code `src/admin.rs`).

use std::path::PathBuf;

use serde_json::{Map, Value};

/// Incode's settings file: `INCODE_DIR/admin.json`, else `~/.incode/admin.json`.
pub(crate) fn admin_path() -> Option<PathBuf> {
    std::env::var_os("INCODE_DIR")
        .map(PathBuf::from)
        .or_else(|| crate::dirs_home().map(|home| PathBuf::from(home).join(".incode")))
        .map(|dir| dir.join("admin.json"))
}

/// The entries Watchman ships (`watchman.incode_api_models.entries`).
fn shipped() -> Vec<Value> {
    crate::memory_engine::settings().watchman["incode_api_models"]["entries"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

/// `existing` (the file's settings, or none) with each of `defaults` whose `name` it lacks added to `api_models`, and
/// each field a shipped entry has that the user's entry of the same name lacks added to it (the owner, 2026-11-27: the
/// prompt-cache settings reach a setup made before they shipped), or `None` when nothing is missing. A field the
/// user's entry has is never changed, and every other setting is kept as it is. Pure.
pub(crate) fn with_defaults(
    existing: Option<Value>,
    defaults: &[Value],
) -> Result<Option<Value>, String> {
    let mut settings = match existing {
        None => Map::new(),
        Some(Value::Object(map)) => map,
        Some(_) => return Err("Incode's settings file is not a JSON object".into()),
    };
    let mut added = false;
    if matches!(
        settings.get("max_steps").and_then(Value::as_u64),
        Some(40 | 80)
    ) {
        settings.insert("max_steps".into(), Value::Number(0.into()));
        added = true;
    }
    let models = settings
        .entry("api_models")
        .or_insert_with(|| Value::Array(Vec::new()));
    let Some(models) = models.as_array_mut() else {
        return Err("Incode's settings file has an api_models that is not a list".into());
    };
    let name_of = |entry: &Value| {
        entry
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .map(str::to_string)
    };
    for entry in defaults {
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
                    .filter(|(key, _)| !WATCHMAN_ONLY.contains(&key.as_str()))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect();
                models.push(Value::Object(fresh));
                added = true;
            }
            Some(Value::Object(have)) => {
                for (key, value) in shipped {
                    if !WATCHMAN_ONLY.contains(&key.as_str()) && !have.contains_key(key) {
                        have.insert(key.clone(), value.clone());
                        added = true;
                    }
                }
                added |= move_off_replaced(have, shipped);
            }
            Some(_) => {}
        }
    }
    Ok(added.then_some(Value::Object(settings)))
}

/// Fields of a shipped entry that are Watchman's own and never go into Incode's file.
const WATCHMAN_ONLY: [&str; 2] = ["$comment", "replaces"];

/// The user's entry moved off the values Watchman shipped before (the shipped entry's `replaces`: `model`,
/// `sub_model`, or `aliases.<name>`, each with its old values) onto what ships now, field by field, only where the
/// entry still holds one of those old values: a value the user chose is never changed (the owner, 2026-11-27: a
/// shipped default named a model its service had replaced). True when it changed anything. Pure.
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
            (Value::Number(h), Value::Number(o)) => {
                h.as_u64() == o.as_u64() && h.as_u64().is_some()
            }
            _ => false,
        });
        if matches_old && *held != now {
            *held = now;
            changed = true;
        }
    }
    changed
}

/// Add the shipped API services missing from Incode's settings file, creating it when absent, through a temp file
/// renamed over it. A file that cannot be read as settings is left alone and the reason is returned.
pub(crate) fn ensure_default_api_models() -> Result<(), String> {
    let Some(path) = admin_path() else {
        return Ok(());
    };
    let Some(next) = with_defaults(read_settings(&path)?, &shipped())? else {
        return Ok(());
    };
    write_settings(&path, &next)
}

/// Incode's settings as the file holds them, `None` when there is no file yet.
fn read_settings(path: &std::path::Path) -> Result<Option<Value>, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            Ok(Some(serde_json::from_str::<Value>(&text).map_err(|e| {
                format!("{} is not valid JSON: {e}", path.display())
            })?))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Couldn't read {}: {e}", path.display())),
    }
}

/// Write `settings` over Incode's settings file through a temp file renamed over it.
fn write_settings(path: &std::path::Path, settings: &Value) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)
            .map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    let staged = path.with_extension("json.watchman-new");
    std::fs::write(&staged, text)
        .map_err(|e| format!("Couldn't write {}: {e}", staged.display()))?;
    std::fs::rename(&staged, path).map_err(|e| format!("Couldn't replace {}: {e}", path.display()))
}

/// The API route names Incode's settings list (`api_models[].name`).
fn route_names(settings: &Value) -> Vec<String> {
    settings["api_models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            m["name"]
                .as_str()
                .map(str::trim)
                .filter(|n| !n.is_empty())
                .map(str::to_string)
        })
        .collect()
}

/// `settings` with `api_fallback` set to `entries` (the owner, 2026-11-27: when an API fails, try another API or a chosen
/// free model first; Incode reads it, `agent::models::api_standby`). Each entry is a route the file lists, or
/// `<route>::<model>`; empty entries are dropped, and an entry naming an unknown route or holding a control character
/// is refused. Pure.
pub(crate) fn with_fallback(settings: Option<Value>, entries: &[String]) -> Result<Value, String> {
    let mut settings = match settings {
        None => Value::Object(Map::new()),
        Some(v @ Value::Object(_)) => v,
        Some(_) => return Err("Incode's settings file is not a JSON object".into()),
    };
    let routes = route_names(&settings);
    let mut kept: Vec<Value> = Vec::new();
    for entry in entries.iter().map(|e| e.trim()).filter(|e| !e.is_empty()) {
        if entry.len() > 300 || entry.chars().any(char::is_control) {
            return Err(format!("`{entry}` is not a fallback Incode can read"));
        }
        let route = entry.split_once("::").map_or(entry, |(r, _)| r.trim());
        if !routes.iter().any(|r| r.eq_ignore_ascii_case(route)) {
            return Err(format!("`{route}` is not one of Incode's API services"));
        }
        kept.push(Value::String(entry.to_string()));
    }
    settings["api_fallback"] = Value::Array(kept);
    Ok(settings)
}

fn validate_service_ids(name: &str, key_env: &str, model: &str) -> Result<(), String> {
    if name.is_empty()
        || !name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return Err("The service's name is lower-case letters, digits, - and _".into());
    }
    if key_env.is_empty()
        || !key_env
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
    {
        return Err("The key's variable name is upper-case letters, digits and _".into());
    }
    if model.is_empty()
        || model.len() > 200
        || model.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("The service needs its model's id".into());
    }
    Ok(())
}

fn validate_service_endpoint(group: &str, format: &str, url: &str) -> Result<(), String> {
    if group.is_empty() || group.len() > 60 || group.chars().any(char::is_control) {
        return Err("The service needs a heading of up to 60 characters".into());
    }
    if format != "anthropic" && format != "openai" {
        return Err("The format is anthropic or openai".into());
    }
    if !url.starts_with("https://")
        || url.len() > 300
        || url.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("The address must be an https:// URL".into());
    }
    Ok(())
}

/// `settings` with one more API service (the owner, 2026-11-27: a Free API section to add more free services as the
/// last fallback): its `name` (lower-case letters, digits, `-`, `_`), heading (`group`), `format` (`anthropic` or
/// `openai`), `https` `url`, the NAME of the variable holding its key (`key_env`, upper-case, never a key) and its
/// `model`. A name the file already has is refused. Pure.
pub(crate) fn with_service(settings: Option<Value>, service: &Value) -> Result<Value, String> {
    let mut settings = match settings {
        None => Value::Object(Map::new()),
        Some(v @ Value::Object(_)) => v,
        Some(_) => return Err("Incode's settings file is not a JSON object".into()),
    };
    let field = |key: &str| {
        service[key]
            .as_str()
            .map(str::trim)
            .unwrap_or("")
            .to_string()
    };
    let (name, group, format, url, key_env, model) = (
        field("name"),
        field("group"),
        field("format"),
        field("url"),
        field("key_env"),
        field("model"),
    );
    validate_service_ids(&name, &key_env, &model)?;
    validate_service_endpoint(&group, &format, &url)?;
    if route_names(&settings)
        .iter()
        .any(|r| r.eq_ignore_ascii_case(&name))
    {
        return Err(format!("Incode already has a service named `{name}`"));
    }
    let entry = serde_json::json!({ "name": name, "group": group, "format": format, "url": url, "key_env": key_env, "model": model });
    match settings.get_mut("api_models").and_then(Value::as_array_mut) {
        Some(models) => models.push(entry),
        None => settings["api_models"] = Value::Array(vec![entry]),
    }
    Ok(settings)
}

/// `settings` with the API route `route`'s sub-agent model (`sub_model`) set to `model` (the owner, 2026-11-27: sub-agents
/// have every API model too; Incode runs a sub-agent of that route on it, `agent::api` sub_model). Empty: none, the route's
/// own model serves its sub-agents. A route the file does not list, or a model id with spaces or control characters, is
/// refused. Pure.
pub(crate) fn with_sub_model(
    settings: Option<Value>,
    route: &str,
    model: &str,
) -> Result<Value, String> {
    let mut settings = match settings {
        None => return Err("Incode has no settings file yet".into()),
        Some(v @ Value::Object(_)) => v,
        Some(_) => return Err("Incode's settings file is not a JSON object".into()),
    };
    let model = model.trim();
    if model.len() > 200 || model.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(format!("`{model}` is not a model id"));
    }
    let entry = settings
        .get_mut("api_models")
        .and_then(Value::as_array_mut)
        .and_then(|models| {
            models.iter_mut().find(|m| {
                m["name"]
                    .as_str()
                    .is_some_and(|n| n.trim().eq_ignore_ascii_case(route.trim()))
            })
        })
        .ok_or_else(|| format!("`{route}` is not one of Incode's API services"))?;
    entry["sub_model"] = Value::String(model.to_string());
    Ok(settings)
}

/// Each API route's sub-agent model, by route name (`""`: the route's own model), for Settings › Agents › Sub-agents.
#[tauri::command]
pub(crate) fn incode_sub_models() -> Result<Map<String, Value>, String> {
    let Some(path) = admin_path() else {
        return Ok(Map::new());
    };
    Ok(read_settings(&path)?
        .map(|s| {
            s["api_models"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|m| {
                    let name = m["name"].as_str()?.trim();
                    (!name.is_empty()).then(|| {
                        (
                            name.to_string(),
                            Value::String(m["sub_model"].as_str().unwrap_or("").trim().to_string()),
                        )
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

/// Set one route's sub-agent model (`with_sub_model`).
#[tauri::command]
pub(crate) fn incode_sub_model_set(route: String, model: String) -> Result<(), String> {
    let path = admin_path().ok_or("No home folder for Incode's settings")?;
    let next = with_sub_model(read_settings(&path)?, &route, &model)?;
    write_settings(&path, &next)
}

/// The fallback order Incode's settings hold (`api_fallback`), for Settings.
#[tauri::command]
pub(crate) fn incode_api_fallback() -> Result<Vec<String>, String> {
    let Some(path) = admin_path() else {
        return Ok(Vec::new());
    };
    Ok(read_settings(&path)?
        .map(|s| {
            s["api_fallback"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|e| e.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default())
}

/// Save the fallback order (`with_fallback`).
#[tauri::command]
pub(crate) fn incode_api_fallback_set(entries: Vec<String>) -> Result<(), String> {
    let path = admin_path().ok_or("No home folder for Incode's settings")?;
    let next = with_fallback(read_settings(&path)?, &entries)?;
    write_settings(&path, &next)
}

fn default_chat_max_tokens() -> u64 {
    30_000
}

/// Standing AI token, context and turn limits stored in Incode's `admin.json` (`0` = Max).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IncodeTokenLimits {
    pub max_tokens: u64,
    pub sub_max_tokens: u64,
    #[serde(default = "default_chat_max_tokens")]
    pub chat_max_tokens: u64,
    pub context_window: u64,
    pub max_steps: usize,
    pub keep_tool_turns: usize,
    pub cli_fold_at_percent: u64,
}

impl Default for IncodeTokenLimits {
    fn default() -> Self {
        Self {
            max_tokens: 0,
            sub_max_tokens: 0,
            chat_max_tokens: default_chat_max_tokens(),
            context_window: 200_000,
            max_steps: 0,
            keep_tool_turns: 3,
            cli_fold_at_percent: 75,
        }
    }
}

/// Read `IncodeTokenLimits` from `settings`, falling back to [`IncodeTokenLimits::default`]. Pure.
pub(crate) fn parse_token_limits(settings: Option<&Value>) -> IncodeTokenLimits {
    let defaults = IncodeTokenLimits::default();
    let Some(obj) = settings.and_then(Value::as_object) else {
        return defaults;
    };
    let first_model = obj
        .get("api_models")
        .and_then(Value::as_array)
        .and_then(|m| m.first());
    let u64_of = |key: &str, fallback: u64| -> u64 {
        obj.get(key)
            .and_then(Value::as_u64)
            .or_else(|| first_model.and_then(|m| m.get(key)).and_then(Value::as_u64))
            .unwrap_or(fallback)
    };
    let usize_of = |key: &str, fallback: usize| -> usize { u64_of(key, fallback as u64) as usize };
    let max_tokens = u64_of("max_tokens", defaults.max_tokens);
    IncodeTokenLimits {
        max_tokens,
        sub_max_tokens: u64_of("sub_max_tokens", max_tokens),
        chat_max_tokens: obj
            .get("chat_max_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(defaults.chat_max_tokens),
        context_window: u64_of("context_window", defaults.context_window),
        max_steps: usize_of("max_steps", defaults.max_steps),
        keep_tool_turns: usize_of("keep_tool_turns", defaults.keep_tool_turns),
        cli_fold_at_percent: obj
            .get("cli_fold_at_percent")
            .and_then(Value::as_u64)
            .unwrap_or(defaults.cli_fold_at_percent),
    }
}

/// `settings` with `limits` written both at top-level and across `api_models[*]` so every Incode API route and CLI fold
/// honors the slider choices (`0` = Max). Pure.
pub(crate) fn with_token_limits(
    settings: Option<Value>,
    limits: IncodeTokenLimits,
) -> Result<Value, String> {
    if limits.cli_fold_at_percent > 100 {
        return Err("CLI fold percentage must be between 0 and 100".into());
    }
    let mut settings = match settings {
        None => Value::Object(Map::new()),
        Some(v @ Value::Object(_)) => v,
        Some(_) => return Err("Incode's settings file is not a JSON object".into()),
    };
    settings["max_tokens"] = serde_json::json!(limits.max_tokens);
    settings["sub_max_tokens"] = serde_json::json!(limits.sub_max_tokens);
    settings["chat_max_tokens"] = serde_json::json!(limits.chat_max_tokens);
    settings["context_window"] = serde_json::json!(limits.context_window);
    settings["max_steps"] = serde_json::json!(limits.max_steps);
    settings["keep_tool_turns"] = serde_json::json!(limits.keep_tool_turns);
    settings["cli_fold_at_percent"] = serde_json::json!(limits.cli_fold_at_percent);
    if let Some(models) = settings.get_mut("api_models").and_then(Value::as_array_mut) {
        for entry in models.iter_mut().filter_map(Value::as_object_mut) {
            entry.insert("max_tokens".into(), serde_json::json!(limits.max_tokens));
            entry.insert(
                "sub_max_tokens".into(),
                serde_json::json!(limits.sub_max_tokens),
            );
            entry.insert(
                "context_window".into(),
                serde_json::json!(limits.context_window),
            );
            entry.insert("max_steps".into(), serde_json::json!(limits.max_steps));
            entry.insert(
                "keep_tool_turns".into(),
                serde_json::json!(limits.keep_tool_turns),
            );
        }
    }
    Ok(settings)
}

/// Read Incode's AI token, context and turn limits (`admin.json`), for Settings › Agents.
#[tauri::command]
pub(crate) fn incode_token_limits() -> Result<IncodeTokenLimits, String> {
    let Some(path) = admin_path() else {
        return Ok(IncodeTokenLimits::default());
    };
    Ok(parse_token_limits(read_settings(&path)?.as_ref()))
}

/// Save Incode's AI token, context and turn limits (`admin.json`), for Settings › Agents.
#[tauri::command]
pub(crate) fn incode_token_limits_set(
    limits: IncodeTokenLimits,
) -> Result<IncodeTokenLimits, String> {
    let path = admin_path().ok_or("No home folder for Incode's settings")?;
    let next = with_token_limits(read_settings(&path)?, limits)?;
    write_settings(&path, &next)?;
    Ok(limits)
}

/// Add an API service (`with_service`); its key field then shows in Settings › Providers.
#[tauri::command]
pub(crate) fn incode_api_service_add(service: Value) -> Result<(), String> {
    let path = admin_path().ok_or("No home folder for Incode's settings")?;
    let next = with_service(read_settings(&path)?, &service)?;
    write_settings(&path, &next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn defaults() -> Vec<Value> {
        vec![
            json!({"name": "zai", "group": "Z.ai API", "key_env": "ZAI_API_KEY", "model": "glm-5.3"}),
            json!({"name": "openrouter", "group": "OpenRouter API", "key_env": "OPENROUTER_API_KEY", "model": "m"}),
        ]
    }

    #[test]
    fn a_fresh_install_gets_every_shipped_service() {
        let made = with_defaults(None, &defaults())
            .unwrap()
            .expect("a file is made");
        let names: Vec<&str> = made["api_models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["zai", "openrouter"]);
    }

    /// The user's own entry and every other setting stay exactly as they are.
    #[test]
    fn the_users_entries_and_settings_are_kept_and_only_missing_ones_are_added() {
        let mine = json!({
            "agent": "antigravity",
            "api_models": [{"name": "zai", "group": "My GLM", "key_env": "MY_ZAI", "model": "glm-9"}]
        });
        let next = with_defaults(Some(mine), &defaults())
            .unwrap()
            .expect("openrouter was missing");
        assert_eq!(next["agent"], "antigravity");
        let models = next["api_models"].as_array().unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(
            models[0],
            json!({"name": "zai", "group": "My GLM", "key_env": "MY_ZAI", "model": "glm-9"})
        );
        assert_eq!(models[1]["name"], "openrouter");
    }

    /// A default shipped by id moves to its family once it ships that way: a setup that still holds an old shipped id
    /// gets the new value; one the user changed is kept; `replaces` never reaches Incode's file (the owner, 2026-11-27).
    #[test]
    fn an_old_shipped_model_moves_to_its_family_and_the_users_own_is_kept() {
        let shipped = vec![json!({
            "name": "api", "key_env": "K", "model": "newest:big", "sub_model": "newest:small",
            "aliases": {"big": "newest:big", "small": "newest:small"},
            "replaces": {"model": ["big-1"], "sub_model": ["small-1"], "aliases.big": ["big-1"], "aliases.small": ["small-1"]}
        })];
        let old = json!({"api_models": [{"name": "api", "key_env": "K", "model": "big-1", "sub_model": "my-pick",
            "aliases": {"big": "big-1", "small": "small-1"}}]});
        let next = with_defaults(Some(old), &shipped).unwrap().expect("moved");
        let entry = &next["api_models"][0];
        assert_eq!(entry["model"], "newest:big");
        assert_eq!(
            entry["sub_model"], "my-pick",
            "the user's own choice is kept"
        );
        assert_eq!(
            entry["aliases"],
            json!({"big": "newest:big", "small": "newest:small"})
        );
        assert!(entry.get("replaces").is_none());
        assert_eq!(
            with_defaults(Some(next.clone()), &shipped).unwrap(),
            None,
            "nothing more to do the next time"
        );
        let fresh = with_defaults(None, &shipped).unwrap().expect("made");
        assert!(
            fresh["api_models"][0].get("replaces").is_none(),
            "a fresh entry has no replaces either"
        );
    }

    /// The fallback order names only Incode's own services, a model pinned after `::`; everything else is kept.
    #[test]
    fn the_api_fallback_names_only_incodes_services_and_keeps_the_rest() {
        let mine = json!({"agent": "codex", "api_models": [{"name": "router"}, {"name": "paid"}]});
        let next = with_fallback(
            Some(mine.clone()),
            &[" router::free/m:free ".into(), "".into(), "paid".into()],
        )
        .unwrap();
        assert_eq!(next["api_fallback"], json!(["router::free/m:free", "paid"]));
        assert_eq!(next["agent"], "codex");
        assert!(
            with_fallback(Some(mine.clone()), &["nobody".into()]).is_err(),
            "an unknown service is refused"
        );
        assert!(with_fallback(Some(mine), &["router\n".into(), "paid\u{7}".into()]).is_err());
    }

    /// A free service is added with every field checked: no key, only the NAME of its variable; a name twice is refused.
    #[test]
    fn a_free_api_service_is_added_with_every_field_checked() {
        let service = json!({"name": "free-nim", "group": "Free NIM", "format": "openai",
            "url": "https://free.invalid/v1/chat/completions", "key_env": "FREE_NIM_KEY", "model": "vendor/model-1"});
        let next =
            with_service(Some(json!({"api_models": [{"name": "router"}]})), &service).unwrap();
        assert_eq!(next["api_models"][1]["name"], "free-nim");
        assert_eq!(next["api_models"][1]["key_env"], "FREE_NIM_KEY");
        assert!(
            with_service(Some(next.clone()), &service).is_err(),
            "the same name twice is refused"
        );
        for (key, bad) in [
            ("url", "http://plain.invalid"),
            ("format", "soap"),
            ("key_env", "lower"),
            ("name", "Bad Name"),
        ] {
            let mut wrong = service.clone();
            wrong[key] = json!(bad);
            assert!(
                with_service(None, &wrong).is_err(),
                "{key}={bad} is refused"
            );
        }
    }

    /// An API service's sub-agent model is set on that service alone, cleared with an empty one; an unknown service or a
    /// model id with a space is refused (the owner, 2026-11-27: sub-agents have every API model too).
    #[test]
    fn a_services_sub_agent_model_is_set_on_it_alone() {
        let file = json!({"api_models": [{"name": "router", "model": "big"}, {"name": "other", "sub_model": "keep"}]});
        let next = with_sub_model(Some(file.clone()), "Router", "small-1").unwrap();
        assert_eq!(next["api_models"][0]["sub_model"], "small-1");
        assert_eq!(
            next["api_models"][1]["sub_model"], "keep",
            "another service is untouched"
        );
        assert_eq!(
            with_sub_model(Some(next), "router", " ").unwrap()["api_models"][0]["sub_model"],
            "",
            "empty: the route's own model"
        );
        assert!(with_sub_model(Some(file.clone()), "missing", "x").is_err());
        assert!(with_sub_model(Some(file), "router", "two words").is_err());
        assert!(
            with_sub_model(None, "router", "x").is_err(),
            "no settings file: nothing to set"
        );
    }

    /// A field shipped after the user's entry was made (the cache settings) is added to it; theirs stay as they are.
    #[test]
    fn a_newly_shipped_field_reaches_the_users_entry_without_changing_theirs() {
        let mine = json!({"api_models": [
            {"name": "openrouter", "group": "My Router", "key_env": "MY_KEY", "model": "m", "cache_ttl": "5m"},
            {"name": "zai", "group": "Z.ai API", "key_env": "ZAI_API_KEY", "model": "glm-5.3"}
        ]});
        let shipped = vec![json!({
            "name": "openrouter", "group": "OpenRouter API", "key_env": "OPENROUTER_API_KEY", "model": "x",
            "cache_ttl": "1h", "cache_marks_for": ["vendor/"], "session_field": "session_id"
        })];
        let next = with_defaults(Some(mine), &shipped)
            .unwrap()
            .expect("fields were missing");
        let router = &next["api_models"][0];
        assert_eq!(router["group"], "My Router");
        assert_eq!(router["key_env"], "MY_KEY");
        assert_eq!(router["model"], "m");
        assert_eq!(router["cache_ttl"], "5m", "the user's own lifetime is kept");
        assert_eq!(router["cache_marks_for"], json!(["vendor/"]));
        assert_eq!(router["session_field"], "session_id");
        assert_eq!(
            with_defaults(Some(next), &shipped).unwrap(),
            None,
            "nothing more to add"
        );
    }

    #[test]
    fn nothing_is_written_when_nothing_is_missing_and_a_bad_file_is_left_alone() {
        let full = with_defaults(None, &defaults()).unwrap();
        assert_eq!(with_defaults(full, &defaults()).unwrap(), None);
        assert!(with_defaults(Some(json!([1, 2])), &defaults()).is_err());
        assert!(with_defaults(Some(json!({"api_models": "x"})), &defaults()).is_err());
    }

    #[test]
    fn token_limits_round_trip_with_unlimited_zero_values() {
        let seed = json!({"api_models": [{"name": "router", "model": "m"}]});
        let limits = IncodeTokenLimits {
            max_tokens: 0,
            sub_max_tokens: 100_000,
            chat_max_tokens: 30_000,
            context_window: 0,
            max_steps: 0,
            keep_tool_turns: 0,
            cli_fold_at_percent: 0,
        };
        let saved = with_token_limits(Some(seed), limits).unwrap();
        assert_eq!(parse_token_limits(Some(&saved)), limits);
        assert_eq!(saved["chat_max_tokens"], 30_000);
        assert_eq!(saved["api_models"][0]["max_tokens"], 0);
        assert_eq!(saved["api_models"][0]["sub_max_tokens"], 100_000);
        assert_eq!(saved["api_models"][0]["max_steps"], 0);
        assert_eq!(saved["api_models"][0]["keep_tool_turns"], 0);
    }
}
