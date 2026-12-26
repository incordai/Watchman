//! Exact 1:1 pure-Rust GPU port of Watchman's `RadarChartBox.tsx` + `index.css:4492-4805`:
//! - Layout rules: >=3 assets horizontal `.wm-asset-tabs-bar` (MiniSparkline + symbol + signed % +
//!   `▲ UP`/`▼ DN`/`• FLAT` pill), ==2 assets stacked `.wm-two-asset-stack` (compact H=132),
//!   ==1 asset single full chart (H=162)
//! - Exact `AiOutlookBadge`: 3-segment semi-circular gauge + rotated needle + bull/neutral/bear bar +
//!   up to 3 colored-dot signal pills
//! - Exact toolbar: `24H | 7D | 30D` pills + `AI Outlook On/Off` toggle + live hover `EMA20 / RSI / MACD`
//! - Exact Main Price Chart: smooth cubic Bezier Price + dashed violet EMA20 + translucent blue
//!   gradient area + volume histogram + AI projection cone + Y-axis scale ticks + interactive hover
//!   crosshair & top-left floating callout pill
//! - Exact 2-column Subcharts Grid: `RSI (14)` (30..70 band, dashed 70/30 lines, smooth curve,
//!   right `46×30` semi-circular RSI arc gauge) + `MACD (12,26,9)` (zero line, sage/orange histogram,
//!   blue MACD & orange Signal lines)
//! - Exact 3-column Levels Grid: `Day Range`, `52W Position`, `Rel. Volume` with gradient fill bar
//!   and circular `.wm-range-pin` marker

#![forbid(unsafe_code)]

use std::f32::consts::{FRAC_PI_2, PI};

use rune::{
    Color, Cursor, El, LineCap, Shape, ShapeGradient, StrokeStyle, canvas, col, el, row, text,
};
use watchman_engine::{AiOutlookInfo, RadarAssetData};
use watchman_kit::wrap_row;
use watchman_theme::WatchmanTheme;

use super::visuals::{
    DirTone, chart_blue, chart_grid, chart_muted, chart_orange, chart_sage, chart_violet,
    dir_pill, dot_circle, mono_text_style, sample_smooth_curve, ui_text_style,
};
use crate::state::WatchmanState;

// ── Formatting Helpers (exact port of `RadarChartBox.tsx:21-69`) ─────────

fn currency_prefix(currency: &str) -> &'static str {
    match currency.to_ascii_uppercase().as_str() {
        "INR" => "₹",
        "GBP" | "GBX" => "£",
        "EUR" => "€",
        "JPY" | "CNY" => "¥",
        "HKD" => "HK$",
        "CAD" => "C$",
        "AUD" => "A$",
        "KRW" => "₩",
        _ => "$",
    }
}

fn fmt_with_commas(v: f32, max_decimals: usize) -> String {
    let neg = v < 0.0;
    let abs = v.abs();
    let raw = match max_decimals {
        0 => format!("{abs:.0}"),
        1 => {
            let s = format!("{abs:.1}");
            s.strip_suffix(".0").unwrap_or(&s).to_string()
        }
        _ => {
            let s = format!("{abs:.2}");
            let s = s.trim_end_matches('0');
            s.strip_suffix('.').unwrap_or(s).to_string()
        }
    };
    let (int_part, frac_part) = match raw.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (raw.as_str(), None),
    };
    let mut grouped = String::with_capacity(int_part.len() + int_part.len() / 3 + 2);
    if neg {
        grouped.push('-');
    }
    for (idx, ch) in int_part.chars().enumerate() {
        let rem = int_part.len() - idx;
        if idx > 0 && rem % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(ch);
    }
    if let Some(f) = frac_part {
        grouped.push('.');
        grouped.push_str(f);
    }
    grouped
}

fn fmt_price(v: f32, currency: &str, asset_class: &str, symbol: &str) -> String {
    if !v.is_finite() {
        return "--".into();
    }
    let upper = symbol.to_ascii_uppercase();
    if asset_class.eq_ignore_ascii_case("yield")
        || matches!(upper.as_str(), "^TNX" | "^TYX" | "^FVX" | "^IRX")
    {
        return format!("{v:.3}%");
    }
    if asset_class.eq_ignore_ascii_case("index")
        || upper.starts_with('^')
        || matches!(upper.as_str(), "000001.SS" | "399001.SZ")
    {
        return if v.abs() >= 1000.0 {
            fmt_with_commas(v, 2)
        } else {
            format!("{v:.2}")
        };
    }
    if currency == "GBp" {
        let num = if v.abs() >= 1000.0 {
            fmt_with_commas(v, 1)
        } else {
            format!("{v:.2}")
        };
        return format!("{num}p");
    }
    let prefix = currency_prefix(currency);
    if v.abs() >= 1000.0 {
        format!("{prefix}{}", fmt_with_commas(v, 0))
    } else if v.abs() >= 10.0 {
        format!("{prefix}{v:.2}")
    } else {
        format!("{prefix}{v:.4}")
    }
}

fn fmt_signed_pct(v: f32) -> String {
    format!("{}{:.2}%", if v >= 0.0 { "+" } else { "" }, v)
}

// ── Technical Indicator Math (`marketData.ts` 1:1 port) ──────────────────

fn ema_series(values: &[f32], period: usize) -> Vec<f32> {
    if values.is_empty() {
        return Vec::new();
    }
    let p = period.max(1) as f32;
    let k = 2.0 / (p + 1.0);
    let mut out = Vec::with_capacity(values.len());
    out.push(values[0]);
    for &v in &values[1..] {
        let prev = *out.last().unwrap_or(&v);
        out.push(v * k + prev * (1.0 - k));
    }
    out
}

fn rsi_series_wilder(closes: &[f32], period: usize) -> Vec<Option<f32>> {
    let mut out = vec![None; closes.len()];
    if closes.len() <= period || period == 0 {
        return out;
    }
    let mut gain = 0.0f32;
    let mut loss = 0.0f32;
    for i in 1..=period {
        let change = closes[i] - closes[i - 1];
        gain += change.max(0.0);
        loss += (-change).max(0.0);
    }
    let pf = period as f32;
    gain /= pf;
    loss /= pf;
    let calc = |g: f32, l: f32| -> f32 {
        if g == 0.0 && l == 0.0 {
            50.0
        } else if l == 0.0 {
            100.0
        } else {
            100.0 - 100.0 / (1.0 + g / l)
        }
    };
    out[period] = Some(calc(gain, loss));
    for i in (period + 1)..closes.len() {
        let change = closes[i] - closes[i - 1];
        gain = (gain * (pf - 1.0) + change.max(0.0)) / pf;
        loss = (loss * (pf - 1.0) + (-change).max(0.0)) / pf;
        out[i] = Some(calc(gain, loss));
    }
    out
}

