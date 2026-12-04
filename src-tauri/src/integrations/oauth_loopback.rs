// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Loopback OAuth callback catcher (RFC 8252) for signing in to the Incord
//! cloud account. Ported from the Incord dashboard's `oauth_loopback.rs`.
//!
//! The webview's own origin (`http://tauri.localhost` on Windows) is not a
//! redirect an authorization server will accept: it is neither https nor
//! loopback. So the shell binds a port on 127.0.0.1, the sign-in registers
//! `http://localhost:<port>/` as its redirect, and the authorization code is
//! read out of the request the browser makes there.
//!
//! The port is ephemeral (bound as `:0`): a fixed port collides with whatever
//! else is running, and cannot be re-bound while TIME_WAIT holds it from an
//! abandoned attempt.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::Emitter;

/// Event the frontend waits on. It names the port it came from, so an earlier,
/// abandoned attempt can never settle a newer one.
const CALLBACK_EVENT: &str = "cloud-oauth-callback";

/// How long the user gets to complete consent. Bounded so an abandoned attempt
/// cannot leave a thread and a bound port alive for the life of the process.
const CONSENT_TIMEOUT: Duration = Duration::from_secs(300);

/// Poll interval while waiting for the redirect.
const POLL: Duration = Duration::from_millis(150);

/// How long to wait for the request line once a client has connected.
const READ_TIMEOUT: Duration = Duration::from_secs(10);

/// Longest request line read. A browser redirect is far under this; the cap
/// stops a local process from making us buffer without bound.
const MAX_REQUEST_LINE: u64 = 8 * 1024;

/// Page shown in the browser when there is nowhere to send it on to.
///
/// The query string is deliberately NOT echoed into it: it carries the
/// authorization code and is attacker-influenceable, and reflecting it into
/// HTML would make this an XSS sink.
const DONE_PAGE: &str = concat!(
    "<!doctype html><meta charset=utf-8><title>Signed in</title>",
    "<body style=\"font:16px system-ui;background:#090909;color:#eee;",
    "display:grid;place-items:center;height:100vh;margin:0\">",
    "<p>Signed in to Incord. You can close this tab and return to Watchman.</p>"
);

/// Ports of the attempts still waiting. An attempt whose port is taken out
/// (`cloud_oauth_cancel`) stops at its next poll and closes the port, so a
/// consent approved later in a stale tab reaches nothing instead of a sign-in
/// the app has already given up on.
static ACTIVE: Mutex<Vec<u16>> = Mutex::new(Vec::new());

fn set_active(port: u16, active: bool) {
    let mut ports = ACTIVE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    ports.retain(|p| *p != port);
    if active {
        ports.push(port);
    }
}

fn is_active(port: u16) -> bool {
    ACTIVE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .contains(&port)
}

/// Stop waiting on an attempt the app has given up on (cancelled, or the user
/// came back without finishing). A port that is not waiting is left alone.
#[tauri::command]
pub fn cloud_oauth_cancel(port: u16) {
    set_active(port, false);
}

/// What one attempt ended with: the redirect's raw query (`code=…&state=…`,
/// parsed by the frontend), or why none arrived.
#[derive(Clone, Serialize)]
struct Callback {
    port: u16,
    query: Option<String>,
    error: Option<String>,
}

/// Where to send the browser once the code is read, if the caller named one.
///
/// Without it the tab is left on `http://localhost:<port>/?code=…`, with the
/// authorization code in its address bar and history. Only https, or loopback
/// for a dev server: an unchecked `Location` is an open redirect, and CR/LF
/// would forge headers.
fn safe_return_to(raw: Option<String>) -> Option<String> {
    let url = raw?.trim().to_string();
    if url.is_empty() || url.len() > 512 {
        return None;
    }
    if url.contains(['\r', '\n', ' ']) {
        return None;
    }
    let ok = url.starts_with("https://")
        || url.starts_with("http://localhost")
        || url.starts_with("http://127.0.0.1");
    if ok {
        Some(url)
    } else {
        None
    }
}

/// Bind a loopback port and begin waiting for one OAuth redirect.
///
/// Returns the port, so the caller registers exactly `http://localhost:<port>/`:
/// the authorization server matches the redirect URI exactly when the code is
/// redeemed.
#[tauri::command]
pub fn cloud_oauth_listen(app: tauri::AppHandle, return_to: Option<String>) -> Result<u16, String> {
    let return_to = safe_return_to(return_to);
    // 127.0.0.1, never 0.0.0.0 — the callback carries an authorization code, and
    // binding a routable interface would offer it to the whole network.
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("could not bind a loopback port for the sign-in: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("bound the sign-in port but could not read it back: {e}"))?
        .port();
    // Non-blocking so the accept loop can honour CONSENT_TIMEOUT.
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("could not set the sign-in listener non-blocking: {e}"))?;

    set_active(port, true);
    std::thread::spawn(move || {
        let deadline = Instant::now() + CONSENT_TIMEOUT;
        let failed = |error: String| Callback {
            port,
            query: None,
            error: Some(error),
        };
        let outcome = loop {
            if !is_active(port) {
                // Cancelled: the app stopped listening, so there is no one to tell.
                return;
            }
            match listener.accept() {
                Ok((stream, _)) => {
                    break match capture(stream, return_to.as_deref()) {
                        Some(query) => Callback {
                            port,
                            query: Some(query),
                            error: None,
                        },
                        None => failed("the sign-in redirect carried no query string".into()),
                    };
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        break failed("no sign-in arrived before the attempt timed out".into());
                    }
                    std::thread::sleep(POLL);
                }
                Err(e) => break failed(format!("the sign-in listener failed: {e}")),
            }
        };
        set_active(port, false);
        let _ = app.emit(CALLBACK_EVENT, outcome);
    });

    Ok(port)
}

