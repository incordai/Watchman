// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Runs of the engine's Orchestrator (Incord, `/v1/orch/…`), from the desktop's
//! side: the one secret each run has, and the lead's actions that need it.
//!
//! When a run starts, the engine returns its token once (`POST …/approve`);
//! the window hands it here (`orch_run_token_save`) and never reads it back.
//! It is kept in the OS credential store beside the provider keys
//! (`provider_keys.rs`), so a run survives a restart of Watchman. The lead's
//! control CLI reaches Watchman's own control server (`control.rs`), and the
//! window passes each action here (`orch_run_action`), which adds the token.
//! The window's other orchestration calls go to the engine directly
//! (`src/features/orchestration/engine/orchEngine.ts`); a phone reaches only
//! the read routes, through `runtime/engine.rs`.

use std::io::Read;
use std::time::Duration;

use serde_json::Value;

use crate::provider_keys::store_available;

const SERVICE: &str = "Watchman orchestration runs";
/// The engine holds an action up to 25 s (`MAX_HOLD_S`); the control server
/// waits 35 s for the window's reply (`control.rs`). This sits between them.
const ACTION_TIMEOUT: Duration = Duration::from_secs(32);
/// The engine answers an action with one small JSON object.
const MAX_ANSWER: u64 = 4 * 1024 * 1024;

/// A run id as the engine makes them; anything else is refused before it
/// becomes a credential name or a URL.
fn run_id(id: &str) -> Result<&str, String> {
    let valid = !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if valid {
        Ok(id)
    } else {
        Err("Not an orchestration run id".into())
    }
}

/// The engine's run token: 64 hex characters (32 random bytes).
fn run_token(token: &str) -> Result<&str, String> {
    if token.len() == 64 && token.chars().all(|c| c.is_ascii_hexdigit()) {
        Ok(token)
    } else {
        Err("Not an orchestration run token".into())
    }
}

fn saved_token(id: &str) -> Result<String, String> {
    if !store_available() {
        return Err("This computer has no credential store, so the run's token wasn't kept".into());
    }
    match crate::vault::get_or_migrate("orch_runs", id, SERVICE, id)? {
        Some(token) => run_token(&token).map(str::to_string),
        None => Err(
            "This run's token isn't saved on this computer; the run can only be read here".into(),
        ),
    }
}

/// Keep the token the engine returned when `run_id`'s run started.
#[tauri::command]
pub fn orch_run_token_save(run_id: String, token: String) -> Result<(), String> {
    let id = self::run_id(&run_id)?;
    crate::vault::set("orch_runs", id, run_token(&token)?)
}

/// Forget `run_id`'s token, once its run is deleted. None saved is not an error.
#[tauri::command]
pub fn orch_run_token_forget(run_id: String) -> Result<(), String> {
    let id = self::run_id(&run_id)?;
    if !store_available() {
        return Ok(());
    }
    crate::vault::delete_with_legacy("orch_runs", id, SERVICE, id)
}

/// One action of `run_id`'s lead (`POST /v1/orch/runs/{id}/actions`), with
/// the run's token. `body` is `{cwd, request_id, action, input}`; the answer
/// is the engine's own `{ok, result?, error?, pending?}`.
#[tauri::command]
pub async fn orch_run_action(run_id: String, body: Value) -> Result<Value, String> {
    let id = self::run_id(&run_id)?.to_string();
    if !body.is_object() {
        return Err("An action is a JSON object".into());
    }
    let token = saved_token(&id)?;
    let origin = crate::runtime::engine::default_origin();
    let action_name = body
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    let t0 = std::time::Instant::now();
    let res =
        tauri::async_runtime::spawn_blocking(move || post_action(&origin, &id, &token, &body))
            .await
            .map_err(|e| e.to_string())?;
    let elapsed_us = t0.elapsed().as_micros() as u64;
    let ok = res
        .as_ref()
        .is_ok_and(|v| v.get("ok").and_then(Value::as_bool).unwrap_or(true));
    crate::inmetric_service::record_orch_action(&action_name, elapsed_us, ok);
    res
}

