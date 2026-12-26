//! Memory › Graph — 1:1 port of `D:\Projects\watchman\src\features\memory\ui\GraphPage.tsx`.
//!
//! Includes:
//! - All 4 exact layout modes: `Star Map`, `Layered`, `3D Atlas` (`graph_3d.rs`), `Force`
//! - Semantic Kind Lens bar + Recency window (`All`, `24h`, `7d`, `30d`)
//! - Fuzzy `Find` popover palette, `Route` A→B shortest-path tracer + golden path banner
//! - `Diagnosis` drawer (Tarjan SCC cycles, open audit findings, top degree hotspots)
//! - Minimap + Zoom / Reset + Export graph JSON
//! - `DetailPanel` slide-over node inspector (Reach `Both`/`Upstream`/`Downstream`,
//!   `Route from here`, Audit findings `Copy fix`, Conversation messages & `Move to` project,
//!   and clickable connected neighbors).

#![forbid(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::f32::consts::TAU;

use rune::{Color, El, Phase, ScrollSpec, Shape, canvas, col, el, icon, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    GraphHealthSummary, GraphLayoutMode, GraphModel, ModelNode, Point2D, ReachDirection,
    ReachResult, RecencyWindow, RouteResult, analyze_graph_health, compute_force_layout,
    compute_layered_layout, compute_reach, compute_star_map_layout, current_unix_ms,
    filter_graph_model, find_shortest_path, finding_tab_of, graph_edge_key, pretty_space,
    search_graph_nodes, space_graph,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, NoticeKind, badge, button, glass_input, glass_popover, neu_outset,
    neu_raised, segment_button, segmented_tray,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::charts::{amber_color, circle_op, kind_color};
use super::graph_3d::{self, STAGE_H, STAGE_W};
use crate::state::WatchmanState;

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let sv = space_graph(&s.mem.raw_graph, &s.mem.graph_space);
    let now_sec = (current_unix_ms() / 1000) as i64;
    let filtered = filter_graph_model(
        &sv.model,
        &s.mem.graph_lens_kinds,
        s.mem.graph_recency,
        now_sec,
    );

    // Match open audit findings to File nodes by path leaf / suffix
    let mut issue_counts: HashMap<String, usize> = HashMap::new();
    let mut audit_node_ids: HashSet<String> = HashSet::new();
    for f in &s.mem.graph_audit_findings {
        if finding_tab_of(&f.status) == "solved" || f.file.is_empty() {
            continue;
        }
        let norm_f = f.file.replace('\\', "/").to_ascii_lowercase();
        for n in &filtered.nodes {
            if n.kind.eq_ignore_ascii_case("File") {
                let norm_t = n.title.replace('\\', "/").to_ascii_lowercase();
                if !norm_t.is_empty() && (norm_f.ends_with(&norm_t) || norm_t.ends_with(&norm_f)) {
                    *issue_counts.entry(n.id.clone()).or_insert(0) += 1;
                    audit_node_ids.insert(n.id.clone());
                }
            }
        }
    }

    let health = analyze_graph_health(&filtered, &issue_counts);
    let reach = s
        .mem
        .selected_graph_node
        .as_deref()
        .map(|id| compute_reach(&filtered, id, s.mem.reach_direction, 3));
    let route = match (&s.mem.route_source_id, &s.mem.route_target_id) {
        (Some(a), Some(b)) => find_shortest_path(&filtered, a, b),
        _ => None,
    };

    let active_space_label = if sv.active.is_empty() {
        "No space selected".to_string()
    } else {
        pretty_space(&sv.active)
    };

    let layout_tray = segmented_tray(
        t,
        vec![
            layout_btn(s, t, GraphLayoutMode::Star, "Star Map", "mem-layout-star"),
            layout_btn(s, t, GraphLayoutMode::Layered, "Layered", "mem-layout-layered"),
            layout_btn(s, t, GraphLayoutMode::Atlas3D, "3D Atlas", "mem-layout-3d"),
            layout_btn(s, t, GraphLayoutMode::Force, "Force", "mem-layout-force"),
        ],
    );

    let recency_tray = segmented_tray(
        t,
        vec![
            recency_btn(s, t, RecencyWindow::All, "All", "mem-rec-all"),
            recency_btn(s, t, RecencyWindow::H24, "24h", "mem-rec-24h"),
            recency_btn(s, t, RecencyWindow::D7, "7d", "mem-rec-7d"),
            recency_btn(s, t, RecencyWindow::D30, "30d", "mem-rec-30d"),
        ],
    );

    let diag_count = health.cycles.len() + audit_node_ids.len();
    let diag_label = if diag_count > 0 {
        format!("Diagnosis ({diag_count})")
    } else {
        "Diagnosis".to_string()
    };

    let export_space = active_space_label.clone();
    let export_nodes_count = filtered.nodes.len();
    let export_edges_count = filtered.edges.len();
    let raw_edge_meta: HashMap<(String, String), (String, f32)> = s
        .mem
        .raw_graph
        .edges
        .iter()
        .map(|e| ((e.from.clone(), e.to.clone()), (e.kind.clone(), e.weight)))
        .collect();
    let export_payload = serde_json::json!({
        "space": export_space,
        "nodes": filtered.nodes.iter().map(|n| serde_json::json!({
            "id": n.id,
            "label": n.title,
            "kind": n.kind,
            "weight": n.deg,
        })).collect::<Vec<_>>(),
        "edges": filtered.edges.iter().map(|e| {
            let (kind, weight) = raw_edge_meta
                .get(&(e.from.clone(), e.to.clone()))
                .or_else(|| raw_edge_meta.get(&(e.to.clone(), e.from.clone())))
                .cloned()
                .unwrap_or_else(|| ("relates".into(), 1.0));
            serde_json::json!({
                "source": e.from,
                "target": e.to,
                "kind": kind,
                "weight": weight,
            })
        }).collect::<Vec<_>>(),
    });
    let export_json = serde_json::to_string_pretty(&export_payload).unwrap_or_else(|_| "{}".into());

    // Fuzzy Find anchored popover mounted on Find button
    let find_hits = search_graph_nodes(&filtered.nodes, &s.mem.find_query.text, 10);
    let mut find_results = col()
        .w_full()
        .gap(3.0)
        .max_h(260.0)
        .scroll(ScrollSpec::default());
    for n in find_hits {
        let nid = n.id.clone();
        find_results = find_results.child(
            el().key(format!("find-hit-{}", n.id))
                .role("button")
                .w_full()
                .px(8.0)
                .py(6.0)
                .radius(6.0)
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    st.select_graph_node(Some(nid.clone()));
                    st.mem.find_open = false;
                })
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            row()
                                .center_y()
                                .gap(6.0)
                                .child(el().size(7.0, 7.0).radius(4.0).fill(kind_color(&n.kind)))
                                .child(text(n.title.clone()).font(typo::small()).color(t.content)),
                        )
                        .child(
                            text(format!("{} · deg {}", n.kind, n.deg))
                                .font(typo::small())
                                .color(t.content_muted),
                        ),
                ),
        );
    }

    let find_trigger = button(
        t,
        "mem-graph-find-btn",
        "Find",
        if s.mem.find_open {
            ButtonKind::Primary
        } else {
            ButtonKind::Secondary
        },
        ButtonSize::Sm,
        Some(&ic::SEARCH),
        None,
        Some("Fuzzy search nodes in this space"),
        |st: &mut WatchmanState| st.mem.find_open = !st.mem.find_open,
    );

    let find_control = glass_popover(
        "mem-graph-find-popover",
        t,
        kit,
        overlays,
        s.mem.find_open,
        Placement::BottomEnd,
        340.0,
        find_trigger,
        col()
            .w_full()
            .padding(10.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(text("Find node in space").font(typo::label()).color(t.content))
                    .child(button(
                        t,
                        "mem-find-close",
                        "",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::CLOSE),
                        None,
                        None,
                        |st: &mut WatchmanState| st.mem.find_open = false,
                    )),
            )
            .child(glass_input(
                t,
                kit,
                "mem-find-input",
                &s.mem.find_query,
                "Search title or kind…",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.mem.find_query,
            ))
            .child(find_results),
        |st: &mut WatchmanState| st.mem.find_open = false,
    );

    let toolbar = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .flex_wrap()
        .child(
            row()
                .center_y()
                .gap(8.0)
                .flex_wrap()
                .child(
                    text(format!(
                        "{active_space_label} · {} nodes · {} edges",
                        filtered.nodes.len(),
                        filtered.edges.len()
                    ))
                    .font(typo::label())
                    .color(t.content),
                )
                .child(layout_tray)
                .child(recency_tray),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .flex_wrap()
                .child(find_control)
                .child(button(
                    t,
                    "mem-graph-route-btn",
                    if s.mem.route_picking || s.mem.route_source_id.is_some() {
                        "Route (On)"
                    } else {
                        "Route"
                    },
                    if s.mem.route_picking || s.mem.route_source_id.is_some() {
                        ButtonKind::Primary
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Sm,
                    Some(&ic::GIT_COMPARE),
                    None,
                    Some("Trace shortest route between two nodes (A → B)"),
                    |st: &mut WatchmanState| {
                        if st.mem.route_picking || st.mem.route_source_id.is_some() {
                            st.mem.route_picking = false;
                            st.mem.route_source_id = None;
                            st.mem.route_target_id = None;
                        } else {
                            st.mem.route_picking = true;
                            st.mem.route_source_id = st.mem.selected_graph_node.clone();
                            st.mem.route_target_id = None;
                        }
                    },
                ))
                .child(button(
                    t,
                    "mem-graph-diag-btn",
                    diag_label,
                    if s.mem.diagnosis_open {
                        ButtonKind::Primary
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Sm,
                    Some(&ic::CIRCLE_ALERT),
                    None,
                    Some("Inspect Tarjan dependency cycles, audit findings, and degree hotspots"),
                    |st: &mut WatchmanState| st.mem.diagnosis_open = !st.mem.diagnosis_open,
                ))
                .child(button(
                    t,
                    "mem-graph-zoom-out",
                    "-",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    Some("Zoom out"),
                    |st: &mut WatchmanState| {
                        if st.mem.graph_layout == GraphLayoutMode::Atlas3D {
                            st.mem.atlas_zoom = (st.mem.atlas_zoom - 0.18).clamp(0.35, 3.0);
                        } else {
                            st.mem.graph_zoom = (st.mem.graph_zoom - 0.18).clamp(0.4, 3.0);
                        }
                    },
                ))
                .child(button(
                    t,
                    "mem-graph-zoom-in",
                    "+",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    Some("Zoom in"),
                    |st: &mut WatchmanState| {
                        if st.mem.graph_layout == GraphLayoutMode::Atlas3D {
                            st.mem.atlas_zoom = (st.mem.atlas_zoom + 0.18).clamp(0.35, 3.0);
                        } else {
                            st.mem.graph_zoom = (st.mem.graph_zoom + 0.18).clamp(0.4, 3.0);
                        }
                    },
                ))
                .child(button(
                    t,
                    "mem-graph-reset",
                    "Fit",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::ROTATE_CCW),
                    None,
                    Some("Reset pan, zoom, and 3D camera"),
                    |st: &mut WatchmanState| st.reset_graph_view(),
                ))
                .child(button(
                    t,
                    "mem-graph-export",
                    "Export",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::CLOUD_UPLOAD),
                    None,
                    Some("Copy graph JSON (nodes & edges) to clipboard"),
                    move |st: &mut WatchmanState| {
                        let _ = watchman_engine::write_clipboard_text(&export_json);
                        st.push_notice(
                            NoticeKind::Success,
                            "Graph exported",
                            Some(format!(
                                "Copied {export_space} ({export_nodes_count} nodes, {export_edges_count} edges)."
                            )),
                            Some("memory"),
                        );
                    },
                )),
        );

    // 2. Semantic Kind Lens chips
    let mut kind_counts: HashMap<String, usize> = HashMap::new();
    for n in &sv.model.nodes {
        let k = if n.kind.is_empty() {
            "Other".to_string()
        } else {
            n.kind.clone()
        };
        *kind_counts.entry(k).or_insert(0) += 1;
    }
    let mut kind_list: Vec<(String, usize)> = kind_counts.into_iter().collect();
    kind_list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let mut lens_bar = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .gap(6.0)
        .flex_wrap()
        .child(lens_chip(
            t,
            "mem-lens-all",
            "All",
            sv.model.nodes.len(),
            t.accent,
            s.mem.graph_lens_kinds.is_empty(),
            String::new(),
        ));
    for (k, cnt) in kind_list {
        let active = s.mem.graph_lens_kinds.iter().any(|x| x == &k);
        lens_bar = lens_bar.child(lens_chip(
            t,
            format!("mem-lens-{}", k.to_ascii_lowercase()),
            &k,
            cnt,
            kind_color(&k),
            active,
            k.clone(),
        ));
    }

    // 3. Optional Golden Route Banner
    let amber = amber_color();
    let route_banner = (s.mem.route_picking || s.mem.route_source_id.is_some()).then(|| {
        let mut inner = row()
            .w_full()
            .min_w(0.0)
            .px(12.0)
            .py(8.0)
            .center_y()
            .justify_between()
            .gap(8.0)
            .flex_wrap();
        if let Some(ref r) = route {
            let hops = r.node_ids.len().saturating_sub(1);
            let mut trail = row().center_y().gap(5.0).flex_wrap().child(badge(
                t,
                format!(
                    "{hops} hop{} · {}",
                    if hops == 1 { "" } else { "s" },
                    if r.directed { "directed" } else { "undirected" }
                ),
                amber,
            ));
            for (idx, nid) in r.node_ids.iter().enumerate() {
                let title = filtered
                    .nodes
                    .iter()
                    .find(|n| n.id == *nid)
                    .map(|n| n.title.clone())
                    .unwrap_or_else(|| nid.clone());
                let nid_click = nid.clone();
                if idx > 0 {
                    trail = trail.child(text("→").font(typo::small()).color(t.content_muted));
                }
                trail = trail.child(
                    el().key(format!("route-step-{idx}"))
                        .role("button")
                        .px(6.0)
                        .py(2.0)
                        .radius(4.0)
                        .hover(t.selection_subtle)
                        .on_press(move |st: &mut WatchmanState| {
                            st.select_graph_node(Some(nid_click.clone()));
                        })
                        .child(text(title).font(typo::small()).color(t.content)),
                );
            }
            inner = inner.child(trail);
        } else if s.mem.route_source_id.is_some() && s.mem.route_target_id.is_some() {
            inner = inner.child(
                text("No connecting path found between those two nodes.")
                    .font(typo::small())
                    .color(amber),
            );
        } else if let Some(ref src) = s.mem.route_source_id {
            let src_title = filtered
                .nodes
                .iter()
                .find(|n| n.id == *src)
                .map(|n| n.title.as_str())
                .unwrap_or(src.as_str());
            inner = inner.child(
                text(format!(
                    "Route from \"{src_title}\" → click any second node on the graph…"
                ))
                .font(typo::small())
                .color(amber),
            );
        } else {
            inner = inner.child(
                text("Route tracer active: click a start node, then click a destination node.")
                    .font(typo::small())
                    .color(amber),
            );
        }
        inner = inner.child(button(
            t,
            "mem-route-clear",
            "Clear",
            ButtonKind::Ghost,
            ButtonSize::Xs,
            Some(&ic::CLOSE),
            None,
            None,
            |st: &mut WatchmanState| {
                st.mem.route_picking = false;
                st.mem.route_source_id = None;
                st.mem.route_target_id = None;
            },
        ));
        neu_outset(inner, t, dim::RADIUS_CHIP)
    });

    // 4. Main Interactive Stage (3D Layer-Trunk Atlas OR 2D Star/Layered/Force)
    let stage_inner = if filtered.nodes.is_empty() {
        el().w(STAGE_W).h(STAGE_H).center().child(
            col()
                .items_center()
                .gap(8.0)
                .child(icon(&ic::SHARE, 26.0).color(t.content_muted))
                .child(
                    text(if s.mem.graph_loading {
                        "Loading knowledge graph from inmem…"
                    } else {
                        "No memories in this space match the active filter."
                    })
                    .font(typo::small())
                    .color(t.content_muted),
                ),
        )
    } else if s.mem.graph_layout == GraphLayoutMode::Atlas3D {
        graph_3d::view(
            s,
            t,
            &filtered,
            &health,
            reach.as_ref(),
            route.as_ref(),
            &audit_node_ids,
        )
    } else {
        graph_2d_stage(
            s,
            t,
            &filtered,
            &health,
            reach.as_ref(),
            route.as_ref(),
            &audit_node_ids,
        )
    };

    let stage_card = el().key("mem-graph-stage").grow(1.0).min_w(0.0).child(neu_raised(
        el().w_full().min_w(0.0).clip_rounded(dim::RADIUS_CARD).child(stage_inner),
        t,
        dim::RADIUS_CARD,
    ));

    // 5. Optional Slide-Over Diagnosis Drawer OR Node Inspector Drawer
    let right_drawer = if let Some(ref sel_id) = s.mem.selected_graph_node {
        filtered
            .nodes
            .iter()
            .find(|n| n.id == *sel_id)
            .map(|node| {
                node_inspector_drawer(
                    s,
                    t,
                    node,
                    &filtered,
                    &health,
                    reach.as_ref(),
                    &sv.spaces,
                )
            })
    } else if s.mem.diagnosis_open {
        Some(diagnosis_drawer(t, &filtered, &health, audit_node_ids.len()))
    } else {
        None
    };

    col()
        .key("mem-graph")
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .padding(16.0)
        .gap(10.0)
        .child(toolbar)
        .child(lens_bar)
        .children(route_banner)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .w_full()
                .gap(12.0)
                .child(stage_card)
                .children(right_drawer),
        )
}

