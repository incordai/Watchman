// From Uiverse.io by ashif_6672 - https://uiverse.io/ashif_6672/stale-bulldog-96
// MIT License, Copyright (c) ashif_6672 (Ashif)

//! Branched Tree Navigation & Worktree/Agent Hierarchy (`branched_tree`).
//!
//! Pure Rune GPU port of the Uiverse.io `branched-menu` component:
//! - Left vertical trunk line with rounded 90-degree elbow curves (`R = 8px`) into every child row
//! - Accent reach highlight tracing continuously from the top trunk into active/running branches
//! - Fixed compact single-line row heights with strict newline sanitization so multi-line text
//!   can never inflate a branch row into empty vertical whitespace.

#![forbid(unsafe_code)]

use std::collections::{BTreeMap, HashMap, VecDeque};

use rune::{Color, El, LineCap, Shape, canvas, col, el, row, text};
use watchman_theme::{WatchmanTheme, dim, typo};

/// Standard row height (px) for each branch item in a `branched_tree`.
pub const BRANCH_ROW_H: f32 = 28.0;
/// Horizontal width (px) reserved for the curved SVG/vector branch connector column.
pub const BRANCH_GUTTER_W: f32 = 24.0;
/// Trunk X coordinate (px) inside the connector gutter.
const TRUNK_X: f32 = 8.0;
/// Corner arc radius (px) for the rounded 90-degree branch elbow.
const ELBOW_R: f32 = 8.0;
/// Horizontal endpoint X coordinate (px) where the branch meets the item icon.
const BRANCH_END_X: f32 = 22.0;

/// Sanitizes arbitrary text into a single compact line (stripping `\r`/`\n` and collapsing runs of
/// whitespace) so multi-line prompts or logs can never inflate a tree row vertically.
/// Topic: branched tree ui
pub fn single_line_label(raw: &str, fallback: &str) -> String {
    let first = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let compact: String = first.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.is_empty() {
        fallback.to_string()
    } else {
        compact
    }
}

/// Samples a circular arc of `steps` segments around `(cx, cy)` with radius `r`.
/// Topic: branched tree ui
fn sample_elbow_arc(cx: f32, cy: f32, r: f32, start: f32, end: f32, steps: usize) -> Vec<[f32; 2]> {
    let mut pts = Vec::with_capacity(steps + 1);
    for i in 0..=steps {
        let frac = i as f32 / steps as f32;
        let angle = start + (end - start) * frac;
        pts.push([cx + r * angle.cos(), cy + r * angle.sin()]);
    }
    pts
}

/// Builds the curved branch connector canvas for row `index` of `total` items.
/// - Muted base lines draw the vertical trunk and rounded elbow into this row.
/// - When `reach_active` is true (this row is active/selected/running, or a row below it is),
///   an accent reach stroke highlights the trunk down to the active branch elbow.
///
/// Topic: branched tree ui
pub fn branch_connector_canvas(
    t: &WatchmanTheme,
    is_last: bool,
    is_active: bool,
    active_below: bool,
    accent_override: Option<Color>,
    row_h: f32,
) -> El {
    let mid_y = row_h * 0.5;
    let elbow_start_y = (mid_y - ELBOW_R).max(0.0);
    let base_color = t.content.alpha(if t.dark { 0.22 } else { 0.26 });
    let reach_color = accent_override.unwrap_or(t.accent);
    let stroke_w = 1.5;

    let mut shape = Shape::new();

    // 1. Base vertical trunk: top -> bottom (or down to elbow start on the last child).
    let trunk_bottom = if is_last { elbow_start_y } else { row_h };
    if trunk_bottom > 0.0 {
        shape = shape.stroke_with(
            vec![[TRUNK_X, 0.0], [TRUNK_X, trunk_bottom]],
            false,
            stroke_w,
            LineCap::Round,
            base_color,
        );
    }

    // 2. Base rounded elbow from trunk `(TRUNK_X, elbow_start_y)` curving to `(BRANCH_END_X, mid_y)`.
    let mut elbow_pts = vec![[TRUNK_X, elbow_start_y]];
    elbow_pts.extend(sample_elbow_arc(
        TRUNK_X + ELBOW_R,
        elbow_start_y,
        ELBOW_R,
        std::f32::consts::PI,
        std::f32::consts::FRAC_PI_2,
        8,
    ));
    elbow_pts.push([BRANCH_END_X, mid_y]);
    shape = shape.stroke_with(elbow_pts.clone(), false, stroke_w, LineCap::Round, base_color);

    // 3. Active accent reach line: traces continuously from top trunk down through active branches.
    if active_below {
        shape = shape.stroke_with(
            vec![[TRUNK_X, 0.0], [TRUNK_X, row_h]],
            false,
            stroke_w,
            LineCap::Round,
            reach_color,
        );
    }
    if is_active {
        let mut reach_pts = vec![[TRUNK_X, 0.0], [TRUNK_X, elbow_start_y]];
        reach_pts.extend(elbow_pts.into_iter().skip(1));
        shape = shape.stroke_with(reach_pts, false, stroke_w, LineCap::Round, reach_color);
    }

    canvas(shape).size(BRANCH_GUTTER_W, row_h).shrink_by(0.0)
}

