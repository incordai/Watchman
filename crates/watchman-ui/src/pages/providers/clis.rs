//! Settings › Providers › CLIs tab: global/per-project scope, all 12 Watchman CLIs,
//! binary path inspection popover, default model/effort, and picker visibility.

#![forbid(unsafe_code)]

use rune::{El, col, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{CliBinaryStatus, HARNESS_DEFS};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, badge, button, dropdown, glass_card, glass_divider,
    glass_icon, glass_input, glass_popover, icon_button, info_tooltip, toggle,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let mut scope_opts = vec![DropdownOption::simple("global", "Global")];
    for p in &s.engine.projects {
        scope_opts.push(DropdownOption::simple(p.path.clone(), p.name.clone()));
    }
    let scope_label = if s.providers.cli_scope == "global" {
        "Global".to_string()
    } else {
        s.engine
            .projects
            .iter()
            .find(|p| p.path == s.providers.cli_scope)
            .map(|p| p.name.clone())
            .unwrap_or_else(|| "Global".into())
    };

    let scope_dd = dropdown(
        "prov-cli-scope-dd",
        t,
        kit,
        overlays,
        s.providers.scope_dd_open,
        Placement::BottomEnd,
        220.0,
        Some("DEFAULTS SCOPE"),
        scope_label,
        Some(&ic::GLOBE),
        false,
        Some("Apply defaults globally or only to a single project"),
        &scope_opts,
        &s.providers.cli_scope,
        None,
        |s: &mut WatchmanState| {
            let next = !s.providers.scope_dd_open;
            s.providers.close_dropdowns();
            s.providers.scope_dd_open = next;
        },
        |s: &mut WatchmanState| s.providers.scope_dd_open = false,
        |s: &mut WatchmanState, id| {
            s.providers.cli_scope = id;
            s.providers.scope_dd_open = false;
        },
    );

    let header = row()
        .w_full()
        .center_y()
        .justify_between()
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    text("AGENT CLIS")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(info_tooltip(
                    t,
                    "Installed CLIs appear in the model picker unless toggled off. CLI binary path overrides are global for Watchman.",
                )),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(icon_button(
                    t,
                    "prov-clis-refresh",
                    &ic::REFRESH,
                    "Re-scan installed CLI executables on PATH",
                    24.0,
                    s.providers.loading,
                    false,
                    |s: &mut WatchmanState| s.refresh_providers(false),
                ))
                .child(scope_dd),
        );

    let default_harness = s.providers_effective_default_harness();
    let mut rows = col().w_full();
    for (idx, def) in HARNESS_DEFS.iter().enumerate() {
        if idx > 0 {
            rows = rows.child(glass_divider(t));
        }
        rows = rows.child(cli_provider_row(s, t, kit, overlays, def.id, def.title, def.install_hint, &default_harness));
    }

    col()
        .key("prov-tab-clis-body")
        .w_full()
        .gap(8.0)
        .child(header)
        .child(glass_card(t, rows))
}

