// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! A device's turn kept on the desktop: the session it is in saved to the
//! desktop's session store, and the project's files snapshotted around it so
//! the turn's changes can be kept or undone, as the window does for its own.
//! The web client (`src/platform/web/bridge.ts` ROUTES) carries the window's
//! `session_upsert`, `session_set_archived`, `session_set_pinned`,
//! `session_delete` and `session_checkpoint_*` here; each method calls the
//! window's own command (`session_store.rs`, `checkpoint.rs`), so a phone's
//! session is checked and stored exactly as the window's is, and shows up in
//! the window's list.
//!
//! All of them change something, but reading a checkpoint's status or one
//! file's diff: a device needs full access (`rpc.rs` `dispatch`). A device
//! deleting a session never names files to delete: only the images the
//! session itself stored go with it.
//!
//! Siblings: `methods.rs` `sessions.list` / `sessions.get` (reading them);
//! `agents.rs` (running the agent the session talks to). Registered with the
//! others in `runtime/mod.rs` `all_methods`.

use serde::Deserialize;
use tauri::Manager;

use super::actions::app;
use super::code::outside_data_dir;
use super::rpc::{method, write_method, ErrorCode, Host, Method, RpcError};
use crate::checkpoint::{CheckpointApplyResult, CheckpointFileDiff, CheckpointStatus};
use crate::session_store::{self, validate_id, SessionSummary, SessionUpsert};

pub fn all() -> Vec<Method> {
    vec![
        write_method(
            "sessions.upsert",
            "Save a session as the window does (session_upsert's {session}): answers its summary.",
            sessions_upsert,
        ),
        write_method(
            "sessions.setArchived",
            "Archive or restore session {sessionId}: {archived}.",
            sessions_set_archived,
        ),
        write_method(
            "sessions.setPinned",
            "Pin or unpin session {sessionId}: {pinned}.",
            sessions_set_pinned,
        ),
        write_method(
            "sessions.delete",
            "Delete session {sessionId} and the images it stored.",
            sessions_delete,
        ),
        write_method(
            "checkpoints.ensure",
            "Snapshot the project at {cwd} before session {sessionId}'s turn.",
            checkpoints_ensure,
        ),
        write_method(
            "checkpoints.prepare",
            "Snapshot {paths} in {cwd} just before session {sessionId} edits them.",
            checkpoints_prepare,
        ),
        write_method(
            "checkpoints.capture",
            "Record {paths} in {cwd} as session {sessionId} changed them.",
            checkpoints_capture,
        ),
        method(
            "checkpoints.status",
            "What session {sessionId} changed in {cwd} since its snapshot.",
            checkpoints_status,
        ),
        method(
            "checkpoints.fileDiff",
            "One file's change by session {sessionId} in {cwd}: {relative}.",
            checkpoints_file_diff,
        ),
        write_method(
            "checkpoints.keep",
            "Keep session {sessionId}'s changes in {cwd}, or only {relative?}.",
            checkpoints_keep,
        ),
        write_method(
            "checkpoints.undo",
            "Undo session {sessionId}'s changes in {cwd}, or only {relative?}.",
            checkpoints_undo,
        ),
        write_method(
            "checkpoints.forget",
            "Drop session {sessionId}'s snapshot.",
            checkpoints_forget,
        ),
        write_method(
            "checkpoints.cleanupSafe",
            "Drop session {sessionId}'s snapshot of {cwd} when nothing is left to review: answers whether it did.",
            checkpoints_cleanup_safe,
        ),
        write_method(
            "checkpoints.apply",
            "Apply session {sessionId}'s changes in {fromCwd} to {toCwd}.",
            checkpoints_apply,
        ),
    ]
}

fn invalid(error: String) -> RpcError {
    RpcError::new(ErrorCode::InvalidParams, error)
}

fn failed(error: String) -> RpcError {
    RpcError::new(ErrorCode::Internal, error)
}

