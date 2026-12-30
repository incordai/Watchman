//! Settings › General (`SettingsGeneralPage.tsx` 1:1 pure-Rust GPU port).
//!
//! 4 compact left-aligned icon tabs (NOT full-page stretched):
//! 1. **Text** (`CASE_SENSITIVE`) — Live Font Size with tactile **Neumorphism Soft drag bar**
//!    (`-50%` smaller on left · `0%` normal in center · `+50%` bigger on right)
//! 2. **Alerts** (`BELL`) — Sounds, Notifications, Spoken notifications, Notification voice
//!    (2 dropdown selectors: source + voice, plus live **Try** button)
//! 3. **Workspace** (`APP_WINDOW`) — File tabs, Tab animations, Notes, Autosave, Quick composer,
//!    Working agents, Start with your computer (OS autostart), Close to tray, Minimize to bar
//!    *(Voice only — Hand gestures intentionally excluded)*
//! 4. **About** (`INFO`) — Version + What's new + Check for updates (real GitHub releases),
//!    Incord social icon links, and Disconnect & Uninstall with checkboxes + Preview/Disconnect.

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, Tx, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::INCORD_SOCIAL_LINKS;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, checkbox_row, dropdown,
    glass_modal, icon_button, neumorphic_slider_row, segment_button, segmented_tray,
    settings_group, settings_row, settings_tabs, status_dot, toggle, with_glass_pressed_edge,
    wrap_row,
};
use watchman_theme::{UiFontPreset, WatchmanTheme, dim, typo};

use crate::state::general::{GeneralTab, NotifyVoiceSource};
use crate::state::{FileTabMode, WatchmanState};

