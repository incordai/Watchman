//! Settings › Skills (`SkillsPage.tsx` 1:1 pure-Rust GPU port).
//! 3 compact left-aligned icon tabs:
//! - `Installed` — Search filter + live `GET /memory/skills` catalog with Enable/Disable (`POST /memory/skills/enable`)
//! - `Create` — Add custom skill form (`POST /memory/skills/add`)
//! - `Tasks` — Live project tasks (`GET /memory/tasks`) + Create task blackboard (`POST /memory/tasks`)

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, form_surface, glass_card, glass_input,
    glass_textarea, icon_button, settings_group, settings_row, settings_tabs, toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{SkillsSettingsTab, WatchmanState};

const SKILLS_TABS: [SettingsTabDef; 3] = [
    SettingsTabDef {
        id: "installed",
        label: "Installed",
        icon: &ic::FILE_CODE,
        description: Some("Skills loaded for this project from inmem GET /memory/skills."),
    },
    SettingsTabDef {
        id: "create",
        label: "Create",
        icon: &ic::PLUS,
        description: Some("Add a new reusable agent skill stored in inmem."),
    },
    SettingsTabDef {
        id: "tasks",
        label: "Tasks",
        icon: &ic::CHECK_CIRCLE,
        description: Some("Tracked task blackboards for this project (GET/POST /memory/tasks)."),
    },
];

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let tab = s.agent_sec.skills_tab;
    let active_id = match tab {
        SkillsSettingsTab::Installed => "installed",
        SkillsSettingsTab::Create => "create",
        SkillsSettingsTab::Tasks => "tasks",
    };

    let tab_row = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(settings_tabs(
            t,
            "skills-set",
            &SKILLS_TABS,
            active_id,
            |st: &mut WatchmanState, id| {
                st.agent_sec.skills_tab = match id {
                    "create" => SkillsSettingsTab::Create,
                    "tasks" => SkillsSettingsTab::Tasks,
                    _ => SkillsSettingsTab::Installed,
                };
            },
        ))
        .child(button(
            t,
            "skills-refresh",
            "Refresh",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::REFRESH_CW),
            None,
            Some("Reload skills and tasks from inmem over HTTP"),
            |st: &mut WatchmanState| st.refresh_skills_settings(),
        ));

    let body = match tab {
        SkillsSettingsTab::Installed => installed_tab(s, t, kit),
        SkillsSettingsTab::Create => create_tab(s, t, kit),
        SkillsSettingsTab::Tasks => tasks_tab(s, t, kit),
    };

    col()
        .key("settings-skills-page")
        .w_full()
        .gap(14.0)
        .child(tab_row)
        .child(body)
}

