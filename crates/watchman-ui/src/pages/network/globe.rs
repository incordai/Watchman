//! Interactive 3D Orthographic Globe & 2D Flat World Map — 1:1 port of
//! `D:\Projects\watchman\src\features\memory\ui\network\Globe.tsx`.
//!
//! Renders real Natural Earth 1:110m coastlines (`world_rings()`), 30° graticule lines,
//! great-circle `slerp` arcs lifted off the sphere (solid emerald + glowing travelling dot
//! for live teammates, dashed arcs for relay-only peers), pulsing markers, ISO country labels,
//! drag-to-orbit controls, and clickable country cards listing every connected user's IP/host.

#![forbid(unsafe_code)]

use std::f32::consts::{PI, TAU};

use rune::{Color, El, Phase, Shape, canvas, col, el, row, text};
use watchman_engine::{
    PlacedCountry, SelfNodeRecord, TeamPeerRecord, addr_host, place_by_country, short_node,
    world_rings,
};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, badge, button, neu_raised};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{NetworkMapMode, WatchmanState};

pub const GLOBE_W: f32 = 860.0;
pub const GLOBE_H: f32 = 460.0;
const DEG: f32 = PI / 180.0;

fn circle_op(shape: Shape, cx: f32, cy: f32, r: f32, color: Color) -> Shape {
    if r <= 0.1 {
        return shape;
    }
    shape.rounded_rect([cx - r, cy - r, r * 2.0, r * 2.0], r, color)
}

fn push_broken_polyline(mut shape: Shape, pts: &[Option<[f32; 2]>], width: f32, color: Color) -> Shape {
    let mut seg: Vec<[f32; 2]> = Vec::new();
    for &p in pts {
        match p {
            Some(pt) => seg.push(pt),
            None => {
                if seg.len() >= 2 {
                    shape = shape.stroke(std::mem::take(&mut seg), width, color);
                } else {
                    seg.clear();
                }
            }
        }
    }
    if seg.len() >= 2 {
        shape = shape.stroke(seg, width, color);
    }
    shape
}

fn push_dashed_polyline(mut shape: Shape, pts: &[Option<[f32; 2]>], width: f32, color: Color) -> Shape {
    for pair in pts.windows(2).step_by(2) {
        if let (Some(a), Some(b)) = (pair[0], pair[1]) {
            shape = shape.stroke(vec![a, b], width, color);
        }
    }
    shape
}

