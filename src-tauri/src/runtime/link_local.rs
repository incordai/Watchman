// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Watchman's end of the phone link: the memory engine on this computer holds
//! the link to the relay (`Inmem` link client, plan
//! `docs/phone-link-relay-plan.md` in the Chat repo) and hands the phone's
//! requests for the desktop to Watchman over a loopback WebSocket,
//! `ws://127.0.0.1:{engine}/v1/link/local`, in plaintext (the seal ends in the
//! engine):
//!
//!   → {"t":"hello","role":"desktop"}                       first frame
//!   ← {"t":"req","sid","device":{"id","name"},"id","method","params"}
//!   → {"t":"res","sid","id","ok":true,"result"} | {"t":"res","sid","id","ok":false,"error":{code,message}}
//!   → {"t":"event","sid","sub","event","payload"}          a subscription's event
//!   ← {"t":"close","sid"}                                  the phone's session ended
//!
//! A request runs through the same registry and checks as every other way in
//! (`rpc.rs` call_as), as the phone the relay names: what it may do is the
//! owner's choice in `link_devices.rs`, and a phone not listed there is
//! refused. Subscriptions (`events.rs`) are kept per session, at most
//! `MAX_PER_SESSION` each and `MAX_SUBSCRIPTIONS` in all, and end with the
//! session, with the phone's access, or with the connection.
//!
//! Started by `mod.rs` start; the phone's side of these frames is
//! `src/platform/link/linkSocket.ts`. Siblings that serve the same registry:
//! `ws.rs` (WebSocket, by token) and `server.rs` (the CLI's loopback line).

use std::collections::VecDeque;
use std::io::ErrorKind;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tungstenite::protocol::WebSocketConfig;
use tungstenite::{HandshakeError, Message};

use super::devices::Access;
use super::link_devices::LinkDeviceStore;
use super::rpc::{call_as, Caller, ErrorCode, RpcError, MAX_ID_CHARS, MAX_REQUEST_BYTES};
use super::server::Shared;

/// The engine's route for Watchman (`Inmem`, loopback only).
pub const PATH: &str = "/v1/link/local";
/// Requests running at once; more are answered `busy`.
const MAX_IN_FLIGHT: usize = 16;
/// Subscriptions one phone session may hold, and all sessions together.
const MAX_PER_SESSION: usize = 8;
const MAX_SUBSCRIPTIONS: usize = 64;
/// Events passed on per subscription per poll, as `ws.rs` does.
const EVENTS_PER_POLL: usize = 256;
const POLL: Duration = Duration::from_millis(50);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// Waits between connection attempts: the engine may be starting, restarting,
/// or an older one without the link.
const RETRY_MIN: Duration = Duration::from_secs(2);
const RETRY_MAX: Duration = Duration::from_secs(60);
const MAX_SID_CHARS: usize = 128;
const NOT_ALLOWED: &str = "This phone isn't allowed on this computer yet. Allow it in Watchman on the computer, in Settings › Phones & devices.";

/// What Settings shows about Watchman's side of the link.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkLocalStatus {
    /// Connected to the engine's `PATH`.
    pub connected: bool,
    /// Why the last attempt or connection ended, if it did.
    pub last_error: Option<String>,
}

pub struct LinkLocal {
    stopped: AtomicBool,
    status: Mutex<LinkLocalStatus>,
}

impl LinkLocal {
    /// Connects to the engine at `engine_origin` (`http://127.0.0.1:port`) on a
    /// thread of its own, and keeps reconnecting until `stop`.
    pub fn start(
        shared: Arc<Shared>,
        devices: Arc<LinkDeviceStore>,
        engine_origin: String,
    ) -> Arc<Self> {
        let link = Arc::new(Self {
            stopped: AtomicBool::new(false),
            status: Mutex::new(LinkLocalStatus::default()),
        });
        let running = link.clone();
        thread::spawn(move || running.run(&shared, &devices, &engine_origin));
        link
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
    }

