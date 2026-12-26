//! Watchman Browser (`Page::Network` + standalone Top-Bar Browser Tabs, 1:1 port of
//! `BrowserTabView.tsx`, `IncordSearchHome.tsx`, `IncordSearchResults.tsx`, `MarketPanel.tsx`).
//!
//! Pure-Rust GPU `rune::Pixels` viewport streaming live frames from persistent headless Chromium
//! via CDP (`watchman-browser`), zero WebView2/WKWebView z-order issues, full mouse/wheel/key
//! interaction, Watchman Device views, `Alt+Shift+S` screenshot-to-chat, `design.js` Element
//! Picker, Console inspector, and Site Rules.

#![forbid(unsafe_code)]

pub mod market_panel;
pub mod search_home;
pub mod search_results;

use rune::{Color, El, Key, Phase, ScrollSpec, SurfaceFit, Tx, col, el, row, text};
use rune_kit::{Kit, Placement, TextInput};
use watchman_browser::{DEVICE_CATALOG, DeviceView, MouseButton, MouseKind};
use watchman_engine::SitePermission;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, glass_icon, glass_input, glass_popover,
    icon_button, menu_divider, menu_header, menu_item, segment_button, segmented_tray,
    settings_group, settings_row, status_dot, wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{BrowserPaneTab, BrowserTabMode, WatchmanState};

/// Full `Page::Network` view: Watchman Browser multi-tab strip + active BrowserTabView.
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let mut tab_strip = row()
        .key("browser-tab-strip")
        .w_full()
        .h(34.0)
        .px(10.0)
        .gap(4.0)
        .center_y()
        .scroll_x()
        .scroll_x_wheel(true);

    for tab in &s.browser.tabs {
        let active = tab.id == s.browser.active_tab_id;
        let tid_sel = tab.id.clone();
        let tid_close = tab.id.clone();
        let title = tab.display_title();
        tab_strip = tab_strip.child(
            row()
                .key(format!("btab-chip-{}", tab.id))
                .h(26.0)
                .px(8.0)
                .gap(6.0)
                .center_y()
                .radius(7.0)
                .fill(if active {
                    t.content.alpha(0.11)
                } else {
                    t.content.alpha(0.03)
                })
                .border(
                    t.hair,
                    if active { t.accent.alpha(0.55) } else { t.stroke },
                )
                .hover(t.content.alpha(0.09))
                .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                    st.select_browser_host_tab(&tid_sel);
                })
                .child(
                    if tab.mode == BrowserTabMode::WebPage
                        && let Some(ref cdp) = tab.cdp
                        && cdp.snapshot().has_favicon
                    {
                        el().key(format!("btab-fav-{}", tab.id))
                            .size(14.0, 14.0)
                            .shrink_by(0.0)
                            .radius(3.0)
                            .clip_rounded(3.0)
                            .pixels_fit(&cdp.favicon, SurfaceFit::Fill)
                    } else if tab.mode == BrowserTabMode::Home {
                        glass_icon(
                            t,
                            &ic::INCORD_MARK,
                            12.0,
                            if active { t.accent } else { t.content_muted },
                        )
                    } else {
                        glass_icon(
                            t,
                            &ic::GLOBE,
                            12.0,
                            if active { t.accent } else { t.content_muted },
                        )
                    },
                )
                .child(
                    text(title)
                        .font(typo::small())
                        .color(if active { t.content } else { t.content_muted })
                        .max_w(160.0)
                        .truncate(),
                )
                .child(
                    el().key(format!("btab-x-{}", tab.id))
                        .size(16.0, 16.0)
                        .shrink_by(0.0)
                        .center()
                        .radius(4.0)
                        .hover(t.content.alpha(0.12))
                        .help("Close tab")
                        .on_press(move |st: &mut WatchmanState, _: &mut Tx| {
                            st.close_browser_host_tab(&tid_close);
                        })
                        .child(glass_icon(t, &ic::CLOSE, 10.0, t.content_faint)),
                ),
        );
    }

    let narrow = watchman_theme::is_narrow_viewport();
    tab_strip = tab_strip
        .child(icon_button(
            t,
            "btab-new",
            &ic::PLUS,
            "New Browser tab",
            24.0,
            false,
            false,
            |st: &mut WatchmanState| {
                st.create_browser_tab(None);
            },
        ))
        .child(el().grow(1.0).min_w(0.0))
        .child(button(
            t,
            "btab-open-topbar",
            if narrow { "" } else { "Pin to Top Bar" },
            ButtonKind::Ghost,
            ButtonSize::Xs,
            Some(&ic::APP_WINDOW),
            None,
            Some("Open a new Watchman Browser tab directly in the Workspace Top Bar"),
            |st: &mut WatchmanState| {
                st.open_browser_in_top_bar(None);
            },
        ));

    let active_id = s.browser.active_tab_id.clone();

    col()
        .key("page-browser")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .child(tab_strip)
        .child(el().w_full().h(t.hair).fill(t.stroke))
        .child(browser_tab_view(s, &active_id, t, kit, overlays))
}

