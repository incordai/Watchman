//! Watchman Automations (`AutomationsView.tsx` 1:1 port):
//! - Left sidebar (`280px`): `Filter automations` + `+` ("Set up a built-in") + live cards for
//!   every engine built-in (per-project Proxy, per-folder Auditor, install-wide Background jobs),
//!   each with its own toggle switch, trigger summary, project, and resolved model.
//! - Right main pane: `Set up a built-in` 3-card picker when nothing is open, OR the full
//!   `ProxyEditor` (Chat + Settings), `AuditorEditor` (6 tabs + Insi + GitHub), or
//!   `BackgroundJobsPanel` (Model + Runs + Pace).

#![forbid(unsafe_code)]

mod auditor;
mod insi_checks;
mod jobs;
mod proxy;

use rune::{El, Icon, ScrollSpec, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{
    AgentModelSlot, JOBS_TRIGGER, audit_on_for, audit_trigger_label, jobs_is_on,
    project_short_label, proxy_on_for, proxy_trigger_label,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_divider, glass_icon, glass_input, glass_vdivider,
    icon_button, neu_inset, neu_outset, neu_raised, settings_group, settings_row, toggle_switch,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::pages::settings_agents::{
    LOCAL_TAB, MANTHAN_TAB, active_cli_note_row, build_cli_tabs, cli_tab_title,
};
use crate::pages::settings_agents_ext::engine_agent_key;
use crate::state::automations::BuiltinSelection;
use crate::state::{AgentsFullTab, SettingsSection, WatchmanState};

/// Resolved human-readable model + provider icon + effort for an Automations sidebar card or box.
/// Guaranteed never to emit `"Auto"`, `"Default"`, raw `"agy"`, or `newest:`/`top:` tokens.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ResolvedJobModelBadge {
    pub provider_id: String,
    pub provider_label: String,
    pub model_label: String,
    pub effort_label: String,
}

fn slot_for_job(job_key: &str) -> AgentModelSlot {
    match job_key {
        "auditor" => AgentModelSlot::EngineAuditor,
        "proxy" => AgentModelSlot::EngineProxy,
        _ => AgentModelSlot::EngineTitles,
    }
}

fn normalize_badge_provider(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("auto")
        || trimmed.eq_ignore_ascii_case("default")
    {
        return String::new();
    }
    if trimmed.starts_with("api:") {
        return trimmed.to_string();
    }
    let low = trimmed.to_ascii_lowercase();
    if low == "engine" || low == "local" {
        return LOCAL_TAB.into();
    }
    WatchmanState::normalize_provider_id(trimmed)
}

fn format_clean_effort(raw: &str, fallback: &str) -> String {
    let pick = |s: &str| -> Option<&'static str> {
        match s.trim().to_ascii_lowercase().as_str() {
            "min" | "minimal" | "low" => Some("Low"),
            "medium" | "med" | "standard" => Some("Medium"),
            "high" => Some("High"),
            "xhigh" | "extra_high" | "extra-high" => Some("XHigh"),
            "max" => Some("Max"),
            _ => None,
        }
    };
    pick(raw)
        .or_else(|| pick(fallback))
        .unwrap_or("Low")
        .to_string()
}

fn split_embedded_effort_suffix(raw: &str) -> (String, Option<&'static str>) {
    let trimmed = raw.trim();
    let low = trimmed.to_ascii_lowercase();
    for (suffix, effort) in [
        ("-xhigh", "xhigh"),
        ("_xhigh", "xhigh"),
        (" xhigh", "xhigh"),
        ("-extra-high", "xhigh"),
        ("-extra_high", "xhigh"),
        ("-minimal", "low"),
        ("-medium", "medium"),
        ("_medium", "medium"),
        (" medium", "medium"),
        ("-high", "high"),
        ("_high", "high"),
        (" high", "high"),
        ("-low", "low"),
        ("_low", "low"),
        (" low", "low"),
        ("-max", "max"),
        ("_max", "max"),
        (" max", "max"),
        ("-min", "low"),
    ] {
        if let Some(stem) = low.strip_suffix(suffix) {
            let clean_len = stem.trim().len();
            if clean_len > 0 {
                return (trimmed[..clean_len].trim().to_string(), Some(effort));
            }
        }
    }
    (trimmed.to_string(), None)
}

fn is_forbidden_display_token(provider_id: &str, s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return true;
    }
    let low = t.to_ascii_lowercase();
    // GitHub Copilot natively uses `"Auto"` (including for free Copilot accounts).
    if low == "auto" && provider_id.eq_ignore_ascii_case("copilot") {
        return false;
    }
    low == "auto"
        || low == "default"
        || low == "agy"
        || low.starts_with("newest:")
        || low.starts_with("top:")
}

