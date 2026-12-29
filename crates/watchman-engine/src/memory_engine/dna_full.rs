//! Complete typed 1:1 HTTP clients for Settings › DNA (`DnaPage.tsx`, `DnaTablesSection.tsx`,
//! `AiDnaPanel.tsx`, `AgentOutreachDnaPanel.tsx`, `DnaPrivacyPanel.tsx`):
//! - Full User DNA 11-group / 30-field template + live `dna.redb` snapshot & CRUD
//! - WhatsApp / Phone E.164 country-code auditor & one-click fixer (resolves missing country codes)
//! - Behavioral AI DNA (`do_rules` / `avoid_rules`), Permanent AI Soul, Hybrid RAG Knowledge Base
//! - Agent Outreach & Leads DNA (`inagent` heartbeat, config, prospect discovery, enrich, draft, suppress)
//! - Data Protection Protocol Grants & live DNA Read Audit Log

#![deny(unsafe_code)]

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    DnaRelationshipRecord, client_with_timeout, delete_json, engine_api, get_json, patch_json,
    post_json, put_json, read_owner_token,
};

// ═══════════════════════ 1. USER & AGENT DNA TEMPLATES ═══════════════════════

#[derive(Clone, Copy, Debug)]
pub struct DnaFieldTemplate {
    pub id: &'static str,
    pub label: &'static str,
    pub from_profile: Option<&'static str>,
}

#[derive(Clone, Copy, Debug)]
pub struct DnaGroupTemplate {
    pub id: &'static str,
    pub label: &'static str,
    pub fields: &'static [DnaFieldTemplate],
}

pub const USER_DNA_GROUPS: &[DnaGroupTemplate] = &[
    DnaGroupTemplate {
        id: "profile",
        label: "About you",
        fields: &[
            DnaFieldTemplate { id: "name", label: "Name", from_profile: Some("name") },
            DnaFieldTemplate { id: "place", label: "Where they live", from_profile: Some("place") },
            DnaFieldTemplate { id: "country", label: "Country", from_profile: Some("country") },
            DnaFieldTemplate { id: "dob", label: "Date of birth", from_profile: Some("dob") },
            DnaFieldTemplate { id: "job", label: "Job", from_profile: Some("job") },
            DnaFieldTemplate { id: "interests", label: "Interests", from_profile: Some("interests") },
        ],
    },
    DnaGroupTemplate {
        id: "people",
        label: "People",
        fields: &[
            DnaFieldTemplate { id: "family", label: "Family", from_profile: None },
            DnaFieldTemplate { id: "friends", label: "Friends", from_profile: None },
        ],
    },
    DnaGroupTemplate {
        id: "communication",
        label: "Communication",
        fields: &[
            DnaFieldTemplate { id: "talk_style", label: "How they talk", from_profile: None },
            DnaFieldTemplate { id: "answer_style", label: "How they like answers", from_profile: None },
        ],
    },
    DnaGroupTemplate {
        id: "food",
        label: "Food and drink",
        fields: &[
            DnaFieldTemplate { id: "food_likes", label: "Food they like", from_profile: None },
            DnaFieldTemplate { id: "drinks", label: "Drinks they like", from_profile: None },
            DnaFieldTemplate { id: "food_avoid", label: "Food they avoid", from_profile: None },
        ],
    },
    DnaGroupTemplate {
        id: "travel",
        label: "Travel",
        fields: &[
            DnaFieldTemplate { id: "travel_when", label: "When they travel", from_profile: None },
            DnaFieldTemplate { id: "travel_how", label: "How they travel", from_profile: None },
            DnaFieldTemplate { id: "travel_where", label: "Where they like to go", from_profile: None },
        ],
    },
    DnaGroupTemplate {
        id: "hobbies",
        label: "Hobbies and gear",
        fields: &[
            DnaFieldTemplate { id: "hobbies", label: "Hobbies", from_profile: None },
            DnaFieldTemplate { id: "gear_owned", label: "Gear they own", from_profile: None },
            DnaFieldTemplate { id: "gear_missing", label: "Gear they are missing", from_profile: None },
        ],
    },
    DnaGroupTemplate {
        id: "driving",
        label: "Driving",
        fields: &[
            DnaFieldTemplate { id: "vehicle", label: "What they drive", from_profile: None },
            DnaFieldTemplate { id: "driving_habits", label: "How they drive", from_profile: None },
        ],
    },
    DnaGroupTemplate {
        id: "places",
        label: "Places and nightlife",
        fields: &[
            DnaFieldTemplate { id: "places_liked", label: "Places they like", from_profile: None },
            DnaFieldTemplate { id: "nightlife", label: "Nightlife", from_profile: None },
        ],
    },
    DnaGroupTemplate {
        id: "plans",
        label: "Plans and goals",
        fields: &[
            DnaFieldTemplate { id: "goals", label: "Goals", from_profile: None },
            DnaFieldTemplate { id: "plans", label: "Plans", from_profile: None },
        ],
    },
    DnaGroupTemplate {
        id: "routines",
        label: "Routines",
        fields: &[
            DnaFieldTemplate { id: "daily_routine", label: "Daily routine", from_profile: None },
            DnaFieldTemplate { id: "schedule", label: "Schedule", from_profile: None },
        ],
    },
    DnaGroupTemplate {
        id: "work",
        label: "Work",
        fields: &[
            DnaFieldTemplate { id: "work_style", label: "Work style", from_profile: None },
            DnaFieldTemplate { id: "skills", label: "Skills", from_profile: None },
            DnaFieldTemplate { id: "tools", label: "Tools and stack", from_profile: None },
        ],
    },
];

