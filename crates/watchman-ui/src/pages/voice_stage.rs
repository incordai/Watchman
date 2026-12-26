//! Expressive Pure-Rust GPU Voice Avatar Stage (`VoiceStage.tsx` + `ExpressiveBlobAvatar.tsx`
//! + `VoiceWaves.tsx` port): organic morphing GPU blob, live audio spectrum bars, character
//!   selector (`Uma`/`Atlas`/`Nova`), and real `cpal` live mic dictation button.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use watchman_engine::VOICE_CHARACTERS;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_modal, segment_button, segmented_tray,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::shell::blob_3d::{self, ExpressiveEmotion};
use crate::state::WatchmanState;

const STAGE_W: f32 = 340.0;
const STAGE_H: f32 = 260.0;

pub fn overlay(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let active_char = VOICE_CHARACTERS
        .get(s.deep.selected_voice_char)
        .unwrap_or(&VOICE_CHARACTERS[0]);
    let recording = s.deep.mic_recording || s.voice.dictating;
    let emotion = if recording {
        ExpressiveEmotion::Listening
    } else if s.deep.selected_voice_char == 1 {
        ExpressiveEmotion::Curious
    } else if s.deep.selected_voice_char == 2 {
        ExpressiveEmotion::Delighted
    } else {
        ExpressiveEmotion::Calm
    };

    // Frameless open transparent stage (`VoiceStage.tsx`: "no frame ... just a transparent bar where it stands")
    // Idle/silent = Half-Human (`0.0`); actively talking/recording = morphs to 3D Spiky Blob Orb (`1.0`).
    let target_morph = if recording { 1.0 } else { 0.0 };
    let stage_box = el()
        .key("voice-avatar-stage-canvas")
        .size(STAGE_W, STAGE_H)
        .center()
        .child(blob_3d::blob_3d_slot_rect(
            "voice-stage-blob-3d",
            STAGE_W,
            STAGE_H,
            target_morph,
            emotion,
            false,
        ));

    let char_tabs = segmented_tray(
        t,
        VOICE_CHARACTERS
            .iter()
            .enumerate()
            .map(|(i, vc)| {
                segment_button(
                    t,
                    format!("vstage-char-{i}"),
                    vc.label,
                    s.deep.selected_voice_char == i,
                    move |st: &mut WatchmanState, _| {
                        st.deep.selected_voice_char = i;
                        st.phase7.voice_pulse_step = st.phase7.voice_pulse_step.wrapping_add(1);
                    },
                )
            })
            .collect(),
    );

    glass_modal(
        "voice-stage-modal",
        t,
        format!("Voice Stage · {}", active_char.label),
        Some(active_char.role),
        500.0,
        col()
            .w_full()
            .items_center()
            .gap(12.0)
            .child(char_tabs)
            .child(stage_box)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(badge(
                        t,
                        if recording { "Listening (Live Mic)" } else { "Ready" },
                        if recording { t.accent } else { t.sage },
                    ))
                    .child(
                        text(format!("{} OS mic(s) detected", s.deep.microphones.len()))
                            .font(typo::small())
                            .color(t.content_muted),
                    ),
            )
            .children(s.deep.last_dictation.as_ref().map(|txt| {
                text(format!("Last transcript: “{txt}”"))
                    .font(typo::body())
                    .color(t.content)
                    .w_full()
                    .wrap()
            })),
        Some(
            row()
                .w_full()
                .justify_between()
                .gap(8.0)
                .child(button(
                    t,
                    "vstage-dictate-btn",
                    if s.deep.mic_recording { "Recording 3s…" } else { "Record 3s & Transcribe" },
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::MIC),
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        st.phase7.voice_pulse_step = st.phase7.voice_pulse_step.wrapping_add(1);
                        st.dictate_from_live_mic_action();
                    },
                ))
                .child(button(
                    t,
                    "vstage-close-btn",
                    "Close",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.phase7.voice_stage_open = false,
                )),
        ),
        |st: &mut WatchmanState| st.phase7.voice_stage_open = false,
    )
}
