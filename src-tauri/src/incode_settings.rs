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
pub(crate) fn with_defaults(existing: Option<Value>, defaults: &[Value]) -> Result<Option<Value>, String> {
    let mut settings = match existing {
        None => Map::new(),
        Some(Value::Object(map)) => map,
        Some(_) => return Err("Incode's settings file is not a JSON object".into()),
    };
    let models = settings.entry("api_models").or_insert_with(|| Value::Array(Vec::new()));
    let Some(models) = models.as_array_mut() else {
        return Err("Incode's settings file has an api_models that is not a list".into());
    };
    let name_of = |entry: &Value| entry.get("name").and_then(Value::as_str).map(str::trim).map(str::to_string);
    let mut added = false;
    for entry in defaults {
        let Some(name) = name_of(entry).filter(|n| !n.is_empty()) else { continue };
        match models.iter_mut().find(|have| name_of(have).as_deref() == Some(name.as_str())) {
            None => {
                models.push(entry.clone());
                added = true;
            }
            Some(Value::Object(have)) => {
                for (key, value) in entry.as_object().into_iter().flatten() {
                    if key != "$comment" && !have.contains_key(key) {
                        have.insert(key.clone(), value.clone());
                        added = true;
                    }
                }
            }
            Some(_) => {}
        }
    }
    Ok(added.then_some(Value::Object(settings)))
}

/// Add the shipped API services missing from Incode's settings file, creating it when absent, through a temp file
/// renamed over it. A file that cannot be read as settings is left alone and the reason is returned.
pub(crate) fn ensure_default_api_models() -> Result<(), String> {
    let Some(path) = admin_path() else {
        return Ok(());
    };
    let existing = match std::fs::read_to_string(&path) {
        Ok(text) => Some(serde_json::from_str::<Value>(&text).map_err(|e| format!("{} is not valid JSON: {e}", path.display()))?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("Couldn't read {}: {e}", path.display())),
    };
    let Some(next) = with_defaults(existing, &shipped())? else {
        return Ok(());
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?;
    let staged = path.with_extension("json.watchman-new");
    std::fs::write(&staged, text).map_err(|e| format!("Couldn't write {}: {e}", staged.display()))?;
    std::fs::rename(&staged, &path).map_err(|e| format!("Couldn't replace {}: {e}", path.display()))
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
        let made = with_defaults(None, &defaults()).unwrap().expect("a file is made");
        let names: Vec<&str> = made["api_models"].as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["zai", "openrouter"]);
    }

    /// The user's own entry and every other setting stay exactly as they are.
    #[test]
    fn the_users_entries_and_settings_are_kept_and_only_missing_ones_are_added() {
        let mine = json!({
            "agent": "antigravity",
            "api_models": [{"name": "zai", "group": "My GLM", "key_env": "MY_ZAI", "model": "glm-9"}]
        });
        let next = with_defaults(Some(mine), &defaults()).unwrap().expect("openrouter was missing");
        assert_eq!(next["agent"], "antigravity");
        let models = next["api_models"].as_array().unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[0], json!({"name": "zai", "group": "My GLM", "key_env": "MY_ZAI", "model": "glm-9"}));
        assert_eq!(models[1]["name"], "openrouter");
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
        let next = with_defaults(Some(mine), &shipped).unwrap().expect("fields were missing");
        let router = &next["api_models"][0];
        assert_eq!(router["group"], "My Router");
        assert_eq!(router["key_env"], "MY_KEY");
        assert_eq!(router["model"], "m");
        assert_eq!(router["cache_ttl"], "5m", "the user's own lifetime is kept");
        assert_eq!(router["cache_marks_for"], json!(["vendor/"]));
        assert_eq!(router["session_field"], "session_id");
        assert_eq!(with_defaults(Some(next), &shipped).unwrap(), None, "nothing more to add");
    }

    #[test]
    fn nothing_is_written_when_nothing_is_missing_and_a_bad_file_is_left_alone() {
        let full = with_defaults(None, &defaults()).unwrap();
        assert_eq!(with_defaults(full, &defaults()).unwrap(), None);
        assert!(with_defaults(Some(json!([1, 2])), &defaults()).is_err());
        assert!(with_defaults(Some(json!({"api_models": "x"})), &defaults()).is_err());
    }
}
