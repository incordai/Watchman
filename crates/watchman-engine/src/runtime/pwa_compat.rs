//! Wire-compatibility layer for the hosted `watchman.incord.ai` PWA (`src/platform/web/bridge.ts`
//! and `src/app/mobile/*`). Bridges `Watchman-RUST`'s local sessions, projects, files, synced
//! prefs, live running sessions, and `link.phones.*` to the exact JSON shapes expected by the PWA.

#![deny(unsafe_code)]

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use serde_json::{Value, json};

use super::events::publish_runtime_event;
use crate::providers::watchman_data_dir;
use crate::sessions::{
    SavedSessionRecord, SavedSessionTurn, delete_local_session, load_local_sessions,
    load_session_index, save_local_session, save_session_index,
};

/// Default byte budget for one newest-first PWA session page (`bridge.ts` SESSION_PAGE_BYTES).
/// Topic: pwa phone link
const DEFAULT_PAGE_BYTES: usize = 256 * 1024;
/// Upper bound for any single PWA session page to stay within `inmem` `MAX_LOCAL_FRAME`.
/// Topic: pwa phone link
const MAX_PAGE_BYTES: usize = 4 * 1024 * 1024;
/// Maximum byte length of one string field before PWA pagination clips it with a notice.
/// Topic: pwa phone link
const STRING_CAP_BYTES: usize = 256 * 1024;
/// Prefix/suffix character count retained when clipping an oversized string field for mobile.
/// Topic: pwa phone link
const KEPT_CHARS: usize = 4096;
/// Marker appended to oversized string fields clipped for mobile transport.
/// Topic: pwa phone link
const CLIPPED_SUFFIX: &str =
    "\n… [cut: too large to send to this device; open the session on the computer to see it all]";

/// Process-wide sorted list of currently busy desktop session IDs published to `sessions.live`.
/// Topic: pwa phone link
static LIVE_SESSIONS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
/// Process-wide cache of active streaming block tails published to `sessions.streamTails`.
/// Topic: pwa phone link
static STREAM_TAILS: OnceLock<Mutex<BTreeMap<String, Vec<Value>>>> = OnceLock::new();

/// Returns the singleton mutex tracking currently running desktop session IDs.
/// Topic: pwa phone link
fn live_cell() -> &'static Mutex<Vec<String>> {
    LIVE_SESSIONS.get_or_init(|| Mutex::new(Vec::new()))
}

/// Returns the singleton mutex tracking active streaming turn block tails per session.
/// Topic: pwa phone link
fn tails_cell() -> &'static Mutex<BTreeMap<String, Vec<Value>>> {
    STREAM_TAILS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

/// Updates the set of desktop sessions with an active turn and notifies subscribed phones.
/// Topic: pwa phone link
pub fn set_live_desktop_sessions(mut ids: Vec<String>) {
    ids.sort();
    ids.dedup();
    let mut g = live_cell().lock().unwrap_or_else(|e| e.into_inner());
    if *g == ids {
        return;
    }
    *g = ids.clone();
    drop(g);
    publish_runtime_event("sessions", "watchman:sessions-live", json!({ "ids": ids }));
}

/// Returns the sorted IDs of sessions currently running on the desktop (`sessions.live`).
/// Topic: pwa phone link
pub fn live_desktop_sessions() -> Vec<String> {
    live_cell()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

/// Updates a running session's streamed blocks and broadcasts `watchman:session-stream`.
/// Topic: pwa phone link
pub fn set_session_stream_tail(session_id: &str, blocks: Vec<Value>) {
    if session_id.trim().is_empty() {
        return;
    }
    if let Ok(mut g) = tails_cell().lock() {
        g.insert(session_id.to_string(), blocks.clone());
    }
    publish_runtime_event(
        "sessions",
        "watchman:session-stream",
        json!({ "sessionId": session_id, "blocks": blocks }),
    );
}

/// Clears a finished session's cached stream tail.
/// Topic: pwa phone link
pub fn clear_session_stream_tail(session_id: &str) {
    if let Ok(mut g) = tails_cell().lock() {
        g.remove(session_id);
    }
}

/// Returns all active stream tails in the exact `[{sessionId, blocks}]` PWA format.
/// Topic: pwa phone link
pub fn session_stream_tails() -> Vec<Value> {
    tails_cell()
        .lock()
        .map(|g| {
            g.iter()
                .map(|(sid, blocks)| json!({ "sessionId": sid, "blocks": blocks }))
                .collect()
        })
        .unwrap_or_default()
}

/// Announces a saved session change so connected `watchman.incord.ai` clients refresh immediately.
/// Topic: pwa phone link
pub fn announce_sessions_changed(session_id: Option<&str>, cwd: Option<&str>) {
    publish_runtime_event(
        "sessions",
        "watchman:sessions-changed",
        json!({ "sessionId": session_id, "cwd": cwd }),
    );
}

/// Resolves the sidecar directory holding raw PWA session block arrays.
/// Topic: pwa phone link
fn pwa_blocks_dir() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("pwa-blocks"))
}