/// Not announced to other devices, unlike the window's `session_upsert`
/// (`session_store.rs` CHANGED): the device that saved it already shows it.
///
/// A device that was sent the session in part (`session_pages.rs`) says how
/// many older blocks it was not sent, `olderBlocks`; its save is made whole
/// from the stored session first, so it never drops history it never had.
fn sessions_upsert(
    host: &dyn Host,
    mut params: serde_json::Value,
) -> Result<SessionSummary, RpcError> {
    let older = params
        .as_object_mut()
        .and_then(|fields| fields.remove("olderBlocks"))
        .and_then(|n| n.as_u64())
        .unwrap_or(0) as usize;
    let mut session: SessionUpsert =
        serde_json::from_value(params).map_err(|e| invalid(e.to_string()))?;
    validate_id(&session.id, "session").map_err(invalid)?;
    let stored = {
        let conn = host.session_store()?.lock_conn().map_err(failed)?;
        session_store::get_session(&conn, &session.id).map_err(|e| failed(e.to_string()))?
    };
    if let Some(stored) = stored {
        let blocks = stored.blocks.as_array().map_or(&[][..], Vec::as_slice);
        session.blocks = super::session_pages::complete_partial(blocks, session.blocks, older);
    }
    session_store::upsert_checked(host.session_store()?, &session).map_err(invalid)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Archive {
    session_id: String,
    archived: bool,
}

fn sessions_set_archived(host: &dyn Host, params: Archive) -> Result<(), RpcError> {
    validate_id(&params.session_id, "session").map_err(invalid)?;
    let conn = host.session_store()?.lock_conn().map_err(failed)?;
    session_store::set_archived(&conn, &params.session_id, params.archived)
        .map_err(|e| failed(e.to_string()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Pin {
    session_id: String,
    pinned: bool,
}

fn sessions_set_pinned(host: &dyn Host, params: Pin) -> Result<(), RpcError> {
    validate_id(&params.session_id, "session").map_err(invalid)?;
    let conn = host.session_store()?.lock_conn().map_err(failed)?;
    session_store::set_pinned(&conn, &params.session_id, params.pinned)
        .map_err(|e| failed(e.to_string()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Session {
    session_id: String,
}

fn sessions_delete(host: &dyn Host, params: Session) -> Result<(), RpcError> {
    let app = app(host)?;
    session_store::session_delete(app.clone(), app.state(), params.session_id, Vec::new())
        .map_err(failed)
}

/// A checkpoint's session and the project it snapshots, which must not be
/// Watchman's own folder.
fn checked(host: &dyn Host, session_id: &str, cwd: &str) -> Result<(), RpcError> {
    validate_id(session_id, "session").map_err(invalid)?;
    super::agents::agent_folder(host, cwd)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct InProject {
    session_id: String,
    cwd: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Paths {
    session_id: String,
    cwd: String,
    paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct OneFile {
    session_id: String,
    cwd: String,
    relative: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct MaybeOneFile {
    session_id: String,
    cwd: String,
    #[serde(default)]
    relative: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Apply {
    session_id: String,
    from_cwd: String,
    to_cwd: String,
}

// The window's checkpoint commands are async; requests are served on plain
// threads, never inside the async runtime, so each is waited for here.
use tauri::async_runtime::block_on;

fn checkpoints_ensure(host: &dyn Host, params: InProject) -> Result<(), RpcError> {
    checked(host, &params.session_id, &params.cwd)?;
    let app = app(host)?;
    block_on(crate::checkpoint::session_checkpoint_ensure(
        app.state(),
        params.session_id,
        params.cwd,
    ))
    .map_err(failed)
}

fn checkpoints_prepare(host: &dyn Host, params: Paths) -> Result<(), RpcError> {
    checked(host, &params.session_id, &params.cwd)?;
    let app = app(host)?;
    block_on(crate::checkpoint::session_checkpoint_prepare(
        app.state(),
        params.session_id,
        params.cwd,
        params.paths,
    ))
    .map_err(failed)
}

fn checkpoints_capture(host: &dyn Host, params: Paths) -> Result<(), RpcError> {
    checked(host, &params.session_id, &params.cwd)?;
    let app = app(host)?;
    block_on(crate::checkpoint::session_checkpoint_capture(
        app.state(),
        params.session_id,
        params.cwd,
        params.paths,
    ))
    .map_err(failed)
}

fn checkpoints_status(host: &dyn Host, params: InProject) -> Result<CheckpointStatus, RpcError> {
    checked(host, &params.session_id, &params.cwd)?;
    let app = app(host)?;
    block_on(crate::checkpoint::session_checkpoint_status(
        app.state(),
        params.session_id,
        params.cwd,
    ))
    .map_err(failed)
}

fn checkpoints_file_diff(host: &dyn Host, params: OneFile) -> Result<CheckpointFileDiff, RpcError> {
    checked(host, &params.session_id, &params.cwd)?;
    let app = app(host)?;
    block_on(crate::checkpoint::session_checkpoint_file_diff(
        app.state(),
        params.session_id,
        params.cwd,
        params.relative,
    ))
    .map_err(failed)
}

fn checkpoints_keep(host: &dyn Host, params: MaybeOneFile) -> Result<CheckpointStatus, RpcError> {
    checked(host, &params.session_id, &params.cwd)?;
    let app = app(host)?;
    block_on(crate::checkpoint::session_checkpoint_keep(
        app.state(),
        params.session_id,
        params.cwd,
        params.relative,
    ))
    .map_err(failed)
}

fn checkpoints_undo(host: &dyn Host, params: MaybeOneFile) -> Result<CheckpointStatus, RpcError> {
    checked(host, &params.session_id, &params.cwd)?;
    let app = app(host)?;
    block_on(crate::checkpoint::session_checkpoint_undo(
        app.state(),
        params.session_id,
        params.cwd,
        params.relative,
    ))
    .map_err(failed)
}

fn checkpoints_forget(host: &dyn Host, params: Session) -> Result<(), RpcError> {
    validate_id(&params.session_id, "session").map_err(invalid)?;
    let app = app(host)?;
    block_on(crate::checkpoint::session_checkpoint_forget(
        app.state(),
        params.session_id,
    ))
    .map_err(failed)
}

fn checkpoints_cleanup_safe(host: &dyn Host, params: InProject) -> Result<bool, RpcError> {
    checked(host, &params.session_id, &params.cwd)?;
    let app = app(host)?;
    block_on(crate::checkpoint::session_checkpoint_cleanup_safe(
        app.state(),
        params.session_id,
        params.cwd,
    ))
    .map_err(failed)
}

fn checkpoints_apply(host: &dyn Host, params: Apply) -> Result<CheckpointApplyResult, RpcError> {
    checked(host, &params.session_id, &params.from_cwd)?;
    outside_data_dir(host, &crate::fs::expand_home(&params.to_cwd))?;
    let app = app(host)?;
    block_on(crate::checkpoint::session_checkpoint_apply(
        app.state(),
        params.session_id,
        params.from_cwd,
        params.to_cwd,
    ))
    .map_err(failed)
}

#[cfg(test)]
mod tests {
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::Registry;
    use super::*;
    use serde_json::{json, Value};

    fn call(host: &TestHost, name: &str, params: Value) -> Result<Value, RpcError> {
        let mut methods = super::super::methods::all();
        methods.extend(all());
        Registry::new(methods).unwrap().call(host, name, params)
    }

    fn session(id: &str) -> Value {
        json!({
            "id": id, "cwd": "/work/app", "title": "From the phone", "harness": "claude",
            "model": "default", "modelSettings": {}, "runtimeMode": "supervised",
            "blocks": [{"role": "user", "text": "hi"}],
        })
    }

    #[test]
    fn a_session_saved_by_a_device_is_the_windows_to_read() {
        let host = TestHost::new();
        call(&host, "sessions.upsert", session("s-phone")).unwrap();
        let listed = call(&host, "sessions.list", json!({"cwd": "/work/app"})).unwrap();
        let ids: Vec<&str> = listed
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s["id"].as_str())
            .collect();
        assert_eq!(ids, ["s-phone"]);
        assert_eq!(listed[0]["pinned"], false);
        call(
            &host,
            "sessions.setPinned",
            json!({"sessionId": "s-phone", "pinned": true}),
        )
        .unwrap();
        let listed = call(&host, "sessions.list", json!({"cwd": "/work/app"})).unwrap();
        assert_eq!(listed[0]["pinned"], true, "{listed}");
    }

    #[test]
    fn checks_a_session_as_the_window_does() {
        let host = TestHost::new();
        let mut bad = session("../s");
        let error = call(&host, "sessions.upsert", bad.clone()).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidParams);
        bad["id"] = json!("s-2");
        bad["blocks"] = json!("not a list");
        let error = call(&host, "sessions.upsert", bad).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidParams);
        assert!(call(&host, "sessions.get", json!({"sessionId": "s-2"})).is_err());
    }

    #[test]
    fn saving_and_snapshotting_need_full_access() {
        let reads: Vec<&str> = all().iter().filter(|m| !m.writes).map(|m| m.name).collect();
        assert_eq!(reads, ["checkpoints.status", "checkpoints.fileDiff"]);
    }
}
