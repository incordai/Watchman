//! Settings › Gestures (`SettingsGesturesPage.tsx` 1:1 pure-Rust GPU port).
//! Hand Gestures & Spatial Air-Menu controls, dwell hold-to-open timing (`450/650/900 ms`),
//! Test Air Menu launcher, 3-step workflow guide, Gesture Reference, and Companion Voice Commands.

#![forbid(unsafe_code)]

use rune::{El, col, row, text};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, segment_button, segmented_tray, settings_group,
    settings_row, toggle,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

const GESTURE_GUIDE: [(&str, &str, &str, &str); 5] = [
    (
        "Open Palm",
        "\"Open items\"",
        "Summon the transparent Air Menu over your screen",
        "Return to the main Air Menu ring",
    ),
    (
        "Closed Fist",
        "\"Minimize app\"",
        "Minimize Watchman onto the floating bar",
        "Dismiss the Air Menu cleanly",
    ),
    (
        "Point",
        "\"Option A / B / C\"",
        "Highlight any ring icon steadily to open its sub-menu",
        "Hold steadily for the configured dwell time to activate",
    ),
    (
        "Pinch & Drag",
        "\"Open <app>\"",
        "Drag any tile into the center Uma ring to launch directly",
        "Release inside the center ring to confirm",
    ),
    (
        "Thumbs Up",
        "\"Yes\" / \"Approve\"",
        "Confirm the active prompt or approval card",
        "Accept the focused item immediately",
    ),
];

const COMPANION_VOICE_COMMANDS: [(&str, &str); 10] = [
    ("\"Open items\" / \"Show menu\"", "Summon the transparent Air Menu over your screen (auto-minimizes Watchman onto the bar)"),
    ("\"Stop\" / \"Quiet\"", "Instantly interrupt Uma mid-speech so you never have to wait for a full explanation"),
    ("\"Go back\" / \"Back\" / \"Pass\"", "Step back to the previous app or return to the main Air Menu"),
    ("\"Close\" / \"Close app\" / \"Close <app>\"", "Close the active or named app (or blink windows when 2+ are open)"),
    ("\"Close gesture\" / \"Voice only\" / \"Turn on gestures\"", "Turn hand gestures OFF (voice-only mode, camera off) or back ON anytime"),
    ("\"Yes\" / \"No\" / \"Next\"", "Confirm the focused window or sub-menu item, or cycle focus to the next one"),
    ("\"Minimize\" / \"Minimize app\"", "Tuck Watchman onto the floating bar or minimize the last opened corner app"),
    ("\"Option A\" / \"Option B\" / \"Option C\"", "Pick a sub-menu item directly hands-free"),
    ("\"Brief me\" / \"Pass\" / \"Read\" / \"Draft\"", "Guided Voice Briefing across Projects, Emails, and live market/X pulse"),
    ("\"Four corners\" / \"Clear corners\"", "Open or clear all 4 corner dashboard windows by voice"),
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let dwell = s.phase7.gestures_dwell_ms;
    let dwell_tray = segmented_tray(
        t,
        vec![
            segment_button(
                t,
                "gestures-dwell-450",
                "450 ms",
                dwell == 450,
                |st: &mut WatchmanState, _| st.phase7.gestures_dwell_ms = 450,
            ),
            segment_button(
                t,
                "gestures-dwell-650",
                "650 ms",
                dwell == 650,
                |st: &mut WatchmanState, _| st.phase7.gestures_dwell_ms = 650,
            ),
            segment_button(
                t,
                "gestures-dwell-900",
                "900 ms",
                dwell == 900,
                |st: &mut WatchmanState, _| st.phase7.gestures_dwell_ms = 900,
            ),
        ],
    );

    let main_group = settings_group(
        t,
        Some("Hand Gestures & Spatial Air-Menu"),
        vec![
            settings_row(
                t,
                "Hand gestures",
                Some("Watches quietly in standby so raising an Open Palm summons the transparent Air Menu and a Closed Fist minimizes Watchman onto the bar. Turn off to keep the camera completely off — voice commands still open the Air Menu anytime."),
                toggle(
                    t,
                    "gestures-enabled-toggle",
                    "Hand gestures",
                    s.phase7.gestures_enabled,
                    |st: &mut WatchmanState, _| {
                        st.phase7.gestures_enabled = !st.phase7.gestures_enabled
                    },
                ),
            ),
            settings_row(
                t,
                "Point hold-to-open speed",
                Some("How long to aim at an Air Menu tile before it opens automatically without pinching or speaking."),
                dwell_tray,
            ),
            settings_row(
                t,
                "Spatial Air Menu",
                Some("Launch the transparent Air Menu overlay now to test hand & voice navigation."),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(badge(
                        t,
                        if s.phase7.gestures_enabled { "Ready · Local" } else { "Voice-only" },
                        if s.phase7.gestures_enabled { t.sage } else { t.content_muted },
                    ))
                    .child(button(
                        t,
                        "gestures-test-air-menu",
                        "Test Air Menu",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::SPARKLES),
                        None,
                        None,
                        |st: &mut WatchmanState| st.toggle_spatial_air_hud(),
                    )),
            ),
        ],
    );

    let gesture_rows: Vec<El> = GESTURE_GUIDE
        .iter()
        .map(|(name, voice, standby, menu)| {
            settings_row(
                t,
                *name,
                Some(&format!("Standby: {standby} · In Air Menu: {menu}")),
                badge(t, *voice, t.accent),
            )
        })
        .collect();
    let guide_group = settings_group(t, Some("Gesture Reference"), gesture_rows);

    let voice_rows: Vec<El> = COMPANION_VOICE_COMMANDS
        .iter()
        .map(|(phrase, action)| {
            row()
                .w_full()
                .px(14.0)
                .py(9.0)
                .center_y()
                .justify_between()
                .gap(12.0)
                .child(text(*phrase).font(typo::label()).color(t.content))
                .child(
                    text(*action)
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                )
        })
        .collect();
    let voice_group = settings_group(
        t,
        Some("Companion Voice Commands (work even with Hand Gestures OFF)"),
        voice_rows,
    );

    let _ = dim::RADIUS_CHIP;
    col()
        .key("settings-gestures-page")
        .w_full()
        .gap(14.0)
        .child(main_group)
        .child(guide_group)
        .child(voice_group)
}