    pub fn status(&self) -> LinkLocalStatus {
        self.status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn set_status(&self, connected: bool, last_error: Option<String>) {
        *self.status.lock().unwrap_or_else(|e| e.into_inner()) = LinkLocalStatus {
            connected,
            last_error,
        };
    }

    fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    fn run(&self, shared: &Arc<Shared>, devices: &Arc<LinkDeviceStore>, engine_origin: &str) {
        let Some(url) = socket_url(engine_origin) else {
            self.set_status(
                false,
                Some(format!(
                    "{engine_origin} is not the engine's loopback address"
                )),
            );
            return;
        };
        let mut wait = RETRY_MIN;
        while !self.is_stopped() {
            match connect(&url, super::engine::engine_key()) {
                Ok(socket) => {
                    self.set_status(true, None);
                    wait = RETRY_MIN;
                    let ended =
                        Connection::new(socket, shared.clone(), devices.clone()).serve(self);
                    self.set_status(false, Some(ended));
                }
                Err(why) => self.set_status(false, Some(why)),
            }
            let until = Instant::now() + wait;
            while !self.is_stopped() && Instant::now() < until {
                thread::sleep(POLL);
            }
            wait = (wait * 2).min(RETRY_MAX);
        }
    }
}

/// `ws://host:port/v1/link/local` for the engine's `http://` loopback origin.
fn socket_url(engine_origin: &str) -> Option<String> {
    let mut url = url::Url::parse(engine_origin).ok()?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "http" || !local {
        return None;
    }
    url.set_scheme("ws").ok()?;
    url.set_path(PATH);
    Some(url.to_string())
}

type Socket = tungstenite::WebSocket<TcpStream>;

/// Opens the `/v1/link/local` socket, with `Authorization: Bearer <key>` on
/// its handshake when the engine wants a key (a cloud box's; `engine.rs`
/// `engine_key`).
fn connect(url: &str, key: Option<&str>) -> Result<Socket, String> {
    use tungstenite::client::IntoClientRequest;
    let parsed = url::Url::parse(url).map_err(|e| e.to_string())?;
    let mut request = url
        .into_client_request()
        .map_err(|e| format!("{url} is not a socket address: {e}"))?;
    if let Some(key) = key {
        let value = tungstenite::http::HeaderValue::from_str(&format!("Bearer {key}"))
            .map_err(|_| "the engine key can't go in a header".to_string())?;
        request.headers_mut().insert("Authorization", value);
    }
    let addr = parsed
        .socket_addrs(|| None)
        .ok()
        .and_then(|addrs| addrs.into_iter().next())
        .ok_or_else(|| format!("couldn't resolve {url}"))?;
    let stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)
        .map_err(|e| format!("the memory engine isn't answering ({e})"))?;
    let _ = stream.set_read_timeout(Some(CONNECT_TIMEOUT));
    let _ = stream.set_write_timeout(Some(WRITE_TIMEOUT));
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_REQUEST_BYTES))
        .max_frame_size(Some(MAX_REQUEST_BYTES));
    match tungstenite::client::client_with_config(request, stream, Some(config)) {
        Ok((socket, _)) => {
            let _ = socket.get_ref().set_read_timeout(Some(POLL));
            Ok(socket)
        }
        Err(HandshakeError::Failure(tungstenite::Error::Http(response)))
            if response.status() == 404 =>
        {
            Err("this memory engine has no phone link yet; update it".to_string())
        }
        Err(e) => Err(format!(
            "couldn't open the phone link to the memory engine: {e}"
        )),
    }
}

/// The phone as the relay names it; its name is the engine's to show.
#[derive(Deserialize)]
struct Device {
    id: String,
}

