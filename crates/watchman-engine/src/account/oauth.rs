//! Real Incord Cloud OAuth 2.1 + PKCE (S256) browser sign-in, loopback callback listener,
//! token storage (`~/.incord/watchman/cloud-session.json`), and automatic refresh.

#![deny(unsafe_code)]

use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::providers::registry::user_home;
use crate::{client_with_timeout, url_encode};

const OAUTH_SCOPE: &str = "memory.read memory.write";
const RENEW_SKEW_MS: u64 = 60_000;
const DEFAULT_EXPIRES_SECS: u64 = 3600;
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(120);
/// Once the browser took focus, if Watchman regains foreground focus for this long
/// with no OAuth callback, treat the user as having closed/cancelled browser sign-in.
const RETURN_FOCUS_GRACE: Duration = Duration::from_secs(3);

/// Returns `true` when this Watchman desktop process owns the active OS foreground window.
#[cfg(windows)]
#[allow(unsafe_code)]
fn is_own_window_foreground() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId,
    };
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd == 0 {
            return false;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        pid != 0 && pid == std::process::id()
    }
}

#[cfg(not(windows))]
fn is_own_window_foreground() -> bool {
    false
}

static RENEWAL_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloudSession {
    pub access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    pub client_id: String,
    pub base: String,
    pub exp: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn session_file_path() -> Option<PathBuf> {
    user_home().map(|h| h.join(".incord").join("watchman").join("cloud-session.json"))
}

pub fn load_cloud_session_for(gateway: &str) -> Option<CloudSession> {
    let path = session_file_path()?;
    let raw = fs::read_to_string(path).ok()?;
    let sess: CloudSession = serde_json::from_str(&raw).ok()?;
    let want = gateway.trim().trim_end_matches('/');
    if sess.access_token.is_empty() || sess.base.trim_end_matches('/') != want {
        return None;
    }
    Some(sess)
}

pub fn save_cloud_session(sess: &CloudSession) -> Result<(), String> {
    let path = session_file_path().ok_or("No home directory for cloud session")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(sess).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())
}

pub fn sign_out_cloud() -> Result<(), String> {
    if let Some(path) = session_file_path()
        && path.is_file()
    {
        fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Returns a valid access token for `gateway`, refreshing automatically if near expiry.
pub fn ensure_fresh_access_token(gateway: &str) -> Result<String, String> {
    let _guard = RENEWAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let sess = load_cloud_session_for(gateway)
        .ok_or_else(|| "Sign in to your Incord account first.".to_string())?;
    if sess.exp > now_ms().saturating_add(RENEW_SKEW_MS) {
        return Ok(sess.access_token);
    }
    let Some(refresh) = sess.refresh_token.as_deref() else {
        return Ok(sess.access_token);
    };

    let client = client_with_timeout(15_000);
    let token_url = format!("{}/oauth/token", sess.base.trim_end_matches('/'));
    let form = format!(
        "grant_type=refresh_token&refresh_token={}&client_id={}",
        url_encode(refresh),
        url_encode(&sess.client_id)
    );
    let mut resp = client
        .post(&token_url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .send(form.as_bytes())
        .map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let body = resp.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    if status == 400 || status == 401 {
        let _ = sign_out_cloud();
        return Err("Your Incord sign-in expired. Please sign in again.".into());
    }
    if status >= 400 {
        return Err(extract_cloud_error(&body, status));
    }
    let next = session_from_token_body(
        &body,
        &sess.client_id,
        &sess.base,
        sess.refresh_token.as_deref(),
    )
    .ok_or_else(|| "Token refresh returned no access token.".to_string())?;
    save_cloud_session(&next)?;
    Ok(next.access_token)
}

fn session_from_token_body(
    body: &Value,
    client_id: &str,
    base: &str,
    prev_refresh: Option<&str>,
) -> Option<CloudSession> {
    let access = body
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    let refresh = body
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or(prev_refresh)
        .map(String::from);
    let expires = body
        .get("expires_in")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_EXPIRES_SECS);
    Some(CloudSession {
        access_token: access.to_string(),
        refresh_token: refresh,
        client_id: client_id.to_string(),
        base: base.trim_end_matches('/').to_string(),
        exp: now_ms().saturating_add(expires.saturating_mul(1000)),
    })
}

pub fn extract_cloud_error(body: &Value, status: u16) -> String {
    for key in ["error_description", "error", "message"] {
        if let Some(s) = body.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()) {
            return s.to_string();
        }
    }
    if let Some(s) = body
        .get("error")
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        return s.to_string();
    }
    format!("Incord cloud answered HTTP {status}")
}

