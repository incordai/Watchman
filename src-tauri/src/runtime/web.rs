// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! The web client, served by `watchman serve` on the WebSocket's own port:
//! the same app the window runs, its files read from the app bundle, so a
//! browser opens `http://host:6768/` and talks to the WebSocket beside it.
//!
//! A browser is let in only from the address it was served from, and only
//! when that address is an IP literal, `localhost`, or a name the owner allowed
//! (`--allow-host`, for a reverse proxy's domain). A name nobody allowed is
//! how a DNS-rebinding page would reach this server. Every request still needs
//! a token; these checks only keep strangers' pages out.

use std::io::Write;
use std::net::{IpAddr, TcpStream};
use std::time::{Duration, Instant};

/// A file of the web client: its bytes and MIME type.
pub struct WebFile {
    pub bytes: Vec<u8>,
    pub mime_type: String,
}

/// Looks up a file by its sanitized path (`index.html`, `assets/x.js`).
pub type Assets = Box<dyn Fn(&str) -> Option<WebFile> + Send + Sync>;

pub struct Web {
    pub assets: Assets,
    /// Host names (not IPs, which are always allowed) a browser may use.
    pub allowed_hosts: Vec<String>,
}

/// The request line and headers, read without consuming them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Head {
    pub method: String,
    pub target: String,
    /// Lower-cased names.
    pub headers: Vec<(String, String)>,
}

impl Head {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }

    pub fn is_websocket(&self) -> bool {
        self.header("upgrade")
            .is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
    }
}

/// A request head is at most this long; a longer one is refused.
const MAX_HEAD: usize = 8 * 1024;

/// Peeks at the request head, leaving the bytes for whoever reads next (the
/// WebSocket handshake). `None` when it isn't a complete head in time.
pub fn peek_head(stream: &TcpStream, timeout: Duration) -> Option<Head> {
    let deadline = Instant::now() + timeout;
    let mut buf = vec![0u8; MAX_HEAD];
    loop {
        let n = stream.peek(&mut buf).ok()?;
        if n == 0 {
            return None;
        }
        if let Some(end) = buf[..n].windows(4).position(|w| w == b"\r\n\r\n") {
            return parse_head(&buf[..end]);
        }
        if n == MAX_HEAD || Instant::now() >= deadline {
            return None;
        }
        // The rest of the head is on its way; peek doesn't wait for more.
        std::thread::sleep(Duration::from_millis(5));
    }
}

pub fn parse_head(bytes: &[u8]) -> Option<Head> {
    let text = std::str::from_utf8(bytes).ok()?;
    let mut lines = text.split("\r\n");
    let mut request = lines.next()?.split(' ');
    let (method, target, version) = (request.next()?, request.next()?, request.next()?);
    if request.next().is_some() || !version.starts_with("HTTP/1.") {
        return None;
    }
    let mut headers = Vec::new();
    for line in lines {
        let (name, value) = line.split_once(':')?;
        headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
    }
    Some(Head {
        method: method.to_string(),
        target: target.to_string(),
        headers,
    })
}

/// The host part of a `Host` header or an origin's authority, lower-cased,
/// with any port and IPv6 brackets removed.
fn host_name(authority: &str) -> String {
    let authority = authority.trim().to_ascii_lowercase();
    if let Some(rest) = authority.strip_prefix('[') {
        return rest.split(']').next().unwrap_or("").to_string();
    }
    authority
        .rsplit_once(':')
        .filter(|(_, port)| port.chars().all(|c| c.is_ascii_digit()))
        .map_or(authority.clone(), |(host, _)| host.to_string())
}

/// Whether a browser may use this `Host`: an IP, `localhost`, or allowed.
pub fn host_allowed(host: &str, allowed: &[String]) -> bool {
    let name = host_name(host);
    !name.is_empty()
        && (name.parse::<IpAddr>().is_ok()
            || name == "localhost"
            || allowed.iter().any(|a| a.eq_ignore_ascii_case(&name)))
}

