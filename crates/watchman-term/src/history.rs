//! Scrollback persistence per terminal tab id (`~/.incord/watchman/terminal-history/<id>.txt`).
//!
//! Direct pure-Rust port of `D:\Projects\watchman\src-tauri\src\agents\terminal_history.rs`:
//! - Strict tab-id validation (`[A-Za-z0-9-]{1,64}`) prevents path traversal.
//! - Refuses symlinks or files where the history folder belongs.
//! - Atomic temp-file write + rename under a mutex.
//! - `retain()` sweeps stale closed tabs while keeping active/restored ones.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

const DIR_NAME: &str = "terminal-history";
const LAYOUT_FILE: &str = "terminal-layout.json";
const EXTENSION: &str = "txt";
pub const MAX_BYTES: usize = 2 * 1024 * 1024;
const MAX_LAYOUT_BYTES: usize = 256 * 1024;

/// Persisted terminal tab metadata restored automatically on app restart.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedTerminalTab {
    pub id: String,
    pub cwd: Option<String>,
    pub agent_id: Option<String>,
    pub docked: bool,
}

/// Persisted dock state & tab list (`~/.incord/watchman/terminal-layout.json`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TerminalLayout {
    pub open: bool,
    pub side: String,
    pub size: f32,
    pub active_tab_id: Option<String>,
    pub next_seq: u64,
    pub tabs: Vec<SavedTerminalTab>,
}

pub fn save_layout_in(base: &Path, layout: &TerminalLayout) -> Result<(), String> {
    std::fs::create_dir_all(base).map_err(|e| format!("Couldn't create {}: {e}", base.display()))?;
    let json = serde_json::to_string_pretty(layout)
        .map_err(|e| format!("Couldn't serialize terminal layout: {e}"))?;
    if json.len() > MAX_LAYOUT_BYTES {
        return Err("Terminal layout is too large.".into());
    }
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let file = base.join(LAYOUT_FILE);
    let temp = base.join("terminal-layout.tmp");
    std::fs::write(&temp, json.as_bytes())
        .map_err(|e| format!("Couldn't write terminal layout: {e}"))?;
    std::fs::rename(&temp, &file).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        format!("Couldn't save terminal layout: {e}")
    })
}

pub fn load_layout_in(base: &Path) -> Option<TerminalLayout> {
    let file = base.join(LAYOUT_FILE);
    let bytes = std::fs::read(&file).ok()?;
    if bytes.len() > MAX_LAYOUT_BYTES {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

pub fn save_layout(layout: &TerminalLayout) -> Result<(), String> {
    save_layout_in(&default_base_dir()?, layout)
}

pub fn load_layout() -> Option<TerminalLayout> {
    let base = default_base_dir().ok()?;
    load_layout_in(&base)
}

static STORE_LOCK: Mutex<()> = Mutex::new(());

pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub fn default_base_dir() -> Result<PathBuf, String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or_else(|| "Could not locate home directory for terminal history.".to_string())?;
    Ok(home.join(".incord").join("watchman"))
}

fn history_file(dir: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("Not a valid terminal id.".into());
    }
    Ok(dir.join(format!("{id}.{EXTENSION}")))
}

pub fn prepare(base: &Path) -> Result<PathBuf, String> {
    let dir = base.join(DIR_NAME);
    match std::fs::symlink_metadata(&dir) {
        Ok(meta) if meta.file_type().is_symlink() => Err(format!(
            "{} is a link, so terminal history isn't kept there.",
            dir.display()
        )),
        Ok(meta) if !meta.is_dir() => Err(format!(
            "{} is a file, so terminal history has nowhere to go.",
            dir.display()
        )),
        Ok(_) => Ok(dir),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
            Ok(dir)
        }
        Err(e) => Err(format!("Couldn't check {}: {e}", dir.display())),
    }
}

pub fn load_in(dir: &Path, id: &str) -> Result<Option<String>, String> {
    let file = history_file(dir, id)?;
    match std::fs::read(&file) {
        Ok(bytes) if bytes.len() > MAX_BYTES => Ok(None),
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Couldn't read terminal history: {e}")),
    }
}

