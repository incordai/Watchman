// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The Incord cloud sign-in, kept out of the window.
//!
//! The OAuth session (access token, refresh token, client id, the gateway that
//! issued it) lives in the OS credential store beside the provider keys
//! (`provider_keys.rs`), never in the webview's storage, and it never reaches
//! the webview: the window asks whether it is signed in, and asks this module
//! to exchange a sign-in code, to make a signed-in call to the gateway, or to
//! hand the token to the local memory engine to turn cloud sync on. A script
//! running in the window therefore cannot read the token, and cannot send it
//! anywhere else: calls go only to the gateway that issued the session, and
//! the hand-off only to a loopback engine.
//!
//! The refresh token rotates on use, so renewals are serialised: a second,
//! concurrent renewal would present a token already spent and sign the
//! machine out.

use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use keyring_core::Error as StoreError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::provider_keys::{credential, locked, save};

const SERVICE: &str = "Watchman cloud account";
const USER: &str = "session";
/// The gateway's token route (`CLOUD_API.oauth.token` in `config/engineApi.ts`).
const TOKEN_PATH: &str = "/oauth/token";
/// Renew slightly early, so a request never leaves with a token that expires in flight.
const RENEW_SKEW_MS: u64 = 60_000;
/// What a token response without `expires_in` is taken to last.
const DEFAULT_EXPIRES_SECS: u64 = 3600;
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
/// Told to every window whenever this machine signs in or out.
const CHANGED_EVENT: &str = "cloud-session-changed";

/// One renewal at a time (see the module notes).
static RENEWAL: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Session {
    access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    refresh_token: Option<String>,
    client_id: String,
    /// The gateway that issued it, as `scheme://host[:port]`.
    base: String,
    /// When the access token expires, in ms since the epoch.
    exp: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// `url` as a gateway origin the session may be bound to: https, or plain http
/// on loopback for a local gateway; no path, query, fragment or credentials.
fn gateway_origin(url: &str) -> Result<String, String> {
    let parsed = url::Url::parse(url).map_err(|_| format!("{url} is not an address"))?;
    let host = parsed.host_str().unwrap_or_default();
    let loopback = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    match parsed.scheme() {
        "https" => {}
        "http" if loopback => {}
        _ => return Err("The Incord gateway must be an https address.".into()),
    }
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || !matches!(parsed.path(), "" | "/")
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || host.is_empty()
    {
        return Err("The Incord gateway address must be just scheme, host and port.".into());
    }
    Ok(parsed.origin().ascii_serialization())
}

/// A loopback http origin, the only place the token may be handed to the engine.
fn engine_origin(url: &str) -> Result<String, String> {
    let parsed = url::Url::parse(url).map_err(|_| format!("{url} is not an address"))?;
    let loopback = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if parsed.scheme() != "http" || !loopback || !matches!(parsed.path(), "" | "/") {
        return Err("The sign-in is handed only to the memory engine on this machine.".into());
    }
    Ok(parsed.origin().ascii_serialization())
}

/// A route on the gateway: an absolute path, never another host (`//host`).
fn route(path: &str) -> Result<&str, String> {
    if path.starts_with('/')
        && !path.starts_with("//")
        && !path.contains('\\')
        && !path.contains('#')
    {
        Ok(path)
    } else {
        Err(format!("{path} is not a gateway route"))
    }
}

/// A token response as a session, or `None` when it carries no access token.
/// The gateway rotates the refresh token on use: a response without one keeps
/// the previous one, a response with one replaces it.
fn session_from_token(
    body: &Value,
    client_id: &str,
    base: &str,
    now: u64,
    previous_refresh: Option<&str>,
) -> Option<Session> {
    let access = body
        .get("access_token")?
        .as_str()
        .filter(|s| !s.is_empty())?;
    let refresh = body
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or(previous_refresh);
    let expires = body
        .get("expires_in")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_EXPIRES_SECS);
    Some(Session {
        access_token: access.to_string(),
        refresh_token: refresh.map(str::to_string),
        client_id: client_id.to_string(),
        base: base.to_string(),
        exp: now.saturating_add(expires.saturating_mul(1000)),
    })
}

