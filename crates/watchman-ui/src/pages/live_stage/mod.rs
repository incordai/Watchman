//! 1:1 Pure-Rust GPU Watchman Live Stage (`WatchmanLiveStage.tsx`) + Explain Deck modal.
//!
//! Renders inline inside UMA Chat (`mode = Uma`) and Team Chat (`mode = Team`) with:
//! - Animated wobbling diagonal rainbow `hang.live` GPU backdrop (`canvas.rs`)
//! - Transparent liquid-glass Uma WorkBlob (`idle` / `listening` / `thinking` / `speaking`)
//! - Live native Webcam (`nokhwa`) & Screen/Window (`xcap`) `rune::Pixels` GPU tiles
//! - Draggable jelly-physics participant tiles + Fit-All / Scroll non-overlapping grid
//! - Ephemeral in-stage chat bubbles (`You`, `Uma`, `Remote`)
//! - Floating bottom icon bar (Mic, Camera, Switch Camera, Screen Share, Chat, Uma Voice Mode,
//!   Record Meeting, Room Security & Moderation, Copy Share Link, Fit-All, Expand/Collapse)

#![forbid(unsafe_code)]

mod canvas;
mod popovers;

use rune::{El, Key, SurfaceFit, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{
    UmaMeetingVoiceMode, WatchmanLiveMode, format_recording_duration,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_box, glass_card, glass_icon, glass_input,
    glass_modal, icon_button, segment_button, segmented_tray, settings_group, settings_row,
};
use watchman_theme::{WatchmanTheme, srgb, typo};

use crate::state::{
    LiveConnectionState, LiveOverlayTab, LiveTile, LiveTileKind, UmaBlobVisualState, WatchmanState,
};

use self::canvas::{hang_rainbow_bg, jelly_tile_chrome, uma_work_blob_canvas};
use self::popovers::{camera_picker_popover, screen_picker_overlay, security_moderation_popover};

/// Full 1:1 inline `WatchmanLiveStage` mounted inside Chat (`Uma Live`) or Team Chat.
pub fn inline_stage(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let live = &s.live;
    let stage_h: f32 = if live.expanded { 620.0 } else { 372.0 };
    let stage_w = live.stage_w.max(320.0);
    let uma_state = live.uma_visual_state(s.uma.busy);

    // 1. Minimalist hang.live top bar: single clean status dot pill top-left (full status in hover tooltip)
    //    + compact REC / notes badges only when active, and single X close button top-right.
    let room_label = if live.title.is_empty() {
        if live.mode == WatchmanLiveMode::Team {
            "Team Live"
        } else {
            "Uma Live"
        }
    } else {
        live.title.as_str()
    };
    let status_tip = match live.conn_state {
        LiveConnectionState::Connected => {
            format!("{room_label} · Connected ({} in room)", live.tiles.len())
        }
        LiveConnectionState::Connecting => format!("{room_label} · Connecting to live room…"),
        LiveConnectionState::Offline => format!("{room_label} · Local stage ready"),
        LiveConnectionState::Idle => format!("{room_label} · Ready"),
    };
    let status_dot_col = if live.recording {
        srgb(248, 113, 113)
    } else {
        match live.conn_state {
            LiveConnectionState::Connected => t.sage,
            LiveConnectionState::Connecting => srgb(56, 189, 248),
            _ => srgb(251, 191, 36),
        }
    };

    let top_bar = row()
        .key("live-stage-topbar")
        .pin(Some(10.0), Some(10.0), Some(10.0), None)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    el().key("live-status-dot")
                        .size(28.0, 28.0)
                        .radius(8.0)
                        .fill(srgb(10, 11, 16).alpha(0.72))
                        .border(1.0, srgb(255, 255, 255).alpha(0.10))
                        .center()
                        .help(status_tip)
                        .child(el().size(9.0, 9.0).radius(5.0).fill(status_dot_col)),
                )
                .children(live.recording.then(|| {
                    badge(
                        t,
                        format!("REC {}", format_recording_duration(live.rec_elapsed_ms)),
                        srgb(248, 113, 113),
                    )
                }))
                .children((live.meeting_notes_saved > 0).then(|| {
                    badge(t, format!("{} notes", live.meeting_notes_saved), t.accent)
                })),
        )
        .child(icon_button(
            t,
            "live-stage-close-btn",
            &ic::X,
            "Close Watchman Live",
            28.0,
            false,
            false,
            |st: &mut WatchmanState| st.close_watchman_live(),
        ));

    // 2. Spatial interactive tiles layer: drag ANY tile to bend with rubber jelly & swap slots!
    //    Non-dragged tiles render first (smoothly lerped at 60 FPS); dragged tile renders ON TOP!
    let mut tiles_layer = el()
        .key("live-tiles-layer")
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .on_drag(|st: &mut WatchmanState, drag, _| {
            st.live_on_drag(drag.phase, drag.x, drag.y);
        })
        .on_wheel(|st: &mut WatchmanState, ev, _| st.live_on_wheel(ev.x, ev.y, ev.dy));

    let drag_id = live.dragging_tile_id.as_deref();
    for tile in live.tiles.iter().filter(|ti| drag_id != Some(ti.id.as_str())) {
        tiles_layer = tiles_layer.child(render_tile(s, t, tile, uma_state, false));
    }
    if let Some(dragged) = drag_id.and_then(|id| live.tiles.iter().find(|ti| ti.id == id)) {
        tiles_layer = tiles_layer.child(render_tile(s, t, dragged, uma_state, true));
    }

    // Subtle right-edge scroll thumb when additional tiles flow below the fold (`!fit_all`)
    let scroll_thumb = (!live.fit_all && live.max_scroll_y > 0.0).then(|| {
        let track_top = 44.0_f32;
        let track_h = (stage_h - 100.0).max(40.0);
        let total_h = stage_h + live.max_scroll_y;
        let thumb_h = ((stage_h / total_h) * track_h).max(24.0);
        let ratio = (live.scroll_y / live.max_scroll_y.max(1.0)).clamp(0.0, 1.0);
        let thumb_y = track_top + ratio * (track_h - thumb_h);
        el().pin(None, Some(thumb_y), Some(6.0), None)
            .size(3.5, thumb_h)
            .radius(2.0)
            .fill(srgb(255, 255, 255).alpha(0.30))
    });

    // 3. Ephemeral floating hang.live-style chat bubbles cleanly above bottom bar
    let bubbles_el = (live.local_bubble.is_some()
        || live.uma_bubble.is_some()
        || live.remote_bubble.is_some()
        || !live.chat_input.text.trim().is_empty())
    .then(|| {
        row()
            .key("live-ephemeral-bubbles")
            .pin(Some(14.0), None, Some(14.0), Some(54.0))
            .justify_between()
            .gap(12.0)
            .child(
                col()
                    .max_w(360.0)
                    .gap(4.0)
                    .children(live.remote_bubble.as_ref().map(|b| {
                        bubble_pill(&b.sender, &b.text, srgb(56, 189, 248))
                    }))
                    .children(live.uma_bubble.as_ref().map(|b| {
                        bubble_pill("Uma", &b.text, srgb(255, 158, 66))
                    })),
            )
            .child(
                row().max_w(360.0).justify_end().children(
                    if !live.chat_input.text.trim().is_empty() {
                        Some(bubble_pill(
                            &live.local_label,
                            &format!("{} …", live.chat_input.text.trim()),
                            t.sage,
                        ))
                    } else {
                        live.local_bubble
                            .as_ref()
                            .map(|b| bubble_pill(&b.sender, &b.text, t.sage))
                    },
                ),
            )
    });

    // 4. Status / error toast banner above controls
    let status_banner = (live.media_error.is_some() || live.decode_status.is_some()).then(|| {
        let is_err = live.media_error.is_some();
        let msg = live
            .media_error
            .as_deref()
            .or(live.decode_status.as_deref())
            .unwrap_or("");
        row()
            .key("live-status-banner")
            .pin(Some(14.0), None, Some(14.0), Some(52.0))
            .justify_center()
            .child(
                row()
                    .px(10.0)
                    .py(4.0)
                    .radius(8.0)
                    .fill(if is_err {
                        srgb(69, 10, 10).alpha(0.88)
                    } else {
                        srgb(12, 13, 18).alpha(0.86)
                    })
                    .border(
                        1.0,
                        if is_err {
                            srgb(248, 113, 113).alpha(0.42)
                        } else {
                            srgb(255, 158, 66).alpha(0.35)
                        },
                    )
                    .child(
                        text(msg.to_string())
                            .font(typo::badge())
                            .color(if is_err {
                                srgb(254, 202, 202)
                            } else {
                                srgb(253, 186, 116)
                            })
                            .truncate(),
                    ),
            )
    });

    // 5. Floating 3-zone bottom bar: [Media Icons] | [Ephemeral Chat] | [Room Controls]
    let media_bar = row()
        .key("live-media-bar")
        .shrink_by(0.0)
        .center_y()
        .gap(4.0)
        .px(6.0)
        .py(4.0)
        .radius(8.0)
        .fill(srgb(10, 11, 16).alpha(0.82))
        .border(1.0, srgb(255, 255, 255).alpha(0.10))
        .child(icon_button(
            t,
            "live-mic-btn",
            if live.mic_on { &ic::MIC } else { &ic::MIC_OFF },
            if live.mic_on {
                "Mute microphone"
            } else {
                "Enable microphone"
            },
            26.0,
            live.mic_on,
            false,
            |st: &mut WatchmanState| st.live_toggle_mic(),
        ))
        .child(icon_button(
            t,
            "live-cam-btn",
            &ic::CAMERA,
            if live.cam_on {
                "Turn off camera"
            } else {
                "Turn on camera"
            },
            26.0,
            live.cam_on,
            false,
            |st: &mut WatchmanState| st.live_toggle_camera(),
        ))
        .child(icon_button(
            t,
            "live-screen-btn",
            &ic::MONITOR,
            if live.screen_on {
                "Stop sharing screen"
            } else {
                "Share screen or window"
            },
            26.0,
            live.screen_on || live.screen_picker_open,
            false,
            |st: &mut WatchmanState| {
                st.live_toggle_screen_picker();
            },
        ))
        .children(live.cam_on.then(|| {
            icon_button(
                t,
                "live-cam-switch-btn",
                &ic::REFRESH_CW,
                "Choose camera",
                26.0,
                live.cam_picker_open,
                false,
                |st: &mut WatchmanState| {
                    st.live.cam_picker_open = !st.live.cam_picker_open;
                    if st.live.cam_picker_open {
                        st.live_refresh_cameras();
                    }
                },
            )
        }));

    let chat_bar = row()
        .grow(1.0)
        .max_w(260.0)
        .min_w(120.0)
        .center_y()
        .gap(4.0)
        .child(
            el().grow(1.0)
                .min_w(0.0)
                .on_key(|st: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter {
                        st.live_submit_stage_chat();
                        return true;
                    }
                    false
                })
                .child(glass_input(
                    t,
                    kit,
                    "live-stage-chat-in",
                    &live.chat_input,
                    "chat in live room…",
                    None,
                    |st: &mut WatchmanState| &mut st.live.chat_input,
                )),
        )
        .child(icon_button(
            t,
            "live-stage-chat-send",
            &ic::SEND,
            "Send live bubble",
            26.0,
            false,
            false,
            |st: &mut WatchmanState| st.live_submit_stage_chat(),
        ));

    let voice_mode_icon = match live.uma_voice_mode {
        UmaMeetingVoiceMode::Silent => &ic::BELL_OFF,
        UmaMeetingVoiceMode::OnDemand => &ic::SPARKLES,
        UmaMeetingVoiceMode::Talk => &ic::MESSAGE_SQUARE,
    };
    let room_bar = row()
        .shrink_by(0.0)
        .center_y()
        .gap(4.0)
        .px(6.0)
        .py(4.0)
        .radius(8.0)
        .fill(srgb(10, 11, 16).alpha(0.82))
        .border(1.0, srgb(255, 255, 255).alpha(0.10))
        .children((live.mode == WatchmanLiveMode::Uma).then(|| {
            icon_button(
                t,
                "live-uma-mode-btn",
                voice_mode_icon,
                match live.uma_voice_mode {
                    UmaMeetingVoiceMode::Silent => {
                        "Uma: Silent (Notes & STT only) — click to switch to Talk"
                    }
                    UmaMeetingVoiceMode::OnDemand => {
                        "Uma: On Demand (replies when asked) — click to switch to Silent"
                    }
                    UmaMeetingVoiceMode::Talk => {
                        "Uma: Talk (live 1:1 conversation) — click to switch to On Demand"
                    }
                },
                26.0,
                live.uma_voice_mode != UmaMeetingVoiceMode::Talk,
                false,
                |st: &mut WatchmanState| st.live_cycle_uma_voice_mode(),
            )
        }))
        .child(icon_button(
            t,
            "live-rec-btn",
            if live.recording {
                &ic::SQUARE
            } else {
                &ic::CIRCLE_DOT
            },
            if live.recording {
                "Stop recording & decode into Notes"
            } else {
                "Record meeting into Watchman Live folder"
            },
            26.0,
            live.recording,
            false,
            |st: &mut WatchmanState| st.live_toggle_recording(),
        ))
        .child(icon_button(
            t,
            "live-security-btn",
            if live.policy.password_protected {
                &ic::LOCK
            } else {
                &ic::SHIELD
            },
            "Room security & guest microphone moderation",
            26.0,
            live.security_panel_open
                || live.policy.password_protected
                || live.policy.audio_mode != watchman_engine::LiveRoomAudioMode::Open,
            false,
            |st: &mut WatchmanState| {
                st.live.security_panel_open = !st.live.security_panel_open;
            },
        ))
        .child(icon_button(
            t,
            "live-share-btn",
            if live.copied_link {
                &ic::CHECK
            } else {
                &ic::SHARE
            },
            if live.copied_link {
                "Share link copied!"
            } else {
                "Copy Watchman Live share link"
            },
            26.0,
            live.copied_link,
            false,
            |st: &mut WatchmanState| st.live_copy_share_link(),
        ))
        .child(icon_button(
            t,
            "live-fit-btn",
            &ic::SQUARE_PLUS,
            if live.fit_all {
                "Fit-All ON — click for standard layout"
            } else {
                "Fit all participants on screen"
            },
            26.0,
            live.fit_all,
            false,
            |st: &mut WatchmanState| st.live.fit_all = !st.live.fit_all,
        ))
        .child(icon_button(
            t,
            "live-expand-btn",
            if live.expanded {
                &ic::MINIMIZE2
            } else {
                &ic::MAXIMIZE2
            },
            if live.expanded {
                "Collapse live stage"
            } else {
                "Expand live stage"
            },
            26.0,
            live.expanded,
            false,
            |st: &mut WatchmanState| st.live.expanded = !st.live.expanded,
        ));

    let bottom_bar = row()
        .key("live-stage-bottombar")
        .pin(Some(10.0), None, Some(10.0), Some(8.0))
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(media_bar)
        .child(chat_bar)
        .child(room_bar);

    let stage_box = el()
        .key("watchman-live-stage")
        .w_full()
        .h(stage_h)
        .radius(12.0)
        .clip_rounded(12.0)
        .fill(srgb(6, 6, 8))
        .border(1.0, t.stroke_strong)
        .on_layout(|st: &mut WatchmanState, rect| {
            st.live_on_stage_layout(rect[2], rect[3]);
        })
        .child(
            el().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
                .child(hang_rainbow_bg(stage_w, stage_h, live.anim_secs)),
        )
        .child(tiles_layer)
        .children(scroll_thumb)
        .child(top_bar)
        .children(bubbles_el)
        .children(status_banner)
        .child(bottom_bar)
        .children(live.cam_picker_open.then(|| camera_picker_popover(s, t)))
        .children(live.security_panel_open.then(|| security_moderation_popover(s, t, kit)))
        .children(live.screen_picker_open.then(|| screen_picker_overlay(s, t)));

    el().w_full()
        .shrink_by(0.0)
        .px(14.0)
        .pt(10.0)
        .pb(4.0)
        .child(stage_box)
}

