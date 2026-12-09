// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Embedded SQLite (`rusqlite`, bundled) persistence layer with WAL journaling,
//! batched transactional inserts, configurable retention pruning, and privacy config storage.

use chrono::{Duration, Utc};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::aggregation::MetricEvent;
use crate::privacy::PrivacyConfig;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageConfig {
    pub db_path: PathBuf,
    /// Number of days to retain raw metric events (default: 30).
    pub retention_days: u32,
}

impl StorageConfig {
    pub fn in_path(path: impl Into<PathBuf>) -> Self {
        Self {
            db_path: path.into(),
            retention_days: 30,
        }
    }
}

/// Embedded SQLite store owned by Inmetric's background persistence worker.
pub struct InmetricStorage {
    conn: Connection,
    db_path: PathBuf,
}

impl InmetricStorage {
    pub fn open(cfg: &StorageConfig) -> Result<Self, rusqlite::Error> {
        if let Some(parent) = cfg.db_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(&cfg.db_path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.pragma_update(None, "busy_timeout", 3000)?;
        let store = Self {
            conn,
            db_path: cfg.db_path.clone(),
        };
        store.init_schema()?;
        Ok(store)
    }

    fn init_schema(&self) -> Result<(), rusqlite::Error> {
        self.conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS metric_events (
                id TEXT PRIMARY KEY,
                ts_ms INTEGER NOT NULL,
                tier TEXT NOT NULL,
                kind TEXT NOT NULL,
                component TEXT NOT NULL,
                operation TEXT NOT NULL,
                latency_us INTEGER,
                ok INTEGER NOT NULL,
                value_f64 REAL,
                attributes_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_metric_events_ts ON metric_events(ts_ms);
            CREATE INDEX IF NOT EXISTS idx_metric_events_comp ON metric_events(component, tier);

            CREATE TABLE IF NOT EXISTS kv_config (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_ms INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS signed_manifests (
                manifest_id TEXT PRIMARY KEY,
                created_ms INTEGER NOT NULL,
                payload_sha256 TEXT NOT NULL,
                manifest_json TEXT NOT NULL
            );
            ",
        )?;
        Ok(())
    }

    /// Writes a batch of events inside a single SQLite transaction.
    pub fn write_batch(&mut self, events: &[MetricEvent]) -> Result<usize, rusqlite::Error> {
        if events.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT OR IGNORE INTO metric_events
                 (id, ts_ms, tier, kind, component, operation, latency_us, ok, value_f64, attributes_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            )?;
            for ev in events {
                let attrs =
                    serde_json::to_string(&ev.attributes).unwrap_or_else(|_| "{}".to_string());
                stmt.execute(params![
                    ev.id,
                    ev.timestamp.timestamp_millis(),
                    ev.tier.as_str(),
                    ev.kind.as_str(),
                    ev.component,
                    ev.operation,
                    ev.latency_us.map(|v| v as i64),
                    if ev.ok { 1i64 } else { 0i64 },
                    ev.value_f64,
                    attrs
                ])?;
            }
        }
        tx.commit()?;
        Ok(events.len())
    }

    /// Prunes events older than `retention_days`. Returns count of deleted rows.
    pub fn prune_older_than_days(&self, retention_days: u32) -> Result<usize, rusqlite::Error> {
        let cutoff_ms =
            (Utc::now() - Duration::days(i64::from(retention_days.max(1)))).timestamp_millis();
        self.conn.execute(
            "DELETE FROM metric_events WHERE ts_ms < ?1",
            params![cutoff_ms],
        )
    }

    /// Total persisted event count.
    pub fn event_count(&self) -> Result<u64, rusqlite::Error> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM metric_events", [], |row| row.get(0))?;
        Ok(count.max(0) as u64)
    }

    /// Saves privacy & monitoring config locally.
    pub fn save_privacy_config(&self, cfg: &PrivacyConfig) -> Result<(), rusqlite::Error> {
        let json = serde_json::to_string(cfg).unwrap_or_else(|_| "{}".to_string());
        self.conn.execute(
            "INSERT INTO kv_config (key, value_json, updated_ms) VALUES ('privacy_config', ?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_ms = excluded.updated_ms",
            params![json, Utc::now().timestamp_millis()],
        )?;
        Ok(())
    }

    /// Loads saved privacy config or returns safe defaults (local ON, external OFF).
    pub fn load_privacy_config(&self) -> PrivacyConfig {
        let res: Result<String, _> = self.conn.query_row(
            "SELECT value_json FROM kv_config WHERE key = 'privacy_config'",
            [],
            |row| row.get(0),
        );
        res.ok()
            .and_then(|s| serde_json::from_str::<PrivacyConfig>(&s).ok())
            .unwrap_or_default()
    }

    /// Persists a generated signed benchmark manifest locally for auditability.
    pub fn save_manifest(
        &self,
        manifest_id: &str,
        payload_sha256: &str,
        manifest_json: &str,
    ) -> Result<(), rusqlite::Error> {
        self.conn.execute(
            "INSERT OR REPLACE INTO signed_manifests (manifest_id, created_ms, payload_sha256, manifest_json)
             VALUES (?1, ?2, ?3, ?4)",
            params![manifest_id, Utc::now().timestamp_millis(), payload_sha256, manifest_json],
        )?;
        Ok(())
    }

    /// Returns total on-disk bytes for the SQLite DB plus WAL/SHM sidecar files.
    pub fn storage_bytes(&self) -> u64 {
        let base = std::fs::metadata(&self.db_path)
            .map(|m| m.len())
            .unwrap_or(0);
        let wal = Path::new(&format!("{}-wal", self.db_path.display()))
            .metadata()
            .map(|m| m.len())
            .unwrap_or(0);
        let shm = Path::new(&format!("{}-shm", self.db_path.display()))
            .metadata()
            .map(|m| m.len())
            .unwrap_or(0);
        base + wal + shm
    }
}
