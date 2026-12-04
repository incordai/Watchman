// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! PROJECT SITES CLOUD TUNNEL (Phase 2) — gives any local project dev server a
//! live public URL (`https://<slug>.sites.incord.ai`, plus an optional custom
//! domain) via `incord-server` without router port-forwarding.
//!
//! How it works:
//! 1. `project_site_publish` claims `<slug>` on the signed-in Incord gateway
//!    (`POST /v1/sites/claim`) using the OS-stored cloud OAuth session (tokens
//!    never reach the WebView).
//! 2. Watchman opens an outbound authenticated WebSocket tunnel to
//!    `GET /v1/sites/{slug}/tunnel` (using `tungstenite` + `ureq::rustls` +
//!    `webpki-roots`, zero new crates).
//! 3. Incoming `TunnelFrame::Req` frames from `incord-server` are forwarded to
//!    `http://127.0.0.1:{local_port}{path}` on concurrent worker threads and
//!    replied to with `TunnelFrame::Res` / `TunnelFrame::Err`.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::AppHandle;
use tungstenite::client::IntoClientRequest;
use tungstenite::protocol::WebSocketConfig;
use tungstenite::{HandshakeError, Message};
use ureq::rustls;

use crate::cloud_session;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const WRITE_TIMEOUT: Duration = Duration::from_secs(20);
const POLL_TIMEOUT: Duration = Duration::from_millis(60);
const LOCAL_HTTP_TIMEOUT: Duration = Duration::from_secs(25);
const STARTUP_WAIT: Duration = Duration::from_secs(6);
const RECONNECT_DELAY: Duration = Duration::from_secs(3);
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;
const MAX_WS_FRAME_BYTES: usize = MAX_BODY_BYTES * 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
enum TunnelFrame {
    Ready {
        slug: String,
        url: String,
    },
    Req {
        id: String,
        method: String,
        path: String,
        headers: Vec<(String, String)>,
        body_b64: String,
    },
    Res {
        id: String,
        status: u16,
        headers: Vec<(String, String)>,
        body_b64: String,
    },
    Err {
        id: String,
        status: u16,
        message: String,
    },
    Ping,
    Pong,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublishedSiteStatus {
    pub folder: String,
    pub slug: String,
    pub url: String,
    pub custom_domain: Option<String>,
    pub local_port: u16,
    pub connected: bool,
    pub last_error: Option<String>,
}

struct TunnelEntry {
    stop: Arc<AtomicBool>,
    status: Arc<Mutex<PublishedSiteStatus>>,
}

fn tunnels() -> &'static Mutex<HashMap<String, TunnelEntry>> {
    static TUNNELS: OnceLock<Mutex<HashMap<String, TunnelEntry>>> = OnceLock::new();
    TUNNELS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn folder_key(folder: &str) -> String {
    let trimmed = folder.trim().replace('\\', "/");
    let stripped = trimmed.trim_end_matches('/');
    if cfg!(windows) {
        stripped.to_ascii_lowercase()
    } else {
        stripped.to_string()
    }
}

pub(crate) fn build_ws_url(gateway_base: &str, slug: &str) -> Result<String, String> {
    let mut parsed = url::Url::parse(gateway_base)
        .map_err(|_| format!("{gateway_base} is not a valid gateway address"))?;
    let ws_scheme = match parsed.scheme() {
        "https" => "wss",
        "http" => "ws",
        other => return Err(format!("Unsupported gateway scheme: {other}")),
    };
    parsed
        .set_scheme(ws_scheme)
        .map_err(|_| "Could not build tunnel WebSocket URL.".to_string())?;
    parsed.set_path(&format!("/v1/sites/{slug}/tunnel"));
    parsed.set_query(None);
    parsed.set_fragment(None);
    Ok(parsed.to_string())
}

// ─── TLS + Plain WebSocket Stream ────────────────────────────────────────────

enum TunnelStream {
    Tcp(TcpStream),
    Tls(Box<rustls::StreamOwned<rustls::ClientConnection, TcpStream>>),
}

impl TunnelStream {
    fn set_read_timeout(&self, timeout: Option<Duration>) {
        match self {
            Self::Tcp(sock) => {
                let _ = sock.set_read_timeout(timeout);
            }
            Self::Tls(tls) => {
                let _ = tls.sock.set_read_timeout(timeout);
            }
        }
    }
}

impl Read for TunnelStream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Self::Tcp(s) => s.read(buf),
            Self::Tls(s) => s.read(buf),
        }
    }
}

