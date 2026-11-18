// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! What a terminal showed, kept across a restart.
//!
//! A shell does not outlive Watchman, so a restored terminal tab starts a new
//! one. Its scrollback is saved here, one file per terminal tab id, and written
//! back into the tab before the new shell starts. The workspace snapshot decides
//! which tabs come back, so `retain` drops every file whose tab it no longer
//! lists and whose shell is not running — a closed terminal leaves nothing
//! behind.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, State};

const DIR_NAME: &str = "terminal-history";
const EXTENSION: &str = "txt";
/// Well above what the front end sends (it trims to fit); a larger body is refused.
const MAX_BYTES: usize = 2 * 1024 * 1024;

/// One writer at a time: a save's temp file and rename, and `retain`'s sweep,
/// must not interleave.
static STORE_LOCK: Mutex<()> = Mutex::new(());

/// Terminal tab ids are UUIDs. Anything else could name a path.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn history_file(dir: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("Not a terminal id.".into());
    }
    Ok(dir.join(format!("{id}.{EXTENSION}")))
}

/// `<base>/terminal-history`, created if missing. A link in its place is
/// refused: scrollback would be written wherever it points.
fn prepare(base: &Path) -> Result<PathBuf, String> {
    let dir = base.join(DIR_NAME);
    match std::fs::symlink_metadata(&dir) {
        Ok(meta) if meta.file_type().is_symlink() => Err(format!(
            "{} is a link, so terminal history isn't kept there. Remove it and try again.",
            dir.display()
        )),
        Ok(meta) if !meta.is_dir() => Err(format!(
            "{} is a file, so terminal history has nowhere to go. Remove it and try again.",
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

fn load(dir: &Path, id: &str) -> Result<Option<String>, String> {
    let file = history_file(dir, id)?;
    match std::fs::read(&file) {
        Ok(bytes) if bytes.len() > MAX_BYTES => Ok(None),
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Couldn't read the terminal's history: {e}")),
    }
}

fn save(dir: &Path, id: &str, data: &str) -> Result<(), String> {
    let file = history_file(dir, id)?;
    if data.len() > MAX_BYTES {
        return Err("The terminal's history is too large to keep.".into());
    }
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    // Written beside the file and renamed over it, so a quit mid-write leaves
    // the previous history rather than half of the new one.
    let temp = dir.join(format!("{id}.tmp"));
    std::fs::write(&temp, data.as_bytes())
        .map_err(|e| format!("Couldn't save the terminal's history: {e}"))?;
    std::fs::rename(&temp, &file).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        format!("Couldn't save the terminal's history: {e}")
    })
}

/// Removes every saved history whose id is not in `keep`, and stray temp files.
fn retain(dir: &Path, keep: &HashSet<&str>) -> Result<(), String> {
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entries = std::fs::read_dir(dir)
        .map_err(|e| format!("Couldn't list the saved terminal history: {e}"))?;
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

fn store_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    prepare(&base)
}

#[tauri::command(async)]
pub fn terminal_history_load(app: AppHandle, id: String) -> Result<Option<String>, String> {
    load(&store_dir(&app)?, &id)
}

#[tauri::command(async)]
pub fn terminal_history_save(app: AppHandle, id: String, data: String) -> Result<(), String> {
    save(&store_dir(&app)?, &id, &data)
}

/// Keeps `ids` (the terminals a just-saved snapshot restores) and every
/// terminal still running in any window: each window saves a snapshot of its
/// own tabs, and must not delete what another window's terminals showed.
#[tauri::command(async)]
pub fn terminal_history_retain(
    app: AppHandle,
    host: State<'_, crate::pty::PtyHost>,
    ids: Vec<String>,
) -> Result<(), String> {
    let live = host.live_ids();
    let keep: HashSet<&str> = ids.iter().chain(live.iter()).map(String::as_str).collect();
    retain(&store_dir(&app)?, &keep)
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

    const ID: &str = "0b6f3c1e-8d2a-4e8f-9a51-3f0f2c7d9e10";

    #[test]
    fn saves_and_loads_a_terminal_history() {
        let dir = scratch("roundtrip");
        assert_eq!(load(&dir, ID).unwrap(), None);
        save(&dir, ID, "\x1b[31mred\x1b[0m\r\n$ ").unwrap();
        assert_eq!(
            load(&dir, ID).unwrap().as_deref(),
            Some("\x1b[31mred\x1b[0m\r\n$ ")
        );
        save(&dir, ID, "newer").unwrap();
        assert_eq!(load(&dir, ID).unwrap().as_deref(), Some("newer"));
        assert!(!dir.join(format!("{ID}.tmp")).exists());
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn an_id_that_could_name_a_path_is_refused() {
        let dir = scratch("ids");
        for id in [
            "",
            "../escape",
            "a/b",
            "a\\b",
            "C:",
            "x.txt",
            &"a".repeat(65),
        ] {
            assert!(save(&dir, id, "x").is_err(), "{id:?} was accepted");
            assert!(load(&dir, id).is_err(), "{id:?} was accepted");
        }
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_history_over_the_limit_is_refused() {
        let dir = scratch("limit");
        let big = "x".repeat(MAX_BYTES + 1);
        assert!(save(&dir, ID, &big).unwrap_err().contains("too large"));
        assert_eq!(load(&dir, ID).unwrap(), None);
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn retain_drops_closed_terminals_and_keeps_everything_else() {
        let dir = scratch("retain");
        let other = "7c1d2e3f-0000-4000-8000-000000000001";
        save(&dir, ID, "kept").unwrap();
        save(&dir, other, "closed").unwrap();
        std::fs::write(dir.join(format!("{other}.tmp")), "half").unwrap();
        std::fs::write(dir.join("notes.md"), "not ours").unwrap();

        retain(&dir, &HashSet::from([ID])).unwrap();

        assert_eq!(load(&dir, ID).unwrap().as_deref(), Some("kept"));
        assert_eq!(load(&dir, other).unwrap(), None);
        assert!(!dir.join(format!("{other}.tmp")).exists());
        assert!(dir.join("notes.md").exists());
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn a_file_in_the_folder_s_place_is_refused() {
        let base =
            std::env::temp_dir().join(format!("watchman-term-history-file-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join(DIR_NAME), "").unwrap();
        assert!(prepare(&base).unwrap_err().contains("is a file"));
        std::fs::remove_dir_all(&base).unwrap();
    }
}