fn render_tile(
    s: &WatchmanState,
    t: &WatchmanTheme,
    tile: &LiveTile,
    uma_state: UmaBlobVisualState,
    is_dragged: bool,
) -> El {
    let accent = srgb(tile.accent_rgb[0], tile.accent_rgb[1], tile.accent_rgb[2]);
    let w = tile.w.max(60.0);
    let h = tile.h.max(60.0);
    let x = tile.x;
    let y = tile.y;

    if tile.kind == LiveTileKind::Uma {
        let caption = match uma_state {
            UmaBlobVisualState::Idle => "Uma · Ready",
            UmaBlobVisualState::Listening => "Uma · Listening",
            UmaBlobVisualState::Thinking => "Uma · Thinking…",
            UmaBlobVisualState::Speaking => "Uma · Speaking",
        };
        // Pure transparent liquid-glass WorkBlob with full rubber jelly vertex deformation!
        return el()
            .key(format!("live-tile-{}", tile.id))
            .absolute(x, y)
            .size(w, h)
            .child(uma_work_blob_canvas(
                w,
                h,
                s.live.anim_secs,
                tile.volume,
                uma_state,
                &tile.deform,
            ))
            .child(
                row()
                    .pin(Some(0.0), None, Some(0.0), Some(4.0))
                    .justify_center()
                    .child(
                        text(caption)
                            .font(typo::badge())
                            .color(srgb(255, 255, 255).alpha(0.80)),
                    ),
            );
    }

    // Apply elastic jelly squish/stretch to the video/avatar inner card in lockstep with the curved border!
    let jelly = tile.deform.is_active();
    let stretch_x = if jelly {
        (tile.deform.pull_x.abs() * 0.14 + tile.deform.zoom_deform * 14.0).clamp(-18.0, 26.0)
    } else {
        0.0
    };
    let stretch_y = if jelly {
        (tile.deform.pull_y.abs() * 0.14 + tile.deform.zoom_deform * 14.0).clamp(-18.0, 26.0)
    } else {
        0.0
    };
    let shift_x = if jelly {
        (tile.deform.pull_x * 0.12).clamp(-18.0, 18.0) - stretch_x * 0.5
    } else {
        0.0
    };
    let shift_y = if jelly {
        (tile.deform.pull_y * 0.12).clamp(-18.0, 18.0) - stretch_y * 0.5
    } else {
        0.0
    };
    let cw = (w + stretch_x).max(48.0);
    let ch = (h + stretch_y).max(48.0);

    let inner = match tile.kind {
        LiveTileKind::Local if s.live.cam_on && s.live.cam_has_frame => el()
            .w_full()
            .h_full()
            .radius(10.0)
            .clip_rounded(10.0)
            .pixels_fit(&s.live.cam_pixels, SurfaceFit::Fill),
        LiveTileKind::Screen if s.live.screen_on && s.live.screen_has_frame => el()
            .w_full()
            .h_full()
            .radius(10.0)
            .clip_rounded(10.0)
            .pixels_fit(&s.live.screen_pixels, SurfaceFit::Fill),
        _ => avatar_tile_body(
            &tile.label,
            accent,
            match tile.kind {
                LiveTileKind::Local => Some(if s.live.cam_on {
                    "Starting camera…"
                } else {
                    "Camera off"
                }),
                LiveTileKind::Screen => Some("Capturing screen…"),
                LiveTileKind::Peer => Some("Team room · share link to join live"),
                LiveTileKind::Uma => None,
            },
        ),
    };

    el()
        .key(format!("live-tile-{}", tile.id))
        .absolute(x, y)
        .size(w, h)
        .child(jelly_tile_chrome(
            w,
            h,
            tile.volume,
            accent,
            &tile.deform,
            s.live.anim_secs,
        ))
        .child(
            el().absolute(shift_x, shift_y)
                .size(cw, ch)
                .radius(10.0)
                .clip_rounded(10.0)
                .fill(srgb(15, 16, 22))
                .border(
                    if is_dragged { 2.0 } else { 1.0 },
                    accent.alpha(if is_dragged { 0.78 } else { 0.28 }),
                )
                .child(inner)
                .child(
                    row()
                        .pin(Some(8.0), None, None, Some(8.0))
                        .px(7.0)
                        .py(3.0)
                        .radius(6.0)
                        .fill(srgb(8, 9, 13).alpha(0.76))
                        .center_y()
                        .gap(5.0)
                        .child(el().size(6.0, 6.0).radius(3.0).fill(accent))
                        .child(
                            text(tile.label.clone())
                                .font(typo::badge())
                                .color(srgb(255, 255, 255).alpha(0.92))
                                .truncate(),
                        ),
                ),
        )
        .children((tile.kind == LiveTileKind::Local && !s.live.mic_on).then(|| {
            el().pin(None, Some(8.0), Some(8.0), None)
                .size(22.0, 22.0)
                .radius(6.0)
                .fill(srgb(12, 13, 18).alpha(0.80))
                .center()
                .child(glass_icon(t, &ic::MIC_OFF, 12.0, srgb(248, 113, 113)))
        }))
}

