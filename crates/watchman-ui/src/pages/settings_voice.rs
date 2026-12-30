//! Exact 1:1 pure-Rust GPU port of:
//! - `D:\Projects\watchman\src\features\voice\ui\VoicePage.tsx` (Voice-only — hand gestures excluded)
//! - `D:\Projects\watchman\src\features\voice\ui\TeachVoiceModal.tsx` (all 12 commands, 3 takes, personal phrases)
//! - `D:\Projects\watchman\src\features\voice\ui\WakeWordTrainerCard.tsx` (Rustpotter offline acoustic triggers: Wake word, Activity words, Incu shortcuts)
//! - `D:\Projects\watchman\src\features\voice\ui\VoiceAvatarSetting.tsx` (3D Expressive Uma vs VRoid, Size, Files, Clip sounds)

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{
    RustpotterPreset, TEACH_TAKES, TeachSessionState, TeachTakeStatus, VOICE_COMMAND_DEFS,
    incu_shortcut_presets, slugify_wake_name, voice_command_def, wake_word_preset,
    watchman_activity_presets,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, form_surface,
    glass_card, glass_divider, glass_icon, glass_input, glass_modal, segment_button,
    segmented_tray, settings_group, settings_row, settings_tabs, toggle,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::settings_agents::{find_label, select_dd};
use crate::state::{
    RUSTPOTTER_TARGET_SAMPLES, RustpotterTrainerTab, VoiceSettingsTab, WatchmanState,
};

const VOICE_TABS: [SettingsTabDef; 4] = [
    SettingsTabDef {
        id: "models",
        label: "Models",
        icon: &ic::MIC,
        description: Some("Google Realtime Voice, STT, TTS & Live (auto local fallback) plus on-device Incord voice models."),
    },
    SettingsTabDef {
        id: "dictation",
        label: "Dictation",
        icon: &ic::KEYBOARD,
        description: Some("How the microphone in the chat box behaves, Teach your voice, and Rustpotter Wake / Activity / Incu acoustic triggers."),
    },
    SettingsTabDef {
        id: "replies",
        label: "Replies",
        icon: &ic::BELL,
        description: Some("Hear the open conversation's replies with Gemini Cloud TTS or local Incord voice fallback."),
    },
    SettingsTabDef {
        id: "mode",
        label: "Mode",
        icon: &ic::USER,
        description: Some("3D Expressive Uma voice avatar size, sounds, and Spatial Air HUD."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tab = s.agent_sec.voice_tab;
    let active_id = match tab {
        VoiceSettingsTab::Models => "models",
        VoiceSettingsTab::Dictation => "dictation",
        VoiceSettingsTab::Replies => "replies",
        VoiceSettingsTab::Mode => "mode",
    };

    let tab_bar = settings_tabs(
        t,
        "voice-set",
        &VOICE_TABS,
        active_id,
        |st: &mut WatchmanState, id| {
            st.agents_full.open_dd = None;
            st.agent_sec.voice_tab = match id {
                "dictation" => VoiceSettingsTab::Dictation,
                "replies" => VoiceSettingsTab::Replies,
                "mode" => VoiceSettingsTab::Mode,
                _ => VoiceSettingsTab::Models,
            };
        },
    );

    let body = match tab {
        VoiceSettingsTab::Models => models_tab(s, t),
        VoiceSettingsTab::Dictation => dictation_tab(s, t, kit),
        VoiceSettingsTab::Replies => replies_tab(s, t, kit, overlays),
        VoiceSettingsTab::Mode => mode_tab(s, t, kit),
    };

    if s.voice_teach.teach_open {
        overlays.push(teach_voice_modal(s, t));
    }

    col()
        .key("settings-voice-page")
        .w_full()
        .gap(14.0)
        .child(tab_bar)
        .child(body)
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 1: MODELS
// ═══════════════════════════════════════════════════════════════════════════

fn google_voice_group(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let services = s
        .providers
        .snapshot
        .api_pool
        .as_ref()
        .map(|p| p.google_voice_services.as_slice())
        .unwrap_or(&[]);

    let mut rows = vec![settings_row(
        t,
        "Prefer Gemini Cloud TTS (with local fallback)",
        Some("Speaks replies with studio-quality Gemini Cloud TTS when a Gemini key is ready, and silently falls back to local Incord-TTS when quota hits or offline."),
        toggle(
            t,
            "voice-gemini-tts-sw",
            "Prefer Gemini Cloud TTS",
            s.agent_sec.prefer_gemini_tts,
            |st: &mut WatchmanState, _| {
                let next = !st.agent_sec.prefer_gemini_tts;
                st.toggle_gemini_tts_action(next);
            },
        ),
    )];

    if services.is_empty() {
        rows.push(settings_row(
            t,
            "Google Live / STT / TTS status",
            Some("Configured via Gemini API keys in Settings › Providers › Keys (local fallback active)."),
            badge(t, "Local fallback ready", t.content_faint),
        ));
    } else {
        for svc in services {
            let desc = format!(
                "{} · Free: {} · Fallback: {}",
                svc.use_case.as_deref().unwrap_or("Voice"),
                svc.free_limit,
                svc.fallback
            );
            let status_lbl = if svc.ready {
                format!(
                    "Ready ({} Gemini key{})",
                    svc.active_keys,
                    if svc.active_keys == 1 { "" } else { "s" }
                )
            } else {
                "Add Gemini key (Local fallback active)".into()
            };
            rows.push(settings_row(
                t,
                format!("{} ({})", svc.name, svc.model),
                Some(desc.as_str()),
                badge(t, status_lbl, if svc.ready { t.sage } else { t.content_faint }),
            ));
        }
    }

    rows.push(settings_row(
        t,
        "Live voice & streaming TTS probes",
        Some("Verify streaming TTS audio synthesis (/memory/tts/speak/stream) and Gemini Live session provisioning (/memory/agents/api-pool/gemini-live/session)."),
        row()
            .center_y()
            .gap(6.0)
            .child(button(
                t,
                "voice-stream-tts-btn",
                "Test Streaming TTS",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::BELL),
                None,
                Some("POST /memory/tts/speak/stream"),
                |st: &mut WatchmanState| st.probe_streaming_tts_action(),
            ))
            .child(button(
                t,
                "voice-gemini-live-btn",
                "Test Gemini Live",
                ButtonKind::Ghost,
                ButtonSize::Xs,
                Some(&ic::MIC),
                None,
                Some("POST /memory/agents/api-pool/gemini-live/session"),
                |st: &mut WatchmanState| st.probe_gemini_live_session_action(),
            )),
    ));

    settings_group(t, Some("Google Realtime Voice, STT, TTS & Live (Auto Local Fallback)"), rows)
}

fn models_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let stt_lbl = match s.deep.stt_online {
        Some(true) => "Online",
        Some(false) => "Offline",
        None => "Not probed",
    };
    let tts_lbl = match s.deep.tts_online {
        Some(true) => "Online",
        Some(false) => "Offline",
        None => "Not probed",
    };

    // Exact 1:1 `VoicePage.tsx` Microphone readiness status row
    let speech_slot_ready = s
        .agent_sec
        .local_models
        .slots
        .iter()
        .any(|sl| sl.id == "speech" && sl.state.eq_ignore_ascii_case("ready"));
    let has_mic = !s.deep.microphones.is_empty();
    let mic_ready = (s.deep.stt_online == Some(true) || speech_slot_ready) && has_mic;
    let mic_badge_label = if mic_ready {
        "Ready"
    } else if s.deep.stt_online == Some(true) || speech_slot_ready {
        "No mic detected"
    } else if s.deep.stt_online == Some(false) {
        "Engine offline"
    } else {
        "Not checked"
    };
    let mic_readiness_desc = if mic_ready {
        format!(
            "Runs on this computer ({} microphone{} detected); nothing leaves the machine. The microphone in the chat box is ready for dictation.",
            s.deep.microphones.len(),
            if s.deep.microphones.len() == 1 { "" } else { "s" }
        )
    } else if s.deep.stt_online == Some(false) {
        "The microphone in the chat box is off until the Incord speech engine is online. Click Check readiness or start inmem.".into()
    } else if !has_mic {
        "No OS audio input microphone was detected yet. Connect a microphone and click Check readiness.".into()
    } else {
        "Click Check readiness to probe the local Incord speech engine and verify microphone capture.".into()
    };

    let mic_readiness_group = settings_group(
        t,
        Some("Microphone readiness"),
        vec![
            settings_row(
                t,
                "Microphone",
                Some(mic_readiness_desc.as_str()),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(badge(
                        t,
                        mic_badge_label,
                        if mic_ready { t.sage } else { t.accent },
                    ))
                    .child(button(
                        t,
                        "voice-mic-check-btn",
                        "Check readiness",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::REFRESH_CW),
                        None,
                        Some("Probe local STT/TTS engine and OS input microphones"),
                        |st: &mut WatchmanState| {
                            st.probe_voice_daemons_action();
                            st.refresh_local_models_settings();
                        },
                    )),
            ),
            settings_row(
                t,
                "Input microphones (cpal)",
                Some("Live OS audio capture devices plus 3-second local dictation test."),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(badge(
                        t,
                        format!("{} mic(s)", s.deep.microphones.len()),
                        if s.deep.microphones.is_empty() { t.content_faint } else { t.sage },
                    ))
                    .child(button(
                        t,
                        "voice-dictate-btn",
                        if s.deep.mic_recording { "Recording 3s…" } else { "Record 3s Dictation" },
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::MIC),
                        None,
                        None,
                        |st: &mut WatchmanState| st.dictate_from_live_mic_action(),
                    )),
            ),
        ],
    );

    let mut local_rows = vec![settings_row(
        t,
        "Local speech daemons (STT & TTS)",
        Some("GET /memory/stt/status & /memory/tts/status on inmem"),
        row()
            .center_y()
            .gap(8.0)
            .child(badge(t, format!("STT: {stt_lbl}"), if s.deep.stt_online == Some(true) { t.sage } else { t.content_faint }))
            .child(badge(t, format!("TTS: {tts_lbl}"), if s.deep.tts_online == Some(true) { t.sage } else { t.content_faint }))
            .child(button(t, "voice-probe-btn", "Probe Daemons", ButtonKind::Secondary, ButtonSize::Xs, Some(&ic::REFRESH_CW), None, None, |st: &mut WatchmanState| st.probe_voice_daemons_action())),
    )];

    for slot in &s.agent_sec.local_models.slots {
        let mut right = col().items_end().gap(4.0).child(badge(
            t,
            match slot.percent {
                Some(p) if slot.state == "downloading" => format!("Downloading {p}%"),
                _ => slot.state.clone(),
            },
            if slot.state == "ready" { t.sage } else { t.accent },
        ));
        if let Some(pct) = slot.percent {
            let fill_w = ((pct as f32 / 100.0).clamp(0.03, 1.0) * 120.0).round();
            right = right.child(
                el().w(120.0)
                    .h(4.0)
                    .radius(dim::RADIUS_BADGE)
                    .fill(t.tray_bg)
                    .child(el().w(fill_w).h(4.0).radius(dim::RADIUS_BADGE).fill(t.accent)),
            );
        }
        local_rows.push(settings_row(t, slot.name.clone(), Some(slot.detail.as_str()), right));
    }

    if let Some(ref txt) = s.deep.last_dictation {
        local_rows.push(settings_row(t, "Last dictation transcript", Some(txt.as_str()), badge(t, "Captured", t.accent)));
    }

    col()
        .key("voice-set-panel-models")
        .w_full()
        .gap(16.0)
        .child(mic_readiness_group)
        .child(google_voice_group(s, t))
        .child(settings_group(t, Some("Local on-device models (offline fallback)"), local_rows))
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 2: DICTATION (Dictation + Teach your voice + Rustpotter Wake/Activity/Incu)
// ═══════════════════════════════════════════════════════════════════════════

fn dictation_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let p = &s.agent_sec.voice_prefs;

    let dict_group = settings_group(
        t,
        Some("Dictation"),
        vec![
            settings_row(
                t,
                "Language",
                Some("What you will speak. System uses this computer's language."),
                segmented_tray(
                    t,
                    [("system", "System"), ("en", "English"), ("hi", "Hindi"), ("es", "Spanish"), ("auto", "Auto")]
                        .into_iter()
                        .map(|(v, lbl)| {
                            segment_button(t, format!("voice-lang-{v}"), lbl, p.language == v, move |st: &mut WatchmanState, _| {
                                st.agent_sec.voice_prefs.language = v.into();
                                st.persist_voice_prefs();
                            })
                        })
                        .collect(),
                ),
            ),
            settings_row(
                t,
                "Say \"send\" or \"go\" to send",
                Some("Saying \"send\", \"send it\", \"go\", \"go ahead\" or \"submit\" on its own after a pause sends the message."),
                toggle(t, "voice-spoken-send-sw", "Say send or go to send", p.spoken_send, |st: &mut WatchmanState, _| {
                    st.agent_sec.voice_prefs.spoken_send = !st.agent_sec.voice_prefs.spoken_send;
                    st.persist_voice_prefs();
                }),
            ),
            settings_row(
                t,
                "Hands-free: send after a pause",
                Some("Off: hands-free sends only when you say \"send\" or \"go\". On: also sends after you are quiet this long."),
                row()
                    .center_y()
                    .gap(8.0)
                    .children(p.auto_send.then(|| {
                        segmented_tray(
                            t,
                            [(1500u32, "1.5s"), (2000, "2s"), (3000, "3s"), (4000, "4s")]
                                .into_iter()
                                .map(|(ms, lbl)| {
                                    segment_button(t, format!("voice-pause-{ms}"), lbl, p.auto_send_ms == ms, move |st: &mut WatchmanState, _| {
                                        st.agent_sec.voice_prefs.auto_send_ms = ms;
                                        st.persist_voice_prefs();
                                    })
                                })
                                .collect(),
                        )
                    }))
                    .child(toggle(t, "voice-autosend-sw", "Hands-free sends after a pause", p.auto_send, |st: &mut WatchmanState, _| {
                        st.agent_sec.voice_prefs.auto_send = !st.agent_sec.voice_prefs.auto_send;
                        st.persist_voice_prefs();
                    })),
            ),
        ],
    );

    // Voice commands card (`Teach your voice` + `WakeWordTrainerCard` 1:1)
    let taught_count: usize = s
        .voice_teach
        .personal_phrases
        .values()
        .filter(|e| !e.phrases.is_empty() || e.checked)
        .count();

    let teach_row = settings_row(
        t,
        "Teach your voice",
        Some("If a command is not heard the way you say it, say it three times here. Watchman keeps the words it heard, on this device, as your own way to say it."),
        row()
            .center_y()
            .gap(8.0)
            .children((taught_count > 0).then(|| badge(t, format!("{taught_count} taught"), t.sage)))
            .child(button(
                t,
                "voice-teach-open-btn",
                "Teach…",
                ButtonKind::Primary,
                ButtonSize::Xs,
                Some(&ic::MIC),
                None,
                Some("Open Teach your voice modal (all 12 commands, 3 takes each)"),
                |st: &mut WatchmanState| st.open_teach_voice_modal_action(),
            )),
    );

    let trainer = rustpotter_trainer_card(s, t, kit);

    let voice_commands_card = settings_group(
        t,
        Some("Voice commands — Teach, Wake word, Activity words & Incu shortcuts"),
        vec![teach_row, trainer],
    );

    col()
        .key("voice-set-panel-dictation")
        .w_full()
        .gap(16.0)
        .child(dict_group)
        .child(voice_commands_card)
}