fn catalog_for_provider(s: &WatchmanState, provider_id: &str) -> Vec<(String, String)> {
    if provider_id == LOCAL_TAB {
        let mut out = Vec::new();
        if !s.agent_sec.local_models.llm_model.trim().is_empty() {
            out.push((
                s.agent_sec.local_models.llm_model.clone(),
                s.agent_sec.local_models.llm_model.clone(),
            ));
        }
        return out;
    }
    if let Some(pid) = provider_id.strip_prefix("api:") {
        let mut out = Vec::new();
        if let Some(a) = s
            .engine
            .agents
            .iter()
            .find(|a| a.name.eq_ignore_ascii_case(provider_id))
        {
            for m in &a.models {
                out.push((m.value.clone(), m.label.clone()));
            }
        }
        if let Some(ref pool) = s.providers.snapshot.api_pool
            && let Some(p) = pool.providers.iter().find(|p| p.id.eq_ignore_ascii_case(pid))
        {
            for m in &p.models {
                let val = format!("{pid}::{}", m.id);
                if !out.iter().any(|(v, _)| v == &val) {
                    let lbl = if m.label.is_empty() {
                        m.id.clone()
                    } else {
                        m.label.clone()
                    };
                    out.push((val, lbl));
                }
            }
        }
        return out;
    }
    s.models_for_agent(provider_id)
        .into_iter()
        .map(|m| (m.value, m.label))
        .collect()
}

/// Resolves the clean `(provider_id, provider_label, model_label, effort_label)` for any engine
/// automation job (`"proxy"`, `"auditor"`, `"titles"`). Never returns `"Auto"`, `"Default"`,
/// `"agy"`, or raw `newest:`/`top:` tokens.
pub(crate) fn format_engine_model_badge(
    s: &WatchmanState,
    job_key: &str,
    engine_agent: Option<&str>,
    engine_model: Option<&str>,
    engine_effort: Option<&str>,
) -> ResolvedJobModelBadge {
    let slot = slot_for_job(job_key);
    let provider_id = engine_agent
        .map(normalize_badge_provider)
        .filter(|p| !p.is_empty())
        .or_else(|| {
            let p = normalize_badge_provider(&s.selected_agent);
            (!p.is_empty()).then_some(p)
        })
        .or_else(|| {
            s.engine
                .active_cli
                .as_deref()
                .map(normalize_badge_provider)
                .filter(|p| !p.is_empty())
        })
        .unwrap_or_else(|| {
            let picked = s.resolve_default_cli_tab("", true);
            if picked.is_empty() {
                LOCAL_TAB.into()
            } else {
                picked
            }
        });

    let eng_key = engine_agent_key(&provider_id);
    let saved_pair = match job_key {
        "auditor" => s.agents_full.engine_models.auditor.get(&eng_key),
        "proxy" => s.agents_full.engine_models.proxy.get(&eng_key),
        _ => s.agents_full.engine_models.titles.get(&eng_key),
    };

    let catalog = catalog_for_provider(s, &provider_id);
    let (def_model, def_effort) =
        watchman_engine::resolve_agent_slot_default(&provider_id, slot, &catalog);

    let raw_model = engine_model
        .map(str::trim)
        .filter(|m| !is_forbidden_display_token(&provider_id, m))
        .or_else(|| {
            saved_pair
                .map(|p| p.model.trim())
                .filter(|m| !is_forbidden_display_token(&provider_id, m))
        })
        .unwrap_or("");

    let (base_raw_model, embedded_effort) = split_embedded_effort_suffix(raw_model);

    let mut model_label = if raw_model.is_empty() {
        def_model.clone()
    } else if let Some((_, lbl)) = catalog.iter().find(|(val, lbl)| {
        let tail = val.rsplit("::").next().unwrap_or(val);
        val.eq_ignore_ascii_case(raw_model)
            || tail.eq_ignore_ascii_case(raw_model)
            || val.eq_ignore_ascii_case(&base_raw_model)
            || tail.eq_ignore_ascii_case(&base_raw_model)
            || lbl.eq_ignore_ascii_case(raw_model)
            || lbl.eq_ignore_ascii_case(&base_raw_model)
    }) {
        lbl.clone()
    } else {
        let cleaned = base_raw_model.rsplit("::").next().unwrap_or(&base_raw_model).trim();
        if is_forbidden_display_token(&provider_id, cleaned) {
            def_model.clone()
        } else {
            watchman_engine::pretty_model_label(cleaned)
        }
    };

    // Strip any duplicate effort suffix from the resolved display label so we NEVER render
    // contradictory or redundant labels like `gemini-4-neon-high · Low` or `Gemini 4 Neon High · High`.
    let (clean_label, label_effort) = split_embedded_effort_suffix(&model_label);
    if !clean_label.is_empty() {
        model_label = clean_label;
    }

    if is_forbidden_display_token(&provider_id, &model_label) {
        model_label = if !is_forbidden_display_token(&provider_id, &def_model) {
            def_model
        } else if provider_id == LOCAL_TAB {
            "Incord Mini".into()
        } else if provider_id.eq_ignore_ascii_case("copilot") {
            "Auto".into()
        } else {
            cli_tab_title(s, &provider_id)
        };
    }

    let raw_effort = engine_effort
        .map(str::trim)
        .filter(|e| !e.is_empty())
        .or(embedded_effort)
        .or(label_effort)
        .or_else(|| {
            saved_pair
                .map(|p| p.effort.trim())
                .filter(|e| !e.is_empty())
        })
        .unwrap_or("");
    let effort_label = format_clean_effort(raw_effort, &def_effort);
    let provider_label = cli_tab_title(s, &provider_id);

    ResolvedJobModelBadge {
        provider_id,
        provider_label,
        model_label,
        effort_label,
    }
}