// ═══════════════════════ 2. FULL DNA SNAPSHOT TYPES ═══════════════════════

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DnaSourceRefRecord {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub r#ref: String,
    #[serde(default)]
    pub at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DnaIdentityRecord {
    #[serde(default)]
    pub field_id: String,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub confidence: f64,
    #[serde(default)]
    pub locked_by_owner: bool,
    #[serde(default)]
    pub sources: Vec<DnaSourceRefRecord>,
    #[serde(default)]
    pub superseded_by: Option<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DnaPlatformVoiceRecord {
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub handle: Option<String>,
    #[serde(default)]
    pub avg_chars: u32,
    #[serde(default)]
    pub languages: Vec<String>,
    #[serde(default)]
    pub formality: f64,
    #[serde(default)]
    pub directness: f64,
    #[serde(default)]
    pub emoji_rate: f64,
    #[serde(default)]
    pub punctuation_style: String,
    #[serde(default)]
    pub typical_topics: Vec<String>,
    #[serde(default)]
    pub observed_count: u32,
    #[serde(default)]
    pub locked_by_owner: bool,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DnaWatchRulesRecord {
    #[serde(default)]
    pub pct_move_1h: Option<f64>,
    #[serde(default)]
    pub pct_move_24h: Option<f64>,
    #[serde(default)]
    pub price_below_usd: Option<f64>,
    #[serde(default)]
    pub price_above_usd: Option<f64>,
    #[serde(default)]
    pub breaking_news_alerts: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DnaHoldingRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub symbol: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub watch_rules: DnaWatchRulesRecord,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub locked_by_owner: bool,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DnaLearningRecord {
    #[serde(default)]
    pub topic_id: String,
    #[serde(default)]
    pub domain: String,
    #[serde(default)]
    pub level: String,
    #[serde(default)]
    pub goal: String,
    #[serde(default)]
    pub teaching_style: String,
    #[serde(default)]
    pub locked_by_owner: bool,
    #[serde(default)]
    pub updated_at: String,
}

/// Episodic User DNA event recorded by Inmem's passive observer with canonical `topic_id`.
///
/// Topic: universal owner DNA observer
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DnaEpisodicRecord {
    #[serde(default)]
    pub event_id: String,
    #[serde(default)]
    pub ts: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub action_kind: String,
    #[serde(default)]
    pub contact_id: Option<String>,
    #[serde(default)]
    pub distilled_signal: String,
    // Canonical `t-<24hex>` topic ID stamped by Inmem's DNA observer.
    #[serde(default)]
    pub topic_id: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DnaAccessGrantRecord {
    #[serde(default)]
    pub grantee: String,
    #[serde(default)]
    pub allowed_tables: Vec<String>,
    #[serde(default)]
    pub denied_fields: Vec<String>,
    #[serde(default)]
    pub max_rows_per_query: u32,
    #[serde(default)]
    pub require_owner_approval_to_expand: bool,
    #[serde(default)]
    pub granted_by: String,
    #[serde(default)]
    pub granted_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DnaAuditEntryRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub ts: String,
    #[serde(default)]
    pub grantee: String,
    #[serde(default)]
    pub session_id: String,
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub tables_touched: Vec<String>,
    #[serde(default)]
    pub row_ids_returned: Vec<String>,
    #[serde(default)]
    pub denied_reason: Option<String>,
}

/// Null-tolerant string deserializer so explicit JSON `null` (e.g. `booking_link: null`)
/// deserializes as `""` instead of failing the entire parent snapshot.
/// Topic: dna page wiring
fn deserialize_null_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Option::<String>::deserialize(deserializer)?.unwrap_or_default())
}

/// Null-tolerant Vec deserializer so explicit JSON `null` arrays deserialize as `Vec::new()`.
/// Topic: dna page wiring
fn deserialize_null_vec<'de, D, T>(deserializer: D) -> Result<Vec<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Option::<Vec<T>>::deserialize(deserializer)?.unwrap_or_default())
}

/// Null- and float-tolerant `u32` deserializer so JSON `null` or `83.0` never breaks DNA snapshots.
/// Topic: dna page wiring
fn deserialize_null_u32<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Value::deserialize(deserializer)?;
    let n = val
        .as_u64()
        .map(|v| v as f64)
        .or_else(|| val.as_f64())
        .or_else(|| val.as_i64().map(|v| v as f64))
        .or_else(|| val.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        .unwrap_or(0.0);
    Ok(n.max(0.0).round() as u32)
}

/// Null-tolerant `usize` deserializer.
/// Topic: dna page wiring
fn deserialize_null_usize<'de, D>(deserializer: D) -> Result<usize, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Value::deserialize(deserializer)?;
    let n = val
        .as_u64()
        .map(|v| v as usize)
        .or_else(|| val.as_f64().map(|v| v.max(0.0).round() as usize))
        .unwrap_or(0);
    Ok(n)
}

/// Null-tolerant `bool` deserializer.
/// Topic: dna page wiring
fn deserialize_null_bool<'de, D>(deserializer: D) -> Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Option::<bool>::deserialize(deserializer)?.unwrap_or(false))
}

/// Complete User DNA snapshot across all 7 `dna.redb` tables plus completion percentage.
/// Topic: dna page wiring
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DnaSnapshotRecord {
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub dna_identity: Vec<DnaIdentityRecord>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub dna_platform_voice: Vec<DnaPlatformVoiceRecord>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub dna_relationships: Vec<DnaRelationshipRecord>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub dna_interests_holdings: Vec<DnaHoldingRecord>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub dna_learning_map: Vec<DnaLearningRecord>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub dna_events_episodic: Vec<DnaEpisodicRecord>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub dna_access_grants: Vec<DnaAccessGrantRecord>,
    // `inmem` returns `completion_pct` as a float (`83.0`); coerce float/int/null cleanly.
    #[serde(default, deserialize_with = "deserialize_pct_u32")]
    pub completion_pct: u32,
}

/// Fault-tolerantly parses a table array from a DNA snapshot JSON object so one malformed row
/// never wipes out the rest of the table or other DNA tabs.
/// Topic: dna page wiring
fn parse_dna_table_rows<T: for<'de> Deserialize<'de>>(snap_val: &Value, key: &str) -> Vec<T> {
    snap_val
        .get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| serde_json::from_value::<T>(item.clone()).ok())
                .collect()
        })
        .unwrap_or_default()
}

/// Parses a live `GET /v1/memory/dna/snapshot` JSON payload into [`DnaSnapshotRecord`].
/// Replaces strict whole-struct `serde_json::from_value` which failed silently whenever
/// `completion_pct` was a float (`83.0`) or any optional field was `null`.
/// Topic: dna page wiring
pub fn parse_dna_snapshot_value(val: &Value) -> DnaSnapshotRecord {
    let snap_val = val.get("snapshot").unwrap_or(val);
    let completion_pct = snap_val
        .get("completion_pct")
        .and_then(|v| {
            v.as_f64()
                .or_else(|| v.as_u64().map(|n| n as f64))
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        })
        .map(|n| n.clamp(0.0, 100.0).round() as u32)
        .unwrap_or(0);
    DnaSnapshotRecord {
        dna_identity: parse_dna_table_rows(snap_val, "dna_identity"),
        dna_platform_voice: parse_dna_table_rows(snap_val, "dna_platform_voice"),
        dna_relationships: parse_dna_table_rows(snap_val, "dna_relationships"),
        dna_interests_holdings: parse_dna_table_rows(snap_val, "dna_interests_holdings"),
        dna_learning_map: parse_dna_table_rows(snap_val, "dna_learning_map"),
        dna_events_episodic: parse_dna_table_rows(snap_val, "dna_events_episodic"),
        dna_access_grants: parse_dna_table_rows(snap_val, "dna_access_grants"),
        completion_pct,
    }
}

/// Fetches and fault-tolerantly parses the full User DNA snapshot from `inmem :9180`.
/// Topic: dna page wiring
pub fn fetch_dna_snapshot_full() -> Result<DnaSnapshotRecord, String> {
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = get_json(&agent, &engine_api::dna::snapshot(), tok.as_deref())?;
    Ok(parse_dna_snapshot_value(&val))
}

pub fn put_dna_entry_typed(
    table: &str,
    id: &str,
    mut payload: serde_json::Map<String, Value>,
    owner_override: bool,
) -> Result<Value, String> {
    payload.insert("owner_override".into(), json!(owner_override));
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    put_json(
        &agent,
        &engine_api::dna::entry(table, id, owner_override),
        Value::Object(payload),
        tok.as_deref(),
    )
}

pub fn patch_dna_entry_typed(table: &str, id: &str, patch: Value) -> Result<Value, String> {
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    patch_json(
        &agent,
        &engine_api::dna::entry(table, id, false),
        patch,
        tok.as_deref(),
    )
}

pub fn delete_dna_entry_typed(table: &str, id: &str) -> Result<Value, String> {
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    delete_json(
        &agent,
        &engine_api::dna::entry(table, id, false),
        tok.as_deref(),
    )
}

pub fn save_dna_identity_entry(field_id: &str, group_id: &str, value: &str) -> Result<(), String> {
    let mut map = serde_json::Map::new();
    map.insert("group".into(), json!(group_id));
    map.insert("value".into(), json!(value.trim()));
    map.insert("confidence".into(), json!(1.0));
    map.insert("locked_by_owner".into(), json!(true));
    map.insert(
        "sources".into(),
        json!([{ "kind": "owner_edit", "ref": "watchman/settings/dna", "at": format!("{}", crate::current_unix_ms()) }]),
    );
    put_dna_entry_typed("dna_identity", field_id, map, true)?;
    Ok(())
}

