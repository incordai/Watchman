// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Phone access: the desktop app's runtime on the local network, so a phone on
//! the same Wi-Fi opens the web client (`src/app/mobile`) at
//! `http://<this computer>:<port>/`. Off by default.
//!
//! When on, one more port (`ws::ExtraPort`) listens on every interface beside
//! the runtime's own loopback ports (`launch` in `mod.rs`), on the same
//! registry, token and event hub. A caller from another machine must use a
//! device token: the owner token is accepted only from this machine, on any
//! port (`ws.rs`). Devices are the runtime's own (`devices.rs`), which the
//! owner can also manage through the `devices.*` methods (`methods.rs`).
//!
//! Reached from Settings › Phones & devices (`src/features/phones/`) through
//! the commands at the end of this file. `watchman serve` has an address of
//! its own (`--listen`, `serve.rs`) and no phone access.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::devices::{Access, DeviceInfo};
use super::server::Shared;
use super::{web, ws, Runtime};

pub const FILE: &str = "phone-access.json";
/// The port `watchman serve` also defaults to, so a phone's bookmark reads
/// the same either way.
pub const DEFAULT_PORT: u16 = 6768;
/// Ports below this need administrator rights on most systems.
const MIN_PORT: u16 = 1024;
/// How long closing waits for the port to be free again.
const RELEASE_TIMEOUT: Duration = Duration::from_secs(2);

/// What the owner chose, kept in `phone-access.json` in app data.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub enabled: bool,
    pub port: u16,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            port: DEFAULT_PORT,
        }
    }
}

/// What Settings shows (`phoneAccess.ts` `PhoneAccessStatus`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    pub port: u16,
    /// Whether the port is open now.
    pub listening: bool,
    /// Why phone access isn't as saved: a damaged settings file, or a port
    /// that couldn't be opened when Watchman started.
    pub error: Option<String>,
    /// Where a phone on this network opens Watchman.
    pub urls: Vec<String>,
}

struct Open {
    port: Arc<ws::ExtraPort>,
    addr: SocketAddr,
}

struct State {
    settings: Settings,
    open: Option<Open>,
    error: Option<String>,
}

/// Builds the web client a newly opened port serves.
pub type WebFactory = Box<dyn Fn() -> web::Web + Send + Sync>;

pub struct PhoneAccess {
    path: PathBuf,
    /// Every interface in the app; loopback in tests, so they open nothing
    /// to the network.
    bind_ip: IpAddr,
    shared: Arc<Shared>,
    web: WebFactory,
    state: Mutex<State>,
}

fn read(path: &Path) -> Result<Settings, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| format!("{} is damaged: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings::default()),
        Err(e) => Err(format!("Couldn't read {}: {e}", path.display())),
    }
}

fn write(path: &Path, settings: &Settings) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    let temp = path.with_extension("json.tmp");
    super::discovery::write_private(&temp, &bytes)
        .map_err(|e| format!("Couldn't write {}: {e}", temp.display()))?;
    std::fs::rename(&temp, path).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        format!("Couldn't save {}: {e}", path.display())
    })
}

/// This computer's address on the local network: the interface the system
/// would send from to reach beyond it. Connecting a UDP socket sends nothing;
/// 192.0.2.1 is reserved for documentation (RFC 5737) and never answers.
fn lan_ipv4() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip),
        _ => None,
    }
}

