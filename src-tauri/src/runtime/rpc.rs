// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! One method registry and one dispatcher for every way into Watchman.
//!
//! The CLI's loopback socket today, and the WebSocket and the desktop window
//! later, all hand a request line to [`dispatch`]; a method is registered once
//! and is reachable from each of them. A method has a dotted name, a one-line
//! summary, and typed params whose unknown fields are refused, never ignored.

use std::collections::BTreeMap;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::devices::{Access, DeviceStore};
use crate::session_store::SessionStore;

/// Largest request line accepted, in bytes.
pub const MAX_REQUEST_BYTES: usize = 1024 * 1024;
/// Longest request id accepted.
pub const MAX_ID_CHARS: usize = 128;

/// A closed list a client can branch on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    Unauthorized,
    InvalidRequest,
    MethodNotFound,
    InvalidParams,
    TooLarge,
    Busy,
    Unavailable,
    NotFound,
    Internal,
    /// A known caller asking for something only the owner may do.
    Forbidden,
}

/// Who a request comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Caller {
    /// The local owner token in `runtime.json`.
    Owner,
    /// A device added with `devices.add`, by its id, with what it may do.
    Device { id: String, access: Access },
}

/// Methods only the owner may call: a device can't add or revoke devices.
pub const OWNER_ONLY: &[&str] = &[
    "devices.add",
    "devices.list",
    "devices.revoke",
    "link.phones.list",
    "link.phones.allow",
    "link.phones.forget",
    // Opens pages on the desktop (`browser_tab.rs`): a phone never does.
    "browser.openLocal",
];

/// The caller a token belongs to, if any. `owner_token` is `None` where the
/// owner token isn't accepted: a connection from another machine, which must
/// use a device token (so `runtime.json`, readable on the server, is never a
/// remote login).
pub fn identify(token: &str, owner_token: Option<&str>, host: &dyn Host) -> Option<Caller> {
    if owner_token.is_some_and(|owner| same_token(token, owner)) {
        return Some(Caller::Owner);
    }
    host.devices()
        .identify(token)
        .map(|(id, access)| Caller::Device { id, access })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcError {
    pub code: ErrorCode,
    pub message: String,
}

impl RpcError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

/// What a running Watchman says about itself in `runtime.status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub runtime_id: String,
    pub pid: u32,
    pub version: String,
    pub started_at: u64,
}

/// What methods may reach. The desktop app backs it with its managed state;
/// a test, or later a server without a window, backs it with its own.
pub trait Host: Send + Sync {
    fn runtime(&self) -> &RuntimeInfo;
    fn session_store(&self) -> Result<&SessionStore, RpcError>;
    fn devices(&self) -> &DeviceStore;
    /// The runtime's own folder, holding `runtime.json` with the owner token.
    /// Methods that read files refuse paths inside it (`code.rs`
    /// `outside_data_dir`), or a device could read that token and be owner.
    fn data_dir(&self) -> &std::path::Path;
    /// Where the memory engine on this computer answers (`engine.rs`); tests
    /// point it at an engine of their own.
    fn engine_origin(&self) -> String {
        super::engine::default_origin()
    }
    /// The key that engine wants, if it wants one (`engine.rs` `engine_key`);
    /// tests give one of their own.
    fn engine_key(&self) -> Option<String> {
        super::engine::engine_key().map(str::to_string)
    }
    /// The running app, for methods that drive it (terminals, worktrees);
    /// `None` where there is none, as in most tests.
    fn app(&self) -> Option<&tauri::AppHandle> {
        None
    }
    /// The phones let in over the phone link (`link_devices.rs`), for the
    /// owner-only `link.phones.*` methods (`link_phones.rs`); `None` where this
    /// Watchman holds no such list.
    fn link_devices(&self) -> Option<&super::link_devices::LinkDeviceStore> {
        None
    }
}

type Handler = Box<dyn Fn(&dyn Host, Value) -> Result<Value, RpcError> + Send + Sync>;

pub struct Method {
    pub name: &'static str,
    pub summary: &'static str,
    /// Changes something: a device needs `full` access to call it.
    pub writes: bool,
    /// For a method that reads or writes by its params (`engine.rs`
    /// `engine.request`): whether these params change something, so need
    /// `full` access. Asked by `dispatch` before the method runs.
    pub writes_when: Option<fn(&Value) -> bool>,
    handler: Handler,
}