/// Reusable Watchman Browser Tab component (`BrowserTabView.tsx` 1:1):
/// Used both in `Page::Network` and as a standalone Top-Bar Browser tab in `Workspace`!
pub fn browser_tab_view(
    s: &WatchmanState,
    tab_id: &str,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let Some(tab) = s.browser.find(tab_id) else {
        return el()
            .key(format!("btab-missing-{tab_id}"))
            .grow(1.0)
            .min_h(0.0)
            .center()
            .child(
                text("Browser tab closed.")
                    .font(typo::small())
                    .color(t.content_faint),
            );
    };

    let toolbar = browser_toolbar(tab, t, kit, overlays);
    let viewport = match tab.mode {
        BrowserTabMode::Home => search_home::view(tab, t, kit, overlays),
        BrowserTabMode::Results => search_results::view(tab, t, kit, overlays),
        BrowserTabMode::WebPage => live_webpage_viewport(tab, t),
    };

    let picked_banner = tab.picked_element.as_ref().map(|picked| {
        let tid_chat = tab.id.clone();
        let tid_sess = tab.id.clone();
        let tid_dismiss = tab.id.clone();
        let thumb = picked
            .image
            .as_ref()
            .and_then(|p| s.proj.media_images.get(&p.display().to_string()))
            .map(|img| {
                el().size(48.0, 34.0)
                    .shrink_by(0.0)
                    .radius(5.0)
                    .clip_rounded(5.0)
                    .border(t.hair, t.accent.alpha(0.55))
                    .pixels_fit(img.pixels(), SurfaceFit::Fill)
            });
        row()
            .key(format!("btab-picked-{}", tab.id))
            .w_full()
            .px(12.0)
            .py(7.0)
            .gap(10.0)
            .center_y()
            .fill(t.accent.alpha(0.12))
            .border(t.hair, t.accent.alpha(0.45))
            .children(thumb)
            .child(glass_icon(t, &ic::CURSOR_MAGIC_SELECTION, 14.0, t.accent))
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(1.0)
                    .child(
                        text(format!(
                            "Attached <{}>{} to Session · {} ({}×{})",
                            picked.element.tag,
                            if picked.image.is_some() { " + cropped image" } else { "" },
                            picked.element.selector,
                            picked.element.rect.width,
                            picked.element.rect.height
                        ))
                        .font(typo::small())
                        .color(t.content)
                        .truncate(),
                    )
                    .children((!picked.element.text.is_empty()).then(|| {
                        text(picked.element.text.clone())
                            .font(typo::badge())
                            .color(t.content_muted)
                            .truncate()
                    })),
            )
            .child(button(
                t,
                format!("btab-pick-sess-{}", tab.id),
                "Open Session",
                ButtonKind::Primary,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| st.browser_send_picked_to_chat(&tid_sess, true),
            ))
            .child(button(
                t,
                format!("btab-pick-chat-{}", tab.id),
                "Also send to Chat",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| st.browser_send_picked_to_chat(&tid_chat, false),
            ))
            .child(icon_button(
                t,
                format!("btab-pick-dismiss-{}", tab.id),
                &ic::CLOSE,
                "Dismiss",
                22.0,
                false,
                false,
                move |st: &mut WatchmanState| {
                    if let Some(b) = st.browser.find_mut(&tid_dismiss) {
                        b.picked_element = None;
                    }
                },
            ))
    });

    let console_drawer = tab.console_open.then(|| console_drawer_view(tab, t));
    let rules_drawer = tab.rules_open.then(|| site_rules_drawer(s, tab, t, kit));

    col()
        .key(format!("btab-view-{}", tab.id))
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .w_full()
        .child(toolbar)
        .child(el().w_full().h(t.hair).fill(t.stroke))
        .child(viewport)
        .children(picked_banner)
        .children(console_drawer)
        .children(rules_drawer)
}

