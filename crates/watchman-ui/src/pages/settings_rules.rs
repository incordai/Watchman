//! Exact 1:1 port of `D:\Projects\watchman\src\features\memory\ui\RulesPage.tsx`.
//! - Zero text overflow: every rule shows clean Heading (`ruleHeading`) + truncated 1-line body
//!   preview + Delivery badge (`Always` / `Pinned` / `When relevant`) + **Eye View icon** +
//!   **Edit** + **Remove** (`DELETE /memory/rules`).
//! - Clicking **View (Eye)** or the rule title opens the full wrapped **Rule View / Edit Panel**
//!   with full rule body, delivery sentence, inline **Edit** (`PATCH /memory/rules` with `[always]`
//!   + all 16 `RULE_ACTIONS` trigger chips), and **Remove**!
//! - 3 compact left-aligned icon tabs: `Active`, `Add`, `Test`.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{RULE_ACTIONS, RuleFullRecord, rule_body_text, rule_heading_parts};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, form_surface, glass_card, glass_input,
    icon_button, segment_button, segmented_tray, settings_group, settings_row, settings_tabs,
    toggle, wrap_row,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{RulesSettingsTab, WatchmanState};

const RULES_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "active",
        label: "Active",
        icon: &ic::FILE_TEXT,
        description: Some("Working rules delivered to every agent at session and turn start."),
    },
    SettingsTabDef {
        id: "add",
        label: "Add",
        icon: &ic::PLUS,
        description: Some("Create a new working rule stored in inmem /memory/rules."),
    },
    SettingsTabDef {
        id: "test",
        label: "Test",
        icon: &ic::SEARCH,
        description: Some("Test which rules inmem selects for a given action and prompt."),
    },
];

fn action_label(key: &str) -> &'static str {
    RULE_ACTIONS
        .iter()
        .find(|(k, _)| *k == key)
        .map(|(_, l)| *l)
        .unwrap_or("Action")
}

fn delivery_sentence(always: bool, actions: &[String]) -> String {
    if always {
        "Sent on every turn and with every action.".into()
    } else if !actions.is_empty() {
        let names: Vec<&str> = actions.iter().map(|a| action_label(a)).collect();
        format!(
            "Sent when {} is attempted, and whenever relevant to the task.",
            names.join(", ")
        )
    } else {
        "Sent whenever it is relevant to the task.".into()
    }
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let tab = s.agent_sec.rules_tab;
    let active_id = match tab {
        RulesSettingsTab::Active => "active",
        RulesSettingsTab::Add => "add",
        RulesSettingsTab::Test => "test",
    };

    let tab_row = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(settings_tabs(
            t,
            "rules-set",
            &RULES_TABS,
            active_id,
            |st: &mut WatchmanState, id| {
                st.agent_sec.rules_tab = match id {
                    "add" => RulesSettingsTab::Add,
                    "test" => RulesSettingsTab::Test,
                    _ => RulesSettingsTab::Active,
                };
            },
        ))
        .child(button(
            t,
            "rules-refresh-btn",
            "Refresh",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::REFRESH_CW),
            None,
            Some("Reload working rules from inmem GET /memory/rules/manage"),
            |st: &mut WatchmanState| st.refresh_rules_settings(),
        ));

    let body = match tab {
        RulesSettingsTab::Active => active_tab(s, t, kit),
        RulesSettingsTab::Add => add_tab(s, t, kit),
        RulesSettingsTab::Test => test_tab(s, t, kit),
    };

    col()
        .key("settings-rules-page")
        .w_full()
        .gap(14.0)
        .child(tab_row)
        .child(body)
}

