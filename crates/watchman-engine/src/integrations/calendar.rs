//! Calendar events (read from verified `inagent :9186` `personal/feed` `kind == "calendar"` cards)
//! & persistent local reminders store (`reminders.json`).

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;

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

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReminderItem {
    pub id: String,
    pub title: String,
    pub due_iso: Option<String>,
    pub completed: bool,
    pub notes: String,
}

const REMINDERS_FILE: &str = "reminders.json";

fn reminders_path() -> Option<PathBuf> {
    Some(watchman_data_dir()?.join(REMINDERS_FILE))
}

/// Lists calendar cards from `inagent :9186` (`GET personal/feed?date=...`).
pub fn list_calendar_events(date_iso: &str, _end_iso: &str) -> Result<Vec<CalendarEvent>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::inagent::feed(date_iso),
        tok.as_deref(),
    )?;
    let mut out = Vec::new();
    if let Some(items) = v.get("cards").and_then(Value::as_array) {
        for item in items {
            if item.get("kind").and_then(Value::as_str) != Some("calendar") {
                continue;
            }
            out.push(CalendarEvent {
                id: item.get("id").and_then(Value::as_str).unwrap_or("").into(),
                title: item.get("title").and_then(Value::as_str).unwrap_or("").into(),
                start_iso: item
                    .get("timestamp")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .into(),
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

/// Local reminder creation helper (since `inagent` exposes calendar cards via `personal/feed`,
/// not a separate `POST personal/calendar/events` route).
pub fn create_calendar_event(ev: &CalendarEvent) -> Result<Value, String> {
    let mut items = list_reminders();
    items.push(ReminderItem {
        id: format!("cal-{}", crate::current_unix_ms()),
        title: ev.title.clone(),
        due_iso: (!ev.start_iso.is_empty()).then(|| ev.start_iso.clone()),
        completed: false,
        notes: ev.location.clone().unwrap_or_default(),
    });
    save_reminders(&items)?;
    Ok(serde_json::json!({ "ok": true, "stored": "reminders.json" }))
}

/// Lists reminders from `watchman.redb` (auto-migrating legacy `reminders.json` once).
///
/// Topic: redb graph migration
pub fn list_reminders() -> Vec<ReminderItem> {
    if let Some(dir) = crate::providers::watchman_data_dir() {
        let legacy = dir.join("reminders.json");
        if let Some(items) =
            crate::local_db_load_or_migrate::<Vec<ReminderItem>>(&dir, "reminders", Some(&legacy))
        {
            return items;
        }
    }
    reminders_path()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Vec<ReminderItem>>(&s).ok())
        .unwrap_or_default()
}

/// Persists reminders in `watchman.redb` indexed by canonical `topic_id`.
///
/// Topic: redb graph migration
pub fn save_reminders(items: &[ReminderItem]) -> Result<(), String> {
    let dir = crate::providers::watchman_data_dir().ok_or("Watchman data directory unavailable")?;
    let links: Vec<(String, String)> = items
        .iter()
        .map(|r| (crate::topic_id_for(&r.title), r.id.clone()))
        .collect();
    crate::local_db_save_and_index(&dir, "reminders", &items, &links)
}
