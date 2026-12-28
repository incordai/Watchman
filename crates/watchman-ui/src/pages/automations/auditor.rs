//! 1:1 `AuditorEditor.tsx` + `AuditorChat` + `InsiErrorsTab` + `InsiReport` + `GithubConnect`:
//! - Header (`EditorFrame`): per-folder On/Off switch, Project picker/name + Open Folder,
//!   `Remove`, and `Save` / `Create` / `Reset` / `Cancel`
//! - 6 Tabs (`Findings`, `Runtime errors`, `Insi checks`, `Research and development` [when
//!   `insi_research` is on], `Issues Insi worked`, `Settings`)
//! - Settings tab: Triggers (Cadence, Files per run, Settle minutes), Instructions (all 3
//!   `AUDIT_GUIDELINES`), Model summary, Review (`Model reads the code`, `Rounds`,
//!   `Pairing policy`, `Cold unanchored audit`), GitHub Connect, and Insi (`Daily limit`,
//!   `Research`, `Run Insi now`).

#![forbid(unsafe_code)]

use rune::{Color, El, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    AUDIT_CADENCES, AUDIT_GUIDELINES, AUDIT_PAIRING_POLICIES, finding_tab_of, project_short_label,
    same_project_ref,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, glass_card, glass_divider, glass_icon,
    glass_input, glass_popover, icon_button, menu_divider, menu_item, settings_group, settings_row,
    settings_tabs, toggle_switch,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::automations::AuditorViewTab;
use crate::state::workplace_pages::InboxSettingsTab;
use crate::state::{AgentsFullTab, SettingsSection, WatchmanState};

/// Renders the opt-in AI Auditor editor panel with live AI status badge and tabs.
/// Topic: automations split
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let d = &s.auto.auditor_draft;
    let is_new = d.is_new;
    let enabled = if d.per_folder { d.on } else { d.settings.enabled };
    let proj_lbl = if d.project.is_empty() {
        "Choose project".to_string()
    } else {
        project_short_label(&d.project)
    };

    let project_slot = if is_new {
        let trigger = row()
            .key("auditor-proj-pick-btn")
            .role("button")
            .label(proj_lbl.clone())
            .h(26.0)
            .px(8.0)
            .center_y()
            .gap(6.0)
            .radius(dim::RADIUS_CHIP)
            .fill(t.content.alpha(0.05))
            .border(t.hair, t.stroke)
            .hover(t.selection_subtle)
            .on_press(|st: &mut WatchmanState| {
                st.auto.auditor_draft.project_dd_open = !st.auto.auditor_draft.project_dd_open;
            })
            .child(text(proj_lbl.clone()).font(typo::small()).color(t.content))
            .child(glass_icon(t, &ic::CHEVRON_DOWN, 12.0, t.content_muted));

        let candidates = s.automation_project_folders();
        let mut list = col()
            .w_full()
            .max_h(280.0)
            .scroll(ScrollSpec::default())
            .padding(4.0)
            .gap(2.0);
        for (pi, (name, path)) in candidates.iter().enumerate() {
            let p_cl = path.clone();
            let active = !d.project.is_empty() && same_project_ref(&d.project, path);
            let already = s
                .auto
                .audit_state
                .settings
                .folders
                .iter()
                .any(|f| same_project_ref(f, path));
            list = list.child(menu_item(
                t,
                format!("auditor-proj-opt-{pi}"),
                name.clone(),
                Some(path.as_str()),
                Some(&ic::FOLDER),
                active,
                false,
                already.then_some("Added"),
                move |st: &mut WatchmanState| {
                    st.auto.auditor_draft.project = p_cl.clone();
                    st.auto.auditor_draft.project_dd_open = false;
                    st.auto.auditor_draft.dirty = true;
                },
            ));
        }
        if candidates.is_empty() {
            list = list.child(
                el().px(10.0).py(8.0).child(
                    text("No project folders found yet.")
                        .font(typo::small())
                        .color(t.content_faint),
                ),
            );
        }
        list = list.child(menu_divider(t)).child(menu_item(
            t,
            "auditor-proj-browse",
            "Browse folder…",
            Some("Choose any folder on this computer"),
            Some(&ic::PLUS),
            false,
            true,
            None,
            |st: &mut WatchmanState| st.browse_automation_folder(true),
        ));
        glass_popover(
            "auditor-proj-pop",
            t,
            kit,
            overlays,
            d.project_dd_open,
            Placement::BottomStart,
            300.0,
            trigger,
            list,
            |st: &mut WatchmanState| st.auto.auditor_draft.project_dd_open = false,
        )
    } else {
        let open_dir = d.project.clone();
        row()
            .center_y()
            .gap(6.0)
            .child(text(proj_lbl).font(typo::label()).color(t.content))
            .children((!open_dir.is_empty()).then(|| {
                icon_button(
                    t,
                    "auditor-open-folder",
                    &ic::FOLDER,
                    "Open project folder",
                    24.0,
                    false,
                    false,
                    move |_: &mut WatchmanState| {
                        let _ = watchman_engine::open_folder_in_explorer(&open_dir);
                    },
                )
            }))
    };

    let remove_folder = d.project.clone();
    let header = col()
        .w_full()
        .px(24.0)
        .pt(16.0)
        .pb(12.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(12.0)
                // Label the panel explicitly as AI Auditor with live AI-only badge so users never
                // confuse it with free Static Checks or Insi.
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(text("AI Auditor").font(typo::page_title()).color(t.content))
                        .child(badge(
                            t,
                            if d.settings.llm_enabled {
                                "AI ON"
                            } else {
                                "AI Only · Off"
                            },
                            if d.settings.llm_enabled {
                                t.accent
                            } else {
                                t.content_faint
                            },
                        )),
                )
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .children(s.auto.save_note.as_ref().map(|m| {
                            text(m.clone()).font(typo::small()).color(t.sage)
                        }))
                        .children(is_new.then(|| {
                            button(
                                t,
                                "auditor-cancel-btn",
                                "Cancel",
                                ButtonKind::Secondary,
                                ButtonSize::Sm,
                                Some(&ic::CLOSE),
                                None,
                                None,
                                |st: &mut WatchmanState| st.open_builtin_selection(None),
                            )
                        }))
                        .children((!is_new && d.dirty).then(|| {
                            let f = d.project.clone();
                            button(
                                t,
                                "auditor-reset-btn",
                                "Reset",
                                ButtonKind::Secondary,
                                ButtonSize::Sm,
                                Some(&ic::ROTATE_CCW),
                                None,
                                None,
                                move |st: &mut WatchmanState| st.load_auditor_draft(&f),
                            )
                        }))
                        .child(button(
                            t,
                            "auditor-save-btn",
                            if s.auto.saving {
                                "Saving…"
                            } else if is_new {
                                "Create"
                            } else {
                                "Save"
                            },
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(if is_new { &ic::PLUS } else { &ic::CHECK }),
                            None,
                            None,
                            |st: &mut WatchmanState| st.save_auditor_draft_action(),
                        )),
                ),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(toggle_switch(
                            t,
                            "auditor-enabled-sw",
                            "Auditor enabled",
                            enabled,
                            move |st: &mut WatchmanState| {
                                if !st.auto.auditor_draft.is_new {
                                    let folder = st.auto.auditor_draft.project.clone();
                                    let cur = if st.auto.auditor_draft.per_folder {
                                        st.auto.auditor_draft.on
                                    } else {
                                        st.auto.auditor_draft.settings.enabled
                                    };
                                    st.toggle_auditor_card_action(folder, !cur);
                                } else {
                                    if st.auto.auditor_draft.per_folder {
                                        st.auto.auditor_draft.on = !st.auto.auditor_draft.on;
                                    } else {
                                        st.auto.auditor_draft.settings.enabled =
                                            !st.auto.auditor_draft.settings.enabled;
                                    }
                                    st.auto.auditor_draft.dirty = true;
                                }
                            },
                        ))
                        .child(
                            text(if enabled { "On" } else { "Off" })
                                .font(typo::small())
                                .color(if enabled { t.sage } else { t.content_muted }),
                        )
                        .child(el().w(1.0).h(12.0).fill(t.stroke))
                        .child(project_slot),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(6.0)
                        .children((!is_new).then(|| {
                            let board_proj = d.project.clone();
                            button(
                                t,
                                "auditor-open-board-btn",
                                "Project Board",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::MESSAGE_SQUARE),
                                None,
                                Some("View Auditor, Proxy, Insi & Subagent communication on this project's isolated Project Board"),
                                move |st: &mut WatchmanState| st.open_project_board_for(&board_proj),
                            )
                        }))
                        .children((!is_new).then(|| {
                            button(
                                t,
                                "auditor-remove-btn",
                                "Remove",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::TRASH2),
                                None,
                                Some("Stop auditing this project"),
                                move |st: &mut WatchmanState| {
                                    st.remove_auditor_folder_action(remove_folder.clone());
                                },
                            )
                        })),
                ),
        );

    // 6-Tab Strip using global responsive `settings_tabs` (1:1 `AUDITOR_VIEWS`):
    // collapses inactive tabs to crisp icon-only buttons with full hover tooltips on narrow
    // windows so `Settings` and all tabs stay 100% inside the frame.
    let research_on = d.settings.insi_research == Some(true);
    let tab_strip = (!is_new).then(|| {
        let mut defs: Vec<SettingsTabDef> = Vec::with_capacity(6);
        for tab in AuditorViewTab::ALL {
            if tab == AuditorViewTab::Research && !research_on {
                continue;
            }
            let glyph = match tab {
                AuditorViewTab::Findings => &ic::CIRCLE_ALERT,
                AuditorViewTab::Errors => &ic::ALERT_CIRCLE,
                AuditorViewTab::Checks => &ic::SHIELD,
                AuditorViewTab::Research => &ic::SPARKLES,
                AuditorViewTab::Issues => &ic::WRENCH,
                AuditorViewTab::Settings => &ic::SETTINGS,
            };
            defs.push(SettingsTabDef {
                id: tab.id(),
                label: tab.label(),
                icon: glyph,
                description: None,
            });
        }
        el().key("auditor-tab-strip")
            .w_full()
            .min_w(0.0)
            .child(settings_tabs(
                t,
                "auditor",
                &defs,
                s.auto.auditor_tab.id(),
                |st: &mut WatchmanState, id| {
                    if let Some(tab) = AuditorViewTab::ALL.into_iter().find(|t| t.id() == id) {
                        st.select_auditor_tab(tab);
                    }
                },
            ))
    });

    let active_tab = if is_new {
        AuditorViewTab::Settings
    } else {
        s.auto.auditor_tab
    };

    let tab_body = match active_tab {
        AuditorViewTab::Findings => findings_view(s, t),
        AuditorViewTab::Errors => runtime_errors_view(s, t),
        AuditorViewTab::Checks => insi_checks_view(s, t),
        AuditorViewTab::Research => insi_research_view(s, t),
        AuditorViewTab::Issues => insi_issues_view(s, t),
        AuditorViewTab::Settings => auditor_settings_view(s, t, kit, overlays),
    };

    col()
        .key("auditor-editor")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .child(header)
        .child(glass_divider(t))
        .child(
            col()
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .scroll(ScrollSpec::default())
                .padding(24.0)
                .gap(16.0)
                .children(tab_strip)
                .child(tab_body),
        )
}

