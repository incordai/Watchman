//! Read-only desktop status, service probe, provider account, and tracker RPC handlers for
//! `watchman.incord.ai`. Extracted from `pwa_compat.rs` to keep module fan-out low.

#![deny(unsafe_code)]

use std::fs;

use serde_json::{Value, json};

use super::events::publish_runtime_event;
use crate::providers::watchman_data_dir;

/// Handles desktop status, services, providers, and tracker status methods expected on PWA boot.
/// Topic: pwa phone link
pub fn rpc_status_and_services(
    method: &str,
    params: &Value,
) -> Result<Value, (&'static str, String)> {
    if let Some(res) = rpc_desk_and_services(method, params) {
        return res;
    }
    rpc_providers_and_trackers(method, params)
}

/// Handles `desk.*`, `app.log`, `chat.*`, and companion service probe methods.
/// Topic: pwa phone link
fn rpc_desk_and_services(
    method: &str,
    params: &Value,
) -> Option<Result<Value, (&'static str, String)>> {
    match method {
        "desk.homeDir" => Some(Ok(Value::String(
            std::env::var("USERPROFILE")
                .or_else(|_| std::env::var("HOME"))
                .unwrap_or_default(),
        ))),
        "desk.defaultCwd" => Some(Ok(Value::String(
            std::env::current_dir()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default(),
        ))),
        "desk.systemResources" => {
            let r = crate::sample_system_resources();
            Some(Ok(json!({
                "cpuPercent": r.cpu_percent,
                "gpuPercent": r.gpu_percent,
                "memoryPercent": r.memory_percent,
                "freeMemoryBytes": r.free_memory_bytes,
                "totalMemoryBytes": r.total_memory_bytes,
                "cpuCores": r.cpu_cores,
            })))
        }
        "desk.permissionsStatus" => Some(Ok(json!({ "platform": std::env::consts::OS, "ok": true }))),
        "desk.agentMemory" => Some(Ok(json!({}))),
        "app.log" => {
            let ev = params.get("event").and_then(Value::as_str).unwrap_or("event");
            let detail = params.get("detail").and_then(Value::as_str).unwrap_or("");
            crate::app::app_log_line(&format!("device.{ev}"), detail);
            Some(Ok(Value::Null))
        }
        "chat.workspaceDir" => {
            let dir = watchman_data_dir()
                .unwrap_or_else(std::env::temp_dir)
                .join("chat-workspace");
            let _ = fs::create_dir_all(&dir);
            Some(Ok(Value::String(dir.to_string_lossy().into_owned())))
        }
        "chats.push" => {
            publish_runtime_event("chats", "watchman:chat-stream", params.clone());
            Some(Ok(json!({ "ok": true })))
        }
        "inagent.status" | "inagent.ensure" => {
            let client = crate::client_with_timeout(1_200);
            let online =
                crate::get_json(&client, &crate::engine_api::inagent_health::health(), None).is_ok();
            Some(Ok(json!({ "online": online, "url": crate::inagent_base_url() })))
        }
        "incu.status" => {
            let client = crate::client_with_timeout(1_200);
            let tok = crate::read_owner_token();
            let st = crate::probe_incu(&client, tok.as_deref());
            Some(Ok(json!({
                "online": st.online,
                "url": crate::incu_base_url(),
                "detail": st.error
            })))
        }
        "services.softwareStatus" | "services.webReaderStatus" => Some(Ok(
            json!({ "services": super::discovery::discover_runtime_services() }),
        )),
        _ => None,
    }
}

/// Handles provider account/limit, cloud session, tracker, and local-model status probes.
/// Topic: pwa phone link
fn rpc_providers_and_trackers(
    method: &str,
    params: &Value,
) -> Result<Value, (&'static str, String)> {
    match method {
        "providers.accountsLoad" => serde_json::to_value(crate::load_provider_accounts())
            .map_err(|e| ("internal", e.to_string())),
        "providers.keysStatus" => Ok(json!({})),
        "providers.incodeTokenLimits" => serde_json::to_value(crate::load_incode_token_limits())
            .map_err(|e| ("internal", e.to_string())),
        "cloud.sessionStatus" => {
            let gw = params
                .get("base")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(crate::INCORD_CLOUD_GATEWAY);
            let signed_in = crate::ensure_fresh_access_token(gw).is_ok();
            Ok(json!({ "signedIn": signed_in, "base": gw }))
        }
        "github.status" | "linear.status" | "jira.status" | "gitlab.status"
        | "azureDevops.status" => Ok(json!({ "connected": false })),
        "orchestration.load" => Ok(Value::Null),
        "orchestration.unfinished" => serde_json::to_value(crate::agents::control_unfinished())
            .map_err(|e| ("internal", e.to_string())),
        "sessionCapture.get" => {
            let chat = crate::load_chat_prefs();
            Ok(json!({
                "enabled": chat.capture_enabled,
                "send": chat.capture_send,
                "keepDays": chat.capture_keep_days
            }))
        }
        "localModels.choices" => {
            let snap = crate::fetch_local_models_snapshot();
            let slots: Vec<Value> = snap
                .slots
                .into_iter()
                .map(|sl| json!({ "id": sl.id, "name": sl.name, "state": sl.state, "detail": sl.detail }))
                .collect();
            Ok(json!({ "slots": slots }))
        }
        "voice.characters" | "plugins.list" => Ok(json!([])),
        "inmetric.snapshot" => Ok(json!({})),
        _ => Err(("not_found", format!("no method {method}"))),
    }
}

#[cfg(test)]
mod pwa_status_tests {
    use super::*;

    /// Verifies `pwa_status` returns exact `watchman.incord.ai` shapes and `not_found` for unknown methods.
    /// Topic: tests
    #[test]
    fn pwa_status_returns_expected_desk_and_catalog_shapes() {
        assert!(rpc_status_and_services("desk.homeDir", &json!({})).unwrap().is_string());
        assert!(rpc_status_and_services("desk.defaultCwd", &json!({})).unwrap().is_string());
        let perms = rpc_status_and_services("desk.permissionsStatus", &json!({})).unwrap();
        assert_eq!(perms["ok"], true);
        assert!(rpc_status_and_services("voice.characters", &json!({})).unwrap().is_array());
        let err = rpc_status_and_services("desk.nonexistent", &json!({})).unwrap_err();
        assert_eq!(err.0, "not_found");
    }
}
