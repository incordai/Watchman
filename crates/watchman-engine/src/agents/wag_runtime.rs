//! Per-Worker Workload Authorization Grant (WAG) Runtime Lifecycle.
//!
//! 1:1 pure-Rust (`#![forbid(unsafe_code)]`) counterpart to:
//! - `D:\Projects\watchman\src\features\settings\model\wagClient.ts`
//! - `D:\Projects\watchman\src-tauri\src\agents\control.rs` (`control_wag_set` / `control_wag_clear`)
//!
//! All HTTP URLs route exclusively through `crate::engine_api::wag::*` (zero hardcoded `/v1/` literals).

#![forbid(unsafe_code)]

use std::collections::HashMap;
use std::process::Command;
use std::sync::{Mutex, OnceLock};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, inmem_base_url, post_json, read_owner_token};

pub const ENV_WAG_TOKEN: &str = "WATCHMAN_WAG_TOKEN";
pub const ENV_WAG_ISSUER: &str = "WATCHMAN_WAG_ISSUER";
pub const ENV_WAG_JWKS_URL: &str = "WATCHMAN_WAG_JWKS_URL";
pub const ENV_WAG_TOKEN_ENDPOINT: &str = "WATCHMAN_WAG_TOKEN_ENDPOINT";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkerWagEnv {
    pub token: String,
    pub issuer: String,
    pub jwks_url: String,
    pub token_endpoint: String,
    pub jti: String,
}

static WORKER_WAGS: OnceLock<Mutex<HashMap<String, WorkerWagEnv>>> = OnceLock::new();

fn worker_wags() -> &'static Mutex<HashMap<String, WorkerWagEnv>> {
    WORKER_WAGS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Default least-privilege scopes per Watchman agent role (`wagClient.ts` `defaultScopesForRole`).
pub fn default_scopes_for_role(role: &str) -> Vec<String> {
    let r = role.trim().to_ascii_lowercase();
    if r.contains("lead") || r.contains("orchestrator") {
        vec![
            "memory.read".into(),
            "memory.write".into(),
            "mcp.tools.read".into(),
            "orchestrator.lead".into(),
        ]
    } else if r.contains("research") {
        vec![
            "memory.read".into(),
            "research.read".into(),
            "mcp.tools.read".into(),
        ]
    } else if r.contains("review") || r.contains("audit") || r.contains("read") {
        vec!["memory.read".into(), "mcp.tools.read".into()]
    } else {
        vec![
            "memory.read".into(),
            "memory.write".into(),
            "mcp.tools.read".into(),
            "orchestrator.worker".into(),
        ]
    }
}

