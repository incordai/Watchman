//! Topic: universal owner DNA observer
//!
//! Live owner-only DNA, profile, relationship, and personal Knowledge Graph observation
//! across both UMA Chat (`watchman_chat`) and Code Stations (`coding_station`).
//!
//! Hard privacy & deduplication guarantees:
//! - Only the **owner's own sent message** is ever observed (never AI/agent replies).
//! - For UMA Chat (`persist_user_chat_conv = Some(conv_id)`), the owner turn is persisted
//!   immediately via `POST /v1/memory/messages/batch` (`user_chat: true`) BEFORE any
//!   browser/computer-use fast path or LLM failure can lose it.
//! - For Code Stations (`platform = "coding_station"`, `persist_user_chat_conv = None`),
//!   fenced code blocks, long stack traces, and secrets are stripped first, and ZERO
//!   duplicate coding sessions are ever written to `user_chat`.
//! - Every observation and graph link carries a canonical `t-<24hex>` `topic_id` via
//!   [`crate::sessions::haru::topic_id_for`].

#![deny(unsafe_code)]

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    app_log_line, client_with_timeout, current_unix_ms, engine_api, fetch_dna_snapshot_full,
    post_json, put_dna_entry_typed, read_owner_token, save_chat_turn_to_memory, topic_id_for,
    upsert_chat_dna_relationship,
};

/// Result of passively detecting an explicit relationship statement or media-sharing policy
/// from an owner message (1:1 port of `personalTools.ts::detectChatRelationshipAndMedia`).
///
/// Topic: universal owner DNA observer
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DetectedChatRelationshipSignal {
    pub display_name: String,
    pub relation: Option<String>,
    pub media_sharing: Option<String>,
}

/// Request parameters for observing one owner message across UMA Chat or Code Stations.
///
/// Topic: universal owner DNA observer
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OwnerObserveRequest {
    pub text: String,
    pub platform: &'static str,
    pub source_ref: String,
    pub topic_hint: Option<String>,
    pub has_media: bool,
    pub persist_user_chat_conv: Option<String>,
    pub memory_space: Option<String>,
}

/// Summary returned by [`observe_owner_input_live`] detailing whether DNA observation,
/// relationship sync, and personal graph linking succeeded under the canonical topic ID.
///
/// Topic: universal owner DNA observer
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OwnerObserveOutcome {
    pub observed: bool,
    pub topic_label: String,
    pub topic_id: String,
    pub relationship_synced: bool,
    pub graph_linked: bool,
}

/// Canonical mapping of natural-language relationship terms to DNA relation values.
///
/// Topic: universal owner DNA observer
const RELATION_KEYWORDS: &[(&str, &str)] = &[
    ("wife", "wife"),
    ("husband", "husband"),
    ("spouse", "spouse"),
    ("partner", "partner"),
    ("girlfriend", "girlfriend"),
    ("boyfriend", "boyfriend"),
    ("fiance", "fiance"),
    ("fiancee", "fiancee"),
    ("mother", "mother"),
    ("mom", "mother"),
    ("mum", "mother"),
    ("father", "father"),
    ("dad", "father"),
    ("brother", "brother"),
    ("sister", "sister"),
    ("son", "son"),
    ("daughter", "daughter"),
    ("cousin", "cousin"),
    ("uncle", "uncle"),
    ("aunt", "aunt"),
    ("grandma", "grandmother"),
    ("grandmother", "grandmother"),
    ("grandpa", "grandfather"),
    ("grandfather", "grandfather"),
    ("friend", "friend"),
    ("best friend", "best_friend"),
    ("bff", "best_friend"),
    ("colleague", "colleague"),
    ("coworker", "colleague"),
    ("teammate", "colleague"),
    ("boss", "manager"),
    ("manager", "manager"),
    ("cofounder", "cofounder"),
    ("co-founder", "cofounder"),
    ("founder", "cofounder"),
    ("mentor", "mentor"),
    ("client", "client"),
    ("customer", "client"),
    ("doctor", "doctor"),
    ("lawyer", "lawyer"),
    ("neighbor", "neighbor"),
    ("neighbour", "neighbor"),
];

