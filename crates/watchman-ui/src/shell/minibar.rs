//! Standalone Floating Transparent MiniBar Window (`MiniBar.tsx` + `BarVoice.tsx` exact port).
//! - Drag grip (6 dots, `.window_drag_only()`)
//! - Single Watchman turbine logo (`INCORD_MARK`) + `"WATCHMAN"` + active working/voice label
//! - Voice Mic icon (`Mic` / `MicOff`) + End Voice (`X`) right inside the bar (`BarVoiceControls`)
//! - When Voice Mode is ON and Air Menu is OFF, the exact 3D Expressive Uma Blob stands directly
//!   ON TOP of the floating glass bar (`BarVoiceBlob`); when Air Menu opens, the blob moves off
//!   the bar into the center of the Air Menu so there is only ever ONE 3D Blob on screen!

#![forbid(unsafe_code)]

use rune::{
    Color, ColorScheme, Cx, El, Icon, Key, KeyEvent, LoopSpec, ScrollSpec, SurfaceFit, Tx, col,
    el, icon, row, text,
};
use watchman_engine::{
    PET_ATLAS_COLS, PET_ATLAS_ROWS, PET_BAR_BUBBLE_PX, PET_BAR_JUMP_SHARE, PET_BASE_PX,
    pet_foot_px, pet_px, pet_width,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, button, edge_light_ring, glass_icon, status_dot,
    with_glass_surface_edge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::shell::blob_3d::{self, ExpressiveEmotion};
use crate::shell::notices;
use crate::state::WatchmanState;

pub const BAR_COMPACT_W: f32 = 322.0;
pub const BAR_AIR_W: f32 = 420.0;
pub const BAR_H: f32 = 44.0;
pub const BAR_BLOB_W: f32 = 180.0;
pub const BAR_BLOB_H: f32 = 148.0;

const BAR_PET_SPEED_PX: f32 = 70.0;
const BAR_PET_JUMP_MS: f32 = 500.0;
const BAR_PET_JUMP_GAP_MIN_MS: f32 = 3000.0;
const BAR_PET_JUMP_GAP_MAX_MS: f32 = 8000.0;
const BAR_PET_MAX_STEP_MS: f32 = 100.0;

fn bar_pet_next_rand(rng: &mut u64) -> f32 {
    let mut x = *rng;
    if x == 0 {
        x = 0x9e37_79b9_7f4a_7c15;
    }
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *rng = x;
    ((x >> 40) as f32) / ((1u64 << 24) as f32)
}

fn bar_pet_next_jump_gap(rng: &mut u64) -> f32 {
    BAR_PET_JUMP_GAP_MIN_MS
        + bar_pet_next_rand(rng) * (BAR_PET_JUMP_GAP_MAX_MS - BAR_PET_JUMP_GAP_MIN_MS)
}

/// Dedicated per-frame poll for the floating transparent MiniBar window (`SharedWindowSpec::poll`).
/// Keeps the MiniBar pet (`barPet.ts` 1:1 `stepBarPet`), spritesheet animation, notices/popups,
/// and Spatial Air Menu z-order running smoothly at 60 FPS EVEN when the main Watchman window is
/// hidden (`app.hide()` stops the main window's own poll loop).
pub fn poll(s: &mut WatchmanState, now: f64, tx: &mut Tx) -> bool {
    if !s.phase7.minibar_open {
        return false;
    }
    let mut dirty = false;
    if s.tick_notices_and_expiry(now) {
        dirty = true;
    }
    // 1:1 `MiniBar.tsx` `ResizeObserver` -> `fitBar`: whenever popups/cards arrive, expand, or
    // clear while MiniBar is open, immediately grow/shrink the transparent window upward so the
    // full popup card is always visible (never clipped to the compact bar height!).
    let want_sz = s.minibar_target_size();
    if (want_sz.0 - s.phase7.last_minibar_size.0).abs() > 1.0
        || (want_sz.1 - s.phase7.last_minibar_size.1).abs() > 1.0
    {
        s.sync_minibar_window_geometry();
        dirty = true;
    }
    s.enforce_spatial_z_order(now);

    let media_ver = watchman_engine::remote_media_cache_version();
    if media_ver != s.notices_ui.remote_media_version {
        s.notices_ui.remote_media_version = media_ver;
        dirty = true;
    }
    let design_ver = watchman_engine::design_visuals_version();
    if design_ver != s.notices_ui.design_visuals_version {
        s.notices_ui.design_visuals_version = design_ver;
        dirty = true;
    }

    let voice_on = s.voice.hands_free || s.phase7.bar_voice_active;
    // Respect Settings › Chat › Extras › Pet on the minimized bar alongside the bar's eye toggle.
    let pet_live =
        s.agent_sec.chat_prefs.minibar_pet && s.phase7.bar_pet_visible && !voice_on && !s.phase7.air_menu_open;
    if pet_live {
        s.ensure_pet_sprites_loaded();
        let dt_ms = if s.phase7.bar_pet_last_secs > 0.0 {
            ((now - s.phase7.bar_pet_last_secs) * 1000.0).clamp(0.0, BAR_PET_MAX_STEP_MS as f64)
                as f32
        } else {
            16.0
        };
        s.phase7.bar_pet_last_secs = now;

        let height = pet_px(PET_BASE_PX, &s.app_ui.pet_size);
        let pet_w = pet_width(height);
        let end_gap = 4.0_f32;
        let track_w = BAR_COMPACT_W.max(pet_w + end_gap * 2.0);
        let usable_track = (track_w - pet_w - end_gap * 2.0).max(0.0);

        let active_cards = s.active_owner_cards();
        let attention = !s.notices.is_empty() || !active_cards.is_empty();
        let busy_sessions = s
            .sessions
            .iter()
            .filter(|sess| !s.ws.archived_session_ids.contains(&sess.id) && sess.busy)
            .count();
        let running = !attention && busy_sessions == 0 && !s.uma.busy;

        // Exact `barPet.ts::stepBarPet`
        if !running {
            s.phase7.bar_pet_along = s.phase7.bar_pet_along.clamp(0.0, usable_track);
            s.phase7.bar_pet_jumping_ms = None;
        } else {
            let dir = if s.phase7.bar_pet_facing < 0 { -1.0 } else { 1.0 };
            let mut next = s.phase7.bar_pet_along + dir * BAR_PET_SPEED_PX * (dt_ms / 1000.0);
            let mut facing = if s.phase7.bar_pet_facing < 0 { -1 } else { 1 };
            if next >= usable_track {
                next = usable_track;
                facing = -1;
            } else if next <= 0.0 {
                next = 0.0;
                facing = 1;
            }
            s.phase7.bar_pet_along = next;
            s.phase7.bar_pet_facing = facing;

            if let Some(elapsed) = s.phase7.bar_pet_jumping_ms {
                let updated = elapsed + dt_ms;
                if updated >= BAR_PET_JUMP_MS {
                    s.phase7.bar_pet_jumping_ms = None;
                    s.phase7.bar_pet_next_jump_ms = bar_pet_next_jump_gap(&mut s.phase7.bar_pet_rng);
                } else {
                    s.phase7.bar_pet_jumping_ms = Some(updated);
                }
            } else {
                s.phase7.bar_pet_next_jump_ms -= dt_ms;
                if s.phase7.bar_pet_next_jump_ms <= 0.0 {
                    s.phase7.bar_pet_jumping_ms = Some(0.0);
                    s.phase7.bar_pet_next_jump_ms = 0.0;
                }
            }
        }

        s.app_ui.pet_anim_ms = (now * 1000.0) as u64;
        tx.request_poll();
        dirty = true;
    } else {
        s.phase7.bar_pet_last_secs = now;
        if voice_on || s.phase7.air_menu_open {
            s.thinking_anim_secs = now;
            tx.request_poll();
            dirty = true;
        }
    }

    dirty
}

pub fn on_key(s: &mut WatchmanState, ev: &KeyEvent, _tx: &mut Tx) -> bool {
    match &ev.key {
        Key::Escape if s.phase7.air_menu_open => {
            s.close_spatial_air_hud();
            true
        }
        Key::Escape if s.voice.hands_free || s.phase7.bar_voice_active => {
            s.end_minibar_voice();
            true
        }
        Key::Escape => {
            s.restore_from_floating_bar();
            true
        }
        _ => false,
    }
}

/// Renders the standalone floating Watchman MiniBar window with unclipped opaque popups.
/// Topic: minibar
pub fn standalone_view(s: &WatchmanState, cx: &mut Cx<WatchmanState>) -> El {
    let dark = match s.appearance {
        ColorScheme::System => cx.system_dark(),
        ColorScheme::Light => false,
        ColorScheme::Dark => true,
    };
    let t = WatchmanTheme::resolve(s.appearance_params(dark, cx.window_backdrop(), cx.env().scale));
    cx.help_look(t.help_look());

    let air_open = s.phase7.air_menu_open;
    let voice_on = s.voice.hands_free;
    let voice_muted = s.composer_voice.hands_free_muted;
    let voice_speaking = s.composer_voice.speaking || s.phase7.air_voice_speaking;
    let tts_speaking = watchman_engine::app::is_tts_speaking()
        || s.composer_voice.active_tts_scope.is_some()
        || s.phase7.air_tts_speaking;
    let bar_w = if air_open { BAR_AIR_W } else { BAR_COMPACT_W };

    let busy_sessions = s
        .sessions
        .iter()
        .filter(|sess| !s.ws.archived_session_ids.contains(&sess.id) && sess.busy)
        .count();
    let total_working = busy_sessions + usize::from(s.uma.busy);

    // Exact `barLabel` semantics from `MiniBar.tsx`: never shows project name!
    let status_label: Option<String> = if voice_on && voice_muted {
        Some("Muted".into())
    } else if (voice_on || air_open) && voice_speaking {
        Some("Listening…".into())
    } else if voice_on && !air_open {
        Some("Voice".into())
    } else if total_working > 0 {
        Some(format!("{total_working} working"))
    } else {
        None
    };

    let active_cards = s.active_owner_cards();
    let attention = !s.notices.is_empty() || !active_cards.is_empty();
    let kit = t.kit();

    // Exact `BarPopups.tsx` popups stacked cleanly ABOVE the floating MiniBar pill:
    // ALL active (non-set-aside) notifications in a bounded scroll stack + front pending
    // OwnerCard approval + "N more in Watchman" when extra approval cards are queued.
    let bar_card = active_cards
        .iter()
        .copied()
        .find(|c| !s.notices_ui.bar_set_aside_cards.contains(&c.token));
    let bar_notices: Vec<_> = s
        .notices
        .iter()
        .rev()
        .filter(|n| !s.notices_ui.bar_set_aside_notices.contains(&n.id))
        .collect();
    let hidden_cards = active_cards
        .len()
        .saturating_sub(usize::from(bar_card.is_some()));
    let popup_w = bar_w.max(408.0);
    let (_target_w, target_h) = s.minibar_target_size();
    let pet_enabled = s.agent_sec.chat_prefs.minibar_pet && s.phase7.bar_pet_visible;
    let base_chrome_h = if air_open {
        BAR_H + 12.0
    } else if voice_on {
        BAR_H + BAR_BLOB_H + 12.0
    } else if pet_enabled {
        let pet_h = pet_px(PET_BASE_PX, &s.app_ui.pet_size);
        let peak = (pet_h * PET_BAR_JUMP_SHARE).round();
        let foot = pet_foot_px(pet_h);
        BAR_H + (pet_h + peak + PET_BAR_BUBBLE_PX - foot).max(pet_h) + 12.0
    } else {
        BAR_H + 12.0
    };
    let max_popup_h = (target_h - base_chrome_h).max(0.0);
    let has_popups = bar_card.is_some() || !bar_notices.is_empty() || hidden_cards > 0;
    let bar_popups = has_popups.then(|| {
        let mut pcol = col()
            .key("minibar-popups")
            .w(popup_w)
            .max_w(popup_w)
            .max_h(max_popup_h)
            .scroll(ScrollSpec::default())
            .pt(4.0)
            .pb(8.0)
            .gap(6.0);
        if !bar_notices.is_empty() {
            let mut nlist = col()
                .key("minibar-notices-list")
                .w_full()
                .max_h(240.0)
                .scroll(ScrollSpec::default())
                .gap(6.0);
            for n in &bar_notices {
                nlist = nlist.child(notices::minibar_notice_card(n, &t, popup_w));
            }
            pcol = pcol.child(nlist);
        }
        if let Some(card) = bar_card {
            pcol = pcol.child(notices::decision_card_view(s, card, &t, &kit, popup_w, true));
        }
        if hidden_cards > 0 {
            pcol = pcol.child(
                row().w_full().justify_end().child(
                    el().radius(8.0)
                        .clip_rounded(8.0)
                        .fill(if t.dark {
                            t.window_bg.alpha(0.96)
                        } else {
                            t.window_bg.alpha(0.98)
                        })
                        .child(button(
                            &t,
                            "minibar-popups-more",
                            format!("{hidden_cards} more in Watchman"),
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            Some("Restore Watchman to see all pending approvals & notifications"),
                            |st: &mut WatchmanState| st.restore_from_floating_bar(),
                        )),
                ),
            );
        }
        pcol
    });
    let busy = total_working > 0 || ((voice_on || air_open) && (voice_speaking || tts_speaking));

    // Exact `.liquid-glass` transparent surface from `index.css` (30% base tint + white sheen,
    // ZERO permanent orange border — `.edge-light` glare runs ONLY on hover!)
    let bar_fill = if dark {
        Color::srgba_u8(16, 18, 26, 94)
    } else {
        Color::srgba_u8(255, 255, 255, 102)
    };

    // 1. Draggable 6-dot grip (`window_drag_only`, honors Settings › Chat › Extras › Drag handle on the bar).
    let grip = s.agent_sec.chat_prefs.minibar_grip.then(|| {
        el().key("minibar-drag-grip")
            .role("button")
            .label("Drag to move")
            .size(26.0, 32.0)
            .center()
            .window_drag_only()
            .child(glass_icon(&t, &ic::GRIP_VERTICAL, 14.0, t.content_faint))
    });

    // 2. Main clickable brand + status body — NO hover box (exact `MiniBar.tsx`, only icons hover!)
    // Exact `IncordMark` spinning turbine (`6s` at rest, `1.4s` when busy/talking) + `"WATCHMAN"` in `Zen Dots`!
    let spin_period = if busy { 1.4 } else { 6.0 };
    let spinning_logo = el()
        .key(if busy {
            "minibar-logo-spin-fast"
        } else {
            "minibar-logo-spin-idle"
        })
        .size(22.0, 22.0)
        .center()
        .looping(LoopSpec::rotation(spin_period).essential(true))
        .child(glass_icon(
            &t,
            &ic::INCORD_MARK,
            22.0,
            t.logo,
        ));

    let mut main_body = row()
        .key("minibar-restore-body")
        .role("button")
        .label("Open Watchman")
        .grow(1.0)
        .min_w(0.0)
        .h(34.0)
        .px(6.0)
        .center_y()
        .gap(8.0)
        .on_press(|st: &mut WatchmanState| st.restore_from_floating_bar())
        .child(spinning_logo)
        .child(text("WATCHMAN").font(typo::brand_bar()).color(t.content));

    if let Some(lbl) = status_label {
        main_body = main_body.child(
            text(lbl)
                .font(typo::small())
                .color(t.content_secondary)
                .truncate(),
        );
    }

    if attention {
        main_body = main_body.child(status_dot(t.accent, 7.0, None));
    }

    // 3. Right-side controls matching `MiniBar.tsx` + `BarVoice.tsx`:
    //    - Pet Eye (when voice mode isn't occupying the bar top edge)
    //    - Voice Mic button (`Mic` / `MicOff`) + End Voice (`X`) when voice mode is active
    //    - Air Menu toggle
    //    - Inline Air-HUD utility controls (`Pause/Play`, `Customize`, `Close`) when Air Menu is open
    let mut actions = row().center_y().gap(2.0);

    // Show the eye button only when Settings › Chat › Extras › Pet show/hide button on the bar is ON.
    if !voice_on && s.agent_sec.chat_prefs.minibar_pet_toggle && s.agent_sec.chat_prefs.minibar_pet {
        let pet_eye: &'static Icon = if s.phase7.bar_pet_visible {
            &ic::EYE
        } else {
            &ic::EYE_OFF
        };
        actions = actions.child(bar_icon_btn(
            &t,
            "minibar-pet-toggle",
            pet_eye,
            if s.phase7.bar_pet_visible {
                "Hide the pet"
            } else {
                "Show the pet"
            },
            s.phase7.bar_pet_visible,
            |st| {
                st.phase7.bar_pet_visible = !st.phase7.bar_pet_visible;
                st.sync_minibar_window_geometry();
            },
        ));
    }

    // Shared Hands-Free Voice toggle (`s.toggle_composer_hands_free()`)
    let mic_icon: &'static Icon = if voice_on && voice_muted {
        &ic::MIC_OFF
    } else {
        &ic::MIC
    };
    let mic_label = if !voice_on {
        "Start hands-free voice mode"
    } else if voice_muted {
        "Voice mode muted (click to turn off)"
    } else {
        "Turn off hands-free voice mode"
    };
    actions = actions.child(bar_icon_btn(
        &t,
        "minibar-mic-toggle",
        mic_icon,
        mic_label,
        voice_on && !voice_muted,
        |st| {
            st.toggle_composer_hands_free();
            st.phase7.bar_voice_active = st.voice.hands_free;
            st.phase7.bar_voice_muted = st.composer_voice.hands_free_muted;
            if st.voice.hands_free && !st.composer_voice.hands_free_muted {
                st.start_spatial_voice_listener();
            } else if !st.phase7.air_menu_open {
                st.stop_spatial_voice_listener();
            }
            st.sync_minibar_window_geometry();
        },
    ));

    if voice_on && !air_open {
        actions = actions
            .child(bar_icon_btn(
                &t,
                "minibar-mic-mute",
                if voice_muted { &ic::MIC_OFF } else { &ic::WAVES },
                if voice_muted {
                    "Unmute microphone"
                } else {
                    "Mute microphone"
                },
                voice_muted,
                |st| {
                    st.toggle_hands_free_mute();
                    st.phase7.bar_voice_muted = st.composer_voice.hands_free_muted;
                },
            ))
            .child(bar_icon_btn(
                &t,
                "minibar-voice-end",
                &ic::CLOSE,
                "End voice mode",
                false,
                |st| st.end_minibar_voice(),
            ));
    }

    actions = actions.child(bar_icon_btn(
        &t,
        "minibar-air-toggle",
        &ic::SPARKLES,
        if air_open {
            "Close Spatial Air Menu"
        } else {
            "Open Spatial Air Menu"
        },
        air_open,
        |st| st.toggle_spatial_air_hud(),
    ));

    if air_open {
        let pause_icon: &'static Icon = if s.phase7.air_hud_paused {
            &ic::PLAY
        } else {
            &ic::PAUSE
        };
        actions = actions
            .child(el().mx(3.0).w(1.0).h(16.0).fill(t.stroke))
            .child(bar_icon_btn(
                &t,
                "minibar-air-pause",
                pause_icon,
                if s.phase7.air_hud_paused {
                    "Resume voice & Air Menu"
                } else {
                    "Pause voice & Air Menu"
                },
                s.phase7.air_hud_paused,
                |st| st.toggle_spatial_air_hud_pause(),
            ))
            .child(bar_icon_btn(
                &t,
                "minibar-air-customize",
                &ic::SLIDERS_HORIZONTAL,
                "Customize Air Menu apps",
                s.phase7.air_hud_customize_open,
                |st| {
                    st.phase7.air_hud_customize_open = !st.phase7.air_hud_customize_open;
                },
            ))
            .child(bar_icon_btn(
                &t,
                "minibar-air-close",
                &ic::CLOSE,
                "Close Air Menu",
                false,
                |st| st.close_spatial_air_hud(),
            ));
    }

    let bar = with_glass_surface_edge(
        row()
            .key(if air_open {
                "minibar-floating-card-air"
            } else {
                "minibar-floating-card"
            })
            .hover_group()
            .size(bar_w, BAR_H)
            .pl(4.0)
            .pr(8.0)
            .center_y()
            .gap(4.0)
            .fill(bar_fill)
            .gradient(
                if dark {
                    Color::WHITE.alpha(0.11)
                } else {
                    Color::WHITE.alpha(0.36)
                },
                Color::TRANSPARENT,
            )
            .children(grip)
            .child(main_body)
            .child(actions)
            .child(edge_light_ring(&t, dim::RADIUS_CARD)),
        &t,
        dim::RADIUS_CARD,
        true,
    );

    // Standing directly ON TOP of the bar when Voice Mode is ON and Air Menu is OFF
    // (`ExpressiveBlobAvatar.tsx`: silent/idle = Expressive Half-Human `morph = 0.0`;
    // active talking / listening / working = smoothly morphs to living 3D Spiky Blob Orb `morph = 1.0`!).
    let standing_blob = (voice_on && !air_open).then(|| {
        let active_talking_or_working = voice_speaking || tts_speaking || total_working > 0;
        let target_morph = if active_talking_or_working && !voice_muted {
            1.0
        } else {
            0.0
        };
        let emotion = if voice_muted {
            ExpressiveEmotion::Deflated
        } else if tts_speaking {
            ExpressiveEmotion::Warm
        } else if voice_speaking {
            ExpressiveEmotion::Listening
        } else if total_working > 0 {
            ExpressiveEmotion::Delighted
        } else {
            ExpressiveEmotion::Calm
        };
        // Unclipped transparent canvas standing directly on the MiniBar top edge — zero box frame!
        el().key("minibar-voice-blob-wrap")
            .on_press(|st: &mut WatchmanState| {
                if st.phase7.air_tts_speaking {
                    st.stop_spatial_tts();
                }
            })
            .child(blob_3d::blob_3d_slot_rect(
                "minibar-blob-3d",
                BAR_BLOB_W,
                BAR_BLOB_H,
                target_morph,
                emotion,
                true,
            ))
    });

    // Animated MiniBar Pet (`BarPet.tsx` exact counterpart): stands along the top edge of the bar
    // whenever both Settings `minibar_pet` and `bar_pet_visible` are ON and Hands-Free Voice is OFF!
    let bar_pet = (pet_enabled && !voice_on && !air_open)
        .then(|| bar_pet_view(s, &t, bar_w, total_working, attention));

    // Transparent outer canvas pinned to the bottom so the bar stays anchored while popups,
    // the animated pet, and the 3D Blob grow cleanly upward above the bar's top edge!
    col()
        .key("minibar-window-root")
        .w_full()
        .h_full()
        .justify_end()
        .items_center()
        .pb(4.0)
        .children(bar_popups)
        .children(standing_blob)
        .children(bar_pet)
        .child(bar)
}