impl PhoneAccess {
    /// Reads the saved settings and opens the port if phone access was on.
    /// Called once by `runtime::start`. Never fails: what went wrong is in
    /// `status().error`, and the rest of the runtime starts regardless.
    pub fn start(path: PathBuf, bind_ip: IpAddr, shared: Arc<Shared>, web: WebFactory) -> Self {
        let (settings, error) = match read(&path) {
            Ok(settings) => (settings, None),
            Err(e) => (Settings::default(), Some(e)),
        };
        let access = Self {
            path,
            bind_ip,
            shared,
            web,
            state: Mutex::new(State {
                settings,
                open: None,
                error,
            }),
        };
        if settings.enabled {
            let opened = access.open(settings.port);
            let mut state = access.lock();
            match opened {
                Ok(open) => state.open = Some(open),
                Err(e) => state.error = Some(e),
            }
        }
        access
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn status(&self) -> Status {
        let state = self.lock();
        let urls = match &state.open {
            None => Vec::new(),
            Some(open) => {
                let ip = if open.addr.ip().is_unspecified() {
                    lan_ipv4().map(IpAddr::V4)
                } else {
                    Some(open.addr.ip())
                };
                ip.map(|ip| vec![format!("http://{}/", SocketAddr::new(ip, open.addr.port()))])
                    .unwrap_or_default()
            }
        };
        Status {
            enabled: state.settings.enabled,
            port: state.settings.port,
            listening: state.open.is_some(),
            error: state.error.clone(),
            urls,
        }
    }

    /// Turns phone access on or off, or moves it to another port. Saved only
    /// once it took effect: a port that can't be opened leaves everything as
    /// it was, and says why.
    pub fn set(&self, next: Settings) -> Result<Status, String> {
        if next.port < MIN_PORT {
            return Err(format!("Choose a port from {MIN_PORT} to 65535."));
        }
        {
            let mut state = self.lock();
            let keep = next.enabled
                && state
                    .open
                    .as_ref()
                    .is_some_and(|open| open.addr.port() == next.port);
            // A move to another port opens the new one before closing the old,
            // so a failure leaves the old one serving.
            let opened = if next.enabled && !keep {
                Some(self.open(next.port)?)
            } else {
                None
            };
            if let Err(e) = write(&self.path, &next) {
                if let Some(open) = opened {
                    close(open);
                }
                return Err(e);
            }
            if !keep {
                if let Some(old) = state.open.take() {
                    close(old);
                }
                state.open = opened;
            }
            state.settings = next;
            state.error = None;
        }
        Ok(self.status())
    }

    fn open(&self, port: u16) -> Result<Open, String> {
        let addr = SocketAddr::new(self.bind_ip, port);
        let listener =
            TcpListener::bind(addr).map_err(|e| format!("Couldn't open port {port}: {e}"))?;
        let extra = Arc::new(ws::ExtraPort::new((self.web)()));
        let addr = ws::serve_extra(listener, self.shared.clone(), extra.clone())
            .map_err(|e| format!("Couldn't open port {port}: {e}"))?;
        Ok(Open { port: extra, addr })
    }
}

impl Drop for PhoneAccess {
    fn drop(&mut self) {
        if let Some(open) = self.lock().open.take() {
            close(open);
        }
    }
}

/// Closes the port and its connections, and waits for the port to be free.
fn close(open: Open) {
    open.port.close();
    // The accept loop notices on its next connection: this one.
    let local = match open.addr.ip() {
        IpAddr::V4(_) => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(_) => IpAddr::V6(Ipv6Addr::LOCALHOST),
    };
    let wake = SocketAddr::new(local, open.addr.port());
    let _ = TcpStream::connect_timeout(&wake, RELEASE_TIMEOUT);
    if !open.port.wait_released(RELEASE_TIMEOUT) {
        eprintln!("[phone access] port {} was slow to close", open.addr.port());
    }
}

/// A device just added, with its token: the only time the token is shown.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddedDevice {
    device: DeviceInfo,
    token: String,
}

fn runtime(app: &AppHandle) -> Result<tauri::State<'_, Runtime>, String> {
    app.try_state::<Runtime>()
        .ok_or_else(|| "Watchman's runtime isn't running, so phones can't connect.".to_string())
}

fn phone(runtime: &Runtime) -> Result<&PhoneAccess, String> {
    runtime.phone.as_ref().ok_or_else(|| {
        "This Watchman runs as a server (watchman serve); its address is set with --listen."
            .to_string()
    })
}

#[tauri::command]
pub fn phone_access_status(app: AppHandle) -> Result<Status, String> {
    let runtime = runtime(&app)?;
    Ok(phone(&runtime)?.status())
}

