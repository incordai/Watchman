// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

mod common;
mod migrate;
mod orchestration;
mod search;
#[cfg(test)]
mod tests;

use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

use common::{
    generated_image_paths, has_draft_block, has_user_block, json_eq, nonempty, optional_json,
};
pub use common::{
    InFlightSession, SessionRecord, SessionSearchOptions, SessionSearchResult, SessionSummary,
    SessionUpsert,
};
pub(crate) use common::{now_millis, validate_id};
pub(crate) use migrate::migrate;
use orchestration::{
    cleanup_orchestration_for_deleted_session, orchestration_summary, remember_worker_from_blocks,
    worker_parent,
};
pub(crate) use orchestration::{save_orchestration, unfinished_orchestrations};
use search::{
    begin_session_search, cancel_owned_session_search, search_sessions_with_connection,
    session_search_is_current, SessionSearchRelease,
};

pub struct SessionStore {
    conn: Mutex<Connection>,
    read_conn: Mutex<Option<Connection>>,
}

impl SessionStore {
    pub fn open(path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(&path).map_err(|e| e.to_string())?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")
            .map_err(|e| e.to_string())?;
        migrate(&conn).map_err(|e| e.to_string())?;
        crate::worktrees::reconcile_removals(&conn)?;
        let read_conn = Connection::open(&path).map_err(|e| e.to_string())?;
        read_conn
            .execute_batch("PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;")
            .map_err(|e| e.to_string())?;
        Ok(Self {
            conn: Mutex::new(conn),
            read_conn: Mutex::new(Some(read_conn)),
        })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")
            .map_err(|e| e.to_string())?;
        migrate(&conn).map_err(|e| e.to_string())?;
        Ok(Self {
            conn: Mutex::new(conn),
            read_conn: Mutex::new(None),
        })
    }

    /// Closes the database file while the store stays in place: tests hand
    /// the store to a mock app that never frees its state, and Windows won't
    /// delete a file that is still open.
    #[cfg(test)]
    pub(crate) fn release_file(&self) {
        if let Ok(mut conn) = self.conn.lock() {
            *conn = Connection::open_in_memory().expect("an in-memory database");
        }
        if let Ok(mut read) = self.read_conn.lock() {
            *read = None;
        }
    }

    pub(crate) fn lock_conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.conn
            .lock()
            .map_err(|_| "Session store is locked".into())
    }
}

pub fn init(app: &AppHandle) -> Result<(), String> {
    init_with(app, SessionStore::open)
}

fn init_with<R: tauri::Runtime>(
    app: &AppHandle<R>,
    open: impl FnOnce(PathBuf) -> Result<SessionStore, String>,
) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let store = open(data_dir.join("watchman.db"))?;
    sweep_session_files(&store, &data_dir.join(crate::session_files::DIR));
    app.manage(store);
    Ok(())
}

/// Remove the pasted-file folders of conversations that no longer exist
/// (`session_files.rs` sweep), asking this database which ones do.
fn sweep_session_files(store: &SessionStore, root: &std::path::Path) {
    let Ok(conn) = store.lock_conn() else {
        return;
    };
    match crate::session_files::sweep(root, |id| {
        session_exists(&conn, id).map_err(|e| e.to_string())
    }) {
        Ok(0) => {}
        Ok(removed) => eprintln!("Removed the pasted files of {removed} deleted conversations"),
        Err(error) => eprintln!("Pasted file sweep skipped: {error}"),
    }
}

fn session_exists(conn: &Connection, session_id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1)",
        [session_id],
        |row| row.get(0),
    )
}

/// Told to the app each time the window changes a saved session, so a device
/// showing the desktop's sessions reads them again.
pub const CHANGED: &str = "watchman:sessions-changed";

fn announce<R: tauri::Runtime>(app: &AppHandle<R>, session_id: Option<&str>, cwd: Option<&str>) {
    let _ = app.emit(CHANGED, json!({ "sessionId": session_id, "cwd": cwd }));
}

#[tauri::command(async)]
pub fn session_upsert(
    app: AppHandle,
    store: State<'_, SessionStore>,
    session: SessionUpsert,
) -> Result<SessionSummary, String> {
    upsert_and_announce(&app, &store, &session)
}

