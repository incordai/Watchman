//! Settings › Guards (`GuardsPage.tsx` 1:1 pure-Rust GPU port).
//! 3 compact left-aligned icon tabs:
//! - `Checks` — Autopilot, Owner-approval toggle, Strict/Allow-all buttons, filterable per-check switches (`GET/POST /memory/enforcement`)
//! - `Approvals` — Approved file/symbol edit allowlist (`GET/POST/DELETE /memory/enforcement/approvals`)
//! - `Auditor` — Live Code Auditor findings (`GET /memory/audit/findings`), Dismiss, Clear Solved, Run Insi Check, Commit Secret Scan

#![forbid(unsafe_code)]

use rune::{El, TextEdit, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, dropdown, form_surface,
    glass_card, glass_input, icon_button, segment_button, segmented_tray, settings_group,
    settings_row, settings_tabs, toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{GuardsSettingsTab, WatchmanState};

const GUARDS_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "checks",
        label: "Checks",
        icon: &ic::SHIELD,
        description: Some("Pre-tool guard enforcement: strict ask-first vs allow-always checks."),
    },
    SettingsTabDef {
        id: "approvals",
        label: "Approvals",
        icon: &ic::CHECK_CIRCLE,
        description: Some("Project-scoped approved file/symbol edit allowlist."),
    },
    SettingsTabDef {
        id: "auditor",
        label: "Auditor",
        icon: &ic::SEARCH,
        description: Some("Live Code Auditor findings, Insi health checks, and secret scanning."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tab = s.agent_sec.guards_tab;
    let active_id = match tab {
        GuardsSettingsTab::Checks => "checks",
        GuardsSettingsTab::Approvals => "approvals",
        GuardsSettingsTab::Auditor => "auditor",
    };

    let tab_row = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(settings_tabs(
            t,
            "guards-set",
            &GUARDS_TABS,
            active_id,
            |st: &mut WatchmanState, id| {
                st.agent_sec.approval_gate_dd_open = false;
                st.agent_sec.guards_tab = match id {
                    "approvals" => GuardsSettingsTab::Approvals,
                    "auditor" => GuardsSettingsTab::Auditor,
                    _ => GuardsSettingsTab::Checks,
                };
            },
        ))
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(button(
                    t,
                    "insi-run-btn",
                    "Run Insi Check",
                    ButtonKind::Primary,
                    ButtonSize::Xs,
                    Some(&ic::ZAP),
                    None,
                    Some("POST /memory/insi/run for active project"),
                    |st: &mut WatchmanState| st.run_host_action("insi_run"),
                ))
                .child(button(
                    t,
                    "guards-refresh-btn",
                    "Refresh",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::REFRESH_CW),
                    None,
                    None,
                    |st: &mut WatchmanState| st.refresh_guards_settings(),
                )),
        );

    let body = match tab {
        GuardsSettingsTab::Checks => checks_tab(s, t, kit),
        GuardsSettingsTab::Approvals => approvals_tab(s, t, kit, overlays),
        GuardsSettingsTab::Auditor => auditor_tab(s, t),
    };

    col()
        .key("settings-guards-page")
        .w_full()
        .gap(14.0)
        .child(tab_row)
        .child(body)
}

