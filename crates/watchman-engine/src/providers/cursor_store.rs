//! Read-only Cursor SQLite store reader (`integrations/cursor_store.rs` 1:1 port).
//!
//! Recovers tool-call arguments and child subagent interaction steps that Cursor's ACP
//! transport omits by opening `~/.cursor/{acp-sessions,chats}/<id>/store.db` strictly
//! read-only (with `immutable=1` for checkpointed stores so no `-shm` sidecar is created).

#![deny(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;

use super::registry::user_home;

const MAX_BLOB_BYTES: usize = 256 * 1024;

static STORE_PATHS: Mutex<Option<HashMap<String, PathBuf>>> = Mutex::new(None);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorToolCall {
    pub tool_call_id: String,
    pub tool_name: String,
    pub args: Value,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorSubagentRun {
    pub tool_call_id: String,
    pub agent_id: String,
    pub revision: String,
    pub agent_type: Option<String>,
    pub model: Option<String>,
    pub prompt: Option<String>,
    pub steps: Vec<CursorSubagentStep>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorSubagentStep {
    pub id: String,
    pub kind: &'static str,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
}

/// Reads child subagent runs linked to `session_id` and `tool_call_ids` from `~/.cursor`.
pub fn cursor_subagent_runs(
    session_id: &str,
    tool_call_ids: &[String],
    known_revisions: Option<&HashMap<String, String>>,
) -> Result<Vec<CursorSubagentRun>, String> {
    validate_cursor_id(session_id, "session")?;
    if tool_call_ids.len() > 256 {
        return Err("Too many tool call ids".into());
    }
    for id in tool_call_ids {
        validate_cursor_id(id, "tool call")?;
    }
    if tool_call_ids.is_empty() {
        return Ok(Vec::new());
    }
    let home = user_home().ok_or("Home directory is unavailable")?;
    let empty = HashMap::new();
    Ok(lookup_subagent_runs(
        &home.join(".cursor"),
        session_id,
        tool_call_ids,
        known_revisions.unwrap_or(&empty),
    ))
}

/// Recovers full tool call arguments for `tool_call_ids` from Cursor's per-session SQLite store.
pub fn cursor_tool_calls(
    session_id: &str,
    tool_call_ids: &[String],
) -> Result<Vec<CursorToolCall>, String> {
    validate_cursor_id(session_id, "session")?;
    if tool_call_ids.len() > 256 {
        return Err("Too many tool call ids".into());
    }
    for id in tool_call_ids {
        validate_cursor_id(id, "tool call")?;
    }
    let store = find_session_store(session_id)?;
    read_tool_calls(&store, tool_call_ids)
}

fn validate_cursor_id(value: &str, label: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 240 {
        return Err(format!("Invalid {label} id"));
    }
    if trimmed.bytes().any(|b| matches!(b, b'/' | b'\\' | 0)) {
        return Err(format!("Invalid {label} id"));
    }
    Ok(())
}

pub(crate) fn lookup_subagent_runs(
    cursor_dir: &Path,
    session_id: &str,
    tool_call_ids: &[String],
    known_revisions: &HashMap<String, String>,
) -> Vec<CursorSubagentRun> {
    let mut roots = vec![cursor_dir.join("acp-sessions")];
    if let Ok(projects) = std::fs::read_dir(cursor_dir.join("chats")) {
        roots.extend(projects.flatten().map(|entry| entry.path()));
    }
    let mut runs = Vec::new();
    let mut seen = HashSet::new();
    for root in roots {
        let Ok(sessions) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in sessions.flatten() {
            let path = entry.path().join("store.db");
            if !path.is_file() {
                continue;
            }
            let Ok(connection) = open_cursor_store(&path) else {
                continue;
            };
            let Ok(metadata) = read_cursor_metadata(&connection) else {
                continue;
            };
            let Some(info) = metadata.get("subagentInfo") else {
                continue;
            };
            if info.get("parentAgentId").and_then(Value::as_str) != Some(session_id) {
                continue;
            }
            let Some(stored_call) = info.get("toolCallId").and_then(Value::as_str) else {
                continue;
            };
            let Some(call_id) = tool_call_ids.iter().find(|id| ids_match(stored_call, id)) else {
                continue;
            };
            let Some(agent_id) = metadata.get("agentId").and_then(Value::as_str) else {
                continue;
            };
            if !seen.insert(agent_id.to_owned()) {
                continue;
            }
            let Ok(revision) =
                connection.query_row("SELECT COALESCE(MAX(rowid), 0) FROM blobs", [], |row| {
                    row.get::<_, i64>(0)
                })
            else {
                continue;
            };
            let revision = revision.to_string();
            if known_revisions.get(agent_id) == Some(&revision) {
                continue;
            }
            let Ok((prompt, steps, model)) = read_subagent_steps(&connection, agent_id) else {
                continue;
            };
            runs.push(CursorSubagentRun {
                tool_call_id: call_id.clone(),
                agent_id: agent_id.to_owned(),
                revision,
                agent_type: info
                    .get("typeName")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                prompt,
                steps,
                model,
            });
        }
    }
    runs
}

fn read_cursor_metadata(connection: &Connection) -> Result<Value, String> {
    let raw: String = connection
        .query_row("SELECT value FROM meta WHERE key = '0'", [], |row| {
            row.get(0)
        })
        .map_err(|e| e.to_string())?;
    if raw.len() > 64 * 1024 {
        return Err("Cursor metadata is too large".into());
    }
    if raw.starts_with('{') {
        return serde_json::from_str(&raw).map_err(|e| e.to_string());
    }
    if !raw.len().is_multiple_of(2) || !raw.is_ascii() {
        return Err("Invalid Cursor metadata".into());
    }
    let bytes = (0..raw.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&raw[i..i + 2], 16))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

fn read_subagent_steps(
    connection: &Connection,
    agent_id: &str,
) -> rusqlite::Result<(Option<String>, Vec<CursorSubagentStep>, Option<String>)> {
    let mut stmt = connection.prepare(
        "SELECT id, data FROM blobs WHERE length(data) <= ?1 AND substr(data, 1, 1) = x'7b' ORDER BY rowid DESC LIMIT 600",
    )?;
    let rows = stmt.query_map([MAX_BLOB_BYTES as i64], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
    })?;
    let mut messages: Vec<(String, Value)> = rows
        .filter_map(Result::ok)
        .filter_map(|(id, data)| serde_json::from_slice(&data).ok().map(|m| (id, m)))
        .collect();
    messages.reverse();
    let mut steps: Vec<CursorSubagentStep> = Vec::new();
    let mut tools = HashMap::new();
    let mut prompt = None;
    let mut model = None;
    for (blob_id, message) in messages {
        let role = message.get("role").and_then(Value::as_str);
        let content = message.get("content");
        if role == Some("assistant")
            && let Some(id) = message
                .pointer("/providerOptions/cursor/systemPromptFingerprint/model")
                .and_then(Value::as_str)
            && !id.trim().is_empty()
        {
            model = Some(cap_text(id.trim(), 200));
        }
        if role == Some("user") && prompt.is_none() {
            let text = cursor_content_text(content);
            if let Some((_, query)) = text.split_once("<user_query>") {
                prompt = Some(cap_text(
                    query.split("</user_query>").next().unwrap_or(query).trim(),
                    2_000,
                ));
            }
        }
        let Some(content) = content.and_then(Value::as_array) else {
            continue;
        };
        for (index, part) in content.iter().enumerate() {
            let kind = part.get("type").and_then(Value::as_str);
            if role == Some("assistant") && matches!(kind, Some("text" | "reasoning")) {
                let text = part
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if text.is_empty() {
                    continue;
                }
                steps.push(CursorSubagentStep {
                    id: format!("{agent_id}:{blob_id}:{index}"),
                    kind: if kind == Some("reasoning") {
                        "reasoning"
                    } else {
                        "message"
                    },
                    text: cap_text(text, 2_000),
                    tool_name: None,
                    args: None,
                    status: None,
                    output: None,
                });
            } else if role == Some("assistant") && kind == Some("tool-call") {
                let Some(call_id) = part.get("toolCallId").and_then(Value::as_str) else {
                    continue;
                };
                if tools.contains_key(call_id) {
                    continue;
                }
                tools.insert(call_id.to_owned(), steps.len());
                steps.push(CursorSubagentStep {
                    id: format!("{agent_id}:tool:{call_id}"),
                    kind: "tool",
                    text: String::new(),
                    tool_name: part
                        .get("toolName")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    args: part.get("args").cloned(),
                    status: Some("in_progress"),
                    output: None,
                });
            } else if role == Some("tool") && kind == Some("tool-result") {
                let Some(call_id) = part.get("toolCallId").and_then(Value::as_str) else {
                    continue;
                };
                if let Some(&idx) = tools.get(call_id) {
                    let failed = part.get("isError").and_then(Value::as_bool) == Some(true);
                    steps[idx].status = Some(if failed { "failed" } else { "completed" });
                    let output = cursor_content_text(part.get("result"));
                    if !output.trim().is_empty() {
                        steps[idx].output = Some(cap_text(&output, 8_000));
                    }
                }
            }
        }
    }
    if steps.len() > 300 {
        steps.drain(..steps.len() - 300);
    }
    Ok((prompt, steps, model))
}

fn cursor_content_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|p| p.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        Some(Value::Object(part)) => part
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned(),
        _ => String::new(),
    }
}