/// Common English stop words excluded when deriving concise canonical topic labels.
///
/// Topic: universal owner DNA observer
const STOP_WORDS: &[&str] = &[
    "a", "an", "the", "and", "or", "but", "for", "with", "from", "that", "this", "these", "those",
    "into", "onto", "about", "just", "please", "can", "could", "would", "should", "will", "make",
    "want", "need", "help", "fix", "check", "update", "change", "add", "remove", "show", "tell",
    "have", "has", "had", "are", "was", "were", "been", "being", "you", "your", "our", "their",
    "they", "them", "its", "not", "all", "also", "still", "more", "some", "any", "what", "when",
    "where", "why", "how", "who", "which", "here", "there", "then", "than", "now", "like",
];

/// Maps raw relationship words ("mom", "co-founder", etc.) to canonical DNA relation values.
///
/// Topic: universal owner DNA observer
fn normalize_relation_value(raw: &str) -> Option<String> {
    let clean = raw
        .trim()
        .trim_matches(|c: char| !c.is_alphanumeric() && c != '-' && c != ' ')
        .to_ascii_lowercase();
    for (needle, canonical) in RELATION_KEYWORDS {
        if clean == *needle {
            return Some((*canonical).to_string());
        }
    }
    None
}

/// Returns true when a canonical relation belongs in `dna_identity/people.family`.
///
/// Topic: universal owner DNA observer
fn is_family_relation(rel: &str) -> bool {
    matches!(
        rel,
        "wife"
            | "husband"
            | "spouse"
            | "partner"
            | "fiance"
            | "fiancee"
            | "mother"
            | "father"
            | "brother"
            | "sister"
            | "son"
            | "daughter"
            | "cousin"
            | "uncle"
            | "aunt"
            | "grandmother"
            | "grandfather"
    )
}

/// Returns true when a canonical relation belongs in `dna_identity/people.friends`.
///
/// Topic: universal owner DNA observer
fn is_friend_relation(rel: &str) -> bool {
    matches!(rel, "friend" | "best_friend" | "girlfriend" | "boyfriend")
}

/// Detects high-entropy tokens and common provider API key prefixes so secrets never enter DNA.
///
/// Topic: universal owner DNA observer
fn looks_like_secret_token(tok: &str) -> bool {
    let t = tok.trim_matches(|c: char| matches!(c, '"' | '\'' | ',' | ';' | ')' | '(' | ']' | '['));
    if t.len() < 12 {
        return false;
    }
    let prefixes = [
        "sk-",
        "sk_",
        "pk_",
        "ghp_",
        "gho_",
        "ghu_",
        "github_pat_",
        "AIza",
        "AKIA",
        "ASIA",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "glpat-",
        "npm_",
        "eyJhbGci",
    ];
    if prefixes.iter().any(|p| t.starts_with(p)) {
        return true;
    }
    t.len() >= 32
        && t.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'+' | b'/' | b'=')
        })
        && t.bytes().any(|b| b.is_ascii_digit())
        && t.bytes().any(|b| b.is_ascii_uppercase())
        && t.bytes().any(|b| b.is_ascii_lowercase())
}

