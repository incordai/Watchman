//! Session & Chat composer popovers:
//! - Plus Message Modes (`ComposerPlusMenu.tsx`)
//! - Unified ModelPicker (`ModelPicker.tsx` + `ModelFlyoutAccountBar.tsx` + `ModelFlyoutCompanyBar`):
//!     * Inline Effort (`Low / Med / High / Max`) + Fast toggle INSIDE the selector (not a separate button)
//!     * Multi-account switcher bar with EVERY account & live 5h/7d limit bars (`claude`, `codex`, `antigravity`)
//!     * Incode API company icon filter bar + grouped API models from live Global API Key Pool
//!     * Disabled gating for unsigned-in / exhausted / $0-credit / missing-key models
//! - Proxy Authority (`AccessPicker.tsx`)

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use rune::{Color, El, Icon, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{ProviderUsageItem, UsageWindow};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, dropdown_trigger, glass_icon, glass_input,
    glass_popover, glass_vdivider, icon_button, menu_divider, status_dot,
    with_glass_pressed_edge,
};
use watchman_theme::{WatchmanTheme, dim, srgb, typo};

// Re-export extracted Plus and Proxy popovers so composer callers remain unchanged.
pub(super) use super::pickers_menus::{plus_menu_popover, proxy_picker_popover_compact};
use crate::state::{IncodeApiModelEntry, SessionPopover, UmaPopover, WatchmanState};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum ModelPickerTarget {
    Session,
    UmaChat,
}

/// Exact Watchman unified `ModelPicker.tsx`:
/// - ONE composer trigger button showing `[Icon] [Model Name] [Effort]` (no separate Effort button)
/// - Inline Effort (`Low / Med / High / Max`) + Fast toggle right inside the selector
/// - Multi-account bar (`ModelFlyoutAccountBar`) showing ALL accounts & their live 5h/7d limits
/// - Incode tab showing ALL API companies with their real SVG icons + live-fetched models
///
/// Compact/responsive variant of `model_picker_popover`: when `icon_only` is true (narrow/split
/// pane), renders just the active provider/model icon with the full model + effort tooltip.
pub(crate) fn model_picker_popover_compact(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    placement: Placement,
    icon_only: bool,
) -> El {
    model_picker_popover_for(s, t, kit, overlays, placement, ModelPickerTarget::Session, icon_only)
}

/// Same 100% unified Watchman `ModelPicker.tsx` for UMA Chat (`syncActiveCli = false`):
/// exposes EVERY CLI, account, Incode API company, Favorite, Effort & Fast option just like Session,
/// while storing the chosen model independently for Chat (`uma_select_model`).
pub(crate) fn chat_model_picker_popover_compact(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    placement: Placement,
    icon_only: bool,
) -> El {
    model_picker_popover_for(s, t, kit, overlays, placement, ModelPickerTarget::UmaChat, icon_only)
}

