//! Read-only legacy SQLite `watchman.db` importer (`GAP-P0-02`).
//!
//! Migrates existing user data from original Tauri Watchman's `<app_data>/watchman.db`
//! into native Watchman-RUST storage (`sessions/<id>.json`, `session-store/session-index.json`,
//! `notes.json`, `reminders.json`) without ever mutating or locking the original SQLite file.
//! Already-migrated or newer native records are preserved intact (strictly idempotent).

#![deny(unsafe_code)]

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::memory::{SavedSessionRecord, SavedSessionTurn};
use super::store_index::{
    InFlightSessionState, index_session_record, load_session_index_in, save_session_index_in,
    session_set_in_flight, session_set_linked_work_item, set_session_archived,
    workspace_set_snapshot,
};
use crate::integrations::ReminderItem;
use crate::providers::watchman_data_dir;
use crate::workspace_meta::{NoteRecord, load_notes_in};

const IMPORT_MARKER_FILE: &str = "legacy-sqlite-import.json";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SqliteImportReport {
    pub db_found: bool,
    pub skipped_unchanged: bool,
    pub sessions_imported: usize,
    pub notes_imported: usize,
    pub reminders_imported: usize,
    pub in_flight_imported: usize,
    pub workspace_restored: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct ImportMarker {
    db_path: String,
    db_mtime_secs: u64,
    db_len: u64,
    #[serde(default)]
    wal_mtime_secs: u64,
    #[serde(default)]
    wal_len: u64,
    imported_at_ms: i64,
}

fn legacy_watchman_db_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(dir) = watchman_data_dir() {
        out.push(dir.join("watchman.db"));
    }
    #[cfg(windows)]
    if let Ok(appdata) = std::env::var("APPDATA") {
        let base = PathBuf::from(appdata);
        for app_id in ["ai.incord.watchman", "com.incord.watchman", "Watchman"] {
            let p = base.join(app_id).join("watchman.db");
            if !out.contains(&p) {
                out.push(p);
            }
        }
    }
    #[cfg(target_os = "macos")]
    if let Some(home) = crate::providers::user_home() {
        let base = home.join("Library").join("Application Support");
        for app_id in ["ai.incord.watchman", "com.incord.watchman", "Watchman"] {
            let p = base.join(app_id).join("watchman.db");
            if !out.contains(&p) {
                out.push(p);
            }
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Some(home) = crate::providers::user_home() {
        let base = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local").join("share"));
        for app_id in ["ai.incord.watchman", "com.incord.watchman", "watchman"] {
            let p = base.join(app_id).join("watchman.db");
            if !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out
}

/// Imports legacy Tauri `watchman.db` data (if found on this machine and changed since last import).
pub fn import_legacy_sqlite_db() -> Result<SqliteImportReport, String> {
    let Some(data_dir) = watchman_data_dir() else {
        return Ok(SqliteImportReport::default());
    };
    let Some(db_path) = legacy_watchman_db_candidates()
        .into_iter()
        .find(|p| p.is_file())
    else {
        return Ok(SqliteImportReport::default());
    };
    import_legacy_sqlite_db_from(&db_path, &data_dir, false)
}

/// Opens `db_path` strictly read-only and imports any missing legacy sessions, notes, reminders,
/// in-flight turns, and workspace snapshot into `data_dir`.
pub fn import_legacy_sqlite_db_from(
    db_path: &Path,
    data_dir: &Path,
    force: bool,
) -> Result<SqliteImportReport, String> {
    let Ok(meta) = fs::metadata(db_path) else {
        return Ok(SqliteImportReport::default());
    };
    let db_mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let db_len = meta.len();
    let mut wal_os = db_path.as_os_str().to_os_string();
    wal_os.push("-wal");
    let (wal_mtime_secs, wal_len) = fs::metadata(Path::new(&wal_os))
        .map(|m| {
            let mt = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            (mt, m.len())
        })
        .unwrap_or((0, 0));
    let marker_path = data_dir.join(IMPORT_MARKER_FILE);
    if !force
        && let Ok(raw) = fs::read_to_string(&marker_path)
        && let Ok(prev) = serde_json::from_str::<ImportMarker>(&raw)
        && prev.db_path == db_path.to_string_lossy()
        && prev.db_mtime_secs == db_mtime_secs
        && prev.db_len == db_len
        && prev.wal_mtime_secs == wal_mtime_secs
        && prev.wal_len == wal_len
    {
        return Ok(SqliteImportReport {
            db_found: true,
            skipped_unchanged: true,
            ..SqliteImportReport::default()
        });
    }

    let conn = open_readonly_sqlite(db_path)?;
    let mut report = SqliteImportReport {
        db_found: true,
        ..SqliteImportReport::default()
    };

    report.sessions_imported = import_sessions(&conn, data_dir)?;
    report.in_flight_imported = import_in_flight(&conn, data_dir)?;
    report.workspace_restored = import_workspace_snapshot(&conn, data_dir)?;
    report.notes_imported = import_notes(&conn, data_dir)?;
    report.reminders_imported = import_reminders(&conn, data_dir)?;

    let marker = ImportMarker {
        db_path: db_path.to_string_lossy().into_owned(),
        db_mtime_secs,
        db_len,
        wal_mtime_secs,
        wal_len,
        imported_at_ms: crate::current_unix_ms(),
    };
    if let Some(parent) = marker_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(&marker) {
        let _ = fs::write(&marker_path, json);
    }
    Ok(report)
}

fn open_readonly_sqlite(path: &Path) -> Result<Connection, String> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let mut wal = path.as_os_str().to_os_string();
    wal.push("-wal");
    if Path::new(&wal).exists() {
        return Connection::open_with_flags(path, flags)
            .map_err(|e| format!("Failed opening legacy watchman.db (WAL): {e}"));
    }
    let uri_path = path
        .to_str()
        .ok_or_else(|| "Legacy watchman.db path is not valid UTF-8".to_string())?
        .replace('%', "%25")
        .replace('?', "%3F")
        .replace('#', "%23");
    Connection::open_with_flags(
        format!("file:{uri_path}?immutable=1"),
        flags | OpenFlags::SQLITE_OPEN_URI,
    )
    .or_else(|_| Connection::open_with_flags(path, flags))
    .map_err(|e| format!("Failed opening legacy watchman.db: {e}"))
}

fn has_table(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        [table],
        |row| row.get::<_, i64>(0),
    )
    .is_ok_and(|v| v != 0)
}

fn table_columns(conn: &Connection, table: &str) -> HashSet<String> {
    let mut cols = HashSet::new();
    let sql = format!("PRAGMA table_info({table})");
    if let Ok(mut stmt) = conn.prepare(&sql)
        && let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1))
    {
        for col in rows.flatten() {
            cols.insert(col);
        }
    }
    cols
}