fn avatar_tile_body(label: &str, accent: rune::Color, subtitle: Option<&str>) -> El {
    let initials: String = label
        .trim()
        .chars()
        .take(2)
        .collect::<String>()
        .to_uppercase();
    let initials = if initials.is_empty() {
        "U".to_string()
    } else {
        initials
    };
    col()
        .w_full()
        .h_full()
        .center()
        .gap(8.0)
        .child(
            el().size(56.0, 56.0)
                .radius(12.0)
                .fill(accent.alpha(0.22))
                .border(1.5, accent.alpha(0.70))
                .center()
                .child(text(initials).font(typo::title()).color(accent)),
        )
        .children(subtitle.map(|sub| {
            text(sub.to_string())
                .font(typo::badge())
                .color(srgb(255, 255, 255).alpha(0.55))
        }))
}

fn bubble_pill(sender: &str, msg: &str, accent: rune::Color) -> El {
    row()
        .px(10.0)
        .py(5.0)
        .radius(8.0)
        .fill(srgb(8, 9, 14).alpha(0.82))
        .border(1.0, accent.alpha(0.32))
        .gap(6.0)
        .center_y()
        .child(text(sender.to_string()).font(typo::badge()).color(accent))
        .child(
            text(msg.to_string())
                .font(typo::small())
                .color(srgb(255, 255, 255).alpha(0.94))
                .truncate(),
        )
}

