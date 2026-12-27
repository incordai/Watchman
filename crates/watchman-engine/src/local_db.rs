//! Topic-linked `redb` local relational store (`<watchman_dir>/watchman.redb`) replacing
//! flat JSON files (`notes.json`, `note-revisions.json`, `reminders.json`, and aux KV state)
//! with typed `redb` tables, automatic one-time JSON import (zero data loss), and a shared
//! `(canonical_topic_id, table, row_id)` secondary index (`t-<24hex>` via [`crate::topic_id_for`]).
//!
//! Topic: redb graph migration

#![deny(unsafe_code)]

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use redb::{Database, ReadableDatabase, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};
use serde::de::DeserializeOwned;

/// Filename of Watchman's local topic-linked `redb` database.
///
/// Topic: redb graph migration
const DB_FILENAME: &str = "watchman.redb";

/// Key-value table storing serialized local collections (`notes`, `note_revisions`, `reminders`, `asked_dna_history`).
///
/// Topic: redb graph migration
const T_KV_BLOBS: TableDefinition<&str, &[u8]> = TableDefinition::new("watchman_kv_blobs");

/// Secondary index mapping `(canonical_topic_id, table_name, row_id)` for topic-linked lookups.
///
/// Topic: redb graph migration
const T_TOPIC_INDEX: TableDefinition<(&str, &str, &str), ()> =
    TableDefinition::new("watchman_topic_index");

/// Returns the directory containing Watchman's local `watchman.redb` database, using
/// `watchman_data_dir()` so Cargo tests are strictly isolated from the owner's real AppData.
///
/// Topic: redb graph migration
pub fn watchman_local_db_dir() -> Option<PathBuf> {
    crate::providers::watchman_data_dir()
}