/// Saves a User DNA identity fact learned organically during Personal Chat
/// (`PUT engine_api::dna::entry("dna_identity", field_id, true)`).
pub fn save_chat_dna_identity_field(
    field_id: &str,
    group_id: &str,
    value: &str,
) -> Result<(), String> {
    let fid = field_id.trim();
    let val: String = value.trim().chars().take(600).collect();
    if fid.is_empty() || val.is_empty() {
        return Err("save_dna_field requires non-empty field_id and value".into());
    }
    let grp = if group_id.trim().is_empty() {
        fid.split('.').next().unwrap_or("profile").trim()
    } else {
        group_id.trim()
    };
    let now_str = format!("{}", crate::current_unix_ms());
    let mut map = serde_json::Map::new();
    map.insert("field_id".into(), json!(fid));
    map.insert("group".into(), json!(grp));
    map.insert("value".into(), json!(val));
    map.insert("confidence".into(), json!(0.95));
    map.insert("locked_by_owner".into(), json!(false));
    map.insert(
        "sources".into(),
        json!([{ "kind": "assistant_chat", "ref": "watchman_chat", "at": now_str }]),
    );
    map.insert("created_at".into(), json!(now_str));
    map.insert("updated_at".into(), json!(now_str));
    put_dna_entry_typed("dna_identity", fid, map, true)?;
    Ok(())
}

/// Upserts a relationship entry in `dna_relationships` learned during Personal Chat
/// (`PUT engine_api::dna::entry("dna_relationships", contact_id, true)`).
pub fn upsert_chat_dna_relationship(
    display_name: &str,
    relation: Option<&str>,
    channel: Option<&str>,
    handle: Option<&str>,
    aliases: &[String],
    media_sharing: Option<&str>,
    notes: Option<&str>,
) -> Result<String, String> {
    let name = display_name.trim();
    if name.is_empty() {
        return Err("set_relationship requires non-empty display_name".into());
    }
    let contact_id = make_dna_slug_id("chat", name);
    let norm_rel = crate::normalize_relation_value(relation.unwrap_or("contact"));
    let tier = crate::tier_for_relation(&norm_rel);
    let mut tone_notes = notes.map(str::trim).unwrap_or("").to_string();
    if !aliases.is_empty() {
        tone_notes = crate::write_relationship_aliases(&tone_notes, &aliases.join(", "));
    }
    if let Some(ms) = media_sharing
        && matches!(ms, "allow" | "ask" | "deny")
    {
        tone_notes = write_media_sharing_policy(&tone_notes, ms);
    }
    let mut channels = serde_json::Map::new();
    if let (Some(ch), Some(hdl)) = (
        channel.map(str::trim).filter(|s| !s.is_empty()),
        handle.map(str::trim).filter(|s| !s.is_empty()),
    ) {
        channels.insert(ch.to_ascii_lowercase(), json!(hdl));
    }
    let now_str = format!("{}", crate::current_unix_ms());
    let mut map = serde_json::Map::new();
    map.insert("contact_id".into(), json!(contact_id));
    map.insert("display_name".into(), json!(name));
    map.insert("relation".into(), json!(norm_rel));
    map.insert("tier".into(), json!(tier));
    map.insert("channels".into(), Value::Object(channels));
    map.insert("tone_notes".into(), json!(tone_notes));
    map.insert("reply_policy".into(), json!("draft"));
    map.insert("locked_by_owner".into(), json!(false));
    map.insert("updated_at".into(), json!(now_str));
    put_dna_entry_typed("dna_relationships", &contact_id, map, true)?;
    Ok(contact_id)
}

/// Upserts a tracked interest or holding in `dna_interests_holdings` learned during Personal Chat
/// (`PUT engine_api::dna::entry("dna_interests_holdings", id, true)`).
pub fn upsert_chat_dna_interest(
    id: Option<&str>,
    name: &str,
    kind: Option<&str>,
    symbol: Option<&str>,
    status: Option<&str>,
    breaking_news_alerts: bool,
) -> Result<String, String> {
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return Err("track_interest requires non-empty name".into());
    }
    let entry_id = id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| make_dna_slug_id("interest", clean_name));
    let mut map = serde_json::Map::new();
    map.insert("id".into(), json!(entry_id));
    map.insert(
        "kind".into(),
        json!(kind.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("topic")),
    );
    map.insert("symbol".into(), json!(symbol.map(str::trim).unwrap_or("")));
    map.insert("name".into(), json!(clean_name));
    map.insert(
        "status".into(),
        json!(status.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("watching")),
    );
    map.insert(
        "watch_rules".into(),
        json!({ "breaking_news_alerts": breaking_news_alerts }),
    );
    map.insert("notify_channels".into(), json!(["chat"]));
    map.insert("cooldown_minutes".into(), json!(60));
    map.insert("source".into(), json!("assistant_chat"));
    map.insert("locked_by_owner".into(), json!(false));
    put_dna_entry_typed("dna_interests_holdings", &entry_id, map, true)?;
    Ok(entry_id)
}

pub fn set_dna_entry_locked(table: &str, id: &str, locked: bool) -> Result<(), String> {
    patch_dna_entry_typed(table, id, json!({ "locked_by_owner": locked }))?;
    Ok(())
}

pub fn set_dna_contact_tone_notes(contact_id: &str, tone_notes: &str) -> Result<(), String> {
    patch_dna_entry_typed(
        "dna_relationships",
        contact_id,
        json!({ "tone_notes": tone_notes, "locked_by_owner": true }),
    )?;
    Ok(())
}

pub fn add_dna_holding_entry(
    id: &str,
    kind: &str,
    symbol: &str,
    name: &str,
    status: &str,
    pct_24h: f64,
) -> Result<(), String> {
    let mut map = serde_json::Map::new();
    map.insert("kind".into(), json!(kind));
    map.insert("symbol".into(), json!(symbol));
    map.insert("name".into(), json!(name));
    map.insert("status".into(), json!(status));
    map.insert(
        "watch_rules".into(),
        json!({ "pct_move_24h": pct_24h, "breaking_news_alerts": true }),
    );
    map.insert("notify_channels".into(), json!(["desktop_toast", "os_banner"]));
    map.insert("cooldown_minutes".into(), json!(60));
    map.insert("source".into(), json!("owner_edit"));
    map.insert("locked_by_owner".into(), json!(true));
    put_dna_entry_typed("dna_interests_holdings", id, map, true)?;
    Ok(())
}

pub fn add_dna_learning_entry(
    id: &str,
    domain: &str,
    level: &str,
    goal: &str,
) -> Result<(), String> {
    let mut map = serde_json::Map::new();
    map.insert("domain".into(), json!(domain));
    map.insert("level".into(), json!(level));
    map.insert("goal".into(), json!(goal));
    map.insert("teaching_style".into(), json!("code-first with concise checks"));
    map.insert("completed_milestones".into(), json!([]));
    map.insert("struggle_points".into(), json!([]));
    map.insert("locked_by_owner".into(), json!(true));
    put_dna_entry_typed("dna_learning_map", id, map, true)?;
    Ok(())
}

pub fn read_media_sharing_policy(tone_notes: &str) -> &'static str {
    for part in tone_notes.split('|') {
        if let Some((lhs, rhs)) = part.trim().split_once(':')
            && lhs.trim().eq_ignore_ascii_case("media_sharing")
        {
            return match rhs.trim().to_lowercase().as_str() {
                "allow" => "allow",
                "deny" => "deny",
                _ => "ask",
            };
        }
    }
    "ask"
}

pub fn write_media_sharing_policy(tone_notes: &str, policy: &str) -> String {
    let mut parts: Vec<String> = tone_notes
        .split('|')
        .map(|p| p.trim().to_string())
        .filter(|p| {
            !p.is_empty()
                && !p
                    .split_once(':')
                    .is_some_and(|(lhs, _)| lhs.trim().eq_ignore_ascii_case("media_sharing"))
        })
        .collect();
    parts.push(format!("media_sharing: {policy}"));
    parts.join(" | ")
}