fn checks_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let g = &s.agent_sec.guards;

    let master_group = settings_group(
        t,
        Some("Guard enforcement policy"),
        vec![
            settings_row(
                t,
                "Guard autopilot",
                Some("Lets inmem's guard auto-evaluate routine low-risk checks without blocking."),
                toggle(
                    t,
                    "guard-autopilot-sw",
                    "Guard autopilot",
                    g.autopilot,
                    |st: &mut WatchmanState, _| {
                        let next = !st.agent_sec.guards.autopilot;
                        st.set_guard_autopilot_settings_action(next);
                    },
                ),
            ),
            settings_row(
                t,
                "Skip owner approval prompts",
                Some("Hard blocks (critical rm -rf, secret leaks, curl | bash) remain non-bypassable."),
                toggle(
                    t,
                    "guard-owner-off-sw",
                    "Skip owner approval",
                    g.owner_approval_off,
                    |st: &mut WatchmanState, _| {
                        let next = !st.agent_sec.guards.owner_approval_off;
                        st.toggle_guard_owner_approval_off_action(next);
                    },
                ),
            ),
            settings_row(
                t,
                "Repeat guard-block escalation limit",
                Some("Number of consecutive guard blocks before escalating to the Owner Console."),
                segmented_tray(
                    t,
                    [(2u32, "2"), (3, "3"), (5, "5"), (10, "10")]
                        .into_iter()
                        .map(|(n, lbl)| {
                            segment_button(t, format!("guard-rep-{n}"), lbl, s.agent_sec.guard_repeat_limit == n, move |st: &mut WatchmanState, _| {
                                st.set_guard_escalation_action(Some(n), None);
                            })
                        })
                        .collect(),
                ),
            ),
            settings_row(
                t,
                "Proxy revise-round cap",
                Some("Maximum automatic revise rounds a proxy runs before escalating to Owner."),
                segmented_tray(
                    t,
                    [(1u32, "1"), (2, "2"), (3, "3"), (5, "5")]
                        .into_iter()
                        .map(|(n, lbl)| {
                            segment_button(t, format!("guard-rev-{n}"), lbl, s.agent_sec.guard_max_revise == n, move |st: &mut WatchmanState, _| {
                                st.set_guard_escalation_action(None, Some(n));
                            })
                        })
                        .collect(),
                ),
            ),
            settings_row(
                t,
                "Bulk check policy & Arm once",
                Some("Arm once lets the next confirmable action pass without pausing, or switch all checks to Strict / Allow-Always."),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(button(
                        t,
                        "guard-arm-once-btn",
                        "Arm once",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::ZAP),
                        None,
                        Some("Let the next confirmable action pass once"),
                        |st: &mut WatchmanState| st.arm_guard_once_action(),
                    ))
                    .child(button(
                        t,
                        "guard-adopt-baseline-btn",
                        "Adopt Baseline",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::SHIELD),
                        None,
                        Some("POST /memory/guard/baseline/adopt for the active project"),
                        |st: &mut WatchmanState| st.adopt_guard_baseline_action(),
                    ))
                    .child(button(
                        t,
                        "guard-all-strict-btn",
                        "All Strict",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.set_all_guard_checks_action(false),
                    ))
                    .child(button(
                        t,
                        "guard-all-allow-btn",
                        "All Allow-Always",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.set_all_guard_checks_action(true),
                    )),
            ),
        ],
    );

    let q = s.agent_sec.guards_search.text.trim().to_lowercase();
    let filtered: Vec<_> = g
        .checks
        .iter()
        .filter(|c| {
            q.is_empty()
                || c.label.to_lowercase().contains(&q)
                || c.key.to_lowercase().contains(&q)
                || c.description.to_lowercase().contains(&q)
        })
        .collect();

    let search_bar = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            el().w(240.0).child(glass_input(
                t,
                kit,
                "guards-search-in",
                &s.agent_sec.guards_search,
                "Filter guard checks…",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.agent_sec.guards_search,
            )),
        )
        .child(badge(t, format!("{} checks", filtered.len()), t.accent));

    let check_rows: Vec<El> = if filtered.is_empty() {
        vec![settings_row(
            t,
            if g.online {
                "No matching guard checks"
            } else {
                "Connect inmem (:9180) to inspect live guard checks"
            },
            Some("GET /memory/enforcement"),
            badge(
                t,
                s.host.guard_summary.clone().unwrap_or_else(|| "Offline".into()),
                t.content_faint,
            ),
        )]
    } else {
        filtered
            .into_iter()
            .map(|c| {
                let k = c.key.clone();
                let k_view = c.key.clone();
                let is_viewed = s.agent_sec.guard_view_key.as_deref() == Some(c.key.as_str());
                let next_val = !c.always;
                let desc = if c.description.is_empty() {
                    if c.always {
                        "Allow-always (routed via Owner Console / proxy)"
                    } else {
                        "Strict (agent must stop and ask before running)"
                    }
                } else {
                    c.description.as_str()
                };
                settings_row(
                    t,
                    c.label.clone(),
                    Some(desc),
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(badge(
                            t,
                            if c.always { "Allow always" } else { "Strict" },
                            if c.always { t.sage } else { t.accent },
                        ))
                        .child(icon_button(
                            t,
                            format!("guard-view-{}", c.key),
                            &ic::EYE,
                            "Inspect guard check",
                            26.0,
                            is_viewed,
                            false,
                            move |st: &mut WatchmanState| {
                                st.agent_sec.guard_view_key =
                                    if st.agent_sec.guard_view_key.as_deref() == Some(k_view.as_str()) {
                                        None
                                    } else {
                                        Some(k_view.clone())
                                    };
                            },
                        ))
                        .child(toggle(
                            t,
                            format!("guard-chk-{}", c.key),
                            c.label.clone(),
                            c.always,
                            move |st: &mut WatchmanState, _| {
                                st.toggle_guard_check_action(k.clone(), next_val);
                            },
                        )),
                )
            })
            .collect()
    };

    let viewed_check = s
        .agent_sec
        .guard_view_key
        .as_deref()
        .and_then(|vk| g.checks.iter().find(|c| c.key == vk));

    let mut out = col()
        .key("guards-set-panel-checks")
        .w_full()
        .gap(14.0)
        .child(master_group.key("guards-master-group"))
        .child(search_bar.key("guards-search-bar"));

    if let Some(vc) = viewed_check {
        let effect = if vc.always {
            "The terminal won't ask. It still goes to the Owner Console: your proxy answers it for a project it watches, otherwise you do."
        } else {
            "The agent is blocked: it must stop and ask you before running it."
        };
        out = out.child(
            el().key("guard-view-panel").w_full().child(glass_card(
                t,
                col()
                    .w_full()
                    .padding(14.0)
                    .gap(8.0)
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .justify_between()
                            .gap(8.0)
                            .child(
                                row()
                                    .grow(1.0)
                                    .shrink()
                                    .min_w(0.0)
                                    .center_y()
                                    .gap(8.0)
                                    .child(text(vc.label.clone()).font(typo::title()).color(t.content).truncate())
                                    .child(badge(t, vc.key.clone(), t.accent)),
                            )
                            .child(icon_button(
                                t,
                                "guard-panel-close",
                                &ic::X,
                                "Close check view",
                                26.0,
                                false,
                                false,
                                |st: &mut WatchmanState| st.agent_sec.guard_view_key = None,
                            )),
                    )
                    .child(text(vc.description.clone()).font(typo::body()).color(t.content).w_full().wrap())
                    .child(text(effect).font(typo::small()).color(t.content_muted).w_full().wrap()),
            )),
        );
    }

    out.child(el().key("guards-checks-list").w_full().child(settings_group(t, Some("Pre-tool guard checks"), check_rows)))
}