/// Shared Automation Box Model Summary Card (`JobModelSummary` 1:1):
/// - Lists EVERY installed & signed-in CLI and configured API source with provider logo + human model + effort
/// - Shows `ActiveCliNote` (with optional extra note, e.g. Insi sharing Auditor's model)
/// - Includes `"Configure in Agents › Background"` button navigating straight to `AgentsFullTab::Background`
pub(crate) fn job_model_summary_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    job_key: &'static str,
    title: &'static str,
    extra_note: Option<&str>,
) -> El {
    let tabs = build_cli_tabs(s, true);
    let available_tabs: Vec<_> = tabs
        .iter()
        .filter(|it| it.available && it.id != MANTHAN_TAB)
        .collect();

    // Keep AI Auditor wording strictly separate from the standalone Insi panel.
    let job_words = match job_key {
        "auditor" => "AI Auditor",
        "proxy" => "The proxy, its research and its fact-checks",
        _ => "The titles and the prompt reader",
    };

    let mut rows: Vec<El> = vec![settings_row(
        t,
        title,
        extra_note.or(Some("Each installed CLI and API service uses its own model for this job.")),
        button(
            t,
            format!("auto-open-bg-{job_key}"),
            "Configure in Agents › Background",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::SETTINGS),
            None,
            Some("Open Settings › Agents › Background to customize per-provider models and effort"),
            |st: &mut WatchmanState| {
                st.agents_full.tab = AgentsFullTab::Background;
                st.open_settings(SettingsSection::Agents);
            },
        ),
    )];

    if available_tabs.is_empty() {
        let single = format_engine_model_badge(s, job_key, None, None, None);
        rows.push(
            row()
                .w_full()
                .min_w(0.0)
                .px(14.0)
                .py(9.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .center_y()
                        .gap(7.0)
                        .child(el().shrink_by(0.0).child(glass_icon(
                            t,
                            ic::resolve_provider(&single.provider_id),
                            14.0,
                            t.content,
                        )))
                        .child(
                            text(single.provider_label)
                                .font(typo::small())
                                .color(t.content)
                                .min_w(0.0)
                                .shrink()
                                .truncate(),
                        ),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(
                            text(single.model_label)
                                .font(typo::small())
                                .color(t.content_secondary)
                                .max_w(260.0)
                                .truncate(),
                        )
                        .child(badge(t, single.effort_label, t.accent)),
                ),
        );
    } else {
        for tab in available_tabs {
            let b = format_engine_model_badge(s, job_key, Some(&tab.id), None, None);
            rows.push(
                row()
                    .w_full()
                    .min_w(0.0)
                    .px(14.0)
                    .py(8.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        row()
                            .grow(1.0)
                            .shrink()
                            .min_w(0.0)
                            .center_y()
                            .gap(7.0)
                            .child(el().shrink_by(0.0).child(glass_icon(
                                t,
                                ic::resolve_provider(&b.provider_id),
                                14.0,
                                t.content,
                            )))
                            .child(
                                text(b.provider_label)
                                    .font(typo::small())
                                    .color(t.content)
                                    .min_w(0.0)
                                    .shrink()
                                    .truncate(),
                            ),
                    )
                    .child(
                        row()
                            .shrink_by(0.0)
                            .center_y()
                            .gap(6.0)
                            .child(
                                text(b.model_label)
                                    .font(typo::small())
                                    .color(t.content_secondary)
                                    .max_w(260.0)
                                    .truncate(),
                            )
                            .child(badge(t, b.effort_label, t.accent)),
                    ),
            );
        }
    }

    rows.push(active_cli_note_row(s, t, job_words));
    settings_group(t, Some("Model"), rows)
}