fn rustpotter_trainer_card(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let vt = &s.voice_teach;
    let total_trained = vt.rpw_status.models.len();
    let count_cat = |cat: &str| {
        vt.rpw_status
            .models
            .iter()
            .filter(|m| m.category.eq_ignore_ascii_case(cat))
            .count()
    };

    let wake_preset = wake_word_preset(&s.agent_sec.voice_prefs.wake_name);
    let activity_presets = watchman_activity_presets();
    let incu_presets = incu_shortcut_presets();
    let activity_total = activity_presets.len();
    let incu_total = incu_presets.len();

    let active_presets: Vec<RustpotterPreset> = match vt.trainer_tab {
        RustpotterTrainerTab::Wake => vec![wake_preset],
        RustpotterTrainerTab::ActivityWords => activity_presets,
        RustpotterTrainerTab::IncuShortcuts => incu_presets,
    };

    let header = row()
        .w_full()
        .items_start()
        .justify_between()
        .gap(12.0)
        .child(
            col()
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(4.0)
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(text("Offline acoustic triggers (Rustpotter)").font(typo::body_medium()).color(t.content))
                        .child(badge(
                            t,
                            if total_trained > 0 {
                                format!("{total_trained} trained · 0-STT fast path")
                            } else {
                                "Not trained yet".into()
                            },
                            if total_trained > 0 { t.sage } else { t.content_faint },
                        )),
                )
                .child(
                    text("Record any wake word, Watchman activity word, or fixed Incu desktop/web shortcut 3 times. Watchman matches your exact voice offline in Rust (<5 ms, 0 STT calls).")
                        .font(typo::small())
                        .color(t.content_muted)
                        .w_full()
                        .wrap(),
                ),
        )
        .child(button(
            t,
            "rpw-refresh-btn",
            "Refresh",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::REFRESH_CW),
            None,
            Some("Reload trained .rpw models from ~/.incord/wakewords"),
            |st: &mut WatchmanState| st.refresh_rustpotter_status_action(),
        ));

    // Exact 3 Rustpotter category tabs showing `trained/total`: Wake word | Activity words | Incu shortcuts
    let cat_tabs = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "rpw-tab-wake",
                    format!("Wake word ({}/1)", count_cat("wake")),
                    vt.trainer_tab == RustpotterTrainerTab::Wake,
                    |st: &mut WatchmanState, _| st.voice_teach.trainer_tab = RustpotterTrainerTab::Wake,
                ),
                segment_button(
                    t,
                    "rpw-tab-voice_cmd",
                    format!("Activity words ({}/{})", count_cat("voice_cmd"), activity_total),
                    vt.trainer_tab == RustpotterTrainerTab::ActivityWords,
                    |st: &mut WatchmanState, _| st.voice_teach.trainer_tab = RustpotterTrainerTab::ActivityWords,
                ),
                segment_button(
                    t,
                    "rpw-tab-incu_shortcut",
                    format!("Incu shortcuts ({}/{})", count_cat("incu_shortcut"), incu_total),
                    vt.trainer_tab == RustpotterTrainerTab::IncuShortcuts,
                    |st: &mut WatchmanState, _| st.voice_teach.trainer_tab = RustpotterTrainerTab::IncuShortcuts,
                ),
            ],
        ));

    let mut body = col()
        .key("rpw-trainer-card")
        .w_full()
        .px(14.0)
        .py(12.0)
        .gap(10.0)
        .child(header)
        .child(cat_tabs);

    // Optional wake assistant name bar when on Wake word tab
    if vt.trainer_tab == RustpotterTrainerTab::Wake {
        body = body.child(
            row()
                .key("rpw-wake-name-row")
                .w_full()
                .center_y()
                .gap(8.0)
                .child(text("Assistant name:").font(typo::small()).color(t.content_muted))
                .child(el().w(160.0).child(glass_input(
                    t,
                    kit,
                    "rpw-wake-name-in",
                    &vt.wake_name_input,
                    "Uma",
                    None,
                    |st: &mut WatchmanState| &mut st.voice_teach.wake_name_input,
                )))
                .child(button(
                    t,
                    "rpw-wake-name-save",
                    "Set Name",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    Some("Updates \"Hey <name>\" wake word"),
                    |st: &mut WatchmanState| st.save_wake_name_action(),
                )),
        );
    }

    // Active recording banner
    if let Some(ref target) = vt.rpw_active_target {
        body = body.child(
            row()
                .key("rpw-recording-banner")
                .w_full()
                .px(12.0)
                .py(8.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.accent.alpha(0.14))
                .border(t.hair, t.accent.alpha(0.45))
                .child(
                    text(format!(
                        "Listening — say \"{}\" naturally, pause a beat, then repeat ({}/{} captured).",
                        target.label, vt.rpw_captured_count, RUSTPOTTER_TARGET_SAMPLES
                    ))
                    .font(typo::small())
                    .color(t.content)
                    .grow(1.0)
                    .shrink()
                    .min_w(0.0)
                    .wrap(),
                )
                .child(button(
                    t,
                    "rpw-cancel-rec-btn",
                    "Cancel",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.stop_rustpotter_training_action(),
                )),
        );
    }

    // Scrollable preset list for selected category
    let mut list_col = col().w_full();
    for (idx, preset) in active_presets.into_iter().enumerate() {
        if idx > 0 {
            list_col = list_col.child(glass_divider(t));
        }
        let slug = slugify_wake_name(&preset.label);
        let trained = vt.rpw_status.models.iter().find(|m| m.slug == slug);
        let is_rec = vt
            .rpw_active_target
            .as_ref()
            .is_some_and(|a| a.id == preset.id);
        let preset_train = preset.clone();
        let slug_rm = slug.clone();
        let lbl_rm = preset.label.clone();

        let left = col()
            .grow(1.0)
            .shrink()
            .min_w(0.0)
            .gap(2.0)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .gap(6.0)
                    .child(
                        text(format!("\"{}\"", preset.label))
                            .font(typo::body_medium())
                            .color(t.content)
                            .min_w(0.0)
                            .shrink()
                            .truncate(),
                    )
                    .children(trained.is_some().then(|| badge(t, "Trained", t.sage))),
            )
            .child(
                text(preset.hint.clone())
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .min_w(0.0)
                    .truncate(),
            );

        let mut ctrls = row().shrink_by(0.0).center_y().gap(6.0);
        if trained.is_some() {
            ctrls = ctrls.child(button(
                t,
                format!("rpw-rm-{}", preset.id),
                "Remove",
                ButtonKind::Danger,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| {
                    st.delete_rustpotter_model_action(slug_rm.clone(), lbl_rm.clone());
                },
            ));
        }
        let train_label = if is_rec {
            format!("Recording {}/{}", vt.rpw_captured_count, RUSTPOTTER_TARGET_SAMPLES)
        } else if trained.is_some() {
            "Retrain".into()
        } else {
            format!("Train ({RUSTPOTTER_TARGET_SAMPLES}×)")
        };
        ctrls = ctrls.child(button(
            t,
            format!("rpw-train-{}", preset.id),
            train_label,
            if is_rec { ButtonKind::Primary } else { ButtonKind::Secondary },
            ButtonSize::Xs,
            Some(&ic::MIC),
            None,
            None,
            move |st: &mut WatchmanState| {
                if is_rec {
                    st.stop_rustpotter_training_action();
                } else {
                    st.start_rustpotter_training_action(preset_train.clone());
                }
            },
        ));

        list_col = list_col.child(
            row()
                .key(format!("rpw-row-{}", preset.id))
                .w_full()
                .min_w(0.0)
                .px(12.0)
                .py(8.0)
                .center_y()
                .gap(10.0)
                .child(left)
                .child(ctrls),
        );
    }

    body = body.child(
        el().key(format!("rpw-list-{}", vt.trainer_tab.id()))
            .w_full()
            .py(4.0)
            .radius(dim::RADIUS_CHIP)
            .fill(t.tray_bg)
            .border(t.hair, t.stroke)
            .child(list_col),
    );

    if let Some(ref msg) = vt.rpw_message {
        body = body.child(text(msg.clone()).font(typo::small()).color(t.sage).w_full().wrap());
    }
    if let Some(ref err) = vt.rpw_error {
        body = body.child(text(err.clone()).font(typo::small()).color(t.danger).w_full().wrap());
    }

    body
}