fn installed_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let q = s.agent_sec.skills_search.text.trim().to_lowercase();
    let list: Vec<_> = s
        .agent_sec
        .skills_list
        .iter()
        .filter(|sk| {
            q.is_empty()
                || sk.name.to_lowercase().contains(&q)
                || sk.description.to_lowercase().contains(&q)
                || sk.category.to_lowercase().contains(&q)
        })
        .collect();

    let search_bar = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            el().w(260.0).child(glass_input(
                t,
                kit,
                "skills-search-in",
                &s.agent_sec.skills_search,
                "Filter skills…",
                Some(&ic::SEARCH),
                |st: &mut WatchmanState| &mut st.agent_sec.skills_search,
            )),
        )
        .child(badge(t, format!("{} skills", list.len()), t.accent));

    let viewed_skill = s
        .agent_sec
        .skill_view_name
        .as_deref()
        .and_then(|vn| s.agent_sec.skills_list.iter().find(|sk| sk.name == vn));

    let rows: Vec<El> = if !list.is_empty() {
        list.into_iter()
            .map(|sk| {
                let path = sk.path.clone();
                let next_en = !sk.enabled;
                let sk_name_v = sk.name.clone();
                let is_viewed = s.agent_sec.skill_view_name.as_deref() == Some(sk.name.as_str());
                let desc = if sk.description.is_empty() {
                    sk.path.as_str()
                } else {
                    sk.description.as_str()
                };
                settings_row(
                    t,
                    sk.name.clone(),
                    Some(desc),
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(badge(t, sk.category.clone(), t.accent))
                        .child(icon_button(
                            t,
                            format!("skill-view-{}", sk.name),
                            &ic::EYE,
                            "View skill details",
                            26.0,
                            is_viewed,
                            false,
                            move |st: &mut WatchmanState| {
                                st.agent_sec.skill_view_name =
                                    if st.agent_sec.skill_view_name.as_deref()
                                        == Some(sk_name_v.as_str())
                                    {
                                        None
                                    } else {
                                        Some(sk_name_v.clone())
                                    };
                            },
                        ))
                        .child(toggle(
                            t,
                            format!("skill-en-{}", sk.name),
                            sk.name.clone(),
                            sk.enabled,
                            move |st: &mut WatchmanState, _| {
                                st.toggle_skill_enabled_action(path.clone(), next_en);
                            },
                        )),
                )
            })
            .collect()
    } else if !s.host.skills.is_empty() {
        s.host
            .skills
            .iter()
            .map(|sk| {
                settings_row(
                    t,
                    sk.name.clone(),
                    Some(sk.path.as_str()),
                    badge(t, "skill", t.accent),
                )
            })
            .collect()
    } else {
        vec![settings_row(
            t,
            "No skills discovered yet",
            Some("Start inmem (:9180) and click Refresh, or create a skill under the Create tab."),
            badge(t, "0 skills", t.content_faint),
        )]
    };

    let mut out = col()
        .key("skills-set-panel-installed")
        .w_full()
        .gap(12.0)
        .child(search_bar);

    if let Some(vs) = viewed_skill {
        out = out.child(
            el().key("skill-view-panel").w_full().child(glass_card(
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
                                    .child(text(vs.name.clone()).font(typo::title()).color(t.content).truncate())
                                    .child(badge(t, vs.category.clone(), t.accent)),
                            )
                            .child(icon_button(
                                t,
                                "skill-panel-close",
                                &ic::X,
                                "Close skill preview",
                                26.0,
                                false,
                                false,
                                |st: &mut WatchmanState| st.agent_sec.skill_view_name = None,
                            )),
                    )
                    .child(
                        text(if vs.description.is_empty() {
                            "No description provided.".to_string()
                        } else {
                            vs.description.clone()
                        })
                        .font(typo::body())
                        .color(t.content)
                        .w_full()
                        .wrap(),
                    )
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .justify_between()
                            .gap(8.0)
                            .child(
                                text(vs.path.clone())
                                    .font(typo::mono())
                                    .color(t.content_faint)
                                    .grow(1.0)
                                    .shrink()
                                    .min_w(0.0)
                                    .truncate(),
                            )
                            .child({
                                let p_cp = vs.path.clone();
                                let p_op = vs.path.clone();
                                let p_pr = vs.path.clone();
                                let p_ed = vs.path.clone();
                                let editing_this = s.deep.skill_edit_path.as_deref()
                                    == Some(vs.path.as_str());
                                row()
                                    .shrink_by(0.0)
                                    .center_y()
                                    .gap(6.0)
                                    .child(button(
                                        t,
                                        "skill-panel-edit-md",
                                        if editing_this { "Close Editor" } else { "Edit SKILL.md" },
                                        if editing_this {
                                            ButtonKind::ActiveAccent
                                        } else {
                                            ButtonKind::Secondary
                                        },
                                        ButtonSize::Xs,
                                        Some(&ic::FILE_CODE),
                                        None,
                                        Some("Inspect and edit the underlying SKILL.md instructions"),
                                        move |st: &mut WatchmanState| {
                                            st.open_skill_md_editor_action(p_ed.clone());
                                        },
                                    ))
                                    .child(button(
                                        t,
                                        "skill-panel-assign-project",
                                        "Assign to Project",
                                        ButtonKind::Primary,
                                        ButtonSize::Xs,
                                        Some(&ic::FOLDER),
                                        None,
                                        Some("POST /memory/skills/project for active workspace"),
                                        move |st: &mut WatchmanState| {
                                            st.assign_skill_to_project_action(p_pr.clone());
                                        },
                                    ))
                                    .child(button(
                                        t,
                                        "skill-panel-copy-path",
                                        "Copy Path",
                                        ButtonKind::Secondary,
                                        ButtonSize::Xs,
                                        Some(&ic::COPY),
                                        None,
                                        None,
                                        move |st: &mut WatchmanState| {
                                            let _ = watchman_engine::copy_to_clipboard(&p_cp);
                                            st.push_notice(
                                                watchman_kit::NoticeKind::Info,
                                                "Skill path copied",
                                                None,
                                                Some("skills"),
                                            );
                                        },
                                    ))
                                    .child(button(
                                        t,
                                        "skill-panel-open-dir",
                                        "Open Folder",
                                        ButtonKind::Secondary,
                                        ButtonSize::Xs,
                                        Some(&ic::FOLDER_OPEN),
                                        None,
                                        None,
                                        move |_st: &mut WatchmanState| {
                                            let parent = std::path::Path::new(&p_op)
                                                .parent()
                                                .map(|p| p.to_string_lossy().to_string())
                                                .unwrap_or_else(|| p_op.clone());
                                            let _ = watchman_engine::open_folder_in_explorer(&parent);
                                        },
                                    ))
                            }),
                    )
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .gap(6.0)
                            .child(
                                text("Category:")
                                    .font(typo::small())
                                    .color(t.content_muted),
                            )
                            .children(
                                ["workflow", "coding", "research", "general"]
                                    .into_iter()
                                    .map(|cat| {
                                        let active = vs.category.eq_ignore_ascii_case(cat);
                                        let p_cat = vs.path.clone();
                                        let c_owned = cat.to_string();
                                        button(
                                            t,
                                            format!("skill-panel-cat-{cat}"),
                                            cat,
                                            if active {
                                                ButtonKind::Primary
                                            } else {
                                                ButtonKind::Ghost
                                            },
                                            ButtonSize::Xs,
                                            None,
                                            None,
                                            Some("POST /memory/skills/category"),
                                            move |st: &mut WatchmanState| {
                                                st.set_skill_category_action(
                                                    p_cat.clone(),
                                                    c_owned.clone(),
                                                );
                                            },
                                        )
                                    }),
                            ),
                    )
                    .children((s.deep.skill_edit_path.as_deref() == Some(vs.path.as_str())).then(|| {
                        col()
                            .key("skill-md-editor-box")
                            .w_full()
                            .gap(8.0)
                            .child(glass_textarea(
                                kit,
                                &s.deep.skill_edit_buf,
                                "# SKILL.md instructions…",
                                10,
                                28,
                                |st: &mut WatchmanState| &mut st.deep.skill_edit_buf,
                                |_, _, _| false,
                            ))
                            .child(
                                row()
                                    .w_full()
                                    .justify_end()
                                    .gap(8.0)
                                    .child(button(
                                        t,
                                        "skill-md-cancel",
                                        "Cancel",
                                        ButtonKind::Secondary,
                                        ButtonSize::Xs,
                                        None,
                                        None,
                                        None,
                                        |st: &mut WatchmanState| {
                                            st.deep.skill_edit_path = None;
                                        },
                                    ))
                                    .child(button(
                                        t,
                                        "skill-md-save",
                                        "Save SKILL.md",
                                        ButtonKind::Primary,
                                        ButtonSize::Xs,
                                        Some(&ic::CHECK),
                                        None,
                                        Some("Write updated SKILL.md back to disk"),
                                        |st: &mut WatchmanState| st.save_skill_md_editor_action(),
                                    )),
                            )
                    })),
            )),
        );
    }

    out.child(settings_group(t, Some("Discovered skills"), rows))
}

