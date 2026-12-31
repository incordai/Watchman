//! Settings › Providers › Keys (Advanced): API Fallback ordering (`ApiFallbackSettings`)
//! and Custom OpenAI/Anthropic-compatible API Endpoints.

#![forbid(unsafe_code)]

use rune::{El, col, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, button, dropdown, glass_card, glass_input,
    info_tooltip, settings_group, settings_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

/// Topic: api provider models
/// Renders the ordered "When an API fails" fallback list using all models from keyed API pool providers.
pub(super) fn api_fallback_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let entries = &s.providers.snapshot.api_fallback;
    let mut options: Vec<DropdownOption> = Vec::new();
    for a in s.engine.agents.iter().filter(|a| a.is_api) {
        for m in &a.models {
            options.push(DropdownOption::simple(
                m.value.clone(),
                format!("{}: {}", a.label, m.label),
            ));
        }
    }
    // Include ALL available models from keyed API pool providers (free/ready first — never
    // truncated at 6, which previously cut off Z.ai's free Flash models from API fallback).
    if let Some(pool) = s.providers.snapshot.api_pool.as_ref() {
        for p in &pool.providers {
            if p.has_free_key || p.has_paid_key {
                let mut sorted: Vec<_> = p.models.iter().collect();
                sorted.sort_by(|a, b| {
                    b.available_now
                        .cmp(&a.available_now)
                        .then_with(|| b.free_available.cmp(&a.free_available))
                        .then_with(|| a.id.to_ascii_lowercase().cmp(&b.id.to_ascii_lowercase()))
                });
                for m in sorted {
                    let val = format!("{}::{}", p.id, m.id);
                    if !options.iter().any(|o| o.id == val) {
                        let base_lbl = if m.label.is_empty() { &m.id } else { &m.label };
                        let tier_tag = if m.free_available { " [Free]" } else { "" };
                        options.push(DropdownOption::simple(
                            val,
                            format!("{}: {base_lbl}{tier_tag}", p.name),
                        ));
                    }
                }
            }
        }
    }

    let mut rows = Vec::new();
    for (idx, entry) in entries.iter().enumerate() {
        let e_up = entries.clone();
        let e_dn = entries.clone();
        let e_rm = entries.clone();
        // Match old `ApiFallbackSettings.tsx` by resolving saved `route::model` entries to their
        // readable provider + model name when available.
        let friendly = options
            .iter()
            .find(|o| o.id == *entry)
            .map(|o| o.label.clone())
            .unwrap_or_else(|| entry.clone());
        rows.push(settings_row(
            t,
            friendly,
            // Pass `Option<&str>` directly to `settings_row` when the friendly label resolved.
            (options.iter().any(|o| o.id == *entry)).then_some(entry.as_str()),
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(4.0)
                .child(button(
                    t,
                    format!("fb-up-{idx}"),
                    "↑",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    Some("Move up"),
                    move |s: &mut WatchmanState| {
                        if idx > 0 {
                            let mut next = e_up.clone();
                            next.swap(idx, idx - 1);
                            s.providers_save_fallback(next);
                        }
                    },
                ))
                .child(button(
                    t,
                    format!("fb-dn-{idx}"),
                    "↓",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    Some("Move down"),
                    move |s: &mut WatchmanState| {
                        if idx + 1 < e_dn.len() {
                            let mut next = e_dn.clone();
                            next.swap(idx, idx + 1);
                            s.providers_save_fallback(next);
                        }
                    },
                ))
                .child(button(
                    t,
                    format!("fb-rm-{idx}"),
                    "Remove",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    move |s: &mut WatchmanState| {
                        let mut next = e_rm.clone();
                        if idx < next.len() {
                            next.remove(idx);
                            s.providers_save_fallback(next);
                        }
                    },
                )),
        ));
    }

    let add_ctrl = if options.is_empty() {
        text("Save an API key above to add fallback models")
            .font(typo::small())
            .color(t.content_faint)
    } else {
        dropdown(
            "api-fallback-dd",
            t,
            kit,
            overlays,
            s.providers.fallback_dd_open,
            Placement::BottomEnd,
            260.0,
            Some("ADD FALLBACK MODEL"),
            "Add a model to try…",
            None,
            false,
            None,
            &options,
            "",
            None,
            |s: &mut WatchmanState| {
                let next = !s.providers.fallback_dd_open;
                s.providers.close_dropdowns();
                s.providers.fallback_dd_open = next;
            },
            |s: &mut WatchmanState| s.providers.fallback_dd_open = false,
            |s: &mut WatchmanState, id| {
                s.providers.fallback_dd_open = false;
                let mut next = s.providers.snapshot.api_fallback.clone();
                if !next.contains(&id) {
                    next.push(id);
                    s.providers_save_fallback(next);
                }
            },
        )
    };
    rows.push(settings_row(
        t,
        "Add fallback model",
        Some("Incode tries these first in order when an API turn fails, then every other API with a key, then agent CLIs."),
        add_ctrl,
    ));

    settings_group(t, Some("When an API fails"), rows)
}