// ═══════════════════════════════════════════════════════════════════════════
// TEACH YOUR VOICE MODAL (`TeachVoiceModal.tsx` 1:1)
// ═══════════════════════════════════════════════════════════════════════════

fn teach_voice_modal(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let any_taught = s
        .voice_teach
        .personal_phrases
        .values()
        .any(|v| !v.phrases.is_empty() || v.checked);

    let (body, footer) = if let Some(ref sess) = s.voice_teach.teach_session {
        (
            teach_command_body(s, sess, t),
            row()
                .key("teach-cmd-footer")
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(button(
                    t,
                    "teach-skip-btn",
                    "Skip",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.teach_skip_take_action(),
                ))
                .child(button(
                    t,
                    "teach-cmd-done-btn",
                    "Done",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.back_from_teach_command_action(),
                )),
        )
    } else {
        (
            teach_command_list_body(s, t),
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(button(
                    t,
                    "teach-clear-all-btn",
                    if any_taught { "Clear all" } else { "Clear all (0)" },
                    ButtonKind::Ghost,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.clear_taught_command_action(None),
                ))
                .child(button(
                    t,
                    "teach-list-done-btn",
                    "Done",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.close_teach_voice_modal_action(),
                )),
        )
    };

    glass_modal(
        "voice-teach-modal",
        t,
        "Teach your voice",
        Some("Say a command three times so Watchman learns how you say it. Scroll up/down to browse all 12 commands."),
        540.0,
        body,
        Some(footer),
        |st: &mut WatchmanState| st.close_teach_voice_modal_action(),
    )
}

