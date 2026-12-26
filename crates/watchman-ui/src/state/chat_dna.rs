//! Proactive Missing-DNA Questions & Auto-Save Writeback for Personal Chat (`assistantModes.ts` +
//! `personalTools.ts` 1:1):
//! - Computes unfilled User DNA fields across all 30 canonical fields in `USER_DNA_GROUPS`
//!   (11 groups from `memory-engine.json`) with alias resolution (`birth_date`↔`dob`,
//!   `city`/`location`↔`place`, `role`/`occupation`↔`job`, `basic.name`/`identity.name`↔`name`,
//!   and `dna_relationships` for `people.family`/`people.friends`) — zero 14-row cap!
//! - Rotates one target missing DNA field per minute (`missing[(now_ms / 60_000) % missing.len()]`).
//! - Compiles the Personal Chat DNA system prompt with known owner context + `MANDATORY DNA FILLING TASK`
//!   (cleanly suppressed for Uma Live, Computer Use, "stop asking" requests, urgent errors/crashes,
//!   or when all 30 fields are already filled).
//! - Extracts & strips fenced ```` ```watchman ... ``` ```` JSON-lines blocks from AI replies and executes
//!   `save_dna_field`, `set_relationship`, and `track_interest` against `inmem`, syncing Profile
//!   fields (`name`, `place`, `country`, `job`, `interests`, `dob`) when empty.

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use watchman_engine::{
    DnaRelationshipRecord, DnaSnapshotRecord, PersonalAssistantSettings, USER_DNA_GROUPS,
    UserProfileRecord, UserProfileResponse, UserProfileStatus, app_log_line, current_unix_ms,
    fetch_dna_snapshot_full, fetch_recent_user_chat_questions, fetch_user_profile_typed,
    parse_interests_csv, read_relationship_aliases, record_uma_learning_entry,
    save_chat_dna_identity_field, save_user_profile_typed, upsert_chat_dna_interest,
    upsert_chat_dna_relationship,
};

use super::{UmaChatTarget, WatchmanState};

pub const MAX_WATCHMAN_DNA_ACTIONS: usize = 12;

/// Exact 1:1 `haruQueuePrewarm.ts::COMPUTER_USE_QUIET_MODE_RULE`.
pub const COMPUTER_USE_QUIET_MODE_RULE: &str = "COMPUTER-USE EXECUTION MODE (STRICT):\n\
- Follow ONLY the user's exact desktop/browser task. Execute chained steps cleanly in order.\n\
- Do NOT ask any DNA, personal curiosity, or 'by the way' follow-up questions.\n\
- Do NOT add unsolicited suggestions, tips, or life-coaching chatter.\n\
- Confirm completion in ONE crisp sentence (<= 10 words, e.g. 'Opened YouTube in Chrome.' or 'Searching YouTube for Inception in Chrome.').";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MissingDnaField {
    pub field_id: String,
    pub group: &'static str,
    pub group_label: &'static str,
    pub label: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WatchmanDnaAction {
    SaveDnaField {
        field_id: String,
        group: String,
        value: String,
    },
    SetRelationship {
        display_name: String,
        relation: Option<String>,
        channel: Option<String>,
        handle: Option<String>,
        aliases: Vec<String>,
        media_sharing: Option<String>,
        notes: Option<String>,
    },
    TrackInterest {
        id: Option<String>,
        name: String,
        kind: Option<String>,
        symbol: Option<String>,
        status: Option<String>,
        breaking_news_alerts: bool,
    },
    RecordMistake {
        topic: String,
        mistake: String,
        fix: Option<String>,
    },
    RecordLesson {
        topic: String,
        lesson: String,
        do_rule: Option<String>,
    },
    RecordTodo {
        topic: String,
        title: String,
        due_iso: Option<String>,
    },
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct AskedDnaHistoryStore {
    /// Map of `field_id` -> last unix ms when Uma asked about this missing DNA field.
    #[serde(default)]
    asked_fields: BTreeMap<String, i64>,
    /// Recent user-asked questions across chats (newest last, capped at 30).
    #[serde(default)]
    recent_user_questions: Vec<String>,
}

fn asked_dna_history_path() -> PathBuf {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    home.join(".incord")
        .join("watchman")
        .join("asked-dna-questions.json")
}

fn load_asked_dna_history() -> AskedDnaHistoryStore {
    let path = asked_dna_history_path();
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<AskedDnaHistoryStore>(&s).ok())
        .unwrap_or_default()
}

fn save_asked_dna_history(store: &AskedDnaHistoryStore) {
    let path = asked_dna_history_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(store) {
        let _ = std::fs::write(&path, json);
    }
}

/// Records the latest user question and (if chosen) the target DNA field asked this turn
/// into `~/.incord/watchman/asked-dna-questions.json` so Uma remembers across chats & restarts.
fn record_turn_history_and_asked_field(user_text: &str, asked_field_id: Option<&str>, now_ms: i64) {
    let mut store = load_asked_dna_history();
    let mut dirty = false;
    let clean_q: String = user_text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let low_q = clean_q.to_ascii_lowercase();
    if clean_q.len() >= 10
        && !matches!(
            low_q.as_str(),
            "hi" | "hello" | "hey" | "ok" | "okay" | "thanks" | "thank you" | "yes" | "no"
        )
    {
        let clipped: String = if clean_q.chars().count() > 140 {
            format!("{}…", clean_q.chars().take(137).collect::<String>())
        } else {
            clean_q
        };
        if !store
            .recent_user_questions
            .iter()
            .any(|q| q.eq_ignore_ascii_case(&clipped))
        {
            store.recent_user_questions.push(clipped);
            if store.recent_user_questions.len() > 30 {
                let drop_n = store.recent_user_questions.len() - 30;
                store.recent_user_questions.drain(0..drop_n);
            }
            dirty = true;
        }
    }
    if let Some(fid) = asked_field_id.map(str::trim).filter(|s| !s.is_empty()) {
        store.asked_fields.insert(fid.to_ascii_lowercase(), now_ms);
        dirty = true;
    }
    if dirty {
        save_asked_dna_history(&store);
    }
}

/// Picks ONE missing DNA field, strictly prioritizing fields NOT yet asked in `asked_fields`
/// before ever revisiting older asked fields (`asked_fields` sorted oldest-first when all tried).
pub fn pick_turn_dna_field_avoiding_asked<'a>(
    missing: &'a [MissingDnaField],
    asked_fields: &BTreeMap<String, i64>,
    now_ms: i64,
) -> Option<&'a MissingDnaField> {
    if missing.is_empty() {
        return None;
    }
    let unasked: Vec<&MissingDnaField> = missing
        .iter()
        .filter(|f| !asked_fields.contains_key(&f.field_id.to_ascii_lowercase()))
        .collect();
    if !unasked.is_empty() {
        let minute_bucket = (now_ms.max(0) as u64) / 60_000;
        return unasked.get((minute_bucket as usize) % unasked.len()).copied();
    }
    // Every missing field was asked at least once: pick the one asked longest ago.
    missing.iter().min_by_key(|f| {
        asked_fields
            .get(&f.field_id.to_ascii_lowercase())
            .copied()
            .unwrap_or(0)
    })
}

fn is_raw_phone_or_jid(name: &str) -> bool {
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '(' | ')' | '-'))
        .collect();
    if cleaned.is_empty() || cleaned.contains('@') {
        return true;
    }
    let digits_only = cleaned.trim_start_matches('+');
    digits_only.len() >= 6 && digits_only.chars().all(|c| c.is_ascii_digit() || c == '.')
}

