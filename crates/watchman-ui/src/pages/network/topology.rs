//! Team Reachability Topology Ring — 1:1 port of
//! `D:\Projects\watchman\src\features\memory\ui\network\TeamMap.tsx`.
//!
//! Draws `YOU` as a centered accent square and teammates clockwise around a ring:
//! - Solid emerald spoke: direct peer dialled at its address
//! - Dashed spoke + midpoint diamond: relay-only peer behind NAT
//! - Pulsing halo: live compatible peer; ringed dot: offline/incompatible; `R` mark: viewer
//! - Clicking any node shows the centered machine card with IP/host and reachability status.

#![forbid(unsafe_code)]

use std::f32::consts::{FRAC_PI_2, TAU};

use rune::{Color, El, Shape, canvas, col, el, row, text};
use watchman_engine::{SelfNodeRecord, TeamPeerRecord, addr_host, reach_label, short_node};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, button, neu_raised};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

const TOPO_SIZE: f32 = 400.0;

fn circle_op(shape: Shape, cx: f32, cy: f32, r: f32, color: Color) -> Shape {
    if r <= 0.1 {
        return shape;
    }
    shape.rounded_rect([cx - r, cy - r, r * 2.0, r * 2.0], r, color)
}

pub fn view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    self_node: &SelfNodeRecord,
    peers: &[TeamPeerRecord],
) -> El {
    let cx = TOPO_SIZE * 0.5;
    let cy = TOPO_SIZE * 0.5;
    let ring_r = TOPO_SIZE * 0.5 - 56.0;
    let now = s.net.anim_secs as f32;
    let pulse = ((now * 2.4).sin() + 1.0) * 0.5;

    let live_color = Color::srgb_u8(0x10, 0xB9, 0x81);
    let warn_color = Color::srgb_u8(0xF5, 0x9E, 0x0B);
    let hi = s.net.selected_topo_node.as_deref();

    let mut shape = Shape::new();

    // 1. Three concentric reachability guide circles (0.45, 0.75, 1.0)
    for k in [0.45_f32, 0.75, 1.0] {
        let rr = ring_r * k;
        let pts: Vec<[f32; 2]> = (0..=64)
            .map(|i| {
                let a = (i as f32 / 64.0) * TAU;
                [cx + a.cos() * rr, cy + a.sin() * rr]
            })
            .collect();
        shape = shape.stroke(pts, 1.0, t.stroke);
    }

    let placed: Vec<(&TeamPeerRecord, f32, f32)> = peers
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let a = -FRAC_PI_2 + (i as f32 / peers.len().max(1) as f32) * TAU;
            (p, cx + ring_r * a.cos(), cy + ring_r * a.sin())
        })
        .collect();

    // 2. Spokes (solid for direct, dashed + midpoint diamond for relay-only)
    for &(p, px, py) in &placed {
        let dimmed = hi.is_some() && hi != Some(p.node_id.as_str());
        let alpha = if dimmed { 0.25 } else { 0.85 };
        let col = if p.compatible { live_color } else { warn_color };
        let sw = if hi == Some(p.node_id.as_str()) { 2.2 } else { 1.4 };

        if p.relay_only {
            let steps = 18usize;
            for i in (0..steps).step_by(2) {
                let u0 = i as f32 / steps as f32;
                let u1 = (i + 1) as f32 / steps as f32;
                shape = shape.stroke(
                    vec![
                        [cx + (px - cx) * u0, cy + (py - cy) * u0],
                        [cx + (px - cx) * u1, cy + (py - cy) * u1],
                    ],
                    sw,
                    col.alpha(alpha),
                );
            }
            // Midpoint relay diamond
            let mx = (cx + px) * 0.5;
            let my = (cy + py) * 0.5;
            let d = 5.0;
            let diamond = vec![
                [mx, my - d],
                [mx + d, my],
                [mx, my + d],
                [mx - d, my],
                [mx, my - d],
            ];
            shape = shape.fill(diamond.clone(), t.base);
            shape = shape.stroke(diamond, 1.2, t.content.alpha(0.55 * alpha));
        } else {
            shape = shape.stroke(vec![[cx, cy], [px, py]], sw, col.alpha(alpha));
        }
    }

    // 3. Peer nodes + clickable overlays
    let mut overlays: Vec<El> = Vec::new();
    for &(p, px, py) in &placed {
        let dimmed = hi.is_some() && hi != Some(p.node_id.as_str());
        let alpha = if dimmed { 0.30 } else { 1.0 };
        let live = p.compatible;
        let col = if p.compatible { live_color } else { warn_color };
        let r = if hi == Some(p.node_id.as_str()) { 9.5 } else { 8.0 };

        if live {
            shape = circle_op(
                shape,
                px,
                py,
                11.0 + pulse * 5.0,
                col.alpha((0.20 - pulse * 0.14) * alpha),
            );
            shape = circle_op(shape, px, py, r, col.alpha(alpha));
        } else {
            shape = circle_op(shape, px, py, r, t.base);
            let ring: Vec<[f32; 2]> = (0..=20)
                .map(|k| {
                    let a = (k as f32 / 20.0) * TAU;
                    [px + a.cos() * r, py + a.sin() * r]
                })
                .collect();
            shape = shape.stroke(ring, 1.6, col.alpha(alpha));
        }

        let pid = p.node_id.clone();
        overlays.push(
            el().key(format!("topo-peer-{}", p.node_id))
                .role("button")
                .label(format!("Peer {}", short_node(&p.node_id)))
                .pin(Some(py - 14.0), None, None, Some(px - 14.0))
                .size(28.0, 28.0)
                .center()
                .on_press(move |st: &mut WatchmanState| {
                    if st.net.selected_topo_node.as_deref() == Some(pid.as_str()) {
                        st.net.selected_topo_node = None;
                    } else {
                        st.net.selected_topo_node = Some(pid.clone());
                    }
                })
                .children((p.role == "viewer").then(|| {
                    text("R")
                        .font(typo::badge())
                        .color(if live { Color::srgb_u8(11, 11, 11) } else { col })
                })),
        );
    }

    // 4. Center YOU square (unmistakably distinct from circular peers)
    let self_id = self_node.node_id.clone();
    overlays.push(
        el().key("topo-node-you")
            .role("button")
            .label("This machine (YOU)")
            .pin(Some(cy - 15.0), None, None, Some(cx - 15.0))
            .size(30.0, 30.0)
            .radius(8.0)
            .clip_rounded(8.0)
            .fill(t.accent)
            .center()
            .on_press(move |st: &mut WatchmanState| {
                if st.net.selected_topo_node.as_deref() == Some(self_id.as_str()) {
                    st.net.selected_topo_node = None;
                } else {
                    st.net.selected_topo_node = Some(self_id.clone());
                }
            })
            .child(text("YOU").font(typo::badge()).color(Color::srgb_u8(11, 11, 11))),
    );

    // 5. Selected node detail card
    let you_hi = hi == Some(self_node.node_id.as_str());
    let active_peer = if you_hi {
        None
    } else {
        hi.and_then(|id| peers.iter().find(|p| p.node_id == id))
    };

    let detail_card = (you_hi || active_peer.is_some()).then(|| {
        let heading = if you_hi {
            "This machine".to_string()
        } else {
            short_node(active_peer.map(|p| p.node_id.as_str()).unwrap_or(""))
        };
        let raw_addr = if you_hi {
            self_node.addr.as_str()
        } else {
            active_peer.map(|p| p.addr.as_str()).unwrap_or("")
        };
        let host_lbl = if raw_addr.is_empty() {
            "behind NAT".to_string()
        } else {
            addr_host(raw_addr)
        };
        let dot_c = if you_hi {
            t.accent
        } else if active_peer.is_some_and(|p| p.compatible) {
            live_color
        } else {
            warn_color
        };
        let reach_txt = if you_hi {
            if self_node.relay_only {
                "relay-only"
            } else {
                "direct"
            }
        } else if let Some(p) = active_peer {
            reach_label(p)
        } else {
            ""
        };

        el().key("topo-detail-card")
            .pin(Some(14.0), Some(14.0), None, None)
            .child(neu_raised(
                col()
                    .min_w(190.0)
                    .padding(10.0)
                    .gap(4.0)
                    .fill(t.menu_bg)
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .justify_between()
                            .gap(8.0)
                            .child(text(heading).font(typo::label()).color(t.content))
                            .child(button(
                                t,
                                "topo-card-close",
                                "",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                Some(&ic::CLOSE),
                                None,
                                None,
                                |st: &mut WatchmanState| st.net.selected_topo_node = None,
                            )),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(el().size(6.0, 6.0).radius(3.0).fill(dot_c))
                            .child(text(host_lbl).font(typo::mono()).color(t.content_secondary)),
                    )
                    .child(text(reach_txt).font(typo::small()).color(t.content_muted)),
                t,
                dim::RADIUS_CHIP,
            ))
    });

    let mut stage = el()
        .key("net-topology-stage")
        .size(TOPO_SIZE, TOPO_SIZE)
        .child(canvas(shape).size(TOPO_SIZE, TOPO_SIZE));
    for ov in overlays {
        stage = stage.child(ov);
    }

    let mismatch_note = active_peer.filter(|p| !p.compatible).map(|_| {
        text(
            "This peer runs a different protocol version — it's excluded from sync so a wire change can't corrupt either side.",
        )
        .font(typo::small())
        .color(warn_color)
        .wrap()
    });

    col()
        .w_full()
        .items_center()
        .py(12.0)
        .gap(8.0)
        .child(
            el().w_full()
                .center()
                .child(stage)
                .children(detail_card),
        )
        .children(mismatch_note)
}