const GENERAL_TABS: [SettingsTabDef; 4] = [
    SettingsTabDef {
        id: "text",
        label: "Text",
        icon: &ic::CASE_SENSITIVE,
        description: Some("Adjust text size throughout Watchman."),
    },
    SettingsTabDef {
        id: "alerts",
        label: "Alerts",
        icon: &ic::BELL,
        description: Some("How Watchman reaches you while you are looking somewhere else."),
    },
    SettingsTabDef {
        id: "workspace",
        label: "Workspace",
        icon: &ic::APP_WINDOW,
        description: Some("How project navigation, workspace tabs, and startup behave."),
    },
    SettingsTabDef {
        id: "about",
        label: "About",
        icon: &ic::INFO,
        description: Some("Version, updates, Incord links, and clean uninstall."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tab_bar = settings_tabs(t, "general", &GENERAL_TABS, s.general.tab.id(), |st: &mut WatchmanState, id| {
        st.set_general_tab(GeneralTab::from_id(id));
    });

    let body = match s.general.tab {
        GeneralTab::Text => text_tab(s, t, kit).key("general-panel-text"),
        GeneralTab::Alerts => alerts_tab(s, t, kit, overlays).key("general-panel-alerts"),
        GeneralTab::Workspace => workspace_tab(s, t).key("general-panel-workspace"),
        GeneralTab::About => about_tab(s, t, overlays).key("general-panel-about"),
    };

    col()
        .key("settings-general-page")
        .w_full()
        .gap(16.0)
        .child(tab_bar)
        .child(body)
}

fn text_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let pct = s.general.font_size_pct;
    let display = if pct > 0 {
        format!("+{pct}%")
    } else {
        format!("{pct}%")
    };

    let size_group = settings_group(
        t,
        Some("Text size"),
        vec![neumorphic_slider_row(
            t,
            kit,
            "sl-font-size",
            "Font size",
            Some("Adjust text throughout Watchman. Center (0%) is normal; drag left for smaller or right for bigger."),
            pct as f32,
            -50.0..=50.0,
            10.0,
            "Smaller",
            "Normal (0%)",
            "Bigger",
            display,
            |st: &mut WatchmanState, v| st.set_general_font_size(v),
        )],
    );

    let active_font = s.general.ui_font;
    let mut font_header_ctrl = row()
        .center_y()
        .gap(8.0)
        .child(badge(t, active_font.label(), t.accent));
    if active_font != UiFontPreset::GeistMono {
        font_header_ctrl = font_header_ctrl.child(button(
            t,
            "font-reset-default",
            "Reset to Geist Mono",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::REFRESH_CW),
            None,
            Some("Restore Geist Mono as the default Watchman interface font"),
            |st: &mut WatchmanState| {
                st.general.ui_font = UiFontPreset::GeistMono;
                st.general.ui_font_synced = false;
                watchman_theme::set_ui_font(UiFontPreset::GeistMono);
                st.persist_general_prefs();
            },
        ));
    }

    let mut grid = wrap_row(8.0).px(14.0).pb(14.0);
    for preset in UiFontPreset::ALL {
        let active = preset == active_font;
        let card = col()
            .key(format!("font-preset-{}", preset.id()))
            .role("radio")
            .label(preset.label())
            .help(format!("{} — {}", preset.label(), preset.tagline()))
            .checked(active)
            .shrink_by(0.0)
            .w(212.0)
            .px(12.0)
            .py(10.0)
            .gap(4.0)
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(if active {
                t.selection_strong
            } else {
                Color::TRANSPARENT
            })
            .border(
                t.hair,
                if active { t.accent } else { t.stroke },
            )
            .hover(t.selection_subtle)
            .on_press(move |st: &mut WatchmanState, tx: &mut Tx| {
                st.set_general_ui_font(preset, tx);
            })
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(6.0)
                    .child(
                        text(preset.label())
                            .font(typo::sample(preset, 12.5, 600.0))
                            .color(if active { t.content } else { t.content_secondary })
                            .min_w(0.0)
                            .shrink()
                            .truncate(),
                    )
                    .child(status_dot(
                        if active { t.accent } else { t.stroke_strong },
                        6.0,
                        None,
                    )),
            )
            .child(
                text("Aa Bb Cc 0123")
                    .font(typo::sample(preset, 15.0, 500.0))
                    .color(if active { t.accent } else { t.content }),
            )
            .child(
                text(preset.tagline())
                    .font(typo::sample(preset, 10.5, 400.0))
                    .color(t.content_muted)
                    .truncate(),
            );

        grid = grid.child(if active {
            with_glass_pressed_edge(card, t, dim::RADIUS_CHIP)
        } else {
            card
        });
    }

    let preview_row = row()
        .w_full()
        .min_w(0.0)
        .px(14.0)
        .py(12.0)
        .center_y()
        .justify_between()
        .gap(12.0)
        .flex_wrap()
        .child(
            col()
                .grow(1.0)
                .shrink()
                .min_w(220.0)
                .gap(3.0)
                .child(
                    text("Live preview — headings, copy & buttons")
                        .font(typo::body_medium())
                        .color(t.content)
                        .w_full()
                        .min_w(0.0)
                        .wrap(),
                )
                .child(
                    text("Watchman applies this font to all UI text and button labels while keeping the Watchman logo font intact.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .w_full()
                        .min_w(0.0)
                        .wrap(),
                ),
        )
        .child(
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(8.0)
                .child(button(
                    t,
                    "font-preview-primary",
                    "Primary action",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::SPARKLES),
                    None,
                    None,
                    |_st: &mut WatchmanState| {},
                ))
                .child(button(
                    t,
                    "font-preview-secondary",
                    "Secondary button",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |_st: &mut WatchmanState| {},
                )),
        );

    let font_group = settings_group(
        t,
        Some("Interface font (Vercel Geist)"),
        vec![
            col()
                .w_full()
                .min_w(0.0)
                .child(settings_row(
                    t,
                    "Font family",
                    Some("Default is Geist Mono. Applies to all text and button text across Watchman; the Watchman brand logo stays in Zen Dots."),
                    font_header_ctrl,
                ))
                .child(grid),
            preview_row,
        ],
    );

    col()
        .w_full()
        .min_w(0.0)
        .gap(16.0)
        .child(size_group)
        .child(font_group)
}