/// Renders a compact, crisp branched-tree list with curved SVG/vector connector lines, a left
/// section accent rail, and guaranteed single-line row heights (`BRANCH_ROW_H`).
/// Topic: branched tree ui
pub fn branched_tree_section(
    t: &WatchmanTheme,
    key: impl Into<String>,
    header_label: Option<String>,
    has_active: bool,
    rows: Vec<(String, bool, Option<Color>, El)>,
) -> El {
    let total = rows.len();
    let last_active_idx = rows
        .iter()
        .enumerate()
        .rev()
        .find(|(_, (_, active, _, _))| *active)
        .map(|(i, _)| i);

    let mut tree_col = col().w_full().min_w(0.0).gap(0.0);
    for (idx, (row_key, is_active, accent_override, content)) in rows.into_iter().enumerate() {
        let is_last = idx + 1 == total;
        let active_below = last_active_idx.is_some_and(|last_a| idx < last_a);
        let connector = branch_connector_canvas(
            t,
            is_last,
            is_active,
            active_below,
            accent_override,
            BRANCH_ROW_H,
        );
        tree_col = tree_col.child(
            row()
                .key(row_key)
                .w_full()
                .min_w(0.0)
                .h(BRANCH_ROW_H)
                .center_y()
                .gap(2.0)
                .child(connector)
                .child(
                    el().grow(1.0)
                        .min_w(0.0)
                        .h_full()
                        .center_y()
                        .clip_x()
                        .child(content),
                ),
        );
    }

    let left_rail = el()
        .w(2.0)
        .shrink_by(0.0)
        .h_full()
        .radius(1.0)
        .fill(if has_active {
            t.accent.alpha(0.75)
        } else {
            t.content.alpha(0.14)
        });

    let mut inner = col().grow(1.0).min_w(0.0).gap(2.0);
    if let Some(hdr) = header_label {
        inner = inner.child(
            text(single_line_label(&hdr, ""))
                .font(typo::badge())
                .color(if has_active {
                    t.content_secondary
                } else {
                    t.content_faint
                })
                .truncate(),
        );
    }
    inner = inner.child(tree_col);

    row()
        .key(key.into())
        .w_full()
        .min_w(0.0)
        .pl(6.0)
        .pt(3.0)
        .gap(6.0)
        .radius(dim::RADIUS_CHIP)
        .child(left_rail)
        .child(inner)
}

// ── Wave 7: Native Pure-Rust Mermaid Parser, Sugiyama Layout & Rune GPU Renderer ──

/// Supported Mermaid diagram families parsed natively in pure Rust with zero browser overhead.
/// Topic: native mermaid renderer
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MermaidKind {
    Flowchart,
    Sequence,
    State,
    Class,
}

impl MermaidKind {
    /// Human-readable badge label for the diagram header.
    /// Topic: native mermaid renderer
    pub fn label(self) -> &'static str {
        match self {
            Self::Flowchart => "Flowchart",
            Self::Sequence => "Sequence",
            Self::State => "State",
            Self::Class => "Class",
        }
    }
}

/// One node in the compact native Mermaid intermediate representation.
/// Topic: native mermaid renderer
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MermaidNode {
    pub id: String,
    pub label: String,
    pub is_decision: bool,
}

/// One directed edge in the compact native Mermaid intermediate representation.
/// Topic: native mermaid renderer
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MermaidEdge {
    pub from: String,
    pub to: String,
    pub label: Option<String>,
    pub dashed: bool,
}