impl Write for TunnelStream {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            Self::Tcp(s) => s.write(buf),
            Self::Tls(s) => s.write(buf),
        }
    }

    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Self::Tcp(s) => s.flush(),
            Self::Tls(s) => s.flush(),
        }
    }
}

fn tls_config() -> Result<Arc<rustls::ClientConfig>, String> {
    static CONFIG: OnceLock<Result<Arc<rustls::ClientConfig>, String>> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            let roots = rustls::RootCertStore {
                roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
            };
            rustls::ClientConfig::builder_with_provider(Arc::new(
                rustls::crypto::ring::default_provider(),
            ))
            .with_safe_default_protocol_versions()
            .map(|b| Arc::new(b.with_root_certificates(roots).with_no_client_auth()))
            .map_err(|e| format!("TLS unavailable: {e}"))
        })
        .clone()
}

fn connect_ws(ws_url: &str, bearer: &str) -> Result<tungstenite::WebSocket<TunnelStream>, String> {
    let parsed = url::Url::parse(ws_url).map_err(|e| format!("Invalid tunnel URL: {e}"))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "Tunnel URL has no host.".to_string())?
        .to_string();
    let is_tls = parsed.scheme() == "wss";
    let addr = parsed
        .socket_addrs(|| Some(if is_tls { 443 } else { 80 }))
        .map_err(|e| format!("Could not resolve {host}: {e}"))?
        .into_iter()
        .next()
        .ok_or_else(|| format!("Could not resolve {host}"))?;

    let tcp = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT)
        .map_err(|e| format!("Could not reach Incord cloud ({e})"))?;
    let _ = tcp.set_read_timeout(Some(CONNECT_TIMEOUT));
    let _ = tcp.set_write_timeout(Some(WRITE_TIMEOUT));

    let stream = if is_tls {
        let server_name = rustls::pki_types::ServerName::try_from(host.clone())
            .map_err(|_| format!("{host} is not a valid TLS host name"))?;
        let conn = rustls::ClientConnection::new(tls_config()?, server_name)
            .map_err(|e| format!("TLS connection to {host} failed: {e}"))?;
        let mut tls = rustls::StreamOwned::new(conn, tcp);
        while tls.conn.is_handshaking() {
            tls.conn
                .complete_io(&mut tls.sock)
                .map_err(|e| format!("TLS handshake with {host} failed: {e}"))?;
        }
        TunnelStream::Tls(Box::new(tls))
    } else {
        TunnelStream::Tcp(tcp)
    };

    let mut request = ws_url
        .into_client_request()
        .map_err(|e| format!("Could not build tunnel handshake: {e}"))?;
    let auth_val = tungstenite::http::HeaderValue::from_str(&format!("Bearer {bearer}"))
        .map_err(|_| "Invalid authorization token for tunnel.".to_string())?;
    request.headers_mut().insert("Authorization", auth_val);

    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_WS_FRAME_BYTES))
        .max_frame_size(Some(MAX_WS_FRAME_BYTES));

    match tungstenite::client::client_with_config(request, stream, Some(config)) {
        Ok((socket, _)) => {
            socket.get_ref().set_read_timeout(Some(POLL_TIMEOUT));
            Ok(socket)
        }
        Err(HandshakeError::Failure(tungstenite::Error::Http(resp))) => {
            let code = resp.status().as_u16();
            if code == 401 {
                Err("Your Incord sign-in expired. Sign in again in Settings › Account.".into())
            } else if code == 404 {
                Err("This Incord server does not have Project Sites enabled yet.".into())
            } else {
                Err(format!(
                    "Incord cloud refused the site tunnel (HTTP {code})."
                ))
            }
        }
        Err(e) => Err(format!("Could not open site tunnel: {e}")),
    }
}

// ─── Local HTTP Forwarding ───────────────────────────────────────────────────

fn is_hop_by_hop(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailers"
            | "transfer-encoding"
            | "upgrade"
            | "content-length"
    )
}

type ForwardedHttpResponse = (u16, Vec<(String, String)>, Vec<u8>);