/* ── Tab 1: Findings (`AuditorChat` 1:1) ────────────────────────────────── */

/// Renders findings list shared by AI Auditor and Static Checks panels.
/// Topic: automations split
pub(super) fn findings_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let open_n = s
        .auto
        .findings
        .iter()
        .filter(|f| finding_tab_of(&f.status) == "open")
        .count();
    let needs_n = s
        .auto
        .findings
        .iter()
        .filter(|f| finding_tab_of(&f.status) == "needs")
        .count();
    let solved_n = s
        .auto
        .findings
        .iter()
        .filter(|f| finding_tab_of(&f.status) == "solved")
        .count();
    let cur = s.auto.findings_tab;

    let sub_tabs = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .min_w(0.0)
                .flex_wrap()
                .padding(2.0)
                .gap(2.0)
                .radius(8.0)
                .fill(t.content.alpha(0.04))
                .border(t.hair, t.stroke)
                .child(sub_tab(t, "auditor-find-open", format!("Open · {open_n}"), &ic::CIRCLE_ALERT, cur == "open", |st| {
                    st.auto.findings_tab = "open";
                    st.auto.confirm_clear_solved = false;
                }))
                .child(sub_tab(t, "auditor-find-needs", format!("Needs you · {needs_n}"), &ic::SHIELD, cur == "needs", |st| {
                    st.auto.findings_tab = "needs";
                    st.auto.confirm_clear_solved = false;
                }))
                .child(sub_tab(t, "auditor-find-solved", format!("Solved · {solved_n}"), &ic::CHECK_CIRCLE, cur == "solved", |st| {
                    st.auto.findings_tab = "solved";
                    st.auto.confirm_clear_solved = false;
                })),
        )
        .children((cur == "solved" && solved_n > 0).then(|| {
            button(
                t,
                "auditor-clear-solved",
                if s.auto.confirm_clear_solved {
                    format!("Delete {solved_n} solved for good?")
                } else {
                    "Clear solved".into()
                },
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::TRASH2),
                None,
                None,
                |st: &mut WatchmanState| st.clear_auditor_solved_findings_action(),
            )
        }));

    let items: Vec<_> = s
        .auto
        .findings
        .iter()
        .filter(|f| finding_tab_of(&f.status) == cur)
        .collect();

    let mut body = col().w_full().gap(10.0);
    if items.is_empty() {
        let msg = match cur {
            "needs" => "Nothing is waiting on you.",
            "solved" => "No solved findings.",
            _ => "Nothing open. New findings appear here as the auditor raises them.",
        };
        body = body.child(glass_card(
            t,
            col().w_full().padding(20.0).center().child(
                text(msg).font(typo::small()).color(t.content_faint),
            ),
        ));
    } else {
        for (idx, f) in items.iter().enumerate() {
            let where_str = if f.symbol.is_empty() {
                f.file.clone()
            } else {
                format!("{} · {}", f.file, f.symbol)
            };
            let is_open_action = cur != "solved" && !s.auto.kept_finding_ids.contains(&f.id);
            let fid_dis = f.id.clone();
            let fid_keep = f.id.clone();

            let mut rounds_col = col().w_full().gap(6.0);
            for r in &f.rounds {
                let who = match r.author.as_str() {
                    "auditor" => "Auditor",
                    "coder" => "Checker",
                    "watch" => "Project check",
                    "agent" => "Agent",
                    "system" => "Incord",
                    other => other,
                };
                rounds_col = rounds_col.child(
                    col()
                        .w_full()
                        .padding(8.0)
                        .gap(2.0)
                        .radius(6.0)
                        .fill(t.content.alpha(0.03))
                        .child(text(who).font(typo::badge()).color(t.accent))
                        .child(
                            text(r.text.clone())
                                .font(typo::small())
                                .color(t.content_secondary)
                                .w_full()
                                .wrap(),
                        ),
                );
            }

            body = body.child(glass_card(
                t,
                col()
                    .key(format!("auditor-finding-{idx}"))
                    .w_full()
                    .padding(14.0)
                    .gap(8.0)
                    .child(
                        row()
                            .w_full()
                            .min_w(0.0)
                            .center_y()
                            .justify_between()
                            .gap(8.0)
                            .child(
                                text(where_str)
                                    .font(typo::label())
                                    .color(t.content)
                                    .truncate(),
                            )
                            .child(
                                row()
                                    .center_y()
                                    .gap(6.0)
                                    .child(badge(
                                        t,
                                        format!(
                                            "{} · sev {}",
                                            if f.category.is_empty() {
                                                "finding"
                                            } else {
                                                &f.category
                                            },
                                            f.severity
                                        ),
                                        if f.severity >= 4 { t.danger } else { t.skill },
                                    ))
                                    .child(badge(t, f.status.replace('_', " "), t.content_muted)),
                            ),
                    )
                    .child(rounds_col)
                    .children(is_open_action.then(|| {
                        row()
                            .gap(6.0)
                            .child(button(
                                t,
                                format!("auditor-find-dismiss-{idx}"),
                                "Dismiss finding",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::CHECK),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.dismiss_auditor_finding_action(fid_dis.clone());
                                },
                            ))
                            .child(button(
                                t,
                                format!("auditor-find-keep-{idx}"),
                                "Keep for agent",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.auto.kept_finding_ids.push(fid_keep.clone());
                                },
                            ))
                    })),
            ));
        }
    }

    col()
        .key("auditor-findings-pane")
        .w_full()
        .gap(12.0)
        .child(sub_tabs)
        .child(body)
}

