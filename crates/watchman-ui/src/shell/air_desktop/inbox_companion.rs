//! Right-column panels of the Watchman AI Desktop:
//! - **Inbox & Schedule** (`Mail | X | WhatsApp | Calendar | Appts | Drafts`)
//! - **AI Companion** (live 3D Uma Orb + animated voice waveform + Chat / Mic / History controls
//!   + `"Last: ..."` summary bar)

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, LineCap, ScrollSpec, Shape, canvas, col, el, row, text};
use watchman_icons as ic;
use watchman_kit::glass_icon;
use watchman_theme::{WatchmanTheme, typo};

use crate::shell::blob_3d::{self, ExpressiveEmotion};
use crate::state::WatchmanState;

use super::{AirDesktopPanel, AirPalette, air_panel_card};

pub fn inbox_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    pal: &AirPalette,
    slot_idx: usize,
    compact: bool,
) -> El {
    let tab = s.phase7.air_desktop.inbox_tab.min(5);
    let tabs: [(usize, &'static rune::Icon, &'static str); 6] = [
        (0, &ic::MAIL, "Mail"),
        (1, &ic::X_LOGO, "X"),
        (2, &ic::WHATSAPP, "WhatsApp"),
        (3, &ic::CALENDAR, "Calendar"),
        (4, &ic::CLOCK, "Appts"),
        (5, &ic::PEN_LINE, "Drafts"),
    ];

    let mut tab_bar = row()
        .w_full()
        .min_w(0.0)
        .px(3.0)
        .py(3.0)
        .radius(12.0)
        .fill(pal.inner_fill)
        .border(1.0, pal.inner_border)
        .gap(2.0);
    for (idx, glyph, lbl) in tabs {
        let on = idx == tab;
        tab_bar = tab_bar.child(
            el().key(format!("air-inbox-tab-{idx}"))
                .role("button")
                .label(lbl)
                .help(lbl)
                .grow(1.0)
                .min_w(0.0)
                .py(5.0)
                .center()
                .radius(11.0)
                .fill(if on { pal.pill_active } else { Color::TRANSPARENT })
                .hover(pal.pill_active)
                .on_press(move |st: &mut WatchmanState| st.phase7.air_desktop.inbox_tab = idx)
                .child(glass_icon(
                    t,
                    glyph,
                    13.5,
                    if on { pal.ink } else { pal.ink_muted },
                )),
        );
    }

    let entries: Vec<(&str, &str, &str, bool)> = match tab {
        1 => vec![
            ("@elena_p", "Shared the Q4 design deck thread", "9:42 AM", true),
            ("@watchman_ai", "Release v2.6 voice operator notes", "8:15 AM", false),
            ("@alex_c", "Mentioned you in #product-roadmap", "Yesterday", false),
        ],
        2 => vec![
            ("Design Sync", "Voice memo · Ready for desktop review?", "10:12 AM", true),
            ("Elena Park", "Can we push the 3pm check-in by 15m?", "9:05 AM", true),
            ("Family", "Dinner at 7:30 tonight", "Yesterday", false),
        ],
        3 => vec![
            ("Product Architecture Review", "Today · 11:00 AM – 11:45 AM", "In 36m", true),
            ("AI Operator Demo Prep", "Today · 2:30 PM – 3:00 PM", "2:30 PM", false),
            ("Weekly Sprint Retrospective", "Tomorrow · 10:00 AM", "Thu", false),
        ],
        4 => vec![
            ("Dr. Patel — Dental Checkup", "Confirmed · Main St Clinic", "Fri 4:00 PM", true),
            ("Advisor Portfolio Call", "Zoom · Link ready in calendar", "Mon 11:00 AM", false),
        ],
        5 => vec![
            ("Re: Quarterly plan & next steps", "Draft · To Elena Park — awaiting approval", "Edited 5m", true),
            ("X Post: Watchman Glass Desktop", "Draft · Scheduled thread (3 posts)", "Edited 1h", false),
            ("Release changelog v2.6", "Draft · Ready to review & send", "Yesterday", false),
        ],
        _ => vec![
            ("Elena Park", "Quarterly plan and next steps", "9:47 AM", true),
            ("WATCHMAN Updates", "New AI features are now available", "8:30 AM", false),
            ("Team", "Design review — v2.6", "Yesterday", false),
            ("Alex Chen", "Product timeline and resourcing", "Yesterday", false),
            ("System", "Your workspace was updated", "Mon", false),
        ],
    };

    let mut list = col().w_full().min_w(0.0).gap(4.0);
    for (idx, (sender, preview, time_lbl, unread)) in entries.into_iter().enumerate() {
        list = list.child(
            row()
                .key(format!("air-inbox-row-{tab}-{idx}"))
                .w_full()
                .min_w(0.0)
                .px(8.0)
                .py(7.0)
                .radius(12.0)
                .hover(pal.inner_fill)
                .center_y()
                .gap(8.0)
                .children(unread.then(|| {
                    el().size(5.0, 5.0)
                        .radius(2.5)
                        .fill(pal.ink)
                        .shrink_by(0.0)
                }))
                .children((!compact).then(|| {
                    el().size(28.0, 28.0)
                        .radius(12.0)
                        .fill(pal.pill_fill)
                        .border(1.0, pal.inner_border)
                        .center()
                        .shrink_by(0.0)
                        .child(glass_icon(t, &ic::USER_CIRCLE, 15.0, pal.ink_sub))
                }))
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(1.0)
                        .child(
                            row()
                                .w_full()
                                .min_w(0.0)
                                .justify_between()
                                .gap(6.0)
                                .child(
                                    text(sender)
                                        .font(typo::label())
                                        .color(pal.ink)
                                        .truncate()
                                        .grow(1.0)
                                        .min_w(0.0),
                                )
                                .child(
                                    text(time_lbl)
                                        .font(typo::badge())
                                        .color(pal.ink_muted),
                                ),
                        )
                        .child(
                            text(preview)
                                .font(typo::badge())
                                .color(pal.ink_muted)
                                .truncate(),
                        ),
                ),
        );
    }

    let body = col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .gap(8.0)
        .scroll(ScrollSpec::default())
        .child(tab_bar)
        .child(list);

    air_panel_card(
        s,
        t,
        pal,
        slot_idx,
        AirDesktopPanel::InboxSchedule,
        &ic::INBOX,
        None,
        None,
        body,
    )
}