/// Renders Settings › General › Alerts (sounds, notifications, spoken notifications, and voice).
/// Topic: general settings ui
fn alerts_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let source_opts = vec![
        DropdownOption::simple("engine", "Incord voice"),
        DropdownOption::simple("system", "This computer's voices"),
    ];
    let source_dd = dropdown(
        "general-notify-source",
        t,
        kit,
        overlays,
        s.general.source_dd_open,
        Placement::BottomEnd,
        200.0,
        None,
        s.general.notify_source.label(),
        None,
        false,
        Some("Who says notifications"),
        &source_opts,
        s.general.notify_source.id(),
        None,
        |st: &mut WatchmanState| {
            st.general.source_dd_open = !st.general.source_dd_open;
            st.general.voice_dd_open = false;
            if st.general.source_dd_open && !st.general.voices_loaded {
                st.refresh_general_voices();
            }
        },
        |st: &mut WatchmanState| st.general.source_dd_open = false,
        |st: &mut WatchmanState, id| {
            st.general.notify_source = if id == "system" {
                NotifyVoiceSource::System
            } else {
                NotifyVoiceSource::Engine
            };
            st.general.source_dd_open = false;
            st.persist_general_prefs();
        },
    );

    let (voice_opts, selected_voice, voice_label) = match s.general.notify_source {
        NotifyVoiceSource::Engine => {
            let def_label = format!("Default ({})", s.general.engine_default_voice);
            let mut opts = vec![DropdownOption::simple("", def_label.clone())];
            for v in &s.general.engine_voices {
                opts.push(DropdownOption::simple(v.clone(), v.clone()));
            }
            let cur = s.general.notify_engine_voice.clone();
            let lbl = if cur.is_empty() { def_label } else { cur.clone() };
            (opts, cur, lbl)
        }
        NotifyVoiceSource::System => {
            let mut opts = vec![DropdownOption::simple("", "System voice")];
            for v in &s.general.system_voices {
                opts.push(DropdownOption::simple(v.clone(), v.clone()));
            }
            let cur = s.general.notify_system_voice.clone();
            let lbl = if cur.is_empty() {
                "System voice".into()
            } else {
                cur.clone()
            };
            (opts, cur, lbl)
        }
    };

    let voice_dd = dropdown(
        "general-notify-voice",
        t,
        kit,
        overlays,
        s.general.voice_dd_open,
        Placement::BottomEnd,
        240.0,
        None,
        voice_label,
        None,
        false,
        Some("Notification voice"),
        &voice_opts,
        &selected_voice,
        Some((&s.general.voice_search, |st: &mut WatchmanState| {
            &mut st.general.voice_search
        })),
        |st: &mut WatchmanState| {
            st.general.voice_dd_open = !st.general.voice_dd_open;
            st.general.source_dd_open = false;
            if st.general.voice_dd_open && !st.general.voices_loaded {
                st.refresh_general_voices();
            }
        },
        |st: &mut WatchmanState| st.general.voice_dd_open = false,
        |st: &mut WatchmanState, id| {
            match st.general.notify_source {
                NotifyVoiceSource::Engine => st.general.notify_engine_voice = id,
                NotifyVoiceSource::System => st.general.notify_system_voice = id,
            }
            st.general.voice_dd_open = false;
            st.persist_general_prefs();
        },
    );

    let try_btn = button(
        t,
        "general-notify-try",
        if s.general.trying_voice { "Playing…" } else { "Try" },
        ButtonKind::Secondary,
        ButtonSize::Sm,
        Some(&ic::PLAY),
        None,
        Some("Hear a sample notification spoken with this voice"),
        |st: &mut WatchmanState| st.try_general_notification_voice(),
    );

    let voice_controls = row()
        .center_y()
        .gap(8.0)
        .child(source_dd)
        .child(voice_dd)
        .child(try_btn);

    settings_group(
        t,
        None,
        vec![
            settings_row(
                t,
                "Sounds",
                Some("Short cues for project activity, finished turns, and available updates. Switches and Copy on a finished turn also play."),
                toggle(
                    t,
                    "sw-sounds",
                    "Sounds",
                    s.sounds_enabled,
                    |st: &mut WatchmanState, _| {
                        st.sounds_enabled = !st.sounds_enabled;
                        st.host.notif_prefs.sounds = st.sounds_enabled;
                        st.persist_general_prefs();
                        st.play_switch_cue_if_enabled();
                    },
                ),
            ),
            settings_row(
                t,
                "Notifications",
                Some("Notify when a reminder is due, or when an agent finishes or needs input in another session or while Watchman is in the background."),
                toggle(
                    t,
                    "sw-notifs",
                    "Notifications",
                    s.notifications_enabled,
                    |st: &mut WatchmanState, _| {
                        st.notifications_enabled = !st.notifications_enabled;
                        st.host.notif_prefs.enabled = st.notifications_enabled;
                        // Keep live `inbox_ext.notify_prefs.enabled` synced so toggling Notifications applies immediately.
                        st.inbox_ext.notify_prefs.enabled = st.notifications_enabled;
                        st.persist_general_prefs();
                        st.play_switch_cue_if_enabled();
                    },
                ),
            ),
            settings_row(
                t,
                "Spoken notifications",
                Some("Say notifications out loud in their own voice: an agent finishing in another session, a question, an approval request, a decision, inbox activity, or a reminder."),
                toggle(
                    t,
                    "sw-notify-voice",
                    "Spoken notifications",
                    s.notify_voice,
                    |st: &mut WatchmanState, _| {
                        st.notify_voice = !st.notify_voice;
                        st.host.notif_prefs.voice_alerts = st.notify_voice;
                        st.persist_general_prefs();
                        st.play_switch_cue_if_enabled();
                    },
                ),
            ),
            settings_row(
                t,
                "Notification voice",
                Some("Who says notifications: the Incord engine's own voice or this computer's, apart from the one that reads replies."),
                voice_controls,
            ),
        ],
    )
}

