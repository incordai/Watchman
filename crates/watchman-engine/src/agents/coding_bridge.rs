//! Pure-HTTP / local workspace coding bridge for UMA, Proxy, and Auditor (`codingBridge.ts` 1:1, 0 MCP).
//! Shares live rolling Station RAM Memory (`GET /v1/memory/intake/state`), live agent streams
//! (`GET/POST /v1/agents/live`), peer discovery/messaging (`GET /v1/agents/peers`, `POST /v1/agents/message`),
//! and debounced pre-spawn agent wiring (`POST /v1/memory/agents/heal`).

#![deny(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicI64, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{client_with_timeout, current_unix_ms, engine_api, get_json, post_json, read_owner_token};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct StationRamState {
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub topic: String,
    #[serde(default)]
    pub compact_state: String,
    #[serde(default)]
    pub recent_files: Vec<String>,
    #[serde(default)]
    pub last_access_unix: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct LiveAgentItem {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub at_ms: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct LiveAgentSession {
    #[serde(default)]
    pub session: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub last_ms: i64,
    #[serde(default)]
    pub items: Vec<LiveAgentItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct LiveAgentPeer {
    #[serde(default)]
    pub session: String,
    #[serde(default)]
    pub idle_secs: u64,
}

#[derive(Clone, Debug, Default)]
pub struct CodingSessionSummary {
    pub id: String,
    pub title: String,
    pub cwd: String,
    pub project: String,
    pub harness: String,
    pub model: String,
    pub busy: bool,
    pub queued_count: usize,
    pub last_user_prompt: String,
    pub last_assistant_snippet: String,
}

fn project_name_from_cwd(cwd: &str) -> String {
    let norm = cwd.trim().replace('\\', "/");
    let trimmed = norm.trim_end_matches('/');
    if trimmed.is_empty() {
        return "workspace".into();
    }
    trimmed.rsplit('/').next().unwrap_or(trimmed).to_string()
}

/// `GET /v1/memory/intake/state` — reads shared rolling Station RAM Memory across active stations.
pub fn fetch_station_ram_states(
    session_id: Option<&str>,
    cwd: Option<&str>,
) -> Vec<StationRamState> {
    let client = client_with_timeout(1_500);
    let tok = read_owner_token();
    let url = engine_api::memory::intake_state_query(session_id, cwd);
    let Ok(val) = get_json(&client, &url, tok.as_deref()) else {
        return Vec::new();
    };
    val.get("sessions")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<StationRamState>>(v).ok())
        .unwrap_or_default()
}

/// `GET /v1/agents/live` — live feed of prompts/tools/replies across terminal & Watchman agents.
pub fn fetch_live_terminal_agents() -> Vec<LiveAgentSession> {
    let client = client_with_timeout(1_500);
    let tok = read_owner_token();
    let Ok(val) = get_json(&client, &engine_api::agents::live(), tok.as_deref()) else {
        return Vec::new();
    };
    val.get("sessions")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<LiveAgentSession>>(v).ok())
        .unwrap_or_default()
}

/// `GET /v1/agents/peers` — live inter-agent messaging peers.
pub fn fetch_live_agent_peers(cwd: &str) -> Vec<LiveAgentPeer> {
    let client = client_with_timeout(1_500);
    let tok = read_owner_token();
    let Ok(val) = get_json(&client, &engine_api::agents::peers(cwd), tok.as_deref()) else {
        return Vec::new();
    };
    val.get("live")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<LiveAgentPeer>>(v).ok())
        .unwrap_or_default()
}

/// `POST /v1/agents/live` — fire-and-forget live prompt/reply capture (clamped to 380 chars).
pub fn emit_coding_live_event(session: &str, cwd: &str, kind: &str, text: &str) {
    let sid = session.trim().to_string();
    let clean: String = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(380)
        .collect();
    if sid.is_empty() || clean.is_empty() {
        return;
    }
    let cwd_s = cwd.trim().to_string();
    let kind_s = kind.to_string();
    let _ = std::thread::Builder::new()
        .name("watchman-live-emit".into())
        .spawn(move || {
            let client = client_with_timeout(800);
            let tok = read_owner_token();
            let _ = post_json(
                &client,
                &engine_api::agents::live(),
                json!({ "session": sid, "cwd": cwd_s, "kind": kind_s, "text": clean }),
                tok.as_deref(),
            );
        });
}

/// `POST /v1/agents/message` — sends a direct note to a live terminal agent peer.
pub fn send_agent_peer_message(
    to: &str,
    text: &str,
    cwd: &str,
    from: &str,
) -> Result<String, String> {
    let client = client_with_timeout(3_000);
    let tok = read_owner_token();
    let mut body = json!({
        "to": to.trim(),
        "text": text.trim(),
        "from": if from.trim().is_empty() { "Uma" } else { from.trim() },
    });
    if !cwd.trim().is_empty()
        && let Some(obj) = body.as_object_mut()
    {
        obj.insert("cwd".into(), Value::String(cwd.trim().to_string()));
    }
    let res = post_json(&client, &engine_api::agents::message(), body, tok.as_deref())?;
    let live = res.get("live").and_then(Value::as_bool).unwrap_or(true);
    Ok(format!(
        "Delivered note to live agent peer {} ({}).",
        to.trim(),
        if live { "live" } else { "queued for next hook step" }
    ))
}