/// Async so closing a port, which waits for it, runs off the main thread.
#[tauri::command]
pub async fn phone_access_set(app: AppHandle, enabled: bool, port: u16) -> Result<Status, String> {
    let runtime = runtime(&app)?;
    phone(&runtime)?.set(Settings { enabled, port })
}

#[tauri::command]
pub fn phone_devices_list(app: AppHandle) -> Result<Vec<DeviceInfo>, String> {
    Ok(runtime(&app)?.shared.host.devices().list())
}

#[tauri::command]
pub fn phone_devices_add(
    app: AppHandle,
    name: String,
    access: Access,
) -> Result<AddedDevice, String> {
    let (device, token) = runtime(&app)?.shared.host.devices().add(&name, access)?;
    Ok(AddedDevice { device, token })
}

/// Also closes the device's open connections (`ws.rs` checks on every poll).
#[tauri::command]
pub fn phone_devices_revoke(app: AppHandle, id: String) -> Result<bool, String> {
    runtime(&app)?.shared.host.devices().revoke(&id)
}

#[cfg(test)]
mod tests {
    use super::super::devices::Access;
    use super::super::rpc::tests::TestHost;
    use super::super::rpc::Registry;
    use super::*;
    use crate::test_dir::TestDir;
    use serde_json::{json, Value};
    use std::io::{Read, Write};
    use tungstenite::protocol::frame::coding::CloseCode;
    use tungstenite::Message;

    struct Fixture {
        _dir: TestDir,
        path: PathBuf,
        shared: Arc<Shared>,
        token: String,
    }

    /// A runtime's shared state with one full-access device, and where its
    /// phone-access settings live.
    fn fixture(name: &str) -> Fixture {
        let dir = TestDir::new(&format!("phone-{name}"));
        let path = dir.join(FILE);
        let host = TestHost::new();
        let (_, token) = host.devices.add("phone", Access::Full).unwrap();
        let shared = Arc::new(Shared {
            registry: Registry::new(super::super::all_methods()).unwrap(),
            host: Box::new(host),
            token: "owner-secret".into(),
            events: Arc::default(),
            web: None,
        });
        Fixture {
            _dir: dir,
            path,
            shared,
            token,
        }
    }

    fn web_client() -> WebFactory {
        Box::new(|| web::Web {
            assets: Box::new(|path| {
                (path == "index.html").then(|| web::WebFile {
                    bytes: b"<html>phone</html>".to_vec(),
                    mime_type: "text/html".into(),
                })
            }),
            allowed_hosts: vec![],
        })
    }

    fn start(f: &Fixture) -> PhoneAccess {
        PhoneAccess::start(
            f.path.clone(),
            IpAddr::V4(Ipv4Addr::LOCALHOST),
            f.shared.clone(),
            web_client(),
        )
    }

    /// A port no other test in this run can be handed. Asking the system for
    /// port 0 and letting it go gave the same number to whichever test asked
    /// next (every listener in the suite binds port 0), and a port the test
    /// expected to be shut then answered. These come from below the system's
    /// own range (so no bind to port 0 elsewhere takes one), each number
    /// once, and offset by the process so two runs side by side don't meet.
    fn free_port() -> u16 {
        use std::sync::atomic::{AtomicU16, Ordering};
        const FIRST: u16 = 20_000;
        const SPAN: u16 = 10_000;
        static NEXT: AtomicU16 = AtomicU16::new(0);
        let offset = (std::process::id() % 100) as u16 * 97;
        loop {
            let step = NEXT.fetch_add(1, Ordering::SeqCst);
            let port = FIRST + (offset + step) % SPAN;
            if TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok() {
                return port;
            }
        }
    }

    fn on(port: u16) -> Settings {
        Settings {
            enabled: true,
            port,
        }
    }

    fn get_page(port: u16) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        write!(
            stream,
            "GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).unwrap();
        reply
    }

    type Client = tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<TcpStream>>;

    fn connect(port: u16) -> Client {
        tungstenite::connect(format!("ws://127.0.0.1:{port}/"))
            .unwrap()
            .0
    }