/* ── Tab 2: Runtime Errors (`InsiErrorsTab.tsx` 1:1) ────────────────────── */

/// Renders runtime error log tab shared by Insi and AI Auditor panels.
/// Topic: automations split
pub(super) fn runtime_errors_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let cur = s.auto.errors_status;
    let dsn = s.auto.errors_reply.as_ref().and_then(|r| r.dsn.as_deref());

    let top = row()
        .w_full()
        .flex_wrap()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .min_w(0.0)
                .flex_wrap()
                .padding(2.0)
                .gap(2.0)
                .radius(8.0)
                .fill(t.content.alpha(0.04))
                .border(t.hair, t.stroke)
                .child(sub_tab(t, "err-st-open", "Open".into(), &ic::CIRCLE_ALERT, cur == "open", |st| {
                    st.auto.errors_status = "open";
                    let f = st.auto.auditor_draft.project.clone();
                    st.refresh_insi_errors(&f);
                }))
                .child(sub_tab(t, "err-st-resolved", "Resolved".into(), &ic::CHECK_CIRCLE, cur == "resolved", |st| {
                    st.auto.errors_status = "resolved";
                    let f = st.auto.auditor_draft.project.clone();
                    st.refresh_insi_errors(&f);
                }))
                .child(sub_tab(t, "err-st-ignored", "Ignored".into(), &ic::EYE_OFF, cur == "ignored", |st| {
                    st.auto.errors_status = "ignored";
                    let f = st.auto.auditor_draft.project.clone();
                    st.refresh_insi_errors(&f);
                }))
                .child(sub_tab(t, "err-st-all", "All".into(), &ic::LIST_BULLET, cur == "all", |st| {
                    st.auto.errors_status = "all";
                    let f = st.auto.auditor_draft.project.clone();
                    st.refresh_insi_errors(&f);
                })),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .children((dsn.is_none() && !s.auto.errors_loading).then(|| {
                    button(
                        t,
                        "auditor-err-enable",
                        "Enable error DSN",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::ZAP),
                        None,
                        None,
                        |st: &mut WatchmanState| st.register_insi_error_dsn_action(),
                    )
                }))
                .child(button(
                    t,
                    "auditor-err-refresh",
                    if s.auto.errors_loading { "Loading…" } else { "Refresh" },
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::REFRESH),
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        let f = st.auto.auditor_draft.project.clone();
                        st.refresh_insi_errors(&f);
                    },
                )),
        );

    let dsn_bar = dsn.map(|d| {
        let d_copy = d.to_string();
        glass_card(
            t,
            row()
                .w_full()
                .min_w(0.0)
                .padding(12.0)
                .center_y()
                .justify_between()
                .gap(10.0)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(
                            text("Sentry / sentry-tauri DSN for this project")
                                .font(typo::badge())
                                .color(t.content_faint),
                        )
                        .child(
                            text(d.to_string())
                                .font(typo::mono())
                                .color(t.content_secondary)
                                .truncate(),
                        ),
                )
                .child(button(
                    t,
                    "auditor-err-copy-dsn",
                    if s.auto.dsn_copied { "Copied" } else { "Copy DSN" },
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(if s.auto.dsn_copied { &ic::CHECK } else { &ic::COPY }),
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        let _ = watchman_engine::copy_to_clipboard(&d_copy);
                        st.auto.dsn_copied = true;
                    },
                )),
        )
    });

    let list_el = if let Some(ref err) = s.auto.errors_problem {
        glass_card(
            t,
            col().w_full().padding(16.0).child(
                text(format!("Couldn't reach Insi's error server: {err}"))
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
            ),
        )
    } else if let Some(ref rep) = s.auto.errors_reply {
        if rep.errors.is_empty() {
            glass_card(
                t,
                col().w_full().padding(16.0).child(
                    text(if rep.dsn.is_some() {
                        format!("No {cur} runtime errors recorded yet.")
                    } else {
                        "Enable the error DSN above to send real-time app errors from this project into Watchman and Insi.".into()
                    })
                    .font(typo::small())
                    .color(t.content_faint)
                    .wrap(),
                ),
            )
        } else {
            let mut rows = col().w_full().gap(8.0);
            for (ei, issue) in rep.errors.iter().enumerate() {
                let id_res = issue.id.clone();
                let pid_res = issue.project_id.clone();
                let id_ign = issue.id.clone();
                let pid_ign = issue.project_id.clone();
                let frames_text = issue
                    .frames
                    .iter()
                    .rev()
                    .take(6)
                    .map(|fr| {
                        if let Some(ln) = fr.lineno {
                            format!("{} ({}:{ln})", fr.function, fr.filename)
                        } else {
                            format!("{} ({})", fr.function, fr.filename)
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                let detail_txt = if !frames_text.is_empty() {
                    frames_text
                } else {
                    issue.message.clone()
                };

                rows = rows.child(glass_card(
                    t,
                    col()
                        .key(format!("auditor-err-item-{ei}"))
                        .w_full()
                        .padding(12.0)
                        .gap(6.0)
                        .child(
                            row()
                                .w_full()
                                .center_y()
                                .justify_between()
                                .gap(6.0)
                                .child(
                                    text(issue.title.clone())
                                        .font(typo::label())
                                        .color(t.content)
                                        .truncate(),
                                )
                                .child(
                                    row()
                                        .gap(4.0)
                                        .child(badge(t, issue.process.clone(), t.content_muted))
                                        .child(badge(t, format!("×{}", issue.count), t.danger)),
                                ),
                        )
                        .children((!detail_txt.is_empty()).then(|| {
                            text(detail_txt)
                                .font(typo::mono())
                                .color(t.content_muted)
                                .w_full()
                                .wrap()
                        }))
                        .child({
                            let next_action: &'static str = if issue.status == "resolved" {
                                "reopen"
                            } else {
                                "resolve"
                            };
                            let is_resolved = issue.status == "resolved";
                            let is_ignored = issue.status == "ignored";
                            row()
                                .gap(6.0)
                                .child(button(
                                    t,
                                    format!("auditor-err-res-{ei}"),
                                    if is_resolved { "Reopen" } else { "Resolve" },
                                    ButtonKind::Secondary,
                                    ButtonSize::Xs,
                                    Some(if is_resolved {
                                        &ic::ROTATE_CCW
                                    } else {
                                        &ic::CHECK_CIRCLE
                                    }),
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| {
                                        st.set_insi_error_issue_action(
                                            id_res.clone(),
                                            pid_res.clone(),
                                            next_action,
                                        );
                                    },
                                ))
                                .children((!is_ignored).then(|| {
                                    button(
                                        t,
                                        format!("auditor-err-ign-{ei}"),
                                        "Ignore",
                                        ButtonKind::Secondary,
                                        ButtonSize::Xs,
                                        Some(&ic::EYE_OFF),
                                        None,
                                        None,
                                        move |st: &mut WatchmanState| {
                                            st.set_insi_error_issue_action(
                                                id_ign.clone(),
                                                pid_ign.clone(),
                                                "ignore",
                                            );
                                        },
                                    )
                                }))
                        }),
                ));
            }
            rows
        }
    } else {
        glass_card(
            t,
            col().w_full().padding(16.0).child(
                text("Loading runtime errors…")
                    .font(typo::small())
                    .color(t.content_faint),
            ),
        )
    };

    col()
        .key("auditor-errors-pane")
        .w_full()
        .gap(12.0)
        .child(top)
        .children(dsn_bar)
        .child(list_el)
}

/* ── Tabs 3-5: Insi Checks, Research, Issues (`InsiReport.tsx` 1:1) ─────── */

/// Topic: insi checks view
/// Renders the Insi checks report tab with live Board-resolved status awareness.
/// Renders live Insi check output tab shared by Insi and AI Auditor panels.
/// Topic: automations split
pub(super) fn insi_checks_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    if let Some(ref err) = s.auto.insi_problem {
        return empty_card(t, format!("Couldn't read Insi's report: {err}"));
    }
    let Some(ref rep) = s.auto.insi_report else {
        return empty_card(t, "Asking the memory engine…".into());
    };
    let passed = rep.checks.iter().filter(|c| c.passed).count();
    let mut header_txt = format!("{passed} of {} checks passed.", rep.checks.len());
    if rep.paused {
        header_txt.push_str(" Insi is paused after three failed runs: Run Insi now clears it.");
    }

    let mut rows: Vec<El> = Vec::new();
    for c in &rep.checks {
        rows.push(
            col()
                .w_full()
                .padding(12.0)
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(8.0)
                        .child(glass_icon(
                            t,
                            if c.passed { &ic::CHECK } else { &ic::CLOSE },
                            14.0,
                            if c.passed { t.sage } else { t.danger },
                        ))
                        .child(
                            text(if c.command.is_empty() {
                                "(check)".to_string()
                            } else {
                                c.command.clone()
                            })
                            .font(typo::mono())
                            .color(t.content)
                            .truncate(),
                        )
                        .children(c.timed_out.then(|| badge(t, "timed out", t.danger))),
                )
                .children((!c.output.is_empty()).then(|| {
                    text(c.output.clone())
                        .font(typo::mono())
                        .color(t.content_muted)
                        .w_full()
                        .wrap()
                })),
        );
    }

    // Topic: insi checks banner
    // Reflect when a previous Insi failure was already resolved on this project's Board so stale red banners don't confuse the user.
    let active_bid = watchman_engine::project_board_id(&s.auto.auditor_draft.project);
    let resolved_on_board = !active_bid.is_empty()
        && s.auto.proxy_chat.feed.iter().any(|p| {
            p.kind == "completed"
                && p.reply_to.starts_with("insi-")
                && !p.project.trim().is_empty()
                && watchman_engine::project_board_id(&p.project) == active_bid
                && (rep.last_at <= 0 || p.at >= rep.last_at)
        });
    let outcome_banner = (!rep.last_outcome.trim().is_empty()).then(|| {
        let low = rep.last_outcome.to_ascii_lowercase();
        let raw_err = low.contains("fail") || low.contains("error") || low.contains("could not");
        let is_err = raw_err && !resolved_on_board;
        let banner_text = if raw_err && resolved_on_board {
            format!(
                "Resolved on Project Board (previous run: {}) — click Run Insi now for a fresh report.",
                rep.last_outcome.trim().trim_end_matches(':').trim()
            )
        } else {
            rep.last_outcome.trim().to_string()
        };
        glass_card(
            t,
            row()
                .w_full()
                .min_w(0.0)
                .px(12.0)
                .py(9.0)
                .items_start()
                .gap(8.0)
                .child(
                    el().mt(2.0).shrink_by(0.0).child(glass_icon(
                        t,
                        if is_err {
                            &ic::ALERT_TRIANGLE
                        } else if raw_err && resolved_on_board {
                            &ic::CHECK
                        } else {
                            &ic::INFO
                        },
                        14.0,
                        if is_err {
                            t.danger
                        } else if raw_err && resolved_on_board {
                            t.sage
                        } else {
                            t.accent
                        },
                    )),
                )
                .child(
                    text(banner_text)
                        .font(typo::small())
                        .color(if is_err {
                            t.danger
                        } else if raw_err && resolved_on_board {
                            t.sage
                        } else {
                            t.content_secondary
                        })
                        .grow(1.0)
                        .min_w(0.0)
                        .wrap(),
                ),
        )
    });

    col()
        .key("auditor-checks-pane")
        .w_full()
        .gap(10.0)
        .child(text(header_txt).font(typo::small()).color(t.content_secondary))
        .children(outcome_banner)
        .child(if rows.is_empty() {
            empty_card(t, "No checks ran yet.".into())
        } else {
            settings_group(t, Some("Latest Insi Checks"), rows)
        })
}

