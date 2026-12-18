// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Supervises the bundled Inagent Personal Assistant HTTP service
//! (`127.0.0.1:9186`).
//!
//! At startup [`init`] starts `inagent serve --addr 127.0.0.1:9186 --inmem <origin>`
//! in the background when nothing is already listening there. [`inagent_status`]
//! and [`inagent_ensure`] let the UI (including Settings › Services) check or
//! start the service on demand.

use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Manager};

pub(crate) const DEFAULT_ADDR: &str = "127.0.0.1:9186";
pub(crate) const DEFAULT_ORIGIN: &str = "http://127.0.0.1:9186";
const INAGENT_BIN_ENV: &str = "INAGENT_BIN";
const INAGENT_HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const INAGENT_LONG_HTTP_TIMEOUT: Duration = Duration::from_secs(45);
const OWNER_PUSH_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_HTTP_BODY_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InagentHttpResponse {
    pub status: u16,
    pub ok: bool,
    pub body: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InagentStatus {
    pub running: bool,
    pub origin: String,
    pub managed: bool,
    pub inagent_found: bool,
    pub error: Option<String>,
}

pub(crate) struct InagentHost {
    child: Mutex<Option<Child>>,
}

impl InagentHost {
    pub(crate) fn new() -> Self {
        Self {
            child: Mutex::new(None),
        }
    }

    pub(crate) fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

pub(crate) fn health_ok() -> bool {
    let url = format!("{DEFAULT_ORIGIN}/health");
    ureq::get(&url)
        .timeout(Duration::from_millis(450))
        .call()
        .is_ok_and(|r| r.status() == 200)
}

fn exe_name() -> &'static str {
    if cfg!(windows) {
        "inagent.exe"
    } else {
        "inagent"
    }
}

/// The Inagent binary to start: the override variable (a developer's build),
/// else the binary Watchman ships beside itself (`externalBin`).
fn resolve_inagent_binary() -> Option<PathBuf> {
    if let Ok(raw) = std::env::var(INAGENT_BIN_ENV) {
        let p = PathBuf::from(raw.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let direct = std::env::current_exe().ok()?.parent()?.join(exe_name());
    direct.is_file().then_some(direct)
}

/// Pass Watchman's app-data directory, sibling `web-reader` binary, and saved connector
/// credentials (GitHub token, IMAP email mailbox, X bearer token) into the child `inagent`
/// process environment so Personal Assistant can watch them live without writing secrets to disk.
fn inject_watchman_connector_env(
    app: &AppHandle,
    inagent_bin: &std::path::Path,
    cmd: &mut Command,
) {
    if let Ok(app_dir) = app.path().app_local_data_dir() {
        cmd.env("WATCHMAN_APP_DATA_DIR", &app_dir);
    }
    cmd.env(
        "INBROWSE_API_ORIGIN",
        crate::inbrowse_service::DEFAULT_ORIGIN,
    );
    if let Some(wr) = crate::web_reader::reader_path(app) {
        cmd.env("WATCHMAN_WEB_READER_BIN", wr);
    } else if let Some(dir) = inagent_bin.parent() {
        let wr_name = if cfg!(windows) {
            "web-reader.exe"
        } else {
            "web-reader"
        };
        let wr = dir.join(wr_name);
        if wr.is_file() {
            cmd.env("WATCHMAN_WEB_READER_BIN", wr);
        }
    }
    let Ok(records) = crate::connectors::all(app) else {
        return;
    };
    let mut github_set = false;
    let mut email_set = false;
    let mut resend_set = false;
    let mut x_set = false;
    let mut discord_set = false;
    for rec in records {
        match (rec.kind.as_str(), rec.auth.as_str()) {
            ("agent_mail", "resend") if !resend_set => {
                if let Ok(key) = crate::connectors::secret(&rec.id, "RESEND_API_KEY") {
                    if !key.trim().is_empty() {
                        cmd.env("INAGENT_RESEND_API_KEY", key.trim());
                        let domain = rec
                            .config
                            .get("domain")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .unwrap_or("");
                        if !domain.is_empty() {
                            cmd.env("INAGENT_RESEND_DOMAIN", domain);
                        }
                        let mut addresses: Vec<String> = Vec::new();
                        if let Some(arr) = rec.config.get("addresses").and_then(|v| v.as_array()) {
                            for entry in arr {
                                if let Some(addr) = entry
                                    .get("address")
                                    .and_then(|v| v.as_str())
                                    .map(str::trim)
                                    .filter(|s| s.contains('@'))
                                {
                                    addresses.push(addr.to_ascii_lowercase());
                                }
                            }
                        }
                        if !addresses.is_empty() {
                            cmd.env("INAGENT_RESEND_FROM", &addresses[0]);
                            cmd.env("INAGENT_RESEND_ADDRESSES", addresses.join(","));
                        } else if let Some(acc) = rec
                            .config
                            .get("account_email")
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| s.contains('@'))
                        {
                            cmd.env("INAGENT_RESEND_FROM", acc);
                        }
                        if let Some(base) = crate::memory_engine::settings()
                            .setup_sources
                            .get("services")
                            .and_then(|s| s.get("resend"))
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            cmd.env("INAGENT_RESEND_API_BASE", base);
                        }
                        resend_set = true;
                    }
                }
            }
            ("github", "token") if !github_set => {
                if let Ok(tok) = crate::connectors::secret(&rec.id, "GITHUB_TOKEN") {
                    if !tok.trim().is_empty() {
                        cmd.env("GITHUB_TOKEN", tok.trim());
                        github_set = true;
                    }
                }
            }
            ("email", "credentials") if !email_set => {
                let host = rec
                    .config
                    .get("host")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .unwrap_or("");
                let username = rec
                    .config
                    .get("username")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .unwrap_or("");
                if !host.is_empty() && !username.is_empty() {
                    if let Ok(pass) = crate::connectors::secret(&rec.id, "EMAIL_APP_PASSWORD") {
                        if !pass.trim().is_empty() {
                            let port = rec
                                .config
                                .get("port")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(993);
                            let folder = rec
                                .config
                                .get("folder")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .unwrap_or("INBOX");
                            let clean_pass: String = if host.to_ascii_lowercase().contains("gmail")
                            {
                                pass.chars().filter(|c| !c.is_whitespace()).collect()
                            } else {
                                pass.trim().to_string()
                            };
                            cmd.env("INAGENT_IMAP_HOST", host)
                                .env("INAGENT_IMAP_PORT", port.to_string())
                                .env("INAGENT_IMAP_USERNAME", username)
                                .env("INAGENT_IMAP_FOLDER", folder)
                                .env("INAGENT_IMAP_PASSWORD", clean_pass);
                            email_set = true;
                        }
                    }
                }
            }
            ("x", "api") if !x_set => {
                if let Ok(tok) = crate::connectors::secret(&rec.id, "X_BEARER_TOKEN") {
                    if !tok.trim().is_empty() {
                        cmd.env("X_BEARER_TOKEN", tok.trim());
                        x_set = true;
                    }
                }
            }
            ("discord", "token") if !discord_set => {
                if let Ok(tok) = crate::connectors::secret(&rec.id, "DISCORD_BOT_TOKEN") {
                    if !tok.trim().is_empty() {
                        cmd.env("DISCORD_BOT_TOKEN", tok.trim());
                        let cfg_str = |key: &str| -> Option<String> {
                            rec.config
                                .get(key)
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(String::from)
                        };
                        let cfg_csv = |key: &str| -> Option<String> {
                            match rec.config.get(key) {
                                Some(serde_json::Value::Array(arr)) => {
                                    let joined: Vec<&str> = arr
                                        .iter()
                                        .filter_map(|v| v.as_str())
                                        .map(str::trim)
                                        .filter(|s| !s.is_empty())
                                        .collect();
                                    (!joined.is_empty()).then(|| joined.join(","))
                                }
                                Some(serde_json::Value::String(s)) => {
                                    let t = s.trim();
                                    (!t.is_empty()).then(|| t.to_string())
                                }
                                _ => None,
                            }
                        };
                        if let Some(v) = cfg_str("guild_id") {
                            cmd.env("DISCORD_GUILD_ID", v);
                        }
                        if let Some(v) = cfg_csv("watch_channels") {
                            cmd.env("DISCORD_WATCH_CHANNELS", v);
                        }
                        if let Some(v) = cfg_str("welcome_channel_id") {
                            cmd.env("DISCORD_WELCOME_CHANNEL_ID", v);
                        }
                        if let Some(v) = cfg_str("releases_channel_id") {
                            cmd.env("DISCORD_RELEASES_CHANNEL_ID", v);
                        }
                        if let Some(v) = cfg_str("version_stat_channel_id") {
                            cmd.env("DISCORD_VERSION_STAT_CHANNEL_ID", v);
                        }
                        if let Some(v) = cfg_csv("github_repos") {
                            cmd.env("DISCORD_GITHUB_REPOS", v);
                        }
                        if let Some(v) = cfg_str("voice_guide_url") {
                            cmd.env("DISCORD_VOICE_GUIDE_URL", v);
                        }
                        if let Some(b) = rec.config.get("voice_replies").and_then(|v| v.as_bool()) {
                            cmd.env("DISCORD_VOICE_REPLIES", if b { "true" } else { "false" });
                        }
                        if let Some(v) = cfg_str("tts_voice") {
                            cmd.env("DISCORD_TTS_VOICE", v);
                        }
                        discord_set = true;
                    }
                }
            }
            _ => {}
        }
    }
}

/// Start `inagent serve` in the background if nothing is listening yet.
pub(crate) fn init(app: &AppHandle) {
    let handle = app.clone();
    thread::spawn(move || {
        let _ = ensure_running(&handle);
    });
}

/// Restart the managed `inagent` background service so newly added/removed Watchman
/// connectors (Gmail IMAP, GitHub, WhatsApp, X) take effect immediately without restarting Watchman.
pub(crate) fn restart(app: &AppHandle) {
    if let Some(host) = app.try_state::<InagentHost>() {
        host.stop();
    }
    init(app);
}

fn has_watchman_email_credentials(app: &AppHandle) -> bool {
    let Ok(records) = crate::connectors::all(app) else {
        return false;
    };
    records.iter().any(|rec| {
        rec.kind == "email"
            && rec.auth == "credentials"
            && crate::connectors::secret(&rec.id, "EMAIL_APP_PASSWORD")
                .is_ok_and(|p| !p.trim().is_empty())
    })
}

fn has_watchman_resend_credentials(app: &AppHandle) -> bool {
    let Ok(records) = crate::connectors::all(app) else {
        return false;
    };
    records.iter().any(|rec| {
        rec.kind == "agent_mail"
            && rec.auth == "resend"
            && crate::connectors::secret(&rec.id, "RESEND_API_KEY")
                .is_ok_and(|k| !k.trim().is_empty())
    })
}

fn running_inagent_missing_imap(app: &AppHandle) -> bool {
    let want_imap = has_watchman_email_credentials(app);
    let want_resend = has_watchman_resend_credentials(app);
    if !want_imap && !want_resend {
        return false;
    }
    let url = format!("{DEFAULT_ORIGIN}/v1/personal/connectors/live/status");
    let Ok(resp) = ureq::get(&url).timeout(Duration::from_millis(600)).call() else {
        return false;
    };
    let Ok(body) = resp.into_string() else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&body) else {
        return false;
    };
    let missing_imap = want_imap
        && val
            .pointer("/connectors/gmail/imap_ready")
            .and_then(|v| v.as_bool())
            == Some(false);
    let missing_resend = want_resend
        && val
            .pointer("/connectors/resend/configured")
            .and_then(|v| v.as_bool())
            == Some(false);
    missing_imap || missing_resend
}

