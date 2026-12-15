// Copyright (c) 2026-2027 Incord Ai.
// https://incord.ai
//
// SPDX-License-Identifier: Apache-2.0 WITH LicenseRef-Commons-Clause-1.0

//! Native System / Apple Calendar bridge for Watchman's Personal Assistant.
//!
//! - On macOS: queries and creates events in Apple Calendar via JXA
//!   (`osascript -l JavaScript`). All user-supplied values are passed exclusively
//!   through process environment variables — never interpolated into JS source.
//! - On Windows / Linux: listing returns an empty list cleanly (Google Calendar
//!   and CalDAV are handled over HTTP), and creating returns a guided message.

use serde::{Deserialize, Serialize};
use time::format_description::well_known::Rfc3339;
use time::{Date, Month, OffsetDateTime, PrimitiveDateTime, Time};

pub(crate) const APPLE_CALENDAR_SOURCE: &str = "apple_calendar";
const DEFAULT_WINDOW_DAYS: u32 = 7;
const MAX_WINDOW_DAYS: u32 = 90;

#[cfg(target_os = "macos")]
const JXA_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(8);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CalendarEvent {
    pub id: String,
    pub title: String,
    #[serde(alias = "start_iso")]
    pub start_iso: String,
    #[serde(alias = "end_iso")]
    pub end_iso: String,
    #[serde(alias = "start_unix")]
    pub start_unix: i64,
    #[serde(alias = "end_unix")]
    pub end_unix: i64,
    #[serde(alias = "calendar_name")]
    pub calendar_name: String,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default = "default_source")]
    pub source: String,
}