/// A method that changes nothing, taking params `P` and returning `R`. Params
/// are decoded strictly: a missing field, a wrong type or an unknown field is
/// `invalid_params`.
pub fn method<P, R>(
    name: &'static str,
    summary: &'static str,
    run: fn(&dyn Host, P) -> Result<R, RpcError>,
) -> Method
where
    P: DeserializeOwned + 'static,
    R: Serialize + 'static,
{
    build(name, summary, false, run)
}

/// As `method`, for one that changes something: a device with `read` access
/// is refused it.
pub fn write_method<P, R>(
    name: &'static str,
    summary: &'static str,
    run: fn(&dyn Host, P) -> Result<R, RpcError>,
) -> Method
where
    P: DeserializeOwned + 'static,
    R: Serialize + 'static,
{
    build(name, summary, true, run)
}

/// As `method`, for one that changes something only with some params:
/// `writes_when` says which, and a device with `read` access is refused those.
pub fn method_writing_when<P, R>(
    name: &'static str,
    summary: &'static str,
    writes_when: fn(&Value) -> bool,
    run: fn(&dyn Host, P) -> Result<R, RpcError>,
) -> Method
where
    P: DeserializeOwned + 'static,
    R: Serialize + 'static,
{
    Method {
        writes_when: Some(writes_when),
        ..build(name, summary, false, run)
    }
}

fn build<P, R>(
    name: &'static str,
    summary: &'static str,
    writes: bool,
    run: fn(&dyn Host, P) -> Result<R, RpcError>,
) -> Method
where
    P: DeserializeOwned + 'static,
    R: Serialize + 'static,
{
    Method {
        name,
        summary,
        writes,
        writes_when: None,
        handler: Box::new(move |host, params| {
            let params: P = serde_json::from_value(params)
                .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e.to_string()))?;
            let result = run(host, params)?;
            serde_json::to_value(result)
                .map_err(|e| RpcError::new(ErrorCode::Internal, e.to_string()))
        }),
    }
}

/// Params of a method that takes none: `{}` or absent, nothing else.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NoParams {}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MethodInfo {
    pub name: String,
    pub summary: String,
    /// Changes something: a device needs `full` access to call it.
    #[serde(default)]
    pub writes: bool,
}

const METHODS_LIST: &str = "runtime.methods";

pub struct Registry {
    methods: BTreeMap<&'static str, Method>,
}

impl Registry {
    /// Refuses a duplicate name, and the name `runtime.methods`, which the
    /// registry answers itself.
    pub fn new(methods: Vec<Method>) -> Result<Self, String> {
        let mut map = BTreeMap::new();
        for method in methods {
            if method.name == METHODS_LIST {
                return Err(format!("{METHODS_LIST} is answered by the registry itself"));
            }
            let name = method.name;
            if map.insert(name, method).is_some() {
                return Err(format!("duplicate method: {name}"));
            }
        }
        Ok(Self { methods: map })
    }

    pub fn list(&self) -> Vec<MethodInfo> {
        let mut all: Vec<MethodInfo> = self
            .methods
            .values()
            .map(|m| MethodInfo {
                name: m.name.to_string(),
                summary: m.summary.to_string(),
                writes: m.writes,
            })
            .collect();
        all.push(MethodInfo {
            name: METHODS_LIST.to_string(),
            summary: "Every method this Watchman serves, with a one-line summary.".to_string(),
            writes: false,
        });
        all.sort_by(|a, b| a.name.cmp(&b.name));
        all
    }

    pub fn call(&self, host: &dyn Host, name: &str, params: Value) -> Result<Value, RpcError> {
        if name == METHODS_LIST {
            let _: NoParams = serde_json::from_value(params)
                .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e.to_string()))?;
            return serde_json::to_value(self.list())
                .map_err(|e| RpcError::new(ErrorCode::Internal, e.to_string()));
        }
        let method = self
            .methods
            .get(name)
            .ok_or_else(|| RpcError::new(ErrorCode::MethodNotFound, format!("no method {name}")))?;
        (method.handler)(host, params)
    }

    /// Whether calling `name` with `params` changes something (an unknown
    /// name doesn't).
    pub fn writes(&self, name: &str, params: &Value) -> bool {
        self.methods
            .get(name)
            .is_some_and(|m| m.writes || m.writes_when.is_some_and(|writes| writes(params)))
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    token: String,
    method: String,
    #[serde(default)]
    params: Option<Value>,
}