/// Renders opt-in Insi AI Research tab when enabled.
/// Topic: automations split
pub(super) fn insi_research_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    if let Some(ref err) = s.auto.insi_problem {
        return empty_card(t, format!("Couldn't read Insi's report: {err}"));
    }
    let Some(ref rep) = s.auto.insi_report else {
        return empty_card(t, "Asking the memory engine…".into());
    };
    if rep.research_results.is_empty() && rep.decision_text.is_empty() {
        return empty_card(t, "The latest run did no research.".into());
    }
    let mut out = col().key("auditor-research-pane").w_full().gap(10.0);
    for r in &rep.research_results {
        out = out.child(glass_card(
            t,
            col()
                .w_full()
                .padding(12.0)
                .gap(4.0)
                .child(text(r.query.clone()).font(typo::body()).color(t.content).wrap())
                .children((!r.status.is_empty()).then(|| {
                    text(r.status.clone()).font(typo::small()).color(t.content_faint)
                })),
        ));
    }
    if !rep.decision_text.is_empty() {
        out = out.child(glass_card(
            t,
            col()
                .w_full()
                .padding(12.0)
                .gap(6.0)
                .child(text("What Insi decided:").font(typo::label()).color(t.content))
                .child(
                    text(rep.decision_text.clone())
                        .font(typo::mono())
                        .color(t.content_secondary)
                        .w_full()
                        .wrap(),
                ),
        ));
    }
    out
}

