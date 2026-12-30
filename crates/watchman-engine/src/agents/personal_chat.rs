//! Pure-Rust Personal Assistant (UMA) HTTP client & card data extractors:
//! - Live `inagent :9186` daily feed, 4-slot briefings, turn classifier, approvals/undo, live weather/context,
//!   research template, earned autonomy, connected apps
//! - Live `inmem :9180` assistant guard/persona settings & proactive watcher alerts
//! - Live `incu :9189` inline Computer Use intent detection, safety gate evaluation, and step execution
//! - Structured extractors for Market Radar Charts (EMA20, RSI, MACD, AI Outlook), Weather, News, and Docs
//!
//! Zero MCP, zero hardcoded `/v1/` paths (every URL comes from `crate::engine_api`).

#![deny(unsafe_code)]

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::agents::computer_use::{
    SafetyDecision, evaluate_computer_use_safety as eval_cu_safety,
    execute_computer_use_prompt_with_run as exec_cu_with_run, local_date_and_slot,
    normalize_spoken_cu_prompt, strip_cu_conversational_prefix,
};
use crate::{client_with_timeout, engine_api, get_json, post_json, put_json, read_owner_token};

pub const ASSISTANT_CHANNELS: [&str; 7] = [
    "whatsapp", "x", "linkedin", "reddit", "telegram", "email", "calendar",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum GreetingSlot {
    Morning,
    Afternoon,
    Evening,
    Night,
}

impl GreetingSlot {
    pub const ALL: [GreetingSlot; 4] = [
        GreetingSlot::Morning,
        GreetingSlot::Afternoon,
        GreetingSlot::Evening,
        GreetingSlot::Night,
    ];

    pub fn api_key(self) -> &'static str {
        match self {
            Self::Morning => "morning",
            Self::Afternoon => "afternoon",
            Self::Evening => "evening",
            Self::Night => "night",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Morning => "Good Morning",
            Self::Afternoon => "Good Afternoon",
            Self::Evening => "Good Evening",
            Self::Night => "Good Night",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::Morning => "Morning",
            Self::Afternoon => "Afternoon",
            Self::Evening => "Evening",
            Self::Night => "Night",
        }
    }

    pub fn subtitle(self) -> &'static str {
        match self {
            Self::Morning => "Fresh start · Overnight watch",
            Self::Afternoon => "Midday pulse · Keep momentum",
            Self::Evening => "Golden hour · Daily recap",
            Self::Night => "Night wrap-up · Watchers on duty",
        }
    }

    pub fn parse_connector(connector: &str, title: &str) -> Option<Self> {
        let norm = connector.trim().to_ascii_lowercase();
        match norm.as_str() {
            "briefing:morning" => Some(Self::Morning),
            "briefing:afternoon" => Some(Self::Afternoon),
            "briefing:evening" => Some(Self::Evening),
            "briefing:night" => Some(Self::Night),
            "briefing" => {
                let t = title.to_ascii_lowercase();
                if t.contains("afternoon") {
                    Some(Self::Afternoon)
                } else if t.contains("evening") {
                    Some(Self::Evening)
                } else if t.contains("night") {
                    Some(Self::Night)
                } else {
                    Some(Self::Morning)
                }
            }
            _ => None,
        }
    }
}

/// Returns `true` when `card` belongs to `target_day_key` (`YYYY-MM-DD`) in local timezone
/// (`utc_offset_secs`). Overnight `briefing:night` wrap-ups emitted between `00:00` and `04:59`
/// local time are attributed to the previous day (Yesterday) so last night's Good Night wrap-up
/// never pollutes Today's morning/afternoon stream.
/// Topic: daily feed timezone
pub fn card_belongs_to_local_day(
    card: &ActivityCardRecord,
    target_day_key: &str,
    utc_offset_secs: i64,
) -> bool {
    if target_day_key.trim().is_empty() || card.created_at_unix <= 0 {
        return true;
    }
    let local_secs = card.created_at_unix + utc_offset_secs;
    let mut days = local_secs.div_euclid(86_400);
    let hour = (local_secs.rem_euclid(86_400) / 3600) as u32;
    let is_night_wrap = GreetingSlot::parse_connector(&card.connector, &card.title)
        == Some(GreetingSlot::Night);
    if is_night_wrap && hour < 5 {
        days -= 1;
    }
    crate::agents::computer_use::ymd_from_unix_days(days) == target_day_key.trim()
}

/// Convenience wrapper matching `card` against `target_day_key` using the live OS local UTC offset.
/// Topic: daily feed timezone
pub fn card_matches_local_day(card: &ActivityCardRecord, target_day_key: &str) -> bool {
    card_belongs_to_local_day(
        card,
        target_day_key,
        crate::agents::computer_use::local_utc_offset_secs(),
    )
}

/// Returns current local date `YYYY-MM-DD` and current 4-slot greeting using local OS timezone.
pub fn current_date_and_slot() -> (String, GreetingSlot) {
    local_date_and_slot()
}

pub fn pick_greeting_spark(slot: GreetingSlot, date_key: &str, offset: usize) -> (&'static str, &'static str) {
    let pool: &[(&str, &str)] = match slot {
        GreetingSlot::Morning => &[
            ("quote", "Small consistent commits beat rare heroic rewrites."),
            ("joke", "Why do developers prefer dark mode? Because light attracts bugs."),
            ("quote", "Focus is saying no to a hundred good ideas so the best one ships."),
            ("joke", "Coffee: turning caffeine into clean code since forever. Ready for today?"),
            ("quote", "Every expert was once staring at a blank terminal wondering where to start."),
        ],
        GreetingSlot::Afternoon => &[
            ("quote", "Progress is still progress, even one clean test at a time."),
            ("joke", "There are 10 types of people: those who read binary, and those who need afternoon coffee."),
            ("quote", "Done and shipped teaches you ten times more than perfect and local."),
            ("joke", "A clean fix before sunset is worth two midnight hotfixes."),
            ("quote", "Hydrate, roll your shoulders back, and finish the one thing that moves the needle."),
        ],
        GreetingSlot::Evening => &[
            ("quote", "Rest is part of the build pipeline — even the best servers need a cool-down."),
            ("joke", "Fun fact: the best debugging breakthrough arrives 5 minutes after stepping away from the keyboard."),
            ("quote", "Quiet evenings turn today's scattered notes into tomorrow's clarity."),
            ("joke", "Golden rule: never deploy to production on an empty stomach."),
            ("quote", "Celebrate what moved forward today and park the noise for tomorrow."),
        ],
        GreetingSlot::Night => &[
            ("quote", "Consistency compounds quietly while you sleep."),
            ("joke", "99 little bugs in the code... sleep on it and half of them solve themselves by morning."),
            ("quote", "Close the tabs, keep the peace — I'll watch the inbox and research radar overnight."),
            ("quote", "Your brain compiles its sharpest ideas during deep rest. Good night!"),
            ("joke", "Good news: tomorrow's morning briefing already has the night shift covered."),
        ],
    };
    let mut hash: u32 = 0;
    for b in format!("{date_key}:{}", slot.api_key()).bytes() {
        hash = hash.wrapping_mul(31).wrapping_add(b as u32);
    }
    pool[(hash as usize + offset) % pool.len()]
}

/// Replaces any stale baked `"Weather (right now )?in <City>: ... ."` sentence inside a
/// briefing's `executive_summary` or `voice_summary` with fresh real-time weather facts from
/// `/v1/personal/context/live` so the card text, `WeatherBox`, and `Listen` voice all agree.
pub fn patch_weather_summary_text(raw: &str, live: &LiveWeatherInfo) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || live.location.trim().is_empty() {
        return raw.to_string();
    }
    let live_sentence = format!(
        "Weather in {}: {}°C ({}, high {}°C / low {}°C, humidity {}%).",
        live.location.trim(),
        live.temp_c.round() as i32,
        live.condition.trim(),
        live.hi_c.round() as i32,
        live.lo_c.round() as i32,
        live.humidity_pct.round() as i32,
    );
    let low = trimmed.to_ascii_lowercase();
    for needle in ["weather right now in ", "weather in "] {
        if let Some(start) = low.find(needle) {
            let after = &trimmed[start..];
            // Sentence ends at `).` or first `. ` after the temperature/humidity clause.
            let end_rel = after
                .find(").")
                .map(|i| i + 2)
                .or_else(|| after.find(". ").map(|i| i + 1))
                .unwrap_or(after.len());
            let mut out = String::with_capacity(trimmed.len() + 32);
            out.push_str(trimmed[..start].trim_end());
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(&live_sentence);
            let tail = trimmed[start + end_rel..].trim_start();
            if !tail.is_empty() {
                out.push(' ');
                out.push_str(tail);
            }
            return out;
        }
    }
    trimmed.to_string()
}