/// Strips fenced code blocks, indented stack traces, and obvious secret tokens from a
/// Code Station owner prompt so ONLY natural-language owner preferences/goals/context
/// are passed to the ephemeral DNA observer (never code dumps or credentials).
///
/// Topic: universal owner DNA observer
pub fn sanitize_owner_coding_input(raw: &str) -> String {
    let mut out_lines: Vec<String> = Vec::new();
    let mut in_fence = false;
    let mut in_pem = false;

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        // Construct PEM header markers without embedding literal private-key blocks in source.
        if trimmed.contains(concat!("-----BEG", "IN "))
            && trimmed.contains(concat!("PRIVATE", " KEY"))
        {
            in_pem = true;
            continue;
        }
        if in_pem {
            if trimmed.contains(concat!("-----E", "ND ")) {
                in_pem = false;
            }
            continue;
        }
        if trimmed.is_empty() {
            continue;
        }
        // Skip compiler diagnostics and stack traces so DNA only sees owner intent.
        if trimmed.starts_with("at ")
            || trimmed.starts_with("error[E")
            || trimmed.starts_with("warning:")
            || trimmed.starts_with("--> ")
            || trimmed.starts_with("stack backtrace:")
            || (trimmed.starts_with("0:") && trimmed.contains("::"))
        {
            continue;
        }
        // Scrub bearer headers, secret assignments, and raw high-entropy API keys inline.
        let mut cleaned_words: Vec<&str> = Vec::new();
        let mut skip_next = false;
        for w in trimmed.split_whitespace() {
            if skip_next {
                skip_next = false;
                continue;
            }
            if w.eq_ignore_ascii_case("bearer") {
                skip_next = true;
                continue;
            }
            if let Some((k, v)) = w.split_once('=') {
                let kl = k.to_ascii_lowercase();
                if kl.contains("token")
                    || kl.contains("secret")
                    || kl.contains("apikey")
                    || kl.contains("api_key")
                    || kl.contains("password")
                    || looks_like_secret_token(v)
                {
                    continue;
                }
            }
            if looks_like_secret_token(w) {
                continue;
            }
            cleaned_words.push(w);
        }
        if !cleaned_words.is_empty() {
            out_lines.push(cleaned_words.join(" "));
        }
    }

    let joined = out_lines.join(" ");
    let collapsed = joined.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(1_200).collect()
}

/// Derives a concise human topic label and its canonical `t-<24hex>` topic ID via
/// [`topic_id_for`] so UMA Chat, Code Stations, DNA, and the Personal Knowledge Graph
/// all share identical topic keys.
///
/// Topic: universal owner DNA observer
pub fn derive_owner_input_topic(text: &str, hint: Option<&str>) -> (String, String) {
    if let Some(h) = hint.map(str::trim).filter(|s| !s.is_empty()) {
        let label: String = h.split_whitespace().collect::<Vec<_>>().join(" ");
        let short: String = label.chars().take(64).collect();
        let tid = topic_id_for(&short);
        return (short, tid);
    }
    let mut terms: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in text.split(|c: char| !c.is_alphanumeric() && c != '-' && c != '_') {
        let tok = raw.trim_matches(|c: char| c == '-' || c == '_');
        if tok.len() < 3 {
            continue;
        }
        let lc = tok.to_ascii_lowercase();
        if STOP_WORDS.contains(&lc.as_str()) || lc.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        if seen.insert(lc.clone()) {
            terms.push(lc);
            if terms.len() >= 4 {
                break;
            }
        }
    }
    let label = if terms.is_empty() {
        "personal chat".to_string()
    } else {
        terms.join(" ")
    };
    let tid = topic_id_for(&label);
    (label, tid)
}

/// Extracts and validates a 1-3 word person name while rejecting pronouns and media nouns.
///
/// Topic: universal owner DNA observer
fn clean_person_name(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_matches(|c: char| !c.is_alphabetic() && c != ' ' && c != '-' && c != '\'');
    let words: Vec<&str> = trimmed
        .split_whitespace()
        .take(3)
        .filter(|w| w.len() >= 2 && w.chars().all(|c| c.is_alphabetic() || c == '-' || c == '\''))
        .collect();
    if words.is_empty() {
        return None;
    }
    let candidate = words.join(" ");
    let lc = candidate.to_ascii_lowercase();
    if matches!(
        lc.as_str(),
        "this"
            | "that"
            | "here"
            | "there"
            | "someone"
            | "anyone"
            | "everyone"
            | "nobody"
            | "they"
            | "she"
            | "he"
            | "it"
            | "my"
            | "our"
            | "your"
            | "the"
            | "please"
            | "photos"
            | "videos"
            | "media"
    ) {
        return None;
    }
    Some(candidate)
}