/// Whether `origin` (`scheme://authority`) is the page this server served,
/// reached at `host`.
pub fn same_origin(origin: &str, host: &str) -> bool {
    let Some((scheme, authority)) = origin.split_once("://") else {
        return false;
    };
    matches!(scheme, "http" | "https") && authority.eq_ignore_ascii_case(host.trim())
}

/// A browser's WebSocket: `None` if let in, else why not.
pub fn check_browser(head: &Head, web: Option<&Web>) -> Option<&'static str> {
    let Some(origin) = head.header("origin") else {
        return None; // Not a browser.
    };
    let Some(web) = web else {
        return Some("browser origins are not accepted");
    };
    let host = head.header("host").unwrap_or("");
    if !host_allowed(host, &web.allowed_hosts) {
        return Some("this host name is not allowed (watchman serve --allow-host)");
    }
    if !same_origin(origin, host) {
        return Some("only the page this Watchman serves may connect");
    }
    None
}

/// The asset path for a request target, or `None` if it isn't one a file
/// could have: no `..`, no backslashes, only the characters bundle names use.
pub fn asset_path(target: &str) -> Option<String> {
    let path = target.split(['?', '#']).next()?;
    let path = path.strip_prefix('/')?;
    if path.is_empty() {
        return Some("index.html".to_string());
    }
    let safe = path
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'-' | b'_' | b'@'));
    let walks = path
        .split('/')
        .any(|part| part.is_empty() || part == "." || part == "..");
    (safe && !walks).then(|| path.to_string())
}

/// The page's policy: the app's own, with the WebSocket beside it in place of
/// the window's IPC. Inline scripts run only by their exact hash.
fn csp(html: &[u8]) -> String {
    let scripts: String = inline_script_hashes(html)
        .iter()
        .map(|hash| format!(" 'sha256-{hash}'"))
        .collect();
    format!(
        "default-src 'self'; script-src 'self'{scripts}; style-src 'self' 'unsafe-inline'; \
         img-src 'self' data: blob: https://avatars.githubusercontent.com \
         https://uploads.linear.app https://lh3.googleusercontent.com; font-src 'self' data:; \
         connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'self'; \
         frame-ancestors 'none'"
    )
}

/// The base64 SHA-256 of each attribute-less `<script>` block's text, as a
/// CSP hash source names it.
fn inline_script_hashes(html: &[u8]) -> Vec<String> {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    const OPEN: &[u8] = b"<script>";
    const CLOSE: &[u8] = b"</script>";
    let mut hashes = Vec::new();
    let mut rest = html;
    while let Some(start) = rest.windows(OPEN.len()).position(|w| w == OPEN) {
        let body = &rest[start + OPEN.len()..];
        let Some(end) = body.windows(CLOSE.len()).position(|w| w == CLOSE) else {
            break;
        };
        // A browser hashes the script as parsed, after the HTML input stream
        // turned CRLF and lone CR into LF (a Windows checkout has CRLF).
        let mut text = Vec::with_capacity(end);
        let mut bytes = body[..end].iter().peekable();
        while let Some(&b) = bytes.next() {
            if b == b'\r' {
                if bytes.peek() == Some(&&b'\n') {
                    bytes.next();
                }
                text.push(b'\n');
            } else {
                text.push(b);
            }
        }
        hashes.push(base64::engine::general_purpose::STANDARD.encode(Sha256::digest(&text)));
        rest = &body[end + CLOSE.len()..];
    }
    hashes
}

/// How long a browser may keep a file. The build names the files under
/// `assets/` by their content, so those never change; the page and the files
/// copied from `public/` (the home-screen manifest and icons) keep one name
/// across releases, so the browser asks again each time.
fn cache_control(path: &str, html: bool) -> &'static str {
    if !html && path.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    }
}