/// Modal overlay for Live Stage Recordings & Explain Deck (preserved 100% for quick-launch & Explain).
pub fn overlay(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let tabs = segmented_tray(
        t,
        vec![
            segment_button(
                t,
                "live-tab-stage",
                "Watchman Live Stage",
                s.phase7.live_tab == LiveOverlayTab::LiveStage,
                |st: &mut WatchmanState, _| st.phase7.live_tab = LiveOverlayTab::LiveStage,
            ),
            segment_button(
                t,
                "live-tab-explain",
                "Explain Deck",
                s.phase7.live_tab == LiveOverlayTab::ExplainDeck,
                |st: &mut WatchmanState, _| st.phase7.live_tab = LiveOverlayTab::ExplainDeck,
            ),
        ],
    );

    let content = match s.phase7.live_tab {
        LiveOverlayTab::LiveStage => {
            let recs = if s.phase7.recordings.is_empty() {
                glass_card(
                    t,
                    col().w_full().padding(14.0).child(
                        text("Launch the full inline Watchman Live stage (Camera, Screen/Window Share, Uma WorkBlob, Meeting Scribe & Notes) or capture a quick frame below.")
                            .font(typo::small())
                            .color(t.content_muted)
                            .wrap(),
                    ),
                )
            } else {
                settings_group(
                    t,
                    Some("Local Recordings Catalog"),
                    s.phase7
                        .recordings
                        .iter()
                        .take(10)
                        .map(|r| {
                            settings_row(
                                t,
                                r.title.clone(),
                                Some(r.path.as_str()),
                                badge(t, r.id.clone(), t.accent),
                            )
                        })
                        .collect(),
                )
            };
            col()
                .key("live-stage-body")
                .w_full()
                .gap(12.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            text("Watchman Live Stage & Recordings")
                                .font(typo::label())
                                .color(t.content),
                        )
                        .child(
                            row()
                                .center_y()
                                .gap(6.0)
                                .child(button(
                                    t,
                                    "live-open-inline-btn",
                                    "Open Uma Live",
                                    ButtonKind::Primary,
                                    ButtonSize::Sm,
                                    Some(&ic::VIDEO),
                                    None,
                                    None,
                                    |st: &mut WatchmanState| {
                                        st.phase7.live_modal_open = false;
                                        st.navigate(crate::state::Page::Chat);
                                        st.open_watchman_live(
                                            WatchmanLiveMode::Uma,
                                            "uma-personal".into(),
                                            "Uma Live".into(),
                                        );
                                    },
                                ))
                                .child(button(
                                    t,
                                    "live-capture-frame-btn",
                                    "Capture Frame",
                                    ButtonKind::Secondary,
                                    ButtonSize::Sm,
                                    Some(&ic::IMAGE),
                                    None,
                                    None,
                                    |st: &mut WatchmanState| st.capture_live_stage_frame(),
                                )),
                        ),
                )
                .children(s.phase7.last_live_frame.as_ref().map(|p| {
                    let preview = s.media_image(p).map(|img| {
                        el().size(280.0, 158.0)
                            .radius(6.0)
                            .clip_rounded(6.0)
                            .border(1.0, t.stroke)
                            .pixels_fit(img.pixels(), SurfaceFit::Fill)
                    });
                    col()
                        .gap(6.0)
                        .children(preview)
                        .child(
                            text(format!("Saved frame: {p}"))
                                .font(typo::mono())
                                .color(t.sage)
                                .wrap(),
                        )
                }))
                .child(recs)
        }
        LiveOverlayTab::ExplainDeck => {
            col()
                .key("explain-deck-body")
                .w_full()
                .gap(12.0)
                .child(glass_box(
                    t,
                    12.0,
                    col()
                        .w_full()
                        .padding(16.0)
                        .child(crate::pages::explain_deck::orchestrator_keynote_deck_view(
                            s,
                            t,
                        )),
                ))
        }
    };

    let footer = if s.phase7.live_tab == LiveOverlayTab::ExplainDeck {
        row()
            .w_full()
            .justify_between()
            .gap(8.0)
            .child(
                row()
                    .gap(8.0)
                    .child(button(
                        t,
                        "explain-prev-btn",
                        "Previous",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| {
                            st.phase7.explain_slide = st.phase7.explain_slide.saturating_sub(1);
                        },
                    ))
                    .child(button(
                        t,
                        "explain-next-btn",
                        "Next",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| {
                            let total = crate::pages::explain_deck::orchestrator_deck_len();
                            st.phase7.explain_slide = (st.phase7.explain_slide + 1) % total;
                        },
                    )),
            )
            .child(button(
                t,
                "live-modal-close",
                "Done",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.phase7.live_modal_open = false,
            ))
    } else {
        row().w_full().justify_end().child(button(
            t,
            "live-modal-close",
            "Done",
            ButtonKind::Primary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.phase7.live_modal_open = false,
        ))
    };

    glass_modal(
        "live-stage-modal",
        t,
        "Live Stage & Explain Deck",
        Some("Launch Watchman Live, capture frames, review local recordings, or step through Watchman's architecture."),
        620.0,
        col().w_full().gap(12.0).child(tabs).child(content),
        Some(footer),
        |st: &mut WatchmanState| st.phase7.live_modal_open = false,
    )
}
