//! Settings › Providers › Keys tab: Global API Key Pool (`inmem /v1/memory/agents/api-pool`),
//! Google Realtime Voice services, and live Free vs Paid model catalog.

#![forbid(unsafe_code)]

// Import `el` alongside layout primitives so badge wrappers can set `shrink_by(0.0)`.
use rune::{El, col, el, row, text};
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

/// Topic: api provider models
/// Renders the Settings › Providers › Keys tab: Global API Key Pool, Google Realtime Voice services,
/// live model catalog, API fallback ordering, and custom OpenAI/Anthropic endpoints.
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
    // Truncate long limit strings and put full Free / Paid / Fallback details in tooltips so
    // rows never collide with the Ready badge or look cluttered.
    let voice_card = pool
        .filter(|p| !p.google_voice_services.is_empty())
        .map(|p| {
            let mut list = col().w_full().padding(12.0).gap(6.0);
            for svc in &p.google_voice_services {
                // Format `Option<String>` use_case alongside Free/Paid/Fallback limits for the tooltip.
                let use_case = svc
                    .use_case
                    .as_deref()
                    .map(str::trim)
                    .filter(|u| !u.is_empty());
                let mut tip_lines = Vec::new();
                if let Some(uc) = use_case {
                    tip_lines.push(uc.to_string());
                }
                tip_lines.push(format!("Free: {}", svc.free_limit));
                tip_lines.push(format!("Paid: {}", svc.paid_limit));
                if !svc.fallback.trim().is_empty() {
                    tip_lines.push(format!("Fallback: {}", svc.fallback.trim()));
                }
                let full_tip = tip_lines.join("\n");
                let compact_sub = if let Some(uc) = use_case {
                    uc.to_string()
                } else {
                    format!("Free: {} · Paid: {}", svc.free_limit, svc.paid_limit)
                };
                list = list.child(
                    row()
                        .w_full()
                        .padding(10.0)
                        .radius(dim::RADIUS_CHIP)
                        .fill(t.content.alpha(0.03))
                        .border(t.hair, t.stroke)
                        .center_y()
                        .justify_between()
                        .gap(10.0)
                        .help(full_tip.clone())
                        .child(
                            col()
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
                                            text(svc.name.clone())
                                                .font(typo::label())
                                                .color(t.content)
                                                .truncate(),
                                        )
                                        .child(el().shrink_by(0.0).child(badge(t, "Free + Paid", t.sage)))
                                        .child(
                                            text(svc.model.clone())
                                                .font(typo::mono())
                                                .color(t.content_faint)
                                                .truncate(),
                                        ),
                                )
                                .child(
                                    text(compact_sub)
                                        .font(typo::small())
                                        .color(t.content_muted)
                                        .truncate(),
                                ),
                        )
                        .child(
                            row()
                                .shrink_by(0.0)
                                .center_y()
                                .gap(6.0)
                                .child(info_tooltip(t, full_tip))
                                .child(badge(
                                    t,
                                    if svc.ready {
                                        format!("Ready ({})", svc.active_keys)
                                    } else {
                                        "Add Gemini key".into()
                                    },
                                    if svc.ready { t.sage } else { t.content_faint },
                                )),
                        ),
                );
            }
            col()
                .w_full()
                .gap(8.0)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(
                            text("GOOGLE REALTIME VOICE & MEETING SERVICES")
                                .font(typo::section_title())
                                .color(t.content_faint),
                        )
                        .child(info_tooltip(
                            t,
                            "Powered by your Gemini API keys above. Consumes Free-tier quotas first (rotating serially across keys) and falls back silently to local on-device Voice/STT/TTS when limits hit or offline.",
                        )),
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

/// Topic: api provider models
/// Renders the form to add a new free or paid API key to the global multi-provider key pool.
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
            // Default to Free tier for all providers with an official free API tier.
            let has_free = s
                .providers
                .snapshot
                .api_pool
                .as_ref()
                .and_then(|p| p.providers.iter().find(|x| x.id == id))
                .map(|x| x.has_free_tier)
                // Include Alibaba Model Studio alongside the other official free-tier API gateways.
                .unwrap_or(matches!(
                    id.as_str(),
                    "gemini" | "openrouter" | "zai" | "groq" | "cerebras" | "kilo" | "nvidia" | "alibaba"
                ));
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