/// Topic: workspace model picker
/// Renders the unified Model Picker popover for Station (`Incode`) or Chat (`API Keys`).
fn model_picker_popover_for(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    placement: Placement,
    target: ModelPickerTarget,
    icon_only: bool,
) -> El {
    let is_chat = target == ModelPickerTarget::UmaChat;
    let cur_agent = if is_chat {
        s.uma_effective_agent()
    } else {
        s.selected_agent.clone()
    };
    let cur_model = if is_chat {
        s.uma_effective_model()
    } else {
        s.selected_model.clone()
    };
    let active_icon = if is_chat {
        if let Some(route) = WatchmanState::api_route_of(&cur_model) {
            ic::resolve_provider(&route)
        } else if !cur_agent.is_empty() {
            ic::resolve_provider(&cur_agent)
        } else {
            &ic::INCORD_MARK
        }
    } else {
        s.active_model_icon()
    };
    let base_label = if is_chat {
        s.uma_model_label()
    } else {
        s.active_model_label()
    };
    let active_eff = s.effective_effort_for(&cur_agent, Some(&cur_model));
    let active_fast = s.fast_mode && s.supports_fast_for(&cur_agent, Some(&cur_model));
    let trigger_label = match (active_eff, active_fast) {
        (Some(e), true) => format!("{base_label} · {} · Fast", e.short_label()),
        (Some(e), false) => format!("{base_label} · {}", e.short_label()),
        (None, true) => format!("{base_label} · Fast"),
        (None, false) => base_label,
    };

    let pop_open = if is_chat {
        s.uma.active_popover == Some(UmaPopover::Model)
    } else {
        s.active_popover == Some(SessionPopover::Model)
    };
    let trigger_key = if is_chat {
        "uma-chat-model-trigger"
    } else {
        "comp-model"
    };
    let pop_key = if is_chat {
        "uma-chat-model-pop"
    } else {
        "comp-model-pop"
    };

    let trigger_tip = if is_chat {
        format!("{trigger_label} — Switch UMA Chat AI model, provider account, API company, or reasoning effort")
    } else {
        format!("{trigger_label} — Switch model, provider account, API company, or reasoning effort")
    };
    let trigger = dropdown_trigger(
        t,
        trigger_key,
        if icon_only { String::new() } else { trigger_label },
        Some(active_icon),
        s.fast_mode || cur_agent.is_empty(),
        pop_open,
        Some(trigger_tip.as_str()),
        move |s: &mut WatchmanState| {
            if is_chat {
                s.uma.toggle_popover(UmaPopover::Model);
            } else {
                s.toggle_popover(SessionPopover::Model);
            }
        },
    );

    // Chat-isolated vs Session picker UI state (never cross-mutates Workspace Session!)
    let active_provider_tab: &str = if is_chat {
        s.uma.chat_provider_tab.as_str()
    } else {
        s.model_provider_tab.as_str()
    };
    let active_company_filter: Option<&str> = if is_chat {
        s.uma.chat_api_company_filter.as_deref()
    } else {
        s.model_api_company_filter.as_deref()
    };
    let active_model_search = if is_chat {
        &s.uma.chat_model_search
    } else {
        &s.model_search
    };

    // ── Top unified Effort & Fast control strip (dynamic per active provider/model!) ──
    let eff_provider = if active_provider_tab != "all" && active_provider_tab != "favorites" {
        active_provider_tab
    } else {
        cur_agent.as_str()
    };
    let eff_model = (WatchmanState::normalize_provider_id(eff_provider)
        == WatchmanState::normalize_provider_id(&cur_agent)
        && !cur_model.is_empty())
    .then_some(cur_model.as_str());
    let effort_bar = inline_effort_bar(s, t, eff_provider, eff_model);

    // ── Left Provider Rail ──
    let mut rail = col()
        .w(128.0)
        .padding(6.0)
        .gap(2.0)
        .fill(t.content.alpha(0.03))
        .child(provider_tab(
            t,
            if is_chat { "chat-prov-all" } else { "prov-all" },
            "All",
            None,
            active_provider_tab == "all",
            true,
            move |s: &mut WatchmanState| {
                if is_chat {
                    s.uma.chat_provider_tab = "all".into();
                    s.uma.chat_api_company_filter = None;
                } else {
                    s.model_provider_tab = "all".into();
                    s.model_api_company_filter = None;
                }
            },
        ))
        .child(provider_tab(
            t,
            if is_chat { "chat-prov-fav" } else { "prov-fav" },
            "Favorites",
            Some(&ic::STAR),
            active_provider_tab == "favorites",
            !s.favorite_models.is_empty(),
            move |s: &mut WatchmanState| {
                if is_chat {
                    s.uma.chat_provider_tab = "favorites".into();
                    s.uma.chat_api_company_filter = None;
                } else {
                    s.model_provider_tab = "favorites".into();
                    s.model_api_company_filter = None;
                }
            },
        ));

    let mut sorted_agents: Vec<&watchman_engine::AgentProviderInfo> = s
        .engine
        .agents
        .iter()
        .filter(|a| !a.is_api && !a.name.starts_with("api:"))
        // Incode is a coding harness: show it in the Station/Session selector only, never in Chat.
        .filter(|a| !is_chat || WatchmanState::normalize_provider_id(&a.name) != "incode")
        .collect();
    sorted_agents.sort_by_key(|a| watchman_engine::harness_sort_rank(&a.name));

    let incode_api_entries = s.incode_api_models();
    let has_incode_agent = sorted_agents
        .iter()
        .any(|a| WatchmanState::normalize_provider_id(&a.name) == "incode");

    if !sorted_agents.is_empty() || !incode_api_entries.is_empty() {
        rail = rail.child(menu_divider(t));
        for prov in &sorted_agents {
            let pname = prov.name.clone();
            let active = active_provider_tab == prov.name
                || WatchmanState::normalize_provider_id(active_provider_tab)
                    == WatchmanState::normalize_provider_id(&prov.name);
            let ready = prov.installed && s.provider_unavailable_reason(&prov.name).is_none();
            rail = rail.child(provider_tab(
                t,
                if is_chat {
                    format!("chat-prov-{}", prov.name)
                } else {
                    format!("prov-{}", prov.name)
                },
                &prov.label,
                Some(ic::resolve_provider(&prov.name)),
                active,
                ready,
                move |s: &mut WatchmanState| {
                    if is_chat {
                        s.uma.chat_provider_tab = pname.clone();
                        s.uma.chat_api_company_filter = None;
                    } else {
                        s.model_provider_tab = pname.clone();
                        s.model_api_company_filter = None;
                    }
                },
            ));
        }
        // In Chat, show an `API Keys` tab with the key icon (matching old Watchman) instead of `Incode`.
        // In Station/Session, always surface `Incode` in the rail when live API providers exist.
        if is_chat {
            let active = matches!(
                WatchmanState::normalize_provider_id(active_provider_tab).as_str(),
                "api" | "incode"
            );
            rail = rail.child(provider_tab(
                t,
                "chat-prov-api",
                "API Keys",
                Some(&ic::KEY),
                active,
                true,
                |s: &mut WatchmanState| {
                    s.uma.chat_provider_tab = "api".into();
                    s.uma.chat_api_company_filter = None;
                },
            ));
        } else if !has_incode_agent && !incode_api_entries.is_empty() {
            let active = WatchmanState::normalize_provider_id(active_provider_tab) == "incode";
            rail = rail.child(provider_tab(
                t,
                "prov-incode",
                "Incode",
                Some(ic::resolve_provider("incode")),
                active,
                true,
                |s: &mut WatchmanState| {
                    s.model_provider_tab = "incode".into();
                    s.model_api_company_filter = None;
                },
            ));
        }
    }

    // ── Right Pane: Search + Accounts Bar (for multi-account CLIs or Incode CLI filter) / API Company Bar (for Incode) + Models ──
    let tab_norm = WatchmanState::normalize_provider_id(active_provider_tab);
    let is_incode_tab = tab_norm == "incode" || tab_norm == "api";
    let incode_cli_filter: Option<&str> = if is_incode_tab {
        active_company_filter.and_then(|f| f.strip_prefix("cli:"))
    } else {
        None
    };
    let incode_api_filter: Option<&str> = if is_incode_tab {
        active_company_filter.filter(|f| !f.starts_with("cli:"))
    } else {
        None
    };

    let show_account_bar = (active_provider_tab != "all"
        && active_provider_tab != "favorites"
        && WatchmanState::supports_multi_accounts(&tab_norm))
        || incode_cli_filter.is_some_and(WatchmanState::supports_multi_accounts);

    let account_bar = if let Some(cli_id) = incode_cli_filter {
        WatchmanState::supports_multi_accounts(cli_id)
            .then(|| model_flyout_account_bar(s, t, cli_id, target))
    } else if show_account_bar {
        Some(model_flyout_account_bar(s, t, &tab_norm, target))
    } else {
        None
    };

    // In Chat, the `API Keys` tab shows bare API providers only (no coding CLI subscriptions).
    let incode_cli_agents: Vec<&watchman_engine::AgentProviderInfo> = if is_chat {
        Vec::new()
    } else {
        sorted_agents
            .iter()
            .copied()
            .filter(|a| {
                let n = WatchmanState::normalize_provider_id(&a.name);
                WatchmanState::supports_multi_accounts(&n)
            })
            .collect()
    };

    let has_any_api_companies = !incode_api_entries.is_empty()
        || s.providers
            .snapshot
            .api_pool
            .as_ref()
            .is_some_and(|p| !p.providers.is_empty())
        || !watchman_engine::API_POOL_PROVIDERS.is_empty();
    let company_bar = (is_incode_tab && (has_any_api_companies || !incode_cli_agents.is_empty()))
        .then(|| model_flyout_company_bar(s, t, &incode_cli_agents, &incode_api_entries, target));

    let api_key_bar = incode_api_filter.and_then(|route| model_flyout_api_key_bar(s, t, route));

    let query = active_model_search.text.trim().to_lowercase();
    let mut list = col()
        .w_full()
        .max_h(250.0)
        .scroll(ScrollSpec::default())
        .gap(2.0);

    let mut shown = 0usize;

    if is_incode_tab {
        // 1. Subscription CLI accounts & models inside Incode (common hub: Claude/Codex/Antigravity CLI)
        if incode_api_filter.is_none() {
            for prov in &incode_cli_agents {
                let pnorm = WatchmanState::normalize_provider_id(&prov.name);
                if let Some(cf) = incode_cli_filter
                    && cf != pnorm
                {
                    continue;
                }
                let collapsed_models = s.models_for_agent(&prov.name);
                let matching: Vec<_> = collapsed_models
                    .into_iter()
                    .filter(|m| {
                        query.is_empty()
                            || m.label.to_lowercase().contains(&query)
                            || m.value.to_lowercase().contains(&query)
                            || prov.label.to_lowercase().contains(&query)
                    })
                    .collect();
                if matching.is_empty() {
                    continue;
                }
                let cli_icon = ic::resolve_provider(&prov.name);
                let active_acc = if is_chat {
                    s.uma_active_account_id_for(&pnorm)
                } else {
                    s.active_account_id_for(&pnorm)
                };
                let acc_lbl = s
                    .providers
                    .snapshot
                    .accounts
                    .list_for(&pnorm)
                    .into_iter()
                    .find(|a| a.id == active_acc)
                    .map(|a| s.maybe_mask(&a.label))
                    .unwrap_or_else(|| "Default".into());
                list = list.child(
                    row()
                        .key(format!("incode-cli-grp-{pnorm}"))
                        .w_full()
                        .px(6.0)
                        .pt(6.0)
                        .pb(2.0)
                        .gap(5.0)
                        .center_y()
                        .justify_between()
                        .child(
                            row()
                                .center_y()
                                .gap(5.0)
                                .child(glass_icon(t, cli_icon, 12.0, t.content_secondary))
                                .child(
                                    text(format!("{} · SUBSCRIPTION CLI", prov.label.to_uppercase()))
                                        .font(typo::section_title())
                                        .color(t.content_faint)
                                        .truncate(),
                                ),
                        )
                        .child(badge(t, acc_lbl, t.content_muted)),
                );
                for m in matching {
                    shown += 1;
                    list = list.child(model_option_row(
                        s,
                        t,
                        &prov.name,
                        &format!("{} Subscription", prov.label),
                        &m.value,
                        &m.label,
                        Some(cli_icon),
                        target,
                    ));
                }
            }
        }

        // 2. Any non-API base models directly on the `incode` agent (Station only, never Chat)
        if !is_chat && active_company_filter.is_none() {
            for prov in &sorted_agents {
                if WatchmanState::normalize_provider_id(&prov.name) != "incode" {
                    continue;
                }
                for m in &prov.models {
                    if WatchmanState::api_route_of(&m.value).is_some() {
                        continue;
                    }
                    if !query.is_empty()
                        && !m.label.to_lowercase().contains(&query)
                        && !m.value.to_lowercase().contains(&query)
                    {
                        continue;
                    }
                    shown += 1;
                    list = list.child(model_option_row(
                        s,
                        t,
                        &prov.name,
                        &prov.label,
                        &m.value,
                        &m.label,
                        Some(ic::resolve_provider("incode")),
                        target,
                    ));
                }
            }
        }

        // 3. ALL API models grouped by API company (`Anthropic · API`, `OpenAI · API`, etc. — distinct from CLIs!)
        if incode_cli_filter.is_none() {
            let mut grouped: BTreeMap<String, (String, Vec<&IncodeApiModelEntry>)> = BTreeMap::new();
            for entry in &incode_api_entries {
                if let Some(filter) = incode_api_filter
                    && entry.route != filter
                {
                    continue;
                }
                if !query.is_empty()
                    && !entry.model_label.to_lowercase().contains(&query)
                    && !entry.model_value.to_lowercase().contains(&query)
                    && !entry.company_name.to_lowercase().contains(&query)
                    && !entry.route.to_lowercase().contains(&query)
                {
                    continue;
                }
                grouped
                    .entry(entry.route.clone())
                    .or_insert_with(|| (entry.company_name.clone(), Vec::new()))
                    .1
                    .push(entry);
            }

            // Sort keyed API providers first so saved Free/Paid keys (e.g. Gemini, Z.ai)
            // appear at the top of the Incode tab before unkeyed public catalogs.
            let mut groups: Vec<(String, String, bool, Vec<&IncodeApiModelEntry>)> = grouped
                .into_iter()
                .map(|(route, (company_name, entries))| {
                    let has_key = entries.iter().any(|e| e.has_key);
                    (route, company_name, has_key, entries)
                })
                .collect();
            groups.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.0.cmp(&b.0)));

            for (route, company_name, _has_key, entries) in groups {
                let co_icon = ic::resolve_provider(&route);
                let mods = modality_icons_row(s, t, &route);
                list = list.child(
                    row()
                        .key(format!("incode-grp-{route}"))
                        .w_full()
                        .min_w(0.0)
                        .px(6.0)
                        .pt(6.0)
                        .pb(2.0)
                        .gap(5.0)
                        .center_y()
                        .justify_between()
                        .child(
                            row()
                                .grow(1.0)
                                .min_w(0.0)
                                .center_y()
                                .gap(5.0)
                                .child(glass_icon(t, co_icon, 12.0, t.content_secondary))
                                .child(
                                    text(format!("{} · API", company_name.to_uppercase()))
                                        .font(typo::section_title())
                                        .color(t.content_faint)
                                        .truncate(),
                                ),
                        )
                        .child(mods),
                );
                for entry in entries {
                    shown += 1;
                    list = list.child(model_option_row(
                        s,
                        t,
                        "incode",
                        &entry.company_name,
                        &entry.model_value,
                        &entry.model_label,
                        Some(co_icon),
                        target,
                    ));
                }
            }

            // If user clicked a specific API company (e.g. Anthropic, OpenAI, Gemini, OpenRouter,
            // Fal.ai, Runware, Atlas Cloud, Z.ai) that has no fetched models yet (e.g. key not
            // pasted yet), show a clear Add API Key action instead of an empty list!
            if shown == 0
                && let Some(route) = incode_api_filter
            {
                let co_name = WatchmanState::clean_api_company_name(route, route);
                shown += 1;
                list = list.child(
                    col()
                        .key(format!("incode-empty-api-{route}"))
                        .w_full()
                        .px(8.0)
                        .py(10.0)
                        .gap(6.0)
                        .child(
                            text(format!(
                                "No {co_name} API models loaded yet. Paste your {co_name} API key in Settings › Providers › Keys."
                            ))
                            .font(typo::small())
                            .color(t.content_muted)
                            .w_full()
                            .wrap(),
                        )
                        .child(button(
                            t,
                            format!("incode-add-key-{route}"),
                            format!("Add {co_name} API key"),
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::KEY),
                            None,
                            None,
                            |st: &mut WatchmanState| {
                                st.close_popovers();
                                st.open_settings(crate::state::SettingsSection::Providers);
                                st.providers.tab = crate::state::ProvidersTab::Keys;
                            },
                        )),
                );
            }
        }
    } else {
        for prov in &sorted_agents {
            let pnorm = WatchmanState::normalize_provider_id(&prov.name);
            if active_provider_tab != "all"
                && active_provider_tab != "favorites"
                && active_provider_tab != prov.name
                && tab_norm != pnorm
            {
                continue;
            }
            let collapsed_models = s.models_for_agent(&prov.name);
            for m in &collapsed_models {
                let fav_key = format!("{}:{}", prov.name, m.value);
                let is_fav = s.favorite_models.contains(&fav_key);
                if active_provider_tab == "favorites" && !is_fav {
                    continue;
                }
                if !query.is_empty()
                    && !m.label.to_lowercase().contains(&query)
                    && !m.value.to_lowercase().contains(&query)
                    && !prov.label.to_lowercase().contains(&query)
                {
                    continue;
                }
                shown += 1;
                let row_icon = WatchmanState::api_route_of(&m.value)
                    .map(|r| ic::resolve_provider(&r))
                    .or_else(|| {
                        (active_provider_tab == "all" || active_provider_tab == "favorites")
                            .then(|| ic::resolve_provider(&prov.name))
                    });
                list = list.child(model_option_row(
                    s,
                    t,
                    &prov.name,
                    &prov.label,
                    &m.value,
                    &m.label,
                    row_icon,
                    target,
                ));
            }
        }

        // Include Incode API models in `Favorites` (if starred), in `All` when the provider
        // has a saved key (e.g. Gemini / Z.ai), or in `All` when searching.
        if active_provider_tab == "favorites" || active_provider_tab == "all" {
            for entry in &incode_api_entries {
                let fav_key = format!("incode:{}", entry.model_value);
                if active_provider_tab == "favorites" && !s.favorite_models.contains(&fav_key) {
                    continue;
                }
                if active_provider_tab == "all" && query.is_empty() && !entry.has_key {
                    continue;
                }
                if !query.is_empty()
                    && !entry.model_label.to_lowercase().contains(&query)
                    && !entry.model_value.to_lowercase().contains(&query)
                    && !entry.company_name.to_lowercase().contains(&query)
                    && !entry.route.to_lowercase().contains(&query)
                {
                    continue;
                }
                shown += 1;
                list = list.child(model_option_row(
                    s,
                    t,
                    "incode",
                    &entry.company_name,
                    &entry.model_value,
                    &entry.model_label,
                    Some(ic::resolve_provider(&entry.route)),
                    target,
                ));
            }
        }
    }

    if shown == 0 {
        list = list.child(
            col()
                .w_full()
                .padding(16.0)
                .gap(6.0)
                .items_center()
                .child(
                    text(if !s.engine.inmem.online && incode_api_entries.is_empty() {
                        "inmem engine offline"
                    } else if s.engine_polling && s.engine.agents.is_empty() {
                        "Loading models..."
                    } else if active_provider_tab == "favorites" {
                        "No favorite models yet"
                    } else {
                        "No matching models"
                    })
                    .font(typo::label())
                    .color(t.content_muted),
                )
                .child(
                    text(if !s.engine.inmem.online && incode_api_entries.is_empty() {
                        "Start local inmem :9180 to sync CLIs & live API models."
                    } else if active_provider_tab == "favorites" {
                        "Click the star on any model to pin it here."
                    } else {
                        "Try another search filter, API company icon, or provider tab."
                    })
                    .font(typo::small())
                    .color(t.content_faint)
                    .wrap(),
                ),
        );
    }

    let right_pane = col()
        .grow(1.0)
        .min_w(0.0)
        .padding(8.0)
        .gap(6.0)
        .child(glass_input(
            t,
            kit,
            if is_chat {
                "chat-model-search-input"
            } else {
                "model-search-input"
            },
            active_model_search,
            "Search models, APIs, or providers...",
            Some(&ic::SEARCH),
            move |s: &mut WatchmanState| {
                if is_chat {
                    &mut s.uma.chat_model_search
                } else {
                    &mut s.model_search
                }
            },
        ))
        .children(company_bar)
        .children(account_bar)
        .children(api_key_bar)
        .child(list);

    let body = col()
        .w_full()
        .children(effort_bar.map(|eb| col().w_full().child(eb).child(menu_divider(t))))
        .child(
            row()
                .w_full()
                .min_h(265.0)
                .child(rail)
                .child(glass_vdivider(t))
                .child(right_pane),
        );

    glass_popover(
        pop_key,
        t,
        kit,
        overlays,
        pop_open,
        placement,
        470.0,
        trigger,
        body,
        move |s: &mut WatchmanState| {
            if is_chat {
                s.uma.close_popovers();
            } else {
                s.close_popovers();
            }
        },
    )
}

