//! Pure-Rust local HTTP JSON-RPC server (`runtime/server.rs`, zero extra deps, zero `unsafe`, 0 MCP).
//! Listens on `127.0.0.1` and routes `POST /rpc` directly into `dispatch_local_rpc`.

#![deny(unsafe_code)]

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};

use super::methods::dispatch_local_rpc_with_access;
use crate::providers::watchman_data_dir;
use crate::read_owner_token;

const MAX_REQ_BYTES: usize = 4 * 1024 * 1024;
const MAX_ACTIVE_CONNS: usize = 64;

fn runtime_discovery_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("runtime.json"))
}

/// Reads the live Watchman desktop RPC port from `runtime.json` (if written by a running instance).
pub fn discover_local_rpc_port() -> Option<u16> {
    let raw = std::fs::read_to_string(runtime_discovery_path()?).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    val.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok())
}

pub struct LocalRpcServer {
    pub port: u16,
    stop: Arc<AtomicBool>,
    owns_discovery: bool,
}

static LAN_RPC_SERVER: OnceLock<Mutex<Option<LocalRpcServer>>> = OnceLock::new();

impl LocalRpcServer {
    /// Starts the local loopback RPC server (`127.0.0.1:port`, pass `0` for an ephemeral port).
    pub fn start(port: u16) -> Result<Self, String> {
        Self::start_on("127.0.0.1", port, false, !cfg!(test))
    }

    /// Starts a LAN-accessible RPC/WS server (`0.0.0.0:port`) for paired phones on Wi-Fi.
    /// Strict auth is ALWAYS enforced (`lan_mode = true` never allows unauthenticated requests).
    pub fn start_lan(port: u16) -> Result<Self, String> {
        Self::start_on("0.0.0.0", port, true, false)
    }

    fn start_on(
        host: &str,
        port: u16,
        lan_mode: bool,
        write_discovery: bool,
    ) -> Result<Self, String> {
        let listener = TcpListener::bind((host, port)).map_err(|e| e.to_string())?;
        let bound_port = listener.local_addr().map_err(|e| e.to_string())?.port();
        listener
            .set_nonblocking(true)
            .map_err(|e| e.to_string())?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = stop.clone();
        let active_conns = Arc::new(AtomicUsize::new(0));
        let owns_discovery = if write_discovery {
            if let Some(p) = runtime_discovery_path() {
                if let Some(parent) = p.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let doc = json!({
                    "port": bound_port,
                    "pid": std::process::id(),
                    "version": env!("CARGO_PKG_VERSION"),
                });
                std::fs::write(&p, doc.to_string()).is_ok()
            } else {
                false
            }
        } else {
            false
        };
        thread::Builder::new()
            .name(if lan_mode {
                "watchman-lan-rpc-server".into()
            } else {
                "watchman-rpc-server".into()
            })
            .spawn(move || {
                while !stop_flag.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            if active_conns.load(Ordering::Relaxed) >= MAX_ACTIVE_CONNS {
                                drop(stream);
                                continue;
                            }
                            let counter = active_conns.clone();
                            counter.fetch_add(1, Ordering::Relaxed);
                            let _ = thread::Builder::new()
                                .name("watchman-rpc-conn".into())
                                .spawn(move || {
                                    let _ = handle_connection(stream, lan_mode);
                                    counter.fetch_sub(1, Ordering::Relaxed);
                                });
                        }
                        Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(30));
                        }
                        Err(_) => break,
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self {
            port: bound_port,
            stop,
            owns_discovery,
        })
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
        if self.owns_discovery
            && let Some(p) = runtime_discovery_path()
        {
            let _ = std::fs::remove_file(p);
        }
    }
}

impl Drop for LocalRpcServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn read_http_request(stream: &mut TcpStream) -> std::io::Result<Option<(String, String, Vec<u8>)>> {
    let mut raw = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        if raw.len() > MAX_REQ_BYTES {
            return Ok(None);
        }
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            if raw.is_empty() {
                return Ok(None);
            }
            break raw.len();
        }
        raw.extend_from_slice(&chunk[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };
    let head = String::from_utf8_lossy(&raw[..header_end]).into_owned();
    let content_len = head
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("content-length:"))
        .and_then(|l| l.split_once(':'))
        .and_then(|(_, v)| v.trim().parse::<usize>().ok())
        .unwrap_or(0);
    if content_len > MAX_REQ_BYTES {
        return Ok(None);
    }
    let mut body = raw[header_end..].to_vec();
    while body.len() < content_len {
        let need = (content_len - body.len()).min(chunk.len());
        let n = stream.read(&mut chunk[..need])?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    let first_line = head.lines().next().unwrap_or("").to_string();
    Ok(Some((first_line, head, body)))
}

/// Starts, rebinds, or stops the Wi-Fi LAN phone listener (`0.0.0.0:<port>`) cleanly.
pub fn sync_lan_phone_server(enabled: bool, port: u16) -> Result<Option<u16>, String> {
    let slot = LAN_RPC_SERVER.get_or_init(|| Mutex::new(None));
    let mut guard = slot.lock().unwrap_or_else(|e| e.into_inner());
    if !enabled {
        *guard = None;
        return Ok(None);
    }
    if let Some(ref existing) = *guard
        && existing.port == port
    {
        return Ok(Some(existing.port));
    }
    *guard = None;
    let srv = LocalRpcServer::start_lan(port)?;
    let bound = srv.port;
    *guard = Some(srv);
    Ok(Some(bound))
}

