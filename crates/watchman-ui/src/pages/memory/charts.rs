//! Native Rune GPU chart primitives for Watchman Memory pages (1:1 `charts.tsx`):
//! - 270° instrument `gauge_270`
//! - Smooth cumulative `area_chart`
//! - Segmented `donut_chart`
//! - Horizontal `rank_bars`
//! - 7-bucket `histogram_bars`
//! - `tile`, `stat_tile`, and exact semantic `kind_color` palette.
//!
//! Strictly adheres to the unified transparent neumorphic-glass design system.

#![forbid(unsafe_code)]

use std::f32::consts::{PI, TAU};

use rune::{Color, El, Shape, canvas, col, el, row, text};
use watchman_engine::{CountRow, DegreeBucket, GrowthPoint};
use watchman_kit::{neu_inset, neu_raised};
use watchman_theme::{WatchmanTheme, dim, typo};

/// Exact semantic node/chart colors matching `D:\Projects\watchman\src\features\memory\ui\charts.tsx`.
pub fn kind_color(kind: &str) -> Color {
    match kind.to_ascii_lowercase().as_str() {
        "conversation" | "session" | "chat" => Color::srgb_u8(0x70, 0xA5, 0xFF),
        "file" | "code" | "module" => Color::srgb_u8(0x4E, 0xC9, 0xA3),
        "folder" | "dir" | "directory" => Color::srgb_u8(0xEA, 0xB3, 0x08),
        "tag" | "label" => Color::srgb_u8(0xC0, 0x84, 0xFC),
        "topic" | "subject" => Color::srgb_u8(0xF4, 0x72, 0xB6),
        "project" | "repo" | "workspace" => Color::srgb_u8(0x38, 0xBD, 0xF8),
        "company" | "org" | "organization" => Color::srgb_u8(0xFB, 0x92, 0x3C),
        "person" | "contact" | "user" => Color::srgb_u8(0xF5, 0x9E, 0x0B),
        "rule" | "fact" | "belief" | "lesson" => Color::srgb_u8(0xA3, 0xE6, 0x35),
        "finding" | "issue" | "error" => Color::srgb_u8(0xF8, 0x71, 0x71),
        _ => Color::srgb_u8(0x94, 0xA3, 0xB8),
    }
}

pub fn amber_color() -> Color {
    Color::srgb_u8(0xF5, 0x9E, 0x0B)
}

pub fn circle_op(shape: Shape, cx: f32, cy: f32, r: f32, color: Color) -> Shape {
    if r <= 0.1 {
        return shape;
    }
    shape.rounded_rect([cx - r, cy - r, r * 2.0, r * 2.0], r, color)
}

pub fn format_compact(n: usize) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 10_000 {
        format!("{:.1}k", n as f64 / 1_000.0)
    } else if n >= 1_000 {
        format!("{},{:03}", n / 1000, n % 1000)
    } else {
        n.to_string()
    }
}

/// Formats a Unix timestamp (seconds) as `"MMM D"` (e.g. `"Dec 21"`) using civil calendar math.
pub fn format_short_date(ts_sec: i64) -> String {
    if ts_sec <= 0 {
        return String::new();
    }
    let days = ts_sec.div_euclid(86_400);
    // Howard Hinnant civil_from_days algorithm
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let m_name = MONTHS.get((m.saturating_sub(1)) as usize).copied().unwrap_or("");
    format!("{m_name} {d}")
}

pub fn tile(t: &WatchmanTheme, title: Option<&str>, aside: Option<&str>, body: El) -> El {
    let mut inner = col().w_full().min_w(0.0).clip_x().padding(16.0).gap(10.0);
    if title.is_some() || aside.is_some() {
        inner = inner.child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .children(title.map(|tt| {
                    text(tt.to_string())
                        .font(typo::label())
                        .color(t.content)
                        .min_w(0.0)
                        .truncate()
                }))
                .children(aside.map(|aa| {
                    text(aa.to_string())
                        .font(typo::small())
                        .color(t.content_muted)
                        .shrink_by(0.0)
                })),
        );
    }
    inner = inner.child(body);
    neu_raised(inner, t, dim::RADIUS_CARD)
}

