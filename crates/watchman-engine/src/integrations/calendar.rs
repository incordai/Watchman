//! Calendar events (read from verified `inagent :9186` `personal/feed` `kind == "calendar"` cards)
//! & persistent local reminders store (`reminders.json`).

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::providers::watchman_data_dir;
use crate::{client_with_timeout, engine_api, get_json, read_owner_token};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CalendarEvent {
    pub id: String,
    pub title: String,
    pub start_iso: String,
    pub end_iso: String,
    pub calendar_name: String,
    pub location: Option<String>,
    pub source: String,
}

/// Persisted calendar reminder record stored in `watchman.redb` under the reminders table.
/// Topic: calendar reminders
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReminderItem {
    pub id: String,
    pub title: String,
    pub due_iso: Option<String>,
    #[serde(default)]
    pub completed: bool,
    #[serde(default)]
    pub notes: String,
}

/// Process-wide lock serializing reminder read-modify-write mutations against `watchman.redb`.
/// Topic: redb graph migration
fn reminders_mutex() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Generates a collision-free calendar reminder identifier using timestamp plus atomic sequence.
/// Topic: redb graph migration
fn next_reminder_id(existing: &[ReminderItem]) -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let now = crate::current_unix_ms();
    loop {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = format!("cal-{now}-{seq}");
        if !existing.iter().any(|r| r.id == candidate) {
            return candidate;
        }
    }
}

const REMINDERS_FILE: &str = "reminders.json";

fn reminders_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(REMINDERS_FILE))
}

/// Lists calendar cards from `inagent :9186` (`GET personal/feed?date=...`), honoring `end_iso` bounds when set.
/// Topic: redb graph migration
pub fn list_calendar_events(date_iso: &str, end_iso: &str) -> Result<Vec<CalendarEvent>, String> {
    let start_bound = date_iso.trim();
    let end_bound = end_iso.trim();
    if !start_bound.is_empty() && !end_bound.is_empty() && end_bound < start_bound {
        return Err("end_iso cannot be earlier than date_iso".into());
    }
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::inagent::feed(start_bound),
        tok.as_deref(),
    )?;
    let mut out = Vec::new();
    if let Some(items) = v.get("cards").and_then(Value::as_array) {
        for item in items {
            if item.get("kind").and_then(Value::as_str) != Some("calendar") {
                continue;
            }
            let ts = item
                .get("timestamp")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if !end_bound.is_empty() && !ts.is_empty() && ts.as_str() > end_bound {
                continue;
            }
            out.push(CalendarEvent {
                id: item.get("id").and_then(Value::as_str).unwrap_or("").into(),
                title: item.get("title").and_then(Value::as_str).unwrap_or("").into(),
                start_iso: ts,
                end_iso: String::new(),
                calendar_name: item
                    .get("connector")
                    .and_then(Value::as_str)
                    .unwrap_or("inagent")
                    .into(),
                location: None,
                source: "inagent".into(),
            });
        }
    }
    Ok(out)
}

/// Loads reminders fallibly for mutating callers so transient DB/JSON errors abort instead of wiping stored data.
/// Topic: redb graph migration
fn load_reminders_checked() -> Result<Vec<ReminderItem>, String> {
    let dir = crate::providers::watchman_data_dir().ok_or("Watchman data directory unavailable")?;
    let legacy = dir.join(REMINDERS_FILE);
    if let Some(items) = crate::local_db_load_or_migrate_with_links::<Vec<ReminderItem>>(
        &dir,
        "reminders",
        Some(&legacy),
        |rows| {
            rows.iter()
                .map(|r| (crate::topic_id_for(&r.title), r.id.clone()))
                .collect()
        },
    ) {
        return Ok(items);
    }
    match fs::read_to_string(&legacy) {
        Ok(raw) => serde_json::from_str::<Vec<ReminderItem>>(&raw)
            .map_err(|e| format!("Failed to parse existing reminders: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("Failed to read existing reminders: {e}")),
    }
}

/// Local reminder creation helper serialized behind `reminders_mutex`, reusing non-empty `ev.id`
/// or generating a collision-free ID and returning the stored `id` and `watchman.redb` backend.
/// Topic: redb graph migration
pub fn create_calendar_event(ev: &CalendarEvent) -> Result<Value, String> {
    let _guard = reminders_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let mut items = load_reminders_checked()?;
    let explicit_id = ev.id.trim();
    let id = if !explicit_id.is_empty() {
        explicit_id.to_string()
    } else {
        next_reminder_id(&items)
    };
    let item = ReminderItem {
        id: id.clone(),
        title: ev.title.clone(),
        due_iso: (!ev.start_iso.is_empty()).then(|| ev.start_iso.clone()),
        completed: false,
        notes: ev.location.clone().unwrap_or_default(),
    };
    if let Some(existing) = items.iter_mut().find(|r| r.id == id) {
        *existing = item;
    } else {
        items.push(item);
    }
    save_reminders_unlocked(&items)?;
    Ok(serde_json::json!({ "ok": true, "id": id, "stored": "watchman.redb" }))
}

/// Lists reminders from `watchman.redb` (auto-migrating legacy `reminders.json` once with topic links).
///
/// Topic: redb graph migration
pub fn list_reminders() -> Vec<ReminderItem> {
    if let Some(dir) = crate::providers::watchman_data_dir() {
        let legacy = dir.join("reminders.json");
        if let Some(items) = crate::local_db_load_or_migrate_with_links::<Vec<ReminderItem>>(
            &dir,
            "reminders",
            Some(&legacy),
            |rows| {
                rows.iter()
                    .map(|r| (crate::topic_id_for(&r.title), r.id.clone()))
                    .collect()
            },
        ) {
            return items;
        }
    }
    reminders_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Vec<ReminderItem>>(&s).ok())
        .unwrap_or_default()
}

/// Persists reminders in `watchman.redb` indexed by canonical `topic_id` (caller holds lock).
///
/// Topic: redb graph migration
fn save_reminders_unlocked(items: &[ReminderItem]) -> Result<(), String> {
    let dir = crate::providers::watchman_data_dir().ok_or("Watchman data directory unavailable")?;
    let links: Vec<(String, String)> = items
        .iter()
        .map(|r| (crate::topic_id_for(&r.title), r.id.clone()))
        .collect();
    crate::local_db_save_and_index(&dir, "reminders", &items, &links)
}

/// Persists reminders in `watchman.redb` indexed by canonical `topic_id`.
///
/// Topic: redb graph migration
pub fn save_reminders(items: &[ReminderItem]) -> Result<(), String> {
    let _guard = reminders_mutex().lock().unwrap_or_else(|e| e.into_inner());
    save_reminders_unlocked(items)
}