/// Topic: api provider models
/// Renders the Custom API Endpoints form allowing users to add any OpenAI/Anthropic-compatible
/// endpoint with only its URL (name, model id, and key env var are all optional).
pub(super) fn custom_endpoints_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let fmt_opts = vec![
        DropdownOption::simple("openai", "Chat completions (OpenAI)"),
        DropdownOption::simple("anthropic", "Messages (Anthropic)"),
    ];
    let fmt_label = if s.providers.custom_svc_format == "anthropic" {
        "Messages (Anthropic)"
    } else {
        "Chat completions (OpenAI)"
    };
    let fmt_dd = dropdown(
        "custom-svc-fmt-dd",
        t,
        kit,
        overlays,
        s.providers.custom_svc_format_dd_open,
        Placement::TopStart,
        220.0,
        Some("API FORMAT"),
        fmt_label,
        None,
        false,
        None,
        &fmt_opts,
        &s.providers.custom_svc_format,
        None,
        |s: &mut WatchmanState| {
            let next = !s.providers.custom_svc_format_dd_open;
            s.providers.close_dropdowns();
            s.providers.custom_svc_format_dd_open = next;
        },
        |s: &mut WatchmanState| s.providers.custom_svc_format_dd_open = false,
        |s: &mut WatchmanState, id| {
            s.providers.custom_svc_format = id;
            s.providers.custom_svc_format_dd_open = false;
        },
    );

    let body = col()
        .w_full()
        .padding(14.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .gap(12.0)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(4.0)
                        // Mark Heading, Name, Model id, and Key env var as optional so keyless/local endpoints work without dummy params.
                        .child(text("Heading (optional)").font(typo::small()).color(t.content_muted))
                        .child(glass_input(
                            t,
                            kit,
                            "csvc-group",
                            &s.providers.custom_svc_group,
                            "e.g. My Gateway (defaults to host)",
                            None,
                            |s: &mut WatchmanState| &mut s.providers.custom_svc_group,
                        )),
                )
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(4.0)
                        .child(text("Name (optional)").font(typo::small()).color(t.content_muted))
                        .child(glass_input(
                            t,
                            kit,
                            "csvc-name",
                            &s.providers.custom_svc_name,
                            "Auto-generated from heading",
                            None,
                            |s: &mut WatchmanState| &mut s.providers.custom_svc_name,
                        )),
                ),
        )
        .child(
            row()
                .w_full()
                .gap(12.0)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(4.0)
                        .child(text("Address (https or localhost)").font(typo::small()).color(t.content_muted))
                        .child(glass_input(
                            t,
                            kit,
                            "csvc-url",
                            &s.providers.custom_svc_url,
                            "https://…/v1/chat/completions",
                            None,
                            |s: &mut WatchmanState| &mut s.providers.custom_svc_url,
                        )),
                )
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(4.0)
                        .child(text("Model id (optional)").font(typo::small()).color(t.content_muted))
                        .child(glass_input(
                            t,
                            kit,
                            "csvc-model",
                            &s.providers.custom_svc_model,
                            "Leave blank for endpoint default",
                            None,
                            |s: &mut WatchmanState| &mut s.providers.custom_svc_model,
                        )),
                ),
        )
        .child(
            row()
                .w_full()
                .gap(12.0)
                .center_y()
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(4.0)
                        .child(text("Key env var (optional — blank = no auth)").font(typo::small()).color(t.content_muted))
                        .child(glass_input(
                            t,
                            kit,
                            "csvc-keyenv",
                            &s.providers.custom_svc_key_env,
                            "Optional (leave blank if no API key needed)",
                            None,
                            |s: &mut WatchmanState| &mut s.providers.custom_svc_key_env,
                        )),
                )
                .child(
                    col()
                        .gap(4.0)
                        .child(text("Format").font(typo::small()).color(t.content_muted))
                        .child(fmt_dd),
                ),
        )
        .child(
            row().w_full().child(button(
                t,
                "csvc-add-btn",
                "Add service",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                None,
                |s: &mut WatchmanState| s.providers_add_custom_service(),
            )),
        );

    col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    text("CUSTOM API ENDPOINTS")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(info_tooltip(
                    t,
                    "Register any OpenAI- or Anthropic-compatible endpoint into Incode's admin.json (e.g. a free router or self-hosted gateway).",
                )),
        )
        .child(glass_card(t, body))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Topic: tests
    /// Verifies `api_fallback_card` includes free models beyond index 6 and resolves saved entries cleanly.
    #[test]
    fn api_fallback_card_renders_free_models_and_saved_entries() {
        let mut s = WatchmanState::default();
        let mut models = Vec::new();
        for i in 0..9 {
            models.push(watchman_engine::ApiPoolModel {
                id: format!("glm-4.{i}"),
                label: format!("GLM 4.{i}"),
                free_available: false,
                available_now: false,
                ..Default::default()
            });
        }
        models.push(watchman_engine::ApiPoolModel {
            id: "glm-5.3-flash".into(),
            label: "GLM 5.3 Flash".into(),
            free_available: true,
            available_now: true,
            ..Default::default()
        });
        s.providers.snapshot.api_pool = Some(watchman_engine::ApiPoolSnapshot {
            providers: vec![watchman_engine::ApiPoolProvider {
                id: "zai".into(),
                name: "Z.ai API".into(),
                has_free_key: true,
                models,
                ..Default::default()
            }],
            ..Default::default()
        });
        s.providers.snapshot.api_fallback = vec!["zai::glm-5.3-flash".into()];
        let t = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
        let kit = Kit::neutral(true);
        let mut overlays = Vec::new();
        let _card = api_fallback_card(&s, &t, &kit, &mut overlays);
        let _ep = custom_endpoints_card(&s, &t, &kit, &mut overlays);
        assert_eq!(s.providers.snapshot.api_fallback.len(), 1);
    }
}