#[derive(Deserialize)]
struct Request {
    sid: String,
    id: String,
    device: Device,
    method: String,
    #[serde(default)]
    params: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Subscribe {
    topics: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Unsubscribe {
    subscription: String,
}

struct Subscription {
    sid: String,
    device: String,
    id: String,
    rx: Receiver<Value>,
}

struct Connection {
    socket: Socket,
    shared: Arc<Shared>,
    devices: Arc<LinkDeviceStore>,
    subscriptions: VecDeque<Subscription>,
    in_flight: Arc<AtomicUsize>,
    answers: (Sender<Value>, Receiver<Value>),
}

fn res(sid: &str, id: &str, outcome: Result<Value, RpcError>) -> Value {
    match outcome {
        Ok(result) => json!({"t": "res", "sid": sid, "id": id, "ok": true, "result": result}),
        Err(error) => json!({
            "t": "res", "sid": sid, "id": id, "ok": false,
            "error": {"code": error.code, "message": error.message},
        }),
    }
}

impl Connection {
    fn new(socket: Socket, shared: Arc<Shared>, devices: Arc<LinkDeviceStore>) -> Self {
        Self {
            socket,
            shared,
            devices,
            subscriptions: VecDeque::new(),
            in_flight: Arc::new(AtomicUsize::new(0)),
            answers: mpsc::channel(),
        }
    }

    fn send(&mut self, frame: &Value) -> Result<(), String> {
        self.socket
            .send(Message::Text(frame.to_string().into()))
            .map_err(|e| format!("the link to the memory engine dropped: {e}"))
    }

    /// Serves until the connection ends; says why.
    fn serve(mut self, link: &LinkLocal) -> String {
        let ended = self.serve_inner(link);
        for subscription in &self.subscriptions {
            self.shared.events.unsubscribe(&subscription.id);
        }
        ended
    }

    fn serve_inner(&mut self, link: &LinkLocal) -> String {
        if let Err(why) = self.send(&json!({"t": "hello", "role": "desktop"})) {
            return why;
        }
        loop {
            if link.is_stopped() {
                let _ = self.socket.close(None);
                let _ = self.socket.flush();
                return "stopped".to_string();
            }
            match self.socket.read() {
                Ok(Message::Text(text)) => {
                    if let Some(reply) = self.frame(text.as_str()) {
                        if let Err(why) = self.send(&reply) {
                            return why;
                        }
                    }
                }
                Ok(Message::Close(_)) => {
                    return "the memory engine closed the phone link".to_string()
                }
                Ok(_) => {}
                Err(tungstenite::Error::Io(e))
                    if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
                Err(e) => return format!("the link to the memory engine dropped: {e}"),
            }
            while let Ok(answer) = self.answers.1.try_recv() {
                if let Err(why) = self.send(&answer) {
                    return why;
                }
            }
            if let Err(why) = self.deliver() {
                return why;
            }
        }
    }

    /// One frame from the engine; the answer to send at once, if any.
    fn frame(&mut self, text: &str) -> Option<Value> {
        let frame: Value = serde_json::from_str(text).ok()?;
        match frame.get("t").and_then(Value::as_str) {
            Some("req") => self.request(frame),
            Some("close") => {
                if let Some(sid) = frame.get("sid").and_then(Value::as_str) {
                    self.end_session(sid);
                }
                None
            }
            _ => None,
        }
    }

    fn request(&mut self, frame: Value) -> Option<Value> {
        let request: Request = match serde_json::from_value(frame.clone()) {
            Ok(request) => request,
            Err(e) => {
                // Answered when the frame says which request it was.
                let field =
                    |name: &str| frame.get(name).and_then(Value::as_str).map(str::to_string);
                let (sid, id) = (field("sid")?, field("id")?);
                return Some(res(
                    &sid,
                    &id,
                    Err(RpcError::new(ErrorCode::InvalidRequest, e.to_string())),
                ));
            }
        };
        if request.sid.is_empty()
            || request.sid.chars().count() > MAX_SID_CHARS
            || request.id.is_empty()
            || request.id.chars().count() > MAX_ID_CHARS
        {
            return None;
        }
        let Some(access) = self.devices.access_of(&request.device.id) else {
            return Some(res(
                &request.sid,
                &request.id,
                Err(RpcError::new(ErrorCode::Forbidden, NOT_ALLOWED)),
            ));
        };
        let params = request.params.clone().unwrap_or_else(|| json!({}));
        match request.method.as_str() {
            "events.subscribe" => {
                let outcome = self.subscribe(&request, params);
                Some(res(&request.sid, &request.id, outcome))
            }
            "events.unsubscribe" => {
                let outcome = self.unsubscribe(&request.sid, params);
                Some(res(&request.sid, &request.id, outcome))
            }
            _ => self.run(request, access, params),
        }
    }

    /// Runs a method on a thread of its own, so a slow one (git, a large file)
    /// holds up neither the other requests nor the events.
    fn run(&mut self, request: Request, access: Access, params: Value) -> Option<Value> {
        if self.in_flight.fetch_add(1, Ordering::SeqCst) >= MAX_IN_FLIGHT {
            self.in_flight.fetch_sub(1, Ordering::SeqCst);
            let busy = RpcError::new(
                ErrorCode::Busy,
                "Watchman is busy with this phone's other requests; retry shortly",
            );
            return Some(res(&request.sid, &request.id, Err(busy)));
        }
        let (shared, in_flight, answers) = (
            self.shared.clone(),
            self.in_flight.clone(),
            self.answers.0.clone(),
        );
        thread::spawn(move || {
            let caller = Caller::Device {
                id: format!("link:{}", request.device.id),
                access,
            };
            let outcome = call_as(
                &caller,
                &request.method,
                params,
                &shared.registry,
                shared.host.as_ref(),
            );
            in_flight.fetch_sub(1, Ordering::SeqCst);
            let _ = answers.send(res(&request.sid, &request.id, outcome));
        });
        None
    }

    fn subscribe(&mut self, request: &Request, params: Value) -> Result<Value, RpcError> {
        let Subscribe { topics } = serde_json::from_value(params)
            .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e.to_string()))?;
        if self
            .subscriptions
            .iter()
            .filter(|s| s.sid == request.sid)
            .count()
            >= MAX_PER_SESSION
        {
            return Err(RpcError::new(
                ErrorCode::Busy,
                format!("a phone session holds at most {MAX_PER_SESSION} subscriptions"),
            ));
        }
        // The oldest subscription gives way: the session it belongs to has
        // most likely ended without the engine saying so.
        if self.subscriptions.len() >= MAX_SUBSCRIPTIONS {
            if let Some(oldest) = self.subscriptions.pop_front() {
                self.shared.events.unsubscribe(&oldest.id);
            }
        }
        let (id, rx) = self
            .shared
            .events
            .subscribe(topics.clone())
            .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e))?;
        self.subscriptions.push_back(Subscription {
            sid: request.sid.clone(),
            device: request.device.id.clone(),
            id: id.clone(),
            rx,
        });
        Ok(json!({"subscription": id, "topics": topics}))
    }

    fn unsubscribe(&mut self, sid: &str, params: Value) -> Result<Value, RpcError> {
        let Unsubscribe { subscription } = serde_json::from_value(params)
            .map_err(|e| RpcError::new(ErrorCode::InvalidParams, e.to_string()))?;
        // Only the session's own.
        let index = self
            .subscriptions
            .iter()
            .position(|s| s.sid == sid && s.id == subscription)
            .ok_or_else(|| {
                RpcError::new(
                    ErrorCode::NotFound,
                    format!("no subscription {subscription} in this session"),
                )
            })?;
        if let Some(gone) = self.subscriptions.remove(index) {
            self.shared.events.unsubscribe(&gone.id);
        }
        Ok(json!({"subscription": subscription}))
    }

    fn end_session(&mut self, sid: &str) {
        let shared = self.shared.clone();
        self.subscriptions.retain(|s| {
            let keep = s.sid != sid;
            if !keep {
                shared.events.unsubscribe(&s.id);
            }
            keep
        });
    }

    /// Passes queued events on; ends the subscriptions of a phone no longer
    /// let in, and tells the phone of one the hub ended as too slow.
    fn deliver(&mut self) -> Result<(), String> {
        let mut out = Vec::new();
        let mut ended = Vec::new();
        for (index, s) in self.subscriptions.iter().enumerate() {
            if self.devices.access_of(&s.device).is_none() {
                ended.push(index);
                continue;
            }
            for _ in 0..EVENTS_PER_POLL {
                match s.rx.try_recv() {
                    Ok(event) => out.push(json!({
                        "t": "event", "sid": s.sid, "sub": s.id,
                        "event": event.get("event").cloned().unwrap_or(Value::Null),
                        "payload": event.get("payload").cloned().unwrap_or(Value::Null),
                    })),
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => {
                        out.push(json!({
                            "t": "event", "sid": s.sid, "sub": s.id, "event": "ended",
                            "payload": {"reason": "too many events were queued; subscribe again"},
                        }));
                        ended.push(index);
                        break;
                    }
                }
            }
        }
        for index in ended.into_iter().rev() {
            if let Some(gone) = self.subscriptions.remove(index) {
                self.shared.events.unsubscribe(&gone.id);
            }
        }
        for frame in out {
            self.send(&frame)?;
        }
        Ok(())
    }
}

