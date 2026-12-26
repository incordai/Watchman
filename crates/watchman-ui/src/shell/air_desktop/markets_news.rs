//! Left-column panels of the Watchman AI Desktop:
//! - **Markets** (`ETFs | Stocks | Crypto | Forex` tabs, GPU vector chart + ticker sparklines)
//! - **News & Trends / Social** (frosted headline cards, Social X switch, Trending topic chips)

#![forbid(unsafe_code)]

use rune::{Color, El, LineCap, Path, ScrollSpec, Shape, canvas, col, el, row, text};
use watchman_icons as ic;
use watchman_kit::glass_icon;
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

use super::{AirDesktopPanel, AirPalette, air_panel_card};

struct MarketQuote {
    symbol: &'static str,
    name: &'static str,
    price: &'static str,
    delta: &'static str,
    series: &'static [f32],
}

const ETF_QUOTES: [MarketQuote; 4] = [
    MarketQuote {
        symbol: "SPY",
        name: "S&P 500 ETF",
        price: "523.41",
        delta: "+1.26%",
        series: &[
            0.12, 0.24, 0.34, 0.30, 0.42, 0.38, 0.56, 0.48, 0.62, 0.54, 0.68, 0.64, 0.78, 0.72,
            0.86, 0.80, 0.94, 0.90, 0.96,
        ],
    },
    MarketQuote {
        symbol: "QQQ",
        name: "Nasdaq 100",
        price: "448.27",
        delta: "+1.58%",
        series: &[0.2, 0.4, 0.32, 0.58, 0.52, 0.78, 0.72, 0.92],
    },
    MarketQuote {
        symbol: "IWM",
        name: "Russell 2000",
        price: "203.19",
        delta: "+0.94%",
        series: &[0.3, 0.48, 0.36, 0.52, 0.45, 0.66, 0.62, 0.82],
    },
    MarketQuote {
        symbol: "GLD",
        name: "Gold Trust",
        price: "214.66",
        delta: "+0.37%",
        series: &[0.25, 0.42, 0.46, 0.38, 0.55, 0.60, 0.58, 0.74],
    },
];

const STOCK_QUOTES: [MarketQuote; 4] = [
    MarketQuote {
        symbol: "NVDA",
        name: "NVIDIA Corp.",
        price: "138.42",
        delta: "+2.84%",
        series: &[
            0.15, 0.22, 0.38, 0.34, 0.52, 0.48, 0.66, 0.72, 0.68, 0.84, 0.78, 0.92, 0.88, 0.97,
        ],
    },
    MarketQuote {
        symbol: "AAPL",
        name: "Apple Inc.",
        price: "229.10",
        delta: "+0.82%",
        series: &[0.32, 0.38, 0.44, 0.40, 0.54, 0.62, 0.68, 0.76],
    },
    MarketQuote {
        symbol: "MSFT",
        name: "Microsoft",
        price: "446.85",
        delta: "+1.14%",
        series: &[0.28, 0.42, 0.38, 0.56, 0.60, 0.70, 0.78, 0.86],
    },
    MarketQuote {
        symbol: "TSLA",
        name: "Tesla Inc.",
        price: "258.30",
        delta: "+1.95%",
        series: &[0.18, 0.45, 0.30, 0.62, 0.50, 0.74, 0.68, 0.90],
    },
];

const CRYPTO_QUOTES: [MarketQuote; 4] = [
    MarketQuote {
        symbol: "BTC",
        name: "Bitcoin USD",
        price: "94,820",
        delta: "+3.12%",
        series: &[
            0.18, 0.30, 0.26, 0.44, 0.52, 0.46, 0.64, 0.70, 0.62, 0.80, 0.86, 0.82, 0.94, 0.96,
        ],
    },
    MarketQuote {
        symbol: "ETH",
        name: "Ethereum",
        price: "3,412",
        delta: "+2.40%",
        series: &[0.24, 0.36, 0.42, 0.50, 0.64, 0.60, 0.78, 0.88],
    },
    MarketQuote {
        symbol: "SOL",
        name: "Solana",
        price: "218.50",
        delta: "+4.18%",
        series: &[0.16, 0.34, 0.48, 0.42, 0.68, 0.74, 0.82, 0.96],
    },
    MarketQuote {
        symbol: "LINK",
        name: "Chainlink",
        price: "24.85",
        delta: "+1.62%",
        series: &[0.28, 0.32, 0.46, 0.52, 0.58, 0.66, 0.72, 0.80],
    },
];