/// The gateway's own reason, from `{error_description}`, `{error}`,
/// `{error: {message}}` or `{message}`.
fn gateway_reason(body: &Value, status: u16) -> String {
    let text = |v: Option<&Value>| {
        v.and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    text(body.get("error_description"))
        .or_else(|| text(body.get("error")))
        .or_else(|| text(body.get("error").and_then(|e| e.get("message"))))
        .or_else(|| text(body.get("message")))
        .unwrap_or_else(|| format!("Incord cloud answered {status}"))
}

/// A session the window kept before it moved here, if it is one.
fn imported_session(raw: &str) -> Option<Session> {
    let session: Session = serde_json::from_str(raw).ok()?;
    if session.access_token.is_empty() || session.client_id.is_empty() {
        return None;
    }
    let base = gateway_origin(&session.base).ok()?;
    Some(Session { base, ..session })
}

/* ── The store ───────────────────────────────────────────────────────────── */

fn load() -> Result<Option<Session>, String> {
    let entry = credential(SERVICE, USER)?;
    match locked(|| entry.get_password()) {
        // A damaged entry is not a session: treat it as signed out.
        Ok(text) => Ok(serde_json::from_str(&text).ok()),
        Err(StoreError::NoEntry) => Ok(None),
        Err(e) => Err(format!("Couldn't read the Incord sign-in: {e}")),
    }
}

fn store(app: Option<&AppHandle>, session: Option<&Session>) -> Result<(), String> {
    let entry = credential(SERVICE, USER)?;
    match session {
        Some(session) => {
            let text = serde_json::to_string(session).map_err(|e| e.to_string())?;
            save(&entry, &text)?;
        }
        None => match locked(|| entry.delete_credential()) {
            Ok(()) | Err(StoreError::NoEntry) => {}
            Err(e) => return Err(format!("Couldn't forget the Incord sign-in: {e}")),
        },
    }
    if let Some(app) = app {
        let _ = app.emit(CHANGED_EVENT, ());
    }
    Ok(())
}

/* ── Talking to the gateway ──────────────────────────────────────────────── */

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout(HTTP_TIMEOUT).build()
}

/// The status and JSON body of a finished request (null when it isn't JSON);
/// `Err` only when the request never got an answer.
fn answered(result: Result<ureq::Response, ureq::Error>) -> Result<(u16, Value), String> {
    let response = match result {
        Ok(response) => response,
        Err(ureq::Error::Status(_, response)) => response,
        Err(e) => return Err(format!("Couldn't reach Incord cloud: {e}")),
    };
    let status = response.status();
    let text = response.into_string().unwrap_or_default();
    Ok((status, serde_json::from_str(&text).unwrap_or(Value::Null)))
}

fn token_request(base: &str, form: &[(&str, &str)]) -> Result<(u16, Value), String> {
    answered(agent().post(&format!("{base}{TOKEN_PATH}")).send_form(form))
}

/// A usable access token for the session bound to `base`, renewed first when
/// it has aged out. `None` when signed out — or offline mid-renewal, which
/// keeps the session for when the network returns.
fn valid_session(app: &AppHandle, base: &str) -> Result<Option<Session>, String> {
    let _one = RENEWAL
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(session) = load()? else {
        return Ok(None);
    };
    if session.base != base {
        return Ok(None);
    }
    if now_ms() + RENEW_SKEW_MS < session.exp {
        return Ok(Some(session));
    }
    let Some(refresh) = session.refresh_token.clone() else {
        // Nothing to renew with: a token the gateway refuses is worse than none.
        store(Some(app), None)?;
        return Ok(None);
    };
    let Ok((status, body)) = token_request(
        &session.base,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", &refresh),
            ("client_id", &session.client_id),
        ],
    ) else {
        return Ok(None);
    };
    let next = if (200..300).contains(&status) {
        session_from_token(
            &body,
            &session.client_id,
            &session.base,
            now_ms(),
            Some(&refresh),
        )
    } else {
        None
    };
    store(Some(app), next.as_ref())?;
    Ok(next)
}

