//! Persistent workspace notes CRUD + search (`notes.json`, matching `workspace/notes.rs`).

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::current_unix_ms;
use crate::providers::watchman_data_dir;

const FILE: &str = "notes.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteRecord {
    pub id: String,
    pub title: String,
    pub body: String,
    pub pinned: bool,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub archived: bool,
    pub updated_at_ms: i64,
}

fn notes_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(FILE))
}

pub fn load_notes() -> Vec<NoteRecord> {
    notes_path()
        .and_then(|p| load_notes_in(&p).ok())
        .unwrap_or_default()
}

pub(crate) fn load_notes_in(path: &Path) -> Result<Vec<NoteRecord>, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let mut rows: Vec<NoteRecord> = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    rows.sort_by(|a, b| b.pinned.cmp(&a.pinned).then(b.updated_at_ms.cmp(&a.updated_at_ms)));
    Ok(rows)
}

pub fn save_note(id: Option<&str>, title: &str, body: &str, pinned: bool) -> Result<NoteRecord, String> {
    save_note_full(id, title, body, pinned, "", &[], false)
}

pub fn save_note_full(
    id: Option<&str>,
    title: &str,
    body: &str,
    pinned: bool,
    project: &str,
    tags: &[String],
    archived: bool,
) -> Result<NoteRecord, String> {
    let p = notes_path().ok_or("Watchman data directory unavailable")?;
    save_note_in(&p, id, title, body, pinned, project, tags, archived)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn save_note_in(
    path: &Path,
    id: Option<&str>,
    title: &str,
    body: &str,
    pinned: bool,
    project: &str,
    tags: &[String],
    archived: bool,
) -> Result<NoteRecord, String> {
    let mut rows = load_notes_in(path).unwrap_or_default();
    let now = current_unix_ms();
    let clean_tags: Vec<String> = tags
        .iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();
    let rec = NoteRecord {
        id: id
            .filter(|s| !s.trim().is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("note-{now}")),
        title: title.trim().to_string(),
        body: body.to_string(),
        pinned,
        project: project.trim().to_string(),
        tags: clean_tags,
        archived,
        updated_at_ms: now,
    };
    if let Some(existing) = rows.iter_mut().find(|n| n.id == rec.id) {
        *existing = rec.clone();
    } else {
        rows.push(rec.clone());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body_json = serde_json::to_string_pretty(&rows).map_err(|e| e.to_string())?;
    fs::write(path, body_json).map_err(|e| e.to_string())?;
    Ok(rec)
}

pub fn delete_note(id: &str) -> Result<bool, String> {
    let p = notes_path().ok_or("Watchman data directory unavailable")?;
    let mut rows = load_notes_in(&p).unwrap_or_default();
    let before = rows.len();
    rows.retain(|n| n.id != id);
    if rows.len() == before {
        return Ok(false);
    }
    let body_json = serde_json::to_string_pretty(&rows).map_err(|e| e.to_string())?;
    fs::write(p, body_json).map_err(|e| e.to_string())?;
    Ok(true)
}

pub fn search_notes<'a>(notes: &'a [NoteRecord], query: &str) -> Vec<&'a NoteRecord> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return notes.iter().collect();
    }
    notes
        .iter()
        .filter(|n| {
            n.title.to_ascii_lowercase().contains(&q)
                || n.body.to_ascii_lowercase().contains(&q)
                || n.project.to_ascii_lowercase().contains(&q)
                || n.tags.iter().any(|t| t.to_ascii_lowercase().contains(&q))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_sorts_and_searches_notes() {
        let p = std::env::temp_dir()
            .join(format!("watchman-notes-test-{}.json", std::process::id()));
        let _ = fs::remove_file(&p);
        save_note_in(
            &p,
            Some("n1"),
            "Alpha",
            "rust engine",
            false,
            "watchman",
            &["rust".into()],
            false,
        )
        .unwrap();
        save_note_in(&p, Some("n2"), "Beta", "pinned task", true, "", &[], false).unwrap();
        let rows = load_notes_in(&p).unwrap();
        assert_eq!(rows[0].id, "n2");
        assert_eq!(search_notes(&rows, "rust").len(), 1);
        let _ = fs::remove_file(&p);
    }
}
