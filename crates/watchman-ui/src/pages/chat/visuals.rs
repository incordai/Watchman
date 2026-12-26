//! Native Rune GPU visualizations for UMA Chat inline cards (zero WebView, zero HTML canvas):
//! - `greeting_dot_art` (`GreetingDotArt.tsx`: 4-slot Morning / Afternoon / Evening / Night dot matrix + daily spark)
//! - `radar_chart_box` (`RadarChartBox.tsx` 1:1 port in `visuals_radar.rs`)
//! - `weather_box` (`WeatherBox.tsx` 1:1 port in `visuals_weather.rs`)
//! - `news_box` & `docs_box` (`NewsBox.tsx` & `DocsBox.tsx` 1:1 port in `visuals_news.rs`)

#![forbid(unsafe_code)]

use rune::{Color, El, Family, Shape, TextStyle, canvas, col, el, row, text};
use watchman_engine::{GreetingSlot, pick_greeting_spark};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, badge, button};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub use super::visuals_news::{docs_box, news_box};
pub use super::visuals_radar::radar_chart_box;
pub use super::visuals_weather::weather_box;

// ── Exact `--wm-chart-*` CSS variables from `src/styles/index.css:4328-4342` ──

pub(super) fn chart_blue(t: &WatchmanTheme) -> Color {
    if t.dark {
        Color::srgb_u8(0x39, 0x87, 0xE5)
    } else {
        Color::srgb_u8(0x25, 0x6E, 0xC9)
    }
}

pub(super) fn chart_orange(t: &WatchmanTheme) -> Color {
    if t.dark {
        Color::srgb_u8(0xE0, 0x65, 0x38)
    } else {
        Color::srgb_u8(0xD9, 0x52, 0x24)
    }
}

pub(super) fn chart_sage(t: &WatchmanTheme) -> Color {
    if t.dark {
        rune::oklch(0.74, 0.085, 152.0)
    } else {
        rune::oklch(0.52, 0.095, 152.0)
    }
}

pub(super) fn chart_violet(t: &WatchmanTheme) -> Color {
    if t.dark {
        Color::srgb_u8(0xA7, 0x8B, 0xFA)
    } else {
        Color::srgb_u8(0x7C, 0x3A, 0xED)
    }
}

pub(super) fn chart_muted(t: &WatchmanTheme) -> Color {
    if t.dark {
        t.content.alpha(0.60)
    } else {
        t.content.alpha(0.64)
    }
}

pub(super) fn chart_grid(t: &WatchmanTheme) -> Color {
    if t.dark {
        t.content.alpha(0.10)
    } else {
        t.content.alpha(0.11)
    }
}

// ── Shared Typography & Geometry Helpers ─────────────────────────────────

pub(super) fn ui_text_style(base_size: f32, weight: f32) -> TextStyle {
    let sz = (base_size * watchman_theme::font_scale_factor()).clamp(8.5, 32.0);
    let st = TextStyle::new(sz, weight);
    match watchman_theme::ui_font().family_name() {
        Some(name) => st.family(Family::Named(name)),
        None => st,
    }
}

pub(super) fn mono_text_style(base_size: f32, weight: f32) -> TextStyle {
    let sz = (base_size * watchman_theme::font_scale_factor()).clamp(8.5, 32.0);
    TextStyle::new(sz, weight).family(Family::Named("Geist Mono"))
}

pub(super) fn dot_circle(shape: Shape, cx: f32, cy: f32, r: f32, color: Color) -> Shape {
    shape.rounded_rect([cx - r, cy - r, r * 2.0, r * 2.0], r, color)
}

/// Exact horizontal-tangent cubic Bezier curve sampling matching
/// `buildSmoothPath` (`RadarChartBox.tsx`) and `buildSmoothCurve` (`WeatherBox.tsx`):
/// `C cx p0.y, cx p1.y, p1.x p1.y` where `cx = (p0.x + p1.x) / 2`.
pub(super) fn sample_smooth_curve(pts: &[[f32; 2]], steps_per_seg: usize) -> Vec<[f32; 2]> {
    if pts.len() <= 1 {
        return pts.to_vec();
    }
    let steps = steps_per_seg.max(2);
    let mut out = Vec::with_capacity((pts.len() - 1) * steps + 1);
    for seg in 0..(pts.len() - 1) {
        let p0 = pts[seg];
        let p1 = pts[seg + 1];
        let cx = (p0[0] + p1[0]) * 0.5;
        for k in 0..=steps {
            if seg > 0 && k == 0 {
                continue;
            }
            let u = k as f32 / steps as f32;
            let inv = 1.0 - u;
            let inv2 = inv * inv;
            let u2 = u * u;
            let x = inv2 * inv * p0[0]
                + 3.0 * inv2 * u * cx
                + 3.0 * inv * u2 * cx
                + u2 * u * p1[0];
            let y = inv2 * inv * p0[1]
                + 3.0 * inv2 * u * p0[1]
                + 3.0 * inv * u2 * p1[1]
                + u2 * u * p1[1];
            out.push([x, y]);
        }
    }
    out
}