fn teach_command_list_body(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut list = col().w_full().min_w(0.0);
    for (idx, def) in VOICE_COMMAND_DEFS.iter().enumerate() {
        if idx > 0 {
            list = list.child(glass_divider(t));
        }
        let stored = s.voice_teach.personal_phrases.get(def.id);
        let phrases: Vec<&str> = stored
            .map(|e| e.phrases.iter().map(|p| p.phrase.as_str()).collect())
            .unwrap_or_default();
        let checked = stored.is_some_and(|e| e.checked);
        let status_txt = if !phrases.is_empty() {
            format!("Taught: {}", phrases.iter().map(|p| format!("\"{p}\"")).collect::<Vec<_>>().join(", "))
        } else if checked {
            "Works as is".into()
        } else {
            "Not taught".into()
        };

        let cmd_id = def.id;
        let cmd_clr = def.id;
        let mut actions = row().shrink_by(0.0).center_y().gap(6.0);
        if !phrases.is_empty() || checked {
            actions = actions.child(button(
                t,
                format!("teach-clr-{cmd_id}"),
                "Clear",
                ButtonKind::Ghost,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| st.clear_taught_command_action(Some(cmd_clr)),
            ));
        }
        actions = actions.child(button(
            t,
            format!("teach-pick-{cmd_id}"),
            "Teach",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::MIC),
            None,
            None,
            move |st: &mut WatchmanState| st.start_teach_command_action(cmd_id),
        ));

        list = list.child(
            row()
                .key(format!("teach-cmd-{cmd_id}"))
                .w_full()
                .min_w(0.0)
                .px(10.0)
                .py(7.0)
                .center_y()
                .gap(8.0)
                .child(
                    col()
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .gap(1.0)
                        .child(text(format!("\"{}\"", def.say)).font(typo::body_medium()).color(t.content).truncate())
                        .child(text(status_txt).font(typo::small()).color(t.content_muted).truncate()),
                )
                .child(actions),
        );
    }

    col()
        .key("teach-modal-list")
        .w_full()
        .min_w(0.0)
        .gap(10.0)
        .child(
            text("What you say is turned into text on this computer and kept as words only; no recording is saved.")
                .font(typo::small())
                .color(t.content_muted)
                .w_full()
                .min_w(0.0)
                .wrap(),
        )
        .child(
            col()
                .key("teach-cmd-scroll-box")
                .w_full()
                .min_w(0.0)
                .h(300.0)
                .scroll(ScrollSpec::default())
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .fill(t.tray_bg)
                .border(t.hair, t.stroke)
                .child(list),
        )
}