/// Renders issues worked by Insi tab shared by Insi and AI Auditor panels.
/// Topic: automations split
pub(super) fn insi_issues_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    if let Some(ref err) = s.auto.insi_problem {
        return empty_card(t, format!("Couldn't read Insi's report: {err}"));
    }
    let Some(ref rep) = s.auto.insi_report else {
        return empty_card(t, "Asking the memory engine…".into());
    };
    if rep.tasks.is_empty() {
        return empty_card(t, "Insi has worked no issue in this project yet.".into());
    }
    let rows: Vec<El> = rep
        .tasks
        .iter()
        .map(|task| {
            let status_lbl = match task.status.as_str() {
                "delivered" => "Fixed",
                "pending" => "Waiting",
                "running" => "Working",
                "failed" => "Failed",
                "interrupted" => "Interrupted",
                "superseded" => "Superseded",
                other => other,
            };
            row()
                .w_full()
                .padding(12.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(8.0)
                        .children((task.status == "delivered").then(|| {
                            glass_icon(t, &ic::CHECK, 13.0, t.sage)
                        }))
                        .children((task.status == "failed").then(|| {
                            glass_icon(t, &ic::CLOSE, 13.0, t.danger)
                        }))
                        .child(
                            text(task.title.clone())
                                .font(typo::body())
                                .color(t.content)
                                .truncate(),
                        ),
                )
                .child(badge(t, status_lbl, t.content_muted))
        })
        .collect();
    el().key("auditor-issues-pane")
        .w_full()
        .child(settings_group(t, Some("Issues Insi worked"), rows))
}