fn forward_local_http(
    local_port: u16,
    method: &str,
    path: &str,
    headers: &[(String, String)],
    body: &[u8],
) -> Result<ForwardedHttpResponse, String> {
    let safe_path = if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{path}")
    };
    let target = format!("http://127.0.0.1:{local_port}{safe_path}");
    let agent = ureq::AgentBuilder::new()
        .timeout(LOCAL_HTTP_TIMEOUT)
        .redirects(0)
        .build();

    let mut req = agent.request(method, &target);
    let mut has_forwarded_proto = false;
    for (k, v) in headers {
        let lower = k.to_ascii_lowercase();
        if is_hop_by_hop(&lower) || lower == "host" || lower == "accept-encoding" {
            continue;
        }
        if lower == "x-forwarded-proto" {
            has_forwarded_proto = true;
        }
        req = req.set(k, v);
    }
    if !has_forwarded_proto {
        req = req.set("x-forwarded-proto", "https");
    }

    let result = if body.is_empty() && matches!(method, "GET" | "HEAD" | "OPTIONS" | "DELETE") {
        req.call()
    } else {
        req.send_bytes(body)
    };

    let response = match result {
        Ok(resp) => resp,
        Err(ureq::Error::Status(_, resp)) => resp,
        Err(e) => {
            return Err(format!(
                "Could not reach local site on port {local_port}: {e}"
            ));
        }
    };

    let status = response.status();
    let mut out_headers = Vec::new();
    for name in response.headers_names() {
        if is_hop_by_hop(&name) {
            continue;
        }
        for val in response.all(&name) {
            out_headers.push((name.clone(), val.to_string()));
        }
    }

    let mut out_body = Vec::new();
    let mut reader = response.into_reader().take((MAX_BODY_BYTES + 1) as u64);
    reader
        .read_to_end(&mut out_body)
        .map_err(|e| format!("Failed reading local site response: {e}"))?;
    if out_body.len() > MAX_BODY_BYTES {
        return Err("Local site response exceeded the 8 MiB tunnel limit.".into());
    }

    Ok((status, out_headers, out_body))
}

// ─── Background Tunnel Worker ────────────────────────────────────────────────

fn run_tunnel_connection(
    ws_url: &str,
    bearer: &str,
    local_port: u16,
    stop: &Arc<AtomicBool>,
    status: &Arc<Mutex<PublishedSiteStatus>>,
    mut initial_ready: Option<&mut Option<mpsc::SyncSender<Result<(), String>>>>,
) -> Result<(), String> {
    let mut socket = connect_ws(ws_url, bearer)?;
    let (out_tx, out_rx) = mpsc::channel::<TunnelFrame>();

    let mut saw_ready = false;

    while !stop.load(Ordering::Relaxed) {
        // Flush any completed HTTP responses or pongs queued by worker threads.
        while let Ok(frame) = out_rx.try_recv() {
            let Ok(text) = serde_json::to_string(&frame) else {
                continue;
            };
            if let Err(e) = socket.send(Message::Text(text.into())) {
                return Err(format!("Tunnel write failed: {e}"));
            }
        }

        match socket.read() {
            Ok(Message::Text(text)) => {
                let Ok(frame) = serde_json::from_str::<TunnelFrame>(&text) else {
                    continue;
                };
                match frame {
                    TunnelFrame::Ready { url, .. } => {
                        saw_ready = true;
                        if let Ok(mut st) = status.lock() {
                            st.connected = true;
                            st.url = url;
                            st.last_error = None;
                        }
                        if let Some(slot) = initial_ready.as_mut() {
                            if let Some(tx) = slot.take() {
                                let _ = tx.send(Ok(()));
                            }
                        }
                    }
                    TunnelFrame::Ping => {
                        let _ = out_tx.send(TunnelFrame::Pong);
                    }
                    TunnelFrame::Req {
                        id,
                        method,
                        path,
                        headers,
                        body_b64,
                    } => {
                        let tx = out_tx.clone();
                        std::thread::spawn(move || {
                            let body = base64::engine::general_purpose::STANDARD
                                .decode(body_b64.as_bytes())
                                .unwrap_or_default();
                            let reply = match forward_local_http(
                                local_port, &method, &path, &headers, &body,
                            ) {
                                Ok((code, res_headers, res_body)) => TunnelFrame::Res {
                                    id,
                                    status: code,
                                    headers: res_headers,
                                    body_b64: base64::engine::general_purpose::STANDARD
                                        .encode(res_body),
                                },
                                Err(msg) => TunnelFrame::Err {
                                    id,
                                    status: 502,
                                    message: msg,
                                },
                            };
                            let _ = tx.send(reply);
                        });
                    }
                    TunnelFrame::Pong | TunnelFrame::Res { .. } | TunnelFrame::Err { .. } => {}
                }
            }
            Ok(Message::Ping(payload)) => {
                let _ = socket.send(Message::Pong(payload));
            }
            Ok(Message::Close(_)) => {
                return Err("Tunnel closed by Incord cloud.".into());
            }
            Ok(_) => {}
            Err(tungstenite::Error::Io(ref io_err))
                if matches!(
                    io_err.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                continue;
            }
            Err(e) => {
                return Err(format!("Tunnel disconnected: {e}"));
            }
        }
    }

    let _ = socket.close(None);
    if !saw_ready {
        if let Some(slot) = initial_ready.as_mut() {
            if let Some(tx) = slot.take() {
                let _ = tx.send(Err("Tunnel stopped before connecting.".into()));
            }
        }
    }
    Ok(())
}

