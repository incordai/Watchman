//! Exact 1:1 Rust backend for the Automations page (`AutomationsView.tsx`, `ProxyEditor.tsx`,
//! `ConsoleChat.tsx`, `AuditorEditor.tsx`, `InsiReport.tsx`, `InsiErrorsTab.tsx`,
//! `BackgroundJobsPanel.tsx`, `proxy.ts`, `backgroundAgents.ts`, `ownerConsole.ts`, `insiErrors.ts`).
//! Zero mocks; every field round-trips `extra` untouched so engine bookkeeping is never erased.

#![deny(unsafe_code)]

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::{
    api_version, client_with_timeout, engine_api, get_json, post_json, read_owner_token, url_encode,
};

pub const PRD_MAX_CHARS: usize = 24_000;
pub const DEFAULT_AUTO_MAX_SEVERITY: u8 = 4;
pub const JOBS_TRIGGER: &str = "Between sessions";
pub const MAX_JOBS_CALLS_PER_HOUR: u32 = 600;
pub const INSI_ERRORS_ORIGIN: &str = crate::DEFAULT_INSI_ERRORS_URL;

pub const AUDIT_CADENCES: &[(&str, &str)] = &[
    ("hourly", "Hourly"),
    ("every_6h", "Every 6 hours"),
    ("daily", "Daily"),
    ("end_of_day", "End of day"),
];

pub const AUDIT_PAIRING_POLICIES: &[(&str, &str)] = &[
    ("same_vendor_tiered", "Same-vendor tiered"),
    ("cross_family", "Cross-family"),
    ("follow_active", "Follow active"),
];

pub const ROADMAP_STATUSES: &[(&str, &str)] = &[
    ("todo", "To do"),
    ("doing", "Doing"),
    ("done", "Done"),
];

pub struct EngineGuidelineSpec {
    pub title: &'static str,
    pub use_when: &'static str,
    pub source: &'static str,
    pub text: &'static str,
}

pub const PROXY_GUIDELINES: &[EngineGuidelineSpec] = &[EngineGuidelineSpec {
    title: "Proxy",
    use_when: "Every decision it reviews. The standing rules and this project's brief are added after it.",
    source: "src/guard/proxy.rs build_prompts",
    text: "You are the owner's PROXY for software work: answer this pending decision exactly as the owner would. Be decisive but conservative — a wrong approval costs more than an escalation. DECIDE FROM EVIDENCE, NEVER FROM AGREEMENT: base the verdict on the brief, the rules, the roadmap and the memory below. Escalate whenever the action is risky, irreversible, security-sensitive, billing-related, or not clearly covered by the owner's rules and the project brief. PREFER `revise` TO ESCALATING WHEN THE ACTION IS FIXABLE. Reply with ONLY one JSON object: {\"verb\":\"approve\"|\"dismiss\"|\"escalate\"|\"revise\",\"confidence\":0.0-1.0,\"reason\":\"...\",\"note\":\"...\",\"roadmap_done\":[...]}",
}];

pub const AUDIT_GUIDELINES: &[EngineGuidelineSpec] = &[
    EngineGuidelineSpec {
        title: "Auditor",
        use_when: "Reviewing each changed file, when the model review is on.",
        source: "src/guard/audit.rs AUDIT_SYSTEM",
        text: "You are a rigorous senior code auditor. Review ONE file for REAL issues only, in three categories: correctness BUGS, SECURITY problems, and concrete IMPROVEMENTS. Be conservative — report only what you can justify from the code shown; do not invent issues, and do not nitpick style. A CALL WHOSE BODY YOU CANNOT SEE IS NOT EVIDENCE. Reply with ONLY a JSON array of {symbol, category, severity, issue, fix, related}. If the file is clean, reply with [].",
    },
    EngineGuidelineSpec {
        title: "Auditor",
        use_when: "Answering the checker when it disputes a finding.",
        source: "src/guard/audit.rs AUDITOR_RECHECK_SYSTEM",
        text: "You are the auditor. The coder DISPUTED your finding with the counter-argument in the conversation below. Re-examine the ACTUAL code against their specific point — do not just insist you were right. If they are correct, WITHDRAW. If the issue is still real, REAFFIRM and answer their counter-point with evidence. Reply with ONLY JSON: {\"verdict\":\"reaffirm|withdraw\",\"reason\":\"...\"}.",
    },
    EngineGuidelineSpec {
        title: "Checker",
        use_when: "Checking each finding against the code before it reaches you.",
        source: "src/guard/audit.rs CODER_VALIDATE_SYSTEM",
        text: "You are a coding agent. An auditor raised the finding below about a file you own. Read the ACTUAL code and judge whether it is a REAL issue you should fix. Do NOT agree just because the auditor said so — validate against the code. If it is a false positive, already handled, or intended behavior, DISPUTE it with specific evidence from the code. Reply with ONLY JSON: {\"verdict\":\"agree|dispute\",\"reason\":\"...\"}.",
    },
];

fn str_val(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

fn rest_map(obj: &Map<String, Value>, known: &[&str]) -> Map<String, Value> {
    let mut out = Map::new();
    for (k, v) in obj {
        if !known.contains(&k.as_str()) {
            out.insert(k.clone(), v.clone());
        }
    }
    out
}

pub fn same_project_ref(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        s.trim()
            .to_ascii_lowercase()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_string()
    };
    let base = |s: &str| s.rsplit('/').next().unwrap_or("").to_string();
    let x = norm(a);
    let y = norm(b);
    if x.is_empty() || y.is_empty() {
        return false;
    }
    x == y || base(&x) == y || x == base(&y) || base(&x) == base(&y)
}

pub fn project_short_label(project: &str) -> String {
    let norm = project.replace('\\', "/");
    norm.split('/')
        .rfind(|s| !s.is_empty())
        .unwrap_or(project)
        .to_string()
}

