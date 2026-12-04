// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The memory engine on this computer (Incord), reached by a device through
//! this runtime. The window calls the engine over HTTP at its own address
//! (`src/config/engineApi.ts` `ENGINE_ORIGIN`, every route in `ENGINE_API`);
//! on a phone that address is the phone itself, so the web client hands each
//! engine request here instead (`src/platform/web/engine.ts`), and this passes
//! it on to the engine and its answer back.
//!
//! Where it goes is fixed here, on loopback; a device names only the route,
//! and only the engine's own (`/v1/memory/…`, `/v1/owner/…`, and reads of
//! `/v1/orch/…` runs, which only the desktop drives). A plain read is
//! open to read access; anything that changes the engine, or a read that hands
//! out a secret (the owner's key, a team's sync key, invites), needs full
//! access (`changes_something`, asked by `rpc.rs` `dispatch`).
//!
//! The owner console's live stream (`/v1/owner/stream`, server-sent events) is
//! not a request: while a device listens on the `owner` topic,
//! `forward_owner_stream` holds one stream open and passes each event on. The
//! notification bus (`/v1/memory/notifications/sse`) comes the same way, as
//! the `notifications` topic (`forward_notifications`).
//!
//! Registered with the others in `runtime/mod.rs` `launch`.

use std::io::{BufRead, BufReader, Read};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::events::Hub;
use super::rpc::{method_writing_when, ErrorCode, Host, Method, RpcError};

/// The routes a device may reach: the engine's own, nothing else it serves.
const ROUTES: &[&str] = &["/v1/memory/", "/v1/owner/", ORCH];
/// The Orchestrator's runs. A device may only read them: the desktop runs
/// every orchestration (its own route calls, `orch_runs.rs`), and polling a
/// run's intents would claim the run for the device (it renews the run's
/// lease for whoever polls), so that read is refused too.
const ORCH: &str = "/v1/orch/";
/// The owner console's live stream, carried as the `owner` topic instead.
const STREAM: &str = "/v1/owner/stream";
/// Path parts that name a secret, so reading them needs full access.
const SECRETS: &[&str] = &[
    "key",
    "keys",
    "token",
    "tokens",
    "secret",
    "secrets",
    "credentials",
    "invites",
    "owner-invites",
];
const METHODS: &[&str] = &["GET", "POST", "PUT", "PATCH", "DELETE"];
/// The longest answer passed on; a graph export is the largest the window asks.
const MAX_BODY: u64 = 32 * 1024 * 1024;
/// Long enough for a transcription or a graph export, short enough that a
/// stuck engine frees the connection.
const TIMEOUT: Duration = Duration::from_secs(120);

/// The app event, on the `owner` topic (`events.rs`), carrying one event of
/// the owner console's stream.
pub const OWNER_STREAM_EVENT: &str = "engine-owner-stream";
const OWNER_TOPIC: &str = "owner";
/// The engine's notification bus, carried as the `notifications` topic.
const NOTIFICATIONS: &str = "/v1/memory/notifications/sse";
/// The app event, on the `notifications` topic, carrying one notification.
pub const NOTIFICATIONS_EVENT: &str = "engine-notifications";
const NOTIFICATIONS_TOPIC: &str = "notifications";

pub fn all() -> Vec<Method> {
    vec![method_writing_when(
        "engine.request",
        "Pass {method, path, contentType?, bodyBase64?} to the memory engine on this computer: {status, contentType, bodyBase64}. A GET reads; anything else, or a read of a key or invite, needs full access.",
        changes_something,
        engine_request,
    )]
}

/// The engine's origin: `WATCHMAN_ENGINE_ORIGIN` when it is a loopback http
/// address, else the address in `memory-engine.json`
/// (`memory_engine::origin`), the engine Watchman ships and starts. Read by
/// `Host::engine_origin`.
pub fn default_origin() -> String {
    std::env::var("WATCHMAN_ENGINE_ORIGIN")
        .ok()
        .and_then(|origin| loopback(&origin))
        .unwrap_or_else(crate::memory_engine::origin)
}

/// The variable naming the file that holds the engine's key.
pub const KEY_FILE_ENV: &str = "WATCHMAN_ENGINE_KEY_FILE";

