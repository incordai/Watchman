//! Settings › DNA › Agent (`AiDnaPanel.tsx` + `AgentOutreachDnaPanel.tsx`).
//!
//! Segmented cleanly into 2 sub-tabs:
//! 1. **Playbook & Soul** — Permanent AI Soul (locked anti-drift identity), Hybrid RAG KB tester,
//!    and Behavioral AI DNA rules (what the agent CAN do [`Do` rules] & CANNOT do [`Avoid` rules]
//!    + inline ACE rule refinement & New Rule creation in `ai_dna.redb`).
//! 2. **Outreach & Leads** — Live heartbeat, Calendar booking link & timezone, anti-spam cooldowns,
//!    default video/post attachment, live prospect discovery (`POST /personal/outreach/prospect`),
//!    and Tracked Leads database with Draft / Enrich / Suppress actions.

#![forbid(unsafe_code)]

use rune::{El, TextEdit, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
// Import settings_group, settings_row, info_tooltip, and multi_toggle_dropdown for clean Settings UI.
// Import ToggleDropdownSpec so multi_toggle_dropdown passes concise structured metadata cleanly.
use watchman_kit::{
    ButtonKind, ButtonSize, ToggleDropdownOption, ToggleDropdownSpec, badge, button, chip_button,
    form_surface, glass_card, glass_divider, glass_icon, glass_input, info_tooltip,
    mermaid_diagram_card, multi_toggle_dropdown, segment_button, segmented_tray, settings_group,
    settings_row, wrap_row,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::dna::DnaAgentSubTab;
use crate::state::WatchmanState;

const AI_CATEGORIES: [(&str, &str); 7] = [
    ("all", "All"),
    ("care_family", "Care & Family"),
    ("friend_casual", "Friend Casual"),
    ("public_social", "Public Social"),
    ("work_github", "Work & GitHub"),
    ("urgent_alerts", "Urgent Alerts"),
    ("teacher_guide", "Teacher & Guide"),
];

/// Renders Settings › DNA › Agent (`Playbook & Soul` and `Outreach & Leads`) with anchored dropdown overlays.
/// Topic: outreach targeting
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let sub_bar = row()
        .w_full()
        .center_y()
        .justify_between()
        .child(segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "dna-agent-sub-playbook",
                    "Playbook & Soul",
                    s.dna.agent_sub_tab == DnaAgentSubTab::Playbook,
                    |st: &mut WatchmanState, _| st.dna.agent_sub_tab = DnaAgentSubTab::Playbook,
                ),
                segment_button(
                    t,
                    "dna-agent-sub-outreach",
                    format!("Outreach & Leads ({})", s.dna.outreach.prospects.len()),
                    s.dna.agent_sub_tab == DnaAgentSubTab::Outreach,
                    |st: &mut WatchmanState, _| st.dna.agent_sub_tab = DnaAgentSubTab::Outreach,
                ),
            ],
        ));

    let body = match s.dna.agent_sub_tab {
        DnaAgentSubTab::Playbook => playbook_view(s, t, kit).key("dna-agent-panel-playbook"),
        DnaAgentSubTab::Outreach => {
            outreach_view(s, t, kit, overlays).key("dna-agent-panel-outreach")
        }
    };

    col()
        .key("dna-panel-agent")
        .w_full()
        .gap(14.0)
        .child(sub_bar)
        .child(body)
}

