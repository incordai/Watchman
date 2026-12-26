//! Typed 1:1 HTTP clients for Settings › Profile (`ProfilePage.tsx`):
//! 1. **About You** (`GET/POST engine_api::user::profile()`, local LLM note summarizer)
//! 2. **People** (`GET engine_api::dna::snapshot()`, `PATCH/PUT engine_api::dna::entry()`,
//!    relationship catalog, alias/nickname parser, and live WhatsApp/Email/X observer sync)
//! 3. **Payments** (`GET/PUT/POST/DELETE engine_api::privacy::crypto*` Web3 BNB/ETH/Polygon/Base
//!    + local encrypted Payment Cards & Payment Links via `engine_api::privacy::vault*`)
//! 4. **Privacy Shield & Personal Vault** (`GET engine_api::privacy::ai_view()`,
//!    `PUT engine_api::privacy::settings()`, `POST/DELETE engine_api::privacy::vault*`,
//!    `POST engine_api::privacy::tokenize()` & `detokenize()`, local-only token restoration)

#![deny(unsafe_code)]

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    client_with_timeout, delete_json, engine_api, get_json, patch_json, post_json, put_json,
    read_owner_token,
};

// ═══════════════════════ 1. ABOUT YOU (ASSISTANT PROFILE) ═══════════════════════