#[allow(clippy::too_many_arguments)]
fn cli_provider_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    harness: &'static str,
    title: &'static str,
    install_hint: &'static str,
    default_harness: &str,
) -> El {
    let cli_status = s
        .providers
        .snapshot
        .clis
        .iter()
        .find(|c| c.harness == harness);
    let agent_info = s
        .engine
        .agents
        .iter()
        .find(|a| WatchmanState::normalize_provider_id(&a.name) == harness);
    let available = cli_status.is_some_and(|c| c.available)
        || agent_info.is_some_and(|a| a.installed);
    let models: Vec<DropdownOption> = agent_info
        .map(|a| {
            a.models
                .iter()
                .map(|m| DropdownOption::simple(m.value.clone(), m.label.clone()))
                .collect()
        })
        .unwrap_or_default();

    let is_default = default_harness == harness;
    let hidden_globally = s
        .providers
        .snapshot
        .prefs
        .hidden_in_picker
        .iter()
        .any(|h| h == harness);
    let hidden_in_project = s.providers.cli_scope != "global"
        && s.providers
            .snapshot
            .prefs
            .project_overrides
            .get(&s.providers.cli_scope)
            .is_some_and(|ov| ov.hidden_in_picker.iter().any(|h| h == harness));
    let picker_locked = s.providers.cli_scope != "global" && hidden_globally;
    let in_picker = !hidden_globally && !hidden_in_project;

    let selected_model = if s.providers.cli_scope != "global"
        && let Some(m) = s
            .providers
            .snapshot
            .prefs
            .project_overrides
            .get(&s.providers.cli_scope)
            .and_then(|ov| ov.default_models.get(harness))
    {
        m.clone()
    } else if let Some(m) = s.providers.snapshot.prefs.default_models.get(harness) {
        m.clone()
    } else {
        models.first().map(|m| m.id.clone()).unwrap_or_default()
    };

    let catalog: Vec<(String, String)> = models
        .iter()
        .map(|m| (m.id.clone(), m.label.clone()))
        .collect();
    let (resolved_default_model, resolved_default_effort) =
        watchman_engine::resolve_agent_slot_default(
            harness,
            watchman_engine::AgentModelSlot::OrchBuilder,
            &catalog,
        );

    let model_label = models
        .iter()
        .find(|m| m.id == selected_model)
        .map(|m| m.label.clone())
        .or_else(|| {
            (!selected_model.trim().is_empty()
                && !selected_model.eq_ignore_ascii_case("default"))
            .then_some(selected_model.clone())
        })
        .unwrap_or(resolved_default_model);

    // Folder icon binary path inspector popover (`ProviderBinaryControl.tsx`)
    let bin_pop = cli_binary_popover(s, t, kit, overlays, harness, title, cli_status);

    let active_acc_id = s.active_account_id_for(harness);
    let usage_hint = s.usage_for_account(harness, &active_acc_id).and_then(|u| {
        let now_ms = watchman_engine::current_unix_ms();
        let w = [&u.session, &u.weekly, &u.monthly]
            .into_iter()
            .flatten()
            .max_by_key(|w| w.used_percent)?;
        match w.reset_duration_label(now_ms) {
            Some(dur) => Some(format!("{}% used · resets in {dur}", w.used_percent)),
            None => Some(format!("{}% used ({})", w.used_percent, w.label)),
        }
    });

    let sub_text = if available {
        let ver = cli_status
            .and_then(|c| c.version.as_deref())
            .unwrap_or("Installed");
        let base = if models.is_empty() {
            ver.to_string()
        } else {
            format!(
                "{} {} · {ver}",
                models.len(),
                if models.len() == 1 { "model" } else { "models" }
            )
        };
        match usage_hint {
            Some(u) => format!("{base} · {u}"),
            None => base,
        }
    } else {
        install_hint.to_string()
    };

    let mut left_title = row()
        .center_y()
        .gap(7.0)
        .child(glass_icon(t, ic::resolve_provider(harness), 15.0, t.content))
        .child(text(title).font(typo::body_medium()).color(t.content))
        .child(bin_pop);
    if is_default {
        left_title = left_title.child(badge(t, "Default", t.accent));
    }

    let mut controls = row().center_y().gap(6.0);

    // Model selector dropdown when live models are known
    if !models.is_empty() {
        let h_open = harness.to_string();
        let h_pick = harness.to_string();
        controls = controls.child(dropdown(
            format!("cli-model-dd-{harness}"),
            t,
            kit,
            overlays,
            s.providers.open_cli_model_dd.as_deref() == Some(harness),
            Placement::BottomEnd,
            240.0,
            Some("DEFAULT MODEL"),
            model_label,
            Some(ic::resolve_provider(harness)),
            false,
            Some("Default model for new sessions with this CLI"),
            &models,
            &selected_model,
            None,
            move |s: &mut WatchmanState| {
                let was_open = s.providers.open_cli_model_dd.as_deref() == Some(h_open.as_str());
                s.providers.close_dropdowns();
                if !was_open {
                    s.providers.open_cli_model_dd = Some(h_open.clone());
                }
            },
            |s: &mut WatchmanState| s.providers.open_cli_model_dd = None,
            move |s: &mut WatchmanState, id| s.providers_set_cli_model(&h_pick, id),
        ));
    }

    // Effort selector for harnesses that support reasoning effort (real effort labels, including XHigh, never "Last used")
    let supported_efforts = s.supported_efforts_for(
        harness,
        (!selected_model.is_empty()).then_some(selected_model.as_str()),
    );
    if !supported_efforts.is_empty() && available {
        let effort_opts: Vec<DropdownOption> = supported_efforts
            .iter()
            .map(|e| DropdownOption::simple(e.as_key(), e.label()))
            .collect();
        let saved_effort = s
            .providers
            .snapshot
            .prefs
            .default_efforts
            .get(harness)
            .map(|e| e.trim().to_ascii_lowercase())
            .filter(|e| !e.is_empty() && e != "last-used");
        let default_eff_key = supported_efforts
            .iter()
            .find(|e| e.label().eq_ignore_ascii_case(&resolved_default_effort))
            .or_else(|| {
                s.effective_effort_for(
                    harness,
                    (!selected_model.is_empty()).then_some(selected_model.as_str()),
                )
                .as_ref()
                .and_then(|ef| supported_efforts.iter().find(|x| *x == ef))
            })
            .unwrap_or(&supported_efforts[0])
            .as_key()
            .to_string();
        let cur_effort = saved_effort
            .filter(|k| supported_efforts.iter().any(|e| e.as_key() == k))
            .unwrap_or(default_eff_key);
        let eff_label = effort_opts
            .iter()
            .find(|o| o.id == cur_effort)
            .map(|o| o.label.clone())
            .unwrap_or_else(|| supported_efforts[0].label().to_string());
        let h_open = harness.to_string();
        let h_pick = harness.to_string();
        controls = controls.child(dropdown(
            format!("cli-effort-dd-{harness}"),
            t,
            kit,
            overlays,
            s.providers.open_cli_effort_dd.as_deref() == Some(harness),
            Placement::BottomEnd,
            150.0,
            Some("EFFORT"),
            eff_label,
            None,
            false,
            Some("Default reasoning effort"),
            &effort_opts,
            &cur_effort,
            None,
            move |s: &mut WatchmanState| {
                let was_open = s.providers.open_cli_effort_dd.as_deref() == Some(h_open.as_str());
                s.providers.close_dropdowns();
                if !was_open {
                    s.providers.open_cli_effort_dd = Some(h_open.clone());
                }
            },
            |s: &mut WatchmanState| s.providers.open_cli_effort_dd = None,
            move |s: &mut WatchmanState, id| s.providers_set_cli_effort(&h_pick, id),
        ));
    }

    if !is_default && available {
        controls = controls.child(button(
            t,
            format!("cli-set-default-{harness}"),
            "Use by default",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            move |s: &mut WatchmanState| s.providers_set_default_cli(harness),
        ));
    }

    if available {
        controls = controls.child(
            row()
                .center_y()
                .gap(5.0)
                .child(
                    text(if picker_locked {
                        "Hidden"
                    } else {
                        "Picker"
                    })
                    .font(typo::small())
                    .color(t.content_faint),
                )
                .child(toggle(
                    t,
                    format!("cli-picker-{harness}"),
                    format!("Show {title} in picker"),
                    in_picker,
                    move |s: &mut WatchmanState, _| {
                        if !picker_locked {
                            s.providers_toggle_cli_picker(harness);
                        }
                    },
                )),
        );
    } else {
        controls = controls.child(badge(t, "Not found", t.content_faint));
    }

    row()
        .key(format!("cli-row-{harness}"))
        .w_full()
        .px(14.0)
        .py(10.0)
        .center_y()
        .justify_between()
        .gap(12.0)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(left_title)
                .child(
                    text(sub_text)
                        .font(typo::small())
                        .color(t.content_faint)
                        .truncate(),
                ),
        )
        .child(controls)
}

