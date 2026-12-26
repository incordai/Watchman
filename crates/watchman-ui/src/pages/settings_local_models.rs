//! Exact 1:1 pure-Rust GPU port of `D:\Projects\watchman\src\features\settings\ui\LocalModelsSettings.tsx`
//! and `localModels.ts`.
//! 3 compact left-aligned icon tabs:
//! - `Status` — `Restart needed` notice + `Restart the engine`, all 5 exact model groups
//!   (`Memory embedder and reranker`, `Mini LLM`, `Speech to text` with `Fast`/`Small`/`Both` switch
//!   & per-part GPU download progress bars, `Voice (text to speech)`, `Text recognition (OCR)`), plus `Replan Downloads`
//! - `Catalog` — Raw engine model slots with GPU download progress bars & live `POST /memory/llm/generate` bench
//! - `Storage` — Embedding mode (`On-device` / `Cloud API`) via `GET/POST /memory/settings/embed` & local model folder

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::LocalModelSlotRecord;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, form_surface, glass_card, glass_input,
    segment_button, segmented_tray, settings_group, settings_row, settings_tabs,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{LocalModelsTab, WatchmanState};

const LOCAL_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "status",
        label: "Status",
        icon: &ic::BRAIN,
        description: Some("Every model the Incord engine keeps on this computer, its state, sizes, and speech choice."),
    },
    SettingsTabDef {
        id: "catalog",
        label: "Catalog",
        icon: &ic::LAYERS,
        description: Some("All engine model slots and live local Mini-LLM generation test bench."),
    },
    SettingsTabDef {
        id: "storage",
        label: "Storage",
        icon: &ic::FOLDER_OPEN,
        description: Some("Local vs API embedding mode and Incord local data folder."),
    },
];

const PROJECT_WORDS_NOTE: &str = "The open project's own words (its name, documents' titles, roadmap terms) help only the Small model hear them; Fast does not take them.";

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let tab = s.agent_sec.local_tab;
    let active_id = match tab {
        LocalModelsTab::Status => "status",
        LocalModelsTab::Catalog => "catalog",
        LocalModelsTab::Storage => "storage",
    };

    let tab_row = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(settings_tabs(
            t,
            "local-set",
            &LOCAL_TABS,
            active_id,
            |st: &mut WatchmanState, id| {
                st.agent_sec.local_tab = match id {
                    "catalog" => LocalModelsTab::Catalog,
                    "storage" => LocalModelsTab::Storage,
                    _ => LocalModelsTab::Status,
                };
            },
        ))
        .child(button(
            t,
            "local-refresh-btn",
            "Refresh",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::REFRESH_CW),
            None,
            Some("Poll GET /memory/llm/status and GET /memory/models/status"),
            |st: &mut WatchmanState| st.refresh_local_models_settings(),
        ));

    let body = match tab {
        LocalModelsTab::Status => status_tab(s, t),
        LocalModelsTab::Catalog => catalog_tab(s, t, kit),
        LocalModelsTab::Storage => storage_tab(s, t),
    };

    col()
        .key("settings-local-models-page")
        .w_full()
        .gap(14.0)
        .child(tab_row)
        .child(body)
}

fn state_badge_and_bar(t: &WatchmanTheme, slot: Option<&LocalModelSlotRecord>) -> El {
    let Some(sl) = slot else {
        return badge(t, "Not reported yet", t.content_faint);
    };
    let (label, color) = match sl.state.as_str() {
        "ready" => ("Ready".to_string(), t.sage),
        "downloading" => (
            match sl.percent {
                Some(p) => format!("Downloading {p}%"),
                None => "Downloading".into(),
            },
            t.accent,
        ),
        "installing" => ("Downloaded, setting up".into(), t.accent),
        "queued" => ("Queued".into(), t.content_secondary),
        "low_disk" => ("Waiting for room".into(), t.accent),
        "failed" | "blocked" => (format!("Failed ({})", sl.state), t.danger),
        "none" => ("Not installed".into(), t.content_faint),
        other => (other.to_string(), t.content_faint),
    };

    let mut box_col = col()
        .items_end()
        .gap(4.0)
        .child(badge(t, label, color));

    if let Some(pct) = sl.percent {
        let fill_w = ((pct as f32 / 100.0).clamp(0.03, 1.0) * 140.0).round();
        box_col = box_col.child(
            el().w(140.0)
                .h(5.0)
                .radius(dim::RADIUS_BADGE)
                .fill(t.tray_bg)
                .child(
                    el().w(fill_w)
                        .h(5.0)
                        .radius(dim::RADIUS_BADGE)
                        .fill(t.accent),
                ),
        );
    }
    box_col
}

