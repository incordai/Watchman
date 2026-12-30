//! Opt-in **AI Auditor** editor (`Findings` + `Settings` only):
//! - Header (`EditorFrame`): per-folder On/Off switch, Project picker/name + Open Folder,
//!   `Project Board`, `Remove`, and `Save` / `Create` / `Reset` / `Cancel`
//! - 2 AI-Auditor-only Tabs (`Findings`, `Settings`) — Insi checks, Runtime errors, Issues
//!   worked, GitHub Connect, and Insi Settings live exclusively inside the separate **Insi** panel.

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

use crate::state::WatchmanState;
use crate::state::automations::AuditorViewTab;

/// Renders the opt-in AI Auditor editor panel with live AI status badge and tabs.
/// Topic: automations split
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let d = &s.auto.auditor_draft;
    let is_new = d.is_new;
    // Sync header switch strictly with `llm_enabled` (same field as the sidebar AI Auditor card
    // and top badge) so toggling AI Auditor never drifts from Static Checks' folder toggle.
    let ai_enabled = d.settings.llm_enabled;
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
    // Wrap header rows with `min_w(0.0)` so right-side actions never clip past the pane edge.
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
                // Label the panel explicitly as AI Auditor with live AI-only badge so users never
                // confuse it with free Static Checks or Insi.
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .gap(8.0)
                        .child(text("AI Auditor").font(typo::page_title()).color(t.content))
                        .child(badge(
                            t,
                            if ai_enabled {
                                "AI ON"
                            } else {
                                "AI Only · Off"
                            },
                            if ai_enabled {
                                t.accent
                            } else {
                                t.content_faint
                            },
                        )),
                )
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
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
        // Wire header switch to `llm_enabled` (not folder static toggle) and wrap action buttons.
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .center_y()
                .justify_between()
                .gap(10.0)
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .gap(8.0)
                        .child(toggle_switch(
                            t,
                            "auditor-enabled-sw",
                            "AI Auditor enabled",
                            ai_enabled,
                            move |st: &mut WatchmanState| {
                                let next = !st.auto.auditor_draft.settings.llm_enabled;
                                if !st.auto.auditor_draft.is_new {
                                    st.toggle_ai_auditor_llm_action(next);
                                } else {
                                    st.auto.auditor_draft.settings.llm_enabled = next;
                                    st.auto.auditor_draft.dirty = true;
                                }
                            },
                        ))
                        .child(
                            text(if ai_enabled { "On" } else { "Off" })
                                .font(typo::small())
                                .color(if ai_enabled { t.sage } else { t.content_muted }),
                        )
                        .child(el().w(1.0).h(12.0).fill(t.stroke))
                        .child(project_slot),
                )
                .child(
                    row()
                        .min_w(0.0)
                        .flex_wrap()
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

    // Keep AI Auditor strictly scoped to AI code-review tabs (`Findings` + `Settings`).
    // All Insi logs, runtime errors, checks, issues, and Insi settings live in the standalone Insi panel.
    let active_tab = if is_new {
        AuditorViewTab::Settings
    } else if matches!(s.auto.auditor_tab, AuditorViewTab::Findings | AuditorViewTab::Settings) {
        s.auto.auditor_tab
    } else {
        AuditorViewTab::Findings
    };
    let tab_strip = (!is_new).then(|| {
        let defs = [
            SettingsTabDef {
                id: AuditorViewTab::Findings.id(),
                label: AuditorViewTab::Findings.label(),
                icon: &ic::CIRCLE_ALERT,
                description: None,
            },
            SettingsTabDef {
                id: AuditorViewTab::Settings.id(),
                label: AuditorViewTab::Settings.label(),
                icon: &ic::SETTINGS,
                description: None,
            },
        ];
        el().key("auditor-tab-strip")
            .w_full()
            .min_w(0.0)
            .child(settings_tabs(
                t,
                "auditor",
                &defs,
                active_tab.id(),
                |st: &mut WatchmanState, id| {
                    if let Some(tab) = AuditorViewTab::ALL.into_iter().find(|t| t.id() == id) {
                        st.select_auditor_tab(tab);
                    }
                },
            ))
    });

    // Scope AI Auditor findings strictly to AI reviews (excluding static_sensor/watch/insi).
    let tab_body = match active_tab {
        AuditorViewTab::Settings => auditor_settings_view(s, t, kit, overlays),
        _ => findings_view(s, t, FindingsScope::AiAuditor),
    };

    // Enforce `min_w(0.0)` + `clip_x()` on both editor and scroll columns so text wraps inside bounds.
    col()
        .key("auditor-editor")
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
                .children(tab_strip)
                .child(tab_body),
        )
}

