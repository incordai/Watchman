// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

use rusqlite::{params, Connection};

use super::common::now_millis;
use super::orchestration::ensure_orchestration_history;

const MIGRATION_V1: &str = r#"
CREATE TABLE IF NOT EXISTS sessions (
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
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_cwd_updated_idx
  ON sessions (cwd, updated_at DESC);
"#;

/// The table that keeps what the removed user-made automations held (owner decision, 2026-11-20: the
/// Automations page keeps only the engine's built-ins). One row per automation, run and event claim:
/// `kind` says which, `parent_id` is the automation a run or claim belonged to, `body` is the row's JSON as
/// it was stored. Nothing reads it; it is there so no user data is lost, and can be dropped by hand.
pub(super) const REMOVED_AUTOMATIONS_BACKUP: &str = "removed_automations_backup";

/// Add a `sessions` column when it is absent, so a half-applied history cannot
/// leave the schema short of what the queries select.
fn ensure_session_column(conn: &Connection, column: &str, decl: &str) -> rusqlite::Result<()> {
    let present: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('sessions') WHERE name = ?1",
        params![column],
        |row| row.get(0),
    )?;
    if present == 0 {
        conn.execute(
            &format!("ALTER TABLE sessions ADD COLUMN {column} {decl}"),
            [],
        )?;
    }
    Ok(())
}

/// Add a `sessions` column when it is missing, tolerating the case where a
/// recorded migration version has no matching column.
fn ensure_column(conn: &Connection, name: &str, decl: &str) -> rusqlite::Result<()> {
    let present: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('sessions') WHERE name = ?1",
        params![name],
        |row| row.get(0),
    )?;
    if present > 0 {
        return Ok(());
    }
    conn.execute(
        &format!("ALTER TABLE sessions ADD COLUMN {name} {decl}"),
        [],
    )?;
    Ok(())
}

fn record_migration(conn: &Connection, version: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
        params![version, now_millis()],
    )?;
    Ok(())
}

pub(crate) fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
           version INTEGER PRIMARY KEY,
           applied_at INTEGER NOT NULL
         )",
        [],
    )?;
    let current: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
        [],
        |row| row.get(0),
    )?;
    migrate_v1_to_v5(conn, current)?;
    migrate_v6_to_v8(conn, current)?;
    repair_session_columns(conn)?;
    migrate_v9_to_v11(conn, current)?;
    migrate_v12_to_v15(conn, current)?;
    migrate_v16_to_v20(conn, current)?;
    ensure_baseline_tables_and_indexes(conn)
}

fn migrate_v1_to_v5(conn: &Connection, current: i64) -> rusqlite::Result<()> {
    if current < 1 {
        conn.execute_batch(MIGRATION_V1)?;
        record_migration(conn, 1)?;
    }
    if current < 2 {
        conn.execute("ALTER TABLE sessions ADD COLUMN branch TEXT", [])?;
        record_migration(conn, 2)?;
    }
    if current < 3 {
        conn.execute("ALTER TABLE sessions ADD COLUMN context_used INTEGER", [])?;
        conn.execute("ALTER TABLE sessions ADD COLUMN context_window INTEGER", [])?;
        record_migration(conn, 3)?;
    }
    if current < 4 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS in_flight_sessions (
               session_id TEXT PRIMARY KEY,
               cwd TEXT NOT NULL,
               sort_index INTEGER NOT NULL
             );",
        )?;
        record_migration(conn, 4)?;
    }
    if current < 5 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS workspace_snapshot (
               id INTEGER PRIMARY KEY CHECK (id = 1),
               snapshot_json TEXT NOT NULL,
               updated_at INTEGER NOT NULL
             );",
        )?;
        record_migration(conn, 5)?;
    }
    Ok(())
}

