//! Exact 1:1 Rust port of Watchman's real AI provider usage & credit fetchers:
//! - Claude OAuth (`~/.claude/.credentials.json` -> `GET https://api.anthropic.com/api/oauth/usage`)
//! - Antigravity (`agy -p /quota` tab-separated model groups: `100 - remaining%`)
//! - Codex (`codex app-server` JSON-RPC `initialize` -> `initialized` -> `account/rateLimits/read`)
//! - OpenCode Go (`~/.config/opencode/opencode.json` -> `GET https://opencode.ai/zen/go/v1/usage`)
//! - Incord & API Credits (`inmem :9180` -> `/v1/memory/settings/llm` & `/v1/memory/agents/incode/credits`)
//!
//! Zero mock data: every percentage and balance comes live from the real CLI or API.

// Import OnceLock for caching the host's local UTC offset once per process.
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::read_owner_token;

const CLAUDE_OAUTH_USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
const CLAUDE_OAUTH_BETA: &str = "oauth-2025-04-20";
const CLAUDE_USER_AGENT: &str = "claude-code/2.1.0";
const OPENCODE_GO_USAGE_URL: &str = "https://opencode.ai/zen/go/v1/usage";

#[derive(Clone, Debug, PartialEq)]
pub struct UsageWindow {
    pub label: String,
    pub used_percent: u8,
    pub resets_at: Option<String>,
}

impl UsageWindow {
    /// Parses `resets_at` (ISO-8601/RFC3339 or Unix epoch seconds/ms) to Unix milliseconds.
    pub fn resets_at_ms(&self) -> Option<i64> {
        self.resets_at.as_deref().and_then(parse_reset_timestamp_ms)
    }

    /// Compact remaining duration (e.g. `"47m"`, `"3h 54m"`, `"6d 7h"`, `"now"`), or `None` if unknown.
    pub fn reset_duration_label(&self, now: i64) -> Option<String> {
        let target_ms = self.resets_at_ms()?;
        Some(format_reset_duration_ms(target_ms - now))
    }

    /// Full human countdown (e.g. `"Resets in 3h 54m"`, `"Resets now"`, or fallback `"5h window"`).
    pub fn reset_countdown_label(&self, now: i64) -> String {
        match self.resets_at_ms() {
            Some(target_ms) => format_reset_countdown_ms(target_ms - now),
            None => format!("{} window", self.label),
        }
    }

    /// Compact chip suffix (`rateLimits.ts` `formatRateLimitWindowChipLabel`):
    /// prefers remaining time when `resets_at` is known, else falls back to `"5h"` / `"7d"` / `"30d"`.
    pub fn chip_label(&self, now: i64) -> String {
        self.reset_duration_label(now)
            .unwrap_or_else(|| self.label.clone())
    }
}

/// Returns the host's local UTC offset in seconds (cached once per process; pure safe Rust).
/// Topic: message timestamps
fn local_utc_offset_secs() -> i64 {
    static OFFSET: OnceLock<i64> = OnceLock::new();
    *OFFSET.get_or_init(|| {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut cmd = Command::new("powershell.exe");
            cmd.args([
                "-NoProfile",
                "-Command",
                "[int][System.TimeZoneInfo]::Local.GetUtcOffset([DateTime]::UtcNow).TotalSeconds",
            ])
            .creation_flags(0x0800_0000)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
            if let Ok(out) = cmd.output()
                && let Ok(s) = String::from_utf8(out.stdout)
                && let Ok(v) = s.trim().parse::<i64>()
            {
                return v;
            }
            0
        }
        #[cfg(not(windows))]
        {
            if let Ok(out) = Command::new("date")
                .arg("+%z")
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .output()
                && let Ok(s) = String::from_utf8(out.stdout)
            {
                let t = s.trim();
                if t.len() == 5 {
                    let sign = if t.starts_with('-') { -1 } else { 1 };
                    if let (Ok(hh), Ok(mm)) = (t[1..3].parse::<i64>(), t[3..5].parse::<i64>()) {
                        return sign * (hh * 3600 + mm * 60);
                    }
                }
            }
            0
        }
    })
}

/// Formats a Unix epoch timestamp (seconds) with a given UTC offset into a human-readable
/// local date & time label (e.g. `"Dec 29, 2:43 PM"`). Pure Howard Hinnant civil-date math.
/// Topic: message timestamps
pub fn format_local_datetime_with_offset(unix_secs: i64, offset_secs: i64) -> String {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let local = unix_secs.saturating_add(offset_secs);
    let days = local.div_euclid(86_400);
    let secs_of_day = local.rem_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month_idx = (if mp < 10 { mp + 3 } else { mp - 9 }).saturating_sub(1) as usize;
    let month = MONTHS.get(month_idx).copied().unwrap_or("Jan");

    let hour24 = (secs_of_day / 3_600) as u32;
    let minute = ((secs_of_day % 3_600) / 60) as u32;
    let (ampm, hour12) = match hour24 {
        0 => ("AM", 12),
        1..=11 => ("AM", hour24),
        12 => ("PM", 12),
        _ => ("PM", hour24 - 12),
    };
    format!("{month} {day}, {hour12}:{minute:02} {ampm}")
}

