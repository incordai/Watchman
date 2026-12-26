//! Persistent indexed session store (`session_store.rs` / `migrate.rs` / `orchestration.rs` port).
//! Pure Rust atomic versioned manifest + inverted keyword index + archival + orchestration links.

#![deny(unsafe_code)]

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::memory::SavedSessionRecord;
use crate::providers::watchman_data_dir;

pub const SESSION_STORE_SCHEMA: u32 = 2;
const INDEX_FILE: &str = "session-index.json";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionIndexEntry {
    pub id: String,
    pub title: String,
    pub project_path: String,
    pub agent: String,
    pub archived: bool,
    #[serde(default)]
    pub pinned: bool,
    pub orch_run_id: Option<String>,
    #[serde(default)]
    pub linked_work_item: Option<String>,
    pub updated_at_ms: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct InFlightSessionState {
    pub session_id: String,
    pub project_path: String,
    pub agent: String,
    pub prompt_preview: String,
    pub started_at_ms: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionStoreIndex {
    pub schema_version: u32,
    #[serde(default)]
    pub entries: BTreeMap<String, SessionIndexEntry>,
    /// Lowercase token -> set of matching session ids for O(1) keyword lookup.
    #[serde(default)]
    pub inverted: BTreeMap<String, BTreeSet<String>>,
    /// Crash-recovery in-flight turns (`session_set_in_flight` / `session_list_in_flight` / `session_take_in_flight`).
    #[serde(default)]
    pub in_flight: BTreeMap<String, InFlightSessionState>,
    /// Persisted workspace tab/split layout snapshot (`workspace_set_snapshot` / `workspace_get_snapshot`).
    #[serde(default)]
    pub workspace_snapshot: Option<serde_json::Value>,
}

impl Default for SessionStoreIndex {
    fn default() -> Self {
        Self {
            schema_version: SESSION_STORE_SCHEMA,
            entries: BTreeMap::new(),
            inverted: BTreeMap::new(),
            in_flight: BTreeMap::new(),
            workspace_snapshot: None,
        }
    }
}

fn index_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join("session-store").join(INDEX_FILE))
}

fn tokenize(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-')
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| s.len() >= 2 && s.len() <= 48)
        .collect()
}

pub fn load_session_index() -> SessionStoreIndex {
    index_path()
        .map(|p| load_session_index_in(&p))
        .unwrap_or_default()
}

pub(crate) fn load_session_index_in(path: &Path) -> SessionStoreIndex {
    let Ok(raw) = fs::read_to_string(path) else {
        return SessionStoreIndex::default();
    };
    let mut idx: SessionStoreIndex = serde_json::from_str(&raw).unwrap_or_default();
    // Automatic schema migration (v1 -> v2)
    if idx.schema_version < SESSION_STORE_SCHEMA {
        idx.schema_version = SESSION_STORE_SCHEMA;
    }
    idx
}

pub fn save_session_index(idx: &SessionStoreIndex) -> Result<(), String> {
    let p = index_path().ok_or("Watchman data directory unavailable")?;
    save_session_index_in(&p, idx)
}

pub(crate) fn save_session_index_in(path: &Path, idx: &SessionStoreIndex) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(idx).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &body).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).or_else(|_| {
        let _ = fs::remove_file(&tmp);
        fs::write(path, body).map_err(|e| e.to_string())
    })
}

/// Upserts one session into the inverted keyword index and updates its metadata entry.
pub fn index_session_record(idx: &mut SessionStoreIndex, sess: &SavedSessionRecord) {
    for set in idx.inverted.values_mut() {
        set.remove(&sess.id);
    }
    idx.inverted.retain(|_, set| !set.is_empty());

    let prev = idx.entries.get(&sess.id);
    let entry = SessionIndexEntry {
        id: sess.id.clone(),
        title: sess.title.clone(),
        project_path: sess.project_path.clone(),
        agent: sess.agent.clone(),
        archived: prev.is_some_and(|e| e.archived),
        pinned: prev.is_some_and(|e| e.pinned),
        orch_run_id: prev.and_then(|e| e.orch_run_id.clone()),
        linked_work_item: prev.and_then(|e| e.linked_work_item.clone()),
        updated_at_ms: crate::current_unix_ms(),
    };
    idx.entries.insert(sess.id.clone(), entry);

    let mut tokens: BTreeSet<String> = tokenize(&sess.title).into_iter().collect();
    for t in &sess.turns {
        tokens.extend(tokenize(&t.user_prompt));
        tokens.extend(tokenize(&t.assistant_markdown));
    }
    for tok in tokens {
        idx.inverted.entry(tok).or_default().insert(sess.id.clone());
    }
}

/// Links a session to an Orchestrator run id.
pub fn link_session_orch_run(idx: &mut SessionStoreIndex, session_id: &str, run_id: Option<String>) {
    if let Some(e) = idx.entries.get_mut(session_id) {
        e.orch_run_id = run_id;
    }
}

/// Archives or restores a session in the index.
pub fn set_session_archived(idx: &mut SessionStoreIndex, session_id: &str, archived: bool) {
    if let Some(e) = idx.entries.get_mut(session_id) {
        e.archived = archived;
    }
}