fn migrate_v6_to_v8(conn: &Connection, current: i64) -> rusqlite::Result<()> {
    if current < 6 {
        conn.execute(
            "ALTER TABLE sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
        record_migration(conn, 6)?;
    }
    if current < 7 {
        conn.execute("ALTER TABLE sessions ADD COLUMN worktree_cwd TEXT", [])?;
        record_migration(conn, 7)?;
    }
    if current < 8 {
        // `list_by_project` used to filter with
        // `blocks_json LIKE '%"role":"user"%'`, which reads and substring-scans
        // every transcript in the project on each switch. Materialize the
        // predicate so the covering index can answer it instead.
        ensure_column(conn, "has_user_message", "INTEGER NOT NULL DEFAULT 0")?;
        conn.execute(
            "UPDATE sessions SET has_user_message =
               CASE WHEN blocks_json != '[]' AND blocks_json LIKE '%\"role\":\"user\"%'
                    THEN 1 ELSE 0 END",
            [],
        )?;
        conn.execute_batch(
            "DROP INDEX IF EXISTS sessions_cwd_updated_idx;
             CREATE INDEX IF NOT EXISTS sessions_cwd_listed_idx
               ON sessions (cwd, has_user_message, updated_at DESC);",
        )?;
        record_migration(conn, 8)?;
    }
    Ok(())
}

fn repair_session_columns(conn: &Connection) -> rusqlite::Result<()> {
    // A recorded version row can outlive the schema it describes when another
    // build reuses the same numbers, leaving columns that every listing query
    // (and the covering index below) depends on missing. Repair before use.
    for (column, decl) in [
        ("branch", "TEXT"),
        ("context_used", "INTEGER"),
        ("context_window", "INTEGER"),
        ("archived", "INTEGER NOT NULL DEFAULT 0"),
        ("worktree_cwd", "TEXT"),
        ("has_user_message", "INTEGER NOT NULL DEFAULT 0"),
        ("pinned", "INTEGER NOT NULL DEFAULT 0"),
        ("linked_work_item_json", "TEXT"),
        ("provider_account_id", "TEXT"),
        ("worktree_removed", "INTEGER NOT NULL DEFAULT 0"),
        ("is_draft", "INTEGER NOT NULL DEFAULT 0"),
        ("automation_id", "TEXT"),
        ("memory_link_json", "TEXT"),
    ] {
        ensure_session_column(conn, column, decl)?;
    }
    Ok(())
}

fn migrate_v9_to_v11(conn: &Connection, current: i64) -> rusqlite::Result<()> {
    if current < 9 {
        // v8 stopped the blob scan but still cost a table seek per row, and
        // every summary column (`created_at`, `updated_at`, `branch`,
        // `archived`) is stored *after* `blocks_json` in the record — so
        // reaching them meant walking past a ~180 KB transcript's overflow
        // pages, 120 times over, on each project switch. Widening the index to
        // cover the whole projection keeps the query inside the index and off
        // the table entirely: measured 7.3 ms -> 0.24 ms for 120 sessions.
        ensure_column(conn, "branch", "TEXT")?;
        ensure_column(conn, "archived", "INTEGER NOT NULL DEFAULT 0")?;
        ensure_column(conn, "has_user_message", "INTEGER NOT NULL DEFAULT 0")?;
        conn.execute_batch(
            "DROP INDEX IF EXISTS sessions_cwd_listed_idx;
             CREATE INDEX IF NOT EXISTS sessions_cwd_cover_idx
               ON sessions (cwd, has_user_message, updated_at DESC, id, harness,
                            model, runtime_mode, title, provider_session_id,
                            created_at, branch, archived);",
        )?;
        record_migration(conn, 9)?;
    }
    if current < 10 {
        crate::notes::ensure_notes_table(conn)?;
        record_migration(conn, 10)?;
    }
    if current < 11 {
        // Pinning is a listing column, so it has to live in the covering
        // index with `archived`. Selecting it off the table would walk past
        // `blocks_json` on every project switch.
        ensure_column(conn, "pinned", "INTEGER NOT NULL DEFAULT 0")?;
        conn.execute_batch(
            "DROP INDEX IF EXISTS sessions_cwd_cover_idx;
             CREATE INDEX IF NOT EXISTS sessions_cwd_cover_idx
               ON sessions (cwd, has_user_message, updated_at DESC, id, harness,
                            model, runtime_mode, title, provider_session_id,
                            created_at, branch, archived, pinned);",
        )?;
        record_migration(conn, 11)?;
    }
    Ok(())
}

fn migrate_v12_to_v15(conn: &Connection, current: i64) -> rusqlite::Result<()> {
    if current < 12 {
        // The sidebar renders this metadata for every row, so keep it in the
        // same covering index as the rest of the session-card projection.
        ensure_column(conn, "linked_work_item_json", "TEXT")?;
        conn.execute_batch(
            "DROP INDEX IF EXISTS sessions_cwd_cover_idx;
             CREATE INDEX IF NOT EXISTS sessions_cwd_cover_idx
               ON sessions (cwd, has_user_message, updated_at DESC, id, harness,
                            model, runtime_mode, title, provider_session_id,
                            created_at, branch, archived, pinned,
                            linked_work_item_json);",
        )?;
        record_migration(conn, 12)?;
    }
    if current < 13 {
        crate::notes::ensure_notes_table(conn)?;
        record_migration(conn, 13)?;
    }
    if current < 14 {
        ensure_session_column(conn, "provider_account_id", "TEXT")?;
        record_migration(conn, 14)?;
    }
    if current < 15 {
        ensure_session_column(conn, "worktree_removed", "INTEGER NOT NULL DEFAULT 0")?;
        record_migration(conn, 15)?;
    }
    Ok(())
}

fn migrate_v16_to_v20(conn: &Connection, current: i64) -> rusqlite::Result<()> {
    if current < 16 {
        conn.execute_batch(
            "DROP INDEX IF EXISTS sessions_cwd_cover_idx;
             CREATE INDEX sessions_cwd_cover_idx
               ON sessions (cwd, has_user_message, updated_at DESC, id, harness,
                            model, runtime_mode, title, provider_session_id,
                            created_at, branch, archived, pinned,
                            linked_work_item_json, worktree_cwd, worktree_removed);",
        )?;
        record_migration(conn, 16)?;
    }
    if current < 17 {
        // Draft is rendered on every session card. Materialize it alongside
        // `has_user_message` so listing never has to read transcript blobs.
        ensure_session_column(conn, "is_draft", "INTEGER NOT NULL DEFAULT 0")?;
        conn.execute(
            "UPDATE sessions SET is_draft =
               CASE WHEN blocks_json LIKE '%\"role\":\"user\"%'
                          AND blocks_json LIKE '%\"draft\":true%'
                    THEN 1 ELSE 0 END",
            [],
        )?;
        conn.execute_batch(
            "DROP INDEX IF EXISTS sessions_cwd_cover_idx;
             CREATE INDEX sessions_cwd_cover_idx
               ON sessions (cwd, has_user_message, updated_at DESC, id, harness,
                            model, runtime_mode, title, provider_session_id,
                            created_at, branch, archived, pinned,
                            linked_work_item_json, worktree_cwd, worktree_removed,
                            is_draft);",
        )?;
        record_migration(conn, 17)?;
    }
    if current < 18 {
        // Sidebar cards show whether a session came from an automation.
        ensure_session_column(conn, "automation_id", "TEXT")?;
        conn.execute_batch(
            "DROP INDEX IF EXISTS sessions_cwd_cover_idx;
             CREATE INDEX sessions_cwd_cover_idx
               ON sessions (cwd, has_user_message, updated_at DESC, id, harness,
                            model, runtime_mode, title, provider_session_id,
                            created_at, branch, archived, pinned,
                            linked_work_item_json, worktree_cwd, worktree_removed,
                            is_draft, automation_id);",
        )?;
        record_migration(conn, 18)?;
    }
    if current < 19 {
        // The session's link to Incord memory, read only when the session is
        // opened, so it stays out of the listing's covering index.
        ensure_session_column(conn, "memory_link_json", "TEXT")?;
        record_migration(conn, 19)?;
    }
    if current < 20 {
        // The full log of what agents say in a chat (`session_events.rs`): its own
        // tables, not columns of `sessions`, so the listing's covering index and the
        // blocks a chat saves are untouched by what can be a very large log.
        crate::session_events::ensure_tables(conn)?;
        record_migration(conn, 20)?;
    }
    Ok(())
}

fn ensure_baseline_tables_and_indexes(conn: &Connection) -> rusqlite::Result<()> {
    // Create even when a version row already exists (another build may have
    // used the same numbers, or a previous run recorded the version without
    // the table). Restore writes into these; missing tables look like a
    // blank homepage.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS in_flight_sessions (
           session_id TEXT PRIMARY KEY,
           cwd TEXT NOT NULL,
           sort_index INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS workspace_snapshot (
           id INTEGER PRIMARY KEY CHECK (id = 1),
           snapshot_json TEXT NOT NULL,
           updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS worktree_removals (
           path TEXT PRIMARY KEY,
           sessions_json TEXT NOT NULL
         );",
    )?;
    // Compatibility only: earlier Inbox Ask builds saved temporary chats here.
    // Keep those records off normal surfaces without deleting their transcripts.
    ensure_session_column(conn, "inbox_ask", "TEXT")?;
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS sessions_legacy_inbox
         ON sessions (id) WHERE inbox_ask IS NOT NULL;",
    )?;
    // Unscoped session search pins this index with `INDEXED BY`, and SQLite
    // rejects that statement outright when the index is missing instead of
    // falling back to another plan.
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS sessions_cwd_cover_idx
           ON sessions (cwd, has_user_message, updated_at DESC, id, harness,
                        model, runtime_mode, title, provider_session_id,
                        created_at, branch, archived, pinned,
                        linked_work_item_json, worktree_cwd, worktree_removed,
                        is_draft, automation_id);",
    )?;
    crate::notes::ensure_notes_table(conn)?;
    crate::reminders::ensure_table(conn)?;
    retire_automations(conn)?;
    crate::session_events::ensure_tables(conn)?;
    ensure_orchestration_history(conn)?;
    Ok(())
}