/// Unwraps `resp.get("grant").unwrap_or(resp)` from `POST /v1/memory/wag/issue` into `WorkerWagEnv`.
pub fn extract_issued_wag_env(resp: &Value) -> Result<WorkerWagEnv, String> {
    let grant = resp.get("grant").unwrap_or(resp);
    let token = grant
        .get("wag_token")
        .or_else(|| grant.get("token"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "WAG issue response missing wag_token".to_string())?
        .to_string();
    let jti = grant
        .get("jti")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let issuer = grant
        .get("issuer")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(inmem_base_url);
    let base = issuer.trim_end_matches('/');
    let jwks_url = grant
        .get("jwks_url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("{base}/.well-known/jwks.json"));
    let token_endpoint = grant
        .get("token_endpoint")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("{base}/oauth/token"));
    Ok(WorkerWagEnv {
        token,
        issuer,
        jwks_url,
        token_endpoint,
        jti,
    })
}

/// Mints a short-lived Ed25519 WAG for a worker session via `engine_api::wag::issue()`
/// and binds its env into the global `WORKER_WAGS` registry.
#[allow(clippy::too_many_arguments)]
pub fn mint_and_bind_worker_wag(
    session_id: &str,
    role: &str,
    lead_id: &str,
    run_id: &str,
    task_id: &str,
    provider: &str,
    model: &str,
    project: &str,
) -> Result<WorkerWagEnv, String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return Err("Empty worker session_id for WAG mint".into());
    }
    let eff_role = if role.trim().is_empty() {
        "worker"
    } else {
        role.trim()
    };
    let scopes = default_scopes_for_role(eff_role);
    let mut body = json!({
        "agent_id": sid,
        "role": eff_role,
        "ttl_secs": 900,
        "actor_sub": format!("urn:incord:lead:{}", lead_id.trim()),
        "scopes": scopes,
    });
    if let Some(map) = body.as_object_mut() {
        if !run_id.trim().is_empty() {
            map.insert("run_id".into(), json!(run_id.trim()));
        }
        if !task_id.trim().is_empty() {
            map.insert("task_id".into(), json!(task_id.trim()));
        }
        if !provider.trim().is_empty() {
            map.insert("provider".into(), json!(provider.trim()));
        }
        if !model.trim().is_empty() {
            map.insert("model".into(), json!(model.trim()));
        }
        if !project.trim().is_empty() {
            map.insert("project".into(), json!(project.trim()));
        }
    }
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let resp = match post_json(&client, &engine_api::wag::issue(), body, tok.as_deref()) {
        Ok(v) => v,
        Err(err) => {
            crate::app::app_log_line(
                "wag.mint",
                &format!("err session_id={sid} role={eff_role} task_id={task_id} err={err}"),
            );
            return Err(err);
        }
    };
    let env = extract_issued_wag_env(&resp)?;
    if let Ok(mut g) = worker_wags().lock() {
        g.insert(sid.to_string(), env.clone());
    }
    crate::app::app_log_line(
        "wag.mint",
        &format!(
            "ok session_id={sid} role={eff_role} task_id={task_id} jti={}",
            env.jti
        ),
    );
    Ok(env)
}

/// Looks up the active `WorkerWagEnv` bound to `session_id`.
pub fn get_worker_wag_env(session_id: &str) -> Option<WorkerWagEnv> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return None;
    }
    worker_wags().lock().ok().and_then(|g| g.get(sid).cloned())
}

/// Immediately unbinds `session_id` from `WORKER_WAGS` and revokes its grant on `inmem`.
pub fn revoke_worker_wag(session_id: &str) {
    let sid = session_id.trim();
    if sid.is_empty() {
        return;
    }
    let removed = worker_wags().lock().ok().and_then(|mut g| g.remove(sid));
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let res = post_json(
        &client,
        &engine_api::wag::revoke(),
        json!({ "agent_id": sid }),
        tok.as_deref(),
    );
    match res {
        Ok(_) => crate::app::app_log_line(
            "wag.revoke",
            &format!(
                "ok session_id={sid} jti={}",
                removed.as_ref().map(|w| w.jti.as_str()).unwrap_or("-")
            ),
        ),
        Err(err) => crate::app::app_log_line(
            "wag.revoke",
            &format!("err session_id={sid} err={err}"),
        ),
    }
}

/// ALWAYS scrubs `WATCHMAN_WAG_*` from `cmd` first, then injects the worker's bound WAG if present.
pub fn apply_worker_wag_env(cmd: &mut Command, session_id: &str) {
    cmd.env_remove(ENV_WAG_TOKEN)
        .env_remove(ENV_WAG_ISSUER)
        .env_remove(ENV_WAG_JWKS_URL)
        .env_remove(ENV_WAG_TOKEN_ENDPOINT);

    if let Some(wag) = get_worker_wag_env(session_id) {
        cmd.env(ENV_WAG_TOKEN, wag.token)
            .env(ENV_WAG_ISSUER, wag.issuer)
            .env(ENV_WAG_JWKS_URL, wag.jwks_url)
            .env(ENV_WAG_TOKEN_ENDPOINT, wag.token_endpoint);
    }
}