/// Dynamic inline Effort + Fast bar scoped to the active provider/model.
/// Only renders effort levels the provider/model actually supports (e.g. hides `Max` on Antigravity/Codex).
fn inline_effort_bar(
    s: &WatchmanState,
    t: &WatchmanTheme,
    provider: &str,
    model: Option<&str>,
) -> Option<El> {
    let supported = s.supported_efforts_for(provider, model);
    let show_fast = s.supports_fast_for(provider, model);
    if supported.is_empty() && !show_fast {
        return None;
    }
    let active_eff = s.effective_effort_for(provider, model);

    let mut segs = row().center_y().gap(3.0);
    for eff in supported {
        let active = active_eff == Some(eff);
        let base = el()
            .key(format!("effort-{:?}", eff))
            .role("radio")
            .label(format!("Effort {}", eff.label()))
            .help(format!("Reasoning effort: {}", eff.label()))
            .h(22.0)
            .px(8.0)
            .center()
            .radius(5.0)
            .clip_rounded(5.0)
            .fill(if active { t.selection } else { Color::TRANSPARENT })
            .hover(t.selection_subtle)
            // Store reasoning effort per session so changing it in one project never alters others.
            .on_press(move |s: &mut WatchmanState| s.set_session_reasoning_effort(eff))
            .child(
                text(eff.short_label())
                    .font(typo::small())
                    .color(if active { t.accent } else { t.content_muted }),
            );
        segs = segs.child(if active {
            with_glass_pressed_edge(base, t, 5.0)
        } else {
            base
        });
    }

    let fast_btn = show_fast.then(|| {
        let fast_base = row()
            .key("effort-fast-sw")
            .role("button")
            .label("Fast mode")
            .help("Toggle Fast mode")
            .h(22.0)
            .px(8.0)
            .gap(4.0)
            .center_y()
            .radius(5.0)
            .clip_rounded(5.0)
            .fill(if s.fast_mode {
                t.accent.alpha(0.16)
            } else {
                Color::TRANSPARENT
            })
            .hover(t.selection_subtle)
            .on_press(|s: &mut WatchmanState| s.fast_mode = !s.fast_mode)
            .child(glass_icon(
                t,
                &ic::ZAP,
                11.5,
                if s.fast_mode {
                    t.accent
                } else {
                    t.content_muted
                },
            ))
            .child(
                text("Fast")
                    .font(typo::small())
                    .color(if s.fast_mode {
                        t.accent
                    } else {
                        t.content_muted
                    }),
            );
        if s.fast_mode {
            with_glass_pressed_edge(fast_base, t, 5.0)
        } else {
            fast_base
        }
    });

    Some(
        row()
            .key("model-effort-bar")
            .w_full()
            .px(10.0)
            .pt(8.0)
            .pb(4.0)
            .center_y()
            .justify_between()
            .gap(8.0)
            .child(
                row()
                    .center_y()
                    .gap(6.0)
                    .child(glass_icon(t, &ic::GAUGE, 13.0, t.content_muted))
                    .child(text("Effort").font(typo::small()).color(t.content_faint))
                    .child(segs),
            )
            .children(fast_btn),
    )
}