const APPROVAL_GATE_OPTIONS: [(&str, &str); 7] = [
    ("*", "All non-security edit gates"),
    ("comment_gate", "Comment gate"),
    ("style_gate", "Style gate"),
    ("docs_gate", "Docs gate"),
    ("project_layout", "Layout gate"),
    ("commit_gate", "Commit gate"),
    ("new_project", "New project gate"),
];

fn approvals_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let cur_gate = {
        let raw = s.agent_sec.approval_gate_in.text.trim();
        if raw.is_empty() { "*" } else { raw }
    };
    let gate_label = APPROVAL_GATE_OPTIONS
        .iter()
        .find(|(id, _)| *id == cur_gate)
        .map(|(_, lbl)| *lbl)
        .unwrap_or("All non-security edit gates");
    let gate_opts: Vec<DropdownOption> = APPROVAL_GATE_OPTIONS
        .iter()
        .map(|(id, lbl)| DropdownOption::simple(*id, *lbl))
        .collect();

    let gate_dd = dropdown(
        "guard-app-gate-dd",
        t,
        kit,
        overlays,
        s.agent_sec.approval_gate_dd_open,
        Placement::BottomEnd,
        240.0,
        Some("Edit gate scope"),
        gate_label,
        Some(&ic::SHIELD),
        false,
        Some("Choose which non-security edit gate is remembered for this file/symbol"),
        &gate_opts,
        cur_gate,
        None,
        |st: &mut WatchmanState| {
            st.agent_sec.approval_gate_dd_open = !st.agent_sec.approval_gate_dd_open;
        },
        |st: &mut WatchmanState| st.agent_sec.approval_gate_dd_open = false,
        |st: &mut WatchmanState, val: String| {
            st.agent_sec.approval_gate_in = TextEdit::new(&val);
            st.agent_sec.approval_gate_dd_open = false;
        },
    );

    let cwd_str = s
        .current_project()
        .map(|p| p.path.clone())
        .unwrap_or_else(|| "No active project".into());

    let rows: Vec<El> = if s.agent_sec.guards.approvals.is_empty() {
        vec![settings_row(
            t,
            "No remembered file approvals in this project yet",
            Some("Approving an edit card or adding a path below saves it here (GET /memory/enforcement/approvals)."),
            badge(t, "0 entries", t.content_faint),
        )]
    } else {
        s.agent_sec
            .guards
            .approvals
            .iter()
            .map(|a| {
                let id_rm = a.id.clone();
                let gate_disp = if a.gate == "*" || a.gate.is_empty() {
                    "all edit gates"
                } else {
                    a.gate.as_str()
                };
                let sub = format!("symbol: {} · gate: {gate_disp}", a.symbol);
                settings_row(
                    t,
                    a.path.clone(),
                    Some(sub.as_str()),
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(badge(t, gate_disp, t.accent))
                        .child(button(
                            t,
                            format!("guard-app-rm-{}", a.id),
                            "Revoke",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            Some(&ic::TRASH2),
                            None,
                            None,
                            move |st: &mut WatchmanState| st.revoke_guard_approval_action(id_rm.clone()),
                        )),
                )
            })
            .collect()
    };

    let form = form_surface(
        t,
        Some("Remember project file approval (POST /memory/enforcement/approvals)"),
        col()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .child(
                text(format!("Active project: {cwd_str}"))
                    .font(typo::mono())
                    .color(t.content_faint)
                    .truncate(),
            )
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .gap(8.0)
                    .flex_wrap()
                    .child(
                        el().grow(1.0).shrink().min_w(200.0).child(glass_input(
                            t,
                            kit,
                            "guard-app-path",
                            &s.agent_sec.approval_path_in,
                            "File or prefix (e.g. src/features/chat/*)",
                            None,
                            |st: &mut WatchmanState| &mut st.agent_sec.approval_path_in,
                        )),
                    )
                    .child(
                        el().w(165.0).shrink_by(0.0).child(glass_input(
                            t,
                            kit,
                            "guard-app-sym",
                            &s.agent_sec.approval_symbol_in,
                            "Function / symbol (optional)",
                            None,
                            |st: &mut WatchmanState| &mut st.agent_sec.approval_symbol_in,
                        )),
                    )
                    .child(gate_dd)
                    .child(button(
                        t,
                        "guard-app-add-btn",
                        "Remember",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::PLUS),
                        None,
                        Some("Remember non-security edit approval for this path, symbol, and gate"),
                        |st: &mut WatchmanState| st.add_guard_approval_action(),
                    )),
            ),
    );

    let title_str = format!(
        "Remembered project file approvals ({})",
        s.agent_sec.guards.approvals.len()
    );
    col()
        .key("guards-set-panel-approvals")
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some(title_str.as_str()), rows))
        .child(form)
}