/* ── Tab 6: Auditor Settings (`AuditorEditor.tsx` 1:1) ──────────────────── */

fn auditor_settings_view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let d = &s.auto.auditor_draft;
    let cur_cadence = AUDIT_CADENCES
        .iter()
        .find(|(v, _)| *v == d.settings.cadence)
        .map(|(_, l)| *l)
        .unwrap_or("Hourly");
    let cadence_trigger = row()
        .key("auditor-cadence-btn")
        .role("button")
        .label(cur_cadence)
        .h(28.0)
        .px(10.0)
        .center_y()
        .gap(6.0)
        .radius(dim::RADIUS_CHIP)
        .fill(t.content.alpha(0.05))
        .border(t.hair, t.stroke)
        .hover(t.selection_subtle)
        .on_press(|st: &mut WatchmanState| {
            st.auto.auditor_draft.cadence_dd_open = !st.auto.auditor_draft.cadence_dd_open;
        })
        .child(text(cur_cadence).font(typo::small()).color(t.content))
        .child(glass_icon(t, &ic::CHEVRON_DOWN, 12.0, t.content_muted));

    let mut cadence_menu = col().w_full().padding(4.0).gap(2.0);
    for &(cv, cl) in AUDIT_CADENCES {
        cadence_menu = cadence_menu.child(menu_item(
            t,
            format!("auditor-cadence-{cv}"),
            cl,
            None,
            None,
            d.settings.cadence == cv,
            false,
            None,
            move |st: &mut WatchmanState| {
                st.auto.auditor_draft.settings.cadence = cv.into();
                st.auto.auditor_draft.cadence_dd_open = false;
                st.auto.auditor_draft.dirty = true;
            },
        ));
    }
    let cadence_pop = glass_popover(
        "auditor-cadence-pop",
        t,
        kit,
        overlays,
        d.cadence_dd_open,
        Placement::BottomEnd,
        180.0,
        cadence_trigger,
        cadence_menu,
        |st: &mut WatchmanState| st.auto.auditor_draft.cadence_dd_open = false,
    );

    let triggers = settings_group(
        t,
        Some("Triggers"),
        vec![
            settings_row(
                t,
                "Audit cadence",
                Some("Shared by every project the auditor reviews."),
                cadence_pop,
            ),
            settings_row(
                t,
                "Files per run",
                Some("Maximum changed files inspected per cycle (1–200)."),
                el().w(92.0).child(glass_input(
                    t,
                    kit,
                    "auditor-budget-in",
                    &d.budget_in,
                    "10",
                    None,
                    |st: &mut WatchmanState| {
                        st.auto.auditor_draft.dirty = true;
                        &mut st.auto.auditor_draft.budget_in
                    },
                )),
            ),
            settings_row(
                t,
                "Settle time (minutes)",
                Some("A file is audited once left alone for this many minutes (0–1440)."),
                el().w(92.0).child(glass_input(
                    t,
                    kit,
                    "auditor-settle-in",
                    &d.settle_in,
                    "2",
                    None,
                    |st: &mut WatchmanState| {
                        st.auto.auditor_draft.dirty = true;
                        &mut st.auto.auditor_draft.settle_in
                    },
                )),
            ),
        ],
    );

    // Instructions (all 3 fixed engine guidelines)
    let guidelines = settings_group(
        t,
        Some("Instructions"),
        AUDIT_GUIDELINES
            .iter()
            .map(|g| {
                col()
                    .w_full()
                    .padding(12.0)
                    .gap(4.0)
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .justify_between()
                            .gap(8.0)
                            .child(text(g.title).font(typo::label()).color(t.content))
                            .child(text(g.source).font(typo::badge()).color(t.content_faint)),
                    )
                    .child(text(g.use_when).font(typo::small()).color(t.content_faint).wrap())
                    .child(
                        text(g.text)
                            .font(typo::small())
                            .color(t.content_secondary)
                            .w_full()
                            .wrap(),
                    )
            })
            .collect(),
    );

    // Model summary (`JobModelSummary job="auditor"` — shared card with per-provider logos + ActiveCliNote)
    let model_sec = super::job_model_summary_card(
        s,
        t,
        "auditor",
        "Auditor & Checker model",
        Some("Insi shares the Auditor model configured in Settings › Agents › Background."),
    );

    // Review (LLM enabled, Rounds, Pairing policy, Cold unanchored)
    let cur_pair_val = d
        .settings
        .pairing_policy
        .as_deref()
        .unwrap_or("same_vendor_tiered");
    let cur_pair_lbl = AUDIT_PAIRING_POLICIES
        .iter()
        .find(|(v, _)| *v == cur_pair_val)
        .map(|(_, l)| *l)
        .unwrap_or("Same-vendor tiered");
    let pair_trigger = row()
        .key("auditor-pairing-btn")
        .role("button")
        .label(cur_pair_lbl)
        .h(28.0)
        .px(10.0)
        .center_y()
        .gap(6.0)
        .radius(dim::RADIUS_CHIP)
        .fill(t.content.alpha(0.05))
        .border(t.hair, t.stroke)
        .hover(t.selection_subtle)
        .on_press(|st: &mut WatchmanState| {
            st.auto.auditor_draft.pairing_dd_open = !st.auto.auditor_draft.pairing_dd_open;
        })
        .child(text(cur_pair_lbl).font(typo::small()).color(t.content))
        .child(glass_icon(t, &ic::CHEVRON_DOWN, 12.0, t.content_muted));

    let mut pair_menu = col().w_full().padding(4.0).gap(2.0);
    for &(pv, pl) in AUDIT_PAIRING_POLICIES {
        pair_menu = pair_menu.child(menu_item(
            t,
            format!("auditor-pairing-{pv}"),
            pl,
            None,
            None,
            cur_pair_val == pv,
            false,
            None,
            move |st: &mut WatchmanState| {
                st.auto.auditor_draft.settings.pairing_policy = Some(pv.into());
                st.auto.auditor_draft.pairing_dd_open = false;
                st.auto.auditor_draft.dirty = true;
            },
        ));
    }
    let pair_pop = glass_popover(
        "auditor-pairing-pop",
        t,
        kit,
        overlays,
        d.pairing_dd_open,
        Placement::BottomEnd,
        200.0,
        pair_trigger,
        pair_menu,
        |st: &mut WatchmanState| st.auto.auditor_draft.pairing_dd_open = false,
    );

    let review_sec = settings_group(
        t,
        Some("Review"),
        vec![
            settings_row(
                t,
                "Model reads the code",
                Some("On: auditor model reads each changed file. Off: static checks only, zero model use."),
                toggle_switch(
                    t,
                    "auditor-llm-sw",
                    "Model reads the code",
                    d.settings.llm_enabled,
                    |st: &mut WatchmanState| {
                        st.auto.auditor_draft.settings.llm_enabled =
                            !st.auto.auditor_draft.settings.llm_enabled;
                        st.auto.auditor_draft.dirty = true;
                    },
                ),
            ),
            settings_row(
                t,
                "Rounds",
                Some("Exchanges between the auditor and checker on one finding before it comes to you (1–20)."),
                el().w(92.0).child(glass_input(
                    t,
                    kit,
                    "auditor-rounds-in",
                    &d.rounds_in,
                    "6",
                    None,
                    |st: &mut WatchmanState| {
                        st.auto.auditor_draft.dirty = true;
                        &mut st.auto.auditor_draft.rounds_in
                    },
                )),
            ),
            settings_row(
                t,
                "Pairing policy",
                Some("Supports same-vendor tiered (stronger auditor + faster coder) and cross-family auditing."),
                pair_pop,
            ),
            settings_row(
                t,
                "Cold unanchored audit",
                Some("Auditor reads code fresh without the worker's chain-of-thought narrative."),
                toggle_switch(
                    t,
                    "auditor-cold-sw",
                    "Cold unanchored audit",
                    d.settings.cold_unanchored.unwrap_or(true),
                    |st: &mut WatchmanState| {
                        let cur = st.auto.auditor_draft.settings.cold_unanchored.unwrap_or(true);
                        st.auto.auditor_draft.settings.cold_unanchored = Some(!cur);
                        st.auto.auditor_draft.dirty = true;
                    },
                ),
            ),
        ],
    );

    // GitHub Connect (`GithubConnect.tsx` 1:1 — unified with Settings › Inbox › GitHub)
    let gh = &s.wp_pages.github_account;
    let gh_sub = if gh.connected {
        format!(
            "Connected as @{}",
            gh.login.as_deref().unwrap_or("github")
        )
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
                "auditor-github-manage",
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

    // Insi section (`AuditorInsiSection` 1:1 — includes shared Auditor model badge + link to Background tab)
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
    let insi_hint = s.auto.insi_note.as_deref().unwrap_or(
        "Insi studies this project, tries up to two fixes with tests fixed first, and keeps only what passes: a draft pull request or a local branch, never merged.",
    );
    let mut insi_rows = vec![
        settings_row(
            t,
            "Insi model",
            Some("Insi shares the Auditor model configured in Settings › Agents › Background."),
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
                    "auditor-insi-open-bg",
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
        settings_row(
            t,
            "Daily limit (agent minutes)",
            Some("Agent minutes Insi may use in each project per day. 0 turns Insi off."),
            el().w(92.0).child(glass_input(
                t,
                kit,
                "auditor-insi-mins-in",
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
            "Research",
            Some("Off: runs tests and fixes failing checks or GitHub issues. On: also researches and proposes new work."),
            toggle_switch(
                t,
                "auditor-insi-research-sw",
                "Insi research",
                d.settings.insi_research.unwrap_or(false),
                |st: &mut WatchmanState| {
                    let cur = st.auto.auditor_draft.settings.insi_research.unwrap_or(false);
                    st.auto.auditor_draft.settings.insi_research = Some(!cur);
                    st.auto.auditor_draft.dirty = true;
                },
            ),
        ),
    ];
    if !d.is_new {
        insi_rows.push(settings_row(
            t,
            "Run now",
            Some(insi_hint),
            button(
                t,
                "auditor-insi-run-btn",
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
            ),
        ));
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
            insi_rows.push(
                row()
                    .key("auditor-insi-status-row")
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
    }
    let insi_sec = settings_group(t, Some("Insi"), insi_rows);

    col()
        .key("auditor-settings-pane")
        .w_full()
        .gap(16.0)
        .child(triggers)
        .child(guidelines)
        .child(model_sec)
        .child(review_sec)
        .child(github_sec)
        .child(insi_sec)
}

fn sub_tab<F>(
    t: &WatchmanTheme,
    key: &'static str,
    label: String,
    glyph: &'static rune::Icon,
    active: bool,
    on_press: F,
) -> El
where
    F: Fn(&mut WatchmanState) + 'static,
{
    row()
        .key(key)
        .role("tab")
        .label(label.clone())
        .checked(active)
        .h(26.0)
        .px(9.0)
        .center_y()
        .gap(5.0)
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if active { t.selection } else { Color::TRANSPARENT })
        .hover(t.selection_subtle)
        .on_press(on_press)
        .child(glass_icon(
            t,
            glyph,
            13.0,
            if active { t.accent } else { t.content_muted },
        ))
        .child(
            text(label)
                .font(typo::small())
                .color(if active { t.content } else { t.content_muted }),
        )
}

fn empty_card(t: &WatchmanTheme, msg: String) -> El {
    glass_card(
        t,
        col().w_full().padding(18.0).child(
            text(msg).font(typo::small()).color(t.content_faint).wrap(),
        ),
    )
}