/* ── Proxy Config (`proxy.ts`) ──────────────────────────────────────────── */

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoadmapItem {
    pub id: String,
    pub title: String,
    pub status: String,
    pub note: String,
    pub at: i64,
    #[serde(default)]
    pub milestone_id: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub parts: Vec<super::roadmap::ProjectRoadmapPart>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProxyDecision {
    pub mode: String,
    pub auto_max_severity: u8,
    pub source: String,
    pub agent: String,
    pub model: String,
    pub effort: String,
    pub rules: Vec<String>,
    pub extra: Map<String, Value>,
}

impl Default for ProxyDecision {
    fn default() -> Self {
        Self {
            mode: "off".into(),
            auto_max_severity: DEFAULT_AUTO_MAX_SEVERITY,
            source: "cli".into(),
            agent: String::new(),
            model: String::new(),
            effort: String::new(),
            rules: Vec::new(),
            extra: Map::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProxyBrief {
    pub project: String,
    pub about: String,
    pub goals: String,
    pub handoff: bool,
    pub watch_agent: bool,
    pub prd: String,
    pub synopsis: String,
    pub roadmap: Vec<RoadmapItem>,
    pub prd_at: i64,
    pub docs_read: Vec<String>,
    pub paused: Option<bool>,
    pub decision: Option<ProxyDecision>,
    pub extra: Map<String, Value>,
}

impl Default for ProxyBrief {
    fn default() -> Self {
        Self {
            project: String::new(), about: String::new(), goals: String::new(),
            handoff: true, watch_agent: true, prd: String::new(), synopsis: String::new(),
            roadmap: Vec::new(), prd_at: 0, docs_read: Vec::new(),
            paused: None, decision: None, extra: Map::new(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProxyRunsOn {
    pub agent: String,
    pub model: String,
    pub research: Option<Option<(String, String)>>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProxyConfig {
    pub briefs: Vec<ProxyBrief>,
    pub resolved: BTreeMap<String, ProxyRunsOn>,
    pub extra: Map<String, Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ForwardAllProject {
    pub name: String,
    pub folders: Vec<String>,
    pub on: bool,
}

pub fn effective_severity(stored: u8) -> u8 {
    if stored >= 1 {
        stored.min(5)
    } else {
        DEFAULT_AUTO_MAX_SEVERITY
    }
}

pub fn authority_from_decision(mode: &str, auto_max_severity: u8, paused: Option<bool>) -> u8 {
    if paused == Some(true) {
        return 0;
    }
    match mode.trim().to_ascii_lowercase().as_str() {
        "" | "off" => 0,
        "recommend" => 1,
        _ => {
            let eff = effective_severity(auto_max_severity);
            if eff <= 1 {
                1
            } else if eff <= 4 {
                2
            } else {
                3
            }
        }
    }
}

pub fn authority_to_decision_patch(level: u8) -> (&'static str, u8, bool) {
    match level {
        0 => ("off", 0, true),
        1 => ("decide", 1, false),
        2 => ("decide", 4, false),
        _ => ("decide", 5, false),
    }
}

pub fn authority_label(level: u8) -> &'static str {
    match level {
        0 => "Ask me (Proxy Off)",
        1 => "Proxy 1 · Supervised",
        2 => "Proxy 2 · Auto-accept edits",
        _ => "Proxy 3 · Full access",
    }
}

pub fn authority_hint(level: u8) -> &'static str {
    match level {
        0 => "Proxy off. Ask you before commands and file changes.",
        1 => "Proxy clears reads & recommends; you approve edits and commands.",
        2 => "Proxy decides edits & routine work; risky commands escalate to you.",
        _ => "Proxy decides all confirmable actions against your rules (always audited).",
    }
}

pub fn proxy_trigger_label(mode: &str, auto_max_severity: u8) -> &'static str {
    let lvl = authority_from_decision(mode, auto_max_severity, None);
    if lvl == 0 { "Off" } else { authority_label(lvl) }
}

pub fn next_roadmap_id(roadmap: &[RoadmapItem]) -> String {
    let highest = roadmap
        .iter()
        .filter_map(|item| {
            item.id
                .trim()
                .strip_prefix('r')
                .and_then(|n| n.parse::<u32>().ok())
        })
        .max()
        .unwrap_or(0);
    format!("r{}", highest + 1)
}

pub fn proxy_per_project(config: &ProxyConfig) -> bool {
    !config.briefs.is_empty() && config.briefs.iter().all(|b| b.paused.is_some())
}

/// Returns true when Proxy is active (not off and not paused) for `project`, matching
/// canonical project names from `/v1/owner/pending` against full folder paths in `/v1/owner/proxy`.
/// Topic: proxy authority matching
pub fn proxy_on_for(config: &ProxyConfig, project: &str) -> bool {
    config
        .briefs
        .iter()
        .find(|b| b.project.trim() == project.trim() || same_project_ref(&b.project, project))
        .map(|b| {
            let mode = b
                .decision
                .as_ref()
                .map(|d| d.mode.as_str())
                .unwrap_or("off");
            mode != "off" && b.paused != Some(true)
        })
        .unwrap_or(false)
}

pub fn parse_proxy_config(body: &Value) -> ProxyConfig {
    let Some(obj) = body.as_object() else {
        return ProxyConfig::default();
    };
    let briefs = obj
        .get("briefs")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|raw| {
                    let b = raw.as_object()?;
                    let docs_read = b
                        .get("doc_reads")
                        .and_then(Value::as_array)
                        .map(|da| {
                            let mut seen = HashSet::new();
                            let mut out = Vec::new();
                            for item in da {
                                if let Some(id) = item.get("id").and_then(Value::as_str) {
                                    let file = id.split('#').next().unwrap_or("").trim();
                                    if !file.is_empty() && seen.insert(file.to_string()) {
                                        out.push(file.to_string());
                                    }
                                }
                            }
                            out
                        })
                        .unwrap_or_default();
                    let roadmap = b
                        .get("roadmap")
                        .and_then(Value::as_array)
                        .map(|ra| ra.iter().map(super::roadmap::parse_proxy_roadmap_item).collect())
                        .unwrap_or_default();
                    let decision = b.get("decision").and_then(Value::as_object).map(|d| {
                        let raw_mode = d
                            .get("mode")
                            .and_then(Value::as_str)
                            .unwrap_or("off")
                            .trim()
                            .to_ascii_lowercase();
                        let mode = match raw_mode.as_str() {
                            "recommend" | "decide" => raw_mode,
                            _ => "off".into(),
                        };
                        let sev = d
                            .get("auto_max_severity")
                            .and_then(Value::as_u64)
                            .map(|n| effective_severity(n.min(255) as u8))
                            .unwrap_or(DEFAULT_AUTO_MAX_SEVERITY);
                        let rules = d
                            .get("rules")
                            .and_then(Value::as_array)
                            .map(|ra| {
                                ra.iter()
                                    .filter_map(Value::as_str)
                                    .map(String::from)
                                    .collect()
                            })
                            .unwrap_or_default();
                        ProxyDecision {
                            mode,
                            auto_max_severity: sev,
                            source: if d.get("source").and_then(Value::as_str) == Some("service") {
                                "service".into()
                            } else {
                                "cli".into()
                            },
                            agent: d
                                .get("agent")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim()
                                .to_string(),
                            model: d
                                .get("model")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            effort: d
                                .get("effort")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            rules,
                            extra: rest_map(
                                d,
                                &[
                                    "mode",
                                    "auto_max_severity",
                                    "source",
                                    "agent",
                                    "model",
                                    "effort",
                                    "rules",
                                ],
                            ),
                        }
                    });

                    Some(ProxyBrief {
                        project: str_val(raw, "project"),
                        about: str_val(raw, "about"),
                        goals: str_val(raw, "goals"),
                        handoff: b.get("handoff").and_then(Value::as_bool).unwrap_or(true),
                        watch_agent: b
                            .get("watch_agent")
                            .and_then(Value::as_bool)
                            .unwrap_or(true),
                        prd: str_val(raw, "prd"),
                        synopsis: str_val(raw, "synopsis"),
                        roadmap,
                        prd_at: b.get("prd_at").and_then(Value::as_i64).unwrap_or(0),
                        docs_read,
                        paused: b.get("paused").and_then(Value::as_bool),
                        decision,
                        extra: rest_map(
                            b,
                            &[
                                "project",
                                "about",
                                "goals",
                                "handoff",
                                "watch_agent",
                                "prd",
                                "synopsis",
                                "roadmap",
                                "prd_at",
                                "paused",
                                "decision",
                            ],
                        ),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let mut resolved = BTreeMap::new();
    if let Some(rmap) = obj.get("resolved").and_then(Value::as_object) {
        for (proj, rv) in rmap {
            let research = if let Some(res_val) = rv.get("research") {
                if res_val.is_null() {
                    Some(None)
                } else {
                    Some(Some((
                        str_val(res_val, "agent"),
                        str_val(res_val, "model"),
                    )))
                }
            } else {
                None
            };
            resolved.insert(
                proj.clone(),
                ProxyRunsOn {
                    agent: str_val(rv, "agent"),
                    model: str_val(rv, "model"),
                    research,
                },
            );
        }
    }

    ProxyConfig {
        briefs,
        resolved,
        extra: rest_map(obj, &["briefs", "resolved"]),
    }
}

pub fn proxy_config_to_json(config: &ProxyConfig) -> Value {
    let mut root = config.extra.clone();
    let briefs_json: Vec<Value> = config
        .briefs
        .iter()
        .map(|b| {
            let mut m = b.extra.clone();
            m.insert("project".into(), Value::String(b.project.clone()));
            m.insert("about".into(), Value::String(b.about.clone()));
            m.insert("goals".into(), Value::String(b.goals.clone()));
            m.insert("handoff".into(), Value::Bool(b.handoff));
            m.insert("watch_agent".into(), Value::Bool(b.watch_agent));
            m.insert("prd".into(), Value::String(b.prd.clone()));
            m.insert("synopsis".into(), Value::String(b.synopsis.clone()));
            m.insert(
                "roadmap".into(),
                serde_json::to_value(&b.roadmap).unwrap_or(Value::Array(Vec::new())),
            );
            m.insert("prd_at".into(), Value::Number(b.prd_at.into()));
            if let Some(paused) = b.paused {
                m.insert("paused".into(), Value::Bool(paused));
            }
            if let Some(ref d) = b.decision {
                let mut dm = d.extra.clone();
                dm.insert("mode".into(), Value::String(d.mode.clone()));
                dm.insert(
                    "auto_max_severity".into(),
                    Value::Number(d.auto_max_severity.into()),
                );
                dm.insert("source".into(), Value::String(d.source.clone()));
                dm.insert("agent".into(), Value::String(d.agent.clone()));
                dm.insert("model".into(), Value::String(d.model.clone()));
                dm.insert("effort".into(), Value::String(d.effort.clone()));
                dm.insert(
                    "rules".into(),
                    Value::Array(d.rules.iter().cloned().map(Value::String).collect()),
                );
                m.insert("decision".into(), Value::Object(dm));
            } else {
                m.insert("decision".into(), Value::Null);
            }
            Value::Object(m)
        })
        .collect();
    root.insert("briefs".into(), Value::Array(briefs_json));
    Value::Object(root)
}

pub fn fetch_proxy_config_live() -> Result<ProxyConfig, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::owner::proxy(), tok.as_deref())?;
    Ok(parse_proxy_config(&v))
}

pub fn save_proxy_config_live(saved: &ProxyConfig, next: &ProxyConfig) -> Result<(), String> {
    let keep: HashSet<&str> = next.briefs.iter().map(|b| b.project.as_str()).collect();
    let removals: Vec<String> = saved
        .briefs
        .iter()
        .filter(|b| !keep.contains(b.project.as_str()))
        .map(|b| b.project.clone())
        .collect();
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::owner::proxy_save(&removals),
        proxy_config_to_json(next),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn fetch_forward_all_live() -> Result<Vec<ForwardAllProject>, String> {
    let client = client_with_timeout(4_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::guard::enforcement(), tok.as_deref())?;
    let mut out = Vec::new();
    if let Some(arr) = v.get("forward_all_projects").and_then(Value::as_array) {
        for item in arr {
            let name = str_val(item, "name");
            if name.is_empty() {
                continue;
            }
            let folders = item
                .get("folders")
                .and_then(Value::as_array)
                .map(|fa| {
                    fa.iter()
                        .filter_map(Value::as_str)
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
            out.push(ForwardAllProject {
                name,
                folders,
                on: item.get("on").and_then(Value::as_bool).unwrap_or(false),
            });
        }
    }
    Ok(out)
}

pub fn forward_all_on_for(list: &[ForwardAllProject], project: &str) -> bool {
    list.iter().any(|p| {
        p.on && (same_project_ref(&p.name, project)
            || p.folders.iter().any(|f| same_project_ref(f, project)))
    })
}

pub fn set_forward_all_live(on: bool, project: &str) -> Result<(), String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::guard::enforcement(),
        json!({ "forward_all": on, "forward_all_project": project }),
        tok.as_deref(),
    )?;
    Ok(())
}

/* ── Owner Console: Proxy Feed, Decision Cards, Auditor Findings ────────── */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FeedPost {
    pub id: String,
    pub at: i64,
    pub by: String,
    pub kind: String,
    pub project: String,
    pub text: String,
    pub reply_to: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OwnerCard {
    pub token: String,
    pub item_id: String,
    pub title: String,
    pub detail: String,
    pub severity: u8,
    pub source: String,
    pub project: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub wait_until: Option<i64>,
    pub held: bool,
    pub pin_required: bool,
    pub proxy_reviewed: bool,
    pub proxy_note: String,
    pub round: u32,
    pub session_id: String,
    pub cwd: String,
    pub questions: Vec<crate::sessions::OwnerQuestion>,
}

/// Unified 3-level authority display matching `DecisionCard.tsx`.
pub fn owner_card_authority_level(severity: u8) -> u8 {
    if severity >= 5 {
        3
    } else if severity >= 2 {
        2
    } else {
        1
    }
}

/// Human-readable kind label matching `decisionCards.ts::cardKind`.
pub fn owner_card_kind(source: &str) -> String {
    match source {
        "guard" => "Guard blocked".into(),
        "standing" => "Allow-always".into(),
        "guard-advice" => "Hard block".into(),
        "forward" => "Tool call".into(),
        "continuation" => "Agent stopped".into(),
        "ship-gate" => "Untested ship".into(),
        "audit" => "Auditor".into(),
        "agent" => "Agent asks you".into(),
        "handoff" => "Handoff".into(),
        "proxy-ask" => "Proxy asks you".into(),
        "commit-integration" => "Commits to review".into(),
        "commit-adopt" => "Files to adopt".into(),
        "commit-hooks" => "Commit hooks".into(),
        "privacy_vault" => "Vault unlock".into(),
        "crypto_payment" => "Crypto payment".into(),
        "" => "Decision".into(),
        other => other.replace(['-', '_'], " "),
    }
}

/// Returns `(deadline_unix_secs, agent_waits)` matching `decisionCards.ts::deadline`.
pub fn owner_card_deadline(card: &OwnerCard) -> Option<(i64, bool)> {
    if let Some(w) = card.wait_until
        && w > 0
    {
        return Some((w, true));
    }
    if card.expires_at > 0 {
        return Some((card.expires_at, false));
    }
    None
}

/// Formatted countdown matching `decisionCards.ts::expiresIn` (`agent waits M:SS` / `M:SS left`).
pub fn owner_card_expires_in(card: &OwnerCard, now_secs: i64) -> Option<String> {
    let (due_at, agent_waits) = owner_card_deadline(card)?;
    let left = due_at - now_secs;
    if left <= 0 {
        return Some(if agent_waits {
            "agent stopped waiting".into()
        } else {
            "expired".into()
        });
    }
    let clock = if left < 3600 {
        format!("{}:{:02}", left / 60, left % 60)
    } else {
        format!("{} h {} min", left / 3600, (left % 3600) / 60)
    };
    Some(if agent_waits {
        format!("agent waits {clock}")
    } else {
        format!("{clock} left")
    })
}

/// Compact `M:SS` clock for minimized footer chips.
pub fn owner_card_short_clock(card: &OwnerCard, now_secs: i64) -> Option<String> {
    let (due_at, _) = owner_card_deadline(card)?;
    let left = (due_at - now_secs).max(0);
    if left < 3600 {
        Some(format!("{}:{:02}", left / 60, left % 60))
    } else {
        Some(format!("{}h{}m", left / 3600, (left % 3600) / 60))
    }
}

/// Remaining fraction `0.0..=1.0` for `TimeoutBar`, matching `decisionCards.ts::timeLeftShare`.
pub fn owner_card_time_left_share(card: &OwnerCard, now_secs: i64) -> Option<f32> {
    let (due_at, _) = owner_card_deadline(card)?;
    let total = (due_at - card.created_at).max(1) as f64;
    let left = (due_at - now_secs).max(0) as f64;
    Some((left / total).clamp(0.0, 1.0) as f32)
}

/// True once the card's deadline has elapsed (`decisionCards.ts::pastDeadline`).
pub fn owner_card_past_deadline(card: &OwnerCard, now_secs: i64) -> bool {
    owner_card_deadline(card).is_some_and(|(at, _)| at <= now_secs)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FindingRound {
    pub author: String,
    pub text: String,
    pub at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AuditFindingFull {
    pub id: String,
    pub file: String,
    pub symbol: String,
    pub category: String,
    pub severity: u8,
    pub status: String,
    pub rounds: Vec<FindingRound>,
    pub updated_at: i64,
}

pub fn finding_tab_of(status: &str) -> &'static str {
    match status {
        "needs_human" => "needs",
        "resolved" | "withdrawn" => "solved",
        _ => "open",
    }
}

pub fn fetch_project_feed_live(project: &str) -> Result<Vec<FeedPost>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::owner::feed(), tok.as_deref())?;
    let mut posts: Vec<FeedPost> = v
        .get("posts")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|p| FeedPost {
                    id: str_val(p, "id"),
                    at: p.get("at").and_then(Value::as_i64).unwrap_or(0),
                    by: str_val(p, "by"),
                    kind: str_val(p, "kind"),
                    project: str_val(p, "project"),
                    text: str_val(p, "text"),
                    reply_to: str_val(p, "reply_to"),
                })
                .filter(|p| project.trim().is_empty() || same_project_ref(project, &p.project))
                .collect()
        })
        .unwrap_or_default();
    posts.sort_by_key(|p| p.at);
    Ok(posts)
}

pub fn post_to_proxy_live(
    text: &str,
    project: &str,
    kind: &str,
    reply_to: &str,
) -> Result<(), String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::owner::post(),
        json!({
            "text": text,
            "project": project,
            "kind": kind,
            "by": "owner",
            "reply_to": reply_to,
        }),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn fetch_pending_owner_cards_live(project: &str) -> Result<Vec<OwnerCard>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::owner::pending(), tok.as_deref())?;
    let arr = v
        .as_array()
        .or_else(|| v.get("pending").and_then(Value::as_array))
        .or_else(|| v.get("cards").and_then(Value::as_array));
    let mut out = Vec::new();
    if let Some(items) = arr {
        for c in items {
            let card_proj = str_val(c, "project");
            if !project.trim().is_empty() && !same_project_ref(project, &card_proj) {
                continue;
            }
            out.push(OwnerCard {
                token: str_val(c, "token"),
                item_id: str_val(c, "item_id"),
                title: str_val(c, "title"),
                detail: str_val(c, "detail"),
                severity: c.get("severity").and_then(Value::as_u64).unwrap_or(0) as u8,
                source: str_val(c, "source"),
                project: card_proj,
                created_at: c.get("created_at").and_then(Value::as_i64).unwrap_or(0),
                expires_at: c.get("expires_at").and_then(Value::as_i64).unwrap_or(0),
                wait_until: c.get("wait_until").and_then(Value::as_i64).filter(|&v| v > 0),
                held: c.get("held").and_then(Value::as_bool).unwrap_or(false),
                pin_required: c
                    .get("pin_required")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                proxy_reviewed: c
                    .get("proxy_reviewed")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                proxy_note: str_val(c, "proxy_note"),
                round: c.get("round").and_then(Value::as_u64).unwrap_or(0) as u32,
                session_id: str_val(c, "session_id"),
                cwd: str_val(c, "cwd"),
                questions: crate::sessions::parse_owner_questions(c),
            });
        }
    }
    Ok(out)
}

pub fn decide_owner_card_live(
    token: &str,
    verb: &str,
    note: &str,
    pin: &str,
) -> Result<(), String> {
    super::extra_apis::decide_owner_card_live_impl(token, verb, note, pin)
}

pub fn fetch_audit_findings_live(folder: &str) -> Result<Vec<AuditFindingFull>, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::audit::findings(folder), tok.as_deref())?;
    let mut out = Vec::new();
    if let Some(arr) = v.get("findings").and_then(Value::as_array) {
        for f in arr {
            let rounds = f
                .get("rounds")
                .and_then(Value::as_array)
                .map(|ra| {
                    ra.iter()
                        .map(|r| FindingRound {
                            author: str_val(r, "author"),
                            text: str_val(r, "text"),
                            at: r.get("at").and_then(Value::as_i64).unwrap_or(0),
                        })
                        .collect()
                })
                .unwrap_or_default();
            out.push(AuditFindingFull {
                id: str_val(f, "id"),
                file: str_val(f, "file"),
                symbol: str_val(f, "symbol"),
                category: str_val(f, "category"),
                severity: f.get("severity").and_then(Value::as_u64).unwrap_or(0) as u8,
                status: str_val(f, "status"),
                rounds,
                updated_at: f.get("updated_at").and_then(Value::as_i64).unwrap_or(0),
            });
        }
    }
    out.sort_by_key(|f| f.updated_at);
    Ok(out)
}

pub fn dismiss_audit_finding_live(id: &str) -> Result<(), String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::audit::dismiss_finding(id),
        json!({}),
        tok.as_deref(),
    )?;
    if v.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err("The engine did not dismiss the finding.".into());
    }
    Ok(())
}