/// Exact 1:1 port of `ModelFlyoutAccountBar.tsx`: shows EVERY account for `claude`, `codex`,
/// or `antigravity` with **just the email** (falling back to label when unsigned/no email) and
/// live 5h/7d limit bars for ALL quota groups right inside the selector.
fn model_flyout_account_bar(
    s: &WatchmanState,
    t: &WatchmanTheme,
    provider: &str,
    target: ModelPickerTarget,
) -> El {
    let is_chat = target == ModelPickerTarget::UmaChat;
    let accounts = s.providers.snapshot.accounts.list_for(provider);
    let active_id = if is_chat {
        s.uma_active_account_id_for(provider)
    } else {
        s.active_account_id_for(provider)
    };
    let show_remaining = s.providers.snapshot.prefs.show_remaining_usage;
    let now_ms = watchman_engine::current_unix_ms();

    let mut box_col = col()
        .key(format!("model-account-bar-{provider}"))
        .w_full()
        .max_h(184.0)
        .scroll(ScrollSpec::default())
        .padding(4.0)
        .gap(2.0)
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(t.content.alpha(0.035))
        .border(t.hair, t.stroke);

    for acc in accounts {
        let selected = acc.id == active_id;
        let usage = s.usage_for_account(provider, &acc.id);
        let ident = s.identity_for_account(provider, &acc.id);
        let email = ident
            .and_then(|i| i.email.as_deref())
            .map(str::trim)
            .filter(|e| !e.is_empty());

        // Show just the email when available; fall back to account label if no email exists yet.
        let display_name = if let Some(em) = email {
            if s.mask_emails {
                "•••@•••".to_string()
            } else {
                em.to_string()
            }
        } else if s.mask_emails && acc.label.contains('@') {
            "•••@•••".to_string()
        } else {
            acc.label.clone()
        };

        let dot_color = account_headroom_color(&acc, usage, t);
        let lead = if selected {
            glass_icon(t, &ic::CHECK, 12.0, t.accent)
        } else {
            status_dot(dot_color, 5.5, None)
        };

        let signed_in =
            ident.is_some_and(|i| i.signed_in) || usage.is_some_and(|u| u.status == "ok");
        let has_multi_groups = provider == "antigravity"
            && !acc.is_api_key()
            && usage.is_some_and(|u| u.groups.len() > 1);

        let prov_cl = provider.to_string();
        let acc_id_cl = acc.id.clone();
        let tooltip = match email {
            Some(em) if !em.eq_ignore_ascii_case(&acc.label) && !s.mask_emails => {
                format!("{} · {em}", acc.label)
            }
            _ => acc.label.clone(),
        };

        if has_multi_groups && let Some(u) = usage {
            let mut card = col()
                .key(format!("model-acc-{provider}-{}", acc.id))
                .role("radio")
                .label(format!("{} account {}", provider, display_name))
                .help(tooltip)
                .w_full()
                .px(6.0)
                .py(5.0)
                .gap(4.0)
                .radius(5.0)
                .clip_rounded(5.0)
                .fill(if selected {
                    t.selection
                } else {
                    Color::TRANSPARENT
                })
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| {
                    if is_chat {
                        s.uma_select_provider_account(&prov_cl, &acc_id_cl);
                    } else {
                        s.select_provider_account(&prov_cl, &acc_id_cl);
                    }
                })
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(6.0)
                        .child(lead)
                        .child(
                            text(display_name)
                                .font(typo::small())
                                .color(if selected {
                                    t.content
                                } else {
                                    t.content_secondary
                                })
                                .truncate(),
                        ),
                );

            for g in &u.groups {
                let wins: Vec<&UsageWindow> = [&g.session, &g.weekly].into_iter().flatten().collect();
                if wins.is_empty() {
                    continue;
                }
                let grp_slug = g.label.to_ascii_lowercase().replace(' ', "-");
                let short_lbl = short_antigravity_group_label(&g.label);
                card = card.child(
                    row()
                        .key(format!("model-acc-grp-{provider}-{}-{grp_slug}", acc.id))
                        .w_full()
                        .pl(18.0)
                        .center_y()
                        .justify_between()
                        .gap(6.0)
                        .child(
                            text(short_lbl)
                                .font(typo::badge())
                                .color(t.content_faint)
                                .truncate(),
                        )
                        .child(mini_usage_windows_row(
                            &wins,
                            Some(g.label.as_str()),
                            show_remaining,
                            now_ms,
                            t,
                        )),
                );
            }
            box_col = box_col.child(card);
        } else {
            let summary = account_compact_usage_summary(
                &acc,
                usage,
                signed_in,
                show_remaining,
                now_ms,
                t,
            );
            box_col = box_col.child(
                row()
                    .key(format!("model-acc-{provider}-{}", acc.id))
                    .role("radio")
                    .label(format!("{} account {}", provider, display_name))
                    .help(tooltip)
                    .w_full()
                    .h(25.0)
                    .px(6.0)
                    .gap(6.0)
                    .center_y()
                    .radius(5.0)
                    .clip_rounded(5.0)
                    .fill(if selected {
                        t.selection
                    } else {
                        Color::TRANSPARENT
                    })
                    .hover(t.selection_subtle)
                    .on_press(move |s: &mut WatchmanState| {
                        if is_chat {
                            s.uma_select_provider_account(&prov_cl, &acc_id_cl);
                        } else {
                            s.select_provider_account(&prov_cl, &acc_id_cl);
                        }
                    })
                    .child(lead)
                    .child(
                        text(display_name)
                            .font(typo::small())
                            .color(if selected {
                                t.content
                            } else {
                                t.content_secondary
                            })
                            .truncate()
                            .grow(1.0)
                            .min_w(0.0),
                    )
                    .child(summary),
            );
        }
    }

    box_col
}