fn default_source() -> String {
    APPLE_CALENDAR_SOURCE.to_string()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CalendarWindow {
    pub start_unix: i64,
    pub end_unix: i64,
    pub start_iso: String,
    pub end_iso: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CreateEventParams {
    pub title: String,
    pub start_iso: String,
    pub end_iso: String,
    pub start_unix: i64,
    pub end_unix: i64,
    pub calendar_name: Option<String>,
    pub location: Option<String>,
    pub notes: Option<String>,
}

/// Static JXA script for listing Apple Calendar events in a date window.
/// Reads all parameters strictly from process environment variables.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const JXA_LIST_EVENTS_SCRIPT: &str = r#"
ObjC.import("Foundation");
function readEnv(name) {
  var value = $.NSProcessInfo.processInfo.environment.objectForKey(name);
  return value && !value.isNil() ? ObjC.unwrap(value) : "";
}
function run() {
  var startUnix = parseInt(readEnv("WATCHMAN_CAL_START_UNIX"), 10);
  var endUnix = parseInt(readEnv("WATCHMAN_CAL_END_UNIX"), 10);
  if (isNaN(startUnix) || isNaN(endUnix) || endUnix <= startUnix) {
    return "[]";
  }
  var startDate = new Date(startUnix * 1000);
  var endDate = new Date(endUnix * 1000);
  var calApp = Application("Calendar");
  var calendars = calApp.calendars();
  var out = [];
  for (var i = 0; i < calendars.length; i++) {
    var cal = calendars[i];
    var calName = "";
    try { calName = String(cal.name()); } catch (e) { calName = "Calendar"; }
    var events = [];
    try {
      events = cal.events.whose({
        _and: [
          { startDate: { _greaterThanEquals: startDate } },
          { startDate: { _lessThan: endDate } }
        ]
      })();
    } catch (e) {
      continue;
    }
    for (var j = 0; j < events.length; j++) {
      try {
        var ev = events[j];
        var s = ev.startDate();
        var eDate = ev.endDate();
        var sUnix = Math.floor(s.getTime() / 1000);
        var eUnix = Math.floor(eDate.getTime() / 1000);
        var loc = null;
        try {
          var rawLoc = ev.location();
          if (rawLoc && String(rawLoc).trim().length > 0) loc = String(rawLoc);
        } catch (_ignored) {}
        var uid = "";
        try { uid = String(ev.uid()); } catch (_ignored) { uid = calName + ":" + sUnix + ":" + j; }
        var title = "";
        try { title = String(ev.summary()); } catch (_ignored) { title = "(Untitled)"; }
        out.push({
          id: uid,
          title: title,
          startIso: s.toISOString(),
          endIso: eDate.toISOString(),
          startUnix: sUnix,
          endUnix: eUnix,
          calendarName: calName,
          location: loc,
          source: "apple_calendar"
        });
      } catch (_ignored) {}
    }
  }
  return JSON.stringify(out);
}
"#;

/// Static JXA script for creating an Apple Calendar event.
/// Reads every user field from process environment variables — never interpolated.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const JXA_CREATE_EVENT_SCRIPT: &str = r#"
ObjC.import("Foundation");
function readEnv(name) {
  var value = $.NSProcessInfo.processInfo.environment.objectForKey(name);
  return value && !value.isNil() ? ObjC.unwrap(value) : "";
}
function run() {
  var title = readEnv("WATCHMAN_CAL_TITLE");
  var startUnix = parseInt(readEnv("WATCHMAN_CAL_START_UNIX"), 10);
  var endUnix = parseInt(readEnv("WATCHMAN_CAL_END_UNIX"), 10);
  var requestedCalendar = readEnv("WATCHMAN_CAL_CALENDAR_NAME");
  var location = readEnv("WATCHMAN_CAL_LOCATION");
  var notes = readEnv("WATCHMAN_CAL_NOTES");

  var calApp = Application("Calendar");
  var calendars = calApp.calendars();
  if (!calendars || calendars.length === 0) {
    throw new Error("No Apple Calendar calendars found on this Mac.");
  }
  function isWritableCal(cal) {
    try {
      if (cal.writable() === false) return false;
    } catch (_ignored) {}
    try {
      var n = String(cal.name()).toLowerCase();
      if (n === "birthdays" || n === "siri suggestions" || n.indexOf("holiday") !== -1) {
        return false;
      }
    } catch (_ignored) {}
    return true;
  }
  var writable = [];
  for (var w = 0; w < calendars.length; w++) {
    if (isWritableCal(calendars[w])) writable.push(calendars[w]);
  }
  if (writable.length === 0) {
    throw new Error("No writable Apple Calendar found on this Mac. Enable a local or iCloud calendar in Apple Calendar.");
  }
  var target = null;
  if (requestedCalendar.length > 0) {
    for (var i = 0; i < writable.length; i++) {
      try {
        if (String(writable[i].name()).toLowerCase() === requestedCalendar.toLowerCase()) {
          target = writable[i];
          break;
        }
      } catch (_ignored) {}
    }
  }
  if (!target) {
    var preferred = ["calendar", "home", "personal", "work", "icloud"];
    for (var p = 0; p < preferred.length && !target; p++) {
      for (var j = 0; j < writable.length; j++) {
        try {
          if (String(writable[j].name()).toLowerCase() === preferred[p]) {
            target = writable[j];
            break;
          }
        } catch (_ignored) {}
      }
    }
  }
  if (!target) {
    target = writable[0];
  }
  var startDate = new Date(startUnix * 1000);
  var endDate = new Date(endUnix * 1000);
  var props = {
    summary: title,
    startDate: startDate,
    endDate: endDate
  };
  if (location.length > 0) props.location = location;
  if (notes.length > 0) props.description = notes;

  var ev = calApp.Event(props);
  target.events.push(ev);
  try { calApp.viewCalendar({ at: startDate }); } catch (_ignored) {}

  var uid = "";
  try { uid = String(ev.uid()); } catch (_ignored) { uid = "apple:" + startUnix; }
  var calName = "";
  try { calName = String(target.name()); } catch (_ignored) { calName = requestedCalendar || "Calendar"; }

  return JSON.stringify({
    id: uid,
    title: title,
    startIso: startDate.toISOString(),
    endIso: endDate.toISOString(),
    startUnix: startUnix,
    endUnix: endUnix,
    calendarName: calName,
    location: location.length > 0 ? location : null,
    source: "apple_calendar"
  });
}
"#;

fn parse_ymd(raw: &str) -> Option<Date> {
    let bytes = raw.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i32 = raw[0..4].parse().ok()?;
    let month_u8: u8 = raw[5..7].parse().ok()?;
    let day: u8 = raw[8..10].parse().ok()?;
    let month = Month::try_from(month_u8).ok()?;
    Date::from_calendar_date(year, month, day).ok()
}

fn parse_naive_iso_datetime(raw: &str) -> Option<i64> {
    let (date_part, time_part) = raw.split_once('T').or_else(|| raw.split_once(' '))?;
    let date = parse_ymd(date_part)?;
    let time_core = time_part.split('.').next().unwrap_or(time_part);
    let mut parts = time_core.split(':');
    let hour: u8 = parts.next()?.parse().ok()?;
    let minute: u8 = parts.next()?.parse().ok()?;
    let second: u8 = match parts.next() {
        Some(s) => s.parse().ok()?,
        None => 0,
    };
    if parts.next().is_some() {
        return None;
    }
    let time = Time::from_hms(hour, minute, second).ok()?;
    Some(
        PrimitiveDateTime::new(date, time)
            .assume_utc()
            .unix_timestamp(),
    )
}

/// Parses an ISO-8601 date (`YYYY-MM-DD`) or timestamp (RFC 3339 or naive UTC) into Unix seconds.
pub(crate) fn parse_iso_timestamp(raw: &str) -> Result<i64, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("ISO-8601 date/time must not be empty".to_string());
    }
    if let Ok(dt) = OffsetDateTime::parse(trimmed, &Rfc3339) {
        return Ok(dt.unix_timestamp());
    }
    if let Some(date) = parse_ymd(trimmed) {
        return Ok(date.midnight().assume_utc().unix_timestamp());
    }
    if let Some(unix) = parse_naive_iso_datetime(trimmed) {
        return Ok(unix);
    }
    Err(format!("invalid ISO-8601 date/time: {trimmed}"))
}