pub fn clear_solved_audit_findings_live(folder: &str) -> Result<u64, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::audit::clear_solved(),
        json!({ "cwd": folder }),
        tok.as_deref(),
    )?;
    Ok(v.get("cleared").and_then(Value::as_u64).unwrap_or(0))
}

/* ── Code Auditor Settings (`backgroundAgents.ts`) ──────────────────────── */

#[derive(Clone, Debug, PartialEq)]
pub struct AuditSettingsFull {
    pub enabled: bool,
    pub folders: Vec<String>,
    pub source: String,
    pub agent: String,
    pub audit_model: String,
    pub coder_model: String,
    pub effort: String,
    pub cadence: String,
    pub budget: u32,
    pub settle_minutes: u32,
    pub max_rounds: u32,
    pub llm_enabled: bool,
    pub pairing_policy: Option<String>,
    pub cold_unanchored: Option<bool>,
    pub paused_folders: Option<Vec<String>>,
    pub insi_daily_minutes: Option<u32>,
    pub insi_research: Option<bool>,
    pub extra: Map<String, Value>,
}

impl Default for AuditSettingsFull {
    /// Safe zero-token defaults: static Checks + Insi on, AI Auditor (`llm_enabled`) and Insi AI
    /// research (`insi_research`) OFF by default (opt-in), and `max_rounds = 3`.
    /// Topic: code auditor
    fn default() -> Self {
        Self {
            enabled: true,
            folders: Vec::new(),
            source: "cli".into(),
            agent: String::new(),
            audit_model: String::new(),
            coder_model: String::new(),
            effort: String::new(),
            cadence: "hourly".into(),
            budget: 10,
            settle_minutes: 2,
            max_rounds: 3,
            llm_enabled: false,
            pairing_policy: Some("same_vendor_tiered".into()),
            cold_unanchored: Some(true),
            paused_folders: Some(Vec::new()),
            insi_daily_minutes: Some(60),
            insi_research: Some(false),
            extra: Map::new(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AuditResolved {
    pub agent: String,
    pub model: String,
    pub checker_model: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct AuditStateFull {
    pub settings: AuditSettingsFull,
    pub resolved: Option<AuditResolved>,
}

pub fn audit_trigger_label(cadence: &str) -> String {
    let lbl = AUDIT_CADENCES
        .iter()
        .find(|(v, _)| *v == cadence)
        .map(|(_, l)| *l)
        .unwrap_or(cadence);
    format!("{lbl} audit")
}

pub fn audit_per_folder(s: &AuditSettingsFull) -> bool {
    s.paused_folders.is_some()
}

pub fn audit_on_for(s: &AuditSettingsFull, folder: &str) -> bool {
    s.enabled
        && !s
            .paused_folders
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .any(|f| f == folder)
}

pub fn with_folder_audit(
    s: &AuditSettingsFull,
    folder: &str,
    on: bool,
) -> Option<AuditSettingsFull> {
    if !audit_per_folder(s) || !s.folders.iter().any(|f| f == folder) {
        return None;
    }
    let mut paused: HashSet<String> = s
        .paused_folders
        .clone()
        .unwrap_or_default()
        .into_iter()
        .collect();
    if on && !s.enabled {
        for f in &s.folders {
            paused.insert(f.clone());
        }
    }
    if on {
        paused.remove(folder);
    } else {
        paused.insert(folder.to_string());
    }
    let mut next = s.clone();
    next.enabled = s.enabled || on;
    next.paused_folders = Some(
        s.folders
            .iter()
            .filter(|f| paused.contains(*f))
            .cloned()
            .collect(),
    );
    Some(next)
}

pub fn parse_audit_state(body: &Value) -> AuditStateFull {
    let s_val = body.get("settings").unwrap_or(body);
    let obj = s_val.as_object();
    let folders = s_val
        .get("folders")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    let paused_folders = s_val.get("paused_folders").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .map(String::from)
            .collect()
    });
    let settings = AuditSettingsFull {
        enabled: s_val
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        folders,
        source: {
            let v = str_val(s_val, "source");
            if v.is_empty() { "cli".into() } else { v }
        },
        agent: str_val(s_val, "agent"),
        audit_model: str_val(s_val, "audit_model"),
        coder_model: str_val(s_val, "coder_model"),
        effort: str_val(s_val, "effort"),
        cadence: {
            let v = str_val(s_val, "cadence");
            if v.is_empty() { "hourly".into() } else { v }
        },
        budget: s_val.get("budget").and_then(Value::as_u64).unwrap_or(10) as u32,
        settle_minutes: s_val
            .get("settle_minutes")
            .and_then(Value::as_u64)
            .unwrap_or(2) as u32,
        max_rounds: s_val
            .get("max_rounds")
            .and_then(Value::as_u64)
            .unwrap_or(6) as u32,
        llm_enabled: s_val
            .get("llm_enabled")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        pairing_policy: s_val
            .get("pairing_policy")
            .and_then(Value::as_str)
            .map(String::from),
        cold_unanchored: s_val.get("cold_unanchored").and_then(Value::as_bool),
        paused_folders,
        insi_daily_minutes: s_val
            .get("insi_daily_minutes")
            .and_then(Value::as_u64)
            .map(|n| n as u32),
        insi_research: s_val.get("insi_research").and_then(Value::as_bool),
        extra: obj
            .map(|m| {
                rest_map(
                    m,
                    &[
                        "enabled",
                        "folders",
                        "source",
                        "agent",
                        "audit_model",
                        "coder_model",
                        "effort",
                        "cadence",
                        "budget",
                        "settle_minutes",
                        "max_rounds",
                        "llm_enabled",
                        "pairing_policy",
                        "cold_unanchored",
                        "paused_folders",
                        "insi_daily_minutes",
                        "insi_research",
                    ],
                )
            })
            .unwrap_or_default(),
    };
    let resolved = body.get("resolved").and_then(Value::as_object).and_then(|r| {
        let agent = r
            .get("agent")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if agent.is_empty() {
            return None;
        }
        Some(AuditResolved {
            agent,
            model: r
                .get("model")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string(),
            checker_model: r
                .get("checker_model")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string(),
        })
    });
    AuditStateFull { settings, resolved }
}

pub fn audit_settings_to_json(s: &AuditSettingsFull) -> Value {
    let mut m = s.extra.clone();
    m.insert("enabled".into(), Value::Bool(s.enabled));
    m.insert(
        "folders".into(),
        Value::Array(s.folders.iter().cloned().map(Value::String).collect()),
    );
    m.insert("source".into(), Value::String(s.source.clone()));
    m.insert("agent".into(), Value::String(s.agent.clone()));
    m.insert("audit_model".into(), Value::String(s.audit_model.clone()));
    m.insert("coder_model".into(), Value::String(s.coder_model.clone()));
    m.insert("effort".into(), Value::String(s.effort.clone()));
    m.insert("cadence".into(), Value::String(s.cadence.clone()));
    m.insert("budget".into(), Value::Number(s.budget.into()));
    m.insert(
        "settle_minutes".into(),
        Value::Number(s.settle_minutes.into()),
    );
    m.insert("max_rounds".into(), Value::Number(s.max_rounds.into()));
    m.insert("llm_enabled".into(), Value::Bool(s.llm_enabled));
    if let Some(ref p) = s.paused_folders {
        m.insert(
            "paused_folders".into(),
            Value::Array(p.iter().cloned().map(Value::String).collect()),
        );
    }
    if let Some(mins) = s.insi_daily_minutes {
        m.insert("insi_daily_minutes".into(), Value::Number(mins.into()));
    }
    if let Some(res) = s.insi_research {
        m.insert("insi_research".into(), Value::Bool(res));
    }
    if let Some(ref pol) = s.pairing_policy {
        m.insert("pairing_policy".into(), Value::String(pol.clone()));
    }
    if let Some(cold) = s.cold_unanchored {
        m.insert("cold_unanchored".into(), Value::Bool(cold));
    }
    Value::Object(m)
}

pub fn fetch_audit_state_live(folder: Option<&str>) -> Result<AuditStateFull, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let url = match folder {
        Some(f) if !f.trim().is_empty() => engine_api::settings::audit_for(f),
        _ => engine_api::settings::audit(),
    };
    let v = get_json(&client, &url, tok.as_deref())?;
    Ok(parse_audit_state(&v))
}

pub fn save_audit_settings_live(settings: &AuditSettingsFull) -> Result<AuditStateFull, String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::settings::audit(),
        audit_settings_to_json(settings),
        tok.as_deref(),
    )?;
    Ok(parse_audit_state(&v))
}