/// The key the memory engine wants on every request, when it wants one: a
/// cloud box's engine does (`Authorization: Bearer <key>`), a desktop's does
/// not. Read once from the file `WATCHMAN_ENGINE_KEY_FILE` names, holding only
/// the key; with no such variable none is sent, exactly as before. Read by
/// `Host::engine_key` (`engine_request`), `forward_owner_stream` /
/// `forward_notifications`, and `link_local.rs` (its `/v1/link/local` socket
/// and `engine_link`).
pub fn engine_key() -> Option<&'static str> {
    static KEY: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    KEY.get_or_init(|| {
        let path = std::env::var_os(KEY_FILE_ENV)?;
        read_key(std::path::Path::new(&path))
            .map_err(|why| eprintln!("[runtime] {KEY_FILE_ENV}: {why}; the engine gets no key"))
            .ok()
    })
    .as_deref()
}

/// The key in `path`, trimmed. An empty file, or one with anything that can't
/// go in a header line, is refused rather than sent.
fn read_key(path: &std::path::Path) -> Result<String, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("couldn't read {}: {e}", path.display()))?;
    let key = text.trim();
    if key.is_empty() {
        return Err(format!("{} is empty", path.display()));
    }
    if !key.chars().all(|c| c.is_ascii_graphic()) {
        return Err(format!("{} holds more than one key", path.display()));
    }
    Ok(key.to_string())
}

/// `Authorization: Bearer <key>` on a request to the engine, when there is a key.
/// Also used by the engine's health check (`memory_engine/mod.rs` `healthy`).
pub(crate) fn with_key(request: ureq::Request, key: Option<&str>) -> ureq::Request {
    match key {
        Some(key) => request.set("Authorization", &format!("Bearer {key}")),
        None => request,
    }
}

/// `origin` as `http://host:port` when it is loopback http, else `None`.
fn loopback(origin: &str) -> Option<String> {
    let parsed = url::Url::parse(origin).ok()?;
    let local = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    (parsed.scheme() == "http" && local && matches!(parsed.path(), "" | "/"))
        .then(|| parsed.origin().ascii_serialization())
}

/// Whether these `engine.request` params change something or read a secret.
/// Anything it can't read as a plain request counts as a change, so a
/// read-only device is refused before the method looks at it.
fn changes_something(params: &Value) -> bool {
    let method = params.get("method").and_then(Value::as_str);
    let path = params.get("path").and_then(Value::as_str);
    match (method, path) {
        (Some(method), Some(path)) => !method.eq_ignore_ascii_case("GET") || names_a_secret(path),
        _ => true,
    }
}

fn names_a_secret(path: &str) -> bool {
    let path = path.split(['?', '#']).next().unwrap_or_default();
    path.split('/')
        .any(|part| SECRETS.contains(&part.to_ascii_lowercase().as_str()))
}

