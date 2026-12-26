//! Full-Screen Apple Liquid Glass + Frosted Neumorphic **Watchman AI Desktop** (Air Menu replacement).
//! - ZERO top bar: full-height 3×2 aligned liquid-glass grid above a floating Apple Liquid Glass
//!   footer dock (matching `liquid-glass-effect-macos-button-background`: translucent tint + bright
//!   dual specular rim + soft frost).
//! - ALL 6 boxes (all 4 side boxes + 2 center boxes) share the EXACT same locked 50/50 row height
//!   baseline — horizontally resizable side-by-side ONLY (no up/down height drift).
//! - ANY box can be dragged directly onto ANY other box (or swapped via its `⋯` menu) to replace/swap.
//! - Footer bar ONLY changes the active page inside the Center Main Stage (`Home | Chat | Browser |
//!   Terminal | Notes | Projects`) without moving any other box.

#![forbid(unsafe_code)]

pub mod inbox_companion;
pub mod markets_news;
pub mod state;
pub mod workspace_games;

use rune::{
    Color, ColorScheme, Cx, El, Icon, Key, KeyEvent, PayloadHoverPhase, Tx, col, el, row, text,
};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{edge_light_ring, glass_icon, with_glass_surface_edge};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub use state::{AirDesktopPanel, AirDesktopState, AirPanelDrag};

/// 60 FPS animation tick for the standalone Watchman AI Desktop window:
/// animates the Watchman relief mask clay-orange eyes, 3D Uma Orb, and voice waveform.
pub fn poll(s: &mut WatchmanState, now: f64, tx: &mut Tx) -> bool {
    if !s.phase7.air_menu_open {
        return false;
    }
    s.thinking_anim_secs = now;
    let _ = s.tick_notices_and_expiry(now);
    tx.request_poll();
    true
}

pub fn on_key(s: &mut WatchmanState, ev: &KeyEvent, _tx: &mut Tx) -> bool {
    match &ev.key {
        Key::Escape if s.phase7.air_desktop.panel_menu_slot.is_some() => {
            s.phase7.air_desktop.panel_menu_slot = None;
            true
        }
        Key::Escape if s.phase7.air_desktop.maximized_slot.is_some() => {
            s.phase7.air_desktop.maximized_slot = None;
            true
        }
        Key::Escape if s.phase7.air_desktop.center_expanded => {
            s.phase7.air_desktop.center_expanded = false;
            true
        }
        Key::Escape => {
            s.close_spatial_air_hud();
            true
        }
        _ => false,
    }
}

/// Shared Apple Liquid Glass + deeper frosted palette derived from the live `WatchmanTheme`.
/// Footer dock uses luminous translucent liquid glass; panels use the same liquid glass rim with
/// richer frost so all text, charts, and controls remain crisp and readable.
#[derive(Clone, Copy)]
pub struct AirPalette {
    pub dark: bool,
    pub backdrop_top: Color,
    pub backdrop_bot: Color,
    pub card_fill: Color,
    pub card_sheen: Color,
    pub card_border: Color,
    pub dock_fill: Color,
    pub dock_sheen: Color,
    pub dock_border: Color,
    pub inner_fill: Color,
    pub inner_border: Color,
    pub pill_fill: Color,
    pub pill_active: Color,
    pub pill_border: Color,
    pub ink: Color,
    pub ink_sub: Color,
    pub ink_muted: Color,
    pub shadow_soft: Color,
}