fn macd_series(closes: &[f32]) -> (Vec<f32>, Vec<f32>, Vec<f32>) {
    let fast = ema_series(closes, 12);
    let slow = ema_series(closes, 26);
    let line: Vec<f32> = fast.iter().zip(slow.iter()).map(|(a, b)| a - b).collect();
    let signal = ema_series(&line, 9);
    let hist: Vec<f32> = line.iter().zip(signal.iter()).map(|(l, s)| l - s).collect();
    (line, signal, hist)
}

// ── MiniSparkline (exact `34×14`, last 18 closes) ────────────────────────

fn mini_sparkline(closes: &[f32], color: Color) -> El {
    let sample = if closes.len() > 18 {
        &closes[closes.len() - 18..]
    } else {
        closes
    };
    let mut shape = Shape::new();
    if sample.len() >= 2 {
        let min = sample.iter().copied().fold(f32::INFINITY, f32::min);
        let max = sample.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        let span = (max - min).max(1e-6);
        let pts: Vec<[f32; 2]> = sample
            .iter()
            .enumerate()
            .map(|(i, v)| {
                let x = (i as f32 / (sample.len() - 1) as f32) * 34.0;
                let y = 13.0 - ((*v - min) / span) * 11.0;
                [x, y]
            })
            .collect();
        shape = shape.stroke(pts, 1.5, color);
    }
    canvas(shape).size(34.0, 14.0).shrink_by(0.0)
}

// ── AiOutlookBadge (exact `RadarChartBox.tsx:108-200` + `.wm-ai-outlook-box`) ─

fn ai_outlook_badge(t: &WatchmanTheme, outlook: &AiOutlookInfo) -> El {
    let tone = match outlook.direction.as_str() {
        "up" => DirTone::Up,
        "down" => DirTone::Down,
        _ => DirTone::Neutral,
    };
    let arrow = match tone {
        DirTone::Up => "▲",
        DirTone::Down => "▼",
        DirTone::Neutral => "•",
    };
    let dot_col = match tone {
        DirTone::Up => chart_sage(t),
        DirTone::Down => chart_orange(t),
        DirTone::Neutral => chart_blue(t),
    };

    // Exact needleAngle formula from `RadarChartBox.tsx:116-123`
    let needle_deg = match tone {
        DirTone::Up => 35.0 + ((outlook.confidence as f32 - 50.0) / 45.0) * 35.0,
        DirTone::Down => -35.0 - ((outlook.confidence as f32 - 50.0) / 45.0) * 35.0,
        DirTone::Neutral => 0.0,
    };
    let needle_rad = (needle_deg - 90.0).to_radians();
    let nx = 26.0 + needle_rad.cos() * 16.0;
    let ny = 27.0 + needle_rad.sin() * 16.0;

    // Exact 3-segment semi-circular gauge (`52×32`) from `RadarChartBox.tsx:128-165`
    let mut gauge = Shape::new()
        .stroke_svg(
            "M 6 27 A 20 20 0 0 1 19 8.2",
            3.5,
            LineCap::Round,
            chart_orange(t).alpha(0.70),
        )
        .stroke_svg(
            "M 21 7.6 A 20 20 0 0 1 31 7.6",
            3.5,
            LineCap::Round,
            chart_muted(t).alpha(0.40),
        )
        .stroke_svg(
            "M 33 8.2 A 20 20 0 0 1 46 27",
            3.5,
            LineCap::Round,
            chart_sage(t).alpha(0.82),
        )
        .line([26.0, 27.0], [nx, ny], 2.0, LineCap::Round, t.content);
    gauge = dot_circle(gauge, 26.0, 27.0, 2.6, t.content);

    let signal_pills: Vec<El> = outlook
        .signals
        .iter()
        .take(3)
        .map(|sig| {
            row()
                .center_y()
                .gap(4.0)
                .child(el().size(5.0, 5.0).radius(2.5).fill(dot_col).shrink_by(0.0))
                .child(
                    text(sig.clone())
                        .font(ui_text_style(10.0, 400.0))
                        .color(t.content.alpha(0.60)),
                )
        })
        .collect();

    row()
        .max_w(268.0)
        .min_w(0.0)
        .py(2.0)
        .gap(10.0)
        .center_y()
        .child(canvas(gauge).size(52.0, 32.0).shrink_by(0.0))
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
                        .gap(8.0)
                        .child(dir_pill(t, format!("{arrow} {}", outlook.label), tone))
                        .child(
                            text(format!("{}%", outlook.confidence))
                                .font(mono_text_style(10.5, 600.0))
                                .color(t.content.alpha(0.65)),
                        ),
                )
                .child(
                    row()
                        .w_full()
                        .h(5.0)
                        .radius(3.0)
                        .clip_rounded(3.0)
                        .gap(1.5)
                        .fill(t.content.alpha(0.10))
                        .children((outlook.bull_pct > 0).then(|| {
                            el().grow(outlook.bull_pct as f32)
                                .h(5.0)
                                .fill(chart_sage(t))
                        }))
                        .children((outlook.neutral_pct > 0).then(|| {
                            el().grow(outlook.neutral_pct as f32)
                                .h(5.0)
                                .fill(t.content.alpha(0.26))
                        }))
                        .children((outlook.bear_pct > 0).then(|| {
                            el().grow(outlook.bear_pct as f32)
                                .h(5.0)
                                .fill(chart_orange(t))
                        })),
                )
                .child(wrap_row(6.0).center_y().children(signal_pills)),
        )
}

// ── Level Track Card (`.wm-level-track-card` + `.wm-range-pin`) ──────────

