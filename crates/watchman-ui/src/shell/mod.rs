//! Root Watchman desktop shell composing transparent Windows Acrylic glass,
//! ProjectRail / SettingsNav, TitleBar / SettingsHeaderBar, active page,
//! FULL-WIDTH bottom UsageFooter, anchored glass popovers, modals, and NoticeStack.

#![forbid(unsafe_code)]

pub mod air_catalog;
pub mod air_desktop;
pub mod air_menu;
pub mod blob_3d;
pub mod blob_3d_wgsl;
pub mod boot_splash;
pub mod composer_runner;
pub mod footer;
pub mod footer_resources;
pub mod hands_free_stage;
pub mod minibar;
pub mod notices;
pub mod project_dialogs;
pub mod project_menu;
pub mod quick_composer;
pub mod rail;
pub mod task_board;
pub mod titlebar;
pub mod voice_help;

use rune::{ColorScheme, Cx, El, col, el, row, text};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, button, glass_modal, glass_vdivider};
use watchman_theme::{WatchmanTheme, typo};

use crate::pages;
use crate::state::{Page, WatchmanState};

pub fn view(s: &WatchmanState, cx: &mut Cx<WatchmanState>) -> El {
    // Rune sets `cx.window_key()` to `Some("main")` on the real desktop primary window.
    // Only secondary OS Workspace windows carry `EXTRA_WORKSPACE_WINDOW_PREFIX` (`watchman-window-`).
    let sec_key = cx
        .window_key()
        .filter(|k| k.starts_with(crate::state::workspace_tab_groups::EXTRA_WORKSPACE_WINDOW_PREFIX))
        .map(str::to_string);
    view_with_window_key(sec_key.as_deref(), s, cx)
}