const FOREX_QUOTES: [MarketQuote; 4] = [
    MarketQuote {
        symbol: "EUR/USD",
        name: "Euro / US Dollar",
        price: "1.0842",
        delta: "+0.24%",
        series: &[
            0.34, 0.40, 0.36, 0.48, 0.52, 0.46, 0.58, 0.54, 0.64, 0.60, 0.70, 0.68, 0.76,
        ],
    },
    MarketQuote {
        symbol: "USD/JPY",
        name: "US Dollar / Yen",
        price: "152.34",
        delta: "-0.18%",
        series: &[0.68, 0.64, 0.70, 0.60, 0.58, 0.52, 0.54, 0.48],
    },
    MarketQuote {
        symbol: "GBP/USD",
        name: "British Pound",
        price: "1.2715",
        delta: "+0.31%",
        series: &[0.32, 0.40, 0.44, 0.48, 0.56, 0.58, 0.66, 0.72],
    },
    MarketQuote {
        symbol: "USD/INR",
        name: "Indian Rupee",
        price: "84.12",
        delta: "+0.06%",
        series: &[0.46, 0.48, 0.50, 0.49, 0.52, 0.53, 0.54, 0.56],
    },
];

pub fn markets_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    pal: &AirPalette,
    slot_idx: usize,
    compact: bool,
) -> El {
    let tab = s.phase7.air_desktop.markets_tab.min(3);
    let quotes: &[MarketQuote; 4] = match tab {
        1 => &STOCK_QUOTES,
        2 => &CRYPTO_QUOTES,
        3 => &FOREX_QUOTES,
        _ => &ETF_QUOTES,
    };
    let tabs = ["ETFs", "Stocks", "Crypto", "Forex"];
    let mut tab_strip = row()
        .w_full()
        .min_w(0.0)
        .px(3.0)
        .py(3.0)
        .radius(12.0)
        .fill(pal.inner_fill)
        .border(1.0, pal.inner_border)
        .gap(2.0);
    for (i, lbl) in tabs.iter().enumerate() {
        let on = i == tab;
        tab_strip = tab_strip.child(
            el().key(format!("air-mkt-tab-{i}"))
                .role("button")
                .label(*lbl)
                .grow(1.0)
                .min_w(0.0)
                .py(4.0)
                .center()
                .radius(11.0)
                .fill(if on { pal.pill_active } else { Color::TRANSPARENT })
                .hover(pal.pill_active)
                .on_press(move |st: &mut WatchmanState| st.phase7.air_desktop.markets_tab = i)
                .child(
                    text(*lbl)
                        .font(typo::badge())
                        .color(if on { pal.ink } else { pal.ink_muted })
                        .truncate(),
                ),
        );
    }

    let hero = &quotes[0];
    let hero_head = row()
        .w_full()
        .min_w(0.0)
        .justify_between()
        .items_start()
        .child(
            col()
                .min_w(0.0)
                .gap(1.0)
                .child(text(hero.symbol).font(typo::page_title()).color(pal.ink))
                .child(
                    text(hero.name)
                        .font(typo::badge())
                        .color(pal.ink_muted)
                        .truncate(),
                ),
        )
        .child(
            col()
                .items_end()
                .gap(1.0)
                .child(text(hero.price).font(typo::page_title()).color(pal.ink))
                .child(text(hero.delta).font(typo::badge()).color(pal.ink_sub)),
        );

    let chart_w = if compact { 165.0 } else { 248.0 };
    let chart_h = if compact { 76.0 } else { 104.0 };
    let chart = vector_line_chart(pal, hero.series, chart_w, chart_h, true);

    let mut rows_col = col().w_full().min_w(0.0).gap(6.0);
    for q in &quotes[1..] {
        rows_col = rows_col.child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(6.0)
                .py(2.0)
                .child(
                    text(q.symbol)
                        .font(typo::label())
                        .color(pal.ink)
                        .w(if compact { 42.0 } else { 52.0 })
                        .truncate(),
                )
                .children((!compact).then(|| vector_line_chart(pal, q.series, 54.0, 18.0, false)))
                .child(
                    text(q.price)
                        .font(typo::small())
                        .color(pal.ink_sub)
                        .truncate(),
                )
                .child(
                    el().px(6.0)
                        .py(2.0)
                        .radius(8.0)
                        .fill(pal.pill_fill)
                        .border(1.0, pal.inner_border)
                        .child(text(q.delta).font(typo::badge()).color(pal.ink_sub)),
                ),
        );
    }

    let body = col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .gap(10.0)
        .scroll(ScrollSpec::default())
        .child(tab_strip)
        .child(hero_head)
        .child(el().w_full().center().child(chart))
        .child(el().w_full().h(1.0).fill(pal.inner_border))
        .child(rows_col);

    air_panel_card(
        s,
        t,
        pal,
        slot_idx,
        AirDesktopPanel::Markets,
        &ic::CHART_BREAKOUT_SQUARE,
        None,
        None,
        body,
    )
}