/* ── Tab 1: Findings (`AuditorChat` 1:1) ────────────────────────────────── */

/// Distinguishes AI Auditor findings from zero-AI Static Checks findings.
/// Topic: automations split
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum FindingsScope {
    AiAuditor,
    StaticChecks,
}

/// Returns true when a finding was emitted by a deterministic zero-AI static or watch check.
/// Topic: automations split
pub(super) fn is_static_finding(f: &watchman_engine::AuditFindingFull) -> bool {
    f.rounds.first().is_some_and(|r| {
        r.author.eq_ignore_ascii_case("static_sensor") || r.author.eq_ignore_ascii_case("watch")
    })
}

/// Returns true when a finding was emitted by Insi test verification.
/// Topic: automations split
pub(super) fn is_insi_finding(f: &watchman_engine::AuditFindingFull) -> bool {
    f.rounds
        .first()
        .is_some_and(|r| r.author.eq_ignore_ascii_case("insi"))
}

/// Returns true for non-blocking low-severity (`sev < 3`) static style metrics (e.g. function length).
/// Severity >= 3 static issues (complexity/fan-out/bugs/security) are commit-blocking and surfaced on Project Board.
/// Topic: automations split
pub(super) fn is_low_sev_static_metric(f: &watchman_engine::AuditFindingFull) -> bool {
    f.severity < 3
        && f.category.eq_ignore_ascii_case("improvement")
        && f.rounds
            .first()
            .is_some_and(|r| r.author.eq_ignore_ascii_case("static_sensor"))
}