/// Base64url-decodes a JWT's `(header, payload)` JSON for safe UI inspection (no signature check).
pub fn decode_wag_jwt_preview(token: &str) -> Option<(Value, Value)> {
    let mut parts = token.trim().split('.');
    let h_seg = parts.next()?;
    let p_seg = parts.next()?;
    let s_seg = parts.next()?;
    if parts.next().is_some() || h_seg.is_empty() || p_seg.is_empty() || s_seg.is_empty() {
        return None;
    }
    let decode_json = |seg: &str| -> Option<Value> {
        let trimmed = seg.trim_end_matches('=');
        let bytes = URL_SAFE_NO_PAD.decode(trimmed).ok()?;
        serde_json::from_slice::<Value>(&bytes).ok()
    };
    Some((decode_json(h_seg)?, decode_json(p_seg)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unwraps_nested_grant_and_flat_issue_responses() {
        let nested = json!({
            "ok": true,
            "grant": {
                "jti": "wag-jti-1",
                "wag_token": "hdr.pay.sig",
                "issuer": "http://127.0.0.1:9180",
                "jwks_url": "http://127.0.0.1:9180/.well-known/jwks.json",
                "token_endpoint": "http://127.0.0.1:9180/oauth/token"
            }
        });
        let env = extract_issued_wag_env(&nested).unwrap();
        assert_eq!(env.jti, "wag-jti-1");
        assert_eq!(env.token, "hdr.pay.sig");
        assert_eq!(env.issuer, "http://127.0.0.1:9180");
        assert_eq!(env.jwks_url, "http://127.0.0.1:9180/.well-known/jwks.json");
        assert_eq!(env.token_endpoint, "http://127.0.0.1:9180/oauth/token");

        let flat = json!({
            "jti": "wag-jti-2",
            "wag_token": "a.b.c",
            "issuer": "http://127.0.0.1:9180/"
        });
        let env2 = extract_issued_wag_env(&flat).unwrap();
        assert_eq!(env2.jti, "wag-jti-2");
        assert_eq!(env2.jwks_url, "http://127.0.0.1:9180/.well-known/jwks.json");
        assert_eq!(env2.token_endpoint, "http://127.0.0.1:9180/oauth/token");
    }

    #[test]
    fn decodes_wag_jwt_header_and_payload_preview() {
        let header = URL_SAFE_NO_PAD.encode(r#"{"alg":"EdDSA","typ":"JWT","kid":"k1"}"#);
        let payload = URL_SAFE_NO_PAD.encode(r#"{"sub":"urn:incord:agent:w1","jti":"j1","scope":"memory.read"}"#);
        let token = format!("{header}.{payload}.signature_part");
        let (h, p) = decode_wag_jwt_preview(&token).expect("valid jwt preview");
        assert_eq!(h["alg"], "EdDSA");
        assert_eq!(h["kid"], "k1");
        assert_eq!(p["sub"], "urn:incord:agent:w1");
        assert_eq!(p["jti"], "j1");
        assert!(decode_wag_jwt_preview("not.a.valid.jwt").is_none());
        assert!(decode_wag_jwt_preview("only-one-part").is_none());
    }

    #[test]
    fn scrubs_wag_env_when_unbound_and_injects_when_bound() {
        let sid = format!("wag-test-{}", std::process::id());
        let mut cmd_unbound = Command::new("echo");
        apply_worker_wag_env(&mut cmd_unbound, &sid);
        let unbound_token = cmd_unbound
            .get_envs()
            .find(|(k, _)| *k == ENV_WAG_TOKEN)
            .map(|(_, v)| v.map(|x| x.to_string_lossy().into_owned()));
        assert_eq!(unbound_token, Some(None));

        worker_wags().lock().unwrap().insert(
            sid.clone(),
            WorkerWagEnv {
                token: "tok-123".into(),
                issuer: "http://127.0.0.1:9180".into(),
                jwks_url: "http://127.0.0.1:9180/.well-known/jwks.json".into(),
                token_endpoint: "http://127.0.0.1:9180/oauth/token".into(),
                jti: "jti-123".into(),
            },
        );
        let mut cmd_bound = Command::new("echo");
        apply_worker_wag_env(&mut cmd_bound, &sid);
        let bound_token = cmd_bound
            .get_envs()
            .find(|(k, _)| *k == ENV_WAG_TOKEN)
            .and_then(|(_, v)| v.map(|x| x.to_string_lossy().into_owned()));
        assert_eq!(bound_token.as_deref(), Some("tok-123"));
        worker_wags().lock().unwrap().remove(&sid);
    }
}