/// Exact 36px Watchman Browser Toolbar (`BrowserToolbar` in `BrowserTabView.tsx`):
/// Back, Forward, Reload, Address bar, Phone / iPad / Turn iPad / Desktop,
/// Attach page screenshot (`Alt+Shift+S`), Pick element (with active/minimised badge),
/// Console, Site Rules, and Open in System Browser.
fn browser_toolbar(
    tab: &BrowserPaneTab,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let live = tab.live_state();
    let is_phone = tab.device.is_phone();
    let is_tablet = tab.device.is_tablet();
    let can_rotate = !tab.device.is_desktop();

    let tid_back = tab.id.clone();
    let tid_fwd = tab.id.clone();
    let tid_rel = tab.id.clone();
    let tid_key = tab.id.clone();
    let tid_sub = tab.id.clone();
    let tid_go = tab.id.clone();
    let tid_phone = tab.id.clone();
    let tid_ipad = tab.id.clone();
    let tid_turn = tab.id.clone();
    let tid_desk = tab.id.clone();
    let tid_dev_menu = tab.id.clone();
    let tid_shot = tab.id.clone();
    let tid_shot_menu = tab.id.clone();
    let tid_pick = tab.id.clone();
    let tid_cons = tab.id.clone();
    let tid_rules = tab.id.clone();
    let tid_ext = tab.id.clone();

    let addr_input = row()
        .key(format!("btab-addr-{}", tab.id))
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .h(24.0)
        .px(8.0)
        .center_y()
        .radius(6.0)
        .clip_rounded(6.0)
        .fill(t.content.alpha(0.05))
        .border(t.hair, t.stroke)
        .child(
            el().grow(1.0).shrink().min_w(0.0).clip_x().child(
                TextInput::new(&tab.address)
                    .plain()
                    .width(None)
                    .label("Address")
                    .placeholder("Enter an address, e.g. localhost:5173")
                    .on_edit(WatchmanState::current_browser_address_edit)
                    .on_key(move |st: &mut WatchmanState, ev, _| {
                        if matches!(ev.key, Key::Enter) && !ev.mods.shift {
                            let raw = st
                                .browser
                                .find(&tid_key)
                                .map(|b| b.address.text.clone())
                                .unwrap_or_default();
                            st.browser_submit_input(&tid_key, raw);
                            return true;
                        }
                        false
                    })
                    .on_submit(move |st: &mut WatchmanState, _: &mut Tx| {
                        let raw = st
                            .browser
                            .find(&tid_sub)
                            .map(|b| b.address.text.clone())
                            .unwrap_or_default();
                        st.browser_submit_input(&tid_sub, raw);
                    })
                    .build(kit),
            ),
        )
        .child(icon_button(
            t,
            format!("btab-go-{}", tab.id),
            &ic::CHEVRON_RIGHT,
            "Go to address or search (Enter)",
            20.0,
            false,
            false,
            move |st: &mut WatchmanState| {
                let raw = st
                    .browser
                    .find(&tid_go)
                    .map(|b| b.address.text.clone())
                    .unwrap_or_default();
                st.browser_submit_input(&tid_go, raw);
            },
        ));

    let current_phone_view = if is_phone { tab.device } else { DeviceView::phone() };
    let current_ipad_view = if is_tablet { tab.device } else { DeviceView::ipad() };

    let picker_btn = el()
        .key(format!("btab-pick-wrap-{}", tab.id))
        .shrink_by(0.0)
        .child(icon_button(
            t,
            format!("btab-pick-{}", tab.id),
            &ic::CURSOR_MAGIC_SELECTION,
            if live.picker.picking {
                "Stop picking element"
            } else if live.picker.minimised {
                "Restore element picker"
            } else {
                "Pick element (click any DOM element to send to chat)"
            },
            24.0,
            live.picker.picking,
            false,
            move |st: &mut WatchmanState| st.browser_toggle_picker(&tid_pick),
        ))
        .children(live.picker.minimised.then(|| {
            el().absolute(17.0, 2.0)
                .size(5.0, 5.0)
                .radius(2.5)
                .fill(t.accent)
        }));

    row()
        .key(format!("btab-bar-{}", tab.id))
        .w_full()
        .h(36.0)
        .px(8.0)
        .gap(4.0)
        .center_y()
        .child(icon_button(
            t,
            format!("btab-back-{}", tab.id),
            &ic::ARROW_LEFT,
            "Back",
            24.0,
            false,
            false,
            move |st: &mut WatchmanState| st.browser_back(&tid_back),
        ))
        .child(icon_button(
            t,
            format!("btab-fwd-{}", tab.id),
            &ic::CHEVRON_RIGHT,
            "Forward",
            24.0,
            false,
            false,
            move |st: &mut WatchmanState| st.browser_forward(&tid_fwd),
        ))
        .child(icon_button(
            t,
            format!("btab-rel-{}", tab.id),
            &ic::REFRESH_CW,
            "Reload",
            24.0,
            live.loading,
            false,
            move |st: &mut WatchmanState| st.browser_reload(&tid_rel),
        ))
        .child(addr_input)
        // Device views (Phone, iPad, Rotate, Desktop + iOS/Android Device Size Picker)
        .child(
            row()
                .key(format!("btab-dev-row-{}", tab.id))
                .w(if can_rotate { 102.0 } else { 76.0 })
                .shrink_by(0.0)
                .center_y()
                .gap(2.0)
                .child(icon_button(
                    t,
                    format!("btab-dev-phone-{}", tab.id),
                    &ic::SMARTPHONE,
                    "Mobile Phone (iOS / Android)",
                    24.0,
                    is_phone,
                    false,
                    move |st: &mut WatchmanState| st.browser_set_device(&tid_phone, current_phone_view),
                ))
                .child(icon_button(
                    t,
                    format!("btab-dev-ipad-{}", tab.id),
                    &ic::TABLET,
                    "Tablet (iPad / Galaxy Tab)",
                    24.0,
                    is_tablet,
                    false,
                    move |st: &mut WatchmanState| st.browser_set_device(&tid_ipad, current_ipad_view),
                ))
                .children(can_rotate.then(|| {
                    icon_button(
                        t,
                        format!("btab-dev-turn-{}", tab.id),
                        &ic::ROTATE_CLOCKWISE,
                        "Rotate Portrait / Landscape",
                        24.0,
                        tab.device.is_landscape(),
                        false,
                        move |st: &mut WatchmanState| {
                            let next = st
                                .browser
                                .find(&tid_turn)
                                .map(|b| b.device.turned())
                                .unwrap_or_else(DeviceView::ipad_landscape);
                            st.browser_set_device(&tid_turn, next);
                        },
                    )
                }))
                .child(icon_button(
                    t,
                    format!("btab-dev-desk-{}", tab.id),
                    &ic::MONITOR,
                    "Desktop (the tab's size)",
                    24.0,
                    tab.device == DeviceView::Desktop,
                    false,
                    move |st: &mut WatchmanState| st.browser_set_device(&tid_desk, DeviceView::Desktop),
                )),
        )
        // iOS & Android sizes anchored Liquid-Glass Popup (`glass_popover`)
        .child({
            let tid_close_dev = tab.id.clone();
            glass_popover(
                format!("btab-dev-pop-{}", tab.id),
                t,
                kit,
                overlays,
                tab.device_menu_open,
                Placement::BottomEnd,
                440.0,
                icon_button(
                    t,
                    format!("btab-dev-menu-{}", tab.id),
                    &ic::SLIDERS,
                    "Switch iOS & Android device sizes",
                    24.0,
                    tab.device_menu_open,
                    false,
                    move |st: &mut WatchmanState| {
                        if let Some(b) = st.browser.find_mut(&tid_dev_menu) {
                            b.device_menu_open = !b.device_menu_open;
                            if b.device_menu_open {
                                b.capture_menu_open = false;
                            }
                        }
                    },
                ),
                device_catalog_popup(tab, t),
                move |st: &mut WatchmanState| {
                    if let Some(b) = st.browser.find_mut(&tid_close_dev) {
                        b.device_menu_open = false;
                    }
                },
            )
        })
        .child(el().w(t.hair).h(14.0).fill(t.stroke))
        // Attach page screenshot to Session (`Alt+Shift+S`) + Anchored Capture Options Popup
        .child(icon_button(
            t,
            format!("btab-shot-{}", tab.id),
            &ic::CAMERA,
            if tab.capturing_shot {
                "Capturing page image…"
            } else {
                "Attach page screenshot to Session (Alt+Shift+S)"
            },
            24.0,
            tab.capturing_shot,
            false,
            move |st: &mut WatchmanState| st.browser_capture_screenshot(&tid_shot),
        ))
        .child({
            let tid_close_cap = tab.id.clone();
            glass_popover(
                format!("btab-cap-pop-{}", tab.id),
                t,
                kit,
                overlays,
                tab.capture_menu_open,
                Placement::BottomEnd,
                268.0,
                icon_button(
                    t,
                    format!("btab-shot-menu-{}", tab.id),
                    &ic::IMAGE,
                    "Screenshot options (Full page, iOS, Android, All 3 pack)",
                    24.0,
                    tab.capture_menu_open,
                    false,
                    move |st: &mut WatchmanState| {
                        if let Some(b) = st.browser.find_mut(&tid_shot_menu) {
                            b.capture_menu_open = !b.capture_menu_open;
                            if b.capture_menu_open {
                                b.device_menu_open = false;
                            }
                        }
                    },
                ),
                capture_options_popup(tab, t),
                move |st: &mut WatchmanState| {
                    if let Some(b) = st.browser.find_mut(&tid_close_cap) {
                        b.capture_menu_open = false;
                    }
                },
            )
        })
        // Pick element (`design.js`)
        .child(picker_btn)
        // Console inspector
        .child(icon_button(
            t,
            format!("btab-cons-{}", tab.id),
            &ic::TERMINAL,
            "Page console (errors & warnings)",
            24.0,
            tab.console_open,
            false,
            move |st: &mut WatchmanState| st.browser_refresh_console(&tid_cons),
        ))
        // Site rules toggle
        .child(icon_button(
            t,
            format!("btab-rules-{}", tab.id),
            &ic::SHIELD,
            "Site rules (Allow / Ask / Deny)",
            24.0,
            tab.rules_open,
            false,
            move |st: &mut WatchmanState| {
                if let Some(b) = st.browser.find_mut(&tid_rules) {
                    b.rules_open = !b.rules_open;
                }
            },
        ))
        // Open in System Browser
        .child(icon_button(
            t,
            format!("btab-ext-{}", tab.id),
            &ic::EXTERNAL_LINK,
            "Open in system browser",
            24.0,
            false,
            false,
            move |st: &mut WatchmanState| st.browser_open_in_system(&tid_ext),
        ))
}