/// Validates a session ID against traversal characters before reading or writing sidecar JSON.
/// Topic: pwa phone link
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !id.contains("..")
}

/// Loads saved raw PWA block arrays for `session_id` if present.
/// Topic: pwa phone link
fn load_sidecar_blocks(session_id: &str) -> Option<Vec<Value>> {
    if !valid_id(session_id) {
        return None;
    }
    let path = pwa_blocks_dir()?.join(format!("{session_id}.json"));
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str::<Vec<Value>>(&raw).ok()
}

/// Persists raw PWA block arrays for `session_id` so phone sessions round-trip losslessly.
/// Topic: pwa phone link
fn save_sidecar_blocks(session_id: &str, blocks: &[Value]) {
    if !valid_id(session_id) {
        return;
    }
    let Some(dir) = pwa_blocks_dir() else {
        return;
    };
    let _ = fs::create_dir_all(&dir);
    if let Ok(body) = serde_json::to_string(blocks) {
        let _ = fs::write(dir.join(format!("{session_id}.json")), body);
    }
}

/// Deletes sidecar PWA blocks when a session is removed.
/// Topic: pwa phone link
fn delete_sidecar_blocks(session_id: &str) {
    if !valid_id(session_id) {
        return;
    }
    if let Some(dir) = pwa_blocks_dir() {
        let _ = fs::remove_file(dir.join(format!("{session_id}.json")));
    }
}

/// Converts a Watchman-RUST `SavedSessionRecord` into PWA `blocks` when no raw PWA blocks exist.
/// Topic: pwa phone link
pub fn turns_to_pwa_blocks(rec: &SavedSessionRecord) -> Vec<Value> {
    let mut blocks = Vec::with_capacity(rec.turns.len() * 2);
    for (idx, tr) in rec.turns.iter().enumerate() {
        let base_id = if tr.id > 0 { tr.id } else { (idx + 1) as u64 };
        if !tr.user_prompt.trim().is_empty() {
            blocks.push(json!({
                "id": format!("u-{base_id}"),
                "kind": "user",
                "text": tr.user_prompt,
            }));
        }
        if !tr.assistant_markdown.trim().is_empty() || !tr.work_summary.trim().is_empty() {
            blocks.push(json!({
                "id": format!("a-{base_id}"),
                "kind": "assistant",
                "text": tr.assistant_markdown,
                "workSummary": tr.work_summary,
                "agent": tr.agent,
                "model": tr.model,
            }));
        }
    }
    blocks
}

/// Converts incoming PWA `blocks` into `SavedSessionTurn` records so phone turns render in Watchman-RUST.
/// Topic: pwa phone link
pub fn pwa_blocks_to_turns(blocks: &[Value], agent: &str, model: &str) -> Vec<SavedSessionTurn> {
    let mut turns = Vec::new();
    let mut cur_user = String::new();
    let mut cur_assistant = String::new();
    let mut next_id = 1u64;
    for b in blocks {
        let kind = b.get("kind").and_then(Value::as_str).unwrap_or("");
        let text = b.get("text").and_then(Value::as_str).unwrap_or("").trim();
        if kind == "user" {
            if !cur_user.is_empty() || !cur_assistant.is_empty() {
                turns.push(make_turn(next_id, agent, model, &cur_user, &cur_assistant));
                next_id += 1;
                cur_user.clear();
                cur_assistant.clear();
            }
            cur_user = text.to_string();
        } else if matches!(kind, "assistant" | "text") && !text.is_empty() {
            if !cur_assistant.is_empty() {
                cur_assistant.push_str("\n\n");
            }
            cur_assistant.push_str(text);
        }
    }
    if !cur_user.is_empty() || !cur_assistant.is_empty() {
        turns.push(make_turn(next_id, agent, model, &cur_user, &cur_assistant));
    }
    turns
}