fn level_track_card(
    t: &WatchmanTheme,
    title: &'static str,
    right_val: String,
    pos_pct: f32,
    lo_label: String,
    hi_label: String,
) -> El {
    let frac = (pos_pct / 100.0).clamp(0.0, 1.0);
    let pin_left_grow = frac.clamp(0.0001, 0.9999);
    let pin_right_grow = (1.0 - pin_left_grow).max(0.0001);
    let blue = chart_blue(t);
    let sage = chart_sage(t);

    col()
        .min_w(0.0)
        .py(2.0)
        .gap(4.0)
        .child(
            row()
                .w_full()
                .justify_between()
                .child(
                    text(title)
                        .font(ui_text_style(10.0, 400.0))
                        .color(t.content.alpha(0.55)),
                )
                .child(
                    text(right_val)
                        .font(mono_text_style(10.0, 500.0))
                        .color(t.content.alpha(0.80)),
                ),
        )
        .child(
            // 10px container holds the 5px pill track + 8px circular `.wm-range-pin` centered at `pos_pct`
            el().w_full()
                .h(10.0)
                .child(
                    el().pin(Some(0.0), Some(2.5), Some(0.0), None)
                        .h(5.0)
                        .radius(3.0)
                        .clip_rounded(3.0)
                        .fill(t.content.alpha(0.11))
                        .child(
                            el().w_frac(frac)
                                .h(5.0)
                                .radius(3.0)
                                .linear_gradient(FRAC_PI_2, [(0.0, blue), (1.0, sage)]),
                        ),
                )
                .child(
                    row()
                        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
                        .center_y()
                        .child(el().grow(pin_left_grow).h(1.0))
                        .child(
                            el().size(8.0, 8.0)
                                .shrink_by(0.0)
                                .radius(4.0)
                                .fill(t.content)
                                .border(2.0, blue),
                        )
                        .child(el().grow(pin_right_grow).h(1.0)),
                ),
        )
        .child(
            row()
                .w_full()
                .justify_between()
                .child(
                    text(lo_label)
                        .font(mono_text_style(9.5, 400.0))
                        .color(t.content.alpha(0.55)),
                )
                .child(
                    text(hi_label)
                        .font(mono_text_style(9.5, 400.0))
                        .color(t.content.alpha(0.55)),
                ),
        )
}

// ── SingleAssetChart (exact 1:1 port of `RadarChartBox.tsx:202-699`) ─────