/// `path` when it is one of the engine's own routes, written plainly: no
/// other host (`//`), no climbing out (`..`, also percent-encoded), nothing
/// that isn't a printable URL character.
fn engine_route(path: &str) -> Result<&str, RpcError> {
    let invalid = |why: &str| RpcError::new(ErrorCode::InvalidParams, format!("{path:?}: {why}"));
    if path.len() > 4096 || !path.chars().all(|c| c.is_ascii_graphic()) {
        return Err(invalid("not a route"));
    }
    if !ROUTES.iter().any(|route| path.starts_with(route)) {
        return Err(invalid("not a memory engine route"));
    }
    let route = path.split('?').next().unwrap_or_default();
    let lower = route.to_ascii_lowercase();
    if route.contains("//")
        || route.contains('\\')
        || route.contains('#')
        || route.split('/').any(|part| part == "." || part == "..")
        || lower.contains("%2e")
        || lower.contains("%2f")
        || lower.contains("%5c")
    {
        return Err(invalid("not a plain route"));
    }
    if route == STREAM {
        return Err(invalid(
            "the live stream comes as the owner topic (events.subscribe)",
        ));
    }
    if route == NOTIFICATIONS {
        return Err(invalid(
            "notifications come as the notifications topic (events.subscribe)",
        ));
    }
    Ok(path)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    method: String,
    path: String,
    content_type: Option<String>,
    body_base64: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Reply {
    status: u16,
    content_type: String,
    body_base64: String,
}

fn engine_request(host: &dyn Host, request: Request) -> Result<Reply, RpcError> {
    let method = request.method.to_ascii_uppercase();
    if !METHODS.contains(&method.as_str()) {
        return Err(RpcError::new(
            ErrorCode::InvalidParams,
            format!("{method} is not a method the engine takes"),
        ));
    }
    let path = engine_route(&request.path)?;
    if path.starts_with(ORCH) {
        let route = path.split('?').next().unwrap_or_default();
        if method != "GET" || route.ends_with("/intents") {
            return Err(RpcError::new(
                ErrorCode::InvalidParams,
                format!("{path:?}: a device reads an orchestration run; the desktop runs it"),
            ));
        }
    }
    let body = request
        .body_base64
        .map(|body| base64::engine::general_purpose::STANDARD.decode(body))
        .transpose()
        .map_err(|e| RpcError::new(ErrorCode::InvalidParams, format!("bodyBase64: {e}")))?;
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(5))
        .timeout(TIMEOUT)
        .redirects(0)
        .build();
    let key = host.engine_key();
    let mut call = with_key(
        agent.request(&method, &format!("{}{path}", host.engine_origin())),
        key.as_deref(),
    );
    if let Some(content_type) = request.content_type.as_deref() {
        if content_type.len() > 200 || content_type.chars().any(|c| c.is_ascii_control()) {
            return Err(RpcError::new(
                ErrorCode::InvalidParams,
                "contentType is not a media type",
            ));
        }
        call = call.set("Content-Type", content_type);
    }
    let answer = match body {
        Some(body) => call.send_bytes(&body),
        None => call.call(),
    };
    let response = match answer {
        Ok(response) | Err(ureq::Error::Status(_, response)) => response,
        Err(error) => {
            return Err(RpcError::new(
                ErrorCode::Unavailable,
                format!("the memory engine on this computer isn't answering ({error})"),
            ))
        }
    };
    let status = response.status();
    let content_type = response.content_type().to_string();
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(MAX_BODY + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| {
            RpcError::new(
                ErrorCode::Unavailable,
                format!("reading the engine's answer: {e}"),
            )
        })?;
    if bytes.len() as u64 > MAX_BODY {
        return Err(RpcError::new(
            ErrorCode::TooLarge,
            format!("the engine's answer is over {} MB", MAX_BODY / 1024 / 1024),
        ));
    }
    Ok(Reply {
        status,
        content_type,
        body_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

/// One of the engine's live streams a device listens to as a topic.
struct Stream {
    path: &'static str,
    topic: &'static str,
    event: &'static str,
}

/// Holds the owner console's stream open while a device listens on the
/// `owner` topic, and passes each event on as `OWNER_STREAM_EVENT`. Started
/// once with the runtime (`runtime/mod.rs` `start`).
pub fn forward_owner_stream(hub: Arc<Hub>, origin: String) {
    forward(
        hub,
        origin,
        Stream {
            path: STREAM,
            topic: OWNER_TOPIC,
            event: OWNER_STREAM_EVENT,
        },
    );
}

/// As `forward_owner_stream`, for the engine's notification bus (the
/// proxy's replies, job failures; `src/config/engineApi.ts`
/// `ENGINE_API.owner.notifications`) on the `notifications` topic, as
/// `NOTIFICATIONS_EVENT`. The phone's notification cards read it
/// (`IncordCardToasts.tsx`, through `src/platform/web/engine.ts`).
pub fn forward_notifications(hub: Arc<Hub>, origin: String) {
    forward(
        hub,
        origin,
        Stream {
            path: NOTIFICATIONS,
            topic: NOTIFICATIONS_TOPIC,
            event: NOTIFICATIONS_EVENT,
        },
    );
}

/// With no listener it opens nothing; when the stream drops it waits a
/// little and opens it again.
fn forward(hub: Arc<Hub>, origin: String, stream: Stream) {
    std::thread::spawn(move || loop {
        if !hub.has_subscribers(stream.topic) {
            std::thread::sleep(Duration::from_secs(1));
            continue;
        }
        if stream_once(&hub, &origin, &stream).is_err() {
            std::thread::sleep(Duration::from_secs(5));
        }
    });
}

/// One open stream, until it ends, fails, or nobody listens any more (seen
/// at the next line; the engine sends a keep-alive comment between events).
fn stream_once(hub: &Hub, origin: &str, stream: &Stream) -> Result<(), String> {
    let request = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(5))
        .timeout_read(Duration::from_secs(60))
        .build()
        .get(&format!("{origin}{}", stream.path))
        .set("Accept", "text/event-stream");
    let response = with_key(request, engine_key())
        .call()
        .map_err(|e| e.to_string())?;
    let mut event = SseEvent::default();
    for line in BufReader::new(response.into_reader()).lines() {
        let line = line.map_err(|e| e.to_string())?;
        if !hub.has_subscribers(stream.topic) {
            return Ok(());
        }
        if let Some(complete) = event.feed(&line) {
            hub.publish(stream.event, complete);
        }
    }
    Ok(())
}

/// One server-sent event being read, line by line.
#[derive(Default)]
struct SseEvent {
    event: Option<String>,
    data: Vec<String>,
    id: Option<String>,
}

impl SseEvent {
    /// Takes one line; a blank line ends the event and returns it as
    /// `{event, data, id}` (`event` "message" when unnamed), as the
    /// browser's EventSource would hand it over.
    fn feed(&mut self, line: &str) -> Option<Value> {
        if line.is_empty() {
            if self.data.is_empty() {
                self.event = None;
                return None;
            }
            let done = std::mem::take(self);
            return Some(json!({
                "event": done.event.unwrap_or_else(|| "message".into()),
                "data": done.data.join("\n"),
                "id": done.id,
            }));
        }
        if line.starts_with(':') {
            return None;
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" => self.event = Some(value.to_string()),
            "data" => self.data.push(value.to_string()),
            "id" => self.id = Some(value.to_string()),
            _ => {}
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::rpc::tests::TestHost;
    use crate::runtime::rpc::Registry;
    use std::io::Write;
    use std::net::TcpListener;

    /// A one-request engine on loopback: answers `status` with `body` and
    /// sends back what it was asked, as text.
    fn engine(status: u16, body: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let served = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut asked = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                let n = stream.read(&mut chunk).unwrap_or(0);
                asked.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&asked);
                if let Some(head) = text.find("\r\n\r\n") {
                    let length = text[..head]
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                        })
                        .unwrap_or(0);
                    if asked.len() >= head + 4 + length {
                        break;
                    }
                }
                if n == 0 {
                    break;
                }
            }
            write!(
                stream,
                "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            String::from_utf8_lossy(&asked).to_string()
        });
        (origin, served)
    }

    fn call(host: &TestHost, params: Value) -> Result<Value, RpcError> {
        Registry::new(all())
            .unwrap()
            .call(host, "engine.request", params)
    }

    fn body(reply: &Value) -> String {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(reply["bodyBase64"].as_str().unwrap())
            .unwrap();
        String::from_utf8(bytes).unwrap()
    }

    #[test]
    fn passes_a_request_to_the_engine_and_its_answer_back() {
        let (origin, served) = engine(200, r#"{"rules":[]}"#);
        let mut host = TestHost::new();
        host.engine_origin = Some(origin);
        let reply = call(
            &host,
            json!({ "method": "GET", "path": "/v1/memory/rules/manage?top_k=3" }),
        )
        .unwrap();
        assert_eq!(reply["status"], 200);
        assert_eq!(reply["contentType"], "application/json");
        assert_eq!(body(&reply), r#"{"rules":[]}"#);
        let asked = served.join().unwrap();
        assert!(
            asked.starts_with("GET /v1/memory/rules/manage?top_k=3 HTTP/1.1"),
            "{asked}"
        );
    }

    #[test]
    fn sends_the_box_key_when_there_is_one_and_none_on_a_desktop() {
        let (origin, served) = engine(200, "{}");
        let mut host = TestHost::new();
        host.engine_origin = Some(origin);
        host.engine_key = Some("box-key-123".into());
        call(&host, json!({ "method": "GET", "path": "/v1/owner/feed" })).unwrap();
        let asked = served.join().unwrap().to_ascii_lowercase();
        assert!(
            asked.contains("authorization: bearer box-key-123\r\n"),
            "{asked}"
        );

        let (origin, served) = engine(200, "{}");
        let mut desktop = TestHost::new();
        desktop.engine_origin = Some(origin);
        call(
            &desktop,
            json!({ "method": "GET", "path": "/v1/owner/feed" }),
        )
        .unwrap();
        let asked = served.join().unwrap().to_ascii_lowercase();
        assert!(!asked.contains("authorization"), "{asked}");
    }

    #[test]
    fn reads_only_a_key_from_the_key_file() {
        let dir = std::env::temp_dir().join(format!("wm-engine-key-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("runtime.key");
        std::fs::write(&file, "  box-key-123\n").unwrap();
        assert_eq!(read_key(&file).unwrap(), "box-key-123");
        std::fs::write(&file, "\n \n").unwrap();
        assert!(read_key(&file).unwrap_err().contains("empty"));
        // A file holding more than a key (an env file, say) is not sent as one.
        std::fs::write(&file, "MEMORY_BOX_OWNER_KEY=a\nOTHER=b\n").unwrap();
        assert!(read_key(&file).is_err());
        assert!(read_key(&dir.join("missing.key")).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn sends_a_body_and_hands_back_the_engines_refusal_as_its_status() {
        let (origin, served) = engine(409, r#"{"error":"taken"}"#);
        let mut host = TestHost::new();
        host.engine_origin = Some(origin);
        let sent = base64::engine::general_purpose::STANDARD.encode(r#"{"name":"Ops"}"#);
        let reply = call(
            &host,
            json!({
                "method": "POST",
                "path": "/v1/memory/registry/spaces",
                "contentType": "application/json",
                "bodyBase64": sent,
            }),
        )
        .unwrap();
        assert_eq!(reply["status"], 409);
        assert_eq!(body(&reply), r#"{"error":"taken"}"#);
        let asked = served.join().unwrap();
        assert!(
            asked.starts_with("POST /v1/memory/registry/spaces"),
            "{asked}"
        );
        assert!(asked.ends_with(r#"{"name":"Ops"}"#), "{asked}");
    }

    #[test]
    fn reaches_only_the_engines_own_routes() {
        let host = TestHost::new();
        for path in [
            "/v1/sessions",
            "//evil.example/v1/memory/x",
            "/v1/memory/../owner/key",
            "/v1/memory/%2e%2e/x",
            "/v1/memory/a%2Fb",
            "/v1/memory/a b",
            "http://127.0.0.1:9180/v1/memory/health",
            STREAM,
        ] {
            let error = call(&host, json!({ "method": "GET", "path": path })).unwrap_err();
            assert_eq!(error.code, ErrorCode::InvalidParams, "{path}");
        }
        let error = call(
            &host,
            json!({ "method": "TRACE", "path": "/v1/memory/health" }),
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidParams);
        // An orchestration run is read, never driven, from a device.
        for (method, path) in [
            ("POST", "/v1/orch/proposals"),
            ("POST", "/v1/orch/runs/r1/actions"),
            ("POST", "/v1/orch/runs/r1/stop"),
            ("DELETE", "/v1/orch/runs/r1?cwd=%2Frepo"),
            ("GET", "/v1/orch/runs/r1/intents?cwd=%2Frepo&host_id=phone"),
        ] {
            let error = call(&host, json!({ "method": method, "path": path })).unwrap_err();
            assert_eq!(error.code, ErrorCode::InvalidParams, "{method} {path}");
        }
        // An engine that isn't there is said so, not a crash.
        let mut host = TestHost::new();
        host.engine_origin = Some("http://127.0.0.1:9".into());
        let error = call(
            &host,
            json!({ "method": "GET", "path": "/v1/memory/health" }),
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::Unavailable);
    }

    #[test]
    fn reads_an_orchestration_run() {
        let (origin, served) = engine(200, r#"{"run":{"runId":"r1"},"rev":3}"#);
        let mut host = TestHost::new();
        host.engine_origin = Some(origin);
        let reply = call(
            &host,
            json!({ "method": "GET", "path": "/v1/orch/runs/r1?cwd=%2Frepo" }),
        )
        .unwrap();
        assert_eq!(reply["status"], 200);
        assert_eq!(body(&reply), r#"{"run":{"runId":"r1"},"rev":3}"#);
        assert!(served
            .join()
            .unwrap()
            .starts_with("GET /v1/orch/runs/r1?cwd=%2Frepo HTTP/1.1"));
    }

    #[test]
    fn a_read_is_open_to_read_access_and_a_change_or_a_secret_is_not() {
        let reads = [
            json!({ "method": "GET", "path": "/v1/memory/rules/manage" }),
            json!({ "method": "get", "path": "/v1/owner/feed" }),
            json!({ "method": "GET", "path": "/v1/memory/handoff?cwd=%2Fkey" }),
        ];
        for params in reads {
            assert!(!changes_something(&params), "{params}");
        }
        let changes = [
            json!({ "method": "POST", "path": "/v1/memory/rules" }),
            json!({ "method": "DELETE", "path": "/v1/memory/conversations/c1" }),
            json!({ "method": "GET", "path": "/v1/owner/key" }),
            json!({ "method": "GET", "path": "/v1/memory/teams/t1/invites" }),
            json!({ "method": "GET", "path": "/v1/memory/p2p/bindings/t1/KEY" }),
            json!({ "path": "/v1/memory/health" }),
            json!({ "method": "GET" }),
        ];
        for params in changes {
            assert!(changes_something(&params), "{params}");
        }
    }

    #[test]
    fn a_read_only_device_reads_the_engine_and_changes_nothing() {
        use crate::runtime::devices::Access;
        use crate::runtime::rpc::dispatch;
        let mut host = TestHost::new();
        // Nothing listens there: a call let through is told the engine is away.
        host.engine_origin = Some("http://127.0.0.1:9".into());
        let (_, viewer) = host.devices.add("tablet", Access::Read).unwrap();
        let (_, phone) = host.devices.add("phone", Access::Full).unwrap();
        let registry = Registry::new(all()).unwrap();
        let ask = |token: &str, params: Value| {
            let line =
                json!({"id": "1", "token": token, "method": "engine.request", "params": params})
                    .to_string();
            dispatch(&line, Some("secret"), &registry, &host)
        };
        let read = json!({ "method": "GET", "path": "/v1/memory/rules/manage" });
        assert_eq!(ask(&viewer, read)["error"]["code"], "unavailable");
        for refused in [
            json!({ "method": "POST", "path": "/v1/memory/rules" }),
            json!({ "method": "DELETE", "path": "/v1/memory/conversations/c1" }),
            json!({ "method": "GET", "path": "/v1/owner/key" }),
        ] {
            let reply = ask(&viewer, refused.clone());
            assert_eq!(reply["error"]["code"], "forbidden", "{refused}: {reply}");
            // Full access is let through to the engine.
            assert_eq!(ask(&phone, refused)["error"]["code"], "unavailable");
        }
    }

    #[test]
    fn reads_the_owner_stream_as_the_browser_does() {
        let mut event = SseEvent::default();
        let lines = [
            ": keep-alive",
            "",
            "event: card",
            "id: 7",
            "data: {\"a\":1}",
            "data: more",
            "",
            "data: plain",
            "",
        ];
        let events: Vec<Value> = lines.iter().filter_map(|line| event.feed(line)).collect();
        assert_eq!(
            events,
            [
                json!({ "event": "card", "data": "{\"a\":1}\nmore", "id": "7" }),
                json!({ "event": "message", "data": "plain", "id": null }),
            ]
        );
    }

    #[test]
    fn passes_the_notification_bus_on_to_its_listeners() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let served = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut asked = [0u8; 2048];
            let n = stream.read(&mut asked).unwrap_or(0);
            let body = "event: notification\ndata: {\"kind\":\"proxy_reply\",\"id\":\"n1\"}\n\n";
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            String::from_utf8_lossy(&asked[..n]).to_string()
        });
        let hub = Hub::default();
        let (_, rx) = hub.subscribe(vec![NOTIFICATIONS_TOPIC.into()]).unwrap();
        let stream = Stream {
            path: NOTIFICATIONS,
            topic: NOTIFICATIONS_TOPIC,
            event: NOTIFICATIONS_EVENT,
        };
        stream_once(&hub, &origin, &stream).unwrap();
        assert!(served
            .join()
            .unwrap()
            .starts_with(&format!("GET {NOTIFICATIONS} ")));
        let got: Vec<Value> = rx.try_iter().collect();
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0]["event"], NOTIFICATIONS_EVENT);
        assert_eq!(got[0]["topic"], "notifications");
        assert_eq!(got[0]["payload"]["event"], "notification");
        assert_eq!(
            got[0]["payload"]["data"],
            "{\"kind\":\"proxy_reply\",\"id\":\"n1\"}"
        );
    }

    #[test]
    fn the_notification_bus_is_a_topic_not_a_request() {
        let host = TestHost::new();
        let error = call(&host, json!({ "method": "GET", "path": NOTIFICATIONS })).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidParams);
        assert!(
            error.message.contains("notifications topic"),
            "{}",
            error.message
        );
    }

    #[test]
    fn takes_only_a_loopback_engine_address() {
        assert_eq!(
            loopback("http://127.0.0.1:9180").as_deref(),
            Some("http://127.0.0.1:9180")
        );
        assert_eq!(
            loopback("http://localhost:9180/").as_deref(),
            Some("http://localhost:9180")
        );
        assert_eq!(loopback("http://192.168.1.4:9180"), None);
        assert_eq!(loopback("https://127.0.0.1:9180"), None);
        assert_eq!(loopback("http://127.0.0.1:9180/v1"), None);
    }
}