fn rank_relationships_for_context<'a>(
    rels: &'a [DnaRelationshipRecord],
    owner_name: Option<&str>,
) -> Vec<&'a DnaRelationshipRecord> {
    let owner_low = owner_name.unwrap_or("").trim().to_ascii_lowercase();
    let owner_first = owner_low.split_whitespace().next().unwrap_or("");
    let mut scored: Vec<(i32, usize, &DnaRelationshipRecord)> = rels
        .iter()
        .enumerate()
        .filter_map(|(idx, r)| {
            let name = r.display_name.trim();
            if name.is_empty() {
                return None;
            }
            let low_name = name.to_ascii_lowercase();
            let rel = r.relation.trim().to_ascii_lowercase();
            let tier = r.tier.trim().to_ascii_lowercase();
            if !owner_low.is_empty()
                && (low_name == owner_low
                    || (owner_first.len() >= 3 && low_name == owner_first && rel == "contact"))
            {
                return None;
            }
            let mut score = 0i32;
            if tier == "vip" {
                score += 100;
            } else if tier == "close" {
                score += 70;
            }
            if is_family_relation(&rel) || is_friend_relation(&rel) {
                score += 80;
            } else if !rel.is_empty() && rel != "contact" {
                score += 40;
            }
            if r.locked_by_owner {
                score += 30;
            }
            if is_raw_phone_or_jid(name) {
                score -= 120;
            } else {
                score += 20;
            }
            (score > -40).then_some((score, idx, r))
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    scored.into_iter().map(|(_, _, r)| r).collect()
}

fn is_trivial_chat_echo(platform: &str, signal: &str) -> bool {
    let cleaned = signal.trim();
    if cleaned.is_empty() {
        return true;
    }
    if platform.eq_ignore_ascii_case("watchman_chat") && cleaned.len() < 40 {
        return true;
    }
    false
}

fn build_proactive_uma_topic_context(
    user_text: &str,
    dna_snapshot: Option<&DnaSnapshotRecord>,
) -> Option<String> {
    let snap = dna_snapshot?;
    let query_tokens: Vec<String> = user_text
        .to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| w.len() >= 3)
        .map(String::from)
        .collect();
    if query_tokens.is_empty() {
        return None;
    }
    let mut scored: Vec<(usize, String)> = Vec::new();
    for entry in &snap.dna_identity {
        let fid = entry.field_id.to_ascii_lowercase();
        let grp = entry.group.to_ascii_lowercase();
        let is_mistake = grp == "agent_mistakes" || fid.starts_with("uma.mistake:");
        let is_lesson = grp == "agent_lessons" || fid.starts_with("uma.lesson:");
        let is_todo = fid.starts_with("uma.todo:");
        if !is_mistake && !is_lesson && !is_todo {
            continue;
        }
        let body = entry.value.trim();
        if body.is_empty() {
            continue;
        }
        let low_body = format!("{fid} {body}").to_ascii_lowercase();
        let hits = query_tokens
            .iter()
            .filter(|qt| low_body.contains(qt.as_str()))
            .count();
        let score = hits * 3 + usize::from(is_todo && low_body.contains("due:"));
        if score == 0 {
            continue;
        }
        let tag = if is_mistake {
            "MISTAKE — NEVER REPEAT"
        } else if is_lesson {
            "LESSON — FOLLOW"
        } else {
            "OPEN TODO"
        };
        scored.push((score, format!("- [{tag}] {body}")));
    }
    if scored.is_empty() {
        return None;
    }
    scored.sort_by_key(|a| std::cmp::Reverse(a.0));
    let lines: Vec<String> = scored.into_iter().take(8).map(|(_, l)| l).collect();
    Some(format!(
        "Topic-matched Uma Mistakes, Lessons & Todos (automatically provided — apply BEFORE acting; NEVER repeat a recorded mistake):\n{}",
        lines.join("\n")
    ))
}

fn daily_psychology_insight(now_ms: i64) -> &'static str {
    const INSIGHTS: &[&str] = &[
        "Waiting 60-90 minutes after waking before your first coffee lets natural cortisol clear adenosine, avoiding the afternoon crash.",
        "Just 5 minutes of brisk morning movement lifts prefrontal blood flow and baseline dopamine far better than checking notifications.",
        "Psychologists call the lag after switching tasks 'attention residue' — even a 30-second notification peek leaves focus stuck for 15-20 minutes.",
        "Walking for 5 minutes away from your screen boosts creative problem-solving by ~60% by letting your default mode network connect ideas.",
        "Relationship researcher John Gottman found turning toward tiny everyday bids for connection predicts close family bonds more than grand gestures.",
        "The Zeigarnik effect keeps unfinished tasks looping in working memory — jotting down the exact next tiny step lets your brain relax.",
        "Two quick nose inhales followed by one slow exhale (the physiological sigh) is the fastest proven real-time nervous system reset.",
        "Spending 3 minutes writing tomorrow's to-do list before sleep helps people fall asleep significantly faster than journaling past work.",
    ];
    let idx = ((now_ms.max(0) as u64) / 3_600_000) as usize % INSIGHTS.len();
    INSIGHTS[idx]
}

#[derive(Clone, Debug, Default)]
pub struct WatchmanDnaApplyResult {
    pub clean_reply: String,
    pub saved_count: usize,
    pub updated_profile: Option<UserProfileResponse>,
    pub updated_snapshot: Option<DnaSnapshotRecord>,
}

#[derive(Clone, Debug)]
pub struct ChatDnaTurnInputs {
    pub is_personal: bool,
    pub assistant_name: String,
    pub assistant_settings: PersonalAssistantSettings,
    pub cached_profile: UserProfileRecord,
    pub cached_snapshot: DnaSnapshotRecord,
    pub local_recent_questions: Vec<String>,
    pub today_feed_summaries: Vec<String>,
    pub uma_live_active: bool,
    pub cu_active: bool,
}

fn is_family_relation(rel: &str) -> bool {
    let low = rel.trim().to_ascii_lowercase();
    if low.is_empty() {
        return false;
    }
    const TOKENS: &[&str] = &[
        "wife",
        "husband",
        "spouse",
        "partner",
        "mom",
        "mother",
        "dad",
        "father",
        "son",
        "daughter",
        "kid",
        "child",
        "brother",
        "sister",
        "family",
        "aunt",
        "uncle",
        "cousin",
        "grandmother",
        "grandfather",
        "in_law",
    ];
    TOKENS.iter().any(|tok| low.contains(tok))
}

fn is_friend_relation(rel: &str) -> bool {
    let low = rel.trim().to_ascii_lowercase();
    if low.is_empty() {
        return false;
    }
    const TOKENS: &[&str] = &[
        "friend",
        "colleague",
        "coworker",
        "business_partner",
        "co_founder",
        "cofounder",
        "mentor",
        "neighbor",
    ];
    TOKENS.iter().any(|tok| low.contains(tok))
}

/// Computes the exact list of unfilled fields across all 30 canonical User DNA fields
/// (`USER_DNA_GROUPS`) by cross-checking `UserProfileRecord` + `DnaSnapshotRecord`
/// (with alias normalization and NO row cap).
pub fn list_missing_user_dna_fields(
    user_profile: Option<&UserProfileRecord>,
    dna_snapshot: Option<&DnaSnapshotRecord>,
) -> Vec<MissingDnaField> {
    let mut filled: HashSet<String> = HashSet::new();

    if let Some(p) = user_profile {
        if !p.name.trim().is_empty() {
            filled.insert("name".into());
            filled.insert("profile.name".into());
        }
        if !p.place.trim().is_empty() {
            filled.insert("place".into());
            filled.insert("profile.place".into());
        }
        if !p.country.trim().is_empty() {
            filled.insert("country".into());
            filled.insert("profile.country".into());
        }
        if !p.dob.trim().is_empty() {
            filled.insert("dob".into());
            filled.insert("profile.dob".into());
        }
        if !p.job.trim().is_empty() {
            filled.insert("job".into());
            filled.insert("profile.job".into());
        }
        if p.interests.iter().any(|s| !s.trim().is_empty()) {
            filled.insert("interests".into());
            filled.insert("profile.interests".into());
        }
    }

    let mut has_family = false;
    let mut has_friends = false;

    if let Some(snap) = dna_snapshot {
        for entry in &snap.dna_identity {
            if entry.value.trim().is_empty() {
                continue;
            }
            let fid = entry.field_id.trim().to_ascii_lowercase();
            let grp = entry.group.trim().to_ascii_lowercase();
            if fid.is_empty() {
                continue;
            }
            filled.insert(fid.clone());
            let tail = fid.rsplit('.').next().unwrap_or(&fid).to_string();
            filled.insert(tail.clone());
            if !grp.is_empty() {
                filled.insert(format!("{grp}.{tail}"));
            }
            match tail.as_str() {
                "birth_date" | "dob" => {
                    filled.insert("dob".into());
                    filled.insert("profile.dob".into());
                }
                "city" | "location" | "place" => {
                    filled.insert("place".into());
                    filled.insert("profile.place".into());
                }
                "role" | "occupation" | "job" => {
                    filled.insert("job".into());
                    filled.insert("profile.job".into());
                }
                "name" if fid == "basic.name" || fid == "identity.name" || fid == "profile.name" || fid == "name" => {
                    filled.insert("name".into());
                    filled.insert("profile.name".into());
                }
                "family" => {
                    has_family = true;
                }
                "friends" => {
                    has_friends = true;
                }
                _ => {}
            }
        }
        for rel in &snap.dna_relationships {
            if is_family_relation(&rel.relation) {
                has_family = true;
            }
            if is_friend_relation(&rel.relation) {
                has_friends = true;
            }
        }
    }

    let mut missing = Vec::new();
    for group in USER_DNA_GROUPS {
        for field in group.fields {
            let fid = format!("{}.{}", group.id, field.id).to_ascii_lowercase();
            let short_id = field.id.to_ascii_lowercase();
            if group.id == "people" && short_id == "family" {
                if !has_family && !filled.contains(&fid) && !filled.contains("family") {
                    missing.push(MissingDnaField {
                        field_id: fid,
                        group: group.id,
                        group_label: group.label,
                        label: field.label,
                    });
                }
                continue;
            }
            if group.id == "people" && short_id == "friends" {
                if !has_friends && !filled.contains(&fid) && !filled.contains("friends") {
                    missing.push(MissingDnaField {
                        field_id: fid,
                        group: group.id,
                        group_label: group.label,
                        label: field.label,
                    });
                }
                continue;
            }
            if !filled.contains(&fid) && !filled.contains(&short_id) {
                missing.push(MissingDnaField {
                    field_id: fid,
                    group: group.id,
                    group_label: group.label,
                    label: field.label,
                });
            }
        }
    }
    missing
}

