//! Shared HTTP JSON client helpers, owner-token loader, and URL encoding for local Incord services.

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use serde_json::Value;

pub(crate) fn client_with_timeout(ms: u64) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_millis(ms)))
        .http_status_as_error(false)
        .build()
        .into()
}

pub(crate) fn read_owner_token() -> Option<String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    for rel in [".incord/owner.token", ".incord/api.token", ".incord/auth_token"] {
        let p = home.join(rel);
        if let Ok(raw) = fs::read_to_string(p) {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    if let Ok(raw) = fs::read_to_string(home.join(".incord").join("memory-config.toml")) {
        for line in raw.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("admin_token")
                && let Some((_, val)) = rest.split_once('=')
            {
                let clean = val.trim().trim_matches('"').trim_matches('\'');
                if !clean.is_empty() {
                    return Some(clean.to_string());
                }
            }
        }
    }
    None
}

/// Reads the owner app key (`~/.incord/auth/owner-app.key`) created by `inmem` at startup.
/// Sent as `x-incord-owner-key` on loopback calls so `inmem` recognizes Watchman as the owner app
/// (`ownerAppKey.ts` / `api/baseline_api.rs`).
pub(crate) fn read_owner_app_key() -> Option<String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    let p = home.join(".incord").join("auth").join("owner-app.key");
    let raw = fs::read_to_string(p).ok()?;
    let clean = raw.trim();
    if clean.len() >= 32 {
        Some(clean.to_string())
    } else {
        None
    }
}

fn extract_http_error(status: u16, raw: &str, parsed: &Value) -> String {
    if let Some(msg) = parsed
        .get("error")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return format!("HTTP {status}: {msg}");
    }
    let clean = raw.trim();
    if !clean.is_empty() {
        let snippet: String = clean.chars().take(240).collect();
        return format!("HTTP {status}: {snippet}");
    }
    format!("HTTP {status}")
}

const REPLY_MAX_BYTES: usize = 2 * 1024 * 1024;

fn is_loopback_url(url: &str) -> bool {
    let Some((_, rest)) = url.split_once("://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or("");
    if let Some(tail) = host_port.strip_prefix("[::1]") {
        return tail.is_empty() || tail.starts_with(':');
    }
    let host = host_port.split(':').next().unwrap_or("").to_ascii_lowercase();
    host == "127.0.0.1" || host == "localhost"
}

fn read_json_and_raw(resp: &mut ureq::http::Response<ureq::Body>) -> (String, Value) {
    use std::io::Read;
    let mut bytes = Vec::new();
    let _ = resp
        .body_mut()
        .as_reader()
        .take(REPLY_MAX_BYTES as u64)
        .read_to_end(&mut bytes);
    let raw = String::from_utf8_lossy(&bytes).into_owned();
    let parsed = serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null);
    (raw, parsed)
}

/// Logs HTTP request errors and slow-request timings to `watchman.log`, suppressing noisy
/// offline loopback probes and intentional `?timeout_s=` long-polls.
/// Topic: http client
fn log_http_result(method: &str, url: &str, status: Option<u16>, started: std::time::Instant, err: Option<&str>) {
    let ms = started.elapsed().as_millis();
    if let Some(e) = err {
        // Skip noisy offline health probes on loopback so startup probe retries stay clean;
        // log every other HTTP error & failure!
        let is_probe = url.ends_with("/health") || url.ends_with("/status");
        if !is_probe || status.is_some() {
            crate::app::app_log_line(
                "http.err",
                &format!(
                    "method={method} status={} ms={ms} url={url} err={e}",
                    status.map_or_else(|| "net".into(), |s| s.to_string())
                ),
            );
        }
    } else if method != "GET" {
        crate::app::app_log_line(
            "http.req",
            &format!(
                "method={method} status={} ms={ms} url={url}",
                status.unwrap_or(200)
            ),
        );
    // Skip false `http.slow` noise for intentional long-polling endpoints (`?timeout_s=...`).
    } else if ms >= 1_500 && !url.contains("timeout_s=") {
        crate::app::app_log_line(
            "http.slow",
            &format!(
                "method=GET status={} ms={ms} url={url}",
                status.unwrap_or(200)
            ),
        );
    }
}