/// Active Incord cloud gateway origin and fresh OAuth access token for internal
/// Rust callers (such as `project_sites.rs`). Tokens never leave Rust.
pub(crate) fn active_credentials(
    app: &AppHandle,
    requested_base: Option<&str>,
) -> Result<(String, String), String> {
    let base = match requested_base.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => gateway_origin(raw)?,
        None => load()?
            .map(|s| s.base)
            .ok_or_else(|| "Sign in to your Incord account first (Settings › Account).".to_string())?,
    };
    let session = valid_session(app, &base)?
        .ok_or_else(|| "Sign in to your Incord account first (Settings › Account).".to_string())?;
    Ok((session.base, session.access_token))
}

/// Human-readable error message from a gateway JSON error body.
pub(crate) fn gateway_reason_from(body: &Value, status: u16) -> String {
    gateway_reason(body, status)
}

/* ── Commands ────────────────────────────────────────────────────────────── */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    signed_in: bool,
}

/// Whether this machine is signed in to the gateway at `base`. Never the token.
#[tauri::command(async)]
pub fn cloud_session_status(base: String) -> Result<CloudStatus, String> {
    let base = gateway_origin(&base)?;
    Ok(CloudStatus {
        signed_in: load()?.is_some_and(|s| s.base == base),
    })
}

/// Finishes a sign-in: exchanges the authorization code the loopback redirect
/// caught (with its PKCE verifier) for a session, and keeps it.
#[tauri::command(async)]
pub fn cloud_sign_in_finish(
    app: AppHandle,
    base: String,
    code: String,
    redirect_uri: String,
    client_id: String,
    code_verifier: String,
) -> Result<(), String> {
    let base = gateway_origin(&base)?;
    let (status, body) = token_request(
        &base,
        &[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", &redirect_uri),
            ("client_id", &client_id),
            ("code_verifier", &code_verifier),
        ],
    )?;
    let session = if (200..300).contains(&status) {
        session_from_token(&body, &client_id, &base, now_ms(), None)
    } else {
        None
    };
    let session = session
        .ok_or_else(|| format!("The sign-in was refused: {}", gateway_reason(&body, status)))?;
    store(Some(&app), Some(&session))
}

/// Forgets the sign-in on this machine.
#[tauri::command(async)]
pub fn cloud_sign_out(app: AppHandle) -> Result<(), String> {
    store(Some(&app), None)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudReply {
    status: u16,
    body: Value,
    /// This machine is not signed in (any more): nothing was sent, or the
    /// gateway refused the sign-in (401) and it was forgotten.
    signed_out: bool,
    /// It was signed in when the call began, so a `signed_out` means the
    /// sign-in ended rather than never existed.
    was_signed_in: bool,
}

/// A signed-in call to `path` on the gateway the session was issued by.
/// `None` body is a GET unless `method` says otherwise.
#[tauri::command(async)]
pub fn cloud_call(
    app: AppHandle,
    base: String,
    path: String,
    method: Option<String>,
    body: Option<Value>,
) -> Result<CloudReply, String> {
    let base = gateway_origin(&base)?;
    let path = route(&path)?;
    let method = method.unwrap_or_else(|| if body.is_some() { "POST" } else { "GET" }.to_string());
    if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
        return Err(format!("{method} is not a method Watchman sends."));
    }
    let Some(session) = valid_session(&app, &base)? else {
        return Ok(CloudReply {
            status: 401,
            body: Value::Null,
            signed_out: true,
            was_signed_in: false,
        });
    };
    let request = agent()
        .request(&method, &format!("{base}{path}"))
        .set("Authorization", &format!("Bearer {}", session.access_token));
    let (status, reply) = answered(match &body {
        Some(json) => request
            .set("Content-Type", "application/json")
            .send_string(&json.to_string()),
        None => request.call(),
    })?;
    let signed_out = status == 401;
    if signed_out {
        store(Some(&app), None)?;
    }
    Ok(CloudReply {
        status,
        body: reply,
        signed_out,
        was_signed_in: true,
    })
}

/// `url` as an address the sign-in may call or open: https, or plain http on
/// loopback; a path is allowed (a registration endpoint has one), credentials
/// and fragments are not. The window's `cloudAuth.ts` isSafeEndpoint is the
/// same rule for what it opens in the browser.
fn sign_in_endpoint(url: &str) -> Result<String, String> {
    let parsed = url::Url::parse(url).map_err(|_| format!("{url} is not an address"))?;
    let host = parsed.host_str().unwrap_or_default();
    let loopback = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    let scheme_ok = parsed.scheme() == "https" || (parsed.scheme() == "http" && loopback);
    if !scheme_ok
        || host.is_empty()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.fragment().is_some()
    {
        return Err("The sign-in address must be https.".into());
    }
    Ok(parsed.to_string())
}