/// 1:1 port of `D:\Projects\watchman\src\features\chat\model\dailyPsychology.ts` combined with
/// real-time weather health coaching and the owner's personal DNA priorities/goals so every
/// daily briefing carries fresh, relevant Health and Personal Action tips.
pub fn personal_briefing_health_and_life_tips(
    slot: GreetingSlot,
    date_key: &str,
    weather: Option<&LiveWeatherInfo>,
    owner_name: Option<&str>,
    dna_focus: &[String],
    dna_goals: &[String],
) -> (String, String) {
    let mut hash: u32 = 0;
    for b in format!("{date_key}:{}", slot.api_key()).bytes() {
        hash = hash.wrapping_mul(31).wrapping_add(b as u32);
    }

    let weather_health: Option<String> = weather.map(|w| {
        let cond = w.condition.to_ascii_lowercase();
        let wet = cond.contains("rain")
            || cond.contains("drizzle")
            || cond.contains("fog")
            || cond.contains("mist")
            || cond.contains("storm")
            || cond.contains("shower");
        let loc = w.location.trim();
        let temp = w.temp_c.round() as i32;
        let hum = w.humidity_pct.round() as i32;
        if wet {
            format!(
                "It is {temp}°C with {} ({hum}% humidity) in {loc} — keep a dry warm layer handy, hydrate with warm water, and swap an outdoor walk for 5 minutes of indoor mobility to boost focus.",
                w.condition.trim()
            )
        } else if w.temp_c >= 29.0 {
            format!(
                "Warm {temp}°C ({hum}% humidity) in {loc} — drink a full glass of water with electrolytes before coffee and avoid heavy midday sun."
            )
        } else if w.temp_c <= 14.0 {
            format!(
                "Cool {temp}°C in {loc} — warm up with 5 minutes of light stretching and a glass of water before your first coffee to shake off morning stiffness."
            )
        } else {
            match slot {
                GreetingSlot::Morning => format!(
                    "Pleasant {temp}°C in {loc} — 5 to 10 minutes of natural outdoor light soon after waking locks in your circadian clock and sharpens morning alertness."
                ),
                GreetingSlot::Afternoon => format!(
                    "At {temp}°C in {loc}, a quick 5-minute walk away from your screen resets attention residue and lifts creative problem-solving."
                ),
                GreetingSlot::Evening => {
                    "Cool down with a glass of water and step away from bright screens for 10 minutes — your nervous system recovers faster before sleep.".into()
                }
                GreetingSlot::Night => {
                    "Two slow physiological sighs (double inhale, long exhale) lower heart rate and prepare your brain for deep restorative sleep.".into()
                }
            }
        }
    });

    let psych_pool: &[&str] = match slot {
        GreetingSlot::Morning => &[
            "Your cortisol peaks in the first 30–45 minutes after waking — drinking a full glass of water first and waiting ~60 minutes before coffee avoids the afternoon crash.",
            "Five minutes of brisk movement after waking spikes blood flow to your prefrontal cortex and lifts baseline focus far better than scrolling notifications.",
            "Spending 5–10 minutes in natural daylight soon after waking sets your circadian timer so melatonin rises right on schedule tonight.",
        ],
        GreetingSlot::Afternoon => &[
            "Brains run on 90-minute ultradian focus waves — a real 5-minute screen break beats pushing through afternoon fatigue.",
            "A 5-minute walk clears 'attention residue' from context switching and boosts creative insight by roughly 60%.",
        ],
        GreetingSlot::Evening => &[
            "Pausing 30 seconds to turn toward small family moments builds lasting closeness — end the day with one relaxed, screen-free check-in.",
            "By the peak-end rule, ending even a busy day with one calm 10-minute unwind reshapes how rested you feel tomorrow.",
        ],
        GreetingSlot::Night => &[
            "Spending 3 minutes writing tomorrow's top step before bed helps your brain stop looping unfinished tasks overnight.",
            "Deep sleep replays and consolidates today's toughest engineering problems — let the overnight watchers take the night shift.",
        ],
    };

    let health_tip = weather_health.unwrap_or_else(|| {
        psych_pool[(hash as usize) % psych_pool.len()].to_string()
    });

    let top_focus = dna_focus
        .iter()
        .chain(dna_goals.iter())
        .map(|s| s.trim())
        .find(|s| !s.is_empty());
    let name_prefix = owner_name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(|n| format!("{n}, "))
        .unwrap_or_default();

    let life_tip = if let Some(focus) = top_focus {
        match slot {
            GreetingSlot::Morning => format!(
                "{name_prefix}protect your first 30 minutes of peak analytical focus for {focus} before opening routine messages."
            ),
            GreetingSlot::Afternoon => format!(
                "{name_prefix}pick one concrete milestone on {focus} to ship before evening so the rest of the day stays light."
            ),
            GreetingSlot::Evening => format!(
                "{name_prefix}log the next tiny step for {focus} so your mind can fully switch off and enjoy the evening."
            ),
            GreetingSlot::Night => format!(
                "{name_prefix}note tomorrow's first 2-minute action on {focus} and rest easy — overnight watchers have your radar covered."
            ),
        }
    } else {
        psych_pool[((hash as usize) + 1) % psych_pool.len()].to_string()
    };

    (health_tip, life_tip)
}

/// 1:1 port of `D:\Projects\watchman\src\features\chat\model\cardAudio.ts::buildCardVoiceSummary`.
/// Builds the complete, natural spoken summary for any Activity Card (`Listen` button):
/// prefers `card.meta.voice_summary` (patched with live weather!) and weaves in Health & Personal
/// tips, never clipping mid-sentence and never dropping the briefing summary.
pub fn build_card_voice_summary(
    card: &ActivityCardRecord,
    live_weather: Option<&LiveWeatherInfo>,
    exec_summary: Option<&str>,
    health_tip: Option<&str>,
    life_tip: Option<&str>,
    charts: &[RadarAssetData],
    news: &[NewsItemData],
) -> String {
    let clean_piece = |raw: &str| -> String {
        let mut out = String::with_capacity(raw.len());
        for tok in raw.split_whitespace() {
            if tok.starts_with("http://") || tok.starts_with("https://") {
                continue;
            }
            let cleaned = tok.trim_matches(|c: char| matches!(c, '*' | '_' | '`' | '#' | '>' | '[' | ']'));
            if !cleaned.is_empty() {
                if !out.is_empty() {
                    out.push(' ');
                }
                out.push_str(cleaned);
            }
        }
        out
    };

    let trim_complete = |txt: &str, max_chars: usize| -> String {
        if txt.chars().count() <= max_chars {
            return txt.to_string();
        }
        let mut out = String::new();
        for seg in txt.split_inclusive(['.', '!', '?']) {
            let s = seg.trim();
            if s.is_empty() {
                continue;
            }
            let next_len = out.chars().count() + s.chars().count() + usize::from(!out.is_empty());
            if next_len > max_chars && !out.is_empty() {
                break;
            }
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(s);
        }
        if out.is_empty() {
            txt.chars().take(max_chars).collect()
        } else {
            out
        }
    };

    let meta_voice = card
        .meta
        .get("voice_summary")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| s.len() >= 24)
        .map(|s| {
            let patched = match live_weather {
                Some(w) => patch_weather_summary_text(s, w),
                None => s.to_string(),
            };
            clean_piece(&patched)
        });

    let mut parts: Vec<String> = Vec::new();
    if let Some(vs) = meta_voice {
        parts.push(vs);
    } else {
        let head = clean_piece(&card.title);
        if !head.is_empty() {
            parts.push(if head.ends_with(['.', '!', '?']) {
                head
            } else {
                format!("{head}.")
            });
        }
        if let Some(es) = exec_summary.map(str::trim).filter(|s| !s.is_empty()) {
            let patched = match live_weather {
                Some(w) => patch_weather_summary_text(es, w),
                None => es.to_string(),
            };
            let cleaned = clean_piece(&patched);
            if !cleaned.is_empty() {
                parts.push(if cleaned.ends_with(['.', '!', '?']) {
                    cleaned
                } else {
                    format!("{cleaned}.")
                });
            }
        } else if !charts.is_empty() {
            let movers: Vec<String> = charts
                .iter()
                .take(3)
                .map(|c| {
                    if c.change_pct >= 0.0 {
                        format!("{} is up {:.1} percent", c.name, c.change_pct)
                    } else {
                        format!("{} is down {:.1} percent", c.name, c.change_pct.abs())
                    }
                })
                .collect();
            if !movers.is_empty() {
                parts.push(format!("{}.", movers.join(", ")));
            }
        }
        if let Some(first_news) = news.first() {
            let nt = clean_piece(&first_news.title);
            if !nt.is_empty() && !parts.join(" ").to_ascii_lowercase().contains(&nt.to_ascii_lowercase()) {
                parts.push(format!("Top headline: {nt}."));
            }
        }
        if parts.len() <= 1 {
            let body = clean_piece(&card.body);
            if !body.is_empty() {
                parts.push(body);
            }
        }
    }

    let joined_low = parts.join(" ").to_ascii_lowercase();
    if let Some(ht) = health_tip.map(str::trim).filter(|s| s.len() >= 12) {
        let ch = clean_piece(ht);
        if !ch.is_empty() && !joined_low.contains(&ch.to_ascii_lowercase().chars().take(24).collect::<String>()) {
            parts.push(format!("Health note: {ch}"));
        }
    }
    if let Some(lt) = life_tip.map(str::trim).filter(|s| s.len() >= 12) {
        let cl = clean_piece(lt);
        if !cl.is_empty() && !joined_low.contains(&cl.to_ascii_lowercase().chars().take(24).collect::<String>()) {
            parts.push(format!("Personal focus: {cl}"));
        }
    }

    let joined = parts.join(" ");
    trim_complete(&joined, 1400)
}

