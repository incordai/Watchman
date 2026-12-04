// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The WebSocket transport: the same methods and envelope as the loopback
//! line transport (`server.rs`), one request per text message and many per
//! connection, for the web client and remote clients.
//!
//! A browser always sends an `Origin` header and is not held back by CORS
//! here, so any web page could open this socket. A connection that carries an
//! Origin is refused at the handshake unless it is the web client this port
//! serves (`web.rs`). (Every request still needs the token.) A plain HTTP
//! request on the port gets a file of that web client.

use std::io::ErrorKind;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, TryRecvError};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};
use tungstenite::handshake::server::{Callback, ErrorResponse, Request, Response};
use tungstenite::http::StatusCode;
use tungstenite::protocol::frame::coding::CloseCode;
use tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tungstenite::{accept_hdr_with_config, Message};

use super::rpc::{
    dispatch, identify, response, Caller, ErrorCode, RpcError, MAX_ID_CHARS, MAX_REQUEST_BYTES,
};
use super::server::Shared;
use super::web;

/// Open connections at once; more are refused at the handshake.
pub const MAX_CONNECTIONS: usize = 32;
/// Subscriptions one connection may hold.
pub const MAX_SUBSCRIPTIONS: usize = 8;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// A connection with no subscription that sends nothing for this long is closed.
const IDLE_TIMEOUT: Duration = Duration::from_secs(600);
/// How often a connection checks for events between reads.
const POLL: Duration = Duration::from_millis(50);
/// Events sent per subscription per poll, so one busy terminal can't starve
/// the requests on the same connection.
const EVENTS_PER_POLL: usize = 256;
/// Close code (application range 4000-4999) for a connection whose device
/// was revoked.
pub const CLOSE_REVOKED: u16 = 4001;
/// Close code for a connection whose port was closed (`ExtraPort::close`).
pub const CLOSE_PORT_CLOSED: u16 = 4002;
/// Headers a reverse proxy adds; their presence marks a connection remote.
const FORWARDING_HEADERS: &[&str] = &["x-forwarded-for", "forwarded", "x-real-ip"];