/// Retires the three tables the removed `automations.rs` kept (`automations`, `automation_runs`,
/// `automation_event_claims`): copies every row into [`REMOVED_AUTOMATIONS_BACKUP`], then drops them, in one
/// transaction, so a failed copy leaves the tables as they were.
fn retire_automations(conn: &Connection) -> rusqlite::Result<()> {
    let has_table = |name: &str| -> rusqlite::Result<bool> {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
            params![name],
            |row| row.get(0),
        )
    };
    let (automations, runs, claims) = (
        has_table("automations")?,
        has_table("automation_runs")?,
        has_table("automation_event_claims")?,
    );
    if !(automations || runs || claims) {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    copy_retired_automation_rows(&tx, automations, runs, claims)?;
    // Children first: they reference `automations` with ON DELETE CASCADE.
    tx.execute_batch(
        "DROP TABLE IF EXISTS automation_event_claims;
         DROP TABLE IF EXISTS automation_runs;
         DROP TABLE IF EXISTS automations;",
    )?;
    tx.commit()
}

fn copy_retired_automation_rows(
    tx: &Connection,
    automations: bool,
    runs: bool,
    claims: bool,
) -> rusqlite::Result<()> {
    tx.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS {REMOVED_AUTOMATIONS_BACKUP} (
           kind TEXT NOT NULL,
           id TEXT NOT NULL,
           parent_id TEXT NOT NULL DEFAULT '',
           created_at INTEGER NOT NULL,
           body TEXT NOT NULL,
           copied_at INTEGER NOT NULL,
           PRIMARY KEY (kind, id, parent_id)
         );"
    ))?;
    let copied_at = now_millis();
    if automations {
        tx.execute(
            &format!(
                "INSERT OR IGNORE INTO {REMOVED_AUTOMATIONS_BACKUP}
                   (kind, id, parent_id, created_at, body, copied_at)
                 SELECT 'automation', id, '', updated_at, definition_json, ?1 FROM automations"
            ),
            params![copied_at],
        )?;
    }
    if runs {
        tx.execute(
            &format!(
                "INSERT OR IGNORE INTO {REMOVED_AUTOMATIONS_BACKUP}
                   (kind, id, parent_id, created_at, body, copied_at)
                 SELECT 'run', id, automation_id, created_at, run_json, ?1 FROM automation_runs"
            ),
            params![copied_at],
        )?;
    }
    if claims {
        tx.execute(
            &format!(
                "INSERT OR IGNORE INTO {REMOVED_AUTOMATIONS_BACKUP}
                   (kind, id, parent_id, created_at, body, copied_at)
                 SELECT 'event_claim', event_key, automation_id, created_at, '', ?1
                 FROM automation_event_claims"
            ),
            params![copied_at],
        )?;
    }
    Ok(())
}
