//! Settings › Providers › Keys tab: Global API Key Pool (`inmem /v1/memory/agents/api-pool`),
//! Google Realtime Voice services, and live Free vs Paid model catalog.

#![forbid(unsafe_code)]

use rune::{El, col, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    API_POOL_PROVIDERS, ApiModelModality, ApiPoolKeyStatus, ApiPoolModel, ApiPoolProvider,
    api_pool_provider_hint, api_pool_provider_label,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, NoticeKind, badge, button, dropdown, glass_card,
    glass_divider, glass_icon, glass_input, info_tooltip, offline_badge, segment_button,
    segmented_tray, settings_row, status_dot, tab_item, toggle,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::keys_advanced::{api_fallback_card, custom_endpoints_card};
use crate::state::WatchmanState;

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let pool = s.providers.snapshot.api_pool.as_ref();
    let serial_fallback = pool.map(|p| p.serial_fallback).unwrap_or(true);
    let prefer_free = pool.map(|p| p.prefer_free_first).unwrap_or(true);
    let prefer_tts = pool.map(|p| p.prefer_gemini_tts).unwrap_or(true);

    // 1. Global API Key Pool settings + Add key form + Saved keys
    let pool_header = row()
        .w_full()
        .center_y()
        .justify_between()
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    text("GLOBAL API KEYS & SERIAL FALLBACK")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(info_tooltip(
                    t,
                    "One global API key pool shared by Incode, Inagent, Insi, and Chat. Tracks RPM & daily RPD caps and rotates serially on HTTP 429 or any API error.",
                )),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .children(pool.is_none().then(|| {
                    offline_badge(t, "api-pool-offline", "inmem :9180 offline")
                }))
                .child(button(
                    t,
                    "api-pool-refresh",
                    if s.providers.refreshing_models {
                        "Fetching…"
                    } else {
                        "Refresh live models"
                    },
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::REFRESH),
                    None,
                    Some("Fetch live model catalogs and rate limits from provider APIs"),
                    |s: &mut WatchmanState| s.refresh_providers(true),
                )),
        );

    let toggles = col()
        .w_full()
        .child(settings_row(
            t,
            "Serial fallback on 429 or API error",
            Some("Automatically try the next ready key or provider when a key hits RPM/RPD limits, HTTP 429, 402, or 5xx."),
            toggle(
                t,
                "pool-serial-fb",
                "Serial fallback",
                serial_fallback,
                move |s: &mut WatchmanState, _| {
                    s.providers_toggle_pool_config(Some(!serial_fallback), None, None);
                },
            ),
        ))
        .child(glass_divider(t))
        .child(settings_row(
            t,
            "Prefer Free API keys before Paid",
            Some("Try Free-tier keys within their RPM/daily budget first before falling back to Paid keys."),
            toggle(
                t,
                "pool-prefer-free",
                "Prefer Free keys",
                prefer_free,
                move |s: &mut WatchmanState, _| {
                    s.providers_toggle_pool_config(None, Some(!prefer_free), None);
                },
            ),
        ))
        .child(glass_divider(t))
        .child(settings_row(
            t,
            "Fast Gemini Cloud TTS (silent Local fallback)",
            Some("Use Gemini 2.5 Flash TTS via your Gemini API keys first and fall back silently to local Incord-TTS when limits hit or offline."),
            toggle(
                t,
                "pool-gemini-tts",
                "Fast Gemini Cloud TTS",
                prefer_tts,
                move |s: &mut WatchmanState, _| {
                    s.providers_toggle_pool_config(None, None, Some(!prefer_tts));
                },
            ),
        ));

    let add_form = add_pool_key_form(s, t, kit, overlays);
    let saved_keys = saved_pool_keys_block(s, t);

    let pool_card = col()
        .w_full()
        .gap(8.0)
        .child(pool_header)
        .child(glass_card(
            t,
            col()
                .w_full()
                .child(toggles)
                .child(glass_divider(t))
                .child(add_form)
                .child(glass_divider(t))
                .child(saved_keys),
        ));

    // 2. Google Realtime Voice & Meeting Services (when returned by inmem)
    let voice_card = pool
        .filter(|p| !p.google_voice_services.is_empty())
        .map(|p| {
            let mut list = col().w_full().padding(12.0).gap(6.0);
            for svc in &p.google_voice_services {
                list = list.child(
                    row()
                        .w_full()
                        .padding(10.0)
                        .radius(dim::RADIUS_CHIP)
                        .fill(t.content.alpha(0.03))
                        .border(t.hair, t.stroke)
                        .justify_between()
                        .gap(10.0)
                        .child(
                            col()
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(2.0)
                                .child(
                                    row()
                                        .center_y()
                                        .gap(6.0)
                                        .child(text(svc.name.clone()).font(typo::label()).color(t.content))
                                        .child(badge(t, "Free + Paid", t.sage))
                                        .child(text(svc.model.clone()).font(typo::mono()).color(t.content_faint)),
                                )
                                .child(
                                    text(format!(
                                        "Free: {} · Paid: {}",
                                        svc.free_limit, svc.paid_limit
                                    ))
                                    .font(typo::small())
                                    .color(t.content_muted),
                                ),
                        )
                        .child(badge(
                            t,
                            if svc.ready {
                                format!("Ready ({})", svc.active_keys)
                            } else {
                                "Add Gemini key".into()
                            },
                            if svc.ready { t.sage } else { t.content_faint },
                        )),
                );
            }
            col()
                .w_full()
                .gap(8.0)
                .child(
                    text("GOOGLE REALTIME VOICE & MEETING SERVICES")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(glass_card(t, list))
        });

    // 3. Available Models & Free vs Paid API Limits
    let catalog_card = model_catalog_card(s, t);

    // 4. When an API fails (`ApiFallbackSettings.tsx`) + Custom API Endpoints
    let fallback_card = api_fallback_card(s, t, kit, overlays);
    let custom_ep_card = custom_endpoints_card(s, t, kit, overlays);

    col()
        .key("prov-tab-keys-body")
        .w_full()
        .gap(16.0)
        .child(pool_card)
        .children(voice_card)
        .child(catalog_card)
        .child(fallback_card)
        .child(custom_ep_card)
}