/// Answers one plain HTTP request with a file of the web client, then closes.
pub fn serve_file(mut stream: TcpStream, head: &Head, web: &Web, busy: bool) {
    let respond =
        |stream: &mut TcpStream, status: &str, extra: &str, body: &[u8], head_only: bool| {
            let header = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\
             X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n{extra}\r\n",
                body.len()
            );
            let _ = stream.write_all(header.as_bytes());
            if !head_only {
                let _ = stream.write_all(body);
            }
            let _ = stream.flush();
            // The request was only peeked at. Closing a socket with unread
            // input resets it (Windows at once), which can drop the reply's
            // end; so, as `server.rs` replies, shut writing and read off what
            // is left, briefly and up to a limit.
            let _ = stream.shutdown(std::net::Shutdown::Write);
            let _ = stream.set_read_timeout(Some(Duration::from_millis(250)));
            let _ = std::io::copy(
                &mut std::io::Read::take(&*stream, 1024 * 1024),
                &mut std::io::sink(),
            );
        };
    let plain = "Content-Type: text/plain; charset=utf-8\r\n";
    if busy {
        return respond(
            &mut stream,
            "503 Service Unavailable",
            plain,
            b"busy\n",
            false,
        );
    }
    if !host_allowed(head.header("host").unwrap_or(""), &web.allowed_hosts) {
        return respond(
            &mut stream,
            "421 Misdirected Request",
            plain,
            b"host not allowed\n",
            false,
        );
    }
    let head_only = head.method == "HEAD";
    if head.method != "GET" && !head_only {
        let allow = format!("{plain}Allow: GET, HEAD\r\n");
        return respond(&mut stream, "405 Method Not Allowed", &allow, b"", false);
    }
    let Some((path, file)) =
        asset_path(&head.target).and_then(|path| (web.assets)(&path).map(|file| (path, file)))
    else {
        return respond(
            &mut stream,
            "404 Not Found",
            plain,
            b"not found\n",
            head_only,
        );
    };
    let html = file.mime_type.starts_with("text/html");
    let extra = format!(
        "Content-Type: {}\r\nCache-Control: {}\r\n{}",
        file.mime_type,
        cache_control(&path, html),
        if html {
            format!(
                "Content-Security-Policy: {}\r\nX-Frame-Options: DENY\r\n",
                csp(&file.bytes)
            )
        } else {
            String::new()
        }
    );
    respond(&mut stream, "200 OK", &extra, &file.bytes, head_only);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_the_builds_hashed_files_for_good() {
        assert!(cache_control("assets/index-3f2a.js", false).contains("immutable"));
        for unhashed in [
            "manifest.json",
            "icon-192.png",
            "apple-touch-icon.png",
            "watchman.png",
        ] {
            assert_eq!(cache_control(unhashed, false), "no-cache", "{unhashed}");
        }
        assert_eq!(cache_control("index.html", true), "no-cache");
    }

    #[test]
    fn reads_a_request_head() {
        let head = parse_head(
            b"GET /assets/a.js?v=1 HTTP/1.1\r\nHost: 127.0.0.1:6768\r\nUpgrade: WebSocket",
        )
        .unwrap();
        assert_eq!(head.method, "GET");
        assert_eq!(head.target, "/assets/a.js?v=1");
        assert_eq!(head.header("host"), Some("127.0.0.1:6768"));
        assert!(head.is_websocket());
        for bad in [
            &b"GET /"[..],
            b"GET / FTP/1",
            b"GET / HTTP/1.1\r\nno colon",
            b"\xff\xfe",
        ] {
            assert_eq!(parse_head(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn lets_the_pages_own_inline_scripts_run_by_hash_and_nothing_else() {
        let html =
            b"<head><script>var a = 1;</script><script type=\"module\" src=\"/x.js\"></script>\
                     <script>var b = 2;</script></head>";
        let hashes = inline_script_hashes(html);
        // `printf 'var a = 1;' | openssl dgst -sha256 -binary | base64`
        assert_eq!(
            hashes,
            [
                "+dZ6udsWxNVoGfScAq7t5IIF5UJb4F6RhjbN6oe1p4w=",
                "nzQ6OSco2isnwNd9Y5/OSQEyUERhvGjWcVn61xUEdpg="
            ]
        );
        let policy = csp(html);
        assert!(
            policy.contains("script-src 'self' 'sha256-+dZ6udsWxNVoGfScAq7t5IIF5UJb4F6RhjbN6oe1p4w=' 'sha256-nzQ6"),
            "{policy}"
        );
        let scripts = policy
            .split(';')
            .find(|d| d.trim_start().starts_with("script-src"))
            .unwrap();
        assert!(!scripts.contains("unsafe"), "{scripts}");
        assert!(csp(b"<p>no scripts</p>").contains("script-src 'self';"));
        // As the browser parses it: CRLF and a lone CR are LF.
        // `printf 'a\nb\nc' | openssl dgst -sha256 -binary | base64`
        let lf = "6n+wi3otxGGf+3x7s42VogR5NfoWXXGxLv04UqLm0Mw=";
        assert_eq!(inline_script_hashes(b"<script>a\r\nb\rc</script>"), [lf]);
        assert_eq!(inline_script_hashes(b"<script>a\nb\nc</script>"), [lf]);
    }

    #[test]
    fn maps_only_safe_paths_to_assets() {
        assert_eq!(asset_path("/").as_deref(), Some("index.html"));
        assert_eq!(asset_path("/?x=1").as_deref(), Some("index.html"));
        assert_eq!(
            asset_path("/assets/index-Ab1_c.js").as_deref(),
            Some("assets/index-Ab1_c.js")
        );
        for bad in [
            "",
            "assets/a.js",
            "/../secret",
            "/assets/../../x",
            "/a//b",
            "/./a",
            "/a\\b",
            "/%2e%2e/x",
            "/a b",
            "/a/",
            "http://x/",
        ] {
            assert_eq!(asset_path(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn lets_in_ip_and_localhost_hosts_and_named_ones_only_when_allowed() {
        let allowed = vec!["watchman.example.com".to_string()];
        for ok in [
            "127.0.0.1:6768",
            "192.168.1.4",
            "[::1]:6768",
            "localhost:6768",
            "Watchman.Example.com",
        ] {
            assert!(host_allowed(ok, &allowed), "{ok}");
        }
        for bad in [
            "evil.example.com:6768",
            "",
            "rebind.attacker.test",
            "127.0.0.1.attacker.test",
        ] {
            assert!(!host_allowed(bad, &allowed), "{bad}");
        }
    }

    #[test]
    fn a_browser_is_let_in_only_from_the_page_it_was_served() {
        let web = Web {
            assets: Box::new(|_| None),
            allowed_hosts: vec![],
        };
        let head = |origin: Option<&str>, host: &str| Head {
            method: "GET".into(),
            target: "/".into(),
            headers: [("host".to_string(), host.to_string())]
                .into_iter()
                .chain(origin.map(|o| ("origin".to_string(), o.to_string())))
                .collect(),
        };
        assert_eq!(
            check_browser(&head(None, "127.0.0.1:6768"), None),
            None,
            "not a browser"
        );
        assert!(
            check_browser(&head(Some("http://127.0.0.1:6768"), "127.0.0.1:6768"), None).is_some(),
            "no web client"
        );
        assert_eq!(
            check_browser(
                &head(Some("http://127.0.0.1:6768"), "127.0.0.1:6768"),
                Some(&web)
            ),
            None
        );
        assert_eq!(
            check_browser(
                &head(Some("https://192.168.1.4:6768"), "192.168.1.4:6768"),
                Some(&web)
            ),
            None
        );
        for (origin, host) in [
            ("https://evil.example.com", "127.0.0.1:6768"),
            ("http://127.0.0.1:9999", "127.0.0.1:6768"),
            ("http://rebind.test:6768", "rebind.test:6768"),
            ("null", "127.0.0.1:6768"),
            ("file://", "127.0.0.1:6768"),
        ] {
            assert!(
                check_browser(&head(Some(origin), host), Some(&web)).is_some(),
                "{origin} at {host}"
            );
        }
    }
}