fn vector_line_chart(
    pal: &AirPalette,
    series: &[f32],
    w: f32,
    h: f32,
    with_grid: bool,
) -> El {
    let mut shape = Shape::new();
    let pad_l = if with_grid { 6.0 } else { 2.0 };
    let pad_r = 4.0;
    let pad_t = 6.0;
    let pad_b = if with_grid { 10.0 } else { 2.0 };
    let uw = (w - pad_l - pad_r).max(12.0);
    let uh = (h - pad_t - pad_b).max(8.0);

    if with_grid {
        let grid_col = pal.ink_muted.alpha(0.18);
        for step in 0..4 {
            let y = pad_t + uh * (step as f32 / 3.0);
            shape = shape.stroke_with(
                vec![[pad_l, y], [pad_l + uw, y]],
                false,
                1.0,
                LineCap::Butt,
                grid_col,
            );
        }
    }

    if series.len() >= 2 {
        let mut pts: Vec<[f32; 2]> = Vec::with_capacity(series.len());
        for (i, v) in series.iter().enumerate() {
            let x = pad_l + uw * (i as f32 / (series.len() - 1) as f32);
            let y = pad_t + uh * (1.0 - v.clamp(0.0, 1.0));
            pts.push([x, y]);
        }
        if with_grid {
            let mut poly = pts.clone();
            poly.push([pad_l + uw, pad_t + uh]);
            poly.push([pad_l, pad_t + uh]);
            let area_path = Path::new().polygon(poly);
            shape = shape.fill_path(&area_path, pal.ink.alpha(if pal.dark { 0.10 } else { 0.08 }));
        }
        shape = shape.stroke_with(
            pts,
            false,
            if with_grid { 1.7 } else { 1.3 },
            LineCap::Round,
            pal.ink.alpha(0.78),
        );
    }

    canvas(shape).size(w, h)
}