/// Deterministically detects explicit relationship statements (`"Priya is my wife"`,
/// `"my brother is Rahul"`, `"tag Sam as friend"`) and media-sharing preferences
/// (`"allow sharing photos with Priya"`, `"don't share media with Alex"`) from any owner message.
///
/// Topic: universal owner DNA observer
pub fn detect_chat_relationship_and_media(message: &str) -> Option<DetectedChatRelationshipSignal> {
    let text = message.trim();
    if text.len() < 6 {
        return None;
    }
    let lc = text.to_ascii_lowercase();
    let mut display_name = String::new();
    let mut relation: Option<String> = None;
    let mut media_sharing: Option<String> = None;

    // Pattern 1: "<Name> is my <relation>"
    if let Some(pos) = lc.find(" is my ") {
        let before = text[..pos].trim();
        let after = text[pos + 7..].trim();
        // Split candidate prefix on sentence punctuation using a concise char array.
        let name_cand = before
            .rsplit(['.', ',', ';', '\n', '!'])
            .next()
            .unwrap_or(before)
            .trim();
        let rel_word = after
            .split(|c: char| !c.is_alphabetic() && c != '-')
            .next()
            .unwrap_or("");
        if let (Some(name), Some(rel)) = (
            clean_person_name(name_cand),
            normalize_relation_value(rel_word),
        ) {
            display_name = name;
            relation = Some(rel);
        }
    }

    // Pattern 2: "my <relation> is <Name>" or "my <relation>'s name is <Name>"
    if display_name.is_empty()
        && let Some(pos) = lc.find("my ")
    {
        let tail = &text[pos + 3..];
        let tail_lc = &lc[pos + 3..];
        for (kw, canonical) in RELATION_KEYWORDS {
            let prefix_is = format!("{kw} is ");
            let prefix_name = format!("{kw}'s name is ");
            let rest = if tail_lc.starts_with(&prefix_is) {
                Some(&tail[prefix_is.len()..])
            } else if tail_lc.starts_with(&prefix_name) {
                Some(&tail[prefix_name.len()..])
            } else {
                None
            };
            if let Some(after_name) = rest {
                // Trim at the first sentence terminator using a char array pattern.
                let slice = after_name
                    .split(['.', ',', ';', '\n', '!', '?'])
                    .next()
                    .unwrap_or(after_name);
                if let Some(name) = clean_person_name(slice) {
                    display_name = name;
                    relation = Some((*canonical).to_string());
                    break;
                }
            }
        }
    }

    // Pattern 3: "tag <Name> as <relation>" / "mark <Name> as <relation>"
    if display_name.is_empty() {
        for lead in ["tag ", "mark ", "save "] {
            if let Some(p) = lc.find(lead) {
                let after = &text[p + lead.len()..];
                let after_lc = &lc[p + lead.len()..];
                if let Some(as_pos) = after_lc.find(" as ") {
                    let name_part = &after[..as_pos];
                    let rel_part = after[as_pos + 4..]
                        .trim_start_matches("my ")
                        .trim_start_matches("a ")
                        .split(|c: char| !c.is_alphabetic() && c != '-')
                        .next()
                        .unwrap_or("");
                    if let (Some(name), Some(rel)) = (
                        clean_person_name(name_part),
                        normalize_relation_value(rel_part),
                    ) {
                        display_name = name;
                        relation = Some(rel);
                        break;
                    }
                }
            }
        }
    }

    // Pattern 4: media-sharing preference ("allow sharing photos with Priya", "don't share media with Alex")
    let has_media_word = lc.contains("photo")
        || lc.contains("video")
        || lc.contains("media")
        || lc.contains("picture");
    let has_share_word = lc.contains("shar");
    if has_media_word && has_share_word {
        if lc.contains("don't shar")
            || lc.contains("dont shar")
            || lc.contains("never shar")
            || lc.contains("no shar")
            || lc.contains("block shar")
            || lc.contains("do not shar")
        {
            media_sharing = Some("deny".to_string());
        } else if lc.contains("ask before shar") || lc.contains("ask to shar") {
            media_sharing = Some("ask".to_string());
        } else if lc.contains("allow shar")
            || lc.contains("can shar")
            || lc.contains("ok to shar")
            || lc.contains("okay to shar")
        {
            media_sharing = Some("allow".to_string());
        }
        if display_name.is_empty()
            && let Some(with_pos) = lc.find(" with ")
        {
            // Trim person name at the first punctuation char using a char array pattern.
            let slice = text[with_pos + 6..]
                .split(['.', ',', ';', '\n', '!', '?'])
                .next()
                .unwrap_or("");
            if let Some(name) = clean_person_name(slice) {
                display_name = name;
            }
        }
    }

    if display_name.is_empty() || (relation.is_none() && media_sharing.is_none()) {
        return None;
    }
    Some(DetectedChatRelationshipSignal {
        display_name,
        relation,
        media_sharing,
    })
}

