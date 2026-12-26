//! Live `inmem :9180` APIs for Memory Graph conversations/refile, Topics, and Tool Records.
//! Ported 1:1 from `memoryEngine.ts`, `topics.ts`, and `toolRecords.ts`.

#![deny(unsafe_code)]

use std::collections::HashMap;

use serde_json::{Value, json};

use super::memory_full::CountRow;
use crate::{
    client_with_timeout, engine_api, get_json, patch_json, post_json, read_owner_token, url_encode,
};

pub const TOPICS_RANKED_LIMIT: usize = 50;
pub const TOPICS_ITEMS_PER_STORE: usize = 5;

pub const TOPIC_STORE_NAMES: &[(&str, &str)] = &[
    ("memory", "Lessons and chat"),
    ("beliefs", "Facts and rules"),
    ("sessions", "Handoffs"),
    ("watchman", "Run records"),
    ("code", "Code"),
    ("entries", "Session record"),
    ("findings", "Findings"),
];

pub fn topic_store_label(store: &str) -> &str {
    TOPIC_STORE_NAMES
        .iter()
        .find(|(k, _)| *k == store)
        .map(|(_, l)| *l)
        .unwrap_or(store)
}

fn s_val(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn u_val(v: &Value, key: &str) -> u64 {
    v.get(key)
        .and_then(|x| x.as_u64().or_else(|| x.as_f64().map(|f| f.max(0.0) as u64)))
        .unwrap_or(0)
}

fn i_val(v: &Value, key: &str) -> i64 {
    v.get(key)
        .and_then(|x| x.as_i64().or_else(|| x.as_f64().map(|f| f as i64)))
        .unwrap_or(0)
}

fn f_val(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

/* ── Conversation Messages & Refile (`memoryEngine.ts`) ─────────────────── */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GraphConversationMessage {
    pub role: String,
    pub content: String,
    pub author_id: String,
    pub author_node: String,
}

pub fn fetch_graph_conversation_messages_live(
    node_id: &str,
) -> Result<Vec<GraphConversationMessage>, String> {
    let conv_id = node_id.strip_prefix("conv-").unwrap_or(node_id);
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::conversations::messages_page(conv_id, 0),
        tok.as_deref(),
    )?;
    let arr = v
        .as_array()
        .or_else(|| v.get("messages").and_then(Value::as_array));
    Ok(arr
        .map(|items| {
            items
                .iter()
                .map(|m| GraphConversationMessage {
                    role: s_val(m, "role"),
                    content: s_val(m, "content"),
                    author_id: s_val(m, "author_id"),
                    author_node: s_val(m, "author_node"),
                })
                .collect()
        })
        .unwrap_or_default())
}

pub fn move_graph_conversation_live(node_id: &str, project: &str) -> Result<(), String> {
    let session = node_id.strip_prefix("conv-").unwrap_or(node_id);
    let client = client_with_timeout(8_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::memory::refile(),
        json!({ "sessions": [session], "to_project": project }),
        tok.as_deref(),
    )?;
    if let Some(failed) = v.get("failed").and_then(Value::as_array)
        && let Some(entry) = failed.iter().find(|e| s_val(e, "session") == session)
    {
        let err = s_val(entry, "error");
        return Err(if err.is_empty() {
            "The engine could not move that conversation.".into()
        } else {
            err
        });
    }
    if let Some(nf) = v.get("not_found").and_then(Value::as_array)
        && nf.iter().any(|x| x.as_str() == Some(session))
    {
        return Err("Memory has no conversation with this id in another project.".into());
    }
    Ok(())
}

/* ── Topics (`topics.ts` 1:1) ───────────────────────────────────────────── */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RegistryProjectItem {
    pub id: String,
    pub name: String,
    pub last_activity_ms: i64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TopicRowFull {
    pub id: String,
    pub label: String,
    pub summary: String,
    pub items: u64,
    pub session: bool,
    pub dormant: bool,
    pub score: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TopicStoreItem {
    pub id: String,
    pub line: String,
    pub stale: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TopicStoreBucket {
    pub store: String,
    pub total: u64,
    pub items: Vec<TopicStoreItem>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TopicViewFull {
    pub stores: Vec<TopicStoreBucket>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TopicMergeFull {
    pub from: String,
    pub into: String,
    pub from_label: String,
    pub into_label: String,
    pub score: f64,
    pub reason: String,
    pub at_ms: i64,
    pub undone: bool,
}

fn is_internal_chat_workspace(id: &str, name: &str) -> bool {
    name.eq_ignore_ascii_case("chat-workspace")
        || id.to_ascii_lowercase().starts_with("chat-workspace-")
}

pub fn fetch_registry_projects_live() -> Result<Vec<RegistryProjectItem>, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let mut out = Vec::new();
    if let Ok(v) = get_json(&client, &engine_api::registry::projects(), tok.as_deref())
        && let Some(arr) = v.get("projects").and_then(Value::as_array)
    {
        let mut projs: Vec<RegistryProjectItem> = arr
            .iter()
            .filter_map(|p| {
                let id = s_val(p, "id");
                let name = {
                    let n = s_val(p, "name");
                    if n.is_empty() { id.clone() } else { n }
                };
                if id.is_empty()
                    || p.get("retired").and_then(Value::as_bool) == Some(true)
                    || is_internal_chat_workspace(&id, &name)
                {
                    return None;
                }
                Some(RegistryProjectItem {
                    id,
                    name,
                    last_activity_ms: i_val(p, "last_activity_ms"),
                })
            })
            .collect();
        projs.sort_by_key(|p| std::cmp::Reverse(p.last_activity_ms));
        out.extend(projs);
    }
    let spaces_url = format!("{}?personal=1", engine_api::registry::spaces());
    if let Ok(v) = get_json(&client, &spaces_url, tok.as_deref())
        && let Some(arr) = v.get("spaces").and_then(Value::as_array)
    {
        for s in arr {
            let id = s_val(s, "id");
            if id.is_empty() || out.iter().any(|p| p.id == id) {
                continue;
            }
            let name = s_val(s, "name");
            out.push(RegistryProjectItem {
                id: id.clone(),
                name: if name.is_empty() { id } else { name },
                last_activity_ms: 0,
            });
        }
    }
    Ok(out)
}

pub fn parse_topics_full(v: &Value) -> Vec<TopicRowFull> {
    v.get("topics")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    let id = s_val(t, "id");
                    if id.is_empty() {
                        return None;
                    }
                    let label = s_val(t, "label");
                    Some(TopicRowFull {
                        id: id.clone(),
                        label: if label.is_empty() { id } else { label },
                        summary: s_val(t, "summary"),
                        items: u_val(t, "items"),
                        session: t.get("session").and_then(Value::as_bool).unwrap_or(false),
                        dormant: t.get("dormant").and_then(Value::as_bool).unwrap_or(false),
                        score: t.get("score").and_then(Value::as_f64),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn fetch_topics_full_live(
    project: &str,
    kind: &str,
    find: &str,
    dormant: bool,
) -> Result<Vec<TopicRowFull>, String> {
    if project.trim().is_empty() {
        return Ok(Vec::new());
    }
    let mut parts = vec![format!("project={}", url_encode(project))];
    let find_trim = find.trim();
    if !find_trim.is_empty() {
        parts.push(format!("for={}", url_encode(find_trim)));
        parts.push(format!("limit={TOPICS_RANKED_LIMIT}"));
    } else {
        parts.push(format!("kind={}", url_encode(kind)));
    }
    if !dormant {
        parts.push("dormant=0".into());
    }
    let query = parts.join("&");
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = get_json(&client, &engine_api::memory::topics(&query), tok.as_deref())?;
    Ok(parse_topics_full(&v))
}

pub fn fetch_topic_view_live(project: &str, id: &str) -> Result<TopicViewFull, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::memory::topic_in_project(id, project, TOPICS_ITEMS_PER_STORE),
        tok.as_deref(),
    )?;
    let mut stores = Vec::new();
    if let Some(map) = v.pointer("/topic/stores").and_then(Value::as_object) {
        for (store, raw) in map {
            let total = u_val(raw, "total");
            let items = raw
                .get("items")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|it| {
                            let iid = s_val(it, "item_id");
                            if iid.is_empty() {
                                return None;
                            }
                            Some(TopicStoreItem {
                                id: iid,
                                line: s_val(it, "line"),
                                stale: s_val(it, "status") == "stale",
                            })
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            if total > 0 || !items.is_empty() {
                stores.push(TopicStoreBucket {
                    store: store.clone(),
                    total,
                    items,
                });
            }
        }
    }
    Ok(TopicViewFull { stores })
}

pub fn fetch_topic_merges_full_live(project: &str) -> Result<Vec<TopicMergeFull>, String> {
    if project.trim().is_empty() {
        return Ok(Vec::new());
    }
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::memory::topic_merges(project),
        tok.as_deref(),
    )?;
    Ok(v.get("merges")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let from = s_val(m, "from");
                    let into = s_val(m, "into");
                    if from.is_empty() || into.is_empty() {
                        return None;
                    }
                    let fl = s_val(m, "from_label");
                    let il = s_val(m, "into_label");
                    Some(TopicMergeFull {
                        from_label: if fl.is_empty() { from.clone() } else { fl },
                        into_label: if il.is_empty() { into.clone() } else { il },
                        from,
                        into,
                        score: f_val(m, "score"),
                        reason: s_val(m, "reason"),
                        at_ms: i_val(m, "at_ms"),
                        undone: m.get("undone_at_ms").and_then(Value::as_i64).is_some(),
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

pub fn rename_topic_full_live(project: &str, id: &str, label: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    patch_json(
        &client,
        &engine_api::memory::topic_rename(id),
        json!({ "project": project, "label": label }),
        tok.as_deref(),
    )?;
    Ok(())
}

pub fn undo_topic_merge_full_live(project: &str, from: &str) -> Result<(), String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    post_json(
        &client,
        &engine_api::memory::topic_undo_merge(),
        json!({ "project": project, "from": from }),
        tok.as_deref(),
    )?;
    Ok(())
}

/* ── Tool Records (`toolRecords.ts` 1:1) ────────────────────────────────── */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RecordedProjectItem {
    pub task: String,
    pub name: String,
    pub records: u64,
    pub last_captured_ms: i64,
    pub is_project: bool,
    pub folders: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct RecorderReportFull {
    pub records: u64,
    pub deterministic_fraction: Option<f64>,
    pub witnessed_deterministic: u64,
    pub witnessed_divergent: u64,
    pub witnessed_total: u64,
    pub witnessed_unwitnessed: u64,
    pub calls_deterministic: u64,
    pub calls_divergent: u64,
    pub calls_unwitnessed: u64,
    pub producer_models: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RecordedRunItem {
    pub id: String,
    pub started_at_ms: i64,
    pub model: String,
    pub tools: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SolvedCallItem {
    pub name: String,
    pub input: String,
    pub output: String,
    pub observations: u64,
}

pub fn parse_recorder_report(v: &Value) -> RecorderReportFull {
    let w = v.get("witnessed").unwrap_or(&Value::Null);
    let c = v.pointer("/by_kind/tool_call").unwrap_or(&Value::Null);
    RecorderReportFull {
        records: u_val(v, "records"),
        deterministic_fraction: v
            .get("deterministic_fraction_of_witnessed")
            .and_then(Value::as_f64),
        witnessed_deterministic: u_val(w, "deterministic"),
        witnessed_divergent: u_val(w, "divergent"),
        witnessed_total: u_val(w, "total"),
        witnessed_unwitnessed: u_val(w, "unwitnessed"),
        calls_deterministic: u_val(c, "deterministic"),
        calls_divergent: u_val(c, "divergent"),
        calls_unwitnessed: u_val(c, "unwitnessed"),
        producer_models: v
            .get("producer_models")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default(),
    }
}

pub fn fetch_recorded_projects_live() -> Result<Vec<RecordedProjectItem>, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::watchman_recorder::tasks(),
        tok.as_deref(),
    )?;
    let arr = v
        .get("projects")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
        .or_else(|| v.get("tasks").and_then(Value::as_array));
    Ok(arr
        .map(|rows| {
            rows.iter()
                .filter_map(|p| {
                    let task = s_val(p, "task");
                    let name = {
                        let n = s_val(p, "name");
                        if n.is_empty() { task.clone() } else { n }
                    };
                    if task.is_empty() || is_internal_chat_workspace(&task, &name) {
                        return None;
                    }
                    let folders = p
                        .get("folders")
                        .and_then(Value::as_array)
                        .map(|fa| {
                            fa.iter()
                                .filter_map(Value::as_str)
                                .map(String::from)
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(RecordedProjectItem {
                        task,
                        name,
                        records: u_val(p, "records"),
                        last_captured_ms: i_val(p, "last_captured_ms"),
                        is_project: p
                            .get("is_project")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                        folders,
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

pub fn fetch_recorder_report_live(task: &str) -> Result<RecorderReportFull, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::watchman_recorder::report(task, 8),
        tok.as_deref(),
    )?;
    Ok(parse_recorder_report(&v))
}

pub fn fetch_recent_runs_live(task: &str) -> Result<Vec<RecordedRunItem>, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::watchman_recorder::recent(task, 30),
        tok.as_deref(),
    )?;
    Ok(v.get("recent")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .enumerate()
                .map(|(i, r)| {
                    let id = s_val(r, "record_id");
                    let tools = r
                        .get("spans")
                        .and_then(Value::as_array)
                        .map(|sa| {
                            sa.iter()
                                .map(|s| s_val(s, "name"))
                                .filter(|s| !s.is_empty())
                                .collect()
                        })
                        .unwrap_or_default();
                    RecordedRunItem {
                        id: if id.is_empty() { i.to_string() } else { id },
                        started_at_ms: i_val(r, "started_at_ms"),
                        model: s_val(r, "producer_model"),
                        tools,
                    }
                })
                .collect()
        })
        .unwrap_or_default())
}

pub fn fetch_solved_calls_live(task: &str) -> Result<Vec<SolvedCallItem>, String> {
    let client = client_with_timeout(6_000);
    let tok = read_owner_token();
    let v = get_json(
        &client,
        &engine_api::watchman_recorder::handoff(task, 40),
        tok.as_deref(),
    )?;
    let val_to_str = |x: Option<&Value>| match x {
        Some(Value::String(s)) => s.clone(),
        Some(other) if !other.is_null() => other.to_string(),
        _ => String::new(),
    };
    Ok(v.get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|it| {
                    let name = s_val(it, "name");
                    SolvedCallItem {
                        name: if name.is_empty() { "—".into() } else { name },
                        input: val_to_str(it.get("input")),
                        output: val_to_str(it.get("output")),
                        observations: u_val(it, "observations"),
                    }
                })
                .collect()
        })
        .unwrap_or_default())
}

pub fn proven_by_tool(solved: &[SolvedCallItem], limit: usize) -> Vec<CountRow> {
    let mut map: HashMap<String, usize> = HashMap::new();
    for c in solved {
        *map.entry(c.name.clone()).or_insert(0) += c.observations as usize;
    }
    let mut rows: Vec<CountRow> = map
        .into_iter()
        .map(|(label, value)| CountRow { label, value })
        .collect();
    rows.sort_by(|a, b| b.value.cmp(&a.value).then_with(|| a.label.cmp(&b.label)));
    rows.truncate(limit);
    rows
}

pub fn time_ago_ms(ms: i64, now_ms: i64) -> String {
    if ms <= 0 {
        return "never".into();
    }
    let s = ((now_ms - ms).max(0)) / 1000;
    if s < 60 {
        "just now".into()
    } else if s < 3600 {
        format!("{}m ago", s / 60)
    } else if s < 86400 {
        format!("{}h ago", s / 3600)
    } else {
        format!("{}d ago", s / 86400)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::memory_full::*;

    #[test]
    fn computes_stats_tarjan_cycles_shortest_route_and_3d_atlas_layout() {
        let raw = RawMemoryGraph {
            nodes: vec![
                RawMemoryNode {
                    id: "conv-1".into(),
                    kind: "Conversation".into(),
                    title: "Fix auth".into(),
                    space: "proj:watchman".into(),
                    space_kind: "project".into(),
                    ts: 1_700_000_000,
                },
                RawMemoryNode {
                    id: "file-a".into(),
                    kind: "File".into(),
                    title: "src/auth.rs".into(),
                    space: "proj:watchman".into(),
                    space_kind: "project".into(),
                    ts: 1_700_010_000,
                },
                RawMemoryNode {
                    id: "file-b".into(),
                    kind: "File".into(),
                    title: "src/session.rs".into(),
                    space: "proj:watchman".into(),
                    space_kind: "project".into(),
                    ts: 1_700_020_000,
                },
                RawMemoryNode {
                    id: "tag-1".into(),
                    kind: "Tag".into(),
                    title: "security".into(),
                    space: "proj:watchman".into(),
                    space_kind: "project".into(),
                    ts: 1_700_030_000,
                },
            ],
            edges: vec![
                RawMemoryEdge { from: "conv-1".into(), to: "file-a".into(), kind: "mentions".into(), weight: 1.0 },
                RawMemoryEdge { from: "file-a".into(), to: "file-b".into(), kind: "imports".into(), weight: 1.0 },
                RawMemoryEdge { from: "file-b".into(), to: "file-a".into(), kind: "imports".into(), weight: 1.0 },
                RawMemoryEdge { from: "conv-1".into(), to: "tag-1".into(), kind: "tagged".into(), weight: 1.0 },
            ],
        };

        let stats = compute_memory_stats(&raw);
        assert_eq!(stats.node_count, 4);
        assert_eq!(stats.spaces, 1);
        assert!(!stats.growth.is_empty());

        let sv = space_graph(&raw, "proj:watchman");
        assert_eq!(sv.active, "proj:watchman");
        assert_eq!(sv.model.nodes.len(), 4);

        let health = analyze_graph_health(&sv.model, &HashMap::new());
        assert_eq!(health.cycles.len(), 1);
        assert_eq!(health.cycles[0].len(), 2);

        let route = find_shortest_path(&sv.model, "conv-1", "file-b@@proj:watchman").unwrap();
        assert_eq!(route.node_ids.len(), 3);
        assert!(route.directed);

        let atlas = compute_atlas_3d_layout(&sv.model);
        assert!(atlas.trunk_id.is_some());
        assert_eq!(atlas.positions.len(), 4);
    }
}