fn cap_text(value: &str, limit: usize) -> String {
    value.chars().take(limit).collect()
}

fn find_session_store(session_id: &str) -> Result<PathBuf, String> {
    if let Some(path) = cached_store_path(session_id) {
        if path.is_file() {
            return Ok(path);
        }
        forget_store_path(session_id);
    }
    let home = user_home().ok_or("Home directory is unavailable")?;
    let cursor_dir = home.join(".cursor");
    let current = cursor_dir
        .join("acp-sessions")
        .join(session_id)
        .join("store.db");
    if current.is_file() {
        remember_store_path(session_id, current.clone());
        return Ok(current);
    }
    let chats = cursor_dir.join("chats");
    let entries = std::fs::read_dir(&chats)
        .map_err(|_| format!("Cursor session {session_id} was not found"))?;
    for entry in entries.flatten() {
        let candidate = entry.path().join(session_id).join("store.db");
        if candidate.is_file() {
            remember_store_path(session_id, candidate.clone());
            return Ok(candidate);
        }
    }
    Err(format!("Cursor session {session_id} was not found"))
}

fn cached_store_path(session_id: &str) -> Option<PathBuf> {
    let guard = STORE_PATHS.lock().unwrap_or_else(|e| e.into_inner());
    guard.as_ref()?.get(session_id).cloned()
}

