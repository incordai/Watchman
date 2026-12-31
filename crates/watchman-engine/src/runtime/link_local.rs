//! Desktop outbound loopback WebSocket bridge to `inmem` `ws://127.0.0.1:9180/v1/link/local`
//! + per-phone `LinkDeviceStore` (`link-devices.json`), 1:1 with `src-tauri/src/runtime/link_local.rs`
//!   and `link_devices.rs`. Without this bridge, remote relay-paired phones receive `no_desktop`.

#![deny(unsafe_code)]

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tungstenite::Message;

use super::devices::DeviceAccess;
use super::events::{RuntimeEvent, subscribe_runtime_events, unsubscribe_runtime_events};
use super::methods::dispatch_local_rpc_with_access;
use crate::providers::watchman_data_dir;
use crate::{engine_api, read_owner_token};

const LINK_DEVICES_FILE: &str = "link-devices.json";
const MAX_LINK_DEVICES: usize = 32;
const MAX_SUBS_PER_SESSION: usize = 8;
const RETRY_MIN: Duration = Duration::from_secs(2);
const RETRY_MAX: Duration = Duration::from_secs(60);
const NOT_ALLOWED_MSG: &str = "This phone isn't allowed on this computer yet. Allow it in Watchman on the computer, in Settings › Phones & devices.";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkDevice {
    pub id: String,
    pub name: String,
    pub access: DeviceAccess,
    pub added_at: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkLocalStatus {
    pub connected: bool,
    pub last_error: Option<String>,
}

static BRIDGE_STARTED: AtomicBool = AtomicBool::new(false);
static BRIDGE_STATUS: OnceLock<Mutex<LinkLocalStatus>> = OnceLock::new();

fn status_cell() -> &'static Mutex<LinkLocalStatus> {
    BRIDGE_STATUS.get_or_init(|| Mutex::new(LinkLocalStatus::default()))
}

fn set_bridge_status(connected: bool, last_error: Option<String>) {
    if let Ok(mut g) = status_cell().lock() {
        *g = LinkLocalStatus {
            connected,
            last_error,
        };
    }
}

pub fn link_local_status() -> LinkLocalStatus {
    status_cell()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

fn link_devices_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(LINK_DEVICES_FILE))
}

