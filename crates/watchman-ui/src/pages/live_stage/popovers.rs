//! Interactive popovers & dialogs inside Watchman Live Stage:
//! 1. Native Screen & Open-Window Thumbnail Picker (`xcap` live `rune::Pixels` previews)
//! 2. Camera Switcher Popover (`nokhwa` connected OS cameras)
//! 3. Host/Admin Room Security & Guest Audio Moderation Popover (`live.incord.ai`)

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, SurfaceFit, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{LiveRoomAudioMode, format_live_screen_source_label};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_box, glass_divider, glass_icon, glass_input,
    icon_button, segment_button, segmented_tray, wrap_row,
};
use watchman_theme::{WatchmanTheme, srgb, typo};

use crate::state::{ScreenPickerTab, WatchmanState};

pub fn screen_picker_overlay(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let tab = s.live.screen_picker_tab;
    let windows: Vec<_> = s
        .live
        .screen_sources
        .iter()
        .filter(|src| src.kind == "window")
        .collect();
    let displays: Vec<_> = s
        .live
        .screen_sources
        .iter()
        .filter(|src| src.kind == "display")
        .collect();

    let tabs = segmented_tray(
        t,
        vec![
            segment_button(
                t,
                "live-scr-tab-win",
                format!("Open Windows ({})", windows.len()),
                tab == ScreenPickerTab::Window,
                |st: &mut WatchmanState, _| st.live.screen_picker_tab = ScreenPickerTab::Window,
            ),
            segment_button(
                t,
                "live-scr-tab-disp",
                format!("Entire Screen ({})", displays.len().max(1)),
                tab == ScreenPickerTab::Display,
                |st: &mut WatchmanState, _| st.live.screen_picker_tab = ScreenPickerTab::Display,
            ),
        ],
    );

    let items = if tab == ScreenPickerTab::Window {
        windows
    } else {
        displays
    };

    let grid = if s.live.screen_picker_loading {
        el().w_full().py(28.0).center().child(
            text("Capturing live window previews…")
                .font(typo::small())
                .color(t.content_muted),
        )
    } else if items.is_empty() {
        el().w_full().py(24.0).center().child(
            text(if tab == ScreenPickerTab::Window {
                "No open user windows detected. Switch to Entire Screen or click Refresh."
            } else {
                "No displays detected. Click Refresh."
            })
            .font(typo::small())
            .color(t.content_muted),
        )
    } else {
        wrap_row(10.0).children(items.into_iter().map(|src| {
            let sid = src.id.clone();
            let selected = s.live.screen_on && s.live.screen_source_id == src.id;
            let thumb_el = if let Some(px) = s.live.screen_thumb_pixels.get(&src.id) {
                el().w_full()
                    .h(96.0)
                    .radius(6.0)
                    .clip_rounded(6.0)
                    .pixels_fit(px, SurfaceFit::Fill)
            } else {
                el().w_full()
                    .h(96.0)
                    .radius(6.0)
                    .fill(srgb(12, 14, 18))
                    .center()
                    .child(glass_icon(t, &ic::MONITOR, 22.0, srgb(56, 189, 248)))
            };
            let lbl = format_live_screen_source_label(src);
            col()
                .key(format!("live-src-card-{}", src.id))
                .w(188.0)
                .padding(6.0)
                .gap(5.0)
                .radius(8.0)
                .fill(if selected {
                    srgb(56, 189, 248).alpha(0.16)
                } else {
                    t.card_bg
                })
                .border(
                    1.0,
                    if selected {
                        srgb(56, 189, 248).alpha(0.65)
                    } else {
                        t.stroke
                    },
                )
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState| {
                    st.live_select_screen_source(sid.clone());
                })
                .child(thumb_el)
                .child(
                    text(src.app.clone())
                        .font(typo::label())
                        .color(t.content)
                        .truncate(),
                )
                .child(
                    text(lbl)
                        .font(typo::badge())
                        .color(t.content_muted)
                        .truncate(),
                )
        }))
    };

    let card = glass_box(
        t,
        12.0,
        col()
            .key("live-screen-picker")
            .w(430.0)
            .h(310.0)
            .padding(12.0)
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(glass_icon(t, &ic::MONITOR, 14.0, srgb(56, 189, 248)))
                            .child(text("Share Screen or Window").font(typo::label()).color(t.content)),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(button(
                                t,
                                "live-scr-refresh-btn",
                                "Refresh",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::REFRESH_CW),
                                None,
                                None,
                                |st: &mut WatchmanState| st.live_refresh_screen_sources(),
                            ))
                            .child(icon_button(
                                t,
                                "live-scr-close-btn",
                                &ic::X,
                                "Close screen picker",
                                24.0,
                                false,
                                false,
                                |st: &mut WatchmanState| st.live.screen_picker_open = false,
                            )),
                    ),
            )
            .child(tabs)
            .child(
                col()
                    .w_full()
                    .grow(1.0)
                    .min_h(0.0)
                    .scroll(ScrollSpec::default())
                    .child(grid),
            ),
    );

    el().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .fill(srgb(0, 0, 0).alpha(0.60))
        .center()
        .child(card)
}

