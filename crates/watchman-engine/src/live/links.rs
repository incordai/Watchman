//! Room IDs and shareable join links for Watchman Live (`liveLinks.ts` 1:1 port).

#![deny(unsafe_code)]

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::url_encode;

pub const DEFAULT_LIVE_ORIGIN: &str = crate::DEFAULT_LIVE_ORIGIN_URL;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WatchmanLiveMode {
    #[default]
    Uma,
    Team,
}

impl WatchmanLiveMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Uma => "uma",
            Self::Team => "team",
        }
    }
}

fn live_origin_file() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    Some(home.join(".incord").join("watchman-live-origin.txt"))
}

/// Reads the configured Watchman Live origin (defaults to `https://live.incord.ai`).
pub fn get_watchman_live_origin() -> String {
    if let Some(p) = live_origin_file()
        && let Ok(raw) = fs::read_to_string(p)
    {
        let clean = raw.trim().trim_end_matches('/');
        if clean.starts_with("http://") || clean.starts_with("https://") {
            return clean.to_string();
        }
    }
    if let Ok(env_val) = std::env::var("WATCHMAN_LIVE_URL") {
        let clean = env_val.trim().trim_end_matches('/');
        if clean.starts_with("http://") || clean.starts_with("https://") {
            return clean.to_string();
        }
    }
    DEFAULT_LIVE_ORIGIN.to_string()
}

/// Persists a custom Watchman Live relay/web origin (empty resets to default).
pub fn set_watchman_live_origin(origin: &str) -> Result<(), String> {
    let Some(p) = live_origin_file() else {
        return Err("Cannot resolve home directory.".into());
    };
    let clean = origin.trim().trim_end_matches('/');
    if clean.is_empty() {
        let _ = fs::remove_file(p);
        return Ok(());
    }
    if !(clean.starts_with("http://") || clean.starts_with("https://")) {
        return Err("Watchman Live origin must start with http:// or https://".into());
    }
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(p, clean).map_err(|e| e.to_string())
}

/// Normalizes a team ID or session ID into a URL-safe MoQ room slug.
pub fn sanitize_live_room_slug(raw: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 64 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn team_live_room_id(team_id: &str) -> String {
    format!("team-{}", sanitize_live_room_slug(team_id, "local"))
}

pub fn team_live_share_url(team_id: &str, origin: Option<&str>) -> String {
    let base = origin
        .map(|s| s.trim_end_matches('/').to_string())
        .unwrap_or_else(get_watchman_live_origin);
    let slug = sanitize_live_room_slug(team_id, "local");
    format!("{base}/team/{}", url_encode(&slug))
}

pub fn uma_live_room_id(chat_id: Option<&str>) -> String {
    format!(
        "uma-{}",
        sanitize_live_room_slug(chat_id.unwrap_or("personal"), "personal")
    )
}

pub fn uma_live_share_url(room_id: &str, origin: Option<&str>) -> String {
    let base = origin
        .map(|s| s.trim_end_matches('/').to_string())
        .unwrap_or_else(get_watchman_live_origin);
    let stripped = room_id
        .strip_prefix("uma-")
        .or_else(|| room_id.strip_prefix("UMA-"))
        .unwrap_or(room_id);
    let slug = sanitize_live_room_slug(stripped, "meeting");
    format!("{base}/uma/{}", url_encode(&slug))
}

/// Resolves the canonical MoQ room name shared by Watchman Desktop and `https://live.incord.ai`.
pub fn resolve_moq_room_name(mode: WatchmanLiveMode, room_id: &str) -> String {
    match mode {
        WatchmanLiveMode::Uma => {
            let stripped = room_id
                .strip_prefix("uma-")
                .or_else(|| room_id.strip_prefix("UMA-"))
                .unwrap_or(room_id);
            format!("uma-{}", sanitize_live_room_slug(stripped, "meeting"))
        }
        WatchmanLiveMode::Team => {
            let stripped = room_id
                .strip_prefix("team-")
                .or_else(|| room_id.strip_prefix("TEAM-"))
                .unwrap_or(room_id);
            format!("team-{}", sanitize_live_room_slug(stripped, "local"))
        }
    }
}

/// Parses a Watchman Live share URL back into `(mode, room_slug)`.
pub fn parse_live_share_url(raw: &str) -> Option<(WatchmanLiveMode, String)> {
    let trimmed = raw.trim();
    let after_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))?;
    let slash = after_scheme.find('/')?;
    let path_and_query = &after_scheme[slash..];
    let (path, query) = path_and_query
        .split_once('?')
        .unwrap_or((path_and_query, ""));
    let clean_path = path.trim_end_matches('/');
    if let Some(rest) = clean_path.strip_prefix("/team/") {
        let slug = sanitize_live_room_slug(rest, "");
        return (!slug.is_empty()).then_some((WatchmanLiveMode::Team, slug));
    }
    if clean_path == "/uma" {
        return Some((WatchmanLiveMode::Uma, "personal".into()));
    }
    if let Some(rest) = clean_path.strip_prefix("/uma/") {
        let slug = sanitize_live_room_slug(rest, "personal");
        return Some((WatchmanLiveMode::Uma, slug));
    }
    if let Some(rest) = clean_path.strip_prefix("/@") {
        let slug = sanitize_live_room_slug(rest, "");
        if slug.is_empty() {
            return None;
        }
        let mode = if query.contains("mode=uma") {
            WatchmanLiveMode::Uma
        } else {
            WatchmanLiveMode::Team
        };
        return Some((mode, slug));
    }
    None
}