fn layout_btn(
    s: &WatchmanState,
    t: &WatchmanTheme,
    mode: GraphLayoutMode,
    label: &'static str,
    key: &'static str,
) -> El {
    segment_button(
        t,
        key,
        label,
        s.mem.graph_layout == mode,
        move |st: &mut WatchmanState, _| {
            st.mem.graph_layout = mode;
        },
    )
}

fn recency_btn(
    s: &WatchmanState,
    t: &WatchmanTheme,
    win: RecencyWindow,
    label: &'static str,
    key: &'static str,
) -> El {
    segment_button(
        t,
        key,
        label,
        s.mem.graph_recency == win,
        move |st: &mut WatchmanState, _| {
            st.mem.graph_recency = win;
        },
    )
}

fn lens_chip(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: &str,
    count: usize,
    dot: Color,
    active: bool,
    kind_toggle: String,
) -> El {
    let inner = row()
        .px(8.0)
        .py(4.0)
        .center_y()
        .gap(5.0)
        .child(el().size(7.0, 7.0).radius(4.0).fill(dot))
        .child(
            text(label.to_string())
                .font(typo::small())
                .color(if active { t.content } else { t.content_secondary }),
        )
        .child(text(count.to_string()).font(typo::small()).color(t.content_muted));
    let chip = if active {
        neu_raised(inner, t, 6.0)
    } else {
        neu_outset(inner, t, 6.0)
    };
    el().key(key.into())
        .role("button")
        .on_press(move |st: &mut WatchmanState| st.toggle_graph_lens_kind(&kind_toggle))
        .child(chip)
}