/// Live Chromium CDP GPU viewport (`el().pixels_fit(&cdp.pixels, SurfaceFit::Contain)`)
/// with real mouse move, left/right click, drag, wheel scroll, keyboard input, and layout resize sync!
fn live_webpage_viewport(tab: &BrowserPaneTab, t: &WatchmanTheme) -> El {
    let live = tab.live_state();
    let tid_layout = tab.id.clone();
    let tid_move = tab.id.clone();
    let tid_drag = tab.id.clone();
    let tid_rclick = tab.id.clone();
    let tid_wheel = tab.id.clone();
    let tid_key = tab.id.clone();
    let tid_ext = tab.id.clone();

    let mut stage = col()
        .key(format!("btab-viewport-{}", tab.id))
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .w_full()
        .focusable(true)
        .on_layout(move |st: &mut WatchmanState, rect| {
            st.browser_resize_viewport(&tid_layout, rect[2], rect[3]);
        })
        .on_pointer_move_local(move |st: &mut WatchmanState, ev, _| {
            st.browser_forward_mouse(
                &tid_move,
                MouseKind::Move,
                ev.x,
                ev.y,
                ev.w,
                ev.h,
                MouseButton::None,
                0,
            );
        })
        .on_drag(move |st: &mut WatchmanState, drag, _| {
            let (kind, btn, clicks) = match drag.phase {
                Phase::Down => (MouseKind::Down, MouseButton::Left, 1),
                Phase::Move => (MouseKind::Move, MouseButton::Left, 0),
                Phase::Up => (MouseKind::Up, MouseButton::Left, 1),
            };
            st.browser_forward_mouse(
                &tid_drag,
                kind,
                drag.x,
                drag.y,
                drag.w,
                drag.h,
                btn,
                clicks,
            );
        })
        .on_secondary_press_local(move |st: &mut WatchmanState, ev, _| {
            st.browser_forward_mouse(
                &tid_rclick,
                MouseKind::Down,
                ev.x,
                ev.y,
                ev.w,
                ev.h,
                MouseButton::Right,
                1,
            );
            st.browser_forward_mouse(
                &tid_rclick,
                MouseKind::Up,
                ev.x,
                ev.y,
                ev.w,
                ev.h,
                MouseButton::Right,
                1,
            );
        })
        .on_wheel(move |st: &mut WatchmanState, ev, _| {
            st.browser_forward_wheel(&tid_wheel, ev.x, ev.y, ev.dx, ev.dy);
            true
        })
        .on_key(move |st: &mut WatchmanState, ev, _| st.browser_forward_key(&tid_key, ev));

    let active_err = tab
        .error
        .clone()
        .or_else(|| (!live.has_frame).then(|| live.error.clone()).flatten());

    if let Some(err) = active_err {
        stage = stage
            .center()
            .padding(24.0)
            .child(
                col()
                    .key(format!("btab-err-wrap-{}", tab.id))
                    .w(440.0)
                    .min_w(0.0)
                    .child(browser_error_view(tab, &live, &err, t)),
            );
    } else if let Some(ref cdp) = tab.cdp {
        if live.has_frame {
            if let Some((dw, dh, _, _, _)) = tab.device.emulation() {
                let is_ios = tab.device.is_ios();
                let is_phone = tab.device.is_phone();
                let is_land = tab.device.is_landscape();
                let bezel_top = if is_land { 12.0 } else if is_phone { 24.0 } else { 18.0 };
                let bezel_bot = if is_land { 12.0 } else if is_phone { 18.0 } else { 14.0 };
                let bw = (tab.viewport_size[0].max(320) as f32 - 36.0).max(220.0);
                let bh = (tab.viewport_size[1].max(240) as f32 - bezel_top - bezel_bot - 28.0).max(180.0);
                let scale = (bw / dw as f32).min(bh / dh as f32).max(0.1);
                let draw_w = (dw as f32 * scale).round();
                let draw_h = (dh as f32 * scale).round();

                // Realistic iOS (Dynamic Island / Home Indicator) vs Android (Punch-hole / Gesture Bar) bezel!
                let top_chrome = if is_ios {
                    row()
                        .w(draw_w)
                        .h(bezel_top)
                        .px(12.0)
                        .center_y()
                        .justify_between()
                        .child(text("9:41").font(typo::badge()).color(t.content.alpha(0.75)))
                        .child(
                            el().w(if is_phone && !is_land { 62.0 } else { 24.0 })
                                .h(if is_phone && !is_land { 12.0 } else { 6.0 })
                                .radius(6.0)
                                .fill(Color::srgba_u8(0, 0, 0, 210)),
                        )
                        .child(text("5G 100%").font(typo::badge()).color(t.content.alpha(0.65)))
                } else {
                    row()
                        .w(draw_w)
                        .h(bezel_top)
                        .px(12.0)
                        .center_y()
                        .justify_between()
                        .child(text("12:00").font(typo::badge()).color(t.content.alpha(0.75)))
                        .child(
                            el().size(8.0, 8.0)
                                .radius(4.0)
                                .fill(Color::srgba_u8(0, 0, 0, 210)),
                        )
                        .child(text("5G 100%").font(typo::badge()).color(t.content.alpha(0.65)))
                };

                let bottom_chrome = row()
                    .w(draw_w)
                    .h(bezel_bot)
                    .center()
                    .child(
                        el().w(if is_ios { (draw_w * 0.34).clamp(48.0, 120.0) } else { 44.0 })
                            .h(4.0)
                            .radius(2.0)
                            .fill(t.content.alpha(if is_ios { 0.42 } else { 0.28 })),
                    );

                let dpr = tab
                    .device
                    .device_spec()
                    .map(|d| {
                        let s = format!("{:.2}", d.pixel_ratio);
                        format!("{}x", s.trim_end_matches('0').trim_end_matches('.'))
                    })
                    .unwrap_or_else(|| "2x".into());
                let bezel_caption = row()
                    .center_y()
                    .gap(5.0)
                    .pb(4.0)
                    .child(glass_icon(
                        t,
                        if is_ios { &ic::APPLE_LOGO } else { &ic::ANDROID_LOGO },
                        12.5,
                        if is_ios { t.content_muted } else { t.sage },
                    ))
                    .child(
                        text(format!("{} · {dpr}", tab.device.short_badge()))
                            .font(typo::badge())
                            .color(t.content_muted),
                    );

                let bezel = col()
                    .key(format!("btab-device-bezel-{}", tab.id))
                    .padding(6.0)
                    .radius(12.0)
                    .fill(Color::srgba_u8(18, 18, 22, 225))
                    .border(1.5, t.content.alpha(0.18))
                    .child(top_chrome)
                    .child(
                        el().size(draw_w, draw_h)
                            .radius(6.0)
                            .clip_rounded(6.0)
                            .pixels_fit(&cdp.pixels, SurfaceFit::Fill),
                    )
                    .child(bottom_chrome);

                stage = stage
                    .center()
                    .fill(Color::srgba_u8(0, 0, 0, 42))
                    .child(col().items_center().child(bezel_caption).child(bezel));
            } else {
                stage = stage
                    .clip_rounded(0.0)
                    .pixels_fit(&cdp.pixels, SurfaceFit::Fill);
            }
        } else {
            stage = stage.center().child(
                col()
                    .key(format!("btab-stage-opening-{}", tab.id))
                    .items_center()
                    .gap(10.0)
                    .child(
                        row()
                            .center_y()
                            .gap(8.0)
                            .child(status_dot(t.accent, 7.0, None))
                            .child(
                                text("Opening page…")
                                    .font(typo::body_medium())
                                    .color(t.content),
                            ),
                    )
                    .child(
                        text(tab.last_attempted_url.clone())
                            .font(typo::mono())
                            .color(t.content_faint),
                    ),
            );
        }
    } else {
        stage = stage.center().child(
            col()
                .key(format!("btab-stage-starting-{}", tab.id))
                .items_center()
                .gap(10.0)
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(status_dot(t.accent, 7.0, None))
                        .child(
                            text("Starting browser…")
                                .font(typo::body_medium())
                                .color(t.content),
                        ),
                )
                .child(
                    text(tab.last_attempted_url.clone())
                        .font(typo::mono())
                        .color(t.content_faint),
                ),
        );
    }

    let _ = tid_ext;
    col()
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .w_full()
        .child(stage)
}