pub fn strip_structured_relationship_notes(tone_notes: &str) -> String {
    tone_notes
        .split('|')
        .map(str::trim)
        .filter(|p| {
            if p.is_empty() {
                return false;
            }
            if let Some((lhs, _)) = p.split_once(':') {
                let k = lhs.trim().to_lowercase();
                if matches!(
                    k.as_str(),
                    "media_sharing" | "aliases" | "alias" | "aka" | "nickname" | "nicknames"
                ) {
                    return false;
                }
            }
            true
        })
        .collect::<Vec<_>>()
        .join(" · ")
}

// ═══════════════════════ 3. WHATSAPP COUNTRY CODE AUDIT & FIXER ═══════════════════════

pub const COUNTRY_DIAL_CODES: &[(&str, &str)] = &[
    ("+1", "US / Canada (+1)"),
    ("+91", "India (+91)"),
    ("+44", "United Kingdom (+44)"),
    ("+61", "Australia (+61)"),
    ("+49", "Germany (+49)"),
    ("+33", "France (+33)"),
    ("+971", "UAE (+971)"),
    ("+65", "Singapore (+65)"),
    ("+52", "Mexico (+52)"),
    ("+55", "Brazil (+55)"),
    ("+81", "Japan (+81)"),
    ("+82", "South Korea (+82)"),
    ("+31", "Netherlands (+31)"),
    ("+34", "Spain (+34)"),
    ("+39", "Italy (+39)"),
    ("+92", "Pakistan (+92)"),
    ("+880", "Bangladesh (+880)"),
    ("+62", "Indonesia (+62)"),
    ("+63", "Philippines (+63)"),
    ("+234", "Nigeria (+234)"),
];

/// Country matching rules mapping `(dial_code, exact_codes, substring_matches)` for E.164 inference.
/// Topic: universal owner DNA observer
const COUNTRY_DIAL_RULES: &[(&str, &[&str], &[&str])] = &[
    ("+91", &["in"], &["india"]),
    ("+44", &["uk", "gb"], &["united kingdom", "britain"]),
    ("+61", &["au"], &["australia"]),
    ("+49", &["de"], &["germany"]),
    ("+33", &["fr"], &["france"]),
    ("+971", &[], &["uae", "emirates", "dubai"]),
    ("+65", &["sg"], &["singapore"]),
    ("+52", &["mx"], &["mexico"]),
    ("+55", &["br"], &["brazil"]),
    ("+81", &["jp"], &["japan"]),
    ("+92", &["pk"], &["pakistan"]),
    ("+880", &["bd"], &["bangladesh"]),
    ("+34", &["es"], &["spain"]),
    ("+39", &["it"], &["italy"]),
    ("+31", &["nl"], &["netherlands"]),
];

/// Infers default E.164 country dial code from the owner's Profile `country` field.
/// Topic: universal owner DNA observer
pub fn infer_country_dial_code(country: &str) -> &'static str {
    let c = country.trim().to_lowercase();
    for &(dial, exacts, subs) in COUNTRY_DIAL_RULES {
        if exacts.contains(&c.as_str()) || subs.iter().any(|sub| c.contains(sub)) {
            return dial;
        }
    }
    "+1"
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WhatsAppPhoneAudit {
    /// Channel map key (`whatsapp`, `phone`, `wa`, `mobile`).
    pub channel_key: String,
    pub raw_value: String,
    pub normalized_digits: String,
    pub missing_country_code: bool,
}

fn is_whatsapp_or_phone_key(k: &str) -> bool {
    let low = k.trim().to_lowercase();
    matches!(
        low.as_str(),
        "whatsapp" | "wa" | "phone" | "mobile" | "cell" | "sms"
    ) || low.contains("whatsapp")
}

/// Audits a contact's WhatsApp / phone channel value to detect missing E.164 country codes
/// that prevent AI agents from sending WhatsApp messages even when the user's phone resolves them.
pub fn inspect_whatsapp_contact_phone(
    channels: &BTreeMap<String, String>,
) -> Option<WhatsAppPhoneAudit> {
    let (key, raw) = channels
        .iter()
        .find(|(k, v)| k.eq_ignore_ascii_case("whatsapp") && !v.trim().is_empty())
        .or_else(|| {
            channels
                .iter()
                .find(|(k, v)| is_whatsapp_or_phone_key(k) && !v.trim().is_empty())
        })?;

    let trimmed = raw.trim();
    // Strip WhatsApp JID suffix (`@s.whatsapp.net`, `@c.us`, `@lid`) for inspection
    let before_at = trimmed.split('@').next().unwrap_or(trimmed).trim();
    // Ignore non-numeric LID/group identifiers
    if trimmed.contains("@g.us") || trimmed.contains("@lid") {
        return None;
    }
    let has_plus = before_at.starts_with('+') || before_at.starts_with("00");
    let digits: String = before_at.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() < 7 {
        return None;
    }

    // Missing country code when:
    // - starts with local trunk '0' (not '00')
    // - OR has no '+' / '00' prefix AND is <= 10 digits (local phone number without dial code)
    let leading_single_zero = digits.starts_with('0') && !digits.starts_with("00");
    let missing_country_code = if leading_single_zero {
        true
    } else if has_plus {
        let stripped = digits.trim_start_matches('0');
        stripped.len() <= 10
    } else {
        // Without '+', 10-digit numbers like 9876543210 or 4155551234 lack a country code
        digits.len() <= 10
    };

    Some(WhatsAppPhoneAudit {
        channel_key: key.clone(),
        raw_value: raw.clone(),
        normalized_digits: digits,
        missing_country_code,
    })
}

/// Normalizes a raw local or international phone/WhatsApp string into clean E.164 (`+<cc><digits>`).
pub fn normalize_whatsapp_e164(raw: &str, default_dial_code: &str) -> String {
    let trimmed = raw.trim();
    let before_at = trimmed.split('@').next().unwrap_or(trimmed).trim();
    let cc_digits: String = default_dial_code
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect();
    let cc = if cc_digits.is_empty() {
        "1".to_string()
    } else {
        cc_digits
    };

    if let Some(rest) = before_at.strip_prefix('+') {
        let d: String = rest.chars().filter(|c| c.is_ascii_digit()).collect();
        if d.len() > 10 {
            return format!("+{d}");
        }
        let local = d.trim_start_matches('0');
        if local.starts_with(&cc) && local.len() > 10 {
            return format!("+{local}");
        }
        return format!("+{cc}{local}");
    }

    let d: String = before_at.chars().filter(|c| c.is_ascii_digit()).collect();
    if let Some(intl) = d.strip_prefix("00")
        && intl.len() >= 11
    {
        return format!("+{intl}");
    }
    let local = d.trim_start_matches('0');
    if local.len() > 10 {
        format!("+{local}")
    } else {
        format!("+{cc}{local}")
    }
}

/// Updates a contact's WhatsApp/phone channel in `dna_relationships` with a normalized E.164
/// country code so AI sending always succeeds without country-code failures.
pub fn save_contact_whatsapp_number(
    rel: &DnaRelationshipRecord,
    channel_key: &str,
    normalized_phone: &str,
) -> Result<(), String> {
    let mut channels = rel.channels.clone();
    channels.insert(channel_key.to_string(), normalized_phone.trim().to_string());
    patch_dna_entry_typed(
        "dna_relationships",
        &rel.contact_id,
        json!({
            "channels": channels,
            "locked_by_owner": true
        }),
    )?;
    Ok(())
}