pub(crate) fn get_json(agent: &ureq::Agent, url: &str, token: Option<&str>) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let mut req = agent.get(url).header("User-Agent", "Watchman");
    if let Some(tok) = token {
        req = req.header("Authorization", &format!("Bearer {tok}"));
    }
    if is_loopback_url(url)
        && let Some(okey) = read_owner_app_key()
    {
        req = req.header(crate::HEADER_OWNER_APP_KEY, &okey);
    }
    let mut resp = match req.call() {
        Ok(r) => r,
        Err(e) => {
            let msg = e.to_string();
            log_http_result("GET", url, None, started, Some(&msg));
            return Err(msg);
        }
    };
    let status = resp.status().as_u16();
    let (raw, parsed) = read_json_and_raw(&mut resp);
    if status >= 400 {
        let msg = extract_http_error(status, &raw, &parsed);
        log_http_result("GET", url, Some(status), started, Some(&msg));
        return Err(msg);
    }
    if parsed.is_null() && !raw.trim().is_empty() && raw.trim() != "null" {
        let msg = format!("Invalid JSON response from {url}");
        log_http_result("GET", url, Some(status), started, Some(&msg));
        return Err(msg);
    }
    log_http_result("GET", url, Some(status), started, None);
    Ok(parsed)
}

pub(crate) fn post_json(agent: &ureq::Agent, url: &str, body: Value, token: Option<&str>) -> Result<Value, String> {
    post_json_with_headers(agent, url, body, token, &[])
}

pub(crate) fn post_json_with_headers(
    agent: &ureq::Agent,
    url: &str,
    body: Value,
    token: Option<&str>,
    extra_headers: &[(&str, &str)],
) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let mut req = agent.post(url).header("User-Agent", "Watchman");
    if let Some(tok) = token {
        req = req.header("Authorization", &format!("Bearer {tok}"));
    }
    if is_loopback_url(url)
        && let Some(okey) = read_owner_app_key()
    {
        req = req.header(crate::HEADER_OWNER_APP_KEY, &okey);
    }
    for (k, v) in extra_headers {
        req = req.header(*k, *v);
    }
    let mut resp = match req.send_json(body) {
        Ok(r) => r,
        Err(e) => {
            let msg = e.to_string();
            log_http_result("POST", url, None, started, Some(&msg));
            return Err(msg);
        }
    };
    let status = resp.status().as_u16();
    let (raw, parsed) = read_json_and_raw(&mut resp);
    if status >= 400 {
        let msg = extract_http_error(status, &raw, &parsed);
        log_http_result("POST", url, Some(status), started, Some(&msg));
        return Err(msg);
    }
    log_http_result("POST", url, Some(status), started, None);
    Ok(parsed)
}

pub(crate) fn put_json(agent: &ureq::Agent, url: &str, body: Value, token: Option<&str>) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let mut req = agent.put(url).header("User-Agent", "Watchman");
    if let Some(tok) = token {
        req = req.header("Authorization", &format!("Bearer {tok}"));
    }
    if is_loopback_url(url)
        && let Some(okey) = read_owner_app_key()
    {
        req = req.header(crate::HEADER_OWNER_APP_KEY, &okey);
    }
    let mut resp = match req.send_json(body) {
        Ok(r) => r,
        Err(e) => {
            let msg = e.to_string();
            log_http_result("PUT", url, None, started, Some(&msg));
            return Err(msg);
        }
    };
    let status = resp.status().as_u16();
    let (raw, parsed) = read_json_and_raw(&mut resp);
    if status >= 400 {
        let msg = extract_http_error(status, &raw, &parsed);
        log_http_result("PUT", url, Some(status), started, Some(&msg));
        return Err(msg);
    }
    log_http_result("PUT", url, Some(status), started, None);
    Ok(parsed)
}

pub(crate) fn patch_json(agent: &ureq::Agent, url: &str, body: Value, token: Option<&str>) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let mut req = agent.patch(url).header("User-Agent", "Watchman");
    if let Some(tok) = token {
        req = req.header("Authorization", &format!("Bearer {tok}"));
    }
    if is_loopback_url(url)
        && let Some(okey) = read_owner_app_key()
    {
        req = req.header(crate::HEADER_OWNER_APP_KEY, &okey);
    }
    let mut resp = match req.send_json(body) {
        Ok(r) => r,
        Err(e) => {
            let msg = e.to_string();
            log_http_result("PATCH", url, None, started, Some(&msg));
            return Err(msg);
        }
    };
    let status = resp.status().as_u16();
    let (raw, parsed) = read_json_and_raw(&mut resp);
    if status >= 400 {
        let msg = extract_http_error(status, &raw, &parsed);
        log_http_result("PATCH", url, Some(status), started, Some(&msg));
        return Err(msg);
    }
    log_http_result("PATCH", url, Some(status), started, None);
    Ok(parsed)
}