/// The window's save: `upsert_checked`, then `CHANGED` for the devices.
pub(crate) fn upsert_and_announce<R: tauri::Runtime>(
    app: &AppHandle<R>,
    store: &SessionStore,
    session: &SessionUpsert,
) -> Result<SessionSummary, String> {
    let summary = upsert_checked(store, session)?;
    announce(app, Some(&summary.id), Some(&summary.cwd));
    Ok(summary)
}

fn validate_optional_id(value: Option<&str>, label: &str) -> Result<(), String> {
    if let Some(id) = value.filter(|id| !id.is_empty()) {
        validate_id(id, label)?;
    }
    Ok(())
}

/// `session_upsert`'s checks and write, shared with a device's `sessions.upsert`.
pub(crate) fn upsert_checked(
    store: &SessionStore,
    session: &SessionUpsert,
) -> Result<SessionSummary, String> {
    validate_id(&session.id, "session")?;
    if session.cwd.trim().is_empty() {
        return Err("cwd is required".into());
    }
    validate_optional_id(session.provider_session_id.as_deref(), "provider session")?;
    validate_optional_id(session.provider_account_id.as_deref(), "provider account")?;
    validate_optional_id(session.automation_id.as_deref(), "automation")?;
    if !session.model_settings.is_object() {
        return Err("modelSettings must be an object".into());
    }
    if !session.blocks.is_array() {
        return Err("blocks must be an array".into());
    }

    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    upsert_session(&conn, session).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn session_list_by_project(
    store: State<'_, SessionStore>,
    cwd: String,
) -> Result<Vec<SessionSummary>, String> {
    if cwd.trim().is_empty() {
        return Err("cwd is required".into());
    }
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    list_by_project(&conn, &cwd).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn session_rebase_project(
    app: AppHandle,
    store: State<'_, SessionStore>,
    from_cwd: String,
    to_cwd: String,
) -> Result<(), String> {
    if from_cwd.trim().is_empty() || to_cwd.trim().is_empty() {
        return Err("project paths are required".into());
    }
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    rebase_project(&conn, &from_cwd, &to_cwd).map_err(|error| error.to_string())?;
    drop(conn);
    announce(&app, None, Some(&to_cwd));
    Ok(())
}

fn rebase_project(conn: &Connection, from_cwd: &str, to_cwd: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE sessions SET cwd = ?2 WHERE cwd = ?1",
        params![from_cwd, to_cwd],
    )?;
    Ok(())
}

#[tauri::command(async)]
pub fn session_list_linked(store: State<'_, SessionStore>) -> Result<Vec<SessionSummary>, String> {
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    list_linked(&conn).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn session_get(
    store: State<'_, SessionStore>,
    session_id: String,
) -> Result<Option<SessionRecord>, String> {
    validate_id(&session_id, "session")?;
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    get_session(&conn, &session_id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn session_search(
    store: State<'_, SessionStore>,
    options: SessionSearchOptions,
) -> Result<SessionSearchResult, String> {
    search_store(&store, &options)
}

fn search_store(
    store: &SessionStore,
    options: &SessionSearchOptions,
) -> Result<SessionSearchResult, String> {
    let token = begin_session_search(&options.search_owner);
    let release = SessionSearchRelease(token.clone());
    let result = {
        let read_conn = store
            .read_conn
            .lock()
            .map_err(|_| "Session read store is locked")?;
        if let Some(conn) = read_conn.as_ref() {
            search_sessions_with_connection(conn, options, token.as_ref())?
        } else {
            let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
            search_sessions_with_connection(&conn, options, token.as_ref())?
        }
    };
    drop(release);
    if session_search_is_current(token.as_ref()) {
        Ok(result)
    } else {
        Ok(SessionSearchResult {
            hits: Vec::new(),
            truncated: false,
        })
    }
}

#[tauri::command(async)]
pub fn cancel_session_search(search_owner: String) {
    cancel_owned_session_search(&search_owner);
}

#[tauri::command(async)]
pub fn session_delete(
    app: AppHandle,
    store: State<'_, SessionStore>,
    session_id: String,
    mut image_paths: Vec<String>,
) -> Result<(), String> {
    validate_id(&session_id, "session")?;
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    let persisted_paths = get_session(&conn, &session_id)
        .ok()
        .flatten()
        .map(|record| generated_image_paths(&record.blocks))
        .unwrap_or_default();
    image_paths.extend(persisted_paths);
    delete_session(&conn, &session_id).map_err(|e| e.to_string())?;
    drop(conn);
    if let Err(error) = crate::session_files::root(&app)
        .and_then(|root| crate::session_files::remove_session(&root, &session_id))
    {
        eprintln!("Pasted file cleanup will need a retry: {error}");
    }
    if !image_paths.is_empty() {
        if let Err(error) = crate::fs::delete_generated_images_sync(&app, &image_paths) {
            eprintln!("Generated image cleanup will need a retry: {error}");
        }
    }
    let _ = app.emit(crate::reminders::CHANGED, ());
    announce(&app, Some(&session_id), None);
    Ok(())
}

#[tauri::command(async)]
pub fn session_set_archived(
    app: AppHandle,
    store: State<'_, SessionStore>,
    session_id: String,
    archived: bool,
) -> Result<(), String> {
    validate_id(&session_id, "session")?;
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    set_archived(&conn, &session_id, archived).map_err(|e| e.to_string())?;
    drop(conn);
    announce(&app, Some(&session_id), None);
    Ok(())
}

#[tauri::command(async)]
pub fn session_set_pinned(
    app: AppHandle,
    store: State<'_, SessionStore>,
    session_id: String,
    pinned: bool,
) -> Result<(), String> {
    validate_id(&session_id, "session")?;
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    set_pinned(&conn, &session_id, pinned).map_err(|e| e.to_string())?;
    drop(conn);
    announce(&app, Some(&session_id), None);
    Ok(())
}

#[tauri::command(async)]
pub fn session_set_linked_work_item(
    app: AppHandle,
    store: State<'_, SessionStore>,
    session_id: String,
    linked_work_item: Option<Value>,
) -> Result<(), String> {
    validate_id(&session_id, "session")?;
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    set_linked_work_item(&conn, &session_id, linked_work_item.as_ref())
        .map_err(|e| e.to_string())?;
    drop(conn);
    announce(&app, Some(&session_id), None);
    Ok(())
}

#[tauri::command(async)]
pub fn session_set_in_flight(
    store: State<'_, SessionStore>,
    sessions: Vec<InFlightSession>,
) -> Result<(), String> {
    for session in &sessions {
        validate_id(&session.session_id, "session")?;
        if session.cwd.trim().is_empty() {
            return Err("cwd is required".into());
        }
    }
    let mut conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    replace_in_flight(&mut conn, &sessions).map_err(|e| e.to_string())
}

/// Read the quit snapshot without clearing it. Vite/dev reloads must not
/// consume the only copy.
#[tauri::command(async)]
pub fn session_list_in_flight(
    store: State<'_, SessionStore>,
) -> Result<Vec<InFlightSession>, String> {
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    list_in_flight(&conn).map_err(|e| e.to_string())
}

/// Read and clear the quit snapshot so a restored window cannot take it twice.
#[tauri::command(async)]
pub fn session_take_in_flight(
    store: State<'_, SessionStore>,
) -> Result<Vec<InFlightSession>, String> {
    let mut conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    take_in_flight(&mut conn).map_err(|e| e.to_string())
}

const WORKSPACE_SNAPSHOT_MAX_BYTES: usize = 2_000_000;

#[tauri::command(async)]
pub fn workspace_set_snapshot(
    store: State<'_, SessionStore>,
    snapshot: Value,
) -> Result<(), String> {
    if !snapshot.is_object() {
        return Err("workspace snapshot must be an object".into());
    }
    let json = serde_json::to_string(&snapshot).map_err(|e| e.to_string())?;
    if json.len() > WORKSPACE_SNAPSHOT_MAX_BYTES {
        return Err("workspace snapshot is too large".into());
    }
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    set_workspace_snapshot(&conn, &json).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn workspace_get_snapshot(store: State<'_, SessionStore>) -> Result<Option<Value>, String> {
    let conn = store.conn.lock().map_err(|_| "Session store is locked")?;
    let json = get_workspace_snapshot(&conn).map_err(|e| e.to_string())?;
    match json {
        None => Ok(None),
        Some(raw) => serde_json::from_str(&raw).map_err(|e| e.to_string()),
    }
}

struct PreparedUpsert<'a> {
    model_settings: String,
    blocks_json: String,
    linked_work_item_json: Option<String>,
    automation_id: Option<&'a str>,
    memory_link_json: Option<String>,
    provider_session_id: Option<&'a str>,
    provider_account_id: Option<&'a str>,
    branch: Option<String>,
    repo: Option<String>,
    worktree_cwd: Option<&'a str>,
    has_user_message: bool,
    is_draft: bool,
}

fn trim_nonempty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

fn to_sql_json(value: &Value) -> rusqlite::Result<String> {
    serde_json::to_string(value).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))
}

fn to_optional_sql_json(value: Option<&Value>) -> rusqlite::Result<Option<String>> {
    value.map(to_sql_json).transpose()
}

fn prepare_upsert(session: &SessionUpsert) -> rusqlite::Result<PreparedUpsert<'_>> {
    let worktree_cwd = trim_nonempty(session.worktree_cwd.as_deref());
    let git = crate::fs::git_info_for(&crate::fs::expand_home(
        worktree_cwd.unwrap_or(&session.cwd),
    ));
    let branch = if session.worktree_removed {
        None
    } else {
        git.branch
            .as_deref()
            .filter(|value| !value.is_empty())
            .or_else(|| trim_nonempty(session.branch.as_deref()))
            .map(str::to_owned)
    };
    Ok(PreparedUpsert {
        model_settings: to_sql_json(&session.model_settings)?,
        blocks_json: to_sql_json(&session.blocks)?,
        linked_work_item_json: to_optional_sql_json(session.linked_work_item.as_ref())?,
        automation_id: trim_nonempty(session.automation_id.as_deref()),
        memory_link_json: to_optional_sql_json(session.memory_link.as_ref())?,
        provider_session_id: trim_nonempty(session.provider_session_id.as_deref()),
        provider_account_id: trim_nonempty(session.provider_account_id.as_deref()),
        branch,
        repo: git.repo,
        worktree_cwd,
        has_user_message: has_user_block(&session.blocks),
        is_draft: has_draft_block(&session.blocks),
    })
}

struct ExistingSessionState {
    created_at: i64,
    updated_at: i64,
    archived: bool,
    pinned: bool,
}

fn load_existing_state(
    conn: &Connection,
    session_id: &str,
    incoming_blocks: &Value,
    now: i64,
) -> rusqlite::Result<ExistingSessionState> {
    let existing: Option<(i64, i64, String, i64, i64)> = conn
        .query_row(
            "SELECT created_at, updated_at, blocks_json, archived, pinned FROM sessions WHERE id = ?1",
            params![session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        )
        .optional()?;
    let Some((created_at, prev_updated, prev_blocks, archived, pinned)) = existing else {
        return Ok(ExistingSessionState {
            created_at: now,
            updated_at: now,
            archived: false,
            pinned: false,
        });
    };
    let updated_at = if json_eq(&prev_blocks, incoming_blocks) {
        prev_updated
    } else {
        now
    };
    Ok(ExistingSessionState {
        created_at,
        updated_at,
        archived: archived != 0,
        pinned: pinned != 0,
    })
}

fn write_session_row(
    conn: &Connection,
    session: &SessionUpsert,
    prep: &PreparedUpsert<'_>,
    existing: &ExistingSessionState,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO sessions (
           id, cwd, harness, model, model_settings, runtime_mode, title,
           provider_session_id, blocks_json, created_at, updated_at, branch,
           context_used, context_window, worktree_cwd, has_user_message,
           linked_work_item_json, provider_account_id, worktree_removed, is_draft,
           automation_id, memory_link_json
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)
         ON CONFLICT(id) DO UPDATE SET
           cwd = excluded.cwd,
           harness = excluded.harness,
           model = excluded.model,
           model_settings = excluded.model_settings,
           runtime_mode = excluded.runtime_mode,
           title = excluded.title,
           provider_session_id = excluded.provider_session_id,
           blocks_json = excluded.blocks_json,
           updated_at = excluded.updated_at,
           branch = excluded.branch,
           context_used = excluded.context_used,
           context_window = excluded.context_window,
           worktree_cwd = excluded.worktree_cwd,
           has_user_message = excluded.has_user_message,
           linked_work_item_json = excluded.linked_work_item_json,
           provider_account_id = excluded.provider_account_id,
           worktree_removed = excluded.worktree_removed,
           is_draft = excluded.is_draft,
           automation_id = excluded.automation_id,
           memory_link_json = COALESCE(excluded.memory_link_json, sessions.memory_link_json)",
        params![
            session.id,
            session.cwd,
            session.harness,
            session.model,
            prep.model_settings,
            session.runtime_mode,
            session.title,
            prep.provider_session_id,
            prep.blocks_json,
            existing.created_at,
            existing.updated_at,
            prep.branch.as_deref(),
            session.context_used,
            session.context_window,
            prep.worktree_cwd,
            i64::from(prep.has_user_message),
            prep.linked_work_item_json,
            prep.provider_account_id,
            i64::from(session.worktree_removed),
            i64::from(prep.is_draft),
            prep.automation_id,
            prep.memory_link_json,
        ],
    )?;
    Ok(())
}

pub(crate) fn upsert_session(
    conn: &Connection,
    session: &SessionUpsert,
) -> rusqlite::Result<SessionSummary> {
    let now = now_millis();
    let prep = prepare_upsert(session)?;
    let existing = load_existing_state(conn, &session.id, &session.blocks, now)?;
    write_session_row(conn, session, &prep, &existing)?;
    remember_worker_from_blocks(conn, &session.id, &session.blocks)?;

    Ok(SessionSummary {
        id: session.id.clone(),
        orchestration_lead_id: worker_parent(conn, &session.id)?,
        orchestration: orchestration_summary(conn, &session.id)?,
        cwd: session.cwd.clone(),
        harness: session.harness.clone(),
        model: session.model.clone(),
        runtime_mode: session.runtime_mode.clone(),
        title: session.title.clone(),
        provider_session_id: prep.provider_session_id.map(str::to_owned),
        branch: prep.branch,
        worktree_cwd: prep.worktree_cwd.map(str::to_owned),
        worktree_removed: session.worktree_removed,
        repo: prep.repo,
        additions: 0,
        deletions: 0,
        created_at: existing.created_at,
        updated_at: existing.updated_at,
        archived: existing.archived,
        pinned: existing.pinned,
        draft: prep.is_draft,
        linked_work_item: session.linked_work_item.clone(),
        automation_id: prep.automation_id.map(str::to_owned),
    })
}

struct SummaryRowMeta {
    branch: Option<String>,
    archived: bool,
    pinned: bool,
    linked_work_item: Option<Value>,
    orchestration: Option<Value>,
    worktree_cwd: Option<String>,
    worktree_removed: bool,
    draft: bool,
    automation_id: Option<String>,
}

fn read_summary_meta(
    row: &rusqlite::Row<'_>,
    fallback_branch: Option<&str>,
) -> rusqlite::Result<SummaryRowMeta> {
    let stored_branch: Option<String> = row.get(9)?;
    let archived: i64 = row.get(10)?;
    let pinned: i64 = row.get(11)?;
    let linked_work_item = optional_json(row.get(12)?);
    let orchestration = optional_json(row.get(13)?);
    let worktree_cwd = row.get(14)?;
    let worktree_removed = row.get::<_, i64>(15)? != 0;
    let draft = row.get::<_, i64>(16)? != 0;
    let automation_id = nonempty(row.get(17)?);
    let branch = if worktree_removed {
        None
    } else {
        nonempty(stored_branch).or_else(|| fallback_branch.map(str::to_owned))
    };
    Ok(SummaryRowMeta {
        branch,
        archived: archived != 0,
        pinned: pinned != 0,
        linked_work_item,
        orchestration,
        worktree_cwd,
        worktree_removed,
        draft,
        automation_id,
    })
}

fn read_summary_row(
    row: &rusqlite::Row<'_>,
    fallback_branch: Option<&str>,
    repo: Option<String>,
) -> rusqlite::Result<SessionSummary> {
    let meta = read_summary_meta(row, fallback_branch)?;
    Ok(SessionSummary {
        id: row.get(0)?,
        orchestration_lead_id: None,
        orchestration: meta.orchestration,
        cwd: row.get(1)?,
        harness: row.get(2)?,
        model: row.get(3)?,
        runtime_mode: row.get(4)?,
        title: row.get(5)?,
        provider_session_id: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        branch: meta.branch,
        worktree_cwd: meta.worktree_cwd,
        worktree_removed: meta.worktree_removed,
        repo,
        additions: 0,
        deletions: 0,
        archived: meta.archived,
        pinned: meta.pinned,
        draft: meta.draft,
        linked_work_item: meta.linked_work_item,
        automation_id: meta.automation_id,
    })
}

pub(crate) fn list_by_project(
    conn: &Connection,
    cwd: &str,
) -> rusqlite::Result<Vec<SessionSummary>> {
    let git = crate::fs::git_info_for(&crate::fs::expand_home(cwd));
    let mut statement = conn.prepare(
        "SELECT id, cwd, harness, model, runtime_mode, title, provider_session_id,
                created_at, updated_at, branch, archived, pinned,
                linked_work_item_json,
                (SELECT summary FROM orchestration_sidebar WHERE lead_id = sessions.id), worktree_cwd,
                worktree_removed, is_draft, automation_id
         FROM sessions
         WHERE cwd = ?1
           AND has_user_message = 1
           AND id NOT IN (SELECT id FROM sessions WHERE inbox_ask IS NOT NULL)
           AND id NOT IN (SELECT session_id FROM orchestration_workers)
         ORDER BY updated_at DESC, id ASC",
    )?;
    let rows = statement.query_map(params![cwd], |row| {
        read_summary_row(row, git.branch.as_deref(), git.repo.clone())
    })?;
    rows.collect()
}

pub(crate) fn list_linked(conn: &Connection) -> rusqlite::Result<Vec<SessionSummary>> {
    let mut statement = conn.prepare(
        "SELECT id, cwd, harness, model, runtime_mode, title, provider_session_id,
                created_at, updated_at, branch, archived, pinned,
                linked_work_item_json,
                (SELECT summary FROM orchestration_sidebar WHERE lead_id = sessions.id), worktree_cwd,
                worktree_removed, is_draft, automation_id
         FROM sessions
         WHERE has_user_message = 1
           AND linked_work_item_json IS NOT NULL
           AND id NOT IN (SELECT id FROM sessions WHERE inbox_ask IS NOT NULL)
           AND id NOT IN (SELECT session_id FROM orchestration_workers)
         ORDER BY updated_at DESC, id ASC",
    )?;
    let rows = statement.query_map([], |row| read_summary_row(row, None, None))?;
    rows.collect()
}

pub(crate) fn delete_session(conn: &Connection, session_id: &str) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    cleanup_orchestration_for_deleted_session(&tx, session_id)?;
    // Its full event log goes with it (`session_events.rs`).
    crate::session_events::delete_for_session(&tx, session_id)?;
    tx.execute("DELETE FROM sessions WHERE id = ?1", [session_id])?;
    tx.commit()
}