/// Exact `.wm-dir-pill` / `.wm-dir-up` / `.wm-dir-down` / `.wm-dir-neutral` pill
/// from `src/styles/index.css:4564-4590`.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum DirTone {
    Up,
    Down,
    Neutral,
}

pub(super) fn dir_pill(t: &WatchmanTheme, label: impl Into<String>, tone: DirTone) -> El {
    let (bg, fg) = match tone {
        DirTone::Up => {
            let c = chart_sage(t);
            (c.alpha(0.18), c)
        }
        DirTone::Down => {
            let c = chart_orange(t);
            (c.alpha(0.18), c)
        }
        DirTone::Neutral => (t.content.alpha(0.12), chart_muted(t)),
    };
    row()
        .shrink_by(0.0)
        .px(6.0)
        .py(2.0)
        .center()
        .radius(9.0)
        .fill(bg)
        .child(
            text(label.into())
                .font(ui_text_style(10.0, 700.0).tracking(0.3))
                .color(fg),
        )
}

/// 4-slot interactive dot-field picture (`GreetingDotArt.tsx` + `dotField.ts` + `dotArt.ts`)
/// with real 640×440 sampled scenes (sun/moon/mug/stars + full robot `agentFace`),
/// live 60 FPS pointer/touch repulsion springs, click ripple burst, and travelling light pulses.
pub fn greeting_dot_art(
    s: &WatchmanState,
    t: &WatchmanTheme,
    card_id: &str,
    slot: GreetingSlot,
    date_key: &str,
    assistant_name: &str,
    spark_override: Option<&str>,
) -> El {
    let offset = s.uma.spark_offset.get(card_id).copied().unwrap_or(0);
    let (spark_kind, spark_default) = pick_greeting_spark(slot, date_key, offset);
    let display_spark = if offset == 0 {
        spark_override
            .filter(|x| !x.trim().is_empty())
            .unwrap_or(spark_default)
    } else {
        spark_default
    };

    // Exact 640:440 aspect ratio (`146 × 100` px) so every detail of the scene + touch physics shines!
    let w = 146.0_f32;
    let h = 100.0_f32;
    let field_key = format!("{card_id}:{}", slot.api_key());
    let shape = if let Some(sim) = s.uma.dot_fields.get(&field_key) {
        sim.build_shape(t, w, h)
    } else {
        super::dot_field::DotFieldSim::new(slot).build_shape(t, w, h)
    };

    let fk_move = field_key.clone();
    let fk_leave = field_key.clone();
    let fk_press = field_key.clone();
    let art_stage = el()
        .key(format!("uma-dot-stage-{card_id}"))
        .size(w, h)
        .shrink_by(0.0)
        .help("Move pointer or click across the dots")
        .on_pointer_move_local(move |st: &mut WatchmanState, ev, _| {
            let mx = (ev.x / ev.w.max(1.0)).clamp(0.0, 1.0) * super::dot_field::FULL_W;
            let my = (ev.y / ev.h.max(1.0)).clamp(0.0, 1.0) * super::dot_field::FULL_H;
            let sim = st
                .uma
                .dot_fields
                .entry(fk_move.clone())
                .or_insert_with(|| super::dot_field::DotFieldSim::new(slot));
            sim.pointer = Some([mx, my]);
        })
        .on_hover_change(move |st: &mut WatchmanState, over, _| {
            if !over
                && let Some(sim) = st.uma.dot_fields.get_mut(&fk_leave)
            {
                sim.pointer = None;
            }
        })
        .on_press(move |st: &mut WatchmanState| {
            let sim = st
                .uma
                .dot_fields
                .entry(fk_press.clone())
                .or_insert_with(|| super::dot_field::DotFieldSim::new(slot));
            let [cx, cy] = sim
                .pointer
                .unwrap_or([super::dot_field::FULL_W * 0.5, super::dot_field::FULL_H * 0.5]);
            sim.impulse(cx, cy);
        })
        .child(canvas(shape).size(w, h));

    let cid_next = card_id.to_string();
    row()
        .key(format!("uma-greeting-{card_id}"))
        .w_full()
        .gap(12.0)
        .center_y()
        .child(art_stage)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(4.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(6.0)
                        .child(
                            row()
                                .center_y()
                                .gap(6.0)
                                .child(text(slot.label()).font(typo::label()).color(t.content))
                                .child(badge(t, assistant_name.to_string(), t.accent)),
                        )
                        .child(button(
                            t,
                            format!("uma-spark-next-{card_id}"),
                            if spark_kind == "joke" { "Smile" } else { "Quote" },
                            ButtonKind::Ghost,
                            ButtonSize::Xs,
                            Some(&ic::REFRESH),
                            None,
                            Some("Show another quote or light joke"),
                            move |st: &mut WatchmanState| {
                                let e = st.uma.spark_offset.entry(cid_next.clone()).or_insert(0);
                                *e = e.wrapping_add(1);
                            },
                        )),
                )
                .child(
                    text(display_spark.to_string())
                        .font(typo::small())
                        .color(t.content_secondary)
                        .wrap(),
                )
                .child(text(slot.subtitle()).font(typo::badge()).color(t.content_faint)),
        )
}