#[allow(clippy::too_many_arguments)]
fn graph_2d_stage(
    s: &WatchmanState,
    t: &WatchmanTheme,
    model: &GraphModel,
    health: &GraphHealthSummary,
    reach: Option<&ReachResult>,
    route: Option<&RouteResult>,
    audit_node_ids: &HashSet<String>,
) -> El {
    let star_layout = if s.mem.graph_layout == GraphLayoutMode::Star {
        Some(compute_star_map_layout(model, STAGE_W, STAGE_H))
    } else {
        None
    };
    let positions: HashMap<String, Point2D> = match s.mem.graph_layout {
        GraphLayoutMode::Star => star_layout
            .as_ref()
            .map(|l| l.positions.clone())
            .unwrap_or_default(),
        GraphLayoutMode::Layered => compute_layered_layout(model, STAGE_W, STAGE_H),
        GraphLayoutMode::Force | GraphLayoutMode::Atlas3D => {
            compute_force_layout(model, STAGE_W, STAGE_H)
        }
    };

    let zoom = s.mem.graph_zoom.clamp(0.4, 3.0);
    let pan_x = s.mem.graph_pan_x;
    let pan_y = s.mem.graph_pan_y;
    let to_screen = |p: Point2D| -> (f32, f32) {
        (
            STAGE_W * 0.5 + (p.x - STAGE_W * 0.5) * zoom + pan_x,
            STAGE_H * 0.5 + (p.y - STAGE_H * 0.5) * zoom + pan_y,
        )
    };

    let selected_id = s.mem.selected_graph_node.as_deref();
    let hovered_id = s.mem.hovered_graph_node.as_deref();
    let focus_active = selected_id.is_some() || route.is_some();
    let route_nodes: HashSet<&str> = route
        .map(|r| r.node_ids.iter().map(String::as_str).collect())
        .unwrap_or_default();

    let mut shape = Shape::new();
    let amber = amber_color();
    let sky = Color::srgb_u8(0x70, 0xA5, 0xFF);
    let red = Color::srgb_u8(0xEF, 0x44, 0x44);

    let mut sector_labels: Vec<El> = Vec::new();
    if let Some(ref star) = star_layout {
        let (cx, cy) = to_screen(Point2D {
            x: STAGE_W * 0.5,
            y: STAGE_H * 0.5,
        });
        let max_r = star.outer_radius.max(120.0) * zoom;
        for frac in [0.35_f32, 0.68, 1.0] {
            let rr = max_r * frac;
            let ring: Vec<[f32; 2]> = (0..=48)
                .map(|i| {
                    let a = (i as f32 / 48.0) * TAU;
                    [cx + a.cos() * rr, cy + a.sin() * rr]
                })
                .collect();
            shape = shape.stroke(ring, 1.0, t.content.alpha(0.07));
        }
        // Colored outer sector arcs & sector titles (`graphScene.ts:651-676`)
        let total_sec_nodes: usize = star.sectors.iter().map(|s| s.count).sum::<usize>().max(1);
        for (si, sec) in star.sectors.iter().enumerate() {
            let arc_r = max_r + 12.0 * zoom;
            let half_span = ((sec.count as f32 / total_sec_nodes as f32) * TAU * 0.44).clamp(0.10, TAU * 0.45);
            let start_a = sec.mid_angle - half_span;
            let end_a = sec.mid_angle + half_span;
            let steps = 18usize;
            let arc: Vec<[f32; 2]> = (0..=steps)
                .map(|i| {
                    let a = start_a + (end_a - start_a) * (i as f32 / steps as f32);
                    [cx + a.cos() * arc_r, cy + a.sin() * arc_r]
                })
                .collect();
            let scol = kind_color(&sec.kind);
            shape = shape.stroke(arc, 2.5, scol.alpha(0.45));
            let lbl_r = max_r + 24.0 * zoom;
            let lx = (cx + sec.mid_angle.cos() * lbl_r - 36.0).clamp(8.0, STAGE_W - 110.0);
            let ly = (cy + sec.mid_angle.sin() * lbl_r - 7.0).clamp(8.0, STAGE_H - 24.0);
            sector_labels.push(
                el().key(format!("star-sec-{si}"))
                    .absolute(lx, ly)
                    .child(
                        text(format!("{} ({})", sec.label, sec.count))
                            .font(typo::badge())
                            .color(scol.alpha(0.78)),
                    ),
            );
        }
    }

    let (star_cx, star_cy) = to_screen(Point2D {
        x: STAGE_W * 0.5,
        y: STAGE_H * 0.5,
    });
    for e in &model.edges {
        let (Some(&pa), Some(&pb)) = (positions.get(&e.from), positions.get(&e.to)) else {
            continue;
        };
        let (ax, ay) = to_screen(pa);
        let (bx, by) = to_screen(pb);
        let ek = graph_edge_key(&e.from, &e.to);
        let on_route = route.is_some_and(|r| r.edge_keys.contains(&ek));
        let on_reach = reach.is_some_and(|r| r.edge_keys.contains(&ek));
        let (color, width) = if on_route {
            (amber, 2.8)
        } else if on_reach {
            (sky.alpha(0.75), 1.6)
        } else if focus_active {
            (t.content.alpha(0.06), 0.8)
        } else {
            (t.content.alpha(0.20), 1.05)
        };
        // Star Map: bundled chords pulled toward ring center (`graphScene.ts:568`); else soft curve
        let (mx, my) = if star_layout.is_some() {
            (
                (ax + bx) * 0.5 * 0.36 + star_cx * 0.64,
                (ay + by) * 0.5 * 0.36 + star_cy * 0.64,
            )
        } else {
            let dx = bx - ax;
            let dy = by - ay;
            ((ax + bx) * 0.5 - dy * 0.08, (ay + by) * 0.5 + dx * 0.08)
        };
        let pts: Vec<[f32; 2]> = (0..=10)
            .map(|i| {
                let u = i as f32 / 10.0;
                let inv = 1.0 - u;
                [
                    inv * inv * ax + 2.0 * inv * u * mx + u * u * bx,
                    inv * inv * ay + 2.0 * inv * u * my + u * u * by,
                ]
            })
            .collect();
        shape = shape.stroke(pts, width, color);
    }

    let mut node_overlays: Vec<El> = Vec::new();
    let mut placed_labels: Vec<(f32, f32, f32, f32)> = Vec::new();
    for (idx, n) in model.nodes.iter().enumerate() {
        let Some(&pt) = positions.get(&n.id) else {
            continue;
        };
        let (sx, sy) = to_screen(pt);
        let r = ((4.6 + (n.deg as f32).sqrt() * 1.8).min(15.0) * zoom.sqrt()).clamp(4.0, 20.0);
        let is_selected = selected_id == Some(n.id.as_str());
        let is_hovered = hovered_id == Some(n.id.as_str());
        let on_route = route_nodes.contains(n.id.as_str());
        let on_reach = reach.is_some_and(|rc| rc.hops.contains_key(&n.id));
        let in_cycle = health.metrics_by_id.get(&n.id).is_some_and(|m| m.in_cycle);
        let has_issue = audit_node_ids.contains(&n.id);
        let is_lit = !focus_active || is_selected || is_hovered || on_route || on_reach;
        let alpha = if is_lit { 0.94 } else { 0.18 };

        let c = kind_color(&n.kind);
        if is_selected || on_route || is_hovered {
            let hc = if on_route { amber } else { c };
            shape = circle_op(shape, sx, sy, r + 6.0, hc.alpha(0.26));
        }
        if is_selected || on_route {
            let ring_c = if on_route { amber } else { Color::WHITE };
            let sel_ring: Vec<[f32; 2]> = (0..=20)
                .map(|i| {
                    let a = (i as f32 / 20.0) * TAU;
                    [sx + a.cos() * (r + 2.2), sy + a.sin() * (r + 2.2)]
                })
                .collect();
            shape = shape.stroke(sel_ring, 1.8, ring_c);
        }
        if in_cycle && is_lit {
            let cyc: Vec<[f32; 2]> = (0..=18)
                .map(|i| {
                    let a = (i as f32 / 18.0) * TAU;
                    [sx + a.cos() * (r + 3.5), sy + a.sin() * (r + 3.5)]
                })
                .collect();
            shape = shape.stroke(cyc, 1.5, amber.alpha(0.85));
        }
        if has_issue && is_lit {
            let iss: Vec<[f32; 2]> = (0..=18)
                .map(|i| {
                    let a = (i as f32 / 18.0) * TAU;
                    [sx + a.cos() * (r + 5.0), sy + a.sin() * (r + 5.0)]
                })
                .collect();
            shape = shape.stroke(iss, 1.5, red.alpha(0.9));
        }
        shape = circle_op(shape, sx, sy, r, c.alpha(alpha));
        shape = circle_op(
            shape,
            sx - r * 0.25,
            sy - r * 0.25,
            (r * 0.35).max(1.2),
            Color::WHITE.alpha(0.32 * alpha),
        );

        if sx > -20.0 && sx < STAGE_W + 20.0 && sy > -20.0 && sy < STAGE_H + 20.0 {
            let nid = n.id.clone();
            let nid_hover = n.id.clone();
            let hit_d = (r * 2.0 + 14.0).max(24.0);
            node_overlays.push(
                el().key(format!("mem-graph-node-{idx}"))
                    .role("button")
                    .label(n.title.clone())
                    .help(format!("{} ({}) — click to inspect", n.title, n.kind))
                    .absolute(sx - hit_d * 0.5, sy - hit_d * 0.5)
                    .size(hit_d, hit_d)
                    .on_hover_change(move |st: &mut WatchmanState, inside, _| {
                        if inside {
                            st.mem.hovered_graph_node = Some(nid_hover.clone());
                        } else if st.mem.hovered_graph_node.as_deref() == Some(nid_hover.as_str()) {
                            st.mem.hovered_graph_node = None;
                        }
                    })
                    .on_press(move |st: &mut WatchmanState| {
                        st.select_graph_node(Some(nid.clone()));
                    }),
            );
            // Exact `graphScene.ts:783-806` clean label policy:
            // Always show for selected/hovered/route; show ambient hub labels ONLY when uncrowded
            // (collision-checked) and WITHOUT heavy permanent dark boxes over every dot!
            let priority = is_selected || is_hovered || on_route;
            let ambient = is_lit && (focus_active || n.deg >= 4) && zoom > 0.55;
            if priority || ambient {
                let max_ch = if priority { 30 } else { 20 };
                let short = if n.title.chars().count() > max_ch {
                    format!("{}…", n.title.chars().take(max_ch - 1).collect::<String>())
                } else {
                    n.title.clone()
                };
                let est_w = (short.chars().count() as f32 * 6.4 + 8.0).min(190.0);
                let est_h = 16.0_f32;
                let lx = if sx + r + 6.0 + est_w > STAGE_W - 8.0 {
                    (sx - r - 6.0 - est_w).max(6.0)
                } else {
                    (sx + r + 6.0).max(6.0)
                };
                let ly = (sy - est_h * 0.5).clamp(6.0, STAGE_H - est_h - 6.0);
                let collides = !priority
                    && placed_labels.iter().any(|&(x0, y0, x1, y1)| {
                        lx < x1 && lx + est_w > x0 && ly < y1 && ly + est_h > y0
                    });
                if !collides {
                    placed_labels.push((lx, ly, lx + est_w, ly + est_h));
                    let lbl_el = el()
                        .key(format!("mem-graph-lbl-{idx}"))
                        .absolute(lx, ly)
                        .px(4.0)
                        .py(1.0)
                        .radius(4.0)
                        .fill(if priority {
                            t.menu_bg.alpha(0.88)
                        } else {
                            t.canvas_bg.alpha(0.55)
                        })
                        .child(
                            text(short)
                                .font(typo::small())
                                .color(if priority { t.content } else { t.content_secondary }),
                        );
                    node_overlays.push(lbl_el);
                }
            }
        }
    }

    let mm_w = 116.0_f32;
    let mm_h = 74.0_f32;
    let mut mm_shape = Shape::new();
    for n in &model.nodes {
        if let Some(&pt) = positions.get(&n.id) {
            let mx = (pt.x / STAGE_W).clamp(0.05, 0.95) * mm_w;
            let my = (pt.y / STAGE_H).clamp(0.08, 0.92) * mm_h;
            mm_shape = circle_op(mm_shape, mx, my, 1.8, kind_color(&n.kind).alpha(0.85));
        }
    }
    // Bottom-left radar minimap (`pin(left, top, right, bottom)`)
    let minimap = el()
        .pin(Some(12.0), None, None, Some(12.0))
        .child(neu_outset(
            el().size(mm_w, mm_h).child(canvas(mm_shape).size(mm_w, mm_h)),
            t,
            dim::RADIUS_CHIP,
        ));

    let mut stage = el()
        .w(STAGE_W)
        .h(STAGE_H)
        .clip_rounded(dim::RADIUS_CARD)
        .on_drag(|st: &mut WatchmanState, drag, _| match drag.phase {
            Phase::Down => {
                st.mem.graph_dragging_2d = true;
                st.mem.graph_drag_last_x = drag.x;
                st.mem.graph_drag_last_y = drag.y;
            }
            Phase::Move => {
                if st.mem.graph_dragging_2d {
                    st.mem.graph_pan_x += drag.x - st.mem.graph_drag_last_x;
                    st.mem.graph_pan_y += drag.y - st.mem.graph_drag_last_y;
                    st.mem.graph_drag_last_x = drag.x;
                    st.mem.graph_drag_last_y = drag.y;
                }
            }
            Phase::Up => {
                st.mem.graph_dragging_2d = false;
            }
        })
        .child(canvas(shape).size(STAGE_W, STAGE_H));

    for sl in sector_labels {
        stage = stage.child(sl);
    }
    for ov in node_overlays {
        stage = stage.child(ov);
    }
    stage.child(minimap)
}