fn runtime(app: &tauri::AppHandle) -> Result<tauri::State<'_, super::Runtime>, String> {
    use tauri::Manager;
    app.try_state::<super::Runtime>()
        .ok_or_else(|| "Watchman's runtime isn't running, so phones can't connect.".to_string())
}

/// Settings › Phones & devices: whether Watchman is on the engine's link.
#[tauri::command]
pub fn phone_link_status(app: tauri::AppHandle) -> Result<LinkLocalStatus, String> {
    Ok(runtime(&app)?.link.status())
}

/// The phones let in over the link, with what each may do.
#[tauri::command]
pub fn phone_link_devices(
    app: tauri::AppHandle,
) -> Result<Vec<super::link_devices::LinkDevice>, String> {
    Ok(runtime(&app)?.link_devices.list())
}

/// Lets a paired phone in, or changes what it may do.
#[tauri::command]
pub fn phone_link_allow(
    app: tauri::AppHandle,
    id: String,
    name: String,
    access: Access,
) -> Result<super::link_devices::LinkDevice, String> {
    runtime(&app)?.link_devices.allow(&id, &name, access)
}

/// Stops a phone reaching this computer; its open subscriptions end on the
/// next poll (`Connection::deliver`).
#[tauri::command]
pub fn phone_link_forget(app: tauri::AppHandle, id: String) -> Result<bool, String> {
    runtime(&app)?.link_devices.forget(&id)
}

