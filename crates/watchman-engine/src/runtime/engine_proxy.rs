//! `engine.request` RPC proxy to local `inmem` (`src-tauri/src/runtime/engine.rs` 1:1).
//! Restricts mobile/LAN callers strictly to `/v1/memory/`, `/v1/owner/`, and GET-only `/v1/orch/`,
//! requiring Full access for any mutation or secret-bearing path segment.

#![deny(unsafe_code)]

use std::io::Read;

use base64::Engine as _;
use serde_json::{Value, json};

use crate::{api_version, client_with_timeout, inmem_base_url, read_owner_token};

fn allowed_prefixes() -> [String; 3] {
    let ver = api_version();
    [
        format!("/{ver}/memory/"),
        format!("/{ver}/owner/"),
        format!("/{ver}/orch/"),
    ]
}
const SECRET_SEGMENTS: &[&str] = &[
    "key",
    "keys",
    "token",
    "tokens",
    "secret",
    "secrets",
    "credentials",
    "invites",
    "owner-invites",
];
const MAX_BODY_BYTES: u64 = 16 * 1024 * 1024;

pub fn engine_request_needs_full_access(params: &Value) -> bool {
    let Some(method) = params.get("method").and_then(Value::as_str) else {
        return true;
    };
    let Some(path) = params.get("path").and_then(Value::as_str) else {
        return true;
    };
    if !method.eq_ignore_ascii_case("GET") {
        return true;
    }
    let clean = path.split(['?', '#']).next().unwrap_or("");
    clean
        .split('/')
        .any(|seg| SECRET_SEGMENTS.contains(&seg.to_ascii_lowercase().as_str()))
}

fn validate_engine_route(method: &str, path: &str) -> Result<(), String> {
    if path.len() > 4096 || !path.chars().all(|c| c.is_ascii_graphic()) {
        return Err("Invalid engine path.".into());
    }
    if path.contains("..") || path.to_ascii_lowercase().contains("%2e") || path.starts_with("//") {
        return Err("Path traversal is not allowed.".into());
    }
    let prefixes = allowed_prefixes();
    if !prefixes.iter().any(|p| path.starts_with(p.as_str())) {
        return Err("Route is not a permitted memory engine path.".into());
    }
    let orch_prefix = &prefixes[2];
    if path.starts_with(orch_prefix.as_str()) && !method.eq_ignore_ascii_case("GET") {
        return Err("Orchestration mutations are desktop-only.".into());
    }
    if path.starts_with(orch_prefix.as_str()) && path.contains("/intents") {
        return Err("Orchestration lease polling is desktop-only.".into());
    }
    Ok(())
}

/// Proxies one `engine.request` RPC call (`{method, path, contentType?, bodyBase64?}`) to local `inmem`.
pub fn dispatch_engine_request(params: &Value, allow_full: bool) -> Result<Value, String> {
    if engine_request_needs_full_access(params) && !allow_full {
        return Err("This engine request requires full device access.".into());
    }
    let method = params
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or("GET")
        .to_ascii_uppercase();
    if !matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE") {
        return Err(format!("Unsupported HTTP method `{method}`."));
    }
    let path = params
        .get("path")
        .and_then(Value::as_str)
        .ok_or("Missing `path`.")?;
    validate_engine_route(&method, path)?;

    let url = format!("{}{path}", inmem_base_url().trim_end_matches('/'));
    let client = client_with_timeout(60_000);
    let tok = read_owner_token();
    let ct = params
        .get("contentType")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let body_in = if let Some(b64) = params.get("bodyBase64").and_then(Value::as_str) {
        Some(
            base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|e| format!("Invalid bodyBase64: {e}"))?,
        )
    } else {
        None
    };

    let resp = match method.as_str() {
        "GET" => {
            let mut r = client.get(&url);
            if let Some(ref t) = tok {
                r = r.header("Authorization", &format!("Bearer {t}"));
            }
            r.call()
        }
        "DELETE" => {
            let mut r = client.delete(&url);
            if let Some(ref t) = tok {
                r = r.header("Authorization", &format!("Bearer {t}"));
            }
            r.call()
        }
        "POST" => {
            let mut r = client.post(&url);
            if let Some(ref t) = tok {
                r = r.header("Authorization", &format!("Bearer {t}"));
            }
            if let Some(c) = ct {
                r = r.header("Content-Type", c);
            }
            r.send(body_in.as_deref().unwrap_or(&[]))
        }
        "PUT" => {
            let mut r = client.put(&url);
            if let Some(ref t) = tok {
                r = r.header("Authorization", &format!("Bearer {t}"));
            }
            if let Some(c) = ct {
                r = r.header("Content-Type", c);
            }
            r.send(body_in.as_deref().unwrap_or(&[]))
        }
        "PATCH" => {
            let mut r = client.patch(&url);
            if let Some(ref t) = tok {
                r = r.header("Authorization", &format!("Bearer {t}"));
            }
            if let Some(c) = ct {
                r = r.header("Content-Type", c);
            }
            r.send(body_in.as_deref().unwrap_or(&[]))
        }
        _ => return Err(format!("Unsupported HTTP method `{method}`.")),
    };

    let mut r = resp.map_err(|e| format!("Engine unreachable: {e}"))?;
    let status = r.status().as_u16();
    let content_type = r
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let mut body_bytes = Vec::new();
    let _ = r
        .body_mut()
        .as_reader()
        .take(MAX_BODY_BYTES)
        .read_to_end(&mut body_bytes);

    let body_b64 = base64::engine::general_purpose::STANDARD.encode(&body_bytes);
    Ok(json!({
        "status": status,
        "contentType": content_type,
        "bodyBase64": body_b64,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guards_engine_request_routes_and_secret_segments() {
        let ver = api_version();
        let mem_h = format!("/{ver}/memory/health");
        let own_k = format!("/{ver}/owner/key");
        let orch_r = format!("/{ver}/orch/runs");
        let trav = format!("/{ver}/memory/../secret");
        assert!(!engine_request_needs_full_access(&json!({"method":"GET","path":mem_h})));
        assert!(engine_request_needs_full_access(&json!({"method":"POST","path":mem_h})));
        assert!(engine_request_needs_full_access(&json!({"method":"GET","path":own_k})));
        assert!(validate_engine_route("GET", &mem_h).is_ok());
        assert!(validate_engine_route("POST", &orch_r).is_err());
        assert!(validate_engine_route("GET", &trav).is_err());
        assert!(validate_engine_route("GET", "/etc/passwd").is_err());
    }
}
