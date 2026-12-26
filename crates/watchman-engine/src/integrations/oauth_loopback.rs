//! Generic loopback OAuth callback catcher (`integrations/oauth_loopback.rs` pure-Rust port).
//! Listens on `127.0.0.1:0`, parses `?code=&state=`, verifies `state`, returns clean HTML.

#![deny(unsafe_code)]

use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OAuthCallbackResult {
    pub code: String,
    pub state: String,
}

fn query_param(query: &str, name: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == name
        {
            return Some(v.to_string());
        }
    }
    None
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub fn bind_oauth_loopback() -> Result<(TcpListener, String), String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    Ok((listener, format!("http://127.0.0.1:{port}/callback")))
}

pub fn wait_oauth_callback(
    listener: TcpListener,
    expected_state: &str,
    timeout: Duration,
) -> Result<OAuthCallbackResult, String> {
    let deadline = Instant::now() + timeout;
    loop {
        if Instant::now() >= deadline {
            return Err("OAuth sign-in timed out.".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                // On Windows, accepted streams inherit the listener's non-blocking mode.
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let path = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/");
                let query = path.split_once('?').map(|(_, q)| q).unwrap_or("");
                let code = query_param(query, "code");
                let state = query_param(query, "state").unwrap_or_default();
                let html = if code.is_some() && constant_time_eq(&state, expected_state) {
                    "<html><body><h3>Sign-in complete</h3><p>You may close this tab and return to Watchman.</p></body></html>"
                } else {
                    "<html><body><h3>Sign-in failed</h3><p>Invalid or missing OAuth response.</p></body></html>"
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
                    html.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let Some(code_val) = code else {
                    return Err("OAuth callback missing code parameter.".into());
                };
                if !constant_time_eq(&state, expected_state) {
                    return Err("OAuth callback state mismatch.".into());
                }
                return Ok(OAuthCallbackResult {
                    code: code_val,
                    state,
                });
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

fn percent_decode_basic(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Ok(h1), Ok(h2)) = (
                u8::from_str_radix(&s[i + 1..i + 2], 16),
                u8::from_str_radix(&s[i + 2..i + 3], 16),
            )
        {
            out.push((h1 << 4) | h2);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Parses Incord Cloud's `?oauth=success|error&provider=...&reason=...` redirect query
/// (`wave8Auth.ts::parseOAuthLoopbackQuery` 1:1 port).
pub fn parse_cloud_oauth_loopback_query(
    query: &str,
    expected_provider: &str,
) -> Result<(), String> {
    let outcome = query_param(query, "oauth").unwrap_or_default();
    let provider = query_param(query, "provider").unwrap_or_default();
    if outcome == "error" {
        let reason = query_param(query, "reason")
            .map(|r| percent_decode_basic(&r))
            .filter(|r| !r.trim().is_empty())
            .unwrap_or_else(|| format!("OAuth failed for {expected_provider}."));
        return Err(reason);
    }
    if outcome != "success" {
        return Err(format!("Unexpected OAuth callback for {expected_provider}."));
    }
    if !provider.is_empty() && provider != expected_provider {
        return Err(format!(
            "Callback provider mismatch ({provider} != {expected_provider})."
        ));
    }
    Ok(())
}

/// Waits on an RFC 8252 loopback listener (`127.0.0.1:<port>/callback`) for Incord Cloud's
/// connector OAuth redirect (`?oauth=success&provider=<provider>`).
pub fn wait_cloud_oauth_callback(
    listener: TcpListener,
    expected_provider: &str,
    timeout: Duration,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    loop {
        if Instant::now() >= deadline {
            return Err("OAuth sign-in timed out. Try again.".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                // On Windows, accepted streams inherit the listener's non-blocking mode.
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let target = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/");
                // Ignore browser favicon/preflight hits on the loopback port
                if !target.starts_with("/callback") {
                    let resp = "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(resp.as_bytes());
                    continue;
                }
                let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
                let verdict = parse_cloud_oauth_loopback_query(query, expected_provider);
                let html = match &verdict {
                    Ok(()) => format!(
                        "<html><body style=\"font-family:system-ui;padding:32px;background:#141519;color:#eef0f4\"><h3>Connected {expected_provider}</h3><p>Authorization succeeded. You can close this tab and return to Watchman.</p></body></html>"
                    ),
                    Err(e) => format!(
                        "<html><body style=\"font-family:system-ui;padding:32px;background:#141519;color:#eef0f4\"><h3>Authorization failed</h3><p>{e}</p></body></html>"
                    ),
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
                    html.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                return verdict;
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catches_oauth_callback_and_verifies_state() {
        let (listener, redirect) = bind_oauth_loopback().unwrap();
        let h = std::thread::spawn(move || {
            wait_oauth_callback(listener, "st-99", Duration::from_secs(3))
        });
        let client = crate::client_with_timeout(2_000);
        let _ = client
            .get(&format!("{redirect}?code=abc123&state=st-99"))
            .call();
        let res = h.join().unwrap().unwrap();
        assert_eq!(res.code, "abc123");
        assert_eq!(res.state, "st-99");

        // Cloud connector OAuth callback (`?oauth=success&provider=github`)
        assert!(parse_cloud_oauth_loopback_query("oauth=success&provider=github", "github").is_ok());
        assert!(
            parse_cloud_oauth_loopback_query("oauth=error&provider=github&reason=access_denied", "github")
                .is_err()
        );
        let (l2, redir2) = bind_oauth_loopback().unwrap();
        let h2 = std::thread::spawn(move || {
            wait_cloud_oauth_callback(l2, "github", Duration::from_secs(3))
        });
        let _ = client
            .get(&format!("{redir2}?oauth=success&provider=github"))
            .call();
        assert!(h2.join().unwrap().is_ok());
    }
}