pub(crate) fn set_archived(
    conn: &Connection,
    session_id: &str,
    archived: bool,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE sessions SET archived = ?1 WHERE id = ?2",
        params![if archived { 1 } else { 0 }, session_id],
    )?;
    Ok(())
}

pub(crate) fn set_pinned(
    conn: &Connection,
    session_id: &str,
    pinned: bool,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE sessions SET pinned = ?1 WHERE id = ?2",
        params![if pinned { 1 } else { 0 }, session_id],
    )?;
    Ok(())
}

fn set_linked_work_item(
    conn: &Connection,
    session_id: &str,
    linked_work_item: Option<&Value>,
) -> rusqlite::Result<()> {
    let linked_work_item_json = to_optional_sql_json(linked_work_item)?;
    conn.execute(
        "UPDATE sessions SET linked_work_item_json = ?1 WHERE id = ?2",
        params![linked_work_item_json, session_id],
    )?;
    Ok(())
}

fn parse_sql_json_col(row: &rusqlite::Row<'_>, col: usize) -> rusqlite::Result<Value> {
    let raw: String = row.get(col)?;
    serde_json::from_str(&raw).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(col, rusqlite::types::Type::Text, Box::new(e))
    })
}

struct RecordExtraCols {
    context_used: Option<i64>,
    context_window: Option<i64>,
    branch: Option<String>,
    worktree_cwd: Option<String>,
    linked_work_item: Option<Value>,
    provider_account_id: Option<String>,
    worktree_removed: bool,
    automation_id: Option<String>,
    memory_link: Option<Value>,
}