pub fn load_link_devices() -> Vec<LinkDevice> {
    link_devices_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_link_devices(devices: &[LinkDevice]) -> Result<(), String> {
    let p = link_devices_path().ok_or("Watchman data directory unavailable")?;
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(devices).map_err(|e| e.to_string())?;
    fs::write(p, body).map_err(|e| e.to_string())
}

pub fn allow_link_device(id: &str, name: &str, access: DeviceAccess) -> Result<LinkDevice, String> {
    let id = id.trim();
    let name = name.trim();
    if id.is_empty() || id.len() > 128 {
        return Err("Device id must be 1 to 128 characters.".into());
    }
    if name.is_empty() || name.len() > 64 {
        return Err("Device name must be 1 to 64 characters.".into());
    }
    let mut devices = load_link_devices();
    let dev = if let Some(existing) = devices.iter_mut().find(|d| d.id == id) {
        existing.name = name.to_string();
        existing.access = access;
        existing.clone()
    } else {
        if devices.len() >= MAX_LINK_DEVICES {
            return Err(format!("At most {MAX_LINK_DEVICES} phones; forget one first."));
        }
        let d = LinkDevice {
            id: id.to_string(),
            name: name.to_string(),
            access,
            added_at: crate::current_unix_ms().max(0) as u64,
        };
        devices.push(d.clone());
        d
    };
    save_link_devices(&devices)?;
    Ok(dev)
}

pub fn forget_link_device(id: &str) -> Result<bool, String> {
    let mut devices = load_link_devices();
    let before = devices.len();
    devices.retain(|d| d.id != id);
    if devices.len() == before {
        return Ok(false);
    }
    save_link_devices(&devices)?;
    Ok(true)
}

pub fn lookup_link_device_access(device_id: &str) -> Option<DeviceAccess> {
    load_link_devices()
        .into_iter()
        .find(|d| d.id == device_id)
        .map(|d| d.access)
}

/// Starts the singleton background loopback WebSocket bridge to `inmem /v1/link/local`.
pub fn start_link_local_bridge() {
    if BRIDGE_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = thread::Builder::new()
        .name("watchman-link-local".into())
        .spawn(run_link_local_loop);
}

fn run_link_local_loop() {
    let mut wait = RETRY_MIN;
    loop {
        let ws_url = engine_api::link::local_ws();
        let req_res = if let Some(tok) = read_owner_token() {
            use tungstenite::client::IntoClientRequest;
            ws_url.into_client_request().map(|mut r| {
                if let Ok(hv) = format!("Bearer {tok}").parse() {
                    r.headers_mut().insert("Authorization", hv);
                }
                r
            })
        } else {
            use tungstenite::client::IntoClientRequest;
            ws_url.into_client_request()
        };

        match req_res.and_then(tungstenite::connect) {
            Ok((mut ws, _)) => {
                set_bridge_status(true, None);
                wait = RETRY_MIN;
                let hello = json!({ "t": "hello", "role": "desktop" }).to_string();
                if ws.send(Message::Text(hello.into())).is_err() {
                    set_bridge_status(false, Some("Failed to send hello frame".into()));
                } else {
                    if let tungstenite::stream::MaybeTlsStream::Plain(tcp) = ws.get_mut() {
                        let _ = tcp.set_read_timeout(Some(Duration::from_millis(60)));
                    }
                    let mut subs: BTreeMap<String, Vec<(u64, mpsc::Receiver<RuntimeEvent>)>> =
                        BTreeMap::new();
                    let ended = serve_link_connection(&mut ws, &mut subs);
                    for (_, list) in subs {
                        for (sub_id, _) in list {
                            unsubscribe_runtime_events(sub_id);
                        }
                    }
                    set_bridge_status(false, Some(ended));
                }
            }
            Err(e) => {
                set_bridge_status(false, Some(e.to_string()));
            }
        }
        let until = Instant::now() + wait;
        while Instant::now() < until {
            thread::sleep(Duration::from_millis(120));
        }
        wait = (wait * 2).min(RETRY_MAX);
    }
}

/// Serves one live `/v1/link/local` WebSocket connection, forwarding runtime events and RPC replies.
/// Topic: pwa phone link
fn serve_link_connection(
    ws: &mut tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>,
    subs: &mut BTreeMap<String, Vec<(u64, mpsc::Receiver<RuntimeEvent>)>>,
) -> String {
    loop {
        // Flush pending runtime events to subscribed phone sessions
        for (sid, list) in subs.iter() {
            for (sub_id, rx) in list {
                let mut sent = 0usize;
                while sent < 64
                    && let Ok(ev) = rx.try_recv()
                {
                    let frame = json!({
                        "t": "event",
                        "sid": sid,
                        "sub": sub_id.to_string(),
                        "event": ev.kind,
                        "payload": ev.payload,
                    })
                    .to_string();
                    if ws.send(Message::Text(frame.into())).is_err() {
                        return "Socket closed while forwarding events".into();
                    }
                    sent += 1;
                }
            }
        }

        match ws.read() {
            Ok(Message::Text(txt)) => {
                let Ok(val) = serde_json::from_str::<Value>(txt.as_str()) else {
                    continue;
                };
                let t = val.get("t").and_then(Value::as_str).unwrap_or("");
                if t == "close" {
                    if let Some(sid) = val.get("sid").and_then(Value::as_str)
                        && let Some(removed) = subs.remove(sid)
                    {
                        for (sub_id, _) in removed {
                            unsubscribe_runtime_events(sub_id);
                        }
                    }
                    continue;
                }
                if t != "req" {
                    continue;
                }
                let sid = val.get("sid").and_then(Value::as_str).unwrap_or("").to_string();
                let id = val.get("id").cloned().unwrap_or(Value::Null);
                let dev_id = val
                    .pointer("/device/id")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let method = val.get("method").and_then(Value::as_str).unwrap_or("");
                let params = val.get("params").unwrap_or(&Value::Null);

                let reply = match lookup_link_device_access(dev_id) {
                    None => json!({
                        "t": "res",
                        "sid": sid,
                        "id": id,
                        "ok": false,
                        "error": { "code": "unauthorized", "message": NOT_ALLOWED_MSG }
                    }),
                    Some(access) => {
                        if method == "events.subscribe" {
                            let topics: Vec<String> = params
                                .get("topics")
                                .and_then(Value::as_array)
                                .map(|a| {
                                    a.iter()
                                        .filter_map(Value::as_str)
                                        .map(String::from)
                                        .collect()
                                })
                                .unwrap_or_default();
                            let entry = subs.entry(sid.clone()).or_default();
                            if entry.len() >= MAX_SUBS_PER_SESSION {
                                json!({
                                    "t": "res",
                                    "sid": sid,
                                    "id": id,
                                    "ok": false,
                                    "error": { "code": "busy", "message": "Too many subscriptions for this session." }
                                })
                            } else {
                                let (sub_id, rx) = subscribe_runtime_events(&topics);
                                entry.push((sub_id, rx));
                                // Return string subscription ID so `watchman.incord.ai` (`bridge.ts`) matches `typeof subscription === "string"`.
                                json!({ "t": "res", "sid": sid, "id": id, "ok": true, "result": { "subscription": sub_id.to_string(), "topics": topics } })
                            }
                        } else if method == "events.unsubscribe" {
                            let target_sub = params
                                .get("subscription")
                                .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
                            if let Some(list) = subs.get_mut(&sid) {
                                list.retain(|(s_id, _)| {
                                    if target_sub.is_none_or(|want| want == *s_id) {
                                        unsubscribe_runtime_events(*s_id);
                                        false
                                    } else {
                                        true
                                    }
                                });
                            }
                            json!({ "t": "res", "sid": sid, "id": id, "ok": true, "result": { "unsubscribed": true } })
                        } else {
                            let is_full = matches!(access, DeviceAccess::Full);
                            match dispatch_local_rpc_with_access(method, params, false, is_full) {
                                Ok(result) => json!({ "t": "res", "sid": sid, "id": id, "ok": true, "result": result }),
                                Err((code, message)) => json!({
                                    "t": "res",
                                    "sid": sid,
                                    "id": id,
                                    "ok": false,
                                    "error": { "code": code, "message": message }
                                }),
                            }
                        }
                    }
                };
                if ws.send(Message::Text(reply.to_string().into())).is_err() {
                    return "Socket closed while writing response".into();
                }
            }
            Ok(Message::Ping(p)) => {
                let _ = ws.send(Message::Pong(p));
            }
            Ok(Message::Close(_)) => return "Closed by engine".into(),
            Ok(_) => {}
            Err(tungstenite::Error::Io(ref e))
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(e) => return e.to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies link-device input validation and allow/lookup/forget lifecycle on `link-devices.json`.
    /// Topic: tests
    #[test]
    fn validates_link_device_inputs() {
        assert!(allow_link_device("", "Phone", DeviceAccess::Read).is_err());
        assert!(allow_link_device("dev-1", "", DeviceAccess::Read).is_err());
        let id = format!("link-local-test-{}", std::process::id());
        let dev = allow_link_device(&id, "Test Phone", DeviceAccess::Read).unwrap();
        assert_eq!(dev.access, DeviceAccess::Read);
        assert_eq!(lookup_link_device_access(&id), Some(DeviceAccess::Read));
        assert!(forget_link_device(&id).unwrap());
        assert_eq!(lookup_link_device_access(&id), None);
    }
}