fn cli_binary_popover(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    harness: &'static str,
    title: &'static str,
    status: Option<&CliBinaryStatus>,
) -> El {
    let open = s.providers.open_cli_binary_pop.as_deref() == Some(harness);
    let overridden = status.is_some_and(|c| c.overridden)
        || s.providers.snapshot.prefs.binary_paths.contains_key(harness);
    let path_str = status
        .and_then(|c| c.path.clone())
        .or_else(|| s.providers.snapshot.prefs.binary_paths.get(harness).cloned());
    let ver_str = status
        .and_then(|c| c.version.clone())
        .unwrap_or_else(|| "Not detected on PATH".into());
    let status_badge = if status.and_then(|c| c.error.as_ref()).is_some() {
        ("Needs attention", t.danger)
    } else if overridden {
        ("Configured", t.accent)
    } else if status.is_some_and(|c| c.available) {
        ("Auto-detected", t.sage)
    } else {
        ("Not found", t.content_faint)
    };

    let trigger = icon_button(
        t,
        format!("cli-bin-btn-{harness}"),
        &ic::FOLDER_OPEN,
        format!("{title} CLI path & version"),
        22.0,
        open,
        false,
        move |s: &mut WatchmanState| {
            let was = s.providers.open_cli_binary_pop.as_deref() == Some(harness);
            s.providers.close_dropdowns();
            if !was {
                s.providers.open_cli_binary_pop = Some(harness.into());
                s.providers.editing_cli_binary = false;
                let mut edit = rune::TextEdit::default();
                edit.text = s
                    .providers
                    .snapshot
                    .prefs
                    .binary_paths
                    .get(harness)
                    .cloned()
                    .unwrap_or_default();
                s.providers.cli_binary_input = edit;
            }
        },
    );

    let pop_body = if s.providers.editing_cli_binary {
        let mut actions = row().w_full().justify_end().gap(6.0).child(button(
            t,
            format!("cli-bin-cancel-{harness}"),
            "Cancel",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |s: &mut WatchmanState| s.providers.editing_cli_binary = false,
        ));
        if overridden {
            actions = actions.child(button(
                t,
                format!("cli-bin-auto-{harness}"),
                "Auto-detect",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                move |s: &mut WatchmanState| s.providers_save_cli_binary_path(harness, None),
            ));
        }
        actions = actions.child(button(
            t,
            format!("cli-bin-save-{harness}"),
            "Save path",
            ButtonKind::Primary,
            ButtonSize::Sm,
            None,
            None,
            None,
            move |s: &mut WatchmanState| {
                let val = s.providers.cli_binary_input.text.clone();
                s.providers_save_cli_binary_path(harness, Some(val));
            },
        ));

        col()
            .w_full()
            .padding(12.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(text(format!("{title} CLI")).font(typo::label()).color(t.content))
                    .child(badge(t, status_badge.0, status_badge.1)),
            )
            .child(glass_input(
                t,
                kit,
                format!("cli-bin-input-{harness}"),
                &s.providers.cli_binary_input,
                "Absolute path to executable",
                None,
                |s: &mut WatchmanState| &mut s.providers.cli_binary_input,
            ))
            .child(actions)
    } else {
        col()
            .w_full()
            .padding(12.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(text(format!("{title} CLI")).font(typo::label()).color(t.content))
                    .child(
                        row()
                            .center_y()
                            .gap(5.0)
                            .child(badge(t, "Global path", t.content_muted))
                            .child(badge(t, status_badge.0, status_badge.1)),
                    ),
            )
            .child(
                col()
                    .w_full()
                    .padding(8.0)
                    .gap(3.0)
                    .radius(dim::RADIUS_CHIP)
                    .fill(t.content.alpha(0.04))
                    .border(t.hair, t.stroke)
                    .child(
                        text(path_str.unwrap_or_else(|| "Not resolved on PATH".into()))
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .wrap(),
                    )
                    .child(
                        text(ver_str)
                            .font(typo::small())
                            .color(t.content_faint)
                            .wrap(),
                    ),
            )
            .child(
                row()
                    .w_full()
                    .justify_end()
                    .gap(6.0)
                    .child(button(
                        t,
                        format!("cli-bin-retry-{harness}"),
                        "Retry",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(&ic::REFRESH),
                        None,
                        None,
                        move |s: &mut WatchmanState| {
                            let cur = s.providers.snapshot.prefs.binary_paths.get(harness).cloned();
                            let next = watchman_engine::inspect_cli_binary(harness, cur.as_deref());
                            if let Some(slot) = s
                                .providers
                                .snapshot
                                .clis
                                .iter_mut()
                                .find(|c| c.harness == harness)
                            {
                                *slot = next;
                            } else {
                                s.providers.snapshot.clis.push(next);
                            }
                        },
                    ))
                    .child(button(
                        t,
                        format!("cli-bin-edit-{harness}"),
                        "Edit path",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(&ic::PEN_LINE),
                        None,
                        None,
                        |s: &mut WatchmanState| s.providers.editing_cli_binary = true,
                    )),
            )
    };

    glass_popover(
        format!("cli-bin-pop-{harness}"),
        t,
        kit,
        overlays,
        open,
        Placement::BottomStart,
        380.0,
        trigger,
        pop_body,
        |s: &mut WatchmanState| {
            s.providers.open_cli_binary_pop = None;
            s.providers.editing_cli_binary = false;
        },
    )
}