/// Parsed pure-Rust Mermaid diagram IR ready for deterministic layered layout.
/// Topic: native mermaid renderer
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MermaidDiagram {
    pub kind: MermaidKind,
    pub horizontal: bool,
    pub nodes: Vec<MermaidNode>,
    pub edges: Vec<MermaidEdge>,
}

/// Deterministic Sugiyama layered layout output (`layer -> ordered node indices`).
/// Topic: native mermaid renderer
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MermaidLayout {
    pub layers: Vec<Vec<usize>>,
    pub node_layer: HashMap<String, usize>,
}

/// Segment emitted by [`split_markdown_and_mermaid`] for inline GPU diagram rendering.
/// Topic: native mermaid renderer
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MdSegment {
    Markdown(String),
    Mermaid(String),
}

/// Splits Markdown text into alternating prose and fenced ```` ```mermaid ```` segments.
/// Topic: native mermaid renderer
pub fn split_markdown_and_mermaid(md: &str) -> Vec<MdSegment> {
    if !md.contains("```mermaid") && !md.contains("```Mermaid") {
        return vec![MdSegment::Markdown(md.to_string())];
    }
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_mermaid = false;
    for line in md.lines() {
        let trimmed = line.trim();
        if !in_mermaid
            && (trimmed.eq_ignore_ascii_case("```mermaid")
                || trimmed.to_ascii_lowercase().starts_with("```mermaid "))
        {
            if !cur.trim().is_empty() {
                out.push(MdSegment::Markdown(std::mem::take(&mut cur)));
            } else {
                cur.clear();
            }
            in_mermaid = true;
            continue;
        }
        if in_mermaid && trimmed == "```" {
            if !cur.trim().is_empty() {
                out.push(MdSegment::Mermaid(std::mem::take(&mut cur)));
            } else {
                cur.clear();
            }
            in_mermaid = false;
            continue;
        }
        if !cur.is_empty() {
            cur.push('\n');
        }
        cur.push_str(line);
    }
    if !cur.trim().is_empty() {
        if in_mermaid {
            out.push(MdSegment::Mermaid(cur));
        } else {
            out.push(MdSegment::Markdown(cur));
        }
    }
    out
}

/// Parses one Mermaid node token such as `A["Build App"]`, `B{Ready?}`, or `Idle`.
/// Topic: native mermaid renderer
fn parse_mermaid_node_token(raw: &str) -> Option<MermaidNode> {
    let s = raw.trim().trim_end_matches(';').trim();
    if s.is_empty() {
        return None;
    }
    if s == "[*]" {
        return Some(MermaidNode {
            id: "START".into(),
            label: "Start / End".into(),
            is_decision: false,
        });
    }
    let pairs = [('[', ']'), ('(', ')'), ('{', '}')];
    for (open, close) in pairs {
        if let Some(oi) = s.find(open)
            && let Some(ci) = s.rfind(close)
            && ci > oi
        {
            let id = s[..oi].trim();
            let inner = s[oi + 1..ci]
                .trim()
                .trim_matches(|c| c == '"' || c == '\'' || c == '(' || c == ')' || c == '[' || c == ']');
            if !id.is_empty() {
                return Some(MermaidNode {
                    id: id.to_string(),
                    label: if inner.is_empty() {
                        id.to_string()
                    } else {
                        inner.to_string()
                    },
                    is_decision: open == '{',
                });
            }
        }
    }
    let id = s.split_whitespace().next()?;
    Some(MermaidNode {
        id: id.to_string(),
        label: id.to_string(),
        is_decision: false,
    })
}

/// Registers a node in insertion order, upgrading bare IDs when a labeled definition appears.
/// Topic: native mermaid renderer
fn upsert_mermaid_node(nodes: &mut Vec<MermaidNode>, cand: MermaidNode) {
    if let Some(existing) = nodes.iter_mut().find(|n| n.id == cand.id) {
        if existing.label == existing.id && cand.label != cand.id {
            existing.label = cand.label;
        }
        existing.is_decision |= cand.is_decision;
    } else {
        nodes.push(cand);
    }
}

