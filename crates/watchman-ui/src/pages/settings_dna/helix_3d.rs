//! Pure-Rust GPU 3D Rotating Double Helix (`helixView.ts` 1:1 native Rune port).
//! Projects two intertwined 3D backbone strands + N base-pair rods & end beads with real
//! perspective foreshortening, depth sorting, theme-accent illumination for known fields,
//! dim ink for unknown fields, and brightest highlight for the focused/selected pair.

#![forbid(unsafe_code)]

use rune::{El, LineCap, Shape, canvas, col, el, row, text};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, button};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

pub struct HelixPairItem {
    pub label: String,
    pub value: Option<String>,
}

/// Renders the interactive 3D DNA Double Helix panel beside the Identity field groups.
pub fn helix_3d_panel(
    s: &WatchmanState,
    t: &WatchmanTheme,
    pairs: &[HelixPairItem],
) -> El {
    let w = 236.0f32;
    let h = 440.0f32;
    let count = pairs.len().max(1);
    let known = pairs.iter().filter(|p| p.value.is_some()).count();
    let rot = s.dna.helix_angle;
    let active_idx = s.dna.active_pair_idx;

    let cx = w * 0.5;
    let pad_y = 26.0f32;
    let usable_h = h - pad_y * 2.0;
    let radius = 56.0f32;
    let cam_dist = 240.0f32;
    let turns = 2.35f32; // ~2.35 full helical turns across 30 base pairs

    let project = |idx_f: f32, phase: f32| -> (f32, f32, f32, f32) {
        let frac = if count > 1 {
            idx_f / (count - 1) as f32
        } else {
            0.5
        };
        let angle = frac * turns * std::f32::consts::TAU + rot + phase;
        let x3 = angle.cos() * radius;
        let z3 = angle.sin() * radius;
        let persp = cam_dist / (cam_dist - z3);
        let sx = cx + x3 * persp;
        let sy = pad_y + frac * usable_h;
        (sx, sy, z3, persp)
    };

    // Depth-sorted draw list: (z_depth, primitive)
    enum Prim {
        StrandSeg([f32; 2], [f32; 2], f32, f32),
        Rung([f32; 2], [f32; 2], f32, bool, bool),
        Bead([f32; 2], f32, bool, bool),
    }

    let mut prims: Vec<(f32, Prim)> = Vec::with_capacity(count * 8);

    // 1. Two continuous backbone strands sampled smoothly
    let sub_steps = (count.saturating_sub(1) * 4).max(16);
    for phase in [0.0f32, std::f32::consts::PI] {
        let mut prev = project(-0.35, phase);
        for step in 0..=sub_steps {
            let f = -0.35 + (step as f32 / sub_steps as f32) * ((count - 1) as f32 + 0.7);
            let cur = project(f, phase);
            let avg_z = (prev.2 + cur.2) * 0.5;
            let avg_p = (prev.3 + cur.3) * 0.5;
            prims.push((
                avg_z - 1.0,
                Prim::StrandSeg([prev.0, prev.1], [cur.0, cur.1], 2.2 * avg_p, avg_z),
            ));
            prev = cur;
        }
    }

    // 2. Base-pair rungs + dual end beads (one per DNA template field)
    for (idx, item) in pairs.iter().enumerate() {
        let filled = item.value.is_some();
        let chosen = active_idx == Some(idx);
        let a = project(idx as f32, 0.0);
        let b = project(idx as f32, std::f32::consts::PI);
        let mid_z = (a.2 + b.2) * 0.5;
        let rod_w = if chosen {
            4.2
        } else if filled {
            2.8
        } else {
            1.7
        };
        prims.push((
            mid_z,
            Prim::Rung([a.0, a.1], [b.0, b.1], rod_w, filled, chosen),
        ));
        prims.push((
            a.2 + 2.0,
            Prim::Bead([a.0, a.1], (if chosen { 5.4 } else { 3.8 }) * a.3, filled, chosen),
        ));
        prims.push((
            b.2 + 2.0,
            Prim::Bead([b.0, b.1], (if chosen { 5.4 } else { 3.8 }) * b.3, filled, chosen),
        ));
    }

    // Painter's algorithm: far (negative Z) first, near (positive Z) on top
    prims.sort_by(|x, y| x.0.total_cmp(&y.0));

    let mut shape = Shape::new();
    for (_, prim) in prims {
        match prim {
            Prim::StrandSeg(p0, p1, width, z) => {
                let depth_alpha = ((z + radius) / (2.0 * radius)).clamp(0.18, 0.68);
                shape = shape.stroke_with(
                    vec![p0, p1],
                    false,
                    width,
                    LineCap::Round,
                    t.content.alpha(depth_alpha),
                );
            }
            Prim::Rung(p0, p1, width, filled, chosen) => {
                let col = if filled {
                    t.accent.alpha(if chosen { 1.0 } else { 0.86 })
                } else {
                    t.content.alpha(if chosen { 0.62 } else { 0.22 })
                };
                if filled || chosen {
                    // Subtle luminous aura behind active / known base pairs
                    shape = shape.stroke_with(
                        vec![p0, p1],
                        false,
                        width + (if chosen { 6.0 } else { 3.5 }),
                        LineCap::Round,
                        if filled {
                            t.accent.alpha(if chosen { 0.34 } else { 0.14 })
                        } else {
                            t.content.alpha(0.14)
                        },
                    );
                }
                shape = shape.stroke_with(vec![p0, p1], false, width, LineCap::Round, col);
            }
            Prim::Bead(pt, r, filled, chosen) => {
                let col = if filled {
                    t.accent.alpha(if chosen { 1.0 } else { 0.94 })
                } else {
                    t.content.alpha(if chosen { 0.72 } else { 0.28 })
                };
                if filled || chosen {
                    shape = shape.stroke_with(
                        vec![pt, [pt[0] + 0.01, pt[1]]],
                        false,
                        r * 2.4,
                        LineCap::Round,
                        if filled {
                            t.accent.alpha(if chosen { 0.38 } else { 0.16 })
                        } else {
                            t.content.alpha(0.15)
                        },
                    );
                }
                shape = shape.stroke_with(
                    vec![pt, [pt[0] + 0.01, pt[1]]],
                    false,
                    r * 1.5,
                    LineCap::Round,
                    col,
                );
            }
        }
    }

    let caption_el = if let Some(pair) = active_idx.and_then(|i| pairs.get(i)) {
        let val_str = match &pair.value {
            Some(v) if s.mask_emails && !s.dna.reveal_all => "••••••••".to_string(),
            Some(v) => v.clone(),
            None => "not known yet".to_string(),
        };
        col()
            .w_full()
            .items_center()
            .gap(2.0)
            .child(
                text(pair.label.clone())
                    .font(typo::label())
                    .color(t.content)
                    .truncate(),
            )
            .child(
                text(val_str)
                    .font(typo::small())
                    .color(if pair.value.is_some() {
                        t.accent
                    } else {
                        t.content_faint
                    })
                    .wrap(),
            )
    } else {
        text(format!("{known} of {count} base pairs lit"))
            .font(typo::small())
            .color(t.content_muted)
    };

    col()
        .key("dna-helix-3d-panel")
        .w(w + 16.0)
        .padding(8.0)
        .items_center()
        .gap(8.0)
        .radius(dim::RADIUS_CARD)
        .fill(t.content.alpha(0.025))
        .border(t.hair, t.stroke)
        .child(
            el().key("dna-helix-3d-canvas")
                .size(w, h)
                .child(canvas(shape).size(w, h)),
        )
        .child(caption_el)
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(button(
                    t,
                    "dna-helix-spin-toggle",
                    if s.dna.helix_paused {
                        "Spin 3D"
                    } else {
                        "Pause spin"
                    },
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(if s.dna.helix_paused {
                        &ic::PLAY
                    } else {
                        &ic::DNA
                    }),
                    None,
                    Some("Pause or resume the 3D DNA double-helix rotation"),
                    |st: &mut WatchmanState| st.dna.helix_paused = !st.dna.helix_paused,
                )),
        )
}