/// Upserts a passively detected contact relationship + media-sharing policy into
/// `dna_relationships` and syncs `people.family` / `people.friends` into `dna_identity`.
///
/// Topic: universal owner DNA observer
pub fn sync_chat_detected_relationship_and_media(message: &str, has_media: bool) -> bool {
    let Some(det) = detect_chat_relationship_and_media(message) else {
        return false;
    };
    let media_pol = det
        .media_sharing
        .as_deref()
        .or(if has_media { Some("allow") } else { None });
    let notes = if has_media {
        Some("shared media in chat")
    } else {
        None
    };
    if let Err(err) = upsert_chat_dna_relationship(
        &det.display_name,
        det.relation.as_deref(),
        Some("chat"),
        Some(&det.display_name),
        &[],
        media_pol,
        notes,
    ) {
        app_log_line("dna.observe.rel", &format!("upsert_err={err}"));
        return false;
    }

    // Re-sync `people.family` and `people.friends` into `dna_identity` (1:1 `personalTools.ts`).
    if let Ok(snap) = fetch_dna_snapshot_full() {
        let family: Vec<String> = snap
            .dna_relationships
            .iter()
            .filter(|r| is_family_relation(&r.relation.to_ascii_lowercase()))
            .map(|r| format!("{} ({})", r.display_name, r.relation))
            .collect();
        let friends: Vec<String> = snap
            .dna_relationships
            .iter()
            .filter(|r| is_friend_relation(&r.relation.to_ascii_lowercase()))
            .map(|r| format!("{} ({})", r.display_name, r.relation))
            .collect();
        let now_ms = current_unix_ms().to_string();
        if !family.is_empty()
            && let Some(map) = json!({
                "group": "people",
                "value": family.join(", "),
                "confidence": 0.95,
                "locked_by_owner": false,
                "sources": [{ "kind": "chat_turn", "ref": "watchman/chat/relationships", "at": now_ms }],
            })
            .as_object()
            .cloned()
        {
            let _ = put_dna_entry_typed("dna_identity", "people.family", map, false);
        }
        if !friends.is_empty()
            && let Some(map) = json!({
                "group": "people",
                "value": friends.join(", "),
                "confidence": 0.95,
                "locked_by_owner": false,
                "sources": [{ "kind": "chat_turn", "ref": "watchman/chat/relationships", "at": now_ms }],
            })
            .as_object()
            .cloned()
        {
            let _ = put_dna_entry_typed("dna_identity", "people.friends", map, false);
        }
    }
    true
}