fn add_pool_key_form(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let prov_opts: Vec<DropdownOption> = API_POOL_PROVIDERS
        .iter()
        .map(|(id, label, _)| DropdownOption::simple(*id, *label))
        .collect();
    let scope_opts = vec![
        DropdownOption::simple("all", "All services (Global — Incode, Inagent, Insi, Chat)"),
        DropdownOption::simple("incode", "Incode only (Coding)"),
        DropdownOption::simple("inagent", "Inagent only (Personal Assistant & Agents)"),
        DropdownOption::simple("insi", "Insi only (Review & Checks)"),
    ];
    let scope_label = scope_opts
        .iter()
        .find(|o| o.id == s.providers.pool_scope)
        .map(|o| o.label.clone())
        .unwrap_or_else(|| "All services (Global)".into());

    let prov_dd = dropdown(
        "pool-prov-dd",
        t,
        kit,
        overlays,
        s.providers.pool_provider_dd_open,
        Placement::BottomStart,
        280.0,
        Some("API PROVIDER"),
        api_pool_provider_label(&s.providers.pool_provider),
        Some(ic::resolve_provider(&s.providers.pool_provider)),
        false,
        Some("Choose API provider"),
        &prov_opts,
        &s.providers.pool_provider,
        None,
        |s: &mut WatchmanState| {
            let next = !s.providers.pool_provider_dd_open;
            s.providers.close_dropdowns();
            s.providers.pool_provider_dd_open = next;
        },
        |s: &mut WatchmanState| s.providers.pool_provider_dd_open = false,
        |s: &mut WatchmanState, id| {
            let has_free = s
                .providers
                .snapshot
                .api_pool
                .as_ref()
                .and_then(|p| p.providers.iter().find(|x| x.id == id))
                .map(|x| x.has_free_tier)
                .unwrap_or(matches!(id.as_str(), "gemini" | "openrouter" | "zai"));
            s.providers.pool_provider = id;
            s.providers.pool_tier = if has_free { "free".into() } else { "paid".into() };
            s.providers.pool_provider_dd_open = false;
        },
    );

    let scope_dd = dropdown(
        "pool-scope-dd",
        t,
        kit,
        overlays,
        s.providers.pool_scope_dd_open,
        Placement::BottomStart,
        320.0,
        Some("SERVICE SCOPE"),
        scope_label,
        None,
        false,
        Some("Share across every service or dedicate to one"),
        &scope_opts,
        &s.providers.pool_scope,
        None,
        |s: &mut WatchmanState| {
            let next = !s.providers.pool_scope_dd_open;
            s.providers.close_dropdowns();
            s.providers.pool_scope_dd_open = next;
        },
        |s: &mut WatchmanState| s.providers.pool_scope_dd_open = false,
        |s: &mut WatchmanState, id| {
            s.providers.pool_scope = id;
            s.providers.pool_scope_dd_open = false;
        },
    );

    let tier_seg = segmented_tray(
        t,
        vec![
            segment_button(
                t,
                "pool-tier-free",
                "Free tier",
                s.providers.pool_tier == "free",
                |s: &mut WatchmanState, _| s.providers.pool_tier = "free".into(),
            ),
            segment_button(
                t,
                "pool-tier-paid",
                "Paid tier",
                s.providers.pool_tier == "paid",
                |s: &mut WatchmanState, _| s.providers.pool_tier = "paid".into(),
            ),
        ],
    );

    col()
        .w_full()
        .padding(14.0)
        .gap(10.0)
        .child(text("Add API key").font(typo::label()).color(t.content))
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
                        .child(text("Provider").font(typo::small()).color(t.content_muted))
                        .child(prov_dd),
                )
                .child(
                    col()
                        .gap(4.0)
                        .child(text("Key tier").font(typo::small()).color(t.content_muted))
                        .child(tier_seg),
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
                        .child(text("API key").font(typo::small()).color(t.content_muted))
                        .child(glass_input(
                            t,
                            kit,
                            "pool-key-input",
                            &s.providers.pool_key_input,
                            api_pool_provider_hint(&s.providers.pool_provider),
                            None,
                            |s: &mut WatchmanState| &mut s.providers.pool_key_input,
                        )),
                )
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(4.0)
                        .child(text("Label (optional)").font(typo::small()).color(t.content_muted))
                        .child(glass_input(
                            t,
                            kit,
                            "pool-label-input",
                            &s.providers.pool_label_input,
                            "e.g. Gemini Free #1",
                            None,
                            |s: &mut WatchmanState| &mut s.providers.pool_label_input,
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
                        .child(text("Service scope").font(typo::small()).color(t.content_muted))
                        .child(scope_dd),
                )
                .child(
                    col()
                        .w(120.0)
                        .gap(4.0)
                        .child(text("RPM (opt)").font(typo::small()).color(t.content_muted))
                        .child(glass_input(
                            t,
                            kit,
                            "pool-rpm-input",
                            &s.providers.pool_rpm_input,
                            "Auto",
                            None,
                            |s: &mut WatchmanState| &mut s.providers.pool_rpm_input,
                        )),
                )
                .child(
                    col()
                        .w(120.0)
                        .gap(4.0)
                        .child(text("Daily RPD").font(typo::small()).color(t.content_muted))
                        .child(glass_input(
                            t,
                            kit,
                            "pool-rpd-input",
                            &s.providers.pool_rpd_input,
                            "Auto",
                            None,
                            |s: &mut WatchmanState| &mut s.providers.pool_rpd_input,
                        )),
                ),
        )
        .child(
            row().w_full().center_y().child(button(
                t,
                "pool-add-btn",
                "Add key to pool",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                None,
                |s: &mut WatchmanState| s.providers_add_pool_key(),
            )),
        )
}

