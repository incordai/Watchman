// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Methods that change things: notes, terminals and worktrees. Each calls the
//! code the window's own command calls, so the API can do what the window
//! can and is checked the same way. A device needs `full` access for every
//! one marked `write_method` (`rpc.rs` `dispatch`).
//!
//! Terminal output is not a reply: it arrives as `pty-data` events on the
//! WebSocket's `terminal` topic (`events.subscribe`), as the window gets it.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::rpc::{method, write_method, ErrorCode, Host, Method, NoParams, RpcError};
use crate::notes::{self, Note, NoteUpsert};
use crate::session_store::validate_id;
use crate::worktrees::{Worktree, WorktreeRemoval, Worktrees};

pub fn all() -> Vec<Method> {
    vec![
        write_method(
            "notes.upsert",
            "Create or replace a note: {id, title, body, tags?, sourceSessionId?, sourceCwd?}.",
            notes_upsert,
        ),
        write_method("notes.delete", "Delete a note and its images: {id}.", notes_delete),
        method(
            "terminals.list",
            "Ids of the running terminals, in every window.",
            terminals_list,
        ),
        write_method(
            "terminals.open",
            "Start a shell {id, cwd, cols, rows}; its output comes as pty-data events on the terminal topic.",
            terminals_open,
        ),
        write_method(
            "terminals.write",
            "Type into terminal {id}: {data}.",
            terminals_write,
        ),
        write_method(
            "terminals.resize",
            "Resize terminal {id} to {cols, rows}.",
            terminals_resize,
        ),
        write_method("terminals.close", "Stop terminal {id}.", terminals_close),
        method(
            "worktrees.list",
            "The worktrees of the repository at {cwd}, with their sessions.",
            worktrees_list,
        ),
        write_method(
            "worktrees.create",
            "Create a worktree in the repository at {cwd} for {branch} from {base}; {existing} checks out a branch that exists.",
            worktrees_create,
        ),
        write_method(
            "worktrees.remove",
            "Remove worktree {path} of the repository at {cwd}; {force} drops changes, {keepSessions?} keeps its sessions.",
            worktrees_remove,
        ),
        method(
            "worktrees.stamp",
            "When the repository at {cwd} last gained or lost a worktree (ms; 0 for none). Cheap to poll.",
            worktrees_stamp,
        ),
        method(
            "worktrees.mergeReview",
            "Dry-run merge of worktree {path} of the repository at {cwd} into its main checkout's branch: conflicts, changed files, overlaps with other worktrees, the diff. Changes nothing.",
            worktrees_merge_review,
        ),
        write_method(
            "worktrees.merge",
            "Merge worktree {path} of the repository at {cwd} into its main checkout's branch; {expectedHead?} refuses a worktree that moved on since its review.",
            worktrees_merge,
        ),
    ]
}

fn invalid(error: String) -> RpcError {
    RpcError::new(ErrorCode::InvalidParams, error)
}

fn failed(error: String) -> RpcError {
    RpcError::new(ErrorCode::Internal, error)
}

/// The running app, which terminals and worktrees need, and the integration
/// statuses (`desk.rs`).
pub(super) fn app(host: &dyn Host) -> Result<&AppHandle, RpcError> {
    host.app().ok_or_else(|| {
        RpcError::new(
            ErrorCode::Unavailable,
            "this needs the running app, which this Watchman doesn't have",
        )
    })
}