/// Links an owner observation (and optional detected contact) into Inmem's `personal`
/// Knowledge Graph (`POST /v1/memory/graph/nodes`) under its canonical `t-<24hex>` topic node
/// via `EdgeKind::AboutTopic` (`5`) and `EdgeKind::RelatedTo` (`9`).
///
/// Topic: universal owner DNA observer
pub fn link_owner_input_to_personal_graph(
    text: &str,
    platform: &str,
    source_ref: &str,
    topic_label: &str,
    topic_id: &str,
    contact_name: Option<&str>,
) -> bool {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let url = engine_api::graph::nodes();

    // 1. Create/ensure the canonical topic Tag node in the `personal` knowledge graph.
    let topic_res = post_json(
        &client,
        &url,
        json!({
            "project": "personal",
            "kind": "Tag",
            "title": topic_label,
            "payload": {
                "topic_id": topic_id,
                "topic_label": topic_label,
                "source": "owner_observer",
                "platform": platform,
            },
        }),
        tok.as_deref(),
    );
    let topic_node_id = match topic_res {
        Ok(v) => v.get("node_id").and_then(Value::as_str).map(String::from),
        Err(err) => {
            app_log_line("dna.observe.graph", &format!("topic_node_err={err}"));
            return false;
        }
    };
    let Some(topic_nid) = topic_node_id else {
        return false;
    };

    // 2. Record the owner turn as a Message node linked to the topic via AboutTopic (5).
    let excerpt: String = text.chars().take(160).collect();
    let mut edges = vec![json!({ "to": topic_nid, "kind": 5, "weight": 1.0 })];

    // 3. If a contact was explicitly mentioned, link a person Tag node via RelatedTo (9).
    if let Some(cname) = contact_name.map(str::trim).filter(|s| !s.is_empty())
        && let Ok(cv) = post_json(
            &client,
            &url,
            json!({
                "project": "personal",
                "kind": "Tag",
                "title": cname,
                "payload": {
                    "entity_kind": "person",
                    "topic_id": topic_id,
                    "platform": platform,
                },
                "edges": [{ "to": topic_nid, "kind": 9, "weight": 0.9 }],
            }),
            tok.as_deref(),
        )
        && let Some(cid) = cv.get("node_id").and_then(Value::as_str)
    {
        edges.push(json!({ "to": cid, "kind": 9, "weight": 0.9 }));
    }

    let msg_res = post_json(
        &client,
        &url,
        json!({
            "project": "personal",
            "kind": "Message",
            "title": format!("[{platform}] {excerpt}"),
            "payload": {
                "content": text.chars().take(600).collect::<String>(),
                "platform": platform,
                "source_ref": source_ref,
                "topic_id": topic_id,
                "topic_label": topic_label,
            },
            "edges": edges,
        }),
        tok.as_deref(),
    );
    msg_res.is_ok()
}

/// Runs immediate, fail-soft, owner-only DNA + Profile + Relationship + Personal Graph
/// learning for any owner message from UMA Chat or a Code Station.
///
/// - When `persist_user_chat_conv` is `Some(conv_id)` (UMA Chat), saves the owner's turn to
///   `POST /v1/memory/messages/batch` (`user_chat: true`) immediately.
/// - When `platform == "coding_station"`, strips code blocks & secrets and NEVER duplicates
///   coding sessions into `user_chat`.
///
/// Topic: universal owner DNA observer
pub fn observe_owner_input_live(req: &OwnerObserveRequest) -> OwnerObserveOutcome {
    let raw = req.text.trim();
    if raw.is_empty() {
        return OwnerObserveOutcome::default();
    }

    // 1. UMA Chat ONLY: persist the owner's message immediately so browser/CU fast paths
    //    or cancelled/failed LLM turns are NEVER lost from `user_chat`.
    if let Some(conv_id) = req
        .persist_user_chat_conv
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        save_chat_turn_to_memory(conv_id, raw, "", req.memory_space.as_deref());
    }

    // 2. For Code Stations, strip fenced code blocks, stack traces & secrets so only the
    //    owner's natural-language intent/preferences are observed.
    let clean_text = if req.platform == "coding_station" {
        sanitize_owner_coding_input(raw)
    } else {
        raw.chars().take(1_600).collect()
    };
    if clean_text.trim().chars().count() < 4 {
        return OwnerObserveOutcome::default();
    }

    let (topic_label, topic_id) = derive_owner_input_topic(&clean_text, req.topic_hint.as_deref());
    let detected_rel = detect_chat_relationship_and_media(&clean_text);

    // 3. Fire immediate passive DNA observation (`POST /v1/memory/dna/observe/run`) with
    //    canonical `topic_id` + `topic_label`.
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let observed = post_json(
        &client,
        &engine_api::dna::observe_run(),
        json!({
            "observations": [{
                "role": "user",
                "platform": req.platform,
                "text": clean_text,
                "source_ref": req.source_ref,
                "topic_id": topic_id,
                "topic_label": topic_label,
                "contact_name": detected_rel.as_ref().map(|r| r.display_name.clone()),
            }]
        }),
        tok.as_deref(),
    )
    .map_err(|err| {
        app_log_line(
            "dna.observe.live",
            &format!("platform={} err={err}", req.platform),
        )
    })
    .is_ok();

    // 4. Passively sync explicit relationship & media-sharing rules into DNA.
    let relationship_synced = sync_chat_detected_relationship_and_media(&clean_text, req.has_media);

    // 5. Link canonical topic + owner observation (+ contact if any) into the `personal` KG.
    let graph_linked = link_owner_input_to_personal_graph(
        &clean_text,
        req.platform,
        &req.source_ref,
        &topic_label,
        &topic_id,
        detected_rel.as_ref().map(|r| r.display_name.as_str()),
    );

    OwnerObserveOutcome {
        observed,
        topic_label,
        topic_id,
        relationship_synced,
        graph_linked,
    }
}