fn short_antigravity_group_label(raw: &str) -> &'static str {
    let low = raw.to_ascii_lowercase();
    if low.contains("claude") || low.contains("gpt") {
        "Claude & GPT"
    } else if low.contains("gemini") {
        "Google"
    } else {
        "Models"
    }
}

fn account_headroom_color(
    acc: &watchman_engine::ProviderAccountRecord,
    usage: Option<&ProviderUsageItem>,
    t: &WatchmanTheme,
) -> Color {
    if acc.is_api_key() {
        return t.sage;
    }
    let Some(u) = usage else {
        return t.content_faint;
    };
    if u.status != "ok" {
        return t.content_faint;
    }
    match u.tightest_percent() {
        Some(p) if p >= 100 => t.danger,
        Some(p) if p >= 80 => srgb(251, 191, 36),
        Some(_) => t.sage,
        None => t.content_faint,
    }
}

fn account_compact_usage_summary(
    acc: &watchman_engine::ProviderAccountRecord,
    usage: Option<&ProviderUsageItem>,
    signed_in: bool,
    show_remaining: bool,
    now_ms: i64,
    t: &WatchmanTheme,
) -> El {
    if acc.is_api_key() {
        return badge(t, "API key", t.sage);
    }
    let Some(u) = usage else {
        return if signed_in {
            badge(t, "Signed in", t.sage)
        } else {
            text("Sign in").font(typo::badge()).color(t.content_faint)
        };
    };
    let windows: Vec<&UsageWindow> = if u.groups.len() == 1 {
        let g = &u.groups[0];
        [&g.session, &g.weekly].into_iter().flatten().collect()
    } else {
        [&u.session, &u.weekly, &u.monthly]
            .into_iter()
            .flatten()
            .collect()
    };
    if !windows.is_empty() {
        let group_label = (u.groups.len() == 1)
            .then(|| u.groups.first().map(|g| g.label.as_str()))
            .flatten();
        return mini_usage_windows_row(&windows, group_label, show_remaining, now_ms, t);
    }
    if signed_in {
        return badge(t, "Signed in", t.sage);
    }
    if u.status == "unavailable" {
        return text("Sign in").font(typo::badge()).color(t.content_faint);
    }
    text("—").font(typo::badge()).color(t.content_faint)
}

fn mini_usage_windows_row(
    windows: &[&UsageWindow],
    group_label: Option<&str>,
    show_remaining: bool,
    now_ms: i64,
    t: &WatchmanTheme,
) -> El {
    let mut r = row().center_y().gap(6.0);
    for w in windows {
        let used = w.used_percent.min(100);
        let rem = 100u8.saturating_sub(used);
        let shown = if show_remaining { rem } else { used };
        let tone = if rem == 0 {
            t.danger
        } else if rem <= 20 {
            srgb(251, 191, 36)
        } else {
            t.sage
        };
        let bar_w = (22.0 * (shown as f32 / 100.0)).max(if shown > 0 { 2.0 } else { 0.0 });
        let tip = match group_label {
            Some(gl) => format!("{gl} ({}): {used}% used · {}", w.label, w.reset_countdown_label(now_ms)),
            None => format!("{}: {used}% used · {}", w.label, w.reset_countdown_label(now_ms)),
        };
        r = r.child(
            row()
                .center_y()
                .gap(3.0)
                .help(tip)
                .child(text(w.chip_label(now_ms)).font(typo::badge()).color(t.content_faint))
                .child(
                    row()
                        .w(22.0)
                        .h(4.0)
                        .radius(2.0)
                        .clip_rounded(2.0)
                        .fill(t.content.alpha(0.14))
                        .child(el().w(bar_w).h(4.0).radius(2.0).fill(tone)),
                )
                .child(
                    text(format!("{shown}%"))
                        .font(typo::badge())
                        .color(if rem <= 20 { tone } else { t.content_muted }),
                ),
        );
    }
    r
}