fn post_action(origin: &str, id: &str, token: &str, body: &Value) -> Result<Value, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(5))
        .timeout(ACTION_TIMEOUT)
        .redirects(0)
        .build();
    let answer = agent
        .post(&format!("{origin}/v1/orch/runs/{id}/actions"))
        .set("Authorization", &format!("Bearer {token}"))
        .set("Content-Type", "application/json")
        .send_string(&body.to_string());
    let response = match answer {
        Ok(response) | Err(ureq::Error::Status(_, response)) => response,
        Err(error) => return Err(format!("The memory engine isn't answering ({error})")),
    };
    let status = response.status();
    let mut text = String::new();
    response
        .into_reader()
        .take(MAX_ANSWER)
        .read_to_string(&mut text)
        .map_err(|e| format!("Reading the engine's answer: {e}"))?;
    let parsed: Option<Value> = serde_json::from_str(&text).ok();
    if status != 200 {
        let reason = parsed
            .as_ref()
            .and_then(|v| v.get("error"))
            .and_then(Value::as_str)
            .map_or_else(|| text.trim().to_string(), str::to_string);
        return Err(format!("The memory engine answered {status}: {reason}"));
    }
    parsed.ok_or_else(|| "The memory engine's answer isn't JSON".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;

    #[test]
    fn ids_and_tokens_are_checked_before_they_name_anything() {
        assert!(run_id("run-01_ab").is_ok());
        for bad in ["", "a/b", "..", "a b", "a%2fb", &"x".repeat(129)] {
            assert!(run_id(bad).is_err(), "{bad:?} was accepted");
        }
        assert!(run_token(&"ab".repeat(32)).is_ok());
        for bad in ["", "zz", &"a".repeat(63), &"g".repeat(64)] {
            assert!(run_token(bad).is_err(), "{bad:?} was accepted");
        }
    }

    /// A one-shot engine on loopback: answers with `status` and `body`, and
    /// hands back the request it read.
    fn engine(status: u16, body: &'static str) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut seen = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let n = stream.read(&mut buf).unwrap_or(0);
                seen.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&seen);
                if let Some(head) = text.find("\r\n\r\n") {
                    let length = text[..head]
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse::<usize>().unwrap())
                        })
                        .unwrap_or(0);
                    if seen.len() >= head + 4 + length {
                        break;
                    }
                }
                if n == 0 {
                    break;
                }
            }
            write!(stream, "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            String::from_utf8_lossy(&seen).into_owned()
        });
        (origin, handle)
    }

    #[test]
    fn an_action_carries_the_run_token_and_returns_the_engines_answer() {
        let (origin, seen) = engine(200, r#"{"ok":false,"error":"Review all tasks first"}"#);
        let token = "ab".repeat(32);
        let body = serde_json::json!({"cwd": "/repo", "request_id": "r1", "action": "finish", "input": {}});
        let answer = post_action(&origin, "run-1", &token, &body).unwrap();
        assert_eq!(answer["ok"], false);
        assert_eq!(answer["error"], "Review all tasks first");
        let request = seen.join().unwrap();
        assert!(
            request.starts_with("POST /v1/orch/runs/run-1/actions "),
            "{request}"
        );
        assert!(
            request.contains(&format!("Bearer {token}")),
            "the token was not sent"
        );
        assert!(request.contains(r#""request_id":"r1""#));
    }

    #[test]
    fn a_refused_token_names_the_engines_reason() {
        let (origin, seen) = engine(
            401,
            r#"{"error":"the run token is not valid for this run"}"#,
        );
        let error =
            post_action(&origin, "run-1", &"ab".repeat(32), &serde_json::json!({})).unwrap_err();
        seen.join().unwrap();
        assert_eq!(
            error,
            "The memory engine answered 401: the run token is not valid for this run"
        );
    }
}