fn saved_pool_keys_block(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let keys = s
        .providers
        .snapshot
        .api_pool
        .as_ref()
        .map(|p| p.keys.as_slice())
        .unwrap_or(&[]);

    let scope_tabs = row().center_y().gap(4.0).children(
        [
            ("every", "All"),
            ("all", "Global"),
            ("incode", "Incode"),
            ("inagent", "Inagent"),
            ("insi", "Insi"),
        ]
        .into_iter()
        .map(|(id, label)| {
            tab_item(
                t,
                format!("pool-filter-{id}"),
                label,
                s.providers.pool_key_scope_filter == id,
                None,
                move |s: &mut WatchmanState| s.providers.pool_key_scope_filter = id.into(),
            )
        }),
    );

    let header = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(
            text(format!("Saved keys ({})", keys.len()))
                .font(typo::label())
                .color(t.content),
        )
        .child(scope_tabs);

    let filtered: Vec<(usize, &ApiPoolKeyStatus)> = keys
        .iter()
        .enumerate()
        .filter(|(_, k)| {
            s.providers.pool_key_scope_filter == "every"
                || k.scope == s.providers.pool_key_scope_filter
        })
        .collect();

    let mut body = col().w_full().gap(6.0);
    if s.providers.snapshot.api_pool.is_none() {
        body = body.child(
            text("Start local inmem :9180 to inspect and manage pooled API keys.")
                .font(typo::small())
                .color(t.content_faint),
        );
    } else if filtered.is_empty() {
        body = body.child(
            text("No pooled keys in this scope yet. Add keys above to enable automatic serial 429 fallback.")
                .font(typo::small())
                .color(t.content_faint)
                .wrap(),
        );
    } else {
        for (idx, entry) in filtered {
            body = body.child(saved_pool_key_row(s, t, idx, entry));
        }
    }

    col()
        .w_full()
        .padding(14.0)
        .gap(10.0)
        .child(header)
        .child(body)
}