fn workspace_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut rows = vec![
        settings_row(
            t,
            "File tabs",
            Some("Open files beside the active chat, or give each file a normal tab in the top bar. Top-bar files can still be combined into split panes."),
            segmented_tray(
                t,
                vec![
                    segment_button(
                        t,
                        "ft-replace",
                        "Beside chat",
                        s.file_tab_mode == FileTabMode::Replace,
                        |st: &mut WatchmanState, _| {
                            st.file_tab_mode = FileTabMode::Replace;
                            st.persist_general_prefs();
                        },
                    ),
                    segment_button(
                        t,
                        "ft-new",
                        "Top bar",
                        s.file_tab_mode == FileTabMode::NewTab,
                        |st: &mut WatchmanState, _| {
                            st.file_tab_mode = FileTabMode::NewTab;
                            st.persist_general_prefs();
                        },
                    ),
                ],
            ),
        ),
        settings_row(
            t,
            "Tab animations",
            Some("Animate tabs as they open and close. Turn this off for instant tab changes."),
            toggle(
                t,
                "sw-tab-anim",
                "Tab animations",
                s.tab_animations_enabled,
                |st: &mut WatchmanState, _| {
                    st.tab_animations_enabled = !st.tab_animations_enabled;
                    st.persist_general_prefs();
                    st.play_switch_cue_if_enabled();
                },
            ),
        ),
        settings_row(
            t,
            "Notes",
            Some("A global markdown notebook on the project rail. Save a finished turn from the transcript, then mention it later with @note."),
            toggle(
                t,
                "sw-notes",
                "Notes",
                s.notes_enabled,
                |st: &mut WatchmanState, _| {
                    st.notes_enabled = !st.notes_enabled;
                    st.persist_general_prefs();
                    st.play_switch_cue_if_enabled();
                },
            ),
        ),
        settings_row(
            t,
            "Autosave",
            Some("Save edited files automatically in the inline workspace editor."),
            toggle(
                t,
                "sw-autosave",
                "Autosave",
                s.general.autosave_enabled,
                |st: &mut WatchmanState, _| {
                    st.general.autosave_enabled = !st.general.autosave_enabled;
                    st.persist_general_prefs();
                    st.play_switch_cue_if_enabled();
                },
            ),
        ),
        settings_row(
            t,
            "Quick composer",
            Some("Keep the floating Quick Composer shortcut active so you can start a session from anywhere."),
            toggle(
                t,
                "sw-quick-comp",
                "Quick composer",
                s.quick_composer_enabled,
                |st: &mut WatchmanState, _| {
                    st.quick_composer_enabled = !st.quick_composer_enabled;
                    st.persist_general_prefs();
                    st.play_switch_cue_if_enabled();
                },
            ),
        ),
        settings_row(
            t,
            "Working agents",
            Some("When two or more chats are in flight, a card on the project rail lists them so you can jump across projects."),
            toggle(
                t,
                "sw-live-agents",
                "Working agents",
                s.live_agents_enabled,
                |st: &mut WatchmanState, _| {
                    st.live_agents_enabled = !st.live_agents_enabled;
                    st.persist_general_prefs();
                    st.play_switch_cue_if_enabled();
                },
            ),
        ),
        settings_row(
            t,
            "Start with your computer",
            Some("Open Watchman quietly when you sign in to this computer, so agents, reminders and your phone's link are back after a restart."),
            toggle(
                t,
                "sw-autostart",
                "Start with your computer",
                s.autostart_enabled,
                |st: &mut WatchmanState, _| {
                    st.toggle_autostart_os();
                    st.play_switch_cue_if_enabled();
                },
            ),
        ),
    ];

    #[cfg(target_os = "windows")]
    rows.push(settings_row(
        t,
        "Close to tray",
        Some("Closing a window hides it to the system tray instead of quitting, so running agents keep going. Reopen from the tray icon."),
        toggle(
            t,
            "sw-close-tray",
            "Close to tray",
            s.close_to_tray,
            |st: &mut WatchmanState, _| {
                st.close_to_tray = !st.close_to_tray;
                st.persist_general_prefs();
                st.play_switch_cue_if_enabled();
            },
        ),
    ));

    rows.push(settings_row(
        t,
        "Minimize to a floating bar",
        Some("Minimizing hides Watchman into a small transparent bar that floats on your screen, showing working agents and hands-free voice."),
        toggle(
            t,
            "sw-min-bar",
            "Minimize to a floating bar",
            s.minimize_to_bar,
            |st: &mut WatchmanState, _| {
                st.minimize_to_bar = !st.minimize_to_bar;
                st.persist_general_prefs();
                st.play_switch_cue_if_enabled();
            },
        ),
    ));

    settings_group(t, None, rows)
}