fn teach_command_body(s: &WatchmanState, sess: &TeachSessionState, t: &WatchmanTheme) -> El {
    let say = voice_command_def(&sess.command)
        .map(|d| d.say)
        .unwrap_or(sess.command.as_str());
    let active_idx = sess.active_take();
    let confirm_idx = sess.awaiting_confirm();
    let finished = sess.is_finished();
    let lvl = s.voice_teach.teach_mic_level.clamp(0.0, 1.0);

    let mut out = col()
        .key("teach-modal-recording")
        .w_full()
        .gap(12.0)
        .child(
            text(format!("Say \"{say}\" {TEACH_TAKES} times, one after another, as you would say it to the voice."))
                .font(typo::body())
                .color(t.content)
                .w_full()
                .wrap(),
        );

    if let Some(ref err) = s.voice_teach.teach_error {
        out = out.child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(text(err.clone()).font(typo::small()).color(t.danger).grow(1.0).shrink().min_w(0.0).wrap())
                .child(button(
                    t,
                    "teach-retry-mic-btn",
                    "Try again",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        st.voice_teach.teach_error = None;
                        st.ensure_teach_mic_synced();
                    },
                )),
        );
    }

    let mut takes_col = col().w_full().gap(8.0);
    for (i, take) in sess.takes.iter().enumerate() {
        let is_active = active_idx == Some(i) && s.voice_teach.teach_error.is_none();
        let settled = matches!(
            take.status,
            TeachTakeStatus::Good
                | TeachTakeStatus::Saved
                | TeachTakeStatus::Declined
                | TeachTakeStatus::Skipped
        );
        let (icon_glyph, icon_color) = match take.status {
            TeachTakeStatus::Good | TeachTakeStatus::Saved => (&ic::CHECK, t.sage),
            TeachTakeStatus::Retry | TeachTakeStatus::Declined => (&ic::X, t.danger),
            _ => (&ic::MIC, if is_active { t.danger } else { t.content_muted }),
        };

        let mut header_row = row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(glass_icon(t, icon_glyph, 14.0, icon_color))
            .child(
                text(if is_active {
                    format!("Take {} of {TEACH_TAKES} — Recording. Say it now.", i + 1)
                } else {
                    format!("Take {} of {TEACH_TAKES}", i + 1)
                })
                .font(typo::body_medium())
                .color(if is_active { t.content } else { t.content_secondary })
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .truncate(),
            );

        if is_active {
            let meter_w = (lvl * 64.0).clamp(3.0, 64.0);
            header_row = header_row.child(
                el().w(64.0)
                    .h(6.0)
                    .shrink_by(0.0)
                    .radius(dim::RADIUS_BADGE)
                    .fill(t.tray_bg)
                    .child(el().w(meter_w).h(6.0).radius(dim::RADIUS_BADGE).fill(t.danger)),
            );
        }
        if settled {
            header_row = header_row.child(button(
                t,
                format!("teach-redo-{i}"),
                "Redo",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| st.teach_redo_take_action(i),
            ));
        }

        let mut card_col = col()
            .w_full()
            .px(10.0)
            .py(8.0)
            .gap(4.0)
            .radius(dim::RADIUS_CHIP)
            .fill(t.tray_bg)
            .border(t.hair, t.stroke)
            .child(header_row);

        if !take.message.is_empty() {
            card_col = card_col.child(
                text(take.message.clone())
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .wrap(),
            );
        }
        takes_col = takes_col.child(card_col);
    }
    out = out.child(takes_col.key("teach-takes-col"));

    // Explicit safety confirm box for approve / deny
    if let Some(ci) = confirm_idx {
        let heard = sess.takes[ci].heard.clone();
        out = out.child(el().key("teach-confirm-box").w_full().child(glass_card(
            t,
            col()
                .w_full()
                .padding(12.0)
                .gap(8.0)
                .child(
                    text(format!(
                        "Let \"{heard}\" mean {}? It would answer an approval request when you say it, so keep it only if you say it on purpose.",
                        sess.command
                    ))
                    .font(typo::small())
                    .color(t.content)
                    .w_full()
                    .wrap(),
                )
                .child(
                    row()
                        .gap(8.0)
                        .child(button(
                            t,
                            "teach-confirm-yes",
                            "Yes, keep it",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            Some(&ic::CHECK),
                            None,
                            None,
                            |st: &mut WatchmanState| st.teach_answer_confirm_action(true),
                        ))
                        .child(button(
                            t,
                            "teach-confirm-no",
                            "No",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| st.teach_answer_confirm_action(false),
                        )),
                ),
        )));
    }

    if finished {
        let good = sess.good_takes();
        out = out.child(
            text(if good == 0 {
                "Nothing was kept. Pick it again to retry.".into()
            } else {
                format!("{good} of {TEACH_TAKES} takes understood or kept.")
            })
            .key("teach-finished-msg")
            .font(typo::small())
            .color(t.sage),
        );
    }

    out
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 3: REPLIES
// ═══════════════════════════════════════════════════════════════════════════