pub fn companion_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    pal: &AirPalette,
    slot_idx: usize,
    compact: bool,
) -> El {
    let listening = s.phase7.air_desktop.voice_operator_listening && !s.phase7.air_hud_paused;
    let speaking = s.phase7.air_tts_speaking || s.phase7.air_voice_speaking;
    let orb_sz = if compact { 92.0 } else { 132.0 };

    let emotion = if !listening {
        ExpressiveEmotion::Calm
    } else if s.phase7.air_tts_speaking {
        ExpressiveEmotion::Warm
    } else {
        ExpressiveEmotion::Listening
    };

    let orb = el()
        .key("air-companion-orb-hit")
        .role("button")
        .label("Talk to Watchman AI Companion")
        .help("Click to trigger a spoken status briefing")
        .on_press(|st: &mut WatchmanState| st.run_spatial_voice_tour())
        .child(blob_3d::blob_3d_slot(
            "spatial-blob-3d",
            orb_sz,
            1.0,
            emotion,
            true,
        ));

    let wave_w = if compact { 126.0 } else { 196.0 };
    let waveform = voice_waveform_view(pal, s.thinking_anim_secs, listening || speaking, wave_w);

    let status_lbl = if s.phase7.air_tts_speaking {
        "Speaking…"
    } else if listening {
        "Listening"
    } else {
        "Paused"
    };

    let controls = row()
        .center_y()
        .gap(12.0)
        .child(round_btn(
            t,
            pal,
            "air-comp-chat",
            &ic::MESSAGE_SQUARE,
            "Focus Chat workspace",
            36.0,
            false,
            |st| {
                st.phase7.air_desktop.focus_panel(AirDesktopPanel::Workspace);
                st.phase7.air_desktop.workspace_tab = 1;
            },
        ))
        .child(round_btn(
            t,
            pal,
            "air-comp-mic",
            if listening { &ic::MIC } else { &ic::MIC_OFF },
            if listening {
                "Mute voice operator"
            } else {
                "Resume voice operator"
            },
            44.0,
            listening,
            |st| {
                st.phase7.air_desktop.voice_operator_listening =
                    !st.phase7.air_desktop.voice_operator_listening;
            },
        ))
        .child(round_btn(
            t,
            pal,
            "air-comp-history",
            &ic::ROTATE_CCW,
            "Voice history",
            36.0,
            false,
            |st| st.run_spatial_voice_tour(),
        ));

    let last_text = if !s.phase7.air_voice_last_transcript.trim().is_empty() {
        format!("Last: {}", s.phase7.air_voice_last_transcript.trim())
    } else {
        format!("Last: {}", s.phase7.air_desktop.last_companion_note)
    };

    let last_pill = row()
        .key("air-comp-last-pill")
        .w_full()
        .min_w(0.0)
        .px(10.0)
        .py(7.0)
        .radius(12.0)
        .fill(pal.inner_fill)
        .border(1.0, pal.inner_border)
        .center_y()
        .justify_between()
        .gap(6.0)
        .child(glass_icon(t, &ic::MESSAGE_SQUARE, 12.5, pal.ink_muted))
        .child(
            text(last_text)
                .font(typo::badge())
                .color(pal.ink_sub)
                .truncate()
                .grow(1.0)
                .min_w(0.0),
        )
        .child(glass_icon(t, &ic::CHEVRON_RIGHT, 12.0, pal.ink_muted));

    let body = col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .justify_between()
        .items_center()
        .gap(6.0)
        .child(orb)
        .child(
            col()
                .items_center()
                .gap(4.0)
                .child(waveform)
                .child(text(status_lbl).font(typo::small()).color(pal.ink_sub)),
        )
        .child(controls)
        .child(last_pill);

    air_panel_card(
        s,
        t,
        pal,
        slot_idx,
        AirDesktopPanel::AiCompanion,
        &ic::SPARKLES,
        None,
        None,
        body,
    )
}