fn social_icon(id: &str) -> &'static Icon {
    match id {
        "github" => &ic::GITHUB,
        "x" => &ic::X_LOGO,
        "linkedin" => &ic::LINKEDIN,
        "youtube" => &ic::YOUTUBE,
        _ => &ic::GLOBE,
    }
}

fn about_tab(s: &WatchmanState, t: &WatchmanTheme, overlays: &mut Vec<El>) -> El {
    let version = env!("CARGO_PKG_VERSION");
    let has_update = s
        .general
        .update_result
        .as_ref()
        .is_some_and(|r| r.update_available);
    let update_status = if s.general.update_checking {
        Some("Checking for updates…".to_string())
    } else if let Some(err) = &s.general.update_error {
        Some(err.clone())
    } else {
        s.general
            .update_result
            .as_ref()
            .map(|r| r.status_message.clone())
    };

    let update_controls = col()
        .items_end()
        .gap(4.0)
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(button(
                    t,
                    "general-whats-new",
                    "What's new",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    Some("View recent Watchman release highlights"),
                    |st: &mut WatchmanState| st.general.whats_new_open = true,
                ))
                .child(button(
                    t,
                    "general-check-updates",
                    if s.general.update_checking {
                        "Checking…"
                    } else if has_update {
                        "Download"
                    } else {
                        "Check for updates"
                    },
                    if has_update {
                        ButtonKind::Primary
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Sm,
                    Some(&ic::REFRESH_CW),
                    None,
                    Some("Check Watchman's release feed for updates"),
                    |st: &mut WatchmanState| st.check_general_updates(),
                )),
        )
        .children(update_status.map(|msg| {
            text(msg)
                .font(typo::small())
                .color(if has_update {
                    t.accent
                } else {
                    t.content_muted
                })
        }));

    let mut social_row = row().center_y().gap(4.0);
    for (id, label, url) in INCORD_SOCIAL_LINKS {
        let target_url = url;
        social_row = social_row.child(icon_button(
            t,
            format!("general-social-{id}"),
            social_icon(id),
            label,
            28.0,
            false,
            false,
            move |st: &mut WatchmanState| {
                st.close_settings();
                st.open_link_in_watchman_browser(target_url.to_string());
            },
        ));
    }

    let mut uninstall_col = col()
        .items_end()
        .gap(8.0)
        .child(
            col()
                .items_start()
                .gap(4.0)
                .child(checkbox_row(
                    t,
                    "general-uninstall-restore",
                    "Restore untouched pre-install agent backups",
                    s.general.uninstall_restore_originals,
                    |st: &mut WatchmanState| {
                        st.general.uninstall_restore_originals =
                            !st.general.uninstall_restore_originals;
                    },
                ))
                .child(checkbox_row(
                    t,
                    "general-uninstall-data",
                    "Also delete local memory database",
                    s.general.uninstall_remove_data,
                    |st: &mut WatchmanState| {
                        st.general.uninstall_remove_data = !st.general.uninstall_remove_data;
                    },
                )),
        )
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(button(
                    t,
                    "general-uninstall-preview",
                    "Preview",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    Some("Dry-run preview without modifying anything"),
                    |st: &mut WatchmanState| st.run_general_uninstall(true),
                ))
                .child(button(
                    t,
                    "general-uninstall-run",
                    if s.general.uninstall_busy {
                        "Working…"
                    } else {
                        "Disconnect agents"
                    },
                    ButtonKind::Danger,
                    ButtonSize::Sm,
                    Some(&ic::TRASH2),
                    None,
                    Some("Disconnect coding agents, autostart, and tracked hooks"),
                    |st: &mut WatchmanState| st.run_general_uninstall(false),
                )),
        );

    if let Some(report) = &s.general.uninstall_report {
        let mut list = col()
            .key("general-uninstall-report")
            .w(360.0)
            .padding(10.0)
            .gap(6.0)
            .radius(dim::RADIUS_CHIP)
            .fill(t.selection_subtle)
            .border(t.hair, t.stroke)
            .child(
                text(if report.dry_run {
                    "Dry-run preview (nothing changed)"
                } else if report.ok {
                    "Cleanup completed"
                } else {
                    "Cleanup finished with warnings"
                })
                .font(typo::label())
                .color(t.content),
            );
        for step in &report.steps {
            let status_color = match step.status.as_str() {
                "error" => t.danger,
                "ok" => t.accent,
                _ => t.content_faint,
            };
            list = list.child(
                row()
                    .w_full()
                    .gap(6.0)
                    .child(badge(t, step.status.to_uppercase(), status_color))
                    .child(
                        text(format!("{}: {}", step.label, step.detail))
                            .font(typo::small())
                            .color(t.content_secondary)
                            .wrap()
                            .grow(1.0)
                            .min_w(0.0),
                    ),
            );
        }
        if !report.dry_run {
            list = list.child(
                el().pt(4.0)
                    .w_full()
                    .child(text(&report.next_step).font(typo::small()).color(t.content_muted).wrap()),
            );
        }
        uninstall_col = uninstall_col.child(list);
    }

    if s.general.whats_new_open {
        overlays.push(glass_modal(
            "general-whats-new-modal",
            t,
            format!("What's new in Watchman {version}"),
            Some("Pure-Rust GPU native desktop highlights"),
            460.0,
            col()
                .w_full()
                .gap(8.0)
                .child(
                    text("• Native pure-Rust GPU workspace with Windows 11 Acrylic liquid-glass and zero WebView.")
                        .font(typo::body())
                        .color(t.content_secondary)
                        .wrap(),
                )
                .child(
                    text("• Live 4× MSAA 3D Expressive Voice Blob on the floating MiniBar and desktop Spatial Air Menu.")
                        .font(typo::body())
                        .color(t.content_secondary)
                        .wrap(),
                )
                .child(
                    text("• Direct HTTP integration with local Inmem engine, Alacritty-grade native terminal, and live OS voice.")
                        .font(typo::body())
                        .color(t.content_secondary)
                        .wrap(),
                ),
            Some(button(
                t,
                "general-whats-new-close",
                "Close",
                ButtonKind::Primary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.general.whats_new_open = false,
            )),
            |st: &mut WatchmanState| st.general.whats_new_open = false,
        ));
    }

    settings_group(
        t,
        None,
        vec![
            settings_row(
                t,
                format!("Version {version}"),
                Some("Watchman updates itself from the release feed."),
                update_controls,
            ),
            settings_row(
                t,
                "Incord",
                Some("News and releases from the team behind Watchman."),
                social_row,
            ),
            settings_row(
                t,
                "Disconnect & Uninstall",
                Some("Disconnect coding agents and tracked git hooks, stop background services, and restore pre-install configs before uninstalling."),
                uninstall_col,
            ),
        ],
    )
}

#[cfg(test)]
mod alerts_settings_tests {
    use crate::state::general::GeneralTab;
    use crate::state::{SettingsSection, WatchmanState};
    use rune::{Env, Runtime};

    /// Verifies toggling Notifications in Settings › General › Alerts updates live inbox notification prefs immediately.
    /// Topic: tests
    #[test]
    fn toggling_notifications_switch_syncs_live_inbox_notify_prefs() {
        let mut st = WatchmanState {
            settings_open: true,
            settings_section: SettingsSection::General,
            ..WatchmanState::default()
        };
        st.general.tab = GeneralTab::Alerts;
        st.notifications_enabled = true;
        st.inbox_ext.notify_prefs.enabled = true;

        let mut rt = Runtime::new(st, crate::shell::view, (1100.0, 780.0), Env::new(true, 1.0));
        rt.frame(0.0);
        rt.click("sw-notifs");
        rt.frame(0.016);

        assert!(!rt.state.notifications_enabled);
        assert!(
            !rt.state.inbox_ext.notify_prefs.enabled,
            "inbox_ext.notify_prefs.enabled must mirror Notifications toggle immediately"
        );
    }
}