/// Renders the Automations sidebar and main editor separating Proxy, Static Checks, Insi, AI Auditor, and Jobs.
/// Topic: automations split
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let q = s.auto.filter_input.text.trim().to_ascii_lowercase();

    // ── Left Sidebar (`280px`) ────────────────────────────────────────────
    let top_bar = row()
        .key("auto-sidebar-bar")
        .w_full()
        .h(38.0)
        .px(8.0)
        .center_y()
        .gap(4.0)
        .child(
            el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "auto-filter-input",
                &s.auto.filter_input,
                "Filter automations",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.auto.filter_input,
            )),
        )
        .child(icon_button(
            t,
            "auto-refresh",
            if s.auto.loading {
                &ic::LOADER_CIRCLE
            } else {
                &ic::REFRESH
            },
            "Refresh automations",
            26.0,
            false,
            false,
            |st: &mut WatchmanState| st.refresh_automations(),
        ))
        .child(icon_button(
            t,
            "auto-create-btn",
            &ic::PLUS,
            "Set up a built-in",
            26.0,
            s.auto.selection.is_none(),
            false,
            |st: &mut WatchmanState| st.open_builtin_selection(None),
        ));

    let mut list = col()
        .key("auto-sidebar-list")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .scroll(ScrollSpec::default())
        .padding(10.0)
        .gap(10.0);

    let mut row_count = 0usize;

    // 1. Proxy built-in cards (one per briefed project)
    for (idx, brief) in s.auto.proxy_config.briefs.iter().enumerate() {
        let proj_lbl = project_short_label(&brief.project);
        let dec = brief.decision.as_ref();
        let trigger = proxy_trigger_label(
            dec.map(|d| d.mode.as_str()).unwrap_or("off"),
            dec.map(|d| d.auto_max_severity).unwrap_or(4),
        );
        let hay = format!("proxy {trigger} {} {proj_lbl}", brief.project).to_ascii_lowercase();
        if !q.is_empty() && !hay.contains(&q) {
            continue;
        }
        let enabled = proxy_on_for(&s.auto.proxy_config, &brief.project);
        let res_p = s.auto.proxy_config.resolved.get(&brief.project);
        let model_badge = format_engine_model_badge(
            s,
            "proxy",
            res_p
                .map(|r| r.agent.as_str())
                .filter(|a| !a.is_empty())
                .or_else(|| dec.map(|d| d.agent.as_str()).filter(|a| !a.is_empty())),
            res_p
                .map(|r| r.model.as_str())
                .filter(|m| !m.is_empty())
                .or_else(|| dec.map(|d| d.model.as_str()).filter(|m| !m.is_empty())),
            dec.map(|d| d.effort.as_str()).filter(|e| !e.is_empty()),
        );
        let active = s.auto.selection == Some(BuiltinSelection::Proxy(Some(brief.project.clone())));
        let p_sel = brief.project.clone();
        let p_tog = brief.project.clone();
        list = list.child(builtin_card(
            t,
            format!("auto-card-proxy-{idx}"),
            &ic::LOCK,
            "Proxy",
            trigger,
            &proj_lbl,
            &model_badge,
            enabled,
            active,
            move |st: &mut WatchmanState| {
                st.open_builtin_selection(Some(BuiltinSelection::Proxy(Some(p_sel.clone()))));
            },
            move |st: &mut WatchmanState, next: bool| {
                st.toggle_proxy_card_action(p_tog.clone(), next);
            },
        ));
        row_count += 1;
    }

    // 2. Static Checks (free, 0 AI, ON by default), Insi (free auto tests, 0 AI by default),
    //    and AI Auditor (AI-only, OFF by default) built-in cards per watched folder.
    let audit_trigger = audit_trigger_label(&s.auto.audit_state.settings.cadence);
    let audit_badge = format_engine_model_badge(
        s,
        "auditor",
        s.auto
            .audit_state
            .resolved
            .as_ref()
            .map(|r| r.agent.as_str())
            .filter(|a| !a.is_empty())
            .or_else(|| {
                let a = s.auto.audit_state.settings.agent.trim();
                (!a.is_empty()).then_some(a)
            }),
        s.auto
            .audit_state
            .resolved
            .as_ref()
            .map(|r| r.model.as_str())
            .filter(|m| !m.is_empty())
            .or_else(|| {
                let m = s.auto.audit_state.settings.audit_model.trim();
                (!m.is_empty()).then_some(m)
            }),
        {
            let e = s.auto.audit_state.settings.effort.trim();
            (!e.is_empty()).then_some(e)
        },
    );
    let free_badge = ResolvedJobModelBadge {
        provider_id: "local".into(),
        provider_label: "Local".into(),
        model_label: "0 AI".into(),
        effort_label: "Free".into(),
    };
    let insi_on = s.auto.audit_state.settings.insi_daily_minutes.unwrap_or(60) > 0;
    let insi_research_on = s.auto.audit_state.settings.insi_research.unwrap_or(false);
    let ai_auditor_on = s.auto.audit_state.settings.llm_enabled;

    for (idx, folder) in s.auto.audit_state.settings.folders.iter().enumerate() {
        let proj_lbl = project_short_label(folder);

        // 2a. Free Static Checks card (ON by default, 0 AI tokens)
        let static_hay = format!("static checks free {audit_trigger} {folder} {proj_lbl}").to_ascii_lowercase();
        if q.is_empty() || static_hay.contains(&q) {
            let static_enabled = audit_on_for(&s.auto.audit_state.settings, folder);
            let active = s.auto.selection == Some(BuiltinSelection::StaticChecks(Some(folder.clone())));
            let f_sel = folder.clone();
            let f_tog = folder.clone();
            list = list.child(builtin_card(
                t,
                format!("auto-card-static-{idx}"),
                &ic::SHIELD,
                "Static Checks",
                "Auto · 0 AI",
                &proj_lbl,
                &free_badge,
                static_enabled,
                active,
                move |st: &mut WatchmanState| {
                    st.open_builtin_selection(Some(BuiltinSelection::StaticChecks(Some(f_sel.clone()))));
                },
                move |st: &mut WatchmanState, next: bool| {
                    st.toggle_auditor_card_action(f_tog.clone(), next);
                },
            ));
            row_count += 1;
        }

        // 2b. Free Insi isolated test runner card (ON by default; AI Research OFF by default)
        let insi_hay = format!("insi tests checks {folder} {proj_lbl}").to_ascii_lowercase();
        if q.is_empty() || insi_hay.contains(&q) {
            let active = s.auto.selection == Some(BuiltinSelection::Insi(Some(folder.clone())));
            let f_sel = folder.clone();
            let insi_badge = if insi_research_on { &audit_badge } else { &free_badge };
            list = list.child(builtin_card(
                t,
                format!("auto-card-insi-{idx}"),
                &ic::PLAY,
                "Insi",
                if insi_research_on { "Auto · Research ON" } else { "Auto · Tests only" },
                &proj_lbl,
                insi_badge,
                insi_on,
                active,
                move |st: &mut WatchmanState| {
                    st.open_builtin_selection(Some(BuiltinSelection::Insi(Some(f_sel.clone()))));
                },
                move |st: &mut WatchmanState, next: bool| {
                    st.toggle_insi_enabled_action(next);
                },
            ));
            row_count += 1;
        }

        // 2c. Opt-in AI Auditor card (AI-only, OFF by default; toggling never disables Static Checks or Insi)
        let hay = format!("ai auditor {audit_trigger} {folder} {proj_lbl}").to_ascii_lowercase();
        if q.is_empty() || hay.contains(&q) {
            let active = s.auto.selection == Some(BuiltinSelection::Auditor(Some(folder.clone())));
            let f_sel = folder.clone();
            list = list.child(builtin_card(
                t,
                format!("auto-card-auditor-{idx}"),
                &ic::SEARCH,
                "AI Auditor",
                &audit_trigger,
                &proj_lbl,
                &audit_badge,
                ai_auditor_on,
                active,
                move |st: &mut WatchmanState| {
                    st.open_builtin_selection(Some(BuiltinSelection::Auditor(Some(f_sel.clone()))));
                },
                move |st: &mut WatchmanState, next: bool| {
                    st.toggle_ai_auditor_llm_action(next);
                },
            ));
            row_count += 1;
        }
    }

    // 3. Background jobs card (install-wide, always listed once loaded or configured)
    let jobs_hay = format!("background jobs {JOBS_TRIGGER} all projects").to_ascii_lowercase();
    if q.is_empty() || jobs_hay.contains(&q) {
        let enabled = jobs_is_on(&s.auto.jobs_state.settings);
        // When `inmem` reports `agent == "engine"` (automatic default) with no explicit
        // pinned `local_model`, follow the user's active CLI (matching Settings › Agents › Background:
        // "Every background job follows <CLI>, the last CLI you picked in a session composer")
        // instead of overriding the card with `incord-mini · Low`.
        let raw_agent = (!s.auto.jobs_state.resolved_agent.is_empty())
            .then_some(s.auto.jobs_state.resolved_agent.as_str())
            .or_else(|| {
                let a = s.auto.jobs_state.settings.agent.trim();
                (!a.is_empty()).then_some(a)
            });
        let raw_model = (!s.auto.jobs_state.resolved_model.is_empty())
            .then_some(s.auto.jobs_state.resolved_model.as_str())
            .or_else(|| {
                let m = s.auto.jobs_state.settings.local_model.trim();
                (!m.is_empty()).then_some(m)
            });
        let active_cli = s
            .engine
            .active_cli
            .as_deref()
            .map(normalize_badge_provider)
            .filter(|p| !p.is_empty() && p != LOCAL_TAB)
            .or_else(|| {
                let p = normalize_badge_provider(&s.selected_agent);
                (!p.is_empty() && p != LOCAL_TAB).then_some(p)
            });
        let is_engine_default_agent = raw_agent.is_none_or(|a| {
            let low = a.trim().to_ascii_lowercase();
            low.is_empty() || low == "engine" || low == "auto" || low == "default"
        });
        let is_explicit_local_model = raw_model.is_some_and(|m| !m.trim().is_empty())
            && !s.auto.jobs_state.settings.local_model.trim().is_empty();
        let (effective_agent, effective_model) =
            if is_engine_default_agent && !is_explicit_local_model && active_cli.is_some() {
                (active_cli.as_deref(), None)
            } else {
                (
                    raw_agent.or_else(|| {
                        (s.auto.jobs_state.settings.mode == "local").then_some("local")
                    }),
                    raw_model,
                )
            };
        let jobs_badge = format_engine_model_badge(
            s,
            "titles",
            effective_agent,
            effective_model,
            {
                let e = s.auto.jobs_state.settings.effort.trim();
                (!e.is_empty()).then_some(e)
            },
        );
        let active = s.auto.selection == Some(BuiltinSelection::Jobs);
        list = list.child(builtin_card(
            t,
            "auto-card-jobs".into(),
            &ic::GAUGE,
            "Background jobs",
            JOBS_TRIGGER,
            "All projects",
            &jobs_badge,
            enabled,
            active,
            |st: &mut WatchmanState| st.open_builtin_selection(Some(BuiltinSelection::Jobs)),
            |st: &mut WatchmanState, next: bool| st.toggle_jobs_card_action(next),
        ));
        row_count += 1;
    }

    if row_count == 0 {
        list = list.child(
            col().padding(16.0).center().child(
                text(if !q.is_empty() {
                    "No matching automations"
                } else {
                    "Nothing is set up yet"
                })
                .font(typo::small())
                .color(t.content_faint),
            ),
        );
    }

    let sidebar_w = if watchman_theme::is_compact_viewport() {
        216.0
    } else {
        280.0
    };
    let sidebar = col()
        .key("auto-sidebar")
        .w(sidebar_w)
        .shrink_by(0.0)
        .h_full()
        .fill(t.sidebar_bg)
        .child(top_bar)
        .child(glass_divider(t))
        .child(list);

    // ── Right Main Pane ───────────────────────────────────────────────────
    let main_pane = match &s.auto.selection {
        Some(BuiltinSelection::Proxy(_)) => proxy::view(s, t, kit, overlays),
        Some(BuiltinSelection::StaticChecks(_)) => insi_checks::static_checks_view(s, t, kit),
        Some(BuiltinSelection::Insi(_)) => insi_checks::insi_view(s, t, kit),
        Some(BuiltinSelection::Auditor(_)) => auditor::view(s, t, kit, overlays),
        Some(BuiltinSelection::Jobs) => jobs::view(s, t, kit),
        None => builtin_picker_view(t),
    };

    row()
        .key("page-automations")
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .clip_x()
        .w_full()
        .child(sidebar)
        .child(glass_vdivider(t))
        .child(
            el().w(0.0)
                .grow(1.0)
                .min_w(0.0)
                .clip_x()
                .h_full()
                .child(main_pane),
        )
}