fn action_chips_grid(
    t: &WatchmanTheme,
    prefix: &'static str,
    selected: &[String],
    for_edit: bool,
) -> El {
    let mut r = wrap_row(6.0);
    for (key, label) in RULE_ACTIONS {
        let on = selected.iter().any(|k| k == key);
        let k_owned = key.to_string();
        r = r.child(button(
            t,
            format!("{prefix}-{key}"),
            label,
            if on {
                ButtonKind::Primary
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Xs,
            None,
            None,
            None,
            move |st: &mut WatchmanState| {
                if for_edit {
                    st.toggle_rule_edit_action(&k_owned);
                } else {
                    st.toggle_rule_add_action(&k_owned);
                }
            },
        ));
    }
    r
}

fn rule_detail_panel(s: &WatchmanState, rule: &RuleFullRecord, t: &WatchmanTheme, kit: &Kit) -> El {
    let (num, title) = rule_heading_parts(&rule.text);
    let body_txt = rule_body_text(&rule.text);
    let delivery_lbl = if rule.always {
        "Always"
    } else if !rule.actions.is_empty() {
        "Pinned"
    } else {
        "When relevant"
    };
    let id_edit = rule.id.clone();
    let id_del = rule.id.clone();

    let header = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(
            row()
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .center_y()
                .gap(8.0)
                .child(badge(t, num, t.accent))
                .child(
                    text(if title.is_empty() { "Rule".into() } else { title })
                        .font(typo::title())
                        .color(t.content)
                        .min_w(0.0)
                        .shrink()
                        .truncate(),
                ),
        )
        .child(icon_button(
            t,
            "rule-panel-close-btn",
            &ic::X,
            "Close rule view",
            28.0,
            false,
            false,
            |st: &mut WatchmanState| st.close_rule_view_action(),
        ));

    if s.agent_sec.rule_editing {
        let edit_body = col()
            .key("rule-panel-edit-body")
            .w_full()
            .padding(14.0)
            .gap(12.0)
            .child(header)
            .child(glass_input(
                t,
                kit,
                "rule-edit-draft-in",
                &s.agent_sec.rule_edit_draft,
                "Edit working rule text…",
                None,
                |st: &mut WatchmanState| &mut st.agent_sec.rule_edit_draft,
            ))
            .child(settings_row(
                t,
                "Always deliver on every turn",
                Some("On: attaches [always]. Off: delivered when relevant or when pinned actions fire."),
                toggle(
                    t,
                    "rule-edit-always-sw",
                    "Always",
                    s.agent_sec.rule_edit_always,
                    |st: &mut WatchmanState, _| {
                        st.agent_sec.rule_edit_always = !st.agent_sec.rule_edit_always;
                    },
                ),
            ))
            .child(
                text("Pin to specific guarded actions (optional):")
                    .font(typo::small())
                    .color(t.content_muted),
            )
            .child(action_chips_grid(
                t,
                "rule-ed-act",
                &s.agent_sec.rule_edit_actions,
                true,
            ))
            .child(
                row()
                    .w_full()
                    .justify_end()
                    .gap(8.0)
                    .child(button(
                        t,
                        "rule-edit-cancel-btn",
                        "Cancel",
                        ButtonKind::Ghost,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.agent_sec.rule_editing = false,
                    ))
                    .child(button(
                        t,
                        "rule-edit-save-btn",
                        "Save",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::CHECK),
                        None,
                        Some("PATCH /memory/rules"),
                        |st: &mut WatchmanState| st.save_rule_edit_action(),
                    )),
            );
        return el().key("rule-view-panel").w_full().child(glass_card(t, edit_body));
    }

    let read_body = col()
        .key("rule-panel-read-body")
        .w_full()
        .padding(14.0)
        .gap(12.0)
        .child(header)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(10.0)
                .child(
                    row()
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .center_y()
                        .gap(8.0)
                        .child(badge(t, delivery_lbl, if rule.always { t.accent } else { t.sage }))
                        .child(
                            text(delivery_sentence(rule.always, &rule.actions))
                                .font(typo::small())
                                .color(t.content_muted)
                                .min_w(0.0)
                                .shrink()
                                .wrap(),
                        ),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(button(
                            t,
                            "rule-panel-edit-btn",
                            "Edit",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::PEN_LINE),
                            None,
                            None,
                            move |st: &mut WatchmanState| st.start_rule_edit_action(id_edit.clone()),
                        ))
                        .child(button(
                            t,
                            "rule-panel-remove-btn",
                            "Remove",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            Some(&ic::TRASH2),
                            None,
                            Some("DELETE /memory/rules"),
                            move |st: &mut WatchmanState| st.delete_rule_action(id_del.clone()),
                        )),
                ),
        )
        .child(
            el().w_full()
                .padding(12.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.tray_bg)
                .border(t.hair, t.stroke)
                .child(
                    text(body_txt)
                        .font(typo::body())
                        .color(t.content)
                        .w_full()
                        .wrap(),
                ),
        );

    el().key("rule-view-panel").w_full().child(glass_card(t, read_body))
}