/// Formats a Unix epoch timestamp (seconds) into the user's local date & time (`"Dec 29, 2:43 PM"`).
/// Topic: message timestamps
pub fn format_local_datetime_from_unix(unix_secs: i64) -> String {
    if unix_secs <= 0 {
        return String::new();
    }
    format_local_datetime_with_offset(unix_secs, local_utc_offset_secs())
}

/// Returns the current local date & time string (e.g. `"Dec 29, 2:43 PM"`) for per-message timestamps.
/// Topic: message timestamps
pub fn format_local_datetime_now() -> String {
    let now_secs = current_unix_ms() / 1000;
    format_local_datetime_with_offset(now_secs, local_utc_offset_secs())
}

/// Formats a turn elapsed duration cleanly (`"14.2s"`, `"1m 12s"`, `"1h 4m"`).
/// Topic: message timestamps
pub fn format_elapsed_duration(secs: f32) -> String {
    if !secs.is_finite() || secs < 0.0 {
        return "0.0s".into();
    }
    if secs < 60.0 {
        format!("{secs:.1}s")
    } else {
        let total = secs.round() as u64;
        let mins = total / 60;
        let rem_s = total % 60;
        if mins < 60 {
            format!("{mins}m {rem_s}s")
        } else {
            let hrs = mins / 60;
            let rem_m = mins % 60;
            format!("{hrs}h {rem_m}m")
        }
    }
}