fn diagnosis_drawer(
    t: &WatchmanTheme,
    model: &GraphModel,
    health: &GraphHealthSummary,
    issue_node_count: usize,
) -> El {
    let amber = amber_color();
    let title_of = |id: &str| -> String {
        model
            .nodes
            .iter()
            .find(|n| n.id == id)
            .map(|n| n.title.clone())
            .unwrap_or_else(|| id.to_string())
    };

    let mut cycles_col = col().w_full().gap(6.0);
    if health.cycles.is_empty() {
        cycles_col = cycles_col.child(
            text("No dependency cycles detected.")
                .font(typo::small())
                .color(t.content_muted),
        );
    } else {
        for (ci, cyc) in health.cycles.iter().take(6).enumerate() {
            let names: Vec<String> = cyc.iter().map(|id| title_of(id)).collect();
            let first_id = cyc.first().cloned().unwrap_or_default();
            cycles_col = cycles_col.child(
                el().key(format!("diag-cyc-{ci}"))
                    .role("button")
                    .w_full()
                    .on_press(move |st: &mut WatchmanState| {
                        st.select_graph_node(Some(first_id.clone()));
                    })
                    .child(neu_outset(
                        col()
                            .w_full()
                            .px(8.0)
                            .py(6.0)
                            .gap(2.0)
                            .child(
                                text(format!("Cycle #{} ({} nodes)", ci + 1, cyc.len()))
                                    .font(typo::small())
                                    .color(amber),
                            )
                            .child(
                                text(names.join(" ↔ "))
                                    .font(typo::small())
                                    .color(t.content_secondary)
                                    .wrap(),
                            ),
                        t,
                        6.0,
                    )),
            );
        }
    }

    let mut hotspots_col = col().w_full().gap(4.0);
    for (hi, h) in health.hotspots.iter().take(8).enumerate() {
        let hid = h.id.clone();
        hotspots_col = hotspots_col.child(
            el().key(format!("diag-hot-{hi}"))
                .role("button")
                .w_full()
                .px(8.0)
                .py(5.0)
                .radius(6.0)
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    st.select_graph_node(Some(hid.clone()));
                })
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(6.0)
                        .child(text(h.title.clone()).font(typo::small()).color(t.content))
                        .child(
                            text(format!("deg {}", h.fan_in + h.fan_out))
                                .font(typo::small())
                                .color(t.content_muted),
                        ),
                ),
        );
    }

    el().w(290.0).shrink_by(0.0).h_full().child(neu_raised(
        col()
            .w_full()
            .h_full()
            .padding(14.0)
            .gap(12.0)
            .scroll(ScrollSpec::default())
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(text("Graph Diagnosis").font(typo::label()).color(t.content))
                    .child(button(
                        t,
                        "diag-close",
                        "",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::CLOSE),
                        None,
                        None,
                        |st: &mut WatchmanState| st.mem.diagnosis_open = false,
                    )),
            )
            .child(
                row()
                    .w_full()
                    .gap(6.0)
                    .child(badge(
                        t,
                        format!("{} cycles", health.cycles.len()),
                        if health.cycles.is_empty() { t.sage } else { amber },
                    ))
                    .child(badge(
                        t,
                        format!("{issue_node_count} audit issues"),
                        if issue_node_count == 0 {
                            t.sage
                        } else {
                            t.danger
                        },
                    )),
            )
            .child(
                text("Dependency Cycles (Tarjan SCC)")
                    .font(typo::small())
                    .color(t.content),
            )
            .child(cycles_col)
            .child(text("Top Degree Hotspots").font(typo::small()).color(t.content))
            .child(hotspots_col),
        t,
        dim::RADIUS_CARD,
    ))
}