/// Links or unlinks a work item (GitHub/Linear/Jira/GitLab/ADO) on a session.
pub fn session_set_linked_work_item(
    idx: &mut SessionStoreIndex,
    session_id: &str,
    work_item: Option<String>,
) {
    if let Some(e) = idx.entries.get_mut(session_id) {
        e.linked_work_item = work_item.filter(|s| !s.trim().is_empty());
        e.updated_at_ms = crate::current_unix_ms();
    }
}

/// Lists all sessions linked to an external work item (`session_list_linked` 1:1).
pub fn session_list_linked(idx: &SessionStoreIndex) -> Vec<SessionIndexEntry> {
    idx.entries
        .values()
        .filter(|e| e.linked_work_item.as_deref().is_some_and(|w| !w.trim().is_empty()))
        .cloned()
        .collect()
}

/// Rebases stored project paths when a project folder is moved/renamed (`session_rebase_project` 1:1).
pub fn session_rebase_project(
    idx: &mut SessionStoreIndex,
    old_path: &str,
    new_path: &str,
) -> usize {
    let old_norm = old_path.trim().replace('\\', "/").to_ascii_lowercase();
    let new_clean = new_path.trim().to_string();
    if old_norm.is_empty() || new_clean.is_empty() {
        return 0;
    }
    let mut moved = 0usize;
    for entry in idx.entries.values_mut() {
        if entry.project_path.trim().replace('\\', "/").to_ascii_lowercase() == old_norm {
            entry.project_path = new_clean.clone();
            moved += 1;
        }
    }
    for inf in idx.in_flight.values_mut() {
        if inf.project_path.trim().replace('\\', "/").to_ascii_lowercase() == old_norm {
            inf.project_path = new_clean.clone();
        }
    }
    moved
}

/// Crash-recovery in-flight turn tracking (`session_set_in_flight` / `list` / `take` 1:1).
pub fn session_set_in_flight(idx: &mut SessionStoreIndex, state: InFlightSessionState) {
    idx.in_flight.insert(state.session_id.clone(), state);
}

pub fn session_list_in_flight(idx: &SessionStoreIndex) -> Vec<InFlightSessionState> {
    idx.in_flight.values().cloned().collect()
}

pub fn session_take_in_flight(
    idx: &mut SessionStoreIndex,
    session_id: &str,
) -> Option<InFlightSessionState> {
    idx.in_flight.remove(session_id)
}

/// Workspace tab/split snapshot persistence (`workspace_set_snapshot` / `workspace_get_snapshot` 1:1).
pub fn workspace_set_snapshot(idx: &mut SessionStoreIndex, snapshot: serde_json::Value) {
    idx.workspace_snapshot = Some(snapshot);
}

pub fn workspace_get_snapshot(idx: &SessionStoreIndex) -> Option<&serde_json::Value> {
    idx.workspace_snapshot.as_ref()
}

/// Fast inverted-index search across indexed sessions (returns non-archived matches by default).
pub fn query_session_index(
    idx: &SessionStoreIndex,
    query: &str,
    include_archived: bool,
) -> Vec<SessionIndexEntry> {
    let terms = tokenize(query);
    if terms.is_empty() {
        return Vec::new();
    }
    let mut scores: BTreeMap<&str, usize> = BTreeMap::new();
    for term in &terms {
        if let Some(ids) = idx.inverted.get(term) {
            for id in ids {
                *scores.entry(id.as_str()).or_default() += 1;
            }
        }
    }
    let mut out: Vec<(usize, SessionIndexEntry)> = scores
        .into_iter()
        .filter_map(|(id, sc)| {
            let entry = idx.entries.get(id)?;
            if !include_archived && entry.archived {
                return None;
            }
            Some((sc, entry.clone()))
        })
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.updated_at_ms.cmp(&a.1.updated_at_ms)));
    out.into_iter().map(|(_, e)| e).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::memory::SavedSessionTurn;

    #[test]
    fn indexes_searches_links_orch_and_archives_sessions() {
        let mut idx = SessionStoreIndex::default();
        let s = SavedSessionRecord {
            id: "sess-9".into(),
            title: "WebSocket Mobile Relay".into(),
            project_path: "D:/repo".into(),
            agent: "agy".into(),
            turns: vec![SavedSessionTurn {
                id: 1,
                agent: "agy".into(),
                model: "gemini".into(),
                user_prompt: "implement rfc6455 handshake".into(),
                work_summary: String::new(),
                assistant_markdown: "Done".into(),
                timestamp: "now".into(),
                duration: "1s".into(),
            }],
            ..Default::default()
        };
        index_session_record(&mut idx, &s);
        link_session_orch_run(&mut idx, "sess-9", Some("run-77".into()));
        let hits = query_session_index(&idx, "rfc6455 websocket", false);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].orch_run_id.as_deref(), Some("run-77"));

        set_session_archived(&mut idx, "sess-9", true);
        assert!(query_session_index(&idx, "rfc6455", false).is_empty());
        assert_eq!(query_session_index(&idx, "rfc6455", true).len(), 1);
    }
}