fn safe_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn extract_block_text(block: &Value) -> String {
    for key in ["text", "markdown", "content", "body"] {
        if let Some(s) = block.get(key).and_then(Value::as_str)
            && !s.trim().is_empty()
        {
            return s.to_string();
        }
    }
    if let Some(parts) = block.get("parts").and_then(Value::as_array) {
        let joined: Vec<&str> = parts
            .iter()
            .filter_map(|p| p.get("text").and_then(Value::as_str))
            .collect();
        if !joined.is_empty() {
            return joined.join("\n");
        }
    }
    String::new()
}

fn blocks_json_to_turns(blocks_json: &str, agent: &str, model: &str) -> Vec<SavedSessionTurn> {
    let Ok(Value::Array(blocks)) = serde_json::from_str::<Value>(blocks_json) else {
        return Vec::new();
    };
    let mut turns: Vec<SavedSessionTurn> = Vec::new();
    let mut next_id = 1u64;
    for block in blocks {
        let role = block
            .get("role")
            .or_else(|| block.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let text = extract_block_text(&block);
        if text.trim().is_empty() {
            continue;
        }
        if role == "user" {
            turns.push(SavedSessionTurn {
                id: next_id,
                agent: agent.to_string(),
                model: model.to_string(),
                user_prompt: text,
                work_summary: String::new(),
                assistant_markdown: String::new(),
                timestamp: String::new(),
                duration: String::new(),
            });
            next_id += 1;
        } else if matches!(role, "assistant" | "model" | "ai") {
            if let Some(last) = turns.last_mut()
                && last.assistant_markdown.is_empty()
            {
                last.assistant_markdown = text;
            } else {
                turns.push(SavedSessionTurn {
                    id: next_id,
                    agent: agent.to_string(),
                    model: model.to_string(),
                    user_prompt: String::new(),
                    work_summary: String::new(),
                    assistant_markdown: text,
                    timestamp: String::new(),
                    duration: String::new(),
                });
                next_id += 1;
            }
        }
    }
    turns
}

/// Imports legacy SQLite sessions into local JSON session records and preserves linked Incord engine IDs.
/// Topic: session persistence
fn import_sessions(conn: &Connection, data_dir: &Path) -> Result<usize, String> {
    if !has_table(conn, "sessions") {
        return Ok(0);
    }
    let cols = table_columns(conn, "sessions");
    let has_branch = cols.contains("branch");
    let has_archived = cols.contains("archived");
    let has_pinned = cols.contains("pinned");
    let has_linked = cols.contains("linked_work_item_json");
    let has_inbox_ask = cols.contains("inbox_ask");
    let has_user_msg = cols.contains("has_user_message");
    let has_orch_workers = has_table(conn, "orchestration_workers");

    let mut clauses: Vec<&str> = Vec::new();
    if has_user_msg {
        clauses.push("has_user_message = 1");
    }
    if has_inbox_ask {
        clauses.push("inbox_ask IS NULL");
    }
    if has_orch_workers {
        clauses.push("id NOT IN (SELECT session_id FROM orchestration_workers)");
    }
    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };

    let sql = format!(
        "SELECT id, cwd, harness, model, title, provider_session_id, blocks_json, updated_at, {}, {}, {}, {} FROM sessions {where_sql}",
        if has_branch { "branch" } else { "NULL" },
        if has_archived { "archived" } else { "0" },
        if has_pinned { "pinned" } else { "0" },
        if has_linked { "linked_work_item_json" } else { "NULL" },
    );

    let sessions_dir = data_dir.join("sessions");
    fs::create_dir_all(&sessions_dir).map_err(|e| e.to_string())?;
    let index_path = data_dir.join("session-store").join("session-index.json");
    let mut idx = load_session_index_in(&index_path);
    let mut imported = 0usize;

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, Option<String>>(8)?,
                row.get::<_, i64>(9)?,
                row.get::<_, i64>(10)?,
                row.get::<_, Option<String>>(11)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    for row in rows.flatten() {
        let (
            id,
            cwd,
            harness,
            model,
            title,
            provider_session_id,
            blocks_json,
            updated_at,
            branch,
            archived,
            pinned,
            linked_work_item_json,
        ) = row;
        if !safe_session_id(&id) {
            continue;
        }
        let target = sessions_dir.join(format!("{id}.json"));
        if target.is_file() {
            continue;
        }
        let updated_secs = if updated_at > 10_000_000_000 {
            updated_at / 1000
        } else {
            updated_at
        };
        let turns = blocks_json_to_turns(&blocks_json, &harness, &model);
        let rec = SavedSessionRecord {
            id: id.clone(),
            title,
            agent: harness,
            model,
            project_path: cwd,
            branch: branch.unwrap_or_default(),
            updated: String::new(),
            provider_session_id: provider_session_id.clone(),
            memory_project: None,
            memory_topics: Vec::new(),
            // Preserve the legacy engine session id in `memory_session_ids` so reopened sessions
            // load their Incord memory packet instead of resuming bloated built-in transcripts.
            memory_session_ids: provider_session_id
                .into_iter()
                .filter(|s| !s.trim().is_empty() && !s.starts_with("wsession-"))
                .collect(),
            edited_files: Vec::new(),
            updated_at_secs: updated_secs,
            capture_seq: 0,
            turns,
        };
        let body = serde_json::to_string_pretty(&rec).map_err(|e| e.to_string())?;
        fs::write(&target, body).map_err(|e| e.to_string())?;
        index_session_record(&mut idx, &rec);
        if archived != 0 {
            set_session_archived(&mut idx, &id, true);
        }
        if pinned != 0
            && let Some(entry) = idx.entries.get_mut(&id)
        {
            entry.pinned = true;
        }
        if let Some(linked) = linked_work_item_json.filter(|s| !s.trim().is_empty()) {
            session_set_linked_work_item(&mut idx, &id, Some(linked));
        }
        if let Some(entry) = idx.entries.get_mut(&id) {
            entry.updated_at_ms = if updated_at > 10_000_000_000 {
                updated_at
            } else {
                updated_at * 1000
            };
        }
        imported += 1;
    }

    if imported > 0 {
        save_session_index_in(&index_path, &idx)?;
    }
    Ok(imported)
}