pub fn camera_picker_popover(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut rows = col().w_full().gap(4.0);
    if s.live.cam_devices.is_empty() {
        rows = rows.child(
            text("Default OS Camera active")
                .font(typo::small())
                .color(t.content_muted),
        );
    } else {
        for dev in &s.live.cam_devices {
            let idx = dev.index;
            let active = s.live.selected_cam_idx == idx;
            rows = rows.child(
                row()
                    .key(format!("live-cam-opt-{idx}"))
                    .w_full()
                    .px(8.0)
                    .py(6.0)
                    .radius(6.0)
                    .center_y()
                    .justify_between()
                    .fill(if active {
                        t.sage.alpha(0.18)
                    } else {
                        t.card_bg
                    })
                    .hover(t.selection_subtle)
                    .on_press(move |st: &mut WatchmanState| {
                        st.live_start_camera(idx);
                        st.live.cam_picker_open = false;
                    })
                    .child(text(dev.name.clone()).font(typo::small()).color(t.content).truncate())
                    .children(active.then(|| glass_icon(t, &ic::CHECK, 12.0, t.sage))),
            );
        }
    }

    el().pin(Some(12.0), None, None, Some(56.0))
        .child(glass_box(
            t,
            10.0,
            col()
                .key("live-camera-popover")
                .w(230.0)
                .padding(10.0)
                .gap(8.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .child(text("Choose Camera").font(typo::label()).color(t.content))
                        .child(icon_button(
                            t,
                            "live-cam-pop-close",
                            &ic::X,
                            "Close camera picker",
                            22.0,
                            false,
                            false,
                            |st: &mut WatchmanState| st.live.cam_picker_open = false,
                        )),
                )
                .child(rows),
        ))
}

