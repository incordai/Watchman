//! Exact 1:1 port of `D:\Projects\watchman\src\features\settings\ui\ResearchSettings.tsx`,
//! `ResearchConnectors.tsx`, `ResearchWebSearch.tsx`, and `ResearchKeys.tsx`.
//! 3 compact left-aligned icon tabs:
//! 1. `Model` — Per-CLI tab selector + live Model & Effort dropdowns + live HTTP research test bench
//! 2. `Sources` — All 12 live HTTP sources + 16-vertical News category dropdown + Accounts (Reddit/X/GitHub connectors) + 8-provider Web search with live usage & paid-quota toggle
//! 3. `Reach & keys` — All 10 canonical keys (incl. Google 2-field API Key + Engine ID) + 7 Time windows (`4h`..`90d` with provider date-filter note) & Depth (`Quick`/`Standard`/`Deep`)

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{
    RESEARCH_KEY_PROVIDERS, RESEARCH_NEWS_CATEGORIES, RESEARCH_SOURCES, RESEARCH_WEB_PROVIDERS,
    RESEARCH_WINDOW_CHOICES, research_web_provider_spec, research_web_window_note,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, form_surface,
    glass_card, glass_input, segment_button, segmented_tray, settings_group, settings_row,
    settings_tabs, toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use super::settings_agents::{
    MANTHAN_PENDING, MANTHAN_TAB, build_cli_tabs, cli_tab_title, cli_tabs_row,
    disabled_not_available_dd, find_label, is_api_source_configured, not_available_reason,
    select_dd, select_dd_with_icon, slot_model_and_effort_options,
};
use crate::state::{ResearchSettingsTab, WatchmanState};

const RESEARCH_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "model",
        label: "Model",
        icon: &ic::SEARCH,
        description: Some("The model that splits a question into web tasks and reads pages; Chat's model still writes the answer."),
    },
    SettingsTabDef {
        id: "sources",
        label: "Sources",
        icon: &ic::GLOBE,
        description: Some("Live HTTP data & community sources, news vertical isolation, and web search provider."),
    },
    SettingsTabDef {
        id: "reach",
        label: "Reach & keys",
        icon: &ic::KEY,
        description: Some("How far back evidence may be, how deep research searches, and search/paper API keys."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tab = s.agent_sec.research_tab;
    let active_id = match tab {
        ResearchSettingsTab::Model => "model",
        ResearchSettingsTab::Sources => "sources",
        ResearchSettingsTab::ReachKeys => "reach",
    };

    let tab_bar = settings_tabs(
        t,
        "res-set",
        &RESEARCH_TABS,
        active_id,
        |st: &mut WatchmanState, id| {
            st.agents_full.open_dd = None;
            st.agent_sec.research_tab = match id {
                "sources" => ResearchSettingsTab::Sources,
                "reach" => ResearchSettingsTab::ReachKeys,
                _ => ResearchSettingsTab::Model,
            };
        },
    );

    let body = match tab {
        ResearchSettingsTab::Model => model_tab(s, t, kit, overlays),
        ResearchSettingsTab::Sources => sources_tab(s, t, kit, overlays),
        ResearchSettingsTab::ReachKeys => reach_keys_tab(s, t, kit),
    };

    col()
        .key("settings-research-page")
        .w_full()
        .gap(14.0)
        .child(tab_bar)
        .child(body)
}

fn model_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let p = &s.agent_sec.research_prefs;
    let tabs = build_cli_tabs(s, true);
    let prov_owned = if !p.provider.trim().is_empty() && !p.provider.eq_ignore_ascii_case("auto") {
        s.resolve_default_cli_tab(&p.provider, true)
    } else {
        s.resolve_default_cli_tab(&s.agents_full.res_cli_tab, true)
    };
    let prov = prov_owned.as_str();
    let prov_title = cli_tab_title(s, prov);
    let cur_model = p.model_for(prov);
    let cur_effort = p.effort_for(prov);
    let (m_opts, def_m, e_opts, def_e) = slot_model_and_effort_options(
        s,
        prov,
        watchman_engine::AgentModelSlot::Research,
        &cur_model,
    );

    let detail_row = if prov == MANTHAN_TAB {
        settings_row(
            t,
            "Manthan",
            Some(MANTHAN_PENDING),
            badge(t, "Coming soon", t.content_faint),
        )
    } else if !prov.starts_with("api:") && !s.is_agent_tab_available(prov) {
        let why = not_available_reason(s, prov);
        settings_row(
            t,
            prov_title,
            Some(why.as_str()),
            row()
                .center_y()
                .gap(8.0)
                .child(disabled_not_available_dd(t, "res-unavail-m", &why))
                .child(disabled_not_available_dd(t, "res-unavail-e", &why)),
        )
    } else {
        let pk_m = prov.to_string();
        let pk_e = prov.to_string();
        let model_dd = select_dd_with_icon(
            t,
            kit,
            overlays,
            "res-model-dd",
            find_label(&m_opts, &cur_model, &def_m),
            Some(ic::resolve_provider(prov)),
            &cur_model,
            &m_opts,
            s.agents_full.open_dd.as_deref() == Some("res-model-dd"),
            move |st: &mut WatchmanState, v: String| {
                st.agent_sec.research_prefs.set_model_for(&pk_m, v);
                st.persist_and_sync_research();
            },
        );
        let effort_dd = select_dd(
            t,
            kit,
            overlays,
            "res-effort-dd",
            find_label(&e_opts, &cur_effort, &def_e),
            &cur_effort,
            &e_opts,
            s.agents_full.open_dd.as_deref() == Some("res-effort-dd"),
            move |st: &mut WatchmanState, v: String| {
                st.agent_sec.research_prefs.set_effort_for(&pk_e, v);
                st.persist_and_sync_research();
            },
        );
        let mut res_ctrl = row().center_y().gap(8.0);
        if prov.starts_with("api:") && !is_api_source_configured(s, prov) {
            res_ctrl = res_ctrl.child(button(
                t,
                "res-open-prov",
                "Add API key",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::KEY),
                None,
                Some("Configure API key for this provider in Settings › Providers › Keys"),
                |st: &mut WatchmanState| {
                    st.select_settings_section(crate::state::SettingsSection::Providers);
                    st.providers.tab = crate::state::ProvidersTab::Keys;
                },
            ));
        }
        res_ctrl = res_ctrl.child(model_dd).child(effort_dd);
        let desc = format!("Research runs on {def_m} unless another model is picked.");
        settings_row(
            t,
            prov_title,
            Some(desc.as_str()),
            res_ctrl,
        )
    };

    let planner_group = settings_group(
        t,
        Some("Research model"),
        vec![
            cli_tabs_row(
                s,
                t,
                kit,
                overlays,
                "res-prov",
                "Provider",
                "Each provider or API service keeps its own research model; research runs on the agent you chat with.",
                &tabs,
                prov,
                |st: &mut WatchmanState, id: String| {
                    st.agents_full.open_dd = None;
                    st.agents_full.res_cli_tab = id.clone();
                    st.agent_sec.research_prefs.provider = id;
                    st.persist_and_sync_research();
                },
            ),
            detail_row,
        ],
    );

    let mut runner = form_surface(
        t,
        Some("Live HTTP research test (POST /memory/research/context · 0 MCP)"),
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(
                t,
                kit,
                "res-query-input",
                &s.host.research_query_input,
                "Ask live research (markets, docs, news, crypto, web)…",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.host.research_query_input,
            )))
            .child(button(
                t,
                "res-run-btn",
                if s.host.research_busy { "Searching…" } else { "Search" },
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::SEARCH),
                None,
                None,
                |st: &mut WatchmanState| st.run_live_research(),
            )),
    );

    if let Some(ref res) = s.host.research_result {
        runner = col().w_full().gap(10.0).child(runner).child(glass_card(
            t,
            col().w_full().padding(14.0).child(
                text(res.clone()).font(typo::mono()).color(t.content_secondary).w_full().wrap(),
            ),
        ));
    }

    col()
        .key("res-set-panel-model")
        .w_full()
        .gap(16.0)
        .child(planner_group)
        .child(runner)
}