fn notes_upsert(host: &dyn Host, note: NoteUpsert) -> Result<Note, RpcError> {
    notes::check_upsert(&note).map_err(invalid)?;
    let conn = host.session_store()?.lock_conn().map_err(failed)?;
    notes::upsert_note(&conn, &note).map_err(|e| failed(e.to_string()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Id {
    id: String,
}

fn notes_delete(host: &dyn Host, params: Id) -> Result<(), RpcError> {
    validate_id(&params.id, "note").map_err(invalid)?;
    {
        let conn = host.session_store()?.lock_conn().map_err(failed)?;
        notes::delete_checked(&conn, &params.id).map_err(failed)?;
    }
    // As the window does: the note is gone either way, its images if possible.
    if let Some(app) = host.app() {
        let _ = notes::remove_note_assets(app, &params.id);
    }
    Ok(())
}

fn terminals_list(host: &dyn Host, _: NoParams) -> Result<Vec<String>, RpcError> {
    let mut ids = app(host)?.state::<crate::pty::PtyHost>().live_ids();
    ids.sort();
    Ok(ids)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenTerminal {
    id: String,
    cwd: String,
    cols: u16,
    rows: u16,
}

#[derive(Serialize)]
struct Opened {
    id: String,
}

fn terminals_open(host: &dyn Host, params: OpenTerminal) -> Result<Opened, RpcError> {
    validate_id(&params.id, "terminal").map_err(invalid)?;
    let app = app(host)?;
    let terminals = app.state::<crate::pty::PtyHost>();
    // The window replaces a terminal it reopens under the same id; the API
    // never does, so it can't stop a terminal someone else has open.
    if terminals.live_ids().contains(&params.id) {
        return Err(invalid(format!(
            "terminal {} is already running",
            params.id
        )));
    }
    crate::pty::pty_spawn(
        app.clone(),
        terminals,
        params.id.clone(),
        params.cwd,
        params.cols,
        params.rows,
        None,
        None,
    )
    .map_err(failed)?;
    Ok(Opened { id: params.id })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WriteTerminal {
    id: String,
    data: String,
}

fn terminals_write(host: &dyn Host, params: WriteTerminal) -> Result<(), RpcError> {
    let app = app(host)?;
    crate::pty::pty_write(app.state(), params.id, params.data).map_err(not_running)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResizeTerminal {
    id: String,
    cols: u16,
    rows: u16,
}

fn terminals_resize(host: &dyn Host, params: ResizeTerminal) -> Result<(), RpcError> {
    let app = app(host)?;
    crate::pty::pty_resize(app.state(), params.id, params.cols, params.rows).map_err(not_running)
}

fn terminals_close(host: &dyn Host, params: Id) -> Result<(), RpcError> {
    let app = app(host)?;
    crate::pty::pty_kill(app.state(), params.id).map_err(failed)
}

/// `pty.rs` says a terminal that isn't there is "not running".
fn not_running(error: String) -> RpcError {
    if error.contains("not running") {
        RpcError::new(ErrorCode::NotFound, error)
    } else {
        failed(error)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Repository {
    cwd: String,
}

fn worktrees_list(host: &dyn Host, params: Repository) -> Result<Worktrees, RpcError> {
    let app = app(host)?;
    crate::worktrees::git_worktrees(params.cwd, app.state()).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateWorktree {
    cwd: String,
    branch: String,
    base: String,
    existing: bool,
}

fn worktrees_create(host: &dyn Host, params: CreateWorktree) -> Result<Worktree, RpcError> {
    app(host)?;
    // Requests are served on plain threads, never inside the async runtime.
    tauri::async_runtime::block_on(crate::worktrees::git_worktree_create(
        params.cwd,
        params.branch,
        params.base,
        params.existing,
    ))
    .map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RemoveWorktree {
    cwd: String,
    path: String,
    force: bool,
    #[serde(default)]
    keep_sessions: Option<bool>,
}

fn worktrees_remove(host: &dyn Host, params: RemoveWorktree) -> Result<WorktreeRemoval, RpcError> {
    let app = app(host)?;
    crate::worktrees::git_worktree_remove(
        params.cwd,
        params.path,
        params.force,
        params.keep_sessions,
        app.state(),
        app.state(),
        app.state(),
    )
    .map_err(failed)
}

fn worktrees_stamp(_host: &dyn Host, params: Repository) -> Result<u64, RpcError> {
    crate::worktrees::git_worktrees_stamp(params.cwd).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorktreeAt {
    cwd: String,
    path: String,
}

fn worktrees_merge_review(
    _host: &dyn Host,
    params: WorktreeAt,
) -> Result<crate::worktrees::MergeReview, RpcError> {
    crate::worktrees::git_worktree_merge_review(params.cwd, params.path).map_err(failed)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct MergeWorktree {
    cwd: String,
    path: String,
    #[serde(default)]
    expected_head: Option<String>,
}

fn worktrees_merge(_host: &dyn Host, params: MergeWorktree) -> Result<String, RpcError> {
    crate::worktrees::git_worktree_merge(params.cwd, params.path, params.expected_head)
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

    #[test]
    fn writes_a_note_reads_it_back_and_deletes_it() {
        let host = TestHost::new();
        let note = json!({"id": "n-1", "title": "Deploy", "body": "steps", "tags": ["ops"]});
        let saved = call(&host, "notes.upsert", note).unwrap();
        assert_eq!(saved["title"], "Deploy");
        let read = call(&host, "notes.get", json!({"id": "n-1"})).unwrap();
        assert_eq!(read["body"], "steps");
        call(&host, "notes.delete", json!({"id": "n-1"})).unwrap();
        let gone = call(&host, "notes.get", json!({"id": "n-1"})).unwrap_err();
        assert_eq!(gone.code, ErrorCode::NotFound);
    }

    #[test]
    fn checks_a_note_as_the_window_does() {
        let host = TestHost::new();
        for bad in [
            json!({"id": "../etc", "title": "x", "body": "x"}),
            json!({"id": "n", "title": "x", "body": "x".repeat(1_000_001)}),
            json!({"id": "n", "title": "x", "body": "x", "sourceSessionId": "a/b"}),
        ] {
            let error = call(&host, "notes.upsert", bad).unwrap_err();
            assert_eq!(error.code, ErrorCode::InvalidParams, "{}", error.message);
        }
        let error = call(&host, "notes.delete", json!({"id": "../x"})).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidParams);
    }

    #[test]
    fn terminals_and_worktrees_say_they_need_the_app() {
        let host = TestHost::new();
        for (name, params) in [
            ("terminals.list", json!({})),
            (
                "terminals.open",
                json!({"id": "t1", "cwd": "/", "cols": 80, "rows": 24}),
            ),
            ("terminals.write", json!({"id": "t1", "data": "ls\n"})),
            ("worktrees.list", json!({"cwd": "/"})),
        ] {
            let error = call(&host, name, params).unwrap_err();
            assert_eq!(error.code, ErrorCode::Unavailable, "{name}");
        }
    }

    #[test]
    fn every_method_that_changes_something_is_marked_so() {
        let reads = [
            "terminals.list",
            "worktrees.list",
            "worktrees.stamp",
            "worktrees.mergeReview",
        ];
        for method in all() {
            assert_eq!(
                method.writes,
                !reads.contains(&method.name),
                "{}",
                method.name
            );
        }
    }

    #[test]
    fn merges_a_worktree_only_as_reviewed_and_reads_its_stamp() {
        let host = TestHost::new();
        let dir = std::env::temp_dir().join(format!("watchman-api-merge-{}", uuid::Uuid::new_v4()));
        let root = dir.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        let git = |cwd: &std::path::Path, args: &[&str]| crate::fs::git_checked(cwd, args).unwrap();
        git(&root, &["init", "-q", "-b", "main"]);
        git(&root, &["config", "user.name", "Test"]);
        git(&root, &["config", "user.email", "test@example.com"]);
        git(&root, &["commit", "-q", "--allow-empty", "-m", "initial"]);
        let tree = dir.join("tree");
        let root_str = root.to_string_lossy().to_string();
        let tree_str = tree.to_string_lossy().to_string();
        git(&root, &["worktree", "add", "-q", "-b", "mc/api", &tree_str]);
        std::fs::write(tree.join("work"), "x").unwrap();
        git(&tree, &["add", "work"]);
        git(&tree, &["commit", "-q", "-m", "work"]);

        let stamp = call(&host, "worktrees.stamp", json!({"cwd": root_str})).unwrap();
        assert!(stamp.as_u64().unwrap() > 0);
        let review = call(
            &host,
            "worktrees.mergeReview",
            json!({"cwd": root_str, "path": tree_str}),
        )
        .unwrap();
        assert_eq!(review["changed"], json!(["work"]));
        assert_eq!(review["conflicts"], json!([]));
        // A review of another commit is refused; the reviewed one goes in.
        let stale = call(
            &host,
            "worktrees.merge",
            json!({"cwd": root_str, "path": tree_str, "expectedHead": "0000000000000000000000000000000000000000"}),
        )
        .unwrap_err();
        assert!(
            stale.message.contains("changed after it was reviewed"),
            "{}",
            stale.message
        );
        let merged = call(
            &host,
            "worktrees.merge",
            json!({"cwd": root_str, "path": tree_str, "expectedHead": review["head"]}),
        )
        .unwrap();
        assert_eq!(merged, json!("main"));
        assert!(root.join("work").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