pub fn security_moderation_popover(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let pol = &s.live.policy;
    let pw_row = col()
        .w_full()
        .gap(5.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(text("Share Link Access").font(typo::small()).color(t.content_muted))
                .child(badge(
                    t,
                    if pol.password_protected {
                        "Private · Password"
                    } else {
                        "Public Link"
                    },
                    if pol.password_protected {
                        t.accent
                    } else {
                        t.sage
                    },
                )),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .gap(6.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "live-room-pw-in",
                    &s.live.room_password_input,
                    if pol.password_protected {
                        "New password…"
                    } else {
                        "Set room password…"
                    },
                    Some(&ic::LOCK),
                    |st: &mut WatchmanState| &mut st.live.room_password_input,
                )))
                .child(button(
                    t,
                    "live-room-lock-btn",
                    "Lock",
                    ButtonKind::Primary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.live_set_room_password(false),
                ))
                .children(pol.password_protected.then(|| {
                    button(
                        t,
                        "live-room-public-btn",
                        "Public",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.live_set_room_password(true),
                    )
                })),
        );

    let mode_row = col()
        .w_full()
        .gap(5.0)
        .child(text("Guest Microphone Mode").font(typo::small()).color(t.content_muted))
        .child(segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "live-audio-open",
                    "Open",
                    pol.audio_mode == LiveRoomAudioMode::Open,
                    |st: &mut WatchmanState, _| st.live_set_audio_mode(LiveRoomAudioMode::Open),
                ),
                segment_button(
                    t,
                    "live-audio-mute-join",
                    "Mute on Join",
                    pol.audio_mode == LiveRoomAudioMode::MuteOnJoin,
                    |st: &mut WatchmanState, _| {
                        st.live_set_audio_mode(LiveRoomAudioMode::MuteOnJoin);
                    },
                ),
                segment_button(
                    t,
                    "live-audio-hard-mute",
                    "Hard Mute",
                    pol.audio_mode == LiveRoomAudioMode::HardMute,
                    |st: &mut WatchmanState, _| st.live_set_audio_mode(LiveRoomAudioMode::HardMute),
                ),
            ],
        ))
        .child(
            text(match pol.audio_mode {
                LiveRoomAudioMode::HardMute => {
                    "Guests join locked muted. Only you can approve speak requests."
                }
                LiveRoomAudioMode::MuteOnJoin => {
                    "Guests join muted and can unmute themselves to talk."
                }
                LiveRoomAudioMode::Open => "Guests can unmute freely after joining.",
            })
            .font(typo::badge())
            .color(t.content_faint)
            .wrap(),
        );

    let mut queue = col().w_full().gap(6.0);
    if !pol.speak_requests.is_empty() {
        queue = queue.child(glass_divider(t)).child(
            text(format!("Speak Requests ({})", pol.speak_requests.len()))
                .font(typo::small())
                .color(t.accent),
        );
        for req in &pol.speak_requests {
            let id_a = req.identity.clone();
            let id_d = req.identity.clone();
            queue = queue.child(
                row()
                    .key(format!("live-speak-req-{}", req.identity))
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(6.0)
                    .child(text(req.name.clone()).font(typo::small()).color(t.content).truncate())
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(button(
                                t,
                                format!("live-speak-allow-{}", req.identity),
                                "Unmute",
                                ButtonKind::Primary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.live_send_speak_decision(
                                        Some(id_a.clone()),
                                        Some(true),
                                        false,
                                        false,
                                    );
                                },
                            ))
                            .child(button(
                                t,
                                format!("live-speak-dismiss-{}", req.identity),
                                "Dismiss",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.live_send_speak_decision(
                                        Some(id_d.clone()),
                                        None,
                                        true,
                                        false,
                                    );
                                },
                            )),
                    ),
            );
        }
    }
    if !pol.allowed_speakers.is_empty() {
        queue = queue.child(glass_divider(t)).child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(
                    text(format!("Approved Speakers ({})", pol.allowed_speakers.len()))
                        .font(typo::small())
                        .color(t.content_muted),
                )
                .child(button(
                    t,
                    "live-mute-all-btn",
                    "Mute All",
                    ButtonKind::Danger,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.live_send_speak_decision(None, None, false, true),
                )),
        );
    }

    el().pin(None, None, Some(12.0), Some(56.0))
        .child(glass_box(
            t,
            12.0,
            col()
                .key("live-security-popover")
                .w(320.0)
                .padding(12.0)
                .gap(10.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .child(
                            row()
                                .center_y()
                                .gap(6.0)
                                .child(glass_icon(
                                    t,
                                    if pol.password_protected {
                                        &ic::LOCK
                                    } else {
                                        &ic::SHIELD
                                    },
                                    14.0,
                                    if pol.password_protected {
                                        t.accent
                                    } else {
                                        srgb(56, 189, 248)
                                    },
                                ))
                                .child(
                                    text("Room Security & Audio")
                                        .font(typo::label())
                                        .color(t.content),
                                ),
                        )
                        .child(icon_button(
                            t,
                            "live-security-close",
                            &ic::X,
                            "Close room security panel",
                            22.0,
                            false,
                            false,
                            |st: &mut WatchmanState| st.live.security_panel_open = false,
                        )),
                )
                .child(pw_row)
                .child(mode_row)
                .child(queue),
        ))
}
