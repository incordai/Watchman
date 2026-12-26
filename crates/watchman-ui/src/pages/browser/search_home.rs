//! Incord X Search Home (`IncordSearchHome.tsx` 1:1 native Rune port).
//!
//! - Exact **INCORD X** glass-outline wordmark spanning the search box width, with the X's long
//!   diagonal stroke running cleanly behind the liquid-glass search bar and out below it.
//! - Liquid-glass search box with **edge-only category color glow**, live search input,
//!   Mic dictation icon, and AI Sparkle icon (no button boxes around icons).
//! - Single-line plain-word categories (`General`, `Finance`, `Business`, `Research`, `Commerce`)
//!   that smoothly type out their topics on hover with a live caret.

#![forbid(unsafe_code)]

use rune::{
    BackdropBlur, Color, El, Icon, Key, LineCap, Shape, Tx, canvas, col, el, row, text,
};
use rune_kit::{Kit, Placement, TextInput};
use watchman_browser::{
    COMING_SOON_LINE, SEARCH_CATEGORIES, SEARCH_ENGINES, SearchEngine, category_color_rgb,
    category_scope_hint, typed_at,
};
use watchman_icons as ic;
use watchman_kit::{glass_icon, glass_popover};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{BrowserPaneTab, WatchmanState};

fn search_engine_icon(engine: SearchEngine) -> &'static Icon {
    match engine {
        SearchEngine::Google => &ic::GOOGLE_LOGO,
        SearchEngine::DuckDuckGo => &ic::DUCKDUCKGO_LOGO,
        SearchEngine::Brave => &ic::BRAVE_LOGO,
        SearchEngine::Bing => &ic::BING_LOGO,
        SearchEngine::IncordXDemo => &ic::INCORD_MARK,
    }
}