/// Builds a concise, bounded live snapshot of all coding stations from:
/// 1. Watchman open coding sessions
/// 2. Shared Station RAM Memory (`GET /v1/memory/intake/state`)
/// 3. External live terminal agents (`GET /v1/agents/live`)
pub fn build_live_coding_snapshot(open_sessions: &[CodingSessionSummary]) -> String {
    let ram_states = fetch_station_ram_states(None, None);
    let live_agents = fetch_live_terminal_agents();

    let mut ram_by_session: HashMap<String, &StationRamState> = HashMap::new();
    let mut ram_by_project: HashMap<String, &StationRamState> = HashMap::new();
    for r in &ram_states {
        if !r.session_id.is_empty() {
            ram_by_session.insert(r.session_id.clone(), r);
        }
        if !r.project.is_empty() {
            ram_by_project.insert(r.project.to_ascii_lowercase(), r);
        }
    }

    let mut lines = Vec::new();
    let mut covered = HashSet::new();
    for s in open_sessions.iter().take(6) {
        covered.insert(s.id.clone());
        let ram = ram_by_session
            .get(&s.id)
            .copied()
            .or_else(|| ram_by_project.get(&s.project.to_ascii_lowercase()).copied());
        let status = if s.busy {
            if s.queued_count > 0 {
                format!("BUSY ({} queued)", s.queued_count)
            } else {
                "BUSY".into()
            }
        } else {
            "IDLE".into()
        };
        let topic_part = ram
            .filter(|r| !r.topic.trim().is_empty())
            .map(|r| format!(" · topic: {}", r.topic.trim()))
            .unwrap_or_default();
        let state_part = if let Some(r) = ram.filter(|r| !r.compact_state.trim().is_empty()) {
            let snip: String = r.compact_state.trim().chars().take(180).collect();
            format!(" · RAM state: {snip}")
        } else if !s.last_assistant_snippet.trim().is_empty() {
            let snip: String = s.last_assistant_snippet.trim().chars().take(160).collect();
            format!(" · latest: {snip}")
        } else {
            String::new()
        };
        let prompt_part = if !s.last_user_prompt.trim().is_empty() {
            let snip: String = s.last_user_prompt.trim().chars().take(140).collect();
            format!(" · last input: \"{snip}\"")
        } else {
            String::new()
        };
        let files_part = ram
            .filter(|r| !r.recent_files.is_empty())
            .map(|r| {
                let top: Vec<&str> = r.recent_files.iter().take(3).map(String::as_str).collect();
                format!(" · files: {}", top.join(", "))
            })
            .unwrap_or_default();
        lines.push(format!(
            "- [{status}] {} (\"{}\", id={}, {}/{}){topic_part}{prompt_part}{state_part}{files_part}",
            s.project, s.title, s.id, s.harness, s.model
        ));
    }

    for r in ram_states.iter().take(6) {
        if !r.session_id.is_empty() && covered.contains(&r.session_id) {
            continue;
        }
        let proj = if r.project.is_empty() { "station" } else { &r.project };
        let id = if r.session_id.is_empty() { "cwd" } else { &r.session_id };
        let topic = if r.topic.is_empty() { "active" } else { &r.topic };
        let snip: String = r.compact_state.chars().take(180).collect();
        let files_part = if r.recent_files.is_empty() {
            String::new()
        } else {
            let top: Vec<&str> = r.recent_files.iter().take(3).map(String::as_str).collect();
            format!(" · files: {}", top.join(", "))
        };
        lines.push(format!("- [RAM] {proj} (id={id}, topic={topic}): {snip}{files_part}"));
    }

    for a in live_agents.iter().take(4) {
        if covered.contains(&a.session) {
            continue;
        }
        let last_text = a
            .items
            .last()
            .map(|i| {
                let snip: String = i.text.chars().take(140).collect();
                format!("{}: {snip}", i.kind)
            })
            .unwrap_or_else(|| "active".into());
        lines.push(format!(
            "- [TERMINAL] {} (session={}): {last_text}",
            project_name_from_cwd(&a.cwd),
            a.session
        ));
    }

    if lines.is_empty() {
        "Live Coding Stations & Shared Station RAM Memory: No active coding stations or terminal agents are running right now.".into()
    } else {
        format!(
            "Live Coding Stations & Shared Station RAM Memory (0 MCP, live right now):\n{}",
            lines.join("\n")
        )
    }
}

static LAST_HEAL_MS: AtomicI64 = AtomicI64::new(0);

/// `POST /v1/memory/agents/heal` with a 5-second debounce (`wire_agents.rs` 1:1)
/// so newly installed CLIs are wired with Incord hooks/configs right before spawning a turn.
pub fn wire_agents_before_start_debounced() {
    let now = current_unix_ms();
    let prev = LAST_HEAL_MS.load(Ordering::Relaxed);
    if now.saturating_sub(prev) < 5_000 {
        return;
    }
    if LAST_HEAL_MS
        .compare_exchange(prev, now, Ordering::SeqCst, Ordering::Relaxed)
        .is_err()
    {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("watchman-agents-heal".into())
        .spawn(|| {
            let client = client_with_timeout(2_500);
            let tok = read_owner_token();
            let _ = post_json(&client, &engine_api::agents::heal(), json!({}), tok.as_deref());
        });
}