/// The gateway's published sign-in details (`path` on `base`, its
/// authorization server metadata). Fetched here, not by the window: the
/// window's content policy reaches only the built-in gateway, and a server
/// the owner runs (Settings › Account › Memory server) is reached the same
/// way. Called by `cloudAuth.ts` signInCloud.
#[tauri::command(async)]
pub fn cloud_oauth_metadata(base: String, path: String) -> Result<Value, String> {
    let base = gateway_origin(&base)?;
    let path = route(&path)?;
    let (status, body) = answered(agent().get(&format!("{base}{path}")).call())?;
    if !(200..300).contains(&status) {
        return Err(gateway_reason(&body, status));
    }
    Ok(body)
}

/// The caps the gateway's contact route enforces
/// (`server/src/http/handlers/contact.rs` MAX_NAME, MAX_EMAIL, MAX_MESSAGE),
/// checked here too so an over-long report fails with a reason before it is sent.
const CONTACT_MAX_NAME: usize = 120;
const CONTACT_MAX_EMAIL: usize = 254;
const CONTACT_MAX_MESSAGE: usize = 5_000;

/// The body of a report to the contact route, or why there is none: an email
/// and a message are required, every field within the gateway's caps. The
/// `website` honeypot always goes empty — it exists to catch bots.
fn contact_body(name: &str, email: &str, message: &str) -> Result<Value, String> {
    let (name, email, message) = (name.trim(), email.trim(), message.trim());
    if email.is_empty() || message.is_empty() {
        return Err("An email address and a message are needed.".into());
    }
    if name.chars().count() > CONTACT_MAX_NAME
        || email.chars().count() > CONTACT_MAX_EMAIL
        || message.chars().count() > CONTACT_MAX_MESSAGE
    {
        return Err(format!(
            "The report is too long: at most {CONTACT_MAX_MESSAGE} characters of message."
        ));
    }
    Ok(serde_json::json!({ "name": name, "email": email, "message": message, "website": "" }))
}

/// Sends an issue report from Watchman's footer form
/// (`src/features/feedback/model/feedback.ts`) to the gateway's open contact
/// route `path` on `base`: no sign-in and no token, and only the name, email and
/// message, so the window cannot use it to post anything else. The gateway
/// mails the report to the team through its own mail provider and acknowledges
/// `email`; its key never leaves the server.
#[tauri::command(async)]
pub fn cloud_contact(
    base: String,
    path: String,
    name: String,
    email: String,
    message: String,
) -> Result<(), String> {
    let base = gateway_origin(&base)?;
    let path = route(&path)?;
    let body = contact_body(&name, &email, &message)?;
    let (status, reply) = answered(
        agent()
            .post(&format!("{base}{path}"))
            .set("Content-Type", "application/json")
            .send_string(&body.to_string()),
    )?;
    if !(200..300).contains(&status) {
        return Err(gateway_reason(&reply, status));
    }
    Ok(())
}

/// Registers Watchman as a sign-in client at `endpoint` (named by the
/// metadata) for `redirect_uri`, the loopback address the shell listens on
/// (`oauth_loopback.rs`). Returns the gateway's status and answer, which
/// carries the `client_id`. Called by `cloudAuth.ts` signInCloud.
#[tauri::command(async)]
pub fn cloud_oauth_register(endpoint: String, redirect_uri: String) -> Result<CloudReply, String> {
    let endpoint = sign_in_endpoint(&endpoint)?;
    let redirect = url::Url::parse(&redirect_uri)
        .map_err(|_| "The sign-in return address is not an address.".to_string())?;
    if redirect.scheme() != "http"
        || !matches!(redirect.host_str(), Some("localhost" | "127.0.0.1"))
    {
        return Err("The sign-in returns only to this machine.".into());
    }
    let payload = json!({ "redirect_uris": [redirect_uri], "client_name": "Watchman" });
    let (status, body) = answered(
        agent()
            .post(&endpoint)
            .set("Content-Type", "application/json")
            .send_string(&payload.to_string()),
    )?;
    Ok(CloudReply {
        status,
        body,
        signed_out: false,
        was_signed_in: false,
    })
}