/// Deduplicates daily feed cards matching old Watchman `AssistantActivityCards.tsx:1487-1556`:
/// 1. Keeps only the latest `briefing:<slot>` card per `(day, slot)`.
/// 2. Suppresses redundant standalone `research`/`trend` radar cards whose summary or snapshot
///    is already embedded inside a `briefing:*` card on the same day (eliminating duplicate
///    summary cards in two places).
pub fn dedupe_daily_feed_cards(cards: &[ActivityCardRecord]) -> Vec<usize> {
    use std::collections::HashMap;

    let day_key_of = |c: &ActivityCardRecord| -> String {
        c.timestamp
            .as_deref()
            .and_then(|ts| ts.get(..10))
            .filter(|d| d.len() == 10 && d.as_bytes()[4] == b'-')
            .unwrap_or("today")
            .to_string()
    };
    let summary_sig = |c: &ActivityCardRecord| -> String {
        c.meta
            .get("executive_summary")
            .and_then(|v| v.as_str())
            .or(c.summary.as_deref())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase()
            .chars()
            .take(80)
            .collect()
    };

    // Pass 1: latest briefing per (day, slot)
    let mut latest_briefing: HashMap<(String, &'static str), usize> = HashMap::new();
    for (idx, c) in cards.iter().enumerate() {
        if let Some(slot) = GreetingSlot::parse_connector(&c.connector, &c.title) {
            let key = (day_key_of(c), slot.api_key());
            latest_briefing.insert(key, idx);
        }
    }

    // Collect kept briefing signatures and timestamps so redundant sibling `research` radar
    // cards emitted alongside a briefing do not render the same summary/charts twice.
    let mut briefing_sigs: Vec<(String, String, i64)> = Vec::new();
    for &b_idx in latest_briefing.values() {
        let bc = &cards[b_idx];
        briefing_sigs.push((day_key_of(bc), summary_sig(bc), bc.created_at_unix));
    }

    let mut out = Vec::with_capacity(cards.len());
    for (idx, c) in cards.iter().enumerate() {
        if let Some(slot) = GreetingSlot::parse_connector(&c.connector, &c.title) {
            let key = (day_key_of(c), slot.api_key());
            if latest_briefing.get(&key).copied() != Some(idx) {
                continue;
            }
            out.push(idx);
            continue;
        }
        let is_radar = c.connector.eq_ignore_ascii_case("research")
            || c.kind.eq_ignore_ascii_case("trend");
        if is_radar && !briefing_sigs.is_empty() {
            let day = day_key_of(c);
            let sig = summary_sig(c);
            let duplicated_by_briefing = briefing_sigs.iter().any(|(b_day, b_sig, b_ts)| {
                if b_day != &day {
                    return false;
                }
                if !sig.is_empty() && !b_sig.is_empty() && sig == *b_sig {
                    return true;
                }
                // Same-day `Markets & Global Radar` generated right alongside a briefing
                // carries the same markets/weather block — fold into the briefing card.
                let near_in_time =
                    c.created_at_unix > 0 && *b_ts > 0 && (c.created_at_unix - *b_ts).abs() <= 900;
                let same_radar_title = c.title.eq_ignore_ascii_case("markets & global radar");
                near_in_time || same_radar_title
            });
            if duplicated_by_briefing {
                continue;
            }
        }
        out.push(idx);
    }
    out
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PersonalAssistantSettings {
    pub default_mode: String,
    pub assistant_name: String,
    pub assistant_gender: String,
    pub onboarding_completed: bool,
    pub warmth: u8,
    pub humor: u8,
    pub directness: u8,
    pub kill_all: bool,
    pub killed_channels: Vec<String>,
    pub quiet_hours_start: String,
    pub quiet_hours_end: String,
    pub morning_briefing_time: String,
    pub night_wrap_time: String,
    pub research_interval_hours: u32,
    pub daily_nudge_cap: u32,
    pub websites: Vec<String>,
    pub watchers_markets: bool,
    pub watchers_plans_weather: bool,
    pub watchers_research_radar: bool,
}

impl Default for PersonalAssistantSettings {
    fn default() -> Self {
        Self {
            default_mode: "assistant".into(),
            assistant_name: "Uma".into(),
            assistant_gender: "neutral".into(),
            onboarding_completed: false,
            warmth: 7,
            humor: 5,
            directness: 8,
            kill_all: false,
            killed_channels: Vec::new(),
            quiet_hours_start: "23:00".into(),
            quiet_hours_end: "07:00".into(),
            morning_briefing_time: "08:00".into(),
            night_wrap_time: "21:00".into(),
            research_interval_hours: 4,
            daily_nudge_cap: 12,
            websites: Vec::new(),
            watchers_markets: true,
            watchers_plans_weather: true,
            watchers_research_radar: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WatchAlertItem {
    pub id: String,
    pub severity: String,
    pub symbol: Option<String>,
    pub title: String,
    pub body: String,
    pub created_at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ActivityCardRecord {
    pub id: String,
    pub kind: String,
    pub connector: String,
    pub status: String,
    pub title: String,
    pub body: String,
    pub summary: Option<String>,
    pub recipient: Option<String>,
    pub contact_key: Option<String>,
    pub timestamp: Option<String>,
    pub created_at_unix: i64,
    pub card_id: Option<i64>,
    pub payload_sha256: Option<String>,
    pub action_id: Option<String>,
    pub undo_until_unix: Option<i64>,
    pub url: Option<String>,
    pub meta: Value,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EarnedAutonomyItem {
    pub id: String,
    pub connector: String,
    pub contact_key: String,
    pub contact_name: String,
    pub clean_approvals: u32,
    pub required_approvals: u32,
    pub reason: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DailyFeedSnapshot {
    pub date: String,
    pub cards: Vec<ActivityCardRecord>,
    pub earned_autonomy: Vec<EarnedAutonomyItem>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LiveWeatherHourPoint {
    pub label: String,
    pub temp: f32,
    pub rain: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LiveWeatherInfo {
    pub location: String,
    pub local_time: String,
    pub temp_c: f32,
    pub feels_like_c: f32,
    pub condition: String,
    pub humidity_pct: f32,
    pub wind_kmph: f32,
    pub hi_c: f32,
    pub lo_c: f32,
    pub uv_index: f32,
    pub hourly: Vec<LiveWeatherHourPoint>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct LiveSystemContextInfo {
    pub unix_now: i64,
    pub utc_date: String,
    pub day_of_week: String,
    pub weather: Option<LiveWeatherInfo>,
    pub research_sources: Vec<String>,
    pub calendar_supported: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TurnClassificationInfo {
    pub mode: String,
    pub focus: String,
    pub confidence: f32,
    pub reason: String,
    pub connector: Option<String>,
    pub needs_approval: bool,
    pub is_computer_use: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResearchTemplateEntry {
    pub id: String,
    pub topic: String,
    #[serde(default)]
    pub kind: String,
    pub query: String,
    pub source: String,
    pub last_finding: Option<String>,
    #[serde(default)]
    pub last_finding_url: Option<String>,
    #[serde(default)]
    pub last_checked_unix: Option<i64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResearchTemplateInfo {
    pub interval_hours: u32,
    #[serde(default)]
    pub last_run_unix: Option<i64>,
    #[serde(default)]
    pub chat_signals: Vec<String>,
    pub items: Vec<ResearchTemplateEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConnectedAppStatus {
    pub id: String,
    pub label: String,
    pub connected: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApprovalDecisionResult {
    pub card_id: i64,
    pub status: String,
    pub action_id: Option<String>,
    pub undo_until_unix: Option<i64>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AiOutlookInfo {
    pub direction: String, // "up" | "down" | "neutral"
    pub label: String,
    pub confidence: u8,
    pub bull_pct: u8,
    pub neutral_pct: u8,
    pub bear_pct: u8,
    pub proj_delta_pct: f32,
    pub signals: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RadarAssetData {
    pub symbol: String,
    pub name: String,
    pub asset_class: String,
    pub currency: String,
    pub price: f32,
    pub change_pct: f32,
    pub rsi: f32,
    pub ema20: f32,
    #[serde(default)]
    pub macd: f32,
    #[serde(default)]
    pub macd_signal: f32,
    pub macd_hist: f32,
    pub day_low: f32,
    pub day_high: f32,
    pub w52_low: f32,
    pub w52_high: f32,
    pub rel_vol: f32,
    pub closes: Vec<f32>,
    pub volumes: Vec<f32>,
    #[serde(default)]
    pub rsi_series: Vec<Option<f32>>,
    pub ai_outlook: AiOutlookInfo,
    #[serde(default)]
    pub source_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewsItemData {
    pub id: String,
    pub category: String,
    pub source: String,
    pub title: String,
    pub summary: String,
    pub what_it_means: String,
    pub why_it_happened: String,
    pub qa: Vec<(String, String)>,
    #[serde(default)]
    pub comments: Vec<String>,
    pub sentiment: String, // "positive" | "caution" | "neutral"
    pub topic: String,
    pub time_label: String,
    pub url: Option<String>,
    #[serde(default)]
    pub image_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DocItemData {
    pub id: String,
    pub doc_type: String,
    pub title: String,
    pub source: String,
    pub date_label: String,
    pub url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComputerUseSafetyVerdict {
    pub needs_confirm: bool,
    #[serde(default)]
    pub hard_denied: bool,
    pub tool: String,
    pub label: String,
    pub reason: String,
    pub timeout_secs: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ComputerUseStepResult {
    pub tool: String,
    pub target: String,
    pub ok: bool,
    pub output: String,
    pub reversible_note: Option<String>,
}

fn s_field(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

fn f_field(v: &Value, keys: &[&str]) -> Option<f32> {
    for k in keys {
        if let Some(val) = v.get(*k) {
            if let Some(n) = val.as_f64() {
                return Some(n as f32);
            }
            if let Some(s) = val.as_str() {
                let cleaned: String = s
                    .chars()
                    .filter(|c| c.is_ascii_digit() || matches!(c, '.' | '-' | '+'))
                    .collect();
                if let Ok(n) = cleaned.parse::<f32>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

fn i_field(v: &Value, keys: &[&str]) -> Option<i64> {
    for k in keys {
        if let Some(val) = v.get(*k) {
            if let Some(n) = val.as_i64() {
                return Some(n);
            }
            if let Some(n) = val.as_f64() {
                return Some(n as i64);
            }
            if let Some(s) = val.as_str()
                && let Ok(n) = s.trim().parse::<i64>()
            {
                return Some(n);
            }
        }
    }
    None
}

fn normalize_unix_secs(raw: Option<i64>) -> i64 {
    match raw {
        Some(n) if n > 1_000_000_000_000 => n / 1000,
        Some(n) if n > 0 => n,
        _ => 0,
    }
}

/// Deterministic local intent & Computer Use classifier matching `inagentClient.ts` + `incuClient.ts`.
pub fn is_computer_use_prompt(prompt: &str) -> bool {
    let spoken = normalize_spoken_cu_prompt(prompt);
    let norm = strip_cu_conversational_prefix(&spoken);
    let low = norm.to_ascii_lowercase();
    if low.is_empty() {
        return false;
    }
    let cu_prefixes = [
        "open ", "launch ", "start ", "switch to ", "click ", "double click ", "right click ",
        "type ", "press ", "scroll ", "take a screenshot", "screenshot", "capture screen",
        "organize ", "move files", "copy to clipboard", "paste ", "close ", "quit ",
        "minimize ", "maximize ", "resize window", "go to https://", "go to ", "browse ",
        "find file ", "focus ", "search youtube ", "play on youtube ",
    ];
    if cu_prefixes.iter().any(|p| low.starts_with(p)) {
        return true;
    }
    let cu_phrases = [
        "on my computer", "on my screen", "on desktop", "in chrome", "in brave", "in safari",
        "in edge", "in firefox", "in watchman browser", "in finder", "in explorer",
        "downloads folder", "desktop folder", "click the ", "press enter", "press ctrl",
        "computer use", "use my screen",
    ];
    cu_phrases.iter().any(|p| low.contains(p))
}

/// Evaluates whether a Computer Use request is hard-denied or needs confirmation.
pub fn evaluate_computer_use_safety(prompt: &str) -> ComputerUseSafetyVerdict {
    let ev = eval_cu_safety(prompt);
    ComputerUseSafetyVerdict {
        needs_confirm: matches!(
            ev.decision,
            SafetyDecision::Confirm { .. } | SafetyDecision::Deny { .. }
        ),
        hard_denied: ev.hard_denied,
        tool: ev.tool,
        label: ev.label,
        reason: if ev.decision == SafetyDecision::Allow {
            String::new()
        } else {
            ev.reason
        },
        timeout_secs: ev.timeout_secs,
    }
}

pub fn classify_turn_locally(prompt: &str) -> TurnClassificationInfo {
    let low = prompt.trim().to_ascii_lowercase();
    let is_cu = is_computer_use_prompt(prompt);
    if is_cu {
        return TurnClassificationInfo {
            mode: "assistant".into(),
            focus: "Computer Use".into(),
            confidence: 0.92,
            reason: "Detected desktop/browser Computer Use action".into(),
            connector: Some("incu".into()),
            needs_approval: evaluate_computer_use_safety(prompt).needs_confirm,
            is_computer_use: true,
        };
    }
    let connector = if low.contains("whatsapp") {
        Some("whatsapp")
    } else if low.contains("gmail") || low.contains("email") || low.contains("inbox") {
        Some("email")
    } else if low.contains("calendar") || low.contains("meeting") || low.contains("schedule") {
        Some("calendar")
    } else if low.contains("tweet") || low.contains("on x") || low.contains("twitter") {
        Some("x")
    } else if low.contains("linkedin") {
        Some("linkedin")
    } else if low.contains("github") {
        Some("github")
    } else {
        None
    };

    if let Some(conn) = connector {
        let focus = if conn == "calendar" { "Planning" } else { "Comms" };
        let needs_approval = low.contains("send") || low.contains("reply") || low.contains("post") || low.contains("book");
        return TurnClassificationInfo {
            mode: "assistant".into(),
            focus: focus.into(),
            confidence: 0.9,
            reason: format!("Detected {conn} workflow"),
            connector: Some(conn.into()),
            needs_approval,
            is_computer_use: false,
        };
    }
    if low.contains("explain") || low.contains("debug") || low.contains("rust") || low.contains("typescript") || low.contains("how does") || low.contains("```") {
        return TurnClassificationInfo {
            mode: "guide".into(),
            focus: "Guide".into(),
            confidence: 0.85,
            reason: "Detected learning or technical turn".into(),
            connector: None,
            needs_approval: false,
            is_computer_use: false,
        };
    }
    if matches!(low.as_str(), "hi" | "hello" | "hey" | "good morning" | "good afternoon" | "good evening" | "good night")
        || low.contains("how are you")
        || low.contains("feeling tired")
    {
        return TurnClassificationInfo {
            mode: "friend".into(),
            focus: "Companion".into(),
            confidence: 0.85,
            reason: "Detected personal companion turn".into(),
            connector: None,
            needs_approval: false,
            is_computer_use: false,
        };
    }
    TurnClassificationInfo {
        mode: "assistant".into(),
        focus: "Auto-routing".into(),
        confidence: 0.7,
        reason: "Default autonomous personal assistant context".into(),
        connector: None,
        needs_approval: false,
        is_computer_use: false,
    }
}

pub fn classify_personal_turn(prompt: &str) -> TurnClassificationInfo {
    let mut local = classify_turn_locally(prompt);
    if local.is_computer_use {
        return local;
    }
    let client = client_with_timeout(2_500);
    let tok = read_owner_token();
    if let Ok(v) = post_json(
        &client,
        &engine_api::inagent::classify(),
        json!({ "text": prompt, "channel": "watchman_chat" }),
        tok.as_deref(),
    ) {
        let mode = s_field(&v, &["mode", "assistant_mode", "route"]);
        if !mode.is_empty() {
            local.mode = mode;
        }
        let focus = s_field(&v, &["focus", "intent", "category"]);
        if !focus.is_empty() {
            local.focus = match focus.to_ascii_lowercase().as_str() {
                "learning" => "Guide".into(),
                "companion" => "Companion".into(),
                "communication" => "Comms".into(),
                "planning" => "Planning".into(),
                "operator" => "Operator".into(),
                _ => focus,
            };
        }
        if let Some(c) = f_field(&v, &["confidence"]) {
            local.confidence = c.clamp(0.0, 1.0);
        }
        let reason = s_field(&v, &["reason"]);
        if !reason.is_empty() {
            local.reason = reason;
        }
        if let Some(b) = v.get("needs_approval").and_then(Value::as_bool) {
            local.needs_approval = b;
        }
    }
    local
}

fn parse_activity_card(raw: &Value, idx: usize) -> Option<ActivityCardRecord> {
    let obj = raw.as_object()?;
    if obj.is_empty() {
        return None;
    }
    let raw_kind = s_field(raw, &["kind", "type"]).to_ascii_lowercase();
    let kind = match raw_kind.as_str() {
        "receipt" | "sent" | "action" => "receipt",
        "draft" | "approval" | "pending_approval" => "draft",
        "trend" | "radar" => "trend",
        "calendar" | "event" | "meeting" => "calendar",
        _ => "watch",
    }
    .to_string();
    let card_id = i_field(raw, &["card_id", "approval_id"]).or_else(|| {
        if kind == "draft" {
            i_field(raw, &["id"])
        } else {
            None
        }
    });
    let action_id = {
        let s = s_field(raw, &["action_id"]);
        if !s.is_empty() {
            Some(s)
        } else if kind == "receipt" {
            let id_s = s_field(raw, &["id"]);
            (!id_s.is_empty()).then_some(id_s)
        } else {
            None
        }
    };
    let id = raw
        .get("id")
        .and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_i64().map(|n| n.to_string())))
        .or_else(|| action_id.clone())
        .or_else(|| card_id.map(|n| n.to_string()))
        .unwrap_or_else(|| format!("{kind}-{idx}"));
    let connector = {
        let c = s_field(raw, &["connector", "platform", "channel"]);
        if c.is_empty() { "email".into() } else { c }
    };
    let status = {
        let st = s_field(raw, &["status"]);
        if !st.is_empty() {
            st
        } else if kind == "draft" {
            "pending_approval".into()
        } else if kind == "receipt" {
            "sent".into()
        } else {
            "open".into()
        }
    };
    let title = {
        let t = s_field(raw, &["title", "headline", "summary_title"]);
        if t.is_empty() { format!("{connector} {kind}") } else { t }
    };
    let summary = {
        let s = s_field(raw, &["summary"]);
        (!s.is_empty()).then_some(s)
    };
    let body = s_field(raw, &["body", "message", "draft_body", "text", "summary"]);
    let recipient = {
        let r = s_field(raw, &["recipient", "contact_name", "to"]);
        (!r.is_empty()).then_some(r)
    };
    let contact_key = {
        let c = s_field(raw, &["contact_key", "contact_id"]);
        (!c.is_empty()).then_some(c)
    };
    let timestamp = {
        let ts = s_field(raw, &["timestamp", "created_at", "ts"]);
        (!ts.is_empty()).then_some(ts)
    };
    let created_at_unix = normalize_unix_secs(i_field(raw, &["created_at_unix", "ts_unix"]));
    let payload_sha256 = {
        let p = s_field(raw, &["payload_sha256", "payload_hash"]);
        (!p.is_empty()).then_some(p)
    };
    let undo_until_unix = {
        let u = normalize_unix_secs(i_field(raw, &["undo_until_unix", "undo_deadline_unix"]));
        (u > 0).then_some(u)
    };
    let url = {
        let u = s_field(raw, &["url", "link"]);
        (!u.is_empty()).then_some(u)
    };
    let meta = raw.get("meta").cloned().unwrap_or_else(|| json!({}));

    Some(ActivityCardRecord {
        id,
        kind,
        connector,
        status,
        title,
        body,
        summary,
        recipient,
        contact_key,
        timestamp,
        created_at_unix,
        card_id,
        payload_sha256,
        action_id,
        undo_until_unix,
        url,
        meta,
    })
}

pub fn fetch_personal_daily_feed(date: &str) -> Result<DailyFeedSnapshot, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::inagent::feed(date), tok.as_deref())?;
    let raw_cards = v
        .get("cards")
        .or_else(|| v.get("items"))
        .or_else(|| v.get("activity_cards"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut cards: Vec<ActivityCardRecord> = raw_cards
        .iter()
        .enumerate()
        .filter_map(|(i, item)| parse_activity_card(item, i))
        .collect();
    cards.sort_by_key(|c| c.created_at_unix);

    let raw_auto = v
        .get("earned_autonomy")
        .or_else(|| v.get("autonomy_suggestions"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let earned_autonomy: Vec<EarnedAutonomyItem> = raw_auto
        .iter()
        .enumerate()
        .filter_map(|(i, item)| {
            let connector = s_field(item, &["connector", "platform"]);
            let contact_key = s_field(item, &["contact_key", "contact_id"]);
            if connector.is_empty() || contact_key.is_empty() {
                return None;
            }
            let contact_name = {
                let n = s_field(item, &["contact_name", "display_name"]);
                if n.is_empty() { contact_key.clone() } else { n }
            };
            Some(EarnedAutonomyItem {
                id: {
                    let id = s_field(item, &["id"]);
                    if id.is_empty() { format!("{connector}:{contact_key}:{i}") } else { id }
                },
                connector,
                contact_key,
                contact_name,
                clean_approvals: i_field(item, &["clean_approvals", "approvals", "streak"]).unwrap_or(5).max(0) as u32,
                required_approvals: i_field(item, &["required_approvals", "threshold"]).unwrap_or(5).max(1) as u32,
                reason: s_field(item, &["reason"]),
            })
        })
        .collect();

    Ok(DailyFeedSnapshot {
        date: {
            let d = s_field(&v, &["date"]);
            if d.is_empty() { date.to_string() } else { d }
        },
        cards,
        earned_autonomy,
    })
}

pub fn trigger_personal_daily_briefing(
    slot: GreetingSlot,
    date: &str,
    force: bool,
) -> Result<bool, String> {
    let client = client_with_timeout(45_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::inagent::briefing_daily(),
        json!({ "kind": slot.api_key(), "date": date, "force": force }),
        tok.as_deref(),
    )?;
    Ok(v.get("created").and_then(Value::as_bool).unwrap_or(true))
}

pub fn fetch_personal_live_context(location: &str) -> Result<LiveSystemContextInfo, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::inagent::context_live(location),
        tok.as_deref(),
    )?;
    let weather = v
        .get("weather")
        .and_then(super::card_extractors::parse_weather_value);
    let research_sources = v
        .get("research_sources")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|s| s.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_else(|| vec!["web".into(), "x".into(), "reddit".into()]);
    Ok(LiveSystemContextInfo {
        unix_now: i_field(&v, &["unix_now"]).unwrap_or(0),
        utc_date: s_field(&v, &["utc_date"]),
        day_of_week: s_field(&v, &["day_of_week"]),
        weather,
        research_sources,
        calendar_supported: v
            .get("calendar_supported")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    })
}

pub fn decide_personal_approval(
    card_id: i64,
    decision: &str,
    payload_sha256: Option<&str>,
    edited_body: Option<&str>,
) -> Result<ApprovalDecisionResult, String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    let mut payload = json!({ "decision": decision });
    if let Some(sha) = payload_sha256.filter(|s| !s.is_empty()) {
        payload["payload_sha256"] = json!(sha);
    }
    if let Some(body) = edited_body {
        payload["edited_body"] = json!(body);
    }
    let v = post_json(
        &client,
        &engine_api::inagent::approval_decide(card_id),
        payload,
        tok.as_deref(),
    )?;
    let status = {
        let s = s_field(&v, &["status"]);
        if !s.is_empty() {
            s
        } else if decision == "approve" {
            "scheduled_undo".into()
        } else {
            "rejected".into()
        }
    };
    let note = v
        .get("dispatch_result")
        .and_then(|d| {
            let dispatched = d.get("dispatched").and_then(Value::as_bool).unwrap_or(true);
            if !dispatched {
                let n = s_field(d, &["note"]);
                (!n.is_empty()).then_some(n)
            } else {
                None
            }
        })
        .or_else(|| {
            let m = s_field(&v, &["message"]);
            (!m.is_empty()).then_some(m)
        });
    Ok(ApprovalDecisionResult {
        card_id,
        status,
        action_id: {
            let a = s_field(&v, &["action_id"]);
            (!a.is_empty()).then_some(a)
        },
        undo_until_unix: {
            let u = normalize_unix_secs(i_field(&v, &["undo_until_unix"]));
            (u > 0).then_some(u)
        },
        note,
    })
}

pub fn undo_personal_action(action_id: &str) -> Result<String, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::inagent::action_undo(action_id),
        json!({}),
        tok.as_deref(),
    )?;
    let status = s_field(&v, &["status"]);
    Ok(if status.is_empty() { "undone".into() } else { status })
}

pub fn promote_personal_autonomy(
    connector: &str,
    contact_key: &str,
    accept: bool,
) -> Result<String, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::inagent::connectors_promote(),
        json!({ "connector": connector, "contact_key": contact_key, "accept": accept }),
        tok.as_deref(),
    )?;
    let pol = s_field(&v, &["new_policy", "policy"]);
    Ok(if pol.is_empty() {
        if accept { "auto_reply_with_undo".into() } else { "draft_always".into() }
    } else {
        pol
    })
}

pub fn trigger_personal_watch_collect() -> Result<u32, String> {
    let client = client_with_timeout(12_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::inagent::collect_run(),
        json!({ "source": "watchman_chat" }),
        tok.as_deref(),
    )?;
    Ok(i_field(&v, &["cards_created", "new_cards"]).unwrap_or(0).max(0) as u32)
}

fn parse_assistant_settings(v: &Value) -> PersonalAssistantSettings {
    let root = v.get("settings").unwrap_or(v);
    let mut s = PersonalAssistantSettings::default();
    let mode = s_field(root, &["default_mode"]);
    if !mode.is_empty() {
        s.default_mode = mode;
    }
    let name = s_field(root, &["assistant_name"]);
    if !name.is_empty() {
        s.assistant_name = name;
    }
    let gender = s_field(root, &["assistant_gender"]);
    if !gender.is_empty() {
        s.assistant_gender = gender;
    }
    if let Some(b) = root.get("onboarding_completed").and_then(Value::as_bool) {
        s.onboarding_completed = b;
    }
    if let Some(blend) = root.get("persona_blend") {
        if let Some(w) = i_field(blend, &["warmth"]) {
            s.warmth = w.clamp(0, 10) as u8;
        }
        if let Some(h) = i_field(blend, &["humor"]) {
            s.humor = h.clamp(0, 10) as u8;
        }
        if let Some(d) = i_field(blend, &["directness"]) {
            s.directness = d.clamp(0, 10) as u8;
        }
    }
    if let Some(b) = root.get("kill_all").and_then(Value::as_bool) {
        s.kill_all = b;
    }
    if let Some(arr) = root.get("killed_channels").and_then(Value::as_array) {
        s.killed_channels = arr
            .iter()
            .filter_map(|x| x.as_str().map(str::to_string))
            .collect();
    }
    let qs = s_field(root, &["quiet_hours_start"]);
    if !qs.is_empty() {
        s.quiet_hours_start = qs;
    }
    let qe = s_field(root, &["quiet_hours_end"]);
    if !qe.is_empty() {
        s.quiet_hours_end = qe;
    }
    let mb = s_field(root, &["morning_briefing_time"]);
    if !mb.is_empty() {
        s.morning_briefing_time = mb;
    }
    let nw = s_field(root, &["night_wrap_time"]);
    if !nw.is_empty() {
        s.night_wrap_time = nw;
    }
    if let Some(r) = i_field(root, &["research_interval_hours"]) {
        s.research_interval_hours = r.clamp(1, 24) as u32;
    }
    if let Some(cap) = i_field(root, &["daily_nudge_cap"]) {
        s.daily_nudge_cap = cap.clamp(0, 50) as u32;
    }
    if let Some(arr) = root.get("websites").and_then(Value::as_array) {
        s.websites = arr
            .iter()
            .filter_map(|x| x.as_str().map(|t| t.trim().to_string()))
            .filter(|t| !t.is_empty())
            .collect();
    }
    if let Some(w) = root.get("watchers_enabled") {
        if let Some(b) = w.get("markets").and_then(Value::as_bool) {
            s.watchers_markets = b;
        }
        if let Some(b) = w.get("plans_weather").and_then(Value::as_bool) {
            s.watchers_plans_weather = b;
        }
        if let Some(b) = w.get("research_radar").and_then(Value::as_bool) {
            s.watchers_research_radar = b;
        }
    }
    s
}

pub fn fetch_personal_assistant_settings() -> Result<PersonalAssistantSettings, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::dna::assistant_settings(), tok.as_deref())?;
    Ok(parse_assistant_settings(&v))
}

pub fn save_personal_assistant_settings(
    s: &PersonalAssistantSettings,
) -> Result<PersonalAssistantSettings, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let payload = json!({
        "default_mode": s.default_mode,
        "assistant_name": s.assistant_name,
        "assistant_gender": s.assistant_gender,
        "onboarding_completed": s.onboarding_completed,
        "persona_blend": {
            "warmth": s.warmth,
            "humor": s.humor,
            "directness": s.directness,
            "languages": ["en"],
            "tts_speed": 1.0,
            "proactive_checkin_cadence": "balanced"
        },
        "kill_all": s.kill_all,
        "killed_channels": s.killed_channels,
        "quiet_hours_start": s.quiet_hours_start,
        "quiet_hours_end": s.quiet_hours_end,
        "morning_briefing_time": s.morning_briefing_time,
        "night_wrap_time": s.night_wrap_time,
        "research_interval_hours": s.research_interval_hours,
        "daily_nudge_cap": s.daily_nudge_cap,
        "websites": s.websites,
        "watchers_enabled": {
            "markets": s.watchers_markets,
            "plans_weather": s.watchers_plans_weather,
            "research_radar": s.watchers_research_radar
        }
    });
    let v = put_json(
        &client,
        &engine_api::dna::assistant_settings(),
        payload,
        tok.as_deref(),
    )?;
    Ok(parse_assistant_settings(&v))
}

fn parse_watch_alerts(v: &Value) -> Vec<WatchAlertItem> {
    v.get("alerts")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .enumerate()
                .map(|(i, item)| WatchAlertItem {
                    id: {
                        let id = s_field(item, &["id"]);
                        if id.is_empty() { format!("alert-{i}") } else { id }
                    },
                    severity: {
                        let sev = s_field(item, &["severity"]);
                        if sev.is_empty() { "info".into() } else { sev }
                    },
                    symbol: {
                        let sym = s_field(item, &["symbol"]);
                        (!sym.is_empty()).then_some(sym)
                    },
                    title: s_field(item, &["title", "headline"]),
                    body: s_field(item, &["body", "message", "summary"]),
                    created_at: s_field(item, &["created_at", "timestamp"]),
                })
                .filter(|a| !a.title.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

pub fn fetch_personal_watch_alerts(limit: usize) -> Result<Vec<WatchAlertItem>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::dna::watch_alerts(limit), tok.as_deref())?;
    Ok(parse_watch_alerts(&v))
}

/// Runs a live watcher evaluation pass and returns `(alerts_fired, alerts)` for callers that
/// only need the fired count and alert list.
/// Topic: proactive alerts
pub fn run_personal_watch_check() -> Result<(u32, Vec<WatchAlertItem>), String> {
    let (fired, _evaluated, alerts) = run_personal_watch_check_with_counts()?;
    Ok((fired, alerts))
}

/// Runs a live watcher evaluation pass and returns `(alerts_fired, evaluated_holdings, alerts)`
/// so the Alerts drawer can explicitly report how many watched assets were evaluated.
/// Topic: proactive alerts
pub fn run_personal_watch_check_with_counts() -> Result<(u32, u32, Vec<WatchAlertItem>), String> {
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::dna::watch_run(),
        json!({ "live_fetch": true }),
        tok.as_deref(),
    )?;
    let alerts = parse_watch_alerts(&v);
    let fired = i_field(&v, &["alerts_fired"]).unwrap_or(alerts.len() as i64).max(0) as u32;
    let evaluated = i_field(&v, &["evaluated_holdings"]).unwrap_or(0).max(0) as u32;
    Ok((fired, evaluated, alerts))
}

fn parse_research_template(v: &Value) -> ResearchTemplateInfo {
    let tpl = v.get("template").unwrap_or(v);
    let items = tpl
        .get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .enumerate()
                .map(|(i, it)| ResearchTemplateEntry {
                    id: {
                        let id = s_field(it, &["id"]);
                        if id.is_empty() { format!("rt-{i}") } else { id }
                    },
                    topic: s_field(it, &["topic"]),
                    kind: s_field(it, &["kind"]),
                    query: s_field(it, &["query"]),
                    source: s_field(it, &["source"]),
                    last_finding: {
                        let f = s_field(it, &["last_finding"]);
                        (!f.is_empty()).then_some(f)
                    },
                    last_finding_url: {
                        let u = s_field(it, &["last_finding_url", "url"]);
                        (!u.is_empty()).then_some(u)
                    },
                    last_checked_unix: {
                        let ts = normalize_unix_secs(i_field(it, &["last_checked_unix"]));
                        (ts > 0).then_some(ts)
                    },
                })
                .filter(|x| !x.topic.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let chat_signals = tpl
        .get("chat_signals")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let last_run_unix = {
        let ts = normalize_unix_secs(i_field(tpl, &["last_run_unix"]));
        (ts > 0).then_some(ts)
    };
    ResearchTemplateInfo {
        interval_hours: i_field(tpl, &["interval_hours"]).unwrap_or(4).clamp(1, 24) as u32,
        last_run_unix,
        chat_signals,
        items,
    }
}

pub fn fetch_personal_research_template() -> Result<ResearchTemplateInfo, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::inagent::research_template(), tok.as_deref())?;
    Ok(parse_research_template(&v))
}

pub fn run_personal_research_template_with_signals(
    chat_signals: &[String],
) -> Result<(u32, ResearchTemplateInfo), String> {
    let client = client_with_timeout(30_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::inagent::research_template_run(),
        json!({ "force": true, "chat_signals": chat_signals }),
        tok.as_deref(),
    )?;
    let cards_created = i_field(&v, &["cards_created"]).unwrap_or(0).max(0) as u32;
    Ok((cards_created, parse_research_template(&v)))
}

pub fn run_personal_research_template_now() -> Result<(u32, ResearchTemplateInfo), String> {
    let signals = fetch_personal_research_template()
        .map(|t| t.chat_signals)
        .unwrap_or_default();
    run_personal_research_template_with_signals(&signals)
}

pub fn fetch_personal_connected_apps() -> Vec<ConnectedAppStatus> {
    let client = client_with_timeout(3_500);
    let tok = read_owner_token();
    let mut out = Vec::new();

    if let Ok(v) = get_json(&client, &engine_api::inagent::oauth_status(), tok.as_deref())
        && let Some(prov) = v.get("providers")
    {
        for (k, label) in [("gmail", "Gmail"), ("calendar", "Calendar"), ("github", "GitHub")] {
            if prov.get(k).and_then(|p| p.get("connected")).and_then(Value::as_bool) == Some(true) {
                out.push(ConnectedAppStatus {
                    id: k.into(),
                    label: label.into(),
                    connected: true,
                });
            }
        }
    }
    if let Ok(v) = get_json(&client, &engine_api::inagent::whatsapp_status(), tok.as_deref())
        && let Some(wa) = v.get("whatsapp")
        && (wa.get("connected").and_then(Value::as_bool) == Some(true)
            || wa.get("paired").and_then(Value::as_bool) == Some(true))
    {
        out.push(ConnectedAppStatus {
            id: "whatsapp".into(),
            label: "WhatsApp".into(),
            connected: true,
        });
    }
    if let Ok(v) = get_json(
        &client,
        &engine_api::inagent::connectors_live_status(),
        tok.as_deref(),
    ) && let Some(conns) = v.get("connectors")
    {
        for (k, label) in [("x", "X"), ("linkedin", "LinkedIn"), ("reddit", "Reddit")] {
            if let Some(c) = conns.get(k)
                && c.get("configured").and_then(Value::as_bool) == Some(true)
                && c.get("needs_login").and_then(Value::as_bool) != Some(true)
            {
                out.push(ConnectedAppStatus {
                    id: k.into(),
                    label: label.into(),
                    connected: true,
                });
            }
        }
    }
    out
}

/// Executes a Computer Use instruction directly through `incu :9189` (`POST /v1/call`),
/// recording reversible undo snapshots and returning structured step results.
pub fn execute_computer_use_prompt(prompt: &str) -> Vec<ComputerUseStepResult> {
    exec_cu_with_run("", prompt)
}

pub use super::card_extractors::{
    extract_docs_from_card, extract_news_from_card, extract_radar_charts_from_card,
    extract_weather_from_card,
};

pub fn parse_card_meta_json(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or_else(|_| json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::computer_use::{canonicalize_app_name, match_known_site};

    #[test]
    fn classifies_computer_use_and_safety_gate_accurately() {
        assert!(is_computer_use_prompt("open Chrome and go to https://incord.ai"));
        assert!(is_computer_use_prompt("Hey Uma, can you open the Bra browser?"));
        assert!(is_computer_use_prompt("open teh youtube"));
        assert!(is_computer_use_prompt("take a screenshot of my desktop"));
        assert!(!is_computer_use_prompt("Explain Rust borrow checker lifetimes"));
        assert_eq!(canonicalize_app_name("the Bra browser"), "Brave Browser");
        assert_eq!(match_known_site("teh youtube"), Some(("youtube", "https://www.youtube.com")));

        let safe = evaluate_computer_use_safety("open Chrome");
        assert!(!safe.needs_confirm);

        let del = evaluate_computer_use_safety("delete all files in Downloads folder");
        assert!(del.needs_confirm);
        assert_eq!(del.tool, "file_delete");

        let pay = evaluate_computer_use_safety("click checkout and pay $49 now");
        assert!(pay.needs_confirm);
        assert_eq!(pay.tool, "payment_action");
    }

    #[test]
    fn extracts_radar_weather_news_and_docs_from_briefing_card() {
        let card = ActivityCardRecord {
            id: "brief-1".into(),
            kind: "watch".into(),
            connector: "briefing:morning".into(),
            status: "open".into(),
            title: "Morning Briefing".into(),
            body: String::new(),
            summary: Some("Overnight markets firm.".into()),
            recipient: Some("Uma".into()),
            contact_key: None,
            timestamp: Some("2026-12-21T08:00:00Z".into()),
            created_at_unix: 1_797_840_000,
            card_id: None,
            payload_sha256: None,
            action_id: None,
            undo_until_unix: None,
            url: None,
            meta: json!({
                "charts": [
                    { "symbol": "NVDA", "name": "NVIDIA", "price": 148.2, "change_pct": 2.4 },
                    { "symbol": "BTC", "name": "Bitcoin", "price": 98400.0, "change_pct": -1.1, "asset_class": "crypto" }
                ],
                "weather": {
                    "location": "Austin, TX",
                    "temp_c": "21",
                    "feels_like_c": "20",
                    "condition": "Partly Cloudy",
                    "humidity_pct": "48",
                    "wind_kmph": "12",
                    "hi_c": "25",
                    "lo_c": "14",
                    "uv_index": 5
                },
                "news": [
                    {
                        "title": "Rust GPU rendering hits 120fps",
                        "source": "TrendKia",
                        "category": "AI & Dev",
                        "sentiment": "positive",
                        "summary": "Native UI cuts RAM by 75%.",
                        "what_it_means": "Zero WebView overhead."
                    }
                ],
                "docs": [
                    { "doc_type": "10-Q", "title": "NVDA Q4 Filing", "source": "SEC", "date": "Dec 2026" }
                ]
            }),
        };

        assert_eq!(
            GreetingSlot::parse_connector(&card.connector, &card.title),
            Some(GreetingSlot::Morning)
        );
        let charts = extract_radar_charts_from_card(&card);
        assert_eq!(charts.len(), 2);
        assert_eq!(charts[0].symbol, "NVDA");
        assert!(!charts[0].closes.is_empty());

        let w = extract_weather_from_card(&card).expect("weather");
        assert_eq!(w.location, "Austin, TX");
        assert_eq!(w.temp_c, 21.0);
        assert_eq!(w.hourly.len(), 6);
        assert_eq!(w.hourly[0].label, "Now");

        // Prose fallback on Markets & Global Radar card extracts BOTH weather AND market charts
        let prose_card = ActivityCardRecord {
            id: "radar-prose".into(),
            kind: "watch".into(),
            connector: "research".into(),
            status: "open".into(),
            title: "Markets & Global Radar".into(),
            body: "Weather in Santa Rosa: 27°C (Drizzle, high 27°C / low 26°C, humidity 85%). In markets, S&P 500 is at 7318 (down 0.4%), Gold Feb 27 is at 3602 (down 0.1%), Crude Oil Feb 27 is at 84 (down 0.6%).".into(),
            summary: None,
            recipient: None,
            contact_key: None,
            timestamp: None,
            created_at_unix: 0,
            card_id: None,
            payload_sha256: None,
            action_id: None,
            undo_until_unix: None,
            url: None,
            meta: json!({}),
        };
        let pw = extract_weather_from_card(&prose_card).expect("prose weather");
        assert_eq!(pw.location, "Santa Rosa");
        assert_eq!(pw.temp_c, 27.0);
        assert_eq!(pw.condition, "Drizzle");
        assert_eq!(pw.hi_c, 27.0);
        assert_eq!(pw.lo_c, 26.0);
        assert_eq!(pw.humidity_pct, 85.0);
        assert_eq!(pw.hourly.len(), 6);

        let pm = extract_radar_charts_from_card(&prose_card);
        assert_eq!(pm.len(), 3);
        assert_eq!(pm[0].symbol, "^GSPC");
        assert!((pm[0].price - 7318.0).abs() < 0.1);
        assert!((pm[0].change_pct - (-0.4)).abs() < 0.01);
        assert_eq!(pm[1].symbol, "XAU");
        assert_eq!(pm[2].symbol, "CL=F");

        // Non-weather research radar card extracts pipe-delimited news and NO false weather
        let news_only = ActivityCardRecord {
            body: "AI: White House tells agencies to police AI with the laws they already have (In a memo released Tuesday.) | AI enters its voice era as OpenAI, Anthropic and Meta vie to win users (AI developers are betting on voice.)".into(),
            title: "Research Radar · 5 fresh updates".into(),
            ..prose_card
        };
        assert!(extract_weather_from_card(&news_only).is_none());
        let pn = extract_news_from_card(&news_only);
        assert_eq!(pn.len(), 2);
        assert_eq!(pn[0].category, "AI & Dev");

        let news = extract_news_from_card(&card);
        assert_eq!(news.len(), 1);
        assert_eq!(news[0].category, "AI & Dev");

        let docs = extract_docs_from_card(&card);
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].doc_type, "10-Q");
    }

    #[test]
    fn briefing_live_weather_patch_dedupe_health_tips_and_voice_summary() {
        let live_w = LiveWeatherInfo {
            location: "Santa Rosa De Copan".into(),
            local_time: "10:45".into(),
            temp_c: 18.0,
            feels_like_c: 18.0,
            condition: "Light drizzle".into(),
            humidity_pct: 98.0,
            wind_kmph: 10.0,
            hi_c: 19.0,
            lo_c: 14.0,
            uv_index: 1.0,
            hourly: Vec::new(),
        };
        let stale_exec = "Weather in Santa Rosa: 27°C (Clear, high 28°C / low 26°C, humidity 85%). In markets, S&P 500 is at 7431 (up 0.7%).";
        let patched = patch_weather_summary_text(stale_exec, &live_w);
        assert!(patched.contains("Santa Rosa De Copan: 18°C (Light drizzle, high 19°C / low 14°C, humidity 98%)."));
        assert!(patched.contains("S&P 500 is at 7431"));
        assert!(!patched.contains("27°C (Clear"));

        let (ht, lt) = personal_briefing_health_and_life_tips(
            GreetingSlot::Morning,
            "2026-12-25",
            Some(&live_w),
            Some("Ravi"),
            &["Watchman Rust migration".into()],
            &[],
        );
        assert!(ht.contains("Light drizzle") && ht.contains("Santa Rosa De Copan"));
        assert!(lt.contains("Ravi") && lt.contains("Watchman Rust migration"));

        let morning = ActivityCardRecord {
            id: "morning-1".into(),
            kind: "watch".into(),
            connector: "briefing:morning".into(),
            status: "open".into(),
            title: "Good Morning · Uma".into(),
            body: String::new(),
            summary: Some("A morning spark".into()),
            recipient: Some("Uma".into()),
            contact_key: None,
            timestamp: Some("2026-12-25T10:30:00Z".into()),
            created_at_unix: 1798215788,
            card_id: None,
            payload_sha256: None,
            action_id: None,
            undo_until_unix: None,
            url: None,
            meta: json!({
                "executive_summary": stale_exec,
                "voice_summary": format!("Good morning Ravi. {stale_exec}")
            }),
        };
        let dup_radar = ActivityCardRecord {
            id: "research-1".into(),
            kind: "trend".into(),
            connector: "research".into(),
            title: "Markets & Global Radar".into(),
            created_at_unix: 1798215774,
            ..morning.clone()
        };
        let kept = dedupe_daily_feed_cards(&[dup_radar, morning.clone()]);
        assert_eq!(kept, vec![1], "duplicate Markets & Global Radar card must fold into Morning Briefing");

        let voice = build_card_voice_summary(
            &morning,
            Some(&live_w),
            Some(&patched),
            Some(&ht),
            Some(&lt),
            &[],
            &[],
        );
        assert!(voice.contains("Santa Rosa De Copan: 18°C"));
        assert!(voice.contains("Health note:"));
        assert!(voice.contains("Personal focus:"));
    }

    /// Verifies an overnight Good Night wrap-up (00:11 local time) and UTC-shifted previous-evening
    /// cards belong strictly to Yesterday (`2026-12-29`), never Today (`2026-12-30`).
    /// Topic: tests
    #[test]
    fn overnight_good_night_and_utc_shifted_cards_stay_in_yesterday() {
        let cst_offset = -6 * 3600;
        let mk = |id: &str, conn: &str, title: &str, ts: i64| ActivityCardRecord {
            id: id.into(), kind: "briefing".into(), connector: conn.into(), title: title.into(),
            summary: None, body: String::new(), status: String::new(), timestamp: None,
            created_at_unix: ts, card_id: None, payload_sha256: None, action_id: None,
            undo_until_unix: None, url: None, contact_key: None, recipient: None, meta: json!({}),
        };
        let night_wrap = mk("n1", "briefing:night", "Good Night Wrap-Up · Uma", 1798611107);
        assert!(card_belongs_to_local_day(&night_wrap, "2026-12-29", cst_offset));
        assert!(!card_belongs_to_local_day(&night_wrap, "2026-12-30", cst_offset));
        let prev_evening = mk("s1", "social", "Social Growth Radar", 1798591641);
        assert!(card_belongs_to_local_day(&prev_evening, "2026-12-29", cst_offset));
        assert!(!card_belongs_to_local_day(&prev_evening, "2026-12-30", cst_offset));
    }
}