/// Renders one clickable sidebar automation card with full-card single-click selection and toggle switch.
/// Topic: non-blocking ui
#[allow(clippy::too_many_arguments)]
fn builtin_card<FSel, FTog>(
    t: &WatchmanTheme,
    key: String,
    glyph: &'static Icon,
    title: &'static str,
    trigger: &str,
    project: &str,
    model_badge: &ResolvedJobModelBadge,
    enabled: bool,
    active: bool,
    on_select: FSel,
    on_toggle: FTog,
) -> El
where
    FSel: Fn(&mut WatchmanState) + Clone + 'static,
    FTog: Fn(&mut WatchmanState, bool) + 'static,
{
    let sw_key = format!("{key}-sw");
    let prov_icon = ic::resolve_provider(&model_badge.provider_id);
    let model_pill = row()
        .shrink_by(0.0)
        .max_w(165.0)
        .center_y()
        .gap(4.0)
        .child(glass_icon(t, prov_icon, 11.5, t.content_secondary))
        .child(
            text(model_badge.model_label.clone())
                .font(typo::badge())
                .color(t.content_secondary)
                .truncate(),
        )
        .child(
            text(format!("· {}", model_badge.effort_label))
                .font(typo::badge())
                .color(t.content_faint),
        );
    // Attach `on_select` to the entire `card_base` so clicking anywhere on the card (including padding
    // or gap) switches immediately in ONE click instead of hitting dead zones while hovered.
    let card_base = col()
        .key(key)
        .role("button")
        .w_full()
        .min_w(0.0)
        .padding(10.0)
        .gap(5.0)
        .hover(t.selection_subtle)
        .on_press(on_select)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(5.0)
                        .child(glass_icon(
                            t,
                            glyph,
                            12.5,
                            if active { t.content } else { t.content_faint },
                        ))
                        .child(
                            text(trigger.to_string())
                                .font(typo::badge())
                                .color(t.content_faint)
                                .truncate(),
                        ),
                )
                .child(toggle_switch(t, sw_key, title, enabled, move |st| {
                    on_toggle(st, !enabled);
                })),
        )
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .gap(3.0)
                .child(
                    text(title)
                        .font(typo::body_medium())
                        .color(t.content)
                        .truncate(),
                )
                .child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .center_y()
                        .justify_between()
                        .gap(6.0)
                        .child(
                            text(project.to_string())
                                .font(typo::small())
                                .color(t.content_muted)
                                .truncate(),
                        )
                        .child(model_pill),
                ),
        );
    if active {
        neu_raised(card_base, t, 10.0)
    } else {
        neu_outset(card_base, t, 10.0)
    }
}

