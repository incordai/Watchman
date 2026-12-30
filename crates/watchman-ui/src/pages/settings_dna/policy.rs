//! Settings › DNA › Company (Coming soon) & Policy (`DnaPrivacyPanel.tsx` 1:1 port).
//! Manages `dna_access_grants` (Data Protection Protocol) and live `dna_audit_log` in `dna.redb`.

#![forbid(unsafe_code)]

use rune::{El, TextEdit, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{GRANTABLE_DNA_TABLES, QUICK_DNA_GRANTEES};
use watchman_icons as ic;
// Use dropdowns, multi-toggle dropdowns, toggles, and compact settings rows in DNA Policy.
// Import ToggleDropdownSpec for Allowed DNA Tables multi-toggle dropdown.
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, ToggleDropdownOption, ToggleDropdownSpec, badge,
    button, dropdown, form_surface, glass_card, glass_divider, glass_icon, glass_input,
    icon_button, multi_toggle_dropdown, segment_button, segmented_tray, settings_group,
    settings_row, toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

/// Renders live Workspace Projects & Brand/Outreach DNA in Settings › DNA › Company
/// (replaces the old static "Coming soon" placeholder so every DNA tab reflects live state).
/// Topic: dna page wiring
pub fn company_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut proj_col = col().w_full().gap(8.0);
    if s.engine.projects.is_empty() {
        proj_col = proj_col.child(
            text("No projects registered yet. Add a project in the workspace rail to track its memory and promote it in Outreach DNA.")
                .font(typo::small())
                .color(t.content_faint)
                .wrap(),
        );
    } else {
        let mut list = col().w_full();
        for (idx, proj) in s.engine.projects.iter().enumerate() {
            if idx > 0 {
                list = list.child(glass_divider(t));
            }
            let p_path = proj.path.clone();
            let promoted = s.dna.outreach_target_projects.is_empty()
                || s.dna
                    .outreach_target_projects
                    .iter()
                    .any(|sel| sel.eq_ignore_ascii_case(&p_path) || sel.eq_ignore_ascii_case(&proj.name));
            list = list.child(
                row()
                    .key(format!("dna-comp-proj-{idx}"))
                    .w_full()
                    .px(12.0)
                    .py(8.0)
                    .center_y()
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
                                    .child(glass_icon(t, &ic::FOLDER, 14.0, t.accent))
                                    .child(
                                        text(proj.name.clone())
                                            .font(typo::body_medium())
                                            .color(t.content),
                                    )
                                    .child(badge(
                                        t,
                                        if promoted { "Outreach Active" } else { "Internal Only" },
                                        if promoted { t.sage } else { t.content_muted },
                                    )),
                            )
                            .child(
                                text(proj.path.clone())
                                    .font(typo::mono())
                                    .color(t.content_faint)
                                    .truncate(),
                            ),
                    )
                    .child(button(
                        t,
                        format!("dna-comp-toggle-{idx}"),
                        if promoted { "Target" } else { "Promote" },
                        if promoted {
                            ButtonKind::Secondary
                        } else {
                            ButtonKind::Ghost
                        },
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Toggle whether Uma promotes this project in Outreach & Leads"),
                        move |st: &mut WatchmanState| {
                            st.toggle_outreach_target_project_action(p_path.clone());
                        },
                    )),
            );
        }
        proj_col = proj_col.child(glass_card(t, list));
    }

    let work_fields: Vec<&watchman_engine::DnaIdentityRecord> = s
        .dna
        .snapshot
        .dna_identity
        .iter()
        .filter(|f| {
            let g = f.group.to_ascii_lowercase();
            matches!(g.as_str(), "work" | "plans" | "profile") && !f.value.trim().is_empty()
        })
        .take(8)
        .collect();
    let mut brand_col = col().w_full().gap(6.0);
    if work_fields.is_empty() {
        brand_col = brand_col.child(
            text("Run Observer or edit your Identity › Work & Plans fields to populate your live founder/company context.")
                .font(typo::small())
                .color(t.content_faint)
                .wrap(),
        );
    } else {
        for f in work_fields {
            brand_col = brand_col.child(
                row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(badge(t, f.field_id.clone(), t.accent))
                    .child(
                        text(f.value.clone())
                            .font(typo::small())
                            .color(t.content_secondary)
                            .wrap(),
                    ),
            );
        }
    }

    col()
        .key("dna-panel-company")
        .w_full()
        .gap(16.0)
        .child(form_surface(
            t,
            Some(&format!(
                "Active Workspace Projects & Outreach Scope ({})",
                s.engine.projects.len()
            )),
            col()
                .w_full()
                .gap(10.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            text("Uma automatically shares live project memory and outreach targeting for every active project below.")
                                .font(typo::small())
                                .color(t.content_muted)
                                .wrap(),
                        )
                        .child(button(
                            t,
                            "dna-comp-open-outreach",
                            "Open Outreach & Leads",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::SPARKLES),
                            None,
                            None,
                            |st: &mut WatchmanState| {
                                st.dna.top_tab = crate::state::dna::DnaTopTab::Agent;
                                st.dna.agent_sub_tab =
                                    crate::state::dna::DnaAgentSubTab::Outreach;
                            },
                        )),
                )
                .child(proj_col),
        ))
        .child(form_surface(
            t,
            Some("Founder & Company Operating Context (Live dna.redb)"),
            brand_col,
        ))
}