/// 270° instrument arc dial rendered natively on the GPU (`-225°` to `+45°`).
pub fn gauge_270(
    t: &WatchmanTheme,
    value_text: impl Into<String>,
    sub_label: impl Into<String>,
    fraction: f32,
    color: Color,
) -> El {
    let frac = fraction.clamp(0.0, 1.0);
    let track_color = t.content.alpha(0.11);
    let glow_color = color.alpha(0.26);
    let size = if watchman_theme::is_compact_viewport() {
        92.0_f32
    } else {
        112.0_f32
    };
    let cx = size * 0.5;
    let cy = size * 0.54;
    let r = size * 0.375;
    let start_deg = 135.0_f32;
    let sweep_deg = 270.0_f32;

    let track_pts: Vec<[f32; 2]> = (0..=48)
        .map(|i| {
            let a = (start_deg + sweep_deg * (i as f32 / 48.0)).to_radians();
            [cx + a.cos() * r, cy + a.sin() * r]
        })
        .collect();
    let mut shape = Shape::new().stroke(track_pts, 6.5, track_color);

    if frac > 0.004 {
        let steps = ((48.0 * frac).ceil() as usize).max(2);
        let fill_pts: Vec<[f32; 2]> = (0..=steps)
            .map(|i| {
                let a = (start_deg + sweep_deg * frac * (i as f32 / steps as f32)).to_radians();
                [cx + a.cos() * r, cy + a.sin() * r]
            })
            .collect();
        let last = fill_pts.last().copied();
        shape = shape
            .stroke(fill_pts.clone(), 11.0, glow_color)
            .stroke(fill_pts, 6.5, color);
        if let Some([ex, ey]) = last {
            shape = circle_op(shape, ex, ey, 4.2, color);
        }
    }

    let val_str = value_text.into();
    let sub_str = sub_label.into();

    col()
        .w_full()
        .min_w(0.0)
        .items_center()
        .gap(4.0)
        .child(
            el().size(size, size)
                .child(canvas(shape).size(size, size))
                .child(
                    col()
                        .pin(Some(0.0), None, None, Some(0.0))
                        .size(size, size)
                        .center()
                        .pt(4.0)
                        .child(text(val_str).font(typo::title()).color(t.content)),
                ),
        )
        .children((!sub_str.is_empty()).then(|| {
            text(sub_str)
                .font(typo::small())
                .color(t.content_muted)
                .truncate()
        }))
}

