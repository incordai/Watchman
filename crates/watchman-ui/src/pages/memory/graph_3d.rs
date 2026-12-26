//! Native Rune GPU 3D Layer-Trunk Knowledge Graph (`Graph3DScene.tsx` 1:1 port).
//!
//! Renders the memory graph in true interactive 3D space using perspective projection,
//! depth-sorted shaded spheres, luminous central vertical trunk pillar, concentric 3D
//! altitude rings, 3D curved Bezier arcs, amber cycle halos, red audit-finding halos,
//! drag-to-orbit camera controls, auto-orbit toggle, and click hit-testing.

#![forbid(unsafe_code)]

use std::collections::{HashMap, HashSet};
use std::f32::consts::TAU;

use rune::{Color, El, Phase, Shape, canvas, el, row, text};
use watchman_engine::{
    Atlas3DLayout, GraphHealthSummary, GraphModel, Point3D, ReachResult, RouteResult,
    compute_atlas_3d_layout, graph_edge_key,
};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, button, neu_raised};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::charts::{amber_color, circle_op, kind_color};
use crate::state::WatchmanState;

pub const STAGE_W: f32 = 820.0;
pub const STAGE_H: f32 = 520.0;

#[derive(Clone, Copy)]
struct Projected {
    sx: f32,
    sy: f32,
    depth: f32,
    scale: f32,
}

#[allow(clippy::too_many_arguments)]
fn project_3d(
    wx: f32,
    wy: f32,
    wz: f32,
    theta: f32,
    phi: f32,
    zoom: f32,
    w: f32,
    h: f32,
) -> Projected {
    let ct = theta.cos();
    let st = theta.sin();
    let cp = phi.cos();
    let sp = phi.sin();

    // Orbit Y then X
    let x1 = wx * ct - wz * st;
    let z1 = wx * st + wz * ct;
    let y2 = wy * cp - z1 * sp;
    let z2 = wy * sp + z1 * cp;

    let cam_dist = 138.0 / zoom.clamp(0.35, 3.0);
    let depth = (cam_dist + z2).max(24.0);
    let focal = 540.0;
    let scale = focal / depth;
    Projected {
        sx: w * 0.5 + x1 * scale,
        sy: h * 0.5 - y2 * scale,
        depth,
        scale,
    }
}

fn sphere_radius(deg: usize, is_trunk: bool, scale: f32) -> f32 {
    let world_r = if is_trunk {
        4.2
    } else {
        (1.6 + (deg as f32).sqrt() * 0.48).min(3.5)
    };
    (world_r * scale * 0.65).clamp(4.0, 22.0)
}