fn status_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let lm = &s.agent_sec.local_models;
    let find_slot = |id: &str| lm.slots.iter().find(|sl| sl.id == id);

    let mut out = col().key("local-set-panel-status").w_full().gap(14.0);

    // 1. Restart needed banner (matches `LocalModelsSettings.tsx` `restartLine`)
    if lm.restart_needed {
        out = out.child(settings_group(
            t,
            Some("Restart needed"),
            vec![settings_row(
                t,
                "Restart the engine to use newly fetched models",
                Some("A newly downloaded model pack waits for inmem to restart before it becomes active."),
                button(
                    t,
                    "local-restart-engine-btn",
                    "Restart the engine",
                    ButtonKind::Primary,
                    ButtonSize::Xs,
                    Some(&ic::REFRESH_CW),
                    None,
                    None,
                    |st: &mut WatchmanState| st.restart_local_engine_action(),
                ),
            )],
        ));
    }

    // 2. Speech to text (ONLY model with Fast / Small / Both switch per `localModels.ts`)
    let speech_val = s.agent_sec.local_speech_choice.as_str();
    let fast_slot = find_slot("speech");
    let small_slot = find_slot("speech-small");
    let mut speech_rows = vec![settings_row(
        t,
        "Version",
        Some(PROJECT_WORDS_NOTE),
        segmented_tray(
            t,
            [("fast", "Fast"), ("small", "Small"), ("both", "Both")]
                .into_iter()
                .map(|(v, lbl)| {
                    segment_button(
                        t,
                        format!("local-speech-{v}"),
                        lbl,
                        speech_val == v,
                        move |st: &mut WatchmanState, _| st.choose_local_speech_model_action(v),
                    )
                })
                .collect(),
        ),
    )];
    if speech_val == "fast" || speech_val == "both" || fast_slot.is_some() {
        let tip = fast_slot
            .map(|sl| sl.detail.as_str())
            .unwrap_or("Fast local speech-to-text pack.");
        speech_rows.push(settings_row(t, "Fast", Some(tip), state_badge_and_bar(t, fast_slot)));
    }
    if speech_val == "small" || speech_val == "both" || small_slot.is_some() {
        let tip = small_slot
            .map(|sl| sl.detail.as_str())
            .unwrap_or("Small high-accuracy speech-to-text pack (supports project vocabulary hints).");
        speech_rows.push(settings_row(t, "Small", Some(tip), state_badge_and_bar(t, small_slot)));
    }

    // 3. The 4 other canonical catalog groups (ship at q4 only)
    let search_slot = find_slot("search");
    let lang_slot = find_slot("language");
    let voice_slot = find_slot("voice");
    let ocr_slot = find_slot("text");

    let llm_label = if !lm.llm_status.is_empty() {
        format!("{} ({})", lm.llm_model, lm.llm_status)
    } else {
        s.host
            .local_llm_status
            .clone()
            .unwrap_or_else(|| "Offline".into())
    };

    let core_rows = vec![
        settings_row(
            t,
            "Memory embedder and reranker",
            Some(
                search_slot
                    .map(|sl| sl.detail.as_str())
                    .unwrap_or("Finds the memories and code that answer a question (q4)."),
            ),
            state_badge_and_bar(t, search_slot),
        ),
        settings_row(
            t,
            "Mini LLM (Haru)",
            Some(
                lang_slot
                    .map(|sl| sl.detail.as_str())
                    .unwrap_or("A small on-device language model for smart routing, titles, and offline jobs (q4)."),
            ),
            row()
                .center_y()
                .gap(8.0)
                .child(badge(t, llm_label, if lm.online { t.sage } else { t.content_faint }))
                .children((!lm.llm_device.is_empty()).then(|| badge(t, lm.llm_device.clone(), t.accent))),
        ),
        settings_row(
            t,
            "Voice (text to speech)",
            Some(
                voice_slot
                    .map(|sl| sl.detail.as_str())
                    .unwrap_or("Reads answers aloud locally on this computer."),
            ),
            state_badge_and_bar(t, voice_slot),
        ),
        settings_row(
            t,
            "Text recognition (OCR)",
            Some(
                ocr_slot
                    .map(|sl| sl.detail.as_str())
                    .unwrap_or("Reads the words in images and screenshots."),
            ),
            state_badge_and_bar(t, ocr_slot),
        ),
        settings_row(
            t,
            "Replan model downloads",
            Some("POST /memory/models/replan — asks inmem to re-read choices & fetch any missing packs."),
            button(
                t,
                "models-replan-btn",
                "Replan Downloads",
                ButtonKind::Primary,
                ButtonSize::Xs,
                Some(&ic::REFRESH_CW),
                None,
                None,
                |st: &mut WatchmanState| {
                    st.run_host_action("voice_replan");
                    st.refresh_local_models_settings();
                },
            ),
        ),
    ];

    out.child(settings_group(t, Some("Speech to text"), speech_rows))
        .child(settings_group(t, Some("On-device models (q4)"), core_rows))
}