/// Counts a connection while it lives.
struct Slot(Arc<AtomicUsize>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn refuse(status: StatusCode, why: &str) -> ErrorResponse {
    let mut refusal = ErrorResponse::new(Some(why.to_string()));
    *refusal.status_mut() = status;
    refusal
}

/// A port opened beside the runtime's own, on the same registry, token and
/// event hub: phone access (`phone_access.rs`) opens one on the local network
/// when the owner turns it on. It serves its own web client, and closing it
/// also closes every connection it accepted. The runtime's own ports are
/// opened by `launch` (`mod.rs`) through `serve` and `server::serve`.
pub struct ExtraPort {
    web: web::Web,
    closed: AtomicBool,
    /// Set once the accept loop has dropped its listener.
    released: (Mutex<bool>, Condvar),
}

impl ExtraPort {
    pub fn new(web: web::Web) -> Self {
        Self {
            web,
            closed: AtomicBool::new(false),
            released: (Mutex::new(false), Condvar::new()),
        }
    }

    /// Stops accepting and closes the open connections. The accept loop sees
    /// it on its next connection; `phone_access.rs` makes one to wake it.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    /// Waits up to `timeout` for the listener to be dropped after `close`, so
    /// the port can be opened again at once. `false` if it wasn't in time.
    pub fn wait_released(&self, timeout: Duration) -> bool {
        let (lock, changed) = &self.released;
        let released = lock.lock().unwrap_or_else(|e| e.into_inner());
        let (released, _) = changed
            .wait_timeout_while(released, timeout, |released| !*released)
            .unwrap_or_else(|e| e.into_inner());
        *released
    }

    fn mark_released(&self) {
        let (lock, changed) = &self.released;
        *lock.lock().unwrap_or_else(|e| e.into_inner()) = true;
        changed.notify_all();
    }
}

/// Serves `listener` on background threads and returns its address.
pub fn serve(listener: TcpListener, shared: Arc<Shared>) -> std::io::Result<SocketAddr> {
    accept(listener, shared, None)
}

/// Serves `listener` as `port` (`ExtraPort`) until it is closed.
pub fn serve_extra(
    listener: TcpListener,
    shared: Arc<Shared>,
    port: Arc<ExtraPort>,
) -> std::io::Result<SocketAddr> {
    accept(listener, shared, Some(port))
}

fn accept(
    listener: TcpListener,
    shared: Arc<Shared>,
    extra: Option<Arc<ExtraPort>>,
) -> std::io::Result<SocketAddr> {
    let addr = listener.local_addr()?;
    let open = Arc::new(AtomicUsize::new(0));
    thread::spawn(move || {
        for stream in listener.incoming() {
            // Dropping the listener here frees the port.
            if extra.as_ref().is_some_and(|port| port.is_closed()) {
                break;
            }
            let Ok(stream) = stream else { continue };
            let count = open.fetch_add(1, Ordering::SeqCst) + 1;
            let slot = Slot(open.clone());
            // A few over the limit get a "busy" answer; a flood is closed
            // without a thread, so it can't pile threads up.
            if count > MAX_CONNECTIONS * 2 {
                continue;
            }
            let shared = shared.clone();
            let extra = extra.clone();
            thread::spawn(move || connection(stream, shared, extra, count > MAX_CONNECTIONS, slot));
        }
        drop(listener);
        if let Some(port) = extra {
            port.mark_released();
        }
    });
    Ok(addr)
}

fn handshake_websocket(
    stream: TcpStream,
    shared: &Shared,
    extra: Option<&ExtraPort>,
    over_capacity: bool,
) -> Option<(Socket, bool)> {
    let _ = stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT));
    let _ = stream.set_write_timeout(Some(HANDSHAKE_TIMEOUT));
    // Looked at, not read, so the WebSocket handshake still reads it all.
    let head = web::peek_head(&stream, HANDSHAKE_TIMEOUT)?;
    let site = match extra {
        Some(port) => Some(&port.web),
        None => shared.web.as_ref(),
    };
    if !head.is_websocket() {
        if let Some(web) = site {
            web::serve_file(stream, &head, web, over_capacity);
        }
        return None;
    }
    let browser_refused = web::check_browser(&head, site);
    let remote = !stream
        .peer_addr()
        .map(|peer| peer.ip().is_loopback())
        .unwrap_or(false);
    struct HandshakeCheck {
        browser_refused: Option<&'static str>,
        over_capacity: bool,
        remote: bool,
    }
    impl Callback for &mut HandshakeCheck {
        fn on_request(self, request: &Request, reply: Response) -> Result<Response, ErrorResponse> {
            // Through a reverse proxy every connection comes from loopback; the
            // proxy's forwarding header is what says it came from elsewhere.
            if FORWARDING_HEADERS
                .iter()
                .any(|name| request.headers().contains_key(*name))
            {
                self.remote = true;
            }
            if let Some(why) = self.browser_refused {
                return Err(refuse(StatusCode::FORBIDDEN, why));
            }
            if self.over_capacity {
                return Err(refuse(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Watchman is busy; retry shortly",
                ));
            }
            Ok(reply)
        }
    }
    let mut check = HandshakeCheck {
        browser_refused,
        over_capacity,
        remote,
    };
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_REQUEST_BYTES))
        .max_frame_size(Some(MAX_REQUEST_BYTES));
    let socket = accept_hdr_with_config(stream, &mut check, Some(config)).ok()?;
    Some((socket, check.remote))
}

fn close_reason(
    shared: &Shared,
    extra: Option<&ExtraPort>,
    devices_seen: &[String],
) -> Option<(u16, &'static str)> {
    if extra.is_some_and(|port| port.is_closed()) {
        Some((CLOSE_PORT_CLOSED, "this port was closed"))
    } else if devices_seen
        .iter()
        .any(|device| !shared.host.devices().exists(device))
    {
        Some((CLOSE_REVOKED, "device revoked"))
    } else {
        None
    }
}