pub const PROFILE_MAX_NAME: usize = 80;
pub const PROFILE_MAX_FIELD: usize = 120;
pub const PROFILE_MAX_INTERESTS: usize = 20;
pub const PROFILE_MAX_INTEREST_LEN: usize = 60;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserProfileRecord {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub place: String,
    #[serde(default)]
    pub country: String,
    /// `YYYY-MM-DD` or empty.
    #[serde(default)]
    pub dob: String,
    #[serde(default)]
    pub interests: Vec<String>,
    #[serde(default)]
    pub job: String,
    #[serde(default)]
    pub updated_at_ms: Option<i64>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum UserProfileStatus {
    #[default]
    Loading,
    None,
    Saved,
    Unavailable,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UserProfileResponse {
    pub status: UserProfileStatus,
    pub profile: UserProfileRecord,
    pub line: String,
    pub tokenized_line: Option<String>,
    pub privacy_protected: Option<bool>,
}

pub fn parse_interests_csv(raw: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for part in raw.split(',') {
        let item = part.trim();
        if item.is_empty() {
            continue;
        }
        let key = item.to_lowercase();
        if seen.insert(key) {
            out.push(item.to_string());
        }
    }
    out
}

fn is_one_line_plain(s: &str) -> bool {
    !s.chars().any(|c| c.is_control())
}

/// Validates profile fields against Inmem's exact limits (`user_profile.rs`).
pub fn validate_user_profile(p: &UserProfileRecord) -> BTreeMap<&'static str, String> {
    let mut errs: BTreeMap<&'static str, String> = BTreeMap::new();
    let name = p.name.trim();
    if name.is_empty() {
        errs.insert("name", "Your name is needed.".into());
    } else if name.chars().count() > PROFILE_MAX_NAME {
        errs.insert("name", format!("At most {PROFILE_MAX_NAME} characters."));
    } else if !is_one_line_plain(name) {
        errs.insert("name", "One line of plain text.".into());
    }

    for (key, val) in [
        ("place", p.place.as_str()),
        ("country", p.country.as_str()),
        ("job", p.job.as_str()),
    ] {
        let trimmed = val.trim();
        if trimmed.chars().count() > PROFILE_MAX_FIELD {
            errs.insert(key, format!("At most {PROFILE_MAX_FIELD} characters."));
        } else if !is_one_line_plain(trimmed) {
            errs.insert(key, "One line of plain text.".into());
        }
    }

    if p.interests.len() > PROFILE_MAX_INTERESTS {
        errs.insert(
            "interests",
            format!("At most {PROFILE_MAX_INTERESTS} interests."),
        );
    } else if p
        .interests
        .iter()
        .any(|i| i.chars().count() > PROFILE_MAX_INTEREST_LEN || !is_one_line_plain(i))
    {
        errs.insert(
            "interests",
            format!("Each interest is one line of at most {PROFILE_MAX_INTEREST_LEN} characters."),
        );
    }

    let dob = p.dob.trim();
    if !dob.is_empty() {
        let valid_ymd = dob.len() == 10
            && dob.as_bytes()[4] == b'-'
            && dob.as_bytes()[7] == b'-'
            && dob[0..4].parse::<u32>().ok().is_some_and(|y| (1900..=2100).contains(&y))
            && dob[5..7].parse::<u32>().ok().is_some_and(|m| (1..=12).contains(&m))
            && dob[8..10].parse::<u32>().ok().is_some_and(|d| (1..=31).contains(&d));
        if !valid_ymd {
            errs.insert("dob", "Use YYYY-MM-DD (1900 or later).".into());
        }
    }
    errs
}

fn parse_profile_value(raw: &Value) -> UserProfileRecord {
    let get_s = |k: &str| {
        raw.get(k)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let interests = raw
        .get("interests")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let updated_at_ms = raw
        .get("updated_at_ms")
        .and_then(Value::as_i64)
        .filter(|&v| v > 0);
    UserProfileRecord {
        name: get_s("name"),
        place: get_s("place"),
        country: get_s("country"),
        dob: get_s("dob"),
        interests,
        job: get_s("job"),
        updated_at_ms,
    }
}

/// `GET engine_api::user::profile()` — reads the owner's profile from the local Inmem assistant DB.
pub fn fetch_user_profile_typed() -> Result<UserProfileResponse, String> {
    let agent = client_with_timeout(4_000);
    let tok = read_owner_token();
    let mut req = agent.get(&engine_api::user::profile());
    if let Some(t) = tok.as_deref() {
        req = req.header("Authorization", &format!("Bearer {t}"));
    }
    let mut resp = req.call().map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let body = resp.body_mut().read_json::<Value>().unwrap_or(Value::Null);
    if status == 404 {
        let has_err = body.get("error").and_then(Value::as_str).is_some();
        return Ok(UserProfileResponse {
            status: if has_err {
                UserProfileStatus::None
            } else {
                UserProfileStatus::Unavailable
            },
            ..Default::default()
        });
    }
    if status >= 400 {
        let msg = body
            .get("error")
            .and_then(Value::as_str)
            .map(String::from)
            .unwrap_or_else(|| format!("memory engine answered HTTP {status}"));
        return Err(msg);
    }
    let profile = parse_profile_value(body.get("profile").unwrap_or(&Value::Null));
    let line = body
        .get("line")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let tokenized_line = body
        .get("tokenized_line")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let privacy_protected = body.get("privacy_protected").and_then(Value::as_bool);
    let st = if profile.name.trim().is_empty() {
        UserProfileStatus::None
    } else {
        UserProfileStatus::Saved
    };
    Ok(UserProfileResponse {
        status: st,
        profile,
        line,
        tokenized_line,
        privacy_protected,
    })
}

/// `POST engine_api::user::profile()` — saves the complete assistant profile to Inmem.
pub fn save_user_profile_typed(p: &UserProfileRecord) -> Result<UserProfileResponse, String> {
    let errs = validate_user_profile(p);
    if let Some((_, first)) = errs.into_iter().next() {
        return Err(first);
    }
    let mut map = serde_json::Map::new();
    map.insert("name".into(), json!(p.name.trim()));
    for (k, v) in [
        ("place", p.place.trim()),
        ("country", p.country.trim()),
        ("dob", p.dob.trim()),
        ("job", p.job.trim()),
    ] {
        if !v.is_empty() {
            map.insert(k.into(), json!(v));
        }
    }
    if !p.interests.is_empty() {
        map.insert("interests".into(), json!(p.interests));
    }

    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let answer = post_json(&agent, &engine_api::user::profile(), Value::Object(map), tok.as_deref())?;
    let profile = parse_profile_value(answer.get("profile").unwrap_or(&Value::Null));
    let line = answer
        .get("line")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let tokenized_line = answer
        .get("tokenized_line")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let privacy_protected = answer.get("privacy_protected").and_then(Value::as_bool);
    Ok(UserProfileResponse {
        status: UserProfileStatus::Saved,
        profile,
        line,
        tokenized_line,
        privacy_protected,
    })
}

/// Extracts profile fields from a free-form "Tell me about yourself" note using Inmem's local
/// Mini-LLM (`POST engine_api::llm::chat_completions()`), keeping everything on-device.
pub fn summarize_about_you_note(
    note: &str,
    existing: &UserProfileRecord,
) -> Result<UserProfileRecord, String> {
    let clean = note.trim();
    if clean.is_empty() {
        return Err("Write or dictate a short note about yourself first.".into());
    }
    let agent = client_with_timeout(20_000);
    let tok = read_owner_token();
    let prompt = format!(
        "Extract ONLY factual personal profile fields from the user's note below and reply with valid JSON ONLY (no markdown, no explanation) with keys: name, place, country, dob (YYYY-MM-DD or empty), job, interests (array of strings). Leave unknown fields empty.\n\nNote:\n{clean}"
    );
    let Some(local_model) = crate::sessions::haru::cached_local_haru_model_id() else {
        return Err(
            "Local Haru model is not selected in Background Jobs settings (or running on CPU-only). Update your profile fields manually or enable local engine in Settings."
                .into(),
        );
    };
    let body = json!({
        "model": local_model,
        "messages": [
            { "role": "system", "content": "Return strict JSON with keys: name, place, country, dob, job, interests." },
            { "role": "user", "content": prompt }
        ],
        "temperature": 0.1,
        "max_tokens": 300
    });
    if let Ok(resp) = post_json(&agent, &engine_api::llm::chat_completions(), body, tok.as_deref())
        && let Some(content) = resp
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
        && let Some(start) = content.find('{')
        && let Some(end) = content.rfind('}')
        && let Ok(parsed) = serde_json::from_str::<Value>(&content[start..=end])
    {
        let mut merged = existing.clone();
        let take_s = |k: &str| {
            parsed
                .get(k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
        };
        if let Some(v) = take_s("name") {
            merged.name = v;
        }
        if let Some(v) = take_s("place") {
            merged.place = v;
        }
        if let Some(v) = take_s("country") {
            merged.country = v;
        }
        if let Some(v) = take_s("dob") {
            merged.dob = v;
        }
        if let Some(v) = take_s("job") {
            merged.job = v;
        }
        if let Some(arr) = parsed.get("interests").and_then(Value::as_array) {
            let items: Vec<String> = arr
                .iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            if !items.is_empty() {
                merged.interests = items;
            }
        }
        return Ok(merged);
    }

    // Local deterministic fallback parser when Mini-LLM is not loaded
    let mut merged = existing.clone();
    let lower = clean.to_lowercase();
    for marker in ["my name is ", "i am ", "i'm ", "call me "] {
        if let Some(idx) = lower.find(marker) {
            let rest = &clean[idx + marker.len()..];
            let cand: String = rest
                .split([',', '.', ';', '\n'])
                .next()
                .unwrap_or("")
                .split_whitespace()
                .take(3)
                .collect::<Vec<_>>()
                .join(" ");
            if !cand.is_empty() && cand.len() <= 40 && merged.name.is_empty() {
                merged.name = cand;
                break;
            }
        }
    }
    for marker in ["live in ", "from ", "based in "] {
        if let Some(idx) = lower.find(marker) {
            let rest = &clean[idx + marker.len()..];
            let cand = rest.split(['.', ';', '\n']).next().unwrap_or("").trim();
            if let Some((city, country)) = cand.split_once(',') {
                if !city.trim().is_empty() {
                    merged.place = city.trim().to_string();
                }
                if !country.trim().is_empty() {
                    merged.country = country.trim().to_string();
                }
            } else if !cand.is_empty() {
                merged.place = cand.to_string();
            }
            break;
        }
    }
    for marker in ["work as ", "i build ", "i do ", "job is "] {
        if let Some(idx) = lower.find(marker) {
            let rest = &clean[idx + marker.len()..];
            let cand = rest.split(['.', ';', '\n']).next().unwrap_or("").trim();
            if !cand.is_empty() {
                merged.job = cand.to_string();
                break;
            }
        }
    }
    for marker in ["like ", "love ", "interests are ", "hobbies are ", "enjoy "] {
        if let Some(idx) = lower.find(marker) {
            let rest = &clean[idx + marker.len()..];
            let cand = rest.split(['.', ';', '\n']).next().unwrap_or("").trim();
            let parsed = parse_interests_csv(&cand.replace(" and ", ", "));
            if !parsed.is_empty() {
                merged.interests = parsed;
                break;
            }
        }
    }
    Ok(merged)
}

// ═══════════════════════ 2. PEOPLE (DNA RELATIONSHIPS) ═══════════════════════

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RelationshipCategory {
    Family,
    Friends,
    Business,
    Services,
    Other,
}

impl RelationshipCategory {
    pub fn id(self) -> &'static str {
        match self {
            Self::Family => "family",
            Self::Friends => "friends",
            Self::Business => "business",
            Self::Services => "services",
            Self::Other => "other",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Family => "Family",
            Self::Friends => "Friends & Personal",
            Self::Business => "Business & Work",
            Self::Services => "Home & Services",
            Self::Other => "Other",
        }
    }
}

pub const PROFILE_PEOPLE_GROUPS: [RelationshipCategory; 5] = [
    RelationshipCategory::Family,
    RelationshipCategory::Friends,
    RelationshipCategory::Business,
    RelationshipCategory::Services,
    RelationshipCategory::Other,
];

#[derive(Clone, Copy, Debug)]
pub struct RelationshipOptionSpec {
    pub value: &'static str,
    pub label: &'static str,
    pub category: RelationshipCategory,
    pub default_tier: &'static str,
}

pub const RELATIONSHIP_OPTIONS: &[RelationshipOptionSpec] = &[
    // Family
    RelationshipOptionSpec { value: "wife", label: "Wife", category: RelationshipCategory::Family, default_tier: "vip" },
    RelationshipOptionSpec { value: "husband", label: "Husband", category: RelationshipCategory::Family, default_tier: "vip" },
    RelationshipOptionSpec { value: "spouse", label: "Spouse / Partner", category: RelationshipCategory::Family, default_tier: "vip" },
    RelationshipOptionSpec { value: "daughter", label: "Daughter", category: RelationshipCategory::Family, default_tier: "vip" },
    RelationshipOptionSpec { value: "son", label: "Son", category: RelationshipCategory::Family, default_tier: "vip" },
    RelationshipOptionSpec { value: "mother", label: "Mother", category: RelationshipCategory::Family, default_tier: "vip" },
    RelationshipOptionSpec { value: "father", label: "Father", category: RelationshipCategory::Family, default_tier: "vip" },
    RelationshipOptionSpec { value: "sister", label: "Sister", category: RelationshipCategory::Family, default_tier: "close" },
    RelationshipOptionSpec { value: "brother", label: "Brother", category: RelationshipCategory::Family, default_tier: "close" },
    RelationshipOptionSpec { value: "aunt", label: "Aunt", category: RelationshipCategory::Family, default_tier: "close" },
    RelationshipOptionSpec { value: "uncle", label: "Uncle", category: RelationshipCategory::Family, default_tier: "close" },
    RelationshipOptionSpec { value: "cousin", label: "Cousin", category: RelationshipCategory::Family, default_tier: "close" },
    RelationshipOptionSpec { value: "grandmother", label: "Grandmother", category: RelationshipCategory::Family, default_tier: "vip" },
    RelationshipOptionSpec { value: "grandfather", label: "Grandfather", category: RelationshipCategory::Family, default_tier: "vip" },
    RelationshipOptionSpec { value: "in_law", label: "In-Law", category: RelationshipCategory::Family, default_tier: "close" },
    RelationshipOptionSpec { value: "family", label: "Other Family", category: RelationshipCategory::Family, default_tier: "close" },
    // Friends & Personal
    RelationshipOptionSpec { value: "best_friend", label: "Best Friend", category: RelationshipCategory::Friends, default_tier: "vip" },
    RelationshipOptionSpec { value: "close_friend", label: "Close Friend", category: RelationshipCategory::Friends, default_tier: "close" },
    RelationshipOptionSpec { value: "friend", label: "Friend", category: RelationshipCategory::Friends, default_tier: "close" },
    RelationshipOptionSpec { value: "neighbor", label: "Neighbor", category: RelationshipCategory::Friends, default_tier: "normal" },
    RelationshipOptionSpec { value: "mentor", label: "Mentor", category: RelationshipCategory::Friends, default_tier: "close" },
    RelationshipOptionSpec { value: "community", label: "Community / Club", category: RelationshipCategory::Friends, default_tier: "normal" },
    // Business & Work
    RelationshipOptionSpec { value: "business_partner", label: "Business Partner", category: RelationshipCategory::Business, default_tier: "vip" },
    RelationshipOptionSpec { value: "co_founder", label: "Co-Founder", category: RelationshipCategory::Business, default_tier: "vip" },
    RelationshipOptionSpec { value: "colleague", label: "Colleague", category: RelationshipCategory::Business, default_tier: "close" },
    RelationshipOptionSpec { value: "employee", label: "Employee / Staff", category: RelationshipCategory::Business, default_tier: "close" },
    RelationshipOptionSpec { value: "manager", label: "Manager / Boss", category: RelationshipCategory::Business, default_tier: "vip" },
    RelationshipOptionSpec { value: "client", label: "Client", category: RelationshipCategory::Business, default_tier: "close" },
    RelationshipOptionSpec { value: "investor", label: "Investor", category: RelationshipCategory::Business, default_tier: "vip" },
    RelationshipOptionSpec { value: "vendor", label: "Vendor / Supplier", category: RelationshipCategory::Business, default_tier: "normal" },
    RelationshipOptionSpec { value: "advisor", label: "Advisor / Lawyer / Accountant", category: RelationshipCategory::Business, default_tier: "close" },
    // Home & Services
    RelationshipOptionSpec { value: "house_cleaner", label: "House Cleaner", category: RelationshipCategory::Services, default_tier: "normal" },
    RelationshipOptionSpec { value: "driver", label: "Driver", category: RelationshipCategory::Services, default_tier: "normal" },
    RelationshipOptionSpec { value: "handyman", label: "Handyman / Technician", category: RelationshipCategory::Services, default_tier: "normal" },
    RelationshipOptionSpec { value: "mechanic", label: "Mechanic", category: RelationshipCategory::Services, default_tier: "normal" },
    RelationshipOptionSpec { value: "plumber_electrician", label: "Electrician / Plumber", category: RelationshipCategory::Services, default_tier: "normal" },
    RelationshipOptionSpec { value: "doctor", label: "Doctor / Medical", category: RelationshipCategory::Services, default_tier: "close" },
    RelationshipOptionSpec { value: "teacher", label: "Teacher / Tutor", category: RelationshipCategory::Services, default_tier: "normal" },
    RelationshipOptionSpec { value: "delivery", label: "Delivery / Courier", category: RelationshipCategory::Services, default_tier: "normal" },
    RelationshipOptionSpec { value: "bank_support", label: "Bank / Support", category: RelationshipCategory::Services, default_tier: "normal" },
    RelationshipOptionSpec { value: "government", label: "Government / Official", category: RelationshipCategory::Services, default_tier: "normal" },
    // Other
    RelationshipOptionSpec { value: "acquaintance", label: "Acquaintance", category: RelationshipCategory::Other, default_tier: "normal" },
    RelationshipOptionSpec { value: "contact", label: "Unassigned Contact", category: RelationshipCategory::Other, default_tier: "normal" },
];

pub fn normalize_relation_value(raw: &str) -> String {
    let cleaned = raw
        .trim()
        .to_lowercase()
        .replace([' ', '-'], "_");
    if cleaned.is_empty() {
        return "contact".into();
    }
    if RELATIONSHIP_OPTIONS.iter().any(|o| o.value == cleaned) {
        return cleaned;
    }
    match cleaned.as_str() {
        "mom" | "mummy" | "mama" => "mother".into(),
        "dad" | "papa" => "father".into(),
        "partner" => "business_partner".into(),
        "cleaner" | "maid" => "house_cleaner".into(),
        _ => cleaned,
    }
}

pub fn is_assigned_relation(raw: &str) -> bool {
    let norm = normalize_relation_value(raw);
    !matches!(norm.as_str(), "contact" | "other" | "unknown")
}

pub fn relation_category(raw: &str) -> RelationshipCategory {
    let norm = normalize_relation_value(raw);
    RELATIONSHIP_OPTIONS
        .iter()
        .find(|o| o.value == norm)
        .map(|o| o.category)
        .unwrap_or(RelationshipCategory::Other)
}

pub fn tier_for_relation(raw: &str) -> &'static str {
    let norm = normalize_relation_value(raw);
    RELATIONSHIP_OPTIONS
        .iter()
        .find(|o| o.value == norm)
        .map(|o| o.default_tier)
        .unwrap_or("normal")
}

pub fn format_relation_label(raw: &str) -> String {
    let norm = normalize_relation_value(raw);
    if let Some(opt) = RELATIONSHIP_OPTIONS.iter().find(|o| o.value == norm) {
        return opt.label.to_string();
    }
    norm.split('_')
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut ch = w.chars();
            match ch.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), ch.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Extract contact nicknames / 2nd names / AI aliases from `tone_notes` (`aliases: Marjorie, Queen`).
pub fn read_relationship_aliases(tone_notes: &str) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<String> = Vec::new();
    for part in tone_notes.split('|') {
        let trimmed = part.trim();
        let Some((lhs, rhs)) = trimmed.split_once(':') else {
            continue;
        };
        let key = lhs.trim().to_lowercase();
        if !matches!(
            key.as_str(),
            "aliases" | "alias" | "aka" | "nickname" | "nicknames"
        ) {
            continue;
        }
        for raw in rhs.split([',', ';', '/']) {
            let clean = raw.trim();
            if clean.is_empty() {
                continue;
            }
            if seen.insert(clean.to_lowercase()) {
                out.push(clean.to_string());
            }
        }
    }
    out
}