/// Renders Settings › Voice › Replies (read replies aloud, speaker source, voice picker, and sample).
/// Topic: voice settings ui
fn replies_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let p = &s.agent_sec.voice_prefs;
    let is_system = p.voice_source == "system";

    let voice_opts: Vec<DropdownOption> = if is_system {
        let mut o = vec![DropdownOption::simple("", "System voice")];
        for v in &s.general.system_voices {
            o.push(DropdownOption::simple(v.clone(), v.clone()));
        }
        o
    } else {
        let mut o = vec![DropdownOption::simple("", "Default (af_heart)")];
        for v in &s.general.engine_voices {
            o.push(DropdownOption::simple(v.clone(), v.clone()));
        }
        o
    };
    let cur_val = if is_system {
        p.system_voice.as_str()
    } else {
        p.engine_voice.as_str()
    };
    let voice_dd = select_dd(
        t,
        kit,
        overlays,
        "voice-reply-pick-dd",
        find_label(&voice_opts, cur_val, if is_system { "System voice" } else { "Default (af_heart)" }),
        cur_val,
        &voice_opts,
        s.agents_full.open_dd.as_deref() == Some("voice-reply-pick-dd"),
        move |st: &mut WatchmanState, v: String| {
            if st.agent_sec.voice_prefs.voice_source == "system" {
                st.agent_sec.voice_prefs.system_voice = v;
            } else {
                st.agent_sec.voice_prefs.engine_voice = v;
            }
            st.persist_voice_prefs();
        },
    );

    let replies_group = settings_group(
        t,
        Some("Replies"),
        vec![
            settings_row(
                t,
                "Read replies aloud",
                Some("Hands-free stops listening while a reply is read, then listens again. Press the microphone to interrupt."),
                toggle(t, "voice-read-aloud-sw", "Read replies aloud", p.read_aloud, |st: &mut WatchmanState, _| {
                    st.agent_sec.voice_prefs.read_aloud = !st.agent_sec.voice_prefs.read_aloud;
                    // Immediately stop active/queued reply speech when the user turns Read Aloud OFF.
                    if !st.agent_sec.voice_prefs.read_aloud && !st.voice.hands_free && !st.live.open {
                        watchman_engine::stop_speaking_now();
                        st.composer_voice.tts_queues.clear();
                        st.composer_voice.active_tts_scope = None;
                        st.composer_voice.active_tts_remaining.clear();
                    }
                    st.persist_voice_prefs();
                }),
            ),
            settings_row(
                t,
                "Speaker",
                Some("The Incord engine's own voice, or this computer's built-in voices."),
                segmented_tray(
                    t,
                    [("engine", "Incord voice"), ("system", "This computer's voices")]
                        .into_iter()
                        .map(|(v, lbl)| {
                            segment_button(t, format!("voice-src-{v}"), lbl, p.voice_source == v, move |st: &mut WatchmanState, _| {
                                st.agents_full.open_dd = None;
                                st.agent_sec.voice_prefs.voice_source = v.into();
                                st.persist_voice_prefs();
                            })
                        })
                        .collect(),
                ),
            ),
            settings_row(
                t,
                "Voice",
                Some("Choose a specific neural Incord voice or OS speech voice and click Try to audition it."),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(voice_dd)
                    .child(button(t, "voice-try-btn", "Try", ButtonKind::Primary, ButtonSize::Xs, Some(&ic::PLAY), None, None, |st: &mut WatchmanState| st.try_voice_reply_action())),
            ),
        ],
    );

    let custom_try = form_surface(
        t,
        Some("Sample phrase"),
        glass_input(t, kit, "voice-test-in", &s.agent_sec.voice_test_text, "This is how replies will sound. Do you want me to go on?", None, |st: &mut WatchmanState| &mut st.agent_sec.voice_test_text),
    );

    col()
        .key("voice-set-panel-replies")
        .w_full()
        .gap(16.0)
        .child(replies_group)
        .child(custom_try)
        .child(google_voice_group(s, t))
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 4: MODE (`VoiceAvatarSetting.tsx` 1:1)
// ═══════════════════════════════════════════════════════════════════════════