/// Rotates one target missing User DNA field per minute (`missing[(now_ms / 60_000) % missing.len()]`).
pub fn pick_turn_dna_field(
    missing: &[MissingDnaField],
    now_ms: i64,
) -> Option<&MissingDnaField> {
    if missing.is_empty() {
        return None;
    }
    let minute_bucket = (now_ms.max(0) as u64) / 60_000;
    let idx = (minute_bucket as usize) % missing.len();
    missing.get(idx)
}

/// True when proactive DNA questions must be skipped for this turn:
/// - Uma Live voice/video session active
/// - Computer Use active
/// - User explicitly asks to stop asking questions
/// - Urgent error / crash / outage debugging
pub fn should_suppress_dna_questions(
    user_text: &str,
    uma_live_active: bool,
    cu_active: bool,
) -> bool {
    if uma_live_active || cu_active {
        return true;
    }
    let low = user_text.trim().to_ascii_lowercase();
    if low.is_empty() {
        return false;
    }
    const STOP_ASKING: &[&str] = &[
        "stop asking",
        "don't ask",
        "dont ask",
        "do not ask",
        "no questions",
        "no more questions",
        "quit asking",
        "stop questioning",
    ];
    if STOP_ASKING.iter().any(|p| low.contains(p)) {
        return true;
    }
    const URGENT_CRASH: &[&str] = &[
        "panic",
        "panicked at",
        "stack trace",
        "stacktrace",
        "segfault",
        "segmentation fault",
        "fatal error",
        "crash",
        "crashed",
        "crashing",
        "production down",
        "server down",
        "outage",
        "urgent error",
        "traceback",
        "exception in thread",
        "500 internal server",
    ];
    URGENT_CRASH.iter().any(|p| low.contains(p))
}

fn format_known_owner_summary(
    user_profile: Option<&UserProfileRecord>,
    dna_snapshot: Option<&DnaSnapshotRecord>,
) -> Vec<String> {
    let mut lines = Vec::new();
    let mut seen_keys: HashSet<String> = HashSet::new();

    if let Some(p) = user_profile {
        if !p.name.trim().is_empty() {
            lines.push(format!("- Name: {}", p.name.trim()));
            seen_keys.insert("name".into());
            seen_keys.insert("profile.name".into());
            seen_keys.insert("basic.name".into());
            seen_keys.insert("identity.name".into());
        }
        if !p.place.trim().is_empty() {
            lines.push(format!("- Location: {}", p.place.trim()));
            seen_keys.insert("place".into());
            seen_keys.insert("profile.place".into());
            seen_keys.insert("city".into());
        }
        if !p.country.trim().is_empty() {
            lines.push(format!("- Country: {}", p.country.trim()));
            seen_keys.insert("country".into());
            seen_keys.insert("profile.country".into());
        }
        if !p.job.trim().is_empty() {
            lines.push(format!("- Work / Role: {}", p.job.trim()));
            seen_keys.insert("job".into());
            seen_keys.insert("profile.job".into());
            seen_keys.insert("role".into());
        }
        if !p.interests.is_empty() {
            lines.push(format!("- Interests: {}", p.interests.join(", ")));
            seen_keys.insert("interests".into());
            seen_keys.insert("profile.interests".into());
        }
        if !p.dob.trim().is_empty() {
            lines.push(format!("- Date of birth: {}", p.dob.trim()));
            seen_keys.insert("dob".into());
            seen_keys.insert("profile.dob".into());
            seen_keys.insert("birth_date".into());
        }
    }

    if let Some(snap) = dna_snapshot {
        for entry in &snap.dna_identity {
            if entry.superseded_by.is_some() {
                continue;
            }
            let val = entry.value.trim();
            let fid = entry.field_id.trim();
            if val.is_empty() || fid.is_empty() {
                continue;
            }
            let low_fid = fid.to_ascii_lowercase();
            // Uma mistakes/lessons/todos are injected separately via topic matching
            if low_fid.starts_with("uma.mistake:")
                || low_fid.starts_with("uma.lesson:")
                || low_fid.starts_with("uma.todo:")
            {
                continue;
            }
            let tail = low_fid.rsplit('.').next().unwrap_or(&low_fid).to_string();
            if seen_keys.contains(&low_fid) || seen_keys.contains(&tail) {
                continue;
            }
            seen_keys.insert(low_fid);
            seen_keys.insert(tail);
            lines.push(format!("- {fid}: {val}"));
        }
        let owner_name = user_profile
            .map(|p| p.name.trim())
            .filter(|s| !s.is_empty());
        let ranked_rels = rank_relationships_for_context(&snap.dna_relationships, owner_name);
        if !ranked_rels.is_empty() {
            let rels: Vec<String> = ranked_rels
                .into_iter()
                .take(12)
                .map(|r| {
                    let aliases = read_relationship_aliases(&r.tone_notes);
                    let aka = if aliases.is_empty() {
                        String::new()
                    } else {
                        format!(" [aka: {}]", aliases.join(", "))
                    };
                    let mut flags = Vec::new();
                    if !r.tier.trim().is_empty() {
                        flags.push(format!("tier={}", r.tier.trim()));
                    }
                    if !r.language.trim().is_empty() {
                        flags.push(format!("lang={}", r.language.trim()));
                    }
                    if r.owner_only {
                        flags.push("owner_only".into());
                    } else if !r.reply_policy.trim().is_empty() {
                        flags.push(format!("policy={}", r.reply_policy.trim()));
                    }
                    let flag_s = if flags.is_empty() {
                        String::new()
                    } else {
                        format!("; {}", flags.join(", "))
                    };
                    format!(
                        "{}{} ({}{})",
                        r.display_name.trim(),
                        aka,
                        if r.relation.trim().is_empty() {
                            "contact"
                        } else {
                            r.relation.trim()
                        },
                        flag_s
                    )
                })
                .collect();
            lines.push(format!(
                "- VIP family & key people (real saved DNA — use names naturally, never invent): {}",
                rels.join(" | ")
            ));
        }
        if !snap.dna_interests_holdings.is_empty() {
            let holdings: Vec<String> = snap
                .dna_interests_holdings
                .iter()
                .filter(|h| !h.name.trim().is_empty() || !h.symbol.trim().is_empty())
                .take(16)
                .map(|h| {
                    let base = if !h.symbol.trim().is_empty() && !h.name.trim().is_empty() {
                        format!("{} ({})", h.name.trim(), h.symbol.trim())
                    } else if !h.name.trim().is_empty() {
                        h.name.trim().to_string()
                    } else {
                        h.symbol.trim().to_string()
                    };
                    if !h.status.trim().is_empty() {
                        format!("{base} [{}]", h.status.trim())
                    } else {
                        base
                    }
                })
                .collect();
            if !holdings.is_empty() {
                lines.push(format!(
                    "- Tracked interests & holdings (alert/brief only — never trade): {}",
                    holdings.join(", ")
                ));
            }
        }
        if !snap.dna_learning_map.is_empty() {
            let topics: Vec<String> = snap
                .dna_learning_map
                .iter()
                .filter(|t| !t.topic_id.trim().is_empty())
                .take(8)
                .map(|t| {
                    let mut s = format!(
                        "{} ({}, level={})",
                        t.topic_id.trim(),
                        if t.domain.trim().is_empty() {
                            "General"
                        } else {
                            t.domain.trim()
                        },
                        if t.level.trim().is_empty() {
                            "unspecified"
                        } else {
                            t.level.trim()
                        }
                    );
                    if !t.goal.trim().is_empty() {
                        s.push_str(&format!(" — Goal: {}", t.goal.trim()));
                    }
                    s
                })
                .collect();
            if !topics.is_empty() {
                lines.push(format!("- Learning goals (dna_learning_map): {}", topics.join(" | ")));
            }
        }
        if !snap.dna_platform_voice.is_empty() {
            let voices: Vec<String> = snap
                .dna_platform_voice
                .iter()
                .filter(|v| !v.platform.trim().is_empty())
                .take(6)
                .map(|v| {
                    let langs = if v.languages.is_empty() {
                        "en".to_string()
                    } else {
                        v.languages.join("/")
                    };
                    format!(
                        "{} ({langs}, formality {:.1}, directness {:.1})",
                        v.platform.trim(),
                        v.formality,
                        v.directness
                    )
                })
                .collect();
            if !voices.is_empty() {
                lines.push(format!("- Platform voice DNA: {}", voices.join(" | ")));
            }
        }
        let episodic_lines: Vec<String> = snap
            .dna_events_episodic
            .iter()
            .filter(|ev| !is_trivial_chat_echo(&ev.platform, &ev.distilled_signal))
            .take(10)
            .map(|ev| {
                let plat = if ev.platform.trim().is_empty() {
                    "personal"
                } else {
                    ev.platform.trim()
                };
                let sig: String = ev.distilled_signal.trim().chars().take(200).collect();
                format!("[{plat}] {sig}")
            })
            .collect();
        if !episodic_lines.is_empty() {
            lines.push(format!(
                "- Recent saved episodic DNA memory (WhatsApp/Email/life context): {}",
                episodic_lines.join(" ; ")
            ));
        }
    }
    lines
}