fn remember_store_path(session_id: &str, path: PathBuf) {
    let mut guard = STORE_PATHS.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .get_or_insert_with(HashMap::new)
        .insert(session_id.to_string(), path);
}

fn forget_store_path(session_id: &str) {
    let mut guard = STORE_PATHS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(map) = guard.as_mut() {
        map.remove(session_id);
    }
}

fn read_tool_calls(path: &Path, tool_call_ids: &[String]) -> Result<Vec<CursorToolCall>, String> {
    let conn = open_cursor_store(path)?;
    conn.busy_timeout(std::time::Duration::from_millis(100))
        .map_err(|e| e.to_string())?;
    lookup_tool_calls(&conn, tool_call_ids).map_err(|e| e.to_string())
}

pub(crate) fn open_cursor_store(path: &Path) -> Result<Connection, String> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let mut wal = path.as_os_str().to_os_string();
    wal.push("-wal");
    if Path::new(&wal).exists() {
        return Connection::open_with_flags(path, flags).map_err(|e| e.to_string());
    }
    let name = path
        .to_str()
        .ok_or("Invalid Cursor store path")?
        .replace('%', "%25")
        .replace('?', "%3F")
        .replace('#', "%23");
    Connection::open_with_flags(
        format!("file:{name}?immutable=1"),
        flags | OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|e| e.to_string())
}