fn sources_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let p = &s.agent_sec.research_prefs;

    let mut rows: Vec<El> = RESEARCH_SOURCES
        .iter()
        .map(|(id, name, desc)| {
            let on = p.enabled_sources.iter().any(|x| x == id);
            let sid = *id;
            settings_row(
                t,
                *name,
                Some(*desc),
                toggle(t, format!("res-src-{sid}"), *name, on, move |st: &mut WatchmanState, _| {
                    st.toggle_research_source(sid);
                }),
            )
        })
        .collect();

    // All 16 strictly isolated Inveda news categories via dropdown (no invalid "world" button)
    let news_opts: Vec<DropdownOption> = RESEARCH_NEWS_CATEGORIES
        .iter()
        .map(|(id, label)| DropdownOption::simple((*id).to_string(), (*label).to_string()))
        .collect();
    let news_cur_lbl = RESEARCH_NEWS_CATEGORIES
        .iter()
        .find(|(id, _)| *id == p.news_category)
        .map(|(_, l)| (*l).to_string())
        .unwrap_or_else(|| "Auto (isolated by topic)".into());
    rows.push(settings_row(
        t,
        "News article category",
        Some("Locks News fetches to one vertical so articles never mix across categories. Auto isolates the single best category per question."),
        select_dd(
            t,
            kit,
            overlays,
            "res-news-cat-dd",
            news_cur_lbl,
            &p.news_category,
            &news_opts,
            s.agents_full.open_dd.as_deref() == Some("res-news-cat-dd"),
            |st: &mut WatchmanState, v: String| {
                st.agent_sec.research_prefs.news_category = v;
                st.persist_and_sync_research();
            },
        ),
    ));

    // Accounts (ResearchConnectors): Reddit, X, GitHub connector bindings from Settings › Connectors
    let connector_specs: [(&str, &str, &'static str, &str); 3] = [
        ("reddit", "Reddit", "res-conn-reddit-dd", "None: Reddit's public pages"),
        ("x", "X", "res-conn-x-dd", "None: X is not searched"),
        ("github", "GitHub", "res-conn-github-dd", "None: GitHub's public search"),
    ];
    let connector_rows: Vec<El> = connector_specs
        .into_iter()
        .map(|(site, label, dd_key, none_label)| {
            let mine: Vec<&watchman_engine::ConnectorRecord> = s
                .host
                .connectors
                .iter()
                .filter(|c| c.kind.eq_ignore_ascii_case(site))
                .collect();
            let chosen_id = p
                .connectors
                .get(site)
                .filter(|id| mine.iter().any(|c| &c.id == *id))
                .cloned()
                .unwrap_or_else(|| "none".into());
            let mut opts = vec![DropdownOption::simple("none", none_label)];
            for c in &mine {
                let suffix = if c.auth == "api" {
                    " (API)"
                } else if c.auth == "login-window" {
                    " (my account)"
                } else {
                    ""
                };
                opts.push(DropdownOption::simple(
                    c.id.clone(),
                    format!("{}{suffix}", c.label),
                ));
            }
            let cur_lbl = find_label(&opts, &chosen_id, none_label);
            let desc = if mine.is_empty() {
                "No connector for this site yet: add one in Settings › Connectors."
            } else if chosen_id == "none" {
                "Using public route (or pick a configured connector)."
            } else {
                "Reads through the picked connector; credentials sync directly to inmem."
            };
            let site_owned = site.to_string();
            settings_row(
                t,
                label,
                Some(desc),
                select_dd(
                    t,
                    kit,
                    overlays,
                    dd_key,
                    cur_lbl,
                    &chosen_id,
                    &opts,
                    s.agents_full.open_dd.as_deref() == Some(dd_key),
                    move |st: &mut WatchmanState, v: String| {
                        if v == "none" {
                            st.agent_sec.research_prefs.connectors.remove(&site_owned);
                        } else {
                            st.agent_sec
                                .research_prefs
                                .connectors
                                .insert(site_owned.clone(), v);
                        }
                        st.persist_and_sync_research();
                    },
                ),
            )
        })
        .collect();

    // Web search: all 8 choices (builtin + 7 paid providers) + quota/rate words + live usage badge + allow_paid toggle
    let ws = p.web_search.as_str();
    let ws_spec = research_web_provider_spec(ws);
    let ws_opts: Vec<DropdownOption> = RESEARCH_WEB_PROVIDERS
        .iter()
        .map(|prov| DropdownOption::simple(prov.id, prov.name))
        .collect();
    let ws_desc = if ws == "builtin" {
        ws_spec.words.to_string()
    } else if let Some(note) = ws_spec.note {
        format!("{}: {} {note}", ws_spec.name, ws_spec.words)
    } else {
        format!("{}: {}", ws_spec.name, ws_spec.words)
    };

    let usage_badge = if ws != "builtin" {
        s.agent_sec.research_usage.get(ws).map(|u| {
            let (used, period_lbl) = match ws_spec.quota_period {
                "day" => (u.day_count, "today"),
                "month" => (u.month_count, "this month"),
                _ => (u.total, "total"),
            };
            let txt = if ws_spec.free_searches > 0 {
                format!("{used}/{} free ({period_lbl})", ws_spec.free_searches)
            } else {
                format!("{used} searches ({period_lbl})")
            };
            badge(t, txt, t.accent)
        })
    } else {
        None
    };

    let paid_on = p.allow_paid.iter().any(|x| x == ws);
    let ws_id = ws.to_string();
    let mut web_rows = vec![settings_row(
        t,
        "Search with",
        Some(ws_desc.as_str()),
        row()
            .center_y()
            .gap(8.0)
            .children(usage_badge)
            .child(select_dd(
                t,
                kit,
                overlays,
                "res-ws-dd",
                ws_spec.name.to_string(),
                ws,
                &ws_opts,
                s.agents_full.open_dd.as_deref() == Some("res-ws-dd"),
                |st: &mut WatchmanState, v: String| {
                    st.agent_sec.research_prefs.web_search = v;
                    st.persist_and_sync_research();
                },
            )),
    )];

    if ws != "builtin" {
        let paid_desc = if ws_spec.free_searches == 0 {
            format!(
                "{} has no free searches: Research searches it only with this on.",
                ws_spec.name
            )
        } else {
            let period_word = match ws_spec.quota_period {
                "day" => "today",
                "month" => "this month",
                _ => "so far",
            };
            let used_str = s
                .agent_sec
                .research_usage
                .get(ws)
                .map(|u| match ws_spec.quota_period {
                    "day" => u.day_count.to_string(),
                    "month" => u.month_count.to_string(),
                    _ => u.total.to_string(),
                })
                .unwrap_or_else(|| "unknown".into());
            format!(
                "Used {period_word}: {used_str} of {} free. Off, Research stops searching {} when the free searches are used.",
                ws_spec.free_searches, ws_spec.name
            )
        };
        web_rows.push(settings_row(
            t,
            "Allow paid use beyond the free quota",
            Some(paid_desc.as_str()),
            toggle(
                t,
                "res-allow-paid-sw",
                "Allow paid use beyond free quota",
                paid_on,
                move |st: &mut WatchmanState, _| {
                    if let Some(pos) = st
                        .agent_sec
                        .research_prefs
                        .allow_paid
                        .iter()
                        .position(|x| x == &ws_id)
                    {
                        st.agent_sec.research_prefs.allow_paid.remove(pos);
                    } else {
                        st.agent_sec.research_prefs.allow_paid.push(ws_id.clone());
                    }
                    st.persist_and_sync_research();
                },
            ),
        ));
    }

    col()
        .key("res-set-panel-sources")
        .w_full()
        .gap(16.0)
        .child(settings_group(
            t,
            Some("Live data & community sources (inmem HTTP · 0 MCP)"),
            rows,
        ))
        .child(settings_group(t, Some("Accounts"), connector_rows))
        .child(settings_group(t, Some("Web search"), web_rows))
}

