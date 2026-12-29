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

/// Global handle cache for open `watchman.redb` databases, keyed by canonical db path.
///
/// Topic: redb graph migration
fn local_db_cache() -> &'static Mutex<HashMap<PathBuf, Arc<Database>>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Arc<Database>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Evicts `<dir>/watchman.redb` from the handle cache so OS file locks can be released cleanly.
///
/// Topic: redb graph migration
pub fn close_local_db(dir: &Path) {
    if dir.as_os_str().is_empty() {
        return;
    }
    let key = std::fs::canonicalize(dir)
        .unwrap_or_else(|_| dir.to_path_buf())
        .join(DB_FILENAME);
    if let Ok(mut guard) = local_db_cache().lock() {
        guard.remove(&key);
    }
}

/// Opens (or returns the cached handle for) `<dir>/watchman.redb`, initializing tables on first open
/// without holding the global cache lock during disk I/O.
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

    {
        let mut guard = local_db_cache()
            .lock()
            .map_err(|_| "local_db cache poisoned".to_string())?;
        if let Some(existing) = guard.get(&key) {
            if db_path.exists() {
                return Ok(Arc::clone(existing));
            }
            guard.remove(&key);
        }
    }

    let db = Database::create(&db_path).map_err(|e| format!("open watchman.redb: {e}"))?;
    let w = db.begin_write().map_err(|e| e.to_string())?;
    {
        let _ = w.open_table(T_KV_BLOBS).map_err(|e| e.to_string())?;
        let _ = w.open_table(T_TOPIC_INDEX).map_err(|e| e.to_string())?;
    }
    w.commit().map_err(|e| e.to_string())?;

    let arc = Arc::new(db);
    let mut guard = local_db_cache()
        .lock()
        .map_err(|_| "local_db cache poisoned".to_string())?;
    let entry = guard.entry(key).or_insert_with(|| Arc::clone(&arc));
    Ok(Arc::clone(entry))
}

/// Retires a migrated legacy JSON file to a non-colliding `.json.migrated.bak` path.
///
/// Topic: redb graph migration
fn retire_legacy_json(legacy: &Path) {
    let mut backup = legacy.with_extension("json.migrated.bak");
    if backup.exists() {
        backup = legacy.with_extension(format!("json.migrated.{}.bak", crate::current_unix_ms()));
    }
    let _ = std::fs::rename(legacy, &backup);
}

/// Loads a typed collection from `watchman.redb` (`blob_key`), migrating `legacy_json_path`
/// only when `redb` opens cleanly and explicitly reports `None` for `blob_key`, indexing its
/// topic links, and retiring the legacy file only after the `redb` commit succeeds.
///
/// Topic: redb graph migration
pub fn local_db_load_or_migrate_with_links<T: DeserializeOwned + Serialize>(
    dir: &Path,
    blob_key: &str,
    legacy_json_path: Option<&Path>,
    topic_links_for: impl FnOnce(&T) -> Vec<(String, String)>,
) -> Option<T> {
    let db = open_local_db(dir).ok()?;
    let r = db.begin_read().ok()?;
    let tbl = r.open_table(T_KV_BLOBS).ok()?;
    match tbl.get(blob_key) {
        Ok(Some(val)) => return serde_json::from_slice::<T>(val.value()).ok(),
        Ok(None) => {}
        Err(_) => return None,
    }
    drop(tbl);
    drop(r);

    let legacy = legacy_json_path?;
    let raw = std::fs::read_to_string(legacy).ok()?;
    let parsed = serde_json::from_str::<T>(&raw).ok()?;
    let links = topic_links_for(&parsed);
    let bytes = serde_json::to_vec(&parsed).ok()?;
    // Perform legacy migration inside one write transaction and re-check `blob_key` before
    // inserting so a concurrent writer's committed value is never overwritten by stale JSON.
    let w = db.begin_write().ok()?;
    {
        let mut blobs = w.open_table(T_KV_BLOBS).ok()?;
        if let Ok(Some(existing)) = blobs.get(blob_key) {
            return serde_json::from_slice::<T>(existing.value()).ok();
        }
        blobs.insert(blob_key, bytes.as_slice()).ok()?;
    }
    {
        let mut idx = w.open_table(T_TOPIC_INDEX).ok()?;
        for (tid, row_id) in &links {
            if !tid.is_empty() && !row_id.is_empty() {
                idx.insert((tid.as_str(), blob_key, row_id.as_str()), ()).ok()?;
            }
        }
    }
    if w.commit().is_ok() {
        retire_legacy_json(legacy);
    }
    Some(parsed)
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
    local_db_load_or_migrate_with_links(dir, blob_key, legacy_json_path, |_| Vec::new())
}