impl AirPalette {
    pub fn from_theme(t: &WatchmanTheme) -> Self {
        let glass = t.body_glass;
        if t.dark {
            // Deeper frosted obsidian liquid glass so white text is 100% crisp over desktop wallpaper
            let bg_a = if glass { 176 } else { 242 };
            let card_a = if glass { 206 } else { 232 };
            let dock_a = if glass { 148 } else { 196 };
            Self {
                dark: true,
                backdrop_top: Color::srgba_u8(16, 19, 25, bg_a),
                backdrop_bot: Color::srgba_u8(9, 11, 16, bg_a),
                card_fill: Color::srgba_u8(26, 30, 38, card_a),
                card_sheen: Color::WHITE.alpha(0.11),
                card_border: Color::WHITE.alpha(0.24),
                dock_fill: Color::srgba_u8(36, 42, 54, dock_a),
                dock_sheen: Color::WHITE.alpha(0.22),
                dock_border: Color::WHITE.alpha(0.42),
                inner_fill: Color::WHITE.alpha(0.075),
                inner_border: Color::WHITE.alpha(0.15),
                pill_fill: Color::WHITE.alpha(0.09),
                pill_active: Color::WHITE.alpha(0.24),
                pill_border: Color::WHITE.alpha(0.26),
                ink: Color::srgba_u8(248, 250, 254, 252),
                ink_sub: Color::srgba_u8(212, 218, 228, 238),
                ink_muted: Color::srgba_u8(162, 170, 184, 220),
                shadow_soft: Color::BLACK.alpha(0.46),
            }
        } else {
            // Luminous Apple Liquid Glass pearl-frost so dark text is razor-sharp and readable
            let bg_a = if glass { 172 } else { 244 };
            let card_a = if glass { 218 } else { 238 };
            let dock_a = if glass { 164 } else { 210 };
            Self {
                dark: false,
                backdrop_top: Color::srgba_u8(232, 237, 244, bg_a),
                backdrop_bot: Color::srgba_u8(212, 219, 230, bg_a),
                card_fill: Color::srgba_u8(248, 250, 254, card_a),
                card_sheen: Color::WHITE.alpha(0.72),
                card_border: Color::WHITE.alpha(0.92),
                dock_fill: Color::srgba_u8(252, 253, 255, dock_a),
                dock_sheen: Color::WHITE.alpha(0.84),
                dock_border: Color::WHITE.alpha(0.96),
                inner_fill: Color::srgba_u8(255, 255, 255, 168),
                inner_border: Color::srgba_u8(176, 186, 200, 132),
                pill_fill: Color::srgba_u8(255, 255, 255, 148),
                pill_active: Color::srgba_u8(255, 255, 255, 242),
                pill_border: Color::srgba_u8(186, 196, 210, 150),
                ink: Color::srgba_u8(18, 22, 28, 252),
                ink_sub: Color::srgba_u8(56, 64, 76, 238),
                ink_muted: Color::srgba_u8(98, 108, 122, 224),
                shadow_soft: Color::srgba_u8(120, 132, 150, 68),
            }
        }
    }
}

/// Standalone full-screen Watchman AI Desktop view (no top bar — 6 aligned liquid-glass panels +
/// floating Apple Liquid Glass footer dock).
pub fn standalone_view(s: &WatchmanState, cx: &mut Cx<WatchmanState>) -> El {
    let dark = match s.appearance {
        ColorScheme::System => cx.system_dark(),
        ColorScheme::Light => false,
        ColorScheme::Dark => true,
    };
    let t = WatchmanTheme::resolve(s.appearance_params(dark, cx.window_backdrop(), cx.env().scale));
    cx.help_look(t.help_look());
    let kit = t.kit();
    let pal = AirPalette::from_theme(&t);

    let grid = desktop_grid_view(s, &t, &kit, &pal);
    let dock = bottom_dock_view(s, &t, &pal);

    col()
        .key("air-desktop-root")
        .w_full()
        .h_full()
        .fill(pal.backdrop_top)
        .gradient(pal.backdrop_top, pal.backdrop_bot)
        .px(16.0)
        .pt(14.0)
        .pb(14.0)
        .gap(12.0)
        .child(el().grow(1.0).min_h(0.0).w_full().min_w(0.0).child(grid))
        .child(dock)
}