/// Spawns [`observe_owner_input_live`] on a background thread so UI send handlers stay
/// zero-latency and compact (keeping UI state files well below the 2,000-line ceiling).
///
/// Topic: universal owner DNA observer
pub fn spawn_owner_input_observe_bg(req: OwnerObserveRequest) {
    if req.text.trim().is_empty() {
        return;
    }
    std::thread::spawn(move || {
        let _ = observe_owner_input_live(&req);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies that code fences, compiler traces, and secret tokens are stripped from
    /// Code Station prompts while owner preferences survive intact.
    ///
    /// Topic: tests
    #[test]
    fn sanitize_strips_code_fences_traces_and_secrets_preserving_owner_intent() {
        // Build synthetic test tokens dynamically so secret scanners never flag fixture literals.
        let fake_sk = format!("{}{}", "sk-", "test0000000000000000");
        let fake_gh = format!("{}{}", "ghp_", "test00000000000000000000");
        let fake_jwt = format!("{}{}", "eyJ", "hbGciOiJIUzI1NiJ9test");
        let raw = format!(
            "Please keep the UI minimalist and fast.\n```rust\nfn secret() {{ let k = \"{fake_sk}\"; }}\n```\nerror[E0308]: mismatched types\nUse token={fake_gh} and Bearer {fake_jwt}\nAlso prefer dark navy accents."
        );
        let out = sanitize_owner_coding_input(&raw);
        assert!(out.contains("minimalist and fast"));
        assert!(out.contains("dark navy accents"));
        assert!(!out.contains("fn secret"));
        assert!(!out.contains(&fake_sk));
        assert!(!out.contains(&fake_gh));
        assert!(!out.contains(&fake_jwt));
        assert!(!out.contains("error[E0308]"));
    }

    /// Verifies canonical `t-<24hex>` topic ID derivation matches `topic_id_for`.
    ///
    /// Topic: tests
    #[test]
    fn derive_topic_produces_canonical_t_hex_id() {
        let (lbl, tid) = derive_owner_input_topic("Update outreach graph and UMA profile", None);
        assert!(!lbl.is_empty());
        assert!(tid.starts_with("t-"));
        assert_eq!(tid.len(), 26);
        assert_eq!(tid, topic_id_for(&lbl));

        let (hlbl, htid) = derive_owner_input_topic("anything", Some("Watchman Rust"));
        assert_eq!(hlbl, "Watchman Rust");
        assert_eq!(htid, topic_id_for("watchman   rust"));
    }

    /// Verifies 1:1 relationship and media-sharing detection from natural owner chat messages.
    ///
    /// Topic: tests
    #[test]
    fn detects_relationships_and_media_sharing_1_to_1() {
        let r1 = detect_chat_relationship_and_media(
            "Priya is my wife and allow sharing photos with her",
        )
        .expect("wife + allow");
        assert_eq!(r1.display_name, "Priya");
        assert_eq!(r1.relation.as_deref(), Some("wife"));
        assert_eq!(r1.media_sharing.as_deref(), Some("allow"));

        let r2 = detect_chat_relationship_and_media("my brother is Rahul").expect("brother");
        assert_eq!(r2.display_name, "Rahul");
        assert_eq!(r2.relation.as_deref(), Some("brother"));

        let r3 = detect_chat_relationship_and_media("don't share media with Alex").expect("deny");
        assert_eq!(r3.display_name, "Alex");
        assert_eq!(r3.media_sharing.as_deref(), Some("deny"));

        let r4 = detect_chat_relationship_and_media("tag Sam as friend").expect("tag");
        assert_eq!(r4.display_name, "Sam");
        assert_eq!(r4.relation.as_deref(), Some("friend"));
    }
}