/// Persists a typed collection into `watchman.redb` and replaces all canonical
/// `(topic_id, blob_key, row_id)` edges for `blob_key` in `watchman_topic_index`.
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
    {
        let mut idx = w.open_table(T_TOPIC_INDEX).map_err(|e| e.to_string())?;
        // Propagate redb iterator errors instead of discarding them via `.flatten()`.
        let mut stale: Vec<(String, String)> = Vec::new();
        for entry in idx.iter().map_err(|e| e.to_string())? {
            let (k, _) = entry.map_err(|e| e.to_string())?;
            let (tid, table, row_id) = k.value();
            if table == blob_key {
                stale.push((tid.to_string(), row_id.to_string()));
            }
        }
        for (tid, row_id) in stale {
            let _ = idx
                .remove((tid.as_str(), blob_key, row_id.as_str()))
                .map_err(|e| e.to_string())?;
        }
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
/// (auto-migrating any legacy `asked-dna-questions.json` inside the active data directory once on read).
///
/// Topic: redb graph migration
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct AskedDnaHistoryStore {
    #[serde(default)]
    pub asked_fields: BTreeMap<String, i64>,
    #[serde(default)]
    pub recent_user_questions: Vec<String>,
}

/// Loads Uma's asked-DNA question history from test-isolated `watchman.redb` (auto-importing
/// any legacy `asked-dna-questions.json` from the same data dir once on first read).
///
/// Topic: redb graph migration
pub fn load_asked_dna_history() -> AskedDnaHistoryStore {
    let Some(dir) = watchman_local_db_dir() else {
        return AskedDnaHistoryStore::default();
    };
    let legacy = dir.join("asked-dna-questions.json");
    let tid = crate::topic_id_for("owner dna profile questions");
    local_db_load_or_migrate_with_links::<AskedDnaHistoryStore>(
        &dir,
        "asked_dna_history",
        Some(&legacy),
        move |_| vec![(tid, "asked_dna_history".into())],
    )
    .unwrap_or_default()
}

/// Saves Uma's asked-DNA question history into test-isolated `watchman.redb` indexed by
/// the canonical owner DNA profile topic ID.
///
/// Topic: redb graph migration
pub fn save_asked_dna_history(store: &AskedDnaHistoryStore) {
    let Some(dir) = watchman_local_db_dir() else {
        return;
    };
    let tid = crate::topic_id_for("owner dna profile questions");
    let _ = local_db_save_and_index(
        &dir,
        "asked_dna_history",
        store,
        &[(tid, "asked_dna_history".into())],
    );
}

/// Canonical audience target options that Uma's Outreach Lead can scout for on selected projects.
/// Topic: outreach targeting
pub const OUTREACH_AUDIENCE_OPTIONS: &[(&str, &str)] = &[
    ("users", "Users / Early Adopters"),
    ("developers", "Developers / Builders"),
    ("investors_vc", "Investors / VCs"),
    ("design_partners", "Design Partners / Enterprise"),
    ("community", "Creators / Community"),
];

/// Canonical research source platforms Uma's Outreach Lead scans via `inagent` + `inbrowse`.
/// Topic: outreach targeting
pub const OUTREACH_SOURCE_OPTIONS: &[(&str, &str)] = &[
    ("linkedin", "LinkedIn"),
    ("x", "X / Twitter"),
    ("github", "GitHub"),
    ("hn", "Hacker News"),
    ("reddit", "Reddit"),
];

/// Persisted Outreach Lead project & target-audience preferences stored in `watchman.redb`
/// so Uma always knows which projects she is promoting, which platforms she scans, and who she scouts.
/// Topic: outreach targeting
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutreachProjectTargeting {
    /// Selected project paths/names to promote (empty = all registered active projects).
    #[serde(default)]
    pub target_projects: Vec<String>,
    /// Selected audience keys from [`OUTREACH_AUDIENCE_OPTIONS`].
    #[serde(default)]
    pub target_audiences: Vec<String>,
    /// Selected research sources from [`OUTREACH_SOURCE_OPTIONS`] (empty = all 5 sources).
    #[serde(default)]
    pub target_sources: Vec<String>,
    /// Concise pitch or goal describing what Uma should look for and communicate (`offer_summary`).
    #[serde(default)]
    pub pitch_brief: String,
    /// User-edited LinkedIn dork queries synced live with `inagent` (`linkedin_dork_queries`).
    #[serde(default)]
    pub linkedin_queries: Vec<String>,
    /// User-edited X / Twitter search queries synced live with `inagent` (`x_developer_queries`).
    #[serde(default)]
    pub x_queries: Vec<String>,
}

/// Loads persisted Outreach Lead project & audience targeting from `watchman.redb`.
/// Topic: outreach targeting
pub fn load_outreach_project_targeting() -> OutreachProjectTargeting {
    let Some(dir) = watchman_local_db_dir() else {
        return OutreachProjectTargeting::default();
    };
    local_db_load_or_migrate::<OutreachProjectTargeting>(&dir, "outreach_project_targeting", None)
        .unwrap_or_default()
}

/// Saves Outreach Lead project & audience targeting into `watchman.redb` indexed under
/// the canonical outreach targeting topic ID.
/// Topic: outreach targeting
pub fn save_outreach_project_targeting(cfg: &OutreachProjectTargeting) -> Result<(), String> {
    let Some(dir) = watchman_local_db_dir() else {
        return Err("Local Watchman data directory is unavailable.".into());
    };
    let tid = crate::topic_id_for("outreach project targeting");
    local_db_save_and_index(
        &dir,
        "outreach_project_targeting",
        cfg,
        &[(tid, "outreach_project_targeting".into())],
    )
}

/// Queries `watchman_topic_index` for all `(table_name, row_id)` records linked to
/// a canonical `t-<24hex>` `topic_id` via an O(log N + K) B-tree prefix range scan.
///
/// Topic: redb graph migration
pub fn query_local_records_by_topic(dir: &Path, topic_id: &str) -> Vec<(String, String)> {
    if topic_id.is_empty() || !dir.join(DB_FILENAME).exists() {
        return Vec::new();
    }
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
    if let Ok(iter) = idx.range((topic_id, "", "")..) {
        for entry in iter.flatten() {
            let (tid, table, row_id) = entry.0.value();
            if tid != topic_id {
                break;
            }
            out.push((table.to_string(), row_id.to_string()));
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

        let loaded: Vec<String> = local_db_load_or_migrate_with_links(
            &base,
            "sample",
            Some(&legacy),
            |_| vec![(crate::topic_id_for("Watchman Local Graph"), "row-1".into())],
        )
        .expect("migrated");
        assert_eq!(loaded, payload);
        assert!(!legacy.exists());

        let tid = crate::topic_id_for("Watchman Local Graph");
        let hits = query_local_records_by_topic(&base, &tid);
        assert!(hits.contains(&("sample".into(), "row-1".into())));

        // Clearing links on save must purge stale edges for this blob_key.
        local_db_save_and_index(&base, "sample", &loaded, &[]).expect("cleared save");
        assert!(query_local_records_by_topic(&base, &tid).is_empty());

        close_local_db(&base);
        let _ = std::fs::remove_dir_all(&base);
    }
}