fn operator_entries() -> [(&'static str, &'static str, &'static Icon); 6] {
    [
        ("site:", "Site (site:domain.com)", &ic::GLOBE),
        ("filetype:pdf", "PDF files (filetype:pdf)", &ic::FILE_TEXT),
        ("intitle:", "Page title (intitle:)", &ic::SEARCH),
        ("inurl:", "URL path (inurl:)", &ic::LINK2),
        ("site:reddit.com ", "Reddit", &ic::REDDIT_LOGO),
        ("site:github.com ", "GitHub", &ic::GITHUB),
    ]
}

pub fn category_rune_color(id: &str) -> Color {
    let [r, g, b] = category_color_rgb(id);
    Color::srgb_u8(r, g, b)
}

/// Draws the INCORD X wordmark (`solid = false` for the big glass outline home mark with the
/// extended diagonal slash; `solid = true` for the compact results-bar mark).
pub fn incord_x_wordmark(
    t: &WatchmanTheme,
    width: f32,
    height: f32,
    rim_color: Color,
    solid: bool,
    extended_x: bool,
) -> El {
    // Coordinate space matches `IncordSearchHome.tsx`: x in 0..834, y in 0..100 (extended X down to 228)
    let sx = width / 834.0;
    let sy = if extended_x { height / 228.0 } else { height / 104.0 };
    let scale = sx.min(sy);
    let ox = (width - 834.0 * scale) * 0.5;
    let oy = 2.0 * scale;
    let pt = |x: f32, y: f32| -> [f32; 2] { [ox + x * scale, oy + y * scale] };

    let stroke_col = if solid {
        t.content.alpha(0.92)
    } else {
        rim_color.alpha(if t.dark { 0.72 } else { 0.86 })
    };
    let glow_col = rim_color.alpha(if t.dark { 0.22 } else { 0.28 });
    let sw = if solid { (4.8 * scale).max(1.8) } else { (1.75 * scale).max(1.1) };

    let mut shape = Shape::new();

    // Helper: draw one closed glyph contour (plus subtle rim aura when in glass-outline mode)
    let add_poly = |mut s: Shape, pts: &[(f32, f32)]| -> Shape {
        let mapped: Vec<[f32; 2]> = pts.iter().map(|&(x, y)| pt(x, y)).collect();
        if !solid {
            s = s.stroke_with(
                mapped.clone(),
                true,
                sw + 2.2,
                LineCap::Round,
                glow_col,
            );
        }
        s.stroke_with(mapped, true, sw, LineCap::Round, stroke_col)
    };

    // I (x=0): upper cap + main stem with 6-unit cut at y=12..18
    shape = add_poly(shape, &[(0.0, 0.0), (29.0, 0.0), (29.0, 12.0), (0.0, 12.0)]);
    shape = add_poly(shape, &[(0.0, 18.0), (29.0, 18.0), (29.0, 100.0), (0.0, 100.0)]);

    // N (x=37)
    shape = add_poly(
        shape,
        &[
            (37.0, 0.0), (123.0, 0.0), (149.4, 22.0), (160.6, 78.0),
            (131.6, 78.0), (123.2, 36.0), (111.0, 26.0), (64.0, 26.0),
            (64.0, 100.0), (37.0, 100.0),
        ],
    );
    shape = add_poly(shape, &[(132.8, 84.0), (161.8, 84.0), (165.0, 100.0), (136.0, 100.0)]);

    // C (x=169)
    shape = add_poly(
        shape,
        &[
            (197.0, 0.0), (237.0, 0.0), (237.0, 26.0), (209.0, 26.0),
            (196.0, 39.0), (196.0, 74.0), (288.0, 74.0), (288.0, 100.0),
            (169.0, 100.0), (169.0, 28.0),
        ],
    );
    shape = add_poly(shape, &[(243.0, 0.0), (257.0, 0.0), (257.0, 26.0), (243.0, 26.0)]);

    // O (x=306)
    shape = add_poly(
        shape,
        &[
            (306.0, 28.0), (334.0, 0.0), (397.0, 0.0), (425.0, 28.0),
            (425.0, 72.0), (397.0, 100.0), (352.0, 100.0), (352.0, 74.0),
            (398.0, 74.0), (398.0, 26.0), (346.0, 26.0), (333.0, 39.0),
            (333.0, 74.0), (306.0, 74.0),
        ],
    );
    shape = add_poly(shape, &[(333.0, 74.0), (346.0, 74.0), (346.0, 100.0), (333.0, 100.0)]);

    // R (x=442)
    shape = add_poly(
        shape,
        &[
            (442.0, 78.0), (442.0, 28.0), (470.0, 0.0), (530.0, 0.0),
            (530.0, 50.0), (561.0, 50.0), (561.0, 100.0), (530.0, 100.0),
            (530.0, 74.0), (503.0, 74.0), (503.0, 26.0), (469.0, 26.0),
            (469.0, 78.0),
        ],
    );
    shape = add_poly(shape, &[(442.0, 84.0), (469.0, 84.0), (469.0, 100.0), (442.0, 100.0)]);

    // D (x=578)
    shape = add_poly(
        shape,
        &[
            (578.0, 0.0), (650.0, 0.0), (650.0, 26.0), (605.0, 26.0),
            (605.0, 74.0), (670.0, 74.0), (670.0, 26.0), (697.0, 26.0),
            (697.0, 72.0), (669.0, 100.0), (578.0, 100.0),
        ],
    );
    shape = add_poly(shape, &[(656.0, 0.0), (670.0, 0.0), (670.0, 26.0), (656.0, 26.0)]);

    // X (x=715): short "\" split at y=72..78 + long "/" extending behind the search bar down to y=224!
    let x0 = 715.0;
    shape = add_poly(shape, &[(x0, 0.0), (x0 + 34.0, 0.0), (x0 + 95.2, 72.0), (x0 + 61.2, 72.0)]);
    shape = add_poly(
        shape,
        &[(x0 + 66.3, 78.0), (x0 + 100.3, 78.0), (x0 + 119.0, 100.0), (x0 + 85.0, 100.0)],
    );
    if extended_x {
        shape = add_poly(
            shape,
            &[
                (x0 + 85.0, 0.0),
                (x0 + 119.0, 0.0),
                (x0 - 74.0, 224.0),
                (x0 - 108.0, 224.0),
            ],
        );
    } else {
        shape = add_poly(
            shape,
            &[
                (x0 + 85.0, 0.0),
                (x0 + 119.0, 0.0),
                (x0 + 34.0, 100.0),
                (x0, 100.0),
            ],
        );
    }

    // Orange Incord X cut accent line across the X's gap
    shape = shape.stroke_with(
        vec![pt(x0 + 63.8, 75.0), pt(x0 + 97.8, 75.0)],
        false,
        (2.4 * scale).max(1.5),
        LineCap::Butt,
        t.logo.alpha(0.92),
    );

    canvas(shape).size(width, height)
}

/// Shared liquid-glass search bar (`GlassSearchBar` in `IncordSearchHome.tsx`), used on BOTH
/// the Incord X Home page and the top of the Incord X Results page!
/// Features clean **icon-only dropdowns inside the bar** for Search Engine (brand logo) and
/// Search Operators/Sites (`site:`, `filetype:pdf`, `intitle:`, `inurl:`, Reddit, GitHub).
pub fn glass_search_bar(
    tab: &BrowserPaneTab,
    t: &WatchmanTheme,
    kit: &Kit,
    rim_color: Color,
    compact: bool,
    overlays: &mut Vec<El>,
) -> El {
    let tid_submit = tab.id.clone();
    let tid_key = tab.id.clone();
    let tid_eng_btn = tab.id.clone();
    let tid_eng_close = tab.id.clone();
    let tid_ops_btn = tab.id.clone();
    let tid_ops_close = tab.id.clone();
    let tid_mic = tab.id.clone();
    let tid_ask = tab.id.clone();
    let bar_h = if compact { 38.0 } else { 48.0 };
    let radius = if compact { 10.0 } else { 12.0 };
    let icon_sz = if compact { 15.0 } else { 17.5 };

    let placeholder = format!("Search with {}, or type an address", tab.search_engine.label());
    let input_el = el()
        .key(format!("ixs-input-{}-{}", tab.id, if compact { "c" } else { "h" }))
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .child(
            TextInput::new(&tab.search_input)
                .plain()
                .width(None)
                .label("Search or enter an address")
                .placeholder(placeholder)
                .on_edit(WatchmanState::current_browser_search_edit)
                .on_key(move |st: &mut WatchmanState, ev, _| {
                    if matches!(ev.key, Key::Enter) && !ev.mods.shift {
                        let raw = st
                            .browser
                            .find(&tid_key)
                            .map(|b| b.search_input.text.clone())
                            .unwrap_or_default();
                        st.browser_submit_input(&tid_key, raw);
                        return true;
                    }
                    false
                })
                .on_submit(move |st: &mut WatchmanState, _: &mut Tx| {
                    let raw = st
                        .browser
                        .find(&tid_submit)
                        .map(|b| b.search_input.text.clone())
                        .unwrap_or_default();
                    st.browser_submit_input(&tid_submit, raw);
                })
                .build(kit),
        );

    // Search Engine logo icon dropdown INSIDE the left of the search bar
    let mut engine_menu = col().w_full().padding(4.0).gap(2.0);
    for &eng in SEARCH_ENGINES {
        let active = tab.search_engine == eng;
        let tid_pick = tab.id.clone();
        engine_menu = engine_menu.child(
            row()
                .key(format!("ixs-eng-{}-{}", tab.id, eng.id()))
                .role("menuitem")
                .w_full()
                .h(28.0)
                .px(8.0)
                .gap(8.0)
                .center_y()
                .radius(6.0)
                .clip_rounded(6.0)
                .fill(if active { t.selection } else { Color::TRANSPARENT })
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                    if let Some(b) = st.browser.find_mut(&tid_pick) {
                        b.search_engine = eng;
                        b.engine_menu_open = false;
                    }
                })
                .child(glass_icon(
                    t,
                    search_engine_icon(eng),
                    14.0,
                    if active { t.accent } else { t.content_secondary },
                ))
                .child(
                    text(eng.label())
                        .font(if active { typo::label() } else { typo::small() })
                        .color(if active { t.content } else { t.content_secondary })
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate(),
                )
                .children(active.then(|| glass_icon(t, &ic::CHECK, 12.0, t.accent))),
        );
    }

    let engine_picker = glass_popover(
        format!("ixs-eng-pop-{}", tab.id),
        t,
        kit,
        overlays,
        tab.engine_menu_open,
        Placement::BottomStart,
        180.0,
        el().key(format!("ixs-eng-btn-{}", tab.id))
            .role("button")
            .size(28.0, 28.0)
            .shrink_by(0.0)
            .center()
            .radius(7.0)
            .fill(if tab.engine_menu_open {
                t.selection
            } else {
                Color::TRANSPARENT
            })
            .hover(t.content.alpha(0.08))
            .help(format!("Search engine: {} (click to switch)", tab.search_engine.label()))
            .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                if let Some(b) = st.browser.find_mut(&tid_eng_btn) {
                    b.engine_menu_open = !b.engine_menu_open;
                    if b.engine_menu_open {
                        b.operator_menu_open = false;
                    }
                }
            })
            .child(glass_icon(
                t,
                search_engine_icon(tab.search_engine),
                icon_sz,
                if tab.engine_menu_open { t.accent } else { t.content_secondary },
            )),
        engine_menu,
        move |st: &mut WatchmanState| {
            if let Some(b) = st.browser.find_mut(&tid_eng_close) {
                b.engine_menu_open = false;
            }
        },
    );

    // Search Operators / Site Filters icon dropdown INSIDE the right of the search bar
    let mut ops_menu = col().w_full().padding(4.0).gap(2.0);
    for (idx, (op, label, op_icon)) in operator_entries().iter().enumerate() {
        let tid_op = tab.id.clone();
        let op_str = *op;
        ops_menu = ops_menu.child(
            row()
                .key(format!("ixs-op-{}-{idx}", tab.id))
                .role("menuitem")
                .w_full()
                .h(28.0)
                .px(8.0)
                .gap(8.0)
                .center_y()
                .radius(6.0)
                .clip_rounded(6.0)
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                    st.browser_insert_search_operator(&tid_op, op_str);
                    if let Some(b) = st.browser.find_mut(&tid_op) {
                        b.operator_menu_open = false;
                    }
                })
                .child(glass_icon(t, op_icon, 14.0, t.content_secondary))
                .child(
                    text(*label)
                        .font(typo::small())
                        .color(t.content)
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate(),
                ),
        );
    }

    let ops_picker = glass_popover(
        format!("ixs-ops-pop-{}", tab.id),
        t,
        kit,
        overlays,
        tab.operator_menu_open,
        Placement::BottomEnd,
        210.0,
        el().key(format!("ixs-ops-btn-{}", tab.id))
            .role("button")
            .size(28.0, 28.0)
            .shrink_by(0.0)
            .center()
            .radius(7.0)
            .fill(if tab.operator_menu_open {
                t.selection
            } else {
                Color::TRANSPARENT
            })
            .hover(t.content.alpha(0.08))
            .help("Search filters (site:, filetype:pdf, intitle:, Reddit, GitHub)")
            .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                if let Some(b) = st.browser.find_mut(&tid_ops_btn) {
                    b.operator_menu_open = !b.operator_menu_open;
                    if b.operator_menu_open {
                        b.engine_menu_open = false;
                    }
                }
            })
            .child(glass_icon(
                t,
                &ic::SLIDERS,
                icon_sz - 1.5,
                if tab.operator_menu_open { t.accent } else { t.content_muted },
            )),
        ops_menu,
        move |st: &mut WatchmanState| {
            if let Some(b) = st.browser.find_mut(&tid_ops_close) {
                b.operator_menu_open = false;
            }
        },
    );

    // Liquid glass box: clear glass body + edge-only category color reflection!
    let glass_fill = if t.dark {
        Color::srgba_u8(255, 255, 255, 11)
    } else {
        Color::srgba_u8(255, 255, 255, 168)
    };

    el()
        .key(format!("ixs-bar-rim-{}", tab.id))
        .w_full()
        .radius(radius + 1.5)
        .padding(1.5)
        .fill(rim_color.alpha(if t.dark { 0.34 } else { 0.44 }))
        .child(
            row()
                .w_full()
                .h(bar_h)
                .px(if compact { 10.0 } else { 14.0 })
                .gap(8.0)
                .center_y()
                .radius(radius)
                .fill(glass_fill)
                .backdrop_blur(BackdropBlur::new(if t.dark { 18.0 } else { 14.0 }).saturate(1.35))
                .border(1.0, rim_color.alpha(if t.dark { 0.62 } else { 0.78 }))
                .child(engine_picker)
                .child(input_el)
                .child(ops_picker)
                // Clean Mic icon (no button box, exact `IncordSearchHome.tsx`)
                .child(
                    el().key(format!("ixs-mic-{}", tab.id))
                        .size(28.0, 28.0)
                        .shrink_by(0.0)
                        .center()
                        .radius(8.0)
                        .hover(t.content.alpha(0.08))
                        .help(if tab.mic_listening {
                            "Stop voice typing"
                        } else {
                            "Voice typing"
                        })
                        .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                            st.browser_toggle_mic(&tid_mic);
                        })
                        .child(glass_icon(
                            t,
                            &ic::MIC,
                            icon_sz,
                            if tab.mic_listening { t.danger } else { t.content_muted },
                        )),
                )
                // Clean AI Sparkle icon (sends words to Chat!)
                .child(
                    el().key(format!("ixs-ask-{}", tab.id))
                        .size(28.0, 28.0)
                        .shrink_by(0.0)
                        .center()
                        .radius(8.0)
                        .hover(t.accent.alpha(0.14))
                        .help("Ask the AI")
                        .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                            let words = st
                                .browser
                                .find(&tid_ask)
                                .map(|b| b.search_input.text.clone())
                                .unwrap_or_default();
                            st.browser_ask_ai(words);
                        })
                        .child(glass_icon(t, &ic::SPARKLES, icon_sz, t.accent)),
                ),
        )
}