/// Unified Incode source icon bar: `All` | Subscription CLIs (`Claude`, `Codex`, `Antigravity`
/// with multi-account switchers) | API Providers (`Anthropic`, `OpenAI`, `Google`, `OpenRouter`, etc.).
fn model_flyout_company_bar(
    s: &WatchmanState,
    t: &WatchmanTheme,
    cli_agents: &[&watchman_engine::AgentProviderInfo],
    entries: &[IncodeApiModelEntry],
    target: ModelPickerTarget,
) -> El {
    let is_chat = target == ModelPickerTarget::UmaChat;
    let mut companies: Vec<(String, String)> = Vec::new();
    let mut push_company = |route: String, raw_name: &str| {
        let r = route.trim().to_ascii_lowercase();
        if r.is_empty()
            || WatchmanState::is_cli_subscription_route(&r)
            || companies.iter().any(|(existing, _)| existing == &r)
        {
            return;
        }
        let clean = WatchmanState::clean_api_company_name(raw_name, &r);
        companies.push((r, clean));
    };

    // 1. Every API company with live models in `incode_api_entries`
    for e in entries {
        push_company(e.route.clone(), &e.company_name);
    }
    // 2. Every bare API provider in live `api_pool` (Anthropic, OpenAI, Gemini, Z.ai, OpenRouter,
    //    Fal.ai, Runware, Atlas Cloud, custom endpoints) — even before a key is pasted!
    if let Some(pool) = s.providers.snapshot.api_pool.as_ref() {
        for prov in &pool.providers {
            push_company(prov.id.clone(), &prov.name);
        }
    }
    // 3. Canonical built-in API pool providers so Anthropic, OpenAI, Gemini, Z.ai, OpenRouter,
    //    Fal.ai, Runware, Atlas Cloud are ALWAYS visible in Incode even before first poll completes.
    for (pid, raw_label, _) in watchman_engine::API_POOL_PROVIDERS {
        push_company((*pid).to_string(), raw_label);
    }
    // Sort connected providers FIRST (saved keys first, then zero-key Kilo free, then unconnected).
    companies.sort_by_key(|(route, _)| {
        if s.api_route_has_key(route) {
            0u8
        } else if route == "kilo" || s.api_company_disabled_reason(route).is_none() {
            1u8
        } else {
            2u8
        }
    });
    let active_co = if is_chat {
        s.uma.chat_api_company_filter.as_deref()
    } else {
        s.model_api_company_filter.as_deref()
    };
    // Keep all API providers mounted inside the horizontal scroll strip (connected first) and
    // rotate the visible front via `<` / `>` slide arrows when more providers exist than fit.
    let page_size: usize = if cli_agents.is_empty() { 8 } else { 6 };
    let total_co = companies.len();
    let max_offset = total_co.saturating_sub(page_size);
    let offset = if is_chat {
        s.uma.chat_api_company_offset.min(max_offset)
    } else {
        s.model_api_company_offset.min(max_offset)
    };
    if offset > 0 && offset < total_co {
        companies.rotate_left(offset);
    }
    let can_prev = offset > 0;
    let can_next = offset < max_offset;
    let rem_right = total_co.saturating_sub(offset + page_size);

    let all_selected = active_co.is_none();
    let mut bar = row()
        .key(if is_chat {
            "chat-model-api-company-bar"
        } else {
            "model-api-company-bar"
        })
        .w_full()
        .px(2.0)
        .py(3.0)
        .gap(4.0)
        .center_y()
        .scroll_x()
        .scroll_x_wheel(true)
        .child(
            el().key(if is_chat { "chat-api-co-all" } else { "api-co-all" })
                .role("tab")
                // Label the `All` pill for API providers in Chat vs full Incode sources in Station.
                .label(if is_chat {
                    "All API providers"
                } else {
                    "All Incode sources"
                })
                .help(if is_chat {
                    "Show all API key providers"
                } else {
                    "Show all Subscription CLI accounts & API providers"
                })
                .h(24.0)
                .px(8.0)
                .center()
                .radius(5.0)
                .clip_rounded(5.0)
                .fill(if all_selected {
                    t.selection
                } else {
                    Color::TRANSPARENT
                })
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| {
                    if is_chat {
                        s.uma.chat_api_company_filter = None;
                    } else {
                        s.model_api_company_filter = None;
                    }
                })
                .child(
                    text("All")
                        .font(typo::small())
                        .color(if all_selected {
                            t.content
                        } else {
                            t.content_muted
                        }),
                ),
        );

    // 1. Subscription CLI icons (`Claude`, `Codex`, `Antigravity` -> opens individual account switcher!)
    for prov in cli_agents {
        let pnorm = WatchmanState::normalize_provider_id(&prov.name);
        let filter_key = format!("cli:{pnorm}");
        let selected = active_co == Some(filter_key.as_str());
        let acc_count = s.providers.snapshot.accounts.list_for(&pnorm).len();
        let tip = format!(
            "{} · Subscription CLI ({} account{})",
            prov.label,
            acc_count.max(1),
            if acc_count > 1 { "s" } else { "" }
        );
        let ready = prov.installed && s.provider_unavailable_reason(&prov.name).is_none();
        let icon_color = if selected {
            t.accent
        } else if !ready {
            t.content_faint
        } else {
            t.content_secondary
        };
        let fk_cl = filter_key.clone();
        bar = bar.child(
            el().key(format!("cli-co-{pnorm}"))
                .role("tab")
                .label(format!("{} CLI", prov.label))
                .help(tip)
                .size(24.0, 24.0)
                .center()
                .radius(5.0)
                .clip_rounded(5.0)
                .fill(if selected {
                    t.selection
                } else {
                    Color::TRANSPARENT
                })
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| {
                    let slot = if is_chat {
                        &mut s.uma.chat_api_company_filter
                    } else {
                        &mut s.model_api_company_filter
                    };
                    if slot.as_deref() == Some(fk_cl.as_str()) {
                        *slot = None;
                    } else {
                        *slot = Some(fk_cl.clone());
                    }
                })
                .child(glass_icon(t, ic::resolve_provider(&prov.name), 13.5, icon_color)),
        );
    }

    if !cli_agents.is_empty() && !companies.is_empty() {
        bar = bar.child(el().w(t.hair).h(14.0).mx(2.0).fill(t.stroke));
    }

    // 2. API provider icons (connected providers first, rotated smoothly by `<` / `>` slide arrows).
    let mut strip = row()
        .grow(1.0)
        .min_w(0.0)
        .gap(4.0)
        .center_y()
        .scroll_x()
        .scroll_x_wheel(true);
    for (route, label) in &companies {
        let selected = active_co == Some(route.as_str());
        let disabled = s.api_company_disabled_reason(route);
        let tip = match &disabled {
            Some(r) => format!("{label} · API ({}: {})", r.badge, r.detail),
            None if s.api_route_has_key(route) => format!("{label} · API (Connected)"),
            None if route == "kilo" => format!("{label} · API (Free · No key needed)"),
            None => format!("{label} · API"),
        };
        let route_cl = route.clone();
        let icon_color = if selected {
            t.content
        } else if disabled.is_some() {
            t.content_faint
        } else {
            t.content_secondary
        };
        strip = strip.child(
            el().key(format!("api-co-{route}"))
                .role("tab")
                .label(format!("{label} API"))
                .help(tip)
                .size(24.0, 24.0)
                .shrink_by(0.0)
                .center()
                .radius(5.0)
                .clip_rounded(5.0)
                .fill(if selected {
                    t.selection
                } else {
                    Color::TRANSPARENT
                })
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| {
                    let slot = if is_chat {
                        &mut s.uma.chat_api_company_filter
                    } else {
                        &mut s.model_api_company_filter
                    };
                    if slot.as_deref() == Some(route_cl.as_str()) {
                        *slot = None;
                    } else {
                        *slot = Some(route_cl.clone());
                    }
                })
                .child(glass_icon(t, ic::resolve_provider(route), 13.5, icon_color)),
        );
    }
    if can_prev {
        bar = bar.child(el().shrink_by(0.0).child(icon_button(
            t,
            if is_chat { "chat-api-co-prev" } else { "api-co-prev" },
            &ic::CHEVRON_LEFT,
            "Previous API providers",
            22.0,
            false,
            false,
            move |s: &mut WatchmanState| {
                let slot = if is_chat {
                    &mut s.uma.chat_api_company_offset
                } else {
                    &mut s.model_api_company_offset
                };
                *slot = slot.saturating_sub(4);
            },
        )));
    }
    bar = bar.child(strip);
    if can_next {
        bar = bar.child(el().shrink_by(0.0).child(icon_button(
            t,
            if is_chat { "chat-api-co-next" } else { "api-co-next" },
            &ic::CHEVRON_RIGHT,
            format!("More API providers ({rem_right} more)"),
            22.0,
            false,
            false,
            move |s: &mut WatchmanState| {
                let slot = if is_chat {
                    &mut s.uma.chat_api_company_offset
                } else {
                    &mut s.model_api_company_offset
                };
                *slot = (*slot + 4).min(max_offset);
            },
        )));
    }

    bar
}