fn reach_keys_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let p = &s.agent_sec.research_prefs;

    let key_rows: Vec<El> = s
        .agent_sec
        .research_keys
        .iter()
        .map(|k| {
            let kid = k.id.clone();
            settings_row(
                t,
                k.label.clone(),
                Some("Stored server-side in inmem /memory/research/keys (masked — never read back to UI)"),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(badge(
                        t,
                        if k.saved { "Saved ••••••" } else { "Not set" },
                        if k.saved { t.sage } else { t.content_faint },
                    ))
                    .child(button(
                        t,
                        format!("res-ksel-{}", k.id),
                        if s.agent_sec.research_key_id == k.id {
                            "Selected"
                        } else if k.saved {
                            "Replace"
                        } else {
                            "Add"
                        },
                        if s.agent_sec.research_key_id == k.id {
                            ButtonKind::Primary
                        } else {
                            ButtonKind::Secondary
                        },
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| st.agent_sec.research_key_id = kid.clone(),
                    )),
            )
        })
        .collect();

    let selected_lbl = RESEARCH_KEY_PROVIDERS
        .iter()
        .find(|(id, _)| *id == s.agent_sec.research_key_id)
        .map(|(_, l)| *l)
        .unwrap_or("Provider");
    let is_google = s.agent_sec.research_key_id == "google";

    let mut key_inputs = row()
        .w_full()
        .center_y()
        .gap(8.0)
        .child(badge(t, selected_lbl, t.accent))
        .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(
            t,
            kit,
            "res-key-val-in",
            &s.agent_sec.research_key_val_input,
            if is_google {
                "Google Search API key (sent directly to inmem)…"
            } else {
                "Paste API key (stored securely, cleared after save)…"
            },
            Some(&ic::KEY),
            |st: &mut WatchmanState| &mut st.agent_sec.research_key_val_input,
        )));
    if is_google {
        key_inputs = key_inputs.child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(
            t,
            kit,
            "res-key-id2-in",
            &s.agent_sec.research_key_id2_input,
            "Google Search Engine ID (cx)…",
            None,
            |st: &mut WatchmanState| &mut st.agent_sec.research_key_id2_input,
        )));
    }
    key_inputs = key_inputs
        .child(button(
            t,
            "res-key-save-btn",
            "Save Key",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::KEY),
            None,
            None,
            |st: &mut WatchmanState| st.save_research_key_action(false),
        ))
        .child(button(
            t,
            "res-key-clear-btn",
            "Remove",
            ButtonKind::Danger,
            ButtonSize::Sm,
            Some(&ic::TRASH2),
            None,
            None,
            |st: &mut WatchmanState| st.save_research_key_action(true),
        ));

    let key_form = form_surface(
        t,
        Some("Save or remove research / search key"),
        key_inputs,
    );

    let win_desc = match research_web_window_note(p) {
        Some(note) => format!(
            "Only articles, posts, videos, issues and markets inside this timing window count as evidence (24h default). {note}"
        ),
        None => "Only articles, posts, videos, issues and markets inside this timing window count as evidence (24h default).".into(),
    };

    let reach_group = settings_group(
        t,
        Some("Reach"),
        vec![
            settings_row(
                t,
                "Time window",
                Some(win_desc.as_str()),
                segmented_tray(
                    t,
                    RESEARCH_WINDOW_CHOICES
                        .into_iter()
                        .map(|(v, lbl)| {
                            segment_button(
                                t,
                                format!("res-win-{v}"),
                                lbl,
                                p.window == v,
                                move |st: &mut WatchmanState, _| {
                                    st.agent_sec.research_prefs.window = v.into();
                                    st.persist_and_sync_research();
                                },
                            )
                        })
                        .collect(),
                ),
            ),
            settings_row(
                t,
                "Depth",
                Some("Quick asks each source once; Deep adds follow-up searches, enables all 5 core Inveda sources, and reads more comments and captions."),
                segmented_tray(
                    t,
                    [("quick", "Quick"), ("default", "Standard"), ("deep", "Deep")]
                        .into_iter()
                        .map(|(v, lbl)| {
                            segment_button(
                                t,
                                format!("res-dep-{v}"),
                                lbl,
                                p.depth == v,
                                move |st: &mut WatchmanState, _| {
                                    st.agent_sec.research_prefs.depth = v.into();
                                    st.persist_and_sync_research();
                                },
                            )
                        })
                        .collect(),
                ),
            ),
        ],
    );

    col()
        .key("res-set-panel-reach")
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("Research & search keys (10 canonical keys)"), key_rows))
        .child(key_form)
        .child(reach_group)
}