pub fn news_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    pal: &AirPalette,
    slot_idx: usize,
    compact: bool,
) -> El {
    let tab = s.phase7.air_desktop.news_tab;
    let toggle = row()
        .px(2.0)
        .py(2.0)
        .radius(10.0)
        .fill(pal.inner_fill)
        .border(1.0, pal.inner_border)
        .gap(2.0)
        .child(mini_tab(pal, "air-news-t0", "News", tab == 0, |st| {
            st.phase7.air_desktop.news_tab = 0;
        }))
        .child(mini_tab(pal, "air-news-t1", "Social", tab == 1, |st| {
            st.phase7.air_desktop.news_tab = 1;
        }));

    let items: [(&str, &str); 3] = if tab == 1 {
        [
            (
                "@incord_ai: Watchman pure-Rust AI desktop voice operator preview is live",
                "X · 12m ago",
            ),
            (
                "@markets_live: S&P 500 & Nasdaq lead broad semiconductor rally into close",
                "X · 38m ago",
            ),
            (
                "@dev_pulse: Local on-device models cut voice round-trip latency under 300ms",
                "X · 1h ago",
            ),
        ]
    } else {
        [
            (
                "Markets extend gains as rate cut bets strengthen",
                "Markets · 24m ago",
            ),
            (
                "AI agents move from pilot to production across industries",
                "Tech · 1h ago",
            ),
            (
                "New chip architecture boosts on-device AI performance",
                "AI · 2h ago",
            ),
        ]
    };

    let mut list = col().w_full().min_w(0.0).gap(8.0);
    for (idx, (headline, meta)) in items.iter().enumerate() {
        let thumb = (!compact).then(|| {
            el().size(48.0, 38.0)
                .radius(9.0)
                .clip_rounded(9.0)
                .fill(pal.pill_fill)
                .gradient(pal.card_sheen, pal.shadow_soft.alpha(0.35))
                .border(1.0, pal.card_border)
                .center()
                .child(glass_icon(
                    t,
                    if tab == 1 { &ic::X_LOGO } else { &ic::FILE_TEXT },
                    15.0,
                    pal.ink_muted,
                ))
        });

        list = list.child(
            row()
                .key(format!("air-news-row-{tab}-{idx}"))
                .w_full()
                .min_w(0.0)
                .px(8.0)
                .py(7.0)
                .radius(12.0)
                .fill(pal.inner_fill)
                .border(1.0, pal.inner_border)
                .hover(pal.pill_active)
                .center_y()
                .gap(9.0)
                .children(thumb)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(
                            text(*headline)
                                .font(typo::small())
                                .color(pal.ink)
                                .w_full()
                                .min_w(0.0)
                                .wrap(),
                        )
                        .child(text(*meta).font(typo::badge()).color(pal.ink_muted)),
                ),
        );
    }

    let trends = ["AI Agents", "Rate Cut", "Semiconductors", "Robotics"];
    let mut chips = row().w_full().min_w(0.0).flex_wrap().gap(5.0);
    for tag in trends {
        chips = chips.child(
            el().px(8.0)
                .py(3.5)
                .radius(10.0)
                .fill(pal.pill_fill)
                .border(1.0, pal.inner_border)
                .hover(pal.pill_active)
                .child(text(tag).font(typo::badge()).color(pal.ink_sub)),
        );
    }

    let body = col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .gap(10.0)
        .scroll(ScrollSpec::default())
        .child(list)
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .gap(5.0)
                .child(text("Trending").font(typo::badge()).color(pal.ink_muted))
                .child(chips),
        );

    air_panel_card(
        s,
        t,
        pal,
        slot_idx,
        AirDesktopPanel::NewsSocial,
        &ic::FILE_TEXT,
        None,
        Some(toggle),
        body,
    )
}

fn mini_tab(
    pal: &AirPalette,
    key: &'static str,
    label: &'static str,
    active: bool,
    on_press: fn(&mut WatchmanState),
) -> El {
    el().key(key)
        .role("button")
        .label(label)
        .px(7.0)
        .py(2.5)
        .radius(8.0)
        .fill(if active {
            pal.pill_active
        } else {
            Color::TRANSPARENT
        })
        .on_press(on_press)
        .child(
            text(label)
                .font(typo::badge())
                .color(if active { pal.ink } else { pal.ink_muted }),
        )
}