fn saved_pool_key_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    idx: usize,
    entry: &ApiPoolKeyStatus,
) -> El {
    let rpd_part = match entry.rpd_limit {
        Some(lim) => format!(" · {}/{lim}/day", entry.rpd_used),
        None => format!(" · {} today", entry.rpd_used),
    };
    let usage_str = format!("{}/{} RPM{rpd_part}", entry.rpm_used, entry.rpm_limit);
    let (status_txt, status_col) = if entry.ready {
        ("Ready".to_string(), t.sage)
    } else if entry.cooldown_secs > 0 {
        let cd = if entry.cooldown_secs >= 60 {
            let mins = entry.cooldown_secs / 60;
            let secs = entry.cooldown_secs % 60;
            if mins >= 60 {
                format!("{}h {}m", mins / 60, mins % 60)
            } else if secs > 0 {
                format!("{mins}m {secs}s")
            } else {
                format!("{mins}m")
            }
        } else {
            format!("{}s", entry.cooldown_secs)
        };
        (format!("Resets in {cd}"), t.skill)
    } else {
        ("Limit reached".to_string(), t.skill)
    };

    let mut meta_row = row()
        .center_y()
        .gap(6.0)
        .child(text(format!("#{}", idx + 1)).font(typo::mono()).color(t.content_faint))
        .child(glass_icon(t, ic::resolve_provider(&entry.provider), 13.5, t.content))
        .child(
            text(if s.mask_emails {
                "••••••".into()
            } else {
                entry.label.clone()
            })
            .font(typo::label())
            .color(t.content),
        )
        .child(badge(
            t,
            entry.tier.to_uppercase(),
            if entry.tier == "free" { t.sage } else { t.accent },
        ))
        .child(badge(t, entry.scope.clone(), t.content_muted))
        .child(
            text(if s.mask_emails {
                "••••".into()
            } else {
                entry.masked_key.clone()
            })
            .font(typo::mono())
            .color(t.content_faint),
        );

    if let Some(err) = entry.last_error.clone() {
        let lbl = entry.label.clone();
        meta_row = meta_row.child(button(
            t,
            format!("pool-key-err-{}", entry.id),
            "Error",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            Some("Inspect last key error in Notifications"),
            move |s: &mut WatchmanState| {
                s.push_notice(
                    NoticeKind::Warning,
                    format!("{lbl} error"),
                    Some(err.clone()),
                    Some("api-pool"),
                );
            },
        ));
    }

    let id_reset = entry.id.clone();
    let id_rm = entry.id.clone();
    let mut actions = row().center_y().gap(6.0);
    if !entry.ready || entry.cooldown_secs > 0 {
        actions = actions.child(button(
            t,
            format!("pool-key-reset-{}", entry.id),
            "Reset",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            move |s: &mut WatchmanState| s.providers_reset_pool_key(id_reset.clone()),
        ));
    }
    actions = actions.child(button(
        t,
        format!("pool-key-rm-{}", entry.id),
        "Remove",
        ButtonKind::Secondary,
        ButtonSize::Sm,
        None,
        None,
        None,
        move |s: &mut WatchmanState| s.providers_remove_pool_key(id_rm.clone()),
    ));

    row()
        .key(format!("pool-key-row-{}", entry.id))
        .w_full()
        .px(10.0)
        .py(8.0)
        .radius(dim::RADIUS_CHIP)
        .fill(t.content.alpha(0.03))
        .border(t.hair, t.stroke)
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(3.0)
                .child(meta_row)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(text(usage_str).font(typo::small()).color(t.content_muted))
                        .child(status_dot(status_col, 5.5, None))
                        .child(text(status_txt).font(typo::small()).color(status_col)),
                ),
        )
        .child(actions)
}