fn active_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let q = s.agent_sec.rules_search.text.trim().to_lowercase();
    let filtered: Vec<&RuleFullRecord> = s
        .agent_sec
        .rules_list
        .iter()
        .filter(|r| q.is_empty() || r.text.to_lowercase().contains(&q))
        .collect();

    let count = filtered
        .len()
        .max(if q.is_empty() { s.host.rules_count } else { 0 });

    let search_bar = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(el().w(260.0).child(glass_input(
            t,
            kit,
            "rules-search-in",
            &s.agent_sec.rules_search,
            "Filter rules…",
            Some(&ic::SEARCH),
            |st: &mut WatchmanState| &mut st.agent_sec.rules_search,
        )))
        .child(badge(
            t,
            if count == 1 {
                "1 rule".into()
            } else {
                format!("{count} rules")
            },
            t.accent,
        ));

    let viewed_rule = s
        .agent_sec
        .rule_view_id
        .as_deref()
        .and_then(|vid| s.agent_sec.rules_list.iter().find(|r| r.id == vid));

    let rows: Vec<El> = if filtered.is_empty() {
        vec![settings_row(
            t,
            "No working rules loaded yet",
            Some("Polled from inmem GET /memory/rules/manage. Add a rule below or under the Add tab."),
            badge(t, "Empty", t.content_faint),
        )]
    } else {
        filtered
            .into_iter()
            .map(|r| {
                let (num, title) = rule_heading_parts(&r.text);
                let body_preview = rule_body_text(&r.text);
                let is_viewed = s.agent_sec.rule_view_id.as_deref() == Some(r.id.as_str());
                let delivery = if r.always {
                    "Always"
                } else if !r.actions.is_empty() {
                    "Pinned"
                } else {
                    "When relevant"
                };
                let id_view1 = r.id.clone();
                let id_view2 = r.id.clone();
                let id_edit = r.id.clone();
                let id_del = r.id.clone();

                let mut info_col = col()
                    .grow(1.0)
                    .shrink()
                    .min_w(0.0)
                    .gap(3.0)
                    .child(
                        row()
                            .w_full()
                            .min_w(0.0)
                            .center_y()
                            .gap(6.0)
                            .on_press(move |st: &mut WatchmanState| {
                                st.open_rule_view_action(id_view1.clone());
                            })
                            .child(badge(t, num, t.content_muted))
                            .child(
                                text(if title.is_empty() { "Rule".into() } else { title })
                                    .font(typo::body_medium())
                                    .color(t.content)
                                    .min_w(0.0)
                                    .shrink()
                                    .truncate(),
                            ),
                    )
                    .child(
                        text(body_preview)
                            .font(typo::small())
                            .color(t.content_muted)
                            .w_full()
                            .min_w(0.0)
                            .truncate(),
                    );
                if !r.actions.is_empty() {
                    let on_str = format!(
                        "On: {}",
                        r.actions.iter().map(|a| action_label(a)).collect::<Vec<_>>().join(", ")
                    );
                    info_col = info_col.child(
                        text(on_str)
                            .font(typo::badge())
                            .color(t.content_faint)
                            .w_full()
                            .min_w(0.0)
                            .truncate(),
                    );
                }

                let mut r_row = row()
                    .key(format!("rule-row-{}", r.id))
                    .w_full()
                    .min_w(0.0)
                    .px(14.0)
                    .py(10.0)
                    .center_y()
                    .gap(12.0)
                    .child(info_col)
                    .child(
                        row()
                            .shrink_by(0.0)
                            .center_y()
                            .gap(6.0)
                            .child(badge(
                                t,
                                delivery,
                                if r.always { t.accent } else { t.sage },
                            ))
                            .child(icon_button(
                                t,
                                format!("rule-view-{}", r.id),
                                &ic::EYE,
                                "View rule",
                                28.0,
                                is_viewed,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.open_rule_view_action(id_view2.clone());
                                },
                            ))
                            .child(button(
                                t,
                                format!("rule-edit-{}", r.id),
                                "Edit",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::PEN_LINE),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.start_rule_edit_action(id_edit.clone());
                                },
                            ))
                            .child(button(
                                t,
                                format!("rule-del-{}", r.id),
                                "Remove",
                                ButtonKind::Danger,
                                ButtonSize::Xs,
                                Some(&ic::TRASH2),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.delete_rule_action(id_del.clone());
                                },
                            )),
                    );
                if is_viewed {
                    r_row = r_row.fill(t.selection_subtle);
                }
                r_row
            })
            .collect()
    };

    let quick_add = form_surface(
        t,
        Some("Quick add rule (POST /memory/rules)"),
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(el().w(190.0).child(glass_input(
                t,
                kit,
                "rule-title-in",
                &s.host.rule_title_input,
                "Rule heading",
                None,
                |st: &mut WatchmanState| &mut st.host.rule_title_input,
            )))
            .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(
                t,
                kit,
                "rule-body-in",
                &s.host.rule_body_input,
                "Working rule text…",
                None,
                |st: &mut WatchmanState| &mut st.host.rule_body_input,
            )))
            .child(button(
                t,
                "rule-save-btn",
                "Add Rule",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                None,
                |st: &mut WatchmanState| st.add_rule_full_action(),
            )),
    );

    let mut out = col()
        .key("rules-set-panel-active")
        .w_full()
        .gap(14.0)
        .child(search_bar.key("rules-search-bar"));
    if let Some(vr) = viewed_rule {
        out = out.child(rule_detail_panel(s, vr, t, kit));
    }
    out.child(el().key("rules-active-list").w_full().child(settings_group(t, Some("Working rules"), rows)))
        .child(el().key("rules-quick-add").w_full().child(quick_add))
        .child(
            text("Rules live in the Incord engine and every agent's hooks read them live, so saved changes apply on the next turn with no restart.")
                .key("rules-footer-note")
                .font(typo::small())
                .color(t.content_muted)
                .w_full()
                .wrap(),
        )
}