/// Opens (or returns the cached handle for) `<dir>/watchman.redb`, initializing tables on first open.
///
/// Topic: redb graph migration
fn open_local_db(dir: &Path) -> Result<Arc<Database>, String> {
    if dir.as_os_str().is_empty() {
        return Err("empty local db directory".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("create_dir_all: {e}"))?;
    let db_path = dir.join(DB_FILENAME);
    let key = std::fs::canonicalize(dir)
        .unwrap_or_else(|_| dir.to_path_buf())
        .join(DB_FILENAME);

    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Arc<Database>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = cache.lock().map_err(|_| "local_db cache poisoned".to_string())?;
    if let Some(existing) = guard.get(&key) {
        return Ok(Arc::clone(existing));
    }

    let db = Database::create(&db_path).map_err(|e| format!("open watchman.redb: {e}"))?;
    let w = db.begin_write().map_err(|e| e.to_string())?;
    {
        let _ = w.open_table(T_KV_BLOBS).map_err(|e| e.to_string())?;
        let _ = w.open_table(T_TOPIC_INDEX).map_err(|e| e.to_string())?;
    }
    w.commit().map_err(|e| e.to_string())?;

    let arc = Arc::new(db);
    guard.insert(key, Arc::clone(&arc));
    Ok(arc)
}

/// Loads a typed collection from `watchman.redb` (`blob_key`), transparently migrating
/// any legacy JSON file (`legacy_json_path`) into `redb` on first read so zero local
/// notes, revisions, or reminders are lost.
///
/// Topic: redb graph migration
pub fn local_db_load_or_migrate<T: DeserializeOwned + Serialize>(
    dir: &Path,
    blob_key: &str,
    legacy_json_path: Option<&Path>,
) -> Option<T> {
    if let Ok(db) = open_local_db(dir)
        && let Ok(r) = db.begin_read()
        && let Ok(tbl) = r.open_table(T_KV_BLOBS)
        && let Ok(Some(val)) = tbl.get(blob_key)
        && let Ok(parsed) = serde_json::from_slice::<T>(val.value())
    {
        return Some(parsed);
    }

    let legacy = legacy_json_path?;
    let raw = std::fs::read_to_string(legacy).ok()?;
    let parsed = serde_json::from_str::<T>(&raw).ok()?;
    let _ = local_db_save_and_index(dir, blob_key, &parsed, &[]);
    let backup = legacy.with_extension("json.migrated.bak");
    if !backup.exists() {
        let _ = std::fs::rename(legacy, &backup);
    }
    Some(parsed)
}

/// Persists a typed collection into `watchman.redb` and writes canonical
/// `(topic_id, blob_key, row_id)` edges into `watchman_topic_index`.
///
/// Topic: redb graph migration
pub fn local_db_save_and_index<T: Serialize>(
    dir: &Path,
    blob_key: &str,
    value: &T,
    topic_links: &[(String, String)],
) -> Result<(), String> {
    let db = open_local_db(dir)?;
    let bytes = serde_json::to_vec(value).map_err(|e| format!("serialize {blob_key}: {e}"))?;
    let w = db.begin_write().map_err(|e| e.to_string())?;
    {
        let mut blobs = w.open_table(T_KV_BLOBS).map_err(|e| e.to_string())?;
        blobs
            .insert(blob_key, bytes.as_slice())
            .map_err(|e| e.to_string())?;
    }
    if !topic_links.is_empty() {
        let mut idx = w.open_table(T_TOPIC_INDEX).map_err(|e| e.to_string())?;
        for (tid, row_id) in topic_links {
            if !tid.is_empty() && !row_id.is_empty() {
                idx.insert((tid.as_str(), blob_key, row_id.as_str()), ())
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    w.commit().map_err(|e| e.to_string())
}

/// Persisted Uma asked-DNA-field & recent-user-questions history stored in `watchman.redb`
/// (auto-migrating any legacy `~/.incord/watchman/asked-dna-questions.json` once on read).
///
/// Topic: redb graph migration
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct AskedDnaHistoryStore {
    #[serde(default)]
    pub asked_fields: BTreeMap<String, i64>,
    #[serde(default)]
    pub recent_user_questions: Vec<String>,
}

/// Returns the legacy `asked-dna-questions.json` path used for one-time migration into `watchman.redb`.
///
/// Topic: redb graph migration
fn legacy_asked_dna_history_path() -> PathBuf {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    home.join(".incord")
        .join("watchman")
        .join("asked-dna-questions.json")
}

/// Loads Uma's asked-DNA question history from test-isolated `watchman.redb` (auto-importing
/// any legacy `asked-dna-questions.json` once on first read).
///
/// Topic: redb graph migration
pub fn load_asked_dna_history() -> AskedDnaHistoryStore {
    let legacy = legacy_asked_dna_history_path();
    let db_dir = watchman_local_db_dir().or_else(|| legacy.parent().map(PathBuf::from));
    if let Some(dir) = db_dir
        && let Some(store) =
            local_db_load_or_migrate::<AskedDnaHistoryStore>(&dir, "asked_dna_history", Some(&legacy))
    {
        return store;
    }
    AskedDnaHistoryStore::default()
}

/// Saves Uma's asked-DNA question history into test-isolated `watchman.redb` indexed by
/// the canonical owner DNA profile topic ID.
///
/// Topic: redb graph migration
pub fn save_asked_dna_history(store: &AskedDnaHistoryStore) {
    let legacy = legacy_asked_dna_history_path();
    let db_dir = watchman_local_db_dir().or_else(|| legacy.parent().map(PathBuf::from));
    if let Some(dir) = db_dir {
        let tid = crate::topic_id_for("owner dna profile questions");
        let _ = local_db_save_and_index(
            &dir,
            "asked_dna_history",
            store,
            &[(tid, "asked_dna_history".into())],
        );
    }
}

/// Queries `watchman_topic_index` for all `(table_name, row_id)` records linked to
/// a canonical `t-<24hex>` `topic_id`.
///
/// Topic: redb graph migration
pub fn query_local_records_by_topic(dir: &Path, topic_id: &str) -> Vec<(String, String)> {
    let Ok(db) = open_local_db(dir) else {
        return Vec::new();
    };
    let Ok(r) = db.begin_read() else {
        return Vec::new();
    };
    let Ok(idx) = r.open_table(T_TOPIC_INDEX) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Ok(iter) = idx.iter() {
        for entry in iter.flatten() {
            let (tid, table, row_id) = entry.0.value();
            if tid == topic_id {
                out.push((table.to_string(), row_id.to_string()));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies that legacy JSON files transparently migrate into `watchman.redb`
    /// and that records are queryable by canonical `t-<24hex>` topic IDs.
    ///
    /// Topic: tests
    #[test]
    fn migrates_legacy_json_to_redb_and_indexes_topics() {
        let base = std::env::temp_dir().join(format!(
            "watchman-local-db-test-{}",
            crate::current_unix_ms()
        ));
        let _ = std::fs::create_dir_all(&base);
        let legacy = base.join("sample.json");
        let payload = vec!["first".to_string(), "second".to_string()];
        std::fs::write(&legacy, serde_json::to_string(&payload).unwrap()).unwrap();

        let loaded: Vec<String> =
            local_db_load_or_migrate(&base, "sample", Some(&legacy)).expect("migrated");
        assert_eq!(loaded, payload);
        assert!(!legacy.exists());

        let tid = crate::topic_id_for("Watchman Local Graph");
        local_db_save_and_index(&base, "sample", &loaded, &[(tid.clone(), "row-1".into())])
            .expect("indexed save");
        let hits = query_local_records_by_topic(&base, &tid);
        assert!(hits.contains(&("sample".into(), "row-1".into())));

        let _ = std::fs::remove_dir_all(&base);
    }
}