/// Turns cloud sync on: hands the session's access token to the memory engine
/// on this machine (`POST <engine><link_path>`), which links itself to the
/// account. Returns the engine's answer.
#[tauri::command(async)]
pub fn cloud_link_engine(
    app: AppHandle,
    base: String,
    engine: String,
    link_path: String,
) -> Result<Value, String> {
    let base = gateway_origin(&base)?;
    let engine = engine_origin(&engine)?;
    let link_path = route(&link_path)?;
    let session = valid_session(&app, &base)?
        .ok_or_else(|| "Sign in to your Incord account first.".to_string())?;
    let payload = json!({ "access_token": session.access_token, "gateway_url": base });
    let (status, body) = answered(
        agent()
            .post(&format!("{engine}{link_path}"))
            .set("Content-Type", "application/json")
            .send_string(&payload.to_string()),
    )?;
    if !(200..300).contains(&status) {
        return Err(gateway_reason(&body, status).replace("Incord cloud", "The memory engine"));
    }
    Ok(body)
}

/// Moves a sign-in the window kept in its own storage (before this module)
/// into the credential store, unless one is already kept here. Returns whether
/// it now lives here; the window deletes its copy either way once this
/// succeeds, since an unreadable copy is no sign-in at all.
#[tauri::command(async)]
pub fn cloud_session_import(app: AppHandle, raw: String) -> Result<bool, String> {
    if load()?.is_some() {
        return Ok(true);
    }
    let Some(session) = imported_session(&raw) else {
        return Ok(false);
    };
    store(Some(&app), Some(&session))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_issue_report_carries_only_its_three_fields_within_the_gateways_caps() {
        let body = contact_body(" Ravi ", " owner@example.test ", " It crashed ").unwrap();
        assert_eq!(
            body,
            serde_json::json!({ "name": "Ravi", "email": "owner@example.test", "message": "It crashed", "website": "" })
        );
        assert!(contact_body("", "", "text").is_err(), "an email is needed");
        assert!(contact_body("", "a@b.test", "   ").is_err(), "a message is needed");
        let long = "x".repeat(CONTACT_MAX_MESSAGE + 1);
        assert!(contact_body("", "a@b.test", &long).is_err(), "a message over the cap");
        assert!(contact_body(&"n".repeat(CONTACT_MAX_NAME + 1), "a@b.test", "m").is_err());
        assert!(contact_body("", &"e".repeat(CONTACT_MAX_EMAIL + 1), "m").is_err());
        assert!(contact_body("", "a@b.test", &"x".repeat(CONTACT_MAX_MESSAGE)).is_ok(), "the cap itself fits");
    }

    #[test]
    fn a_token_response_becomes_a_session_and_keeps_the_rotated_refresh_token() {
        let base = "https://api.cloud.example.test";
        let session = session_from_token(
            &json!({ "access_token": "qat_b", "expires_in": 60 }),
            "c1",
            base,
            1_000,
            Some("r-old"),
        )
        .unwrap();
        assert_eq!(
            session,
            Session {
                access_token: "qat_b".into(),
                refresh_token: Some("r-old".into()),
                client_id: "c1".into(),
                base: base.into(),
                exp: 61_000,
            }
        );
        // A new refresh token replaces the old; no expiry means an hour.
        let rotated = session_from_token(
            &json!({ "access_token": "qat_c", "refresh_token": "r-new" }),
            "c1",
            base,
            0,
            Some("r-old"),
        )
        .unwrap();
        assert_eq!(rotated.refresh_token.as_deref(), Some("r-new"));
        assert_eq!(rotated.exp, 3_600_000);
        assert!(
            session_from_token(&json!({ "error": "invalid_grant" }), "c1", base, 0, None).is_none()
        );
        assert!(session_from_token(&json!({ "access_token": "" }), "c1", base, 0, None).is_none());
    }

    #[test]
    fn a_sign_in_address_is_https_or_this_machine_and_carries_no_credentials() {
        // An owner's own server, and a registration endpoint with a path.
        assert_eq!(
            sign_in_endpoint("https://memory.example.org/oauth/register").unwrap(),
            "https://memory.example.org/oauth/register"
        );
        assert!(sign_in_endpoint("http://127.0.0.1:8080/oauth/register").is_ok());
        assert!(sign_in_endpoint("http://memory.example.org/oauth/register").is_err());
        assert!(sign_in_endpoint("https://user:pw@memory.example.org/x").is_err());
        assert!(sign_in_endpoint("https://memory.example.org/x#frag").is_err());
        assert!(sign_in_endpoint("file:///etc/passwd").is_err());
        assert!(sign_in_endpoint("not an address").is_err());
    }

    #[test]
    fn the_session_is_bound_only_to_an_https_or_loopback_gateway() {
        assert_eq!(
            gateway_origin("https://api.cloud.example.test").unwrap(),
            "https://api.cloud.example.test"
        );
        assert_eq!(
            gateway_origin("https://api.cloud.example.test/").unwrap(),
            "https://api.cloud.example.test"
        );
        assert_eq!(
            gateway_origin("http://localhost:8080").unwrap(),
            "http://localhost:8080"
        );
        for bad in [
            "http://api.cloud.example.test",
            "https://api.cloud.example.test/v1",
            "https://user:pw@api.cloud.example.test",
            "https://api.cloud.example.test?x=1",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "not a url",
        ] {
            assert!(gateway_origin(bad).is_err(), "{bad} was accepted");
        }
    }

    #[test]
    fn the_token_is_handed_only_to_an_engine_on_this_machine() {
        assert_eq!(
            engine_origin("http://127.0.0.1:9180").unwrap(),
            "http://127.0.0.1:9180"
        );
        assert_eq!(
            engine_origin("http://localhost:9180/").unwrap(),
            "http://localhost:9180"
        );
        for bad in [
            "https://127.0.0.1:9180",
            "http://evil.example.test:9180",
            "http://127.0.0.1.evil.example.test",
            "http://127.0.0.1:9180/steal",
        ] {
            assert!(engine_origin(bad).is_err(), "{bad} was accepted");
        }
    }

    #[test]
    fn a_route_cannot_point_at_another_host() {
        assert_eq!(route("/v1/keys").unwrap(), "/v1/keys");
        for bad in [
            "//evil.example.test/x",
            "v1/keys",
            "https://evil.example.test/",
            "/\\evil",
            "/a#b",
        ] {
            assert!(route(bad).is_err(), "{bad} was accepted");
        }
    }

    #[test]
    fn the_gateways_own_reason_is_said() {
        assert_eq!(
            gateway_reason(&json!({ "error_description": "bad code" }), 400),
            "bad code"
        );
        assert_eq!(
            gateway_reason(&json!({ "error": "name too long" }), 400),
            "name too long"
        );
        assert_eq!(
            gateway_reason(&json!({ "error": { "message": "nested" } }), 500),
            "nested"
        );
        assert_eq!(gateway_reason(&json!({ "message": "plain" }), 500), "plain");
        assert_eq!(
            gateway_reason(&Value::Null, 502),
            "Incord cloud answered 502"
        );
    }

    #[test]
    fn a_session_the_window_kept_is_imported_only_when_it_is_one() {
        let raw = json!({
            "access_token": "qat_a", "refresh_token": "r1", "client_id": "c1",
            "base": "https://api.cloud.example.test/", "exp": 5
        })
        .to_string();
        let session = imported_session(&raw).unwrap();
        assert_eq!(session.base, "https://api.cloud.example.test");
        assert_eq!(session.refresh_token.as_deref(), Some("r1"));
        for bad in [
            json!({ "access_token": "", "client_id": "c1", "base": "https://api.cloud.example.test", "exp": 5 }).to_string(),
            json!({ "access_token": "a", "client_id": "", "base": "https://api.cloud.example.test", "exp": 5 }).to_string(),
            json!({ "access_token": "a", "client_id": "c1", "base": "http://evil.example.test", "exp": 5 }).to_string(),
            "not json".to_string(),
        ] {
            assert!(imported_session(&bad).is_none(), "{bad} was imported");
        }
    }
}
