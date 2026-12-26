//! Exact 1:1 port of `D:\Projects\watchman\src\features\settings\ui\DesignModelsSettings.tsx`.
//! 4 compact left-aligned icon tabs:
//! 1. `Director` — Design chat & prompt director LLM (live dropdown of all installed agent models) + live `GET /memory/studio/models` catalog count
//! 2. `Image` — Default image model dropdown + live per-model Enable/Disable toggles
//! 3. `Video` — Default video model dropdown + live per-model Enable/Disable toggles
//! 4. `3D & Audio` — Default 3D & Audio model dropdowns + per-model toggles + Custom Studio model adder (fal.ai, Atlas Cloud, Runware)

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::StudioModelRecord;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, form_surface,
    glass_input, segment_button, segmented_tray, settings_group, settings_row, settings_tabs,
    toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use super::settings_agents::{find_label, select_dd};
use crate::state::{DesignSettingsTab, WatchmanState};

const DESIGN_TABS: [SettingsTabDef; 4] = [
    SettingsTabDef {
        id: "director",
        label: "Director",
        icon: &ic::SPARKLES,
        description: Some("Design chat & prompt director LLM that plans shots and enhances prompts."),
    },
    SettingsTabDef {
        id: "image",
        label: "Image",
        icon: &ic::IMAGE_PLUS,
        description: Some("Dedicated image, mascot, character, and inpaint models shown in Design Studio."),
    },
    SettingsTabDef {
        id: "video",
        label: "Video",
        icon: &ic::VIDEO,
        description: Some("Dedicated text-to-video and keyframe-to-video models shown in Design Studio."),
    },
    SettingsTabDef {
        id: "other",
        label: "3D & Audio",
        icon: &ic::WAVES,
        description: Some("Dedicated .glb 3D mesh, audio synthesis, and custom Studio model endpoints."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tab = s.agent_sec.design_tab;
    let active_id = match tab {
        DesignSettingsTab::Director => "director",
        DesignSettingsTab::Image => "image",
        DesignSettingsTab::Video => "video",
        DesignSettingsTab::Other => "other",
    };

    let tab_row = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(settings_tabs(
            t,
            "design-set",
            &DESIGN_TABS,
            active_id,
            |st: &mut WatchmanState, id| {
                st.agents_full.open_dd = None;
                st.agent_sec.design_tab = match id {
                    "image" => DesignSettingsTab::Image,
                    "video" => DesignSettingsTab::Video,
                    "other" => DesignSettingsTab::Other,
                    _ => DesignSettingsTab::Director,
                };
            },
        ))
        .child(button(
            t,
            "design-refresh-models",
            "Refresh Catalog",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::REFRESH_CW),
            None,
            Some("Fetch live Studio models from inmem GET /memory/studio/models"),
            |st: &mut WatchmanState| st.refresh_design_settings(),
        ));

    let body = match tab {
        DesignSettingsTab::Director => director_tab(s, t, kit, overlays),
        DesignSettingsTab::Image => modality_tab(s, t, kit, "image", "Image models", overlays),
        DesignSettingsTab::Video => modality_tab(s, t, kit, "video", "Video models", overlays),
        DesignSettingsTab::Other => other_tab(s, t, kit, overlays),
    };

    col()
        .key("settings-design-page")
        .w_full()
        .gap(14.0)
        .child(tab_row)
        .child(body)
}

fn merged_models(s: &WatchmanState, modality: &str) -> Vec<StudioModelRecord> {
    let mut out: Vec<StudioModelRecord> = s
        .agent_sec
        .studio_models
        .iter()
        .filter(|m| m.modality == modality)
        .cloned()
        .collect();
    for cm in &s.agent_sec.design_prefs.custom_models {
        if cm.modality == modality && !out.iter().any(|m| m.id == cm.id) {
            out.push(cm.clone());
        }
    }
    out
}

fn director_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let p = &s.agent_sec.design_prefs;
    let total = s.agent_sec.studio_models.len() + p.custom_models.len();

    let mut dir_opts = vec![DropdownOption::simple("auto", "Automatic (follow active Chat model)")];
    for prov in &s.engine.agents {
        for m in prov.models.iter().take(15) {
            dir_opts.push(DropdownOption::simple(
                m.value.clone(),
                format!("{} · {}", m.label, prov.label),
            ));
        }
    }

    let dir_dd = select_dd(
        t,
        kit,
        overlays,
        "design-dir-dd",
        find_label(&dir_opts, &p.assistant_model, "Automatic (follow active Chat model)"),
        &p.assistant_model,
        &dir_opts,
        s.agents_full.open_dd.as_deref() == Some("design-dir-dd"),
        |st: &mut WatchmanState, v: String| {
            st.agent_sec.design_prefs.assistant_model = v;
            st.persist_design_prefs();
        },
    );

    col()
        .key("design-set-panel-director")
        .w_full()
        .gap(16.0)
        .child(settings_group(
            t,
            Some("Design chat & prompt director"),
            vec![
                settings_row(
                    t,
                    "Design chat & prompt director",
                    Some("Coding models cannot render images or video directly; this separate LLM plans shots and rewrites Auto-Direct prompts."),
                    dir_dd,
                ),
                settings_row(
                    t,
                    "Studio model catalog",
                    Some("Live models from inmem GET /memory/studio/models plus custom models."),
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(badge(t, format!("{total} models"), t.accent))
                        .child(badge(t, format!("{} custom", p.custom_models.len()), t.sage)),
                ),
            ],
        ))
}