/// Animated pet strip standing on the floating MiniBar's top edge (`BarPet.tsx` + `barPet.ts` 1:1 port).
/// Uses the exact shared `PET_BASE_PX = 43` × `PET_SIZES` scale (Normal = 67 px, Large = 85 px,
/// Extra large = 103 px), with `foot = round(10 * height / 208)` so feet rest directly on the bar rim.
fn bar_pet_view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    bar_w: f32,
    total_working: usize,
    attention: bool,
) -> El {
    let anim_ms = s.app_ui.pet_anim_ms;
    let working = total_working > 0;
    let height = pet_px(PET_BASE_PX, &s.app_ui.pet_size);
    let pet_w = pet_width(height);
    let peak = (height * PET_BAR_JUMP_SHARE).round();
    let foot = pet_foot_px(height);
    let strip_h = (height + peak + PET_BAR_BUBBLE_PX - foot).max(height);
    let end_gap = 4.0_f32;
    let track_w = bar_w.max(pet_w + end_gap * 2.0);
    let usable_track = (track_w - pet_w - end_gap * 2.0).max(0.0);

    // Exact `barPet.ts` state driven live by `minibar::poll`:
    // - `attention`: stands in `waiting` pose (row 6, 6 frames @ 6 fps) with `"Needs you"` bubble
    // - `working`: acts out what the active session is doing (`Thinking` -> review row 8,
    //   `Typing` -> wave row 3, otherwise working row 7)
    // - otherwise: runs back and forth at `BAR_PET_SPEED_PX = 70 px/s`, jumping `500 ms` parabola
    //   up to `peak` on randomized `3..8 s` intervals (`barPetJumpY`)
    let running = !attention && !working;
    let active_doing: &str = s
        .sessions
        .iter()
        .find(|sess| !s.ws.archived_session_ids.contains(&sess.id) && sess.busy)
        .map(|sess| sess.active_activity.as_str())
        .unwrap_or("");
    let (along_x, facing_right, jump_y) = if running && usable_track > 1.0 {
        let along = s.phase7.bar_pet_along.clamp(0.0, usable_track);
        let right = s.phase7.bar_pet_facing >= 0;
        let jy = match s.phase7.bar_pet_jumping_ms {
            Some(elapsed) if elapsed > 0.0 && elapsed < BAR_PET_JUMP_MS => {
                let u = elapsed / BAR_PET_JUMP_MS;
                (4.0 * u * (1.0 - u) * peak).round()
            }
            _ => 0.0,
        };
        (end_gap + along, right, jy)
    } else {
        let clamped = if usable_track > 1.0 {
            end_gap + s.phase7.bar_pet_along.clamp(0.0, usable_track)
        } else {
            ((track_w - pet_w) * 0.5).max(end_gap)
        };
        (clamped, s.phase7.bar_pet_facing >= 0, 0.0)
    };

    let selected_id = s.app_ui.pet_id.as_str();
    let sheet = s
        .app_ui
        .pet_sheets
        .get(selected_id)
        .or_else(|| s.app_ui.pet_sheets.get(watchman_engine::BUILTIN_PET_ID));

    let (visual_w, visual_h, pet_visual) = if let Some(img) = sheet {
        let (row_idx, frames, fps) = if attention || active_doing.eq_ignore_ascii_case("Waiting for you") {
            (6usize, 6u64, 6u64) // waiting
        } else if working && active_doing.eq_ignore_ascii_case("Thinking") {
            (8usize, 6u64, 10u64) // thinking / review
        } else if working && active_doing.eq_ignore_ascii_case("Typing") {
            (3usize, 6u64, 8u64) // wave
        } else if working {
            (7usize, 6u64, 10u64) // working (spinning Watchwheel)
        } else if jump_y > 0.5 {
            (4usize, 5u64, 10u64) // jump
        } else if facing_right {
            (1usize, 8u64, 12u64) // runRight
        } else {
            (2usize, 8u64, 12u64) // runLeft
        };
        let col_idx = ((anim_ms * fps) / 1000) % frames;
        let sheet_w = pet_w * PET_ATLAS_COLS as f32;
        let sheet_h = height * PET_ATLAS_ROWS as f32;
        let ox = -(col_idx as f32) * pet_w;
        let oy = -(row_idx as f32) * height;
        let sprite = el()
            .size(pet_w, height)
            .clip_rounded(0.0)
            .child(
                el().size(sheet_w, sheet_h)
                    .absolute(ox, oy)
                    .pixels_fit(img.pixels(), SurfaceFit::Fill),
            );
        (pet_w, height, sprite)
    } else {
        // Fallback animated pixel mascot tile while spritesheet finishes decoding
        let blinking = !working && (anim_ms % 3_400) < 160;
        let tile_sz = (height * 0.52).clamp(32.0, 52.0).round();
        let seed = s
            .current_project()
            .map(|p| p.path.as_str())
            .unwrap_or("uma");
        let (_, rest_ic, talk_ic) = ic::resolve_project_mascot_pair(seed, None);
        let talk_phase = working && ((anim_ms / 230) % 2 == 1);
        let glyph = if talk_phase { talk_ic } else { rest_ic };
        let fg = if attention {
            t.accent
        } else if working {
            t.sage
        } else {
            t.content_secondary
        };
        let eye_h = if blinking { 1.0 } else { 3.0 };
        let eye_col = if attention { t.accent } else { t.content };
        let tile = el()
            .size(tile_sz, tile_sz)
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(if t.dark {
                Color::srgba_u8(20, 22, 30, 195)
            } else {
                Color::srgba_u8(255, 255, 255, 210)
            })
            .border(t.hair, if working { t.accent.alpha(0.45) } else { t.stroke })
            .center()
            .child(icon(glyph, (tile_sz * 0.56).round()).color(fg))
            .child(
                el().absolute(tile_sz * 0.30, tile_sz * 0.78)
                    .size(3.5, eye_h)
                    .radius(1.0)
                    .fill(eye_col.alpha(if blinking { 0.35 } else { 0.85 })),
            )
            .child(
                el().absolute(tile_sz * 0.58, tile_sz * 0.78)
                    .size(3.5, eye_h)
                    .radius(1.0)
                    .fill(eye_col.alpha(if blinking { 0.35 } else { 0.85 })),
            );
        (tile_sz, tile_sz, tile)
    };

    let x_pos = along_x.clamp(0.0, (track_w - visual_w).max(0.0));
    let y_pos = (strip_h - visual_h + foot - jump_y).clamp(0.0, strip_h);

    let bubble_text: Option<String> = if attention {
        Some("Needs you".into())
    } else if working {
        Some(if total_working == 1 {
            "Working…".into()
        } else {
            format!("{total_working} working")
        })
    } else {
        None
    };

    let bubble = bubble_text.map(|msg| {
        let bx = (x_pos + visual_w * 0.5 - 42.0).clamp(4.0, (track_w - 88.0).max(4.0));
        let by = (y_pos - PET_BAR_BUBBLE_PX).max(0.0);
        el().absolute(bx, by)
            .px(6.0)
            .py(2.0)
            .radius(dim::RADIUS_CHIP)
            .fill(Color::srgba_u8(0, 0, 0, 192))
            .child(
                text(msg)
                    .font(typo::badge())
                    .color(if attention { t.accent } else { Color::WHITE }),
            )
    });

    el().key("minibar-bar-pet")
        .size(track_w, strip_h)
        .child(el().absolute(x_pos, y_pos).child(pet_visual))
        .children(bubble)
}