/// Parses `flowchart`, `graph`, `sequenceDiagram`, `stateDiagram`, or `classDiagram` into a
/// compact pure-Rust IR (`MermaidDiagram`) in sub-millisecond time.
/// Topic: native mermaid renderer
pub fn parse_mermaid_diagram(src: &str) -> Option<MermaidDiagram> {
    let mut lines = src
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("%%"));
    let header = lines.next()?;
    let hlow = header.to_ascii_lowercase();
    let (kind, horizontal) = if hlow.starts_with("flowchart") || hlow.starts_with("graph") {
        let horiz = hlow.contains(" lr") || hlow.contains(" rl");
        (MermaidKind::Flowchart, horiz)
    } else if hlow.starts_with("sequencediagram") {
        (MermaidKind::Sequence, true)
    } else if hlow.starts_with("statediagram") {
        (MermaidKind::State, false)
    } else if hlow.starts_with("classdiagram") {
        (MermaidKind::Class, false)
    } else {
        return None;
    };

    let mut nodes: Vec<MermaidNode> = Vec::new();
    let mut edges: Vec<MermaidEdge> = Vec::new();
    let connectors = [
        ("-->>", true),
        ("->>", false),
        ("-.->", true),
        ("==>", false),
        ("<|--", false),
        ("-->", false),
        ("->", false),
        ("---", false),
    ];

    for line in lines {
        let llow = line.to_ascii_lowercase();
        if llow.starts_with("subgraph ")
            || llow == "end"
            || llow.starts_with("style ")
            || llow.starts_with("classdef ")
            || llow.starts_with("class ")
        {
            continue;
        }
        if kind == MermaidKind::Sequence
            && (llow.starts_with("participant ") || llow.starts_with("actor "))
        {
            let rest = line.split_once(' ').map(|(_, r)| r.trim()).unwrap_or("");
            if let Some((id, label)) = rest.split_once(" as ") {
                upsert_mermaid_node(
                    &mut nodes,
                    MermaidNode {
                        id: id.trim().into(),
                        label: label.trim().into(),
                        is_decision: false,
                    },
                );
            } else if !rest.is_empty() {
                upsert_mermaid_node(
                    &mut nodes,
                    MermaidNode {
                        id: rest.into(),
                        label: rest.into(),
                        is_decision: false,
                    },
                );
            }
            continue;
        }
        // Try edge connectors first.
        let mut matched_edge = false;
        for (conn, dashed) in connectors {
            if let Some((lhs, rhs_full)) = line.split_once(conn) {
                let mut edge_label: Option<String> = None;
                let mut rhs = rhs_full.trim();
                // Support `A -->|label| B` and `A -- label --> B` and `A->>B: msg`.
                if let Some(rest) = rhs.strip_prefix('|')
                    && let Some((lbl, after)) = rest.split_once('|')
                {
                    edge_label = Some(lbl.trim().to_string());
                    rhs = after.trim();
                } else if let Some((target, lbl)) = rhs.split_once(':') {
                    edge_label = Some(lbl.trim().to_string());
                    rhs = target.trim();
                }
                let lhs_clean = lhs.split("--").next().unwrap_or(lhs).trim();
                if let (Some(n1), Some(n2)) = (
                    parse_mermaid_node_token(lhs_clean),
                    parse_mermaid_node_token(rhs),
                ) {
                    let from = n1.id.clone();
                    let to = n2.id.clone();
                    upsert_mermaid_node(&mut nodes, n1);
                    upsert_mermaid_node(&mut nodes, n2);
                    edges.push(MermaidEdge {
                        from,
                        to,
                        label: edge_label.filter(|s| !s.is_empty()),
                        dashed,
                    });
                    matched_edge = true;
                    break;
                }
            }
        }
        if !matched_edge && let Some(node) = parse_mermaid_node_token(line) {
            upsert_mermaid_node(&mut nodes, node);
        }
    }

    if nodes.is_empty() {
        return None;
    }
    Some(MermaidDiagram {
        kind,
        horizontal,
        nodes,
        edges,
    })
}