/// Clean, Watchman-native liquid-glass browser error screen with friendly headline,
/// domain pill, subtle diagnostic readout, Reload, 1-click engine switch, Back, and System Browser.
fn browser_error_view(
    tab: &BrowserPaneTab,
    live: &watchman_browser::TabLiveState,
    err: &str,
    t: &WatchmanTheme,
) -> El {
    let low = err.to_ascii_lowercase();
    let (headline, hint) = if low.contains("dns") || low.contains("resolve") || low.contains("no such host") {
        (
            "Couldn't find this site",
            "Check the web address for typos or verify your internet connection.",
        )
    } else if low.contains("refused") || low.contains("connect") {
        (
            "Server didn't respond",
            "Make sure the server or local dev app is running, then reload.",
        )
    } else if low.contains("timed out") || low.contains("timeout") {
        (
            "Connection timed out",
            "The site took too long to answer. Try reloading or switching engines.",
        )
    } else if low.contains("tls") || low.contains("ssl") || low.contains("certificate") {
        (
            "Secure connection failed",
            "The site's TLS/SSL certificate could not be verified safely.",
        )
    } else {
        (
            "This page couldn't load",
            "Reload to try again, switch rendering engine, or return home.",
        )
    };

    let url_display = if !tab.last_attempted_url.is_empty() {
        tab.last_attempted_url.clone()
    } else if !live.url.is_empty() {
        live.url.clone()
    } else {
        "about:blank".into()
    };

    let tid_reload = tab.id.clone();
    let tid_back = tab.id.clone();
    let tid_ext = tab.id.clone();
    let can_back = live.can_go_back;

    glass_card(
        t,
        col()
            .key(format!("btab-err-card-{}", tab.id))
            .w_full()
            .max_w(480.0)
            .padding(24.0)
            .gap(16.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(14.0)
                    .child(
                        el().size(44.0, 44.0)
                            .shrink_by(0.0)
                            .center()
                            .radius(10.0)
                            .fill(t.danger.alpha(0.12))
                            .border(t.hair, t.danger.alpha(0.35))
                            .child(glass_icon(t, &ic::ALERT_TRIANGLE, 20.0, t.danger)),
                    )
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(4.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(8.0)
                                    .child(text(headline).font(typo::title()).color(t.content))
                                    .child(badge(t, "Chromium", t.content_muted)),
                            )
                            .child(
                                text(hint)
                                    .font(typo::small())
                                    .color(t.content_secondary)
                                    .wrap(),
                            ),
                    ),
            )
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .px(10.0)
                    .py(7.0)
                    .center_y()
                    .gap(8.0)
                    .radius(8.0)
                    .fill(t.selection_subtle)
                    .border(t.hair, t.stroke)
                    .child(glass_icon(t, &ic::GLOBE, 13.0, t.content_faint))
                    .child(
                        text(url_display)
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .grow(1.0)
                            .min_w(0.0)
                            .truncate(),
                    ),
            )
            .child(
                col()
                    .w_full()
                    .min_w(0.0)
                    .padding(10.0)
                    .gap(3.0)
                    .radius(8.0)
                    .fill(t.canvas_bg.alpha(0.55))
                    .border(t.hair, t.stroke)
                    .child(
                        text("Details")
                            .font(typo::badge())
                            .color(t.content_faint),
                    )
                    .child(
                        text(err.to_string())
                            .font(typo::mono())
                            .color(t.content_muted)
                            .w_full()
                            .wrap(),
                    ),
            )
            .child(
                wrap_row(8.0)
                    .child(button(
                        t,
                        format!("btab-err-reload-{}", tab.id),
                        "Reload",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::REFRESH),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.browser_reload(&tid_reload),
                    ))
                    .child(button(
                        t,
                        format!("btab-err-back-{}", tab.id),
                        if can_back { "Go Back" } else { "Home" },
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(&ic::CHEVRON_LEFT),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            if can_back {
                                st.browser_back(&tid_back);
                            } else {
                                st.browser_go_home(&tid_back);
                            }
                        },
                    ))
                    .child(button(
                        t,
                        format!("btab-err-sys-{}", tab.id),
                        "Open externally",
                        ButtonKind::Ghost,
                        ButtonSize::Sm,
                        Some(&ic::EXTERNAL_LINK),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.browser_open_in_system(&tid_ext),
                    )),
            ),
    )
}