/// Formats Unix seconds as an ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`).
pub(crate) fn format_unix_iso_utc(unix: i64) -> Result<String, String> {
    let dt = OffsetDateTime::from_unix_timestamp(unix)
        .map_err(|e| format!("timestamp out of range ({unix}): {e}"))?;
    Ok(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        dt.year(),
        dt.month() as u8,
        dt.day(),
        dt.hour(),
        dt.minute(),
        dt.second()
    ))
}

/// Computes the inclusive-start / exclusive-end UTC window for `calendar_list_events`.
pub(crate) fn resolve_window(
    date: Option<&str>,
    days: Option<u32>,
    now_unix: i64,
) -> Result<CalendarWindow, String> {
    let clamped_days = days
        .unwrap_or(DEFAULT_WINDOW_DAYS)
        .clamp(1, MAX_WINDOW_DAYS);
    let start_unix = match date.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => parse_iso_timestamp(raw)?,
        None => {
            let now = OffsetDateTime::from_unix_timestamp(now_unix)
                .map_err(|e| format!("invalid current timestamp: {e}"))?;
            now.date().midnight().assume_utc().unix_timestamp()
        }
    };
    let span_secs = i64::from(clamped_days) * 86_400;
    let end_unix = start_unix
        .checked_add(span_secs)
        .ok_or_else(|| "calendar window overflow".to_string())?;
    Ok(CalendarWindow {
        start_unix,
        end_unix,
        start_iso: format_unix_iso_utc(start_unix)?,
        end_iso: format_unix_iso_utc(end_unix)?,
    })
}

fn validate_no_nul(field: &str, value: &str) -> Result<(), String> {
    if value.as_bytes().contains(&0) {
        return Err(format!("calendar {field} contains invalid NUL byte"));
    }
    Ok(())
}

