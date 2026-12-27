//! Phase 6 Deep Settings sections:
//! - Phones & Devices (pure-Rust GPU pairing matrix + LAN HTTP/WS URLs + device CRUD)
//! - Plugins (Claude plugins integrity verifier)
//! - Voice & Audio (STT/TTS status probe, wake-word tester, voice character catalog)
//! - Archive & Cloud Bundles (inverted index search, archive/restore, bundle export)
//! - Project Secrets (native cross-platform OS keychain CRUD)
//! - Profile Privacy Shield test bench

#![forbid(unsafe_code)]

use rune::{Color, El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::VOICE_CHARACTERS;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, form_surface, glass_card, glass_input, settings_group,
    settings_row, toggle,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

/// Pure-Rust ISO/IEC 18004 scannable QR pairing matrix rendered natively on GPU.
fn pairing_qr_canvas(payload: &str, t: &WatchmanTheme) -> El {
    crate::pages::settings_phones::qr_matrix_canvas_sized("phones-qr-canvas", payload, 148.0, t)
}

pub fn phones_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let pair = s
        .deep
        .phone_pair
        .clone()
        .unwrap_or_else(|| watchman_engine::build_lan_pairing_info(9185));
    let url_copy = pair.lan_url.clone();

    let qr_card = glass_card(
        t,
        row()
            .w_full()
            .padding(16.0)
            .center_y()
            .gap(16.0)
            .child(pairing_qr_canvas(&pair.ws_url, t))
            .child(
                col()
                    .grow(1.0)
                    .gap(6.0)
                    .child(text("LAN Phone & Mobile Pairing").font(typo::title()).color(t.content))
                    .child(
                        text(format!("HTTP RPC: {}", pair.lan_url))
                            .font(typo::mono())
                            .color(t.accent),
                    )
                    .child(
                        text(format!("WebSocket: {}", pair.ws_url))
                            .font(typo::mono())
                            .color(t.content_secondary),
                    )
                    .child(
                        row()
                            .gap(8.0)
                            .child(button(
                                t,
                                "phones-copy-lan",
                                "Copy LAN URL",
                                ButtonKind::Primary,
                                ButtonSize::Sm,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    let _ = watchman_engine::copy_to_clipboard(&url_copy);
                                    st.push_notice(
                                        watchman_kit::NoticeKind::Success,
                                        "Copied LAN URL",
                                        Some(url_copy.clone()),
                                        Some("phones"),
                                    );
                                },
                            ))
                            .child(button(
                                t,
                                "phones-refresh-qr",
                                "Regenerate",
                                ButtonKind::Secondary,
                                ButtonSize::Sm,
                                Some(&ic::REFRESH),
                                None,
                                None,
                                |st: &mut WatchmanState| st.refresh_settings_deep(),
                            )),
                    ),
            ),
    );

    col()
        .key("settings-deep-phones")
        .w_full()
        .gap(14.0)
        .child(qr_card)
        .child(super::settings_http::phones_runtime_view(s, t, kit))
}

pub fn plugins_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let list = if s.deep.claude_plugins.is_empty() {
        glass_card(
            t,
            col().w_full().padding(16.0).child(
                text("No installed Claude plugins found in ~/.claude/plugins/installed_plugins.json.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Installed Claude Plugins (SHA-256 Integrity)"),
            s.deep
                .claude_plugins
                .iter()
                .enumerate()
                .map(|(i, p)| {
                    let path = p.install_path.clone();
                    let hash = p.sha256_manifest.clone();
                    settings_row(
                        t,
                        format!("{} ({})", p.id, p.version),
                        Some(p.install_path.as_str()),
                        button(
                            t,
                            format!("plugin-verify-{i}"),
                            "Verify SHA-256",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::SHIELD),
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.verify_claude_plugin_action(path.clone(), hash.clone());
                            },
                        ),
                    )
                })
                .collect(),
        )
    };

    let banner = s.deep.plugin_verify_result.as_ref().map(|msg| {
        glass_card(
            t,
            col().w_full().padding(12.0).child(
                text(msg.clone())
                    .font(typo::mono())
                    .color(if msg.contains("MISMATCH") { t.danger } else { t.sage })
                    .wrap(),
            ),
        )
    });

    col()
        .key("settings-deep-plugins")
        .w_full()
        .gap(14.0)
        .child(
            row().w_full().justify_end().child(button(
                t,
                "plugins-reload-btn",
                "Scan Plugins",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::REFRESH),
                None,
                None,
                |st: &mut WatchmanState| st.refresh_settings_deep(),
            )),
        )
        .children(banner)
        .child(list)
}