fn catalog_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let lm = &s.agent_sec.local_models;

    let slot_rows: Vec<El> = if lm.slots.is_empty() {
        vec![settings_row(
            t,
            "No model slots reported yet",
            Some("Start inmem (:9180) and click Refresh to inspect installed & queued local models."),
            badge(t, "Offline", t.content_faint),
        )]
    } else {
        lm.slots
            .iter()
            .map(|slot| {
                let sub = if slot.detail.is_empty() {
                    slot.kind.clone()
                } else {
                    format!("{} · {}", slot.kind, slot.detail)
                };
                settings_row(
                    t,
                    slot.name.clone(),
                    Some(sub.as_str()),
                    state_badge_and_bar(t, Some(slot)),
                )
            })
            .collect()
    };

    let mut bench = form_surface(
        t,
        Some("Test local LLM generation (POST /memory/llm/generate)"),
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(
                t,
                kit,
                "local-llm-prompt-in",
                &s.agent_sec.llm_test_prompt,
                "Prompt for local Haru model…",
                None,
                |st: &mut WatchmanState| &mut st.agent_sec.llm_test_prompt,
            )))
            .child(button(
                t,
                "local-llm-run-btn",
                if s.agent_sec.llm_test_busy {
                    "Generating…"
                } else {
                    "Run Prompt"
                },
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLAY),
                None,
                None,
                |st: &mut WatchmanState| st.test_local_llm_action(),
            )),
    );

    if let Some(ref reply) = s.agent_sec.llm_test_reply {
        bench = col().w_full().gap(10.0).child(bench).child(glass_card(
            t,
            col().w_full().padding(14.0).child(
                text(reply.clone())
                    .font(typo::mono())
                    .color(t.content_secondary)
                    .w_full()
                    .wrap(),
            ),
        ));
    }

    col()
        .key("local-set-panel-catalog")
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("Managed local models"), slot_rows))
        .child(bench)
}

fn storage_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let embed_mode = s
        .account
        .snapshot
        .embed_settings
        .as_ref()
        .map(|e| e.mode.as_str())
        .unwrap_or("local");

    let log_dir = s
        .account
        .snapshot
        .log_dir
        .clone()
        .unwrap_or_else(|| "Incord local data folder".into());
    let dir_open = s.account.snapshot.log_dir.clone();

    col()
        .key("local-set-panel-storage")
        .w_full()
        .child(settings_group(
            t,
            Some("Embeddings & local model storage"),
            vec![
                settings_row(
                    t,
                    "Embedding engine mode",
                    Some("Synced with inmem GET/POST /memory/settings/embed."),
                    segmented_tray(
                        t,
                        [("local", "On-device"), ("api", "Cloud API")]
                            .into_iter()
                            .map(|(mode, lbl)| {
                                segment_button(
                                    t,
                                    format!("local-emb-{mode}"),
                                    lbl,
                                    embed_mode == mode,
                                    move |st: &mut WatchmanState, _| st.account_set_embed_mode(mode),
                                )
                            })
                            .collect(),
                    ),
                ),
                settings_row(
                    t,
                    "Local engine data directory",
                    Some(log_dir.as_str()),
                    button(
                        t,
                        "local-open-folder-btn",
                        "Open Folder",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::FOLDER_OPEN),
                        None,
                        None,
                        move |_st: &mut WatchmanState| {
                            if let Some(ref p) = dir_open {
                                let _ = watchman_engine::open_folder_in_explorer(p);
                            }
                        },
                    ),
                ),
            ],
        ))
}