fn single_asset_chart(
    s: &WatchmanState,
    t: &WatchmanTheme,
    card_id: &str,
    asset: &RadarAssetData,
    compact: bool,
) -> El {
    let state_key = format!("{card_id}:{}", asset.symbol);
    let tf = s
        .uma
        .radar_timeframe
        .get(&state_key)
        .or_else(|| s.uma.radar_timeframe.get(card_id))
        .copied()
        .unwrap_or(1);
    let show_cone = s
        .uma
        .radar_show_cone
        .get(&state_key)
        .or_else(|| s.uma.radar_show_cone.get(card_id))
        .copied()
        .unwrap_or(true);
    let hover_idx = s.uma.radar_hover_idx.get(&state_key).copied();

    // Slice series identically to `RadarChartBox.tsx:210-233`
    let n = asset.closes.len();
    let count = match tf {
        0 => n.min(20),
        1 => n.min(36),
        _ => n,
    };
    let start = n.saturating_sub(count);
    let closes = asset.closes[start..].to_vec();
    let volumes = if asset.volumes.len() == n {
        asset.volumes[start..].to_vec()
    } else {
        vec![100.0; closes.len()]
    };

    let ema_full = ema_series(&asset.closes, n.clamp(2, 20));
    let ema_slice = ema_full[start..].to_vec();

    let rsi_full = if asset.rsi_series.len() == n
        && asset.rsi_series.iter().any(Option::is_some)
    {
        asset.rsi_series.clone()
    } else {
        rsi_series_wilder(&asset.closes, 14)
    };
    let rsi_slice = rsi_full[start..].to_vec();

    let (m_line_full, m_sig_full, m_hist_full) = macd_series(&asset.closes);
    let macd_line = m_line_full[start..].to_vec();
    let macd_sig = m_sig_full[start..].to_vec();
    let macd_hist = m_hist_full[start..].to_vec();

    let ch = if compact { 132.0_f32 } else { 162.0_f32 };
    let proj_target = asset.price * (1.0 + asset.ai_outlook.proj_delta_pct / 100.0);
    let proj_upper = proj_target * 1.014;
    let proj_lower = proj_target * 0.986;

    let mut min_p = closes
        .iter()
        .chain(ema_slice.iter())
        .copied()
        .fold(f32::INFINITY, f32::min);
    let mut max_p = closes
        .iter()
        .chain(ema_slice.iter())
        .copied()
        .fold(f32::NEG_INFINITY, f32::max);
    if !min_p.is_finite() {
        min_p = asset.price * 0.98;
    }
    if !max_p.is_finite() {
        max_p = asset.price * 1.02;
    }
    if show_cone {
        min_p = min_p.min(proj_lower);
        max_p = max_p.max(proj_upper);
    }

    let valid_hover = hover_idx.filter(|&idx| idx < closes.len());
    let active_idx = valid_hover.unwrap_or_else(|| closes.len().saturating_sub(1));
    let active_price = closes.get(active_idx).copied().unwrap_or(asset.price);
    let active_ema = ema_slice.get(active_idx).copied().unwrap_or(asset.ema20);
    let active_rsi = rsi_slice
        .get(active_idx)
        .copied()
        .flatten()
        .unwrap_or(asset.rsi);
    let active_macd_hist = valid_hover
        .and_then(|idx| macd_hist.get(idx).copied())
        .unwrap_or(asset.macd_hist);

    let blue = chart_blue(t);
    let orange = chart_orange(t);
    let sage = chart_sage(t);
    let violet = chart_violet(t);
    let muted = chart_muted(t);
    let grid_col = chart_grid(t);
    let content_col = t.content;
    let ai_col = match asset.ai_outlook.direction.as_str() {
        "up" => sage,
        "down" => orange,
        _ => blue,
    };

    // ── Main Price Chart (`shape_with` keeps circles round & dashes crisp at any width) ──
    let closes_draw = closes.clone();
    let vols_draw = volumes.clone();
    let ema_draw = ema_slice.clone();
    let main_chart_el = el()
        .key(format!("uma-radar-svg-{state_key}"))
        .w_full()
        .h(ch)
        .shape_with(move |[w, h], _scale| {
                let mut shape = Shape::new();
                if w <= 4.0 || h <= 4.0 {
                    return shape;
                }
                let plot_w = if show_cone { w * 0.84 } else { (w - 12.0).max(8.0) };
                let pad_y = 14.0_f32;
                let span_p = (max_p - min_p).max(1e-6);
                let y_for = |v: f32| h - pad_y - ((v - min_p) / span_p) * (h - pad_y * 2.0);

                // Horizontal gridlines at 0.2, 0.5, 0.8
                for frac in [0.2_f32, 0.5, 0.8] {
                    let gy = h * frac;
                    shape = shape.segment([0.0, gy], [w, gy], 1.0, LineCap::Butt, grid_col);
                }

                // Volume histogram bars (bottom 20%)
                let max_vol = vols_draw.iter().copied().fold(1.0_f32, f32::max);
                let v_len = vols_draw.len();
                let bw = ((plot_w / v_len.max(8) as f32) * 0.55).max(2.0);
                for (i, &vol) in vols_draw.iter().enumerate() {
                    let bh = ((vol / max_vol) * (h * 0.20)).max(2.0);
                    let x = 4.0
                        + (i as f32 / (v_len.saturating_sub(1).max(1) as f32))
                            * (plot_w - 8.0);
                    let alpha = if valid_hover == Some(i) { 0.42 } else { 0.16 };
                    shape = shape.rounded_rect(
                        [x - bw * 0.5, h - 2.0 - bh, bw, bh],
                        1.0,
                        blue.alpha(alpha),
                    );
                }

                // Smooth Price & EMA20 curves
                let c_len = closes_draw.len();
                let price_pts: Vec<[f32; 2]> = closes_draw
                    .iter()
                    .enumerate()
                    .map(|(i, &v)| {
                        let x = 4.0
                            + (i as f32 / (c_len.saturating_sub(1).max(1) as f32))
                                * (plot_w - 8.0);
                        [x, y_for(v)]
                    })
                    .collect();
                let ema_pts: Vec<[f32; 2]> = ema_draw
                    .iter()
                    .enumerate()
                    .map(|(i, &v)| {
                        let x = 4.0
                            + (i as f32 / (ema_draw.len().saturating_sub(1).max(1) as f32))
                                * (plot_w - 8.0);
                        [x, y_for(v)]
                    })
                    .collect();

                if price_pts.len() >= 2 {
                    let smooth_price = sample_smooth_curve(&price_pts, 8);
                    let mut area = smooth_price.clone();
                    area.push([price_pts.last().unwrap()[0], h - 2.0]);
                    area.push([price_pts[0][0], h - 2.0]);
                    shape = shape.fill_gradient(
                        area,
                        ShapeGradient::linear(
                            [0.0, 0.0],
                            [0.0, h],
                            [(0.0, blue.alpha(0.28)), (1.0, blue.alpha(0.01))],
                        ),
                    );

                    if ema_pts.len() >= 2 {
                        let smooth_ema = sample_smooth_curve(&ema_pts, 8);
                        shape = shape.stroke_styled(
                            smooth_ema,
                            false,
                            1.4,
                            StrokeStyle::new()
                                .with_cap(LineCap::Round)
                                .with_dash_array([4.0, 3.0]),
                            violet.alpha(0.82),
                        );
                    }
                    shape = shape.stroke(smooth_price, 2.1, blue);
                }

                let last_pt = price_pts
                    .last()
                    .copied()
                    .unwrap_or([plot_w - 6.0, h * 0.5]);

                // AI Projection Cone
                if show_cone {
                    let proj_x = (w - 10.0).max(last_pt[0] + 4.0);
                    let proj_y = y_for(proj_target);
                    let proj_up_y = y_for(proj_upper);
                    let proj_lo_y = y_for(proj_lower);
                    shape = shape.fill_gradient(
                        vec![last_pt, [proj_x, proj_up_y], [proj_x, proj_lo_y]],
                        ShapeGradient::linear(
                            [last_pt[0], 0.0],
                            [proj_x, 0.0],
                            [(0.0, ai_col.alpha(0.22)), (1.0, ai_col.alpha(0.06))],
                        ),
                    );
                    shape = shape.stroke_styled(
                        vec![last_pt, [proj_x, proj_y]],
                        false,
                        1.8,
                        StrokeStyle::new()
                            .with_cap(LineCap::Round)
                            .with_dash_array([4.0, 3.0]),
                        ai_col,
                    );
                    shape = dot_circle(shape, proj_x, proj_y, 3.2, ai_col);
                }

                // Active point crosshair + glowing circle
                if let Some(&ap) = price_pts.get(active_idx) {
                    if valid_hover.is_some() {
                        shape = shape.stroke_styled(
                            vec![[ap[0], 4.0], [ap[0], h - 2.0]],
                            false,
                            1.0,
                            StrokeStyle::new()
                                .with_cap(LineCap::Butt)
                                .with_dash_array([2.0, 2.0]),
                            content_col.alpha(0.28),
                        );
                    }
                    shape = dot_circle(shape, ap[0], ap[1], 5.2, content_col);
                    shape = dot_circle(shape, ap[0], ap[1], 3.7, blue);
                }
                shape
            });

    // Hover callout pill (`.wm-hover-callout`) pinned top-left over the chart
    let hover_callout = valid_hover.map(|_| {
        row()
            .pin(Some(6.0), Some(6.0), None, None)
            .px(7.0)
            .py(3.0)
            .gap(7.0)
            .center_y()
            .radius(6.0)
            .fill(t.base.alpha(0.88))
            .border(1.0, t.content.alpha(0.14))
            .child(
                text(fmt_price(active_price, &asset.currency, &asset.asset_class, &asset.symbol))
                    .font(mono_text_style(10.5, 600.0))
                    .color(t.content),
            )
            .child(
                text(format!(
                    "EMA {}",
                    fmt_price(active_ema, &asset.currency, &asset.asset_class, &asset.symbol)
                ))
                .font(mono_text_style(10.5, 400.0))
                .color(t.content.alpha(0.65)),
            )
            .child(
                text(format!("RSI {active_rsi:.1}"))
                    .font(mono_text_style(10.5, 400.0))
                    .color(t.content.alpha(0.65)),
            )
    });

    // Right Y-axis scale ticks (`maxP`, `(maxP + minP)/2`, `minP`)
    let y_ticks_col = col()
        .w(58.0)
        .h(ch)
        .shrink_by(0.0)
        .pl(4.0)
        .py(2.0)
        .justify_between()
        .items_end()
        .child(
            text(fmt_price(max_p, &asset.currency, &asset.asset_class, &asset.symbol))
                .font(mono_text_style(10.0, 400.0))
                .color(muted)
                .truncate(),
        )
        .child(
            text(fmt_price((max_p + min_p) * 0.5, &asset.currency, &asset.asset_class, &asset.symbol))
                .font(mono_text_style(10.0, 400.0))
                .color(muted)
                .truncate(),
        )
        .child(
            text(fmt_price(min_p, &asset.currency, &asset.asset_class, &asset.symbol))
                .font(mono_text_style(10.0, 400.0))
                .color(muted)
                .truncate(),
        );

    // ── Subchart 1: RSI (14) + Right `46×30` Semi-Circular RSI Arc Gauge ──
    let rsi_color = if active_rsi >= 70.0 {
        orange
    } else if active_rsi <= 30.0 {
        sage
    } else {
        violet
    };
    let rsi_status = if active_rsi >= 70.0 {
        "Overbought"
    } else if active_rsi <= 30.0 {
        "Oversold"
    } else {
        "Balanced"
    };
    let rsi_slice_draw = rsi_slice.clone();
    let rsi_chart = el()
        .grow(1.0)
        .min_w(0.0)
        .h(54.0)
        .shape_with(move |[w, h], _| {
            let mut sh = Shape::new();
            if w <= 4.0 || h <= 4.0 {
                return sh;
            }
            // 30..70 shaded band
            sh = sh.rect([0.0, h * 0.3, w, h * 0.4], grid_col.alpha(0.5));
            // Dashed 70 (orange) & 30 (sage) thresholds
            let dash3 = StrokeStyle::new()
                .with_cap(LineCap::Butt)
                .with_dash_array([3.0, 3.0]);
            sh = sh.stroke_styled(
                vec![[0.0, h * 0.3], [w, h * 0.3]],
                false,
                0.9,
                dash3.clone(),
                orange.alpha(0.60),
            );
            sh = sh.stroke_styled(
                vec![[0.0, h * 0.7], [w, h * 0.7]],
                false,
                0.9,
                dash3,
                sage.alpha(0.60),
            );
            let denom = rsi_slice_draw.len().saturating_sub(1).max(1) as f32;
            let pts: Vec<[f32; 2]> = rsi_slice_draw
                .iter()
                .enumerate()
                .filter_map(|(i, opt)| {
                    let v = (*opt)?.clamp(0.0, 100.0);
                    let x = 4.0 + (i as f32 / denom) * (w - 8.0);
                    let y = h - 4.0 - (v / 100.0) * (h - 8.0);
                    Some([x, y])
                })
                .collect();
            if pts.len() >= 2 {
                sh = sh.stroke(sample_smooth_curve(&pts, 6), 1.8, rsi_color);
            }
            sh
        });

    // Right `46×30` semi-circular RSI arc gauge with centered integer readout
    let rsi_frac = (active_rsi.clamp(0.0, 100.0)) / 100.0;
    let rsi_arc_pts = |end_frac: f32| -> Vec<[f32; 2]> {
        let steps = 20usize;
        (0..=steps)
            .map(|i| {
                let a = PI + PI * end_frac * (i as f32 / steps as f32);
                [23.0 + a.cos() * 18.0, 26.0 + a.sin() * 18.0]
            })
            .collect()
    };
    let mut rsi_gauge_shape = Shape::new().stroke(rsi_arc_pts(1.0), 4.0, grid_col);
    if rsi_frac > 0.01 {
        rsi_gauge_shape = rsi_gauge_shape.stroke(rsi_arc_pts(rsi_frac), 4.0, rsi_color);
    }
    let rsi_gauge = el()
        .size(46.0, 30.0)
        .shrink_by(0.0)
        .child(canvas(rsi_gauge_shape).size(46.0, 30.0))
        .child(
            row()
                .pin(Some(0.0), None, Some(0.0), Some(1.0))
                .justify_center()
                .child(
                    text(format!("{}", active_rsi.round() as i32))
                        .font(ui_text_style(9.0, 700.0))
                        .color(t.content),
                ),
        );

    let rsi_card = col()
        .min_w(0.0)
        .py(2.0)
        .gap(4.0)
        .child(
            row()
                .w_full()
                .justify_between()
                .center_y()
                .child(
                    text("RSI (14)")
                        .font(ui_text_style(10.0, 600.0).tracking(0.4))
                        .color(t.content.alpha(0.55)),
                )
                .child(
                    text(format!("{active_rsi:.1} {rsi_status}"))
                        .font(mono_text_style(10.0, 600.0))
                        .color(rsi_color),
                ),
        )
        .child(
            row()
                .w_full()
                .gap(10.0)
                .center_y()
                .child(rsi_chart)
                .child(rsi_gauge),
        );

    // ── Subchart 2: MACD (12,26,9) ────────────────────────────────────────
    let ml_draw = macd_line.clone();
    let ms_draw = macd_sig.clone();
    let mh_draw = macd_hist.clone();
    let macd_chart = el()
        .w_full()
        .h(54.0)
        .shape_with(move |[w, h], _| {
            let mut sh = Shape::new();
            if w <= 4.0 || h <= 4.0 {
                return sh;
            }
            let mid_y = h * 0.5;
            sh = sh.segment([0.0, mid_y], [w, mid_y], 1.0, LineCap::Butt, grid_col);

            let max_abs = ml_draw
                .iter()
                .chain(ms_draw.iter())
                .chain(mh_draw.iter())
                .copied()
                .filter(|v| v.is_finite())
                .map(f32::abs)
                .fold(1e-4_f32, f32::max);
            let y_m = |v: f32| mid_y - (v / max_abs) * (mid_y - 5.0);

            let h_denom = mh_draw.len().saturating_sub(1).max(1) as f32;
            for (i, &hv) in mh_draw.iter().enumerate() {
                if !hv.is_finite() {
                    continue;
                }
                let x = 4.0 + (i as f32 / h_denom) * (w - 8.0);
                let y = y_m(hv);
                let top = mid_y.min(y);
                let bh = (mid_y - y).abs().max(1.5);
                let col = if hv >= 0.0 { sage } else { orange };
                sh = sh.rounded_rect([x - 1.5, top, 3.0, bh], 1.0, col.alpha(0.65));
            }
            let l_denom = ml_draw.len().saturating_sub(1).max(1) as f32;
            let l_pts: Vec<[f32; 2]> = ml_draw
                .iter()
                .enumerate()
                .filter(|(_, v)| v.is_finite())
                .map(|(i, &v)| [4.0 + (i as f32 / l_denom) * (w - 8.0), y_m(v)])
                .collect();
            let s_denom = ms_draw.len().saturating_sub(1).max(1) as f32;
            let s_pts: Vec<[f32; 2]> = ms_draw
                .iter()
                .enumerate()
                .filter(|(_, v)| v.is_finite())
                .map(|(i, &v)| [4.0 + (i as f32 / s_denom) * (w - 8.0), y_m(v)])
                .collect();
            if l_pts.len() >= 2 {
                sh = sh.stroke(sample_smooth_curve(&l_pts, 6), 1.4, blue);
            }
            if s_pts.len() >= 2 {
                sh = sh.stroke(sample_smooth_curve(&s_pts, 6), 1.2, orange.alpha(0.80));
            }
            sh
        });

    let macd_card = col()
        .min_w(0.0)
        .py(2.0)
        .gap(4.0)
        .child(
            row()
                .w_full()
                .justify_between()
                .center_y()
                .child(
                    text("MACD (12,26,9)")
                        .font(ui_text_style(10.0, 600.0).tracking(0.4))
                        .color(t.content.alpha(0.55)),
                )
                .child(
                    text(format!("{active_macd_hist:+.2}"))
                        .font(mono_text_style(10.0, 600.0))
                        .color(if active_macd_hist >= 0.0 { sage } else { orange }),
                ),
        )
        .child(macd_chart);

    // ── Timeframe Pills + AI Outlook Toggle (`RadarChartBox.tsx:354-390`) ──
    let tf_btn = |idx: u8, lbl: &'static str| -> El {
        let active = tf == idx;
        let sk = state_key.clone();
        el().key(format!("uma-tf-{state_key}-{lbl}"))
            .role("button")
            .px(8.0)
            .py(3.0)
            .radius(6.0)
            .cursor(Cursor::Pointer)
            .fill(if active { t.accent.alpha(0.11) } else { Color::TRANSPARENT })
            .border(
                1.0,
                if active { t.accent.alpha(0.35) } else { Color::TRANSPARENT },
            )
            .hover(t.accent.alpha(0.09))
            .on_press(move |st: &mut WatchmanState| {
                st.uma.radar_timeframe.insert(sk.clone(), idx);
                st.uma.radar_hover_idx.remove(&sk);
            })
            .child(
                text(lbl)
                    .font(ui_text_style(11.0, 600.0))
                    .color(if active { t.content } else { muted }),
            )
    };

    let sk_cone = state_key.clone();
    let ai_toggle = el()
        .key(format!("uma-cone-{state_key}"))
        .role("button")
        .px(8.0)
        .py(3.0)
        .radius(6.0)
        .cursor(Cursor::Pointer)
        .fill(if show_cone { t.accent.alpha(0.10) } else { Color::TRANSPARENT })
        .hover(t.accent.alpha(0.09))
        .on_press(move |st: &mut WatchmanState| {
            let cur = st.uma.radar_show_cone.get(&sk_cone).copied().unwrap_or(true);
            st.uma.radar_show_cone.insert(sk_cone.clone(), !cur);
        })
        .child(
            text(if show_cone { "AI Outlook On" } else { "AI Outlook Off" })
                .font(ui_text_style(11.0, if show_cone { 600.0 } else { 500.0 }))
                .color(if show_cone { t.accent } else { muted }),
        );

    let up = asset.change_pct >= 0.0;
    let day_pos =
        ((asset.price - asset.day_low) / (asset.day_high - asset.day_low).max(1e-6)).clamp(0.0, 1.0)
            * 100.0;
    let w52_pos =
        ((asset.price - asset.w52_low) / (asset.w52_high - asset.w52_low).max(1e-6)).clamp(0.0, 1.0)
            * 100.0;
    let rel_vol_pct = (asset.rel_vol / 2.4).clamp(0.0, 1.0) * 100.0;

    col()
        .key(format!("uma-radar-asset-{state_key}"))
        .w_full()
        .gap(8.0)
        // Header (`.wm-chart-head`)
        .child(
            wrap_row(10.0)
                .w_full()
                .items_start()
                .justify_between()
                .child(
                    col()
                        .min_w(160.0)
                        .gap(2.0)
                        .child(
                            wrap_row(6.0)
                                .center_y()
                                .child(
                                    text(asset.name.clone())
                                        .font(ui_text_style(12.0, 500.0))
                                        .color(t.content.alpha(0.85)),
                                )
                                .child(
                                    el().px(6.0)
                                        .py(2.0)
                                        .radius(4.0)
                                        .fill(t.content.alpha(0.10))
                                        .child(
                                            text(asset.symbol.clone())
                                                .font(mono_text_style(10.5, 600.0))
                                                .color(t.content),
                                        ),
                                )
                                .child(
                                    text(asset.asset_class.to_ascii_uppercase())
                                        .font(ui_text_style(10.5, 500.0).tracking(0.5))
                                        .color(t.content.alpha(0.45)),
                                ),
                        )
                        .child(
                            wrap_row(8.0)
                                .items_baseline()
                                .child(
                                    text(fmt_price(
                                        asset.price,
                                        &asset.currency,
                                        &asset.asset_class,
                                        &asset.symbol,
                                    ))
                                    .font(ui_text_style(22.0, 650.0))
                                    .color(t.content),
                                )
                                .child(
                                    text(format!(
                                        "{} {}",
                                        if up { "▲" } else { "▼" },
                                        fmt_signed_pct(asset.change_pct)
                                    ))
                                    .font(mono_text_style(12.5, 600.0))
                                    .color(if up { sage } else { orange }),
                                ),
                        ),
                )
                .child(ai_outlook_badge(t, &asset.ai_outlook)),
        )
        // Toolbar (`.wm-chart-toolbar`)
        .child(
            wrap_row(8.0)
                .w_full()
                .center_y()
                .justify_between()
                .child(
                    wrap_row(6.0)
                        .center_y()
                        .child(
                            row()
                                .gap(2.0)
                                .padding(2.0)
                                .child(tf_btn(0, "24H"))
                                .child(tf_btn(1, "7D"))
                                .child(tf_btn(2, "30D")),
                        )
                        .child(ai_toggle),
                )
                .child(
                    wrap_row(10.0)
                        .center_y()
                        .child(
                            text(format!(
                                "EMA20 {}",
                                fmt_price(active_ema, &asset.currency, &asset.asset_class, &asset.symbol)
                            ))
                            .font(mono_text_style(10.5, 400.0))
                            .color(t.content.alpha(0.60)),
                        )
                        .child(
                            text(format!("RSI {active_rsi:.1}"))
                                .font(mono_text_style(10.5, 400.0))
                                .color(t.content.alpha(0.60)),
                        )
                        .child(
                            text(format!("MACD {active_macd_hist:+.2}"))
                                .font(mono_text_style(10.5, 400.0))
                                .color(t.content.alpha(0.60)),
                        ),
                ),
        )
        // Main Scaled Price Chart + Right Y-Axis Scale Ticks + Floating Hover Callout
        .child({
            let sk_move = state_key.clone();
            let sk_leave = state_key.clone();
            let n_pts = closes.len();
            row()
                .w_full()
                .pt(4.0)
                .pb(2.0)
                .pl(2.0)
                .items_start()
                .child(
                    el().grow(1.0)
                        .min_w(0.0)
                        .h(ch)
                        .cursor(Cursor::Crosshair)
                        .on_pointer_move_local(move |st: &mut WatchmanState, ev, _| {
                            if n_pts == 0 || ev.w <= 1.0 {
                                return;
                            }
                            let plot_w = if show_cone {
                                ev.w * 0.84
                            } else {
                                (ev.w - 12.0).max(1.0)
                            };
                            let frac = ((ev.x - 4.0) / (plot_w - 8.0).max(1.0)).clamp(0.0, 1.0);
                            let idx = ((frac * (n_pts.saturating_sub(1) as f32)).round() as usize)
                                .min(n_pts.saturating_sub(1));
                            st.uma.radar_hover_idx.insert(sk_move.clone(), idx);
                        })
                        .on_hover_change(move |st: &mut WatchmanState, over, _| {
                            if !over {
                                st.uma.radar_hover_idx.remove(&sk_leave);
                            }
                        })
                        .child(main_chart_el)
                        .children(hover_callout),
                )
                .child(y_ticks_col)
        })
        // 2-Column Subcharts Grid (`.wm-subcharts-grid`: RSI 14 + MACD 12,26,9)
        .child(
            el().w_full()
                .pt(8.0)
                .border_sides([1.0, 0.0, 0.0, 0.0], t.content.alpha(0.08))
                .auto_fit_columns(210.0)
                .gap(12.0)
                .child(rsi_card)
                .child(macd_card),
        )
        // 3-Column Levels Grid (`.wm-levels-grid`: Day Range, 52W Position, Rel. Volume)
        .child(
            el().w_full()
                .pt(8.0)
                .border_sides([1.0, 0.0, 0.0, 0.0], t.content.alpha(0.08))
                .auto_fit_columns(130.0)
                .gap(10.0)
                .child(level_track_card(
                    t,
                    "Day Range",
                    format!("{}%", day_pos.round() as u32),
                    day_pos,
                    fmt_price(asset.day_low, &asset.currency, &asset.asset_class, &asset.symbol),
                    fmt_price(asset.day_high, &asset.currency, &asset.asset_class, &asset.symbol),
                ))
                .child(level_track_card(
                    t,
                    "52W Position",
                    format!("{}%", w52_pos.round() as u32),
                    w52_pos,
                    fmt_price(asset.w52_low, &asset.currency, &asset.asset_class, &asset.symbol),
                    fmt_price(asset.w52_high, &asset.currency, &asset.asset_class, &asset.symbol),
                ))
                .child(level_track_card(
                    t,
                    "Rel. Volume",
                    format!("{:.2}x", asset.rel_vol),
                    rel_vol_pct,
                    "Quiet".into(),
                    "Surge".into(),
                )),
        )
}

