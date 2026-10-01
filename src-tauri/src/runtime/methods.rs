//! The methods this Watchman serves. Read-only to start, each backed by the
//! store the desktop app already uses, so the CLI sees what the window sees.

use serde::{Deserialize, Serialize};

use super::devices::{Access, DeviceInfo};
use super::rpc::{method, ErrorCode, Host, Method, NoParams, RpcError, RuntimeInfo};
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
    fn says_the_store_is_unavailable_rather_than_failing_oddly() {
        let mut host = TestHost::new();
        host.store = None;
        let error = call(&host, "notes.list", json!({})).unwrap_err();
        assert_eq!(error.code, ErrorCode::Unavailable);
    }
}