/* ── Insi Report & Insi Runtime Errors (`InsiReport.tsx` + `insiErrors.ts`) ─ */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InsiCheckItem {
    pub command: String,
    pub passed: bool,
    pub timed_out: bool,
    pub output: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InsiTaskItem {
    pub id: String,
    pub status: String,
    pub title: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InsiResearchEntry {
    pub query: String,
    pub status: String,
}

/// Parsed live Insi report from `GET /v1/memory/insi/report?cwd=...` including active run state.
/// Topic: insi report
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InsiReportFull {
    pub run_at: i64,
    pub checks: Vec<InsiCheckItem>,
    pub research_results: Vec<InsiResearchEntry>,
    pub decision_text: String,
    pub tasks: Vec<InsiTaskItem>,
    pub paused: bool,
    pub last_outcome: String,
    pub last_at: i64,
    /// Live heartbeat state (`running`, `completed`, `failed`, `idle`) so UI knows when a check is in flight.
    pub state_status: String,
    /// Optional error detail from `state.error` when `last.outcome` ends with a bare colon.
    pub state_error: String,
}

/// Parses an Insi heartbeat report JSON payload into `InsiReportFull`.
/// Topic: insi report
pub fn parse_insi_report(v: &Value) -> InsiReportFull {
    let checks = v
        .get("checks")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|c| InsiCheckItem {
                    command: str_val(c, "command"),
                    passed: c.get("passed").and_then(Value::as_bool).unwrap_or(false),
                    timed_out: c
                        .get("timed_out")
                        .and_then(Value::as_bool)
                        .unwrap_or(false),
                    output: str_val(c, "output"),
                })
                .collect()
        })
        .unwrap_or_default();

    let research_results = v
        .pointer("/research/results")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .enumerate()
                .map(|(i, r)| {
                    let q = r
                        .pointer("/request/query")
                        .or_else(|| r.pointer("/query/query"))
                        .or_else(|| r.get("query"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    InsiResearchEntry {
                        query: if q.is_empty() {
                            format!("Research {}", i + 1)
                        } else {
                            q.to_string()
                        },
                        status: r
                            .pointer("/response/status")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    let decision_text = match v.get("decision") {
        Some(Value::String(s)) => s.clone(),
        Some(other) if !other.is_null() => serde_json::to_string_pretty(other).unwrap_or_default(),
        _ => String::new(),
    };

    let tasks = v
        .get("tasks")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|t| {
                    let id = str_val(t, "id");
                    let title = str_val(t, "title");
                    InsiTaskItem {
                        id: id.clone(),
                        status: str_val(t, "status"),
                        title: if title.is_empty() { id } else { title },
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    let failures = v
        .pointer("/state/failures")
        .and_then(Value::as_u64)
        .unwrap_or(0);

    let ptr_str = |p: &str| v.pointer(p).and_then(Value::as_str).unwrap_or("").to_string();
    InsiReportFull {
        run_at: v.get("run_at").and_then(Value::as_i64).unwrap_or(0),
        checks,
        research_results,
        decision_text,
        tasks,
        paused: failures >= 3,
        last_outcome: ptr_str("/last/outcome"),
        last_at: v.pointer("/last/at").and_then(Value::as_i64).unwrap_or(0),
        // Preserve live `state.status` and `state.error` so Project Board shows Running instead of stale errors.
        state_status: ptr_str("/state/status"),
        state_error: ptr_str("/state/error"),
    }
}

pub fn fetch_insi_report_live(folder: &str) -> Result<InsiReportFull, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::settings::insi_report(folder),
        tok.as_deref(),
    )?;
    Ok(parse_insi_report(&v))
}

pub fn run_insi_now_live(folder: &str) -> Result<String, String> {
    let client = client_with_timeout(12_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::settings::insi_run(),
        json!({ "folder": folder }),
        tok.as_deref(),
    )?;
    let note = str_val(&v, "note");
    Ok(if note.is_empty() {
        "Insi is running".into()
    } else {
        note
    })
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InsiErrorFrame {
    pub filename: String,
    pub function: String,
    pub lineno: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InsiErrorIssue {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub culprit: String,
    pub process: String,
    pub status: String,
    pub count: u64,
    pub last_seen: i64,
    pub message: String,
    pub frames: Vec<InsiErrorFrame>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct InsiErrorsReply {
    pub dsn: Option<String>,
    pub errors: Vec<InsiErrorIssue>,
}

pub fn parse_insi_errors(v: &Value) -> InsiErrorsReply {
    let dsn = v
        .get("dsn")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let errors = v
        .get("errors")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|r| {
                    let id = str_val(r, "id");
                    let project_id = str_val(r, "project_id");
                    if id.is_empty() || project_id.is_empty() {
                        return None;
                    }
                    let title = str_val(r, "title");
                    let frames = r
                        .pointer("/latest/frames")
                        .and_then(Value::as_array)
                        .map(|fa| {
                            fa.iter()
                                .map(|f| InsiErrorFrame {
                                    filename: str_val(f, "filename"),
                                    function: {
                                        let fn_s = str_val(f, "function");
                                        if fn_s.is_empty() { "<anon>".into() } else { fn_s }
                                    },
                                    lineno: f.get("lineno").and_then(Value::as_u64),
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(InsiErrorIssue {
                        id,
                        project_id,
                        title: if title.is_empty() {
                            "Unnamed error".into()
                        } else {
                            title
                        },
                        culprit: str_val(r, "culprit"),
                        process: {
                            let p = str_val(r, "process");
                            if p.is_empty() { "app".into() } else { p }
                        },
                        status: {
                            let s = str_val(r, "status");
                            if s == "resolved" || s == "ignored" {
                                s
                            } else {
                                "open".into()
                            }
                        },
                        count: r.get("count").and_then(Value::as_u64).unwrap_or(1).max(1),
                        last_seen: r.get("last_seen").and_then(Value::as_i64).unwrap_or(0),
                        message: r
                            .pointer("/latest/message")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        frames,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    InsiErrorsReply { dsn, errors }
}

fn insi_errors_url(path: &str) -> String {
    let ver = api_version();
    format!("{}/{ver}/{}", crate::insi_errors_base_url(), path.trim_start_matches('/'))
}

pub fn fetch_insi_errors_live(cwd: &str, status: &str) -> Result<InsiErrorsReply, String> {
    let _ = crate::agents::ensure_insi_errors_running();
    let client = client_with_timeout(4_000);
    let url = insi_errors_url(&format!(
        "errors?cwd={}&status={}",
        url_encode(cwd),
        url_encode(status)
    ));
    let v = get_json(&client, &url, None)?;
    Ok(parse_insi_errors(&v))
}

pub fn register_insi_error_project_live(repo: &str) -> Result<InsiErrorsReply, String> {
    let _ = crate::agents::ensure_insi_errors_running();
    let client = client_with_timeout(5_000);
    let url = insi_errors_url("projects");
    let v = post_json(&client, &url, json!({ "repo": repo }), None)?;
    Ok(parse_insi_errors(&v))
}

pub fn set_insi_error_status_live(
    issue_id: &str,
    project_id: &str,
    action: &str,
) -> Result<(), String> {
    let client = client_with_timeout(5_000);
    let url = insi_errors_url(&format!(
        "errors/{}/{}",
        url_encode(issue_id),
        url_encode(action)
    ));
    post_json(&client, &url, json!({ "project_id": project_id }), None)?;
    Ok(())
}

/* ── Background Jobs (`backgroundAgents.ts`) ────────────────────────────── */

#[derive(Clone, Debug, PartialEq)]
pub struct JobsSettingsFull {
    pub mode: String,
    pub agent: String,
    pub local_model: String,
    pub effort: String,
    pub service_model: String,
    pub max_calls: u32,
    pub interval_secs: u32,
    pub max_calls_per_hour: Option<u32>,
    pub extra: Map<String, Value>,
}

impl Default for JobsSettingsFull {
    fn default() -> Self {
        Self {
            mode: "off".into(),
            agent: String::new(),
            local_model: String::new(),
            effort: String::new(),
            service_model: String::new(),
            max_calls: 5,
            interval_secs: 0,
            max_calls_per_hour: None,
            extra: Map::new(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct JobsStatusFull {
    pub state: String,
    pub last_run_ms: Option<i64>,
    pub last_ok_ms: Option<i64>,
    pub last_fail_ms: Option<i64>,
    pub last_error: String,
    pub titled_total: Option<u64>,
    pub pending: Option<u64>,
    pub running: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct JobsStateFull {
    pub settings: JobsSettingsFull,
    pub locks: BTreeMap<String, bool>,
    pub status: Option<JobsStatusFull>,
    pub resolved_agent: String,
    pub resolved_model: String,
    pub runs_on_summary: String,
}

pub fn jobs_is_on(s: &JobsSettingsFull) -> bool {
    s.mode != "off"
}

pub fn parse_jobs_state(body: &Value) -> JobsStateFull {
    let s_val = body.get("settings").unwrap_or(body);
    let locks = body
        .get("env_locks")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .map(|(k, v)| (k.clone(), v.as_bool().unwrap_or(false)))
                .collect()
        })
        .unwrap_or_default();

    let settings = JobsSettingsFull {
        mode: {
            let m = str_val(s_val, "mode");
            if m.is_empty() { "off".into() } else { m }
        },
        agent: str_val(s_val, "agent"),
        local_model: str_val(s_val, "local_model"),
        effort: str_val(s_val, "effort"),
        service_model: str_val(s_val, "service_model"),
        max_calls: s_val
            .get("max_calls")
            .and_then(Value::as_u64)
            .unwrap_or(5) as u32,
        interval_secs: s_val
            .get("interval_secs")
            .and_then(Value::as_u64)
            .unwrap_or(0) as u32,
        max_calls_per_hour: s_val
            .get("max_calls_per_hour")
            .and_then(Value::as_u64)
            .map(|n| n as u32),
        extra: s_val
            .as_object()
            .map(|m| {
                rest_map(
                    m,
                    &[
                        "mode",
                        "agent",
                        "local_model",
                        "effort",
                        "service_model",
                        "max_calls",
                        "interval_secs",
                        "max_calls_per_hour",
                    ],
                )
            })
            .unwrap_or_default(),
    };

    let status = body.get("status").and_then(Value::as_object).map(|st| {
        JobsStatusFull {
            state: st
                .get("state")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string(),
            last_run_ms: st.get("last_run_ms").and_then(Value::as_i64),
            last_ok_ms: st.get("last_ok_ms").and_then(Value::as_i64),
            last_fail_ms: st.get("last_fail_ms").and_then(Value::as_i64),
            last_error: st
                .get("last_error")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            titled_total: st.get("titled_total").and_then(Value::as_u64),
            pending: st.get("pending").and_then(Value::as_u64),
            running: st.get("running").and_then(Value::as_bool).unwrap_or(false),
        }
    });

    let resolved_agent = body
        .pointer("/resolved/agent")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let resolved_model = body
        .pointer("/resolved/model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    let runs_on_summary = body
        .get("runs_on")
        .and_then(Value::as_object)
        .map(|ro| {
            let kind = ro.get("kind").and_then(Value::as_str).unwrap_or("");
            let agents: Vec<String> = ro
                .get("agents")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|a| {
                            let ag = a.get("agent").and_then(Value::as_str)?;
                            let mo = a.get("model").and_then(Value::as_str).unwrap_or("");
                            Some(if mo.is_empty() {
                                ag.to_string()
                            } else {
                                format!("{ag} ({mo})")
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            match kind {
                "engine" => "Engine local model".into(),
                "engine_then_agents" if !agents.is_empty() => {
                    format!("Engine local model, then {}", agents.join(", "))
                }
                "agents" if !agents.is_empty() => format!("Agents: {}", agents.join(", then ")),
                "skip" => "Off".into(),
                _ => String::new(),
            }
        })
        .unwrap_or_default();

    JobsStateFull {
        settings,
        locks,
        status,
        resolved_agent,
        resolved_model,
        runs_on_summary,
    }
}

pub fn jobs_settings_to_json(s: &JobsSettingsFull) -> Value {
    let mut m = s.extra.clone();
    m.insert("mode".into(), Value::String(s.mode.clone()));
    m.insert("agent".into(), Value::String(s.agent.clone()));
    m.insert("local_model".into(), Value::String(s.local_model.clone()));
    m.insert("effort".into(), Value::String(s.effort.clone()));
    m.insert(
        "service_model".into(),
        if s.service_model.is_empty() {
            Value::Null
        } else {
            Value::String(s.service_model.clone())
        },
    );
    m.insert("max_calls".into(), Value::Number(s.max_calls.into()));
    m.insert(
        "interval_secs".into(),
        Value::Number(s.interval_secs.into()),
    );
    if let Some(cap) = s.max_calls_per_hour {
        m.insert("max_calls_per_hour".into(), Value::Number(cap.into()));
    }
    Value::Object(m)
}

pub fn fetch_jobs_state_live() -> Result<JobsStateFull, String> {
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::settings::jobs(), tok.as_deref())?;
    Ok(parse_jobs_state(&v))
}

pub fn save_jobs_settings_live(settings: &JobsSettingsFull) -> Result<JobsStateFull, String> {
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::settings::jobs(),
        jobs_settings_to_json(settings),
        tok.as_deref(),
    )?;
    Ok(parse_jobs_state(&v))
}

pub fn run_jobs_now_live() -> Result<String, String> {
    let client = client_with_timeout(12_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::settings::jobs_run(),
        json!({}),
        tok.as_deref(),
    )?;
    let msg = str_val(&v, "message");
    Ok(if msg.is_empty() {
        "Background title job triggered.".into()
    } else {
        msg
    })
}

/// Parses an incoming `inmem` SSE notification JSON payload (`title`, `body`, `severity`,
/// `kind`, `project`/`key`) into clean human-readable fields instead of displaying raw JSON.
/// Returns `(severity_key, title, body, is_approval)`.
pub fn parse_engine_sse_notice_json(
    event: &str,
    data: &str,
    fallback_title: &str,
) -> (String, String, Option<String>, bool) {
    let trimmed = data.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        let title_raw = v
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let body_raw = v
            .get("body")
            .or_else(|| v.get("message"))
            .or_else(|| v.get("detail"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let kind_str = v
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or(event)
            .trim()
            .to_ascii_lowercase();
        let sev_str = v
            .get("severity")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        let project = v
            .get("project")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(project_short_label)
            .or_else(|| {
                v.get("key").and_then(Value::as_str).and_then(|k| {
                    // Format like `guard:D:\PABNA\hindi-news-portal:Commits need your decision`
                    let (_prefix, rest) = k.split_once(':')?;
                    
                    
                    let last_colon = rest.rfind(':')?;
                    let maybe_path = rest[..last_colon].trim();
                    if maybe_path.contains('\\') || maybe_path.contains('/') {
                        Some(project_short_label(maybe_path))
                    } else {
                        None
                    }
                })
            });

        let is_approval = kind_str.contains("guard_pending")
            || kind_str.contains("approval")
            || kind_str.contains("owner_card")
            || kind_str == "pending";
        let severity = if is_approval {
            "approval".to_string()
        } else if sev_str == "error" || sev_str == "critical" || sev_str == "fail" {
            "error".to_string()
        } else if sev_str == "warn" || sev_str == "warning" {
            "warn".to_string()
        } else if sev_str == "ok" || sev_str == "success" {
            "success".to_string()
        } else {
            "info".to_string()
        };

        let title = title_raw.unwrap_or(fallback_title).to_string();
        let body = match (project, body_raw) {
            (Some(p), Some(b)) => Some(format!("{p} · {b}")),
            (None, Some(b)) => Some(b.to_string()),
            (Some(p), None) => Some(p),
            (None, None) => None,
        };
        return (severity, title, body, is_approval);
    }

    let is_approval =
        event == "approval" || event == "pending" || event == "guard_pending";
    let body = (!trimmed.is_empty()).then(|| trimmed.chars().take(240).collect());
    (
        if is_approval { "approval" } else { "info" }.to_string(),
        fallback_title.to_string(),
        body,
        is_approval,
    )
}

/// 1:1 port of `engineNotices.ts::engineNotice` allowlist:
/// Only the 6 real notification kinds from `/v1/memory/owner/notifications` are shown as toast
/// notices. `cleared`/`seen` events and `guard_pending`/`approval`/`pending` events (which are
/// already rendered as full interactive `DecisionCard`s via `/v1/memory/owner/cards`) return false
/// so Watchman never creates duplicate `Approval x12` toast pills.
pub fn is_shown_engine_sse_notification(data: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(data.trim()) else {
        return false;
    };
    if v.get("cleared").and_then(Value::as_bool) == Some(true)
        || v.get("seen").and_then(Value::as_bool) == Some(true)
    {
        return false;
    }
    let kind = v
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    matches!(
        kind.as_str(),
        "proxy_reply" | "project_docs" | "project_added" | "insi_run" | "job_failure"
    )
}

/// Extracts the raw project path or name referenced by an SSE notification JSON payload, if any.
pub fn extract_sse_notice_project(data: &str) -> Option<String> {
    let v = serde_json::from_str::<Value>(data.trim()).ok()?;
    if let Some(p) = v
        .get("project")
        .or_else(|| v.get("cwd"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(p.to_string());
    }
    let k = v.get("key").and_then(Value::as_str)?;
    let (_prefix, rest) = k.split_once(':')?;
    
    
    let last_colon = rest.rfind(':')?;
    let maybe_path = rest[..last_colon].trim();
    if !maybe_path.is_empty() && (maybe_path.contains('\\') || maybe_path.contains('/')) {
        Some(maybe_path.to_string())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_proxy_audit_jobs_and_insi_payloads_preserving_extra_fields() {
        let proxy_json = json!({
            "legacy_flag": true,
            "briefs": [{
                "project": "D:\\Projects\\watchman",
                "about": "Desktop app",
                "goals": "Ship fast",
                "handoff": true,
                "watch_agent": false,
                "prd": "# PRD",
                "synopsis": "Short",
                "roadmap": [{ "id": "r1", "title": "Port Automations", "status": "doing", "note": "", "at": 0 }],
                "doc_reads": [{ "id": "docs/PRD.md#1" }],
                "paused": false,
                "decision": { "mode": "decide", "auto_max_severity": 4, "agent": "claude", "model": "sonnet", "rules": ["Run tests"] }
            }],
            "resolved": { "D:\\Projects\\watchman": { "agent": "claude", "model": "sonnet" } }
        });
        let cfg = parse_proxy_config(&proxy_json);
        assert_eq!(cfg.briefs.len(), 1);
        assert!(proxy_on_for(&cfg, "watchman") && proxy_on_for(&cfg, "D:/Projects/watchman"));
        assert_eq!(cfg.briefs[0].docs_read, vec!["docs/PRD.md"]);
        assert_eq!(next_roadmap_id(&cfg.briefs[0].roadmap), "r2");
        assert_eq!(
            authority_from_decision("decide", 4, Some(false)),
            2
        );
        let serialized = proxy_config_to_json(&cfg);
        assert_eq!(serialized.get("legacy_flag"), Some(&Value::Bool(true)));

        let audit = parse_audit_state(&json!({
            "settings": {
                "enabled": true,
                "folders": ["D:\\Projects\\watchman"],
                "paused_folders": [],
                "cadence": "every_6h",
                "budget": 15,
                "settle_minutes": 5,
                "max_rounds": 4,
                "llm_enabled": true,
                "pairing_policy": "cross_family",
                "cold_unanchored": true,
                "insi_daily_minutes": 90,
                "insi_research": true
            },
            "resolved": { "agent": "claude", "model": "opus" }
        }));
        assert!(audit_on_for(&audit.settings, "D:\\Projects\\watchman"));
        assert_eq!(audit_trigger_label(&audit.settings.cadence), "Every 6 hours audit");

        let jobs = parse_jobs_state(&json!({
            "settings": { "mode": "local", "max_calls": 10, "interval_secs": 120, "max_calls_per_hour": 60 },
            "env_locks": { "max_calls": true },
            "status": { "state": "ok", "titled_total": 42, "pending": 3, "running": false }
        }));
        assert!(jobs_is_on(&jobs.settings));
        assert_eq!(jobs.locks.get("max_calls"), Some(&true));
        assert_eq!(jobs.status.as_ref().unwrap().titled_total, Some(42));

        let rep = parse_insi_report(&json!({
            "run_at": 1700000000,
            "checks": [{ "command": "cargo test", "passed": true, "timed_out": false, "output": "" }],
            "tasks": [{ "id": "t1", "status": "delivered", "title": "Fix bug" }],
            "state": { "failures": 0 }
        }));
        assert_eq!(rep.checks.len(), 1);
        assert_eq!(rep.tasks[0].title, "Fix bug");
        assert!(!is_shown_engine_sse_notification(r#"{"kind":"local_model_fallback"}"#));
        assert!(is_shown_engine_sse_notification(r#"{"kind":"proxy_reply"}"#));
    }
}
