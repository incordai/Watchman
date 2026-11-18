// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The methods this Watchman serves. Read-only to start, each backed by the
//! store the desktop app already uses, so the CLI sees what the window sees.

use serde::{Deserialize, Serialize};
use tauri::Emitter;

use super::devices::{Access, DeviceInfo};
use super::rpc::{method, write_method, ErrorCode, Host, Method, NoParams, RpcError, RuntimeInfo};
use crate::notes::{self, Note};
use crate::session_store::{self, validate_id, SessionRecord, SessionSummary};

pub fn all() -> Vec<Method> {
    vec![
        method(
            "runtime.status",
            "This Watchman: runtime id, pid, version and start time.",
            status,
        ),
        method("notes.list", "Every note, newest first.", notes_list),
        method("notes.get", "One note by id: {id}.", notes_get),
        method(
            "projects.list",
            "Project folders that have a listed session, most recently used first.",
            projects_list,
        ),
        method(
            "sessions.list",
            "Sessions of one project folder that have a message, as the sidebar lists them: {cwd}.",
            sessions_list,
        ),
        method(
            "sessions.get",
            "One session with its conversation: {sessionId}.",
            sessions_get,
        ),
        method(
            "sessions.live",
            "Ids of the sessions with a turn running on this computer now.",
            sessions_live,
        ),
        method(
            "sessions.streamTails",
            "Each running session's newest blocks, as last streamed: [{sessionId, blocks}].",
            sessions_stream_tails,
        ),
        method(
            "sessions.listLinked",
            "Sessions linked to an issue or pull request, in every project.",
            sessions_list_linked,
        ),
        method(
            "automations.list",
            "Every automation with its schedule and last run, most recently changed first.",
            automations_list,
        ),
        method(
            "automations.runs",
            "The latest runs of automation {automationId}, newest first.",
            automations_runs,
        ),
        write_method(
            "automations.upsert",
            "Save an automation as the Automations page's Save does: {id, name, prompt, harness, model, cwd, ...}. Answers the saved automation.",
            automations_upsert,
        ),
        write_method(
            "automations.delete",
            "Delete automation {id}.",
            automations_delete,
        ),
        write_method(
            "automations.runNow",
            "Record a manual run of automation {automationId}; the desktop window launches it within seconds. Answers the pending run.",
            automations_run_now,
        ),
        write_method(
            "automations.updateRun",
            "Record run {runId}'s {status} (pending|running|succeeded|failed|skipped|cancelled), with {sessionId?} and {error?}. Answers the run.",
            automations_update_run,
        ),
        method(
            "devices.add",
            "Owner only: add a device {name, access: read|full}; its token is shown once, here.",
            devices_add,
        ),
        method(
            "devices.list",
            "Owner only: the devices allowed in.",
            devices_list,
        ),
        method(
            "devices.revoke",
            "Owner only: revoke a device {id}; its open connections close.",
            devices_revoke,
        ),
        method(
            "events.subscribe",
            "WebSocket only: live events for {topics} (terminal, automations, reminders).",
            websocket_only,
        ),
        method(
            "events.unsubscribe",
            "WebSocket only: stop one subscription: {subscription}.",
            websocket_only,
        ),
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeviceName {
    name: String,
    /// Required: what a new device may do is always chosen, never assumed.
    access: Access,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AddedDevice {
    #[serde(flatten)]
    device: DeviceInfo,
    /// Shown this once; only its hash is kept.
    token: String,
}

fn devices_add(host: &dyn Host, params: DeviceName) -> Result<AddedDevice, RpcError> {
    let (device, token) = host
        .devices()
        .add(&params.name, params.access)
        .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))?;
    Ok(AddedDevice { device, token })
}

fn devices_list(host: &dyn Host, _: NoParams) -> Result<Vec<DeviceInfo>, RpcError> {
    Ok(host.devices().list())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeviceId {
    id: String,
}

fn devices_revoke(host: &dyn Host, params: DeviceId) -> Result<serde_json::Value, RpcError> {
    match host.devices().revoke(&params.id) {
        Ok(true) => Ok(serde_json::json!({"id": params.id, "revoked": true})),
        Ok(false) => Err(RpcError::new(
            ErrorCode::NotFound,
            format!("no device {}", params.id),
        )),
        Err(e) => Err(RpcError::new(ErrorCode::Internal, e)),
    }
}

/// Listed so clients find them; the WebSocket answers them itself (`ws.rs`),
/// because a subscription belongs to a connection that can be pushed to.
fn websocket_only(_: &dyn Host, _: serde_json::Value) -> Result<(), RpcError> {
    Err(RpcError::new(
        ErrorCode::InvalidRequest,
        "subscriptions need the WebSocket (wsEndpoint in runtime.json)",
    ))
}

fn status(host: &dyn Host, _: NoParams) -> Result<RuntimeInfo, RpcError> {
    Ok(host.runtime().clone())
}

fn store_error(error: impl ToString) -> RpcError {
    RpcError::new(ErrorCode::Internal, error.to_string())
}

fn notes_list(host: &dyn Host, _: NoParams) -> Result<Vec<Note>, RpcError> {
    let conn = host.session_store()?.lock_conn().map_err(store_error)?;
    notes::list_notes(&conn).map_err(store_error)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteId {
    id: String,
}

fn notes_get(host: &dyn Host, params: NoteId) -> Result<Note, RpcError> {
    validate_id(&params.id, "note").map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))?;
    let conn = host.session_store()?.lock_conn().map_err(store_error)?;
    notes::get_note(&conn, &params.id)
        .map_err(store_error)?
        .ok_or_else(|| RpcError::new(ErrorCode::NotFound, format!("no note {}", params.id)))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectSummary {
    cwd: String,
    /// How many sessions `sessions.list` shows for it.
    sessions: i64,
    updated_at: i64,
}

/// The folders a remote client can open, since it has none of the window's
/// recent projects (those live in the window's own storage, `recents.ts`).
/// Reached from the phone app's project picker through the bridge
/// (`platform/web/bridge.ts`, `session_list_projects`).
///
/// Counts exactly the sessions `session_store::list_by_project` lists (its
/// WHERE clause, session_store.rs:1573); the test below keeps the two in step.
fn projects_list(host: &dyn Host, _: NoParams) -> Result<Vec<ProjectSummary>, RpcError> {
    let conn = host.session_store()?.lock_conn().map_err(store_error)?;
    let mut statement = conn
        .prepare(
            "SELECT cwd, COUNT(*), MAX(updated_at)
             FROM sessions
             WHERE has_user_message = 1
               AND id NOT IN (SELECT id FROM sessions WHERE inbox_ask IS NOT NULL)
               AND id NOT IN (SELECT session_id FROM orchestration_workers)
             GROUP BY cwd
             ORDER BY MAX(updated_at) DESC, cwd ASC",
        )
        .map_err(store_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok(ProjectSummary {
                cwd: row.get(0)?,
                sessions: row.get(1)?,
                updated_at: row.get(2)?,
            })
        })
        .map_err(store_error)?;
    rows.collect::<Result<_, _>>().map_err(store_error)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectFolder {
    cwd: String,
}

fn sessions_list(host: &dyn Host, params: ProjectFolder) -> Result<Vec<SessionSummary>, RpcError> {
    if params.cwd.trim().is_empty() {
        return Err(RpcError::new(ErrorCode::InvalidParams, "cwd is required"));
    }
    let conn = host.session_store()?.lock_conn().map_err(store_error)?;
    session_store::list_by_project(&conn, &params.cwd).map_err(store_error)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SessionId {
    session_id: String,
}

/// `sessions_live.rs` current: what the window last reported running.
fn sessions_live(_: &dyn Host, _: NoParams) -> Result<Vec<String>, RpcError> {
    Ok(crate::sessions_live::current())
}

/// `sessions_live.rs` tails: read by a phone that rejoins mid-turn
/// (`src/app/mobile/desktopSessions.ts` refreshStreams).
fn sessions_stream_tails(_: &dyn Host, _: NoParams) -> Result<Vec<serde_json::Value>, RpcError> {
    Ok(crate::sessions_live::tails())
}

fn sessions_get(host: &dyn Host, params: SessionId) -> Result<SessionRecord, RpcError> {
    validate_id(&params.session_id, "session")
        .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))?;
    let conn = host.session_store()?.lock_conn().map_err(store_error)?;
    session_store::get_session(&conn, &params.session_id)
        .map_err(store_error)?
        .ok_or_else(|| {
            RpcError::new(
                ErrorCode::NotFound,
                format!("no session {}", params.session_id),
            )
        })
}

/// What the window's Automations page lists (`automations_list`,
/// `automations.rs`), for a phone (`app/mobile`) or the CLI.
fn automations_list(
    host: &dyn Host,
    _: NoParams,
) -> Result<Vec<crate::automations::Automation>, RpcError> {
    let conn = host.session_store()?.lock_conn().map_err(store_error)?;
    crate::automations::list(&conn).map_err(store_error)
}

fn sessions_list_linked(host: &dyn Host, _: NoParams) -> Result<Vec<SessionSummary>, RpcError> {
    let conn = host.session_store()?.lock_conn().map_err(store_error)?;
    session_store::list_linked(&conn).map_err(store_error)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct AutomationId {
    automation_id: String,
}

fn automations_runs(
    host: &dyn Host,
    params: AutomationId,
) -> Result<Vec<crate::automations::AutomationRun>, RpcError> {
    validate_id(&params.automation_id, "automation")
        .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))?;
    let conn = host.session_store()?.lock_conn().map_err(store_error)?;
    crate::automations::run_history(&conn, &params.automation_id).map_err(store_error)
}