fn create_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    col()
        .key("skills-set-panel-create")
        .w_full()
        .child(form_surface(
            t,
            Some("Create a new skill (POST /memory/skills/add)"),
            col()
                .w_full()
                .gap(10.0)
                .child(
                    row()
                        .w_full()
                        .gap(8.0)
                        .child(
                            el().w(220.0).child(glass_input(
                                t,
                                kit,
                                "skill-new-name",
                                &s.agent_sec.skill_name_in,
                                "Skill name (e.g. rust-audit)",
                                None,
                                |st: &mut WatchmanState| &mut st.agent_sec.skill_name_in,
                            )),
                        )
                        .child(
                            el().grow(1.0).shrink().min_w(0.0).child(glass_input(
                                t,
                                kit,
                                "skill-new-desc",
                                &s.agent_sec.skill_desc_in,
                                "Short description of when agents should use it",
                                None,
                                |st: &mut WatchmanState| &mut st.agent_sec.skill_desc_in,
                            )),
                        ),
                )
                .child(glass_input(
                    t,
                    kit,
                    "skill-new-body",
                    &s.agent_sec.skill_body_in,
                    "Skill instructions / workflow steps…",
                    None,
                    |st: &mut WatchmanState| &mut st.agent_sec.skill_body_in,
                ))
                .child(
                    row()
                        .w_full()
                        .justify_between()
                        .center_y()
                        .child(
                            text("Saved directly to inmem's managed skill store for this workspace.")
                                .font(typo::small())
                                .color(t.content_muted),
                        )
                        .child(button(
                            t,
                            "skill-create-submit",
                            "Add Skill",
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(&ic::PLUS),
                            None,
                            None,
                            |st: &mut WatchmanState| st.create_skill_action(),
                        )),
                ),
        ))
}

fn tasks_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let rows: Vec<El> = if s.host.tasks.is_empty() {
        vec![settings_row(
            t,
            "No tracked tasks for this project",
            Some("GET /memory/tasks"),
            badge(t, "0 tasks", t.content_faint),
        )]
    } else {
        s.host
            .tasks
            .iter()
            .map(|tk| {
                settings_row(
                    t,
                    if tk.title.is_empty() {
                        tk.id.clone()
                    } else {
                        tk.title.clone()
                    },
                    Some(tk.id.as_str()),
                    badge(t, tk.status.clone(), t.sage),
                )
            })
            .collect()
    };

    let form = form_surface(
        t,
        Some("Create task blackboard (POST /memory/tasks)"),
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(
                el().w(220.0).child(glass_input(
                    t,
                    kit,
                    "skill-task-title",
                    &s.agent_sec.task_title_in,
                    "Task title…",
                    None,
                    |st: &mut WatchmanState| &mut st.agent_sec.task_title_in,
                )),
            )
            .child(
                el().grow(1.0).shrink().min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "skill-task-goal",
                    &s.agent_sec.task_goal_in,
                    "Goal / acceptance criteria…",
                    None,
                    |st: &mut WatchmanState| &mut st.agent_sec.task_goal_in,
                )),
            )
            .child(button(
                t,
                "skill-task-create-btn",
                "Create Task",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLUS),
                None,
                None,
                |st: &mut WatchmanState| st.create_skill_task_action(),
            )),
    );

    col()
        .key("skills-set-panel-tasks")
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("Tracked tasks"), rows))
        .child(form)
}