fn modality_tab(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    modality: &'static str,
    title: &'static str,
    overlays: &mut Vec<El>,
) -> El {
    let models = merged_models(s, modality);
    let current_default = if modality == "video" {
        s.agent_sec.design_prefs.default_video_model.as_str()
    } else {
        s.agent_sec.design_prefs.default_image_model.as_str()
    };

    let mut def_opts = vec![DropdownOption::simple("auto", "Auto (best available for sub-type)")];
    for m in &models {
        if !s.agent_sec.design_prefs.disabled_model_ids.iter().any(|d| d == &m.id) {
            def_opts.push(DropdownOption::simple(
                m.id.clone(),
                format!("{} · {}", m.label, m.provider_label),
            ));
        }
    }
    let dd_key: &'static str = if modality == "video" {
        "design-vid-def-dd"
    } else {
        "design-img-def-dd"
    };
    let def_dd = select_dd(
        t,
        kit,
        overlays,
        dd_key,
        find_label(&def_opts, current_default, "Auto (best available for sub-type)"),
        current_default,
        &def_opts,
        s.agents_full.open_dd.as_deref() == Some(dd_key),
        move |st: &mut WatchmanState, v: String| {
            if modality == "video" {
                st.agent_sec.design_prefs.default_video_model = v;
            } else {
                st.agent_sec.design_prefs.default_image_model = v;
            }
            st.persist_design_prefs();
        },
    );

    let mut rows = vec![settings_row(
        t,
        format!("Default {modality} model"),
        Some("Model selected initially when creating in this Design Studio tab."),
        def_dd,
    )];

    if models.is_empty() {
        rows.push(settings_row(
            t,
            format!("No {modality} models loaded yet"),
            Some("Start inmem (:9180) and click Refresh Catalog, or add a custom model under 3D & Audio."),
            badge(t, "Empty", t.content_faint),
        ));
    } else {
        for m in models {
            let enabled = !s.agent_sec.design_prefs.disabled_model_ids.iter().any(|d| d == &m.id);
            let id_t = m.id.clone();
            let id_rm = m.id.clone();
            let sub = format!("{} · {}", m.provider_label, m.id);
            let mut ctrl = row().center_y().gap(6.0);
            if m.custom {
                ctrl = ctrl.child(button(
                    t,
                    format!("design-rm-{}", m.id),
                    "",
                    ButtonKind::Danger,
                    ButtonSize::Xs,
                    Some(&ic::TRASH2),
                    None,
                    Some("Remove custom model"),
                    move |st: &mut WatchmanState| st.remove_custom_design_model_action(&id_rm),
                ));
            }
            ctrl = ctrl.child(toggle(
                t,
                format!("design-tog-{}", m.id),
                m.label.clone(),
                enabled,
                move |st: &mut WatchmanState, _| st.toggle_design_model_enabled(&id_t),
            ));
            rows.push(settings_row(t, m.label, Some(sub.as_str()), ctrl));
        }
    }

    col()
        .key(format!("design-set-panel-{modality}"))
        .w_full()
        .child(settings_group(t, Some(title), rows))
}