// A phone's Save, Delete, Run now and the bookkeeping of a run it launched,
// from the bridge (`src/platform/web/bridge.ts` ROUTES automations_upsert,
// automations_delete, automation_run_now, automation_run_update). Each calls
// what the window's command calls (`automations.rs` upsert, delete, run_now,
// update_run), checked the same way, then announces the change as the window's
// command does: the window reads it again and `mod.rs` forward_app_events
// passes it to every phone on the automations topic. The desktop keeps the
// scheduler: recovering and claiming due runs (automation_runs_recover,
// automations_claim_due, automations_claim_event) are never a device's, as
// `app/hooks/useAutomationRuns.ts` says for the web client.

fn invalid(error: String) -> RpcError {
    RpcError::new(ErrorCode::InvalidParams, error)
}

fn automations_changed(host: &dyn Host) {
    if let Some(app) = host.app() {
        let _ = app.emit(crate::automations::CHANGED, ());
    }
}

/// Every message the save can fail with is about the automation sent, as
/// the window shows it (`validate_upsert`).
fn automations_upsert(
    host: &dyn Host,
    automation: crate::automations::AutomationUpsert,
) -> Result<crate::automations::Automation, RpcError> {
    let saved = crate::automations::upsert(host.session_store()?, automation).map_err(invalid)?;
    automations_changed(host);
    Ok(saved)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AutomationKey {
    id: String,
}

fn automations_delete(host: &dyn Host, params: AutomationKey) -> Result<(), RpcError> {
    validate_id(&params.id, "automation").map_err(invalid)?;
    crate::automations::delete(host.session_store()?, &params.id).map_err(store_error)?;
    automations_changed(host);
    Ok(())
}

/// The run is stamped with this computer's clock, not the device's.
fn automations_run_now(
    host: &dyn Host,
    params: AutomationId,
) -> Result<crate::automations::AutomationRun, RpcError> {
    validate_id(&params.automation_id, "automation").map_err(invalid)?;
    let now = session_store::now_millis();
    let run = crate::automations::run_now_for_device(host.session_store()?, &params.automation_id, now)
        .map_err(store_error)?;
    automations_changed(host);
    Ok(run)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RunUpdate {
    run_id: String,
    status: String,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

/// Checked as the window's is (`update_run`: the ids and the status); stamped
/// with this computer's clock.
fn automations_update_run(
    host: &dyn Host,
    params: RunUpdate,
) -> Result<crate::automations::AutomationRun, RpcError> {
    let now = session_store::now_millis();
    let run = crate::automations::update_run(
        host.session_store()?,
        params.run_id,
        params.status,
        params.session_id,
        params.error,
        now,
    )
    .map_err(invalid)?;
    automations_changed(host);
    Ok(run)
}

#[cfg(test)]
mod tests {
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::Registry;
    use super::*;
    use crate::notes::NoteUpsert;
    use crate::session_store::SessionUpsert;
    use serde_json::{json, Value};

    fn call(host: &TestHost, method: &str, params: Value) -> Result<Value, RpcError> {
        Registry::new(all()).unwrap().call(host, method, params)
    }

    fn seed(host: &TestHost) {
        let conn = host.store.as_ref().unwrap().lock_conn().unwrap();
        notes::upsert_note(
            &conn,
            &NoteUpsert {
                id: "note-1".into(),
                title: "Deploy steps".into(),
                body: "1. build".into(),
                tags: vec!["ops".into()],
                source_session_id: None,
                source_cwd: None,
                chat_group: None,
            },
        )
        .unwrap();
        session_store::upsert_session(
            &conn,
            &SessionUpsert {
                id: "s-1".into(),
                cwd: "/work/app".into(),
                harness: "claude".into(),
                model: "claude:opus".into(),
                model_settings: json!({}),
                runtime_mode: "supervised".into(),
                title: "Fix login".into(),
                provider_session_id: None,
                provider_account_id: None,
                blocks: json!([{"role": "user", "text": "Login fails after the update"}]),
                context_used: None,
                context_window: None,
                branch: None,
                worktree_cwd: None,
                worktree_removed: false,
                linked_work_item: None,
                automation_id: None,
                memory_link: None,
            },
        )
        .unwrap();
    }

    #[test]
    fn reports_this_runtime() {
        let host = TestHost::new();
        let status = call(&host, "runtime.status", json!({})).unwrap();
        assert_eq!(status["runtimeId"], "rt-test");
        assert_eq!(status["pid"], 1234);
    }

    #[test]
    fn reads_notes_from_the_store_the_app_uses() {
        let host = TestHost::new();
        seed(&host);
        let list = call(&host, "notes.list", json!({})).unwrap();
        assert_eq!(list[0]["id"], "note-1");
        assert_eq!(list[0]["tags"], json!(["ops"]));
        let one = call(&host, "notes.get", json!({"id": "note-1"})).unwrap();
        assert_eq!(one["title"], "Deploy steps");
        let missing = call(&host, "notes.get", json!({"id": "nope"})).unwrap_err();
        assert_eq!(missing.code, ErrorCode::NotFound);
        let bad = call(&host, "notes.get", json!({"id": "../etc"})).unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidParams);
    }

    #[test]
    fn reads_sessions_by_project_and_by_id() {
        let host = TestHost::new();
        seed(&host);
        let list = call(&host, "sessions.list", json!({"cwd": "/work/app"})).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 1);
        assert_eq!(list[0]["title"], "Fix login");
        let other = call(&host, "sessions.list", json!({"cwd": "/work/other"})).unwrap();
        assert_eq!(other, json!([]));
        let one = call(&host, "sessions.get", json!({"sessionId": "s-1"})).unwrap();
        assert_eq!(one["harness"], "claude");
        let missing = call(&host, "sessions.get", json!({"sessionId": "s-2"})).unwrap_err();
        assert_eq!(missing.code, ErrorCode::NotFound);
        let blank = call(&host, "sessions.list", json!({"cwd": "  "})).unwrap_err();
        assert_eq!(blank.code, ErrorCode::InvalidParams);
    }

    #[test]
    fn lists_only_sessions_someone_wrote_in_as_the_sidebar_does() {
        let host = TestHost::new();
        seed(&host);
        {
            let conn = host.store.as_ref().unwrap().lock_conn().unwrap();
            let empty: SessionUpsert = serde_json::from_value(json!({
                "id": "s-empty", "cwd": "/work/app", "harness": "claude", "model": "claude:opus",
                "modelSettings": {}, "runtimeMode": "supervised", "title": "New session", "blocks": [],
            }))
            .unwrap();
            session_store::upsert_session(&conn, &empty).unwrap();
        }
        let list = call(&host, "sessions.list", json!({"cwd": "/work/app"})).unwrap();
        let ids: Vec<&str> = list
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["s-1"]);
        // Still reachable by id.
        assert_eq!(
            call(&host, "sessions.get", json!({"sessionId": "s-empty"})).unwrap()["id"],
            "s-empty"
        );
    }

    #[test]
    fn lists_automations_as_the_window_does_newest_first() {
        let host = TestHost::new();
        assert_eq!(
            call(&host, "automations.list", json!({})).unwrap(),
            json!([])
        );
        {
            let conn = host.store.as_ref().unwrap().lock_conn().unwrap();
            crate::automations::insert_sample(
                &conn,
                "a-old",
                "Morning summary",
                "/work/app",
                1_000,
            );
            crate::automations::insert_sample(&conn, "a-new", "Nightly tests", "/work/app", 2_000);
        }
        let listed = call(&host, "automations.list", json!({})).unwrap();
        let names: Vec<&str> = listed
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["Nightly tests", "Morning summary"]);
        assert_eq!(listed[0]["scheduleKind"], "daily");
        assert_eq!(listed[0]["time"], "09:00");
        assert_eq!(listed[0]["enabled"], true);
        // Takes no parameters, like the other lists.
        assert!(call(&host, "automations.list", json!({"cwd": "/work"})).is_err());

        // Run history, as the Automations page shows it: none yet here.
        assert_eq!(
            call(&host, "automations.runs", json!({"automationId": "a-new"})).unwrap(),
            json!([])
        );
        let bad = call(&host, "automations.runs", json!({"automationId": "../a"}));
        assert_eq!(bad.unwrap_err().code, ErrorCode::InvalidParams);
        assert_eq!(call(&host, "sessions.listLinked", json!({})).unwrap(), json!([]));
    }

    fn automation(id: &str) -> Value {
        json!({
            "id": id, "name": "Nightly tests", "prompt": "Run the tests.",
            "harness": "claude", "model": "claude:opus", "cwd": "/work/app",
            "workspaceMode": "current", "runtimeMode": "supervised",
            "scheduleKind": "daily", "minute": 0, "time": "09:00", "dayOfWeek": 1,
            "missedRunGraceMinutes": 60, "enabled": true,
            "nextRunAt": session_store::now_millis() + 86_400_000,
        })
    }

    fn listed_ids(host: &TestHost) -> Vec<String> {
        call(host, "automations.list", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["id"].as_str().unwrap().to_string())
            .collect()
    }

    #[test]
    fn a_device_saves_and_deletes_an_automation_as_the_window_does() {
        let host = TestHost::new();
        let saved = call(&host, "automations.upsert", automation("a-phone")).unwrap();
        assert_eq!(saved["id"], "a-phone");
        assert_eq!(saved["name"], "Nightly tests");
        assert_eq!(listed_ids(&host), ["a-phone"]);

        // Saved again, it is changed in place: still one, with the new name.
        let mut renamed = automation("a-phone");
        renamed["name"] = json!("  Nightly suite  ");
        let saved = call(&host, "automations.upsert", renamed).unwrap();
        assert_eq!(saved["name"], "Nightly suite");
        assert_eq!(listed_ids(&host), ["a-phone"]);

        call(&host, "automations.delete", json!({"id": "a-phone"})).unwrap();
        assert!(listed_ids(&host).is_empty());
    }

    #[test]
    fn a_device_cannot_save_or_delete_what_the_window_would_refuse() {
        let host = TestHost::new();
        let bad = call(&host, "automations.upsert", automation("../a")).unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidParams);
        let mut past = automation("a-1");
        past["nextRunAt"] = json!(1_000);
        let bad = call(&host, "automations.upsert", past).unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidParams);
        let mut unknown_mode = automation("a-1");
        unknown_mode["runtimeMode"] = json!("anything-goes");
        let bad = call(&host, "automations.upsert", unknown_mode).unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidParams);
        assert!(listed_ids(&host).is_empty());

        let bad = call(&host, "automations.delete", json!({"id": "../a"})).unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidParams);
        let bad = call(&host, "automations.delete", json!({"id": "a-1", "all": true})).unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidParams);
    }

    #[test]
    fn a_device_runs_an_automation_now_and_keeps_its_run_up_to_date() {
        let host = TestHost::new();
        {
            let conn = host.store.as_ref().unwrap().lock_conn().unwrap();
            crate::automations::insert_sample(&conn, "a-1", "Morning summary", "/work/app", 1_000);
        }
        let run = call(&host, "automations.runNow", json!({"automationId": "a-1"})).unwrap();
        assert_eq!(run["automationId"], "a-1");
        assert_eq!(run["trigger"], "manual");
        assert_eq!(run["status"], "pending");
        let run_id = run["id"].as_str().unwrap().to_string();
        let runs = call(&host, "automations.runs", json!({"automationId": "a-1"})).unwrap();
        assert_eq!(runs[0]["id"], run_id.as_str());

        let running = call(
            &host,
            "automations.updateRun",
            json!({"runId": run_id, "status": "running", "sessionId": "s-1"}),
        )
        .unwrap();
        assert_eq!(running["status"], "running");
        assert_eq!(running["sessionId"], "s-1");
        assert!(running["startedAt"].is_i64());
        let done = call(
            &host,
            "automations.updateRun",
            json!({"runId": run_id, "status": "succeeded", "sessionId": null, "error": null}),
        )
        .unwrap();
        assert_eq!(done["status"], "succeeded");
        assert_eq!(done["sessionId"], "s-1");
        assert!(done["completedAt"].is_i64());
        let listed = call(&host, "automations.list", json!({})).unwrap();
        assert_eq!(listed[0]["lastRunStatus"], "succeeded");
    }

    #[test]
    fn a_device_cannot_run_or_update_what_the_window_would_refuse() {
        let host = TestHost::new();
        {
            let conn = host.store.as_ref().unwrap().lock_conn().unwrap();
            crate::automations::insert_sample(&conn, "a-1", "Morning summary", "/work/app", 1_000);
        }
        let bad = call(&host, "automations.runNow", json!({"automationId": "../a"})).unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidParams);
        assert!(call(&host, "automations.runNow", json!({"automationId": "a-missing"})).is_err());
        // The device's clock is not taken.
        let stamped = json!({"automationId": "a-1", "now": 1});
        let bad = call(&host, "automations.runNow", stamped).unwrap_err();
        assert_eq!(bad.code, ErrorCode::InvalidParams);

        let run = call(&host, "automations.runNow", json!({"automationId": "a-1"})).unwrap();
        let run_id = run["id"].as_str().unwrap();
        for params in [
            json!({"runId": "../r", "status": "running"}),
            json!({"runId": run_id, "status": "exploded"}),
            json!({"runId": run_id, "status": "running", "sessionId": "../s"}),
        ] {
            let bad = call(&host, "automations.updateRun", params.clone()).unwrap_err();
            assert_eq!(bad.code, ErrorCode::InvalidParams, "{params}");
        }
        let runs = call(&host, "automations.runs", json!({"automationId": "a-1"})).unwrap();
        assert_eq!(runs[0]["status"], "pending");
    }

    #[test]
    fn changing_automations_needs_full_access() {
        let writes: Vec<&str> = all()
            .iter()
            .filter(|m| m.writes && m.name.starts_with("automations."))
            .map(|m| m.name)
            .collect();
        assert_eq!(
            writes,
            ["automations.upsert", "automations.delete", "automations.runNow", "automations.updateRun"]
        );
    }

    #[test]
    fn lists_the_projects_whose_sessions_the_sidebar_lists() {
        let host = TestHost::new();
        seed(&host);
        {
            let conn = host.store.as_ref().unwrap().lock_conn().unwrap();
            for (id, cwd, blocks) in [
                (
                    "s-2",
                    "/work/other",
                    json!([{"role": "user", "text": "Add a test"}]),
                ),
                // Never written in: neither listed nor counted.
                ("s-empty", "/work/empty", json!([])),
            ] {
                let session: SessionUpsert = serde_json::from_value(json!({
                    "id": id, "cwd": cwd, "harness": "claude", "model": "claude:opus",
                    "modelSettings": {}, "runtimeMode": "supervised", "title": "T",
                    "blocks": blocks,
                }))
                .unwrap();
                session_store::upsert_session(&conn, &session).unwrap();
            }
            // Saved in the same millisecond as s-1, maybe; make s-2 plainly newer.
            conn.execute(
                "UPDATE sessions SET updated_at = updated_at + 1000 WHERE id = 's-2'",
                [],
            )
            .unwrap();
        }

        let projects = call(&host, "projects.list", json!({})).unwrap();
        let listed: Vec<(&str, i64)> = projects
            .as_array()
            .unwrap()
            .iter()
            .map(|p| (p["cwd"].as_str().unwrap(), p["sessions"].as_i64().unwrap()))
            .collect();
        // Newest first: s-2 was written after s-1.
        assert_eq!(listed, [("/work/other", 1), ("/work/app", 1)]);
        // Each count is what sessions.list shows for that folder.
        for (cwd, count) in listed {
            let sessions = call(&host, "sessions.list", json!({ "cwd": cwd })).unwrap();
            assert_eq!(sessions.as_array().unwrap().len() as i64, count, "{cwd}");
        }
        let empty = call(&host, "sessions.list", json!({"cwd": "/work/empty"})).unwrap();
        assert_eq!(empty, json!([]));
        let extra = call(&host, "projects.list", json!({"all": true})).unwrap_err();
        assert_eq!(extra.code, ErrorCode::InvalidParams);
    }

    #[test]
    fn says_the_store_is_unavailable_rather_than_failing_oddly() {
        let mut host = TestHost::new();
        host.store = None;
        let error = call(&host, "notes.list", json!({})).unwrap_err();
        assert_eq!(error.code, ErrorCode::Unavailable);
    }
}
