// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Watchman's runtime API: one method registry, reachable from the CLI today
//! and from a WebSocket and the cloud server later. The plan is in
//! `docs/runtime-api-roadmap.md`.

mod actions;
mod agents;
pub mod arena;
// `browser.rs` checks an agent session's folder with `browser_tab::local_folder` too.
pub(crate) mod browser_tab;
mod chats;
pub mod cli;
pub mod client;
mod code;
mod desk;
pub mod devices;
pub mod discovery;
pub(crate) mod engine;
pub mod events;
pub mod link_devices;
pub mod link_local;
mod link_phones;
mod methods;
mod mobile_extras;
mod mobile_ops;
pub mod mobile_settings;
mod mobile_workspace;
pub mod phone_access;
pub mod rpc;
pub mod serve;
mod server;
mod session_pages;
mod session_writes;
mod turn_answers;
pub mod user_path;
mod web;
mod ws;

use std::io::Write;
use std::net::{Ipv4Addr, SocketAddr, TcpListener};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager};

use crate::session_store::SessionStore;
use rpc::{ErrorCode, Host, Registry, RpcError, RuntimeInfo};

/// What the app keeps to clean up after itself on exit, and what the phone
/// access commands (`phone_access.rs`) reach the running runtime through.
pub struct Runtime {
    pub info: RuntimeInfo,
    data_dir: PathBuf,
    shared: Arc<server::Shared>,
    /// `None` under `watchman serve`, which listens where `--listen` says.
    phone: Option<phone_access::PhoneAccess>,
    /// Watchman's end of the phone link (`link_local.rs`), and the phones it lets in.
    link: Arc<link_local::LinkLocal>,
    link_devices: Arc<link_devices::LinkDeviceStore>,
}

struct AppHost {
    app: AppHandle,
    info: RuntimeInfo,
    devices: devices::DeviceStore,
    data_dir: PathBuf,
    /// The same list `link_local.rs` checks each phone against.
    link_devices: Arc<link_devices::LinkDeviceStore>,
}

impl Host for AppHost {
    fn runtime(&self) -> &RuntimeInfo {
        &self.info
    }
    fn session_store(&self) -> Result<&SessionStore, RpcError> {
        self.app
            .try_state::<SessionStore>()
            .map(|state| state.inner())
            .ok_or_else(|| RpcError::new(ErrorCode::Unavailable, "the session store is not open"))
    }
    fn devices(&self) -> &devices::DeviceStore {
        &self.devices
    }
    fn data_dir(&self) -> &std::path::Path {
        &self.data_dir
    }
    fn app(&self) -> Option<&AppHandle> {
        Some(&self.app)
    }
    fn link_devices(&self) -> Option<&link_devices::LinkDeviceStore> {
        Some(&self.link_devices)
    }
}