/// Built-in automations picker separating Proxy, Static Checks (free, 0 AI), Insi (free tests,
/// AI Research off), AI Auditor (AI-only, off by default), and Background jobs.
/// Topic: automations split
fn builtin_picker_view(t: &WatchmanTheme) -> El {
    let cards = col()
        .w_full()
        .min_w(0.0)
        .gap(16.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(16.0)
                .child(picker_card(
                    t,
                    "auto-pick-proxy",
                    &ic::LOCK,
                    "Proxy",
                    "Your stand-in for one project: it reviews the decisions agents escalate there, answers the routine ones within your limits, and brings the rest to you.",
                    "Set up per project",
                    |st: &mut WatchmanState| {
                        st.open_builtin_selection(Some(BuiltinSelection::Proxy(None)));
                    },
                ))
                .child(picker_card(
                    t,
                    "auto-pick-static-checks",
                    &ic::SHIELD,
                    "Static Checks",
                    "100% free local static checks (static_sensor, gitleaks, trivy, cargo check/clippy) — ON by default with 0 AI tokens; actionable issues go straight to your coding agent.",
                    "Auto ON · 0 AI tokens",
                    |st: &mut WatchmanState| {
                        st.open_builtin_selection(Some(BuiltinSelection::StaticChecks(None)));
                    },
                )),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(16.0)
                .child(picker_card(
                    t,
                    "auto-pick-insi",
                    &ic::PLAY,
                    "Insi",
                    "Isolated HEAD test & verification runner — ON by default with 0 AI tokens. Optional AI Research stays OFF unless you switch it on.",
                    "Auto ON · AI Research OFF",
                    |st: &mut WatchmanState| {
                        st.open_builtin_selection(Some(BuiltinSelection::Insi(None)));
                    },
                ))
                .child(picker_card(
                    t,
                    "auto-pick-auditor",
                    &ic::SEARCH,
                    "AI Auditor",
                    "Opt-in multi-round AI code review & debate — OFF by default so it never spends AI tokens or duplicates free Static Checks and Insi until you turn it on.",
                    "AI only · Off by default",
                    |st: &mut WatchmanState| {
                        st.open_builtin_selection(Some(BuiltinSelection::Auditor(None)));
                    },
                )),
        )
        .child(
            row().w_full().min_w(0.0).gap(12.0).child(picker_card(
                t,
                "auto-pick-jobs",
                &ic::GAUGE,
                "Background jobs",
                "Between sessions, a model of your choice gives each session a title in place of its first words, so memory reads clearly.",
                "One setup for every project",
                |st: &mut WatchmanState| {
                    st.open_builtin_selection(Some(BuiltinSelection::Jobs));
                },
            )),
        );

    col()
        .key("auto-builtin-picker")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .scroll(ScrollSpec::default())
        .padding(28.0)
        .gap(16.0)
        .child(
            col()
                .gap(4.0)
                .child(
                    text("Set up a built-in")
                        .font(typo::page_title())
                        .color(t.content),
                )
                .child(
                    text("The engine's own agents. Pick one to set it up.")
                        .font(typo::small())
                        .color(t.content_muted),
                ),
        )
        .child(cards)
}

