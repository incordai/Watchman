//! Persistent user-customizable workspace keybindings (`keybindings.json`).
//! Supports custom overrides, disabling a shortcut, per-command reset, and category grouping
//! matching `SettingsKeybindingsPage.tsx`.

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::providers::watchman_data_dir;

const FILE: &str = "keybindings.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeybindingSpec {
    pub id: String,
    pub label: String,
    /// `"app"` | `"workspace"`
    #[serde(default = "default_cat")]
    pub category: String,
    #[serde(default = "default_when")]
    pub when: String,
    pub default_shortcut: String,
    pub shortcut: String,
    #[serde(default)]
    pub disabled: bool,
}

fn default_cat() -> String {
    "app".into()
}
fn default_when() -> String {
    "Global".into()
}

pub fn default_keybindings() -> Vec<KeybindingSpec> {
    let m = if cfg!(target_os = "macos") { "Cmd" } else { "Ctrl" };
    let rows = [
        ("quick-search", "App: Search / Command Palette", "app", "Global", format!("{m}+K")),
        ("quick-composer", "App: Quick Composer", "app", "Global", format!("{m}+Shift+K")),
        ("settings", "App: Settings", "app", "Global", format!("{m}+,")),
        ("toggle-rail", "App: Toggle Sidebar", "app", "Global", format!("{m}+B")),
        ("notifications", "App: Notifications Drawer", "app", "Global", format!("{m}+Shift+N")),
        ("live-stage", "App: Live Stage & Explain Deck", "app", "Global", format!("{m}+Shift+L")),
        ("quick-open", "App: Go to File", "workspace", "Workspace", format!("{m}+P")),
        ("find-in-files", "App: Find in Files", "workspace", "Workspace", format!("{m}+Shift+F")),
        ("new-tab", "Workspace: New Session Tab", "workspace", "Workspace", format!("{m}+T")),
        ("close-tab", "Workspace: Close Active Tab", "workspace", "Workspace", format!("{m}+W")),
        ("save-file", "Editor: Save Active File", "workspace", "Editor", format!("{m}+S")),
        ("toggle-terminal", "Terminal: Toggle Dock", "workspace", "Workspace", format!("{m}+`")),
    ];
    rows.into_iter()
        .map(|(id, label, cat, when, def)| KeybindingSpec {
            id: id.into(),
            label: label.into(),
            category: cat.into(),
            when: when.into(),
            default_shortcut: def.clone(),
            shortcut: def,
            disabled: false,
        })
        .collect()
}

fn keybindings_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(FILE))
}

pub fn load_keybindings() -> Vec<KeybindingSpec> {
    keybindings_path()
        .map(|p| load_keybindings_in(&p))
        .unwrap_or_else(default_keybindings)
}

pub(crate) fn load_keybindings_in(path: &Path) -> Vec<KeybindingSpec> {
    let overrides: BTreeMap<String, String> = fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mut specs = default_keybindings();
    for spec in &mut specs {
        if let Some(custom) = overrides.get(&spec.id) {
            let trimmed = custom.trim();
            if trimmed == "__disabled__" {
                spec.disabled = true;
            } else if !trimmed.is_empty() {
                spec.shortcut = trimmed.to_string();
                spec.disabled = false;
            }
        }
    }
    specs
}

pub fn save_keybinding_override(id: &str, shortcut: &str) -> Result<Vec<KeybindingSpec>, String> {
    let p = keybindings_path().ok_or("Watchman data directory unavailable")?;
    save_keybinding_override_in(&p, id, shortcut)
}

pub fn disable_keybinding(id: &str, disabled: bool) -> Result<Vec<KeybindingSpec>, String> {
    let p = keybindings_path().ok_or("Watchman data directory unavailable")?;
    let mut overrides: BTreeMap<String, String> = fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    if disabled {
        overrides.insert(id.trim().to_string(), "__disabled__".into());
    } else {
        overrides.remove(id.trim());
    }
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(&overrides).map_err(|e| e.to_string())?;
    fs::write(&p, body).map_err(|e| e.to_string())?;
    Ok(load_keybindings_in(&p))
}

pub fn reset_single_keybinding(id: &str) -> Result<Vec<KeybindingSpec>, String> {
    disable_keybinding(id, false)
}

pub(crate) fn save_keybinding_override_in(
    path: &Path,
    id: &str,
    shortcut: &str,
) -> Result<Vec<KeybindingSpec>, String> {
    let clean_id = id.trim();
    let clean_sc = shortcut.trim();
    if clean_id.is_empty() || clean_sc.is_empty() || clean_sc.len() > 48 {
        return Err("Keybinding id and non-empty shortcut (<= 48 chars) required.".into());
    }
    let mut overrides: BTreeMap<String, String> = fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    overrides.insert(clean_id.to_string(), clean_sc.to_string());
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(&overrides).map_err(|e| e.to_string())?;
    fs::write(path, body).map_err(|e| e.to_string())?;
    Ok(load_keybindings_in(path))
}

pub fn reset_keybindings() -> Result<Vec<KeybindingSpec>, String> {
    if let Some(p) = keybindings_path()
        && p.exists()
    {
        fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(default_keybindings())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persists_and_loads_custom_keybinding_overrides() {
        let p = std::env::temp_dir()
            .join(format!("watchman-kb-test-{}.json", std::process::id()));
        let _ = fs::remove_file(&p);
        let updated = save_keybinding_override_in(&p, "quick-search", "Alt+Space").unwrap();
        let entry = updated.iter().find(|k| k.id == "quick-search").unwrap();
        assert_eq!(entry.shortcut, "Alt+Space");
        assert!(!entry.disabled);
        let _ = fs::remove_file(&p);
    }
}