/// Computes a deterministic Sugiyama layered layout for `diag` (Kahn topological layering with
/// insertion-order cycle breaking so cyclic diagrams produce identical positions every run).
/// Topic: native mermaid renderer
pub fn layout_mermaid_diagram(diag: &MermaidDiagram) -> MermaidLayout {
    let n = diag.nodes.len();
    let idx_by_id: HashMap<&str, usize> = diag
        .nodes
        .iter()
        .enumerate()
        .map(|(i, node)| (node.id.as_str(), i))
        .collect();
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut indeg: Vec<usize> = vec![0; n];
    for e in &diag.edges {
        if let (Some(&u), Some(&v)) = (idx_by_id.get(e.from.as_str()), idx_by_id.get(e.to.as_str()))
            && u != v
            && !adj[u].contains(&v)
        {
            adj[u].push(v);
            indeg[v] += 1;
        }
    }

    let mut layer_of: Vec<usize> = vec![0; n];
    let mut visited = vec![false; n];
    let mut queue: VecDeque<usize> = VecDeque::new();
    for (i, &deg) in indeg.iter().enumerate() {
        if deg == 0 {
            queue.push_back(i);
            visited[i] = true;
        }
    }
    let mut remaining = n;
    while remaining > 0 {
        if queue.is_empty() {
            // Deterministic cycle breaker: pick the earliest unvisited node in declaration order.
            if let Some(next) = (0..n).find(|&i| !visited[i]) {
                visited[next] = true;
                queue.push_back(next);
            } else {
                break;
            }
        }
        while let Some(u) = queue.pop_front() {
            remaining = remaining.saturating_sub(1);
            let next_layer = layer_of[u] + 1;
            for &v in &adj[u] {
                if !visited[v] {
                    layer_of[v] = layer_of[v].max(next_layer);
                }
                indeg[v] = indeg[v].saturating_sub(1);
                if indeg[v] == 0 && !visited[v] {
                    visited[v] = true;
                    queue.push_back(v);
                }
            }
        }
    }

    let mut grouped: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for (i, &l) in layer_of.iter().enumerate() {
        grouped.entry(l).or_default().push(i);
    }
    let layers: Vec<Vec<usize>> = grouped.into_values().collect();
    let mut node_layer = HashMap::with_capacity(n);
    for (li, members) in layers.iter().enumerate() {
        for &ni in members {
            node_layer.insert(diag.nodes[ni].id.clone(), li);
        }
    }
    MermaidLayout { layers, node_layer }
}