/// Constructs one `SavedSessionTurn` from parsed PWA user/assistant block text.
/// Topic: pwa phone link
fn make_turn(id: u64, agent: &str, model: &str, user: &str, assistant: &str) -> SavedSessionTurn {
    SavedSessionTurn {
        id,
        agent: agent.to_string(),
        model: model.to_string(),
        user_prompt: user.to_string(),
        work_summary: String::new(),
        assistant_markdown: assistant.to_string(),
        timestamp: String::new(),
        duration: String::new(),
    }
}

/// Clips oversized JSON strings inside a block so one block never exceeds the relay frame cap.
/// Topic: pwa phone link
fn clip_large_strings(val: &mut Value) {
    match val {
        Value::String(s) if s.len() > STRING_CAP_BYTES => {
            let kept: String = s.chars().take(KEPT_CHARS).collect();
            *s = format!("{kept}{CLIPPED_SUFFIX}");
        }
        Value::Array(arr) => arr.iter_mut().for_each(clip_large_strings),
        Value::Object(obj) => obj.values_mut().for_each(clip_large_strings),
        _ => {}
    }
}

/// Paginates `blocks` newest-first up to `max_bytes`, matching old `session_pages.rs` 1:1.
/// Topic: pwa phone link
pub fn paginate_blocks(blocks: &[Value], end: usize, max_bytes: usize) -> (usize, Vec<Value>) {
    let cap = max_bytes.clamp(64 * 1024, MAX_PAGE_BYTES);
    let mut start = end.min(blocks.len());
    let mut taken = Vec::new();
    let mut size = 0usize;
    while start > 0 {
        let mut block = blocks[start - 1].clone();
        clip_large_strings(&mut block);
        let bytes = serde_json::to_string(&block).map_or(0, |s| s.len());
        if !taken.is_empty() && size + bytes > cap {
            break;
        }
        size += bytes;
        taken.push(block);
        start -= 1;
    }
    taken.reverse();
    (start, taken)
}

/// Formats one saved session into the camelCase `SessionSummary` JSON shape expected by the PWA.
/// Topic: pwa phone link
fn session_summary_json(rec: &SavedSessionRecord, archived: bool, pinned: bool) -> Value {
    let updated_ms = rec.updated_at_secs.saturating_mul(1000);
    json!({
        "id": rec.id,
        "cwd": rec.project_path,
        "harness": rec.agent,
        "model": rec.model,
        "runtimeMode": "full",
        "title": rec.title,
        "providerSessionId": rec.provider_session_id,
        "branch": (!rec.branch.is_empty()).then_some(rec.branch.as_str()),
        "worktreeRemoved": false,
        "additions": 0,
        "deletions": 0,
        "createdAt": updated_ms,
        "updatedAt": updated_ms,
        "archived": archived,
        "pinned": pinned,
        "draft": rec.turns.is_empty(),
    })
}

/// Formats one saved session + block array into the camelCase `SessionRecord` shape expected by the PWA.
/// Topic: pwa phone link
fn session_record_json(
    rec: &SavedSessionRecord,
    blocks: Vec<Value>,
    archived: bool,
    pinned: bool,
) -> Value {
    let updated_ms = rec.updated_at_secs.saturating_mul(1000);
    json!({
        "id": rec.id,
        "cwd": rec.project_path,
        "harness": rec.agent,
        "model": rec.model,
        "modelSettings": {},
        "runtimeMode": "full",
        "title": rec.title,
        "providerSessionId": rec.provider_session_id,
        "blocks": blocks,
        "branch": (!rec.branch.is_empty()).then_some(rec.branch.as_str()),
        "worktreeRemoved": false,
        "createdAt": updated_ms,
        "updatedAt": updated_ms,
        "archived": archived,
        "pinned": pinned,
    })
}