fn model_catalog_card(s: &WatchmanState, t: &WatchmanTheme) -> El {
    // Count live models per modality across active provider & tier filters
    let (mut total_cnt, mut llm_cnt, mut voice_cnt, mut image_cnt, mut video_cnt) =
        (0usize, 0usize, 0usize, 0usize, 0usize);
    if let Some(pool) = s.providers.snapshot.api_pool.as_ref() {
        for prov in &pool.providers {
            if s.providers.catalog_filter != "all" && prov.id != s.providers.catalog_filter {
                continue;
            }
            for m in &prov.models {
                if s.providers.free_only_models && !m.free_available {
                    continue;
                }
                total_cnt += 1;
                match m.modality {
                    ApiModelModality::Llm => llm_cnt += 1,
                    ApiModelModality::Voice => voice_cnt += 1,
                    ApiModelModality::Image => image_cnt += 1,
                    ApiModelModality::Video => video_cnt += 1,
                }
            }
        }
    }

    // 1. Modality segment bar: All · LLM · Voice · Image · Video
    let modality_bar = row().center_y().gap(4.0).children(
        [
            ("all", "All", total_cnt),
            ("llm", "LLM", llm_cnt),
            ("voice", "Voice", voice_cnt),
            ("image", "Image", image_cnt),
            ("video", "Video", video_cnt),
        ]
        .into_iter()
        .map(|(id, label, count)| {
            let count_str = count.to_string();
            tab_item(
                t,
                format!("cat-mod-{id}"),
                label,
                s.providers.catalog_modality == id,
                (count > 0).then_some(count_str.as_str()),
                move |s: &mut WatchmanState| s.providers.catalog_modality = id.into(),
            )
        }),
    );

    // 2. Provider filter bar
    let mut filter_bar = row().center_y().gap(4.0).child(tab_item(
        t,
        "cat-filter-all",
        "All",
        s.providers.catalog_filter == "all",
        None,
        |s: &mut WatchmanState| s.providers.catalog_filter = "all".into(),
    ));
    for (id, short) in [
        ("gemini", "Gemini"),
        ("openai", "OpenAI"),
        ("openrouter", "OpenRouter"),
        ("anthropic", "Anthropic"),
        ("zai", "Z.ai"),
        ("fal", "Fal"),
        ("runware", "Runware"),
        ("atlascloud", "Atlas"),
    ] {
        filter_bar = filter_bar.child(tab_item(
            t,
            format!("cat-filter-{id}"),
            short,
            s.providers.catalog_filter == id,
            None,
            move |s: &mut WatchmanState| s.providers.catalog_filter = id.into(),
        ));
    }

    let controls = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    text("LIVE API MODELS · LLM · VOICE · IMAGE · VIDEO")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(info_tooltip(
                    t,
                    "Models are fetched live from each provider's /models API (never hardcoded). Public catalogs (OpenRouter, Fal.ai) load immediately; key-gated APIs load live once you save a key above.",
                )),
        )
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(text("Free only").font(typo::small()).color(t.content_muted))
                .child(toggle(
                    t,
                    "cat-free-only",
                    "Show free-eligible models only",
                    s.providers.free_only_models,
                    |s: &mut WatchmanState, _| {
                        s.providers.free_only_models = !s.providers.free_only_models;
                    },
                )),
        );

    let mut inner = col()
        .w_full()
        .padding(14.0)
        .gap(10.0)
        .child(modality_bar)
        .child(glass_divider(t))
        .child(filter_bar);

    if let Some(pool) = s.providers.snapshot.api_pool.as_ref() {
        let mut live_shown = 0usize;
        let mut key_needed: Vec<&ApiPoolProvider> = Vec::new();

        for prov in &pool.providers {
            if s.providers.catalog_filter != "all" && prov.id != s.providers.catalog_filter {
                continue;
            }
            if prov.models.is_empty() {
                key_needed.push(prov);
                continue;
            }
            let models: Vec<&ApiPoolModel> = prov
                .models
                .iter()
                .filter(|m| !s.providers.free_only_models || m.free_available)
                .filter(|m| {
                    s.providers.catalog_modality == "all"
                        || m.modality.as_str() == s.providers.catalog_modality
                })
                .collect();
            if models.is_empty() {
                continue;
            }
            live_shown += 1;
            inner = inner.child(provider_catalog_block(
                prov,
                &models,
                s.providers.catalog_modality == "all",
                t,
            ));
        }

        if live_shown == 0 && key_needed.is_empty() {
            inner = inner.child(
                text("No live models match this modality / provider / tier filter.")
                    .font(typo::small())
                    .color(t.content_faint),
            );
        }

        // Compact honest strip for key-gated providers that have no saved key yet
        if !key_needed.is_empty() {
            let mut gated = col()
                .w_full()
                .gap(4.0)
                .pt(4.0)
                .child(
                    text("ADD AN API KEY ABOVE TO FETCH LIVE MODELS")
                        .font(typo::section_title())
                        .color(t.content_faint),
                );
            for prov in key_needed {
                gated = gated.child(
                    row()
                        .w_full()
                        .px(10.0)
                        .py(6.0)
                        .radius(dim::RADIUS_CHIP)
                        .fill(t.content.alpha(0.025))
                        .border(t.hair, t.stroke)
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            row()
                                .center_y()
                                .gap(6.0)
                                .child(glass_icon(t, ic::resolve_provider(&prov.id), 13.5, t.content_muted))
                                .child(text(prov.name.clone()).font(typo::small()).color(t.content_secondary))
                                .child(text(prov.env_var.clone()).font(typo::mono()).color(t.content_faint)),
                        )
                        .child(badge(
                            t,
                            if prov.has_free_key || prov.has_paid_key {
                                "Click Refresh"
                            } else {
                                "Key required"
                            },
                            t.content_faint,
                        )),
                );
            }
            inner = inner.child(gated);
        }
    } else {
        inner = inner.child(
            text("Connect local inmem :9180 to fetch live API model catalogs and limits.")
                .font(typo::small())
                .color(t.content_faint),
        );
    }

    col()
        .w_full()
        .gap(8.0)
        .child(controls)
        .child(glass_card(t, inner))
}

