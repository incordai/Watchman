//! 10-Mode Pure-Rust GPU Interactive Diagram renderer (`InteractiveDiagram.tsx` 1:1).
//! Renders `DiagramIr` nodes and edges on Rune `canvas()` with live search, click-to-reach
//! (Both / Upstream / Downstream), shortest-path Route tracing (`A -> B`), PR Delta filtering,
//! and 1-click standalone SVG export.

#![forbid(unsafe_code)]

use std::collections::HashSet;

use rune::{Color, El, LineCap, Shape, canvas, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{DiagramIr, diagram_reach, diagram_route, layout_diagram_ir};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_input, neu_inset, neu_raised,
};
use watchman_theme::{WatchmanTheme, dim, srgb, typo};

use crate::state::WatchmanState;

fn status_color(status: &str, t: &WatchmanTheme) -> Color {
    match status.to_ascii_lowercase().as_str() {
        "added" | "new" => t.sage,
        "modified" | "changed" | "updated" => t.accent,
        "removed" | "deleted" => t.danger,
        _ => t.stroke_strong,
    }
}

pub fn view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    diagram: &DiagramIr,
    diagram_idx: usize,
) -> El {
    let lay = layout_diagram_ir(diagram);
    let q = s.mem.diagram_query.text.trim().to_ascii_lowercase();
    let selected = s.mem.diagram_selected_node.as_deref();
    let route_mode = s.mem.diagram_route_mode;
    let delta_only = s.mem.diagram_delta_only;

    // Compute active highlight sets (either shortest route A -> B or reach set)
    let route_res = match (
        route_mode,
        s.mem.diagram_route_src.as_deref(),
        s.mem.diagram_route_dst.as_deref(),
    ) {
        (true, Some(src), Some(dst)) => diagram_route(diagram, src, dst),
        _ => None,
    };

    let (active_nodes, active_edges): (Option<HashSet<String>>, Option<HashSet<usize>>) =
        if let Some((ref path, ref edges)) = route_res {
            (Some(path.iter().cloned().collect()), Some(edges.clone()))
        } else if let Some(sel) = selected {
            let (ns, es) = diagram_reach(diagram, sel, s.mem.diagram_reach_dir);
            (Some(ns), Some(es))
        } else {
            (None, None)
        };

    // Draw edges onto GPU canvas
    let mut shape = Shape::new();
    let mut by_id = std::collections::HashMap::new();
    for p in &lay.nodes {
        by_id.insert(p.node.id.as_str(), p);
    }
    for (ei, edge) in diagram.edges.iter().enumerate() {
        let (Some(a), Some(b)) = (by_id.get(edge.from.as_str()), by_id.get(edge.to.as_str()))
        else {
            continue;
        };
        let is_hi = active_edges
            .as_ref()
            .map(|set| set.contains(&ei))
            .unwrap_or(true);
        let col_edge = if route_res.is_some() && is_hi {
            t.sage
        } else if is_hi {
            t.accent.alpha(0.75)
        } else {
            t.content.alpha(0.12)
        };
        let x1 = a.x + a.w;
        let y1 = a.y + a.h * 0.5;
        let x2 = b.x;
        let y2 = b.y + b.h * 0.5;
        let mx = (x1 + x2) * 0.5;
        shape = shape.stroke_with(
            vec![[x1, y1], [mx, y1], [mx, y2], [x2, y2]],
            false,
            if is_hi && active_edges.is_some() { 2.4 } else { 1.5 },
            LineCap::Round,
            col_edge,
        );
        // Tiny arrowhead at target
        shape = shape.stroke_with(
            vec![[x2 - 6.0, y2 - 4.0], [x2, y2], [x2 - 6.0, y2 + 4.0]],
            false,
            1.6,
            LineCap::Round,
            col_edge,
        );
    }

    let canvas_w = lay.width.clamp(560.0, 980.0);
    let canvas_h = lay.height.clamp(220.0, 520.0);

    let mut stage = el()
        .key(format!("diag-stage-{diagram_idx}"))
        .w_full()
        .h(canvas_h)
        .radius(dim::RADIUS_CARD)
        .clip_rounded(dim::RADIUS_CARD)
        .child(neu_inset(
            el().w_full()
                .h(canvas_h)
                .child(canvas(shape).size(canvas_w, canvas_h)),
            t,
            dim::RADIUS_CARD,
        ));

    for p in &lay.nodes {
        let node = &p.node;
        let is_selected = selected == Some(node.id.as_str());
        let is_route_end = s.mem.diagram_route_src.as_deref() == Some(node.id.as_str())
            || s.mem.diagram_route_dst.as_deref() == Some(node.id.as_str());
        let matches_q = !q.is_empty()
            && (node.label.to_ascii_lowercase().contains(&q)
                || node.role.to_ascii_lowercase().contains(&q));
        let in_delta = !node.status.is_empty()
            && !node.status.eq_ignore_ascii_case("unchanged");
        let in_active = active_nodes
            .as_ref()
            .map(|set| set.contains(&node.id))
            .unwrap_or(true);
        let visible_emphasis = if delta_only {
            in_delta
        } else if !q.is_empty() {
            matches_q
        } else {
            in_active
        };

        let border_col = if is_selected || is_route_end {
            t.accent
        } else if matches_q {
            t.sage
        } else if in_delta {
            status_color(&node.status, t)
        } else {
            t.stroke_strong
        };
        let fill_col = if is_selected || is_route_end {
            t.accent.alpha(0.20)
        } else if visible_emphasis {
            t.canvas_bg.alpha(0.84)
        } else {
            t.canvas_bg.alpha(0.32)
        };
        let nid = node.id.clone();

        stage = stage.child(
            col()
                .key(format!("diag-{diagram_idx}-node-{}", node.id))
                .role("button")
                .absolute(p.x, p.y)
                .w(p.w)
                .h(p.h)
                .px(10.0)
                .py(7.0)
                .gap(3.0)
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(fill_col)
                .border(if is_selected || is_route_end { 1.6 } else { 1.0 }, border_col)
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    if st.mem.diagram_route_mode {
                        if st.mem.diagram_route_src.is_none()
                            || st.mem.diagram_route_dst.is_some()
                        {
                            st.mem.diagram_route_src = Some(nid.clone());
                            st.mem.diagram_route_dst = None;
                        } else {
                            st.mem.diagram_route_dst = Some(nid.clone());
                        }
                    } else if st.mem.diagram_selected_node.as_deref() == Some(nid.as_str()) {
                        st.mem.diagram_selected_node = None;
                    } else {
                        st.mem.diagram_selected_node = Some(nid.clone());
                    }
                })
                .child(
                    text(node.label.clone())
                        .font(typo::label())
                        .color(if visible_emphasis {
                            t.content
                        } else {
                            t.content_faint
                        })
                        .truncate(),
                )
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(4.0)
                        .child(
                            text(if node.role.is_empty() {
                                "node".to_string()
                            } else {
                                node.role.clone()
                            })
                            .font(typo::small())
                            .color(t.content_muted)
                            .truncate(),
                        )
                        .children(in_delta.then(|| {
                            badge(t, node.status.clone(), status_color(&node.status, t))
                        })),
                ),
        );
    }

    let reach_row = row()
        .center_y()
        .gap(4.0)
        .children(["both", "upstream", "downstream"].into_iter().map(|dir| {
            let active = s.mem.diagram_reach_dir == dir;
            let lbl = match dir {
                "both" => "Reach: Both",
                "upstream" => "Upstream",
                _ => "Downstream",
            };
            button(
                t,
                format!("diag-{diagram_idx}-reach-{dir}"),
                lbl,
                if active {
                    ButtonKind::ActiveAccent
                } else {
                    ButtonKind::Secondary
                },
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| st.mem.diagram_reach_dir = dir,
            )
        }));

    let status_line = if let Some((ref path, _)) = route_res {
        format!("Shortest route ({} hops): {}", path.len().saturating_sub(1), path.join(" → "))
    } else if route_mode {
        match (&s.mem.diagram_route_src, &s.mem.diagram_route_dst) {
            (Some(src), None) => format!("Route start: `{src}` — click destination node…"),
            (Some(src), Some(dst)) => format!("No directed route from `{src}` to `{dst}`."),
            _ => "Route mode: click source node A, then target node B.".to_string(),
        }
    } else if let Some(sel) = selected {
        let count = active_nodes.as_ref().map(HashSet::len).unwrap_or(0);
        format!("Selected `{sel}` · {count} reachable node(s) ({})", s.mem.diagram_reach_dir)
    } else {
        format!(
            "{} mode · {} nodes · {} edges — click any node to trace reach",
            diagram.diagram_type,
            diagram.nodes.len(),
            diagram.edges.len()
        )
    };

    let header = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(
                    text(diagram.title.clone())
                        .font(typo::label())
                        .color(t.content),
                )
                .child(badge(t, diagram.diagram_type.clone(), srgb(0x88, 0x7A, 0xE8))),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(button(
                    t,
                    format!("diag-{diagram_idx}-route-btn"),
                    if route_mode { "Route: ON" } else { "Route A→B" },
                    if route_mode {
                        ButtonKind::ActiveAccent
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Xs,
                    None,
                    None,
                    Some("Find shortest directed route between two clicked nodes"),
                    |st: &mut WatchmanState| {
                        st.mem.diagram_route_mode = !st.mem.diagram_route_mode;
                        st.mem.diagram_route_src = None;
                        st.mem.diagram_route_dst = None;
                    },
                ))
                .child(button(
                    t,
                    format!("diag-{diagram_idx}-delta-btn"),
                    if delta_only { "PR Delta: ON" } else { "PR Delta" },
                    if delta_only {
                        ButtonKind::ActiveAccent
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Xs,
                    None,
                    None,
                    Some("Highlight only added, modified, or removed nodes"),
                    |st: &mut WatchmanState| {
                        st.mem.diagram_delta_only = !st.mem.diagram_delta_only;
                    },
                ))
                .child(button(
                    t,
                    format!("diag-{diagram_idx}-svg-btn"),
                    "Export SVG",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::SAVE),
                    None,
                    Some("Export this interactive diagram as a standalone .svg file"),
                    move |st: &mut WatchmanState| st.export_diagram_svg(diagram_idx),
                )),
        );

    let controls = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            el().w(240.0).child(glass_input(
                t,
                kit,
                format!("diag-search-{diagram_idx}"),
                &s.mem.diagram_query,
                "Find node or role…",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.mem.diagram_query,
            )),
        )
        .child(reach_row);

    el().key(format!("interactive-diagram-{diagram_idx}"))
        .w_full()
        .child(neu_raised(
            col()
                .w_full()
                .padding(14.0)
                .gap(10.0)
                .child(header)
                .child(controls)
                .child(stage)
                .child(
                    text(status_line)
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                ),
            t,
            dim::RADIUS_CARD,
        ))
}