/// Builds the Personal Chat DNA system prompt using the current clock.
pub fn build_personal_chat_dna_system_prompt(
    assistant_name: &str,
    user_profile: Option<&UserProfileRecord>,
    dna_snapshot: Option<&DnaSnapshotRecord>,
    user_text: &str,
    uma_live_active: bool,
    cu_active: bool,
) -> Option<String> {
    build_personal_chat_dna_system_prompt_at(
        assistant_name,
        user_profile,
        dna_snapshot,
        user_text,
        uma_live_active,
        cu_active,
        current_unix_ms(),
    )
}

/// Deterministic variant of `build_personal_chat_dna_system_prompt` accepting explicit `now_ms`.
pub fn build_personal_chat_dna_system_prompt_at(
    assistant_name: &str,
    user_profile: Option<&UserProfileRecord>,
    dna_snapshot: Option<&DnaSnapshotRecord>,
    user_text: &str,
    uma_live_active: bool,
    cu_active: bool,
    now_ms: i64,
) -> Option<String> {
    let assistant = if assistant_name.trim().is_empty() {
        "Uma"
    } else {
        assistant_name.trim()
    };

    let mut sections: Vec<String> = Vec::new();
    let known_lines = format_known_owner_summary(user_profile, dna_snapshot);
    if !known_lines.is_empty() {
        sections.push(format!(
            "You are {assistant}, the owner's personal AI assistant. Known Owner Profile & User DNA (remember and use naturally — never invent facts):\n{}",
            known_lines.join("\n")
        ));
    }

    let missing = list_missing_user_dna_fields(user_profile, dna_snapshot);
    let effective_cu = cu_active || watchman_engine::is_computer_use_prompt(user_text);
    let suppress_questions = should_suppress_dna_questions(user_text, uma_live_active, effective_cu);

    if effective_cu {
        sections.push(COMPUTER_USE_QUIET_MODE_RULE.to_string());
    }

    if !suppress_questions && let Some(target) = pick_turn_dna_field(&missing, now_ms) {
        let others: Vec<String> = missing
            .iter()
            .filter(|f| f.field_id != target.field_id)
            .take(4)
            .map(|f| format!("{} (`{}`)", f.label, f.field_id))
            .collect();
        let mut block = vec![
            format!(
                "PERSONALIZED CONVERSATION & ORGANIC DNA WEAVING ({} User DNA fields still empty):",
                missing.len()
            ),
            "- ALWAYS USE REAL DATA IN EVERY REPLY: Actively weave the owner's known DNA (work, interests, location, relationships, holdings, past questions) and any retrieved AI Knowledge Base guidance/humor/domain cards into your answer so it feels genuinely insightful, warm, witty, and grounded — NEVER give a flat, static, or generic reply.".into(),
            format!(
                "- OPTIONAL NATURAL DNA CURIOSITY: Target empty field is **{}** (group: `{}`, field_id: `{}`). ONLY ask about it if you can bridge naturally from what the user just said and what you ALREADY know about them (never bolt on a disconnected survey or redundant question!).",
                target.label, target.group, target.field_id
            ),
        ];
        if !others.is_empty() {
            block.push(format!(
                "- Other empty DNA fields if one fits the conversation better: {}.",
                others.join(", ")
            ));
        }
        block.push(
            "- AUTO-SAVE USER DNA IMMEDIATELY: Whenever the user shares ANY personal fact matching a DNA field, emit a fenced ```watchman``` JSON-lines block (stripped before display):"
                .into(),
        );
        block.push("```watchman".into());
        block.push(format!(
            r#"{{"tool":"save_dna_field","args":{{"field_id":"{}","group":"{}","value":"<concise fact in the user's words>"}}}}"#,
            target.field_id, target.group
        ));
        block.push(
            r#"{"tool":"set_relationship","args":{"display_name":"<name>","relation":"<wife|friend|mother|colleague|...>","notes":"<short note>"}}"#
                .into(),
        );
        block.push(
            r#"{"tool":"track_interest","args":{"name":"<topic or symbol>","kind":"topic"}}"#
                .into(),
        );
        block.push("```".into());
        sections.push(block.join("\n"));
    }

    if sections.is_empty() {
        None
    } else {
        Some(sections.join("\n\n"))
    }
}