fn console_drawer_view(tab: &BrowserPaneTab, t: &WatchmanTheme) -> El {
    let tid_close = tab.id.clone();
    let entries = tab
        .console_log
        .as_ref()
        .map(|l| l.entries.as_slice())
        .unwrap_or(&[]);

    let mut list = col().w_full().gap(4.0);
    if entries.is_empty() {
        list = list.child(
            text("No console errors or warnings recorded on this page.")
                .font(typo::small())
                .color(t.content_faint),
        );
    } else {
        for entry in entries {
            let col_c = if entry.level == "warn" { t.accent } else { t.danger };
            list = list.child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(badge(t, entry.level.clone(), col_c))
                    .child(
                        text(entry.text.clone())
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .grow(1.0)
                            .min_w(0.0)
                            .wrap(),
                    ),
            );
        }
    }

    col()
        .key(format!("btab-console-{}", tab.id))
        .w_full()
        .h(160.0)
        .shrink_by(0.0)
        .fill(t.sidebar_bg)
        .border(t.hair, t.stroke)
        .padding(10.0)
        .gap(6.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(text("Page Console").font(typo::label()).color(t.content))
                .child(icon_button(
                    t,
                    format!("btab-cons-close-{}", tab.id),
                    &ic::CLOSE,
                    "Close console",
                    20.0,
                    false,
                    false,
                    move |st: &mut WatchmanState| {
                        if let Some(b) = st.browser.find_mut(&tid_close) {
                            b.console_open = false;
                        }
                    },
                )),
        )
        .child(
            col()
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .scroll(ScrollSpec::default())
                .child(list),
        )
}