#[allow(clippy::too_many_arguments)]
pub fn view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    model: &GraphModel,
    health: &GraphHealthSummary,
    reach: Option<&ReachResult>,
    route: Option<&RouteResult>,
    audit_node_ids: &HashSet<String>,
) -> El {
    let atlas: Atlas3DLayout = compute_atlas_3d_layout(model);
    let theta = s.mem.atlas_theta;
    let phi = s.mem.atlas_phi;
    let zoom = s.mem.atlas_zoom;
    let selected_id = s.mem.selected_graph_node.as_deref();
    let hovered_id = s.mem.hovered_graph_node.as_deref();
    let focus_active = selected_id.is_some() || route.is_some();

    let route_nodes: HashSet<&str> = route
        .map(|r| r.node_ids.iter().map(String::as_str).collect())
        .unwrap_or_default();

    let mut shape = Shape::new();

    // 1. Subtle deterministic deep-space starfield dust
    for i in 0..56usize {
        let a = (i as f32 * 2.39996) % TAU;
        let r = 0.14 + ((i * 37) % 100) as f32 / 118.0;
        let sx = STAGE_W * (0.5 + a.cos() * r * 0.48);
        let sy = STAGE_H * (0.5 + a.sin() * r * 0.48);
        shape = circle_op(
            shape,
            sx,
            sy,
            if i % 5 == 0 { 1.3 } else { 0.85 },
            t.content.alpha(0.08),
        );
    }

    // 2. Luminous vertical central trunk pillar spanning all altitude layers
    let max_l = atlas.max_layer.max(1) as f32;
    let y_bot = -(max_l * 0.5 + 0.4) * 14.0;
    let y_top = (max_l * 0.5 + 0.4) * 14.0;
    let p_bot = project_3d(0.0, y_bot, 0.0, theta, phi, zoom, STAGE_W, STAGE_H);
    let p_top = project_3d(0.0, y_top, 0.0, theta, phi, zoom, STAGE_W, STAGE_H);
    shape = shape
        .stroke(vec![[p_bot.sx, p_bot.sy], [p_top.sx, p_top.sy]], 6.0, t.accent.alpha(0.11))
        .stroke(vec![[p_bot.sx, p_bot.sy], [p_top.sx, p_top.sy]], 1.6, t.accent.alpha(0.45));

    // 3. Concentric 3D altitude rings per hop layer
    for layer in 1..=atlas.max_layer {
        let count_in_layer = atlas
            .positions
            .values()
            .filter(|p| p.layer == layer)
            .count();
        let radius = 16.0 + layer as f32 * 14.0 + (count_in_layer as f32 * 0.45).min(18.0);
        let y = (layer as f32 - max_l * 0.5) * 14.0;
        let ring_pts: Vec<[f32; 2]> = (0..=48)
            .map(|i| {
                let a = (i as f32 / 48.0) * TAU;
                let pr = project_3d(
                    a.cos() * radius,
                    y,
                    a.sin() * radius,
                    theta,
                    phi,
                    zoom,
                    STAGE_W,
                    STAGE_H,
                );
                [pr.sx, pr.sy]
            })
            .collect();
        shape = shape.stroke(ring_pts, 1.0, t.content.alpha(0.09));
    }

    // Project all nodes once
    let mut projected: HashMap<&str, (Projected, Point3D)> =
        HashMap::with_capacity(model.nodes.len());
    for n in &model.nodes {
        if let Some(&pt) = atlas.positions.get(&n.id) {
            let pr = project_3d(pt.x, pt.y, pt.z, theta, phi, zoom, STAGE_W, STAGE_H);
            projected.insert(n.id.as_str(), (pr, pt));
        }
    }

    // 4. 3D Curved Quadratic Bezier Arcs for edges
    let sky = Color::srgb_u8(0x70, 0xA5, 0xFF);
    let amber = amber_color();
    for e in &model.edges {
        let (Some(&(_, pa)), Some(&(_, pb))) =
            (projected.get(e.from.as_str()), projected.get(e.to.as_str()))
        else {
            continue;
        };
        let ek = graph_edge_key(&e.from, &e.to);
        let on_route = route.is_some_and(|r| r.edge_keys.contains(&ek));
        let on_reach = reach.is_some_and(|r| r.edge_keys.contains(&ek));

        let (stroke_color, width) = if on_route {
            (amber, 2.8)
        } else if on_reach {
            (sky.alpha(0.75), 1.6)
        } else if focus_active {
            (t.content.alpha(0.06), 0.8)
        } else {
            (t.content.alpha(0.18), 1.0)
        };

        let mx = (pa.x + pb.x) * 0.5;
        let my = (pa.y + pb.y) * 0.5 + 4.8;
        let mz = (pa.z + pb.z) * 0.5;
        let steps = if on_route || on_reach { 12 } else { 7 };
        let pts: Vec<[f32; 2]> = (0..=steps)
            .map(|i| {
                let u = i as f32 / steps as f32;
                let inv = 1.0 - u;
                let wx = inv * inv * pa.x + 2.0 * inv * u * mx + u * u * pb.x;
                let wy = inv * inv * pa.y + 2.0 * inv * u * my + u * u * pb.y;
                let wz = inv * inv * pa.z + 2.0 * inv * u * mz + u * u * pb.z;
                let pr = project_3d(wx, wy, wz, theta, phi, zoom, STAGE_W, STAGE_H);
                [pr.sx, pr.sy]
            })
            .collect();
        if on_route {
            shape = shape.stroke(pts.clone(), 6.0, amber.alpha(0.24));
        }
        shape = shape.stroke(pts, width, stroke_color);
    }

    // 5. Depth-sorted 3D Shaded Spheres (back-to-front painter's order)
    struct DrawNode<'a> {
        id: &'a str,
        title: &'a str,
        kind: &'a str,
        deg: usize,
        pr: Projected,
        r: f32,
        is_trunk: bool,
    }
    let mut ordered: Vec<DrawNode<'_>> = model
        .nodes
        .iter()
        .filter_map(|n| {
            let &(pr, _) = projected.get(n.id.as_str())?;
            let is_trunk = atlas.trunk_id.as_deref() == Some(n.id.as_str());
            let r = sphere_radius(n.deg, is_trunk, pr.scale);
            Some(DrawNode {
                id: &n.id,
                title: &n.title,
                kind: &n.kind,
                deg: n.deg,
                pr,
                r,
                is_trunk,
            })
        })
        .collect();
    ordered.sort_by(|a, b| b.pr.depth.total_cmp(&a.pr.depth));

    let mut labels: Vec<(String, f32, f32, bool)> = Vec::new();
    let mut hit_targets: Vec<(String, f32, f32, f32)> = Vec::with_capacity(ordered.len());
    let red = Color::srgb_u8(0xEF, 0x44, 0x44);

    for item in &ordered {
        let is_selected = selected_id == Some(item.id);
        let is_hovered = hovered_id == Some(item.id);
        let on_route = route_nodes.contains(item.id);
        let on_reach = reach.is_some_and(|r| r.hops.contains_key(item.id));
        let in_cycle = health
            .metrics_by_id
            .get(item.id)
            .is_some_and(|m| m.in_cycle);
        let has_issue = audit_node_ids.contains(item.id);

        let dim_factor = if !focus_active || is_selected || on_route || on_reach || is_hovered {
            1.0
        } else {
            0.26
        };

        let base = kind_color(item.kind);
        let sx = item.pr.sx;
        let sy = item.pr.sy;
        let r = item.r;

        if is_selected || on_route {
            let halo_c = if on_route { amber } else { t.accent };
            shape = circle_op(shape, sx, sy, r + 6.5, halo_c.alpha(0.28));
            let ring_pts: Vec<[f32; 2]> = (0..=24)
                .map(|i| {
                    let a = (i as f32 / 24.0) * TAU;
                    [sx + a.cos() * (r + 4.0), sy + a.sin() * (r + 4.0)]
                })
                .collect();
            shape = shape.stroke(ring_pts, 1.8, halo_c);
        } else if item.is_trunk {
            shape = circle_op(shape, sx, sy, r + 7.5, base.alpha(0.22 * dim_factor));
        }

        if in_cycle {
            let cyc_pts: Vec<[f32; 2]> = (0..=20)
                .map(|i| {
                    let a = (i as f32 / 20.0) * TAU;
                    [sx + a.cos() * (r + 3.2), sy + a.sin() * (r + 3.2)]
                })
                .collect();
            shape = shape.stroke(cyc_pts, 1.5, amber.alpha(0.85 * dim_factor));
        }

        if has_issue {
            let iss_pts: Vec<[f32; 2]> = (0..=20)
                .map(|i| {
                    let a = (i as f32 / 20.0) * TAU;
                    [sx + a.cos() * (r + 5.2), sy + a.sin() * (r + 5.2)]
                })
                .collect();
            shape = shape.stroke(iss_pts, 1.6, red.alpha(0.90 * dim_factor));
        }

        // 3D sphere shading: base + soft upper-left specular highlight
        shape = circle_op(shape, sx, sy, r, base.alpha(0.88 * dim_factor));
        shape = circle_op(
            shape,
            sx - r * 0.22,
            sy - r * 0.24,
            (r * 0.56).max(1.5),
            Color::WHITE.alpha(0.24 * dim_factor),
        );
        shape = circle_op(
            shape,
            sx - r * 0.34,
            sy - r * 0.36,
            (r * 0.22).max(0.9),
            Color::WHITE.alpha(0.55 * dim_factor),
        );

        hit_targets.push((item.id.to_string(), sx, sy, (r + 7.0).max(11.0)));

        let show_label = is_selected
            || is_hovered
            || on_route
            || item.is_trunk
            || (item.deg >= 4 && labels.len() < 12 && item.pr.depth < 148.0);
        if show_label && sx > 20.0 && sx < STAGE_W - 80.0 && sy > 18.0 && sy < STAGE_H - 18.0 {
            let short = if item.title.chars().count() > 22 {
                format!("{}…", item.title.chars().take(21).collect::<String>())
            } else {
                item.title.to_string()
            };
            labels.push((
                short,
                sx + r + 5.0,
                sy - 6.0,
                is_selected || on_route || item.is_trunk,
            ));
        }
    }

    hit_targets.reverse();

    let mut drag_canvas = el()
        .key("mem-graph-3d-canvas")
        .w(STAGE_W)
        .h(STAGE_H)
        .on_drag(move |st: &mut WatchmanState, drag, _| match drag.phase {
            Phase::Down => {
                st.mem.atlas_dragging = true;
                st.mem.graph_drag_last_x = drag.x;
                st.mem.graph_drag_last_y = drag.y;
                st.mem.graph_drag_moved = false;
            }
            Phase::Move => {
                if st.mem.atlas_dragging {
                    let dx = drag.x - st.mem.graph_drag_last_x;
                    let dy = drag.y - st.mem.graph_drag_last_y;
                    if drag.dx.abs() > 4.0 || drag.dy.abs() > 4.0 {
                        st.mem.graph_drag_moved = true;
                    }
                    st.mem.atlas_theta = (st.mem.atlas_theta + dx * 0.0085) % TAU;
                    st.mem.atlas_phi = (st.mem.atlas_phi + dy * 0.0075).clamp(-1.25, 1.25);
                    st.mem.graph_drag_last_x = drag.x;
                    st.mem.graph_drag_last_y = drag.y;
                }
            }
            Phase::Up => {
                let was_drag = st.mem.graph_drag_moved;
                st.mem.atlas_dragging = false;
                st.mem.graph_drag_moved = false;
                if !was_drag {
                    let hit = hit_targets.iter().find(|(_, nx, ny, hr)| {
                        let dx = drag.x - *nx;
                        let dy = drag.y - *ny;
                        dx * dx + dy * dy <= hr * hr
                    });
                    if let Some((id, _, _, _)) = hit {
                        st.select_graph_node(Some(id.clone()));
                    } else {
                        st.select_graph_node(None);
                    }
                }
            }
        })
        .child(canvas(shape).size(STAGE_W, STAGE_H));

    for (i, (lbl, lx, ly, strong)) in labels.into_iter().enumerate() {
        drag_canvas = drag_canvas.child(
            el().key(format!("atlas-lbl-{i}"))
                .absolute(lx, ly)
                .px(5.0)
                .py(1.0)
                .radius(4.0)
                .fill(t.menu_bg.alpha(if strong { 0.84 } else { 0.52 }))
                .child(
                    text(lbl)
                        .font(typo::small())
                        .color(if strong { t.content } else { t.content_secondary }),
                ),
        );
    }

    let hud = el()
        .pin(None, None, Some(12.0), Some(12.0))
        .child(neu_raised(
            row()
                .px(8.0)
                .py(4.0)
                .center_y()
                .gap(6.0)
                .child(
                    text("Drag to orbit · Click node")
                        .font(typo::small())
                        .color(t.content_muted),
                )
                .child(button(
                    t,
                    "atlas-orbit-toggle",
                    if s.mem.atlas_auto_orbit { "Pause" } else { "Orbit" },
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(if s.mem.atlas_auto_orbit {
                        &ic::PAUSE
                    } else {
                        &ic::PLAY
                    }),
                    None,
                    Some("Toggle idle 3D auto-orbit"),
                    |st: &mut WatchmanState| st.mem.atlas_auto_orbit = !st.mem.atlas_auto_orbit,
                )),
            t,
            dim::RADIUS_CHIP,
        ));

    el().key("mem-graph-3d-stage")
        .w_full()
        .min_w(0.0)
        .h(STAGE_H)
        .clip_rounded(dim::RADIUS_CARD)
        .child(drag_canvas)
        .child(hud)
}