/// Lists project folders with session counts in the exact `[{cwd, sessions, updatedAt}]` PWA shape.
/// Topic: pwa phone link
pub fn rpc_projects_list() -> Value {
    let sessions = load_local_sessions();
    let mut map: HashMap<String, (String, i64, i64)> = HashMap::new();
    for s in &sessions {
        let p = s.project_path.trim();
        if p.is_empty() {
            continue;
        }
        let key = p.replace('\\', "/").trim_end_matches('/').to_ascii_lowercase();
        let updated_ms = s.updated_at_secs.saturating_mul(1000);
        let entry = map.entry(key).or_insert_with(|| (p.to_string(), 0, updated_ms));
        entry.1 += 1;
        if updated_ms > entry.2 {
            entry.2 = updated_ms;
        }
    }
    let snap = crate::poll_snapshot(None);
    for proj in snap.projects {
        let p = proj.path.trim();
        if p.is_empty() {
            continue;
        }
        let key = p.replace('\\', "/").trim_end_matches('/').to_ascii_lowercase();
        map.entry(key).or_insert_with(|| (p.to_string(), 0, 0));
    }
    let mut rows: Vec<(String, i64, i64)> = map.into_values().collect();
    rows.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    Value::Array(
        rows.into_iter()
            .map(|(cwd, count, updated_at)| {
                json!({ "cwd": cwd, "sessions": count, "updatedAt": updated_at })
            })
            .collect(),
    )
}

/// Lists saved sessions for `cwd` in exact PWA `SessionSummary[]` shape.
/// Topic: pwa phone link
pub fn rpc_sessions_list(params: &Value) -> Value {
    let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("").trim();
    let idx = load_session_index();
    let list: Vec<Value> = load_local_sessions()
        .into_iter()
        .filter(|s| cwd.is_empty() || crate::same_project_ref(&s.project_path, cwd))
        .map(|s| {
            let meta = idx.entries.get(&s.id);
            let archived = meta.is_some_and(|e| e.archived);
            let pinned = meta.is_some_and(|e| e.pinned);
            session_summary_json(&s, archived, pinned)
        })
        .collect();
    Value::Array(list)
}

/// Loaded local session record together with its resolved PWA blocks and index flags.
/// Topic: pwa phone link
struct LoadedSessionBlocks {
    rec: SavedSessionRecord,
    blocks: Vec<Value>,
    archived: bool,
    pinned: bool,
}

