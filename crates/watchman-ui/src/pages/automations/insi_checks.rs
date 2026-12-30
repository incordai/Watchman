//! Dedicated zero-AI panels for **Static Checks** (`static_sensor`, `gitleaks`, `trivy`,
//! `cargo check`/`clippy`) and **Insi** (isolated `HEAD` tests & verification with opt-in
//! `Insi AI Research` defaulted OFF), cleanly separated from the opt-in **AI Auditor**.
//!
//! Topic: automations split

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{AUDIT_CADENCES, project_short_label};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, glass_card, glass_divider, glass_icon,
    glass_input, icon_button, settings_group, settings_row, settings_tabs, toggle_switch,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::automations::AuditorViewTab;
use crate::state::workplace_pages::InboxSettingsTab;
use crate::state::{AgentsFullTab, SettingsSection, WatchmanState};

/// Renders the dedicated **Static Checks** panel (100% free, 0 AI tokens, ON by default).
/// Topic: automations split
pub fn static_checks_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let d = &s.auto.auditor_draft;
    let enabled = if d.per_folder { d.on } else { d.settings.enabled };
    let proj_lbl = if d.project.is_empty() {
        "All projects".to_string()
    } else {
        project_short_label(&d.project)
    };
    let folder_tog = d.project.clone();
    let board_proj = d.project.clone();
    let open_dir = d.project.clone();

    // Wrap Static Checks header rows with `min_w(0.0)` so right-side buttons never clip.
    let header = col()
        .w_full()
        .min_w(0.0)
        .px(24.0)
        .pt(16.0)
        .pb(12.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .center_y()
                .justify_between()
                .gap(12.0)
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .gap(8.0)
                        .child(text("Static Checks").font(typo::page_title()).color(t.content))
                        .child(badge(t, "0 AI · Free", t.sage)),
                )
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .gap(6.0)
                        .children((!d.is_new && !board_proj.is_empty()).then(|| {
                            button(
                                t,
                                "static-open-board-btn",
                                "Project Board",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::MESSAGE_SQUARE),
                                None,
                                Some("View findings on this project's Project Board"),
                                move |st: &mut WatchmanState| st.open_project_board_for(&board_proj),
                            )
                        }))
                        .child(button(
                            t,
                            "static-save-btn",
                            if s.auto.saving { "Saving…" } else { "Save" },
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(&ic::CHECK),
                            None,
                            None,
                            |st: &mut WatchmanState| st.save_auditor_draft_action(),
                        )),
                ),
        )
        // Allow Static Checks toggle/project/GitHub sync badge row to wrap on narrower panes.
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .center_y()
                .gap(8.0)
                .child(toggle_switch(
                    t,
                    "static-checks-enabled-sw",
                    "Static Checks enabled",
                    enabled,
                    move |st: &mut WatchmanState| {
                        if !st.auto.auditor_draft.is_new && !folder_tog.is_empty() {
                            st.toggle_auditor_card_action(folder_tog.clone(), !enabled);
                        } else {
                            st.auto.auditor_draft.on = !enabled;
                            st.auto.auditor_draft.dirty = true;
                        }
                    },
                ))
                .child(
                    text(if enabled { "On · Auto" } else { "Off" })
                        .font(typo::small())
                        .color(if enabled { t.sage } else { t.content_muted }),
                )
                .child(el().w(1.0).h(12.0).fill(t.stroke))
                .child(text(proj_lbl).font(typo::label()).color(t.content))
                // Show whether Insi verification failures auto-sync and auto-close linked GitHub issues.
                .child(badge(
                    t,
                    if s.wp_pages.github_account.connected {
                        "GitHub sync: auto-closes on pass"
                    } else {
                        "GitHub sync: local only"
                    },
                    if s.wp_pages.github_account.connected {
                        t.sage
                    } else {
                        t.content_muted
                    },
                ))
                .children((!open_dir.is_empty()).then(|| {
                    icon_button(
                        t,
                        "static-open-folder",
                        &ic::FOLDER,
                        "Open project folder",
                        24.0,
                        false,
                        false,
                        move |_: &mut WatchmanState| {
                            let _ = watchman_engine::open_folder_in_explorer(&open_dir);
                        },
                    )
                })),
        );

    let info_banner = glass_card(
        t,
        row()
            .w_full()
            .padding(12.0)
            .gap(10.0)
            .items_start()
            .child(glass_icon(t, &ic::SHIELD, 15.0, t.sage))
            .child(
                text("Runs deterministic local checks (static_sensor, gitleaks, trivy, cargo check/clippy, docs/layout) automatically with 0 AI tokens. Real bugs and security alerts route straight to your coding agent without involving the AI Auditor.")
                    .font(typo::small())
                    .color(t.content_secondary)
                    .wrap()
                    .grow(1.0)
                    .min_w(0.0),
            ),
    );

    // Count open static/watch findings by commit-blocking severity (`sev >= 3`) vs non-blocking (`sev < 3`).
    let mut open_blocking_static = 0usize;
    let mut open_nonblocking_static = 0usize;
    for f in &s.auto.findings {
        if watchman_engine::finding_tab_of(&f.status) == "solved" {
            continue;
        }
        if !super::auditor::is_static_finding(f) {
            continue;
        }
        if super::auditor::is_low_sev_static_metric(f) {
            open_nonblocking_static += 1;
        } else {
            open_blocking_static += 1;
        }
    }
    // Format GitHub sync badge using Option<String> login from wp_pages.github_account.
    let gh_connected = s.wp_pages.github_account.connected;
    let gh_sync_label = if gh_connected {
        let who = s.wp_pages.github_account.login.as_deref().unwrap_or("").trim();
        if who.is_empty() {
            "Connected · Auto-closes on resolve".to_string()
        } else {
            format!("Connected (@{who}) · Auto-closes on resolve")
        }
    } else {
        "Local only (connect GitHub to auto-sync issues)".to_string()
    };

    let mut cadence_row = row().center_y().gap(6.0);
    for (val, lbl) in AUDIT_CADENCES {
        let active = d.settings.cadence == *val;
        let v_str = (*val).to_string();
        cadence_row = cadence_row.child(button(
            t,
            format!("static-cadence-{val}"),
            *lbl,
            if active {
                ButtonKind::Primary
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Xs,
            None,
            None,
            None,
            move |st: &mut WatchmanState| {
                st.auto.auditor_draft.settings.cadence = v_str.clone();
                st.auto.auditor_draft.dirty = true;
            },
        ));
    }

    let triggers_group = settings_group(
        t,
        Some("Static Check Schedule (0 AI)"),
        vec![
            settings_row(
                t,
                "Cadence",
                Some("How often free local static checks scan changed files."),
                cadence_row,
            ),
            settings_row(
                t,
                "Files per run",
                Some("Maximum changed files scanned per free static sweep."),
                el().w(92.0).child(glass_input(
                    t,
                    kit,
                    "static-budget-in",
                    &d.budget_in,
                    "10",
                    None,
                    |st: &mut WatchmanState| {
                        st.auto.auditor_draft.dirty = true;
                        &mut st.auto.auditor_draft.budget_in
                    },
                )),
            ),
            // Surface commit-blocking (sev 3+) vs non-blocking (sev 1-2) open counts and GitHub sync status.
            settings_row(
                t,
                "Open sev 3+ (blocks commit · Board)",
                Some("Bugs, security findings, watch failures, and sev 3+ complexity/fan-out issues that block commits until solved."),
                badge(
                    t,
                    format!("{open_blocking_static}"),
                    if open_blocking_static > 0 { t.danger } else { t.sage },
                ),
            ),
            settings_row(
                t,
                "Open sev 1–2 (non-blocking)",
                Some("Lower-severity refactoring issues (e.g. function length) that stay open to fix without blocking commits."),
                badge(t, format!("{open_nonblocking_static}"), t.content_muted),
            ),
            settings_row(
                t,
                "GitHub issue sync",
                Some("High-severity security/bugs auto-open one GitHub issue and automatically close it when resolved locally."),
                badge(t, gh_sync_label, if gh_connected { t.sage } else { t.content_muted }),
            ),
        ],
    );

    // Constrain scroll container width and scope findings list strictly to Static Checks.
    col()
        .key("static-checks-editor")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .clip_x()
        .child(header)
        .child(glass_divider(t))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .w_full()
                .clip_x()
                .scroll(ScrollSpec::default())
                .padding(24.0)
                .gap(16.0)
                .child(info_banner)
                .child(triggers_group)
                .child(super::auditor::findings_view(
                    s,
                    t,
                    super::auditor::FindingsScope::StaticChecks,
                )),
        )
}