fn handle_connection(mut stream: TcpStream, lan_mode: bool) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let Some((first_line, head, body_bytes)) = read_http_request(&mut stream)? else {
        return Ok(());
    };
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    let auth_header = head
        .lines()
        .find(|l| l.to_ascii_lowercase().starts_with("authorization:"))
        .and_then(|l| l.split_once(':').map(|(_, v)| v.trim().to_string()));
    let bearer = auth_header
        .as_deref()
        .and_then(|h| h.strip_prefix("Bearer ").map(str::trim));
    let expected_owner = read_owner_token();

    // Strict auth: owner token grants owner authority; paired devices NEVER escalate to owner.
    // When no owner token exists on disk (e.g. unit test / fresh dev box), loopback is allowed as non-owner.
    enum CallerAuth {
        Owner,
        Device(super::devices::DeviceAccess),
        LocalNoToken,
        Unauthorized,
    }
    let auth = match (expected_owner.as_deref(), bearer) {
        (Some(tok), Some(b)) if super::devices::constant_time_eq(b, tok) => CallerAuth::Owner,
        (_, Some(b)) => match super::phone_link::verify_paired_device_token(b) {
            Some(acc) => CallerAuth::Device(acc),
            None => CallerAuth::Unauthorized,
        },
        (None, None) if !lan_mode => CallerAuth::LocalNoToken,
        (_, None) => CallerAuth::Unauthorized,
    };
    let is_owner = matches!(auth, CallerAuth::Owner);
    let is_full = matches!(
        auth,
        CallerAuth::Owner | CallerAuth::Device(super::devices::DeviceAccess::Full)
    );
    let authorized = !matches!(auth, CallerAuth::Unauthorized);

    if method == "GET" && path == "/health" {
        let body_s = json!({ "ok": true, "service": "watchman-rpc", "ws": true }).to_string();
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body_s}",
            body_s.len()
        );
        return stream.write_all(resp.as_bytes());
    }

    // Allow WebSocket upgrades on BOTH `/` (mobile LAN bridge) and `/ws`:
    // if no Authorization header is sent on upgrade, `serve_ws_session` requires per-frame `{token}`.
    if method == "GET" && (path == "/ws" || path == "/")
        && let Some(ws_key) = head
            .lines()
            .find(|l| l.to_ascii_lowercase().starts_with("sec-websocket-key:"))
            .and_then(|l| l.split_once(':').map(|(_, v)| v.trim().to_string()))
        {
            return super::ws::serve_ws_session(stream, &ws_key, authorized, is_owner, is_full);
        }

    if !authorized {
        let body_s = json!({ "ok": false, "error": { "code": "unauthorized", "message": "Unauthorized" } }).to_string();
        let resp = format!(
            "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body_s}",
            body_s.len()
        );
        return stream.write_all(resp.as_bytes());
    }

    let body = String::from_utf8_lossy(&body_bytes);
    let (status, resp_json) = if method == "POST" && path == "/rpc" {
        match serde_json::from_str::<Value>(&body) {
            Ok(req) => {
                let rpc_method = req.get("method").and_then(Value::as_str).unwrap_or("");
                let params = req.get("params").unwrap_or(&Value::Null);
                match dispatch_local_rpc_with_access(rpc_method, params, is_owner, is_full) {
                    Ok(res) => ("200 OK", json!({ "ok": true, "result": res })),
                    Err((code, msg)) => {
                        let st = if code == "unauthorized" || code == "forbidden" {
                            "403 Forbidden"
                        } else {
                            "400 Bad Request"
                        };
                        (st, json!({ "ok": false, "error": { "code": code, "message": msg } }))
                    }
                }
            }
            Err(_) => ("400 Bad Request", json!({ "ok": false, "error": "Invalid JSON" })),
        }
    } else {
        ("404 Not Found", json!({ "ok": false, "error": "Not found" }))
    };

    let body_s = resp_json.to_string();
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body_s}",
        body_s.len()
    );
    stream.write_all(resp.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_health_and_rpc_over_loopback_http() {
        let srv = LocalRpcServer::start(0).unwrap();
        let url = format!("http://127.0.0.1:{}/health", srv.port);
        let client = crate::client_with_timeout(10_000);
        let v = crate::get_json(&client, &url, None).unwrap();
        assert_eq!(v.get("ok").and_then(Value::as_bool), Some(true));

        let rpc_url = format!("http://127.0.0.1:{}/rpc", srv.port);
        let tok = crate::read_owner_token();
        if tok.is_some() {
            assert!(
                crate::post_json(&client, &rpc_url, json!({ "method": "runtime.status" }), None)
                    .is_err()
            );
        }
        let r = crate::post_json(
            &client,
            &rpc_url,
            json!({ "method": "runtime.status" }),
            tok.as_deref(),
        )
        .unwrap();
        assert_eq!(r.get("ok").and_then(Value::as_bool), Some(true));
        srv.stop();
    }
}
