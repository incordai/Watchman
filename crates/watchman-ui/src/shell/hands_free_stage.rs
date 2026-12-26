//! Hands-Free 3D Expressive Uma Blob floating overlay, 8-emotion state resolver, and compact
//! docked composer control strip (`VoiceMode.tsx` + `ExpressiveBlobAvatar.tsx` + `avatar.ts` 1:1).

#![forbid(unsafe_code)]

use rune::{Color, El, col, el, row, text};
use watchman_engine::app::{is_asking_question_text, is_tts_speaking};
use watchman_icons as ic;
use watchman_kit::glass_icon;
use watchman_theme::{WatchmanTheme, dim, typo};

use super::blob_3d::{self, ExpressiveEmotion};
use crate::state::{Page, VoiceScope, WatchmanState};

const PANEL_BASE_W: f32 = 210.0;
const PANEL_BASE_H: f32 = 300.0;
const PANEL_BLOB_BASE: f32 = 168.0;
const COMPACT_STAGE_W: f32 = 72.0;
const COMPACT_STAGE_H: f32 = 104.0;
const COMPACT_BLOB_SIZE: f32 = 60.0;
const SCROLLBAR_INSET: f32 = 28.0;
const MIN_STAGE_ROOM_H: f32 = 150.0;

fn hands_free_visible_on_surface(s: &WatchmanState) -> bool {
    if !s.voice.hands_free || s.composer_voice.hands_free_paused_by_nav {
        return false;
    }
    if !matches!(
        s.current_voice_surface(),
        VoiceScope::Chat | VoiceScope::Session(_)
    ) {
        return false;
    }
    if s.page == Page::Chat && s.live.open {
        return false;
    }
    if s.phase7.voice_stage_open {
        return false;
    }
    true
}

/// Resolves the live 3D Expressive Uma emotion matching `ExpressiveBlobAvatar.tsx:136-168`.
pub fn resolve_hands_free_emotion(s: &WatchmanState) -> ExpressiveEmotion {
    let cv = &s.composer_voice;
    let now = cv.clock_secs;
    let tts_speaking = is_tts_speaking() || cv.active_tts_scope.is_some();
    let busy = match s.current_voice_surface() {
        VoiceScope::Chat => s.uma.busy,
        VoiceScope::Session(_) => s.current_session().is_some_and(|sess| sess.busy),
        VoiceScope::Other => false,
    };

    // 1. Error or interrupted speech -> Startled
    if cv.hands_free_error.is_some()
        || (cv.hands_free_interrupted_until > 0.0 && now < cv.hands_free_interrupted_until)
    {
        return ExpressiveEmotion::Startled;
    }
    // 2. Slow work (>= 10s busy without speaking) -> Angry
    if busy
        && cv.hands_free_work_started_at > 0.0
        && (now - cv.hands_free_work_started_at) >= 10.0
        && !tts_speaking
    {
        return ExpressiveEmotion::Angry;
    }
    // 3. Dance mode -> Delighted
    if cv.hands_free_dancing {
        return ExpressiveEmotion::Delighted;
    }
    // 4. User actively speaking -> Listening
    if cv.speaking && !cv.hands_free_muted && !tts_speaking {
        return ExpressiveEmotion::Listening;
    }
    // 5. Uma asked a question recently or is speaking a question -> Curious
    if (cv.hands_free_asking_until > 0.0 && now < cv.hands_free_asking_until)
        || (tts_speaking && is_asking_question_text(&cv.last_spoken_reply))
    {
        return ExpressiveEmotion::Curious;
    }
    // 6. Uma speaking reply -> Delighted when task just finished (`done`), Warm otherwise
    let recently_done = !busy && cv.hands_free_done_until > 0.0 && now < cv.hands_free_done_until;
    if tts_speaking {
        return if recently_done {
            ExpressiveEmotion::Delighted
        } else {
            ExpressiveEmotion::Warm
        };
    }
    // 7. Actively working/thinking or just finished -> Delighted
    if busy || recently_done {
        return ExpressiveEmotion::Delighted;
    }
    // 7. Long idle (>= 90s) -> Deflated
    if cv.hands_free_last_activity_at > 0.0 && (now - cv.hands_free_last_activity_at) >= 90.0 {
        return ExpressiveEmotion::Deflated;
    }
    // 8. Default idle gently alternates Warm / Calm every 18 seconds
    if ((now / 18.0).floor() as i64).rem_euclid(2) == 0 {
        ExpressiveEmotion::Warm
    } else {
        ExpressiveEmotion::Calm
    }
}