/// Every method this Watchman serves: the reads, then what changes things.
fn all_methods() -> Vec<rpc::Method> {
    let mut all = methods::all();
    all.extend(session_pages::all());
    all.extend(actions::all());
    all.extend(code::all());
    all.extend(desk::all());
    all.extend(engine::all());
    all.extend(agents::all());
    all.extend(session_writes::all());
    all.extend(turn_answers::all());
    all.extend(link_phones::all());
    all.extend(chats::all());
    all.extend(browser_tab::all());
    all.extend(mobile_settings::all());
    all.extend(mobile_extras::all());
    all.extend(mobile_workspace::all());
    all.extend(mobile_ops::all());
    all
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 244 random bits, as `control.rs` makes its tokens.
fn new_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// Starts listening on loopback and publishes `runtime.json` in app data.
pub fn start(app: &AppHandle) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let info = RuntimeInfo {
        runtime_id: uuid::Uuid::new_v4().to_string(),
        pid: std::process::id(),
        version: app.package_info().version.to_string(),
        started_at: now_millis(),
    };
    // A damaged devices.json stops the runtime with its own error rather
    // than starting with no devices and overwriting it on the next change.
    let devices = devices::DeviceStore::open(data_dir.join(devices::FILE))?;
    // As devices.json: a damaged list stops the runtime rather than letting
    // no phone in and overwriting the owner's choices on the next change.
    let link_devices = Arc::new(link_devices::LinkDeviceStore::open(
        data_dir.join(link_devices::FILE),
    )?);
    let host = AppHost {
        app: app.clone(),
        info: info.clone(),
        devices,
        data_dir: data_dir.clone(),
        link_devices: link_devices.clone(),
    };
    let hub = Arc::new(events::Hub::default());
    forward_app_events(app, hub.clone());
    engine::forward_owner_stream(hub.clone(), engine::default_origin());
    engine::forward_notifications(hub.clone(), engine::default_origin());
    let serving = serve::options();
    let ws_listen = serving.map_or(ANY_LOOPBACK_PORT, |options| options.listen);
    // A server hands out the web client on its WebSocket's port.
    let web = serving.map(|options| web::Web {
        assets: web_assets(app.clone()),
        allowed_hosts: options.allow_hosts.clone(),
    });
    let (ws_endpoint, shared) = launch(&data_dir, Box::new(host), hub, ws_listen, web)?;
    if let Some(options) = serving {
        let ws_str = ws_endpoint.to_string();
        let line = serve::ready_line(&info, options.listen, &ws_str);
        // A supervisor that closed stdout has no one to tell.
        let mut out = std::io::stdout();
        let _ = writeln!(out, "{line}");
        let _ = out.flush();
        serve::print_tty_banner(&info, options.listen, &ws_str);
    }
    let phone = serving.is_none().then(|| {
        let app = app.clone();
        phone_access::PhoneAccess::start(
            data_dir.join(phone_access::FILE),
            std::net::IpAddr::V4(Ipv4Addr::UNSPECIFIED),
            shared.clone(),
            Box::new(move || web::Web {
                assets: web_assets(app.clone()),
                // A phone reaches this computer by its IP address.
                allowed_hosts: Vec::new(),
            }),
        )
    });
    let link = link_local::LinkLocal::start(
        shared.clone(),
        link_devices.clone(),
        engine::default_origin(),
    );
    app.manage(Runtime {
        info,
        data_dir,
        shared,
        phone,
        link,
        link_devices,
    });
    Ok(())
}

const ANY_LOOPBACK_PORT: SocketAddr = SocketAddr::new(std::net::IpAddr::V4(Ipv4Addr::LOCALHOST), 0);

/// The web client's files: the app's own, as bundled into this binary (a dev
/// build reads them from `dist`). Paths reach here already sanitized
/// (`web::asset_path`); an HTML fallback for a missing file is not a file.
fn web_assets(app: AppHandle) -> web::Assets {
    Box::new(move |path: &str| {
        let asset = app.asset_resolver().get(path.to_string())?;
        if asset.mime_type.starts_with("text/html") && !path.ends_with(".html") {
            return None;
        }
        Some(web::WebFile {
            bytes: asset.bytes,
            mime_type: asset.mime_type,
        })
    })
}

/// Passes what the app emits to its window (terminal output and
/// reminder changes) on to WebSocket subscribers, unchanged.
fn forward_app_events<R: tauri::Runtime>(app: &AppHandle<R>, hub: Arc<events::Hub>) {
    use tauri::Listener;
    for (_, names) in events::TOPICS {
        for name in *names {
            let hub = hub.clone();
            app.listen_any(*name, move |event| {
                let payload = serde_json::from_str(event.payload())
                    .unwrap_or_else(|_| serde_json::Value::String(event.payload().to_string()));
                hub.publish(name, payload);
            });
        }
    }
}