/// Cumulative growth area chart rendered natively on the GPU.
pub fn area_chart(t: &WatchmanTheme, points: &[GrowthPoint], color: Color) -> El {
    let w = (watchman_theme::viewport_width() - 360.0).clamp(240.0, 680.0);
    let h = 152.0_f32;
    let pad_l = 10.0_f32;
    let pad_r = 10.0_f32;
    let pad_t = 12.0_f32;
    let pad_b = 14.0_f32;
    let inner_w = w - pad_l - pad_r;
    let inner_h = h - pad_t - pad_b;

    if points.is_empty() {
        return el().w_full().h(120.0).center().child(
            text("No dated memories yet.")
                .font(typo::small())
                .color(t.content_muted),
        );
    }

    let max_v = points.iter().map(|p| p.v).max().unwrap_or(1).max(1) as f32;

    let mut shape = Shape::new();
    for gi in 0..=3 {
        let gy = pad_t + inner_h * (gi as f32 / 3.0);
        shape = shape.stroke(vec![[pad_l, gy], [w - pad_r, gy]], 1.0, t.content.alpha(0.06));
    }

    let n = points.len();
    let coords: Vec<[f32; 2]> = points
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let x = if n == 1 {
                pad_l + inner_w * 0.5
            } else {
                pad_l + inner_w * (i as f32 / (n - 1) as f32)
            };
            let y = pad_t + inner_h * (1.0 - (p.v as f32 / max_v));
            [x, y]
        })
        .collect();

    if coords.len() >= 2 {
        let base_y = pad_t + inner_h;
        let mut poly = Vec::with_capacity(coords.len() + 2);
        poly.push([coords[0][0], base_y]);
        poly.extend_from_slice(&coords);
        poly.push([coords[coords.len() - 1][0], base_y]);
        shape = shape
            .fill(poly, color.alpha(0.14))
            .stroke(coords.clone(), 2.2, color);
    }
    if let Some(&[ex, ey]) = coords.last() {
        shape = circle_op(shape, ex, ey, 6.0, color.alpha(0.24));
        shape = circle_op(shape, ex, ey, 3.2, color);
    }

    let first_lbl = points.first().map(|p| format_short_date(p.t)).unwrap_or_default();
    let mid_lbl = points
        .get(points.len() / 2)
        .map(|p| format_short_date(p.t))
        .unwrap_or_default();
    let last_lbl = points.last().map(|p| format_short_date(p.t)).unwrap_or_default();

    col()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .child(el().w_full().min_w(0.0).clip_x().child(canvas(shape).size(w, h)))
        .child(
            row()
                .w_full()
                .justify_between()
                .child(text(first_lbl).font(typo::small()).color(t.content_muted))
                .child(text(mid_lbl).font(typo::small()).color(t.content_muted))
                .child(text(last_lbl).font(typo::small()).color(t.content_muted)),
        )
}

/// Segmented donut ring + right-side legend matching `OverviewPage.tsx`.
pub fn donut_chart(t: &WatchmanTheme, rows: &[CountRow]) -> El {
    let total: usize = rows.iter().map(|r| r.value).sum();
    if total == 0 {
        return el().w_full().h(120.0).center().child(
            text("No items yet.")
                .font(typo::small())
                .color(t.content_muted),
        );
    }

    let size = 128.0_f32;
    let cx = size * 0.5;
    let cy = size * 0.5;
    let r = 46.0_f32;
    let mut shape = Shape::new();
    let mut angle = -PI * 0.5;
    for row_item in rows {
        let frac = row_item.value as f32 / total as f32;
        let sweep = (frac * TAU - 0.045).max(0.05);
        let steps = ((sweep * 14.0).ceil() as usize).max(3);
        let pts: Vec<[f32; 2]> = (0..=steps)
            .map(|i| {
                let a = angle + sweep * (i as f32 / steps as f32);
                [cx + a.cos() * r, cy + a.sin() * r]
            })
            .collect();
        shape = shape.stroke(pts, 11.0, kind_color(&row_item.label));
        angle += frac * TAU;
    }

    let mut legend = col().grow(1.0).min_w(0.0).gap(6.0);
    for item in rows {
        let pct = ((item.value as f64 / total as f64) * 100.0).round() as usize;
        legend = legend.child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .min_w(0.0)
                        .center_y()
                        .gap(7.0)
                        .child(el().size(8.0, 8.0).radius(4.0).fill(kind_color(&item.label)))
                        .child(
                            text(item.label.clone())
                                .font(typo::small())
                                .color(t.content_secondary),
                        ),
                )
                .child(
                    text(format!("{} ({pct}%)", format_compact(item.value)))
                        .font(typo::small())
                        .color(t.content_muted),
                ),
        );
    }

    row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .flex_wrap()
        .gap(16.0)
        .child(
            el().size(size, size)
                .shrink_by(0.0)
                .child(canvas(shape).size(size, size))
                .child(
                    col()
                        .pin(Some(0.0), None, None, Some(0.0))
                        .size(size, size)
                        .center()
                        .gap(1.0)
                        .child(text(format_compact(total)).font(typo::title()).color(t.content))
                        .child(text("total").font(typo::small()).color(t.content_muted)),
                ),
        )
        .child(legend)
}

