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
use rune_kit::Kit;
use watchman_icons as ic;
// Import wrap_row and mermaid_diagram_card for Outreach targeting chips and live Lead Network Graph.
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, chip_button, form_surface, glass_card, glass_divider,
    glass_icon, glass_input, mermaid_diagram_card, segment_button, segmented_tray, wrap_row,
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

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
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
        DnaAgentSubTab::Outreach => outreach_view(s, t, kit).key("dna-agent-panel-outreach"),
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

/// Renders the Settings › DNA › Agent › Outreach panel including project promotion selectors,
/// target audience roles (Users, Developers, Investors/VCs, Design Partners), pitch brief,
/// cadence controls, and the live prospects database.
/// Topic: outreach targeting
fn outreach_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let o = &s.dna.outreach;

    // Project & Audience targeting card telling Uma WHICH projects she promotes and WHO she scouts.
    let mut proj_chips: Vec<El> = Vec::new();
    for (idx, proj) in s.engine.projects.iter().enumerate() {
        let p_path = proj.path.clone();
        let active = s
            .dna
            .outreach_target_projects
            .iter()
            .any(|sel| sel.eq_ignore_ascii_case(&p_path) || sel.eq_ignore_ascii_case(&proj.name));
        proj_chips.push(chip_button(
            t,
            format!("dna-outreach-proj-{idx}"),
            proj.name.clone(),
            None,
            active,
            format!("Toggle {} as an outreach project", proj.name),
            move |st: &mut WatchmanState| st.toggle_outreach_target_project_action(p_path.clone()),
        ));
    }
    let mut aud_chips: Vec<El> = Vec::new();
    for (key, label) in watchman_engine::OUTREACH_AUDIENCE_OPTIONS {
        let key_s = (*key).to_string();
        let active = s
            .dna
            .outreach_target_audiences
            .iter()
            .any(|a| a.eq_ignore_ascii_case(key));
        aud_chips.push(chip_button(
            t,
            format!("dna-outreach-aud-{key}"),
            *label,
            None,
            active,
            format!("Toggle {label} target audience"),
            move |st: &mut WatchmanState| st.toggle_outreach_target_audience_action(key_s.clone()),
        ));
    }
    // Build clickable research platform source chips (LinkedIn, X, GitHub, HN, Reddit).
    let mut src_chips: Vec<El> = Vec::new();
    for (key, label) in watchman_engine::OUTREACH_SOURCE_OPTIONS {
        let key_s = (*key).to_string();
        let active = s.dna.outreach_target_sources.is_empty()
            || s.dna
                .outreach_target_sources
                .iter()
                .any(|x| x.eq_ignore_ascii_case(key));
        src_chips.push(chip_button(
            t,
            format!("dna-outreach-src-{key}"),
            *label,
            None,
            active,
            format!("Toggle {label} research source"),
            move |st: &mut WatchmanState| st.toggle_outreach_target_source_action(key_s.clone()),
        ));
    }
    // Render project selector, target audience roles, research platforms, pitch brief, and live LinkedIn/X query inputs.
    let target_body = col()
        .w_full()
        .gap(10.0)
        .child(
            col()
                .w_full()
                .gap(4.0)
                .child(
                    text(if s.dna.outreach_target_projects.is_empty() {
                        "Projects Uma promotes (none selected = all active projects):"
                    } else {
                        "Projects Uma promotes in outreach & project-memory pitches:"
                    })
                    .font(typo::small())
                    .color(t.content_muted),
                )
                .child(if proj_chips.is_empty() {
                    text("Add a project in the left rail to target it for outreach.")
                        .font(typo::small())
                        .color(t.content_faint)
                } else {
                    wrap_row(6.0).children(proj_chips)
                }),
        )
        .child(
            col()
                .w_full()
                .gap(4.0)
                .child(
                    text("Who Uma is looking for (Users, Developers, Investors / VCs, Design Partners):")
                        .font(typo::small())
                        .color(t.content_muted),
                )
                .child(wrap_row(6.0).children(aud_chips)),
        )
        .child(
            col()
                .w_full()
                .gap(4.0)
                .child(
                    text("Research platforms (LinkedIn dorks, X, GitHub, Hacker News, Reddit):")
                        .font(typo::small())
                        .color(t.content_muted),
                )
                .child(wrap_row(6.0).children(src_chips)),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-pitch-in",
                    &s.dna.outreach_pitch_brief,
                    "Offer / pitch summary synced with Inagent (click Fill from Project Memory or type)…",
                    Some(&ic::SPARKLES),
                    |st: &mut WatchmanState| &mut st.dna.outreach_pitch_brief,
                )))
                .child(button(
                    t,
                    "dna-outreach-fill-mem-btn",
                    "Fill from Project Memory",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::BRAIN),
                    None,
                    Some("Pull facts, roadmap & LinkedIn/X queries from live Inmem project memory"),
                    |st: &mut WatchmanState| st.fill_outreach_pitch_from_memory_action(),
                )),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-li-queries-in",
                    &s.dna.outreach_linkedin_queries,
                    "LinkedIn dork queries (;-separated, live from Inagent)…",
                    Some(&ic::SEARCH),
                    |st: &mut WatchmanState| &mut st.dna.outreach_linkedin_queries,
                )))
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-x-queries-in",
                    &s.dna.outreach_x_queries,
                    "X / Twitter search queries (;-separated, live from Inagent)…",
                    Some(&ic::SEARCH),
                    |st: &mut WatchmanState| &mut st.dna.outreach_x_queries,
                ))),
        );

    let hb_bar = row()
        .w_full()
        .px(12.0)
        .py(8.0)
        .center_y()
        .justify_between()
        .gap(10.0)
        .radius(dim::RADIUS_CHIP)
        .fill(t.selection_subtle)
        .border(t.hair, t.stroke)
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(
                    text("Outreach & Reply DNA Heartbeat")
                        .font(typo::label())
                        .color(t.content),
                )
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

    // Config surface (Booking link, timezone, cooldown, max touches, attachment)
    let cfg_body = col()
        .w_full()
        .gap(8.0)
        .child(
            row()
                .w_full()
                .gap(10.0)
                .child(el().grow(1.3).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-booking-in",
                    &s.dna.outreach_booking_link,
                    "Calendar booking link (Cal / Calendly)",
                    Some(&ic::CALENDAR),
                    |st: &mut WatchmanState| &mut st.dna.outreach_booking_link,
                )))
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-tz-in",
                    &s.dna.outreach_timezone,
                    "Timezone (e.g. America/Chicago)",
                    None,
                    |st: &mut WatchmanState| &mut st.dna.outreach_timezone,
                )))
                .child(el().w(92.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-cool-in",
                    &s.dna.outreach_cooldown_hrs,
                    "72h gap",
                    None,
                    |st: &mut WatchmanState| &mut st.dna.outreach_cooldown_hrs,
                )))
                .child(el().w(84.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-maxt-in",
                    &s.dna.outreach_max_touches,
                    "3 max",
                    None,
                    |st: &mut WatchmanState| &mut st.dna.outreach_max_touches,
                ))),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(el().w(160.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-att-lbl",
                    &s.dna.outreach_attach_label,
                    "Attachment label",
                    None,
                    |st: &mut WatchmanState| &mut st.dna.outreach_attach_label,
                )))
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-att-url",
                    &s.dna.outreach_attach_url,
                    "Shared demo video / post / doc URL",
                    Some(&ic::LINK2),
                    |st: &mut WatchmanState| &mut st.dna.outreach_attach_url,
                )))
                .child(button(
                    t,
                    "dna-outreach-save-btn",
                    "Save Outreach DNA",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::SAVE),
                    None,
                    None,
                    |st: &mut WatchmanState| st.save_outreach_config_action(),
                )),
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
        .gap(8.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    // Display strictly separated Investor vs. User/Company counts using exact `BiStats` fields.
                    wrap_row(6.0)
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
                    row()
                        .center_y()
                        .gap(6.0)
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
        .child(
            text("Investors (VCs/Funds) and Users/Customer Companies are stored in strictly separate redb tables (`bi_investors` vs `bi_organizations`) and synced with distinct `pool` tags. Watchman automatically refreshes deltas every 6 hours.")
                .font(typo::small())
                .color(t.content_faint)
                .wrap(),
        );

    col()
        .w_full()
        .gap(16.0)
        .child(hb_bar)
        .child(form_surface(
            t,
            Some("Prospect Intelligence Graph (prospect_graph.redb — Investors & Users Separated)"),
            bi_card_body,
        ))
        .child(form_surface(
            t,
            Some("Outreach Projects, Research Sources & Target Audience"),
            target_body,
        ))
        .child(form_surface(
            t,
            Some("Booking Link, Timezone & Anti-Spam Cooldown"),
            cfg_body,
        ))
        .children(lead_graph_card)
        .child(form_surface(
            t,
            Some(&format!("Tracked Outreach Leads Database ({})", o.prospects.len())),
            leads_col,
        ))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies Settings › DNA › Agent › Outreach renders separated Prospect Intelligence Graph
    /// counters (`investors` vs `organizations`) cleanly without panicking.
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
        let _el = view(&s, &t, &kit);
        assert_eq!(s.dna.bi_stats.investors, 3120);
        assert_eq!(s.dna.bi_stats.organizations, 7450);
    }
}