/// Exact 1:1 `RadarChartBox` (`RadarChartBox.tsx:702-762`):
/// - `assets.len() >= 3`: horizontal `.wm-asset-tabs-bar` + full `single_asset_chart` (`H=162`)
/// - `assets.len() == 2`: stacked `.wm-two-asset-stack` showing BOTH assets in compact mode (`H=132`)
/// - `assets.len() == 1`: single full `single_asset_chart` (`H=162`)
pub fn radar_chart_box(
    s: &WatchmanState,
    t: &WatchmanTheme,
    card_id: &str,
    assets: &[RadarAssetData],
) -> El {
    if assets.is_empty() {
        return el();
    }

    let container = col()
        .key(format!("uma-radar-box-{card_id}"))
        .w_full()
        .pt(10.0)
        .mt(2.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], t.content.alpha(0.10));

    if assets.len() >= 3 {
        let total = assets.len();
        let safe_idx = s
            .uma
            .radar_asset_idx
            .get(card_id)
            .copied()
            .unwrap_or(0)
            .min(total - 1);

        // Windowed Market Tab Slider: shows up to 3 tabs cleanly without right-edge clipping,
        // with `‹` / `›` slide controls and a clickable horizontal slider track whenever `total > 3`.
        let visible_slots = 3usize.min(total);
        let max_offset = total.saturating_sub(visible_slots);
        let mut start_idx = s
            .uma
            .radar_tab_offset
            .get(card_id)
            .copied()
            .unwrap_or(0)
            .min(max_offset);
        if safe_idx < start_idx {
            start_idx = safe_idx;
        } else if safe_idx >= start_idx + visible_slots {
            start_idx = (safe_idx + 1).saturating_sub(visible_slots).min(max_offset);
        }
        let end_idx = (start_idx + visible_slots).min(total);

        let tabs: Vec<El> = (start_idx..end_idx)
            .map(|idx| {
                let asset = &assets[idx];
                let selected = idx == safe_idx;
                let up = asset.change_pct >= 0.0;
                let chg_col = if up { chart_sage(t) } else { chart_orange(t) };
                let (tone, dir_lbl) = match asset.ai_outlook.direction.as_str() {
                    "up" => (DirTone::Up, "▲ UP"),
                    "down" => (DirTone::Down, "▼ DN"),
                    _ => (DirTone::Neutral, "• FLAT"),
                };
                let cid = card_id.to_string();
                row()
                    .key(format!("uma-radar-tab-{card_id}-{}", asset.symbol))
                    .role("button")
                    .grow(1.0)
                    .min_w(0.0)
                    .px(8.0)
                    .py(5.0)
                    .gap(6.0)
                    .center_y()
                    .justify_between()
                    .radius(8.0)
                    .cursor(Cursor::Pointer)
                    .fill(if selected { t.accent.alpha(0.12) } else { t.content.alpha(0.03) })
                    .border(
                        1.0,
                        if selected { t.accent.alpha(0.45) } else { t.content.alpha(0.08) },
                    )
                    .hover(t.accent.alpha(0.09))
                    .on_press(move |st: &mut WatchmanState| {
                        st.uma.radar_asset_idx.insert(cid.clone(), idx);
                    })
                    .child(
                        row()
                            .min_w(0.0)
                            .gap(6.0)
                            .center_y()
                            .child(mini_sparkline(&asset.closes, chg_col))
                            .child(
                                text(asset.symbol.clone())
                                    .font(ui_text_style(12.0, 600.0))
                                    .color(if selected { t.content } else { t.content.alpha(0.76) })
                                    .truncate(),
                            )
                            .child(
                                text(fmt_signed_pct(asset.change_pct))
                                    .font(mono_text_style(11.0, 500.0))
                                    .color(chg_col),
                            ),
                    )
                    .child(dir_pill(t, dir_lbl, tone))
            })
            .collect();

        let needs_slider = total > visible_slots;
        let tab_bar = if needs_slider {
            let cid_prev = card_id.to_string();
            let cid_next = card_id.to_string();
            let can_prev = start_idx > 0 || safe_idx > 0;
            let can_next = end_idx < total || safe_idx + 1 < total;

            let prev_btn = el()
                .key(format!("uma-radar-prev-{card_id}"))
                .role("button")
                .label("Previous market asset")
                .size(24.0, 28.0)
                .shrink_by(0.0)
                .radius(6.0)
                .center()
                .cursor(if can_prev { Cursor::Pointer } else { Cursor::Default })
                .fill(t.content.alpha(if can_prev { 0.06 } else { 0.02 }))
                .border(1.0, t.content.alpha(if can_prev { 0.14 } else { 0.06 }))
                .hover(t.accent.alpha(if can_prev { 0.14 } else { 0.02 }))
                .on_press(move |st: &mut WatchmanState| {
                    let cur_off = st.uma.radar_tab_offset.get(&cid_prev).copied().unwrap_or(start_idx);
                    if cur_off > 0 {
                        let next_off = cur_off - 1;
                        st.uma.radar_tab_offset.insert(cid_prev.clone(), next_off);
                        st.uma.radar_asset_idx.insert(cid_prev.clone(), next_off);
                    } else if safe_idx > 0 {
                        st.uma.radar_asset_idx.insert(cid_prev.clone(), safe_idx - 1);
                    }
                })
                .child(
                    text("‹")
                        .font(ui_text_style(15.0, 600.0))
                        .color(if can_prev { t.content } else { t.content.alpha(0.28) }),
                );

            let next_btn = el()
                .key(format!("uma-radar-next-{card_id}"))
                .role("button")
                .label("Next market asset")
                .size(24.0, 28.0)
                .shrink_by(0.0)
                .radius(6.0)
                .center()
                .cursor(if can_next { Cursor::Pointer } else { Cursor::Default })
                .fill(t.content.alpha(if can_next { 0.06 } else { 0.02 }))
                .border(1.0, t.content.alpha(if can_next { 0.14 } else { 0.06 }))
                .hover(t.accent.alpha(if can_next { 0.14 } else { 0.02 }))
                .on_press(move |st: &mut WatchmanState| {
                    let cur_off = st.uma.radar_tab_offset.get(&cid_next).copied().unwrap_or(start_idx);
                    if cur_off < max_offset {
                        let next_off = cur_off + 1;
                        st.uma.radar_tab_offset.insert(cid_next.clone(), next_off);
                        let target_sel = (next_off + visible_slots - 1).min(total - 1);
                        st.uma.radar_asset_idx.insert(cid_next.clone(), target_sel);
                    } else if safe_idx + 1 < total {
                        st.uma.radar_asset_idx.insert(cid_next.clone(), safe_idx + 1);
                    }
                })
                .child(
                    text("›")
                        .font(ui_text_style(15.0, 600.0))
                        .color(if can_next { t.content } else { t.content.alpha(0.28) }),
                );

            // Clickable horizontal market tab slider track underneath
            let slider_segments: Vec<El> = (0..total)
                .map(|i| {
                    let is_sel = i == safe_idx;
                    let is_vis = i >= start_idx && i < end_idx;
                    let cid_seg = card_id.to_string();
                    let sym_lbl = assets[i].symbol.clone();
                    el().key(format!("uma-radar-slider-{card_id}-{i}"))
                        .role("button")
                        .label(format!("Slide to {sym_lbl}"))
                        .help(format!("Show {sym_lbl} ({} / {total})", i + 1))
                        .grow(1.0)
                        .h(5.0)
                        .radius(3.0)
                        .cursor(Cursor::Pointer)
                        .fill(if is_sel {
                            t.accent
                        } else if is_vis {
                            t.content.alpha(0.28)
                        } else {
                            t.content.alpha(0.10)
                        })
                        .hover(t.accent.alpha(0.65))
                        .on_press(move |st: &mut WatchmanState| {
                            st.uma.radar_asset_idx.insert(cid_seg.clone(), i);
                            let new_off = i.saturating_sub(1).min(max_offset);
                            st.uma.radar_tab_offset.insert(cid_seg.clone(), new_off);
                        })
                })
                .collect();

            col()
                .w_full()
                .pb(8.0)
                .mb(10.0)
                .gap(6.0)
                .border_sides([0.0, 0.0, 1.0, 0.0], t.content.alpha(0.10))
                .child(
                    row()
                        .w_full()
                        .gap(6.0)
                        .center_y()
                        .child(prev_btn)
                        .child(row().grow(1.0).min_w(0.0).gap(6.0).center_y().children(tabs))
                        .child(next_btn),
                )
                .child(
                    row()
                        .w_full()
                        .px(30.0)
                        .gap(8.0)
                        .center_y()
                        .child(row().grow(1.0).gap(4.0).center_y().children(slider_segments))
                        .child(
                            text(format!("{} / {}", safe_idx + 1, total))
                                .font(mono_text_style(10.0, 500.0))
                                .color(t.content.alpha(0.50)),
                        ),
                )
        } else {
            row()
                .w_full()
                .pb(9.0)
                .mb(10.0)
                .gap(6.0)
                .center_y()
                .border_sides([0.0, 0.0, 1.0, 0.0], t.content.alpha(0.10))
                .children(tabs)
        };

        container
            .child(tab_bar)
            .child(single_asset_chart(s, t, card_id, &assets[safe_idx], false))
    } else if assets.len() == 2 {
        container.child(
            col()
                .w_full()
                .gap(14.0)
                .child(single_asset_chart(s, t, card_id, &assets[0], true))
                .child(
                    col()
                        .w_full()
                        .pt(12.0)
                        .border_sides([1.0, 0.0, 0.0, 0.0], t.content.alpha(0.10))
                        .child(single_asset_chart(s, t, card_id, &assets[1], true)),
                ),
        )
    } else {
        container.child(single_asset_chart(s, t, card_id, &assets[0], false))
    }
}
