//! Exact 1:1 pure-Rust GPU port of Watchman's `WeatherBox.tsx` + `index.css:4808-4880`:
//! - Clean flat `.is-embedded` layout (zero nested chunky boxes inside boxes!)
//! - Location pin icon + location name + right `Local {localTime}`
//! - Exact `34×34` `WeatherGlyph` (rain cloud + 3 blue drops / cloud + amber sun / sun + 8 rays) +
//!   `26px` bold temp + `{condition} · Feels {feelsLikeC}°C` + right `H {hi}° · L {lo}°` and blue
//!   `{activeHour.label}: {activeHour.temp}°C · {activeHour.rain}% rain`
//! - `Next 18h Temp & Rain` + `Peak {maxRain}% rain`, smooth cubic curve + real smooth vertical
//!   gradient filled area polygon + blue rain bars + interactive circular data points + clickable
//!   6-hour strip (`Now`, `+3h`, ...)
//! - 3-column compact `.wm-weather-gauges` (`Humidity`, `Wind`, `UV Index`) with exact proportional
//!   flex progress bars (works at ANY card width!)

#![forbid(unsafe_code)]

use rune::{Color, Cursor, El, LineCap, Shape, ShapeGradient, canvas, col, el, row, text};
use watchman_engine::LiveWeatherInfo;
use watchman_kit::wrap_row;
use watchman_theme::WatchmanTheme;

use super::visuals::{
    chart_blue, chart_muted, chart_orange, chart_sage, dot_circle, mono_text_style,
    sample_smooth_curve, ui_text_style,
};
use crate::state::WatchmanState;

fn location_pin_icon(color: Color) -> El {
    let sh = Shape::new()
        .view_box(24.0, 24.0)
        .stroke_svg(
            "M12 21s-6-5.4-6-10a6 6 0 1 1 12 0c0 4.6-6 10-6 10Z",
            1.15,
            LineCap::Round,
            color,
        )
        .stroke_svg(
            "M14.2 11a2.2 2.2 0 1 1-4.4 0 2.2 2.2 0 0 1 4.4 0Z",
            1.15,
            LineCap::Round,
            color,
        );
    canvas(sh).size(11.0, 11.0).shrink_by(0.0)
}

/// Exact `34×34` SVG `WeatherGlyph` from `WeatherBox.tsx:18-63`.
fn weather_glyph(t: &WatchmanTheme, condition: &str) -> El {
    let low = condition.to_ascii_lowercase();
    let sun_gold = Color::srgb_u8(0xFB, 0xBF, 0x24);
    let mut shape = Shape::new().view_box(36.0, 36.0);

    if low.contains("rain")
        || low.contains("drizzle")
        || low.contains("storm")
        || low.contains("shower")
    {
        let cloud_d = "M11 21h14a5 5 0 0 0 .8-9.9A7 7 0 0 0 12.2 9.8 5.5 5.5 0 0 0 11 21Z";
        shape = shape
            .fill_svg(cloud_d, t.content.alpha(0.22))
            .stroke_svg(cloud_d, 1.6, LineCap::Round, t.content)
            .line([13.0, 25.0], [11.5, 30.0], 1.8, LineCap::Round, chart_blue(t))
            .line([18.5, 25.0], [17.0, 30.0], 1.8, LineCap::Round, chart_blue(t))
            .line([24.0, 25.0], [22.5, 30.0], 1.8, LineCap::Round, chart_blue(t));
    } else if low.contains("cloud")
        || low.contains("overcast")
        || low.contains("fog")
        || low.contains("haze")
    {
        let cloud_d = "M12 25h13.5a4.5 4.5 0 0 0 .6-8.95A6.2 6.2 0 0 0 14 14.8 4.8 4.8 0 0 0 12 25Z";
        shape = dot_circle(shape, 15.0, 14.0, 5.0, sun_gold.alpha(0.90));
        shape = shape
            .fill_svg(cloud_d, t.content.alpha(0.20))
            .stroke_svg(cloud_d, 1.5, LineCap::Round, t.content);
    } else {
        shape = dot_circle(shape, 18.0, 18.0, 7.0, sun_gold);
        for (a, b) in [
            ([18.0, 4.0], [18.0, 7.5]),
            ([18.0, 28.5], [18.0, 32.0]),
            ([4.0, 18.0], [7.5, 18.0]),
            ([28.5, 18.0], [32.0, 18.0]),
            ([8.2, 8.2], [10.8, 10.8]),
            ([25.2, 25.2], [27.8, 27.8]),
            ([27.8, 8.2], [25.2, 10.8]),
            ([10.8, 25.2], [8.2, 27.8]),
        ] {
            shape = shape.line(a, b, 1.8, LineCap::Round, sun_gold);
        }
    }

    canvas(shape).size(34.0, 34.0).shrink_by(0.0)
}