/// The response for request `id`, carrying the runtime id so a client can tell
/// it is still talking to the Watchman it found.
pub fn response(id: &str, runtime_id: &str, outcome: Result<Value, RpcError>) -> Value {
    match outcome {
        Ok(result) => {
            json!({"id": id, "ok": true, "result": result, "meta": {"runtimeId": runtime_id}})
        }
        Err(error) => json!({
            "id": id,
            "ok": false,
            "error": {"code": error.code, "message": error.message},
            "meta": {"runtimeId": runtime_id},
        }),
    }
}

/// Compares in time that depends only on the lengths, so a caller can't find
/// the token a byte at a time.
pub fn same_token(given: &str, expected: &str) -> bool {
    let (a, b) = (given.as_bytes(), expected.as_bytes());
    if a.len() != b.len() || b.is_empty() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// One request line in, one response out. Never panics on input.
pub fn dispatch(
    line: &str,
    owner_token: Option<&str>,
    registry: &Registry,
    host: &dyn Host,
) -> Value {
    let runtime_id = host.runtime().runtime_id.clone();
    if line.len() > MAX_REQUEST_BYTES {
        let error = RpcError::new(
            ErrorCode::TooLarge,
            format!("a request is at most {MAX_REQUEST_BYTES} bytes"),
        );
        return response("", &runtime_id, Err(error));
    }
    let request: Request = match serde_json::from_str(line) {
        Ok(request) => request,
        Err(e) => {
            // The id, when the line has one, so the client can match the reply.
            let id = serde_json::from_str::<Value>(line)
                .ok()
                .and_then(|v| v.get("id").and_then(Value::as_str).map(str::to_string))
                .filter(|id| id.chars().count() <= MAX_ID_CHARS)
                .unwrap_or_default();
            return response(
                &id,
                &runtime_id,
                Err(RpcError::new(ErrorCode::InvalidRequest, e.to_string())),
            );
        }
    };
    if request.id.is_empty() || request.id.chars().count() > MAX_ID_CHARS {
        let error = RpcError::new(
            ErrorCode::InvalidRequest,
            format!("id must be 1 to {MAX_ID_CHARS} characters"),
        );
        return response("", &runtime_id, Err(error));
    }
    let Some(caller) = identify(&request.token, owner_token, host) else {
        let error = RpcError::new(ErrorCode::Unauthorized, "unknown or missing token");
        return response(&request.id, &runtime_id, Err(error));
    };
    let params = request.params.unwrap_or_else(|| json!({}));
    let outcome = call_as(&caller, &request.method, params, registry, host);
    response(&request.id, &runtime_id, outcome)
}

/// Runs `method` for a caller already known: what only the owner may do is
/// refused to a device, and what changes something to a device with `read`
/// access. Reached from [`dispatch`] (a caller known by its token) and from
/// `link_local.rs` (a phone known by its relay device id, `link_devices.rs`).
pub fn call_as(
    caller: &Caller,
    method: &str,
    params: Value,
    registry: &Registry,
    host: &dyn Host,
) -> Result<Value, RpcError> {
    if *caller != Caller::Owner && OWNER_ONLY.contains(&method) {
        return Err(RpcError::new(
            ErrorCode::Forbidden,
            format!("{method} is for the owner of this Watchman, not a device"),
        ));
    }
    let read_only = matches!(
        caller,
        Caller::Device {
            access: Access::Read,
            ..
        }
    );
    if read_only && registry.writes(method, &params) {
        return Err(RpcError::new(
            ErrorCode::Forbidden,
            format!("{method} changes something; this device was added with read access"),
        ));
    }
    registry.call(host, method, params)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) struct TestHost {
        pub info: RuntimeInfo,
        pub store: Option<SessionStore>,
        pub devices: std::sync::Arc<DeviceStore>,
        pub data_dir: std::path::PathBuf,
        /// `None` is the real default (`engine.rs` `default_origin`).
        pub engine_origin: Option<String>,
        /// The engine key the test's engine expects; `None` sends none.
        pub engine_key: Option<String>,
        pub link_devices: Option<std::sync::Arc<super::super::link_devices::LinkDeviceStore>>,
        /// Removes the data folder when the host is dropped, if a test made it.
        _data_dir: LazyDir,
    }

    /// A temp folder of a test host's own that is never made here: only a test that writes to the
    /// host's data folder makes it, and it goes when the host is dropped. A host some tests keep until
    /// the process ends (never dropped) then leaves nothing, where a folder made up front was left
    /// behind empty (29 of them in one run, 2026-11-15; the owner's rule: a test run leaves nothing
    /// in the temp folder).
    pub(crate) struct LazyDir(std::path::PathBuf);

    impl LazyDir {
        pub(crate) fn new(label: &str) -> Self {
            static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
            let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Self(std::env::temp_dir().join(format!("watchman-{label}-{}-{n}", std::process::id())))
        }

        pub(crate) fn path(&self) -> &std::path::Path {
            &self.0
        }
    }

    impl Drop for LazyDir {
        fn drop(&mut self) {
            if self.0.exists() {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
    }

    #[test]
    fn a_test_host_makes_no_folder_and_removes_the_one_a_test_makes() {
        let host = TestHost::new();
        let data = host.data_dir.clone();
        assert!(!data.exists(), "nothing is made for a host up front");
        std::fs::create_dir_all(data.join("chat")).unwrap();
        drop(host);
        assert!(!data.exists(), "what a test made goes with the host");
        let never_dropped = std::mem::ManuallyDrop::new(TestHost::new());
        assert!(
            !never_dropped.data_dir.exists(),
            "a host kept to the end leaves nothing"
        );
    }

    impl TestHost {
        pub(crate) fn new() -> Self {
            let data_dir = LazyDir::new("test-host");
            Self {
                info: RuntimeInfo {
                    runtime_id: "rt-test".into(),
                    pid: 1234,
                    version: "0.0.0-test".into(),
                    started_at: 1,
                },
                store: Some(SessionStore::open_in_memory().unwrap()),
                devices: std::sync::Arc::new(DeviceStore::in_memory()),
                // Not made until a test makes it, and removed with the host (`LazyDir`); a test
                // that launches a runtime sets the folder it launches it in.
                data_dir: data_dir.path().to_path_buf(),
                engine_origin: None,
                engine_key: None,
                link_devices: Some(std::sync::Arc::new(
                    super::super::link_devices::LinkDeviceStore::in_memory(),
                )),
                _data_dir: data_dir,
            }
        }
    }

    impl Host for TestHost {
        fn runtime(&self) -> &RuntimeInfo {
            &self.info
        }
        fn session_store(&self) -> Result<&SessionStore, RpcError> {
            self.store
                .as_ref()
                .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "no session store"))
        }
        fn devices(&self) -> &DeviceStore {
            &self.devices
        }
        fn data_dir(&self) -> &std::path::Path {
            &self.data_dir
        }
        fn engine_origin(&self) -> String {
            self.engine_origin
                .clone()
                .unwrap_or_else(super::super::engine::default_origin)
        }
        fn engine_key(&self) -> Option<String> {
            self.engine_key.clone()
        }
        fn link_devices(&self) -> Option<&super::super::link_devices::LinkDeviceStore> {
            self.link_devices.as_deref()
        }
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Echo {
        text: String,
    }

    fn registry() -> Registry {
        Registry::new(vec![method("test.echo", "Echoes text.", |_, p: Echo| {
            Ok(p.text)
        })])
        .unwrap()
    }

    fn call(line: &str) -> Value {
        dispatch(line, Some("secret"), &registry(), &TestHost::new())
    }

    #[test]
    fn refuses_a_duplicate_method_name() {
        let twice = vec![
            method("a.b", "", |_, _: NoParams| Ok(())),
            method("a.b", "", |_, _: NoParams| Ok(())),
        ];
        assert_eq!(Registry::new(twice).err().unwrap(), "duplicate method: a.b");
        let reserved = vec![method(METHODS_LIST, "", |_, _: NoParams| Ok(()))];
        assert!(Registry::new(reserved).is_err());
    }

    #[test]
    fn answers_with_the_result_and_the_runtime_id() {
        let reply =
            call(r#"{"id":"1","token":"secret","method":"test.echo","params":{"text":"hi"}}"#);
        assert_eq!(
            reply,
            json!({"id":"1","ok":true,"result":"hi","meta":{"runtimeId":"rt-test"}})
        );
    }

    #[test]
    fn a_device_reaches_what_its_access_allows_and_never_device_management() {
        let host = TestHost::new();
        let (_, device_token) = host.devices.add("phone", Access::Full).unwrap();
        let (_, viewer) = host.devices.add("tablet", Access::Read).unwrap();
        let registry = Registry::new(vec![
            method("test.echo", "", |_, p: Echo| Ok(p.text)),
            write_method("test.change", "", |_, _: NoParams| Ok("changed")),
            method("devices.list", "", |_, _: NoParams| Ok(())),
        ])
        .unwrap();
        let ask = |token: &str, method: &str, params: Value| {
            let line =
                json!({"id": "1", "token": token, "method": method, "params": params}).to_string();
            dispatch(&line, Some("secret"), &registry, &host)
        };
        let reply = ask(&device_token, "test.echo", json!({"text": "hi"}));
        assert_eq!(reply["result"], "hi");
        let reply = ask(&device_token, "devices.list", json!({}));
        assert_eq!(reply["error"]["code"], "forbidden");
        assert_eq!(ask("secret", "devices.list", json!({}))["ok"], true);
        // Writing takes full access: the owner and the phone, not the tablet,
        // which still reads.
        assert_eq!(ask("secret", "test.change", json!({}))["result"], "changed");
        assert_eq!(
            ask(&device_token, "test.change", json!({}))["result"],
            "changed"
        );
        let reply = ask(&viewer, "test.change", json!({}));
        assert_eq!(reply["error"]["code"], "forbidden", "{reply}");
        assert!(reply["error"]["message"]
            .as_str()
            .unwrap()
            .contains("read access"));
        assert_eq!(
            ask(&viewer, "test.echo", json!({"text": "hi"}))["result"],
            "hi"
        );
        let listed = registry.list();
        assert!(listed.iter().any(|m| m.name == "test.change" && m.writes));
        assert!(listed.iter().any(|m| m.name == "test.echo" && !m.writes));
        // Revoked: refused like any unknown token.
        let id = host.devices.list()[0].id.clone();
        host.devices.revoke(&id).unwrap();
        let reply = ask(&device_token, "test.echo", json!({"text": "hi"}));
        assert_eq!(reply["error"]["code"], "unauthorized");
    }

    #[test]
    fn refuses_a_wrong_token_without_running_the_method() {
        for token in ["", "secre", "secreT", "secret!"] {
            let line = json!({"id":"1","token":token,"method":"test.echo","params":{"text":"hi"}})
                .to_string();
            let reply = call(&line);
            assert_eq!(reply["ok"], false);
            assert_eq!(reply["error"]["code"], "unauthorized");
            assert!(reply.get("result").is_none());
        }
        assert!(!same_token("", ""), "an empty expected token admits no one");
    }

    #[test]
    fn says_which_part_of_the_request_is_wrong() {
        let cases = [
            ("not json", "invalid_request"),
            (r#"{"id":"1","token":"secret"}"#, "invalid_request"),
            (
                r#"{"id":"","token":"secret","method":"test.echo"}"#,
                "invalid_request",
            ),
            (
                r#"{"id":"1","token":"secret","method":"test.echo","extra":1}"#,
                "invalid_request",
            ),
            (
                r#"{"id":"1","token":"secret","method":"nope.nope"}"#,
                "method_not_found",
            ),
            (
                r#"{"id":"1","token":"secret","method":"test.echo"}"#,
                "invalid_params",
            ),
            (
                r#"{"id":"1","token":"secret","method":"test.echo","params":{"text":"a","more":1}}"#,
                "invalid_params",
            ),
            (
                r#"{"id":"1","token":"secret","method":"test.echo","params":{"text":5}}"#,
                "invalid_params",
            ),
        ];
        for (line, code) in cases {
            let reply = call(line);
            assert_eq!(reply["ok"], false, "{line}");
            assert_eq!(reply["error"]["code"], code, "{line}");
        }
        let long_id = "x".repeat(MAX_ID_CHARS + 1);
        let reply = call(&json!({"id":long_id,"token":"secret","method":"test.echo"}).to_string());
        assert_eq!(reply["error"]["code"], "invalid_request");
        // A malformed request still carries its id back when it had one.
        let reply = call(r#"{"id":"7","token":"secret","method":"test.echo","bad":true}"#);
        assert_eq!(reply["id"], "7");
    }

    #[test]
    fn refuses_an_oversized_request() {
        let line = "x".repeat(MAX_REQUEST_BYTES + 1);
        assert_eq!(call(&line)["error"]["code"], "too_large");
    }

    #[test]
    fn lists_every_method_including_itself() {
        let reply = call(r#"{"id":"1","token":"secret","method":"runtime.methods"}"#);
        let names: Vec<&str> = reply["result"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["runtime.methods", "test.echo"]);
        let reply =
            call(r#"{"id":"1","token":"secret","method":"runtime.methods","params":{"x":1}}"#);
        assert_eq!(reply["error"]["code"], "invalid_params");
    }
}