fn auditor_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let actions = settings_group(
        t,
        Some("Code Auditor & Secret Scanner"),
        vec![settings_row(
            t,
            "Audit actions",
            Some("Run commit secret scan or clear resolved findings for the active project."),
            row()
                .center_y()
                .gap(8.0)
                .child(badge(
                    t,
                    format!(
                        "{} findings",
                        s.agent_sec
                            .guards
                            .findings
                            .len()
                            .max(s.host.audit_findings_count)
                    ),
                    t.skill,
                ))
                .child(button(
                    t,
                    "audit-clear-btn",
                    "Clear Solved",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.run_host_action("audit_clear"),
                ))
                .child(button(
                    t,
                    "guard-secret-scan-btn",
                    "Secret Scan",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::SHIELD),
                    None,
                    Some("POST /memory/guard/commit-scan"),
                    |st: &mut WatchmanState| {
                        let cwd = st
                            .current_project()
                            .map(|p| p.path.clone())
                            .unwrap_or_default();
                        if let Some(h) = st.app_handle.clone() {
                            std::thread::spawn(move || {
                                let res = watchman_engine::run_commit_secret_scan(&cwd);
                                h.update(move |s, _| match res {
                                    Ok(_) => s.push_notice(
                                        watchman_kit::NoticeKind::Success,
                                        "Commit secret scan completed",
                                        None,
                                        Some("guards"),
                                    ),
                                    Err(e) => s.push_notice(
                                        watchman_kit::NoticeKind::Error,
                                        "Secret scan failed",
                                        Some(e),
                                        Some("guards"),
                                    ),
                                });
                            });
                        }
                    },
                )),
        )],
    );

    let findings_rows: Vec<El> = if s.agent_sec.guards.findings.is_empty() {
        vec![settings_row(
            t,
            "No open auditor findings",
            Some("GET /memory/audit/findings"),
            badge(t, "Clean", t.sage),
        )]
    } else {
        s.agent_sec
            .guards
            .findings
            .iter()
            .map(|f| {
                let fid = f.id.clone();
                let sub = format!("{} · {}", f.file, f.status);
                settings_row(
                    t,
                    f.message.clone(),
                    Some(sub.as_str()),
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(badge(t, f.severity.clone(), t.danger))
                        .child(button(
                            t,
                            format!("audit-dis-{}", f.id),
                            "Dismiss",
                            ButtonKind::Ghost,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.dismiss_audit_finding_action(fid.clone());
                            },
                        )),
                )
            })
            .collect()
    };

    col()
        .key("guards-set-panel-auditor")
        .w_full()
        .gap(16.0)
        .child(actions)
        .child(settings_group(t, Some("Audit findings"), findings_rows))
}