/// Update or remove `aliases: ...` inside `tone_notes` without losing `media_sharing:` or other notes.
pub fn write_relationship_aliases(tone_notes: &str, aliases_csv: &str) -> String {
    let mut parts: Vec<String> = tone_notes
        .split('|')
        .map(|p| p.trim().to_string())
        .filter(|p| {
            if p.is_empty() {
                return false;
            }
            if let Some((lhs, _)) = p.split_once(':') {
                let k = lhs.trim().to_lowercase();
                if matches!(k.as_str(), "aliases" | "alias" | "aka" | "nickname" | "nicknames") {
                    return false;
                }
            }
            true
        })
        .collect();

    let mut seen: HashSet<String> = HashSet::new();
    let mut cleaned: Vec<String> = Vec::new();
    for raw in aliases_csv.split([',', ';', '/']) {
        let item = raw.trim();
        if item.is_empty() {
            continue;
        }
        if seen.insert(item.to_lowercase()) {
            cleaned.push(item.to_string());
        }
    }
    if !cleaned.is_empty() {
        parts.insert(0, format!("aliases: {}", cleaned.join(", ")));
    }
    parts.join(" | ")
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DnaRelationshipRecord {
    #[serde(default)]
    pub contact_id: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub relation: String,
    #[serde(default)]
    pub tier: String,
    #[serde(default)]
    pub channels: BTreeMap<String, String>,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub tone_notes: String,
    #[serde(default)]
    pub recent_context: Vec<String>,
    #[serde(default)]
    pub may_book: bool,
    #[serde(default)]
    pub reply_policy: String,
    #[serde(default)]
    pub owner_only: bool,
    #[serde(default)]
    pub last_interaction_at: Option<String>,
    #[serde(default)]
    pub locked_by_owner: bool,
    #[serde(default)]
    pub updated_at: String,
}

/// `GET engine_api::dna::snapshot()` -> returns all `dna_relationships` contacts (WhatsApp, Email, X, Chat).
pub fn fetch_dna_relationships() -> Result<Vec<DnaRelationshipRecord>, String> {
    let agent = client_with_timeout(4_000);
    let tok = read_owner_token();
    let val = get_json(&agent, &engine_api::dna::snapshot(), tok.as_deref())?;
    let arr = val
        .pointer("/snapshot/dna_relationships")
        .or_else(|| val.get("dna_relationships"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        if let Ok(rec) = serde_json::from_value::<DnaRelationshipRecord>(item)
            && !rec.contact_id.is_empty()
        {
            out.push(rec);
        }
    }
    Ok(out)
}

/// `PATCH engine_api::dna::entry("dna_relationships", id)` + syncs `people.family` & `people.friends`.
pub fn update_dna_relationship_relation(
    contact_id: &str,
    next_relation: &str,
    all_people: &[DnaRelationshipRecord],
) -> Result<(), String> {
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let next_tier = tier_for_relation(next_relation);
    patch_json(
        &agent,
        &engine_api::dna::entry("dna_relationships", contact_id, false),
        json!({
            "relation": next_relation,
            "tier": next_tier,
            "locked_by_owner": true
        }),
        tok.as_deref(),
    )?;

    // Mirror ProfilePeopleCard.tsx: keep dna_identity people.family & people.friends synced
    let format_entry = |r: &DnaRelationshipRecord, rel_override: Option<&str>| {
        let rel = rel_override.unwrap_or(&r.relation);
        let aliases = read_relationship_aliases(&r.tone_notes);
        let aka = if aliases.is_empty() {
            String::new()
        } else {
            format!(" / aka {}", aliases.join(", "))
        };
        format!("{}{} ({})", r.display_name, aka, format_relation_label(rel))
    };

    let mut family = Vec::new();
    let mut friends = Vec::new();
    for p in all_people {
        let rel = if p.contact_id == contact_id {
            next_relation
        } else {
            p.relation.as_str()
        };
        if !is_assigned_relation(rel) {
            continue;
        }
        match relation_category(rel) {
            RelationshipCategory::Family => family.push(format_entry(p, Some(rel))),
            RelationshipCategory::Friends => friends.push(format_entry(p, Some(rel))),
            _ => {}
        }
    }

    let now_ms = crate::current_unix_ms();
    let now_str = format!("{now_ms}");
    if !family.is_empty() {
        let _ = put_json(
            &agent,
            &engine_api::dna::entry("dna_identity", "people.family", true),
            json!({
                "group": "people",
                "value": family.join(", "),
                "confidence": 0.95,
                "locked_by_owner": false,
                "owner_override": true,
                "sources": [{ "kind": "relationships", "ref": "watchman/profile/people", "at": now_str }]
            }),
            tok.as_deref(),
        );
    }
    if !friends.is_empty() {
        let _ = put_json(
            &agent,
            &engine_api::dna::entry("dna_identity", "people.friends", true),
            json!({
                "group": "people",
                "value": friends.join(", "),
                "confidence": 0.95,
                "locked_by_owner": false,
                "owner_override": true,
                "sources": [{ "kind": "relationships", "ref": "watchman/profile/people", "at": now_str }]
            }),
            tok.as_deref(),
        );
    }
    Ok(())
}

/// `PATCH engine_api::dna::entry("dna_relationships", id)` — edits contact display name & AI aliases.
pub fn update_dna_relationship_identity(
    contact_id: &str,
    display_name: &str,
    tone_notes: &str,
) -> Result<(), String> {
    let trimmed = display_name.trim();
    if trimmed.is_empty() {
        return Err("Contact name cannot be empty.".into());
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    patch_json(
        &agent,
        &engine_api::dna::entry("dna_relationships", contact_id, false),
        json!({
            "display_name": trimmed,
            "tone_notes": tone_notes,
            "locked_by_owner": true
        }),
        tok.as_deref(),
    )?;
    Ok(())
}

/// Triggers live connector sync in `inagent` (WhatsApp, Email, X, GitHub) + `inmem` DNA observer.
pub fn sync_people_contacts_live() -> Result<Value, String> {
    let agent = client_with_timeout(12_000);
    let tok = read_owner_token();
    let _ = post_json(&agent, &engine_api::inagent::scheduler_trigger(), json!({}), None);
    post_json(&agent, &engine_api::dna::observe_run(), json!({}), tok.as_deref())
}

// ═══════════════════════ 3. PAYMENTS (CRYPTO WEB3 + CARDS) ═══════════════════════

#[derive(Clone, Copy, Debug)]
pub struct CryptoChainSpec {
    pub id: &'static str,
    pub chain_id: u64,
    pub caip2: &'static str,
    pub name: &'static str,
    pub short_label: &'static str,
    pub native_symbol: &'static str,
    pub explorer_tx_prefix: &'static str,
    pub popular_assets: &'static [&'static str],
}

pub const CRYPTO_CHAINS: [CryptoChainSpec; 4] = [
    CryptoChainSpec {
        id: "bnb",
        chain_id: 56,
        caip2: "eip155:56",
        name: "BNB Smart Chain",
        short_label: "BNB",
        native_symbol: "BNB",
        explorer_tx_prefix: "https://bscscan.com/tx/",
        popular_assets: &["BNB", "USDT", "USDC"],
    },
    CryptoChainSpec {
        id: "eth",
        chain_id: 1,
        caip2: "eip155:1",
        name: "Ethereum",
        short_label: "ETH",
        native_symbol: "ETH",
        explorer_tx_prefix: "https://etherscan.io/tx/",
        popular_assets: &["ETH", "USDT", "USDC"],
    },
    CryptoChainSpec {
        id: "polygon",
        chain_id: 137,
        caip2: "eip155:137",
        name: "Polygon",
        short_label: "Polygon",
        native_symbol: "POL",
        explorer_tx_prefix: "https://polygonscan.com/tx/",
        popular_assets: &["POL", "USDT", "USDC"],
    },
    CryptoChainSpec {
        id: "base",
        chain_id: 8453,
        caip2: "eip155:8453",
        name: "Base",
        short_label: "Base",
        native_symbol: "ETH",
        explorer_tx_prefix: "https://basescan.org/tx/",
        popular_assets: &["ETH", "USDC"],
    },
];

pub const MOBILE_WALLET_APPS: [(&str, &str); 5] = [
    ("trust", "Trust Wallet"),
    ("metamask", "MetaMask"),
    ("coinbase", "Coinbase Wallet"),
    ("rainbow", "Rainbow"),
    ("other", "Other WalletConnect"),
];

pub fn crypto_chain_spec(id: &str) -> &'static CryptoChainSpec {
    CRYPTO_CHAINS
        .iter()
        .find(|c| c.id.eq_ignore_ascii_case(id))
        .unwrap_or(&CRYPTO_CHAINS[0])
}

pub fn short_hex_address(address: &str) -> String {
    let s = address.trim();
    if s.len() < 12 {
        return s.to_string();
    }
    format!("{}…{}", &s[..6], &s[s.len() - 4..])
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CryptoWalletRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub wallet_app: String,
    #[serde(default)]
    pub chains: Vec<String>,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub wc_topic: Option<String>,
    #[serde(default)]
    pub wc_peer_name: Option<String>,
    #[serde(default)]
    pub added_at_ms: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreparedCryptoTxRecord {
    #[serde(default)]
    pub from: String,
    #[serde(default)]
    pub to: String,
    #[serde(default)]
    pub value_hex: String,
    #[serde(default)]
    pub data_hex: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CryptoPaymentRequestRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub wallet_id: String,
    #[serde(default)]
    pub wallet_label: String,
    #[serde(default)]
    pub wallet_token: String,
    #[serde(default)]
    pub from_address: String,
    #[serde(default)]
    pub chain: String,
    #[serde(default)]
    pub chain_id: u64,
    #[serde(default)]
    pub caip2: String,
    #[serde(default)]
    pub to_address: String,
    #[serde(default)]
    pub asset: String,
    #[serde(default)]
    pub amount: String,
    #[serde(default)]
    pub merchant: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub tx: PreparedCryptoTxRecord,
    #[serde(default)]
    pub eip681_uri: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub tx_hash: Option<String>,
    #[serde(default)]
    pub explorer_url: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub created_at_ms: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CryptoStateRecord {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub walletconnect_project_id: String,
    #[serde(default)]
    pub auto_push_to_mobile: bool,
    #[serde(default)]
    pub wallets: Vec<CryptoWalletRecord>,
    #[serde(default)]
    pub requests: Vec<CryptoPaymentRequestRecord>,
}

pub fn fetch_crypto_state() -> Result<CryptoStateRecord, String> {
    let agent = client_with_timeout(4_000);
    let tok = read_owner_token();
    let val = get_json(&agent, &engine_api::privacy::crypto(), tok.as_deref())?;
    serde_json::from_value(val).map_err(|e| e.to_string())
}

pub fn update_crypto_config(
    walletconnect_project_id: Option<&str>,
    auto_push_to_mobile: Option<bool>,
) -> Result<(), String> {
    let mut body = serde_json::Map::new();
    if let Some(pid) = walletconnect_project_id {
        body.insert("walletconnect_project_id".into(), json!(pid));
    }
    if let Some(auto) = auto_push_to_mobile {
        body.insert("auto_push_to_mobile".into(), json!(auto));
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    put_json(
        &agent,
        &engine_api::privacy::crypto_config(),
        Value::Object(body),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn save_crypto_wallet(
    label: &str,
    address: &str,
    wallet_app: &str,
    chains: &[String],
    is_default: bool,
) -> Result<Vec<CryptoWalletRecord>, String> {
    if label.trim().is_empty() || address.trim().is_empty() {
        return Err("Enter both a wallet label and a public 0x Web3 address.".into());
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::privacy::crypto_wallets(),
        json!({
            "label": label.trim(),
            "address": address.trim(),
            "wallet_app": wallet_app,
            "chains": chains,
            "is_default": is_default,
        }),
        tok.as_deref(),
    )?;
    let wallets = val
        .get("wallets")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<CryptoWalletRecord>>(v).ok())
        .unwrap_or_default();
    Ok(wallets)
}

pub fn remove_crypto_wallet(id: &str) -> Result<Vec<CryptoWalletRecord>, String> {
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = delete_json(&agent, &engine_api::privacy::crypto_wallet(id), tok.as_deref())?;
    let wallets = val
        .get("wallets")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<CryptoWalletRecord>>(v).ok())
        .unwrap_or_default();
    Ok(wallets)
}

pub fn prepare_crypto_payment(
    chain: &str,
    to: &str,
    amount: &str,
    asset: &str,
    merchant: &str,
    reason: &str,
) -> Result<CryptoPaymentRequestRecord, String> {
    if to.trim().is_empty() || amount.trim().is_empty() {
        return Err("Enter both a recipient 0x address and an amount.".into());
    }
    let agent = client_with_timeout(6_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::privacy::crypto_prepare(),
        json!({
            "chain": chain,
            "to": to.trim(),
            "amount": amount.trim(),
            "asset": asset.trim(),
            "merchant": merchant.trim(),
            "reason": reason.trim(),
        }),
        tok.as_deref(),
    )?;
    val.get("request")
        .cloned()
        .ok_or_else(|| "Engine did not return a prepared payment request.".to_string())
        .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()))
}

pub fn update_crypto_request_status(
    id: &str,
    status: &str,
    tx_hash: Option<&str>,
    error: Option<&str>,
) -> Result<(), String> {
    let mut body = serde_json::Map::new();
    body.insert("status".into(), json!(status));
    if let Some(h) = tx_hash {
        body.insert("tx_hash".into(), json!(h));
    }
    if let Some(e) = error {
        body.insert("error".into(), json!(e));
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(
        &agent,
        &engine_api::privacy::crypto_request_status(id),
        Value::Object(body),
        tok.as_deref(),
    )?;
    Ok(())
}

// ═══════════════════════ 4. PRIVACY SHIELD & PERSONAL VAULT ═══════════════════════

#[derive(Clone, Copy, Debug)]
pub struct VaultCategorySpec {
    pub id: &'static str,
    pub label: &'static str,
    pub placeholder_label: &'static str,
    pub placeholder_value: &'static str,
    pub default_approval: bool,
}

pub const VAULT_CATEGORIES: [VaultCategorySpec; 9] = [
    VaultCategorySpec {
        id: "payment_card",
        label: "Payment Card",
        placeholder_label: "Personal Visa",
        placeholder_value: "4111-2222-3333-4242 | 08/29 | 123",
        default_approval: true,
    },
    VaultCategorySpec {
        id: "payment_link",
        label: "Payment Link / Wallet",
        placeholder_label: "Stripe / PayPal / UPI",
        placeholder_value: "https://buy.stripe.com/...",
        default_approval: true,
    },
    VaultCategorySpec {
        id: "address",
        label: "Address (Home / Shipping)",
        placeholder_label: "Home Shipping Address",
        placeholder_value: "Street, City, Postal Code, Country",
        default_approval: true,
    },
    VaultCategorySpec {
        id: "gov_id",
        label: "Passport / Gov ID / Tax ID",
        placeholder_label: "Passport Number",
        placeholder_value: "Document number & expiry",
        default_approval: true,
    },
    VaultCategorySpec {
        id: "business",
        label: "Business / Billing / Bank",
        placeholder_label: "Company Tax ID / IBAN",
        placeholder_value: "Legal entity / EIN / IBAN",
        default_approval: true,
    },
    VaultCategorySpec {
        id: "contact",
        label: "Family / Trusted Contact",
        placeholder_label: "Emergency Contact",
        placeholder_value: "Name, phone or email",
        default_approval: true,
    },
    VaultCategorySpec {
        id: "medical",
        label: "Medical / Insurance",
        placeholder_label: "Health Insurance ID",
        placeholder_value: "Policy number or allergies",
        default_approval: true,
    },
    VaultCategorySpec {
        id: "preference",
        label: "Booking Preference",
        placeholder_label: "Flight Seat Preference",
        placeholder_value: "Window seat, vegetarian meal",
        default_approval: false,
    },
    VaultCategorySpec {
        id: "custom",
        label: "Custom Protected Fact",
        placeholder_label: "Client / Secret Name",
        placeholder_value: "Value to keep local-only",
        default_approval: true,
    },
];

pub const PROTECTED_FIELD_CHOICES: [(&str, &str); 8] = [
    ("name", "Name"),
    ("place", "City / Place"),
    ("country", "Country"),
    ("dob", "Date of Birth"),
    ("email", "Emails"),
    ("phone", "Phone Numbers"),
    ("contacts", "Contacts"),
    ("job", "Work / Job"),
];

pub fn vault_category_spec(id: &str) -> &'static VaultCategorySpec {
    VAULT_CATEGORIES
        .iter()
        .find(|c| c.id == id)
        .unwrap_or(&VAULT_CATEGORIES[0])
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultCatalogItemRecord {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub requires_owner_approval: bool,
    #[serde(default)]
    pub masked_preview: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrivacyAiViewRecord {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub protect_profile_from_cloud: bool,
    #[serde(default)]
    pub protect_contacts_from_cloud: bool,
    #[serde(default)]
    pub protected_fields: Vec<String>,
    #[serde(default)]
    pub local_profile_line: String,
    #[serde(default)]
    pub ai_sees_line: String,
    #[serde(default)]
    pub ai_system_block: String,
    #[serde(default)]
    pub active_tokens: Vec<String>,
    #[serde(default)]
    pub vault_catalog: Vec<VaultCatalogItemRecord>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenizeResultRecord {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub token_count: usize,
    #[serde(default)]
    pub tokens_used: Vec<String>,
    #[serde(default)]
    pub token_map: BTreeMap<String, String>,
}

/// `GET engine_api::privacy::ai_view()` — live local vs cloud-AI payload & personal vault catalog.
pub fn fetch_privacy_ai_view() -> Result<PrivacyAiViewRecord, String> {
    let agent = client_with_timeout(4_000);
    let tok = read_owner_token();
    let val = get_json(&agent, &engine_api::privacy::ai_view(), tok.as_deref())?;
    serde_json::from_value(val).map_err(|e| e.to_string())
}

/// `PUT engine_api::privacy::settings()` — toggles cloud privacy shield, contact masking, and field list.
pub fn update_privacy_policy(
    protect_profile_from_cloud: Option<bool>,
    protect_contacts_from_cloud: Option<bool>,
    protected_fields: Option<&[String]>,
) -> Result<(), String> {
    let mut body = serde_json::Map::new();
    if let Some(v) = protect_profile_from_cloud {
        body.insert("protect_profile_from_cloud".into(), json!(v));
    }
    if let Some(v) = protect_contacts_from_cloud {
        body.insert("protect_contacts_from_cloud".into(), json!(v));
    }
    if let Some(fields) = protected_fields {
        body.insert("protected_fields".into(), json!(fields));
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    put_json(
        &agent,
        &engine_api::privacy::settings(),
        Value::Object(body),
        tok.as_deref(),
    )?;
    Ok(())
}

/// `POST engine_api::privacy::vault()` — stores a local-only secret (card, link, ID, address, etc.).
pub fn save_privacy_vault_item(
    category: &str,
    label: &str,
    token: Option<&str>,
    value: &str,
    requires_owner_approval: bool,
) -> Result<Vec<VaultCatalogItemRecord>, String> {
    if label.trim().is_empty() || value.trim().is_empty() {
        return Err("Provide both a safe label and a secret value.".into());
    }
    let mut body = serde_json::Map::new();
    body.insert("category".into(), json!(category));
    body.insert("label".into(), json!(label.trim()));
    body.insert("value".into(), json!(value.trim()));
    body.insert("requires_owner_approval".into(), json!(requires_owner_approval));
    if let Some(t) = token.map(str::trim).filter(|s| !s.is_empty()) {
        body.insert("token".into(), json!(t));
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::privacy::vault(),
        Value::Object(body),
        tok.as_deref(),
    )?;
    let items = val
        .get("vault_items")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<VaultCatalogItemRecord>>(v).ok())
        .unwrap_or_default();
    Ok(items)
}

/// `DELETE engine_api::privacy::vault_item(id)` — deletes an item from the local Privacy Vault.
pub fn remove_privacy_vault_item(id: &str) -> Result<Vec<VaultCatalogItemRecord>, String> {
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = delete_json(&agent, &engine_api::privacy::vault_item(id), tok.as_deref())?;
    let items = val
        .get("vault_items")
        .cloned()
        .and_then(|v| serde_json::from_value::<Vec<VaultCatalogItemRecord>>(v).ok())
        .unwrap_or_default();
    Ok(items)
}

/// `POST engine_api::privacy::tokenize()` — replaces real user/vault data with `{{TOKEN}}` locally
/// before any cloud AI call sees the prompt.
pub fn tokenize_for_cloud_typed(text: &str) -> Result<TokenizeResultRecord, String> {
    if text.trim().is_empty() {
        return Ok(TokenizeResultRecord {
            ok: true,
            text: text.to_string(),
            ..Default::default()
        });
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::privacy::tokenize(),
        json!({ "text": text }),
        tok.as_deref(),
    )?;
    let mut rec: TokenizeResultRecord =
        serde_json::from_value(val.clone()).unwrap_or_else(|_| TokenizeResultRecord {
            ok: true,
            text: val
                .get("tokenized")
                .or_else(|| val.get("text"))
                .and_then(Value::as_str)
                .unwrap_or(text)
                .to_string(),
            ..Default::default()
        });
    if rec.text.is_empty() {
        rec.text = text.to_string();
    }
    Ok(rec)
}

/// `POST engine_api::privacy::detokenize()` — restores `{{TOKEN}}` placeholders back to real values
/// strictly on this local device (never sent to cloud AI).
pub fn detokenize_local_typed(text: &str) -> Result<String, String> {
    if !text.contains("{{") {
        return Ok(text.to_string());
    }
    let agent = client_with_timeout(5_000);
    let tok = read_owner_token();
    let val = post_json(
        &agent,
        &engine_api::privacy::detokenize(),
        json!({ "text": text }),
        tok.as_deref(),
    )?;
    Ok(val
        .get("text")
        .or_else(|| val.get("detokenized"))
        .and_then(Value::as_str)
        .unwrap_or(text)
        .to_string())
}

/// Local-only synchronous detokenizer for streaming chat/voice output (holds back incomplete `{{...`).
pub fn detokenize_streaming_local(
    raw: &str,
    token_map: &BTreeMap<String, String>,
    flush: bool,
) -> String {
    if !raw.contains("{{") {
        return raw.to_string();
    }
    let slice = if !flush {
        if let Some(open) = raw.rfind("{{") {
            if !raw[open + 2..].contains("}}") {
                &raw[..open]
            } else {
                raw
            }
        } else {
            raw
        }
    } else {
        raw
    };
    let mut out = String::with_capacity(slice.len());
    let mut rest = slice;
    while let Some(open) = rest.find("{{") {
        out.push_str(&rest[..open]);
        let after = &rest[open..];
        if let Some(close) = after.find("}}") {
            let token = &after[..close + 2];
            let upper = token.to_uppercase();
            if let Some((_, val)) = token_map
                .iter()
                .find(|(k, _)| k.to_uppercase() == upper)
            {
                out.push_str(val);
            } else {
                out.push_str(token);
            }
            rest = &after[close + 2..];
        } else {
            out.push_str(after);
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_profile_and_parses_aliases_and_detokenizes_locally() {
        let bad = UserProfileRecord {
            name: String::new(),
            dob: "2026/01/01".into(),
            ..Default::default()
        };
        let errs = validate_user_profile(&bad);
        assert!(errs.contains_key("name"));
        assert!(errs.contains_key("dob"));

        let good = UserProfileRecord {
            name: "Ravi".into(),
            place: "Austin".into(),
            country: "USA".into(),
            dob: "1992-05-14".into(),
            interests: parse_interests_csv("rust, chess, Rust, music"),
            job: "Founder".into(),
            updated_at_ms: None,
        };
        assert!(validate_user_profile(&good).is_empty());
        assert_eq!(good.interests, vec!["rust", "chess", "music"]);

        let notes = write_relationship_aliases("media_sharing: allow", "Marjorie, Queen, marjorie");
        assert_eq!(read_relationship_aliases(&notes), vec!["Marjorie", "Queen"]);
        assert!(notes.contains("media_sharing: allow"));
        assert_eq!(relation_category("wife"), RelationshipCategory::Family);
        assert_eq!(tier_for_relation("wife"), "vip");
        assert!(!is_assigned_relation("contact"));
        assert!(is_assigned_relation("business_partner"));

        let mut map = BTreeMap::new();
        map.insert("{{OWNER_NAME}}".into(), "Ravi".into());
        map.insert("{{OWNER_CITY}}".into(), "Austin".into());
        assert_eq!(
            detokenize_streaming_local("Hi {{OWNER_NAME}} from {{OWNER_CITY}}!", &map, true),
            "Hi Ravi from Austin!"
        );
        assert_eq!(
            detokenize_streaming_local("Hi {{OWNER_NA", &map, false),
            "Hi "
        );
    }
}