/// Validates and normalizes inputs for creating a calendar event.
pub(crate) fn validate_create_event(
    title: String,
    start_iso: String,
    end_iso: String,
    calendar_name: Option<String>,
    location: Option<String>,
    notes: Option<String>,
) -> Result<CreateEventParams, String> {
    let title = title.trim().to_string();
    if title.is_empty() {
        return Err("calendar event title must not be empty".to_string());
    }
    validate_no_nul("title", &title)?;

    let start_unix = parse_iso_timestamp(&start_iso)?;
    let end_unix = parse_iso_timestamp(&end_iso)?;
    if end_unix <= start_unix {
        return Err("calendar event end time must be after start time".to_string());
    }

    let calendar_name = calendar_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(ref v) = calendar_name {
        validate_no_nul("calendar_name", v)?;
    }
    let location = location
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(ref v) = location {
        validate_no_nul("location", v)?;
    }
    let notes = notes
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(ref v) = notes {
        validate_no_nul("notes", v)?;
    }

    Ok(CreateEventParams {
        title,
        start_iso: format_unix_iso_utc(start_unix)?,
        end_iso: format_unix_iso_utc(end_unix)?,
        start_unix,
        end_unix,
        calendar_name,
        location,
        notes,
    })
}

/// Builds environment variables passed to the static JXA list script.
#[cfg(target_os = "macos")]
pub(crate) fn build_list_env(window: &CalendarWindow) -> Vec<(String, String)> {
    vec![
        (
            "WATCHMAN_CAL_START_ISO".to_string(),
            window.start_iso.clone(),
        ),
        ("WATCHMAN_CAL_END_ISO".to_string(), window.end_iso.clone()),
        (
            "WATCHMAN_CAL_START_UNIX".to_string(),
            window.start_unix.to_string(),
        ),
        (
            "WATCHMAN_CAL_END_UNIX".to_string(),
            window.end_unix.to_string(),
        ),
    ]
}

/// Builds environment variables passed to the static JXA create-event script.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn build_create_env(params: &CreateEventParams) -> Vec<(String, String)> {
    vec![
        ("WATCHMAN_CAL_TITLE".to_string(), params.title.clone()),
        (
            "WATCHMAN_CAL_START_ISO".to_string(),
            params.start_iso.clone(),
        ),
        ("WATCHMAN_CAL_END_ISO".to_string(), params.end_iso.clone()),
        (
            "WATCHMAN_CAL_START_UNIX".to_string(),
            params.start_unix.to_string(),
        ),
        (
            "WATCHMAN_CAL_END_UNIX".to_string(),
            params.end_unix.to_string(),
        ),
        (
            "WATCHMAN_CAL_CALENDAR_NAME".to_string(),
            params.calendar_name.clone().unwrap_or_default(),
        ),
        (
            "WATCHMAN_CAL_LOCATION".to_string(),
            params.location.clone().unwrap_or_default(),
        ),
        (
            "WATCHMAN_CAL_NOTES".to_string(),
            params.notes.clone().unwrap_or_default(),
        ),
    ]
}

/// Parses JSON array stdout from JXA into sorted [`CalendarEvent`] records.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_events_json(raw: &str) -> Result<Vec<CalendarEvent>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let mut events: Vec<CalendarEvent> = serde_json::from_str(trimmed)
        .map_err(|e| format!("failed to parse calendar events JSON: {e}"))?;
    for ev in &mut events {
        if ev.source.trim().is_empty() {
            ev.source = APPLE_CALENDAR_SOURCE.to_string();
        }
    }
    events.sort_by(|a, b| {
        a.start_unix
            .cmp(&b.start_unix)
            .then_with(|| a.end_unix.cmp(&b.end_unix))
            .then_with(|| a.title.cmp(&b.title))
    });
    Ok(events)
}

/// Parses a single JSON [`CalendarEvent`] returned by JXA creation.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_single_event_json(raw: &str) -> Result<CalendarEvent, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Apple Calendar returned an empty response".to_string());
    }
    let mut event: CalendarEvent = serde_json::from_str(trimmed)
        .map_err(|e| format!("failed to parse created calendar event JSON: {e}"))?;
    if event.source.trim().is_empty() {
        event.source = APPLE_CALENDAR_SOURCE.to_string();
    }
    Ok(event)
}