#[allow(clippy::too_many_arguments)]
fn node_inspector_drawer(
    s: &WatchmanState,
    t: &WatchmanTheme,
    node: &ModelNode,
    model: &GraphModel,
    health: &GraphHealthSummary,
    reach: Option<&ReachResult>,
    spaces: &[watchman_engine::SpaceSummary],
) -> El {
    let metrics = health.metrics_by_id.get(&node.id);
    let in_deg = metrics.map(|m| m.fan_in).unwrap_or(0);
    let out_deg = metrics.map(|m| m.fan_out).unwrap_or(0);
    let in_cycle = metrics.is_some_and(|m| m.in_cycle);
    let reach_cnt = reach.map(|r| r.hops.len().saturating_sub(1)).unwrap_or(0);

    let nid_for_route = node.id.clone();

    let reach_tray = segmented_tray(
        t,
        vec![
            segment_button(
                t,
                "reach-both",
                "Both",
                s.mem.reach_direction == ReachDirection::Both,
                |st: &mut WatchmanState, _| st.mem.reach_direction = ReachDirection::Both,
            ),
            segment_button(
                t,
                "reach-up",
                "Upstream",
                s.mem.reach_direction == ReachDirection::Upstream,
                |st: &mut WatchmanState, _| st.mem.reach_direction = ReachDirection::Upstream,
            ),
            segment_button(
                t,
                "reach-down",
                "Downstream",
                s.mem.reach_direction == ReachDirection::Downstream,
                |st: &mut WatchmanState, _| st.mem.reach_direction = ReachDirection::Downstream,
            ),
        ],
    );

    let mut neighbor_ids: Vec<String> = Vec::new();
    for e in &model.edges {
        if e.from == node.id && !neighbor_ids.contains(&e.to) {
            neighbor_ids.push(e.to.clone());
        } else if e.to == node.id && !neighbor_ids.contains(&e.from) {
            neighbor_ids.push(e.from.clone());
        }
    }
    let mut neighbors_col = col().w_full().gap(3.0);
    for (ni, nb_id) in neighbor_ids.iter().take(12).enumerate() {
        if let Some(nb) = model.nodes.iter().find(|x| x.id == *nb_id) {
            let click_id = nb.id.clone();
            neighbors_col = neighbors_col.child(
                el().key(format!("insp-nb-{ni}"))
                    .role("button")
                    .w_full()
                    .px(8.0)
                    .py(5.0)
                    .radius(6.0)
                    .hover(t.selection_subtle)
                    .on_press(move |st: &mut WatchmanState| {
                        st.select_graph_node(Some(click_id.clone()));
                    })
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .gap(6.0)
                            .child(el().size(6.0, 6.0).radius(3.0).fill(kind_color(&nb.kind)))
                            .child(text(nb.title.clone()).font(typo::small()).color(t.content)),
                    ),
            );
        }
    }

    let norm_title = node.title.replace('\\', "/").to_ascii_lowercase();
    let matching_findings: Vec<_> =
        if node.kind.eq_ignore_ascii_case("File") && !norm_title.is_empty() {
            s.mem
                .graph_audit_findings
                .iter()
                .filter(|f| {
                    finding_tab_of(&f.status) != "solved" && {
                        let nf = f.file.replace('\\', "/").to_ascii_lowercase();
                        !nf.is_empty() && (nf.ends_with(&norm_title) || norm_title.ends_with(&nf))
                    }
                })
                .collect()
        } else {
            Vec::new()
        };

    let mut content = col()
        .w_full()
        .h_full()
        .padding(14.0)
        .gap(10.0)
        .scroll(ScrollSpec::default())
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(badge(t, node.kind.clone(), kind_color(&node.kind)))
                .child(button(
                    t,
                    "insp-close",
                    "",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(&ic::CLOSE),
                    None,
                    None,
                    |st: &mut WatchmanState| st.select_graph_node(None),
                )),
        )
        .child(
            text(node.title.clone())
                .font(typo::label())
                .color(t.content)
                .wrap(),
        )
        .child(
            row()
                .w_full()
                .gap(6.0)
                .flex_wrap()
                .child(badge(t, format!("in {in_deg} · out {out_deg}"), t.content_secondary))
                .child(badge(t, format!("reach {reach_cnt}"), t.accent))
                .children(in_cycle.then(|| badge(t, "IN CYCLE", amber_color()))),
        )
        .child(reach_tray)
        .child(button(
            t,
            "insp-route-from",
            "Route from here",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::GIT_COMPARE),
            None,
            Some("Trace shortest route starting from this node"),
            move |st: &mut WatchmanState| {
                st.mem.route_source_id = Some(nid_for_route.clone());
                st.mem.route_target_id = None;
                st.mem.route_picking = true;
            },
        ));

    if !matching_findings.is_empty() {
        let mut f_col = col().w_full().gap(6.0);
        for (fi, f) in matching_findings.iter().take(4).enumerate() {
            let heading = if f.symbol.is_empty() {
                f.category.clone()
            } else {
                format!("{} · {}", f.category, f.symbol)
            };
            let detail = f
                .rounds
                .last()
                .map(|r| r.text.clone())
                .unwrap_or_else(|| format!("Severity {} in {}", f.severity, f.file));
            let fix_prompt = format!("Fix {heading} in {}: {detail}", f.file);
            f_col = f_col.child(neu_outset(
                col()
                    .w_full()
                    .padding(8.0)
                    .gap(4.0)
                    .child(text(heading).font(typo::small()).color(t.danger))
                    .child(
                        text(detail)
                            .font(typo::small())
                            .color(t.content_secondary)
                            .wrap(),
                    )
                    .child(button(
                        t,
                        format!("insp-copy-fix-{fi}"),
                        "Copy fix",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::COPY),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            let _ = watchman_engine::write_clipboard_text(&fix_prompt);
                            st.push_notice(
                                NoticeKind::Success,
                                "Copied fix prompt",
                                None,
                                Some("memory"),
                            );
                        },
                    )),
                t,
                6.0,
            ));
        }
        content = content
            .child(
                text(format!("Audit findings ({})", matching_findings.len()))
                    .font(typo::small())
                    .color(t.danger),
            )
            .child(f_col);
    }

    if node.kind.eq_ignore_ascii_case("Conversation") {
        let move_targets: Vec<String> = spaces
            .iter()
            .filter(|sp| sp.name != node.proj)
            .map(|sp| pretty_space(&sp.name))
            .collect();
        let node_id_move = node.id.clone();

        content = content.child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(text("Conversation").font(typo::small()).color(t.content))
                .children((!move_targets.is_empty()).then(|| {
                    button(
                        t,
                        "insp-move-toggle",
                        if s.mem.graph_move_busy {
                            "Moving…"
                        } else {
                            "Move to…"
                        },
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::FOLDER_OPEN),
                        None,
                        Some("Refile this conversation to another project"),
                        |st: &mut WatchmanState| {
                            st.mem.graph_move_menu_open = !st.mem.graph_move_menu_open;
                        },
                    )
                })),
        );

        if s.mem.graph_move_menu_open {
            let mut mlist = col().w_full().gap(3.0);
            for (mi, proj_name) in move_targets.into_iter().take(8).enumerate() {
                let nid_c = node_id_move.clone();
                let pname = proj_name.clone();
                mlist = mlist.child(
                    el().key(format!("insp-move-dest-{mi}"))
                        .role("button")
                        .w_full()
                        .px(8.0)
                        .py(5.0)
                        .radius(6.0)
                        .hover(t.selection_subtle)
                        .on_press(move |st: &mut WatchmanState| {
                            st.move_graph_conversation_to(nid_c.clone(), pname.clone());
                        })
                        .child(text(proj_name).font(typo::small()).color(t.content)),
                );
            }
            content = content.child(neu_outset(el().padding(6.0).child(mlist), t, 6.0));
        }

        if let Some(ref st_msg) = s.mem.graph_move_status {
            content = content.child(text(st_msg.clone()).font(typo::small()).color(t.content_muted));
        }

        if s.mem.graph_conv_loading {
            content = content.child(
                text("Loading messages…")
                    .font(typo::small())
                    .color(t.content_muted),
            );
        } else if !s.mem.graph_conv_messages.is_empty() {
            let mut mcol = col().w_full().gap(6.0);
            for m in s.mem.graph_conv_messages.iter().take(6) {
                let snippet = if m.content.chars().count() > 180 {
                    format!("{}…", m.content.chars().take(180).collect::<String>())
                } else {
                    m.content.clone()
                };
                mcol = mcol.child(neu_outset(
                    col()
                        .w_full()
                        .padding(8.0)
                        .gap(3.0)
                        .child(text(m.role.clone()).font(typo::small()).color(t.content_muted))
                        .child(text(snippet).font(typo::small()).color(t.content_secondary).wrap()),
                    t,
                    6.0,
                ));
            }
            content = content.child(mcol);
        }
    }

    content = content
        .child(
            text(format!("Connected ({})", neighbor_ids.len()))
                .font(typo::small())
                .color(t.content),
        )
        .child(neighbors_col);

    el().w(300.0)
        .shrink_by(0.0)
        .h_full()
        .child(neu_raised(content, t, dim::RADIUS_CARD))
}