fn desktop_grid_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, pal: &AirPalette) -> El {
    let desk = &s.phase7.air_desktop;
    if let Some(max_idx) = desk.maximized_slot
        && max_idx < 6
    {
        return el()
            .key("air-grid-maximized")
            .w_full()
            .h_full()
            .child(render_slot(s, t, kit, pal, max_idx, false));
    }

    let (l_share, c_share, r_share) = desk.effective_col_shares();
    let sides_compact = desk.center_expanded;

    // 3 columns × 2 equal-height rows: every top box has exact 50% height and every bottom box
    // has exact 50% height across Left, Center, and Right (side-by-side shrink/expand ONLY!).
    let col_left = equal_height_column(s, t, kit, pal, 0, sides_compact, l_share);
    let col_center = equal_height_column(s, t, kit, pal, 1, false, c_share);
    let col_right = equal_height_column(s, t, kit, pal, 2, sides_compact, r_share);

    row()
        .key("air-desktop-grid")
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .gap(6.0)
        .child(col_left)
        .child(col_splitter(pal, "air-split-left", 0))
        .child(col_center)
        .child(col_splitter(pal, "air-split-right", 2))
        .child(col_right)
}

fn equal_height_column(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    pal: &AirPalette,
    col_idx: usize,
    compact: bool,
    width_share: f32,
) -> El {
    let top_slot = col_idx * 2;
    let bot_slot = top_slot + 1;

    col()
        .key(format!("air-col-{col_idx}"))
        .grow(width_share)
        .min_w(0.0)
        .h_full()
        .min_h(0.0)
        .gap(10.0)
        .child(
            el().grow(1.0)
                .min_h(0.0)
                .w_full()
                .min_w(0.0)
                .child(render_slot(s, t, kit, pal, top_slot, compact)),
        )
        .child(
            el().grow(1.0)
                .min_h(0.0)
                .w_full()
                .min_w(0.0)
                .child(render_slot(s, t, kit, pal, bot_slot, compact)),
        )
}

/// Horizontal-only side-by-side resize divider (never resizes vertically).
fn col_splitter(pal: &AirPalette, key: &'static str, side_col: usize) -> El {
    el().key(key)
        .role("button")
        .label("Resize side-by-side width")
        .help("Click to shrink/expand columns side-by-side")
        .w(6.0)
        .h_full()
        .center()
        .on_press(move |st: &mut WatchmanState| {
            if st.phase7.air_desktop.center_expanded {
                st.phase7.air_desktop.center_expanded = false;
            } else if side_col == 0 {
                st.phase7.air_desktop.nudge_column_width(0, -0.04);
            } else {
                st.phase7.air_desktop.nudge_column_width(2, -0.04);
            }
        })
        .child(
            el().w(2.5)
                .h(52.0)
                .radius(2.0)
                .fill(pal.card_border.alpha(0.55))
                .hover(pal.ink_muted.alpha(0.7)),
        )
}

fn render_slot(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    pal: &AirPalette,
    slot_idx: usize,
    compact: bool,
) -> El {
    let panel = s.phase7.air_desktop.slots[slot_idx];
    match panel {
        AirDesktopPanel::Markets => markets_news::markets_card(s, t, pal, slot_idx, compact),
        AirDesktopPanel::NewsSocial => markets_news::news_card(s, t, pal, slot_idx, compact),
        AirDesktopPanel::Workspace => {
            workspace_games::workspace_card(s, t, kit, pal, slot_idx, compact)
        }
        AirDesktopPanel::GameLounge => {
            workspace_games::game_lounge_card(s, t, pal, slot_idx, compact)
        }
        AirDesktopPanel::InboxSchedule => {
            inbox_companion::inbox_card(s, t, pal, slot_idx, compact)
        }
        AirDesktopPanel::AiCompanion => {
            inbox_companion::companion_card(s, t, pal, slot_idx, compact)
        }
    }
}