fn run_socket_loop(
    socket: &mut Socket,
    shared: &Shared,
    extra: Option<&ExtraPort>,
    owner_token: Option<&str>,
    subscriptions: &mut Vec<(String, Receiver<Value>)>,
) {
    let runtime_id = shared.host.runtime().runtime_id.clone();
    // Devices that have used this connection; revoking any one closes it.
    let mut devices_seen: Vec<String> = Vec::new();
    let mut last_heard = Instant::now();
    loop {
        let reply = match socket.read() {
            Ok(Message::Text(text)) => {
                last_heard = Instant::now();
                Some(handle_text(
                    text.as_str(),
                    shared,
                    owner_token,
                    subscriptions,
                    &mut devices_seen,
                ))
            }
            Ok(Message::Binary(_)) => Some(response(
                "",
                &runtime_id,
                Err(RpcError::new(
                    ErrorCode::InvalidRequest,
                    "send each request as a JSON text message",
                )),
            )),
            // Pings are answered by the library as they are read.
            Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_)) => {
                last_heard = Instant::now();
                None
            }
            Err(tungstenite::Error::Io(e))
                if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
            {
                None
            }
            Ok(Message::Close(_)) | Err(_) => break,
        };
        if let Some(reply) = reply {
            if socket
                .send(Message::Text(reply.to_string().into()))
                .is_err()
            {
                break;
            }
        }
        // A client that can't be written to is gone.
        if deliver(socket, subscriptions).is_err() {
            break;
        }
        if let Some((code, reason)) = close_reason(shared, extra, &devices_seen) {
            let frame = CloseFrame {
                code: CloseCode::Library(code),
                reason: reason.into(),
            };
            let _ = socket.close(Some(frame));
            let _ = socket.flush();
            break;
        }
        if subscriptions.is_empty() && last_heard.elapsed() > IDLE_TIMEOUT {
            break;
        }
    }
}

fn connection(
    stream: TcpStream,
    shared: Arc<Shared>,
    extra: Option<Arc<ExtraPort>>,
    over_capacity: bool,
    _slot: Slot,
) {
    let Some((mut socket, remote)) =
        handshake_websocket(stream, &shared, extra.as_deref(), over_capacity)
    else {
        return;
    };
    // The owner token is accepted only from this machine; a remote caller
    // uses a device token.
    let owner_token = (!remote).then_some(shared.token.as_str());
    // Short reads, so one thread both answers requests and passes on events.
    let _ = socket.get_ref().set_read_timeout(Some(POLL));
    let _ = socket.get_ref().set_write_timeout(Some(WRITE_TIMEOUT));
    let mut subscriptions: Vec<(String, Receiver<Value>)> = Vec::new();
    run_socket_loop(
        &mut socket,
        &shared,
        extra.as_deref(),
        owner_token,
        &mut subscriptions,
    );
    for (id, _) in &subscriptions {
        shared.events.unsubscribe(id);
    }
}

type Socket = tungstenite::WebSocket<TcpStream>;

/// Passes queued events on; tells the client of a subscription the hub ended.
fn deliver(
    socket: &mut Socket,
    subscriptions: &mut Vec<(String, Receiver<Value>)>,
) -> Result<(), tungstenite::Error> {
    let mut ended = Vec::new();
    for (index, (id, rx)) in subscriptions.iter().enumerate() {
        for _ in 0..EVENTS_PER_POLL {
            match rx.try_recv() {
                Ok(event) => socket.send(Message::Text(event.to_string().into()))?,
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    let notice = json!({
                        "subscription": id, "event": "ended",
                        "payload": {"reason": "too many events were queued; subscribe again"},
                    });
                    socket.send(Message::Text(notice.to_string().into()))?;
                    ended.push(index);
                    break;
                }
            }
        }
    }
    for index in ended.into_iter().rev() {
        subscriptions.remove(index);
    }
    Ok(())
}