/// Full Incord X Search Home stage (rendered on transparent Watchman glass background!).
pub fn view(tab: &BrowserPaneTab, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let active_tint = tab
        .hovered_category
        .as_deref()
        .unwrap_or(tab.category.as_str());
    let rim_color = category_rune_color(active_tint);
    let stage_w = 580.0_f32;

    // Wordmark + Search Bar layered so the X's long diagonal slash runs BEHIND the glass search box!
    let mark_and_bar = el()
        .key(format!("ixs-hero-{}", tab.id))
        .w_full()
        .max_w(stage_w)
        .h(162.0)
        .child(
            el().absolute(0.0, 0.0)
                .w(stage_w)
                .h(160.0)
                .child(incord_x_wordmark(t, stage_w, 160.0, rim_color, false, true)),
        )
        .child(
            el().absolute(0.0, 74.0)
                .w(stage_w)
                .child(glass_search_bar(tab, t, kit, rim_color, false, overlays)),
        );

    // Single-line plain-word categories with live hover-typing animation (`CategoryWord`)
    let mut cats_row = row()
        .key(format!("ixs-cats-{}", tab.id))
        .center_y()
        .gap(22.0)
        .pt(6.0);

    for cat in SEARCH_CATEGORIES {
        let is_chosen = tab.category == cat.id;
        let is_hovered = tab.hovered_category.as_deref() == Some(cat.id);
        let c_col = category_rune_color(cat.id);
        let shown = if is_hovered {
            let elapsed = tab.anim_now_ms.saturating_sub(tab.hover_started_ms);
            format!("{}|", typed_at(cat.topics, elapsed))
        } else {
            cat.label.to_string()
        };
        let tid_click = tab.id.clone();
        let tid_hover = tab.id.clone();
        let cat_id_click = cat.id.to_string();
        let cat_id_hover = cat.id.to_string();

        cats_row = cats_row.child(
            el().key(format!("ixs-cat-{}-{}", tab.id, cat.id))
                .px(4.0)
                .py(3.0)
                .on_hover_change(move |st: &mut WatchmanState, over, _| {
                    if let Some(b) = st.browser.find_mut(&tid_hover) {
                        if over {
                            b.hovered_category = Some(cat_id_hover.clone());
                            b.hover_started_ms = 0;
                        } else if b.hovered_category.as_deref() == Some(cat_id_hover.as_str()) {
                            b.hovered_category = None;
                        }
                    }
                })
                .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                    if let Some(b) = st.browser.find_mut(&tid_click) {
                        b.category = cat_id_click.clone();
                    }
                })
                .child(
                    text(shown)
                        .font(if is_chosen || is_hovered {
                            typo::body_medium()
                        } else {
                            typo::body()
                        })
                        .color(if is_hovered || is_chosen {
                            c_col
                        } else {
                            t.content_muted
                        }),
                ),
        );
    }

    // Clean subtle scope hint + Incord X note (no cluttered text buttons below the bar!)
    let scope_hint = col()
        .items_center()
        .gap(4.0)
        .pt(24.0)
        .child(
            text(category_scope_hint(&tab.category))
                .font(typo::small())
                .color(t.content_muted),
        )
        .child(
            text(COMING_SOON_LINE)
                .font(typo::badge())
                .color(t.content_faint),
        );

    col()
        .key(format!("ixs-home-page-{}", tab.id))
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .center()
        .px(24.0)
        .pb(36.0)
        .child(
            col()
                .w_full()
                .max_w(stage_w)
                .items_center()
                .gap(8.0)
                .child(mark_and_bar)
                .child(cats_row)
                .child(scope_hint),
        )
}