/// Shared Apple Liquid Glass frosted panel container:
/// - Drag header onto ANY other box to swap/replace immediately!
/// - `⋯` menu offers 1-click swap with EVERY other box + horizontal Wider/Narrower + Full Screen.
#[allow(clippy::too_many_arguments)]
pub(crate) fn air_panel_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    pal: &AirPalette,
    slot_idx: usize,
    panel: AirDesktopPanel,
    icon_glyph: &'static Icon,
    header_center: Option<El>,
    header_right_extra: Option<El>,
    body: El,
) -> El {
    let desk = &s.phase7.air_desktop;
    let menu_open = desk.panel_menu_slot == Some(slot_idx);
    let is_drop_hover = desk.drop_hover_slot == Some(slot_idx);
    let is_center = slot_idx == 2 || slot_idx == 3;
    let is_maximized = desk.maximized_slot == Some(slot_idx);
    let col_idx = slot_idx / 2;

    let mut right = row().center_y().gap(4.0);
    if let Some(extra) = header_right_extra {
        right = right.child(extra);
    }
    if slot_idx == 2 || is_maximized {
        let expanded = desk.center_expanded || is_maximized;
        right = right.child(card_hdr_btn(
            t,
            pal,
            format!("air-expand-{slot_idx}"),
            if expanded {
                &ic::MINIMIZE2
            } else {
                &ic::MAXIMIZE2
            },
            if expanded {
                "Restore balanced side-by-side width"
            } else {
                "Enlarge center (slide sides smaller)"
            },
            move |st| {
                if st.phase7.air_desktop.maximized_slot == Some(slot_idx) {
                    st.phase7.air_desktop.maximized_slot = None;
                } else {
                    st.phase7.air_desktop.toggle_center_expand();
                }
            },
        ));
    }
    right = right.child(card_hdr_btn(
        t,
        pal,
        format!("air-menu-btn-{slot_idx}"),
        &ic::MORE_HORIZONTAL,
        "Swap with any box or resize side-by-side",
        move |st| {
            if st.phase7.air_desktop.panel_menu_slot == Some(slot_idx) {
                st.phase7.air_desktop.panel_menu_slot = None;
            } else {
                st.phase7.air_desktop.panel_menu_slot = Some(slot_idx);
            }
        },
    ));

    // Draggable header: grab ANY box title bar and drop onto ANY other box to swap/replace!
    let drag_handle = row()
        .key(format!("air-drag-handle-{slot_idx}"))
        .center_y()
        .gap(7.0)
        .px(4.0)
        .py(2.0)
        .radius(8.0)
        .hover(pal.pill_fill)
        .help("Drag onto any other box to swap positions")
        .drag_payload(AirPanelDrag { from_slot: slot_idx })
        .drag_preview_label(format!("Swap {}", panel.title()))
        .child(glass_icon(t, icon_glyph, 15.0, pal.ink_sub))
        .child(
            text(panel.title())
                .font(typo::body_medium())
                .color(pal.ink)
                .truncate(),
        );

    let header = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(drag_handle)
        .children(header_center)
        .child(right);

    let shift_bar = menu_open.then(|| {
        let mut bar = row()
            .key(format!("air-shift-bar-{slot_idx}"))
            .w_full()
            .min_w(0.0)
            .flex_wrap()
            .px(8.0)
            .py(6.0)
            .radius(12.0)
            .fill(pal.inner_fill)
            .border(1.0, pal.inner_border)
            .gap(5.0);
        // 1-click swap with EVERY other box slot (0..6)
        for (other, other_slot) in desk.slots.iter().enumerate() {
            if other == slot_idx {
                continue;
            }
            let target_title = other_slot.title();
            bar = bar.child(shift_chip_owned(
                pal,
                format!("air-swap-{slot_idx}-to-{other}"),
                format!("↔ {target_title}"),
                move |st| st.phase7.air_desktop.swap_slots(slot_idx, other),
            ));
        }
        bar.child(shift_chip_owned(
            pal,
            format!("air-wider-{slot_idx}"),
            if is_center {
                "Enlarge Center".into()
            } else {
                "Wider".into()
            },
            move |st| {
                if is_center {
                    st.phase7.air_desktop.toggle_center_expand();
                } else {
                    st.phase7.air_desktop.nudge_column_width(col_idx, 0.04);
                }
            },
        ))
        .child(shift_chip_owned(
            pal,
            format!("air-narrow-{slot_idx}"),
            "Narrower".into(),
            move |st| st.phase7.air_desktop.nudge_column_width(col_idx, -0.04),
        ))
        .child(shift_chip_owned(
            pal,
            format!("air-max-{slot_idx}"),
            if is_maximized {
                "Restore".into()
            } else {
                "Full Screen".into()
            },
            move |st| {
                st.phase7.air_desktop.maximized_slot =
                    if st.phase7.air_desktop.maximized_slot == Some(slot_idx) {
                        None
                    } else {
                        Some(slot_idx)
                    };
                st.phase7.air_desktop.panel_menu_slot = None;
            },
        ))
    });

    let inner = col()
        .key(format!("air-panel-{}-{slot_idx}", panel.key_slug()))
        .hover_group()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .padding(14.0)
        .gap(10.0)
        .fill(pal.card_fill)
        .gradient(pal.card_sheen, Color::TRANSPARENT)
        .border(
            if is_drop_hover { 2.0 } else { 1.0 },
            if is_drop_hover {
                t.accent.alpha(0.92)
            } else {
                pal.card_border
            },
        )
        .accepts_payload(move |_: &WatchmanState, p| {
            p.downcast_ref::<AirPanelDrag>()
                .is_some_and(|d| d.from_slot != slot_idx)
        })
        .on_payload_hover(move |st: &mut WatchmanState, hover, _| {
            if matches!(hover.phase(), PayloadHoverPhase::Leave) {
                if st.phase7.air_desktop.drop_hover_slot == Some(slot_idx) {
                    st.phase7.air_desktop.drop_hover_slot = None;
                }
            } else {
                st.phase7.air_desktop.drop_hover_slot = Some(slot_idx);
            }
        })
        .on_payload_drop_as(move |st: &mut WatchmanState, drag: &AirPanelDrag, _, _| {
            st.phase7.air_desktop.swap_slots(drag.from_slot, slot_idx);
        })
        .child(header)
        .children(shift_bar)
        .child(el().grow(1.0).min_h(0.0).w_full().min_w(0.0).child(body))
        .child(edge_light_ring(t, 22.0));

    with_glass_surface_edge(inner, t, 22.0, true)
}