/// Renders a native pure-Rust Rune GPU Mermaid diagram card (flowchart, sequence, state, class)
/// directly inside Chat, Transcripts, Notes, or Docs with zero Chromium/Node overhead.
/// Topic: native mermaid renderer
pub fn mermaid_diagram_card(t: &WatchmanTheme, key: impl Into<String>, src: &str) -> El {
    let key_str = key.into();
    let Some(diag) = parse_mermaid_diagram(src) else {
        // Fallback plain-text card when Mermaid syntax is unparseable (uses Rune `padding`, not `p`).
        return el()
            .key(key_str)
            .w_full()
            .padding(10.0)
            .radius(dim::RADIUS_CARD)
            .fill(t.content.alpha(0.04))
            .border(t.hair, t.stroke)
            .child(
                // Use existing `typo::mono()` instead of non-existent `typo::mono_sm()`.
                text(src.trim().to_string())
                    .font(typo::mono())
                    .color(t.content_muted)
                    .wrap()
                    .selectable(true),
            );
    };
    let layout = layout_mermaid_diagram(&diag);
    let mut body = col().w_full().min_w(0.0).gap(8.0);

    // Header strip showing diagram kind + node/edge counts.
    body = body.child(
        row()
            .w_full()
            .center_y()
            .justify_between()
            .child(
                text(format!("Diagram · {}", diag.kind.label()))
                    .font(typo::badge())
                    .color(t.accent),
            )
            .child(
                text(format!("{} nodes · {} edges", diag.nodes.len(), diag.edges.len()))
                    .font(typo::badge())
                    .color(t.content_faint),
            ),
    );

    if diag.kind == MermaidKind::Sequence {
        // Render sequence actors row + directed message bars cleanly.
        let mut actors = row().w_full().gap(8.0);
        for node in &diag.nodes {
            actors = actors.child(
                el().px(10.0)
                    .py(5.0)
                    .radius(6.0)
                    .fill(t.accent.alpha(0.12))
                    .border(t.hair, t.accent.alpha(0.45))
                    .child(
                        text(node.label.clone())
                            .font(typo::small())
                            .color(t.content)
                            .selectable(true),
                    ),
            );
        }
        body = body.child(actors);
        for (ei, e) in diag.edges.iter().enumerate() {
            let arrow = if e.dashed { "┄┄▶" } else { "──▶" };
            let msg = e.label.as_deref().unwrap_or("");
            body = body.child(
                row()
                    .key(format!("{key_str}-seq-{ei}"))
                    .w_full()
                    .center_y()
                    .gap(6.0)
                    .px(8.0)
                    .py(4.0)
                    .radius(5.0)
                    .fill(t.content.alpha(0.03))
                    // Render sequence actor/arrow tokens with `typo::mono()`.
                    .child(text(e.from.clone()).font(typo::mono()).color(t.accent))
                    .child(text(arrow).font(typo::mono()).color(t.content_muted))
                    .child(text(e.to.clone()).font(typo::mono()).color(t.content))
                    .child(
                        text(msg.to_string())
                            .font(typo::small())
                            .color(t.content_secondary)
                            .wrap()
                            .selectable(true),
                    ),
            );
        }
    } else {
        // Layered Sugiyama node bands with vector connector stems between consecutive layers.
        for (li, members) in layout.layers.iter().enumerate() {
            let mut band = row().w_full().min_w(0.0).gap(8.0);
            for &ni in members {
                let node = &diag.nodes[ni];
                // Use theme `skill` amber tint for decision diamond nodes instead of nonexistent `warning`.
                let border_c = if node.is_decision {
                    t.skill.alpha(0.65)
                } else {
                    t.accent.alpha(0.42)
                };
                let fill_c = if node.is_decision {
                    t.skill.alpha(0.10)
                } else {
                    t.content.alpha(0.05)
                };
                band = band.child(
                    el().key(format!("{key_str}-n-{ni}"))
                        .px(10.0)
                        .py(6.0)
                        .radius(if node.is_decision { 12.0 } else { 7.0 })
                        .fill(fill_c)
                        .border(t.hair, border_c)
                        .child(
                            text(node.label.clone())
                                .font(typo::small())
                                .color(t.content)
                                .selectable(true),
                        ),
                );
            }
            body = body.child(band);
            if li + 1 < layout.layers.len() {
                let stem = Shape::new()
                    .stroke_with(
                        vec![[16.0, 0.0], [16.0, 14.0]],
                        false,
                        1.5,
                        LineCap::Round,
                        t.accent.alpha(0.55),
                    )
                    .stroke_with(
                        vec![[12.0, 10.0], [16.0, 15.0], [20.0, 10.0]],
                        false,
                        1.5,
                        LineCap::Round,
                        t.accent.alpha(0.75),
                    );
                let labels: Vec<String> = diag
                    .edges
                    .iter()
                    .filter(|e| {
                        layout.node_layer.get(&e.from).copied() == Some(li)
                            && e.label.as_deref().is_some_and(|l| !l.is_empty())
                    })
                    .filter_map(|e| e.label.clone())
                    .collect();
                let mut conn_row = row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(canvas(stem).size(32.0, 16.0).shrink_by(0.0));
                if !labels.is_empty() {
                    conn_row = conn_row.child(
                        text(labels.join(" · "))
                            .font(typo::badge())
                            .color(t.content_muted)
                            .truncate(),
                    );
                }
                body = body.child(conn_row);
            }
        }
    }

    // Wrap rendered diagram body with Rune `padding(12.0)`.
    el().key(key_str)
        .w_full()
        .min_w(0.0)
        .padding(12.0)
        .radius(dim::RADIUS_CARD)
        .fill(t.content.alpha(0.03))
        .border(t.hair, t.stroke)
        .child(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies `branched_tree` native Mermaid parser, Sugiyama layout, markdown splitting,
    /// and fallback rendering for unparseable diagram blocks.
    ///
    /// Topic: tests
    #[test]
    fn branched_tree_mermaid_parser_layout_and_fallback_card() {
        let src = "flowchart TD\n  A[Start] --> B{Gate}\n  B -->|pass| C[Ship]";
        let diag = parse_mermaid_diagram(src).expect("valid flowchart");
        assert_eq!(diag.kind, MermaidKind::Flowchart);
        let layout = layout_mermaid_diagram(&diag);
        assert!(layout.layers.len() >= 2);
        let segs = split_markdown_and_mermaid(&format!("Before\n```mermaid\n{src}\n```\nAfter"));
        assert_eq!(segs.len(), 3);
        let t = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
        let _ok = mermaid_diagram_card(&t, "m-ok", src);
        let _fallback = mermaid_diagram_card(&t, "m-bad", "not a diagram");
        assert!(parse_mermaid_diagram("not a diagram").is_none());
    }
}