pub fn voice_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let stt_lbl = match s.deep.stt_online {
        Some(true) => ("STT Online", t.sage),
        Some(false) => ("STT Offline", t.content_muted),
        None => ("Not probed", t.content_faint),
    };
    let tts_lbl = match s.deep.tts_online {
        Some(true) => ("TTS Online", t.sage),
        Some(false) => ("TTS Offline", t.content_muted),
        None => ("Not probed", t.content_faint),
    };

    let status_group = settings_group(
        t,
        Some("Local Speech & TTS HTTP Daemons"),
        vec![
            settings_row(
                t,
                "Speech-to-Text (STT) & Text-to-Speech (TTS)",
                Some("HTTP audio endpoints configured in app/audio.rs"),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(badge(t, stt_lbl.0, stt_lbl.1))
                    .child(badge(t, tts_lbl.0, tts_lbl.1))
                    .child(button(
                        t,
                        "voice-probe-btn",
                        "Probe Audio",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::MIC),
                        None,
                        None,
                        |st: &mut WatchmanState| st.probe_voice_daemons_action(),
                    )),
            ),
            settings_row(
                t,
                "Notification Voice Alerts",
                Some("Speak urgent workspace alerts aloud via TTS."),
                toggle(
                    t,
                    "voice-notify-sw",
                    "Voice alerts",
                    s.notify_voice,
                    |st: &mut WatchmanState, _| st.notify_voice = !st.notify_voice,
                ),
            ),
            settings_row(
                t,
                format!("OS Microphones ({} detected)", s.deep.microphones.len()),
                Some(
                    s.deep
                        .microphones
                        .iter()
                        .find(|m| m.is_default)
                        .or_else(|| s.deep.microphones.first())
                        .map(|m| m.name.as_str())
                        .unwrap_or("No default microphone reported by OS audio host"),
                ),
                row()
                    .gap(6.0)
                    .child(button(
                        t,
                        "voice-open-stage-btn",
                        "Voice Stage",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::SPARKLES),
                        None,
                        None,
                        |st: &mut WatchmanState| st.phase7.voice_stage_open = true,
                    ))
                    .child(button(
                        t,
                        "voice-mic-dictate-btn",
                        if s.deep.mic_recording { "Recording 3s…" } else { "Dictate 3s (Live Mic)" },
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

    let wake_card = form_surface(
        t,
        Some("Wake-Word Phrase Matcher Test"),
        row()
            .w_full()
            .gap(8.0)
            .child(
                el().grow(1.0).child(glass_input(
                    t,
                    kit,
                    "voice-wake-in",
                    &s.deep.wake_test_input,
                    "Type a phrase (e.g. Hey Watchman, open inbox)…",
                    Some(&ic::MIC),
                    |st: &mut WatchmanState| &mut st.deep.wake_test_input,
                )),
            )
            .child(button(
                t,
                "voice-wake-test-btn",
                "Test Wake Word",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.test_wake_phrase_action(),
            ))
            .children(s.deep.wake_test_matched.map(|m| {
                badge(
                    t,
                    if m { "Matched" } else { "No match" },
                    if m { t.sage } else { t.danger },
                )
            })),
    );

    let chars = settings_group(
        t,
        Some("Voice Characters"),
        VOICE_CHARACTERS
            .iter()
            .enumerate()
            .map(|(i, vc)| {
                let active = s.deep.selected_voice_char == i;
                settings_row(
                    t,
                    vc.label,
                    Some(vc.role),
                    button(
                        t,
                        format!("voice-char-{i}"),
                        if active { "Active" } else { "Select" },
                        if active {
                            ButtonKind::ActiveAccent
                        } else {
                            ButtonKind::Secondary
                        },
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| st.deep.selected_voice_char = i,
                    ),
                )
            })
            .collect(),
    );

    col()
        .key("settings-deep-voice")
        .w_full()
        .gap(14.0)
        .child(status_group)
        .child(wake_card)
        .child(chars)
}

pub fn archive_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let q = s.deep.archive_search.text.trim().to_ascii_lowercase();
    let entries: Vec<_> = s
        .deep
        .indexed_sessions
        .iter()
        .filter(|e| {
            q.is_empty()
                || e.title.to_ascii_lowercase().contains(&q)
                || e.id.to_ascii_lowercase().contains(&q)
                || e.project_path.to_ascii_lowercase().contains(&q)
        })
        .take(25)
        .collect();

    let bar = row()
        .w_full()
        .center_y()
        .gap(8.0)
        .child(
            el().grow(1.0).child(glass_input(
                t,
                kit,
                "archive-search-in",
                &s.deep.archive_search,
                "Search indexed & archived sessions…",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.deep.archive_search,
            )),
        )
        .child(button(
            t,
            "archive-export-bundle",
            "Export Bundle",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::ARCHIVE),
            None,
            None,
            |st: &mut WatchmanState| st.export_first_session_bundle_action(),
        ));

    let bundle_banner = s.deep.last_bundle_path.as_ref().map(|p| {
        glass_card(
            t,
            col().w_full().padding(12.0).child(
                text(format!("Last exported cloud bundle: {p}"))
                    .font(typo::mono())
                    .color(t.sage)
                    .wrap(),
            ),
        )
    });

    let list = if entries.is_empty() {
        glass_card(
            t,
            col().w_full().padding(16.0).child(
                text("No indexed sessions found in session-store-index.json yet.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Indexed & Archived Sessions"),
            entries
                .into_iter()
                .map(|e| {
                    let id = e.id.clone();
                    let next_arch = !e.archived;
                    settings_row(
                        t,
                        e.title.clone(),
                        Some(e.project_path.as_str()),
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(badge(
                                t,
                                if e.archived { "archived" } else { "active" },
                                if e.archived { t.content_muted } else { t.sage },
                            ))
                            .child(button(
                                t,
                                format!("archive-toggle-{}", e.id),
                                if e.archived { "Restore" } else { "Archive" },
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.toggle_session_archive_action(id.clone(), next_arch);
                                },
                            )),
                    )
                })
                .collect(),
        )
    };

    col()
        .key("settings-deep-archive")
        .w_full()
        .gap(14.0)
        .child(bar)
        .children(bundle_banner)
        .child(list)
}