/// Horizontal proportional rank bars.
pub fn rank_bars<S: 'static>(
    t: &WatchmanTheme,
    rows: &[CountRow],
    bar_color: Color,
    on_click_row: Option<fn(&mut S, String)>,
) -> El {
    if rows.is_empty() {
        return el().w_full().py(18.0).center().child(
            text("Nothing recorded yet.")
                .font(typo::small())
                .color(t.content_muted),
        );
    }
    let max_v = rows.iter().map(|r| r.value).max().unwrap_or(1).max(1) as f32;
    let mut list = col().w_full().min_w(0.0).gap(8.0);
    for (idx, item) in rows.iter().enumerate() {
        let pct = (item.value as f32 / max_v).clamp(0.04, 1.0);
        let rest = (1.0 - pct).max(0.0);
        let row_body = col()
            .w_full()
            .min_w(0.0)
            .gap(4.0)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        text(item.label.clone())
                            .font(typo::small())
                            .color(t.content)
                            .min_w(0.0)
                            .truncate(),
                    )
                    .child(
                        text(format_compact(item.value))
                            .font(typo::small())
                            .color(t.content_muted)
                            .shrink_by(0.0),
                    ),
            )
            .child(neu_inset(
                row()
                    .w_full()
                    .h(6.0)
                    .child(
                        el().grow(pct)
                            .h(6.0)
                            .radius(3.0)
                            .fill(bar_color.alpha(0.82)),
                    )
                    .children((rest > 0.001).then(|| el().grow(rest).h(6.0))),
                t,
                4.0,
            ));

        if let Some(cb) = on_click_row {
            let lbl = item.label.clone();
            list = list.child(
                el().key(format!("rank-bar-{idx}"))
                    .role("button")
                    .w_full()
                    .px(6.0)
                    .py(4.0)
                    .radius(6.0)
                    .hover(t.selection_subtle)
                    .on_press(move |s: &mut S| cb(s, lbl.clone()))
                    .child(row_body),
            );
        } else {
            list = list.child(row_body);
        }
    }
    list
}

/// 7-bucket vertical degree histogram matching `OverviewPage.tsx`.
pub fn histogram_bars(t: &WatchmanTheme, buckets: &[DegreeBucket], color: Color) -> El {
    let max_v = buckets.iter().map(|b| b.value).max().unwrap_or(1).max(1) as f32;
    let max_bar_h = 84.0_f32;

    let mut cols = row().w_full().min_w(0.0).gap(10.0).items_end();
    for b in buckets {
        let h = if b.value == 0 {
            3.0
        } else {
            ((b.value as f32 / max_v) * max_bar_h).max(6.0)
        };
        cols = cols.child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .items_center()
                .gap(5.0)
                .child(
                    text(if b.value > 0 {
                        format_compact(b.value)
                    } else {
                        String::new()
                    })
                    .font(typo::small())
                    .color(t.content_muted),
                )
                .child(
                    el().w_full()
                        .h(max_bar_h)
                        .justify_end()
                        .items_center()
                        .child(
                            el().w_full()
                                .max_w(38.0)
                                .h(h)
                                .radius(4.0)
                                .fill(if b.value > 0 {
                                    color.alpha(0.78)
                                } else {
                                    t.content.alpha(0.08)
                                }),
                        ),
                )
                .child(
                    text(b.label.clone())
                        .font(typo::small())
                        .color(t.content_secondary),
                ),
        );
    }
    cols
}

pub fn stat_tile(t: &WatchmanTheme, label: &str, value: impl Into<String>, sub: Option<&str>) -> El {
    el().grow(1.0).min_w(0.0).child(neu_inset(
        col()
            .w_full()
            .min_w(0.0)
            .px(12.0)
            .py(10.0)
            .gap(3.0)
            .child(text(label.to_string()).font(typo::small()).color(t.content_muted))
            .child(text(value.into()).font(typo::title()).color(t.content))
            .children(sub.map(|s| text(s.to_string()).font(typo::small()).color(t.content_muted))),
        t,
        dim::RADIUS_CHIP,
    ))
}