fn site_rules_drawer(
    s: &WatchmanState,
    tab: &BrowserPaneTab,
    t: &WatchmanTheme,
    kit: &Kit,
) -> El {
    let tid_close = tab.id.clone();
    let rules_rows: Vec<El> = s
        .host
        .site_rules
        .iter()
        .map(|r| {
            let pat = r.pattern.clone();
            let perm = match r.permission {
                SitePermission::Allow => ("Allow", t.sage),
                SitePermission::Ask => ("Ask", t.accent),
                SitePermission::Deny => ("Deny", t.danger),
            };
            settings_row(
                t,
                r.pattern.clone(),
                None,
                row()
                    .center_y()
                    .gap(6.0)
                    .child(badge(t, perm.0, perm.1))
                    .child(button(
                        t,
                        format!("rule-del-{}", r.pattern),
                        "Remove",
                        ButtonKind::Danger,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| st.remove_site_rule(pat.clone()),
                    )),
            )
        })
        .collect();

    let rules_form = row()
        .w_full()
        .gap(8.0)
        .center_y()
        .child(
            el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "rule-pattern",
                &s.host.rule_pattern_input,
                "Site pattern (e.g. *.github.com)",
                None,
                |st: &mut WatchmanState| &mut st.host.rule_pattern_input,
            )),
        )
        .child(segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "rule-allow",
                    "Allow",
                    s.host.rule_permission == SitePermission::Allow,
                    |st: &mut WatchmanState, _| st.host.rule_permission = SitePermission::Allow,
                ),
                segment_button(
                    t,
                    "rule-ask",
                    "Ask",
                    s.host.rule_permission == SitePermission::Ask,
                    |st: &mut WatchmanState, _| st.host.rule_permission = SitePermission::Ask,
                ),
                segment_button(
                    t,
                    "rule-block",
                    "Deny",
                    s.host.rule_permission == SitePermission::Deny,
                    |st: &mut WatchmanState, _| st.host.rule_permission = SitePermission::Deny,
                ),
            ],
        ))
        .child(button(
            t,
            "rule-add",
            "Add Rule",
            ButtonKind::Primary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.add_site_rule_form(),
        ));

    col()
        .key(format!("btab-rules-drawer-{}", tab.id))
        .w_full()
        .h(210.0)
        .shrink_by(0.0)
        .fill(t.sidebar_bg)
        .border(t.hair, t.stroke)
        .padding(12.0)
        .gap(8.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(text("Browser Site Rules").font(typo::label()).color(t.content))
                .child(icon_button(
                    t,
                    format!("btab-rules-close-{}", tab.id),
                    &ic::CLOSE,
                    "Close site rules",
                    20.0,
                    false,
                    false,
                    move |st: &mut WatchmanState| {
                        if let Some(b) = st.browser.find_mut(&tid_close) {
                            b.rules_open = false;
                        }
                    },
                )),
        )
        .child(rules_form)
        .child(
            col()
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .scroll(ScrollSpec::default())
                .children((!rules_rows.is_empty()).then(|| settings_group(t, None, rules_rows))),
        )
}

/// Concise model name without repeating "iPhone"/"Galaxy" on every chip.
fn short_device_name(dev: &watchman_browser::Device) -> &'static str {
    match dev.id {
        "iphone-se" => "SE",
        "iphone-16" => "15/16",
        "iphone-15-pro-max" => "15 Pro Max",
        "iphone-16-pro-max" => "16 Pro Max",
        "ipad" => "iPad",
        "ipad-pro-11" => "iPad Pro 11\"",
        "pixel-7" => "Pixel 7",
        "pixel-8" => "Pixel 8",
        "galaxy-s24" => "S24",
        "galaxy-tab-s9" => "Tab S9",
        _ => dev.name,
    }
}