/// Exact Unix epoch ms parser matching Watchman's `parseResetTimestamp` (`rateLimits.ts`):
/// supports Unix seconds, Unix milliseconds, and ISO-8601 / RFC3339 strings with optional
/// fractional seconds and timezone offsets (`Z`, `+05:30`, `-04:00`, `UTC`).
pub fn parse_reset_timestamp_ms(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    // 1. Numeric epoch seconds or milliseconds
    if let Ok(num) = s.parse::<f64>()
        && num.is_finite()
        && num > 0.0
    {
        return Some(if num > 10_000_000_000.0 {
            num.round() as i64
        } else {
            (num * 1000.0).round() as i64
        });
    }
    // 2. ISO-8601 / RFC3339: YYYY-MM-DD[T| ]HH:MM[:SS[.fff]][Z|+HH:MM|-HH:MM| UTC]
    let bytes = s.as_bytes();
    if bytes.len() < 16 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let sep = bytes[10];
    if sep != b'T' && sep != b't' && sep != b' ' {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: u32 = s.get(5..7)?.parse().ok()?;
    let day: u32 = s.get(8..10)?.parse().ok()?;
    if bytes[13] != b':' {
        return None;
    }
    let hour: i64 = s.get(11..13)?.parse().ok()?;
    let minute: i64 = s.get(14..16)?.parse().ok()?;
    let mut idx = 16usize;
    let mut second: i64 = 0;
    let mut millis: i64 = 0;
    if bytes.get(idx) == Some(&b':') {
        second = s.get(idx + 1..idx + 3)?.parse().ok()?;
        idx += 3;
        if bytes.get(idx) == Some(&b'.') {
            idx += 1;
            let frac_start = idx;
            while idx < bytes.len() && bytes[idx].is_ascii_digit() {
                idx += 1;
            }
            let frac = &s[frac_start..idx];
            if !frac.is_empty() {
                let mut padded = frac.chars().take(3).collect::<String>();
                while padded.len() < 3 {
                    padded.push('0');
                }
                millis = padded.parse::<i64>().unwrap_or(0);
            }
        }
    }
    let tz = s.get(idx..).unwrap_or("").trim();
    let offset_secs: i64 = if tz.is_empty()
        || tz.eq_ignore_ascii_case("z")
        || tz.eq_ignore_ascii_case("utc")
    {
        0
    } else {
        let rest = tz.strip_prefix('+').or_else(|| tz.strip_prefix('-'))?;
        let sign = if tz.starts_with('-') { -1 } else { 1 };
        let (oh, om) = if let Some((h, m)) = rest.split_once(':') {
            (h.parse::<i64>().ok()?, m.parse::<i64>().ok()?)
        } else if rest.len() == 4 {
            (
                rest.get(0..2)?.parse::<i64>().ok()?,
                rest.get(2..4)?.parse::<i64>().ok()?,
            )
        } else if rest.len() == 2 {
            (rest.parse::<i64>().ok()?, 0)
        } else {
            return None;
        };
        sign * (oh * 3600 + om * 60)
    };

    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let secs = days * 86_400 + hour * 3_600 + minute * 60 + second - offset_secs;
    Some(secs * 1000 + millis)
}

/// Howard Hinnant's exact civil-date to Unix epoch days formula (proleptic Gregorian calendar).
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let m = month as i64;
    let d = day as i64;
    let y = year - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Compact remaining duration matching `formatResetDuration` (`rateLimits.ts`):
/// `"47m"`, `"3h 54m"`, `"6d 7h"`, or `"now"` once elapsed.
pub fn format_reset_duration_ms(ms: i64) -> String {
    if ms <= 0 {
        return "now".into();
    }
    let total_mins = ms / 60_000;
    if total_mins < 60 {
        return format!("{total_mins}m");
    }
    let hours = total_mins / 60;
    let mins = total_mins % 60;
    if hours >= 24 {
        let days = hours / 24;
        let rem_hours = hours % 24;
        if rem_hours > 0 {
            format!("{days}d {rem_hours}h")
        } else {
            format!("{days}d")
        }
    } else if mins > 0 {
        format!("{hours}h {mins}m")
    } else {
        format!("{hours}h")
    }
}

/// Exact `formatResetCountdown` (`rateLimits.ts`): `"Resets now"` or `"Resets in 3h 54m"`.
pub fn format_reset_countdown_ms(ms: i64) -> String {
    let dur = format_reset_duration_ms(ms);
    if dur == "now" {
        "Resets now".into()
    } else {
        format!("Resets in {dur}")
    }
}

/// Current Unix epoch time in milliseconds (used to compute live reset countdowns).
pub fn current_unix_ms() -> i64 {
    now_ms()
}

#[derive(Clone, Debug, PartialEq)]
pub struct UsageGroup {
    pub label: String,
    pub session: Option<UsageWindow>,
    pub weekly: Option<UsageWindow>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProviderUsageItem {
    pub provider: String,
    pub label: String,
    pub status: String,
    pub session: Option<UsageWindow>,
    pub weekly: Option<UsageWindow>,
    pub monthly: Option<UsageWindow>,
    pub groups: Vec<UsageGroup>,
    pub error: Option<String>,
}

impl ProviderUsageItem {
    pub fn tightest_percent(&self) -> Option<u8> {
        [&self.session, &self.weekly, &self.monthly]
            .into_iter()
            .flatten()
            .map(|w| w.used_percent)
            .max()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ApiCreditItem {
    pub title: String,
    pub route: String,
    pub left_usd: Option<f64>,
    pub spent_usd: Option<f64>,
    pub limited: bool,
    pub connected: bool,
    pub error: Option<String>,
}

impl ApiCreditItem {
    pub fn display_value(&self) -> String {
        if self.error.is_some() {
            return "?".into();
        }
        if let Some(spent) = self.spent_usd {
            return format!("${spent:.2} mo");
        }
        if let Some(left) = self.left_usd {
            return format!("${left:.2}");
        }
        if self.connected && !self.limited {
            return "Active".into();
        }
        if !self.limited {
            return "No limit".into();
        }
        "?".into()
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct FooterUsageSnapshot {
    pub providers: Vec<ProviderUsageItem>,
    pub incord_balance_usd: Option<f64>,
    pub api_credits: Vec<ApiCreditItem>,
}

impl FooterUsageSnapshot {
    /// Tightest usage percentage across all connected CLIs (exact `IncodeUsageChip::tightestUsage`).
    pub fn tightest_cli(&self) -> Option<(&ProviderUsageItem, u8)> {
        let mut best: Option<(&ProviderUsageItem, u8)> = None;
        for p in &self.providers {
            if let Some(pct) = p.tightest_percent()
                && best.is_none_or(|(_, b)| pct > b)
            {
                best = Some((p, pct));
            }
        }
        best
    }
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

fn parse_pct(val: &Value) -> Option<u8> {
    let raw = val
        .get("utilization")
        .or_else(|| val.get("percent"))
        .or_else(|| val.get("usedPercent"))
        .or_else(|| val.get("used_percent"))?;
    let f = raw.as_f64()?;
    if !f.is_finite() {
        return None;
    }
    Some(f.round().clamp(0.0, 100.0) as u8)
}

fn parse_window(val: Option<&Value>, label: &str) -> Option<UsageWindow> {
    let obj = val?.as_object()?;
    let used_percent = parse_pct(&Value::Object(obj.clone()))?;
    let resets_at = obj
        .get("resets_at")
        .or_else(|| obj.get("resetsAt"))
        .and_then(|v| {
            v.as_str()
                .map(String::from)
                .or_else(|| v.as_i64().map(|n| n.to_string()))
                .or_else(|| v.as_f64().filter(|f| f.is_finite()).map(|n| format!("{n:.0}")))
        });
    Some(UsageWindow {
        label: label.to_string(),
        used_percent,
        resets_at,
    })
}

/// Exact port of `parseAntigravityQuota` (`rateLimits.ts:350`) for `agy -p /quota`.
pub fn parse_antigravity_quota(text: &str) -> Option<ProviderUsageItem> {
    let mut groups: Vec<UsageGroup> = Vec::new();
    for line in text.lines() {
        let cells: Vec<&str> = line.split('\t').map(str::trim).collect();
        if cells.len() < 3 {
            continue;
        }
        let label = cells[0];
        let name_low = cells[1].to_ascii_lowercase();
        let is_five_hour = name_low.contains("five hour");
        let is_weekly = name_low.contains("weekly");
        if label.is_empty() || (!is_five_hour && !is_weekly) {
            continue;
        }
        let left_str = cells[2].trim_end_matches('%').trim();
        let Ok(left) = left_str.parse::<f64>() else {
            continue;
        };
        if !left.is_finite() {
            continue;
        }
        let used = (100.0 - left).round().clamp(0.0, 100.0) as u8;
        let resets_at = cells
            .get(3)
            .copied()
            .filter(|s| !s.is_empty())
            .map(String::from);
        let win = UsageWindow {
            label: if is_five_hour { "5h".into() } else { "7d".into() },
            used_percent: used,
            resets_at,
        };
        if let Some(existing) = groups.iter_mut().find(|g| g.label == label) {
            if is_five_hour {
                existing.session = Some(win);
            } else {
                existing.weekly = Some(win);
            }
        } else {
            groups.push(UsageGroup {
                label: label.to_string(),
                session: is_five_hour.then_some(win.clone()),
                weekly: is_weekly.then_some(win),
            });
        }
    }

    if groups.is_empty() {
        return None;
    }

    // Tightest group determines top-level 5h & 7d windows (exact `tightestGroup`)
    let tightest = groups
        .iter()
        .max_by_key(|g| {
            let s = g.session.as_ref().map(|w| w.used_percent).unwrap_or(0);
            let w = g.weekly.as_ref().map(|w| w.used_percent).unwrap_or(0);
            s.max(w)
        })
        .cloned();

    let (session, weekly) = match tightest {
        Some(g) => (g.session, g.weekly),
        None => (None, None),
    };

    Some(ProviderUsageItem {
        provider: "antigravity".into(),
        label: "Antigravity".into(),
        status: "ok".into(),
        session,
        weekly,
        monthly: None,
        groups,
        error: None,
    })
}

fn find_agy_binary() -> Option<PathBuf> {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let p = PathBuf::from(local).join("agy").join("bin").join("agy.EXE");
        if p.is_file() {
            return Some(p);
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in ["agy.exe", "agy.EXE", "agy"] {
                let p = dir.join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

pub fn fetch_antigravity_usage_for(profile_home: Option<&Path>) -> Option<ProviderUsageItem> {
    let bin = find_agy_binary()?;
    let mut cmd = Command::new(bin);
    cmd.args(["-p", "/quota"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = profile_home {
        cmd.env("HOME", dir)
            .env("USERPROFILE", dir)
            .env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1");
    }
    hide_window(&mut cmd);
    let out = cmd.output().ok()?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    parse_antigravity_quota(&combined)
}

/// Exact port of Watchman's `parseAgyModels` (`antigravityText.ts:199`):
/// parses `id<TAB>name` lines (skipping progress text like `"Fetching..."`) and collapses
/// `(Low|Medium|High|XHigh|Max)` effort variants into single clean rows.
pub fn parse_antigravity_models(stdout: &str) -> Vec<crate::AgentModelInfo> {
    let mut raw: Vec<crate::AgentModelInfo> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for line in stdout.lines() {
        let mut parts = line.split('\t').map(str::trim);
        let (Some(id), Some(label)) = (parts.next(), parts.next()) else {
            continue;
        };
        if id.is_empty() || label.is_empty() || id.len() > 64 {
            continue;
        }
        let valid_id = id
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphanumeric())
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
        if !valid_id || !seen.insert(id.to_string()) {
            continue;
        }
        raw.push(crate::AgentModelInfo {
            value: id.to_string(),
            label: label.to_string(),
            effort_variants: Vec::new(),
            supported_efforts: Vec::new(),
            supports_fast: false,
        });
    }
    crate::collapse_effort_model_variants(raw)
}

/// Runs `agy models` scoped to `profile_home` (or the default host account when `None`) so
/// every Antigravity account displays its own real models (including Claude Sonnet & GPT models).
pub fn fetch_antigravity_models_for(profile_home: Option<&Path>) -> Option<Vec<crate::AgentModelInfo>> {
    let bin = find_agy_binary()?;
    let mut cmd = Command::new(bin);
    cmd.arg("models")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = profile_home {
        cmd.env("HOME", dir)
            .env("USERPROFILE", dir)
            .env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "1");
    }
    hide_window(&mut cmd);
    let out = cmd.output().ok()?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let models = parse_antigravity_models(&combined);
    (!models.is_empty()).then_some(models)
}

fn fetch_antigravity_usage() -> Option<ProviderUsageItem> {
    fetch_antigravity_usage_for(None)
}

/// Exact port of `parseCodexRateLimits` (`rateLimits.ts:430`) for `codex app-server`.
pub fn parse_codex_rate_limits(result: &Value) -> Option<ProviderUsageItem> {
    let wrapper = result.get("rateLimits").unwrap_or(result);
    let primary = wrapper.get("primary");
    let secondary = wrapper.get("secondary");

    let mut session = None;
    let mut weekly = None;
    let mut monthly = None;

    for raw in [primary, secondary].into_iter().flatten() {
        let Some(used) = parse_pct(raw) else { continue };
        let mins = raw
            .get("windowDurationMins")
            .or_else(|| raw.get("window_duration_mins"))
            .and_then(Value::as_u64);
        let resets_at = raw
            .get("resetsAt")
            .or_else(|| raw.get("resets_at"))
            .and_then(|v| {
                v.as_str()
                    .map(String::from)
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
                    .or_else(|| v.as_f64().filter(|f| f.is_finite()).map(|n| format!("{n:.0}")))
            });
        match mins {
            Some(m) if m <= 600 => {
                session = Some(UsageWindow {
                    label: "5h".into(),
                    used_percent: used,
                    resets_at,
                });
            }
            Some(m) if m <= 12_000 => {
                weekly = Some(UsageWindow {
                    label: "7d".into(),
                    used_percent: used,
                    resets_at,
                });
            }
            Some(_) => {
                monthly = Some(UsageWindow {
                    label: "30d".into(),
                    used_percent: used,
                    resets_at,
                });
            }
            None => {
                if session.is_none() {
                    session = Some(UsageWindow {
                        label: "5h".into(),
                        used_percent: used,
                        resets_at,
                    });
                } else {
                    weekly = Some(UsageWindow {
                        label: "7d".into(),
                        used_percent: used,
                        resets_at,
                    });
                }
            }
        }
    }

    if session.is_none() && weekly.is_none() && monthly.is_none() {
        return None;
    }

    Some(ProviderUsageItem {
        provider: "codex".into(),
        label: "Codex".into(),
        status: "ok".into(),
        session,
        weekly,
        monthly,
        groups: Vec::new(),
        error: None,
    })
}

fn find_codex_binary() -> Option<PathBuf> {
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for name in ["codex.exe", "codex.cmd", "codex"] {
                let p = dir.join(name);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    #[cfg(windows)]
    if let Some(home) = home_dir() {
        for name in ["codex.exe", "codex.cmd"] {
            let p = home.join("AppData").join("Roaming").join("npm").join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

/// Fetches real live Codex rate limits via `codex app-server` JSON-RPC handshake:
/// sends `initialize` (`id: 1`), WAITS for `id: 1` ack while keeping stdin open,
/// then sends `initialized` + `account/rateLimits/read` (`id: 2`).
pub fn fetch_codex_usage_for(codex_home: Option<&Path>) -> Option<ProviderUsageItem> {
    let bin = find_codex_binary()?;
    let mut cmd = if bin
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
    {
        let mut c = Command::new("cmd.exe");
        c.args(["/C", &bin.to_string_lossy(), "app-server"]);
        c
    } else {
        let mut c = Command::new(bin);
        c.arg("app-server");
        c
    };
    if let Some(dir) = codex_home {
        cmd.env("CODEX_HOME", dir)
            .env_remove("OPENAI_API_KEY")
            .env_remove("CODEX_API_KEY")
            .env_remove("CODEX_ACCESS_TOKEN");
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_window(&mut cmd);

    let mut child = cmd.spawn().ok()?;
    let mut stdin = child.stdin.take()?;
    let stdout = child.stdout.take()?;

    let (tx, rx) = std::sync::mpsc::channel::<Value>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<Value>(&line)
                && tx.send(v).is_err()
            {
                break;
            }
        }
    });

    let wait_for_id = |target_id: i64, timeout: Duration| -> Option<Value> {
        let deadline = Instant::now() + timeout;
        loop {
            let left = deadline.checked_duration_since(Instant::now())?;
            let msg = rx.recv_timeout(left).ok()?;
            if msg.get("id").and_then(Value::as_i64) == Some(target_id) {
                return Some(msg);
            }
        }
    };

    let init_req = json!({
        "id": 1,
        "method": "initialize",
        "params": {
            "clientInfo": { "name": "watchman", "title": "Watchman", "version": "0.1.0" },
            "capabilities": { "experimentalApi": true }
        }
    });
    let _ = writeln!(stdin, "{init_req}");
    let _ = stdin.flush();

    let parsed = if wait_for_id(1, Duration::from_secs(6)).is_some() {
        let init_notif = json!({ "method": "initialized" });
        let read_req = json!({ "id": 2, "method": "account/rateLimits/read", "params": {} });
        let _ = writeln!(stdin, "{init_notif}");
        let _ = writeln!(stdin, "{read_req}");
        let _ = stdin.flush();

        wait_for_id(2, Duration::from_secs(8))
            .and_then(|msg| msg.get("result").cloned())
            .and_then(|res| parse_codex_rate_limits(&res))
    } else {
        None
    };

    drop(stdin);
    let _ = child.kill();
    let _ = child.wait();
    parsed
}

fn fetch_codex_usage() -> Option<ProviderUsageItem> {
    fetch_codex_usage_for(None)
}

pub fn fetch_claude_usage_for(
    client: &ureq::Agent,
    config_dir: Option<&Path>,
) -> Option<ProviderUsageItem> {
    let cred_path = match config_dir {
        Some(dir) => dir.join(".credentials.json"),
        None => {
            let home = home_dir()?;
            std::env::var_os("CLAUDE_CONFIG_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".claude"))
                .join(".credentials.json")
        }
    };
    let raw = fs::read_to_string(cred_path).ok()?;
    let blob: Value = serde_json::from_str(raw.trim()).ok()?;
    let oauth = blob.get("claudeAiOauth").unwrap_or(&blob);
    let token = oauth
        .get("accessToken")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let expires_at = oauth.get("expiresAt").and_then(Value::as_i64);
    if expires_at.is_some_and(|exp| now_ms() >= exp) {
        return Some(ProviderUsageItem {
            provider: "claude".into(),
            label: "Claude".into(),
            status: "error".into(),
            session: None,
            weekly: None,
            monthly: None,
            groups: Vec::new(),
            error: Some("Claude sign-in expired".into()),
        });
    }

    let resp = client
        .get(CLAUDE_OAUTH_USAGE_URL)
        .header("Authorization", &format!("Bearer {token}"))
        .header("anthropic-beta", CLAUDE_OAUTH_BETA)
        .header("User-Agent", CLAUDE_USER_AGENT)
        .call();

    match resp {
        Ok(mut r) => {
            let code = r.status().as_u16();
            if !(200..300).contains(&code) {
                return Some(ProviderUsageItem {
                    provider: "claude".into(),
                    label: "Claude".into(),
                    status: "error".into(),
                    session: None,
                    weekly: None,
                    monthly: None,
                    groups: Vec::new(),
                    error: Some(format!("HTTP {code}")),
                });
            }
            let body: Value = r.body_mut().read_json().ok()?;
            Some(ProviderUsageItem {
                provider: "claude".into(),
                label: "Claude".into(),
                status: "ok".into(),
                session: parse_window(body.get("five_hour"), "5h"),
                weekly: parse_window(body.get("seven_day"), "7d"),
                monthly: None,
                groups: Vec::new(),
                error: None,
            })
        }
        Err(e) => Some(ProviderUsageItem {
            provider: "claude".into(),
            label: "Claude".into(),
            status: "error".into(),
            session: None,
            weekly: None,
            monthly: None,
            groups: Vec::new(),
            error: Some(e.to_string()),
        }),
    }
}

fn fetch_opencode_go_usage(client: &ureq::Agent) -> Option<ProviderUsageItem> {
    let home = home_dir()?;
    let cfg_path = home.join(".config").join("opencode").join("opencode.json");
    let raw = fs::read_to_string(cfg_path).ok()?;
    let val: Value = serde_json::from_str(raw.trim()).ok()?;
    let key = val
        .get("provider")
        .and_then(|p| p.get("opencode-go").or_else(|| p.get("opencode")))
        .and_then(|g| g.get("options"))
        .and_then(|o| o.get("apiKey"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;

    let mut resp = client
        .get(OPENCODE_GO_USAGE_URL)
        .header("Authorization", &format!("Bearer {key}"))
        .call()
        .ok()?;
    if resp.status().as_u16() >= 300 {
        return None;
    }
    let body: Value = resp.body_mut().read_json().ok()?;
    let usage = body.get("usage").unwrap_or(&body);
    let session = parse_window(usage.get("rolling"), "5h");
    let weekly = parse_window(usage.get("weekly"), "7d");
    let monthly = parse_window(usage.get("monthly"), "30d");
    if session.is_none() && weekly.is_none() && monthly.is_none() {
        return None;
    }
    Some(ProviderUsageItem {
        provider: "opencode".into(),
        label: "OpenCode".into(),
        status: "ok".into(),
        session,
        weekly,
        monthly,
        groups: Vec::new(),
        error: None,
    })
}

fn fetch_inmem_credits(
    client: &ureq::Agent,
    token: Option<&str>,
) -> (Option<f64>, Vec<ApiCreditItem>) {
    let mut incord_balance_usd = None;
    let mut api_credits = Vec::new();

    let mut req = client.get(&crate::engine_api::settings::llm());
    if let Some(tok) = token {
        req = req.header("Authorization", &format!("Bearer {tok}"));
    }
    if let Ok(mut resp) = req.call()
        && resp.status().as_u16() < 400
        && let Ok(v) = resp.body_mut().read_json::<Value>()
    {
        incord_balance_usd = v.get("balance_usd").and_then(Value::as_f64);
    }

    let mut req2 = client.get(&crate::engine_api::settings::api_credits());
    if let Some(tok) = token {
        req2 = req2.header("Authorization", &format!("Bearer {tok}"));
    }
    if let Ok(mut resp) = req2.call()
        && resp.status().as_u16() < 400
        && let Ok(v) = resp.body_mut().read_json::<Value>()
        && let Some(arr) = v.get("sources").and_then(Value::as_array)
    {
        for item in arr {
            let title = item
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if title.is_empty() {
                continue;
            }
            let route = item
                .get("route")
                .and_then(Value::as_str)
                .unwrap_or(&title)
                .to_string();
            api_credits.push(ApiCreditItem {
                title,
                route,
                left_usd: item.get("left").and_then(Value::as_f64),
                spent_usd: item.get("spent").and_then(Value::as_f64),
                limited: item.get("limited").and_then(Value::as_bool).unwrap_or(true),
                connected: item.get("connected").and_then(Value::as_bool).unwrap_or(false),
                error: item.get("error").and_then(Value::as_str).map(String::from),
            });
        }
    }

    (incord_balance_usd, api_credits)
}

/// Poll ALL real live provider usage % (Claude, Codex, Antigravity, OpenCode) + API credits
/// concurrently off the UI thread.
pub fn poll_footer_usage() -> FooterUsageSnapshot {
    let t_claude = std::thread::spawn(|| {
        let client: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(5)))
            .http_status_as_error(false)
            .build()
            .into();
        fetch_claude_usage_for(&client, None)
    });
    let t_codex = std::thread::spawn(fetch_codex_usage);
    let t_agy = std::thread::spawn(fetch_antigravity_usage);
    let t_oc = std::thread::spawn(|| {
        let client: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(5)))
            .http_status_as_error(false)
            .build()
            .into();
        fetch_opencode_go_usage(&client)
    });
    let t_credits = std::thread::spawn(|| {
        let client: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(4)))
            .http_status_as_error(false)
            .build()
            .into();
        let tok = read_owner_token();
        fetch_inmem_credits(&client, tok.as_deref())
    });

    let mut providers = Vec::new();
    for handle in [t_claude, t_codex, t_agy, t_oc] {
        if let Ok(Some(item)) = handle.join() {
            providers.push(item);
        }
    }
    let (incord_balance_usd, api_credits) = t_credits.join().unwrap_or((None, Vec::new()));

    FooterUsageSnapshot {
        providers,
        incord_balance_usd,
        api_credits,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_real_antigravity_quota_output() {
        let raw = "\
Gemini Models\tWeekly Limit Remaining\t62%\t2026-12-20T19:05:24Z
Gemini Models\tFive Hour Limit Remaining\t76%\t2026-12-19T05:29:33Z
Claude and GPT models\tWeekly Limit Remaining\t100%\t
Claude and GPT models\tFive Hour Limit Remaining\t100%\t
";
        let parsed = parse_antigravity_quota(raw).expect("antigravity quota");
        assert_eq!(parsed.provider, "antigravity");
        assert_eq!(parsed.groups.len(), 2);
        assert_eq!(parsed.session.as_ref().unwrap().used_percent, 24);
        assert_eq!(parsed.weekly.as_ref().unwrap().used_percent, 38);
        assert_eq!(parsed.tightest_percent(), Some(38));
    }

    #[test]
    fn parses_codex_rate_limits_json() {
        let v = json!({
            "rateLimits": {
                "primary": { "usedPercent": 15, "windowDurationMins": 300, "resetsAt": 1797793524 },
                "secondary": { "usedPercent": 42, "windowDurationMins": 10080, "resetsAt": 1798300000 }
            }
        });
        let parsed = parse_codex_rate_limits(&v).expect("codex limits");
        assert_eq!(parsed.provider, "codex");
        assert_eq!(parsed.session.as_ref().unwrap().used_percent, 15);
        assert_eq!(parsed.weekly.as_ref().unwrap().used_percent, 42);
        assert_eq!(
            parsed.session.as_ref().unwrap().resets_at_ms(),
            Some(1_797_793_524_000)
        );
    }

    #[test]
    fn parses_and_formats_iso_and_epoch_reset_timestamps() {
        let iso_ms = parse_reset_timestamp_ms("2026-12-20T19:05:24Z").expect("iso Z");
        assert_eq!(
            parse_reset_timestamp_ms("2026-12-20T19:05:24.000+00:00"),
            Some(iso_ms)
        );
        assert_eq!(
            parse_reset_timestamp_ms("2026-12-21T00:35:24+05:30"),
            Some(iso_ms)
        );
        assert_eq!(parse_reset_timestamp_ms("1797793524"), Some(1_797_793_524_000));
        assert_eq!(parse_reset_timestamp_ms("1797793524000"), Some(1_797_793_524_000));

        assert_eq!(format_reset_duration_ms(0), "now");
        assert_eq!(format_reset_duration_ms(-5_000), "now");
        assert_eq!(format_reset_duration_ms(47 * 60_000), "47m");
        assert_eq!(format_reset_duration_ms((3 * 60 + 54) * 60_000), "3h 54m");
        assert_eq!(format_reset_duration_ms(2 * 3_600_000), "2h");
        assert_eq!(format_reset_duration_ms((6 * 24 + 7) * 3_600_000), "6d 7h");
        assert_eq!(format_reset_countdown_ms((2 * 60 + 14) * 60_000), "Resets in 2h 14m");
        assert_eq!(format_reset_countdown_ms(-100), "Resets now");

        let win = UsageWindow {
            label: "5h".into(),
            used_percent: 81,
            resets_at: Some("2026-12-20T19:05:24Z".into()),
        };
        assert_eq!(win.chip_label(iso_ms - (2 * 60 + 14) * 60_000), "2h 14m");
        assert_eq!(
            win.reset_countdown_label(iso_ms - (2 * 60 + 14) * 60_000),
            "Resets in 2h 14m"
        );
    }

    #[test]
    fn parses_antigravity_models_including_claude_sonnet_and_gpt_and_collapses_efforts() {
        let raw = "\
Fetching available models...
gemini-helium-high\tGemini Helium (High)
gemini-helium-xhigh\tGemini Helium (XHigh)
gemini-helium-medium\tGemini Helium (Medium)
gemini-helium-low\tGemini Helium (Low)
claude-sonnet-4-6\tClaude Sonnet 4.6
gpt-oss-120b\tGPT-OSS 120B
";
        let models = parse_antigravity_models(raw);
        assert_eq!(models.len(), 3);
        assert_eq!(models[0].value, "gemini-helium");
        assert_eq!(models[0].label, "Gemini Helium");
        assert_eq!(models[0].supported_efforts, vec!["high", "xhigh", "medium", "low"]);
        assert_eq!(models[1].value, "claude-sonnet-4-6");
        assert_eq!(models[1].label, "Claude Sonnet 4.6");
        assert_eq!(models[2].value, "gpt-oss-120b");
        assert_eq!(models[2].label, "GPT-OSS 120B");
    }

    /// Verifies exact local date+time formatting (e.g. `Dec 29, 2:43 PM`) and human elapsed durations.
    /// Topic: tests
    #[test]
    fn formats_local_datetime_and_elapsed_duration_accurately() {
        // 2026-12-29T20:43:00Z with UTC-6 (-21600s) => Dec 29, 2:43 PM
        let unix_secs = parse_reset_timestamp_ms("2026-12-29T20:43:00Z").expect("iso") / 1000;
        assert_eq!(
            format_local_datetime_with_offset(unix_secs, -6 * 3600),
            "Dec 29, 2:43 PM"
        );
        assert_eq!(
            format_local_datetime_with_offset(unix_secs, 0),
            "Dec 29, 8:43 PM"
        );
        assert_eq!(format_elapsed_duration(14.24), "14.2s");
        assert_eq!(format_elapsed_duration(72.0), "1m 12s");
        assert_eq!(format_elapsed_duration(3840.0), "1h 4m");
    }
}