pub fn view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    self_node: Option<&SelfNodeRecord>,
    peers: &[TeamPeerRecord],
) -> El {
    let is_globe = s.net.mode == NetworkMapMode::Globe;
    let rot_lon = s.net.rot_lon;
    let rot_lat = s.net.rot_lat;
    let now = s.net.anim_secs as f32;

    let cx = GLOBE_W * 0.5;
    let cy = GLOBE_H * 0.5;
    let r_globe = GLOBE_W.min(GLOBE_H) * 0.5 - 14.0;
    let flat_s = (GLOBE_W / 360.0).min(GLOBE_H / 180.0);
    let flat_x = (GLOBE_W - 360.0 * flat_s) * 0.5;
    let flat_y = (GLOBE_H - 180.0 * flat_s) * 0.5;

    let proj = |lon: f32, lat: f32| -> Option<[f32; 2]> {
        if !is_globe {
            return Some([flat_x + (lon + 180.0) * flat_s, flat_y + (90.0 - lat) * flat_s]);
        }
        let l0 = rot_lon * DEG;
        let p0 = rot_lat * DEG;
        let l = lon * DEG;
        let p = lat * DEG;
        let cosc = p0.sin() * p.sin() + p0.cos() * p.cos() * (l - l0).cos();
        if cosc < 0.0 {
            return None;
        }
        let x = cx + r_globe * p.cos() * (l - l0).sin();
        let y = cy - r_globe * (p0.cos() * p.sin() - p0.sin() * p.cos() * (l - l0).cos());
        Some([x, y])
    };

    let arc_pts = |a: (f32, f32), b: (f32, f32), lift: f32| -> Vec<Option<[f32; 2]>> {
        let to_vec = |(lon, lat): (f32, f32)| -> [f32; 3] {
            let l = lon * DEG;
            let p = lat * DEG;
            [p.cos() * l.cos(), p.cos() * l.sin(), p.sin()]
        };
        let va = to_vec(a);
        let vb = to_vec(b);
        let dot = (va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]).clamp(-1.0, 1.0);
        let om = dot.acos();
        let steps = 40usize;
        let mut out = Vec::with_capacity(steps + 1);
        for i in 0..=steps {
            let u = i as f32 / steps as f32;
            let p = if om < 1e-5 {
                va
            } else {
                let s_om = om.sin();
                let k0 = ((1.0 - u) * om).sin() / s_om;
                let k1 = (u * om).sin() / s_om;
                [
                    va[0] * k0 + vb[0] * k1,
                    va[1] * k0 + vb[1] * k1,
                    va[2] * k0 + vb[2] * k1,
                ]
            };
            let lat = p[2].clamp(-1.0, 1.0).asin() / DEG;
            let lon = p[1].atan2(p[0]) / DEG;
            match proj(lon, lat) {
                None => out.push(None),
                Some([sx, sy]) => {
                    if !is_globe {
                        out.push(Some([sx, sy - (u * PI).sin() * lift * 40.0]));
                    } else {
                        let k = 1.0 + (u * PI).sin() * lift * 0.28;
                        out.push(Some([cx + (sx - cx) * k, cy + (sy - cy) * k]));
                    }
                }
            }
        }
        out
    };

    let placed = place_by_country(self_node, peers);
    let you = placed.iter().find(|p| p.you);

    let land_fill = t.content.alpha(0.11);
    let land_edge = t.content.alpha(0.24);
    let grat_color = t.content.alpha(0.06);
    let live_color = Color::srgb_u8(0x10, 0xB9, 0x81);
    let warn_color = Color::srgb_u8(0xF5, 0x9E, 0x0B);
    let muted_color = t.content.alpha(0.42);

    let mut shape = Shape::new();

    // 1. Globe atmosphere disc + 30° graticule (Globe mode) or frame grid (Flat mode)
    if is_globe {
        shape = circle_op(shape, cx, cy, r_globe, t.content.alpha(0.032));
        shape = circle_op(
            shape,
            cx - r_globe * 0.16,
            cy - r_globe * 0.18,
            r_globe * 0.72,
            t.content.alpha(0.022),
        );
        let rim: Vec<[f32; 2]> = (0..=64)
            .map(|i| {
                let a = (i as f32 / 64.0) * TAU;
                [cx + a.cos() * r_globe, cy + a.sin() * r_globe]
            })
            .collect();
        shape = shape.stroke(rim, 1.1, t.content.alpha(0.14));

        // Latitudes -60..=60 step 30
        for lat_i in (-60..=60).step_by(30) {
            let lat = lat_i as f32;
            let pts: Vec<Option<[f32; 2]>> = (-180..=180)
                .step_by(6)
                .map(|lon| proj(lon as f32, lat))
                .collect();
            shape = push_broken_polyline(shape, &pts, 0.7, grat_color);
        }
        // Longitudes -180..180 step 30
        for lon_i in (-180..180).step_by(30) {
            let lon = lon_i as f32;
            let pts: Vec<Option<[f32; 2]>> = (-90..=90)
                .step_by(6)
                .map(|lat| proj(lon, lat as f32))
                .collect();
            shape = push_broken_polyline(shape, &pts, 0.7, grat_color);
        }
    } else {
        // Subtle flat-map graticule
        for lat_i in (-60..=60).step_by(30) {
            let y = flat_y + (90.0 - lat_i as f32) * flat_s;
            shape = shape.stroke(
                vec![[flat_x, y], [flat_x + 360.0 * flat_s, y]],
                0.7,
                grat_color,
            );
        }
        for lon_i in (-150..=150).step_by(30) {
            let x = flat_x + (lon_i as f32 + 180.0) * flat_s;
            shape = shape.stroke(
                vec![[x, flat_y], [x, flat_y + 180.0 * flat_s]],
                0.7,
                grat_color,
            );
        }
    }

    // 2. Real Natural Earth 1:110m landmass polygons (fill + coastline stroke)
    for ring in world_rings() {
        let mut poly: Vec<[f32; 2]> = Vec::new();
        let mut all_visible = true;
        for &[lon, lat] in ring {
            match proj(lon, lat) {
                Some(pt) => poly.push(pt),
                None => {
                    all_visible = false;
                    if poly.len() >= 2 {
                        shape = shape.stroke(std::mem::take(&mut poly), 0.75, land_edge);
                    } else {
                        poly.clear();
                    }
                }
            }
        }
        if all_visible && poly.len() >= 3 {
            shape = shape.fill(poly.clone(), land_fill);
            shape = shape.stroke(poly, 0.75, land_edge);
        } else if poly.len() >= 2 {
            shape = shape.stroke(poly, 0.75, land_edge);
        }
    }

    // 3. Great-circle arcs from YOU to every other pinned country + animated travelling packet dot
    if let Some(me) = you {
        for p in placed.iter().filter(|c| !c.you) {
            let pts = arc_pts((me.lon, me.lat), (p.lon, p.lat), 1.0);
            let col = if p.live > 0 { live_color } else { muted_color };
            let alpha = if p.live > 0 { 0.78 } else { 0.34 };
            let relay_only = p.machines.iter().any(|m| m.relay);
            if relay_only {
                shape = push_dashed_polyline(shape, &pts, 1.5, col.alpha(alpha));
            } else {
                shape = push_broken_polyline(shape, &pts, 1.5, col.alpha(alpha));
            }

            if p.live > 0 && !pts.is_empty() {
                let phase = (((now / 2.6) % 1.0) + (p.lon + 180.0) / 360.0) % 1.0;
                let idx = ((phase * (pts.len() - 1) as f32).floor() as usize).min(pts.len() - 1);
                if let Some([qx, qy]) = pts[idx] {
                    shape = circle_op(shape, qx, qy, 6.0, col.alpha(0.24));
                    shape = circle_op(shape, qx, qy, 2.8, col);
                }
            }
        }
    }

    // 4. Country markers (pulsing rings, solid/ringed machine dots, ISO labels, clickable pins)
    let mut pin_overlays: Vec<El> = Vec::new();
    let mut selected_pin_pos: Option<([f32; 2], &PlacedCountry)> = None;
    let pulse = ((now * 2.0).sin() + 1.0) * 0.5;

    for p in &placed {
        let Some([px, py]) = proj(p.lon, p.lat) else {
            continue;
        };
        let n = p.machines.len();
        let cluster = if n > 1 { 5.0 + n as f32 * 1.5 } else { 0.0 };

        for (i, m) in p.machines.iter().enumerate() {
            let angle = if n > 1 {
                TAU * (i as f32 / n as f32)
            } else {
                0.0
            };
            let sx = px + angle.cos() * cluster;
            let sy = py + angle.sin() * cluster;
            let dot_r = 3.8_f32;
            let col = if m.you {
                t.accent
            } else if !m.compatible {
                warn_color
            } else if m.connected {
                live_color
            } else {
                muted_color
            };

            if m.connected {
                shape = circle_op(
                    shape,
                    sx,
                    sy,
                    dot_r + 3.0 + pulse * 5.0,
                    col.alpha(0.18 * (1.0 - pulse * 0.65)),
                );
                shape = circle_op(shape, sx, sy, dot_r, col);
            } else {
                let ring: Vec<[f32; 2]> = (0..=16)
                    .map(|k| {
                        let a = (k as f32 / 16.0) * TAU;
                        [sx + a.cos() * dot_r, sy + a.sin() * dot_r]
                    })
                    .collect();
                shape = shape.stroke(ring, 1.6, col);
            }
        }

        let iso_lbl = if n > 1 {
            format!("{} ·{n}", p.iso)
        } else {
            p.iso.clone()
        };
        let is_selected = s.net.selected_country_iso.as_deref() == Some(p.iso.as_str());
        if is_selected {
            selected_pin_pos = Some(([px, py - cluster], p));
        }

        let iso_click = p.iso.clone();
        let hit_r = (cluster + 14.0).max(18.0);
        pin_overlays.push(
            el().key(format!("net-pin-{}", p.iso))
                .role("button")
                .label(format!("{} ({n} machines)", p.name))
                .pin(Some(py - hit_r), None, None, Some(px - hit_r))
                .size(hit_r * 2.0, hit_r * 2.0)
                .on_press(move |st: &mut WatchmanState| {
                    if st.net.selected_country_iso.as_deref() == Some(iso_click.as_str()) {
                        st.net.selected_country_iso = None;
                    } else {
                        st.net.selected_country_iso = Some(iso_click.clone());
                    }
                }),
        );
        pin_overlays.push(
            el().pin(Some(py - cluster - 22.0), None, None, Some(px - 18.0))
                .px(5.0)
                .py(1.0)
                .radius(4.0)
                .fill(t.base.alpha(if is_selected { 0.88 } else { 0.62 }))
                .child(
                    text(iso_lbl)
                        .font(typo::badge())
                        .color(if is_selected { t.accent } else { t.content }),
                ),
        );
    }

    // 5. Drag layer (drag rotates globe and pauses idle spin, matching Globe.tsx!)
    let mut canvas_layer = el()
        .key("net-globe-canvas")
        .w(GLOBE_W)
        .h(GLOBE_H)
        .on_drag(move |st: &mut WatchmanState, drag, _| {
            if st.net.mode != NetworkMapMode::Globe {
                return;
            }
            match drag.phase {
                Phase::Down => {
                    st.net.auto_spin = false;
                    st.net.dragging = true;
                    st.net.drag_start_x = drag.x;
                    st.net.drag_start_y = drag.y;
                    st.net.drag_start_lon = st.net.rot_lon;
                    st.net.drag_start_lat = st.net.rot_lat;
                }
                Phase::Move => {
                    if st.net.dragging {
                        st.net.rot_lon = st.net.drag_start_lon + (drag.x - st.net.drag_start_x) * 0.35;
                        st.net.rot_lat = (st.net.drag_start_lat - (drag.y - st.net.drag_start_y) * 0.35)
                            .clamp(-80.0, 80.0);
                    }
                }
                Phase::Up => {
                    st.net.dragging = false;
                }
            }
        })
        .child(canvas(shape).size(GLOBE_W, GLOBE_H));

    for ov in pin_overlays {
        canvas_layer = canvas_layer.child(ov);
    }

    // 6. Selected Country Tooltip Card (1:1 Globe.tsx hover/click card listing connected IPs)
    if let Some(([sx, sy], loc)) = selected_pin_pos {
        let mut machines_col = col().w_full().gap(5.0);
        for m in &loc.machines {
            let dot_c = if m.you {
                t.accent
            } else if !m.compatible {
                warn_color
            } else if m.connected {
                live_color
            } else {
                muted_color
            };
            let host_txt = if !m.addr.is_empty() {
                addr_host(&m.addr)
            } else if m.relay {
                "via relay".into()
            } else {
                "no addr".into()
            };
            machines_col = machines_col.child(
                row()
                    .center_y()
                    .gap(7.0)
                    .child(el().size(6.0, 6.0).radius(3.0).fill(dot_c))
                    .child(text(short_node(&m.id)).font(typo::mono()).color(t.content))
                    .child(text(host_txt).font(typo::small()).color(t.content_muted))
                    .children(m.you.then(|| badge(t, "YOU", t.accent))),
            );
        }

        let card_left = (sx - 110.0).clamp(12.0, (GLOBE_W - 260.0).max(12.0));
        let card_top = (sy - 96.0).clamp(12.0, (GLOBE_H - 130.0).max(12.0));
        canvas_layer = canvas_layer.child(
            el().key("net-globe-country-card")
                .pin(Some(card_top), None, None, Some(card_left))
                .child(neu_raised(
                    col()
                        .min_w(220.0)
                        .padding(10.0)
                        .gap(6.0)
                        .fill(t.menu_bg)
                        .child(
                            row()
                                .w_full()
                                .center_y()
                                .justify_between()
                                .gap(8.0)
                                .child(
                                    text(format!(
                                        "{} ({} machine{})",
                                        loc.name,
                                        loc.machines.len(),
                                        if loc.machines.len() == 1 { "" } else { "s" }
                                    ))
                                    .font(typo::label())
                                    .color(t.content),
                                )
                                .child(button(
                                    t,
                                    "net-card-close",
                                    "",
                                    ButtonKind::Ghost,
                                    ButtonSize::Xs,
                                    Some(&ic::CLOSE),
                                    None,
                                    None,
                                    |st: &mut WatchmanState| st.net.selected_country_iso = None,
                                )),
                        )
                        .child(machines_col),
                    t,
                    dim::RADIUS_CHIP,
                )),
        );
    }

    // 7. Bottom-left Globe Controls HUD (Spin/Pause + Reset view)
    let hud = is_globe.then(|| {
        el().pin(None, None, Some(12.0), Some(12.0)).child(neu_raised(
            row()
                .px(8.0)
                .py(4.0)
                .center_y()
                .gap(6.0)
                .child(
                    text("Drag to turn · Click pin for IPs")
                        .font(typo::small())
                        .color(t.content_muted),
                )
                .child(button(
                    t,
                    "net-globe-spin-btn",
                    if s.net.auto_spin { "Pause" } else { "Spin" },
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(if s.net.auto_spin { &ic::PAUSE } else { &ic::PLAY }),
                    None,
                    Some("Toggle 3D globe rotation"),
                    |st: &mut WatchmanState| st.net.auto_spin = !st.net.auto_spin,
                ))
                .child(button(
                    t,
                    "net-globe-reset-btn",
                    "Reset",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(&ic::ROTATE_CCW),
                    None,
                    Some("Reset globe angle"),
                    |st: &mut WatchmanState| {
                        st.net.rot_lon = -10.0;
                        st.net.rot_lat = -18.0;
                    },
                )),
            t,
            dim::RADIUS_CHIP,
        ))
    });

    el().key("net-globe-stage")
        .w_full()
        .min_w(0.0)
        .h(GLOBE_H)
        .clip_rounded(dim::RADIUS_CARD)
        .child(canvas_layer)
        .children(hud)
}