fn stop_unmanaged_inagent() {
    #[cfg(unix)]
    {
        let _ = Command::new("pkill")
            .args(["-f", "inagent serve"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/F", "/IM", "inagent.exe"])
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        crate::hide_window_console(&mut cmd);
        let _ = cmd.status();
    }
    thread::sleep(Duration::from_millis(300));
}

pub(crate) fn ensure_running(app: &AppHandle) -> Result<InagentStatus, String> {
    if health_ok() {
        if running_inagent_missing_imap(app) {
            if let Some(host) = app.try_state::<InagentHost>() {
                host.stop();
            }
            stop_unmanaged_inagent();
        } else {
            return Ok(InagentStatus {
                running: true,
                origin: DEFAULT_ORIGIN.to_string(),
                managed: false,
                inagent_found: resolve_inagent_binary().is_some(),
                error: None,
            });
        }
    }

    let Some(bin) = resolve_inagent_binary() else {
        return Ok(InagentStatus {
            running: false,
            origin: DEFAULT_ORIGIN.to_string(),
            managed: false,
            inagent_found: false,
            error: Some("Inagent binary not found beside Watchman.".to_string()),
        });
    };

    let host = app.try_state::<InagentHost>();
    if let Some(state) = host.as_ref() {
        if let Ok(mut guard) = state.child.lock() {
            if let Some(existing) = guard.as_mut() {
                if existing.try_wait().ok().flatten().is_none() {
                    return Ok(InagentStatus {
                        running: health_ok(),
                        origin: DEFAULT_ORIGIN.to_string(),
                        managed: true,
                        inagent_found: true,
                        error: None,
                    });
                }
                *guard = None;
            }
        }
    }

    let inmem_origin = crate::runtime::engine::default_origin();
    let mut cmd = Command::new(&bin);
    cmd.args(["serve", "--addr", DEFAULT_ADDR, "--inmem", &inmem_origin])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(key) = crate::runtime::engine::engine_key() {
        if !key.trim().is_empty() {
            cmd.env("INMEM_API_KEY", key);
        }
    }
    inject_watchman_connector_env(app, &bin, &mut cmd);
    crate::hide_window_console(&mut cmd);

    let child = cmd
        .spawn()
        .map_err(|e| format!("could not start {}: {e}", bin.display()))?;
    if let Some(state) = host {
        if let Ok(mut guard) = state.child.lock() {
            *guard = Some(child);
        }
    }

    for _ in 0..10 {
        if health_ok() {
            return Ok(InagentStatus {
                running: true,
                origin: DEFAULT_ORIGIN.to_string(),
                managed: true,
                inagent_found: true,
                error: None,
            });
        }
        thread::sleep(Duration::from_millis(150));
    }

    Ok(InagentStatus {
        running: false,
        origin: DEFAULT_ORIGIN.to_string(),
        managed: true,
        inagent_found: true,
        error: Some("Started Inagent service, waiting for health check.".to_string()),
    })
}

#[tauri::command]
pub(crate) fn inagent_status(app: AppHandle) -> InagentStatus {
    let managed = app
        .try_state::<InagentHost>()
        .and_then(|s| s.child.lock().ok().map(|g| g.is_some()))
        .unwrap_or(false);
    InagentStatus {
        running: health_ok(),
        origin: DEFAULT_ORIGIN.to_string(),
        managed,
        inagent_found: resolve_inagent_binary().is_some(),
        error: None,
    }
}

#[tauri::command]
pub(crate) async fn inagent_ensure(app: AppHandle) -> Result<InagentStatus, String> {
    tauri::async_runtime::spawn_blocking(move || ensure_running(&app))
        .await
        .map_err(|e| format!("inagent_ensure: {e}"))?
}

fn normalize_http_method(method: &str) -> Result<&'static str, String> {
    match method.trim().to_ascii_uppercase().as_str() {
        "GET" => Ok("GET"),
        "POST" => Ok("POST"),
        "PUT" => Ok("PUT"),
        "PATCH" => Ok("PATCH"),
        "DELETE" => Ok("DELETE"),
        other => Err(format!("unsupported HTTP method: {other}")),
    }
}

/// Validates that `path` is a safe relative path targeting only `origin` (prevents SSRF).
fn resolve_local_url(origin: &str, path: &str) -> Result<String, String> {
    if !path.starts_with('/') || path.starts_with("//") {
        return Err("inagent path must start with a single '/'".to_string());
    }
    if path.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0) {
        return Err("inagent path contains invalid control characters".to_string());
    }
    let expected = url::Url::parse(origin).map_err(|e| format!("invalid origin: {e}"))?;
    let candidate = format!("{origin}{path}");
    let parsed = url::Url::parse(&candidate).map_err(|e| format!("invalid inagent path: {e}"))?;
    if parsed.origin() != expected.origin()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("inagent path must stay on local inagent origin".to_string());
    }
    Ok(parsed.into())
}

