//! Exact 1:1 Rust backend & pure analytics for Watchman's Memory pages:
//! - `OverviewPage.tsx` + `memoryStats.ts`
//! - `GraphPage.tsx` + `graphModel.ts` + `graphAnalytics.ts` + `Graph3DScene.tsx`
//! - `TopicsPage.tsx` + `topics.ts`
//! - `ToolRecordsPage.tsx` + `toolRecords.ts`
//!
//! Zero mocks; 100% live HTTP against `inmem :9180` via `engine_api::*`.

#![deny(unsafe_code)]

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use serde_json::{Value, json};

use crate::{client_with_timeout, engine_api, post_json, read_owner_token};

pub const MEMORY_GRAPH_MAX_NODES: usize = 5_000;

fn s_val(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn i_val(v: &Value, key: &str) -> i64 {
    v.get(key)
        .and_then(|x| x.as_i64().or_else(|| x.as_f64().map(|f| f as i64)))
        .unwrap_or(0)
}

/* ── Raw Memory Graph Export (via `engine_api::graph::export()`) ───────────── */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RawMemoryNode {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub space: String,
    pub space_kind: String,
    pub ts: i64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct RawMemoryEdge {
    pub from: String,
    pub to: String,
    pub kind: String,
    pub weight: f32,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct RawMemoryGraph {
    pub nodes: Vec<RawMemoryNode>,
    pub edges: Vec<RawMemoryEdge>,
}

pub fn parse_raw_memory_graph(body: &Value) -> RawMemoryGraph {
    let nodes = body
        .get("nodes")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|n| {
                    let id = s_val(n, "id");
                    if id.is_empty() {
                        return None;
                    }
                    let space = {
                        let a = s_val(n, "space");
                        if !a.is_empty() {
                            a
                        } else {
                            let b = s_val(n, "space_id");
                            if !b.is_empty() { b } else { s_val(n, "proj") }
                        }
                    };
                    Some(RawMemoryNode {
                        id,
                        kind: s_val(n, "kind"),
                        title: s_val(n, "title"),
                        space,
                        space_kind: s_val(n, "space_kind"),
                        ts: i_val(n, "ts"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let edges = body
        .get("edges")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|e| {
                    let from = s_val(e, "from");
                    let to = s_val(e, "to");
                    if from.is_empty() || to.is_empty() {
                        return None;
                    }
                    Some(RawMemoryEdge {
                        from,
                        to,
                        kind: s_val(e, "kind"),
                        weight: e.get("weight").and_then(Value::as_f64).unwrap_or(1.0) as f32,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    RawMemoryGraph { nodes, edges }
}

pub fn fetch_raw_memory_graph_live(max_nodes: usize) -> Result<RawMemoryGraph, String> {
    let client = client_with_timeout(15_000);
    let tok = read_owner_token();
    let v = post_json(
        &client,
        &engine_api::graph::export(),
        json!({ "max_nodes": max_nodes }),
        tok.as_deref(),
    )?;
    Ok(parse_raw_memory_graph(&v))
}

/* ── Space-Split Display Graph Model (`graphModel.ts` 1:1) ──────────────── */

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ModelNode {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub proj: String,
    pub skind: String,
    pub deg: usize,
    pub ts: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ModelEdge {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GraphModel {
    pub nodes: Vec<ModelNode>,
    pub edges: Vec<ModelEdge>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SpaceSummary {
    pub name: String,
    pub count: usize,
    pub kind: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SpaceGraphView {
    pub active: String,
    pub spaces: Vec<SpaceSummary>,
    pub model: GraphModel,
}

pub fn pretty_space(space: &str) -> String {
    let s = space.trim();
    if let Some(rest) = s.strip_prefix("proj:") {
        return rest.to_string();
    }
    if let Some(rest) = s.strip_prefix("project:") {
        return rest.to_string();
    }
    if s.is_empty() { "(shared)".into() } else { s.to_string() }
}

const JUNK_FOLDERS: &[&str] = &[
    "deploy", "dist", "build", "target", "node_modules", "vendor", "backup", "backups",
    "coverage", "out", "obj", "bin", "artifacts", "cache", "tmp", "temp", "logs", "__pycache__",
    "script", "scripts", ".git", ".idea", ".vscode",
];

fn leaf_name(title: &str) -> &str {
    title
        .split(['/', '\\'])
        .rfind(|s| !s.is_empty())
        .unwrap_or(title)
}

fn is_junk_folder(title: &str) -> bool {
    let leaf = leaf_name(title).to_ascii_lowercase();
    leaf.starts_with('.') || JUNK_FOLDERS.contains(&leaf.as_str()) || leaf.contains("test")
}

fn is_database_file(title: &str) -> bool {
    let leaf = leaf_name(title).trim().to_ascii_lowercase();
    [
        ".redb", ".db", ".db3", ".sqlite", ".sqlite3", ".mmdb", ".mdb", ".sql", ".dump", ".bak",
        ".ldb", ".rdb",
    ]
    .iter()
    .any(|ext| leaf.ends_with(ext))
}

fn pruned_folder_ids(nodes: &[ModelNode], edges: &[ModelEdge]) -> HashSet<String> {
    let kind_by_id: HashMap<&str, &str> = nodes
        .iter()
        .map(|n| (n.id.as_str(), n.kind.as_str()))
        .collect();
    let mut children_of: HashMap<&str, Vec<&str>> = HashMap::new();
    for e in edges {
        children_of
            .entry(e.from.as_str())
            .or_default()
            .push(e.to.as_str());
    }
    let mut memo: HashMap<&str, bool> = HashMap::new();
    fn has_file<'a>(
        id: &'a str,
        kind_by_id: &HashMap<&'a str, &'a str>,
        children_of: &HashMap<&'a str, Vec<&'a str>>,
        memo: &mut HashMap<&'a str, bool>,
        seen: &mut HashSet<&'a str>,
    ) -> bool {
        if let Some(&k) = memo.get(id) {
            return k;
        }
        if !seen.insert(id) {
            return false;
        }
        let mut live = false;
        if let Some(children) = children_of.get(id) {
            for &ch in children {
                let k = kind_by_id.get(ch).copied().unwrap_or("");
                if k == "File" || (k == "Folder" && has_file(ch, kind_by_id, children_of, memo, seen)) {
                    live = true;
                    break;
                }
            }
        }
        memo.insert(id, live);
        live
    }
    let mut out = HashSet::new();
    for n in nodes {
        if n.kind == "Folder" {
            let mut seen = HashSet::new();
            if is_junk_folder(&n.title)
                || !has_file(&n.id, &kind_by_id, &children_of, &mut memo, &mut seen)
            {
                out.insert(n.id.clone());
            }
        } else if n.kind == "File" && is_database_file(&n.title) {
            out.insert(n.id.clone());
        }
    }
    out
}

struct SpaceSplit {
    nodes: HashMap<String, RawMemoryNode>,
    edges: Vec<ModelEdge>,
    space_of: HashMap<String, String>,
    deg: HashMap<String, usize>,
}

fn split_by_space(graph: &RawMemoryGraph) -> SpaceSplit {
    let node_by_id: HashMap<&str, &RawMemoryNode> = graph
        .nodes
        .iter()
        .map(|n| (n.id.as_str(), n))
        .collect();
    let split_id = |id: &str, space: &str| format!("{id}@@{space}");

    let mut space_of: HashMap<String, String> = HashMap::new();
    let mut nodes: HashMap<String, RawMemoryNode> = HashMap::new();
    let mut edges: Vec<ModelEdge> = Vec::new();
    let mut spaces_of: HashMap<String, HashSet<String>> = HashMap::new();

    for n in &graph.nodes {
        if n.space.is_empty() {
            continue;
        }
        if n.kind == "Conversation" {
            nodes.insert(n.id.clone(), n.clone());
            space_of.insert(n.id.clone(), n.space.clone());
        } else {
            let oid = split_id(&n.id, &n.space);
            let mut cloned = n.clone();
            cloned.id = oid.clone();
            nodes.insert(oid.clone(), cloned);
            space_of.insert(oid, n.space.clone());
            spaces_of
                .entry(n.id.clone())
                .or_default()
                .insert(n.space.clone());
        }
    }

    for e in &graph.edges {
        let a = node_by_id.get(e.from.as_str()).copied();
        let b = node_by_id.get(e.to.as_str()).copied();
        let (conv, other) = if a.is_some_and(|x| x.kind == "Conversation") {
            (a, b)
        } else if b.is_some_and(|x| x.kind == "Conversation") {
            (b, a)
        } else {
            continue;
        };
        let (Some(conv), Some(other)) = (conv, other) else {
            continue;
        };
        if conv.space.is_empty() || other.kind == "Conversation" {
            continue;
        }
        let oid = split_id(&other.id, &conv.space);
        if !nodes.contains_key(&oid) {
            let mut cloned = other.clone();
            cloned.id = oid.clone();
            nodes.insert(oid.clone(), cloned);
            space_of.insert(oid.clone(), conv.space.clone());
        }
        spaces_of
            .entry(other.id.clone())
            .or_default()
            .insert(conv.space.clone());
        edges.push(ModelEdge {
            from: conv.id.clone(),
            to: oid,
        });
    }

    let chain_edges: Vec<&RawMemoryEdge> = graph
        .edges
        .iter()
        .filter(|e| node_by_id.get(e.from.as_str()).is_some_and(|n| n.kind == "Folder"))
        .collect();
    let mut seen_chain: HashSet<String> = HashSet::new();
    for _ in 0..10 {
        let mut grew = false;
        for e in &chain_edges {
            let Some(parent) = node_by_id.get(e.from.as_str()).copied() else {
                continue;
            };
            let child_spaces: Vec<String> = spaces_of
                .get(&e.to)
                .map(|s| s.iter().cloned().collect())
                .unwrap_or_default();
            for space in child_spaces {
                let cid = split_id(&e.to, &space);
                if !nodes.contains_key(&cid) {
                    continue;
                }
                let pid = split_id(&e.from, &space);
                if !nodes.contains_key(&pid) {
                    let mut cloned = parent.clone();
                    cloned.id = pid.clone();
                    nodes.insert(pid.clone(), cloned);
                    space_of.insert(pid.clone(), space.clone());
                    spaces_of
                        .entry(e.from.clone())
                        .or_default()
                        .insert(space.clone());
                    grew = true;
                }
                let key = format!("{pid}>{cid}");
                if seen_chain.insert(key) {
                    edges.push(ModelEdge { from: pid, to: cid });
                }
            }
        }
        if !grew {
            break;
        }
    }

    // Preserve any non-folder/non-conversation intra-space edges (File -> File, File -> Tag, etc.)
    for e in &graph.edges {
        let Some(a) = node_by_id.get(e.from.as_str()).copied() else {
            continue;
        };
        let Some(b) = node_by_id.get(e.to.as_str()).copied() else {
            continue;
        };
        if a.kind == "Conversation" || b.kind == "Conversation" || a.kind == "Folder" {
            continue;
        }
        if !a.space.is_empty() && a.space == b.space {
            let aid = split_id(&a.id, &a.space);
            let bid = split_id(&b.id, &b.space);
            if nodes.contains_key(&aid) && nodes.contains_key(&bid) {
                let key = format!("{aid}>{bid}");
                if seen_chain.insert(key) {
                    edges.push(ModelEdge { from: aid, to: bid });
                }
            }
        }
    }

    let mut deg: HashMap<String, usize> = HashMap::new();
    for e in &edges {
        *deg.entry(e.from.clone()).or_insert(0) += 1;
        *deg.entry(e.to.clone()).or_insert(0) += 1;
    }

    SpaceSplit {
        nodes,
        edges,
        space_of,
        deg,
    }
}

fn cap_space(list: &[&RawMemoryNode], deg: &HashMap<String, usize>) -> Vec<RawMemoryNode> {
    let caps = [("Conversation", 30usize), ("Folder", 40), ("File", 45), ("Tag", 12)];
    let mut kept = Vec::new();
    for (kind, cap) in caps {
        let mut items: Vec<&RawMemoryNode> = list.iter().copied().filter(|n| n.kind == kind).collect();
        items.sort_by(|a, b| {
            deg.get(&b.id)
                .copied()
                .unwrap_or(0)
                .cmp(&deg.get(&a.id).copied().unwrap_or(0))
                .then_with(|| a.id.cmp(&b.id))
        });
        kept.extend(items.into_iter().take(cap).cloned());
    }
    kept
}

fn to_model(kept: Vec<RawMemoryNode>, split: &SpaceSplit) -> GraphModel {
    let keep: HashSet<String> = kept.iter().map(|n| n.id.clone()).collect();
    let edges0: Vec<ModelEdge> = split
        .edges
        .iter()
        .filter(|e| keep.contains(&e.from) && keep.contains(&e.to))
        .cloned()
        .collect();
    let nodes0: Vec<ModelNode> = kept
        .into_iter()
        .map(|n| {
            let title = if n.title.is_empty() {
                n.id.split("@@").next().unwrap_or(&n.id).to_string()
            } else {
                n.title
                    .lines()
                    .next()
                    .unwrap_or(&n.title)
                    .split("@@")
                    .next()
                    .unwrap_or(&n.title)
                    .to_string()
            };
            ModelNode {
                proj: split
                    .space_of
                    .get(&n.id)
                    .cloned()
                    .unwrap_or_else(|| "(shared)".into()),
                skind: n.space_kind,
                deg: split.deg.get(&n.id).copied().unwrap_or(0),
                ts: n.ts,
                id: n.id,
                kind: n.kind,
                title,
            }
        })
        .collect();

    let pruned = pruned_folder_ids(&nodes0, &edges0);
    let nodes: Vec<ModelNode> = nodes0
        .into_iter()
        .filter(|n| !pruned.contains(&n.id))
        .collect();
    let keep2: HashSet<&str> = nodes.iter().map(|n| n.id.as_str()).collect();
    let edges: Vec<ModelEdge> = edges0
        .into_iter()
        .filter(|e| keep2.contains(e.from.as_str()) && keep2.contains(e.to.as_str()))
        .collect();

    // Recompute degrees on final model
    let mut dmap: HashMap<&str, usize> = HashMap::new();
    for e in &edges {
        *dmap.entry(e.from.as_str()).or_insert(0) += 1;
        *dmap.entry(e.to.as_str()).or_insert(0) += 1;
    }
    let nodes: Vec<ModelNode> = nodes
        .into_iter()
        .map(|mut n| {
            n.deg = dmap.get(n.id.as_str()).copied().unwrap_or(0);
            n
        })
        .collect();

    GraphModel { nodes, edges }
}

pub fn build_graph_model(graph: &RawMemoryGraph) -> GraphModel {
    let split = split_by_space(graph);
    let mut by_space: HashMap<&str, Vec<&RawMemoryNode>> = HashMap::new();
    for n in split.nodes.values() {
        if let Some(sp) = split.space_of.get(&n.id) {
            by_space.entry(sp.as_str()).or_default().push(n);
        }
    }
    let mut kept = Vec::new();
    for list in by_space.values() {
        kept.extend(cap_space(list, &split.deg));
    }
    to_model(kept, &split)
}

pub fn space_graph(graph: &RawMemoryGraph, preferred_space: &str) -> SpaceGraphView {
    let split = split_by_space(graph);
    let mut by_space: HashMap<String, Vec<&RawMemoryNode>> = HashMap::new();
    for n in split.nodes.values() {
        if let Some(sp) = split.space_of.get(&n.id) {
            by_space.entry(sp.clone()).or_default().push(n);
        }
    }
    let mut spaces: Vec<SpaceSummary> = by_space
        .iter()
        .map(|(name, list)| {
            let kind = list
                .iter()
                .find_map(|n| (!n.space_kind.is_empty()).then(|| n.space_kind.clone()))
                .unwrap_or_default();
            SpaceSummary {
                name: name.clone(),
                count: list.len(),
                kind,
            }
        })
        .collect();
    let group_rank = |k: &str| match k {
        "company" | "user" | "agent" => 0,
        "project" => 1,
        _ => 2,
    };
    spaces.sort_by(|a, b| {
        group_rank(&a.kind)
            .cmp(&group_rank(&b.kind))
            .then_with(|| b.count.cmp(&a.count))
            .then_with(|| a.name.cmp(&b.name))
    });

    let active = if !preferred_space.is_empty() && by_space.contains_key(preferred_space) {
        preferred_space.to_string()
    } else {
        spaces.first().map(|s| s.name.clone()).unwrap_or_default()
    };

    let model = by_space
        .get(&active)
        .map(|list| to_model(cap_space(list, &split.deg), &split))
        .unwrap_or_default();

    SpaceGraphView {
        active,
        spaces,
        model,
    }
}

/* ── Overview Memory Stats (`memoryStats.ts` 1:1) ───────────────────────── */

#[derive(Clone, Debug, Default, PartialEq)]
pub struct GrowthPoint {
    pub t: i64,
    pub v: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CountRow {
    pub label: String,
    pub value: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DegreeBucket {
    pub label: String,
    pub value: usize,
    pub hint: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MemoryStatsFull {
    pub node_count: usize,
    pub edge_count: usize,
    pub spaces: usize,
    pub kinds: Vec<CountRow>,
    pub top_spaces: Vec<CountRow>,
    pub degree_buckets: Vec<DegreeBucket>,
    pub growth: Vec<GrowthPoint>,
    pub stamped_count: usize,
    pub connected_pct: f32,
    pub orphans: usize,
    pub undated: usize,
    pub density: f32,
    pub newest_ts: i64,
}

pub fn compute_memory_stats(graph: &RawMemoryGraph) -> MemoryStatsFull {
    let model = build_graph_model(graph);
    let nodes = &model.nodes;

    let mut by_kind: HashMap<String, usize> = HashMap::new();
    let mut by_space: HashMap<String, usize> = HashMap::new();
    for n in nodes {
        *by_kind.entry(n.kind.clone()).or_insert(0) += 1;
        let sp = n.proj.trim();
        if !sp.is_empty() && sp != "(shared)" {
            *by_space.entry(sp.to_string()).or_insert(0) += 1;
        }
    }

    let mut stamped: Vec<i64> = nodes.iter().map(|n| n.ts).filter(|&t| t > 0).collect();
    stamped.sort_unstable();
    let mut growth = Vec::new();
    if stamped.len() > 1 {
        let t0 = stamped[0];
        let t1 = *stamped.last().unwrap_or(&t0);
        for i in 0..=48 {
            let t = t0 + (((t1 - t0) as f64 * (i as f64) / 48.0).round() as i64);
            let idx = stamped.partition_point(|&x| x <= t);
            growth.push(GrowthPoint { t, v: idx });
        }
    }

    let mut degree: HashMap<&str, usize> = HashMap::new();
    for e in &model.edges {
        *degree.entry(e.from.as_str()).or_insert(0) += 1;
        *degree.entry(e.to.as_str()).or_insert(0) += 1;
    }
    let linked_count = nodes
        .iter()
        .filter(|n| degree.get(n.id.as_str()).copied().unwrap_or(0) > 0)
        .count();
    let connected_pct = if nodes.is_empty() {
        0.0
    } else {
        (linked_count as f32 / nodes.len() as f32) * 100.0
    };
    let density = if nodes.is_empty() {
        0.0
    } else {
        model.edges.len() as f32 / nodes.len() as f32
    };

    let defs = [
        ("0", 0usize, 0usize),
        ("1", 1, 1),
        ("2", 2, 2),
        ("3-4", 3, 4),
        ("5-8", 5, 8),
        ("9-16", 9, 16),
        ("17+", 17, usize::MAX),
    ];
    let degree_buckets = defs
        .iter()
        .map(|&(label, lo, hi)| {
            let value = nodes
                .iter()
                .filter(|n| {
                    let d = degree.get(n.id.as_str()).copied().unwrap_or(0);
                    d >= lo && d <= hi
                })
                .count();
            let what = if lo == hi {
                format!("{lo} link{}", if lo == 1 { "" } else { "s" })
            } else {
                format!("{label} links")
            };
            DegreeBucket {
                label: label.into(),
                value,
                hint: format!("{value} memories carry {what}"),
            }
        })
        .collect();

    let top_rows = |map: HashMap<String, usize>| -> Vec<CountRow> {
        let mut rows: Vec<CountRow> = map
            .into_iter()
            .map(|(label, value)| CountRow { label, value })
            .collect();
        rows.sort_by(|a, b| b.value.cmp(&a.value).then_with(|| a.label.cmp(&b.label)));
        rows.truncate(6);
        rows
    };

    let spaces_count = by_space.len();
    MemoryStatsFull {
        node_count: graph.nodes.len(),
        edge_count: graph.edges.len(),
        spaces: spaces_count,
        kinds: top_rows(by_kind),
        top_spaces: top_rows(by_space),
        degree_buckets,
        growth,
        stamped_count: stamped.len(),
        connected_pct,
        orphans: nodes.len().saturating_sub(linked_count),
        undated: nodes.len().saturating_sub(stamped.len()),
        density,
        newest_ts: stamped.last().copied().unwrap_or(0),
    }
}

/* ── Graph Analytics & 4 Deterministic Layouts (`graphAnalytics.ts` 1:1) ── */

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum GraphLayoutMode {
    #[default]
    Star,
    Layered,
    Atlas3D,
    Force,
}

impl GraphLayoutMode {
    pub const ALL: [Self; 4] = [Self::Star, Self::Layered, Self::Atlas3D, Self::Force];
    pub fn label(self) -> &'static str {
        match self {
            Self::Star => "Star Map",
            Self::Layered => "Layered",
            Self::Atlas3D => "3D Atlas",
            Self::Force => "Force",
        }
    }
    pub fn id(self) -> &'static str {
        match self {
            Self::Star => "star",
            Self::Layered => "layered",
            Self::Atlas3D => "atlas3d",
            Self::Force => "force",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ReachDirection {
    #[default]
    Both,
    Upstream,
    Downstream,
}

impl ReachDirection {
    pub const ALL: [Self; 3] = [Self::Both, Self::Upstream, Self::Downstream];
    pub fn label(self) -> &'static str {
        match self {
            Self::Both => "Both",
            Self::Upstream => "Upstream",
            Self::Downstream => "Downstream",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum RecencyWindow {
    #[default]
    All,
    H24,
    D7,
    D30,
}

impl RecencyWindow {
    pub const ALL: [Self; 4] = [Self::All, Self::H24, Self::D7, Self::D30];
    pub fn label(self) -> &'static str {
        match self {
            Self::All => "All",
            Self::H24 => "24h",
            Self::D7 => "7d",
            Self::D30 => "30d",
        }
    }
}

pub fn graph_edge_key(from: &str, to: &str) -> String {
    format!("{from}->{to}")
}

#[derive(Clone, Debug, Default)]
pub struct ReachResult {
    pub hops: HashMap<String, usize>,
    pub edge_keys: HashSet<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RouteResult {
    pub source_id: String,
    pub target_id: String,
    pub node_ids: Vec<String>,
    pub edge_keys: HashSet<String>,
    pub directed: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NodeMetrics {
    pub fan_in: usize,
    pub fan_out: usize,
    pub total_degree: usize,
    pub in_cycle: bool,
    pub hotspot_score: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GraphHotspot {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub score: usize,
    pub fan_in: usize,
    pub fan_out: usize,
}

#[derive(Clone, Debug, Default)]
pub struct GraphHealthSummary {
    pub cycles: Vec<Vec<String>>,
    pub hotspots: Vec<GraphHotspot>,
    pub metrics_by_id: HashMap<String, NodeMetrics>,
    pub avg_degree: f32,
    pub density: f32,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Point2D {
    pub x: f32,
    pub y: f32,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Point3D {
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub layer: usize,
}

#[derive(Clone, Debug, Default)]
pub struct StarSector {
    pub label: String,
    pub kind: String,
    pub mid_angle: f32,
    pub count: usize,
}

#[derive(Clone, Debug, Default)]
pub struct StarMapLayout {
    pub positions: HashMap<String, Point2D>,
    pub sectors: Vec<StarSector>,
    pub outer_radius: f32,
}

#[derive(Clone, Debug, Default)]
pub struct Atlas3DLayout {
    pub positions: HashMap<String, Point3D>,
    pub trunk_id: Option<String>,
    pub max_layer: usize,
}

#[allow(clippy::type_complexity)]
fn build_adj(model: &GraphModel) -> (HashMap<&str, Vec<&str>>, HashMap<&str, Vec<&str>>) {
    let mut out: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut inc: HashMap<&str, Vec<&str>> = HashMap::new();
    for n in &model.nodes {
        out.entry(n.id.as_str()).or_default();
        inc.entry(n.id.as_str()).or_default();
    }
    for e in &model.edges {
        if out.contains_key(e.from.as_str()) && out.contains_key(e.to.as_str()) {
            out.entry(e.from.as_str()).or_default().push(e.to.as_str());
            inc.entry(e.to.as_str()).or_default().push(e.from.as_str());
        }
    }
    (out, inc)
}

pub fn filter_graph_model(
    model: &GraphModel,
    lens_kinds: &[String],
    recency: RecencyWindow,
    now_sec: i64,
) -> GraphModel {
    let cutoff = match recency {
        RecencyWindow::All => 0,
        RecencyWindow::H24 => now_sec - 86_400,
        RecencyWindow::D7 => now_sec - 7 * 86_400,
        RecencyWindow::D30 => now_sec - 30 * 86_400,
    };
    let mut kept: HashSet<String> = HashSet::new();
    for n in &model.nodes {
        let kind_ok = lens_kinds.is_empty() || lens_kinds.iter().any(|k| k == &n.kind);
        let time_ok = cutoff == 0 || n.ts == 0 || n.ts >= cutoff;
        if kind_ok && time_ok {
            kept.insert(n.id.clone());
        }
    }
    if cutoff > 0 && lens_kinds.is_empty() {
        let direct = kept.clone();
        for e in &model.edges {
            if direct.contains(&e.from) {
                kept.insert(e.to.clone());
            }
            if direct.contains(&e.to) {
                kept.insert(e.from.clone());
            }
        }
    }
    GraphModel {
        nodes: model
            .nodes
            .iter()
            .filter(|n| kept.contains(&n.id))
            .cloned()
            .collect(),
        edges: model
            .edges
            .iter()
            .filter(|e| kept.contains(&e.from) && kept.contains(&e.to))
            .cloned()
            .collect(),
    }
}

pub fn compute_reach(
    model: &GraphModel,
    origin_id: &str,
    direction: ReachDirection,
    max_hops: usize,
) -> ReachResult {
    let mut hops: HashMap<String, usize> = HashMap::new();
    let mut edge_keys: HashSet<String> = HashSet::new();
    let (out, inc) = build_adj(model);
    if !out.contains_key(origin_id) {
        return ReachResult { hops, edge_keys };
    }
    hops.insert(origin_id.to_string(), 0);
    let mut queue = VecDeque::new();
    queue.push_back(origin_id);
    while let Some(cur) = queue.pop_front() {
        let dist = hops.get(cur).copied().unwrap_or(0);
        if dist >= max_hops {
            continue;
        }
        if matches!(direction, ReachDirection::Downstream | ReachDirection::Both)
            && let Some(nxts) = out.get(cur)
        {
            for &nxt in nxts {
                edge_keys.insert(graph_edge_key(cur, nxt));
                if !hops.contains_key(nxt) {
                    hops.insert(nxt.to_string(), dist + 1);
                    queue.push_back(nxt);
                }
            }
        }
        if matches!(direction, ReachDirection::Upstream | ReachDirection::Both)
            && let Some(prevs) = inc.get(cur)
        {
            for &prev in prevs {
                edge_keys.insert(graph_edge_key(prev, cur));
                if !hops.contains_key(prev) {
                    hops.insert(prev.to_string(), dist + 1);
                    queue.push_back(prev);
                }
            }
        }
    }
    ReachResult { hops, edge_keys }
}

pub fn find_shortest_path(
    model: &GraphModel,
    source_id: &str,
    target_id: &str,
) -> Option<RouteResult> {
    if source_id == target_id {
        return Some(RouteResult {
            source_id: source_id.into(),
            target_id: target_id.into(),
            node_ids: vec![source_id.into()],
            edge_keys: HashSet::new(),
            directed: true,
        });
    }
    let (out, inc) = build_adj(model);
    if !out.contains_key(source_id) || !out.contains_key(target_id) {
        return None;
    }
    let bfs = |directed: bool| -> Option<Vec<String>> {
        let mut parent: HashMap<&str, Option<&str>> = HashMap::new();
        parent.insert(source_id, None);
        let mut q = VecDeque::new();
        q.push_back(source_id);
        while let Some(cur) = q.pop_front() {
            let mut nexts: Vec<&str> = out.get(cur).cloned().unwrap_or_default();
            if !directed
                && let Some(prevs) = inc.get(cur)
            {
                nexts.extend(prevs.iter().copied());
            }
            for nxt in nexts {
                if parent.contains_key(nxt) {
                    continue;
                }
                parent.insert(nxt, Some(cur));
                if nxt == target_id {
                    let mut path = Vec::new();
                    let mut p = Some(target_id);
                    while let Some(id) = p {
                        path.push(id.to_string());
                        p = parent.get(id).copied().flatten();
                    }
                    path.reverse();
                    return Some(path);
                }
                q.push_back(nxt);
            }
        }
        None
    };

    let (directed, path) = if let Some(p) = bfs(true) {
        (true, p)
    } else {
        (false, bfs(false)?)
    };

    let all_edges: HashSet<String> = model
        .edges
        .iter()
        .map(|e| graph_edge_key(&e.from, &e.to))
        .collect();
    let mut edge_keys = HashSet::new();
    for pair in path.windows(2) {
        let k1 = graph_edge_key(&pair[0], &pair[1]);
        let k2 = graph_edge_key(&pair[1], &pair[0]);
        if all_edges.contains(&k1) {
            edge_keys.insert(k1);
        }
        if all_edges.contains(&k2) {
            edge_keys.insert(k2);
        }
    }
    Some(RouteResult {
        source_id: source_id.into(),
        target_id: target_id.into(),
        node_ids: path,
        edge_keys,
        directed,
    })
}

pub fn search_graph_nodes<'a>(
    nodes: &'a [ModelNode],
    query: &str,
    limit: usize,
) -> Vec<&'a ModelNode> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        let mut all: Vec<&ModelNode> = nodes.iter().collect();
        all.sort_by(|a, b| b.deg.cmp(&a.deg).then_with(|| a.title.cmp(&b.title)));
        all.truncate(limit);
        return all;
    }
    let mut scored: Vec<(&ModelNode, usize)> = Vec::new();
    for n in nodes {
        let title = n.title.to_ascii_lowercase();
        let kind = n.kind.to_ascii_lowercase();
        let score = if title == q {
            1000
        } else if title.starts_with(&q) {
            750
        } else if let Some(pos) = title.find(&q) {
            500usize.saturating_sub(pos)
        } else if kind.contains(&q) {
            200
        } else {
            0
        };
        if score > 0 {
            scored.push((n, score + (n.deg * 3).min(80)));
        }
    }
    scored.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.deg.cmp(&a.0.deg)));
    scored.into_iter().take(limit).map(|(n, _)| n).collect()
}

pub fn analyze_graph_health(
    model: &GraphModel,
    issue_counts: &HashMap<String, usize>,
) -> GraphHealthSummary {
    let (out, inc) = build_adj(model);
    let mut idx = 0usize;
    let mut index_map: HashMap<&str, usize> = HashMap::new();
    let mut lowlink: HashMap<&str, usize> = HashMap::new();
    let mut on_stack: HashSet<&str> = HashSet::new();
    let mut stack: Vec<&str> = Vec::new();
    let mut cycles: Vec<Vec<String>> = Vec::new();

    #[allow(clippy::too_many_arguments)]
    fn strong_connect<'a>(
        v: &'a str,
        out: &HashMap<&'a str, Vec<&'a str>>,
        idx: &mut usize,
        index_map: &mut HashMap<&'a str, usize>,
        lowlink: &mut HashMap<&'a str, usize>,
        on_stack: &mut HashSet<&'a str>,
        stack: &mut Vec<&'a str>,
        cycles: &mut Vec<Vec<String>>,
    ) {
        index_map.insert(v, *idx);
        lowlink.insert(v, *idx);
        *idx += 1;
        stack.push(v);
        on_stack.insert(v);

        if let Some(nxts) = out.get(v) {
            for &w in nxts {
                if !index_map.contains_key(w) {
                    strong_connect(w, out, idx, index_map, lowlink, on_stack, stack, cycles);
                    let lw = lowlink[w];
                    let lv = lowlink[v];
                    lowlink.insert(v, lv.min(lw));
                } else if on_stack.contains(w) {
                    let iw = index_map[w];
                    let lv = lowlink[v];
                    lowlink.insert(v, lv.min(iw));
                }
            }
        }

        if lowlink[v] == index_map[v] {
            let mut comp = Vec::new();
            while let Some(w) = stack.pop() {
                on_stack.remove(w);
                comp.push(w.to_string());
                if w == v {
                    break;
                }
            }
            if comp.len() >= 2 {
                cycles.push(comp);
            }
        }
    }

    for n in &model.nodes {
        if !index_map.contains_key(n.id.as_str()) {
            strong_connect(
                &n.id,
                &out,
                &mut idx,
                &mut index_map,
                &mut lowlink,
                &mut on_stack,
                &mut stack,
                &mut cycles,
            );
        }
    }

    let cycle_nodes: HashSet<&str> = cycles
        .iter()
        .flat_map(|c| c.iter().map(String::as_str))
        .collect();
    let mut metrics_by_id = HashMap::new();
    let mut hotspots = Vec::new();
    let mut total_deg = 0usize;

    for n in &model.nodes {
        let fan_in = inc.get(n.id.as_str()).map(Vec::len).unwrap_or(0);
        let fan_out = out.get(n.id.as_str()).map(Vec::len).unwrap_or(0);
        let total_degree = fan_in + fan_out;
        total_deg += total_degree;
        let in_cycle = cycle_nodes.contains(n.id.as_str());
        let issues = issue_counts.get(&n.id).copied().unwrap_or(0);
        let hotspot_score = total_degree * 2 + if in_cycle { 8 } else { 0 } + issues * 10;
        metrics_by_id.insert(
            n.id.clone(),
            NodeMetrics {
                fan_in,
                fan_out,
                total_degree,
                in_cycle,
                hotspot_score,
            },
        );
        if total_degree > 0 || issues > 0 || in_cycle {
            hotspots.push(GraphHotspot {
                id: n.id.clone(),
                title: n.title.clone(),
                kind: n.kind.clone(),
                score: hotspot_score,
                fan_in,
                fan_out,
            });
        }
    }
    hotspots.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.title.cmp(&b.title)));
    hotspots.truncate(12);
    let n = model.nodes.len();
    GraphHealthSummary {
        cycles,
        hotspots,
        metrics_by_id,
        avg_degree: if n > 0 { total_deg as f32 / n as f32 } else { 0.0 },
        density: if n > 1 {
            model.edges.len() as f32 / (n * (n - 1)) as f32
        } else {
            0.0
        },
    }
}

pub fn compute_star_map_layout(model: &GraphModel, width: f32, height: f32) -> StarMapLayout {
    let mut positions = HashMap::new();
    let mut sectors = Vec::new();
    let cx = width * 0.5;
    let cy = height * 0.5;
    let min_dim = width.min(height).max(280.0);
    let outer_radius = min_dim * 0.39;
    let inner_radius = min_dim * 0.21;
    if model.nodes.is_empty() {
        return StarMapLayout {
            positions,
            sectors,
            outer_radius,
        };
    }

    let mut groups: BTreeMap<String, (String, String, Vec<&ModelNode>)> = BTreeMap::new();
    for node in &model.nodes {
        let (key, label) = if node.kind == "File" || node.kind == "Folder" {
            let parts: Vec<&str> = node.title.split(['/', '\\']).filter(|s| !s.is_empty()).collect();
            if parts.len() >= 2 {
                (format!("dir:{}", parts[0]), parts[0].to_string())
            } else {
                (format!("kind:{}", node.kind), format!("{}s", node.kind))
            }
        } else if node.kind == "Tag" {
            ("kind:Tag".into(), "Topics".into())
        } else {
            (format!("kind:{}", node.kind), format!("{}s", node.kind))
        };
        groups
            .entry(key)
            .or_insert_with(|| (label, node.kind.clone(), Vec::new()))
            .2
            .push(node);
    }

    let kind_rank = |k: &str| match k {
        "Folder" => 0,
        "File" => 1,
        "Conversation" => 2,
        "Tag" => 3,
        _ => 4,
    };
    let mut ordered: Vec<(String, String, Vec<&ModelNode>)> = groups.into_values().collect();
    ordered.sort_by(|a, b| kind_rank(&a.1).cmp(&kind_rank(&b.1)).then_with(|| b.2.len().cmp(&a.2.len())));

    let tau = std::f32::consts::TAU;
    let gap = if ordered.len() > 1 {
        (std::f32::consts::PI * 0.32 / ordered.len() as f32).min(0.11)
    } else {
        0.0
    };
    let usable = (tau - gap * ordered.len() as f32).max(0.5);
    let total = model.nodes.len() as f32;
    let mut cursor = -std::f32::consts::FRAC_PI_2;

    for (label, kind, mut list) in ordered {
        let span = ((list.len() as f32 / total) * usable).max(0.18);
        let start = cursor;
        let end = cursor + span;
        sectors.push(StarSector {
            label,
            kind,
            mid_angle: (start + end) * 0.5,
            count: list.len(),
        });
        list.sort_by(|a, b| b.deg.cmp(&a.deg).then_with(|| a.title.cmp(&b.title)));
        let n = list.len();
        for (i, node) in list.iter().enumerate() {
            let frac = if n <= 1 { 0.5 } else { i as f32 / (n - 1) as f32 };
            let angle = start + frac * span;
            let tier = if n > 14 && i < (n as f32 * 0.22).ceil() as usize {
                inner_radius + (outer_radius - inner_radius) * 0.45
            } else if n > 24 && i % 2 == 1 {
                outer_radius * 0.88
            } else {
                outer_radius
            };
            positions.insert(
                node.id.clone(),
                Point2D {
                    x: cx + angle.cos() * tier,
                    y: cy + angle.sin() * tier,
                },
            );
        }
        cursor = end + gap;
    }

    StarMapLayout {
        positions,
        sectors,
        outer_radius,
    }
}

pub fn compute_layered_layout(model: &GraphModel, width: f32, height: f32) -> HashMap<String, Point2D> {
    let mut positions = HashMap::new();
    if model.nodes.is_empty() {
        return positions;
    }
    let (out, inc) = build_adj(model);
    let mut rank: HashMap<&str, usize> = HashMap::new();
    let mut q = VecDeque::new();
    for n in &model.nodes {
        if inc.get(n.id.as_str()).map(Vec::len).unwrap_or(0) == 0 || n.kind == "Folder" {
            rank.insert(&n.id, if n.kind == "Folder" { 0 } else { 1 });
            q.push_back(n.id.as_str());
        }
    }
    while let Some(cur) = q.pop_front() {
        let r = rank.get(cur).copied().unwrap_or(0);
        if let Some(nxts) = out.get(cur) {
            for &nxt in nxts {
                let cand = (r + 1).min(5);
                if !rank.contains_key(nxt) || (rank[nxt] < cand && cand <= 4) {
                    rank.insert(nxt, cand);
                    q.push_back(nxt);
                }
            }
        }
    }
    for n in &model.nodes {
        rank.entry(&n.id).or_insert(match n.kind.as_str() {
            "Tag" => 0,
            "Conversation" => 2,
            _ => 1,
        });
    }

    let mut buckets: BTreeMap<usize, Vec<&ModelNode>> = BTreeMap::new();
    for n in &model.nodes {
        buckets.entry(rank[n.id.as_str()]).or_default().push(n);
    }
    let rows = buckets.len().max(1);
    let gap_y = ((height - 100.0) / rows as f32).clamp(86.0, 150.0);
    let start_y = (height - (rows.saturating_sub(1)) as f32 * gap_y) * 0.5;

    for (ri, (_, mut list)) in buckets.into_iter().enumerate() {
        list.sort_by(|a, b| b.deg.cmp(&a.deg).then_with(|| a.title.cmp(&b.title)));
        let spacing = ((width - 100.0) / list.len().max(1) as f32).clamp(44.0, 130.0);
        let row_w = (list.len().saturating_sub(1)) as f32 * spacing;
        let start_x = width * 0.5 - row_w * 0.5;
        let base_y = start_y + ri as f32 * gap_y;
        for (ci, node) in list.iter().enumerate() {
            let stagger = if list.len() > 10 {
                if ci % 2 == 0 { -14.0 } else { 14.0 }
            } else {
                0.0
            };
            positions.insert(
                node.id.clone(),
                Point2D {
                    x: start_x + ci as f32 * spacing,
                    y: base_y + stagger,
                },
            );
        }
    }
    positions
}

pub fn compute_force_layout(model: &GraphModel, width: f32, height: f32) -> HashMap<String, Point2D> {
    let mut pos = compute_star_map_layout(model, width, height).positions;
    if model.nodes.len() <= 2 {
        return pos;
    }
    let cx = width * 0.5;
    let cy = height * 0.5;
    let ids: Vec<&str> = model.nodes.iter().map(|n| n.id.as_str()).collect();
    let idx_of: HashMap<&str, usize> = ids.iter().enumerate().map(|(i, &id)| (id, i)).collect();
    let mut xs: Vec<f32> = ids.iter().map(|id| pos[*id].x).collect();
    let mut ys: Vec<f32> = ids.iter().map(|id| pos[*id].y).collect();
    let edges_idx: Vec<(usize, usize)> = model
        .edges
        .iter()
        .filter_map(|e| Some((*idx_of.get(e.from.as_str())?, *idx_of.get(e.to.as_str())?)))
        .collect();

    let n = ids.len();
    for _ in 0..24 {
        let mut fx = vec![0.0f32; n];
        let mut fy = vec![0.0f32; n];
        // Repulsion (capped O(n^2) cleanly since per-space nodes <= 127)
        for i in 0..n {
            for j in (i + 1)..n {
                let dx = xs[i] - xs[j];
                let dy = ys[i] - ys[j];
                let d2 = (dx * dx + dy * dy).max(16.0);
                let f = 900.0 / d2;
                let inv = d2.sqrt().max(1.0);
                let ux = dx / inv;
                let uy = dy / inv;
                fx[i] += ux * f;
                fy[i] += uy * f;
                fx[j] -= ux * f;
                fy[j] -= uy * f;
            }
            // Gentle gravity toward center
            fx[i] += (cx - xs[i]) * 0.02;
            fy[i] += (cy - ys[i]) * 0.02;
        }
        // Spring attraction along edges
        for &(a, b) in &edges_idx {
            let dx = xs[b] - xs[a];
            let dy = ys[b] - ys[a];
            let dist = (dx * dx + dy * dy).sqrt().max(1.0);
            let f = (dist - 76.0) * 0.05;
            let ux = dx / dist;
            let uy = dy / dist;
            fx[a] += ux * f;
            fy[a] += uy * f;
            fx[b] -= ux * f;
            fy[b] -= uy * f;
        }
        for i in 0..n {
            xs[i] = (xs[i] + fx[i].clamp(-18.0, 18.0)).clamp(36.0, (width - 36.0).max(40.0));
            ys[i] = (ys[i] + fy[i].clamp(-18.0, 18.0)).clamp(36.0, (height - 36.0).max(40.0));
        }
    }
    for (i, id) in ids.into_iter().enumerate() {
        pos.insert(id.to_string(), Point2D { x: xs[i], y: ys[i] });
    }
    pos
}

/// Exact 1:1 `computeAtlas3DLayout` (`graphAnalytics.ts:593-637`):
/// Highest-degree hub forms the vertical trunk at `(0, 0, 0)`; connected nodes orbit on
/// concentric altitude rings stratified by BFS hop layer.
pub fn compute_atlas_3d_layout(model: &GraphModel) -> Atlas3DLayout {
    let mut positions = HashMap::new();
    if model.nodes.is_empty() {
        return Atlas3DLayout {
            positions,
            trunk_id: None,
            max_layer: 0,
        };
    }
    let mut sorted: Vec<&ModelNode> = model.nodes.iter().collect();
    sorted.sort_by(|a, b| b.deg.cmp(&a.deg).then_with(|| a.id.cmp(&b.id)));
    let trunk = sorted[0];
    let reach = compute_reach(model, &trunk.id, ReachDirection::Both, 6);

    let mut by_layer: BTreeMap<usize, Vec<&ModelNode>> = BTreeMap::new();
    let mut max_layer = 0usize;
    for n in &model.nodes {
        let layer = if n.id == trunk.id {
            0
        } else {
            reach.hops.get(&n.id).copied().unwrap_or(4)
        };
        max_layer = max_layer.max(layer);
        by_layer.entry(layer).or_default().push(n);
    }

    positions.insert(
        trunk.id.clone(),
        Point3D {
            x: 0.0,
            y: 0.0,
            z: 0.0,
            layer: 0,
        },
    );

    for (layer, mut list) in by_layer {
        if layer == 0 {
            continue;
        }
        list.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| b.deg.cmp(&a.deg)));
        let radius = 16.0 + layer as f32 * 14.0 + (list.len() as f32 * 0.45).min(18.0);
        let y = (layer as f32 - max_layer as f32 * 0.5) * 14.0;
        let len = list.len().max(1) as f32;
        for (i, node) in list.iter().enumerate() {
            let angle = (i as f32 / len) * std::f32::consts::TAU + layer as f32 * 0.4;
            let jitter_y = if list.len() > 18 {
                ((i % 3) as f32 - 1.0) * 2.8
            } else {
                0.0
            };
            positions.insert(
                node.id.clone(),
                Point3D {
                    x: angle.cos() * radius,
                    y: y + jitter_y,
                    z: angle.sin() * radius,
                    layer,
                },
            );
        }
    }

    Atlas3DLayout {
        positions,
        trunk_id: Some(trunk.id.clone()),
        max_layer,
    }
}