/// Topic: api provider models
/// Renders one saved API pool key row with tier, scope, live RPM/RPD usage, cooldown reset, and remove controls.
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

    // Keep row actions non-shrinking so long labels or error badges never push buttons off-edge.
    let id_reset = entry.id.clone();
    let id_rm = entry.id.clone();
    let mut actions = row().shrink_by(0.0).center_y().gap(6.0);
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
        // Allow the key metadata column to shrink and truncate cleanly inside narrow windows.
        .child(
            col()
                .grow(1.0)
                .shrink()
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

/// Topic: api provider models
/// Renders the filterable live API model catalog card across LLM, Voice, Image, and Video modalities.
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

    // 2. Provider filter bar (horizontally scrollable so all 14 API providers never clip on the right)
    let mut filter_bar = row()
        .w_full()
        .center_y()
        .gap(4.0)
        .scroll_x()
        .scroll_x_wheel(true)
        .child(tab_item(
            t,
            "cat-filter-all",
            "All",
            s.providers.catalog_filter == "all",
            None,
            |s: &mut WatchmanState| s.providers.catalog_filter = "all".into(),
        ));
    // Include Alibaba Model Studio and DeepSeek filter chips in the live catalog bar.
    for (id, short) in [
        ("gemini", "Gemini"),
        ("openai", "OpenAI"),
        ("openrouter", "OpenRouter"),
        ("anthropic", "Anthropic"),
        ("zai", "Z.ai"),
        ("groq", "Groq"),
        ("cerebras", "Cerebras"),
        ("kilo", "Kilo"),
        ("nvidia", "NVIDIA"),
        ("alibaba", "Alibaba"),
        ("deepseek", "DeepSeek"),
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

/// Topic: api provider models
/// Renders one API provider's model catalog block, keeping free/ready models at the top and
/// showing all models when the user has a saved key instead of truncating at 8 rows.
fn provider_catalog_block(
    prov: &ApiPoolProvider,
    models: &[&ApiPoolModel],
    group_by_modality: bool,
    t: &WatchmanTheme,
) -> El {
    let is_live = prov.catalog_source.as_deref() == Some("live_api");
    let source_badge = if is_live {
        badge(t, format!("Live · {}", models.len()), t.sage)
    } else if let Some(err) = prov.catalog_error.as_deref().filter(|e| !e.trim().is_empty()) {
        badge(t, format!("Fallback · {} ({err})", models.len()), t.skill)
    } else {
        badge(t, format!("Catalog · {}", models.len()), t.skill)
    };

    let mut sorted: Vec<&ApiPoolModel> = models.to_vec();
    sorted.sort_by(|a, b| {
        b.available_now
            .cmp(&a.available_now)
            .then_with(|| b.free_available.cmp(&a.free_available))
            .then_with(|| a.id.to_ascii_lowercase().cmp(&b.id.to_ascii_lowercase()))
    });

    let has_key = prov.has_free_key || prov.has_paid_key;
    let table_limit = if has_key { 60 } else { 12 };
    let free_count = sorted.iter().filter(|m| m.free_available).count();

    let mut sections = col().w_full().gap(8.0);
    if group_by_modality {
        for modality in ApiModelModality::ALL {
            let subset: Vec<&ApiPoolModel> = sorted
                .iter()
                .copied()
                .filter(|m| m.modality == modality)
                .collect();
            if subset.is_empty() {
                continue;
            }
            let free_sub = subset.iter().filter(|m| m.free_available).count();
            let count_note = if free_sub > 0 {
                format!("{} models · {} free", subset.len(), free_sub)
            } else {
                format!("{} models", subset.len())
            };
            sections = sections.child(
                col()
                    .w_full()
                    .gap(4.0)
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(badge(t, modality.label(), modality_color(modality, t)))
                            .child(text(count_note).font(typo::small()).color(t.content_faint)),
                    )
                    .child(models_table(prov, &subset, table_limit, t)),
            );
        }
    } else {
        sections = sections.child(models_table(prov, &sorted, table_limit, t));
    }

    let mut header_left = row()
        .center_y()
        .gap(6.0)
        .child(glass_icon(t, ic::resolve_provider(&prov.id), 14.0, t.content))
        .child(text(prov.name.clone()).font(typo::label()).color(t.content))
        .child(text(prov.env_var.clone()).font(typo::mono()).color(t.content_faint))
        .child(source_badge);
    if free_count > 0 {
        header_left = header_left.child(badge(t, format!("{free_count} Free"), t.sage));
    }

    col()
        .w_full()
        .gap(6.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(header_left)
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

/// Topic: api provider models
/// Renders the per-model rows showing `Free` tier eligibility, RPM/RPD limits, and key readiness.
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
            match (m.free_rpm, m.free_rpd) {
                (Some(rpm), Some(rpd)) => format!("{rpm} RPM · {rpd}/day"),
                (Some(rpm), None) => format!("{rpm} RPM"),
                (None, Some(rpd)) => format!("{rpd}/day"),
                (None, None) => "Free tier".into(),
            }
        } else {
            "Paid only".into()
        };
        // Show `Free · No key` for Kilo Gateway free models that run anonymously without a saved key.
        let (st_text, st_col) = if m.available_now {
            if prov.id == "kilo" && m.free_available && !prov.has_free_key && !prov.has_paid_key {
                ("Free · No key", t.sage)
            } else if m.free_available && prov.has_free_key && !prov.has_paid_key {
                ("Free · Ready", t.sage)
            } else {
                ("Ready", t.sage)
            }
        } else if !m.free_available && prov.has_free_key && !prov.has_paid_key {
            ("Needs paid key", t.skill)
        } else if prov.has_free_key || prov.has_paid_key {
            ("Cooling down / limit", t.skill)
        } else if m.free_available {
            ("Add free key", t.content_faint)
        } else {
            ("Add paid key", t.content_faint)
        };

        let mut title_row = row()
            .center_y()
            .gap(6.0)
            .child(
                text(if m.label.is_empty() { m.id.clone() } else { m.label.clone() })
                    .font(typo::small())
                    .color(t.content)
                    .truncate(),
            )
            .child(badge(t, m.modality.label(), modality_color(m.modality, t)));
        if m.free_available {
            title_row = title_row.child(badge(t, "Free", t.sage));
        }

        // Put full model ID, context window, paid RPM, and pricing notes in a hover tooltip
        // so the row stays crisp and never collides with the status badge.
        let mut tip_parts = vec![format!("Model ID: {}", m.id)];
        if m.context_window > 0 {
            tip_parts.push(format!("Context: {} tokens", format_context(m.context_window)));
        }
        if m.free_available {
            tip_parts.push(format!("Free tier: {free_str}"));
        } else {
            tip_parts.push("Tier: Paid API key required".into());
        }
        if m.paid_rpm > 0 {
            tip_parts.push(format!("Paid limit: {} RPM", m.paid_rpm));
        }
        if let Some(note) = m.pricing_note.as_deref().filter(|n| !n.trim().is_empty()) {
            tip_parts.push(format!("Pricing: {}", note.trim()));
        }
        let row_tip = tip_parts.join("\n");

        table = table.child(
            row()
                .w_full()
                .px(10.0)
                .py(7.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .help(row_tip)
                .child(
                    col()
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .gap(1.0)
                        .child(title_row)
                        .child(
                            text(subtitle)
                                .font(typo::mono())
                                .color(t.content_faint)
                                .truncate(),
                        ),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(8.0)
                        .child(
                            text(free_str)
                                .font(typo::mono())
                                .color(if m.free_available {
                                    t.sage
                                } else {
                                    t.content_muted
                                }),
                        )
                        .child(badge(t, st_text, st_col)),
                ),
        );
    }
    if models.len() > limit {
        table = table.child(glass_divider(t)).child(
            row().w_full().px(10.0).py(6.0).child(
                text(format!(
                    "+ {} more models — toggle Free only or filter by modality to narrow",
                    models.len() - limit
                ))
                .font(typo::small())
                .color(t.content_faint),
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

#[cfg(test)]
mod tests {
    use super::*;

    /// Topic: tests
    /// Verifies Keys catalog renders all saved-key Z.ai models (including free Flash past index 8),
    /// Kilo zero-key free models, and Google Realtime Voice rows with tooltips without panicking.
    #[test]
    fn renders_saved_key_free_models_and_google_voice_tooltips() {
        let mut s = WatchmanState::default();
        let mut zai_models = Vec::new();
        for i in 0..10 {
            zai_models.push(ApiPoolModel {
                id: format!("glm-4.{i}"),
                label: format!("GLM 4.{i}"),
                free_available: false,
                available_now: false,
                ..Default::default()
            });
        }
        zai_models.push(ApiPoolModel {
            id: "glm-5.3-flash".into(),
            label: "GLM 5.3 Flash".into(),
            free_available: true,
            free_rpm: Some(10),
            free_rpd: Some(500),
            available_now: true,
            ..Default::default()
        });
        s.providers.snapshot.api_pool = Some(watchman_engine::ApiPoolSnapshot {
            providers: vec![
                ApiPoolProvider {
                    id: "zai".into(),
                    name: "Z.ai API".into(),
                    has_free_tier: true,
                    has_free_key: true,
                    catalog_source: Some("live_api".into()),
                    models: zai_models,
                    ..Default::default()
                },
                ApiPoolProvider {
                    id: "kilo".into(),
                    name: "Kilo Gateway API".into(),
                    has_free_tier: true,
                    catalog_source: Some("live_api".into()),
                    models: vec![ApiPoolModel {
                        id: "kilo-auto/free".into(),
                        label: "Kilo Auto Free".into(),
                        free_available: true,
                        available_now: true,
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            ],
            google_voice_services: vec![watchman_engine::GoogleVoiceServiceStatus {
                id: "gemini-live".into(),
                name: "Gemini Live".into(),
                model: "gemini-2.5-flash-native-audio-preview".into(),
                use_case: Some("Realtime voice and vision".into()),
                free_available: true,
                free_limit: "AI Studio Free tier (3 concurrent sessions)".into(),
                paid_limit: "1,000 RPM on Paid Gemini API key".into(),
                fallback: "Local Whisper + Incord TTS".into(),
                ready: true,
                active_keys: 1,
            }],
            ..Default::default()
        });
        let t = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
        let kit = Kit::neutral(true);
        let mut overlays = Vec::new();
        let _root = view(&s, &t, &kit, &mut overlays);
        assert_eq!(format_context(1_000_000), "1M");
        assert_eq!(format_context(128_000), "128K");
    }
}