/// Clean Liquid-Glass Popup for switching iOS & Android device sizes (`glass_popover`).
/// Uses Apple / Android brand logos + concise 2-column version & size buttons so nothing ever clips!
fn device_catalog_popup(tab: &BrowserPaneTab, t: &WatchmanTheme) -> El {
    let cur_id = tab.device.device_spec().map(|d| d.id);
    let land = tab.device.is_landscape();
    let tid_rot = tab.id.clone();
    let tid_desk = tab.id.clone();

    let build_section =
        |platform: &str, logo: &'static rune::Icon, label: &'static str, tint: Color| -> El {
            let items: Vec<&watchman_browser::Device> = DEVICE_CATALOG
                .iter()
                .filter(|d| d.platform == platform)
                .collect();
            let mut sec = col()
                .key(format!("btab-dev-grp-{}-{platform}", tab.id))
                .w_full()
                .gap(5.0)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .px(4.0)
                        .child(glass_icon(t, logo, 13.5, tint))
                        .child(text(label).font(typo::badge()).color(t.content_muted)),
                );
            for (ri, chunk) in items.chunks(2).enumerate() {
                let mut line = row()
                    .key(format!("btab-dev-{}-{platform}-{ri}", tab.id))
                    .w_full()
                    .min_w(0.0)
                    .gap(6.0);
                for dev in chunk {
                    let active = cur_id == Some(dev.id);
                    let tid = tab.id.clone();
                    let dev_id = dev.id;
                    let short_name = short_device_name(dev);
                    let dims = format!("{}×{}", dev.width as u32, dev.height as u32);
                    line = line.child(
                        row()
                            .key(format!("btab-dev-pick-{}-{}", tab.id, dev.id))
                            .role("button")
                            .label(format!("{short_name} ({dims})"))
                            .help(dev.source)
                            .grow(1.0)
                            .shrink()
                            .min_w(0.0)
                            .h(28.0)
                            .px(8.0)
                            .center_y()
                            .justify_between()
                            .gap(6.0)
                            .radius(6.0)
                            .clip_rounded(6.0)
                            .fill(if active {
                                t.accent.alpha(0.18)
                            } else {
                                t.selection_subtle
                            })
                            .hover(if active {
                                t.accent.alpha(0.24)
                            } else {
                                t.selection_strong
                            })
                            .border(
                                t.hair,
                                if active {
                                    t.accent.alpha(0.55)
                                } else {
                                    t.stroke
                                },
                            )
                            .on_press(move |st: &mut WatchmanState| {
                                st.browser_set_device(&tid, DeviceView::from_id(dev_id, land));
                            })
                            .child(
                                row()
                                    .grow(1.0)
                                    .shrink()
                                    .min_w(0.0)
                                    .center_y()
                                    .gap(5.0)
                                    .child(glass_icon(
                                        t,
                                        if dev.kind == "tablet" {
                                            &ic::TABLET
                                        } else {
                                            &ic::SMARTPHONE
                                        },
                                        12.5,
                                        if active { t.accent } else { t.content_muted },
                                    ))
                                    .child(
                                        text(short_name)
                                            .font(typo::small())
                                            .color(if active { t.accent } else { t.content })
                                            .truncate(),
                                    ),
                            )
                            .child(
                                text(dims)
                                    .font(typo::badge())
                                    .color(if active {
                                        t.accent.alpha(0.85)
                                    } else {
                                        t.content_faint
                                    }),
                            ),
                    );
                }
                if chunk.len() == 1 {
                    line = line.child(el().grow(1.0).shrink().min_w(0.0));
                }
                sec = sec.child(line);
            }
            sec
        };

    col()
        .key(format!("btab-dev-catalog-{}", tab.id))
        .w_full()
        .padding(8.0)
        .gap(8.0)
        .child(build_section("ios", &ic::APPLE_LOGO, "APPLE · iOS", t.content))
        .child(menu_divider(t))
        .child(build_section("android", &ic::ANDROID_LOGO, "ANDROID", t.sage))
        .child(menu_divider(t))
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(button(
                    t,
                    format!("btab-pop-rot-{}", tab.id),
                    if land { "Portrait" } else { "Landscape" },
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(&ic::ROTATE_CLOCKWISE),
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        let next = st
                            .browser
                            .find(&tid_rot)
                            .map(|b| b.device.turned())
                            .unwrap_or(DeviceView::Desktop);
                        st.browser_set_device(&tid_rot, next);
                    },
                ))
                .child(button(
                    t,
                    format!("btab-pop-desk-{}", tab.id),
                    "Desktop",
                    if tab.device.is_desktop() {
                        ButtonKind::ActiveAccent
                    } else {
                        ButtonKind::Ghost
                    },
                    ButtonSize::Xs,
                    Some(&ic::MONITOR),
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        st.browser_set_device(&tid_desk, DeviceView::Desktop);
                    },
                )),
        )
}

/// Clean Liquid-Glass Popup for Screenshot & Multi-Device Image Capture (`glass_popover`).
fn capture_options_popup(tab: &BrowserPaneTab, t: &WatchmanTheme) -> El {
    let tid_cur = tab.id.clone();
    let tid_full = tab.id.clone();
    let tid_ios = tab.id.clone();
    let tid_and = tab.id.clone();
    let tid_pack = tab.id.clone();

    col()
        .key(format!("btab-cap-bar-{}", tab.id))
        .w_full()
        .padding(5.0)
        .gap(1.0)
        .child(menu_header(t, "ATTACH IMAGE TO SESSION"))
        .child(menu_item(
            t,
            format!("btab-cap-current-{}", tab.id),
            "Current View",
            Some("Visible viewport (Alt+Shift+S)"),
            Some(&ic::CAMERA),
            false,
            false,
            None,
            move |st: &mut WatchmanState| st.browser_capture_screenshot(&tid_cur),
        ))
        .child(menu_item(
            t,
            format!("btab-cap-full-{}", tab.id),
            "Full Page",
            Some("Scrollable page (clamped 6000px)"),
            Some(&ic::IMAGE),
            false,
            false,
            None,
            move |st: &mut WatchmanState| st.browser_capture_full_page(&tid_full),
        ))
        .child(menu_divider(t))
        .child(menu_header(t, "MOBILE & RESPONSIVE PACK"))
        .child(menu_item(
            t,
            format!("btab-cap-ios-{}", tab.id),
            "iOS View (15/16)",
            Some("393×852 · 3x Safari"),
            Some(&ic::APPLE_LOGO),
            false,
            false,
            None,
            move |st: &mut WatchmanState| {
                st.browser_capture_device_pack(&tid_ios, vec![DeviceView::phone()]);
            },
        ))
        .child(menu_item(
            t,
            format!("btab-cap-android-{}", tab.id),
            "Android View (Pixel 8)",
            Some("412×915 · 2.6x Chrome"),
            Some(&ic::ANDROID_LOGO),
            false,
            false,
            None,
            move |st: &mut WatchmanState| {
                st.browser_capture_device_pack(&tid_and, vec![DeviceView::android_phone()]);
            },
        ))
        .child(menu_item(
            t,
            format!("btab-cap-pack-{}", tab.id),
            "All 3 (iOS + Android + Desktop)",
            Some("Attaches 3 responsive images at once"),
            Some(&ic::LAYERS),
            false,
            false,
            None,
            move |st: &mut WatchmanState| {
                st.browser_capture_device_pack(
                    &tid_pack,
                    vec![
                        DeviceView::phone(),
                        DeviceView::android_phone(),
                        DeviceView::Desktop,
                    ],
                );
            },
        ))
}