/// Batch-fixes every WhatsApp/phone contact missing a country code using `dial_code`.
pub fn fix_all_missing_whatsapp_codes(
    contacts: &[DnaRelationshipRecord],
    dial_code: &str,
) -> (usize, usize) {
    let mut fixed = 0usize;
    let mut failed = 0usize;
    for rel in contacts {
        let Some(audit) = inspect_whatsapp_contact_phone(&rel.channels) else {
            continue;
        };
        if !audit.missing_country_code {
            continue;
        }
        let e164 = normalize_whatsapp_e164(&audit.raw_value, dial_code);
        match save_contact_whatsapp_number(rel, &audit.channel_key, &e164) {
            Ok(()) => fixed += 1,
            Err(_) => failed += 1,
        }
    }
    (fixed, failed)
}

// ═══════════════════════ 4. BEHAVIORAL AI DNA, SOUL & HYBRID RAG KB ═══════════════════════

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiDnaExemplarRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub situation: String,
    #[serde(default)]
    pub mood_cue: String,
    #[serde(default)]
    pub relationship_tier: String,
    #[serde(default)]
    pub channel: String,
    #[serde(default)]
    pub persona_role: String,
    #[serde(default)]
    pub do_rules: Vec<String>,
    #[serde(default)]
    pub avoid_rules: Vec<String>,
    #[serde(default)]
    pub example_responses: Vec<String>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub version: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AiDnaPackRecord {
    pub pack_version: String,
    pub exemplars: Vec<AiDnaExemplarRecord>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct PermanentSoulRecord {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub gender: String,
    #[serde(default)]
    pub archetype: String,
    #[serde(default)]
    pub core_identity: String,
    #[serde(default)]
    pub worldview: String,
    #[serde(default)]
    pub core_values: Vec<String>,
    #[serde(default)]
    pub boundaries: Vec<String>,
    #[serde(default)]
    pub voice_style: String,
    #[serde(default)]
    pub core_locked: bool,
    #[serde(default)]
    pub version: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SoulEmotionRecord {
    #[serde(default)]
    pub current_mood: String,
    #[serde(default)]
    pub active_strategy: String,
    #[serde(default)]
    pub trust_score: f64,
}

fn deserialize_pct_u32<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Value::deserialize(deserializer)?;
    let n = val
        .as_f64()
        .or_else(|| val.as_u64().map(|v| v as f64))
        .or_else(|| val.as_i64().map(|v| v as f64))
        .or_else(|| val.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        .unwrap_or(0.0);
    Ok(n.clamp(0.0, 100.0).round() as u32)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiKbStatusRecord {
    #[serde(default)]
    pub pack_version: String,
    #[serde(default)]
    pub total_cards: u64,
    #[serde(default)]
    pub embedded_cards: u64,
    #[serde(default)]
    pub tantivy_ready: bool,
    #[serde(default, deserialize_with = "deserialize_pct_u32")]
    pub embed_coverage_pct: u32,
    #[serde(default)]
    pub by_source: BTreeMap<String, u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AiKbHitRecord {
    pub title: String,
    pub source: String,
    pub snippet: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AiKbQueryResponse {
    pub hits: Vec<AiKbHitRecord>,
    pub prompt_block: String,
    pub soul_anchor_block: String,
}

pub fn fetch_ai_dna_pack() -> Result<AiDnaPackRecord, String> {
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = get_json(&agent, &engine_api::dna::ai(""), tok.as_deref())?;
    let pack_version = val
        .get("pack_version")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let exemplars = val
        .get("exemplars")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<AiDnaExemplarRecord>>(v).ok())
        .unwrap_or_default();
    Ok(AiDnaPackRecord {
        pack_version,
        exemplars,
    })
}

pub fn refine_ai_dna_rule(
    id: Option<&str>,
    category: &str,
    situation: &str,
    add_do: &[String],
    add_avoid: &[String],
) -> Result<AiDnaExemplarRecord, String> {
    let mut body = serde_json::Map::new();
    if let Some(existing_id) = id.filter(|s| !s.is_empty()) {
        body.insert("id".into(), json!(existing_id));
    } else {
        body.insert("category".into(), json!(category));
        body.insert("situation".into(), json!(situation.trim()));
    }
    if !add_do.is_empty() {
        body.insert("add_do_rules".into(), json!(add_do));
    }
    if !add_avoid.is_empty() {
        body.insert("add_avoid_rules".into(), json!(add_avoid));
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::dna::ai_refine(),
        Value::Object(body),
        tok.as_deref(),
    )?;
    val.get("exemplar")
        .cloned()
        .ok_or_else(|| "Engine did not return refined exemplar".to_string())
        .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()))
}

pub fn fetch_ai_soul_with_anchor()
-> Result<(PermanentSoulRecord, Option<SoulEmotionRecord>, String), String> {
    let agent = client_with_timeout(4_000);
    let tok = read_owner_token();
    let val = get_json(&agent, &engine_api::dna::ai_soul(), tok.as_deref())?;
    let soul = val
        .get("soul")
        .cloned()
        .and_then(|v| serde_json::from_value::<PermanentSoulRecord>(v).ok())
        .unwrap_or_default();
    let emotion = val
        .get("emotion")
        .cloned()
        .and_then(|v| serde_json::from_value::<SoulEmotionRecord>(v).ok());
    let anchor_block = val
        .get("anchor_block")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    Ok((soul, emotion, anchor_block))
}

pub fn fetch_ai_soul_full() -> Result<(PermanentSoulRecord, Option<SoulEmotionRecord>), String> {
    let (soul, emotion, _) = fetch_ai_soul_with_anchor()?;
    Ok((soul, emotion))
}

pub fn save_ai_soul_full(
    name: &str,
    gender: &str,
    core_identity: &str,
    worldview: &str,
    voice_style: &str,
) -> Result<PermanentSoulRecord, String> {
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let _ = put_json(
        &agent,
        &engine_api::dna::assistant_settings(),
        json!({
            "assistant_name": name.trim(),
            "assistant_gender": gender.trim(),
            "onboarding_completed": true
        }),
        tok.as_deref(),
    );
    let mut body = serde_json::Map::new();
    body.insert("name".into(), json!(name.trim()));
    body.insert("gender".into(), json!(gender.trim()));
    if !core_identity.trim().is_empty() {
        body.insert("core_identity".into(), json!(core_identity.trim()));
    }
    if !worldview.trim().is_empty() {
        body.insert("worldview".into(), json!(worldview.trim()));
    }
    if !voice_style.trim().is_empty() {
        body.insert("voice_style".into(), json!(voice_style.trim()));
    }
    body.insert("core_locked".into(), json!(true));
    body.insert("reason".into(), json!("Updated from Watchman AI DNA panel"));
    let val = put_json(
        &agent,
        &engine_api::dna::ai_soul(),
        Value::Object(body),
        tok.as_deref(),
    )?;
    Ok(val
        .get("soul")
        .cloned()
        .and_then(|v| serde_json::from_value::<PermanentSoulRecord>(v).ok())
        .unwrap_or_default())
}

pub fn fetch_ai_kb_status_full() -> Result<AiKbStatusRecord, String> {
    let agent = client_with_timeout(4_000);
    let tok = read_owner_token();
    let val = get_json(&agent, &engine_api::dna::ai_kb_status(), tok.as_deref())?;
    let inner = val.get("status").cloned().unwrap_or(val);
    serde_json::from_value(inner).map_err(|e| e.to_string())
}

pub fn query_ai_kb_rich(query: &str) -> Result<AiKbQueryResponse, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(AiKbQueryResponse::default());
    }
    let agent = client_with_timeout(6_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::dna::ai_kb_query(),
        json!({ "message": q, "top_k": 5, "use_haru": true, "live_chat": true }),
        tok.as_deref(),
    )?;
    let arr = val
        .get("matches")
        .or_else(|| val.get("hits"))
        .or_else(|| val.get("cards"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let hits = arr
        .into_iter()
        .map(|item| {
            let card = item.get("card").unwrap_or(&item);
            let topic = card
                .get("topic")
                .or_else(|| card.get("title"))
                .or_else(|| card.get("situation"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Card");
            let emotion = card
                .get("emotion")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let strategy = card
                .get("strategy")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let title = match (emotion.is_empty(), strategy.is_empty()) {
                (false, false) => format!("{topic} ({emotion} · {strategy})"),
                (false, true) => format!("{topic} ({emotion})"),
                (true, false) => format!("{topic} ({strategy})"),
                (true, true) => topic.to_string(),
            };
            let source = card
                .get("source")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("kb")
                .to_string();
            let raw_snip = card
                .get("guidance")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    card.get("example_reply")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .or_else(|| {
                    card.get("situation")
                        .or_else(|| card.get("text"))
                        .or_else(|| card.get("summary"))
                        .or_else(|| card.get("content"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or("");
            AiKbHitRecord {
                title,
                source,
                snippet: raw_snip.chars().take(280).collect(),
            }
        })
        .collect();
    let prompt_block = val
        .get("prompt_block")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let soul_anchor_block = val
        .get("soul_anchor_block")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    Ok(AiKbQueryResponse {
        hits,
        prompt_block,
        soul_anchor_block,
    })
}

pub fn query_ai_kb_full(query: &str) -> Result<Vec<AiKbHitRecord>, String> {
    query_ai_kb_rich(query).map(|r| r.hits)
}

/// Scoped, grant-enforced, PII-scrubbed, audited DNA query (`POST /v1/memory/dna/query`).
pub fn query_scoped_dna_full(
    grantee: &str,
    session_id: &str,
    query: &str,
    limit: usize,
) -> Result<Value, String> {
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(
        &agent,
        &engine_api::dna::query(),
        json!({
            "grantee": grantee.trim(),
            "session_id": session_id.trim(),
            "query": query.trim(),
            "tables": [],
            "limit": limit.clamp(1, 20),
        }),
        tok.as_deref(),
    )
}

/// Formats a `POST /v1/memory/dna/query` result into a compact prompt section.
pub fn format_scoped_dna_block(val: &Value) -> Option<String> {
    let mut lines: Vec<String> = Vec::new();
    let rows = val
        .get("rows")
        .or_else(|| val.get("matches"))
        .or_else(|| val.get("results"))
        .and_then(Value::as_array);
    if let Some(arr) = rows {
        for item in arr.iter().take(8) {
            let table = item
                .get("table")
                .and_then(Value::as_str)
                .unwrap_or("dna");
            let data = item.get("data").or_else(|| item.get("entry")).unwrap_or(item);
            let label = data
                .get("field_id")
                .or_else(|| data.get("display_name"))
                .or_else(|| data.get("symbol"))
                .or_else(|| data.get("domain"))
                .or_else(|| data.get("platform"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let value = data
                .get("value")
                .or_else(|| data.get("relation"))
                .or_else(|| data.get("name"))
                .or_else(|| data.get("goal"))
                .or_else(|| data.get("distilled_signal"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let line = match (label.trim().is_empty(), value.trim().is_empty()) {
                (false, false) => format!("- [{table}] {}: {}", label.trim(), value.trim()),
                (false, true) => format!("- [{table}] {}", label.trim()),
                (true, false) => format!("- [{table}] {}", value.trim()),
                (true, true) => continue,
            };
            lines.push(line.chars().take(220).collect());
        }
    }
    if lines.is_empty() {
        return None;
    }
    Some(format!(
        "Scoped User DNA (grant-enforced recall for this turn):\n{}",
        lines.join("\n")
    ))
}

/// Queries behavioral AI DNA exemplars (`POST /v1/memory/dna/ai/query`) and formats
/// matching `do_rules` / `avoid_rules` into a compact Chat guidance block.
pub fn query_ai_dna_guidance_block(situation: &str, limit: usize) -> Option<String> {
    let q = situation.trim();
    if q.is_empty() {
        return None;
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::dna::ai_query(),
        json!({
            "situation": q,
            "channel": "watchman_chat",
            "limit": limit.clamp(1, 8),
        }),
        tok.as_deref(),
    )
    .ok()?;
    let arr = val.get("matches").and_then(Value::as_array)?;
    let mut lines: Vec<String> = Vec::new();
    for item in arr.iter().take(limit.clamp(1, 6)) {
        let ex = item.get("exemplar").unwrap_or(item);
        let cat = ex
            .get("category")
            .and_then(Value::as_str)
            .unwrap_or("general");
        let sit = ex
            .get("situation")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let do_rules: Vec<&str> = ex
            .get("do_rules")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).take(2).collect())
            .unwrap_or_default();
        let avoid_rules: Vec<&str> = ex
            .get("avoid_rules")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).take(2).collect())
            .unwrap_or_default();
        if sit.is_empty() && do_rules.is_empty() && avoid_rules.is_empty() {
            continue;
        }
        let mut parts = vec![format!("- [{cat}] {sit}")];
        if !do_rules.is_empty() {
            parts.push(format!("Do: {}.", do_rules.join("; ")));
        }
        if !avoid_rules.is_empty() {
            parts.push(format!("Avoid: {}.", avoid_rules.join("; ")));
        }
        lines.push(parts.join(" "));
    }
    if lines.is_empty() {
        return None;
    }
    Some(format!("Behavioral AI DNA guidance:\n{}", lines.join("\n")))
}

// ═══════════════════════ 5. AGENT OUTREACH & LEADS DNA (`inagent`) ═══════════════════════

/// Default outreach link/video/doc attachment included in `OutreachConfigRecord`.
/// Topic: outreach targeting
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutreachAttachmentRecord {
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub kind: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub label: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub url: String,
}

/// Outreach Lead configuration synced with `inagent` plus LinkedIn/X queries and project targeting.
/// Null-tolerant deserializers handle `booking_link: null` and `owner_timezone: null` cleanly.
/// Topic: outreach targeting
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutreachConfigRecord {
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub booking_link: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub owner_timezone: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub offer_summary: String,
    #[serde(default, deserialize_with = "deserialize_null_bool")]
    pub background_prospecting_enabled: bool,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub linkedin_dork_queries: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub x_developer_queries: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_null_u32")]
    pub min_cooldown_hours: u32,
    #[serde(default, deserialize_with = "deserialize_null_u32")]
    pub max_touches: u32,
    #[serde(default, deserialize_with = "deserialize_null_u32")]
    pub daily_cap_email: u32,
    #[serde(default, deserialize_with = "deserialize_null_u32")]
    pub daily_cap_x_dm: u32,
    #[serde(default, deserialize_with = "deserialize_null_u32")]
    pub daily_cap_linkedin_dm: u32,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub default_attachments: Vec<OutreachAttachmentRecord>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub target_projects: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub target_audiences: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub target_sources: Vec<String>,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub pitch_brief: String,
}

/// Aggregated Outreach Lead counters returned by `inagent :9186`.
/// Topic: outreach targeting
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutreachStatsRecord {
    #[serde(default, deserialize_with = "deserialize_null_usize")]
    pub total_leads: usize,
    #[serde(default, deserialize_with = "deserialize_null_usize")]
    pub replied_count: usize,
    #[serde(default, deserialize_with = "deserialize_null_usize")]
    pub meetings_drafted: usize,
    #[serde(default, deserialize_with = "deserialize_null_usize")]
    pub suppressed_count: usize,
}

/// Single Outreach Lead record returned by `inagent` including source platform, DNA sync,
/// and Knowledge Graph node link (`graph_node_id`). Null-tolerant on every scalar field.
/// Topic: outreach targeting
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutreachProspectRecord {
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub id: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub name: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub role: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub company: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub company_domain: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub x_handle: Option<String>,
    #[serde(default)]
    pub linkedin_url: Option<String>,
    #[serde(default)]
    pub github_url: Option<String>,
    #[serde(default)]
    pub website_url: Option<String>,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub source: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub signal_reason: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub preferred_channel: String,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub status: String,
    #[serde(default, deserialize_with = "deserialize_null_u32")]
    pub fit_score: u32,
    #[serde(default, deserialize_with = "deserialize_null_u32")]
    pub touch_count: u32,
    #[serde(default, deserialize_with = "deserialize_null_bool")]
    pub dna_synced: bool,
    #[serde(default)]
    pub graph_node_id: Option<String>,
    #[serde(default)]
    pub last_reply_summary: Option<String>,
}

/// Top-level Outreach DNA snapshot combining config, stats, prospects, and send route.
/// Topic: outreach targeting
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutreachDnaSnapshotRecord {
    #[serde(default)]
    pub last_reply_heartbeat_unix: Option<i64>,
    #[serde(default)]
    pub config: OutreachConfigRecord,
    #[serde(default)]
    pub stats: OutreachStatsRecord,
    #[serde(default, deserialize_with = "deserialize_null_vec")]
    pub prospects: Vec<OutreachProspectRecord>,
    #[serde(default, deserialize_with = "deserialize_null_string")]
    pub active_send_route: String,
}

/// Fault-tolerantly parses `GET /v1/personal/outreach/dna` so explicit JSON `null` values
/// (`booking_link: null`, `owner_timezone: null`, etc.) never drop leads or config.
/// Topic: outreach targeting
pub fn parse_outreach_dna_value(val: &Value) -> OutreachDnaSnapshotRecord {
    let config = val
        .get("config")
        .cloned()
        .and_then(|v| serde_json::from_value::<OutreachConfigRecord>(v).ok())
        .unwrap_or_default();
    let stats = val
        .get("stats")
        .cloned()
        .and_then(|v| serde_json::from_value::<OutreachStatsRecord>(v).ok())
        .unwrap_or_default();
    let prospects = val
        .get("prospects")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| serde_json::from_value::<OutreachProspectRecord>(item.clone()).ok())
                .collect()
        })
        .unwrap_or_default();
    let active_send_route = val
        .pointer("/email_access/active_send_route")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    OutreachDnaSnapshotRecord {
        last_reply_heartbeat_unix: val.get("last_reply_heartbeat_unix").and_then(Value::as_i64),
        config,
        stats,
        prospects,
        active_send_route,
    }
}

/// Fetches live Outreach DNA config, stats, and tracked prospects from `inagent :9186`.
/// Topic: outreach targeting
pub fn fetch_outreach_dna_full() -> Result<OutreachDnaSnapshotRecord, String> {
    let agent = client_with_timeout(5_000);
    let val = get_json(&agent, &engine_api::inagent::outreach_dna(), None)?;
    Ok(parse_outreach_dna_value(&val))
}

/// Persists Outreach DNA cadence settings plus live project/audience/source targeting
/// and editable LinkedIn/X queries to `inagent :9186`.
/// Topic: outreach targeting
pub fn update_outreach_dna_config(
    booking_link: &str,
    owner_timezone: &str,
    min_cooldown_hours: u32,
    max_touches: u32,
    attach_kind: &str,
    attach_label: &str,
    attach_url: &str,
) -> Result<(), String> {
    let attachments = if attach_url.trim().is_empty() {
        vec![]
    } else {
        vec![json!({
            "kind": attach_kind,
            "label": if attach_label.trim().is_empty() { "Shared link" } else { attach_label.trim() },
            "url": attach_url.trim(),
        })]
    };
    // Include user-configured outreach project/audience/source targeting and editable LinkedIn/X
    // queries from Settings (never overwriting live `inagent` queries with hardcoded defaults).
    let local_targeting = crate::load_outreach_project_targeting();
    let mut payload = serde_json::Map::new();
    payload.insert("booking_link".into(), json!(booking_link.trim()));
    payload.insert("owner_timezone".into(), json!(owner_timezone.trim()));
    payload.insert("min_cooldown_hours".into(), json!(min_cooldown_hours.clamp(12, 720)));
    payload.insert("max_touches".into(), json!(max_touches.clamp(1, 5)));
    payload.insert("default_attachments".into(), json!(attachments));
    payload.insert("target_projects".into(), json!(local_targeting.target_projects));
    payload.insert("target_audiences".into(), json!(local_targeting.target_audiences));
    payload.insert("target_sources".into(), json!(local_targeting.target_sources));
    if !local_targeting.pitch_brief.trim().is_empty() {
        payload.insert("offer_summary".into(), json!(local_targeting.pitch_brief.trim()));
        payload.insert("pitch_brief".into(), json!(local_targeting.pitch_brief.trim()));
    }
    if !local_targeting.linkedin_queries.is_empty() {
        payload.insert(
            "linkedin_dork_queries".into(),
            json!(local_targeting.linkedin_queries),
        );
    }
    if !local_targeting.x_queries.is_empty() {
        payload.insert("x_developer_queries".into(), json!(local_targeting.x_queries));
    }
    let agent = client_with_timeout(6_000);
    post_json(
        &agent,
        &engine_api::inagent::outreach_config(),
        Value::Object(payload),
        None,
    )?;
    Ok(())
}

/// Runs live multi-platform prospect discovery via `inagent` (`POST /v1/personal/outreach/prospect`)
/// across the owner's selected research sources (LinkedIn, X, GitHub, HN, Reddit).
/// Topic: outreach targeting
pub fn run_outreach_prospect_query(query: &str) -> Result<Value, String> {
    let q = query.trim();
    if q.is_empty() {
        return Err("Enter a search query (e.g. \"CTO AI coding tools\") to find leads.".into());
    }
    let targeting = crate::load_outreach_project_targeting();
    let sources: Vec<String> = if targeting.target_sources.is_empty() {
        crate::OUTREACH_SOURCE_OPTIONS
            .iter()
            .map(|(k, _)| (*k).to_string())
            .collect()
    } else {
        targeting.target_sources
    };
    let agent = client_with_timeout(20_000);
    post_json(
        &agent,
        &engine_api::inagent::outreach_prospect(),
        json!({
            "sources": sources,
            "queries": [q],
            "limit_per_query": 10,
            "auto_enrich": true,
            "auto_draft": false
        }),
        None,
    )
}

pub fn enrich_outreach_lead(prospect_id: &str, website_url: Option<&str>) -> Result<Value, String> {
    let mut body = serde_json::Map::new();
    body.insert("prospect_id".into(), json!(prospect_id));
    if let Some(url) = website_url.map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("website_url".into(), json!(url));
    }
    let agent = client_with_timeout(15_000);
    post_json(
        &agent,
        &engine_api::inagent::outreach_enrich(),
        Value::Object(body),
        None,
    )
}

pub fn draft_outreach_lead(prospect_id: &str) -> Result<Value, String> {
    let agent = client_with_timeout(12_000);
    post_json(
        &agent,
        &engine_api::inagent::outreach_draft(),
        json!({ "prospect_id": prospect_id }),
        None,
    )
}

pub fn suppress_outreach_lead(target: &str) -> Result<Value, String> {
    let agent = client_with_timeout(6_000);
    post_json(
        &agent,
        &engine_api::inagent::outreach_suppress(),
        json!({ "value": target.trim() }),
        None,
    )
}

pub fn trigger_outreach_heartbeat() -> Result<Value, String> {
    let agent = client_with_timeout(15_000);
    post_json(&agent, &engine_api::inagent::scheduler_trigger(), json!({}), None)
}

// ═══════════════════════ 6. PRIVACY GRANTS & AUDIT LOG ═══════════════════════

pub const GRANTABLE_DNA_TABLES: &[(&str, &str)] = &[
    ("dna_identity", "Identity (all)"),
    ("dna_identity.communication", "Identity · Communication"),
    ("dna_platform_voice", "Platform Voice"),
    ("dna_relationships", "Relationships (full)"),
    ("dna_relationships.style_only", "Relationships · Style Only"),
    ("dna_interests_holdings", "Holdings & Watchlist"),
    ("dna_learning_map", "Learning Map"),
    ("dna_events_episodic", "Episodic Stream"),
];

pub const QUICK_DNA_GRANTEES: &[&str] = &[
    "personal_assistant.reply_writer",
    "personal_assistant.teacher",
    "personal_assistant.watcher",
];

pub fn fetch_dna_grants_list() -> Result<Vec<DnaAccessGrantRecord>, String> {
    let agent = client_with_timeout(4_000);
    let tok = read_owner_token();
    let val = get_json(&agent, &engine_api::dna::grants(), tok.as_deref())?;
    let arr = val
        .get("grants")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<DnaAccessGrantRecord>>(v).ok())
        .unwrap_or_default();
    Ok(arr)
}

pub fn save_dna_grant_typed(
    grantee: &str,
    allowed_tables: &[String],
    denied_fields: &[String],
    max_rows_per_query: u32,
    require_owner_approval_to_expand: bool,
) -> Result<DnaAccessGrantRecord, String> {
    let target = grantee.trim();
    if target.is_empty() {
        return Err("Enter a grantee agent id first.".into());
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = put_json(
        &agent,
        &engine_api::dna::grants(),
        json!({
            "grantee": target,
            "allowed_tables": allowed_tables,
            "denied_fields": denied_fields,
            "max_rows_per_query": max_rows_per_query.clamp(1, 100),
            "require_owner_approval_to_expand": require_owner_approval_to_expand,
        }),
        tok.as_deref(),
    )?;
    Ok(val
        .get("grant")
        .cloned()
        .and_then(|v| serde_json::from_value::<DnaAccessGrantRecord>(v).ok())
        .unwrap_or_else(|| DnaAccessGrantRecord {
            grantee: target.to_string(),
            allowed_tables: allowed_tables.to_vec(),
            denied_fields: denied_fields.to_vec(),
            max_rows_per_query,
            require_owner_approval_to_expand,
            ..Default::default()
        }))
}

pub fn revoke_dna_grant_typed(grantee: &str) -> Result<(), String> {
    delete_dna_entry_typed("dna_access_grants", grantee)?;
    Ok(())
}

pub fn fetch_dna_audit_list(limit: usize) -> Result<Vec<DnaAuditEntryRecord>, String> {
    let agent = client_with_timeout(4_000);
    let tok = read_owner_token();
    let val = get_json(&agent, &engine_api::dna::audit(limit), tok.as_deref())?;
    let arr = val
        .get("entries")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<DnaAuditEntryRecord>>(v).ok())
        .unwrap_or_default();
    Ok(arr)
}

pub fn make_dna_slug_id(prefix: &str, raw: &str) -> String {
    let mut cleaned = String::new();
    let mut last_dash = false;
    for ch in raw.trim().to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            cleaned.push(ch);
            last_dash = false;
        } else if !last_dash && !cleaned.is_empty() {
            cleaned.push('-');
            last_dash = true;
        }
    }
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        format!("{prefix}-{}", crate::current_unix_ms())
    } else {
        format!("{prefix}-{trimmed}")
    }
}