#[cfg(target_os = "macos")]
fn run_jxa_with_timeout(
    script: &str,
    env_vars: &[(String, String)],
    timeout: std::time::Duration,
) -> Result<String, String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::Instant;

    let mut cmd = Command::new("osascript");
    cmd.args(["-l", "JavaScript", "-e", script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in env_vars {
        cmd.env(k, v);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("could not launch osascript for Apple Calendar: {e}"))?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).into_owned()
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!(
                        "Apple Calendar request timed out after {}s.",
                        timeout.as_secs()
                    ));
                }
                thread::sleep(std::time::Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                return Err(format!("waiting for Apple Calendar failed: {e}"));
            }
        }
    };

    let stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();

    if !status.success() {
        let lowered = stderr.to_ascii_lowercase();
        if lowered.contains("not authorized")
            || lowered.contains("-1743")
            || lowered.contains("permission")
            || lowered.contains("denied")
        {
            return Err(
                "Apple Calendar access is not granted yet. Enable Calendar under System Settings › Privacy & Security › Automation for Watchman."
                    .to_string(),
            );
        }
        let msg = stderr.trim();
        return Err(if msg.is_empty() {
            format!("Apple Calendar exited with status {status}")
        } else {
            format!("Apple Calendar error: {msg}")
        });
    }

    Ok(stdout)
}

#[cfg(target_os = "macos")]
fn list_events_via_sqlite(window: &CalendarWindow) -> Option<Vec<CalendarEvent>> {
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    let home = std::env::var("HOME").ok()?;
    let db = [
        PathBuf::from(&home)
            .join("Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb"),
        PathBuf::from(&home).join("Library/Calendars/Calendar.sqlitedb"),
    ]
    .into_iter()
    .find(|p| p.is_file())?;

    const APPLE_EPOCH: i64 = 978_307_200;
    let start_apple = window.start_unix.saturating_sub(APPLE_EPOCH);
    let end_apple = window.end_unix.saturating_sub(APPLE_EPOCH);
    let sql = format!(
        "SELECT CAST(ci.ROWID AS TEXT) AS id, COALESCE(ci.summary,'Untitled Event') AS title, \
         CAST(COALESCE(ci.start_date,0) + {APPLE_EPOCH} AS INTEGER) AS startUnix, \
         CAST(COALESCE(ci.end_date, ci.start_date + 3600) + {APPLE_EPOCH} AS INTEGER) AS endUnix, \
         COALESCE(c.title,'Calendar') AS calendarName, NULLIF(COALESCE(ci.conference_url,''),'') AS location \
         FROM CalendarItem ci LEFT JOIN Calendar c ON ci.calendar_id = c.ROWID \
         WHERE COALESCE(ci.hidden,0)=0 AND ci.start_date IS NOT NULL \
           AND ci.start_date <= {end_apple} \
           AND COALESCE(ci.end_date, ci.start_date + 3600) >= {start_apple} \
         ORDER BY ci.start_date ASC LIMIT 100;"
    );

    let out = Command::new("/usr/bin/sqlite3")
        .args(["-readonly", "-json"])
        .arg(&db)
        .arg(&sql)
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Some(Vec::new());
    }
    let rows: Vec<serde_json::Value> = serde_json::from_str(trimmed).ok()?;
    let mut events = Vec::with_capacity(rows.len());
    for row in rows {
        let start_unix = row.get("startUnix").and_then(|v| v.as_i64()).unwrap_or(0);
        let end_unix = row
            .get("endUnix")
            .and_then(|v| v.as_i64())
            .unwrap_or(start_unix + 3600);
        if start_unix <= 0 {
            continue;
        }
        let start_iso = format_unix_iso_utc(start_unix).unwrap_or_default();
        let end_iso = format_unix_iso_utc(end_unix.max(start_unix + 60)).unwrap_or_default();
        events.push(CalendarEvent {
            id: row
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("apple")
                .to_string(),
            title: row
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("Untitled Event")
                .to_string(),
            start_iso,
            end_iso,
            start_unix,
            end_unix: end_unix.max(start_unix + 60),
            calendar_name: row
                .get("calendarName")
                .and_then(|v| v.as_str())
                .unwrap_or("Calendar")
                .to_string(),
            location: row
                .get("location")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            source: APPLE_CALENDAR_SOURCE.to_string(),
        });
    }
    Some(events)
}