fn shift_chip_owned(
    pal: &AirPalette,
    key: String,
    label: String,
    on_press: impl Fn(&mut WatchmanState) + Send + Sync + 'static,
) -> El {
    el().key(key)
        .role("button")
        .label(label.clone())
        .px(8.0)
        .py(3.5)
        .radius(9.0)
        .fill(pal.pill_fill)
        .border(1.0, pal.pill_border)
        .hover(pal.pill_active)
        .on_press(on_press)
        .child(text(label).font(typo::badge()).color(pal.ink))
}

fn card_hdr_btn(
    t: &WatchmanTheme,
    pal: &AirPalette,
    key: String,
    glyph: &'static Icon,
    tip: &'static str,
    on_press: impl Fn(&mut WatchmanState) + Send + Sync + 'static,
) -> El {
    el().key(key)
        .role("button")
        .label(tip)
        .help(tip)
        .size(26.0, 26.0)
        .center()
        .radius(8.0)
        .hover(pal.pill_active)
        .on_press(on_press)
        .child(glass_icon(t, glyph, 14.0, pal.ink_muted))
}

/// Floating Apple macOS Liquid Glass footer dock:
/// ONLY switches the Center Main Page (`Home | Chat | Browser | Terminal | Notes | Projects`),
/// styled with layered translucent frost, top/bottom specular glass sheen, and pill hover states.
fn bottom_dock_view(s: &WatchmanState, t: &WatchmanTheme, pal: &AirPalette) -> El {
    let active = s.phase7.air_desktop.workspace_tab;
    let voice_on = s.phase7.air_desktop.voice_operator_listening && !s.phase7.air_hud_paused;
    let center_pages: [(usize, &'static Icon, &'static str); 6] = [
        (0, &ic::APP_WINDOW, "Home"),
        (1, &ic::MESSAGE_SQUARE, "Chat"),
        (2, &ic::GLOBE, "Browser"),
        (3, &ic::TERMINAL, "Terminal"),
        (4, &ic::FILE, "Notes"),
        (5, &ic::FOLDER, "Projects"),
    ];

    let mut dock_row = row().center_y().gap(6.0);
    for (idx, glyph, lbl) in center_pages {
        let is_on = active == idx;
        dock_row = dock_row.child(
            row()
                .key(format!("air-dock-page-{idx}"))
                .role("button")
                .label(format!("Switch center page to {lbl}"))
                .help(format!("Center Main Page: {lbl}"))
                .px(12.0)
                .py(7.0)
                .radius(12.0)
                .center_y()
                .gap(6.0)
                .fill(if is_on {
                    pal.pill_active
                } else {
                    Color::TRANSPARENT
                })
                .border(
                    1.0,
                    if is_on {
                        pal.dock_border
                    } else {
                        Color::TRANSPARENT
                    },
                )
                .hover(pal.pill_active)
                .on_press(move |st: &mut WatchmanState| {
                    st.phase7.air_desktop.select_center_page(idx);
                })
                .child(glass_icon(
                    t,
                    glyph,
                    15.5,
                    if is_on { pal.ink } else { pal.ink_sub },
                ))
                .child(
                    text(lbl)
                        .font(typo::badge())
                        .color(if is_on { pal.ink } else { pal.ink_sub }),
                ),
        );
    }

    dock_row = dock_row
        .child(el().mx(4.0).w(1.0).h(22.0).fill(pal.dock_border.alpha(0.45)))
        .child(
            el().key("air-dock-voice")
                .role("button")
                .label("Toggle voice operator")
                .help(if voice_on {
                    "Voice Ready (click to pause)"
                } else {
                    "Voice Paused (click to listen)"
                })
                .size(34.0, 34.0)
                .center()
                .radius(12.0)
                .fill(if voice_on {
                    pal.pill_active
                } else {
                    Color::TRANSPARENT
                })
                .hover(pal.pill_active)
                .on_press(|st: &mut WatchmanState| {
                    st.phase7.air_desktop.voice_operator_listening =
                        !st.phase7.air_desktop.voice_operator_listening;
                })
                .child(glass_icon(
                    t,
                    if voice_on { &ic::MIC } else { &ic::MIC_OFF },
                    15.0,
                    if voice_on { t.accent } else { pal.ink_muted },
                )),
        )
        .child(
            el().key("air-dock-reset")
                .role("button")
                .label("Reset 6-panel layout")
                .help("Reset box positions & widths")
                .size(34.0, 34.0)
                .center()
                .radius(12.0)
                .hover(pal.pill_active)
                .on_press(|st: &mut WatchmanState| st.phase7.air_desktop.reset_layout())
                .child(glass_icon(t, &ic::ROTATE_CCW, 14.5, pal.ink_sub)),
        )
        .child(
            el().key("air-dock-exit")
                .role("button")
                .label("Return to Watchman window")
                .help("Switch back to Watchman window")
                .size(34.0, 34.0)
                .center()
                .radius(12.0)
                .hover(pal.pill_active)
                .on_press(|st: &mut WatchmanState| st.restore_from_floating_bar())
                .child(glass_icon(t, &ic::CLOSE, 14.5, pal.ink_sub)),
        );

    let liquid_capsule = el()
        .key("air-bottom-dock")
        .px(12.0)
        .py(7.0)
        .radius(12.0)
        .clip_rounded(12.0)
        .fill(pal.dock_fill)
        .gradient(pal.dock_sheen, Color::TRANSPARENT)
        .border(1.25, pal.dock_border)
        .child(dock_row)
        .child(edge_light_ring(t, 12.0));

    row()
        .key("air-bottom-dock-wrap")
        .w_full()
        .justify_center()
        .child(with_glass_surface_edge(liquid_capsule, t, 12.0, true))
}