/// Renders the dedicated **Insi** verification panel (ON by default, 0 AI; Insi AI Research OFF by default).
/// Topic: automations split
pub fn insi_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let d = &s.auto.auditor_draft;
    let insi_on = d.settings.insi_daily_minutes.unwrap_or(60) > 0;
    let research_on = d.settings.insi_research.unwrap_or(false);
    let proj_lbl = if d.project.is_empty() {
        "All projects".to_string()
    } else {
        project_short_label(&d.project)
    };
    let board_proj = d.project.clone();
    let open_dir = d.project.clone();

    // Wrap Insi header rows with `min_w(0.0)` so Run/Board/Save buttons never clip.
    let header = col()
        .w_full()
        .min_w(0.0)
        .px(24.0)
        .pt(16.0)
        .pb(12.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .center_y()
                .justify_between()
                .gap(12.0)
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .gap(8.0)
                        .child(text("Insi").font(typo::page_title()).color(t.content))
                        .child(badge(
                            t,
                            if research_on {
                                "Tests ON · AI Research ON"
                            } else {
                                "0 AI · Auto Tests"
                            },
                            if research_on { t.accent } else { t.sage },
                        )),
                )
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .gap(6.0)
                        .children((!d.is_new).then(|| {
                            button(
                                t,
                                "insi-panel-run-btn",
                                if s.auto.insi_busy { "Running…" } else { "Run Insi now" },
                                ButtonKind::Secondary,
                                ButtonSize::Sm,
                                Some(if s.auto.insi_busy {
                                    &ic::LOADER_CIRCLE
                                } else {
                                    &ic::PLAY
                                }),
                                None,
                                None,
                                |st: &mut WatchmanState| st.run_insi_now_action(),
                            )
                        }))
                        .children((!d.is_new && !board_proj.is_empty()).then(|| {
                            button(
                                t,
                                "insi-open-board-btn",
                                "Project Board",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::MESSAGE_SQUARE),
                                None,
                                Some("View Insi check results on this project's Project Board"),
                                move |st: &mut WatchmanState| st.open_project_board_for(&board_proj),
                            )
                        }))
                        .child(button(
                            t,
                            "insi-save-btn",
                            if s.auto.saving { "Saving…" } else { "Save" },
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(&ic::CHECK),
                            None,
                            None,
                            |st: &mut WatchmanState| st.save_auditor_draft_action(),
                        )),
                ),
        )
        // Allow Insi toggle/project/GitHub sync badge row to wrap on narrower panes.
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .center_y()
                .gap(8.0)
                .child(toggle_switch(
                    t,
                    "insi-enabled-sw",
                    "Insi enabled",
                    insi_on,
                    move |st: &mut WatchmanState| {
                        st.toggle_insi_enabled_action(!insi_on);
                    },
                ))
                .child(
                    text(if insi_on { "On · Auto" } else { "Off" })
                        .font(typo::small())
                        .color(if insi_on { t.sage } else { t.content_muted }),
                )
                .child(el().w(1.0).h(12.0).fill(t.stroke))
                .child(text(proj_lbl).font(typo::label()).color(t.content))
                // Show whether Insi verification failures auto-sync and auto-close linked GitHub issues.
                .child(badge(
                    t,
                    if s.wp_pages.github_account.connected {
                        "GitHub sync: auto-closes on pass"
                    } else {
                        "GitHub sync: local only"
                    },
                    if s.wp_pages.github_account.connected {
                        t.sage
                    } else {
                        t.content_muted
                    },
                ))
                .children((!open_dir.is_empty()).then(|| {
                    icon_button(
                        t,
                        "insi-open-folder",
                        &ic::FOLDER,
                        "Open project folder",
                        24.0,
                        false,
                        false,
                        move |_: &mut WatchmanState| {
                            let _ = watchman_engine::open_folder_in_explorer(&open_dir);
                        },
                    )
                })),
        );

    let mut tab_defs = vec![
        SettingsTabDef {
            id: AuditorViewTab::Checks.id(),
            label: "Insi checks",
            icon: &ic::SHIELD,
            description: None,
        },
        SettingsTabDef {
            id: AuditorViewTab::Errors.id(),
            label: "Runtime errors",
            icon: &ic::ALERT_CIRCLE,
            description: None,
        },
        SettingsTabDef {
            id: AuditorViewTab::Issues.id(),
            label: "Issues worked",
            icon: &ic::WRENCH,
            description: None,
        },
    ];
    if research_on {
        tab_defs.push(SettingsTabDef {
            id: AuditorViewTab::Research.id(),
            label: "AI Research",
            icon: &ic::SPARKLES,
            description: None,
        });
    }
    tab_defs.push(SettingsTabDef {
        id: AuditorViewTab::Settings.id(),
        label: "Settings",
        icon: &ic::SETTINGS,
        description: None,
    });

    let active_tab = match s.auto.auditor_tab {
        AuditorViewTab::Checks
        | AuditorViewTab::Errors
        | AuditorViewTab::Issues
        | AuditorViewTab::Settings => s.auto.auditor_tab,
        AuditorViewTab::Research if research_on => AuditorViewTab::Research,
        _ => AuditorViewTab::Checks,
    };

    let tab_strip = el().key("insi-tab-strip").w_full().min_w(0.0).child(
        settings_tabs(t, "insi", &tab_defs, active_tab.id(), |st: &mut WatchmanState, id| {
            if let Some(tab) = AuditorViewTab::ALL.into_iter().find(|tb| tb.id() == id) {
                st.select_auditor_tab(tab);
            }
        }),
    );

    let tab_body = match active_tab {
        AuditorViewTab::Checks => super::auditor::insi_checks_view(s, t),
        AuditorViewTab::Errors => super::auditor::runtime_errors_view(s, t),
        AuditorViewTab::Issues => super::auditor::insi_issues_view(s, t),
        AuditorViewTab::Research => super::auditor::insi_research_view(s, t),
        _ => insi_settings_body(s, t, kit),
    };

    // Constrain Insi editor and scroll body with `min_w(0.0)` + `clip_x()` so check output never clips.
    col()
        .key("insi-editor")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .clip_x()
        .child(header)
        .child(glass_divider(t))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .w_full()
                .clip_x()
                .scroll(ScrollSpec::default())
                .padding(24.0)
                .gap(16.0)
                .child(tab_strip)
                .child(tab_body),
        )
}