/// Read the request line, answer the browser, and hand back the query string.
/// Only the first line is needed — the code rides in a GET's query.
fn capture(mut stream: TcpStream, return_to: Option<&str>) -> Option<String> {
    // A socket accepted from a non-blocking listener can inherit that mode on
    // some platforms; clearing it plus a read timeout gives a definite answer.
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(READ_TIMEOUT));

    let mut line = String::new();
    let read = BufReader::new((&stream).take(MAX_REQUEST_LINE)).read_line(&mut line);
    let query = match read {
        Ok(_) => line
            .split_whitespace()
            .nth(1)
            .and_then(|target| target.split_once('?').map(|(_, q)| q.to_string()))
            .filter(|q| !q.is_empty()),
        Err(_) => None,
    };

    // Answered whatever was parsed, so the user never sees a connection error
    // after a consent they did complete.
    respond(&mut stream, return_to);
    query
}

/// Answer the browser: a 303 on to `return_to`, or the static page. Write
/// errors are ignored — the code is already captured.
fn respond(stream: &mut TcpStream, return_to: Option<&str>) {
    let (head, body): (String, &[u8]) = match return_to {
        Some(url) => (
            // `Referrer-Policy: no-referrer` stops the browser from sending this
            // request's URL — the one carrying the code — to the destination.
            format!(
                "HTTP/1.1 303 See Other\r\nLocation: {url}\r\nReferrer-Policy: no-referrer\r\n\
                 Cache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            ),
            b"",
        ),
        None => (
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nReferrer-Policy: no-referrer\r\n\
                 Cache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                DONE_PAGE.len()
            ),
            DONE_PAGE.as_bytes(),
        ),
    };
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Read the whole response a client gets back for one request, and what was captured.
    fn round_trip(request: &[u8], return_to: Option<&str>) -> (Option<String>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let req = request.to_vec();
        let client = std::thread::spawn(move || {
            let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
            s.write_all(&req).unwrap();
            s.flush().unwrap();
            let mut out = String::new();
            let _ = s.read_to_string(&mut out);
            out
        });
        let (stream, _) = listener.accept().unwrap();
        let captured = capture(stream, return_to);
        (captured, client.join().unwrap())
    }

    #[test]
    fn a_redirect_query_is_captured_and_the_browser_gets_a_page() {
        let (query, res) = round_trip(
            b"GET /?code=abc123&state=xyz HTTP/1.1\r\nHost: localhost\r\n\r\n",
            None,
        );
        assert_eq!(query.as_deref(), Some("code=abc123&state=xyz"));
        assert!(res.starts_with("HTTP/1.1 200"));
        assert!(res.contains("You can close this tab"));
        assert!(
            !res.contains("abc123"),
            "the code leaked into the page: {res}"
        );
    }

    #[test]
    fn a_request_with_no_query_is_not_mistaken_for_a_callback() {
        let (query, _) = round_trip(b"GET / HTTP/1.1\r\nHost: localhost\r\n\r\n", None);
        assert_eq!(query, None);
    }

    #[test]
    fn a_destination_sends_the_browser_on_without_the_code() {
        let (_, res) = round_trip(
            b"GET /?code=abc123&state=xyz HTTP/1.1\r\nHost: localhost\r\n\r\n",
            Some("https://cloud.example.test/dashboard/"),
        );
        assert!(
            res.starts_with("HTTP/1.1 303"),
            "expected a redirect, got: {res}"
        );
        assert!(res.contains("Location: https://cloud.example.test/dashboard/"));
        assert!(res.contains("Referrer-Policy: no-referrer"));
        assert!(
            !res.contains("abc123"),
            "the code leaked into the response: {res}"
        );
    }

    #[test]
    fn only_a_plausible_destination_is_honoured() {
        assert_eq!(
            safe_return_to(Some("https://cloud.example.test/dashboard/".into())).as_deref(),
            Some("https://cloud.example.test/dashboard/")
        );
        assert_eq!(
            safe_return_to(Some("http://localhost:3000/".into())).as_deref(),
            Some("http://localhost:3000/")
        );
        for bad in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "http://evil.example.test/",
            "https://cloud.example.test/\r\nSet-Cookie: a=b",
            "",
            "   ",
        ] {
            assert_eq!(
                safe_return_to(Some(bad.into())),
                None,
                "must refuse {bad:?}"
            );
        }
        assert_eq!(safe_return_to(None), None);
    }

    #[test]
    fn a_cancel_takes_only_that_attempt_out() {
        set_active(40001, true);
        set_active(40002, true);
        cloud_oauth_cancel(40001);
        assert!(!is_active(40001));
        assert!(is_active(40002));
        // Cancelling a port that is not waiting changes nothing.
        cloud_oauth_cancel(40003);
        assert!(is_active(40002));
        set_active(40002, false);
    }

    #[test]
    fn the_done_page_does_not_reflect_the_query() {
        assert!(!DONE_PAGE.contains("code"));
        assert!(!DONE_PAGE.contains('?'));
    }
}