/// A request: subscriptions are this connection's own business; every other
/// method goes to the shared dispatcher.
fn handle_text(
    text: &str,
    shared: &Shared,
    owner_token: Option<&str>,
    subscriptions: &mut Vec<(String, Receiver<Value>)>,
    devices_seen: &mut Vec<String>,
) -> Value {
    let parsed = serde_json::from_str::<Value>(text).ok();
    let field = |name: &str| {
        parsed
            .as_ref()
            .and_then(|v| v.get(name).and_then(Value::as_str).map(str::to_string))
    };
    if let Some(Caller::Device { id: device, .. }) =
        field("token").and_then(|token| identify(&token, owner_token, shared.host.as_ref()))
    {
        if !devices_seen.contains(&device) {
            devices_seen.push(device);
        }
    }
    match field("method").as_deref() {
        Some("events.subscribe" | "events.unsubscribe") => {
            let runtime_id = &shared.host.runtime().runtime_id;
            let (id, outcome) = subscription(text, shared, owner_token, subscriptions);
            response(&id, runtime_id, outcome)
        }
        _ => dispatch(text, owner_token, &shared.registry, shared.host.as_ref()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SubscriptionRequest {
    id: String,
    token: String,
    /// `events.subscribe` or `events.unsubscribe` (`handle_text` sends no other here).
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

fn subscription(
    text: &str,
    shared: &Shared,
    owner_token: Option<&str>,
    subscriptions: &mut Vec<(String, Receiver<Value>)>,
) -> (String, Result<Value, RpcError>) {
    let invalid = |e: String| RpcError::new(ErrorCode::InvalidRequest, e);
    let request: SubscriptionRequest = match serde_json::from_str(text) {
        Ok(request) => request,
        Err(e) => return (String::new(), Err(invalid(e.to_string()))),
    };
    if request.id.is_empty() || request.id.chars().count() > MAX_ID_CHARS {
        let error = invalid(format!("id must be 1 to {MAX_ID_CHARS} characters"));
        return (String::new(), Err(error));
    }
    let id = request.id;
    if identify(&request.token, owner_token, shared.host.as_ref()).is_none() {
        return (
            id,
            Err(RpcError::new(
                ErrorCode::Unauthorized,
                "unknown or missing token",
            )),
        );
    }
    let params = request.params.unwrap_or_else(|| json!({}));
    let bad_params = |e: serde_json::Error| RpcError::new(ErrorCode::InvalidParams, e.to_string());
    let outcome = if request.method == "events.subscribe" {
        match serde_json::from_value::<Subscribe>(params) {
            Err(e) => Err(bad_params(e)),
            Ok(_) if subscriptions.len() >= MAX_SUBSCRIPTIONS => Err(RpcError::new(
                ErrorCode::Busy,
                format!("a connection holds at most {MAX_SUBSCRIPTIONS} subscriptions"),
            )),
            Ok(Subscribe { topics }) => match shared.events.subscribe(topics.clone()) {
                Ok((subscription, rx)) => {
                    subscriptions.push((subscription.clone(), rx));
                    Ok(json!({"subscription": subscription, "topics": topics}))
                }
                Err(e) => Err(RpcError::new(ErrorCode::InvalidParams, e)),
            },
        }
    } else {
        match serde_json::from_value::<Unsubscribe>(params) {
            Err(e) => Err(bad_params(e)),
            Ok(Unsubscribe { subscription }) => {
                // Only this connection's own subscriptions.
                match subscriptions
                    .iter()
                    .position(|(own, _)| *own == subscription)
                {
                    Some(index) => {
                        subscriptions.remove(index);
                        shared.events.unsubscribe(&subscription);
                        Ok(json!({"subscription": subscription}))
                    }
                    None => Err(RpcError::new(
                        ErrorCode::NotFound,
                        format!("no subscription {subscription} on this connection"),
                    )),
                }
            }
        }
    };
    (id, outcome)
}

#[cfg(test)]
mod tests {
    use super::super::devices::Access;
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::Registry;
    use super::*;
    use serde_json::{json, Value};
    use tungstenite::client::IntoClientRequest;
    use tungstenite::stream::MaybeTlsStream;
    use tungstenite::WebSocket;

    type Client = WebSocket<MaybeTlsStream<TcpStream>>;

    fn start() -> SocketAddr {
        start_with_events().0
    }

    fn start_with_events() -> (SocketAddr, Arc<super::super::events::Hub>) {
        let (addr, hub, _) = start_full();
        (addr, hub)
    }

    fn start_full() -> (
        SocketAddr,
        Arc<super::super::events::Hub>,
        Arc<super::super::devices::DeviceStore>,
    ) {
        start_serving(None)
    }

    fn start_serving(
        web: Option<web::Web>,
    ) -> (
        SocketAddr,
        Arc<super::super::events::Hub>,
        Arc<super::super::devices::DeviceStore>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let hub = Arc::new(super::super::events::Hub::default());
        let host = TestHost::new();
        let devices = host.devices.clone();
        let shared = Arc::new(Shared {
            registry: Registry::new(super::super::methods::all()).unwrap(),
            host: Box::new(host),
            token: "secret".into(),
            events: hub.clone(),
            web,
        });
        (serve(listener, shared).unwrap(), hub, devices)
    }

    /// A web client of two files: the page and one script.
    fn web_client() -> web::Web {
        web::Web {
            assets: Box::new(|path| match path {
                "index.html" => Some(web::WebFile {
                    bytes: b"<html>app</html>".to_vec(),
                    mime_type: "text/html".into(),
                }),
                "assets/app.js" => Some(web::WebFile {
                    bytes: b"console.log(1)".to_vec(),
                    mime_type: "text/javascript".into(),
                }),
                _ => None,
            }),
            allowed_hosts: vec![],
        }
    }

    /// One raw HTTP request; the whole reply.
    fn http(addr: SocketAddr, request: &str) -> String {
        use std::io::{Read, Write};
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut reply = String::new();
        let _ = stream.read_to_string(&mut reply);
        reply
    }

    #[test]
    fn serves_the_web_client_on_the_same_port() {
        let (addr, _, _) = start_serving(Some(web_client()));
        let get = |target: &str, host: &str| {
            http(
                addr,
                &format!("GET {target} HTTP/1.1\r\nHost: {host}\r\n\r\n"),
            )
        };
        let page = get("/", &addr.to_string());
        assert!(page.starts_with("HTTP/1.1 200 OK"), "{page}");
        assert!(page.contains("Content-Type: text/html"));
        assert!(page.contains("Content-Security-Policy: default-src 'self'"));
        assert!(page.contains("X-Frame-Options: DENY"));
        assert!(page.ends_with("<html>app</html>"));
        let script = get("/assets/app.js", &addr.to_string());
        assert!(
            script.contains("200 OK") && script.contains("immutable"),
            "{script}"
        );
        assert!(!script.contains("Content-Security-Policy"));
        for (target, status) in [
            ("/../Cargo.toml", "404"),
            ("/assets/../../secret", "404"),
            ("/missing.js", "404"),
        ] {
            let reply = get(target, &addr.to_string());
            assert!(
                reply.starts_with(&format!("HTTP/1.1 {status}")),
                "{target}: {reply}"
            );
        }
        let rebound = get("/", "rebind.attacker.test:6768");
        assert!(rebound.starts_with("HTTP/1.1 421"), "{rebound}");
        let post = http(
            addr,
            &format!("POST / HTTP/1.1\r\nHost: {addr}\r\nContent-Length: 0\r\n\r\n"),
        );
        assert!(post.starts_with("HTTP/1.1 405"), "{post}");
        let head = http(addr, &format!("HEAD / HTTP/1.1\r\nHost: {addr}\r\n\r\n"));
        assert!(
            head.starts_with("HTTP/1.1 200") && !head.contains("<html>"),
            "{head}"
        );
    }

    #[test]
    fn the_page_it_serves_may_open_the_websocket_and_no_other() {
        let (addr, _, _) = start_serving(Some(web_client()));
        let connect = |origin: &str| {
            let mut request = format!("ws://{addr}/").into_client_request().unwrap();
            request
                .headers_mut()
                .insert("origin", origin.parse().unwrap());
            tungstenite::connect(request)
        };
        let (mut client, _) = connect(&format!("http://{addr}")).expect("its own page");
        let reply = ask(
            &mut client,
            json!({"id": "1", "token": "secret", "method": "runtime.status"}),
        );
        assert_eq!(reply["ok"], true, "{reply}");
        for origin in ["https://evil.example.com", "http://127.0.0.1:1", "null"] {
            match connect(origin) {
                Err(tungstenite::Error::Http(response)) => {
                    assert_eq!(response.status(), StatusCode::FORBIDDEN, "{origin}")
                }
                other => panic!("{origin}: expected 403, got {other:?}"),
            }
        }
    }

    #[test]
    fn without_a_web_client_plain_http_gets_nothing() {
        let addr = start();
        let reply = http(addr, &format!("GET / HTTP/1.1\r\nHost: {addr}\r\n\r\n"));
        assert_eq!(reply, "", "closed unanswered");
    }

    #[test]
    fn revoking_a_device_closes_its_open_connection() {
        let (addr, hub, devices) = start_full();
        let (phone, token) = devices.add("phone", Access::Full).unwrap();
        let mut client = open(addr);
        let reply = ask(
            &mut client,
            json!({"id": "1", "token": token, "method": "runtime.status"}),
        );
        assert_eq!(reply["ok"], true, "{reply}");
        let reply = ask(
            &mut client,
            json!({"id": "2", "token": token, "method": "events.subscribe", "params": {"topics": ["terminal"]}}),
        );
        assert_eq!(reply["ok"], true, "a device may subscribe: {reply}");
        let reply = ask(
            &mut client,
            json!({"id": "3", "token": token, "method": "devices.list"}),
        );
        assert_eq!(reply["error"]["code"], "forbidden");

        devices.revoke(&phone.id).unwrap();
        if let MaybeTlsStream::Plain(stream) = client.get_ref() {
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
        }
        let started = std::time::Instant::now();
        match client.read() {
            Ok(Message::Close(Some(frame))) => {
                assert_eq!(u16::from(frame.code), CLOSE_REVOKED);
                assert_eq!(frame.reason.as_str(), "device revoked");
            }
            other => panic!("expected a close for the revoked device, got {other:?}"),
        }
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "closed promptly"
        );
        wait_until("its subscription released", || hub.subscriber_count() == 0);
    }

    #[test]
    fn a_connection_through_a_proxy_must_use_a_device_token() {
        let (addr, hub, devices) = start_full();
        let (_, device_token) = devices.add("phone", Access::Full).unwrap();
        for header in FORWARDING_HEADERS {
            let mut request = format!("ws://{addr}/").into_client_request().unwrap();
            request
                .headers_mut()
                .insert(*header, "203.0.113.7".parse().unwrap());
            let (mut client, _) = tungstenite::connect(request).unwrap();
            // The owner token, readable in runtime.json on the server, is no
            // remote login.
            let reply = ask(
                &mut client,
                json!({"id": "o", "token": "secret", "method": "runtime.status"}),
            );
            assert_eq!(reply["error"]["code"], "unauthorized", "{header}");
            let reply = ask(
                &mut client,
                json!({"id": "s", "token": "secret", "method": "events.subscribe", "params": {"topics": ["terminal"]}}),
            );
            assert_eq!(reply["error"]["code"], "unauthorized", "{header}");
            let reply = ask(
                &mut client,
                json!({"id": "d", "token": device_token, "method": "runtime.status"}),
            );
            assert_eq!(reply["ok"], true, "{header}");
        }
        assert_eq!(hub.subscriber_count(), 0);
    }

    #[test]
    fn the_owner_connection_stays_open_when_a_device_is_revoked() {
        let (addr, _, devices) = start_full();
        let (phone, _) = devices.add("phone", Access::Full).unwrap();
        let mut owner = open(addr);
        assert_eq!(
            ask(
                &mut owner,
                json!({"id": "1", "token": "secret", "method": "runtime.status"})
            )["ok"],
            true
        );
        devices.revoke(&phone.id).unwrap();
        thread::sleep(POLL * 4);
        let reply = ask(
            &mut owner,
            json!({"id": "2", "token": "secret", "method": "runtime.status"}),
        );
        assert_eq!(reply["ok"], true);
    }

    fn subscribe(client: &mut Client, topics: &[&str]) -> Value {
        ask(
            client,
            json!({"id": "s", "token": "secret", "method": "events.subscribe", "params": {"topics": topics}}),
        )
    }

    fn next_text(client: &mut Client) -> Value {
        match client.read().unwrap() {
            Message::Text(text) => serde_json::from_str(text.as_str()).unwrap(),
            other => panic!("expected text, got {other:?}"),
        }
    }

    fn wait_until(what: &str, done: impl Fn() -> bool) {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !done() {
            assert!(std::time::Instant::now() < deadline, "timed out: {what}");
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn pushes_subscribed_events_between_answers() {
        let (addr, hub) = start_with_events();
        let mut client = open(addr);
        let reply = subscribe(&mut client, &["terminal", "reminders"]);
        assert_eq!(reply["ok"], true, "{reply}");
        let id = reply["result"]["subscription"]
            .as_str()
            .unwrap()
            .to_string();
        hub.publish("pty-data", json!({"id": "t1", "data": "eA=="}));
        hub.publish("watchman:session-changed-not-subscribed", json!(null)); // no topic carries it
        hub.publish("watchman:reminders-changed", json!(null));
        let first = next_text(&mut client);
        assert_eq!(
            (first["event"].as_str(), first["seq"].as_u64()),
            (Some("pty-data"), Some(1))
        );
        assert_eq!(first["subscription"], id.as_str());
        let second = next_text(&mut client);
        assert_eq!(second["event"], "watchman:reminders-changed");
        // Requests still answer while subscribed.
        let reply = ask(
            &mut client,
            json!({"id": "q", "token": "secret", "method": "runtime.status"}),
        );
        assert_eq!(reply["id"], "q");
        // Unsubscribed: nothing more arrives, and the hub forgets it.
        let reply = ask(
            &mut client,
            json!({"id": "u", "token": "secret", "method": "events.unsubscribe", "params": {"subscription": id}}),
        );
        assert_eq!(reply["ok"], true, "{reply}");
        assert_eq!(hub.subscriber_count(), 0);
        let again = ask(
            &mut client,
            json!({"id": "u2", "token": "secret", "method": "events.unsubscribe", "params": {"subscription": id}}),
        );
        assert_eq!(again["error"]["code"], "not_found");
    }

    #[test]
    fn refuses_a_subscription_without_the_token_or_with_a_bad_topic() {
        let (addr, hub) = start_with_events();
        let mut client = open(addr);
        let reply = ask(
            &mut client,
            json!({"id": "a", "token": "wrong", "method": "events.subscribe", "params": {"topics": ["terminal"]}}),
        );
        assert_eq!(reply["error"]["code"], "unauthorized");
        let reply = subscribe(&mut client, &["secrets"]);
        assert_eq!(reply["error"]["code"], "invalid_params");
        let reply = ask(
            &mut client,
            json!({"id": "b", "token": "secret", "method": "events.subscribe", "params": {"topics": ["terminal"], "x": 1}}),
        );
        assert_eq!(reply["error"]["code"], "invalid_params");
        assert_eq!(hub.subscriber_count(), 0, "nothing was subscribed");
    }

    #[test]
    fn a_connection_holds_a_bounded_number_of_subscriptions() {
        let (addr, hub) = start_with_events();
        let mut client = open(addr);
        for _ in 0..MAX_SUBSCRIPTIONS {
            assert_eq!(subscribe(&mut client, &["terminal"])["ok"], true);
        }
        let reply = subscribe(&mut client, &["terminal"]);
        assert_eq!(reply["error"]["code"], "busy");
        assert_eq!(hub.subscriber_count(), MAX_SUBSCRIPTIONS);
    }

    #[test]
    fn tells_a_client_that_fell_behind_its_subscription_ended() {
        let (addr, hub) = start_with_events();
        let mut client = open(addr);
        let id = subscribe(&mut client, &["terminal"])["result"]["subscription"]
            .as_str()
            .unwrap()
            .to_string();
        // Faster than the connection drains, until the queue is full and the
        // hub ends the subscription. The connection drains meanwhile, so how
        // many that takes varies with the machine's load.
        let queue = super::super::events::QUEUE;
        let mut published = 0;
        while hub.subscriber_count() > 0 {
            assert!(published < 100 * queue, "the queue never filled");
            hub.publish("pty-data", json!({"n": published}));
            published += 1;
        }
        // The publish that found the queue full ended it, undelivered; every
        // one before it still arrives, in order, before the notice.
        let accepted = published - 1;
        assert!(accepted >= queue);
        let mut seen = 0;
        loop {
            let message = next_text(&mut client);
            if message["event"] == "ended" {
                assert_eq!(message["subscription"], id.as_str());
                break;
            }
            assert_eq!(message["payload"]["n"], seen, "in order");
            seen += 1;
        }
        assert_eq!(seen, accepted, "what was queued still arrives first");
    }

    #[test]
    fn closing_the_connection_ends_its_subscriptions() {
        let (addr, hub) = start_with_events();
        let mut client = open(addr);
        subscribe(&mut client, &["terminal"]);
        subscribe(&mut client, &["reminders"]);
        assert_eq!(hub.subscriber_count(), 2);
        client.close(None).unwrap();
        let _ = client.read();
        drop(client);
        wait_until("subscriptions released", || hub.subscriber_count() == 0);
    }

    fn open(addr: SocketAddr) -> Client {
        tungstenite::connect(format!("ws://{addr}/")).unwrap().0
    }

    fn ask(client: &mut Client, request: Value) -> Value {
        client
            .send(Message::Text(request.to_string().into()))
            .unwrap();
        match client.read().unwrap() {
            Message::Text(text) => serde_json::from_str(text.as_str()).unwrap(),
            other => panic!("expected a text reply, got {other:?}"),
        }
    }

    #[test]
    fn answers_many_requests_on_one_connection() {
        let addr = start();
        let mut client = open(addr);
        for n in 0..3 {
            let reply = ask(
                &mut client,
                json!({"id": format!("r{n}"), "token": "secret", "method": "runtime.status"}),
            );
            assert_eq!(reply["id"], format!("r{n}"));
            assert_eq!(reply["ok"], true);
            assert_eq!(reply["meta"]["runtimeId"], "rt-test");
        }
        let reply = ask(
            &mut client,
            json!({"id": "n", "token": "secret", "method": "notes.list"}),
        );
        assert_eq!(reply["result"], json!([]));
    }

    #[test]
    fn a_refused_request_leaves_the_connection_usable() {
        let addr = start();
        let mut client = open(addr);
        let reply = ask(
            &mut client,
            json!({"id": "a", "token": "wrong", "method": "runtime.status"}),
        );
        assert_eq!(reply["error"]["code"], "unauthorized");
        client.send(Message::Text("not json".into())).unwrap();
        let Message::Text(text) = client.read().unwrap() else {
            panic!()
        };
        assert!(text.as_str().contains("invalid_request"));
        client.send(Message::Binary(vec![1, 2, 3].into())).unwrap();
        let Message::Text(text) = client.read().unwrap() else {
            panic!()
        };
        assert!(text.as_str().contains("JSON text message"));
        let reply = ask(
            &mut client,
            json!({"id": "b", "token": "secret", "method": "runtime.status"}),
        );
        assert_eq!(reply["ok"], true);
    }

    #[test]
    fn refuses_a_browser_origin_at_the_handshake() {
        let addr = start();
        let mut request = format!("ws://{addr}/").into_client_request().unwrap();
        request
            .headers_mut()
            .insert("origin", "https://any-site.example".parse().unwrap());
        let error = tungstenite::connect(request).unwrap_err().to_string();
        assert!(error.contains("403"), "{error}");
    }

    #[test]
    fn drops_a_connection_that_sends_an_oversized_message() {
        let addr = start();
        let mut client = open(addr);
        let big = "x".repeat(MAX_REQUEST_BYTES + 1);
        let _ = client.send(Message::Text(big.into()));
        assert!(
            client.read().is_err(),
            "the server closes instead of answering"
        );
    }

    #[test]
    fn closes_a_flood_without_answering_or_holding_a_thread() {
        use std::io::Read;
        let addr = start();
        // Raw connections that never finish the handshake each hold a slot
        // until the handshake timeout.
        let held: Vec<TcpStream> = (0..MAX_CONNECTIONS * 2)
            .map(|_| TcpStream::connect(addr).unwrap())
            .collect();
        thread::sleep(Duration::from_millis(300));
        let mut extra = TcpStream::connect(addr).unwrap();
        extra
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut buf = [0u8; 16];
        // Closed at once: end of stream, not a 503 and not a 3 s wait.
        let started = std::time::Instant::now();
        assert_eq!(extra.read(&mut buf).unwrap_or(0), 0);
        assert!(started.elapsed() < Duration::from_secs(2));
        drop(held);
    }

    #[test]
    fn refuses_connections_beyond_the_limit_and_frees_them_on_close() {
        let addr = start();
        let mut held: Vec<Client> = (0..MAX_CONNECTIONS).map(|_| open(addr)).collect();
        let error = tungstenite::connect(format!("ws://{addr}/"))
            .unwrap_err()
            .to_string();
        assert!(error.contains("503"), "{error}");
        // Closing one makes room again.
        let mut first = held.remove(0);
        first.close(None).unwrap();
        let _ = first.read();
        drop(first);
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            match tungstenite::connect(format!("ws://{addr}/")) {
                Ok(_) => break,
                Err(_) if std::time::Instant::now() < deadline => {
                    thread::sleep(Duration::from_millis(50))
                }
                Err(e) => panic!("no room after a close: {e}"),
            }
        }
    }
}