/// Renders findings scoped to either AI Auditor or Static Checks, sorted highest-severity first
/// without hiding any open static issue.
/// Topic: automations split
pub(super) fn findings_view(s: &WatchmanState, t: &WatchmanTheme, scope: FindingsScope) -> El {
    // Isolate Static Checks findings from AI Auditor findings so turning off AI Auditor shows 0 static noise.
    let scoped: Vec<&watchman_engine::AuditFindingFull> = s
        .auto
        .findings
        .iter()
        .filter(|f| match scope {
            FindingsScope::StaticChecks => is_static_finding(f),
            FindingsScope::AiAuditor => !is_static_finding(f) && !is_insi_finding(f),
        })
        .collect();

    // Count ALL open/needs/solved findings honestly — never hide static issues from Open.
    let open_n = scoped
        .iter()
        .filter(|f| finding_tab_of(&f.status) == "open")
        .count();
    let blocking_n = if scope == FindingsScope::StaticChecks {
        scoped
            .iter()
            .filter(|f| finding_tab_of(&f.status) != "solved" && !is_low_sev_static_metric(f))
            .count()
    } else {
        0
    };
    let needs_n = scoped
        .iter()
        .filter(|f| finding_tab_of(&f.status) == "needs")
        .count();
    let solved_n = scoped
        .iter()
        .filter(|f| finding_tab_of(&f.status) == "solved")
        .count();
    let cur = if scope != FindingsScope::StaticChecks && s.auto.findings_tab == "blocking" {
        "open"
    } else {
        s.auto.findings_tab
    };

    // Build wrapping sub-tab strip; Static Checks adds a `Sev 3+ · N` filter alongside full `Open · N`.
    let mut tabs_row = row()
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
        }));
    if scope == FindingsScope::StaticChecks {
        tabs_row = tabs_row.child(sub_tab(
            t,
            "auditor-find-blocking",
            format!("Sev 3+ · {blocking_n}"),
            &ic::ALERT_TRIANGLE,
            cur == "blocking",
            |st| {
                st.auto.findings_tab = "blocking";
                st.auto.confirm_clear_solved = false;
            },
        ));
    }
    tabs_row = tabs_row
        .child(sub_tab(t, "auditor-find-needs", format!("Needs you · {needs_n}"), &ic::SHIELD, cur == "needs", |st| {
            st.auto.findings_tab = "needs";
            st.auto.confirm_clear_solved = false;
        }))
        .child(sub_tab(t, "auditor-find-solved", format!("Solved · {solved_n}"), &ic::CHECK_CIRCLE, cur == "solved", |st| {
            st.auto.findings_tab = "solved";
            st.auto.confirm_clear_solved = false;
        }));

    let sub_tabs = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(tabs_row)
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

    // Filter visible rows strictly to the active sub-tab and sort highest severity first.
    let mut items: Vec<_> = scoped
        .into_iter()
        .filter(|f| match cur {
            "blocking" => finding_tab_of(&f.status) != "solved" && !is_low_sev_static_metric(f),
            _ => finding_tab_of(&f.status) == cur,
        })
        .collect();
    items.sort_by(|a, b| b.severity.cmp(&a.severity).then_with(|| b.updated_at.cmp(&a.updated_at)));

    let mut body = col().w_full().min_w(0.0).gap(10.0);
    if items.is_empty() {
        let msg = match (scope, cur) {
            (_, "needs") => "Nothing is waiting on you.",
            (_, "solved") => "No solved findings.",
            (FindingsScope::StaticChecks, "blocking") => {
                "All clear — no open sev 3+ commit-blocking static or watch issues."
            }
            (FindingsScope::StaticChecks, _) => {
                "All clear — no open static issues or failing watch checks."
            }
            (FindingsScope::AiAuditor, _) if !s.auto.auditor_draft.settings.llm_enabled => {
                "AI Auditor is off. Turn it on to run AI code reviews (free static findings live under Static Checks)."
            }
            (FindingsScope::AiAuditor, _) => {
                "Nothing open. New AI Auditor findings appear here after AI reviews run."
            }
        };
        body = body.child(glass_card(
            t,
            col().w_full().min_w(0.0).padding(20.0).center().child(
                text(msg)
                    .font(typo::small())
                    .color(t.content_faint)
                    .w_full()
                    .min_w(0.0)
                    .wrap(),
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

            // Constrain every round container with `min_w(0.0)` so wrapped prose never clips right.
            let mut rounds_col = col().w_full().min_w(0.0).gap(6.0);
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
                        .min_w(0.0)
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
                                .min_w(0.0)
                                .wrap(),
                        ),
                );
            }

            // Wrap card header badges and action buttons cleanly inside the card width.
            body = body.child(glass_card(
                t,
                col()
                    .key(format!("auditor-finding-{idx}"))
                    .w_full()
                    .min_w(0.0)
                    .padding(14.0)
                    .gap(8.0)
                    .child(
                        row()
                            .w_full()
                            .min_w(0.0)
                            .flex_wrap()
                            .center_y()
                            .justify_between()
                            .gap(8.0)
                            .child(
                                text(where_str)
                                    .font(typo::label())
                                    .color(t.content)
                                    .grow(1.0)
                                    .shrink()
                                    .min_w(0.0)
                                    .truncate(),
                            )
                            .child(
                                row()
                                    .min_w(0.0)
                                    .flex_wrap()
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
                            .w_full()
                            .min_w(0.0)
                            .flex_wrap()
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
        .min_w(0.0)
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
    let total = rep.checks.len();
    let passed = rep.checks.iter().filter(|c| c.passed).count();
    let failed = total.saturating_sub(passed);
    let now_s = watchman_engine::current_unix_ms() / 1000;
    let last_ts = rep.last_at.max(rep.run_at);
    let age_label = if last_ts > 0 {
        let mins = now_s.saturating_sub(last_ts) / 60;
        if mins < 2 {
            "just now".to_string()
        } else if mins < 60 {
            format!("{mins}m ago")
        } else if mins < 1440 {
            format!("{}h ago", mins / 60)
        } else {
            format!("{}d ago (stale — click Run Insi now)", mins / 1440)
        }
    } else {
        "never ran".to_string()
    };
    let stale_stuck = rep.state_status.eq_ignore_ascii_case("running")
        && !s.auto.insi_busy
        && last_ts > 0
        && now_s.saturating_sub(last_ts) > 1800;
    let (status_badge_lbl, status_badge_col) = if s.auto.insi_busy {
        ("RUNNING".to_string(), t.accent)
    } else if stale_stuck {
        ("STALE · TIMED OUT".to_string(), t.danger)
    } else if total == 0 {
        ("IDLE".to_string(), t.content_muted)
    } else if failed == 0 {
        (format!("ALL PASSED · {passed}/{total}"), t.sage)
    } else {
        (format!("FAILED · {passed}/{total} passed ({failed} failed)"), t.danger)
    };
    let mut header_txt = format!("Last run: {age_label}.");
    if rep.paused {
        header_txt.push_str(" Insi is paused after three failed runs: Run Insi now clears it.");
    }
    let summary_row = row()
        .key("insi-checks-summary-row")
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .center_y()
        .gap(8.0)
        .child(badge(t, status_badge_lbl, status_badge_col))
        .child(text(header_txt).font(typo::small()).color(t.content_secondary));

    let mut rows: Vec<El> = Vec::new();
    for (ci, c) in rep.checks.iter().enumerate() {
        let (check_lbl, check_col) = if c.timed_out {
            ("TIMED OUT", t.danger)
        } else if c.passed {
            ("PASS", t.sage)
        } else {
            ("FAIL", t.danger)
        };
        rows.push(
            col()
                .key(format!("insi-check-row-{ci}"))
                .w_full()
                .min_w(0.0)
                .padding(12.0)
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .flex_wrap()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            row()
                                .min_w(0.0)
                                .grow(1.0)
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
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .wrap(),
                                ),
                        )
                        .child(badge(t, check_lbl, check_col)),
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
        let raw_err = low.contains("fail")
            || low.contains("error")
            || low.contains("could not")
            || low.starts_with("stopped")
            || low.contains("timed out")
            || failed > 0;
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
        .child(summary_row)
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

/// Renders AI Auditor's settings tab (Triggers, Instructions, AI Model, and Review) without Insi or GitHub controls.
/// Topic: automations split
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

    // Model summary (`JobModelSummary job="auditor"` — strictly for AI Auditor only)
    let model_sec = super::job_model_summary_card(
        s,
        t,
        "auditor",
        "AI Auditor & Checker model",
        Some("Configured in Settings › Agents › Background. Used only when AI Auditor is turned ON."),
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

    // GitHub Connect & Insi Settings live exclusively inside the standalone Insi panel
    // (`insi_checks.rs`) so AI Auditor contains only AI code-review settings.
    col()
        .key("auditor-settings-pane")
        .w_full()
        .gap(16.0)
        .child(triggers)
        .child(guidelines)
        .child(model_sec)
        .child(review_sec)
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

#[cfg(test)]
mod insi_checks_view_tests {
    use crate::state::{AuditorViewTab, BuiltinSelection, Page, WatchmanState};
    use rune::{Env, Runtime};

    /// Verifies `insi_checks_view` renders explicit summary and per-check PASS/FAIL rows.
    /// Topic: tests
    #[test]
    fn insi_checks_view_renders_summary_and_per_check_rows() {
        // Initialize state on Automations › Insi › Checks with a mixed 1-of-2 passing report.
        let mut st = WatchmanState {
            page: Page::Automations,
            ..WatchmanState::default()
        };
        st.auto.selection = Some(BuiltinSelection::Insi(Some(r"D:\Projects\Demo".into())));
        st.auto.auditor_tab = AuditorViewTab::Checks;
        st.auto.auditor_draft.project = r"D:\Projects\Demo".into();
        st.auto.insi_report = Some(watchman_engine::InsiReportFull {
            run_at: 1_798_407_918,
            last_at: 1_798_408_068,
            last_outcome: "stopped after 16 minutes (the limit)".into(),
            state_status: "running".into(),
            checks: vec![
                watchman_engine::InsiCheckItem {
                    command: "cargo check".into(),
                    passed: true,
                    timed_out: false,
                    output: String::new(),
                },
                watchman_engine::InsiCheckItem {
                    command: "cargo test".into(),
                    passed: false,
                    timed_out: false,
                    output: "test failed".into(),
                },
            ],
            ..watchman_engine::InsiReportFull::default()
        });
        let mut rt = Runtime::new(st, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        assert!(rt.find("insi-checks-summary-row").is_some());
        assert!(rt.find("insi-check-row-0").is_some());
        assert!(rt.find("insi-check-row-1").is_some());
    }

    /// Verifies AI Auditor header toggle matches `llm_enabled` (not folder static toggle)
    /// and excludes `static_sensor` / `watch` findings from AI Auditor's Findings tab.
    /// Topic: tests
    #[test]
    fn ai_auditor_toggle_matches_llm_enabled_and_filters_static_findings() {
        // Seed AI Auditor panel with `llm_enabled = false` while folder static `on = true`.
        let mut st = WatchmanState {
            page: Page::Automations,
            ..WatchmanState::default()
        };
        st.auto.selection = Some(BuiltinSelection::Auditor(Some(r"D:\Projects\Demo".into())));
        st.auto.auditor_tab = AuditorViewTab::Findings;
        st.auto.auditor_draft.project = r"D:\Projects\Demo".into();
        st.auto.auditor_draft.on = true;
        st.auto.auditor_draft.per_folder = true;
        st.auto.auditor_draft.settings.llm_enabled = false;
        st.auto.findings = vec![
            watchman_engine::AuditFindingFull {
                id: "f-static-len".into(),
                file: "src/ui.rs".into(),
                symbol: "view".into(),
                category: "improvement".into(),
                severity: 2,
                status: "open".into(),
                rounds: vec![watchman_engine::FindingRound {
                    author: "static_sensor".into(),
                    text: "Function 'view' spans 140 lines".into(),
                    at: 1,
                }],
                updated_at: 1,
            },
            watchman_engine::AuditFindingFull {
                id: "f-static-cc".into(),
                file: "src/ui.rs".into(),
                symbol: "view".into(),
                category: "improvement".into(),
                severity: 4,
                status: "open".into(),
                rounds: vec![watchman_engine::FindingRound {
                    author: "static_sensor".into(),
                    text: "Cyclomatic complexity 42".into(),
                    at: 2,
                }],
                updated_at: 2,
            },
        ];
        let mut rt = Runtime::new(st, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        // Header toggle must be OFF (matching `llm_enabled == false`, not `d.on == true`).
        assert!(rt.find("auditor-enabled-sw").is_some());
        assert!(!rt.state.auto.auditor_draft.settings.llm_enabled);
        // Static findings must NOT render inside AI Auditor's findings list.
        assert!(rt.find("auditor-finding-0").is_none());
        // Sev < 3 static_sensor improvement is non-blocking; sev 3+ is commit-blocking.
        assert!(super::is_low_sev_static_metric(&rt.state.auto.findings[0]));
        assert!(!super::is_low_sev_static_metric(&rt.state.auto.findings[1]));
    }
}