pub(crate) fn delete_json(agent: &ureq::Agent, url: &str, token: Option<&str>) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let mut req = agent.delete(url).header("User-Agent", "Watchman");
    if let Some(tok) = token {
        req = req.header("Authorization", &format!("Bearer {tok}"));
    }
    if is_loopback_url(url)
        && let Some(okey) = read_owner_app_key()
    {
        req = req.header(crate::HEADER_OWNER_APP_KEY, &okey);
    }
    let mut resp = match req.call() {
        Ok(r) => r,
        Err(e) => {
            let msg = e.to_string();
            log_http_result("DELETE", url, None, started, Some(&msg));
            return Err(msg);
        }
    };
    let status = resp.status().as_u16();
    let (raw, parsed) = read_json_and_raw(&mut resp);
    if status >= 400 {
        let msg = extract_http_error(status, &raw, &parsed);
        log_http_result("DELETE", url, Some(status), started, Some(&msg));
        return Err(msg);
    }
    log_http_result("DELETE", url, Some(status), started, None);
    Ok(parsed)
}

pub(crate) fn delete_json_body(
    agent: &ureq::Agent,
    url: &str,
    body: Value,
    token: Option<&str>,
) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let mut req = agent
        .delete(url)
        .force_send_body()
        .header("User-Agent", "Watchman");
    if let Some(tok) = token {
        req = req.header("Authorization", &format!("Bearer {tok}"));
    }
    if is_loopback_url(url)
        && let Some(okey) = read_owner_app_key()
    {
        req = req.header(crate::HEADER_OWNER_APP_KEY, &okey);
    }
    let mut resp = match req.send_json(body) {
        Ok(r) => r,
        Err(e) => {
            let msg = e.to_string();
            log_http_result("DELETE", url, None, started, Some(&msg));
            return Err(msg);
        }
    };
    let status = resp.status().as_u16();
    let (raw, parsed) = read_json_and_raw(&mut resp);
    if status >= 400 {
        let msg = extract_http_error(status, &raw, &parsed);
        log_http_result("DELETE", url, Some(status), started, Some(&msg));
        return Err(msg);
    }
    log_http_result("DELETE", url, Some(status), started, None);
    Ok(parsed)
}

pub(crate) fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{b:02X}"));
            }
        }
    }
    out
}

const B64_ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub(crate) fn b64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ALPHA[((n >> 18) & 0x3f) as usize] as char);
        out.push(B64_ALPHA[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64_ALPHA[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(B64_ALPHA[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub(crate) fn b64_decode(input: &str) -> Result<Vec<u8>, ()> {
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if !clean.len().is_multiple_of(4) {
        return Err(());
    }
    let val = |b: u8| -> Option<u32> {
        match b {
            b'A'..=b'Z' => Some((b - b'A') as u32),
            b'a'..=b'z' => Some((b - b'a' + 26) as u32),
            b'0'..=b'9' => Some((b - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for chunk in clean.chunks(4) {
        let a = val(chunk[0]).ok_or(())?;
        let b = val(chunk[1]).ok_or(())?;
        let c = if chunk[2] == b'=' { 0 } else { val(chunk[2]).ok_or(())? };
        let d = if chunk[3] == b'=' { 0 } else { val(chunk[3]).ok_or(())? };
        let n = (a << 18) | (b << 12) | (c << 6) | d;
        out.push(((n >> 16) & 0xff) as u8);
        if chunk[2] != b'=' {
            out.push(((n >> 8) & 0xff) as u8);
        }
        if chunk[3] != b'=' {
            out.push((n & 0xff) as u8);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn extract_http_error_prefixes_status_code() {
        assert_eq!(
            extract_http_error(404, r#"{"error":"not_found"}"#, &json!({"error": "not_found"})),
            "HTTP 404: not_found"
        );
        assert_eq!(
            extract_http_error(409, r#"{"error":"conflict"}"#, &json!({"error": "conflict"})),
            "HTTP 409: conflict"
        );
        assert_eq!(
            extract_http_error(422, r#"{"error":"invalid_choice"}"#, &json!({"error": "invalid_choice"})),
            "HTTP 422: invalid_choice"
        );
        assert_eq!(
            extract_http_error(500, "internal failure", &Value::Null),
            "HTTP 500: internal failure"
        );
        assert_eq!(extract_http_error(400, "", &Value::Null), "HTTP 400");
    }
}