fn import_in_flight(conn: &Connection, data_dir: &Path) -> Result<usize, String> {
    if !has_table(conn, "in_flight_sessions") {
        return Ok(0);
    }
    let index_path = data_dir.join("session-store").join("session-index.json");
    let mut idx = load_session_index_in(&index_path);
    let mut stmt = conn
        .prepare("SELECT session_id, cwd FROM in_flight_sessions ORDER BY sort_index ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut count = 0usize;
    for (session_id, cwd) in rows.flatten() {
        if !safe_session_id(&session_id) || idx.in_flight.contains_key(&session_id) {
            continue;
        }
        let agent = idx
            .entries
            .get(&session_id)
            .map(|e| e.agent.clone())
            .unwrap_or_default();
        session_set_in_flight(
            &mut idx,
            InFlightSessionState {
                session_id,
                project_path: cwd,
                agent,
                prompt_preview: String::new(),
                started_at_ms: crate::current_unix_ms(),
            },
        );
        count += 1;
    }
    if count > 0 {
        save_session_index_in(&index_path, &idx)?;
    }
    Ok(count)
}

fn import_workspace_snapshot(conn: &Connection, data_dir: &Path) -> Result<bool, String> {
    if !has_table(conn, "workspace_snapshot") {
        return Ok(false);
    }
    let index_path = data_dir.join("session-store").join("session-index.json");
    let mut idx = load_session_index_in(&index_path);
    if idx.workspace_snapshot.is_some() {
        return Ok(false);
    }
    let raw: Option<String> = conn
        .query_row(
            "SELECT snapshot_json FROM workspace_snapshot WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .ok();
    let Some(raw) = raw else {
        return Ok(false);
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return Ok(false);
    };
    workspace_set_snapshot(&mut idx, val);
    save_session_index_in(&index_path, &idx)?;
    Ok(true)
}

fn import_notes(conn: &Connection, data_dir: &Path) -> Result<usize, String> {
    if !has_table(conn, "notes") {
        return Ok(0);
    }
    let cols = table_columns(conn, "notes");
    let has_tags = cols.contains("tags_json");
    let has_cwd = cols.contains("source_cwd");
    let sql = format!(
        "SELECT id, title, body, {}, {}, updated_at FROM notes ORDER BY updated_at DESC",
        if has_tags { "tags_json" } else { "'[]'" },
        if has_cwd { "source_cwd" } else { "NULL" },
    );
    let notes_path = data_dir.join("notes.json");
    let mut existing = load_notes_in(&notes_path).unwrap_or_default();
    let seen: HashSet<String> = existing.iter().map(|n| n.id.clone()).collect();
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, i64>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut count = 0usize;
    for (id, title, body, tags_json, source_cwd, updated_at) in rows.flatten() {
        if id.trim().is_empty() || seen.contains(&id) {
            continue;
        }
        let tags = serde_json::from_str::<Vec<String>>(&tags_json).unwrap_or_default();
        existing.push(NoteRecord {
            id,
            title,
            body,
            pinned: false,
            project: source_cwd.unwrap_or_default(),
            tags,
            archived: false,
            updated_at_ms: updated_at,
        });
        count += 1;
    }
    if count > 0 {
        if let Some(parent) = notes_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let body = serde_json::to_string_pretty(&existing).map_err(|e| e.to_string())?;
        fs::write(&notes_path, body).map_err(|e| e.to_string())?;
    }
    Ok(count)
}

fn import_reminders(conn: &Connection, data_dir: &Path) -> Result<usize, String> {
    let reminders_path = data_dir.join("reminders.json");
    let mut existing: Vec<ReminderItem> = fs::read_to_string(&reminders_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mut seen: HashSet<String> = existing.iter().map(|r| r.id.clone()).collect();
    let mut count = 0usize;

    // 1. Canonical Tauri Watchman `session_reminders(session_id, due_at, fired_at)` joined with `sessions`.
    if has_table(conn, "session_reminders") {
        let sql = if has_table(conn, "sessions") {
            "SELECT r.session_id, COALESCE(NULLIF(s.title, ''), r.session_id), CAST(r.due_at AS TEXT), CASE WHEN r.fired_at IS NOT NULL THEN 1 ELSE 0 END, COALESCE(s.cwd, '') FROM session_reminders r LEFT JOIN sessions s ON s.id = r.session_id"
        } else {
            "SELECT session_id, session_id, CAST(due_at AS TEXT), CASE WHEN fired_at IS NOT NULL THEN 1 ELSE 0 END, '' FROM session_reminders"
        };
        if let Ok(mut stmt) = conn.prepare(sql)
            && let Ok(rows) = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
        {
            for (sid, title, due_iso, done, cwd) in rows.flatten() {
                let id = format!("session-reminder:{sid}");
                if sid.trim().is_empty() || !seen.insert(id.clone()) {
                    continue;
                }
                existing.push(ReminderItem {
                    id,
                    title,
                    due_iso: due_iso.filter(|s| !s.trim().is_empty()),
                    completed: done != 0,
                    notes: cwd,
                });
                count += 1;
            }
        }
    }

    // 2. Fallback for any legacy `reminders` table schema.
    if has_table(conn, "reminders") {
        let cols = table_columns(conn, "reminders");
        if cols.contains("id") && cols.contains("title") {
            let due_col = if cols.contains("due_at") {
                "CAST(due_at AS TEXT)"
            } else if cols.contains("due_iso") {
                "due_iso"
            } else {
                "NULL"
            };
            let done_col = if cols.contains("completed") {
                "completed"
            } else if cols.contains("status") {
                "CASE WHEN status IN ('done','completed','dismissed') THEN 1 ELSE 0 END"
            } else {
                "0"
            };
            let notes_col = if cols.contains("notes") {
                "COALESCE(notes, '')"
            } else if cols.contains("body") {
                "COALESCE(body, '')"
            } else {
                "''"
            };
            let sql = format!("SELECT id, title, {due_col}, {done_col}, {notes_col} FROM reminders");
            let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (id, title, due_iso, done, notes) in rows.flatten() {
                if id.trim().is_empty() || !seen.insert(id.clone()) {
                    continue;
                }
                existing.push(ReminderItem {
                    id,
                    title,
                    due_iso: due_iso.filter(|s| !s.trim().is_empty()),
                    completed: done != 0,
                    notes,
                });
                count += 1;
            }
        }
    }

    if count > 0 {
        if let Some(parent) = reminders_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let body = serde_json::to_string_pretty(&existing).map_err(|e| e.to_string())?;
        fs::write(&reminders_path, body).map_err(|e| e.to_string())?;
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    #[test]
    fn imports_legacy_watchman_sqlite_db_idempotently_and_readonly() {
        let root = std::env::temp_dir().join(format!(
            "watchman-sqlite-import-test-{}-{}",
            std::process::id(),
            crate::current_unix_ms()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let db_path = root.join("watchman.db");
        let data_dir = root.join("native-data");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE sessions (
                   id TEXT PRIMARY KEY,
                   cwd TEXT NOT NULL,
                   harness TEXT NOT NULL,
                   model TEXT NOT NULL,
                   model_settings TEXT NOT NULL DEFAULT '{}',
                   runtime_mode TEXT NOT NULL,
                   title TEXT NOT NULL,
                   provider_session_id TEXT,
                   blocks_json TEXT NOT NULL DEFAULT '[]',
                   created_at INTEGER NOT NULL,
                   updated_at INTEGER NOT NULL,
                   branch TEXT,
                   has_user_message INTEGER NOT NULL DEFAULT 1,
                   archived INTEGER NOT NULL DEFAULT 0,
                   pinned INTEGER NOT NULL DEFAULT 0,
                   linked_work_item_json TEXT,
                   inbox_ask TEXT
                 );
                 CREATE TABLE orchestration_workers (
                   session_id TEXT PRIMARY KEY,
                   lead_id TEXT NOT NULL
                 );
                 CREATE TABLE in_flight_sessions (
                   session_id TEXT PRIMARY KEY,
                   cwd TEXT NOT NULL,
                   sort_index INTEGER NOT NULL
                 );
                 CREATE TABLE workspace_snapshot (
                   id INTEGER PRIMARY KEY CHECK (id = 1),
                   snapshot_json TEXT NOT NULL,
                   updated_at INTEGER NOT NULL
                 );
                 CREATE TABLE notes (
                   id TEXT PRIMARY KEY,
                   slug TEXT NOT NULL UNIQUE,
                   title TEXT NOT NULL,
                   body TEXT NOT NULL DEFAULT '',
                   tags_json TEXT NOT NULL DEFAULT '[]',
                   source_session_id TEXT,
                   source_cwd TEXT,
                   created_at INTEGER NOT NULL,
                   updated_at INTEGER NOT NULL
                 );
                 CREATE TABLE session_reminders (
                   session_id TEXT PRIMARY KEY,
                   due_at INTEGER NOT NULL,
                   fired_at INTEGER
                 );",
            )
            .unwrap();
            let blocks = serde_json::json!([
                {"role": "user", "text": "Build native vault"},
                {"role": "assistant", "markdown": "Implemented AES-256-GCM vault."}
            ])
            .to_string();
            conn.execute(
                "INSERT INTO sessions VALUES (?1,?2,?3,?4,'{}','code',?5,?6,?7,1000,2000,'main',1,0,1,?8,NULL)",
                params![
                    "sess-legacy-1",
                    "D:/Projects/Demo",
                    "claude",
                    "claude-sonnet-4-6",
                    "Vault migration",
                    "prov-99",
                    blocks,
                    "{\"id\":\"GH-42\"}"
                ],
            )
            .unwrap();
            // Temporary inbox_ask, unsent blank, and worker subagent sessions must all be skipped 1:1.
            conn.execute(
                "INSERT INTO sessions VALUES ('sess-temp','D:/Projects/Demo','claude','m','{}','code','Temp',NULL,'[]',1000,2000,NULL,1,0,0,NULL,'ask-1')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO sessions VALUES ('sess-blank','D:/Projects/Demo','claude','m','{}','code','Blank',NULL,'[]',1000,2000,NULL,0,0,0,NULL,NULL)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO sessions VALUES ('sess-worker','D:/Projects/Demo','claude','m','{}','code','Worker',NULL,'[]',1000,2000,NULL,1,0,0,NULL,NULL)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO orchestration_workers VALUES ('sess-worker', 'sess-legacy-1')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO in_flight_sessions VALUES ('sess-legacy-1', 'D:/Projects/Demo', 0)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO workspace_snapshot VALUES (1, '{\"activeTab\":\"sess-legacy-1\"}', 2000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO notes VALUES ('note-1','release-plan','Release Plan','Ship v1','[\"release\"]',NULL,'D:/Projects/Demo',1000,2000)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO session_reminders VALUES ('sess-legacy-1', 1798144000000, NULL)",
                [],
            )
            .unwrap();
        }

        let before_bytes = fs::read(&db_path).unwrap();
        let report = import_legacy_sqlite_db_from(&db_path, &data_dir, false).unwrap();
        assert!(report.db_found);
        assert!(!report.skipped_unchanged);
        assert_eq!(report.sessions_imported, 1);
        assert_eq!(report.notes_imported, 1);
        assert_eq!(report.reminders_imported, 1);
        assert_eq!(report.in_flight_imported, 1);
        assert!(report.workspace_restored);

        // Legacy watchman.db bytes are completely untouched.
        assert_eq!(fs::read(&db_path).unwrap(), before_bytes);

        // Verify imported session, index, notes, reminders.
        let sess_raw = fs::read_to_string(data_dir.join("sessions/sess-legacy-1.json")).unwrap();
        let sess: SavedSessionRecord = serde_json::from_str(&sess_raw).unwrap();
        assert_eq!(sess.title, "Vault migration");
        assert_eq!(sess.turns.len(), 1);
        assert_eq!(sess.turns[0].user_prompt, "Build native vault");
        assert_eq!(sess.turns[0].assistant_markdown, "Implemented AES-256-GCM vault.");

        let idx = load_session_index_in(&data_dir.join("session-store/session-index.json"));
        assert!(idx.entries["sess-legacy-1"].pinned);
        assert_eq!(
            idx.entries["sess-legacy-1"].linked_work_item.as_deref(),
            Some("{\"id\":\"GH-42\"}")
        );
        assert!(idx.in_flight.contains_key("sess-legacy-1"));
        assert_eq!(
            idx.workspace_snapshot.as_ref().unwrap()["activeTab"],
            "sess-legacy-1"
        );

        let notes = load_notes_in(&data_dir.join("notes.json")).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].title, "Release Plan");
        assert_eq!(notes[0].tags, vec!["release"]);

        // Second call skips unchanged DB cleanly; forced call preserves existing records without duplicating.
        let second = import_legacy_sqlite_db_from(&db_path, &data_dir, false).unwrap();
        assert!(second.skipped_unchanged);
        let forced = import_legacy_sqlite_db_from(&db_path, &data_dir, true).unwrap();
        assert_eq!(forced.sessions_imported, 0);
        assert_eq!(forced.notes_imported, 0);

        let _ = fs::remove_dir_all(&root);
    }
}