fn mode_tab(s: &WatchmanState, t: &WatchmanTheme, _kit: &Kit) -> El {
    let p = &s.agent_sec.voice_prefs;

    let avatar_rows = vec![
        settings_row(
            t,
            "Voice avatar",
            Some("Native wgpu 3D Expressive Uma — morphs smoothly between Half-Human when active and calm 3D Orb when silent."),
            badge(t, "3D Expressive Uma (Native GPU)", t.accent),
        ),
        settings_row(
            t,
            "Size",
            Some("How big the 3D Uma avatar stands in the voice panel and on the floating bar."),
            segmented_tray(
                t,
                [
                    ("small", "Small"),
                    ("medium", "Medium"),
                    ("large", "Large"),
                    ("extra-large", "Extra large"),
                ]
                .into_iter()
                .map(|(v, lbl)| {
                    segment_button(t, format!("voice-avsz-{v}"), lbl, p.avatar_size == v, move |st: &mut WatchmanState, _| {
                        st.agent_sec.voice_prefs.avatar_size = v.into();
                        st.persist_voice_prefs();
                    })
                })
                .collect(),
            ),
        ),
        settings_row(
            t,
            "Sounds with animations",
            Some("A short sound with each move, in the replies' voice. Never over a reply; still on while muted."),
            toggle(t, "voice-clip-snd-sw", "Sounds with animations", p.clip_sounds, |st: &mut WatchmanState, _| {
                st.agent_sec.voice_prefs.clip_sounds = !st.agent_sec.voice_prefs.clip_sounds;
                st.persist_voice_prefs();
            }),
        ),
    ];

    let out = col()
        .key("voice-set-panel-mode")
        .w_full()
        .gap(16.0)
        .child(el().key("voice-mode-core").w_full().child(settings_group(t, Some("Voice mode"), avatar_rows)));

    let hud_group = settings_group(
        t,
        Some("Voice Air Menu"),
        vec![settings_row(
            t,
            "Desktop Air HUD",
            Some("Voice-operated desktop orb and circular app launcher (sits behind other app windows)."),
            button(
                t,
                "voice-toggle-air-hud",
                if s.phase7.air_menu_open { "Hide Air Menu" } else { "Open Air Menu" },
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::SPARKLES),
                None,
                None,
                |st: &mut WatchmanState| st.toggle_spatial_air_hud(),
            ),
        )],
    );

    out.child(el().key("voice-mode-air-hud").w_full().child(hud_group))
}