fn sleep_until_stopped(stop: &Arc<AtomicBool>, total: Duration) {
    let deadline = Instant::now() + total;
    while Instant::now() < deadline && !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn stop_existing(key: &str) {
    if let Ok(mut map) = tunnels().lock() {
        if let Some(prev) = map.remove(key) {
            prev.stop.store(true, Ordering::Relaxed);
        }
    }
}

fn claim_site_on_gateway(
    base: &str,
    token: &str,
    slug: &str,
    project_name: &str,
    custom_domain: Option<&str>,
) -> Result<(String, String, Option<String>), String> {
    let payload = json!({
        "slug": slug,
        "project_name": project_name,
        "custom_domain": custom_domain,
    });
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(20))
        .build();
    let result = agent
        .post(&format!("{base}/v1/sites/claim"))
        .set("Authorization", &format!("Bearer {token}"))
        .set("Content-Type", "application/json")
        .send_string(&payload.to_string());

    let response = match result {
        Ok(resp) => resp,
        Err(ureq::Error::Status(_, resp)) => resp,
        Err(e) => return Err(format!("Could not reach Incord cloud: {e}")),
    };
    let status = response.status();
    let text = response.into_string().unwrap_or_default();
    let body: Value = serde_json::from_str(&text).unwrap_or(Value::Null);

    if !(200..300).contains(&status) {
        if status == 401 {
            return Err("Your Incord sign-in expired. Sign in again in Settings › Account.".into());
        }
        return Err(cloud_session::gateway_reason_from(&body, status));
    }

    let claimed_slug = body
        .get("slug")
        .and_then(Value::as_str)
        .unwrap_or(slug)
        .to_string();
    let url = body
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| "Incord cloud did not return a site URL.".to_string())?
        .to_string();
    let claimed_domain = body
        .get("custom_domain")
        .and_then(Value::as_str)
        .map(str::to_string);

    Ok((claimed_slug, url, claimed_domain))
}

// ─── Tauri Commands ──────────────────────────────────────────────────────────