/// Compact API Key Pool status strip shown when a bare API company (e.g. Anthropic, OpenAI, Fal.ai)
/// is selected inside Incode — clean short name + compact modality icons (text/image/video/audio)
/// + non-clipping status badge, zero overflowing text!
fn model_flyout_api_key_bar(s: &WatchmanState, t: &WatchmanTheme, route: &str) -> Option<El> {
    let pool = s.providers.snapshot.api_pool.as_ref();
    let prov = pool.and_then(|p| p.providers.iter().find(|pr| pr.id.eq_ignore_ascii_case(route)));
    let keys: Vec<_> = pool
        .map(|p| {
            p.keys
                .iter()
                .filter(|k| k.provider.eq_ignore_ascii_case(route))
                .collect()
        })
        .unwrap_or_default();
    let ready_count = keys.iter().filter(|k| k.ready).count();
    let has_key = ready_count > 0
        || prov.is_some_and(|p| p.has_free_key || p.has_paid_key);
    let raw_name = prov
        .map(|p| p.name.as_str())
        .or_else(|| {
            watchman_engine::API_POOL_PROVIDERS
                .iter()
                .find(|(id, _, _)| id.eq_ignore_ascii_case(route))
                .map(|(_, lbl, _)| *lbl)
        })
        .unwrap_or(route);
    let short_name = WatchmanState::clean_api_company_name(raw_name, route);
    let display_name = format!("{short_name} API");
    // Surface whether the active pool key is Free, Paid, or both right on the API status strip.
    let tier_prefix = match (
        prov.is_some_and(|p| p.has_free_key),
        prov.is_some_and(|p| p.has_paid_key),
    ) {
        (true, true) => "Free + Paid · ",
        (true, false) => "Free key · ",
        (false, true) => "Paid key · ",
        (false, false) => "",
    };
    let status_lbl = if !keys.is_empty() {
        format!("{tier_prefix}{ready_count}/{} ready", keys.len())
    } else if has_key {
        format!("{tier_prefix}Connected")
    } else {
        "No key".to_string()
    };
    let status_col = if has_key { t.sage } else { t.content_faint };

    let mut right = row().shrink_by(0.0).center_y().gap(5.0);
    if !has_key {
        right = right.child(button(
            t,
            format!("model-api-add-key-{route}"),
            "Add key",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::KEY),
            None,
            Some("Paste API key in Settings › Providers › Keys"),
            |st: &mut WatchmanState| {
                st.close_popovers();
                st.open_settings(crate::state::SettingsSection::Providers);
                st.providers.tab = crate::state::ProvidersTab::Keys;
            },
        ));
    }
    right = right.child(badge(t, status_lbl, status_col));

    Some(
        row()
            .key(format!("model-api-key-bar-{route}"))
            .w_full()
            .min_w(0.0)
            .px(8.0)
            .py(5.0)
            .gap(6.0)
            .center_y()
            .justify_between()
            .radius(6.0)
            .fill(t.content.alpha(0.04))
            .border(t.hair, t.stroke)
            .child(
                row()
                    .grow(1.0)
                    .shrink()
                    .min_w(0.0)
                    .center_y()
                    .gap(6.0)
                    .child(glass_icon(t, ic::resolve_provider(route), 12.5, t.content_secondary))
                    .child(
                        text(display_name)
                            .font(typo::small())
                            .color(t.content)
                            .truncate(),
                    )
                    .child(modality_icons_row(s, t, route)),
            )
            .child(right),
    )
}

/// Compact modality capability icons (`Text/LLM`, `Image`, `Video`, `Audio`) replacing noisy
/// `(LLM · Image · Video · Audio)` strings in all model pickers.
fn modality_icons_row(s: &WatchmanState, t: &WatchmanTheme, route: &str) -> El {
    let (has_txt, has_img, has_vid, has_aud) = s.api_company_modalities(route);
    let mut r = row().shrink_by(0.0).center_y().gap(4.0);
    if has_txt {
        r = r.child(
            el().help("Text / LLM")
                .child(glass_icon(t, &ic::MESSAGE_SQUARE, 11.0, t.content_faint)),
        );
    }
    if has_img {
        r = r.child(
            el().help("Image generation")
                .child(glass_icon(t, &ic::IMAGE, 11.0, t.content_faint)),
        );
    }
    if has_vid {
        r = r.child(
            el().help("Video generation")
                .child(glass_icon(t, &ic::VIDEO, 11.0, t.content_faint)),
        );
    }
    if has_aud {
        r = r.child(
            el().help("Audio / Voice")
                .child(glass_icon(t, &ic::MIC, 11.0, t.content_faint)),
        );
    }
    r
}

