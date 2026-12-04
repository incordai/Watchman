// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Settings › Local models: which speech model the engine fetches (Fast, Small or
//! both). The memory embedder and reranker and the Mini LLM ship at q4 only (the
//! owner, 2026-11-10), so they have no switch.
//!
//! The settings file stays the one truth (`config.rs`): a choice is written into
//! the owner's override file, `memory-engine.json` in Watchman's app config
//! folder, as `speech_model`, and the engine's setup file (`EngineConfig::setup_file`) is
//! written again from the new effective settings through `write_setup_sources`.
//! The page then asks the engine to re-read it (`POST /v1/memory/models/replan`,
//! `src/features/settings/model/localModelsApi.ts`).
//!
//! Called from the window: `local_models_choices`, `local_models_choose` and
//! `local_models_restart_engine`, registered in `lib.rs` and invoked by
//! `src/features/settings/model/localModelsApi.ts`.

use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value};
use tauri::Manager;

use super::config::{EngineConfig, Machine, OVERRIDE_FILE};
use super::host::Ops;

/// The models that ship at one version only, q4 (the owner, 2026-11-10: "make only q4 model install
/// on download, no q8 model from embedder, reranker or llm will be downloaded"): no switch for them.
const Q4_ONLY_MODELS: [&str; 2] = ["search", "language"];
/// What the speech choice may be.
const SPEECH_CHOICES: [&str; 3] = ["fast", "small", "both"];

/// What the settings choose now, one word per switch: what the page shows before
/// the engine has answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Choices {
    /// "fast", "small" or "both" for speech to text.
    pub speech: String,
}

/// A setting's value as a word; `None` when it is absent, not a string or blank.
fn word(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|s| !s.is_empty())
}

/// The choices in effective `setup_sources` (`EngineConfig::setup_sources`): none
/// for speech is "fast", as the engine reads it. Called by
/// `local_models_choices` and `local_models_choose`.
pub fn effective(setup_sources: &Value) -> Choices {
    Choices {
        speech: word(&setup_sources["speech_model"])
            .unwrap_or("fast")
            .to_string(),
    }
}

/// Whether `value` is allowed for `model`; the reason it is not otherwise. Called
/// by `choose` before it touches any file.
fn check(model: &str, value: &str) -> Result<(), String> {
    if Q4_ONLY_MODELS.contains(&model) {
        return Err(format!(
            "Only the q4 version of {model} ships, so there is nothing to choose."
        ));
    }
    if model != "speech" {
        return Err(format!("There is no switch for \"{model}\"."));
    }
    if SPEECH_CHOICES.contains(&value) {
        Ok(())
    } else {
        Err(format!(
            "\"{value}\" is not a choice for {model}; it is one of {}.",
            SPEECH_CHOICES.join(", ")
        ))
    }
}

/// Sets the speech choice to `value` in the override's keys `over`, keeping what
/// else is there. Called by `choose`; the value is already checked.
fn apply(over: &mut Map<String, Value>, value: &str) {
    over.insert("speech_model".into(), Value::String(value.into()));
}

/// Reads the override file in `dir`: its keys, or none when there is no file. A
/// file that is not a JSON object is an error, so a broken file is never
/// overwritten and its content lost.
fn read_override(dir: &Path) -> Result<Map<String, Value>, String> {
    let path = dir.join(OVERRIDE_FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(e) => return Err(format!("{}: {e}", path.display())),
    };
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err(format!(
            "{} is not an object, so it was left as it is.",
            path.display()
        )),
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

/// Saves the choice of `model` into the override file in `dir` (through a
/// temporary file, so a half-written file is never read: `downloads.rs`
/// `write_whole`), and returns the settings as they are now. Calls `check`,
/// `read_override`, `apply` and `EngineConfig::load`; called by
/// `local_models_choose`, which then rewrites the engine's setup file.
pub fn choose(
    dir: &Path,
    machine: &Machine,
    model: &str,
    value: &str,
) -> Result<EngineConfig, String> {
    check(model, value)?;
    let mut over = read_override(dir)?;
    apply(&mut over, value);
    let place = dir.join(OVERRIDE_FILE);
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut text = serde_json::to_string_pretty(&Value::Object(over)).map_err(|e| e.to_string())?;
    text.push('\n');
    crate::downloads::write_whole(&place, text.as_bytes())
        .map_err(|e| format!("{}: {e}", place.display()))?;
    EngineConfig::load(Some(dir), machine)
}

/// Watchman's app config folder, where the override file is.
fn config_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}

/// What the settings choose now, for the page to show before the engine answers.
/// Called by the window (`localModelsApi.ts` `localChoices`); calls
/// `EngineConfig::load` and `effective`.
#[tauri::command]
pub fn local_models_choices(app: tauri::AppHandle) -> Result<Choices, String> {
    let cfg = EngineConfig::load(Some(&config_dir(&app)?), &Machine::current())?;
    Ok(effective(&cfg.setup_sources))
}

/// Saves a choice (`model` "speech" with "fast", "small" or "both"; the q4-only
/// models are refused) and rewrites the engine's setup file
/// to match; the window then asks the engine to re-read it. Called by the window
/// (`localModelsApi.ts` `chooseLocalModel`); calls `choose`, `super::write_setup_sources`
/// and `effective`.
#[tauri::command]
pub fn local_models_choose(
    app: tauri::AppHandle,
    model: String,
    value: String,
) -> Result<Choices, String> {
    let cfg = choose(&config_dir(&app)?, &Machine::current(), &model, &value)?;
    super::write_setup_sources(&cfg)?;
    Ok(effective(&cfg.setup_sources))
}

/// Restarts the engine so it loads a model it has just fetched: the engine's own
/// stop command (`commands.stop`, `SystemOps::stop`, which waits for its stores
/// to close), then the same check Settings › Account runs (`super::spawn_pass`,
/// as `memory_engine_repair`), which starts it again where the OS service has not
/// already. Runs off the window's thread, since the stop can take a while. Called
/// by the window (`localModelsApi.ts` `restartEngine`).
#[tauri::command]
pub fn local_models_restart_engine(app: tauri::AppHandle) -> Result<(), String> {
    let cfg = super::settings();
    let Some(engine) = super::bundled_engine(cfg) else {
        return Err("This Watchman ships no engine, so it cannot restart one.".into());
    };
    std::thread::spawn(move || {
        let ops = super::SystemOps { cfg, engine };
        if let Err(e) = ops.stop() {
            eprintln!("[memory-engine] restart: {e}");
        }
        super::spawn_pass(app);
    });
    Ok(())
}

#[cfg(test)]
#[path = "local_models_tests.rs"]
mod tests;
