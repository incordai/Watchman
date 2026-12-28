//! Persistent workspace notes CRUD + search (`notes.json`, matching `workspace/notes.rs`).

#![deny(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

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

/// Maps notes to canonical `(topic_id, note_id)` links for `watchman_topic_index`.
///
/// Topic: redb graph migration
fn note_topic_links(rows: &[NoteRecord]) -> Vec<(String, String)> {
    rows.iter()
        .map(|n| {
            let label = if !n.title.trim().is_empty() {
                n.title.as_str()
            } else if !n.project.trim().is_empty() {
                n.project.as_str()
            } else {
                "notes"
            };
            (crate::topic_id_for(label), n.id.clone())
        })
        .collect()
}

/// Loads all local notes from `watchman.redb` (auto-migrating legacy `notes.json` with topic links
/// on first read so zero notes are lost).
///
/// Topic: redb graph migration
pub fn load_notes() -> Vec<NoteRecord> {
    if let Some(dir) = watchman_data_dir() {
        let legacy = dir.join(FILE);
        if let Some(mut rows) = crate::local_db_load_or_migrate_with_links::<Vec<NoteRecord>>(
            &dir,
            "notes",
            Some(&legacy),
            |items| note_topic_links(items),
        ) {
            rows.sort_by(|a, b| {
                b.pinned
                    .cmp(&a.pinned)
                    .then(b.updated_at_ms.cmp(&a.updated_at_ms))
            });
            return rows;
        }
    }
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

/// Process-wide lock serializing read-modify-write note mutations against `watchman.redb`.
/// Topic: redb graph migration
fn notes_mutex() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Generates a collision-free note identifier using timestamp plus an atomic sequence counter.
/// Topic: redb graph migration
fn next_note_id(existing: &[NoteRecord], now: i64) -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    loop {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = format!("note-{now}-{seq}");
        if !existing.iter().any(|n| n.id == candidate) {
            return candidate;
        }
    }
}

/// Saves or updates a note while preserving existing `project`, `tags`, and `archived`
/// metadata when updating an existing note by `id`.
/// Topic: redb graph migration
pub fn save_note(id: Option<&str>, title: &str, body: &str, pinned: bool) -> Result<NoteRecord, String> {
    upsert_note_inner(id, title, body, pinned, None)
}

/// Saves a note into `watchman.redb` and indexes its canonical `t-<24hex>` topic ID in
/// `watchman_topic_index` (replacing flat `notes.json`).
///
/// Topic: redb graph migration
pub fn save_note_full(
    id: Option<&str>,
    title: &str,
    body: &str,
    pinned: bool,
    project: &str,
    tags: &[String],
    archived: bool,
) -> Result<NoteRecord, String> {
    upsert_note_inner(id, title, body, pinned, Some((project, tags, archived)))
}

/// Serialized read-modify-write upsert helper shared by `save_note` and `save_note_full`.
/// Topic: redb graph migration
fn upsert_note_inner(
    id: Option<&str>,
    title: &str,
    body: &str,
    pinned: bool,
    extended: Option<(&str, &[String], bool)>,
) -> Result<NoteRecord, String> {
    let _guard = notes_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let dir = watchman_data_dir().ok_or("Watchman data directory unavailable")?;
    let mut rows = load_notes();
    let now = current_unix_ms();
    let explicit_id = id.map(str::trim).filter(|s| !s.is_empty());

    let (rec_id, prev_meta) = if let Some(eid) = explicit_id {
        let prev = rows
            .iter()
            .find(|n| n.id == eid)
            .map(|n| (n.project.clone(), n.tags.clone(), n.archived));
        (eid.to_string(), prev)
    } else {
        (next_note_id(&rows, now), None)
    };

    let (project, tags, archived) = match extended {
        Some((p, t, a)) => (
            p.trim().to_string(),
            t.iter()
                .map(|x| x.trim().to_string())
                .filter(|x| !x.is_empty())
                .collect(),
            a,
        ),
        None => prev_meta.unwrap_or_default(),
    };

    let rec = NoteRecord {
        id: rec_id,
        title: title.trim().to_string(),
        body: body.to_string(),
        pinned,
        project,
        tags,
        archived,
        updated_at_ms: now,
    };
    if explicit_id.is_some()
        && let Some(existing) = rows.iter_mut().find(|n| n.id == rec.id)
    {
        *existing = rec.clone();
    } else {
        rows.push(rec.clone());
    }
    let links = note_topic_links(&rows);
    crate::local_db_save_and_index(&dir, "notes", &rows, &links)?;
    Ok(rec)
}

// Kept strictly for legacy JSON fixture unit tests now that live notes use `watchman.redb`.
#[cfg(test)]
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
    // Reuse `next_note_id` so repeated no-ID test calls in the same millisecond never overwrite.
    let rec = NoteRecord {
        id: id
            .filter(|s| !s.trim().is_empty())
            .map(String::from)
            .unwrap_or_else(|| next_note_id(&rows, now)),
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

/// Deletes a note from `watchman.redb` and refreshes the topic index using the shared fallback helper.
///
/// Topic: redb graph migration
pub fn delete_note(id: &str) -> Result<bool, String> {
    let _guard = notes_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let dir = watchman_data_dir().ok_or("Watchman data directory unavailable")?;
    let mut rows = load_notes();
    let before = rows.len();
    rows.retain(|n| n.id != id);
    if rows.len() == before {
        return Ok(false);
    }
    let links = note_topic_links(&rows);
    crate::local_db_save_and_index(&dir, "notes", &rows, &links)?;
    Ok(true)
}

/// Case-insensitively searches notes across Unicode title, body, project, and tags.
/// Topic: redb graph migration
pub fn search_notes<'a>(notes: &'a [NoteRecord], query: &str) -> Vec<&'a NoteRecord> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return notes.iter().collect();
    }
    notes
        .iter()
        .filter(|n| {
            n.title.to_lowercase().contains(&q)
                || n.body.to_lowercase().contains(&q)
                || n.project.to_lowercase().contains(&q)
                || n.tags.iter().any(|t| t.to_lowercase().contains(&q))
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