fn add_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    col()
        .key("rules-set-panel-add")
        .w_full()
        .child(form_surface(
            t,
            Some("Create working rule (POST /memory/rules)"),
            col()
                .w_full()
                .gap(12.0)
                .child(glass_input(
                    t,
                    kit,
                    "rule-add-title-in",
                    &s.host.rule_title_input,
                    "Heading (e.g. GLOBAL RULE 22 — Write a test for every bug fix)",
                    None,
                    |st: &mut WatchmanState| &mut st.host.rule_title_input,
                ))
                .child(glass_input(
                    t,
                    kit,
                    "rule-add-body-in",
                    &s.host.rule_body_input,
                    "Detailed rule guidance delivered to every coding agent…",
                    None,
                    |st: &mut WatchmanState| &mut st.host.rule_body_input,
                ))
                .child(settings_row(
                    t,
                    "Always deliver on every turn",
                    Some("On: attaches [always] so every agent turn receives it. Off: delivered when relevant or when pinned actions fire."),
                    toggle(
                        t,
                        "rule-always-sw",
                        "Always deliver",
                        s.agent_sec.rule_always,
                        |st: &mut WatchmanState, _| {
                            st.agent_sec.rule_always = !st.agent_sec.rule_always;
                        },
                    ),
                ))
                .child(
                    text("Pin to specific guarded actions (optional):")
                        .font(typo::small())
                        .color(t.content_muted),
                )
                .child(action_chips_grid(
                    t,
                    "rule-add-act",
                    &s.agent_sec.rule_add_actions,
                    false,
                ))
                .child(row().w_full().justify_end().child(button(
                    t,
                    "rule-add-submit-btn",
                    "Add Rule",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::PLUS),
                    None,
                    None,
                    |st: &mut WatchmanState| st.add_rule_full_action(),
                ))),
        ))
}

fn test_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let form = form_surface(
        t,
        Some("Simulate rule selection (GET /memory/rules/for)"),
        col()
            .w_full()
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .child(segmented_tray(
                        t,
                        [
                            ("git_commit", "Git commit"),
                            ("git_push", "Git push"),
                            ("file_delete", "Delete files"),
                            ("deploy", "Deploy"),
                        ]
                        .into_iter()
                        .map(|(v, lbl)| {
                            segment_button(
                                t,
                                format!("rule-test-act-{v}"),
                                lbl,
                                s.agent_sec.rule_test_action == v,
                                move |st: &mut WatchmanState, _| {
                                    st.agent_sec.rule_test_action = v.into();
                                },
                            )
                        })
                        .collect(),
                    )),
            )
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "rule-test-query-in",
                        &s.agent_sec.rule_test_query,
                        "Describe the task or command to test…",
                        None,
                        |st: &mut WatchmanState| &mut st.agent_sec.rule_test_query,
                    )))
                    .child(button(
                        t,
                        "rule-test-run-btn",
                        "Test Rules",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::SEARCH),
                        None,
                        None,
                        |st: &mut WatchmanState| st.test_rules_query_action(),
                    )),
            ),
    );

    let result_rows: Vec<El> = if s.agent_sec.rule_test_results.is_empty() {
        vec![settings_row(
            t,
            "No test results yet",
            Some("Pick an action and click Test Rules to query inmem's live rule matcher."),
            badge(t, "Ready", t.content_faint),
        )]
    } else {
        s.agent_sec
            .rule_test_results
            .iter()
            .enumerate()
            .map(|(i, line)| {
                row()
                    .w_full()
                    .min_w(0.0)
                    .px(14.0)
                    .py(10.0)
                    .center_y()
                    .gap(10.0)
                    .child(badge(t, format!("#{}", i + 1), t.accent))
                    .child(
                        text(line.clone())
                            .font(typo::body())
                            .color(t.content)
                            .grow(1.0)
                            .min_w(0.0)
                            .wrap(),
                    )
            })
            .collect()
    };

    col()
        .key("rules-set-panel-test")
        .w_full()
        .gap(16.0)
        .child(form)
        .child(settings_group(t, Some("Matched rules"), result_rows))
        .child(
            text("Shows the exact working rules injected into an agent turn for this action & query.")
                .font(typo::small())
                .color(t.content_muted)
                .w_full()
                .wrap(),
        )
}