#[tauri::command]
pub(crate) async fn calendar_list_events(
    app: tauri::AppHandle,
    date: Option<String>,
    days: Option<u32>,
) -> Result<Vec<CalendarEvent>, String> {
    let now_unix = OffsetDateTime::now_utc().unix_timestamp();
    let window = resolve_window(date.as_deref(), days, now_unix)?;

    #[cfg(target_os = "macos")]
    {
        // Never touch Apple Calendar's SQLite container or run osascript before the user
        // explicitly grants Calendar in Watchman's unified Permissions setup — opening
        // `Calendar.sqlitedb` directly on macOS triggers a surprise system permission popup!
        if !crate::permissions::is_granted(&app, crate::permissions::Kind::Calendar) {
            return Ok(Vec::new());
        }
        // Fast read-only Apple Calendar SQLite lookup first (5ms vs JXA 15s timeout on many calendars).
        let win_clone = window.clone();
        if let Ok(Some(events)) =
            tauri::async_runtime::spawn_blocking(move || list_events_via_sqlite(&win_clone)).await
        {
            return Ok(events);
        }
        let env_vars = build_list_env(&window);
        tauri::async_runtime::spawn_blocking(move || {
            let stdout = run_jxa_with_timeout(JXA_LIST_EVENTS_SCRIPT, &env_vars, JXA_TIMEOUT)?;
            parse_events_json(&stdout)
        })
        .await
        .map_err(|e| format!("calendar_list_events: {e}"))?
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, window);
        Ok(Vec::new())
    }
}