    fn ask(client: &mut Client, token: &str) -> Value {
        let request = json!({"id": "r1", "token": token, "method": "notes.list"});
        client
            .send(Message::Text(request.to_string().into()))
            .unwrap();
        loop {
            if let Message::Text(text) = client.read().unwrap() {
                return serde_json::from_str(text.as_str()).unwrap();
            }
        }
    }

    #[test]
    fn is_off_until_turned_on_then_serves_a_phone_and_stays_on_after_a_restart() {
        let f = fixture("on");
        let port = free_port();
        let access = start(&f);
        let status = access.status();
        assert!(!status.enabled && !status.listening, "{status:?}");
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err());

        let status = access.set(on(port)).unwrap();
        assert!(status.enabled && status.listening, "{status:?}");
        assert_eq!(status.urls, [format!("http://127.0.0.1:{port}/")]);
        assert!(get_page(port).contains("<html>phone</html>"));
        let mut phone = connect(port);
        assert_eq!(ask(&mut phone, &f.token)["result"], json!([]));
        assert_eq!(read(&f.path).unwrap(), on(port));

        drop(phone);
        drop(access);
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err());
        let restarted = start(&f);
        assert!(restarted.status().listening);
        assert!(get_page(port).contains("<html>phone</html>"));
    }

    #[test]
    fn turning_it_off_closes_the_port_and_the_phones_on_it() {
        let f = fixture("off");
        let port = free_port();
        let access = start(&f);
        access.set(on(port)).unwrap();
        let mut phone = connect(port);
        assert_eq!(ask(&mut phone, &f.token)["result"], json!([]));

        let status = access
            .set(Settings {
                enabled: false,
                port,
            })
            .unwrap();
        assert!(!status.enabled && !status.listening && status.urls.is_empty());
        let tungstenite::stream::MaybeTlsStream::Plain(stream) = phone.get_ref() else {
            panic!("a plain ws:// connection");
        };
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let closed = loop {
            match phone.read() {
                Ok(Message::Close(frame)) => break frame,
                Ok(_) => continue,
                Err(e) => panic!("expected a close frame, got {e}"),
            }
        };
        assert_eq!(
            closed.map(|frame| frame.code),
            Some(CloseCode::Library(ws::CLOSE_PORT_CLOSED))
        );
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err());
        assert!(!read(&f.path).unwrap().enabled);

        // And the same port opens again straight away.
        assert!(access.set(on(port)).unwrap().listening);
        assert!(get_page(port).contains("<html>phone</html>"));
    }

    #[test]
    fn a_port_that_cant_be_opened_leaves_everything_as_it_was() {
        let f = fixture("taken");
        let taken = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let taken_port = taken.local_addr().unwrap().port();
        let access = start(&f);

        let error = access.set(on(taken_port)).unwrap_err();
        assert!(error.contains(&taken_port.to_string()), "{error}");
        assert!(!access.status().enabled);
        assert!(!f.path.exists(), "nothing saved");

        assert!(access.set(on(80)).unwrap_err().contains("1024"));

        // Moving a working port to a taken one keeps the working one.
        let port = free_port();
        access.set(on(port)).unwrap();
        assert!(access.set(on(taken_port)).is_err());
        let status = access.status();
        assert_eq!((status.port, status.listening), (port, true));
        assert!(get_page(port).contains("<html>phone</html>"));
        assert_eq!(read(&f.path).unwrap(), on(port));
    }

    #[test]
    fn a_damaged_settings_file_is_reported_and_left_alone() {
        let f = fixture("damaged");
        std::fs::write(&f.path, b"{ half").unwrap();
        let status = start(&f).status();
        assert!(!status.enabled && !status.listening);
        assert!(status.error.unwrap().contains("damaged"));
        assert_eq!(std::fs::read(&f.path).unwrap(), b"{ half");
    }

    #[test]
    fn a_port_already_taken_at_startup_is_reported() {
        let f = fixture("startup");
        let taken = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = taken.local_addr().unwrap().port();
        write(&f.path, &on(port)).unwrap();
        let status = start(&f).status();
        assert!(status.enabled && !status.listening, "{status:?}");
        assert!(status.error.unwrap().contains(&port.to_string()));
    }
}