/// Topic: workspace model picker
/// Renders one selectable model row with favorites star, quota/Free badges, and disabled-reason tooltips.
#[allow(clippy::too_many_arguments)]
fn model_option_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    agent_name: &str,
    provenance: &str,
    model_value: &str,
    model_label: &str,
    leading_icon: Option<&'static Icon>,
    target: ModelPickerTarget,
) -> El {
    let fav_key = format!("{agent_name}:{model_value}");
    let is_fav = s.favorite_models.contains(&fav_key);
    let disabled = s.model_disabled_reason(agent_name, Some(model_value));
    let is_chat = target == ModelPickerTarget::UmaChat;
    let selected = disabled.is_none()
        && if is_chat {
            s.uma_effective_agent() == agent_name && s.uma_effective_model() == model_value
        } else {
            s.selected_agent == agent_name && s.selected_model == model_value
        };
    let ag = agent_name.to_string();
    let mv = model_value.to_string();
    let fav_k = fav_key.clone();

    let mut label_col = col()
        .role("menuitem")
        .label(model_label.to_string())
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .gap(1.0)
        .child(
            text(model_label.to_string())
                .font(typo::label())
                .color(if disabled.is_some() {
                    t.content_faint
                } else if selected {
                    t.content
                } else {
                    t.content_secondary
                })
                .truncate(),
        )
        .child(
            text(provenance.to_string())
                .font(typo::small())
                .color(t.content_faint)
                .truncate(),
        );

    if let Some(reason) = disabled.as_ref() {
        label_col = label_col.help(reason.detail.clone());
    } else {
        label_col = label_col.on_press(move |s: &mut WatchmanState| {
            if is_chat {
                s.uma_select_model(ag.clone(), mv.clone());
            } else {
                s.select_model(ag.clone(), mv.clone());
            }
        });
    }

    let mut row_el = row()
        .key(format!("model-row-{agent_name}-{model_value}"))
        .w_full()
        .px(6.0)
        .py(5.0)
        .gap(6.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if selected {
            t.selection
        } else {
            Color::TRANSPARENT
        });

    if disabled.is_none() {
        row_el = row_el.hover(t.selection_subtle);
    }

    let bucket_limit_chip = if disabled.is_none()
        && WatchmanState::normalize_provider_id(agent_name) == "antigravity"
    {
        let active_id = if is_chat {
            s.uma_active_account_id_for("antigravity")
        } else {
            s.active_account_id_for("antigravity")
        };
        s.usage_for_account("antigravity", &active_id)
            .filter(|u| !u.groups.is_empty())
            .and_then(|u| {
                let low_m = model_value.to_ascii_lowercase();
                let wants_cg = low_m.contains("claude") || low_m.contains("gpt");
                u.groups.iter().find(|g| {
                    let gl = g.label.to_ascii_lowercase();
                    if wants_cg {
                        gl.contains("claude") || gl.contains("gpt")
                    } else {
                        gl.contains("gemini")
                    }
                })
            })
            .map(|g| {
                let now_ms = watchman_engine::current_unix_ms();
                let show_rem = s.providers.snapshot.prefs.show_remaining_usage;
                let mut r = row().center_y().gap(5.0);
                for w in [&g.session, &g.weekly].into_iter().flatten() {
                    let used = w.used_percent.min(100);
                    let rem = 100u8.saturating_sub(used);
                    let shown = if show_rem { rem } else { used };
                    let tone = if rem == 0 {
                        t.danger
                    } else if rem <= 20 {
                        srgb(251, 191, 36)
                    } else {
                        t.content_faint
                    };
                    r = r.child(
                        text(format!("{} {shown}%", w.label))
                            .font(typo::badge())
                            .color(tone)
                            .help(format!(
                                "{} ({}): {used}% used · {}",
                                g.label,
                                w.label,
                                w.reset_countdown_label(now_ms)
                            )),
                    );
                }
                r
            })
    } else {
        None
    };

    // Show a green `Free` badge with RPM/RPD hover details on free-eligible API pool models.
    let free_api_chip = s
        .api_pool_model_for(agent_name, model_value)
        .filter(|(_, m)| m.free_available)
        .map(|(_, m)| {
            let mut parts = Vec::new();
            if let Some(rpm) = m.free_rpm {
                parts.push(format!("{rpm} RPM"));
            }
            if let Some(rpd) = m.free_rpd {
                parts.push(format!("{rpd}/day"));
            }
            if let Some(note) = m.pricing_note.as_deref().filter(|n| !n.trim().is_empty()) {
                parts.push(note.trim().to_string());
            }
            let tip = if parts.is_empty() {
                "Available on free tier".to_string()
            } else {
                format!("Free tier · {}", parts.join(" · "))
            };
            el().shrink_by(0.0)
                .help(tip)
                .child(badge(t, "Free", t.sage))
        });

    row_el = row_el
        .child(icon_button(
            t,
            format!("fav-{fav_key}"),
            if is_fav { &ic::STAR_FILLED } else { &ic::STAR },
            if is_fav {
                "Remove favorite"
            } else {
                "Pin model to Favorites"
            },
            20.0,
            is_fav,
            false,
            move |s: &mut WatchmanState| s.toggle_favorite_model(fav_k.clone()),
        ))
        .children(leading_icon.map(|g| {
            glass_icon(
                t,
                g,
                13.5,
                if disabled.is_some() {
                    t.content_faint
                } else {
                    t.content_secondary
                },
            )
        }))
        .child(label_col)
        .children(bucket_limit_chip)
        .children(free_api_chip)
        .children(disabled.map(|reason| {
            let is_warn = matches!(
                reason.badge,
                "Out of credits" | "Limit reached" | "429 limit" | "Key invalid"
            );
            el().shrink_by(0.0).child(badge(
                t,
                reason.badge,
                if is_warn {
                    t.danger
                } else if reason.badge == "Needs paid key" {
                    t.skill
                } else {
                    t.content_faint
                },
            ))
        }))
        .children(selected.then(|| glass_icon(t, &ic::CHECK, 13.0, t.accent)));

    row_el
}

/// Topic: workspace model picker
/// Renders one left-rail provider tab button in the unified model picker popover.
fn provider_tab(
    t: &WatchmanTheme,
    key: impl Into<String>,
    label: &str,
    glyph: Option<&'static Icon>,
    active: bool,
    installed: bool,
    on_press: impl Fn(&mut WatchmanState) + 'static,
) -> El {
    let lead = match glyph {
        Some(g) => glass_icon(
            t,
            g,
            13.5,
            if active {
                t.content
            } else if installed {
                t.content_secondary
            } else {
                t.content_faint
            },
        ),
        None => status_dot(
            if installed { t.sage } else { t.content_faint },
            5.0,
            None,
        ),
    };
    row()
        .key(key.into())
        .role("button")
        .label(label.to_string())
        .w_full()
        .h(26.0)
        .px(8.0)
        .gap(6.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if active {
            t.selection
        } else {
            Color::TRANSPARENT
        })
        .hover(t.selection_subtle)
        .on_press(on_press)
        .child(lead)
        .child(
            text(label.to_string())
                .font(typo::small())
                .color(if active { t.content } else { t.content_muted })
                .truncate(),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Topic: tests
    /// Verifies Chat (`API Keys`) and Station (`Incode`) pickers render connected providers first and slide cleanly.
    #[test]
    fn renders_chat_api_keys_and_station_incode_pickers_with_slide_offset() {
        // Initialize WatchmanState with struct literal to satisfy clippy::field_reassign_with_default.
        let mut s = WatchmanState {
            active_popover: Some(SessionPopover::Model),
            model_provider_tab: "incode".into(),
            model_api_company_offset: 4,
            ..WatchmanState::default()
        };
        s.uma.active_popover = Some(UmaPopover::Model);
        s.uma.chat_provider_tab = "api".into();
        s.uma.chat_api_company_offset = 4;
        s.providers.snapshot.api_pool = Some(watchman_engine::ApiPoolSnapshot {
            providers: vec![watchman_engine::ApiPoolProvider {
                id: "zai".into(),
                name: "Z.ai API".into(),
                has_free_key: true,
                models: vec![watchman_engine::ApiPoolModel {
                    id: "glm-5.3-flash".into(),
                    label: "GLM 5.3 Flash".into(),
                    free_available: true,
                    available_now: true,
                    ..Default::default()
                }],
                ..Default::default()
            }],
            ..Default::default()
        });
        let t = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
        let kit = Kit::neutral(true);
        let mut overlays = Vec::new();
        let _station = model_picker_popover_compact(&s, &t, &kit, &mut overlays, Placement::TopStart, false);
        let _chat = chat_model_picker_popover_compact(&s, &t, &kit, &mut overlays, Placement::TopStart, false);
        assert_eq!(overlays.len(), 2);
    }
}