pub(crate) fn lookup_tool_calls(
    connection: &Connection,
    tool_call_ids: &[String],
) -> rusqlite::Result<Vec<CursorToolCall>> {
    let wanted: HashSet<&str> = tool_call_ids.iter().map(String::as_str).collect();
    if wanted.is_empty() {
        return Ok(Vec::new());
    }
    let mut found = Vec::new();
    let mut stmt = connection.prepare("SELECT data FROM blobs ORDER BY rowid DESC")?;
    let rows = stmt.query_map([], |row| row.get::<_, Vec<u8>>(0))?;
    for row in rows {
        let Ok(data) = row else { continue };
        if data.len() > MAX_BLOB_BYTES {
            continue;
        }
        let Ok(payload) = serde_json::from_slice::<Value>(&data) else {
            continue;
        };
        let Some(content) = payload.get("content").and_then(Value::as_array) else {
            continue;
        };
        for item in content {
            if item.get("type").and_then(Value::as_str) != Some("tool-call") {
                continue;
            }
            let Some(stored_id) = item.get("toolCallId").and_then(Value::as_str) else {
                continue;
            };
            let Some(requested) = wanted.iter().copied().find(|id| ids_match(stored_id, id)) else {
                continue;
            };
            if found
                .iter()
                .any(|c: &CursorToolCall| c.tool_call_id == requested)
            {
                continue;
            }
            let Some(tool_name) = item.get("toolName").and_then(Value::as_str) else {
                continue;
            };
            let Some(args) = item.get("args") else {
                continue;
            };
            found.push(CursorToolCall {
                tool_call_id: requested.to_owned(),
                tool_name: tool_name.to_owned(),
                args: args.clone(),
            });
            if found.len() == wanted.len() {
                return Ok(found);
            }
        }
    }
    Ok(found)
}

fn ids_match(stored: &str, wanted: &str) -> bool {
    if stored == wanted {
        return true;
    }
    let stored_parts = id_parts(stored);
    let wanted_parts = id_parts(wanted);
    stored_parts.contains(&wanted)
        || wanted_parts.contains(&stored)
        || stored_parts.iter().any(|p| wanted_parts.contains(p))
}

fn id_parts(value: &str) -> Vec<&str> {
    value
        .split(|c: char| c.is_whitespace())
        .map(str::trim)
        .filter(|p| p.len() >= 8)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    #[test]
    fn matches_cursor_composite_ids_and_reads_subagent_lineage() {
        let root = std::env::temp_dir().join(format!(
            "watchman-cursor-store-test-{}-{}",
            std::process::id(),
            crate::current_unix_ms()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let db = root.join("chats/proj/child/store.db");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        {
            let conn = Connection::open(&db).unwrap();
            conn.execute_batch(
                "CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB);
                 CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);",
            )
            .unwrap();
            let meta = serde_json::json!({
                "agentId": "child",
                "subagentInfo": {
                    "parentAgentId": "parent",
                    "toolCallId": "call-12345678\nfc_abcdefgh",
                    "typeName": "generalPurpose"
                }
            })
            .to_string();
            let hex: String = meta.bytes().map(|b| format!("{b:02x}")).collect();
            conn.execute("INSERT INTO meta VALUES ('0', ?1)", [hex])
                .unwrap();
            let msg = serde_json::json!({
                "role": "assistant",
                "content": [
                    {"type": "text", "text": "Checking files."},
                    {"type": "tool-call", "toolCallId": "call-12345678\nfc_abcdefgh", "toolName": "Read", "args": {"path": "src/main.rs"}}
                ]
            });
            conn.execute(
                "INSERT INTO blobs VALUES ('b1', ?1)",
                params![serde_json::to_vec(&msg).unwrap()],
            )
            .unwrap();
            let calls = lookup_tool_calls(&conn, &["fc_abcdefgh".into()]).unwrap();
            assert_eq!(calls.len(), 1);
            assert_eq!(calls[0].tool_name, "Read");
        }
        let runs = lookup_subagent_runs(&root, "parent", &["fc_abcdefgh".into()], &HashMap::new());
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].agent_id, "child");
        assert_eq!(runs[0].steps[0].text, "Checking files.");
        let _ = std::fs::remove_dir_all(&root);
    }
}