/// Compact 28px docked control bar inside Chat & Session composer top-right (`hf-docked-bar`)
/// with 3 icon buttons: Mute/Unmute Mic, Minimise/Open 3D blob, and End voice mode.
pub fn docked_controls_pill(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    if !hands_free_visible_on_surface(s) {
        return None;
    }

    let muted = s.composer_voice.hands_free_muted;
    let minimized = s.composer_voice.hands_free_minimized;
    let stopped = s.composer_voice.voice_stopped;
    let red = Color::srgb_u8(239, 68, 68);

    let mic_tip = if muted {
        "Unmute microphone"
    } else if stopped {
        "Stopped: listening, nothing written (say “start”)"
    } else {
        "Mute microphone"
    };
    let mic_fill = if muted {
        t.content.alpha(0.06)
    } else if stopped {
        red.alpha(0.14)
    } else {
        t.accent
    };
    let mic_icon_color = if muted {
        t.content_muted
    } else if stopped {
        red
    } else {
        t.accent_fg
    };

    let mut mic_btn = el()
        .key("hf-btn-mic")
        .role("button")
        .label(mic_tip)
        .help(mic_tip)
        .size(22.0, 22.0)
        .shrink_by(0.0)
        .center()
        .radius(6.0)
        .clip_rounded(6.0)
        .fill(mic_fill)
        .hover(if muted {
            t.selection_subtle
        } else if stopped {
            red.alpha(0.22)
        } else {
            t.accent.alpha(0.86)
        })
        .press(t.selection)
        .on_press(|st: &mut WatchmanState| st.toggle_hands_free_mute())
        .child(glass_icon(
            t,
            if muted { &ic::MIC_OFF } else { &ic::MIC },
            12.5,
            mic_icon_color,
        ));
    if stopped && !muted {
        mic_btn = mic_btn
            .border(1.0, red.alpha(0.85))
            .child(el().absolute(15.0, 2.0).size(5.0, 5.0).radius(2.5).fill(red));
    }

    let min_tip = if minimized { "Open" } else { "Minimise" };
    let min_btn = el()
        .key("hf-btn-minimize")
        .role("button")
        .label(min_tip)
        .help(min_tip)
        .size(22.0, 22.0)
        .shrink_by(0.0)
        .center()
        .radius(6.0)
        .clip_rounded(6.0)
        .fill(Color::TRANSPARENT)
        .hover(t.selection_subtle)
        .press(t.selection)
        .on_press(|st: &mut WatchmanState| st.toggle_hands_free_minimized())
        .child(glass_icon(
            t,
            if minimized { &ic::MAXIMIZE2 } else { &ic::MINUS },
            12.0,
            t.content_muted,
        ));

    let end_btn = el()
        .key("hf-btn-end")
        .role("button")
        .label("End voice mode")
        .help("End voice mode")
        .size(22.0, 22.0)
        .shrink_by(0.0)
        .center()
        .radius(6.0)
        .clip_rounded(6.0)
        .fill(Color::TRANSPARENT)
        .hover(t.danger.alpha(0.16))
        .press(t.danger.alpha(0.26))
        .on_press(|st: &mut WatchmanState| st.toggle_composer_hands_free())
        .child(glass_icon(t, &ic::X, 12.0, t.content_muted));

    Some(
        row()
            .key("hf-docked-bar")
            .h(28.0)
            .px(4.0)
            .gap(2.0)
            .shrink_by(0.0)
            .center_y()
            .radius(8.0)
            .clip_rounded(8.0)
            .fill(t.content.alpha(0.04))
            .border(t.hair, t.content.alpha(0.12))
            .child(mic_btn)
            .child(min_btn)
            .child(end_btn),
    )
}