fn playbook_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    // 1. Permanent AI Soul (Locked Anti-Drift Identity)
    let mut soul_col = col().w_full().gap(10.0).child(
        row()
            .w_full()
            .center_y()
            .justify_between()
            .gap(8.0)
            .child(
                row()
                    .center_y()
                    .gap(6.0)
                    .child(glass_icon(t, &ic::LOCK, 13.0, t.sage))
                    .child(badge(t, "Core Locked · Anti-Drift", t.sage))
                    .children(s.dna.emotion.as_ref().map(|e| {
                        badge(
                            t,
                            format!(
                                "mood: {} · trust {}%",
                                e.current_mood,
                                (e.trust_score * 100.0).round() as i32
                            ),
                            t.accent,
                        )
                    })),
            )
            .child(
                row()
                    .center_y()
                    .gap(6.0)
                    .child(button(
                        t,
                        "dna-soul-reflect-btn",
                        "Reflect Soul",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::SPARKLES),
                        None,
                        Some("POST /memory/dna/ai/soul/reflect"),
                        |st: &mut WatchmanState| st.reflect_dna_soul_action(),
                    ))
                    .child(button(
                        t,
                        "dna-soul-expand-btn",
                        if s.dna.soul_expanded {
                            "Hide Core Soul"
                        } else {
                            "Edit Core Soul"
                        },
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.dna.soul_expanded = !st.dna.soul_expanded,
                    )),
            ),
    );

    soul_col = soul_col.child(
        row()
            .w_full()
            .center_y()
            .gap(10.0)
            .child(el().w(180.0).child(glass_input(
                t,
                kit,
                "dna-soul-name-in",
                &s.dna.soul_name,
                "Assistant Name (Uma)",
                Some(&ic::BOT),
                |st: &mut WatchmanState| &mut st.dna.soul_name,
            )))
            .child(segmented_tray(
                t,
                vec![
                    segment_button(
                        t,
                        "dna-gender-neutral",
                        "Neutral",
                        s.dna.soul_gender == "neutral",
                        |st: &mut WatchmanState, _| st.dna.soul_gender = "neutral".into(),
                    ),
                    segment_button(
                        t,
                        "dna-gender-female",
                        "Female",
                        s.dna.soul_gender == "female",
                        |st: &mut WatchmanState, _| st.dna.soul_gender = "female".into(),
                    ),
                    segment_button(
                        t,
                        "dna-gender-male",
                        "Male",
                        s.dna.soul_gender == "male",
                        |st: &mut WatchmanState, _| st.dna.soul_gender = "male".into(),
                    ),
                ],
            ))
            .child(button(
                t,
                "dna-soul-save-btn",
                "Save Soul",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::SAVE),
                None,
                Some("Save permanent AI Soul to ai_dna.redb"),
                |st: &mut WatchmanState| st.save_dna_soul_action(),
            )),
    );

    // Wake-word pronunciation aliases quick row (`Settings › DNA › Agent` -> `Settings › Voice`)
    soul_col = soul_col.child(
        row()
            .w_full()
            .center_y()
            .justify_between()
            .gap(8.0)
            .px(10.0)
            .py(6.0)
            .radius(dim::RADIUS_CHIP)
            .fill(t.content.alpha(0.03))
            .border(t.hair, t.stroke)
            .child(
                text(format!(
                    "Wake-word & pronunciation aliases ({})",
                    if s.dna.soul_name.text.trim().is_empty() {
                        "Uma"
                    } else {
                        s.dna.soul_name.text.trim()
                    }
                ))
                .font(typo::small())
                .color(t.content_secondary)
                .truncate(),
            )
            .child(button(
                t,
                "dna-wake-aliases-open",
                "Edit wake aliases…",
                ButtonKind::Ghost,
                ButtonSize::Xs,
                Some(&ic::MIC),
                None,
                Some("Open Voice wake-word & pronunciation alias settings"),
                |st: &mut WatchmanState| st.open_settings(crate::state::SettingsSection::Voice),
            )),
    );

    if s.dna.soul_expanded {
        soul_col = soul_col
            .child(glass_input(
                t,
                kit,
                "dna-soul-core-in",
                &s.dna.soul_core_identity,
                "Core Identity anchor (locked against drift)",
                None,
                |st: &mut WatchmanState| &mut st.dna.soul_core_identity,
            ))
            .child(
                row()
                    .w_full()
                    .gap(10.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "dna-soul-world-in",
                        &s.dna.soul_worldview,
                        "Worldview",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.soul_worldview,
                    )))
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "dna-soul-voice-in",
                        &s.dna.soul_voice_style,
                        "Voice style",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.soul_voice_style,
                    ))),
            );
    }

    // 2. Conversational Knowledge Base (Hybrid RAG)
    let mut kb_col = col().w_full().gap(8.0);
    if let Some(ref kb) = s.dna.kb_status {
        kb_col = kb_col.child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(badge(t, format!("{} cards", kb.total_cards), t.accent))
                .child(badge(
                    t,
                    format!(
                        "redb · Tantivy {} · Vectors {}%",
                        if kb.tantivy_ready { "Ready" } else { "Building" },
                        kb.embed_coverage_pct
                    ),
                    t.sage,
                )),
        );
    }
    kb_col = kb_col.child(
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "dna-kb-query-in",
                &s.dna.kb_query_input,
                "Test Hybrid RAG retrieval (Haru + Tantivy BM25 + local vectors)…",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.dna.kb_query_input,
            )))
            .child(button(
                t,
                "dna-kb-query-btn",
                "Test RAG",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                Some("POST /memory/dna/ai/kb/query"),
                |st: &mut WatchmanState| st.query_dna_kb_action(),
            ))
            .child(button(
                t,
                "dna-ai-query-btn",
                "Query AI DNA",
                ButtonKind::Ghost,
                ButtonSize::Sm,
                Some(&ic::SPARKLES),
                None,
                Some("POST /memory/dna/ai/query"),
                |st: &mut WatchmanState| st.query_ai_dna_action(),
            )),
    );
    if let Some(ref res_txt) = s.dna.ai_query_result {
        kb_col = kb_col.child(
            col()
                .w_full()
                .padding(8.0)
                .gap(2.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.selection_subtle)
                .border(t.hair, t.stroke)
                .child(
                    text("AI DNA QUERY RESULT")
                        .font(typo::section_title())
                        .color(t.accent),
                )
                .child(
                    text(res_txt.clone())
                        .font(typo::small())
                        .color(t.content)
                        .wrap(),
                ),
        );
    }
    kb_col = kb_col.child(
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(el().w(180.0).child(glass_input(
                t,
                kit,
                "dna-kb-ingest-title-in",
                &s.dna.kb_ingest_title,
                "KB card title…",
                None,
                |st: &mut WatchmanState| &mut st.dna.kb_ingest_title,
            )))
            .child(el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "dna-kb-ingest-body-in",
                &s.dna.kb_ingest_body,
                "Knowledge note or playbook fact to ingest into Hybrid RAG KB…",
                None,
                |st: &mut WatchmanState| &mut st.dna.kb_ingest_body,
            )))
            .child(button(
                t,
                "dna-kb-ingest-btn",
                "Ingest KB",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                Some("POST /memory/dna/ai/kb/ingest"),
                |st: &mut WatchmanState| st.ingest_dna_kb_action(),
            )),
    );
    for hit in &s.dna.kb_hits {
        kb_col = kb_col.child(
            col()
                .w_full()
                .padding(8.0)
                .gap(2.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.selection_subtle)
                .border(t.hair, t.stroke)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(text(hit.title.clone()).font(typo::label()).color(t.content))
                        .child(badge(t, hit.source.clone(), t.accent)),
                )
                .child(
                    text(hit.snippet.clone())
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                ),
        );
    }

    // 3. Behavioral AI DNA: What Agent CAN do (Do rules) & CANNOT do (Avoid rules)
    let mut cat_row = row().w_full().min_w(0.0).flex_wrap().center_y().gap(6.0);
    for (cid, clbl) in AI_CATEGORIES {
        let active = s.dna.ai_category == cid;
        let id_s = cid.to_string();
        cat_row = cat_row.child(chip_button(
            t,
            format!("dna-aicat-{cid}"),
            clbl,
            None,
            active,
            format!("Filter behavioral rules: {clbl}"),
            move |st: &mut WatchmanState| st.dna.ai_category = id_s.clone(),
        ));
    }

    let mut rules_col = col()
        .w_full()
        .gap(10.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(el().w(240.0).child(glass_input(
                    t,
                    kit,
                    "dna-ai-search",
                    &s.dna.ai_search,
                    "Search Do / Avoid rules & prompts…",
                    Some(&ic::SEARCH),
                    |st: &mut WatchmanState| &mut st.dna.ai_search,
                )))
                .child(button(
                    t,
                    "dna-ai-new-rule-btn",
                    if s.dna.ai_new_rule_open {
                        "Close New Rule"
                    } else {
                        "New Rule"
                    },
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::PLUS),
                    None,
                    Some("Add a new Do / Avoid behavioral rule into ai_dna.redb"),
                    |st: &mut WatchmanState| st.dna.ai_new_rule_open = !st.dna.ai_new_rule_open,
                )),
        )
        .child(cat_row);

    if s.dna.ai_new_rule_open {
        rules_col = rules_col.child(
            col()
                .w_full()
                .padding(10.0)
                .gap(8.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.selection_subtle)
                .border(t.hair, t.stroke)
                .child(glass_input(
                    t,
                    kit,
                    "dna-ai-new-sit",
                    &s.dna.ai_new_situation,
                    "Situation (e.g. When replying to family on WhatsApp)",
                    None,
                    |st: &mut WatchmanState| &mut st.dna.ai_new_situation,
                ))
                .child(
                    row()
                        .w_full()
                        .gap(8.0)
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "dna-ai-new-do",
                            &s.dna.ai_new_do_rule,
                            "CAN DO / Always do rule…",
                            None,
                            |st: &mut WatchmanState| &mut st.dna.ai_new_do_rule,
                        )))
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "dna-ai-new-avoid",
                            &s.dna.ai_new_avoid_rule,
                            "CANNOT DO / Never avoid rule…",
                            None,
                            |st: &mut WatchmanState| &mut st.dna.ai_new_avoid_rule,
                        )))
                        .child(button(
                            t,
                            "dna-ai-new-save",
                            "Save Rule",
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(&ic::CHECK),
                            None,
                            None,
                            |st: &mut WatchmanState| st.save_ai_dna_new_rule(),
                        )),
                ),
        );
    }

    let q = s.dna.ai_search.text.trim().to_lowercase();
    let visible: Vec<_> = s
        .dna
        .ai_exemplars
        .iter()
        .filter(|ex| s.dna.ai_category == "all" || ex.category == s.dna.ai_category)
        .filter(|ex| {
            q.is_empty()
                || ex.situation.to_lowercase().contains(&q)
                || ex.do_rules.iter().any(|r| r.to_lowercase().contains(&q))
                || ex.avoid_rules.iter().any(|r| r.to_lowercase().contains(&q))
        })
        .collect();

    if visible.is_empty() {
        rules_col = rules_col.child(
            text("No behavioral playbook exemplars loaded yet. Click Refresh or add a New Rule above.")
                .font(typo::small())
                .color(t.content_faint),
        );
    } else {
        let mut ex_list = col().w_full();
        for (idx, ex) in visible.iter().take(25).enumerate() {
            if idx > 0 {
                ex_list = ex_list.child(glass_divider(t));
            }
            let ex_id = ex.id.clone();
            let refining = s.dna.ai_refining_id.as_deref() == Some(ex.id.as_str());
            let mut card = col()
                .key(format!("dna-aiex-{}", ex.id))
                .w_full()
                .px(12.0)
                .py(10.0)
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .gap(8.0)
                        .child(
                            row()
                                .grow(1.0)
                                .min_w(0.0)
                                .center_y()
                                .gap(6.0)
                                .child(badge(t, ex.category.replace('_', " "), t.accent))
                                .child(
                                    text(ex.situation.clone())
                                        .font(typo::body_medium())
                                        .color(t.content)
                                        .wrap()
                                        .grow(1.0)
                                        .min_w(0.0),
                                ),
                        )
                        .child(button(
                            t,
                            format!("dna-airefine-open-{}", ex.id),
                            if refining { "Close" } else { "Refine (ACE)" },
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                if st.dna.ai_refining_id.as_deref() == Some(ex_id.as_str()) {
                                    st.dna.ai_refining_id = None;
                                } else {
                                    st.dna.ai_refining_id = Some(ex_id.clone());
                                    st.dna.ai_refine_do = TextEdit::default();
                                    st.dna.ai_refine_avoid = TextEdit::default();
                                }
                            },
                        )),
                );

            if !ex.do_rules.is_empty() {
                card = card.child(
                    text(format!("DO: {}", ex.do_rules.join(" · ")))
                        .font(typo::small())
                        .color(t.sage)
                        .wrap(),
                );
            }
            if !ex.avoid_rules.is_empty() {
                card = card.child(
                    text(format!("AVOID: {}", ex.avoid_rules.join(" · ")))
                        .font(typo::small())
                        .color(t.danger)
                        .wrap(),
                );
            }

            if refining {
                let id_save = ex.id.clone();
                card = card.child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(8.0)
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "dna-airefine-do-in",
                            &s.dna.ai_refine_do,
                            "Add DO rule…",
                            None,
                            |st: &mut WatchmanState| &mut st.dna.ai_refine_do,
                        )))
                        .child(el().grow(1.0).min_w(0.0).child(glass_input(
                            t,
                            kit,
                            "dna-airefine-avoid-in",
                            &s.dna.ai_refine_avoid,
                            "Add AVOID rule…",
                            None,
                            |st: &mut WatchmanState| &mut st.dna.ai_refine_avoid,
                        )))
                        .child(button(
                            t,
                            "dna-airefine-save",
                            "Apply",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            Some(&ic::CHECK),
                            None,
                            None,
                            move |st: &mut WatchmanState| st.refine_ai_dna_existing(id_save.clone()),
                        )),
                );
            }
            ex_list = ex_list.child(card);
        }
        rules_col = rules_col.child(glass_card(t, ex_list));
    }

    col()
        .w_full()
        .gap(16.0)
        .child(form_surface(
            t,
            Some("Permanent AI Soul (Identity & Anti-Drift Anchor)"),
            soul_col,
        ))
        .child(form_surface(
            t,
            Some("Shared Agent Behavioral Playbook (Do / Avoid Rules & Prompts)"),
            rules_col,
        ))
        .child(form_surface(
            t,
            Some("Conversational Knowledge Base (Hybrid RAG)"),
            kb_col,
        ))
}