fn modality_color(m: ApiModelModality, t: &WatchmanTheme) -> rune::Color {
    match m {
        ApiModelModality::Llm => t.accent,
        ApiModelModality::Voice => t.sage,
        ApiModelModality::Image => t.skill,
        ApiModelModality::Video => t.logo,
    }
}

fn provider_catalog_block(
    prov: &ApiPoolProvider,
    models: &[&ApiPoolModel],
    group_by_modality: bool,
    t: &WatchmanTheme,
) -> El {
    let source_badge = badge(t, format!("Live · {}", models.len()), t.sage);

    let mut sections = col().w_full().gap(8.0);
    if group_by_modality {
        for modality in ApiModelModality::ALL {
            let subset: Vec<&ApiPoolModel> = models
                .iter()
                .copied()
                .filter(|m| m.modality == modality)
                .collect();
            if subset.is_empty() {
                continue;
            }
            sections = sections.child(
                col()
                    .w_full()
                    .gap(4.0)
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(badge(t, modality.label(), modality_color(modality, t)))
                            .child(
                                text(format!("{} live", subset.len()))
                                    .font(typo::small())
                                    .color(t.content_faint),
                            ),
                    )
                    .child(models_table(prov, &subset, 8, t)),
            );
        }
    } else {
        sections = sections.child(models_table(prov, models, 20, t));
    }

    col()
        .w_full()
        .gap(6.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(glass_icon(t, ic::resolve_provider(&prov.id), 14.0, t.content))
                        .child(text(prov.name.clone()).font(typo::label()).color(t.content))
                        .child(text(prov.env_var.clone()).font(typo::mono()).color(t.content_faint))
                        .child(source_badge),
                )
                .child(
                    text(if prov.has_free_key && prov.has_paid_key {
                        "Free + Paid keys"
                    } else if prov.has_free_key {
                        "Free key active"
                    } else if prov.has_paid_key {
                        "Paid key active"
                    } else {
                        "No key saved"
                    })
                    .font(typo::small())
                    .color(t.content_faint),
                ),
        )
        .child(sections)
}