/// Floating 3D Expressive Uma Blob overlay standing flush on the top-right edge of the active
/// Chat or Session composer (`hf-blob-overlay`). Hidden automatically when navigating off-page.
pub fn floating_blob_overlay(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    if !hands_free_visible_on_surface(s) {
        return None;
    }

    let composer_rect = match s.page {
        Page::Chat => s.composer_voice.chat_composer_rect,
        Page::Workspace => s.composer_voice.session_composer_rect,
        _ => None,
    };

    if let Some([_, cy, _, _]) = composer_rect {
        let avail_h = (cy - 48.0).max(0.0);
        if avail_h < MIN_STAGE_ROOM_H {
            return None;
        }
    }

    let minimized = s.composer_voice.hands_free_minimized;
    // Exact `VoiceMode.tsx:66` + `VoiceStage.tsx:101-126`:
    // ExpressiveBlobAvatar renders in a 1:1 SQUARE (`size.blob x size.blob`) anchored bottom-center
    // inside `stage_w x stage_h` so horizontal FOV stays full-width and shoulders NEVER clip!
    let (stage_w, stage_h, blob_size, compact) = if minimized {
        (
            COMPACT_STAGE_W,
            COMPACT_STAGE_H,
            COMPACT_BLOB_SIZE,
            true,
        )
    } else {
        let size_scale = match s.agent_sec.voice_prefs.avatar_size.as_str() {
            "small" => 0.75,
            "medium" => 0.92,
            "large" => 1.08,
            "extra-large" => 1.2,
            _ => 0.92,
        };
        let raw_w = PANEL_BASE_W * size_scale;
        let raw_h = PANEL_BASE_H * size_scale;
        let raw_blob = PANEL_BLOB_BASE * size_scale;
        let clamp_scale = if let Some([_, cy, _, _]) = composer_rect {
            let room = (cy - 56.0).max(MIN_STAGE_ROOM_H);
            (room / raw_h).min(1.0)
        } else {
            1.0
        };
        let w = (raw_w * clamp_scale).round();
        let h = (raw_h * clamp_scale).round();
        let b = (raw_blob * clamp_scale).round().min(w).min(h);
        (w, h, b, false)
    };

    let emotion = resolve_hands_free_emotion(s);
    let tts_active = is_tts_speaking() || s.composer_voice.active_tts_scope.is_some();
    let busy = match s.current_voice_surface() {
        VoiceScope::Chat => s.uma.busy,
        VoiceScope::Session(_) => s.current_session().is_some_and(|sess| sess.busy),
        VoiceScope::Other => false,
    };
    let mic_active = s.composer_voice.speaking && !s.composer_voice.hands_free_muted;
    // Match Air Mode (`air_menu.rs`): morph cleanly into the round spiky 3D Blob Orb (`morph = 1.0`)
    // whenever active (speaking, listening, or working), with live audio-driven morph enabled!
    let target_morph = if tts_active || busy || mic_active {
        1.0
    } else {
        0.0
    };

    // Only make the blob clickable to interrupt while Uma is actually speaking (`tts_active`),
    // so the transparent `210x300` stage never blocks pointer clicks behind it while idle/listening!
    let mut blob_hit = col()
        .key("hf-blob-hit")
        .size(stage_w, stage_h)
        .items_center()
        .justify_end()
        .child(blob_3d::blob_3d_slot_rect(
            "hf-blob-3d",
            blob_size,
            blob_size,
            target_morph,
            emotion,
            compact,
        ));
    if tts_active {
        blob_hit = blob_hit
            .role("button")
            .label("Uma hands-free avatar")
            .help("Click to interrupt Uma")
            .on_press(|st: &mut WatchmanState| {
                if is_tts_speaking() || st.composer_voice.active_tts_scope.is_some() {
                    st.interrupt_hands_free_speech();
                }
            });
    }

    let notice_el = if !minimized
        && let Some(ref err) = s.composer_voice.hands_free_error
    {
        Some(
            el().key("hf-notice-error")
                .max_w(220.0)
                .px(8.0)
                .py(4.0)
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(t.window_bg.alpha(0.92))
                .border(t.hair, t.danger.alpha(0.55))
                .child(text(err.clone()).font(typo::badge()).color(t.danger).wrap()),
        )
    } else if s.composer_voice.voice_stopped && !s.composer_voice.hands_free_muted {
        Some(
            el().key("hf-notice-stopped")
                .max_w(220.0)
                .px(8.0)
                .py(4.0)
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(t.window_bg.alpha(0.92))
                .border(t.hair, t.stroke)
                .child(
                    text("Stopped: nothing is written. Say “start”")
                        .font(typo::badge())
                        .color(t.content_secondary)
                        .wrap(),
                ),
        )
    } else {
        None
    };

    let overlay_col = col()
        .key("hf-blob-overlay")
        .items_end()
        .gap(4.0)
        .child(blob_hit)
        .children(notice_el);

    // Pin bottom-right edge flush on the active composer box's top-right edge (`VoiceMode.tsx:86-91, 611`),
    // so expanding/minimizing always grows UPWARD from the composer top edge and never overlaps controls!
    let positioned = if let (Some([rx, ry, rw, _rh]), Some([win_w, win_h])) =
        (composer_rect, s.composer_voice.window_size)
        && rw > 40.0
        && ry > 40.0
        && win_w > 100.0
        && win_h > 100.0
    {
        let right = (win_w - (rx + rw) + SCROLLBAR_INSET).max(8.0);
        let bottom = (win_h - ry).max(48.0);
        overlay_col.pin(None, None, Some(right), Some(bottom))
    } else {
        overlay_col.pin(None, None, Some(48.0), Some(148.0))
    };

    Some(positioned)
}