/// Claims `<slug>` on Incord cloud and opens a live outbound tunnel pointing at
/// `http://127.0.0.1:{local_port}` so anyone can visit `https://<slug>.sites.incord.ai`.
#[tauri::command(async)]
pub fn project_site_publish(
    app: AppHandle,
    folder: String,
    slug: String,
    local_port: u16,
    project_name: Option<String>,
    custom_domain: Option<String>,
    gateway_base: Option<String>,
) -> Result<PublishedSiteStatus, String> {
    if local_port == 0 {
        return Err("Start the local site first so Watchman knows its port.".into());
    }
    let clean_slug = slug.trim().to_ascii_lowercase();
    if clean_slug.is_empty() {
        return Err("Choose a link name before publishing.".into());
    }
    let clean_domain = custom_domain
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let display_name = project_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&clean_slug)
        .to_string();

    let (base, token) = cloud_session::active_credentials(&app, gateway_base.as_deref())?;
    let (claimed_slug, site_url, claimed_domain) = claim_site_on_gateway(
        &base,
        &token,
        &clean_slug,
        &display_name,
        clean_domain.as_deref(),
    )?;
    let ws_url = build_ws_url(&base, &claimed_slug)?;

    let key = folder_key(&folder);
    stop_existing(&key);

    let stop = Arc::new(AtomicBool::new(false));
    let status = Arc::new(Mutex::new(PublishedSiteStatus {
        folder: folder.clone(),
        slug: claimed_slug.clone(),
        url: site_url,
        custom_domain: claimed_domain,
        local_port,
        connected: false,
        last_error: None,
    }));

    if let Ok(mut map) = tunnels().lock() {
        map.insert(
            key.clone(),
            TunnelEntry {
                stop: stop.clone(),
                status: status.clone(),
            },
        );
    }

    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);
    let worker_stop = stop.clone();
    let worker_status = status.clone();
    let worker_base = base.clone();
    let worker_app = app.clone();

    std::thread::spawn(move || {
        let mut initial_ready = Some(ready_tx);
        let mut current_token = token;

        while !worker_stop.load(Ordering::Relaxed) {
            let outcome = run_tunnel_connection(
                &ws_url,
                &current_token,
                local_port,
                &worker_stop,
                &worker_status,
                Some(&mut initial_ready),
            );
            if worker_stop.load(Ordering::Relaxed) {
                break;
            }
            let err_msg = outcome
                .err()
                .unwrap_or_else(|| "Tunnel disconnected.".into());
            if let Ok(mut st) = worker_status.lock() {
                st.connected = false;
                st.last_error = Some(err_msg.clone());
            }
            if let Some(tx) = initial_ready.take() {
                let _ = tx.send(Err(err_msg));
            }
            sleep_until_stopped(&worker_stop, RECONNECT_DELAY);
            if worker_stop.load(Ordering::Relaxed) {
                break;
            }
            // Refresh the OAuth token before reconnecting so long sessions survive expiry.
            if let Ok((_, fresh)) =
                cloud_session::active_credentials(&worker_app, Some(&worker_base))
            {
                current_token = fresh;
            }
        }

        if let Ok(mut st) = worker_status.lock() {
            st.connected = false;
        }
    });

    match ready_rx.recv_timeout(STARTUP_WAIT) {
        Ok(Ok(())) => {}
        Ok(Err(err)) => {
            stop_existing(&key);
            return Err(err);
        }
        Err(_) => {
            stop_existing(&key);
            return Err("Timed out waiting for Incord cloud to confirm the site tunnel.".into());
        }
    }

    let snapshot = status
        .lock()
        .map_err(|_| "Could not read site tunnel state.".to_string())?
        .clone();
    Ok(snapshot)
}

/// Stops the live public tunnel for `folder` (keeps the claimed name reserved on
/// the user's account for next time).
#[tauri::command(async)]
pub fn project_site_unpublish(folder: String) -> Result<(), String> {
    stop_existing(&folder_key(&folder));
    Ok(())
}