pub fn parse_csv_tokens(raw: &str) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    for part in raw.split(',') {
        let s = part.trim();
        if !s.is_empty() && seen.insert(s.to_lowercase()) {
            out.push(s.to_string());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audits_and_fixes_whatsapp_missing_country_codes() {
        let mut missing_in = BTreeMap::new();
        missing_in.insert("whatsapp".into(), "9876543210".into());
        let audit = inspect_whatsapp_contact_phone(&missing_in).expect("whatsapp detected");
        assert!(audit.missing_country_code);
        assert_eq!(normalize_whatsapp_e164("9876543210", "+91"), "+919876543210");
        assert_eq!(normalize_whatsapp_e164("09876543210", "+91"), "+919876543210");
        assert_eq!(normalize_whatsapp_e164("(415) 555-1234", "+1"), "+14155551234");

        let mut ok_intl = BTreeMap::new();
        ok_intl.insert("whatsapp".into(), "+919876543210".into());
        let audit_ok = inspect_whatsapp_contact_phone(&ok_intl).expect("intl detected");
        assert!(!audit_ok.missing_country_code);
        assert_eq!(normalize_whatsapp_e164("+919876543210", "+1"), "+919876543210");

        let mut jid = BTreeMap::new();
        jid.insert("whatsapp".into(), "919876543210@s.whatsapp.net".into());
        let audit_jid = inspect_whatsapp_contact_phone(&jid).expect("jid detected");
        assert!(!audit_jid.missing_country_code);

        assert_eq!(infer_country_dial_code("India"), "+91");
        assert_eq!(infer_country_dial_code("United States"), "+1");
        assert_eq!(infer_country_dial_code("UK"), "+44");

        let notes = write_media_sharing_policy("aliases: Mom", "allow");
        assert_eq!(read_media_sharing_policy(&notes), "allow");
        assert!(notes.contains("aliases: Mom"));
    }

    /// Verifies live `inmem :9180` DNA snapshot payloads (`completion_pct: 83.0` float) and live
    /// `inagent :9186` Outreach DNA payloads (`booking_link: null`, `owner_timezone: null`)
    /// deserialize cleanly without dropping holdings, contacts, or prospects.
    /// Topic: tests
    #[test]
    fn parses_live_float_completion_and_null_outreach_fields() {
        let dna_json = json!({
            "scope_id": "personal",
            "snapshot": {
                "completion_pct": 83.0,
                "dna_interests_holdings": [
                    {
                        "id": "hold-btc",
                        "kind": "stock",
                        "symbol": "BTC",
                        "name": "Bitcoin",
                        "status": "holding",
                        "locked_by_owner": true,
                        "source": "owner_edit",
                        "watch_rules": { "pct_move_24h": 6.0, "breaking_news_alerts": true }
                    }
                ],
                "dna_relationships": [
                    {
                        "contact_id": "c-1",
                        "display_name": "Alex",
                        "relation": "contact",
                        "channels": {}
                    }
                ]
            }
        });
        let snap = parse_dna_snapshot_value(&dna_json);
        assert_eq!(snap.completion_pct, 83);
        assert_eq!(snap.dna_interests_holdings.len(), 1);
        assert_eq!(snap.dna_interests_holdings[0].symbol, "BTC");
        assert_eq!(snap.dna_relationships.len(), 1);

        let outreach_json = json!({
            "ok": true,
            "config": {
                "booking_link": null,
                "owner_timezone": null,
                "offer_summary": "Watchman local-first AI workspace",
                "background_prospecting_enabled": true,
                "linkedin_dork_queries": ["site:linkedin.com/in/ \"CTO\""],
                "x_developer_queries": ["\"claude code\" developer"],
                "min_cooldown_hours": 72,
                "max_touches": 3
            },
            "stats": { "total_leads": 37, "replied_count": 0, "meetings_drafted": 0 },
            "prospects": [
                {
                    "id": "lead-1",
                    "name": "Thomas Connor",
                    "role": "CTO",
                    "company": "Acme",
                    "source": "linkedin_dork",
                    "fit_score": 86,
                    "dna_synced": true,
                    "graph_node_id": "n-123"
                }
            ]
        });
        let out = parse_outreach_dna_value(&outreach_json);
        assert_eq!(out.config.booking_link, "");
        assert_eq!(out.config.offer_summary, "Watchman local-first AI workspace");
        assert_eq!(out.config.linkedin_dork_queries.len(), 1);
        assert_eq!(out.stats.total_leads, 37);
        assert_eq!(out.prospects.len(), 1);
        assert_eq!(out.prospects[0].graph_node_id.as_deref(), Some("n-123"));
    }
}