/// Renders Settings › DNA › Policy using compact dropdowns, toggle switches, and tooltips.
/// Topic: dna policy ui
pub fn policy_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let preset_opts: Vec<DropdownOption> = QUICK_DNA_GRANTEES
        .iter()
        .map(|p| DropdownOption::simple(*p, *p))
        .collect();
    let cur_grantee = s.dna.grant_grantee.text.trim();
    let preset_dd = dropdown(
        "dna-policy-preset-dd",
        t,
        kit,
        overlays,
        s.dna.policy_preset_dd_open,
        Placement::BottomEnd,
        280.0,
        Some("Quick Grantee Presets"),
        if cur_grantee.is_empty() {
            "Choose preset"
        } else {
            cur_grantee
        },
        Some(&ic::SHIELD),
        false,
        Some("Pick a common agent grantee identifier or enter a custom id below"),
        &preset_opts,
        cur_grantee,
        None,
        |st: &mut WatchmanState| {
            let next = !st.dna.policy_preset_dd_open;
            st.dna.close_dropdowns();
            st.dna.policy_preset_dd_open = next;
        },
        |st: &mut WatchmanState| st.dna.policy_preset_dd_open = false,
        |st: &mut WatchmanState, id| st.dna.grant_grantee = TextEdit::new(&id),
    );

    let table_opts: Vec<ToggleDropdownOption> = GRANTABLE_DNA_TABLES
        .iter()
        .map(|(tid, tlbl)| {
            let checked = s.dna.grant_allowed_tables.iter().any(|x| x == tid);
            ToggleDropdownOption::new(*tid, *tlbl, checked)
        })
        .collect();
    let tables_label = match s.dna.grant_allowed_tables.len() {
        0 => "None selected".to_string(),
        1 => GRANTABLE_DNA_TABLES
            .iter()
            .find(|(tid, _)| *tid == s.dna.grant_allowed_tables[0])
            .map(|(_, lbl)| (*lbl).to_string())
            .unwrap_or_else(|| "1 table".into()),
        n => format!("{n} tables allowed"),
    };
    // Pass structured ToggleDropdownSpec for Allowed DNA Tables picker.
    let tables_dd = multi_toggle_dropdown(
        t,
        kit,
        overlays,
        ToggleDropdownSpec {
            key: "dna-policy-tables-dd",
            open: s.dna.policy_tables_dd_open,
            placement: Placement::BottomEnd,
            width: 260.0,
            header: Some("Allowed DNA Tables"),
            trigger_label: tables_label,
            leading_icon: Some(&ic::DATABASE),
            tooltip: Some("Toggle which DNA redb tables this agent is permitted to read"),
            options: &table_opts,
        },
        |st: &mut WatchmanState| {
            let next = !st.dna.policy_tables_dd_open;
            st.dna.close_dropdowns();
            st.dna.policy_tables_dd_open = next;
        },
        |st: &mut WatchmanState| st.dna.policy_tables_dd_open = false,
        |st: &mut WatchmanState, tid| {
            if let Some((static_id, _)) = GRANTABLE_DNA_TABLES.iter().find(|(id, _)| *id == tid) {
                st.toggle_grant_table(static_id);
            }
        },
    );

    let grant_form = settings_group(
        t,
        None,
        vec![
            settings_row(
                t,
                "Grantee",
                Some("Select a preset or type a custom agent grantee id, plus max rows returned per query."),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(preset_dd)
                    .child(el().w(180.0).child(glass_input(
                        t,
                        kit,
                        "dna-grant-grantee-in",
                        &s.dna.grant_grantee,
                        "Custom grantee id…",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.grant_grantee,
                    )))
                    .child(el().w(72.0).child(glass_input(
                        t,
                        kit,
                        "dna-grant-maxrows-in",
                        &s.dna.grant_max_rows,
                        "8 rows",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.grant_max_rows,
                    ))),
            ),
            settings_row(
                t,
                "Allowed Tables",
                Some("Toggle which DNA tables and scopes this grantee may read."),
                tables_dd,
            ),
            settings_row(
                t,
                "Denied Fields",
                Some("Comma-separated sensitive fields stripped before data leaves Inmem."),
                el().w(340.0).child(glass_input(
                    t,
                    kit,
                    "dna-grant-denied-in",
                    &s.dna.grant_denied_fields,
                    "channels.phone, channels.email…",
                    Some(&ic::LOCK),
                    |st: &mut WatchmanState| &mut st.dna.grant_denied_fields,
                )),
            ),
            settings_row(
                t,
                "Owner Approval",
                Some("Require explicit owner approval before this agent can expand its granted scope."),
                row()
                    .center_y()
                    .gap(10.0)
                    .child(toggle(
                        t,
                        "dna-grant-approval-cb",
                        "Require approval",
                        s.dna.grant_require_approval,
                        |st: &mut WatchmanState, _| {
                            st.dna.grant_require_approval = !st.dna.grant_require_approval;
                        },
                    ))
                    .child(button(
                        t,
                        "dna-grant-save-btn",
                        "Save Grant",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::SAVE),
                        None,
                        Some("Save Data Protection Protocol grant into dna.redb"),
                        |st: &mut WatchmanState| st.save_dna_grant_action(),
                    )),
            ),
        ],
    );

    // 2. Active Grants list
    let grants_body = if s.dna.grants.is_empty() {
        text("No grants configured yet in dna.redb. All agent reads are denied by default until granted.")
            .font(typo::small())
            .color(t.content_faint)
    } else {
        let mut glist = col().w_full();
        for (idx, g) in s.dna.grants.iter().enumerate() {
            if idx > 0 {
                glist = glist.child(glass_divider(t));
            }
            let g_edit = g.clone();
            let g_rev = g.grantee.clone();
            glist = glist.child(
                row()
                    .key(format!("dna-grant-row-{}", g.grantee))
                    .w_full()
                    .px(12.0)
                    .py(8.0)
                    .center_y()
                    .justify_between()
                    .gap(10.0)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(3.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(6.0)
                                    .child(
                                        text(g.grantee.clone())
                                            .font(typo::mono())
                                            .color(t.content),
                                    )
                                    .child(badge(
                                        t,
                                        format!("max {} rows", g.max_rows_per_query),
                                        t.content_muted,
                                    )),
                            )
                            .child(
                                text(format!("Tables: {}", g.allowed_tables.join(", ")))
                                    .font(typo::small())
                                    .color(t.sage)
                                    .wrap(),
                            )
                            .children((!g.denied_fields.is_empty()).then(|| {
                                text(format!("Redacted: {}", g.denied_fields.join(", ")))
                                    .font(typo::badge())
                                    .color(t.content_faint)
                                    .wrap()
                            })),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(button(
                                t,
                                format!("dna-grant-edit-{}", g.grantee),
                                "Edit",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.dna.grant_grantee = TextEdit::new(&g_edit.grantee);
                                    st.dna.grant_allowed_tables = g_edit.allowed_tables.clone();
                                    st.dna.grant_denied_fields =
                                        TextEdit::new(g_edit.denied_fields.join(", "));
                                    st.dna.grant_max_rows =
                                        TextEdit::new(g_edit.max_rows_per_query.to_string());
                                    st.dna.grant_require_approval =
                                        g_edit.require_owner_approval_to_expand;
                                },
                            ))
                            .child(icon_button(
                                t,
                                format!("dna-grant-rev-{}", g.grantee),
                                &ic::TRASH2,
                                "Revoke grant",
                                24.0,
                                false,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.revoke_dna_grant_action(g_rev.clone());
                                },
                            )),
                    ),
            );
        }
        glass_card(t, glist)
    };

    // 3. Live DNA Access Audit Log
    let audit_header = row()
        .w_full()
        .center_y()
        .justify_between()
        .child(
            text("Every allowed or denied agent read from dna.redb is logged below.")
                .font(typo::small())
                .color(t.content_muted),
        )
        .child(segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "dna-audit-all",
                    "All",
                    s.dna.audit_filter == "all",
                    |st: &mut WatchmanState, _| st.dna.audit_filter = "all".into(),
                ),
                segment_button(
                    t,
                    "dna-audit-allowed",
                    "Allowed",
                    s.dna.audit_filter == "allowed",
                    |st: &mut WatchmanState, _| st.dna.audit_filter = "allowed".into(),
                ),
                segment_button(
                    t,
                    "dna-audit-denied",
                    "Denied",
                    s.dna.audit_filter == "denied",
                    |st: &mut WatchmanState, _| st.dna.audit_filter = "denied".into(),
                ),
            ],
        ));

    let visible_audit: Vec<_> = s
        .dna
        .audit
        .iter()
        .filter(|e| match s.dna.audit_filter.as_str() {
            "allowed" => e.denied_reason.is_none(),
            "denied" => e.denied_reason.is_some(),
            _ => true,
        })
        .collect();

    let audit_list = if visible_audit.is_empty() {
        text("No audit events recorded yet.")
            .font(typo::small())
            .color(t.content_faint)
    } else {
        let mut alist = col().w_full();
        for (idx, ev) in visible_audit.iter().take(40).enumerate() {
            if idx > 0 {
                alist = alist.child(glass_divider(t));
            }
            let denied = ev.denied_reason.is_some();
            alist = alist.child(
                row()
                    .key(format!("dna-audit-{}", ev.id))
                    .w_full()
                    .px(12.0)
                    .py(7.0)
                    .center_y()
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
                                    .child(badge(
                                        t,
                                        if denied {
                                            "Denied".into()
                                        } else {
                                            format!("Allowed ({})", ev.row_ids_returned.len())
                                        },
                                        if denied { t.danger } else { t.sage },
                                    ))
                                    .child(text(ev.grantee.clone()).font(typo::mono()).color(t.content))
                                    .child(
                                        text(ev.tables_touched.join(", "))
                                            .font(typo::badge())
                                            .color(t.content_muted),
                                    ),
                            )
                            .child(
                                text(ev.denied_reason.clone().unwrap_or_else(|| ev.query.clone()))
                                    .font(typo::small())
                                    .color(if denied {
                                        t.danger
                                    } else {
                                        t.content_secondary
                                    })
                                    .wrap(),
                            ),
                    )
                    .child(text(ev.ts.clone()).font(typo::badge()).color(t.content_faint)),
            );
        }
        glass_card(t, alist)
    };

    col()
        .key("dna-panel-policy")
        .w_full()
        .gap(16.0)
        .child(form_surface(
            t,
            Some("Add or Update Agent DNA Access Grant"),
            grant_form,
        ))
        .child(form_surface(
            t,
            Some(&format!("Active Grants ({})", s.dna.grants.len())),
            grants_body,
        ))
        .child(form_surface(
            t,
            Some("DNA Access Audit Log"),
            col().w_full().gap(10.0).child(audit_header).child(audit_list),
        ))
}