fn picker_card<F>(
    t: &WatchmanTheme,
    key: &'static str,
    glyph: &'static Icon,
    title: &'static str,
    description: &'static str,
    footer: &'static str,
    on_press: F,
) -> El
where
    F: Fn(&mut WatchmanState) + 'static,
{
    let icon_well = neu_inset(
        el().size(36.0, 36.0)
            .shrink_by(0.0)
            .center()
            .child(glass_icon(t, glyph, 16.0, t.content)),
        t,
        8.0,
    );

    neu_raised(
        col()
            .key(key)
            .role("button")
            .label(title)
            .grow(1.0)
            .min_w(0.0)
            .padding(18.0)
            .gap(12.0)
            .hover(t.selection_subtle)
            .press(t.selection)
            .on_press(on_press)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .gap(12.0)
                    .child(icon_well)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(4.0)
                            .child(text(title).font(typo::title()).color(t.content))
                            .child(
                                text(description)
                                    .font(typo::small())
                                    .color(t.content_muted)
                                    .w_full()
                                    .wrap(),
                            ),
                    ),
            )
            .child(
                text(footer)
                    .font(typo::badge())
                    .color(t.content_faint),
            ),
        t,
        12.0,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_engine_model_badge_never_emits_auto_default_newest_or_raw_agy() {
        let s = WatchmanState::default();
        for job in ["proxy", "auditor", "titles"] {
            for (agent, model, effort) in [
                (None, None, None),
                (Some("agy"), Some("newest:gemini"), Some("")),
                (Some("claude"), Some("Default"), Some("low")),
                (Some("codex"), Some("Auto"), None),
                (Some("engine"), Some("top:mini"), None),
            ] {
                let b = format_engine_model_badge(&s, job, agent, model, effort);
                let low = b.model_label.to_ascii_lowercase();
                assert!(!b.model_label.is_empty(), "model_label must not be empty");
                assert_ne!(low, "auto", "must never emit Auto");
                assert_ne!(low, "default", "must never emit Default");
                assert_ne!(low, "agy", "must never emit raw agy");
                assert!(!low.starts_with("newest:"), "must never emit newest: token");
                assert!(!low.starts_with("top:"), "must never emit top: token");
                assert_ne!(b.provider_label.to_ascii_lowercase(), "agy");
                assert!(!b.effort_label.is_empty());
            }
        }
        // Embedded effort suffix (`gemini-4-neon-high`) must cleanly strip the suffix from
        // `model_label` AND carry `High` into `effort_label` (never `gemini-4-neon-high · Low`).
        let neon = format_engine_model_badge(&s, "auditor", Some("agy"), Some("gemini-4-neon-high"), None);
        assert_eq!(neon.model_label, "Gemini 4 Neon");
        assert_eq!(neon.effort_label, "High");

        // GitHub Copilot defaults to native `Auto` for free accounts — NEVER local `Incord Mini`.
        let copilot = format_engine_model_badge(&s, "titles", Some("copilot"), None, None);
        assert_eq!(copilot.model_label, "Auto");
        assert_ne!(copilot.model_label, "Incord Mini");
    }

    /// Verifies clicking anywhere on an Automations builtin card switches selection in ONE click.
    /// Topic: tests
    #[test]
    fn automations_builtin_card_switches_selection_on_single_click() {
        use rune::{Env, Runtime};
        // Initialize state on Automations page with one audited project folder.
        let mut st = WatchmanState {
            page: crate::state::Page::Automations,
            ..WatchmanState::default()
        };
        st.auto.audit_state.settings.folders = vec![r"D:\Projects\Demo".into()];
        let mut rt = Runtime::new(st, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        rt.click("auto-card-insi-0");
        rt.frame(0.016);
        assert_eq!(
            rt.state.auto.selection,
            Some(BuiltinSelection::Insi(Some(r"D:\Projects\Demo".into())))
        );
        rt.click("auto-card-static-0");
        rt.frame(0.032);
        assert_eq!(
            rt.state.auto.selection,
            Some(BuiltinSelection::StaticChecks(Some(r"D:\Projects\Demo".into())))
        );
    }
}