fn voice_waveform_view(pal: &AirPalette, anim_secs: f64, active: bool, w: f32) -> El {
    let h = 24.0;
    let bars = 27usize;
    let step = w / bars as f32;
    let cy = h * 0.5;
    let mut shape = Shape::new();
    for i in 0..bars {
        let u = (i as f32 / (bars - 1) as f32) * 2.0 - 1.0;
        let env = (1.0 - u * u).max(0.12);
        let amp = if active {
            let w1 = ((anim_secs * 4.2 + i as f64 * 0.55).sin() * 0.5 + 0.5) as f32;
            let w2 = ((anim_secs * 6.8 - i as f64 * 0.37).cos() * 0.5 + 0.5) as f32;
            (0.20 + 0.80 * (w1 * 0.65 + w2 * 0.35)) * env
        } else {
            0.14 * env
        };
        let half = (amp * (h * 0.46)).max(1.5);
        let x = step * (i as f32 + 0.5);
        shape = shape.stroke_with(
            vec![[x, cy - half], [x, cy + half]],
            false,
            1.8,
            LineCap::Round,
            pal.ink.alpha(if active { 0.55 } else { 0.25 }),
        );
    }
    canvas(shape).size(w, h)
}

#[allow(clippy::too_many_arguments)]
fn round_btn(
    t: &WatchmanTheme,
    pal: &AirPalette,
    key: &'static str,
    glyph: &'static Icon,
    tip: &'static str,
    sz: f32,
    raised: bool,
    on_press: fn(&mut WatchmanState),
) -> El {
    el().key(key)
        .role("button")
        .label(tip)
        .help(tip)
        .size(sz, sz)
        .center()
        .radius(sz * 0.5)
        .fill(if raised {
            pal.pill_active
        } else {
            pal.pill_fill
        })
        .border(1.0, if raised { pal.card_border } else { pal.inner_border })
        .hover(pal.pill_active)
        .on_press(on_press)
        .child(glass_icon(
            t,
            glyph,
            if raised { 18.0 } else { 15.0 },
            if raised { pal.ink } else { pal.ink_sub },
        ))
}