/// Current live tunnel status for `folder`, or `None` if not published right now.
#[tauri::command(async)]
pub fn project_site_tunnel_status(folder: String) -> Result<Option<PublishedSiteStatus>, String> {
    let key = folder_key(&folder);
    let entry_status = tunnels()
        .lock()
        .ok()
        .and_then(|map| map.get(&key).map(|entry| entry.status.clone()));
    Ok(entry_status.and_then(|st| st.lock().ok().map(|guard| guard.clone())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    #[test]
    fn builds_ws_and_wss_tunnel_urls() {
        assert_eq!(
            build_ws_url("https://api.incord.ai", "recipe-box").unwrap(),
            "wss://api.incord.ai/v1/sites/recipe-box/tunnel"
        );
        assert_eq!(
            build_ws_url("http://127.0.0.1:8080", "demo").unwrap(),
            "ws://127.0.0.1:8080/v1/sites/demo/tunnel"
        );
    }

    fn spawn_tiny_http_server() -> (u16, Arc<AtomicBool>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = stop.clone();

        std::thread::spawn(move || {
            while !stop_flag.load(Ordering::Relaxed) {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(Duration::from_millis(10));
                    continue;
                };
                let _ = stream.set_nonblocking(false);
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut req_line = String::new();
                if reader.read_line(&mut req_line).is_err() {
                    continue;
                }
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                }
                let path = req_line.split_whitespace().nth(1).unwrap_or("/");
                let resp = if path == "/hello" {
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nX-Site-Test: ok\r\nContent-Length: 11\r\nConnection: close\r\n\r\nhello world"
                } else if path == "/redir" {
                    "HTTP/1.1 302 Found\r\nLocation: /hello\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                } else {
                    "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: 7\r\nConnection: close\r\n\r\nmissing"
                };
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });

        (port, stop)
    }

    #[test]
    fn forwards_http_requests_including_non_2xx_and_redirects_to_local_port() {
        let (port, stop) = spawn_tiny_http_server();

        let (status, headers, body) = forward_local_http(port, "GET", "/hello", &[], &[]).unwrap();
        assert_eq!(status, 200);
        assert_eq!(String::from_utf8(body).unwrap(), "hello world");
        assert!(headers
            .iter()
            .any(|(k, v)| k.eq_ignore_ascii_case("x-site-test") && v == "ok"));

        let (status404, _, body404) = forward_local_http(port, "GET", "/nope", &[], &[]).unwrap();
        assert_eq!(status404, 404);
        assert_eq!(String::from_utf8(body404).unwrap(), "missing");

        // Redirects must NOT be followed so the visitor's browser receives the 302 + Location.
        let (status302, redir_headers, _) =
            forward_local_http(port, "GET", "/redir", &[], &[]).unwrap();
        assert_eq!(status302, 302);
        assert!(redir_headers
            .iter()
            .any(|(k, v)| k.eq_ignore_ascii_case("location") && v == "/hello"));

        stop.store(true, Ordering::Relaxed);
    }

    #[test]
    fn tunnel_connection_handles_ready_ping_and_proxied_http_round_trip() {
        let (http_port, http_stop) = spawn_tiny_http_server();

        let ws_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let ws_port = ws_listener.local_addr().unwrap().port();

        let server_thread = std::thread::spawn(move || {
            let (tcp, _) = ws_listener.accept().unwrap();
            let mut ws = tungstenite::accept(tcp).unwrap();

            let ready = serde_json::to_string(&TunnelFrame::Ready {
                slug: "demo".into(),
                url: "https://demo.sites.incord.ai".into(),
            })
            .unwrap();
            ws.send(Message::Text(ready.into())).unwrap();

            let ping = serde_json::to_string(&TunnelFrame::Ping).unwrap();
            ws.send(Message::Text(ping.into())).unwrap();

            let req = serde_json::to_string(&TunnelFrame::Req {
                id: "r1".into(),
                method: "GET".into(),
                path: "/hello".into(),
                headers: vec![],
                body_b64: String::new(),
            })
            .unwrap();
            ws.send(Message::Text(req.into())).unwrap();

            let mut saw_pong = false;
            let mut saw_res = false;
            for _ in 0..4 {
                let Message::Text(txt) = ws.read().unwrap() else {
                    continue;
                };
                match serde_json::from_str::<TunnelFrame>(&txt).unwrap() {
                    TunnelFrame::Pong => saw_pong = true,
                    TunnelFrame::Res {
                        id,
                        status,
                        body_b64,
                        ..
                    } => {
                        assert_eq!(id, "r1");
                        assert_eq!(status, 200);
                        let bytes = base64::engine::general_purpose::STANDARD
                            .decode(body_b64)
                            .unwrap();
                        assert_eq!(String::from_utf8(bytes).unwrap(), "hello world");
                        saw_res = true;
                    }
                    other => panic!("unexpected frame: {other:?}"),
                }
                if saw_pong && saw_res {
                    break;
                }
            }
            assert!(saw_pong, "expected Pong reply");
            assert!(saw_res, "expected proxied HTTP Res reply");
            let _ = ws.close(None);
        });

        let stop = Arc::new(AtomicBool::new(false));
        let status = Arc::new(Mutex::new(PublishedSiteStatus {
            folder: "/work/demo".into(),
            slug: "demo".into(),
            url: String::new(),
            custom_domain: None,
            local_port: http_port,
            connected: false,
            last_error: None,
        }));
        let (ready_tx, ready_rx) = mpsc::sync_channel(1);
        let ws_url = format!("ws://127.0.0.1:{ws_port}/v1/sites/demo/tunnel");

        let client_stop = stop.clone();
        let client_status = status.clone();
        let client_thread = std::thread::spawn(move || {
            let mut slot = Some(ready_tx);
            let _ = run_tunnel_connection(
                &ws_url,
                "test-token",
                http_port,
                &client_stop,
                &client_status,
                Some(&mut slot),
            );
        });

        ready_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        assert!(status.lock().unwrap().connected);
        assert_eq!(status.lock().unwrap().url, "https://demo.sites.incord.ai");

        server_thread.join().unwrap();
        stop.store(true, Ordering::Relaxed);
        client_thread.join().unwrap();
        http_stop.store(true, Ordering::Relaxed);
    }
}