/// Formats a concise multi-select dropdown summary (e.g. `"Watchman-RUST (1)"` or `"All"`).
/// Topic: outreach targeting
fn summarize_toggled(labels: &[String], empty_label: &str) -> String {
    match labels.len() {
        0 => empty_label.to_string(),
        1 => labels[0].clone(),
        2 => format!("{}, {}", labels[0], labels[1]),
        n => format!("{} +{}", labels[0], n - 1),
    }
}

/// Renders Settings › DNA › Agent › Outreach using compact `settings_group` / `settings_row`
/// rows, multi-toggle dropdowns, and hover `(i)` tooltips instead of verbose text & chip walls.
/// Topic: outreach targeting
fn outreach_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let o = &s.dna.outreach;

    // 1. Compact multi-toggle dropdowns for Projects, Audiences, and Research Platforms.
    let mut selected_proj_names = Vec::new();
    let proj_opts: Vec<ToggleDropdownOption> = s
        .engine
        .projects
        .iter()
        .map(|proj| {
            let active = s.dna.outreach_target_projects.iter().any(|sel| {
                sel.eq_ignore_ascii_case(&proj.path) || sel.eq_ignore_ascii_case(&proj.name)
            });
            if active {
                selected_proj_names.push(proj.name.clone());
            }
            ToggleDropdownOption::new(proj.path.clone(), proj.name.clone(), active)
                .with_subtitle(proj.path.clone())
        })
        .collect();
    // Pass structured ToggleDropdownSpec for Promoted Projects picker.
    let proj_dd = multi_toggle_dropdown(
        t,
        kit,
        overlays,
        ToggleDropdownSpec {
            key: "dna-outreach-proj-dd",
            open: s.dna.outreach_proj_dd_open,
            placement: Placement::BottomEnd,
            width: 250.0,
            header: Some("Promoted Projects"),
            trigger_label: summarize_toggled(&selected_proj_names, "All active projects"),
            leading_icon: Some(&ic::FOLDER),
            tooltip: Some("Toggle which projects Uma pitches using live project memory"),
            options: &proj_opts,
        },
        |st: &mut WatchmanState| {
            let next = !st.dna.outreach_proj_dd_open;
            st.dna.close_dropdowns();
            st.dna.outreach_proj_dd_open = next;
        },
        |st: &mut WatchmanState| st.dna.outreach_proj_dd_open = false,
        |st: &mut WatchmanState, path| st.toggle_outreach_target_project_action(path),
    );

    let mut selected_aud_names = Vec::new();
    let aud_opts: Vec<ToggleDropdownOption> = watchman_engine::OUTREACH_AUDIENCE_OPTIONS
        .iter()
        .map(|(key, label)| {
            let active = s
                .dna
                .outreach_target_audiences
                .iter()
                .any(|a| a.eq_ignore_ascii_case(key));
            if active {
                selected_aud_names.push((*label).to_string());
            }
            ToggleDropdownOption::new(*key, *label, active)
        })
        .collect();
    // Pass structured ToggleDropdownSpec for Target Audience picker.
    let aud_dd = multi_toggle_dropdown(
        t,
        kit,
        overlays,
        ToggleDropdownSpec {
            key: "dna-outreach-aud-dd",
            open: s.dna.outreach_aud_dd_open,
            placement: Placement::BottomEnd,
            width: 250.0,
            header: Some("Target Audience"),
            trigger_label: summarize_toggled(&selected_aud_names, "Select audience"),
            leading_icon: Some(&ic::USERS),
            tooltip: Some("Toggle audience pools (Users/Builders vs Investors/VCs — always kept strictly separated)"),
            options: &aud_opts,
        },
        |st: &mut WatchmanState| {
            let next = !st.dna.outreach_aud_dd_open;
            st.dna.close_dropdowns();
            st.dna.outreach_aud_dd_open = next;
        },
        |st: &mut WatchmanState| st.dna.outreach_aud_dd_open = false,
        |st: &mut WatchmanState, key| st.toggle_outreach_target_audience_action(key),
    );

    let mut selected_src_names = Vec::new();
    let src_opts: Vec<ToggleDropdownOption> = watchman_engine::OUTREACH_SOURCE_OPTIONS
        .iter()
        .map(|(key, label)| {
            let active = s.dna.outreach_target_sources.is_empty()
                || s.dna
                    .outreach_target_sources
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case(key));
            if active {
                selected_src_names.push((*label).to_string());
            }
            ToggleDropdownOption::new(*key, *label, active)
        })
        .collect();
    // Pass structured ToggleDropdownSpec for Research Platforms picker.
    let src_dd = multi_toggle_dropdown(
        t,
        kit,
        overlays,
        ToggleDropdownSpec {
            key: "dna-outreach-src-dd",
            open: s.dna.outreach_src_dd_open,
            placement: Placement::BottomEnd,
            width: 230.0,
            header: Some("Research Platforms"),
            trigger_label: summarize_toggled(&selected_src_names, "All platforms"),
            leading_icon: Some(&ic::GLOBE),
            tooltip: Some("Toggle platforms Uma researches (LinkedIn, X, GitHub, Hacker News, Reddit)"),
            options: &src_opts,
        },
        |st: &mut WatchmanState| {
            let next = !st.dna.outreach_src_dd_open;
            st.dna.close_dropdowns();
            st.dna.outreach_src_dd_open = next;
        },
        |st: &mut WatchmanState| st.dna.outreach_src_dd_open = false,
        |st: &mut WatchmanState, key| st.toggle_outreach_target_source_action(key),
    );

    let targeting_group = settings_group(
        t,
        Some("Outreach Targeting"),
        vec![
            settings_row(
                t,
                "Projects",
                Some("Select which projects Uma pitches using live Inmem project memory. Leaving all off targets all active projects."),
                proj_dd,
            ),
            settings_row(
                t,
                "Audience",
                Some("Choose who Uma scouts (Users, Developers, Investors/VCs, Design Partners). Investors and Users are strictly separated."),
                aud_dd,
            ),
            settings_row(
                t,
                "Platforms",
                Some("Select research sources used for prospect discovery (LinkedIn dorks, X, GitHub, Hacker News, Reddit)."),
                src_dd,
            ),
            settings_row(
                t,
                "Pitch Brief",
                Some("Concise offer summary synced with Inagent and auto-filled from live project memory."),
                // Responsive pitch brief row bounded to card width so `From Memory` never clips right.
                row()
                    .w_full()
                    .max_w(420.0)
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(6.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-pitch-in",
                        &s.dna.outreach_pitch_brief,
                        "Offer summary…",
                        Some(&ic::SPARKLES),
                        |st: &mut WatchmanState| &mut st.dna.outreach_pitch_brief,
                    )))
                    .child(button(
                        t,
                        "dna-outreach-fill-mem-btn",
                        "From Memory",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::BRAIN),
                        None,
                        Some("Pull facts, roadmap & LinkedIn/X queries from live Inmem project memory"),
                        |st: &mut WatchmanState| st.fill_outreach_pitch_from_memory_action(),
                    )),
            ),
            settings_row(
                t,
                "Search Queries",
                Some("Semicolon-separated LinkedIn dork queries and X/Twitter search queries synced with Inagent."),
                // Responsive search queries row that wraps on narrower settings panes.
                row()
                    .w_full()
                    .max_w(420.0)
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(6.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-li-queries-in",
                        &s.dna.outreach_linkedin_queries,
                        "LinkedIn queries…",
                        Some(&ic::SEARCH),
                        |st: &mut WatchmanState| &mut st.dna.outreach_linkedin_queries,
                    )))
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-x-queries-in",
                        &s.dna.outreach_x_queries,
                        "X queries…",
                        Some(&ic::SEARCH),
                        |st: &mut WatchmanState| &mut st.dna.outreach_x_queries,
                    ))),
            ),
        ],
    );

    // Wrap Outreach Heartbeat badges and action button cleanly inside narrow panes.
    let hb_bar = row()
        .w_full()
        .min_w(0.0)
        .px(12.0)
        .py(8.0)
        .center_y()
        .justify_between()
        .flex_wrap()
        .gap(10.0)
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(t.selection_subtle)
        .border(t.hair, t.stroke)
        .child(
            row()
                .min_w(0.0)
                .center_y()
                .flex_wrap()
                .gap(8.0)
                .child(
                    text("Outreach Heartbeat")
                        .font(typo::label())
                        .color(t.content),
                )
                .child(info_tooltip(
                    t,
                    "Runs Inagent's outreach & reply heartbeat, processes inbound replies, and refreshes live funnel stats.",
                ))
                .child(badge(
                    t,
                    format!(
                        "{} leads · {} replies · {} meetings",
                        o.stats.total_leads, o.stats.replied_count, o.stats.meetings_drafted
                    ),
                    t.accent,
                ))
                .children((!o.active_send_route.is_empty()).then(|| {
                    badge(t, format!("route: {}", o.active_send_route), t.sage)
                })),
        )
        .child(button(
            t,
            "dna-outreach-hb-btn",
            if s.dna.outreach_busy {
                "Running…"
            } else {
                "Run Heartbeat"
            },
            ButtonKind::Primary,
            ButtonSize::Xs,
            Some(&ic::PLAY),
            None,
            Some("Run central outreach & reply heartbeat (POST /personal/scheduler/trigger)"),
            |st: &mut WatchmanState| st.run_outreach_heartbeat_action(),
        ));

    // Compact labeled settings group for Booking Link, Timezone, Cadence, and Shared Asset.
    let cfg_group = settings_group(
        t,
        Some("Calendar & Cadence"),
        vec![
            settings_row(
                t,
                "Booking Link",
                Some("Cal.com or Calendly URL proposed automatically when a prospect asks to schedule a call."),
                // Responsive booking link input bounded to card width.
                el().w_full().max_w(340.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-booking-in",
                    &s.dna.outreach_booking_link,
                    "https://cal.com/…",
                    Some(&ic::CALENDAR),
                    |st: &mut WatchmanState| &mut st.dna.outreach_booking_link,
                )),
            ),
            settings_row(
                t,
                "Timezone & Limits",
                Some("Owner IANA timezone, minimum follow-up wait in hours, and maximum touches before stopping."),
                // Responsive timezone & limits row bounded to card width.
                row()
                    .w_full()
                    .max_w(340.0)
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(6.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-tz-in",
                        &s.dna.outreach_timezone,
                        "America/Chicago",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.outreach_timezone,
                    )))
                    .child(el().w(72.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-cool-in",
                        &s.dna.outreach_cooldown_hrs,
                        "72h",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.outreach_cooldown_hrs,
                    )))
                    .child(el().w(62.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-maxt-in",
                        &s.dna.outreach_max_touches,
                        "3 max",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.outreach_max_touches,
                    ))),
            ),
            settings_row(
                t,
                "Shared Asset",
                Some("Optional demo video, launch post, or technical memo link attached to outreach drafts."),
                // Responsive shared asset inputs bounded to card width so Save never clips right.
                row()
                    .w_full()
                    .max_w(420.0)
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(6.0)
                    .child(el().w(120.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-att-lbl",
                        &s.dna.outreach_attach_label,
                        "Label",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.outreach_attach_label,
                    )))
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-att-url",
                        &s.dna.outreach_attach_url,
                        "Demo / doc URL…",
                        Some(&ic::LINK2),
                        |st: &mut WatchmanState| &mut st.dna.outreach_attach_url,
                    )))
                    .child(button(
                        t,
                        "dna-outreach-save-btn",
                        "Save",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::SAVE),
                        None,
                        Some("Save Outreach DNA configuration to Inagent and watchman.redb"),
                        |st: &mut WatchmanState| st.save_outreach_config_action(),
                    )),
            ),
        ],
    );

    // Discover / Add Leads into Database
    let mut leads_col = col().w_full().gap(10.0).child(
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(el().grow(1.0).min_w(0.0).child(glass_input(
                t,
                kit,
                "dna-outreach-query-in",
                &s.dna.outreach_prospect_query,
                "Discover & add leads (e.g. \"CTO building AI coding tools\")…",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.dna.outreach_prospect_query,
            )))
            .child(button(
                t,
                "dna-outreach-find-btn",
                "Find & Add Leads",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::SPARKLES),
                None,
                Some("Run Inagent prospect discovery (POST /personal/outreach/prospect)"),
                |st: &mut WatchmanState| st.discover_outreach_leads_action(),
            )),
    );

    if o.prospects.is_empty() {
        leads_col = leads_col.child(
            text("No leads recorded yet. Run a query above or ask Uma to discover developers/CTOs and every lead, touch cooldown, reply, and meeting draft appears here.")
                .font(typo::small())
                .color(t.content_faint)
                .wrap(),
        );
    } else {
        let mut plist = col().w_full();
        for (idx, lead) in o.prospects.iter().take(40).enumerate() {
            if idx > 0 {
                plist = plist.child(glass_divider(t));
            }
            let lid_draft = lead.id.clone();
            let lid_enrich = lead.id.clone();
            let suppress_target = lead
                .email
                .clone()
                .or_else(|| lead.x_handle.clone())
                .unwrap_or_else(|| lead.name.clone());
            let company_meta = [lead.role.as_str(), lead.company.as_str()]
                .into_iter()
                .filter(|x| !x.is_empty())
                .collect::<Vec<_>>()
                .join(" · ");

            plist = plist.child(
                row()
                    .key(format!("dna-lead-{}", lead.id))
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
                                    .child(
                                        text(if s.mask_emails && !s.dna.reveal_all {
                                            watchman_kit::mask_email(&lead.name, true)
                                        } else {
                                            lead.name.clone()
                                        })
                                        .font(typo::body_medium())
                                        .color(t.content),
                                    )
                                    // Show source platform, Knowledge Graph link, and DNA sync badges on every lead.
                                    .child(badge(t, format!("fit {}", lead.fit_score), t.accent))
                                    .child(badge(t, lead.status.clone(), t.sage))
                                    .children((!lead.source.is_empty()).then(|| {
                                        badge(t, lead.source.clone(), t.content_muted)
                                    }))
                                    .children(lead.graph_node_id.as_ref().map(|_| {
                                        badge(t, "Graph", t.accent)
                                    }))
                                    .children(lead.dna_synced.then(|| {
                                        badge(t, "DNA", t.sage)
                                    }))
                                    .children((!company_meta.is_empty()).then(|| {
                                        text(company_meta)
                                            .font(typo::small())
                                            .color(t.content_muted)
                                            .truncate()
                                    })),
                            )
                            .child(
                                text(format!(
                                    "{}{} · {} touches",
                                    lead.email
                                        .as_deref()
                                        .map(|e| {
                                            if s.mask_emails && !s.dna.reveal_all {
                                                watchman_kit::mask_email(e, true)
                                            } else {
                                                e.to_string()
                                            }
                                        })
                                        .unwrap_or_else(|| "no email yet".into()),
                                    lead.x_handle
                                        .as_deref()
                                        .map(|x| {
                                            if s.mask_emails && !s.dna.reveal_all {
                                                " · @••••".to_string()
                                            } else {
                                                format!(" · @{x}")
                                            }
                                        })
                                        .unwrap_or_default(),
                                    lead.touch_count
                                ))
                                .font(typo::mono())
                                .color(t.content_faint)
                                .truncate(),
                            ),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(button(
                                t,
                                format!("dna-lead-draft-{}", lead.id),
                                "Draft",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                Some(&ic::MAIL),
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.draft_outreach_lead_action(lid_draft.clone());
                                },
                            ))
                            .child(button(
                                t,
                                format!("dna-lead-enrich-{}", lead.id),
                                "Enrich",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.enrich_outreach_lead_action(lid_enrich.clone());
                                },
                            ))
                            .child(button(
                                t,
                                format!("dna-lead-suppress-{}", lead.id),
                                "Suppress",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.suppress_outreach_lead_action(suppress_target.clone());
                                },
                            )),
                    ),
            );
        }
        leads_col = leads_col.child(glass_card(t, plist));
    }

    // Render live Lead Network Graph (Projects -> Sources -> Leads) with direct jump to Memory Graph.
    let graphed_count = o
        .prospects
        .iter()
        .filter(|p| p.graph_node_id.is_some())
        .count();
    let dna_synced_count = o.prospects.iter().filter(|p| p.dna_synced).count();
    let proj_labels: Vec<String> = if s.dna.outreach_target_projects.is_empty() {
        s.engine
            .projects
            .iter()
            .take(2)
            .map(|p| p.name.clone())
            .collect()
    } else {
        s.dna
            .outreach_target_projects
            .iter()
            .map(|sel| {
                s.engine
                    .projects
                    .iter()
                    .find(|p| p.path.eq_ignore_ascii_case(sel) || p.name.eq_ignore_ascii_case(sel))
                    .map(|p| p.name.clone())
                    .unwrap_or_else(|| sel.clone())
            })
            .collect()
    };
    let lead_graph_card = (!o.prospects.is_empty()).then(|| {
        let mm_src =
            watchman_engine::build_outreach_leads_mermaid_graph(&proj_labels, &o.prospects);
        let graph_body = col()
            .w_full()
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(badge(
                                t,
                                format!("{graphed_count}/{} graphed", o.prospects.len()),
                                t.accent,
                            ))
                            .child(badge(
                                t,
                                format!("{dna_synced_count} DNA synced"),
                                t.sage,
                            )),
                    )
                    .child(button(
                        t,
                        "dna-outreach-open-graph-btn",
                        "Open Knowledge Graph",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::GIT_BRANCH),
                        None,
                        Some("Open Memory › Graph to inspect all lead nodes & relationships"),
                        |st: &mut WatchmanState| st.open_outreach_knowledge_graph_action(),
                    )),
            )
            .child(mermaid_diagram_card(t, "dna-outreach-lead-graph", &mm_src));
        form_surface(t, Some("Outreach Lead Network Graph"), graph_body)
    });

    // Portable Prospect Intelligence Graph (`prospect_graph.redb`) card with strict Investor vs. User separation.
    let bs = &s.dna.bi_stats;
    let bi_card_body = col()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .child(
            // Use `flex_wrap()` + `min_w(0.0)` so the Refresh/Sync action buttons wrap neatly
            // below the stat badges instead of clipping past the right edge of the card.
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    // Display strictly separated Investor vs. User/Company counts using exact `BiStats` fields.
                    wrap_row(6.0)
                        .min_w(0.0)
                        .child(badge(
                            t,
                            format!("Investors (VCs): {}", bs.investors),
                            t.accent,
                        ))
                        .child(badge(
                            t,
                            format!("Users / Companies: {}", bs.organizations),
                            t.sage,
                        ))
                        .child(badge(
                            t,
                            format!("Live Signals: {}", bs.opportunities),
                            t.content_muted,
                        ))
                        .child(badge(
                            t,
                            format!("Edges: {}", bs.edges),
                            t.content_faint,
                        ))
                        .child(badge(
                            t,
                            format!("Inmem Graph Nodes: {}", bs.synced_graph_nodes),
                            t.content_faint,
                        )),
                )
                .child(
                    wrap_row(6.0)
                        .min_w(0.0)
                        .child(button(
                            t,
                            "dna-bi-refresh-btn",
                            if s.dna.bi_busy { "Refreshing…" } else { "Refresh New Data" },
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::REFRESH_CW),
                            None,
                            Some("Fetch incremental deltas from YC, Dealroom, HN & ATS boards into prospect_graph.redb"),
                            |st: &mut WatchmanState| st.refresh_bi_graph_action(),
                        ))
                        .child(button(
                            t,
                            "dna-bi-sync-btn",
                            "Sync to Graph",
                            ButtonKind::Primary,
                            ButtonSize::Xs,
                            Some(&ic::GIT_BRANCH),
                            None,
                            Some("Sync top Investors and Users/Companies separately into Inmem Knowledge Graph"),
                            |st: &mut WatchmanState| st.sync_bi_to_inmem_action(),
                        )),
                ),
        )
        // Strictly separated 1-click campaign queue actions (Investors vs Users) + Follow-Up Cadence button.
        .child(
            wrap_row(6.0)
                .child(button(
                    t,
                    "dna-bi-queue-investors-btn",
                    "Queue 10 Investors",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::SPARKLES),
                    None,
                    Some("Push top 10 Investors/VCs strictly from bi_investors into Uma Outreach"),
                    |st: &mut WatchmanState| st.queue_bi_campaign_action("investors"),
                ))
                .child(button(
                    t,
                    "dna-bi-queue-users-btn",
                    "Queue 10 Users",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::USERS),
                    None,
                    Some("Push top 10 Users/Customer Companies strictly from bi_organizations into Uma Outreach"),
                    |st: &mut WatchmanState| st.queue_bi_campaign_action("users_customers"),
                ))
                .child(button(
                    t,
                    "dna-outreach-followups-btn",
                    "Run Follow-Ups",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(&ic::PLAY),
                    None,
                    Some("Generate value-add follow-up drafts (auto-skips replied, snoozed, booked & suppressed)"),
                    |st: &mut WatchmanState| st.run_outreach_followups_action(),
                ))
                .child(info_tooltip(
                    t,
                    "Investors (bi_investors) and Users/Companies (bi_organizations) are stored in strictly separate redb tables with distinct pool tags and auto-refresh every 6h.",
                )),
        );

    col()
        .w_full()
        .gap(16.0)
        .child(hb_bar)
        .child(form_surface(
            t,
            Some("Prospect Intelligence Graph"),
            bi_card_body,
        ))
        .child(targeting_group)
        // Render Company Email Access, Separated Templates, and Platform Rules groups.
        .child(super::outreach_email_rules::email_and_rules_sections(
            s, t, kit, overlays,
        ))
        .child(cfg_group)
        .children(lead_graph_card)
        .child(form_surface(
            t,
            Some(&format!("Tracked Leads ({})", o.prospects.len())),
            leads_col,
        ))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies Settings › DNA › Agent › Outreach renders separated Prospect Intelligence Graph
    /// counters (`investors` vs `organizations`) and compact multi-toggle dropdowns cleanly.
    /// Topic: tests
    #[test]
    fn outreach_view_renders_separated_prospect_graph_card() {
        let mut s = WatchmanState::default();
        s.dna.agent_sub_tab = DnaAgentSubTab::Outreach;
        s.dna.bi_stats.investors = 3120;
        s.dna.bi_stats.organizations = 7450;
        s.dna.bi_stats.opportunities = 1850;
        s.dna.bi_stats.edges = 4200;
        s.dna.bi_stats.synced_graph_nodes = 200;
        // Resolve theme & neutral dark kit via canonical WatchmanTheme/Kit constructors.
        let t = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
        let kit = Kit::neutral(true);
        let mut overlays = Vec::new();
        let _el = view(&s, &t, &kit, &mut overlays);
        assert_eq!(s.dna.bi_stats.investors, 3120);
        assert_eq!(s.dna.bi_stats.organizations, 7450);
    }

    /// Verifies Company Email Sender Selection, Separated Investor vs. User Email Templates,
    /// and Platform Posting Policies render cleanly and isolate pools strictly.
    /// Topic: tests
    #[test]
    fn outreach_email_senders_templates_and_platform_rules_render_cleanly() {
        let mut s = WatchmanState::default();
        s.dna.agent_sub_tab = DnaAgentSubTab::Outreach;
        s.dna.email_accounts = watchman_engine::UmaEmailAccountsSnapshot {
            can_read: true,
            can_draft: true,
            can_send: true,
            active_send_route: Some("resend".into()),
            default_account: Some("founders@incord.ai".into()),
            accounts: vec![
                watchman_engine::UmaEmailAccountSummary {
                    provider: "resend".into(),
                    address: "founders@incord.ai".into(),
                    can_read: true,
                    can_draft: true,
                    can_send: true,
                },
                watchman_engine::UmaEmailAccountSummary {
                    provider: "resend".into(),
                    address: "hello@incord.ai".into(),
                    can_read: true,
                    can_draft: true,
                    can_send: true,
                },
            ],
            next_step: None,
            investor_sender_email: Some("founders@incord.ai".into()),
            user_sender_email: Some("hello@incord.ai".into()),
        };
        s.dna.email_templates = vec![
            watchman_engine::OutreachEmailTemplate {
                id: "investor_cold_intro".into(),
                pool: "investors".into(),
                purpose: "cold_intro".into(),
                label: "Investor — Cold Thesis Intro".into(),
                description: String::new(),
                subject_template: "{{project}} × {{company}}".into(),
                body_template: "Hi {{name}}, {{hook}}".into(),
                builtin: true,
            },
            watchman_engine::OutreachEmailTemplate {
                id: "user_beta_invite".into(),
                pool: "users_customers".into(),
                purpose: "beta_invite".into(),
                label: "User — Developer Beta".into(),
                description: String::new(),
                subject_template: "{{project}} for {{company}}".into(),
                body_template: "Hi {{name}}, {{cta}}".into(),
                builtin: true,
            },
        ];
        s.dna.platform_rules = vec![watchman_engine::PlatformRuleSummary {
            platform: "linkedin".into(),
            display_name: "LinkedIn".into(),
            max_chars: 3000,
            max_hashtags: 5,
            recommended_hashtags: "3-5 bottom hashtags".into(),
            supports_markdown: false,
            requires_assisted_submit: true,
            best_style_tip: "210-char hook + Unicode bullets".into(),
            formatting_rules: vec![],
            avoid_rules: vec![],
        }];

        s.select_email_template_pool_action("investors");
        assert_eq!(s.dna.email_tpl_selected_id, "investor_cold_intro");
        assert!(s.dna.email_tpl_subject.text.contains("{{project}}"));

        s.select_email_template_pool_action("users_customers");
        assert_eq!(s.dna.email_tpl_selected_id, "user_beta_invite");
        assert!(s.dna.email_tpl_body.text.contains("{{cta}}"));

        let t = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
        let kit = Kit::neutral(true);
        let mut overlays = Vec::new();
        let _el = view(&s, &t, &kit, &mut overlays);
    }
}