/// Serves `host` over both transports, and publishes them in `data_dir`. The
/// line transport is always on a fresh loopback port; the WebSocket on
/// `ws_listen` (`watchman serve --listen`). Both share one registry, one token
/// and one event hub, as does phone access's port (`phone_access.rs`). Returns
/// the WebSocket's address and that shared state.
fn launch(
    data_dir: &std::path::Path,
    host: Box<dyn Host>,
    hub: Arc<events::Hub>,
    ws_listen: SocketAddr,
    web: Option<web::Web>,
) -> Result<(SocketAddr, Arc<server::Shared>), String> {
    let info = host.runtime().clone();
    let token = new_token();
    let line = TcpListener::bind(ANY_LOOPBACK_PORT).map_err(|e| e.to_string())?;
    let websocket =
        TcpListener::bind(ws_listen).map_err(|e| format!("couldn't listen on {ws_listen}: {e}"))?;
    let shared = Arc::new(server::Shared {
        registry: Registry::new(all_methods())?,
        host,
        token: token.clone(),
        events: hub,
        web,
    });
    let endpoint = server::serve(line, shared.clone()).map_err(|e| e.to_string())?;
    let ws_endpoint = ws::serve(websocket, shared.clone()).map_err(|e| e.to_string())?;
    discovery::write(
        data_dir,
        &discovery::Discovery {
            schema: discovery::SCHEMA,
            runtime_id: info.runtime_id,
            pid: info.pid,
            endpoint: endpoint.to_string(),
            token,
            started_at: info.started_at,
            version: info.version,
            ws_endpoint: Some(ws_endpoint.to_string()),
        },
    )?;
    Ok((ws_endpoint, shared))
}

