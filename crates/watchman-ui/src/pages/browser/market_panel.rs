//! GPU-rendered Finance MarketPanel (`MarketPanel.tsx` 1:1 native Rune port).
//!
//! Renders 3 stacked charts on independent scales with one synchronized interactive hover crosshair:
//! 1. **Price** (Yahoo-style blue curve + translucent fill + 25%/50%/75% gridlines)
//! 2. **RSI 14** (30–70 shaded neutral band + reference lines + curve)
//! 3. **MACD 12, 26, 9** (blue/orange histogram bars + blue MACD line + orange Signal line)
//!
//! Plus the right-hand **Sentiment** breakdown card (Bullish / Neutral / Bearish).

#![forbid(unsafe_code)]

use rune::{Color, El, LineCap, Shape, canvas, col, el, row, text};
use watchman_browser::MarketData;
use watchman_kit::{badge, glass_card};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

const CHART_W: f32 = 500.0;
const PRICE_H: f32 = 148.0;
const SUB_H: f32 = 66.0;
const PAD: f32 = 6.0;

pub fn view(
    tab_id: &str,
    market: &MarketData,
    hover_idx: Option<usize>,
    t: &WatchmanTheme,
) -> El {
    let closes: Vec<f64> = market.prices.iter().map(|p| p.close).collect();
    let n = closes.len();
    if n < 2 {
        return el();
    }
    let at = hover_idx.unwrap_or(n - 1).min(n - 1);
    let last = closes[n - 1];
    let first = closes[0].max(0.0001);
    let change = last - first;
    let pct = (change / first) * 100.0;

    let lo = closes.iter().copied().fold(f64::INFINITY, f64::min);
    let hi = closes.iter().copied().fold(f64::NEG_INFINITY, f64::max);

    let blue = Color::srgb_u8(78, 152, 245);
    let orange = Color::srgb_u8(232, 134, 82);
    let grid_col = t.content.alpha(0.08);
    let ref_col = t.content.alpha(0.18);
    let cross_col = t.content.alpha(0.45);

    let x_at = |i: usize| -> f32 {
        PAD + (i as f32 / (n - 1) as f32) * (CHART_W - PAD * 2.0)
    };

    // 1. Price Chart
    let mut price_shape = Shape::new();
    for f in [0.25_f32, 0.5, 0.75] {
        price_shape = price_shape.stroke_with(
            vec![[0.0, PRICE_H * f], [CHART_W, PRICE_H * f]],
            false,
            1.0,
            LineCap::Butt,
            grid_col,
        );
    }
    let span = (hi - lo).max(0.0001);
    let price_pts: Vec<[f32; 2]> = closes
        .iter()
        .enumerate()
        .map(|(i, &v)| {
            let y = PAD + (1.0 - ((v - lo) / span) as f32) * (PRICE_H - PAD * 2.0);
            [x_at(i), y]
        })
        .collect();
    // Soft translucent vertical fill strokes under curve
    for p in &price_pts {
        price_shape = price_shape.stroke_with(
            vec![*p, [p[0], PRICE_H - PAD]],
            false,
            (CHART_W / n as f32).max(2.0),
            LineCap::Butt,
            blue.alpha(0.09),
        );
    }
    price_shape = price_shape.stroke_with(price_pts, false, 2.0, LineCap::Round, blue);
    if let Some(h) = hover_idx {
        let cx = x_at(h.min(n - 1));
        price_shape = price_shape.stroke_with(vec![[cx, 0.0], [cx, PRICE_H]], false, 1.0, LineCap::Butt, cross_col);
    }

    // 2. RSI 14 Chart
    let y_rsi = |v: f64| -> f32 { PAD + (1.0 - (v / 100.0) as f32) * (SUB_H - PAD * 2.0) };
    let mut rsi_shape = Shape::new();
    let y70 = y_rsi(70.0);
    let y30 = y_rsi(30.0);
    // 30-70 band fill
    rsi_shape = rsi_shape.stroke_with(
        vec![[0.0, (y70 + y30) * 0.5], [CHART_W, (y70 + y30) * 0.5]],
        false,
        (y30 - y70).abs(),
        LineCap::Butt,
        t.content.alpha(0.045),
    );
    rsi_shape = rsi_shape.stroke_with(vec![[0.0, y70], [CHART_W, y70]], false, 1.0, LineCap::Butt, ref_col);
    rsi_shape = rsi_shape.stroke_with(vec![[0.0, y30], [CHART_W, y30]], false, 1.0, LineCap::Butt, ref_col);
    let rsi_pts: Vec<[f32; 2]> = market
        .rsi
        .iter()
        .enumerate()
        .filter_map(|(i, v)| v.map(|val| [x_at(i), y_rsi(val)]))
        .collect();
    if rsi_pts.len() >= 2 {
        rsi_shape = rsi_shape.stroke_with(rsi_pts, false, 1.7, LineCap::Round, blue);
    }
    if let Some(h) = hover_idx {
        let cx = x_at(h.min(n - 1));
        rsi_shape = rsi_shape.stroke_with(vec![[cx, 0.0], [cx, SUB_H]], false, 1.0, LineCap::Butt, cross_col);
    }

    // 3. MACD 12, 26, 9 Chart
    let m = &market.macd;
    let macd_range = m
        .macd
        .iter()
        .chain(m.signal.iter())
        .chain(m.histogram.iter())
        .map(|v| v.abs())
        .fold(0.0001_f64, f64::max);
    let zero_y = SUB_H * 0.5;
    let y_macd = |v: f64| -> f32 {
        zero_y - ((v / macd_range) as f32) * (SUB_H * 0.5 - PAD)
    };
    let mut macd_shape = Shape::new();
    macd_shape = macd_shape.stroke_with(vec![[0.0, zero_y], [CHART_W, zero_y]], false, 1.0, LineCap::Butt, ref_col);
    let bar_w = ((CHART_W - PAD * 2.0) / n as f32 - 1.2).max(1.5);
    for (i, &h_val) in m.histogram.iter().enumerate() {
        let cx = x_at(i);
        let y_end = y_macd(h_val);
        let col = if h_val >= 0.0 { blue.alpha(0.55) } else { orange.alpha(0.55) };
        macd_shape = macd_shape.stroke_with(vec![[cx, zero_y], [cx, y_end]], false, bar_w, LineCap::Butt, col);
    }
    let macd_pts: Vec<[f32; 2]> = m.macd.iter().enumerate().map(|(i, &v)| [x_at(i), y_macd(v)]).collect();
    let sig_pts: Vec<[f32; 2]> = m.signal.iter().enumerate().map(|(i, &v)| [x_at(i), y_macd(v)]).collect();
    macd_shape = macd_shape.stroke_with(macd_pts, false, 1.6, LineCap::Round, blue);
    macd_shape = macd_shape.stroke_with(sig_pts, false, 1.4, LineCap::Round, orange);
    if let Some(h) = hover_idx {
        let cx = x_at(h.min(n - 1));
        macd_shape = macd_shape.stroke_with(vec![[cx, 0.0], [cx, SUB_H]], false, 1.0, LineCap::Butt, cross_col);
    }

    let rsi_reading = market
        .rsi
        .get(at)
        .and_then(|v| *v)
        .map(|v| format!("{v:.1}"))
        .unwrap_or_else(|| "—".into());
    let macd_val = m.macd.get(at).copied().unwrap_or(0.0);
    let sig_val = m.signal.get(at).copied().unwrap_or(0.0);

    let tid_move1 = tab_id.to_string();
    let tid_move2 = tab_id.to_string();
    let tid_move3 = tab_id.to_string();
    let tid_leave = tab_id.to_string();

    let wire_hover = |chart_el: El, tid: String| -> El {
        chart_el.on_pointer_move_local(move |st: &mut WatchmanState, ev, _| {
            let frac = (ev.x / ev.w.max(1.0)).clamp(0.0, 1.0);
            let idx = (frac * (n - 1) as f32).round() as usize;
            if let Some(b) = st.browser.find_mut(&tid) {
                b.market_hover_idx = Some(idx.min(n - 1));
            }
        })
    };

    let head = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(12.0)
        .child(
            col()
                .gap(2.0)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(text(market.name.clone()).font(typo::body_medium()).color(t.content))
                        .child(text(market.symbol.clone()).font(typo::mono()).color(t.content_muted))
                        .children(market.demo.then(|| badge(t, "Demo data", t.accent))),
                )
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(
                            text(format!("{:.2} {}", closes[at], market.currency))
                                .font(typo::title())
                                .color(t.content),
                        )
                        .child(
                            text(format!(
                                "{} {:.2} ({:+.2}%)",
                                if change >= 0.0 { "▲" } else { "▼" },
                                change.abs(),
                                pct
                            ))
                            .font(typo::small())
                            .color(if change >= 0.0 { t.sage } else { t.danger }),
                        ),
                ),
        )
        .child(
            text(format!(
                "Day {} · RSI {} · MACD {:.3} · Signal {:.3}",
                at + 1,
                rsi_reading,
                macd_val,
                sig_val
            ))
            .font(typo::mono())
            .color(t.content_muted),
        );

    let charts_col = col()
        .grow(1.0)
        .min_w(0.0)
        .gap(6.0)
        .on_hover_change(move |st: &mut WatchmanState, over, _| {
            if !over
                && let Some(b) = st.browser.find_mut(&tid_leave) {
                    b.market_hover_idx = None;
                }
        })
        .child(
            row()
                .w_full()
                .justify_between()
                .child(text("Price").font(typo::badge()).color(t.content_faint))
                .child(text(format!("H {hi:.2} · L {lo:.2}")).font(typo::badge()).color(t.content_faint)),
        )
        .child(wire_hover(
            el().key(format!("mkt-price-{tab_id}"))
                .w(CHART_W)
                .h(PRICE_H)
                .radius(6.0)
                .border(t.hair, t.stroke)
                .child(canvas(price_shape).size(CHART_W, PRICE_H)),
            tid_move1,
        ))
        .child(
            row()
                .w_full()
                .justify_between()
                .child(text("RSI 14").font(typo::badge()).color(t.content_faint))
                .child(text("70 / 30").font(typo::badge()).color(t.content_faint)),
        )
        .child(wire_hover(
            el().key(format!("mkt-rsi-{tab_id}"))
                .w(CHART_W)
                .h(SUB_H)
                .radius(6.0)
                .border(t.hair, t.stroke)
                .child(canvas(rsi_shape).size(CHART_W, SUB_H)),
            tid_move2,
        ))
        .child(
            row()
                .w_full()
                .justify_between()
                .child(text("MACD 12, 26, 9").font(typo::badge()).color(t.content_faint))
                .child(
                    row()
                        .gap(8.0)
                        .center_y()
                        .child(text("— MACD").font(typo::badge()).color(blue))
                        .child(text("— Signal").font(typo::badge()).color(orange)),
                ),
        )
        .child(wire_hover(
            el().key(format!("mkt-macd-{tab_id}"))
                .w(CHART_W)
                .h(SUB_H)
                .radius(6.0)
                .border(t.hair, t.stroke)
                .child(canvas(macd_shape).size(CHART_W, SUB_H)),
            tid_move3,
        ));

    let sent = &market.sentiment;
    let sent_card = col()
        .w(210.0)
        .shrink_by(0.0)
        .padding(12.0)
        .gap(8.0)
        .radius(10.0)
        .border(t.hair, t.stroke)
        .fill(t.content.alpha(0.03))
        .child(text("Sentiment").font(typo::badge()).color(t.content_faint))
        .child(text(sent.word()).font(typo::title()).color(t.content))
        .child(
            text(format!(
                "{}{} of ±100",
                if sent.score > 0 { "+" } else { "" },
                sent.score
            ))
            .font(typo::small())
            .color(t.content_muted),
        )
        .child(
            row()
                .w_full()
                .h(8.0)
                .gap(2.0)
                .radius(4.0)
                .child(el().grow(sent.bullish.max(1) as f32).h_full().radius(3.0).fill(blue))
                .child(el().grow(sent.neutral.max(1) as f32).h_full().radius(3.0).fill(t.content.alpha(0.28)))
                .child(el().grow(sent.bearish.max(1) as f32).h_full().radius(3.0).fill(orange)),
        )
        .child(
            col()
                .gap(4.0)
                .child(text(format!("● Bullish {}%", sent.bullish)).font(typo::small()).color(blue))
                .child(text(format!("● Neutral {}%", sent.neutral)).font(typo::small()).color(t.content_muted))
                .child(text(format!("● Bearish {}%", sent.bearish)).font(typo::small()).color(orange)),
        )
        .child(text(sent.basis.clone()).font(typo::badge()).color(t.content_faint).wrap());

    glass_card(
        t,
        col()
            .key(format!("mkt-panel-{tab_id}"))
            .w_full()
            .padding(14.0)
            .gap(12.0)
            .child(head)
            .child(row().w_full().gap(14.0).child(charts_col).child(sent_card)),
    )
}