pub fn save_in(dir: &Path, id: &str, data: &str) -> Result<(), String> {
    let file = history_file(dir, id)?;
    if data.len() > MAX_BYTES {
        return Err("Terminal history is too large to keep.".into());
    }
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let temp = dir.join(format!("{id}.tmp"));
    std::fs::write(&temp, data.as_bytes())
        .map_err(|e| format!("Couldn't save terminal history: {e}"))?;
    std::fs::rename(&temp, &file).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        format!("Couldn't save terminal history: {e}")
    })
}

pub fn retain_in(dir: &Path, keep: &HashSet<&str>) -> Result<(), String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entries = std::fs::read_dir(dir)
        .map_err(|e| format!("Couldn't list terminal history: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let ext = path.extension().and_then(|s| s.to_str());
        let stale = match ext {
            Some(EXTENSION) => valid_id(stem) && !keep.contains(stem),
            Some("tmp") => valid_id(stem),
            _ => false,
        };
        if stale && entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            let _ = std::fs::remove_file(&path);
        }
    }
    Ok(())
}

pub fn load(id: &str) -> Result<Option<String>, String> {
    let dir = prepare(&default_base_dir()?)?;
    load_in(&dir, id)
}

pub fn save(id: &str, data: &str) -> Result<(), String> {
    let dir = prepare(&default_base_dir()?)?;
    save_in(&dir, id, data)
}

pub fn remove(id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("Not a valid terminal id.".into());
    }
    let dir = prepare(&default_base_dir()?)?;
    let file = dir.join(format!("{id}.{EXTENSION}"));
    match std::fs::remove_file(&file) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Couldn't remove terminal history: {e}")),
    }
}

pub fn retain(keep_ids: &[String]) -> Result<(), String> {
    let dir = prepare(&default_base_dir()?)?;
    let keep: HashSet<&str> = keep_ids.iter().map(String::as_str).collect();
    retain_in(&dir, &keep)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "watchman-term-history-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        prepare(&dir).unwrap()
    }

    const ID: &str = "term-0b6f3c1e-8d2a-4e8f-9a51";

    #[test]
    fn saves_loads_and_retains_history() {
        let dir = scratch("roundtrip");
        assert_eq!(load_in(&dir, ID).unwrap(), None);
        save_in(&dir, ID, "hello\r\n$ ").unwrap();
        assert_eq!(load_in(&dir, ID).unwrap().as_deref(), Some("hello\r\n$ "));
        let other = "term-closed-0001";
        save_in(&dir, other, "old").unwrap();
        retain_in(&dir, &HashSet::from([ID])).unwrap();
        assert_eq!(load_in(&dir, ID).unwrap().as_deref(), Some("hello\r\n$ "));
        assert_eq!(load_in(&dir, other).unwrap(), None);
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn refuses_traversal_ids_and_oversize_payloads() {
        let dir = scratch("safety");
        for bad in ["", "../x", "a/b", "a\\b", "x.txt", &"a".repeat(65)] {
            assert!(save_in(&dir, bad, "x").is_err(), "{bad:?}");
            assert!(load_in(&dir, bad).is_err(), "{bad:?}");
        }
        assert!(save_in(&dir, ID, &"x".repeat(MAX_BYTES + 1)).is_err());
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn saves_and_loads_terminal_layout() {
        let dir = scratch("layout");
        let base = dir.parent().unwrap();
        let layout = TerminalLayout {
            open: true,
            side: "bottom".into(),
            size: 260.0,
            active_tab_id: Some(ID.into()),
            next_seq: 4,
            tabs: vec![SavedTerminalTab {
                id: ID.into(),
                cwd: Some(r"D:\PABNA\hindi-news-portal".into()),
                agent_id: None,
                docked: true,
            }],
        };
        save_layout_in(base, &layout).unwrap();
        assert_eq!(load_layout_in(base), Some(layout));
        std::fs::remove_dir_all(base).unwrap();
    }
}