/// Removes `runtime.json` on exit, if it is still this runtime's.
pub fn stop(app: &AppHandle) {
    if let Some(runtime) = app.try_state::<Runtime>() {
        runtime.link.stop();
        if let Err(e) = discovery::remove_if_owned(&runtime.data_dir, &runtime.info.runtime_id) {
            eprintln!("[runtime] couldn't remove the runtime file: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::rpc::tests::TestHost;
    use super::*;
    use crate::test_dir::TestDir;
    use serde_json::Value;

    fn run_cli(args: &[&str], dir: &std::path::Path) -> (i32, Value) {
        let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        let mut out = Vec::new();
        let code = cli::run(&args, Some(dir), &mut out);
        (code, serde_json::from_slice(&out).unwrap())
    }

    /// A runtime serving a test store, published in a fresh folder. Its pid is
    /// this test process, so the CLI sees it as running.
    fn live(name: &str) -> TestDir {
        live_with_events(name).0
    }

    /// As `live`, with the hub its subscribers listen on.
    fn live_with_events(name: &str) -> (TestDir, Arc<events::Hub>) {
        let dir = TestDir::new(&format!("runtime-{name}"));
        let mut host = TestHost::new();
        host.info.pid = std::process::id();
        let hub = Arc::new(events::Hub::default());
        launch(&dir, Box::new(host), hub.clone(), ANY_LOOPBACK_PORT, None).unwrap();
        (dir, hub)
    }

    #[test]
    fn a_server_listens_where_it_was_told_and_says_when_it_cannot() {
        let dir = TestDir::new("runtime-listen");
        let port = TcpListener::bind(ANY_LOOPBACK_PORT)
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let listen = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        let (ws, _) = launch(
            &dir,
            Box::new(TestHost::new()),
            Arc::default(),
            listen,
            None,
        )
        .unwrap();
        assert_eq!(ws, listen);
        let found = discovery::read(&dir).unwrap().unwrap();
        assert_eq!(
            found.ws_endpoint.as_deref(),
            Some(listen.to_string().as_str())
        );
        // The CLI's line transport stays on its own loopback port.
        assert_ne!(found.endpoint, listen.to_string());
        // The port is now taken: a second server is told so, by address.
        let error = launch(
            &dir,
            Box::new(TestHost::new()),
            Arc::default(),
            listen,
            None,
        )
        .err()
        .expect("a taken port is refused");
        assert!(error.contains(&listen.to_string()), "{error}");
        // And it left the first server's runtime.json alone.
        assert_eq!(discovery::read(&dir).unwrap().unwrap(), found);
    }

    #[test]
    fn the_cli_reaches_a_live_runtime_end_to_end() {
        let dir = live("e2e");
        let (code, out) = run_cli(&["status"], &dir);
        assert_eq!(code, cli::EXIT_OK, "{out}");
        assert_eq!(out["result"]["status"], "running");
        assert!(!out
            .to_string()
            .contains(&discovery::read(&dir).unwrap().unwrap().token));

        let (code, out) = run_cli(&["methods"], &dir);
        assert_eq!(code, cli::EXIT_OK, "{out}");
        let names: Vec<&str> = out["result"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["name"].as_str().unwrap())
            .collect();
        assert!(
            names.contains(&"notes.list") && names.contains(&"runtime.methods"),
            "{names:?}"
        );

        let (code, out) = run_cli(&["call", "runtime.status"], &dir);
        assert_eq!(code, cli::EXIT_OK);
        assert_eq!(out["result"]["runtimeId"], "rt-test");

        let (code, out) = run_cli(&["call", "notes.list", "--request-id", "req-1"], &dir);
        assert_eq!(code, cli::EXIT_OK, "{out}");
        assert_eq!(out["id"], "req-1");
        assert_eq!(out["result"], serde_json::json!([]));

        let (code, out) = run_cli(
            &["call", "notes.get", "--params", r#"{"id":"missing"}"#],
            &dir,
        );
        assert_eq!(code, cli::EXIT_FAILED);
        assert_eq!(out["error"]["code"], "not_found");

        let (code, out) = run_cli(&["call", "no.such"], &dir);
        assert_eq!(code, cli::EXIT_FAILED);
        assert_eq!(out["error"]["code"], "method_not_found");
    }

    /// Holds a live runtime for 20 s in the folder named by
    /// WATCHMAN_RUNTIME_CHECK_DIR, so the real `watchman-cli` binary can be
    /// run against it from a shell.
    #[test]
    #[ignore = "a helper for checking the real CLI binary by hand"]
    fn hold_a_live_runtime() {
        let Some(dir) = std::env::var_os("WATCHMAN_RUNTIME_CHECK_DIR") else {
            return;
        };
        let dir = PathBuf::from(dir);
        let mut host = TestHost::new();
        host.info.pid = std::process::id();
        launch(
            &dir,
            Box::new(host),
            Arc::default(),
            ANY_LOOPBACK_PORT,
            None,
        )
        .unwrap();
        println!("RUNTIME_READY");
        std::thread::sleep(std::time::Duration::from_secs(20));
    }

    /// Serves the built web client (`../dist`) from a throwaway runtime, with
    /// an in-memory store holding one session and one note, on
    /// 127.0.0.1:WATCHMAN_WEB_CHECK_PORT for WATCHMAN_WEB_CHECK_SECONDS, so a
    /// real browser can be pointed at it. The port is opened as the desktop
    /// app opens it: the runtime on loopback, then phone access turned on
    /// (`phone_access.rs`), bound to loopback here so nothing reaches the
    /// network. A `full` device token is written to
    /// WATCHMAN_WEB_CHECK_TOKEN_FILE.
    #[test]
    #[ignore = "a helper for checking the web client in a real browser"]
    fn serve_the_web_client_for_a_browser() {
        let (Some(port), Some(token_file)) = (
            std::env::var("WATCHMAN_WEB_CHECK_PORT").ok(),
            std::env::var_os("WATCHMAN_WEB_CHECK_TOKEN_FILE"),
        ) else {
            return;
        };
        let seconds: u64 = std::env::var("WATCHMAN_WEB_CHECK_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(60);
        let dist = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist");
        let dir = TestDir::new("web-check");
        // A small repository, so Explorer has a file to open and Changes has
        // a commit and an edit to show (`runtime/code.rs`). In a folder of its
        // own: `dir` is the data folder, which code.rs refuses to read.
        let project_dir = TestDir::new("web-check-project");
        let project = project_dir.path().to_path_buf();
        std::fs::create_dir_all(project.join("src")).unwrap();
        std::fs::write(project.join("src/main.rs"), "fn main() {}\n").unwrap();
        std::fs::write(project.join("README.md"), "# Web check\n").unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &["add", "."],
            &["commit", "-q", "-m", "Start the web check project"],
        ] {
            let ok = std::process::Command::new("git")
                .args(args)
                .current_dir(&project)
                .env("GIT_AUTHOR_NAME", "check")
                .env("GIT_AUTHOR_EMAIL", "check@example.com")
                .env("GIT_COMMITTER_NAME", "check")
                .env("GIT_COMMITTER_EMAIL", "check@example.com")
                .status()
                .is_ok_and(|status| status.success());
            assert!(ok, "git {args:?} failed in the check project");
        }
        std::fs::write(
            project.join("README.md"),
            "# Web check\n\nEdited from the desk.\n",
        )
        .unwrap();
        let mut host = TestHost::new();
        host.info.pid = std::process::id();
        host.data_dir = dir.path().to_path_buf();
        {
            let conn = host.store.as_ref().unwrap().lock_conn().unwrap();
            // A session in a real folder: the phone app lists it as a project,
            // shows its conversation, and opens a shell there. Its cwd is
            // stored with forward slashes, as the app saves every cwd
            // (sessionStore.ts `normalizeProjectPath`).
            let session: crate::session_store::SessionUpsert =
                serde_json::from_value(serde_json::json!({
                    "id": "web-check-session",
                    "cwd": project.to_string_lossy().replace('\\', "/"),
                    "harness": "claude",
                    "model": "claude:opus",
                    "modelSettings": {},
                    "runtimeMode": "supervised",
                    "title": "Checked from a phone",
                    "blocks": [
                        {"id": "u1", "role": "user", "text": "Does the phone show this?"},
                        {"id": "a1", "role": "assistant", "text": "It does, **read-only**."}
                    ],
                }))
                .unwrap();
            crate::session_store::upsert_session(&conn, &session).unwrap();
            crate::notes::upsert_note(
                &conn,
                &crate::notes::NoteUpsert {
                    id: "web-check".into(),
                    title: "Seen from the browser".into(),
                    body: "Served over the WebSocket.".into(),
                    tags: vec!["web".into()],
                    source_session_id: None,
                    source_cwd: None,
                    chat_group: None,
                },
            )
            .unwrap();
        }
        let (_, token) = host
            .devices
            .add("browser check", devices::Access::Full)
            .unwrap();
        std::fs::write(token_file, token).unwrap();
        let web = move || {
            let dist = dist.clone();
            web::Web {
                assets: Box::new(move |path: &str| {
                    let bytes = std::fs::read(dist.join(path)).ok()?;
                    let mime_type = match path.rsplit('.').next() {
                        Some("html") => "text/html",
                        Some("js") => "text/javascript",
                        Some("css") => "text/css",
                        Some("svg") => "image/svg+xml",
                        Some("png") => "image/png",
                        Some("woff2") => "font/woff2",
                        Some("json") => "application/json",
                        Some("wasm") => "application/wasm",
                        _ => "application/octet-stream",
                    };
                    Some(web::WebFile {
                        bytes,
                        mime_type: mime_type.into(),
                    })
                }),
                allowed_hosts: vec![],
            }
        };
        // The memory engine's owner stream and notifications, from the
        // engine on this machine, as the app passes them on.
        let hub = Arc::new(events::Hub::default());
        engine::forward_owner_stream(hub.clone(), engine::default_origin());
        engine::forward_notifications(hub.clone(), engine::default_origin());
        let (_, shared) = launch(&dir, Box::new(host), hub, ANY_LOOPBACK_PORT, None).unwrap();
        let phone = phone_access::PhoneAccess::start(
            dir.join(phone_access::FILE),
            std::net::IpAddr::V4(Ipv4Addr::LOCALHOST),
            shared,
            Box::new(web),
        );
        let status = phone
            .set(phone_access::Settings {
                enabled: true,
                port: port.parse().unwrap(),
            })
            .unwrap();
        assert!(status.listening, "{status:?}");
        println!("WEB_CHECK_READY");
        std::thread::sleep(std::time::Duration::from_secs(seconds));
    }

    #[test]
    fn what_the_app_emits_reaches_a_websocket_subscriber() {
        use tauri::Emitter;
        use tungstenite::Message;
        let (dir, hub) = live_with_events("events-e2e");
        let app = tauri::test::mock_app();
        forward_app_events(app.handle(), hub);
        let found = discovery::read(&dir).unwrap().unwrap();
        let ws = found.ws_endpoint.clone().unwrap();
        let (mut socket, _) = tungstenite::connect(format!("ws://{ws}/")).unwrap();
        let mut ask = |request: Value| -> Value {
            socket
                .send(Message::Text(request.to_string().into()))
                .unwrap();
            let Message::Text(text) = socket.read().unwrap() else {
                panic!("expected text")
            };
            serde_json::from_str(text.as_str()).unwrap()
        };
        let reply = ask(serde_json::json!({
            "id": "s1", "token": found.token, "method": "events.subscribe",
            "params": {"topics": ["terminal"]},
        }));
        assert_eq!(reply["ok"], true, "{reply}");
        let subscription = reply["result"]["subscription"]
            .as_str()
            .unwrap()
            .to_string();

        // Exactly as pty.rs emits a terminal's output to its window.
        app.handle()
            .emit(
                "pty-data",
                serde_json::json!({"id": "t1", "data": "aGVsbG8="}),
            )
            .unwrap();
        app.handle().emit("watchman:reminders-changed", ()).unwrap();
        let Message::Text(text) = socket.read().unwrap() else {
            panic!("expected the event")
        };
        let event: Value = serde_json::from_str(text.as_str()).unwrap();
        assert_eq!(event["subscription"], subscription.as_str());
        assert_eq!(event["topic"], "terminal");
        assert_eq!(event["event"], "pty-data");
        assert_eq!(
            event["payload"],
            serde_json::json!({"id": "t1", "data": "aGVsbG8="})
        );

        // The line transport points at the WebSocket instead.
        let line = client::call(
            &found,
            "x",
            "events.subscribe",
            serde_json::json!({"topics": ["terminal"]}),
        )
        .unwrap();
        assert_eq!(line["error"]["code"], "invalid_request");
        assert!(line["error"]["message"]
            .as_str()
            .unwrap()
            .contains("WebSocket"));
    }

    #[test]
    fn a_session_the_window_saves_is_announced_to_sessions_subscribers() {
        let app = tauri::test::mock_app();
        let hub = Arc::new(events::Hub::default());
        forward_app_events(app.handle(), hub.clone());
        let (subscription, rx) = hub.subscribe(vec!["sessions".into()]).unwrap();
        let store = crate::session_store::SessionStore::open_in_memory().unwrap();
        let session = crate::session_store::SessionUpsert {
            id: "desk-1".into(),
            cwd: "/work/app".into(),
            harness: "claude".into(),
            model: "default".into(),
            model_settings: serde_json::json!({}),
            runtime_mode: "supervised".into(),
            title: "Started on the desktop".into(),
            provider_session_id: None,
            provider_account_id: None,
            blocks: serde_json::json!([{ "id": "b1", "role": "user", "text": "hello" }]),
            context_used: None,
            context_window: None,
            branch: None,
            worktree_cwd: None,
            worktree_removed: false,
            linked_work_item: None,
            automation_id: None,
            memory_link: None,
        };

        // As the window's `session_upsert` saves a new chat.
        crate::session_store::upsert_and_announce(app.handle(), &store, &session).unwrap();

        let event = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("the save reaches a phone subscribed to sessions");
        assert_eq!(event["subscription"], subscription.as_str());
        assert_eq!(event["topic"], "sessions");
        assert_eq!(event["event"], crate::session_store::CHANGED);
        assert_eq!(
            event["payload"],
            serde_json::json!({ "sessionId": "desk-1", "cwd": "/work/app" })
        );
    }

    /// A RUNNING TURN REACHES THE PHONE. The window hands its newest blocks to
    /// `session_stream_push`; a phone subscribed to "sessions" must receive
    /// them, whole, as `watchman:session-stream`. (Emitted from the window's
    /// own JavaScript, they never arrived: a live probe saw nothing in 60 s.)
    #[test]
    fn a_running_turn_streams_to_a_phone_subscribed_to_sessions() {
        let app = tauri::test::mock_app();
        let hub = Arc::new(events::Hub::default());
        forward_app_events(app.handle(), hub.clone());
        let (subscription, rx) = hub.subscribe(vec!["sessions".into()]).unwrap();
        let blocks =
            serde_json::json!([{ "id": "b9", "role": "assistant", "text": "working on it" }]);

        crate::sessions_live::session_stream_push(
            app.handle().clone(),
            "desk-1".into(),
            blocks.clone(),
            Some(1_700.0),
        )
        .unwrap();

        let event = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("the running turn reaches a phone subscribed to sessions");
        assert_eq!(event["subscription"], subscription.as_str());
        assert_eq!(event["event"], crate::sessions_live::STREAM);
        // With the agent's last request time, for the phone's cache circle.
        assert_eq!(
            event["payload"],
            serde_json::json!({ "sessionId": "desk-1", "blocks": blocks, "cacheUsedAt": 1_700.0 })
        );
        assert!(
            crate::sessions_live::session_stream_push(
                app.handle().clone(),
                "../x".into(),
                blocks,
                None
            )
            .is_err(),
            "a bad session id is refused"
        );
    }

    /// A CHAT IS LIVE BOTH WAYS. The window pushes the chat it runs with
    /// `chat_stream_push`; a phone pushes its own with `chats.push`, which
    /// announces it the same way (`chats_live::push`). Either way the window
    /// hears it as an app event and a phone subscribed to "chats" receives it.
    /// `chats.push` changes what other devices show, so a read-only device is
    /// refused it.
    #[test]
    fn a_chat_streams_both_ways_between_the_window_and_a_phone() {
        use tauri::Listener;
        let app = tauri::test::mock_app();
        let hub = Arc::new(events::Hub::default());
        forward_app_events(app.handle(), hub.clone());
        let (_subscription, rx) = hub.subscribe(vec!["chats".into()]).unwrap();
        let (window_tx, window_rx) = std::sync::mpsc::channel::<String>();
        app.listen_any(crate::chats_live::STREAM, move |event| {
            let _ = window_tx.send(event.payload().to_string());
        });
        let chat = |text: &str| serde_json::json!({ "id": "wchat-live1", "title": "t", "messages": [{ "id": "m1", "role": "assistant", "text": text, "at": 1 }] });
        let wait = std::time::Duration::from_secs(5);

        // Desktop to phone: the window's command.
        crate::chats_live::chat_stream_push(
            app.handle().clone(),
            chat("from the desk"),
            "page-desk".into(),
        )
        .unwrap();
        let event = rx
            .recv_timeout(wait)
            .expect("the window's chat reaches a phone subscribed to chats");
        assert_eq!(event["event"], crate::chats_live::STREAM);
        assert_eq!(event["payload"]["origin"], "page-desk");
        assert_eq!(
            event["payload"]["chat"]["messages"][0]["text"],
            "from the desk"
        );
        window_rx
            .recv_timeout(wait)
            .expect("and the window hears its own push, which it skips by origin");

        // Phone to desktop: what `chats.push` announces.
        crate::chats_live::push(app.handle(), &chat("from the phone"), "page-phone").unwrap();
        let heard: serde_json::Value = serde_json::from_str(
            &window_rx
                .recv_timeout(wait)
                .expect("the phone's chat reaches the window"),
        )
        .unwrap();
        assert_eq!(heard["origin"], "page-phone");
        assert_eq!(heard["chat"]["messages"][0]["text"], "from the phone");
        let event = rx
            .recv_timeout(wait)
            .expect("and every other phone subscribed to chats");
        assert_eq!(
            event["payload"]["chat"]["messages"][0]["text"],
            "from the phone"
        );

        let registry = rpc::Registry::new(all_methods()).unwrap();
        assert!(
            registry.writes("chats.push", &serde_json::json!({})),
            "a read-only device may not push a chat"
        );
    }

    #[test]
    fn the_owner_adds_a_device_from_the_cli_and_revokes_it() {
        use tungstenite::Message;
        let dir = live("devices-e2e");
        // What a device may do is always chosen: no access, no device.
        let (code, refused) = run_cli(
            &["call", "devices.add", "--params", r#"{"name":"phone"}"#],
            &dir,
        );
        assert_eq!(code, cli::EXIT_FAILED);
        assert_eq!(refused["error"]["code"], "invalid_params");
        let (code, added) = run_cli(
            &[
                "call",
                "devices.add",
                "--params",
                r#"{"name":"phone","access":"read"}"#,
            ],
            &dir,
        );
        assert_eq!(code, cli::EXIT_OK, "{added}");
        assert_eq!(added["result"]["access"], "read");
        let token = added["result"]["token"].as_str().unwrap().to_string();
        let id = added["result"]["id"].as_str().unwrap().to_string();

        let (_, listed) = run_cli(&["call", "devices.list"], &dir);
        assert_eq!(listed["result"][0]["name"], "phone");
        assert!(
            !listed.to_string().contains(&token),
            "the list never carries a token"
        );

        // The device's token works on the WebSocket, as a phone would use it.
        let found = discovery::read(&dir).unwrap().unwrap();
        let ws = found.ws_endpoint.clone().unwrap();
        let ask = |token: &str| -> Value {
            let (mut socket, _) = tungstenite::connect(format!("ws://{ws}/")).unwrap();
            let request =
                serde_json::json!({"id": "d", "token": token, "method": "runtime.status"});
            socket
                .send(Message::Text(request.to_string().into()))
                .unwrap();
            let Message::Text(text) = socket.read().unwrap() else {
                panic!("expected text")
            };
            serde_json::from_str(text.as_str()).unwrap()
        };
        assert_eq!(ask(&token)["ok"], true);

        let (code, _) = run_cli(
            &[
                "call",
                "devices.revoke",
                "--params",
                &serde_json::json!({"id": id}).to_string(),
            ],
            &dir,
        );
        assert_eq!(code, cli::EXIT_OK);
        assert_eq!(ask(&token)["error"]["code"], "unauthorized");
        let (code, again) = run_cli(
            &[
                "call",
                "devices.revoke",
                "--params",
                &serde_json::json!({"id": id}).to_string(),
            ],
            &dir,
        );
        assert_eq!(code, cli::EXIT_FAILED);
        assert_eq!(again["error"]["code"], "not_found");
    }

    #[test]
    fn the_websocket_serves_the_same_methods_with_the_same_token() {
        use tungstenite::Message;
        let dir = live("ws-e2e");
        let found = discovery::read(&dir).unwrap().unwrap();
        let ws = found
            .ws_endpoint
            .clone()
            .expect("the runtime file names the WebSocket");
        assert_ne!(ws, found.endpoint);
        let (mut socket, _) = tungstenite::connect(format!("ws://{ws}/")).unwrap();
        let request =
            serde_json::json!({"id": "w1", "token": found.token, "method": "runtime.methods"});
        socket
            .send(Message::Text(request.to_string().into()))
            .unwrap();
        let Message::Text(text) = socket.read().unwrap() else {
            panic!("expected text")
        };
        let reply: Value = serde_json::from_str(text.as_str()).unwrap();
        assert_eq!(reply["ok"], true);
        // The same answer the line transport gives.
        let line = client::call(&found, "w1", "runtime.methods", serde_json::json!({})).unwrap();
        assert_eq!(reply["result"], line["result"]);
    }

    #[test]
    fn the_cli_notices_a_different_runtime_answering() {
        let dir = live("restarted");
        // A runtime file that names another runtime id at the same endpoint,
        // as after a restart that reused the port.
        let mut found = discovery::read(&dir).unwrap().unwrap();
        found.runtime_id = "rt-before-restart".into();
        let error = client::call(&found, "x", "runtime.status", serde_json::json!({})).unwrap_err();
        assert!(error.contains("different Watchman"), "{error}");
    }

    #[test]
    fn a_wrong_token_in_the_file_is_refused_by_the_runtime() {
        let dir = live("bad-token");
        let mut found = discovery::read(&dir).unwrap().unwrap();
        found.token = "guessed".into();
        let reply = client::call(&found, "x", "runtime.status", serde_json::json!({})).unwrap();
        assert_eq!(reply["error"]["code"], "unauthorized");
    }

    #[test]
    fn the_client_never_sends_the_token_off_this_machine() {
        let dir = live("loopback-only");
        let mut found = discovery::read(&dir).unwrap().unwrap();
        found.endpoint = "192.0.2.1:80".into();
        let error = client::call(&found, "x", "runtime.status", serde_json::json!({})).unwrap_err();
        assert!(error.contains("non-loopback"), "{error}");
    }
}