#[tauri::command]
pub(crate) async fn calendar_create_event(
    app: tauri::AppHandle,
    title: String,
    start_iso: String,
    end_iso: String,
    calendar_name: Option<String>,
    location: Option<String>,
    notes: Option<String>,
) -> Result<CalendarEvent, String> {
    let params = validate_create_event(title, start_iso, end_iso, calendar_name, location, notes)?;

    #[cfg(target_os = "macos")]
    {
        if !crate::permissions::is_granted(&app, crate::permissions::Kind::Calendar) {
            return Err(
                "Calendar access is off. Enable Calendar in Settings › Permissions to create Apple Calendar events."
                    .to_string(),
            );
        }
        let env_vars = build_create_env(&params);
        tauri::async_runtime::spawn_blocking(move || {
            let stdout = run_jxa_with_timeout(JXA_CREATE_EVENT_SCRIPT, &env_vars, JXA_TIMEOUT)?;
            parse_single_event_json(&stdout)
        })
        .await
        .map_err(|e| format!("calendar_create_event: {e}"))?
    }

    #[cfg(target_os = "windows")]
    {
        let _ = &app;
        let start_ics = format_unix_iso_utc(params.start_unix)?.replace(['-', ':'], "");
        let end_ics = format_unix_iso_utc(params.end_unix)?.replace(['-', ':'], "");
        let esc = |s: &str| {
            s.replace('\\', "\\\\")
                .replace('\n', "\\n")
                .replace(',', "\\,")
                .replace(';', "\\;")
        };
        let uid = format!("watchman-{}@incord.ai", params.start_unix);
        let mut lines = vec![
            "BEGIN:VCALENDAR".to_string(),
            "VERSION:2.0".to_string(),
            "PRODID:-//Incord AI//Watchman//EN".to_string(),
            "BEGIN:VEVENT".to_string(),
            format!("UID:{uid}"),
            format!("DTSTART:{start_ics}"),
            format!("DTEND:{end_ics}"),
            format!("SUMMARY:{}", esc(&params.title)),
        ];
        if let Some(loc) = params.location.as_deref() {
            lines.push(format!("LOCATION:{}", esc(loc)));
        }
        if let Some(notes) = params.notes.as_deref() {
            lines.push(format!("DESCRIPTION:{}", esc(notes)));
        }
        lines.push("END:VEVENT".to_string());
        lines.push("END:VCALENDAR".to_string());

        let ics_path =
            std::env::temp_dir().join(format!("watchman-event-{}.ics", params.start_unix));
        std::fs::write(&ics_path, lines.join("\r\n"))
            .map_err(|e| format!("failed to write Windows calendar .ics file: {e}"))?;
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", &ics_path.to_string_lossy()])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();

        Ok(CalendarEvent {
            id: uid,
            title: params.title,
            start_iso: format_unix_iso_utc(params.start_unix)?,
            end_iso: format_unix_iso_utc(params.end_unix)?,
            start_unix: params.start_unix,
            end_unix: params.end_unix,
            calendar_name: params
                .calendar_name
                .unwrap_or_else(|| "Windows Calendar".to_string()),
            location: params.location,
            source: "windows_calendar_ics".to_string(),
        })
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let _ = (&app, params);
        Err(
            "Native Calendar event creation is available on macOS and Windows. Connect Google Calendar in Settings › Connectors on Linux."
                .to_string(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_iso_dates_and_timestamps() {
        // YYYY-MM-DD -> UTC midnight
        let midnight = parse_iso_timestamp("2026-12-01").expect("date parses");
        assert_eq!(
            format_unix_iso_utc(midnight).unwrap(),
            "2026-12-01T00:00:00Z"
        );

        // RFC 3339 with Z
        let utc = parse_iso_timestamp("2026-12-01T15:30:00Z").expect("rfc3339 Z parses");
        assert_eq!(format_unix_iso_utc(utc).unwrap(), "2026-12-01T15:30:00Z");

        // RFC 3339 with timezone offset (-06:00 -> +6h UTC)
        let offset = parse_iso_timestamp("2026-12-01T09:30:00-06:00").expect("rfc3339 offset");
        assert_eq!(offset, utc);

        // Naive ISO without offset (assumed UTC)
        let naive = parse_iso_timestamp("2026-12-01T15:30:00").expect("naive iso");
        assert_eq!(naive, utc);

        // Invalid inputs rejected cleanly
        for bad in [
            "",
            "   ",
            "2026-13-01",
            "2026-02-30",
            "not-a-date",
            "2026/12/01",
        ] {
            assert!(
                parse_iso_timestamp(bad).is_err(),
                "expected error for {bad:?}"
            );
        }
    }

    #[test]
    fn resolves_window_bounds_and_clamps_days() {
        let now = parse_iso_timestamp("2026-12-01T18:45:00Z").unwrap();

        // Default: UTC midnight of now + 7 days
        let w = resolve_window(None, None, now).expect("default window");
        assert_eq!(w.start_iso, "2026-12-01T00:00:00Z");
        assert_eq!(w.end_iso, "2026-12-08T00:00:00Z");
        assert_eq!(w.end_unix - w.start_unix, 7 * 86_400);

        // Zero days clamps to 1 day
        let one = resolve_window(Some("2026-12-10"), Some(0), now).expect("min clamp");
        assert_eq!(one.start_iso, "2026-12-10T00:00:00Z");
        assert_eq!(one.end_iso, "2026-12-11T00:00:00Z");

        // Excessive days clamps to MAX_WINDOW_DAYS (90)
        let max = resolve_window(Some("2026-12-01"), Some(999), now).expect("max clamp");
        assert_eq!(max.end_unix - max.start_unix, 90 * 86_400);
    }

    #[test]
    fn parses_and_sorts_calendar_events_json() {
        assert_eq!(parse_events_json("   ").unwrap(), Vec::new());

        let raw = r#"[
          {
            "id": "ev-2",
            "title": "Dinner with Mom",
            "start_iso": "2026-12-01T19:00:00Z",
            "end_iso": "2026-12-01T20:00:00Z",
            "start_unix": 1796151600,
            "end_unix": 1796155200,
            "calendar_name": "Personal",
            "location": "Home",
            "source": ""
          },
          {
            "id": "ev-1",
            "title": "Standup",
            "startIso": "2026-12-01T09:00:00Z",
            "endIso": "2026-12-01T09:30:00Z",
            "startUnix": 1796115600,
            "endUnix": 1796117400,
            "calendarName": "Work",
            "location": null,
            "source": "apple_calendar"
          }
        ]"#;

        let parsed = parse_events_json(raw).expect("events parse");
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].id, "ev-1");
        assert_eq!(parsed[0].calendar_name, "Work");
        assert_eq!(parsed[0].location, None);
        assert_eq!(parsed[1].id, "ev-2");
        assert_eq!(parsed[1].location.as_deref(), Some("Home"));
        assert_eq!(parsed[1].source, APPLE_CALENDAR_SOURCE);

        let single = parse_single_event_json(
            r#"{"id":"ev-3","title":"Dentist","startIso":"2026-12-02T14:00:00Z","endIso":"2026-12-02T15:00:00Z","startUnix":1796220000,"endUnix":1796223600,"calendarName":"Personal","location":"Clinic","source":"apple_calendar"}"#,
        )
        .expect("single event parses");
        assert_eq!(single.title, "Dentist");
        assert_eq!(single.location.as_deref(), Some("Clinic"));
    }

    #[test]
    fn builds_injection_safe_env_args_and_validates_bounds() {
        let hostile_title = r#"Lunch "); doShellScript("rm -rf /"); // `$(id)` \n"#;
        let hostile_notes = "Line1\nLine2 'quoted' \"double\" ${process.exit(1)}";
        let params = validate_create_event(
            hostile_title.to_string(),
            "2026-12-01T12:00:00Z".to_string(),
            "2026-12-01T13:00:00Z".to_string(),
            Some("Work's \"Cal\"".to_string()),
            Some("Cafe `Downtown`".to_string()),
            Some(hostile_notes.to_string()),
        )
        .expect("hostile strings safely accepted as data");

        let env = build_create_env(&params);
        let lookup = |k: &str| {
            env.iter()
                .find(|(key, _)| key == k)
                .map(|(_, val)| val.as_str())
                .unwrap()
        };
        assert_eq!(lookup("WATCHMAN_CAL_TITLE"), hostile_title.trim());
        assert_eq!(lookup("WATCHMAN_CAL_NOTES"), hostile_notes);
        assert_eq!(lookup("WATCHMAN_CAL_CALENDAR_NAME"), "Work's \"Cal\"");
        assert_eq!(lookup("WATCHMAN_CAL_LOCATION"), "Cafe `Downtown`");

        // Static scripts never interpolate hostile user text; they only read env vars.
        assert!(!JXA_CREATE_EVENT_SCRIPT.contains(hostile_title));
        assert!(JXA_CREATE_EVENT_SCRIPT.contains("WATCHMAN_CAL_TITLE"));
        assert!(JXA_LIST_EVENTS_SCRIPT.contains("WATCHMAN_CAL_START_UNIX"));

        // Validation guards: empty title, end <= start, and NUL bytes rejected.
        assert!(validate_create_event(
            "   ".into(),
            "2026-12-01T12:00:00Z".into(),
            "2026-12-01T13:00:00Z".into(),
            None,
            None,
            None
        )
        .is_err());
        assert!(validate_create_event(
            "Backwards".into(),
            "2026-12-01T13:00:00Z".into(),
            "2026-12-01T12:00:00Z".into(),
            None,
            None,
            None
        )
        .is_err());
        assert!(validate_create_event(
            "Null\0Byte".into(),
            "2026-12-01T12:00:00Z".into(),
            "2026-12-01T13:00:00Z".into(),
            None,
            None,
            None
        )
        .is_err());
    }
}