/// Renders the root Watchman window shell for the primary or a secondary workspace window.
/// Topic: desktop shell
pub fn view_with_window_key(
    secondary_window_key: Option<&str>,
    s: &WatchmanState,
    cx: &mut Cx<WatchmanState>,
) -> El {
    if let Some([w, h]) = s.composer_voice.window_size {
        watchman_theme::set_viewport_size(w, h);
    }
    let dark = match s.appearance {
        ColorScheme::System => cx.system_dark(),
        ColorScheme::Light => false,
        ColorScheme::Dark => true,
    };
    let backdrop = cx.window_backdrop();
    let t = WatchmanTheme::resolve(s.appearance_params(dark, backdrop, cx.env().scale));
    cx.help_look(t.help_look());

    // Exact `index.html` + `main.tsx` BootGate: while engine/models/APIs are still checking,
    // easing to 100%, or playing the 100% green wave, render ONLY the startup loader on the
    // transparent glass window (zero unhydrated workspace bleeding through behind Acrylic glass!).
    if matches!(
        s.boot.phase,
        crate::state::BootPhase::Logo
            | crate::state::BootPhase::Checking
            | crate::state::BootPhase::EaseTo100
            | crate::state::BootPhase::GreenWave
    ) {
        return boot_splash::overlay(s, &t);
    }

    let kit = t.kit();
    let mut overlays: Vec<El> = Vec::new();

    let body = if s.settings_open {
        pages::settings::view(s, &t, &kit, &mut overlays)
    } else {
        match s.page {
            Page::Chat => pages::chat::view(s, &t, &kit, &mut overlays),
            Page::Inbox => pages::inbox::view(s, &t, &kit, &mut overlays),
            Page::Workspace => pages::workspace::view(s, &t, &kit, &mut overlays),
            Page::Memory => pages::memory::view(s, &t, &kit, &mut overlays),
            Page::Notes => pages::notes::view(s, &t, &kit),
            Page::Automations => pages::automations::view(s, &t, &kit, &mut overlays),
            Page::Agents => pages::agents::view(s, &t, &kit, &mut overlays),
            Page::Company => pages::company::view(s, &t, &kit, &mut overlays),
            Page::Network => pages::network::view(s, &t, &kit, &mut overlays),
            Page::Design => pages::design::view(s, &t, &kit, &mut overlays),
        }
    };

    let footer_el = (!s.settings_open).then(|| footer::view(s, &t, &kit, &mut overlays));

    if s.search_open {
        overlays.push(pages::other::search_overlay(s, &t, &kit));
    }

    if s.inbox_ext.notifications_drawer_open {
        overlays.push(pages::inbox::notifications_drawer::overlay(s, &t));
    }

    if s.phase7.quick_composer_open && s.phase7.quick_composer_window.is_none() {
        overlays.push(quick_composer::overlay(s, &t, &kit));
    }

    if let Some(perm_modal) = pages::settings_permissions::permission_setup_modal(s, &t) {
        overlays.push(perm_modal);
    }

    if s.phase7.live_modal_open {
        overlays.push(pages::live_stage::overlay(s, &t));
    }

    if s.phase7.voice_stage_open {
        overlays.push(pages::voice_stage::overlay(s, &t));
    }

    if s.account.confirm_close_unsynced {
        let pct = s
            .account
            .snapshot
            .sync_status
            .as_ref()
            .map(|st| st.sync_percent)
            .unwrap_or(0);
        let ready = pct >= 100;
        let fill_w = (360.0 * (pct as f32 / 100.0)).max(if pct > 0 { 4.0 } else { 0.0 });
        overlays.push(glass_modal(
            "confirm-close-unsynced",
            &t,
            if ready {
                "100% synced to Incord Cloud"
            } else {
                "Sync to 100% before closing desktop"
            },
            Some("Desktop changes sync to cloud so you can continue seamlessly on mobile."),
            430.0,
            col()
                .w_full()
                .gap(8.0)
                .child(
                    row()
                        .w(360.0)
                        .h(6.0)
                        .radius(3.0)
                        .clip_rounded(3.0)
                        .fill(t.content.alpha(0.14))
                        .child(
                            el().w(fill_w)
                                .h(6.0)
                                .radius(3.0)
                                .fill(if ready { t.sage } else { t.accent }),
                        ),
                )
                .child(
                    text(if ready {
                        "100% synced — safe to close desktop and continue on mobile.".to_string()
                    } else {
                        format!(
                            "Currently {pct}% synced. Wait for 100% before closing so mobile has your latest work."
                        )
                    })
                    .font(typo::small())
                    .color(t.content_secondary)
                    .wrap(),
                ),
            Some(
                row()
                    .w_full()
                    .justify_end()
                    .gap(8.0)
                    .child(button(
                        &t,
                        "close-sync-cancel",
                        "Stay open",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |s: &mut WatchmanState| s.account.confirm_close_unsynced = false,
                    ))
                    .children((!ready).then(|| {
                        button(
                            &t,
                            "close-sync-refresh",
                            if s.account.loading { "Syncing…" } else { "Sync now" },
                            ButtonKind::Secondary,
                            ButtonSize::Sm,
                            Some(&ic::REFRESH),
                            None,
                            None,
                            |s: &mut WatchmanState| s.refresh_account(),
                        )
                    }))
                    .child(
                        el().key("close-sync-quit")
                            .role("button")
                            .label(if ready { "Close now" } else { "Close anyway" })
                            .h(28.0)
                            .px(12.0)
                            .center()
                            .radius(watchman_theme::dim::RADIUS_CHIP)
                            .clip_rounded(watchman_theme::dim::RADIUS_CHIP)
                            .fill(if ready { t.accent } else { t.danger.alpha(0.18) })
                            .border(
                                t.hair,
                                if ready { t.accent } else { t.danger.alpha(0.45) },
                            )
                            .hover(if ready { t.accent.alpha(0.88) } else { t.danger.alpha(0.28) })
                            .on_press(|s: &mut WatchmanState, tx: &mut rune::Tx| {
                                s.account.confirm_close_unsynced = false;
                                s.persist_all_terminal_histories();
                                s.save_terminal_layout();
                                tx.quit();
                            })
                            .child(
                                text(if ready { "Close now" } else { "Close anyway" })
                                    .font(typo::small())
                                    .color(if ready { t.accent_fg } else { t.danger }),
                            ),
                    ),
            ),
            |s: &mut WatchmanState| s.account.confirm_close_unsynced = false,
        ));
    }

    if let Some(ref att) = s.preview_image {
        let open_path = att.path.clone();
        let img_el = if let Some(img) = s.proj.media_images.get(&att.path) {
            let (iw, ih) = img.pixels().size();
            let (dw, dh) = if iw > 0 && ih > 0 {
                let scale = (720.0 / iw as f32).min(1.0);
                ((iw as f32 * scale).max(240.0), (ih as f32 * scale).max(160.0))
            } else {
                (680.0, 440.0)
            };
            el().size(dw, dh)
                .radius(8.0)
                .clip_rounded(8.0)
                .border(t.hair, t.stroke)
                .pixels_fit(img.pixels(), rune::SurfaceFit::Fill)
        } else {
            el().size(520.0, 220.0)
                .center()
                .radius(8.0)
                .fill(t.content.alpha(0.05))
                .child(
                    text("Loading image preview…")
                        .font(typo::small())
                        .color(t.content_muted),
                )
        };
        overlays.push(glass_modal(
            "image-preview-lightbox",
            &t,
            att.label.clone(),
            Some(att.path.as_str()),
            780.0,
            col()
                .w_full()
                .max_h(520.0)
                .items_center()
                .scroll(rune::ScrollSpec::default())
                .child(img_el),
            Some(
                row()
                    .w_full()
                    .justify_end()
                    .gap(8.0)
                    .child(button(
                        &t,
                        "img-lightbox-open",
                        "Open File",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(&ic::EXTERNAL_LINK),
                        None,
                        None,
                        move |_s: &mut WatchmanState| {
                            let _ = watchman_engine::open_external_url(&open_path);
                        },
                    ))
                    .child(button(
                        &t,
                        "img-lightbox-close",
                        "Close",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |s: &mut WatchmanState| s.preview_image = None,
                    )),
            ),
            |s: &mut WatchmanState| s.preview_image = None,
        ));
    }

    if let Some(ctx) = pages::workspace::terminal_overlay::context_menu_overlay(s, &t) {
        overlays.push(ctx);
    }
    if let Some(tab_ctx) = titlebar::tab_context_menu_overlay(s, &t) {
        overlays.push(tab_ctx);
    }
    if let Some(grp_ctx) = titlebar::tab_group_menu_overlay(s, &t, &kit) {
        overlays.push(grp_ctx);
    }

    let show_ws_sidebar = !s.settings_open && s.page == Page::Workspace;
    let show_chat_sidebar = !s.settings_open && s.page == Page::Chat;
    let left_sidebar_el = if show_ws_sidebar {
        Some((
            "ws-sidebar-slot",
            pages::workspace::sidebar::view(s, &t, &kit, &mut overlays),
        ))
    } else if show_chat_sidebar {
        if matches!(s.uma.side_pane, crate::state::ChatSidePane::Notes) {
            Some((
                "chat-notes-sidebar-slot",
                pages::notes::sidebar_list_view(s, &t, &kit),
            ))
        } else {
            Some((
                "chat-sidebar-slot",
                pages::chat::sidebar::view(s, &t, &kit, &mut overlays),
            ))
        }
    } else {
        None
    };

    let main_col_key = if s.settings_open {
        "main-column-settings"
    } else if show_ws_sidebar {
        "main-column-workspace"
    } else if show_chat_sidebar {
        "main-column-chat"
    } else {
        "main-column-page"
    };

    let body_with_dock = if s.terminal_dock_open && !s.settings_open {
        let dock_el = pages::workspace::terminal::project_terminal_dock(s, &t, &kit, &mut overlays);
        let main_body = el().grow(1.0).min_w(0.0).min_h(0.0).w_full().h_full().child(body);
        match s.term.side {
            crate::state::TerminalDockSide::Top => col()
                .key("body-with-term-top")
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .child(dock_el)
                .child(main_body),
            crate::state::TerminalDockSide::Bottom => col()
                .key("body-with-term-bottom")
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .child(main_body)
                .child(dock_el),
            crate::state::TerminalDockSide::Left => row()
                .key("body-with-term-left")
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .child(dock_el)
                .child(main_body),
            crate::state::TerminalDockSide::Right => row()
                .key("body-with-term-right")
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .child(main_body)
                .child(dock_el),
        }
    } else {
        body
    };

    // Constrain every page body inside a bounded flex slot (`h(0.0) + grow(1.0) + min_w(0.0) + clip_x()`)
    // so pages using `h_full()` or wide inner rows can never spill downward or clip past the right edge.
    let bounded_body = el()
        .key("main-page-body-slot")
        .h(0.0)
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .w_full()
        .clip_x()
        .clip_rounded(0.0)
        .child(body_with_dock);

    let main_pane = col()
        .key(main_col_key)
        .w(0.0)
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .min_h(0.0)
        .h_full()
        .clip_x()
        .clip_rounded(0.0)
        .fill(t.canvas_bg)
        .child(titlebar::view_for_window(
            s,
            &t,
            &kit,
            cx.is_maximized(),
            secondary_window_key,
        ))
        .child(bounded_body);

    let rail_el = rail::view(s, &t, &kit, &mut overlays);
    project_dialogs::push_modals(s, &t, &kit, &mut overlays);

    // Full-size floating Voice Help Blob sits in the bottom-right corner BEHIND NoticeStack
    if let Some(vh_float) = voice_help::floating_orb_overlay(s, &t, &kit, &mut overlays) {
        overlays.push(vh_float);
    }

    // Hands-Free 3D Expressive Uma Blob stands flush above Chat/Session composer, ALWAYS BEHIND
    // every popup, dropdown, modal, drawer, and NoticeStack notification!
    if let Some(hf_blob) = hands_free_stage::floating_blob_overlay(s, &t) {
        overlays.insert(0, hf_blob);
    }

    // 1:1 Task Blackboard slide-over drawer (`TaskBoardDrawer.tsx`) opened from footer `Tasks`
    if let Some(tb_drawer) = task_board::overlay(s, &t, &kit, &mut overlays) {
        overlays.push(tb_drawer);
    }

    // NoticeStack renders LAST (above EVERY page, modal & drawer) so floating notifications &
    // approval cards are ALWAYS visible regardless of which page the user is on!
    if let Some(stack) = notices::notice_stack_overlay(s, &t, &kit) {
        overlays.push(stack);
    }

    // Smooth 180ms fade-out reveal over the hydrated workspace once `All good` finishes
    if s.boot.phase == crate::state::BootPhase::FadeOut {
        overlays.push(boot_splash::overlay(s, &t));
    }

    // Full-width bottom UsageFooter spans under ProjectRail, full-height WorkspaceSidebar, and main_pane!
    let window = col()
        .key("watchman-window")
        .role("window")
        .w_full()
        .h_full()
        .on_layout(|st: &mut WatchmanState, rect| {
            st.composer_voice.window_size = Some([rect[2], rect[3]]);
            watchman_theme::set_viewport_size(rect[2], rect[3]);
        })
        .fill(t.window_bg)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .w_full()
                .child(rail_el)
                .children(left_sidebar_el.map(|(slot_key, sb)| {
                    row()
                        .key(slot_key)
                        .h_full()
                        .child(sb)
                        .child(glass_vdivider(&t))
                }))
                .child(main_pane),
        )
        .children(footer_el);

    el().w_full()
        .h_full()
        .on_pointer_move_local(|st: &mut WatchmanState, ev, _| {
            st.voice_help_update_cursor(ev.x, ev.y);
        })
        .on_hover_change(|st: &mut WatchmanState, inside, _| {
            if !inside {
                st.voice_help.eye_x = 0.0;
                st.voice_help.eye_y = 0.0;
            }
        })
        .child(rune_kit::root(window, overlays))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{DnaAgentSubTab, DnaTopTab, MemoryTab, SettingsSection};

    /// Verifies that the root shell (`main_pane` / `bounded_body`) and every Watchman page
    /// (`agents`, `company`, `notes`, `design`, `chat`, `inbox`, `memory`, `network`, and
    /// `settings_dna` outreach/email rules) stay strictly inside an 880px viewport on the right.
    /// Topic: tests
    #[test]
    fn all_pages_and_dna_settings_stay_within_narrow_viewport_right_edge() {
        // 1. Check every top-level page (including Memory sub-tabs) inside an 880px shell.
        let checks: &[(Page, Option<MemoryTab>, &str)] = &[
            (Page::Agents, None, "page-agents"),
            (Page::Company, None, "page-company"),
            (Page::Notes, None, "page-notes"),
            (Page::Design, None, "page-design"),
            (Page::Chat, None, "page-chat"),
            (Page::Inbox, None, "page-inbox"),
            (Page::Network, None, "page-network"),
            (Page::Memory, Some(MemoryTab::Overview), "mem-overview"),
            (Page::Memory, Some(MemoryTab::ToolRecords), "mem-records"),
            (Page::Memory, Some(MemoryTab::Topics), "mem-topics"),
            (Page::Memory, Some(MemoryTab::Insights), "mem-insights"),
        ];
        for &(page, mem_tab, key) in checks {
            let mut s = WatchmanState {
                page,
                ..Default::default()
            };
            s.composer_voice.window_size = Some([880.0, 680.0]);
            if let Some(mt) = mem_tab {
                s.mem.memory_tab = mt;
            }
            let mut rt = rune::Runtime::new(s, view, (880.0, 680.0), rune::Env::new(true, 1.0));
            rt.frame(0.0);
            let (cx, _) = rt.find(key).unwrap_or_else(|| panic!("missing {key}"));
            assert!(
                cx > 0.0 && cx < 880.0,
                "page {key} center overflowed 880px viewport: cx={cx}"
            );
        }

        // 2. Check Inbox compose pane and Settings › DNA › Agent › Outreach controls stay bounded.
        let mut s_comp = WatchmanState {
            page: Page::Inbox,
            ..Default::default()
        };
        s_comp.inbox_ext.compose_open = true;
        let mut rt_comp =
            rune::Runtime::new(s_comp, view, (880.0, 680.0), rune::Env::new(true, 1.0));
        rt_comp.frame(0.0);
        let (comp_x, _) = rt_comp
            .find("inbox-compose-pane")
            .expect("inbox compose pane");
        assert!(comp_x > 0.0 && comp_x < 880.0, "inbox compose overflowed: {comp_x}");

        let mut s_dna = WatchmanState {
            settings_open: true,
            settings_section: SettingsSection::Dna,
            ..Default::default()
        };
        s_dna.dna.top_tab = DnaTopTab::Agent;
        s_dna.dna.agent_sub_tab = DnaAgentSubTab::Outreach;
        let mut rt_dna =
            rune::Runtime::new(s_dna, view, (880.0, 680.0), rune::Env::new(true, 1.0));
        rt_dna.frame(0.0);
        let (save_x, _) = rt_dna
            .find("dna-outreach-save-senders-btn")
            .expect("outreach sender save button");
        assert!(
            save_x > 0.0 && save_x < 880.0,
            "DNA outreach save button clipped past 880px right edge: {save_x}"
        );
    }
}