/// Largest answer read from the engine's link routes.
const MAX_LINK_ANSWER: u64 = 1024 * 1024;
const LINK_CALL_TIMEOUT: Duration = Duration::from_secs(15);

/// One call to the engine's link routes (`/v1/link/pair/start`, `/devices`,
/// `/devices/{id}`, `/status`). They are made from here, not from the window:
/// the engine refuses any `/v1/link/*` request that carries an Origin header,
/// so a web page can't pair phones, and the window's `fetch` always sends one.
/// (LAN devices can't reach them either: `engine.rs` ROUTES leaves them out.)
/// Called by the `phone_link_*` engine commands below.
fn engine_link(origin: &str, method: &str, segments: &[&str]) -> Result<Value, String> {
    let mut url = url::Url::parse(origin).map_err(|e| e.to_string())?;
    url.path_segments_mut()
        .map_err(|_| format!("{origin} is not an engine address"))?
        .clear()
        .extend(["v1", "link"])
        .extend(segments);
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(CONNECT_TIMEOUT)
        .timeout(LINK_CALL_TIMEOUT)
        .redirects(0)
        .build();
    let call = super::engine::with_key(
        agent.request(method, url.as_str()),
        super::engine::engine_key(),
    );
    let answer = if method == "POST" {
        call.set("Content-Type", "application/json")
            .send_string("{}")
    } else {
        call.call()
    };
    let (status, response) = match answer {
        Ok(response) => (response.status(), response),
        Err(ureq::Error::Status(status, response)) => (status, response),
        Err(e) => {
            return Err(format!(
                "the memory engine on this computer isn't answering ({e})"
            ))
        }
    };
    let mut text = String::new();
    std::io::Read::read_to_string(
        &mut std::io::Read::take(response.into_reader(), MAX_LINK_ANSWER),
        &mut text,
    )
    .map_err(|e| format!("reading the engine's answer: {e}"))?;
    let body: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if status == 404 && body.get("error").is_none() {
        return Err("this memory engine has no phone link yet; update it".to_string());
    }
    if !(200..300).contains(&status) {
        let said = body
            .pointer("/error/message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("the memory engine answered {status}"));
        return Err(said);
    }
    Ok(body)
}

/// Runs an engine link call off the window's thread.
async fn engine_link_async(
    app: &tauri::AppHandle,
    method: &'static str,
    segments: Vec<String>,
) -> Result<Value, String> {
    let origin = runtime(app)?.shared.host.engine_origin();
    tauri::async_runtime::spawn_blocking(move || {
        let segments: Vec<&str> = segments.iter().map(String::as_str).collect();
        engine_link(&origin, method, &segments)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The engine's link to the relay: `{connected, account, engine_id, relay, last_error}`.
#[tauri::command]
pub async fn phone_link_engine_status(app: tauri::AppHandle) -> Result<Value, String> {
    engine_link_async(&app, "GET", vec!["status".into()]).await
}

/// A one-time pairing link for a phone: `{url, account, code, engine_id, engine_name, expires_at}`.
#[tauri::command]
pub async fn phone_link_pair_start(app: tauri::AppHandle) -> Result<Value, String> {
    engine_link_async(&app, "POST", vec!["pair".into(), "start".into()]).await
}

/// The phones paired at the relay: `{devices: [{device_id, name, created_at, last_seen}]}`.
#[tauri::command]
pub async fn phone_link_relay_devices(app: tauri::AppHandle) -> Result<Value, String> {
    engine_link_async(&app, "GET", vec!["devices".into()]).await
}

/// Signs the phone link out (`DELETE /v1/link/account`): the engine drops its
/// relay socket now and stays off until the next sign-in. Paired phones stay
/// paired at the relay. The sign-in is `cloud_session.rs` cloud_link_engine
/// with the engine's `/v1/link/account` route (`phoneLink.ts` signInPhoneLink).
#[tauri::command]
pub async fn phone_link_sign_out(app: tauri::AppHandle) -> Result<Value, String> {
    engine_link_async(&app, "DELETE", vec!["account".into()]).await
}

/// Forgets the phone here, then unpairs it at the relay (which closes its
/// socket at once). Forgotten here first, so a phone the relay can't be
/// reached to unpair is still refused by this computer.
#[tauri::command]
pub async fn phone_link_remove(app: tauri::AppHandle, id: String) -> Result<(), String> {
    runtime(&app)?.link_devices.forget(&id)?;
    engine_link_async(&app, "DELETE", vec!["devices".into(), id]).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::events::Hub;
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::Registry;
    use super::*;
    use std::net::TcpListener;

    /// Watchman's link served to a fake engine: the engine's end of the socket.
    struct Engine {
        socket: tungstenite::WebSocket<TcpStream>,
        hub: Arc<Hub>,
        devices: Arc<LinkDeviceStore>,
        link: Arc<LinkLocal>,
    }

    impl Engine {
        fn start() -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let hub = Arc::new(Hub::default());
            let shared = Arc::new(Shared {
                registry: Registry::new(super::super::all_methods()).unwrap(),
                host: Box::new(TestHost::new()),
                token: "secret".into(),
                events: hub.clone(),
                web: None,
            });
            let devices = Arc::new(LinkDeviceStore::in_memory());
            let link = LinkLocal::start(shared, devices.clone(), origin);
            let (stream, _) = listener.accept().unwrap();
            let mut socket = tungstenite::accept(stream).unwrap();
            socket
                .get_ref()
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let hello = next(&mut socket);
            assert_eq!(hello, json!({"t": "hello", "role": "desktop"}));
            Self {
                socket,
                hub,
                devices,
                link,
            }
        }

        fn req(&mut self, sid: &str, id: &str, device: &str, method: &str, params: Value) -> Value {
            let frame = json!({
                "t": "req", "sid": sid, "id": id,
                "device": {"id": device, "name": "Phone"},
                "method": method, "params": params,
            });
            self.socket
                .send(Message::Text(frame.to_string().into()))
                .unwrap();
            loop {
                let reply = next(&mut self.socket);
                if reply["t"] == "res" && reply["id"] == id {
                    return reply;
                }
            }
        }
    }

    impl Drop for Engine {
        fn drop(&mut self) {
            self.link.stop();
        }
    }

    fn next(socket: &mut tungstenite::WebSocket<TcpStream>) -> Value {
        loop {
            if let Message::Text(text) = socket.read().unwrap() {
                return serde_json::from_str(text.as_str()).unwrap();
            }
        }
    }

    fn wait_until(what: &str, done: impl Fn() -> bool) {
        let until = Instant::now() + Duration::from_secs(5);
        while !done() {
            assert!(Instant::now() < until, "timed out waiting for {what}");
            thread::sleep(Duration::from_millis(10));
        }
    }

    /// The `Authorization` header the engine sees on the link handshake: an
    /// engine that reads the upgrade request as it came and accepts it.
    fn handshake_authorization(key: Option<&str>) -> Option<String> {
        use std::io::{Read, Write};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let seen = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut asked = Vec::new();
            let mut buf = [0u8; 1024];
            while !asked.ends_with(b"\r\n\r\n") {
                let n = stream.read(&mut buf).unwrap();
                assert!(n > 0, "the handshake ended early");
                asked.extend_from_slice(&buf[..n]);
            }
            let asked = String::from_utf8(asked).unwrap();
            let header = |name: &str| {
                asked.lines().find_map(|line| {
                    let (key, value) = line.split_once(':')?;
                    key.eq_ignore_ascii_case(name)
                        .then(|| value.trim().to_string())
                })
            };
            let accept = tungstenite::handshake::derive_accept_key(
                header("sec-websocket-key").unwrap().as_bytes(),
            );
            write!(
                stream,
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
            )
            .unwrap();
            header("authorization")
        });
        let socket = connect(&socket_url(&origin).unwrap(), key).unwrap();
        drop(socket);
        seen.join().unwrap()
    }

    #[test]
    fn the_link_handshake_carries_the_box_key_and_a_desktop_sends_none() {
        assert_eq!(
            handshake_authorization(Some("box-key-123")).as_deref(),
            Some("Bearer box-key-123")
        );
        assert_eq!(handshake_authorization(None), None);
    }

    #[test]
    fn refuses_a_phone_the_owner_has_not_let_in() {
        let mut engine = Engine::start();
        let reply = engine.req("s1", "1", "dev_x", "notes.list", json!({}));
        assert_eq!(reply["ok"], false);
        assert_eq!(reply["sid"], "s1");
        assert_eq!(reply["error"]["code"], "forbidden");
        assert!(reply["error"]["message"]
            .as_str()
            .unwrap()
            .contains("isn't allowed"));
    }

    #[test]
    fn answers_a_phone_that_was_let_in_with_what_it_may_do() {
        let mut engine = Engine::start();
        engine
            .devices
            .allow("dev_r", "Phone", Access::Read)
            .unwrap();
        let status = engine.req("s1", "1", "dev_r", "runtime.status", json!({}));
        assert_eq!(status["ok"], true, "{status}");
        assert_eq!(
            status["result"]["runtimeId"],
            TestHost::new().info.runtime_id
        );
        // Read access is refused what changes something, before it runs.
        let write = engine.req("s1", "2", "dev_r", "notes.delete", json!({"id": "n-1"}));
        assert_eq!(write["error"]["code"], "forbidden", "{write}");
        assert!(write["error"]["message"]
            .as_str()
            .unwrap()
            .contains("read access"));
        // And what only the owner may do is refused to any phone.
        engine
            .devices
            .allow("dev_r", "Phone", Access::Full)
            .unwrap();
        let owner = engine.req("s1", "3", "dev_r", "devices.list", json!({}));
        assert_eq!(owner["error"]["code"], "forbidden", "{owner}");
    }

    #[test]
    fn passes_a_session_its_events_and_ends_them_with_the_session() {
        let mut engine = Engine::start();
        engine
            .devices
            .allow("dev_f", "Phone", Access::Full)
            .unwrap();
        let reply = engine.req(
            "s1",
            "1",
            "dev_f",
            "events.subscribe",
            json!({"topics": ["terminal"]}),
        );
        assert_eq!(reply["ok"], true, "{reply}");
        let sub = reply["result"]["subscription"]
            .as_str()
            .unwrap()
            .to_string();
        engine
            .hub
            .publish("pty-data", json!({"id": "t1", "data": "hi"}));
        let event = next(&mut engine.socket);
        assert_eq!(
            event,
            json!({"t": "event", "sid": "s1", "sub": sub, "event": "pty-data", "payload": {"id": "t1", "data": "hi"}})
        );
        engine
            .socket
            .send(Message::Text(
                json!({"t": "close", "sid": "s1"}).to_string().into(),
            ))
            .unwrap();
        wait_until("the session's subscription released", || {
            engine.hub.subscriber_count() == 0
        });
    }

    #[test]
    fn a_phone_forgotten_by_the_owner_stops_getting_events() {
        let mut engine = Engine::start();
        engine
            .devices
            .allow("dev_f", "Phone", Access::Full)
            .unwrap();
        engine.req(
            "s1",
            "1",
            "dev_f",
            "events.subscribe",
            json!({"topics": ["reminders"]}),
        );
        assert_eq!(engine.hub.subscriber_count(), 1);
        engine.devices.forget("dev_f").unwrap();
        wait_until("the forgotten phone's subscription released", || {
            engine.hub.subscriber_count() == 0
        });
    }

    /// Answers one HTTP request with `status` and `body`; returns what it was sent.
    fn engine_answering(status: u16, body: &'static str) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let served = thread::spawn(move || {
            use std::io::{Read, Write};
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut seen = Vec::new();
            let mut buf = [0u8; 4096];
            let head_end = loop {
                if let Some(at) = seen.windows(4).position(|w| w == b"\r\n\r\n") {
                    break at + 4;
                }
                let n = stream.read(&mut buf).unwrap();
                assert!(n > 0, "the request ended before its headers did");
                seen.extend_from_slice(&buf[..n]);
            };
            // The body too: closing with it unread resets the connection on
            // Windows, and the client could see the reset before the answer.
            let head = String::from_utf8_lossy(&seen[..head_end]).to_ascii_lowercase();
            let length: usize = head
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .map_or(0, |n| n.trim().parse().unwrap());
            while seen.len() < head_end + length {
                let n = stream.read(&mut buf).unwrap();
                assert!(n > 0, "the request ended before its body did");
                seen.extend_from_slice(&buf[..n]);
            }
            let reply = format!(
                "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).unwrap();
            String::from_utf8_lossy(&seen).to_string()
        });
        (origin, served)
    }

    #[test]
    fn calls_the_engine_link_routes_without_an_origin_and_escapes_the_id() {
        let (origin, served) = engine_answering(200, r#"{"revoked":true}"#);
        let answer = engine_link(&origin, "DELETE", &["devices", "dev/1 x"]).unwrap();
        assert_eq!(answer, json!({"revoked": true}));
        let request = served.join().unwrap();
        assert!(
            request.starts_with("DELETE /v1/link/devices/dev%2F1%20x HTTP/1.1"),
            "{request}"
        );
        assert!(
            !request.to_ascii_lowercase().contains("\norigin:"),
            "{request}"
        );
    }

    #[test]
    fn says_what_the_engine_refused_and_when_it_has_no_link() {
        let (origin, served) = engine_answering(
            429,
            r#"{"error":{"message":"5 pairing codes an hour; try later","type":"rate_limit_error"}}"#,
        );
        assert_eq!(
            engine_link(&origin, "POST", &["pair", "start"]).unwrap_err(),
            "5 pairing codes an hour; try later"
        );
        served.join().unwrap();
        let (origin, served) = engine_answering(404, "not found");
        assert!(engine_link(&origin, "GET", &["status"])
            .unwrap_err()
            .contains("no phone link yet"));
        served.join().unwrap();
    }

    #[test]
    fn the_engine_address_must_be_its_http_loopback() {
        assert_eq!(
            socket_url("http://127.0.0.1:9180").as_deref(),
            Some("ws://127.0.0.1:9180/v1/link/local")
        );
        assert_eq!(socket_url("https://127.0.0.1:9180"), None);
        assert_eq!(socket_url("http://192.168.1.3:9180"), None);
    }
}