#[cfg(test)]
mod voice_replies_tests {
    use crate::state::composer_voice::VoiceScope;
    use crate::state::{SettingsSection, VoiceSettingsTab, WatchmanState};
    use rune::{Env, Runtime};
    use std::collections::VecDeque;

    /// Verifies turning Read replies aloud OFF immediately clears queued reply speech.
    /// Topic: tests
    #[test]
    fn disabling_read_replies_aloud_clears_queued_tts() {
        let mut st = WatchmanState {
            settings_open: true,
            settings_section: SettingsSection::Voice,
            ..WatchmanState::default()
        };
        st.agent_sec.voice_tab = VoiceSettingsTab::Replies;
        st.agent_sec.voice_prefs.read_aloud = true;
        st.voice.hands_free = false;
        st.live.open = false;
        st.composer_voice
            .tts_queues
            .insert(VoiceScope::Chat, VecDeque::from([String::from("Queued reply")]));
        st.composer_voice.active_tts_scope = Some(VoiceScope::Chat);
        st.composer_voice.active_tts_remaining.push(String::from("Remaining sentence"));

        let mut rt = Runtime::new(st, crate::shell::view, (1100.0, 780.0), Env::new(true, 1.0));
        rt.frame(0.0);
        rt.click("voice-read-aloud-sw");
        rt.frame(0.016);

        assert!(!rt.state.agent_sec.voice_prefs.read_aloud);
        assert!(rt.state.composer_voice.tts_queues.is_empty());
        assert!(rt.state.composer_voice.active_tts_scope.is_none());
        assert!(rt.state.composer_voice.active_tts_remaining.is_empty());
    }
}