fn is_safe_oauth_endpoint(url: &str) -> bool {
    let trimmed = url.trim();
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return false;
    };
    if scheme == "https" {
        return !rest.is_empty();
    }
    if scheme == "http" {
        let host = rest
            .split(['/', '?', '#'])
            .next()
            .unwrap_or("")
            .split(':')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        return host == "localhost" || host == "127.0.0.1";
    }
    false
}

/// Runs the full OAuth 2.1 + PKCE (S256) browser sign-in flow against `gateway`.
/// Browser-aware: cancels immediately when `cancel` is signalled OR when the user
/// closes/leaves the browser and returns focus to Watchman without completing sign-in.
pub fn sign_in_cloud_oauth(
    gateway: &str,
    web_origin: &str,
    cancel: Arc<AtomicBool>,
) -> Result<CloudSession, String> {
    let base = gateway.trim().trim_end_matches('/');
    if !is_safe_oauth_endpoint(base) {
        return Err("The sign-in server address is not https.".into());
    }
    let client = client_with_timeout(15_000);

    // 1. Discover OAuth metadata
    let meta_url = format!("{base}/.well-known/oauth-authorization-server");
    let meta = client
        .get(&meta_url)
        .call()
        .ok()
        .filter(|r| r.status().as_u16() < 400)
        .and_then(|mut r| r.body_mut().read_json::<Value>().ok())
        .unwrap_or(Value::Null);

    let auth_endpoint = meta
        .get("authorization_endpoint")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("{base}/oauth/authorize"));
    let register_endpoint = meta
        .get("registration_endpoint")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("{base}/oauth/register"));
    let token_endpoint = meta
        .get("token_endpoint")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("{base}/oauth/token"));
    if !is_safe_oauth_endpoint(&auth_endpoint) {
        return Err("The sign-in page address is not https, so it was not opened.".into());
    }
    if !is_safe_oauth_endpoint(&register_endpoint) || !is_safe_oauth_endpoint(&token_endpoint) {
        return Err("The sign-in registration or token endpoint is not https.".into());
    }
    let resource = meta
        .get("resource")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("{base}/mcp"));

    // 2. Bind local loopback listener on ephemeral port
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Could not bind local OAuth callback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");

    // 3. Dynamic public client registration
    let mut reg_resp = client
        .post(&register_endpoint)
        .send_json(json!({
            "client_name": "Watchman Desktop",
            "redirect_uris": [&redirect_uri],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        }))
        .map_err(|e| format!("Could not register OAuth client with {base}: {e}"))?;
    let reg_status = reg_resp.status().as_u16();
    let reg_body = reg_resp.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    if reg_status >= 400 {
        return Err(extract_cloud_error(&reg_body, reg_status));
    }
    let client_id = reg_body
        .get("client_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or("OAuth server did not return a client_id.")?
        .to_string();

    // 4. Generate PKCE S256 verifier + challenge + state
    let verifier = random_b64url(40);
    let challenge = b64url_encode(&sha256(verifier.as_bytes()));
    let state = random_b64url(24);

    let sep = if auth_endpoint.contains('?') { "&" } else { "?" };
    let auth_url = format!(
        "{auth_endpoint}{sep}response_type=code&client_id={}&redirect_uri={}&code_challenge={}&code_challenge_method=S256&state={}&scope={}&resource={}",
        url_encode(&client_id),
        url_encode(&redirect_uri),
        url_encode(&challenge),
        url_encode(&state),
        url_encode(OAUTH_SCOPE),
        url_encode(&resource),
    );

    // 5. Open system browser
    super::open_external_url(&auth_url)?;

    // 6. Wait for loopback callback (browser-aware + immediate Cancel support)
    listener
        .set_nonblocking(true)
        .map_err(|e| e.to_string())?;
    let started_at = Instant::now();
    let deadline = started_at + SIGN_IN_TIMEOUT;
    let mut browser_took_focus = false;
    let mut returned_to_app_since: Option<Instant> = None;

    let (code, got_state, err_desc) = loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let query = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .and_then(|path| path.split_once('?').map(|(_, q)| q))
                    .unwrap_or("");
                let mut code = None;
                let mut st = None;
                let mut err = None;
                for pair in query.split('&') {
                    if let Some((k, v)) = pair.split_once('=') {
                        let val = url_decode(v);
                        match k {
                            "code" => code = Some(val),
                            "state" => st = Some(val),
                            "error_description" | "error" if err.is_none() => err = Some(val),
                            _ => {}
                        }
                    }
                }
                let html_resp = if err.is_none() && !web_origin.trim().is_empty() {
                    let target = format!("{}/dashboard/", web_origin.trim_end_matches('/'));
                    format!(
                        "HTTP/1.1 302 Found\r\nLocation: {target}\r\nConnection: close\r\n\r\n"
                    )
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<html><body style='font-family:sans-serif;padding:40px'><h2>Signed in to Watchman</h2><p>You can close this tab and return to Watchman.</p></body></html>".to_string()
                };
                let _ = stream.write_all(html_resp.as_bytes());
                let _ = stream.flush();
                break (code, st, err);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() >= deadline {
                    return Err("Timed out waiting for browser sign-in.".into());
                }
                // Browser-aware focus tracking: once the browser opened (Watchman lost focus),
                // if the user closes the browser and returns to Watchman without completing OAuth,
                // snap back cleanly to the Sign in button after a short grace window.
                if started_at.elapsed() >= Duration::from_secs(2) {
                    if !is_own_window_foreground() {
                        browser_took_focus = true;
                        returned_to_app_since = None;
                    } else if browser_took_focus {
                        let since = *returned_to_app_since.get_or_insert_with(Instant::now);
                        if since.elapsed() >= RETURN_FOCUS_GRACE {
                            return Err("cancelled".into());
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(format!("OAuth callback listener failed: {e}")),
        }
    };

    if let Some(err) = err_desc {
        return Err(err);
    }
    if got_state.as_deref() != Some(state.as_str()) {
        return Err("OAuth state mismatch — sign-in cancelled for safety.".into());
    }
    let code = code.ok_or("No authorization code returned by browser.")?;

    // 7. Exchange code for tokens
    let form = format!(
        "grant_type=authorization_code&code={}&redirect_uri={}&client_id={}&code_verifier={}&resource={}",
        url_encode(&code),
        url_encode(&redirect_uri),
        url_encode(&client_id),
        url_encode(&verifier),
        url_encode(&resource),
    );
    let mut tok_resp = client
        .post(&token_endpoint)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .send(form.as_bytes())
        .map_err(|e| format!("Token exchange failed: {e}"))?;
    let tok_status = tok_resp.status().as_u16();
    let tok_body = tok_resp.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    if tok_status >= 400 {
        return Err(extract_cloud_error(&tok_body, tok_status));
    }
    let sess = session_from_token_body(&tok_body, &client_id, base, None)
        .ok_or("OAuth token endpoint did not return an access_token.")?;
    save_cloud_session(&sess)?;
    Ok(sess)
}

fn url_decode(s: &str) -> String {
    let mut out = Vec::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3])
                && let Ok(val) = u8::from_str_radix(hex, 16)
            {
                out.push(val);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn random_b64url(len_bytes: usize) -> String {
    let mut bytes = Vec::with_capacity(len_bytes);
    let mut counter: u64 = now_ms() ^ (std::process::id() as u64);
    while bytes.len() < len_bytes {
        let state = RandomState::new();
        let mut h = state.build_hasher();
        counter = counter.wrapping_add(0x9e37_79b9_7f4a_7c15);
        h.write_u64(counter);
        let digest = sha256(&h.finish().to_le_bytes());
        let take = (len_bytes - bytes.len()).min(digest.len());
        bytes.extend_from_slice(&digest[..take]);
    }
    b64url_encode(&bytes)
}

pub(crate) fn b64url_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity((input.len() * 4).div_ceil(3));
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        }
    }
    out
}

/// Pure-Rust FIPS 180-4 SHA-256 (zero external crate dependency).
pub(crate) fn sha256(msg: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (msg.len() as u64).wrapping_mul(8);
    let mut padded = msg.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for block in padded.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, delta) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *slot = slot.wrapping_add(delta);
        }
    }
    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}