fn json_str<'a>(obj: &'a serde_json::Map<String, Value>, keys: &[&str]) -> Option<&'a str> {
    for key in keys {
        if let Some(s) = obj.get(*key).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn infer_group_for_field_id(field_id: &str) -> String {
    let low = field_id.trim().to_ascii_lowercase();
    if let Some((prefix, _)) = low.split_once('.')
        && !prefix.is_empty()
    {
        return prefix.to_string();
    }
    for grp in USER_DNA_GROUPS {
        if grp.fields.iter().any(|f| f.id.eq_ignore_ascii_case(&low)) {
            return grp.id.to_string();
        }
    }
    "profile".into()
}

fn parse_watchman_action_line(line: &str) -> Option<WatchmanDnaAction> {
    let val: Value = serde_json::from_str(line).ok()?;
    let obj = val.as_object()?;
    let tool = json_str(obj, &["tool", "name"])?.to_ascii_lowercase();
    let args = obj
        .get("args")
        .or_else(|| obj.get("arguments"))
        .and_then(Value::as_object)?;

    match tool.as_str() {
        "save_dna_field" => {
            let field_id = json_str(args, &["field_id", "fieldId", "id"])?.to_string();
            let value = json_str(args, &["value"])?.to_string();
            let group = json_str(args, &["group"])
                .map(String::from)
                .unwrap_or_else(|| infer_group_for_field_id(&field_id));
            Some(WatchmanDnaAction::SaveDnaField {
                field_id,
                group,
                value,
            })
        }
        "set_relationship" => {
            let display_name =
                json_str(args, &["display_name", "displayName", "name"])?.to_string();
            let relation = json_str(args, &["relation"]).map(String::from);
            let channel = json_str(args, &["channel"]).map(String::from);
            let handle = json_str(args, &["handle"]).map(String::from);
            let media_sharing = json_str(args, &["media_sharing", "mediaSharing"])
                .map(|s| s.to_ascii_lowercase())
                .filter(|s| matches!(s.as_str(), "allow" | "ask" | "deny"));
            let notes = json_str(args, &["notes", "note"]).map(String::from);
            let aliases = match args
                .get("aliases")
                .or_else(|| args.get("nickname"))
                .or_else(|| args.get("aka"))
            {
                Some(Value::Array(arr)) => arr
                    .iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect(),
                Some(Value::String(s)) => s
                    .split([',', ';', '/'])
                    .map(|p| p.trim().to_string())
                    .filter(|p| !p.is_empty())
                    .collect(),
                _ => Vec::new(),
            };
            Some(WatchmanDnaAction::SetRelationship {
                display_name,
                relation,
                channel,
                handle,
                aliases,
                media_sharing,
                notes,
            })
        }
        "track_interest" => {
            let name = json_str(args, &["name", "topic"])?.to_string();
            let id = json_str(args, &["id"]).map(String::from);
            let kind = json_str(args, &["kind"]).map(String::from);
            let symbol = json_str(args, &["symbol"]).map(String::from);
            let status = json_str(args, &["status"]).map(String::from);
            let breaking_news_alerts = args
                .get("breaking_news_alerts")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            Some(WatchmanDnaAction::TrackInterest {
                id,
                name,
                kind,
                symbol,
                status,
                breaking_news_alerts,
            })
        }
        "record_mistake" => {
            let mistake = json_str(args, &["mistake", "summary", "text"])?.to_string();
            let topic = json_str(args, &["topic", "category"])
                .unwrap_or("general")
                .to_string();
            let fix = json_str(args, &["correct_behavior", "avoid_rule", "fix"]).map(String::from);
            Some(WatchmanDnaAction::RecordMistake {
                topic,
                mistake,
                fix,
            })
        }
        "record_lesson" => {
            let lesson = json_str(args, &["lesson", "summary", "text"])?.to_string();
            let topic = json_str(args, &["topic", "category"])
                .unwrap_or("general")
                .to_string();
            let do_rule = json_str(args, &["do_rule", "rule"]).map(String::from);
            Some(WatchmanDnaAction::RecordLesson {
                topic,
                lesson,
                do_rule,
            })
        }
        "record_todo" => {
            let title = json_str(args, &["title", "todo", "text"])?.to_string();
            let topic = json_str(args, &["topic", "category"])
                .unwrap_or("general")
                .to_string();
            let due_iso = json_str(args, &["due_iso", "dueIso", "due"]).map(String::from);
            Some(WatchmanDnaAction::RecordTodo {
                topic,
                title,
                due_iso,
            })
        }
        _ => None,
    }
}

/// Extracts all supported DNA actions from fenced ```` ```watchman ... ``` ```` blocks and returns
/// `(actions, clean_visible_reply)` with ALL ```` ```watchman``` ```` blocks stripped.
pub fn extract_watchman_dna_actions(raw_reply: &str) -> (Vec<WatchmanDnaAction>, String) {
    let mut actions = Vec::new();
    let mut out = String::with_capacity(raw_reply.len());
    let mut rest = raw_reply;

    while let Some(open_idx) = rest.find("```") {
        let after_ticks = &rest[open_idx + 3..];
        let line_end = after_ticks.find('\n');
        let tag_raw = match line_end {
            Some(nl) => after_ticks[..nl].trim(),
            None => after_ticks.trim(),
        };

        if tag_raw.eq_ignore_ascii_case("watchman")
            && let Some(nl) = line_end
        {
            out.push_str(&rest[..open_idx]);
            let body_start = open_idx + 3 + nl + 1;
            let tail = &rest[body_start..];
            if let Some(close_rel) = tail.find("```") {
                let body = &tail[..close_rel];
                for line in body.lines() {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if actions.len() < MAX_WATCHMAN_DNA_ACTIONS
                        && let Some(act) = parse_watchman_action_line(trimmed)
                    {
                        actions.push(act);
                    }
                }
                rest = &tail[close_rel + 3..];
                continue;
            } else {
                // Unclosed ```watchman block at end of reply: still strip & parse lines cleanly
                for line in tail.lines() {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if actions.len() < MAX_WATCHMAN_DNA_ACTIONS
                        && let Some(act) = parse_watchman_action_line(trimmed)
                    {
                        actions.push(act);
                    }
                }
                rest = "";
                break;
            }
        }

        // Not a ```watchman fence — keep verbatim up through the fence opener
        let advance = open_idx + 3 + line_end.map(|nl| nl + 1).unwrap_or(after_ticks.len());
        out.push_str(&rest[..advance]);
        rest = &rest[advance..];
    }
    out.push_str(rest);

    // Collapse 3+ consecutive newlines created by stripped blocks
    let mut collapsed = String::with_capacity(out.len());
    let mut newline_run = 0usize;
    for ch in out.chars() {
        if ch == '\n' {
            newline_run += 1;
            if newline_run <= 2 {
                collapsed.push(ch);
            }
        } else {
            if ch != '\r' {
                newline_run = 0;
            }
            collapsed.push(ch);
        }
    }
    (actions, collapsed.trim().to_string())
}

fn canonical_profile_key(field_id: &str) -> Option<&'static str> {
    let low = field_id.trim().to_ascii_lowercase();
    let tail = low.rsplit('.').next().unwrap_or(&low);
    match tail {
        "name" if low == "name" || low == "profile.name" || low == "basic.name" || low == "identity.name" => {
            Some("name")
        }
        "place" | "city" | "location" => Some("place"),
        "country" => Some("country"),
        "job" | "role" | "occupation" => Some("job"),
        "interests" => Some("interests"),
        "dob" | "birth_date" => Some("dob"),
        _ => None,
    }
}