pub fn project_secrets_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let backend = watchman_engine::active_keychain_backend();
    let add_form = col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(text("Native OS Keychain Project Secrets").font(typo::title()).color(t.content))
                .child(badge(t, backend, t.sage)),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(
                    el().w(220.0).child(glass_input(
                        t,
                        kit,
                        "psec-key-in",
                        &s.deep.secret_key_input,
                        "SECRET_KEY_NAME",
                        Some(&ic::KEY),
                        |st: &mut WatchmanState| &mut st.deep.secret_key_input,
                    )),
                )
                .child(
                    el().grow(1.0).child(glass_input(
                        t,
                        kit,
                        "psec-val-in",
                        &s.deep.secret_val_input,
                        "Secret value (stored encrypted in OS keychain, never logged)",
                        Some(&ic::LOCK),
                        |st: &mut WatchmanState| &mut st.deep.secret_val_input,
                    )),
                )
                .child(button(
                    t,
                    "psec-save-btn",
                    "Save Secret",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::PLUS),
                    None,
                    None,
                    |st: &mut WatchmanState| st.save_project_secret_action(),
                )),
        );

    let list = if s.deep.project_secrets.is_empty() {
        glass_card(
            t,
            col().w_full().padding(14.0).child(
                text("No project secrets stored in the OS keychain for the active workspace yet.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Stored Secret Keys (values masked)"),
            s.deep
                .project_secrets
                .iter()
                .map(|m| {
                    let k = m.key.clone();
                    settings_row(
                        t,
                        m.key.clone(),
                        Some(m.backend.as_str()),
                        button(
                            t,
                            format!("psec-del-{}", m.key),
                            "Delete",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            Some(&ic::TRASH2),
                            None,
                            None,
                            move |st: &mut WatchmanState| st.delete_project_secret_action(k.clone()),
                        ),
                    )
                })
                .collect(),
        )
    };

    col()
        .key("settings-deep-secrets")
        .w_full()
        .gap(14.0)
        .child(add_form)
        .child(list)
}

/// Renders the live Privacy Shield tokenize/detokenize tester card against local inmem HTTP.
/// Topic: privacy shield ui
pub fn privacy_shield_card(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    col()
        .key("settings-privacy-shield")
        .w_full()
        .gap(8.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(text("Privacy Shield Live Tester (inmem HTTP)").font(typo::label()).color(t.content))
                .child(toggle(
                    t,
                    "privacy-mask-emails-sw",
                    "Mask emails in UI",
                    s.mask_emails,
                    |st: &mut WatchmanState, _| st.toggle_privacy_mask(),
                )),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(
                    el().grow(1.0).child(glass_input(
                        t,
                        kit,
                        "privacy-sample-in",
                        &s.deep.privacy_sample_input,
                        "Sample text with email/phone/key to tokenize…",
                        Some(&ic::SHIELD),
                        |st: &mut WatchmanState| &mut st.deep.privacy_sample_input,
                    )),
                )
                .child(button(
                    t,
                    "privacy-tok-btn",
                    "Tokenize",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.run_privacy_tokenize_action(false),
                ))
                .child(button(
                    t,
                    "privacy-detok-btn",
                    "Detokenize",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.run_privacy_tokenize_action(true),
                )),
        )
        // Wrap tokenized preview output inside a vertical container so long tokens never clip.
        .children(s.deep.privacy_sample_output.as_ref().map(|out| {
            col().w_full()
                .min_w(0.0)
                .padding(10.0)
                .radius(dim::RADIUS_CHIP)
                .fill(Color::BLACK.alpha(0.18))
                .child(
                    text(out.clone())
                        .font(typo::mono())
                        .color(t.sage)
                        .w_full()
                        .min_w(0.0)
                        .shrink()
                        .wrap(),
                )
        }))
}