fn read_response_body(resp: ureq::Response) -> String {
    let mut buf = Vec::new();
    let _ = resp
        .into_reader()
        .take(MAX_HTTP_BODY_BYTES)
        .read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

fn finish_ureq(result: Result<ureq::Response, ureq::Error>) -> Result<InagentHttpResponse, String> {
    match result {
        Ok(resp) => {
            let status = resp.status();
            let body = read_response_body(resp);
            Ok(InagentHttpResponse {
                status,
                ok: (200..300).contains(&status),
                body,
            })
        }
        Err(ureq::Error::Status(status, resp)) => {
            let body = read_response_body(resp);
            Ok(InagentHttpResponse {
                status,
                ok: false,
                body,
            })
        }
        Err(ureq::Error::Transport(err)) => Err(format!("inagent request failed: {err}")),
    }
}

fn timeout_for_path(path: &str) -> Duration {
    if path.starts_with("/v1/personal/briefing/")
        || path.starts_with("/v1/personal/research/")
        || path.starts_with("/v1/personal/scheduler/trigger")
        || path.starts_with("/v1/personal/collect/run")
        || path.starts_with("/v1/personal/social/")
        || path.starts_with("/v1/personal/outreach/")
        || path.starts_with("/v1/personal/email/")
    {
        INAGENT_LONG_HTTP_TIMEOUT
    } else {
        INAGENT_HTTP_TIMEOUT
    }
}

pub(crate) fn inagent_http_sync(
    origin: &str,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<InagentHttpResponse, String> {
    let method = normalize_http_method(method)?;
    let url = resolve_local_url(origin, path)?;
    let req = ureq::request(method, &url)
        .timeout(timeout_for_path(path))
        .set("Accept", "application/json");
    let result = match body {
        Some(payload) => req
            .set("Content-Type", "application/json")
            .send_string(payload),
        None => req.call(),
    };
    finish_ureq(result)
}

#[tauri::command]
pub(crate) async fn inagent_http(
    method: String,
    path: String,
    body: Option<String>,
) -> Result<InagentHttpResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        inagent_http_sync(DEFAULT_ORIGIN, &method, &path, body.as_deref())
    })
    .await
    .map_err(|e| format!("inagent_http: {e}"))?
}

