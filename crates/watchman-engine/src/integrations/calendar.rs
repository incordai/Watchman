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

/// Converts a civil calendar date `(year, month, day)` to days since Unix epoch (1970-01-01).
/// Topic: calendar timestamps
fn days_from_civil(year: i64, month: u32, day: u32) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let max_day = match month {
        2 => if leap { 29 } else { 28 },
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    if day > max_day {
        return None;
    }
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = i64::from(month);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// Parses `HH:MM:SS[.fff]` and returns `(hour, min, sec, millis, remaining_tz_tail)`.
/// Topic: calendar timestamps
fn parse_hms_and_frac<'a>(rest: &'a str, raw: &str) -> Result<(i64, i64, i64, i64, &'a str), String> {
    if rest.len() < 8 || &rest[2..3] != ":" || &rest[5..6] != ":" {
        return Err(format!("invalid time in {raw}"));
    }
    let hour: i64 = rest[0..2].parse().map_err(|_| format!("invalid hour in {raw}"))?;
    let min: i64 = rest[3..5].parse().map_err(|_| format!("invalid minute in {raw}"))?;
    let sec: i64 = rest[6..8].parse().map_err(|_| format!("invalid second in {raw}"))?;
    if !(0..=23).contains(&hour) || !(0..=59).contains(&min) || !(0..=60).contains(&sec) {
        return Err(format!("out-of-range time in {raw}"));
    }
    let mut tail = &rest[8..];
    let mut millis: i64 = 0;
    if let Some(after_dot) = tail.strip_prefix('.') {
        let frac_len = after_dot.bytes().take_while(u8::is_ascii_digit).count();
        if frac_len == 0 {
            return Err(format!("invalid fractional seconds in {raw}"));
        }
        let mut scale = 100i64;
        for b in after_dot[..frac_len].bytes().take(3) {
            millis += i64::from(b - b'0') * scale;
            scale /= 10;
        }
        tail = &after_dot[frac_len..];
    }
    Ok((hour, min, sec, millis, tail))
}

/// Parses an RFC 3339 timezone suffix (`""`, `"Z"`, `"+HH:MM"`, or `"-HH:MM"`) into offset seconds.
/// Topic: calendar timestamps
fn parse_iso_offset_secs(tail: &str, raw: &str) -> Result<i64, String> {
    if tail.is_empty() || tail.eq_ignore_ascii_case("z") {
        return Ok(0);
    }
    let is_signed = tail.starts_with('+') || tail.starts_with('-');
    if !is_signed || tail.len() != 6 || &tail[3..4] != ":" {
        return Err(format!("invalid timezone offset in {raw}"));
    }
    let sign = if tail.starts_with('-') { -1 } else { 1 };
    let oh: i64 = tail[1..3].parse().map_err(|_| format!("invalid offset hour in {raw}"))?;
    let om: i64 = tail[4..6].parse().map_err(|_| format!("invalid offset minute in {raw}"))?;
    if !(0..=23).contains(&oh) || !(0..=59).contains(&om) {
        return Err(format!("out-of-range offset in {raw}"));
    }
    Ok(sign * (oh * 3600 + om * 60))
}

/// Parses an ISO 8601 date (`YYYY-MM-DD`) or offset-aware RFC 3339 timestamp into UTC epoch
/// milliseconds so bounds and events compare true chronological instants across UTC offsets.
/// Topic: calendar timestamps
pub(crate) fn parse_iso_instant_ms(raw: &str, end_of_day: bool) -> Result<i64, String> {
    let s = raw.trim();
    if s.len() < 10 || &s[4..5] != "-" || &s[7..8] != "-" {
        return Err(format!("invalid ISO date/timestamp: {raw}"));
    }
    let year: i64 = s[0..4].parse().map_err(|_| format!("invalid year in {raw}"))?;
    let month: u32 = s[5..7].parse().map_err(|_| format!("invalid month in {raw}"))?;
    let day: u32 = s[8..10].parse().map_err(|_| format!("invalid day in {raw}"))?;
    let days = days_from_civil(year, month, day).ok_or_else(|| format!("invalid date in {raw}"))?;
    if s.len() == 10 {
        let day_ms = days * 86_400_000;
        return Ok(if end_of_day { day_ms + 86_399_999 } else { day_ms });
    }
    if !matches!(s.as_bytes()[10], b'T' | b't' | b' ') {
        return Err(format!("invalid datetime separator in {raw}"));
    }
    // Delegate time-of-day and timezone parsing to focused helpers to keep cyclomatic complexity low.
    let (hour, min, sec, millis, tail) = parse_hms_and_frac(&s[11..], raw)?;
    let offset_secs = parse_iso_offset_secs(tail, raw)?;
    let utc_secs = days * 86_400 + hour * 3600 + min * 60 + sec - offset_secs;
    Ok(utc_secs * 1000 + millis)
}

/// Lists calendar cards from `inagent :9186` (`GET personal/feed?date=...`), honoring offset-aware
/// RFC 3339 / ISO 8601 `date_iso` and `end_iso` instant bounds when set.
/// Topic: calendar timestamps
pub fn list_calendar_events(date_iso: &str, end_iso: &str) -> Result<Vec<CalendarEvent>, String> {
    let start_bound = date_iso.trim();
    let end_bound = end_iso.trim();
    let start_ms = (!start_bound.is_empty())
        .then(|| parse_iso_instant_ms(start_bound, false))
        .transpose()?;
    let end_ms = (!end_bound.is_empty())
        .then(|| parse_iso_instant_ms(end_bound, true))
        .transpose()?;
    if let (Some(s_ms), Some(e_ms)) = (start_ms, end_ms)
        && e_ms < s_ms
    {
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
            if let Some(e_ms) = end_ms
                && !ts.is_empty()
                && let Ok(ts_ms) = parse_iso_instant_ms(&ts, false)
                && ts_ms > e_ms
            {
                continue;
            }
            if let Some(s_ms) = start_ms
                && !ts.is_empty()
                && let Ok(ts_ms) = parse_iso_instant_ms(&ts, false)
                && ts_ms < s_ms
            {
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

#[cfg(test)]
mod tests {
    use super::*;

    /// Offset-aware RFC 3339 timestamps must compare true UTC instants rather than raw strings.
    /// Topic: tests
    #[test]
    fn parse_iso_instant_compares_offset_aware_timestamps_chronologically() {
        // 2026-12-28T10:00:00+05:00 == 05:00Z, which is EARLIER than 2026-12-28T06:00:00Z
        // even though lexicographically "10:00" > "06:00".
        let earlier = parse_iso_instant_ms("2026-12-28T10:00:00+05:00", false).unwrap();
        let later = parse_iso_instant_ms("2026-12-28T06:00:00Z", false).unwrap();
        assert!(earlier < later);
        assert!(parse_iso_instant_ms("not-a-date", false).is_err());
        assert!(list_calendar_events("2026-12-28T06:00:00Z", "2026-12-28T10:00:00+05:00").is_err());
    }
}