fn bar_icon_btn(
    t: &WatchmanTheme,
    key: &'static str,
    icon: &'static Icon,
    label: &'static str,
    active: bool,
    on_press: fn(&mut WatchmanState),
) -> El {
    let bg = if active {
        t.accent.alpha(0.22)
    } else {
        Color::TRANSPARENT
    };
    let fg = if active {
        t.accent
    } else {
        t.content_secondary
    };
    let border = if active {
        t.accent.alpha(0.45)
    } else {
        Color::TRANSPARENT
    };
    el().key(key)
        .role("button")
        .label(label)
        .size(28.0, 28.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(bg)
        .border(1.0, border)
        .hover(if active {
            t.accent.alpha(0.32)
        } else {
            t.card_hover_bg
        })
        .on_press(on_press)
        .child(glass_icon(t, icon, 14.0, fg))
}

#[cfg(test)]
mod minibar_prefs_tests {
    use super::standalone_view;
    use crate::state::WatchmanState;
    use rune::{Env, Runtime};

    /// Verifies MiniBar honors Chat › Extras preferences for drag grip, pet visibility, and eye toggle.
    /// Topic: tests
    #[test]
    fn standalone_view_honors_minibar_grip_pet_and_eye_toggle_prefs() {
        // When all three Chat › Extras MiniBar toggles are OFF, none of the widgets should mount.
        let mut off = WatchmanState::default();
        off.voice.hands_free = false;
        off.phase7.air_menu_open = false;
        off.phase7.bar_pet_visible = true;
        off.agent_sec.chat_prefs.minibar_grip = false;
        off.agent_sec.chat_prefs.minibar_pet = false;
        off.agent_sec.chat_prefs.minibar_pet_toggle = false;

        let mut rt_off = Runtime::new(off, standalone_view, (460.0, 240.0), Env::new(true, 1.0));
        rt_off.frame(0.0);
        assert!(rt_off.find("minibar-drag-grip").is_none());
        assert!(rt_off.find("minibar-pet-toggle").is_none());
        assert!(rt_off.find("minibar-bar-pet").is_none());

        // When all three are ON, grip, pet, and eye toggle all mount on the floating bar.
        let mut on = WatchmanState::default();
        on.voice.hands_free = false;
        on.phase7.air_menu_open = false;
        on.phase7.bar_pet_visible = true;
        on.agent_sec.chat_prefs.minibar_grip = true;
        on.agent_sec.chat_prefs.minibar_pet = true;
        on.agent_sec.chat_prefs.minibar_pet_toggle = true;

        let mut rt_on = Runtime::new(on, standalone_view, (460.0, 240.0), Env::new(true, 1.0));
        rt_on.frame(0.0);
        assert!(rt_on.find("minibar-drag-grip").is_some());
        assert!(rt_on.find("minibar-pet-toggle").is_some());
        assert!(rt_on.find("minibar-bar-pet").is_some());
    }
}