/// RPC result alias for `pwa_compat` handlers.
/// Topic: pwa phone link
type RpcResult<T> = Result<T, (&'static str, String)>;

/// Looks up one saved session and resolves its raw PWA blocks and archive/pin flags.
/// Topic: pwa phone link
fn find_session_with_blocks(sid: &str) -> RpcResult<LoadedSessionBlocks> {
    let rec = load_local_sessions()
        .into_iter()
        .find(|s| s.id == sid)
        .ok_or(("not_found", format!("no session {sid}")))?;
    let idx = load_session_index();
    let meta = idx.entries.get(&rec.id);
    let archived = meta.is_some_and(|e| e.archived);
    let pinned = meta.is_some_and(|e| e.pinned);
    let blocks = load_sidecar_blocks(&rec.id).unwrap_or_else(|| turns_to_pwa_blocks(&rec));
    Ok(LoadedSessionBlocks {
        rec,
        blocks,
        archived,
        pinned,
    })
}

/// Returns a full `SessionRecord` for `sessions.get`.
/// Topic: pwa phone link
pub fn rpc_sessions_get(params: &Value) -> RpcResult<Value> {
    let sid = params
        .get("sessionId")
        .and_then(Value::as_str)
        .ok_or(("invalid_params", "Missing `sessionId`.".into()))?;
    let loaded = find_session_with_blocks(sid)?;
    Ok(session_record_json(
        &loaded.rec,
        loaded.blocks,
        loaded.archived,
        loaded.pinned,
    ))
}

/// Returns a paginated tail `SessionRecord` with `olderBlocks` for `sessions.getTail`.
/// Topic: pwa phone link
pub fn rpc_sessions_get_tail(params: &Value) -> RpcResult<Value> {
    let sid = params
        .get("sessionId")
        .and_then(Value::as_str)
        .ok_or(("invalid_params", "Missing `sessionId`.".into()))?;
    let max_bytes = params
        .get("maxBytes")
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .unwrap_or(DEFAULT_PAGE_BYTES);
    let loaded = find_session_with_blocks(sid)?;
    let (start, page) = paginate_blocks(&loaded.blocks, usize::MAX, max_bytes);
    let mut out = session_record_json(&loaded.rec, page, loaded.archived, loaded.pinned);
    out["olderBlocks"] = json!(start);
    Ok(out)
}

/// Returns older blocks before `before` for `sessions.getOlder`.
/// Topic: pwa phone link
pub fn rpc_sessions_get_older(params: &Value) -> RpcResult<Value> {
    let sid = params
        .get("sessionId")
        .and_then(Value::as_str)
        .ok_or(("invalid_params", "Missing `sessionId`.".into()))?;
    let before = params.get("before").and_then(Value::as_u64).unwrap_or(0) as usize;
    let max_bytes = params
        .get("maxBytes")
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .unwrap_or(DEFAULT_PAGE_BYTES);
    let loaded = find_session_with_blocks(sid)?;
    let (start, page) = paginate_blocks(&loaded.blocks, before, max_bytes);
    Ok(json!({ "blocks": page, "olderBlocks": start }))
}

/// Saves or updates a session pushed from `watchman.incord.ai` (`sessions.upsert`).
/// Topic: pwa phone link
pub fn rpc_sessions_upsert(params: &Value) -> Result<Value, (&'static str, String)> {
    let id = params
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| valid_id(s))
        .ok_or(("invalid_params", "Valid `id` is required.".into()))?;
    let cwd = params.get("cwd").and_then(Value::as_str).unwrap_or("").to_string();
    let harness = params.get("harness").and_then(Value::as_str).unwrap_or("claude").to_string();
    let model = params.get("model").and_then(Value::as_str).unwrap_or("").to_string();
    let title = params.get("title").and_then(Value::as_str).unwrap_or("Untitled").to_string();
    let branch = params.get("branch").and_then(Value::as_str).unwrap_or("").to_string();
    let provider_session_id = params
        .get("providerSessionId")
        .and_then(Value::as_str)
        .map(String::from);
    let incoming_blocks = params
        .get("blocks")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let older = params.get("olderBlocks").and_then(Value::as_u64).unwrap_or(0) as usize;
    let full_blocks = if older > 0 {
        if let Some(prev) = load_sidecar_blocks(id) {
            let mut merged: Vec<Value> = prev.into_iter().take(older).collect();
            merged.extend(incoming_blocks);
            merged
        } else {
            incoming_blocks
        }
    } else {
        incoming_blocks
    };
    save_sidecar_blocks(id, &full_blocks);
    let turns = pwa_blocks_to_turns(&full_blocks, &harness, &model);
    let now_secs = (crate::current_unix_ms() / 1000).max(0);
    let rec = SavedSessionRecord {
        id: id.to_string(),
        title,
        agent: harness,
        model,
        project_path: cwd.clone(),
        branch,
        updated: "just now".into(),
        provider_session_id,
        updated_at_secs: now_secs,
        turns,
        ..SavedSessionRecord::default()
    };
    save_local_session(rec.clone()).map_err(|e| ("internal", e))?;
    announce_sessions_changed(Some(id), Some(&cwd));
    Ok(session_summary_json(&rec, false, false))
}

/// Deletes a session or updates its archived/pinned flag and notifies connected clients.
/// Topic: pwa phone link
pub fn rpc_sessions_mutate(method: &str, params: &Value) -> Result<Value, (&'static str, String)> {
    let sid = params
        .get("sessionId")
        .and_then(Value::as_str)
        .ok_or(("invalid_params", "Missing `sessionId`.".into()))?;
    match method {
        "sessions.delete" => {
            delete_sidecar_blocks(sid);
            delete_local_session(sid).map_err(|e| ("internal", e))?;
            announce_sessions_changed(Some(sid), None);
            Ok(json!({ "ok": true }))
        }
        "sessions.setArchived" => {
            let archived = params.get("archived").and_then(Value::as_bool).unwrap_or(false);
            let mut idx = load_session_index();
            if let Some(entry) = idx.entries.get_mut(sid) {
                entry.archived = archived;
                let _ = save_session_index(&idx);
            }
            announce_sessions_changed(Some(sid), None);
            Ok(json!({ "ok": true, "archived": archived }))
        }
        "sessions.setPinned" => {
            let pinned = params.get("pinned").and_then(Value::as_bool).unwrap_or(false);
            let mut idx = load_session_index();
            if let Some(entry) = idx.entries.get_mut(sid) {
                entry.pinned = pinned;
                let _ = save_session_index(&idx);
            }
            announce_sessions_changed(Some(sid), None);
            Ok(json!({ "ok": true, "pinned": pinned }))
        }
        _ => Err(("not_found", format!("no method {method}"))),
    }
}