/// Compact flat `.wm-w-gauge` with proportional `.grow(pct)` / `.grow(100 - pct)` bar.
fn weather_gauge(
    t: &WatchmanTheme,
    label: &'static str,
    value: String,
    pct: f32,
    fill_col: Color,
) -> El {
    let p = pct.clamp(0.0, 100.0);
    let fill_grow = p.max(0.0);
    let rest_grow = (100.0 - p).max(0.0);

    col()
        .min_w(0.0)
        .py(2.0)
        .gap(2.0)
        .child(
            text(label)
                .font(ui_text_style(10.0, 400.0))
                .color(t.content.alpha(0.55)),
        )
        .child(
            text(value)
                .font(mono_text_style(12.0, 600.0))
                .color(t.content),
        )
        .child(
            row()
                .w_full()
                .h(4.0)
                .mt(2.0)
                .radius(2.0)
                .clip_rounded(2.0)
                .fill(t.content.alpha(0.10))
                .children((fill_grow > 0.0).then(|| {
                    el().grow(fill_grow).h(4.0).radius(2.0).fill(fill_col)
                }))
                .children((rest_grow > 0.0).then(|| el().grow(rest_grow).h(4.0))),
        )
}

/// Exact 1:1 `WeatherBox` (`WeatherBox.tsx:76-275`, `.is-embedded` flat styling).
pub fn weather_box(
    s: &WatchmanState,
    t: &WatchmanTheme,
    card_id: &str,
    w: &LiveWeatherInfo,
) -> El {
    let hours: Vec<(String, f32, f32)> = w
        .hourly
        .iter()
        .take(6)
        .map(|h| (h.label.clone(), h.temp, h.rain))
        .collect();
    let sel_idx = s
        .uma
        .weather_hour_idx
        .get(card_id)
        .copied()
        .unwrap_or(0)
        .min(hours.len().saturating_sub(1));
    let active_hour = hours.get(sel_idx);
    let peak_rain = hours
        .iter()
        .map(|(_, _, r)| r.round() as u32)
        .max()
        .unwrap_or(0);

    let orange = chart_orange(t);
    let blue = chart_blue(t);
    let sage = chart_sage(t);
    let muted = chart_muted(t);
    let content_col = t.content;
    let bg_col = t.base;

    let uv_label = if w.uv_index >= 8.0 {
        "Very High"
    } else if w.uv_index >= 6.0 {
        "High"
    } else if w.uv_index >= 3.0 {
        "Moderate"
    } else {
        "Low"
    };
    let uv_pct = ((w.uv_index / 11.0) * 100.0).round().clamp(0.0, 100.0);
    let wind_pct = ((w.wind_kmph / 50.0) * 100.0).round().clamp(0.0, 100.0);

    // Interactive 18h smooth temperature curve + gradient area polygon + blue rain bars
    let curve_section = (!hours.is_empty()).then(|| {
        let hours_draw = hours.clone();
        let n_hrs = hours.len();
        let cid_hover = card_id.to_string();

        let chart_el = el()
            .key(format!("uma-w-curve-{card_id}"))
            .w_full()
            .h(58.0)
            .cursor(Cursor::Pointer)
            .on_pointer_move_local(move |st: &mut WatchmanState, ev, _| {
                if n_hrs <= 1 || ev.w <= 1.0 {
                    return;
                }
                let pad_x = 14.0_f32;
                let frac = ((ev.x - pad_x) / (ev.w - pad_x * 2.0).max(1.0)).clamp(0.0, 1.0);
                let idx = ((frac * (n_hrs - 1) as f32).round() as usize).min(n_hrs - 1);
                st.uma.weather_hour_idx.insert(cid_hover.clone(), idx);
            })
            .shape_with(move |[cw, ch], _| {
                let mut shape = Shape::new();
                if cw <= 8.0 || ch <= 8.0 || hours_draw.is_empty() {
                    return shape;
                }
                let min_t = hours_draw
                    .iter()
                    .map(|(_, temp, _)| *temp)
                    .fold(f32::INFINITY, f32::min)
                    - 2.0;
                let max_t = hours_draw
                    .iter()
                    .map(|(_, temp, _)| *temp)
                    .fold(f32::NEG_INFINITY, f32::max)
                    + 2.0;
                let span_t = (max_t - min_t).max(1.0);
                let pad_x = 14.0_f32;
                let baseline_y = ch - 6.0;
                let denom = hours_draw.len().saturating_sub(1).max(1) as f32;

                let mut nodes: Vec<[f32; 2]> = Vec::with_capacity(hours_draw.len());
                for (i, &(_, temp, rain)) in hours_draw.iter().enumerate() {
                    let x = if hours_draw.len() == 1 {
                        cw * 0.5
                    } else {
                        pad_x + (i as f32 / denom) * (cw - pad_x * 2.0)
                    };
                    let y = ch - 14.0 - ((temp - min_t) / span_t) * (ch - 26.0);
                    nodes.push([x, y]);
                    let rain_h = ((rain.clamp(0.0, 100.0) / 100.0) * 16.0).max(1.5);
                    shape = shape.rounded_rect(
                        [x - 4.0, baseline_y - rain_h, 8.0, rain_h],
                        2.0,
                        blue.alpha(if i == sel_idx { 0.52 } else { 0.25 }),
                    );
                }

                if nodes.len() >= 2 {
                    let smooth = sample_smooth_curve(&nodes, 14);
                    // Real smooth filled area polygon with vertical orange gradient (0.30 -> 0.02)
                    let mut area = smooth.clone();
                    area.push([nodes.last().unwrap()[0], baseline_y]);
                    area.push([nodes[0][0], baseline_y]);
                    shape = shape.fill_gradient(
                        area,
                        ShapeGradient::linear(
                            [0.0, 0.0],
                            [0.0, ch],
                            [(0.0, orange.alpha(0.30)), (1.0, orange.alpha(0.02))],
                        ),
                    );
                    shape = shape.stroke(smooth, 2.0, orange);
                }

                // Data point circles: active orange r=4.0 with background ring; inactive r=2.6
                for (i, &[nx, ny]) in nodes.iter().enumerate() {
                    if i == sel_idx {
                        shape = dot_circle(shape, nx, ny, 5.2, bg_col);
                        shape = dot_circle(shape, nx, ny, 4.0, orange);
                    } else {
                        shape = dot_circle(shape, nx, ny, 3.8, bg_col);
                        shape = dot_circle(shape, nx, ny, 2.6, content_col);
                    }
                }
                shape
            });

        // Clickable 6-hour strip (`.wm-weather-hours`)
        let hour_strip = el()
            .w_full()
            .mt(4.0)
            .equal_columns(hours.len().max(1))
            .gap(2.0)
            .children(hours.iter().enumerate().map(|(idx, (lbl, temp, _))| {
                let active = idx == sel_idx;
                let cid = card_id.to_string();
                el().key(format!("uma-w-hr-{card_id}-{idx}"))
                    .role("button")
                    .min_w(0.0)
                    .px(2.0)
                    .py(2.0)
                    .radius(4.0)
                    .cursor(Cursor::Pointer)
                    .fill(if active {
                        t.content.alpha(0.10)
                    } else {
                        Color::TRANSPARENT
                    })
                    .hover(t.content.alpha(0.06))
                    .on_press(move |st: &mut WatchmanState| {
                        st.uma.weather_hour_idx.insert(cid.clone(), idx);
                    })
                    .child(
                        col()
                            .w_full()
                            .center()
                            .gap(1.0)
                            .child(
                                text(lbl.clone())
                                    .font(ui_text_style(10.0, if active { 600.0 } else { 400.0 }))
                                    .color(if active { t.content } else { muted })
                                    .truncate(),
                            )
                            .child(
                                text(format!("{temp:.0}°"))
                                    .font(mono_text_style(10.0, if active { 600.0 } else { 400.0 }))
                                    .color(t.content.alpha(0.85)),
                            ),
                    )
            }));

        col()
            .w_full()
            .pt(6.0)
            .pb(4.0)
            .mb(8.0)
            .border_sides([1.0, 0.0, 1.0, 0.0], t.content.alpha(0.08))
            .child(
                row()
                    .w_full()
                    .mb(4.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        text("Next 18h Temp & Rain")
                            .font(ui_text_style(10.0, 400.0))
                            .color(t.content.alpha(0.55)),
                    )
                    .child(
                        text(format!("Peak {peak_rain}% rain"))
                            .font(mono_text_style(10.0, 400.0))
                            .color(t.content.alpha(0.55)),
                    ),
            )
            .child(chart_el)
            .child(hour_strip)
    });

    col()
        .key(format!("uma-weather-box-{card_id}"))
        .w_full()
        .pt(10.0)
        .mt(2.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], t.content.alpha(0.10))
        // 1. Location pin + location name + right Local time
        .child(
            wrap_row(8.0)
                .w_full()
                .mb(8.0)
                .center_y()
                .justify_between()
                .child(
                    row()
                        .min_w(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(location_pin_icon(t.accent))
                        .child(
                            text(w.location.clone())
                                .font(ui_text_style(11.0, 500.0))
                                .color(t.content.alpha(0.85))
                                .truncate(),
                        ),
                )
                .children((!w.local_time.is_empty()).then(|| {
                    text(format!("Local {}", w.local_time))
                        .font(mono_text_style(10.5, 400.0))
                        .color(t.content.alpha(0.55))
                })),
        )
        // 2. Hero `34×34` WeatherGlyph + `26px` temp + condition/feels + right H/L & active hour
        .child(
            wrap_row(8.0)
                .w_full()
                .mb(10.0)
                .center_y()
                .justify_between()
                .child(
                    row()
                        .min_w(0.0)
                        .center_y()
                        .gap(10.0)
                        .child(weather_glyph(t, &w.condition))
                        .child(
                            col()
                                .min_w(0.0)
                                .gap(2.0)
                                .child(
                                    text(format!("{:.0}°C", w.temp_c))
                                        .font(ui_text_style(26.0, 600.0))
                                        .color(t.content),
                                )
                                .child(
                                    text(format!(
                                        "{} · Feels {:.0}°C",
                                        w.condition, w.feels_like_c
                                    ))
                                    .font(ui_text_style(11.5, 400.0))
                                    .color(t.content.alpha(0.65))
                                    .truncate(),
                                ),
                        ),
                )
                .child(
                    col()
                        .items_end()
                        .gap(2.0)
                        .child(
                            text(format!("H {:.0}° · L {:.0}°", w.hi_c, w.lo_c))
                                .font(mono_text_style(11.0, 400.0))
                                .color(t.content.alpha(0.60)),
                        )
                        .children(active_hour.map(|(lbl, temp, rain)| {
                            text(format!("{lbl}: {temp:.0}°C · {rain:.0}% rain"))
                                .font(mono_text_style(10.5, 400.0))
                                .color(blue)
                        })),
                ),
        )
        // 3. Flat `.wm-weather-curve-wrap`
        .children(curve_section)
        // 4. Flat 3-column `.wm-weather-gauges`
        .child(
            el().w_full()
                .auto_fit_columns(96.0)
                .gap(10.0)
                .child(weather_gauge(
                    t,
                    "Humidity",
                    format!("{:.0}%", w.humidity_pct),
                    w.humidity_pct,
                    blue,
                ))
                .child(weather_gauge(
                    t,
                    "Wind",
                    format!("{:.0} km/h", w.wind_kmph),
                    wind_pct,
                    sage,
                ))
                .child(weather_gauge(
                    t,
                    "UV Index",
                    format!("{:.0} · {uv_label}", w.uv_index),
                    uv_pct,
                    orange,
                )),
        )
}