/// Strips ```` ```watchman ... ``` ```` blocks from `raw_reply`, executes all parsed DNA writeback
/// actions against `inmem`, syncs empty profile fields back to `POST /v1/memory/user/profile`,
/// and logs every write via `app_log_line("chat.dna.save", ...)`.
pub fn extract_and_apply_watchman_dna_actions(raw_reply: &str) -> WatchmanDnaApplyResult {
    let (actions, clean_reply) = extract_watchman_dna_actions(raw_reply);
    if actions.is_empty() {
        return WatchmanDnaApplyResult {
            clean_reply,
            saved_count: 0,
            updated_profile: None,
            updated_snapshot: None,
        };
    }

    let mut saved_count = 0usize;
    let mut pending_profile_patches: Vec<(&'static str, String)> = Vec::new();

    for act in actions {
        match act {
            WatchmanDnaAction::SaveDnaField {
                field_id,
                group,
                value,
            } => {
                match save_chat_dna_identity_field(&field_id, &group, &value) {
                    Ok(()) => {
                        saved_count += 1;
                        app_log_line(
                            "chat.dna.save",
                            &format!("tool=save_dna_field field_id={field_id} group={group}"),
                        );
                        if let Some(pk) = canonical_profile_key(&field_id) {
                            pending_profile_patches.push((pk, value));
                        }
                    }
                    Err(e) => {
                        app_log_line(
                            "chat.dna.save",
                            &format!("tool=save_dna_field field_id={field_id} err={e}"),
                        );
                    }
                }
            }
            WatchmanDnaAction::SetRelationship {
                display_name,
                relation,
                channel,
                handle,
                aliases,
                media_sharing,
                notes,
            } => {
                match upsert_chat_dna_relationship(
                    &display_name,
                    relation.as_deref(),
                    channel.as_deref(),
                    handle.as_deref(),
                    &aliases,
                    media_sharing.as_deref(),
                    notes.as_deref(),
                ) {
                    Ok(cid) => {
                        saved_count += 1;
                        app_log_line(
                            "chat.dna.save",
                            &format!("tool=set_relationship contact_id={cid} name={display_name}"),
                        );
                    }
                    Err(e) => {
                        app_log_line(
                            "chat.dna.save",
                            &format!("tool=set_relationship name={display_name} err={e}"),
                        );
                    }
                }
            }
            WatchmanDnaAction::TrackInterest {
                id,
                name,
                kind,
                symbol,
                status,
                breaking_news_alerts,
            } => {
                match upsert_chat_dna_interest(
                    id.as_deref(),
                    &name,
                    kind.as_deref(),
                    symbol.as_deref(),
                    status.as_deref(),
                    breaking_news_alerts,
                ) {
                    Ok(eid) => {
                        saved_count += 1;
                        app_log_line(
                            "chat.dna.save",
                            &format!("tool=track_interest id={eid} name={name}"),
                        );
                    }
                    Err(e) => {
                        app_log_line(
                            "chat.dna.save",
                            &format!("tool=track_interest name={name} err={e}"),
                        );
                    }
                }
            }
            WatchmanDnaAction::RecordMistake {
                topic,
                mistake,
                fix,
            } => {
                if record_uma_learning_entry("mistake", &topic, &mistake, fix.as_deref(), None)
                    .is_ok()
                {
                    saved_count += 1;
                    app_log_line(
                        "chat.dna.save",
                        &format!("tool=record_mistake topic={topic}"),
                    );
                }
            }
            WatchmanDnaAction::RecordLesson {
                topic,
                lesson,
                do_rule,
            } => {
                if record_uma_learning_entry("lesson", &topic, &lesson, do_rule.as_deref(), None)
                    .is_ok()
                {
                    saved_count += 1;
                    app_log_line(
                        "chat.dna.save",
                        &format!("tool=record_lesson topic={topic}"),
                    );
                }
            }
            WatchmanDnaAction::RecordTodo {
                topic,
                title,
                due_iso,
            } => {
                if record_uma_learning_entry("todo", &topic, &title, None, due_iso.as_deref())
                    .is_ok()
                {
                    saved_count += 1;
                    app_log_line("chat.dna.save", &format!("tool=record_todo topic={topic}"));
                }
            }
        }
    }

    let mut updated_profile: Option<UserProfileResponse> = None;
    if !pending_profile_patches.is_empty() {
        let mut prof = fetch_user_profile_typed()
            .map(|r| r.profile)
            .unwrap_or_default();
        let mut changed = false;
        for (pk, val) in pending_profile_patches {
            let trimmed = val.trim();
            if trimmed.is_empty() {
                continue;
            }
            match pk {
                "name" if prof.name.trim().is_empty() => {
                    prof.name = trimmed.to_string();
                    changed = true;
                }
                "place" if prof.place.trim().is_empty() => {
                    prof.place = trimmed.to_string();
                    changed = true;
                }
                "country" if prof.country.trim().is_empty() => {
                    prof.country = trimmed.to_string();
                    changed = true;
                }
                "job" if prof.job.trim().is_empty() => {
                    prof.job = trimmed.to_string();
                    changed = true;
                }
                "dob" if prof.dob.trim().is_empty() => {
                    prof.dob = trimmed.to_string();
                    changed = true;
                }
                "interests" if prof.interests.is_empty() => {
                    let parsed = parse_interests_csv(trimmed);
                    if !parsed.is_empty() {
                        prof.interests = parsed;
                        changed = true;
                    }
                }
                _ => {}
            }
        }
        if changed && !prof.name.trim().is_empty() {
            match save_user_profile_typed(&prof) {
                Ok(resp) => {
                    app_log_line("chat.dna.save", "synced_user_profile=ok");
                    updated_profile = Some(resp);
                }
                Err(e) => {
                    app_log_line("chat.dna.save", &format!("synced_user_profile=err:{e}"));
                }
            }
        }
    }

    let updated_snapshot = if saved_count > 0 {
        fetch_dna_snapshot_full().ok()
    } else {
        None
    };

    WatchmanDnaApplyResult {
        clean_reply,
        saved_count,
        updated_profile,
        updated_snapshot,
    }
}

/// Fetches fresh User Profile + DNA snapshot + saved question history on the background thread
/// (never blocking UI) and compiles the FULL Personal Chat DNA + Saved History system prompt.
pub fn prepare_personal_dna_prompt(
    inputs: &ChatDnaTurnInputs,
    user_text: &str,
    exclude_conv_id: &str,
) -> Option<String> {
    if !inputs.is_personal {
        return None;
    }
    let now_ms = current_unix_ms();
    let profile = fetch_user_profile_typed()
        .ok()
        .map(|r| r.profile)
        .unwrap_or_else(|| inputs.cached_profile.clone());
    let snapshot = fetch_dna_snapshot_full()
        .ok()
        .unwrap_or_else(|| inputs.cached_snapshot.clone());

    let hist_store = load_asked_dna_history();
    let engine_recent_qs = fetch_recent_user_chat_questions(exclude_conv_id, 10);

    let assistant = if inputs.assistant_name.trim().is_empty() {
        "Uma"
    } else {
        inputs.assistant_name.trim()
    };
    let cfg = &inputs.assistant_settings;

    let mut sections: Vec<String> = Vec::new();
    let known_lines = format_known_owner_summary(Some(&profile), Some(&snapshot));
    if !known_lines.is_empty() {
        sections.push(format!(
            "You are {assistant}, the owner's personal AI assistant. ALWAYS use the owner's saved DNA & profile below naturally in every chat (never claim you don't know them when saved data is here; never invent facts):\n{}",
            known_lines.join("\n")
        ));
    }

    // Assistant Persona Blend & Guard Controls (`assistantModes.ts` 1:1)
    let mut guard_lines = vec![format!(
        "- Persona blend: warmth={}/10, humor={}/10, directness={}/10, quiet hours={}–{}, daily nudge cap={}/day.",
        cfg.warmth, cfg.humor, cfg.directness, cfg.quiet_hours_start, cfg.quiet_hours_end, cfg.daily_nudge_cap
    )];
    if !cfg.assistant_gender.trim().is_empty() && !cfg.assistant_gender.eq_ignore_ascii_case("neutral") {
        guard_lines.push(format!("- Assistant persona gender preference: {}.", cfg.assistant_gender.trim()));
    }
    if cfg.kill_all {
        guard_lines.push("- GLOBAL KILL SWITCH ACTIVE: Stay strictly read-only; DO NOT send external messages, posts, or bookings.".into());
    } else if !cfg.killed_channels.is_empty() {
        guard_lines.push(format!("- Paused channels (do NOT send/post here): {}.", cfg.killed_channels.join(", ")));
    }
    sections.push(format!(
        "Assistant persona & guard rules:\n{}",
        guard_lines.join("\n")
    ));

    // Topic-matched Uma Mistakes, Lessons & Due-Soon Todos (`umaLearning.ts` 1:1)
    if let Some(topic_blk) = build_proactive_uma_topic_context(user_text, Some(&snapshot)) {
        sections.push(topic_blk);
    }

    // Merge user's saved history of previously asked questions (inmem user_chat + local threads + persisted file)
    let mut past_qs: Vec<String> = Vec::new();
    let mut seen_q: HashSet<String> = HashSet::new();
    let cur_low = user_text.trim().to_ascii_lowercase();
    for q in engine_recent_qs
        .into_iter()
        .chain(inputs.local_recent_questions.iter().cloned())
        .chain(hist_store.recent_user_questions.iter().rev().cloned())
    {
        let clean = q.trim();
        if clean.len() < 8 {
            continue;
        }
        let low = clean.to_ascii_lowercase();
        if low == cur_low || !seen_q.insert(low) {
            continue;
        }
        past_qs.push(format!("- {clean}"));
        if past_qs.len() >= 10 {
            break;
        }
    }
    if !past_qs.is_empty() {
        sections.push(format!(
            "User's saved history of previously asked questions across earlier chats (use this continuity naturally — remember their ongoing interests and never act as if you're meeting them for the first time):\n{}",
            past_qs.join("\n")
        ));
    }

    // Today's Activity Feed / Briefings context (`assistantModes.ts` 1:1)
    if !inputs.today_feed_summaries.is_empty() {
        sections.push(format!(
            "Today's live inbox & activity feed summaries (synthesize naturally when relevant):\n{}",
            inputs.today_feed_summaries.join("\n")
        ));
    }

    let missing = list_missing_user_dna_fields(Some(&profile), Some(&snapshot));
    let effective_cu = inputs.cu_active || watchman_engine::is_computer_use_prompt(user_text);
    let suppress_questions =
        should_suppress_dna_questions(user_text, inputs.uma_live_active, effective_cu);

    if effective_cu {
        sections.push(COMPUTER_USE_QUIET_MODE_RULE.to_string());
    }

    let mut chosen_target_id: Option<String> = None;
    if !suppress_questions
        && let Some(target) =
            pick_turn_dna_field_avoiding_asked(&missing, &hist_store.asked_fields, now_ms)
    {
        chosen_target_id = Some(target.field_id.clone());
        let already_asked_missing: Vec<String> = missing
            .iter()
            .filter(|f| {
                f.field_id != target.field_id
                    && hist_store
                        .asked_fields
                        .contains_key(&f.field_id.to_ascii_lowercase())
            })
            .take(8)
            .map(|f| format!("{} (`{}`)", f.label, f.field_id))
            .collect();
        let others: Vec<String> = missing
            .iter()
            .filter(|f| {
                f.field_id != target.field_id
                    && !hist_store
                        .asked_fields
                        .contains_key(&f.field_id.to_ascii_lowercase())
            })
            .take(4)
            .map(|f| format!("{} (`{}`)", f.label, f.field_id))
            .collect();

        let mut block = vec![
            format!(
                "Organic DNA curiosity cues & MANDATORY DNA FILLING TASK ({} User DNA fields still empty — MUST ask ONE natural question this turn):",
                missing.len()
            ),
            format!(
                "- THIS TURN'S TARGET DNA FIELD (not yet asked): **{}** (group: `{}`, field_id: `{}`).",
                target.label, target.group, target.field_id
            ),
        ];
        if !others.is_empty() {
            block.push(format!(
                "- Other unasked empty DNA fields you may pick instead if one fits naturally: {}.",
                others.join(", ")
            ));
        }
        if !already_asked_missing.is_empty() {
            block.push(format!(
                "- Already-asked DNA fields (DO NOT re-ask these unless the user brings them up): {}.",
                already_asked_missing.join(", ")
            ));
        }
        block.push(
            "- REQUIRED CLOSING MOVE: Close your reply with ONE short, warm, natural 1-sentence question that naturally uncovers THIS TURN'S TARGET DNA FIELD (never sounding like a form or repeating an already-asked question)."
                .into(),
        );
        block.push(
            "- AUTO-SAVE USER DNA IMMEDIATELY: Whenever the user answers your DNA question OR shares ANY personal fact, mistake, lesson, or todo, emit a fenced ```watchman``` JSON-lines block (stripped before display):"
                .into(),
        );
        block.push("```watchman".into());
        block.push(format!(
            r#"{{"tool":"save_dna_field","args":{{"field_id":"{}","group":"{}","value":"<concise fact in the user's words>"}}}}"#,
            target.field_id, target.group
        ));
        block.push(
            r#"{"tool":"set_relationship","args":{"display_name":"<name>","relation":"<wife|friend|mother|colleague|...>","notes":"<short note>"}}"#
                .into(),
        );
        block.push(
            r#"{"tool":"track_interest","args":{"name":"<topic or symbol>","kind":"topic"}}"#
                .into(),
        );
        block.push(
            r#"{"tool":"record_lesson","args":{"topic":"<topic>","lesson":"<learned preference>"}}"#
                .into(),
        );
        block.push("```".into());
        sections.push(block.join("\n"));
    }

    if !effective_cu {
        sections.push(format!(
            "Everyday Psychology & Habit Knowledge (weave lightly only on casual check-ins when helpful, never force onto focused tasks):\n- {}",
            daily_psychology_insight(now_ms)
        ));
    }

    // Persist this user question and the chosen DNA field so future chats never repeat it!
    record_turn_history_and_asked_field(user_text, chosen_target_id.as_deref(), now_ms);

    if sections.is_empty() {
        None
    } else {
        Some(sections.join("\n\n"))
    }
}

/// Executes and strips ```` ```watchman``` ```` DNA blocks for Personal Chat replies.
pub fn apply_reply_dna_actions(is_personal: bool, raw_reply: &str) -> WatchmanDnaApplyResult {
    if is_personal {
        extract_and_apply_watchman_dna_actions(raw_reply)
    } else {
        WatchmanDnaApplyResult {
            clean_reply: raw_reply.to_string(),
            saved_count: 0,
            updated_profile: None,
            updated_snapshot: None,
        }
    }
}

/// Resolves the owner's preferred greeting name from User Profile or DNA identity.
pub fn resolve_owner_greeting_name(
    user_profile: &UserProfileRecord,
    fallback_profile_name: &str,
    dna_snapshot: &DnaSnapshotRecord,
) -> Option<String> {
    let direct = user_profile.name.trim();
    if !direct.is_empty() {
        return Some(direct.to_string());
    }
    let fallback = fallback_profile_name.trim();
    if !fallback.is_empty() {
        return Some(fallback.to_string());
    }
    for entry in &dna_snapshot.dna_identity {
        let fid = entry.field_id.trim().to_ascii_lowercase();
        if matches!(
            fid.as_str(),
            "name" | "profile.name" | "basic.name" | "identity.name"
        ) && !entry.value.trim().is_empty()
        {
            return Some(entry.value.trim().to_string());
        }
    }
    None
}

impl WatchmanState {
    pub fn chat_dna_turn_inputs(&self) -> ChatDnaTurnInputs {
        self.chat_dna_turn_inputs_for("")
    }

    pub fn chat_dna_turn_inputs_for(&self, user_text: &str) -> ChatDnaTurnInputs {
        let assistant_name = if self.uma.settings.assistant_name.trim().is_empty() {
            "Uma".to_string()
        } else {
            self.uma.settings.assistant_name.trim().to_string()
        };
        let cu_running = self
            .uma
            .cu_runs
            .iter()
            .any(|r| r.status == super::CuRunStatus::Running);
        let cu_active = self.uma.pending_cu_confirm.is_some()
            || cu_running
            || (!user_text.trim().is_empty() && watchman_engine::is_computer_use_prompt(user_text));
        let cur_thread_id = self
            .chat_threads
            .get(self.active_chat)
            .map(|t| t.id.as_str())
            .unwrap_or("");
        let mut local_recent_questions = Vec::new();
        for th in self.chat_threads.iter().rev() {
            if th.id == cur_thread_id {
                continue;
            }
            for m in th.messages.iter().rev() {
                if !m.from_user {
                    continue;
                }
                let q: String = m
                    .markdown
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                if q.len() >= 8 {
                    let clipped: String = if q.chars().count() > 140 {
                        format!("{}…", q.chars().take(137).collect::<String>())
                    } else {
                        q
                    };
                    local_recent_questions.push(clipped);
                    if local_recent_questions.len() >= 8 {
                        break;
                    }
                }
            }
            if local_recent_questions.len() >= 8 {
                break;
            }
        }
        let today_feed_summaries: Vec<String> = self
            .uma
            .visible_cards()
            .into_iter()
            .take(6)
            .map(|c| {
                let body = c
                    .summary
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(c.body.as_str());
                let snippet: String = body
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(200)
                    .collect();
                format!("- [{}/{}] {}: {}", c.connector, c.kind, c.title, snippet)
            })
            .collect();
        ChatDnaTurnInputs {
            is_personal: self.uma.target == UmaChatTarget::Personal,
            assistant_name,
            assistant_settings: self.uma.settings.clone(),
            cached_profile: self.uma.user_profile.clone(),
            cached_snapshot: self.dna.snapshot.clone(),
            local_recent_questions,
            today_feed_summaries,
            uma_live_active: self.live.open || self.uma.uma_live_on,
            cu_active,
        }
    }

    pub fn apply_chat_dna_refresh(&mut self, outcome: &WatchmanDnaApplyResult) {
        if let Some(resp) = outcome.updated_profile.clone() {
            self.uma.user_profile = resp.profile.clone();
            self.uma.user_profile_status = resp.status;
            if !resp.line.is_empty() {
                self.host.profile_summary = Some(resp.line.clone());
            }
            self.profile.apply_profile_response(resp);
        }
        if let Some(snap) = outcome.updated_snapshot.clone() {
            self.dna.snapshot = snap;
        } else if outcome.saved_count > 0 {
            self.refresh_dna_all();
        }
        if outcome.saved_count > 0 && self.uma.user_profile.name.trim().is_empty() {
            // Re-check profile name from newly refreshed DNA identity
            if let Some(name) = resolve_owner_greeting_name(
                &self.uma.user_profile,
                &self.profile.name_input.text,
                &self.dna.snapshot,
            ) {
                self.uma.user_profile.name = name;
                self.uma.user_profile_status = UserProfileStatus::Saved;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use watchman_engine::{DnaIdentityRecord, DnaRelationshipRecord};

    fn id_rec(field_id: &str, group: &str, value: &str) -> DnaIdentityRecord {
        DnaIdentityRecord {
            field_id: field_id.into(),
            group: group.into(),
            value: value.into(),
            ..Default::default()
        }
    }

    #[test]
    fn lists_all_30_missing_fields_without_cap_and_resolves_aliases() {
        let empty = list_missing_user_dna_fields(None, None);
        assert_eq!(empty.len(), 30, "all 30 canonical USER_DNA_TEMPLATE fields expected");

        // Fill 18 distinct fields including aliases & relationships — verify NO 14-row cap bug!
        let profile = UserProfileRecord {
            name: "Ravi".into(),
            country: "India".into(),
            interests: vec!["AI".into(), "Rust".into()],
            ..Default::default()
        };
        let snap = DnaSnapshotRecord {
            dna_identity: vec![
                id_rec("basic.name", "profile", "Ravi"),
                id_rec("city", "profile", "Bengaluru"),
                id_rec("birth_date", "profile", "1994-05-10"),
                id_rec("occupation", "profile", "Founder"),
                id_rec("communication.talk_style", "communication", "Direct"),
                id_rec("communication.answer_style", "communication", "Concise"),
                id_rec("food.food_likes", "food", "Masala dosa"),
                id_rec("food.drinks", "food", "Filter coffee"),
                id_rec("food.food_avoid", "food", "Shellfish"),
                id_rec("travel.travel_when", "travel", "Winter"),
                id_rec("travel.travel_how", "travel", "Road trips"),
                id_rec("travel.travel_where", "travel", "Mountains"),
                id_rec("hobbies.hobbies", "hobbies", "Chess"),
                id_rec("hobbies.gear_owned", "hobbies", "Sony A7"),
                id_rec("hobbies.gear_missing", "hobbies", "Telephoto lens"),
                id_rec("driving.vehicle", "driving", "EV SUV"),
            ],
            dna_relationships: vec![
                DnaRelationshipRecord {
                    contact_id: "rel-1".into(),
                    display_name: "Priya".into(),
                    relation: "wife".into(),
                    ..Default::default()
                },
                DnaRelationshipRecord {
                    contact_id: "rel-2".into(),
                    display_name: "Sam".into(),
                    relation: "best_friend".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };

        let missing = list_missing_user_dna_fields(Some(&profile), Some(&snap));
        // 6 profile + 2 people + 2 comm + 3 food + 3 travel + 3 hobbies + 1 driving = 20 filled -> 10 missing
        assert_eq!(missing.len(), 10);
        let ids: HashSet<&str> = missing.iter().map(|m| m.field_id.as_str()).collect();
        assert!(!ids.contains("profile.name"));
        assert!(!ids.contains("profile.place"));
        assert!(!ids.contains("profile.dob"));
        assert!(!ids.contains("profile.job"));
        assert!(!ids.contains("people.family"));
        assert!(!ids.contains("people.friends"));
        assert!(ids.contains("driving.driving_habits"));
        assert!(ids.contains("work.tools"));
    }

    #[test]
    fn rotates_target_field_by_minute_and_injects_or_suppresses_prompt() {
        let profile = UserProfileRecord {
            name: "Asha".into(),
            place: "Austin".into(),
            ..Default::default()
        };
        let snap = DnaSnapshotRecord::default();

        let p0 = build_personal_chat_dna_system_prompt_at(
            "Uma",
            Some(&profile),
            Some(&snap),
            "Hey Uma, how is today looking?",
            false,
            false,
            0,
        )
        .expect("prompt built");
        assert!(p0.contains("Asha"));
        assert!(p0.contains("PERSONALIZED CONVERSATION & ORGANIC DNA WEAVING"));
        assert!(p0.contains("ALWAYS USE REAL DATA IN EVERY REPLY"));
        assert!(p0.contains("OPTIONAL NATURAL DNA CURIOSITY:"));
        assert!(p0.contains("```watchman"));
        assert!(p0.contains("save_dna_field"));

        let p1 = build_personal_chat_dna_system_prompt_at(
            "Uma",
            Some(&profile),
            Some(&snap),
            "Hey Uma, how is today looking?",
            false,
            false,
            60_000,
        )
        .expect("prompt built at minute 1");
        assert_ne!(p0, p1, "target DNA field should rotate across minutes");

        // Suppression cases:
        for (label, text, live, cu) in [
            ("uma_live", "Hi Uma", true, false),
            ("cu_active", "Open Chrome", false, true),
            ("stop_asking", "Please stop asking me personal questions", false, false),
            ("dont_ask", "Just answer, don't ask follow-ups", false, false),
            ("no_questions", "Give me the summary, no questions", false, false),
            ("urgent_crash", "Production down! Getting a fatal error stack trace right now", false, false),
        ] {
            let suppressed = build_personal_chat_dna_system_prompt_at(
                "Uma",
                Some(&profile),
                Some(&snap),
                text,
                live,
                cu,
                0,
            );
            if let Some(body) = suppressed {
                assert!(
                    !body.contains("PERSONALIZED CONVERSATION & ORGANIC DNA WEAVING"),
                    "DNA question must be suppressed for {label}"
                );
            }
        }
    }

    #[test]
    fn extracts_and_strips_watchman_blocks_preserving_normal_code() {
        let raw = "Got it! I'll remember you love filter coffee.\n\n```watchman\n{\"tool\":\"save_dna_field\",\"args\":{\"field_id\":\"food.drinks\",\"group\":\"food\",\"value\":\"Filter coffee\"}}\n{\"tool\":\"set_relationship\",\"args\":{\"display_name\":\"Maya\",\"relation\":\"sister\",\"aliases\":\"May\",\"notes\":\"Lives in Seattle\"}}\n```\n\nHere is a snippet:\n```rust\nfn hi() {}\n```\n\n```WATCHMAN\r\n{\"tool\":\"track_interest\",\"args\":{\"name\":\"Rust GPUs\",\"kind\":\"topic\"}}\r\n```\nDo you prefer dark roast or medium?";

        let (actions, clean) = extract_watchman_dna_actions(raw);
        assert_eq!(actions.len(), 3);
        assert_eq!(
            actions[0],
            WatchmanDnaAction::SaveDnaField {
                field_id: "food.drinks".into(),
                group: "food".into(),
                value: "Filter coffee".into(),
            }
        );
        assert!(matches!(
            &actions[1],
            WatchmanDnaAction::SetRelationship {
                display_name,
                relation: Some(rel),
                ..
            } if display_name == "Maya" && rel == "sister"
        ));
        assert!(matches!(
            &actions[2],
            WatchmanDnaAction::TrackInterest { name, .. } if name == "Rust GPUs"
        ));

        assert!(!clean.contains("```watchman"));
        assert!(!clean.contains("```WATCHMAN"));
        assert!(!clean.contains("save_dna_field"));
        assert!(clean.contains("```rust\nfn hi() {}\n```"));
        assert!(clean.contains("Do you prefer dark roast or medium?"));
    }

    #[test]
    fn profile_card_visibility_predicate_and_owner_greeting_name() {
        let mut st = WatchmanState::default();
        assert!(st.uma_profile_card_shown(), "shown on empty chat with no saved profile");

        // Dismissing hides it
        st.uma_profile_dismiss();
        assert!(!st.uma_profile_card_shown());
        st.uma.profile_card_dismissed = false;

        // Saving a profile name hides it
        st.uma.user_profile.name = "Ravi".into();
        assert!(!st.uma_profile_card_shown());
        assert_eq!(
            resolve_owner_greeting_name(&st.uma.user_profile, "", &st.dna.snapshot).as_deref(),
            Some("Ravi")
        );

        // Non-empty thread hides it even when profile is empty
        st.uma.user_profile.name.clear();
        st.ensure_today_uma_chat();
        st.chat_threads[0].messages.push(super::super::ChatMessage {
            id: 1,
            from_user: true,
            author: "You".into(),
            timestamp: "now".into(),
            created_at_unix: 1,
            markdown: "hello".into(),
            attachments: Vec::new(),
            ai_trace: None,
            visual_cards: Vec::new(),
        });
        assert!(!st.uma_profile_card_shown(), "hidden once chat has messages");
    }
}