fn read_record_extra(row: &rusqlite::Row<'_>) -> rusqlite::Result<RecordExtraCols> {
    Ok(RecordExtraCols {
        context_used: row.get(11)?,
        context_window: row.get(12)?,
        branch: row.get(13)?,
        worktree_cwd: row.get(14)?,
        linked_work_item: optional_json(row.get(15)?),
        provider_account_id: row.get(16)?,
        worktree_removed: row.get::<_, i64>(17)? != 0,
        automation_id: nonempty(row.get(18)?),
        memory_link: optional_json(row.get(19)?),
    })
}

fn read_record_row(
    conn: &Connection,
    session_id: &str,
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<SessionRecord> {
    let model_settings = parse_sql_json_col(row, 4)?;
    let blocks = parse_sql_json_col(row, 8)?;
    let extra = read_record_extra(row)?;
    Ok(SessionRecord {
        id: row.get(0)?,
        orchestration_lead_id: worker_parent(conn, session_id)?,
        cwd: row.get(1)?,
        harness: row.get(2)?,
        model: row.get(3)?,
        model_settings,
        runtime_mode: row.get(5)?,
        title: row.get(6)?,
        provider_session_id: row.get(7)?,
        provider_account_id: extra.provider_account_id,
        blocks,
        context_used: extra.context_used,
        context_window: extra.context_window,
        branch: extra.branch,
        worktree_cwd: extra.worktree_cwd,
        worktree_removed: extra.worktree_removed,
        linked_work_item: extra.linked_work_item,
        automation_id: extra.automation_id,
        memory_link: extra.memory_link,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

pub(crate) fn get_session(
    conn: &Connection,
    session_id: &str,
) -> rusqlite::Result<Option<SessionRecord>> {
    conn.query_row(
        "SELECT id, cwd, harness, model, model_settings, runtime_mode, title,
                provider_session_id, blocks_json, created_at, updated_at,
                context_used, context_window, branch, worktree_cwd,
                linked_work_item_json, provider_account_id, worktree_removed,
                automation_id, memory_link_json
         FROM sessions
         WHERE id = ?1 AND inbox_ask IS NULL",
        params![session_id],
        |row| read_record_row(conn, session_id, row),
    )
    .optional()
}

fn list_in_flight(conn: &Connection) -> rusqlite::Result<Vec<InFlightSession>> {
    let mut statement = conn.prepare(
        "SELECT session_id, cwd FROM in_flight_sessions ORDER BY sort_index ASC, session_id ASC",
    )?;
    let rows = statement.query_map([], |row| {
        Ok(InFlightSession {
            session_id: row.get(0)?,
            cwd: row.get(1)?,
        })
    })?;
    rows.collect()
}

fn replace_in_flight(conn: &mut Connection, sessions: &[InFlightSession]) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM in_flight_sessions", [])?;
    {
        let mut insert = tx.prepare(
            "INSERT INTO in_flight_sessions (session_id, cwd, sort_index)
             VALUES (?1, ?2, ?3)",
        )?;
        for (index, session) in sessions.iter().enumerate() {
            insert.execute(params![session.session_id, session.cwd, index as i64])?;
        }
    }
    tx.commit()?;
    Ok(())
}

fn take_in_flight(conn: &mut Connection) -> rusqlite::Result<Vec<InFlightSession>> {
    let tx = conn.transaction()?;
    let sessions = {
        let mut statement = tx.prepare(
            "SELECT session_id, cwd FROM in_flight_sessions ORDER BY sort_index ASC, session_id ASC",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(InFlightSession {
                session_id: row.get(0)?,
                cwd: row.get(1)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    tx.execute("DELETE FROM in_flight_sessions", [])?;
    tx.commit()?;
    Ok(sessions)
}

fn set_workspace_snapshot(conn: &Connection, json: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO workspace_snapshot (id, snapshot_json, updated_at)
         VALUES (1, ?1, ?2)
         ON CONFLICT(id) DO UPDATE SET
           snapshot_json = excluded.snapshot_json,
           updated_at = excluded.updated_at",
        params![json, now_millis()],
    )?;
    Ok(())
}

fn get_workspace_snapshot(conn: &Connection) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT snapshot_json FROM workspace_snapshot WHERE id = 1",
        [],
        |row| row.get(0),
    )
    .optional()
}