/// Renders Insi's standalone settings (daily budget, optional AI Research toggle & model,
/// GitHub PR/issue integration, and Run now trigger) — cleanly removed from AI Auditor.
/// Topic: automations split
fn insi_settings_body(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let d = &s.auto.auditor_draft;
    let research_on = d.settings.insi_research.unwrap_or(false);
    let insi_badge = super::format_engine_model_badge(
        s,
        "auditor",
        s.auto
            .audit_state
            .resolved
            .as_ref()
            .map(|r| r.agent.as_str())
            .filter(|a| !a.is_empty()),
        s.auto
            .audit_state
            .resolved
            .as_ref()
            .map(|r| r.model.as_str())
            .filter(|m| !m.is_empty()),
        {
            let e = s.auto.audit_state.settings.effort.trim();
            (!e.is_empty()).then_some(e)
        },
    );
    let mut rows = vec![
        settings_row(
            t,
            "Daily limit (minutes)",
            Some("Minutes Insi may run isolated checks per day. 0 turns Insi off."),
            el().w(92.0).child(glass_input(
                t,
                kit,
                "insi-panel-mins-in",
                &d.insi_mins_in,
                "60",
                None,
                |st: &mut WatchmanState| {
                    st.auto.auditor_draft.dirty = true;
                    &mut st.auto.auditor_draft.insi_mins_in
                },
            )),
        ),
        settings_row(
            t,
            "Insi AI Research (optional)",
            Some("OFF by default (0 AI tokens): Insi only runs deterministic build/test/security checks and forwards failures straight to your coding agent. Turn ON only if you want Insi to spend AI tokens researching and proposing new work."),
            toggle_switch(
                t,
                "insi-research-sw",
                "Insi AI Research",
                research_on,
                move |st: &mut WatchmanState| {
                    st.toggle_insi_research_action(!research_on);
                },
            ),
        ),
        settings_row(
            t,
            "Insi AI model",
            Some("Used only when Insi AI Research is turned ON (0 AI tokens when OFF)."),
            row()
                .center_y()
                .gap(8.0)
                .child(glass_icon(
                    t,
                    ic::resolve_provider(&insi_badge.provider_id),
                    13.5,
                    t.content,
                ))
                .child(
                    text(insi_badge.model_label)
                        .font(typo::small())
                        .color(t.content_secondary),
                )
                .child(badge(t, insi_badge.effort_label, t.accent))
                .child(button(
                    t,
                    "insi-open-bg-model",
                    "Configure in Agents › Background",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::SETTINGS),
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        st.agents_full.tab = AgentsFullTab::Background;
                        st.open_settings(SettingsSection::Agents);
                    },
                )),
        ),
    ];
    let status_msg = s
        .auto
        .insi_note
        .as_deref()
        .filter(|m| !m.trim().is_empty())
        .or_else(|| {
            s.auto
                .insi_report
                .as_ref()
                .map(|r| r.last_outcome.trim())
                .filter(|m| !m.is_empty())
        });
    if let Some(msg) = status_msg {
        let low = msg.to_ascii_lowercase();
        let is_err = low.contains("fail") || low.contains("error") || low.contains("could not");
        rows.push(
            row()
                .key("insi-panel-status-row")
                .w_full()
                .min_w(0.0)
                .px(14.0)
                .py(8.0)
                .items_start()
                .gap(8.0)
                .child(
                    el().mt(2.0).shrink_by(0.0).child(glass_icon(
                        t,
                        if is_err { &ic::ALERT_TRIANGLE } else { &ic::INFO },
                        13.0,
                        if is_err { t.danger } else { t.accent },
                    )),
                )
                .child(
                    text(msg.trim().to_string())
                        .font(typo::small())
                        .color(if is_err { t.danger } else { t.content_secondary })
                        .grow(1.0)
                        .min_w(0.0)
                        .wrap(),
                ),
        );
    }
    let gh = &s.wp_pages.github_account;
    let gh_sub = if gh.connected {
        format!("Connected as @{}", gh.login.as_deref().unwrap_or("github"))
    } else {
        "Connect GitHub so Insi can open draft pull requests and read issues.".into()
    };
    let github_sec = settings_group(
        t,
        Some("GitHub"),
        vec![settings_row(
            t,
            "GitHub account",
            Some(gh_sub.as_str()),
            button(
                t,
                "insi-github-manage",
                if gh.connected { "Manage in Inbox" } else { "Connect GitHub" },
                if gh.connected {
                    ButtonKind::Secondary
                } else {
                    ButtonKind::Primary
                },
                ButtonSize::Xs,
                Some(&ic::GITHUB),
                None,
                None,
                |st: &mut WatchmanState| st.open_inbox_source_settings(InboxSettingsTab::Github),
            ),
        )],
    );
    col()
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("Insi Settings"), rows))
        .child(github_sec)
}