fn other_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let mesh_models = merged_models(s, "3d");
    let audio_models = merged_models(s, "audio");
    let p = &s.agent_sec.design_prefs;

    let mut opts_3d = vec![DropdownOption::simple("auto", "Auto (best available 3D generator)")];
    for m in &mesh_models {
        if !p.disabled_model_ids.iter().any(|d| d == &m.id) {
            opts_3d.push(DropdownOption::simple(m.id.clone(), format!("{} · {}", m.label, m.provider_label)));
        }
    }
    let mut opts_aud = vec![DropdownOption::simple("auto", "Auto (best available audio generator)")];
    for m in &audio_models {
        if !p.disabled_model_ids.iter().any(|d| d == &m.id) {
            opts_aud.push(DropdownOption::simple(m.id.clone(), format!("{} · {}", m.label, m.provider_label)));
        }
    }

    let dd_3d = select_dd(
        t,
        kit,
        overlays,
        "design-3d-def-dd",
        find_label(&opts_3d, &p.default_3d_model, "Auto (best available 3D generator)"),
        &p.default_3d_model,
        &opts_3d,
        s.agents_full.open_dd.as_deref() == Some("design-3d-def-dd"),
        |st: &mut WatchmanState, v: String| {
            st.agent_sec.design_prefs.default_3d_model = v;
            st.persist_design_prefs();
        },
    );
    let dd_aud = select_dd(
        t,
        kit,
        overlays,
        "design-aud-def-dd",
        find_label(&opts_aud, &p.default_audio_model, "Auto (best available audio generator)"),
        &p.default_audio_model,
        &opts_aud,
        s.agents_full.open_dd.as_deref() == Some("design-aud-def-dd"),
        |st: &mut WatchmanState, v: String| {
            st.agent_sec.design_prefs.default_audio_model = v;
            st.persist_design_prefs();
        },
    );

    let mut rows = vec![
        settings_row(t, "Default 3D model", Some("Model selected initially when generating textured 3D .glb assets."), dd_3d),
        settings_row(t, "Default audio model", Some("Model selected initially when generating songs, voiceovers, or voice clones."), dd_aud),
    ];

    for m in mesh_models.into_iter().chain(audio_models) {
        let enabled = !p.disabled_model_ids.iter().any(|d| d == &m.id);
        let id_t = m.id.clone();
        let id_rm = m.id.clone();
        let sub = format!("{} · {} · {}", m.modality, m.provider_label, m.id);
        let mut ctrl = row().center_y().gap(6.0);
        if m.custom {
            ctrl = ctrl.child(button(
                t,
                format!("design-rm-{}", m.id),
                "",
                ButtonKind::Danger,
                ButtonSize::Xs,
                Some(&ic::TRASH2),
                None,
                None,
                move |st: &mut WatchmanState| st.remove_custom_design_model_action(&id_rm),
            ));
        }
        ctrl = ctrl.child(toggle(
            t,
            format!("design-tog-{}", m.id),
            m.label.clone(),
            enabled,
            move |st: &mut WatchmanState, _| st.toggle_design_model_enabled(&id_t),
        ));
        rows.push(settings_row(t, m.label, Some(sub.as_str()), ctrl));
    }

    let adder = form_surface(
        t,
        Some("Custom Studio models"),
        col()
            .w_full()
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(segmented_tray(
                        t,
                        [("fal", "fal.ai"), ("atlas", "Atlas Cloud"), ("runware", "Runware")]
                            .into_iter()
                            .map(|(v, lbl)| {
                                segment_button(t, format!("design-cprov-{v}"), lbl, s.agent_sec.custom_model_provider == v, move |st: &mut WatchmanState, _| {
                                    st.agent_sec.custom_model_provider = v.into();
                                })
                            })
                            .collect(),
                    ))
                    .child(segmented_tray(
                        t,
                        [("image", "Image"), ("video", "Video"), ("3d", "3D"), ("audio", "Audio")]
                            .into_iter()
                            .map(|(v, lbl)| {
                                segment_button(t, format!("design-cmod-{v}"), lbl, s.agent_sec.custom_model_modality == v, move |st: &mut WatchmanState, _| {
                                    st.agent_sec.custom_model_modality = v.into();
                                })
                            })
                            .collect(),
                    )),
            )
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "design-cid-in", &s.agent_sec.custom_model_id_input, "Model ID (e.g. fal-ai/flux-pro)", None, |st: &mut WatchmanState| &mut st.agent_sec.custom_model_id_input)))
                    .child(el().w(180.0).shrink_by(0.0).child(glass_input(t, kit, "design-clbl-in", &s.agent_sec.custom_model_label_input, "Display name", None, |st: &mut WatchmanState| &mut st.agent_sec.custom_model_label_input)))
                    .child(button(t, "design-add-custom-btn", "Add model", ButtonKind::Primary, ButtonSize::Sm, Some(&ic::PLUS), None, None, |st: &mut WatchmanState| st.add_custom_design_model_action())),
            )
            .child(
                text("Add any fal.ai, Atlas Cloud, or Runware model ID so it appears in Design Studio immediately.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
    );

    col()
        .key("design-set-panel-other")
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("3D & Audio models"), rows))
        .child(adder)
}