fn build_owner_approval_payload(
    title: &str,
    body: &str,
    connector: &str,
    card_id: u64,
) -> serde_json::Value {
    let normalized_connector = connector.trim().to_ascii_lowercase();
    let connector_slug = if normalized_connector.is_empty() {
        "assistant".to_string()
    } else {
        normalized_connector
    };
    let clean_title = title.trim();
    let final_title = if clean_title.is_empty() {
        format!("Approval needed ({connector_slug})")
    } else {
        clean_title.to_string()
    };
    json!({
        "id": format!("inagent-card-{card_id}"),
        "title": final_title,
        "detail": body,
        "severity": 4u8,
        "source": "inagent",
        "project": format!("personal-assistant:{connector_slug}"),
        "dedup_key": format!("inagent:{connector_slug}:{card_id}"),
    })
}

/// Posts a pending owner approval card to local Inmem (`POST /v1/owner/enqueue`),
/// which fans out to desktop notifications, owner sync, and mobile Web Push.
pub(crate) fn post_owner_approval_card(
    inmem_origin: &str,
    engine_key: Option<&str>,
    title: &str,
    body: &str,
    connector: &str,
    card_id: u64,
) -> Result<InagentHttpResponse, String> {
    let url = resolve_local_url(inmem_origin, "/v1/owner/enqueue")?;
    let payload = build_owner_approval_payload(title, body, connector, card_id).to_string();
    let req = crate::runtime::engine::with_key(
        ureq::post(&url)
            .timeout(OWNER_PUSH_TIMEOUT)
            .set("Accept", "application/json")
            .set("Content-Type", "application/json"),
        engine_key,
    );
    finish_ureq(req.send_string(&payload))
}