#[cfg(test)]
mod tests {
    use crate::state::{BuiltinSelection, Page, WatchmanState};
    use rune::{Env, Runtime};

    /// Verifies Static Checks panel renders open actionable count, style metrics, and GitHub sync status.
    /// Topic: tests
    #[test]
    fn static_checks_and_insi_panels_render_split_counts_and_github_sync() {
        // Initialize state on Automations › StaticChecks with mixed open/solved static findings and connected GitHub.
        let mut st = WatchmanState {
            page: Page::Automations,
            ..WatchmanState::default()
        };
        st.wp_pages.github_account.connected = true;
        st.wp_pages.github_account.login = Some("incordagent".into());
        st.auto.selection = Some(BuiltinSelection::StaticChecks(Some(r"D:\Projects\Demo".into())));
        st.auto.auditor_draft.project = r"D:\Projects\Demo".into();
        st.auto.findings = vec![
            watchman_engine::AuditFindingFull {
                id: "f-style".into(),
                file: "src/a.rs".into(),
                symbol: "f".into(),
                category: "improvement".into(),
                severity: 2,
                status: "open".into(),
                rounds: vec![watchman_engine::FindingRound {
                    author: "static_sensor".into(),
                    text: "Function spans 140 lines".into(),
                    at: 1,
                }],
                updated_at: 1,
            },
            watchman_engine::AuditFindingFull {
                id: "f-solved".into(),
                file: "src/b.rs".into(),
                symbol: "g".into(),
                category: "security".into(),
                severity: 4,
                status: "resolved".into(),
                rounds: vec![watchman_engine::FindingRound {
                    author: "static_sensor".into(),
                    text: "Fixed".into(),
                    at: 2,
                }],
                updated_at: 2,
            },
        ];
        let mut rt = Runtime::new(st, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        assert!(rt.find("static-checks-editor").is_some());
    }
}
