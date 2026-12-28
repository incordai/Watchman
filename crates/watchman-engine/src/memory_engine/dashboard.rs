//! Typed Phase 1 Memory, Topics, Knowledge Graph, Rules, Guards & Tool Records
//! dashboard snapshot and mutations against live `inmem :9180` HTTP APIs (`0 MCP`, zero mocks).

#![deny(unsafe_code)]

use serde_json::{Value, json};

use crate::agents::{InmetricInsights, compute_inmetric_insights};
use crate::memory_engine::extra_apis::{
    fetch_audit_findings, fetch_graph_export, fetch_guard_enforcement, fetch_owner_history,
    fetch_rules_list, fetch_topic_merges, fetch_topics,
};
use crate::{client_with_timeout, engine_api, get_json, patch_json, post_json, read_owner_token};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MemoryTopicItem {
    pub id: String,
    pub title: String,
    pub project: String,
    pub entry_count: usize,
    pub summary: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MemorySearchHit {
    pub id: String,
    pub title: String,
    pub snippet: String,
    pub project: String,
    pub kind: String,
    pub score_pct: u8,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GraphNodeItem {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub project: String,
    pub weight: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GraphEdgeItem {
    pub source: String,
    pub target: String,
    pub relation: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MemoryGraphSnapshot {
    pub nodes: Vec<GraphNodeItem>,
    pub edges: Vec<GraphEdgeItem>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MemoryRuleItem {
    pub id: String,
    pub title: String,
    pub body: String,
    pub scope: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GuardApprovalItem {
    pub id: String,
    pub tool: String,
    pub summary: String,
    pub cwd: String,
    pub created_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MemoryGuardSnapshot {
    pub autopilot: bool,
    pub strict_mode: bool,
    pub summary: String,
    pub pending_approvals: Vec<GuardApprovalItem>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ToolRecordItem {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub detail: String,
    pub severity: String,
    pub at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TopicMergeItem {
    pub from: String,
    pub into: String,
}

/// Combined memory dashboard snapshot holding topics, facts, graph, rules, guard state, tool records, and spend insights.
/// Topic: memory dashboard
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MemoryDashboardSnapshot {
    pub topics: Vec<MemoryTopicItem>,
    pub topic_merges: Vec<TopicMergeItem>,
    pub project_facts: Vec<String>,
    pub graph: MemoryGraphSnapshot,
    pub rules: Vec<MemoryRuleItem>,
    pub guard: MemoryGuardSnapshot,
    pub tool_records: Vec<ToolRecordItem>,
    pub insights: InmetricInsights,
}

fn str_field(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(Value::as_str)
            && !s.trim().is_empty()
        {
            return s.trim().to_string();
        }
    }
    String::new()
}

pub(crate) fn parse_topics_value(v: &Value) -> Vec<MemoryTopicItem> {
    let arr = v
        .get("topics")
        .or_else(|| v.get("items"))
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let Some(items) = arr else {
        return Vec::new();
    };
    items
        .iter()
        .enumerate()
        .map(|(i, item)| {
            let id = str_field(item, &["id", "topic_id", "slug"]);
            let title = str_field(item, &["title", "name", "topic", "label"]);
            let entry_count = item
                .get("count")
                .or_else(|| item.get("entry_count"))
                .or_else(|| item.get("entries"))
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            MemoryTopicItem {
                id: if id.is_empty() { format!("topic-{i}") } else { id },
                title: if title.is_empty() {
                    format!("Topic {}", i + 1)
                } else {
                    title
                },
                project: str_field(item, &["project", "cwd"]),
                entry_count,
                summary: str_field(item, &["summary", "snippet", "description"]),
                updated_at: str_field(item, &["updated_at", "updatedAt", "last_seen"]),
            }
        })
        .collect()
}

pub(crate) fn parse_graph_value(v: &Value) -> MemoryGraphSnapshot {
    let mut nodes = Vec::new();
    let mut edges = Vec::new();
    if let Some(arr) = v
        .get("nodes")
        .or_else(|| v.pointer("/graph/nodes"))
        .and_then(Value::as_array)
    {
        for (i, n) in arr.iter().take(120).enumerate() {
            let id = str_field(n, &["id", "key", "name"]);
            let label = str_field(n, &["label", "name", "title", "id"]);
            nodes.push(GraphNodeItem {
                id: if id.is_empty() { format!("node-{i}") } else { id },
                label: if label.is_empty() {
                    format!("Node {}", i + 1)
                } else {
                    label
                },
                kind: {
                    let k = str_field(n, &["kind", "type", "group"]);
                    if k.is_empty() { "entity".into() } else { k }
                },
                project: str_field(n, &["project", "cwd"]),
                weight: n
                    .get("weight")
                    .or_else(|| n.get("degree"))
                    .or_else(|| n.get("count"))
                    .and_then(Value::as_u64)
                    .unwrap_or(1)
                    .min(999) as u32,
            });
        }
    }
    if let Some(arr) = v
        .get("edges")
        .or_else(|| v.get("links"))
        .or_else(|| v.pointer("/graph/edges"))
        .and_then(Value::as_array)
    {
        for e in arr.iter().take(240) {
            let source = str_field(e, &["source", "from"]);
            let target = str_field(e, &["target", "to"]);
            if !source.is_empty() && !target.is_empty() {
                edges.push(GraphEdgeItem {
                    source,
                    target,
                    relation: str_field(e, &["relation", "label", "kind", "type"]),
                });
            }
        }
    }
    MemoryGraphSnapshot { nodes, edges }
}

pub(crate) fn parse_rules_value(v: &Value) -> Vec<MemoryRuleItem> {
    let arr = v
        .get("rules")
        .or_else(|| v.get("items"))
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let Some(items) = arr else {
        return Vec::new();
    };
    items
        .iter()
        .enumerate()
        .map(|(i, r)| MemoryRuleItem {
            id: {
                let s = str_field(r, &["id", "slug"]);
                if s.is_empty() { format!("rule-{i}") } else { s }
            },
            title: {
                let s = str_field(r, &["title", "name", "id"]);
                if s.is_empty() {
                    format!("Rule {}", i + 1)
                } else {
                    s
                }
            },
            body: str_field(r, &["body", "rule", "text", "description"]),
            scope: {
                let s = str_field(r, &["scope", "project", "category"]);
                if s.is_empty() { "global".into() } else { s }
            },
            enabled: r.get("enabled").and_then(Value::as_bool).unwrap_or(true),
        })
        .collect()
}

pub(crate) fn parse_search_hits(v: &Value) -> Vec<MemorySearchHit> {
    let arr = v
        .get("matches")
        .or_else(|| v.get("results"))
        .or_else(|| v.get("hits"))
        .or_else(|| v.get("items"))
        .and_then(Value::as_array)
        .or_else(|| v.as_array());
    let Some(items) = arr else {
        return Vec::new();
    };
    items
        .iter()
        .enumerate()
        .map(|(i, h)| {
            let score = h
                .get("score")
                .or_else(|| h.get("similarity"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let score_pct = if score <= 1.0 {
                (score.clamp(0.0, 1.0) * 100.0).round() as u8
            } else {
                score.clamp(0.0, 100.0).round() as u8
            };
            MemorySearchHit {
                id: {
                    let s = str_field(h, &["id", "msg_id", "memory_id"]);
                    if s.is_empty() { format!("hit-{i}") } else { s }
                },
                title: {
                    let s = str_field(h, &["title", "topic", "subject", "conv_id", "role"]);
                    if s.is_empty() {
                        format!("Memory #{}", i + 1)
                    } else {
                        s
                    }
                },
                snippet: str_field(h, &["content", "snippet", "text", "summary", "body"]),
                project: str_field(h, &["scope_name", "project", "cwd"]),
                kind: {
                    let s = str_field(h, &["role", "kind", "source", "type"]);
                    if s.is_empty() { "memory".into() } else { s }
                },
                score_pct,
            }
        })
        .collect()
}

/// Fetches the live Phase 1 Memory dashboard from `inmem :9180` + local `inmetric` JSONL.
pub fn fetch_memory_dashboard(cwd: &str) -> MemoryDashboardSnapshot {
    let topics = fetch_topics(cwd, 60)
        .ok()
        .map(|v| parse_topics_value(&v))
        .unwrap_or_default();

    let topic_merges = fetch_topic_merges(cwd)
        .ok()
        .and_then(|v| {
            v.get("merges")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| {
                            let from = str_field(m, &["from", "source"]);
                            let into = str_field(m, &["into", "target", "to"]);
                            (!from.is_empty() && !into.is_empty())
                                .then_some(TopicMergeItem { from, into })
                        })
                        .collect()
                })
        })
        .unwrap_or_default();

    let client = client_with_timeout(3_500);
    let tok = read_owner_token();
    let project_facts = if !cwd.trim().is_empty() {
        get_json(&client, &engine_api::memory::project_facts(cwd), tok.as_deref())
            .ok()
            .and_then(|v| {
                v.get("facts")
                    .or_else(|| v.get("items"))
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|f| {
                                f.as_str()
                                    .map(String::from)
                                    .or_else(|| {
                                        let s = str_field(f, &["line", "fact", "text", "value", "summary"]);
                                        (!s.is_empty()).then_some(s)
                                    })
                            })
                            .take(20)
                            .collect()
                    })
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let graph = fetch_graph_export()
        .ok()
        .map(|v| parse_graph_value(&v))
        .unwrap_or_default();

    let rules = fetch_rules_list()
        .ok()
        .map(|v| parse_rules_value(&v))
        .unwrap_or_default();

    let guard_val = fetch_guard_enforcement().ok();
    let autopilot = guard_val
        .as_ref()
        .and_then(|v| v.get("autopilot").and_then(Value::as_bool))
        .unwrap_or(false);
    let strict_mode = guard_val
        .as_ref()
        .and_then(|v| v.get("strict").or_else(|| v.get("strict_mode")).and_then(Value::as_bool))
        .unwrap_or(false);
    let pending_approvals = get_json(
        &client,
        &engine_api::guard::approvals(cwd),
        tok.as_deref(),
    )
    .ok()
    .and_then(|v| {
        v.get("approvals")
            .or_else(|| v.get("pending"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .enumerate()
                    .map(|(i, a)| GuardApprovalItem {
                        id: {
                            let s = str_field(a, &["id", "token"]);
                            if s.is_empty() { format!("appr-{i}") } else { s }
                        },
                        tool: {
                            let s = str_field(a, &["tool", "action", "kind"]);
                            if s.is_empty() { "guard".into() } else { s }
                        },
                        summary: str_field(a, &["summary", "command", "detail", "reason"]),
                        cwd: str_field(a, &["cwd", "project"]),
                        created_at: str_field(a, &["created_at", "at"]),
                    })
                    .collect()
            })
    })
    .unwrap_or_default();

    let guard = MemoryGuardSnapshot {
        autopilot,
        strict_mode,
        summary: if autopilot {
            "Autopilot enabled".into()
        } else if strict_mode {
            "Strict guard enforcement".into()
        } else {
            "Standard guard enforcement".into()
        },
        pending_approvals,
    };

    let mut tool_records = Vec::new();
    if let Ok(v) = fetch_audit_findings(cwd)
        && let Some(arr) = v.get("findings").and_then(Value::as_array)
    {
        for (i, f) in arr.iter().take(40).enumerate() {
            tool_records.push(ToolRecordItem {
                id: {
                    let s = str_field(f, &["id"]);
                    if s.is_empty() { format!("audit-{i}") } else { s }
                },
                kind: "audit".into(),
                title: {
                    let s = str_field(f, &["title", "rule", "file"]);
                    if s.is_empty() { "Audit finding".into() } else { s }
                },
                detail: str_field(f, &["detail", "message", "summary", "path"]),
                severity: {
                    let s = str_field(f, &["severity", "level"]);
                    if s.is_empty() { "info".into() } else { s }
                },
                at: str_field(f, &["created_at", "at"]),
            });
        }
    }
    if let Ok(v) = fetch_owner_history()
        && let Some(arr) = v
            .get("decided")
            .or_else(|| v.get("history"))
            .or_else(|| v.get("items"))
            .and_then(Value::as_array)
    {
        for (i, h) in arr.iter().take(30).enumerate() {
            tool_records.push(ToolRecordItem {
                id: {
                    let s = str_field(h, &["id", "token"]);
                    if s.is_empty() { format!("hist-{i}") } else { s }
                },
                kind: "decision".into(),
                title: {
                    let s = str_field(h, &["title", "action", "decision"]);
                    if s.is_empty() { "Owner event".into() } else { s }
                },
                detail: str_field(h, &["detail", "summary", "message"]),
                severity: str_field(h, &["decision", "status"]),
                at: str_field(h, &["at", "created_at"]),
            });
        }
    }

    MemoryDashboardSnapshot {
        topics,
        topic_merges,
        project_facts,
        graph,
        rules,
        guard,
        tool_records,
        insights: compute_inmetric_insights(),
    }
}

pub fn search_memory_entries(
    query: &str,
    cwd: &str,
    limit: usize,
) -> Result<Vec<MemorySearchHit>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let mut body = json!({ "query": q, "top_k": limit.clamp(1, 50) });
    if !cwd.trim().is_empty() {
        body["folder"] = json!(cwd.trim());
    }
    let val = post_json(&client, &engine_api::memory::search(), body, tok.as_deref())?;
    Ok(parse_search_hits(&val))
}

pub fn rename_memory_topic(id: &str, new_title: &str) -> Result<(), String> {
    let id = id.trim();
    let title = new_title.trim();
    if id.is_empty() || title.is_empty() {
        return Err("Topic id and new title are required".into());
    }
    let client = client_with_timeout(5_000);
    let tok = read_owner_token();
    patch_json(
        &client,
        &engine_api::memory::topic_rename(id),
        json!({ "label": title }),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn set_guard_autopilot(enabled: bool) -> Result<(), String> {
    crate::memory_engine::extra_writes::save_guard_enforcement(json!({ "autopilot": enabled }))?;
    Ok(())
}

pub fn write_memory_lesson(cwd: &str, title: &str, body: &str) -> Result<(), String> {
    crate::agents::write_agent_lesson(
        "fact",
        json!({ "title": title.trim(), "body": body.trim() }),
        cwd,
        None,
        None,
    )?;
    Ok(())
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DnaFieldItem {
    pub section: String,
    pub key: String,
    pub value: String,
    pub source: String,
}

pub fn fetch_dna_fields() -> Vec<DnaFieldItem> {
    let Ok(val) = crate::memory_engine::extra_apis::fetch_dna_snapshot() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(obj) = val.as_object() {
        for (section, sub) in obj {
            if let Some(inner) = sub.as_object() {
                for (k, v) in inner {
                    let text = v
                        .as_str()
                        .map(String::from)
                        .or_else(|| v.get("value").and_then(Value::as_str).map(String::from))
                        .unwrap_or_else(|| v.to_string());
                    let source = v
                        .get("source")
                        .and_then(Value::as_str)
                        .unwrap_or("inmem")
                        .to_string();
                    out.push(DnaFieldItem {
                        section: section.clone(),
                        key: k.clone(),
                        value: text.chars().take(200).collect(),
                        source,
                    });
                }
            }
        }
    }
    out
}

pub fn save_dna_field(key: &str, value: &str) -> Result<(), String> {
    let k = key.trim();
    let v = value.trim();
    if k.is_empty() || v.is_empty() {
        return Err("DNA field name and value are required.".into());
    }
    let group = k.split('.').next().filter(|s| !s.is_empty()).unwrap_or("profile");
    crate::memory_engine::save_dna_identity_entry(k, group, v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_topics_graph_rules_and_search_hits() {
        let topics = parse_topics_value(&json!({
            "topics": [{ "id": "t1", "title": "Auth", "count": 4, "project": "watchman" }]
        }));
        assert_eq!(topics.len(), 1);
        assert_eq!(topics[0].title, "Auth");
        assert_eq!(topics[0].entry_count, 4);

        let graph = parse_graph_value(&json!({
            "nodes": [{ "id": "n1", "label": "Owner", "kind": "person" }, { "id": "n2", "label": "Watchman", "kind": "project" }],
            "edges": [{ "source": "n1", "target": "n2", "relation": "owns" }]
        }));
        assert_eq!(graph.nodes.len(), 2);
        assert_eq!(graph.edges.len(), 1);

        let rules = parse_rules_value(&json!({
            "rules": [{ "id": "r1", "title": "No mocks", "body": "Use live HTTP", "enabled": true }]
        }));
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].title, "No mocks");

        let hits = parse_search_hits(&json!({
            "results": [{ "id": "m1", "title": "OAuth PKCE", "snippet": "Uses SHA-256", "score": 0.92 }]
        }));
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].score_pct, 92);
    }
}