/// Non-blocking fire-and-forget mirror of an Inagent draft card to Inmem's
/// owner console queue so paired mobile devices receive a push notification.
#[allow(dead_code)]
pub(crate) fn mirror_draft_card_to_mobile_push(
    title: &str,
    body: &str,
    connector: &str,
    card_id: u64,
) {
    let title = title.to_string();
    let body = body.to_string();
    let connector = connector.to_string();
    thread::spawn(move || {
        let origin = crate::runtime::engine::default_origin();
        let key = crate::runtime::engine::engine_key();
        let _ = post_owner_approval_card(&origin, key, &title, &body, &connector, card_id);
    });
}

#[tauri::command]
pub(crate) async fn inagent_push_approval_card(
    title: String,
    body: String,
    connector: String,
    card_id: u64,
) -> Result<InagentHttpResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let origin = crate::runtime::engine::default_origin();
        let key = crate::runtime::engine::engine_key();
        post_owner_approval_card(&origin, key, &title, &body, &connector, card_id)
    })
    .await
    .map_err(|e| format!("inagent_push_approval_card: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    fn spawn_mock_http_server(
        status_line: &'static str,
        response_body: &'static str,
    ) -> (String, std::sync::mpsc::Receiver<(String, String, String)>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock listener");
        let addr = listener.local_addr().expect("local addr");
        let (tx, rx) = std::sync::mpsc::channel();
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept request");
            let mut reader = BufReader::new(stream.try_clone().expect("clone stream"));
            let mut request_line = String::new();
            reader
                .read_line(&mut request_line)
                .expect("read request line");

            let mut headers = String::new();
            let mut content_length = 0usize;
            loop {
                let mut line = String::new();
                let n = reader.read_line(&mut line).expect("read header");
                if n == 0 || line == "\r\n" || line == "\n" {
                    break;
                }
                if let Some((k, v)) = line.split_once(':') {
                    if k.eq_ignore_ascii_case("content-length") {
                        content_length = v.trim().parse().unwrap_or(0);
                    }
                }
                headers.push_str(&line);
            }

            let mut body_bytes = vec![0u8; content_length];
            if content_length > 0 {
                reader.read_exact(&mut body_bytes).expect("read body");
            }
            let body = String::from_utf8_lossy(&body_bytes).into_owned();
            let _ = tx.send((request_line.trim().to_string(), headers, body));

            let reply = format!(
                "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response_body}",
                response_body.len()
            );
            stream.write_all(reply.as_bytes()).expect("write response");
            let _ = stream.flush();
        });
        (format!("http://{addr}"), rx)
    }

    #[test]
    fn default_origin_matches_default_addr() {
        assert_eq!(DEFAULT_ORIGIN, format!("http://{DEFAULT_ADDR}"));
        assert!(exe_name().starts_with("inagent"));
    }

    #[test]
    fn rejects_ssrf_and_invalid_paths() {
        for bad in [
            "",
            "v1/personal/connectors/permissions",
            "http://evil.example/v1/test",
            "https://127.0.0.1:9186/health",
            "//evil.example/v1/test",
            "/health\r\nX-Injected: yes",
            "/health\nX-Injected: yes",
            "/health\0tail",
        ] {
            assert!(
                resolve_local_url(DEFAULT_ORIGIN, bad).is_err(),
                "expected path to be rejected: {bad:?}"
            );
        }
        assert_eq!(
            resolve_local_url(DEFAULT_ORIGIN, "/v1/personal/connectors/permissions?x=1").unwrap(),
            "http://127.0.0.1:9186/v1/personal/connectors/permissions?x=1"
        );
    }

    #[test]
    fn rejects_unsupported_http_methods() {
        assert_eq!(normalize_http_method("get").unwrap(), "GET");
        assert_eq!(normalize_http_method("PUT").unwrap(), "PUT");
        assert_eq!(normalize_http_method("patch").unwrap(), "PATCH");
        assert_eq!(normalize_http_method("DELETE").unwrap(), "DELETE");
        assert!(normalize_http_method("CONNECT").is_err());
        assert!(normalize_http_method("TRACE").is_err());
        assert!(normalize_http_method("").is_err());
    }

    #[test]
    fn inagent_http_handles_get_put_and_preserves_guided_error_bodies() {
        let (origin, rx) = spawn_mock_http_server(
            "200 OK",
            r#"{"ok":true,"connectors":[{"connector":"whatsapp","watch":true}]}"#,
        );
        let resp = inagent_http_sync(
            &origin,
            "PUT",
            "/v1/personal/connectors/permissions",
            Some(r#"{"connector":"whatsapp","watch":true}"#),
        )
        .expect("PUT succeeds");
        assert_eq!(resp.status, 200);
        assert!(resp.ok);
        assert!(resp.body.contains("whatsapp"));
        let (req_line, headers, req_body) = rx.recv().expect("captured request");
        assert_eq!(req_line, "PUT /v1/personal/connectors/permissions HTTP/1.1");
        assert!(headers
            .to_ascii_lowercase()
            .contains("content-type: application/json"));
        assert_eq!(req_body, r#"{"connector":"whatsapp","watch":true}"#);

        let guided = r#"{"code":"policy_refused","error":"LinkedIn reply locked","guide":"Use Draft mode","next_step":"Open Draft"}"#;
        let (err_origin, _err_rx) = spawn_mock_http_server("403 Forbidden", guided);
        let err_resp =
            inagent_http_sync(&err_origin, "POST", "/v1/personal/draft/social", Some("{}"))
                .expect("4xx returns Ok(InagentHttpResponse)");
        assert_eq!(err_resp.status, 403);
        assert!(!err_resp.ok);
        assert_eq!(err_resp.body, guided);
    }

    #[test]
    fn post_owner_approval_card_enqueues_decision_item_with_bearer_key() {
        let (origin, rx) = spawn_mock_http_server("200 OK", r#"{"ok":true,"token":"tok_123"}"#);
        let resp = post_owner_approval_card(
            &origin,
            Some("secret-engine-key"),
            "Approve WhatsApp reply to Mom",
            "Draft: On my way home in 15 mins!",
            "WhatsApp",
            42,
        )
        .expect("enqueue succeeds");
        assert_eq!(resp.status, 200);
        assert!(resp.ok);

        let (req_line, headers, req_body) = rx.recv().expect("captured enqueue request");
        assert_eq!(req_line, "POST /v1/owner/enqueue HTTP/1.1");
        assert!(headers.contains("Authorization: Bearer secret-engine-key"));
        let parsed: serde_json::Value = serde_json::from_str(&req_body).expect("valid json");
        assert_eq!(parsed["id"], "inagent-card-42");
        assert_eq!(parsed["title"], "Approve WhatsApp reply to Mom");
        assert_eq!(parsed["detail"], "Draft: On my way home in 15 mins!");
        assert_eq!(parsed["severity"], 4);
        assert_eq!(parsed["source"], "inagent");
        assert_eq!(parsed["project"], "personal-assistant:whatsapp");
        assert_eq!(parsed["dedup_key"], "inagent:whatsapp:42");
    }
}