fn models_table(
    prov: &ApiPoolProvider,
    models: &[&ApiPoolModel],
    limit: usize,
    t: &WatchmanTheme,
) -> El {
    let mut table = col()
        .w_full()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .border(t.hair, t.stroke);

    for (idx, m) in models.iter().take(limit).enumerate() {
        if idx > 0 {
            table = table.child(glass_divider(t));
        }
        let subtitle = if m.context_window > 0 {
            format!("{} · {} ctx", m.id, format_context(m.context_window))
        } else if let Some(cat) = m.category.as_deref() {
            format!("{} · {cat}", m.id)
        } else {
            m.id.clone()
        };
        let free_str = if m.free_available {
            format!(
                "{} RPM · {}/day",
                m.free_rpm.map(|v| v.to_string()).unwrap_or_else(|| "—".into()),
                m.free_rpd.map(|v| v.to_string()).unwrap_or_else(|| "—".into())
            )
        } else {
            "Paid".into()
        };
        let (st_text, st_col) = if m.available_now {
            ("Ready", t.sage)
        } else if prov.has_free_key || prov.has_paid_key {
            ("Needs paid / cooldown", t.skill)
        } else {
            ("Add key", t.content_faint)
        };

        table = table.child(
            row()
                .w_full()
                .px(10.0)
                .py(7.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(1.0)
                        .child(
                            row()
                                .center_y()
                                .gap(6.0)
                                .child(
                                    text(if m.label.is_empty() { m.id.clone() } else { m.label.clone() })
                                        .font(typo::small())
                                        .color(t.content)
                                        .truncate(),
                                )
                                .child(badge(t, m.modality.label(), modality_color(m.modality, t))),
                        )
                        .child(
                            text(subtitle)
                                .font(typo::mono())
                                .color(t.content_faint)
                                .truncate(),
                        ),
                )
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(text(free_str).font(typo::mono()).color(t.content_muted))
                        .child(badge(t, st_text, st_col)),
                ),
        );
    }
    table
}


fn format_context(tokens: u64) -> String {
    if tokens >= 1_000_000 {
        let m = tokens as f64 / 1_000_000.0;
        if tokens.is_multiple_of(1_000_000) {
            format!("{}M", tokens / 1_000_000)
        } else {
            format!("{m:.1}M")
        }
    } else if tokens >= 1_000 {
        format!("{}K", (tokens + 500) / 1_000)
    } else {
        tokens.to_string()
    }
}
