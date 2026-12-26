//! Settings › Worktrees — exact 1:1 port of `WorktreesSection`, `WorktreesPage.tsx`,
//! `CreateWorktreeDialog.tsx`, and `DeleteWorktreeDialog.tsx`.

#![forbid(unsafe_code)]

use std::path::Path;

use rune::{El, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::WorktreeInfo;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, SettingsTabDef, badge, button, dropdown, glass_card,
    glass_icon, glass_input, glass_modal, icon_button, info_tooltip, segment_button,
    segmented_tray, settings_group, settings_row, settings_tabs, toggle, wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{WatchmanState, WorktreesSettingsTab};

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tabs = [
        SettingsTabDef {
            id: "worktrees",
            label: "Worktrees",
            icon: &ic::FOLDER_TREE,
            description: Some("Manage additional Git worktrees for each project."),
        },
        SettingsTabDef {
            id: "cleanup",
            label: "Cleanup",
            icon: &ic::TRASH2,
            description: Some("Agents' worktrees are tidied away once their work is in."),
        },
    ];

    let tab_bar = settings_tabs(
        t,
        "wt-set",
        &tabs,
        s.wp_pages.worktrees_tab.id(),
        |st: &mut WatchmanState, id| {
            st.wp_pages.worktrees_tab = WorktreesSettingsTab::from_id(id);
        },
    );

    let body = match s.wp_pages.worktrees_tab {
        WorktreesSettingsTab::Worktrees => worktrees_tab(s, t, kit, overlays),
        WorktreesSettingsTab::Cleanup => cleanup_tab(s, t),
    };

    if s.wp_pages.wt_create_open {
        let mut popovers = Vec::new();
        let modal = create_worktree_modal(s, t, kit, &mut popovers);
        overlays.push(modal);
        overlays.extend(popovers);
    }
    if let Some(ref target) = s.wp_pages.wt_delete_target {
        overlays.push(delete_worktree_modal(s, target, t));
    }

    col()
        .key("settings-worktrees")
        .w_full()
        .min_w(0.0)
        .gap(16.0)
        .child(tab_bar)
        .child(body)
}

fn worktrees_tab(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let mut project_opts: Vec<DropdownOption> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for p in &s.engine.projects {
        if !p.path.is_empty() && !seen.iter().any(|x| x.eq_ignore_ascii_case(&p.path)) {
            seen.push(p.path.clone());
            project_opts.push(DropdownOption::simple(p.path.clone(), p.name.clone()));
        }
    }
    for p in &s.wp_pages.archived_projects {
        if !p.path.is_empty() && !seen.iter().any(|x| x.eq_ignore_ascii_case(&p.path)) {
            seen.push(p.path.clone());
            let lbl = if p.label.is_empty() { p.path.clone() } else { p.label.clone() };
            project_opts.push(DropdownOption::simple(p.path.clone(), format!("{lbl} (archived)")));
        }
    }

    let selected_path = if !s.wp_pages.wt_project_path.is_empty() {
        s.wp_pages.wt_project_path.clone()
    } else {
        s.current_project_cwd()
    };
    let selected_lbl = project_opts
        .iter()
        .find(|o| o.id.eq_ignore_ascii_case(&selected_path))
        .map(|o| o.label.clone())
        .unwrap_or_else(|| {
            if selected_path.is_empty() {
                "Select project…".into()
            } else {
                Path::new(&selected_path)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| selected_path.clone())
            }
        });

    let toolbar = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(8.0)
                .child(el().w(240.0).min_w(0.0).child(dropdown(
                    "wt-project-picker",
                    t,
                    kit,
                    overlays,
                    s.wp_pages.wt_project_dd_open,
                    Placement::BottomStart,
                    280.0,
                    Some("Project"),
                    selected_lbl,
                    Some(&ic::FOLDER),
                    true,
                    Some("Choose project to inspect Git worktrees"),
                    &project_opts,
                    &selected_path,
                    None,
                    |st: &mut WatchmanState| {
                        st.wp_pages.wt_project_dd_open = !st.wp_pages.wt_project_dd_open;
                    },
                    |st: &mut WatchmanState| st.wp_pages.wt_project_dd_open = false,
                    |st: &mut WatchmanState, id| st.select_worktrees_project_action(id),
                )))
                .child(button(
                    t,
                    "wt-create-open-btn",
                    "Create worktree",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::PLUS),
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        if st.wp_pages.wt_project_path.is_empty() {
                            st.wp_pages.wt_project_path = st.current_project_cwd();
                        }
                        if !st.wp_pages.wt_loaded {
                            st.refresh_worktrees_settings_action();
                        }
                        st.wp_pages.wt_create_error = None;
                        st.wp_pages.wt_create_open = true;
                    },
                )),
        )
        .child(button(
            t,
            "wt-refresh-btn",
            "Refresh",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::REFRESH),
            None,
            None,
            |st: &mut WatchmanState| st.refresh_worktrees_settings_action(),
        ));

    let extra_trees: Vec<&WorktreeInfo> = s
        .wp_pages
        .wt_trees
        .iter()
        .filter(|wt| !wt.is_main)
        .collect();

    let count_label = if extra_trees.is_empty() {
        "Project worktrees".to_string()
    } else if extra_trees.len() == 1 {
        "1 worktree".to_string()
    } else {
        format!("{} worktrees", extra_trees.len())
    };

    let summary_row = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .gap(6.0)
        .child(text(count_label).font(typo::small()).color(t.content_muted))
        .child(info_tooltip(
            t,
            "Sessions can share a worktree. Deleting one keeps its sessions by default and discards uncommitted changes. Its branch and commits are kept.",
        ));

    let list_el = if selected_path.is_empty() {
        glass_card(
            t,
            col().w_full().padding(18.0).child(
                text("Add a project to manage its worktrees.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else if extra_trees.is_empty() {
        glass_card(
            t,
            col()
                .key("wt-empty-card")
                .w_full()
                .padding(24.0)
                .items_center()
                .gap(6.0)
                .child(glass_icon(t, &ic::FOLDER_TREE, 20.0, t.content_faint))
                .child(text("No additional worktrees").font(typo::body_medium()).color(t.content))
                .child(
                    text("Create a worktree to work on another branch in a separate folder.")
                        .font(typo::small())
                        .color(t.content_muted),
                ),
        )
    } else {
        let rows: Vec<El> = extra_trees
            .into_iter()
            .enumerate()
            .map(|(i, tree)| {
                let wt_name = Path::new(&tree.path)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| tree.path.clone());
                let sess_count = s
                    .deep
                    .indexed_sessions
                    .iter()
                    .filter(|e| e.project_path.eq_ignore_ascii_case(&tree.path))
                    .count();
                let branch_line = if tree.branch.starts_with("detached@") || tree.branch.is_empty() {
                    format!("Detached at {}", tree.branch.trim_start_matches("detached@"))
                } else {
                    format!("Current branch: {}", tree.branch)
                };
                let status_lbl = if tree.dirty {
                    format!("Uncommitted changes ({} files)", tree.changed_files)
                } else {
                    "Clean".to_string()
                };
                let p_open = tree.path.clone();
                let tree_del = tree.clone();
                row()
                    .key(format!("wt-row-{i}"))
                    .w_full()
                    .min_w(0.0)
                    .padding(14.0)
                    .gap(12.0)
                    .child(el().pt(2.0).child(glass_icon(t, &ic::FOLDER_TREE, 16.0, t.content_muted)))
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(4.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(8.0)
                                    .child(text(wt_name).font(typo::body_medium()).color(t.content))
                                    .child(badge(
                                        t,
                                        status_lbl,
                                        if tree.dirty { t.skill } else { t.sage },
                                    )),
                            )
                            .child(
                                row()
                                    .center_y()
                                    .gap(6.0)
                                    .child(glass_icon(t, &ic::GIT_BRANCH, 12.0, t.content_faint))
                                    .child(
                                        text(branch_line)
                                            .font(typo::mono())
                                            .color(t.content_secondary)
                                            .truncate(),
                                    ),
                            )
                            .child(
                                text(format!(
                                    "{sess_count} session{} in this worktree · {}",
                                    if sess_count == 1 { "" } else { "s" },
                                    tree.path
                                ))
                                .font(typo::small())
                                .color(t.content_faint)
                                .truncate(),
                            ),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(icon_button(
                                t,
                                format!("wt-open-folder-{i}"),
                                &ic::FOLDER_OPEN,
                                "Reveal folder",
                                26.0,
                                false,
                                false,
                                move |_: &mut WatchmanState| {
                                    let _ = watchman_engine::open_folder_in_explorer(&p_open);
                                },
                            ))
                            .child(icon_button(
                                t,
                                format!("wt-delete-btn-{i}"),
                                &ic::TRASH2,
                                "Delete worktree",
                                26.0,
                                false,
                                false,
                                move |st: &mut WatchmanState| {
                                    st.wp_pages.wt_delete_sessions = false;
                                    st.wp_pages.wt_delete_error = None;
                                    st.wp_pages.wt_delete_target = Some(tree_del.clone());
                                },
                            )),
                    )
            })
            .collect();
        settings_group(t, None, rows)
    };

    let default_root = (!selected_path.is_empty()).then(|| {
        let root = watchman_engine::default_worktrees_root(&selected_path);
        let root_open = root.clone();
        row()
            .w_full()
            .min_w(0.0)
            .center_y()
            .gap(8.0)
            .child(
                text(format!("New worktrees folder: {root}"))
                    .font(typo::small())
                    .color(t.content_faint)
                    .grow(1.0)
                    .min_w(0.0)
                    .truncate(),
            )
            .child(icon_button(
                t,
                "wt-open-default-root",
                &ic::FOLDER_OPEN,
                "Open default worktrees folder",
                24.0,
                false,
                false,
                move |_: &mut WatchmanState| {
                    let _ = watchman_engine::open_folder_in_explorer(&root_open);
                },
            ))
    });

    col()
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .child(toolbar)
        .child(summary_row)
        .children(s.wp_pages.wt_error.as_ref().map(|e| {
            text(e.clone()).font(typo::small()).color(t.danger).wrap()
        }))
        .child(list_el)
        .children(default_root)
}

fn cleanup_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    settings_group(
        t,
        Some("Finished worktrees"),
        vec![settings_row(
            t,
            "Remove finished worktrees",
            Some("An agent's worktree is removed once its work is merged, squashed, or cherry-picked with no uncommitted changes and no open conversation. Worktrees you made yourself are never removed."),
            toggle(
                t,
                "wt-clean-finished-toggle",
                "Remove finished worktrees",
                s.wp_pages.wt_clean_finished,
                |st: &mut WatchmanState, _| {
                    let next = !st.wp_pages.wt_clean_finished;
                    st.toggle_clean_finished_worktrees_action(next);
                },
            ),
        )],
    )
}

fn create_worktree_modal(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let mut base_opts = vec![DropdownOption::simple("HEAD", "Current commit (HEAD)")];
    for b in s.wp_pages.wt_branches.iter().take(40) {
        base_opts.push(DropdownOption::simple(b.clone(), b.clone()));
    }
    let current_base = if s.wp_pages.wt_create_base.is_empty() {
        "HEAD".to_string()
    } else {
        s.wp_pages.wt_create_base.clone()
    };

    let mut body = col()
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .child(segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "wt-cr-mode-new",
                    "Create a new branch",
                    !s.wp_pages.wt_create_existing,
                    |st: &mut WatchmanState, _| st.wp_pages.wt_create_existing = false,
                ),
                segment_button(
                    t,
                    "wt-cr-mode-existing",
                    "Use an existing local branch",
                    s.wp_pages.wt_create_existing,
                    |st: &mut WatchmanState, _| st.wp_pages.wt_create_existing = true,
                ),
            ],
        ))
        .child(glass_input(
            t,
            kit,
            "wt-cr-branch-in",
            &s.wp_pages.wt_create_branch_in,
            if s.wp_pages.wt_create_existing {
                "Existing local branch name"
            } else {
                "feature/my-task"
            },
            Some(&ic::GIT_BRANCH),
            |st: &mut WatchmanState| &mut st.wp_pages.wt_create_branch_in,
        ));

    if s.wp_pages.wt_create_existing && !s.wp_pages.wt_branches.is_empty() {
        let local_chips = wrap_row(6.0).children(
            s.wp_pages
                .wt_branches
                .iter()
                .filter(|b| !b.contains('/'))
                .take(8)
                .map(|b| {
                    let b_val = b.clone();
                    button(
                        t,
                        format!("wt-cr-pick-{b}"),
                        b.clone(),
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::GIT_BRANCH),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.wp_pages.wt_create_branch_in.text = b_val.clone();
                        },
                    )
                }),
        );
        body = body.child(local_chips);
    }

    if !s.wp_pages.wt_create_existing {
        body = body.child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .gap(8.0)
                .child(text("Start from").font(typo::small()).color(t.content_muted))
                .child(el().grow(1.0).min_w(0.0).child(dropdown(
                    "wt-cr-base-dd",
                    t,
                    kit,
                    overlays,
                    s.wp_pages.wt_create_base_dd_open,
                    Placement::BottomStart,
                    280.0,
                    Some("Start from ref"),
                    current_base.clone(),
                    Some(&ic::GIT_BRANCH),
                    true,
                    None,
                    &base_opts,
                    &current_base,
                    None,
                    |st: &mut WatchmanState| {
                        st.wp_pages.wt_create_base_dd_open = !st.wp_pages.wt_create_base_dd_open;
                    },
                    |st: &mut WatchmanState| st.wp_pages.wt_create_base_dd_open = false,
                    |st: &mut WatchmanState, id| {
                        st.wp_pages.wt_create_base = id;
                        st.wp_pages.wt_create_base_dd_open = false;
                    },
                ))),
        );
    }

    body = body.child(settings_row(
        t,
        "Copy .worktreeinclude setup files",
        Some("Copies listed local env/config files from the main checkout into the new worktree."),
        toggle(
            t,
            "wt-cr-setup-toggle",
            "Copy setup files",
            s.wp_pages.wt_create_run_setup,
            |st: &mut WatchmanState, _| {
                st.wp_pages.wt_create_run_setup = !st.wp_pages.wt_create_run_setup;
            },
        ),
    ));

    if let Some(ref err) = s.wp_pages.wt_create_error {
        body = body.child(text(err.clone()).font(typo::small()).color(t.danger).wrap());
    }

    let footer = row()
        .w_full()
        .justify_end()
        .gap(8.0)
        .child(button(
            t,
            "wt-cr-cancel",
            "Cancel",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.wp_pages.wt_create_open = false,
        ))
        .child(button(
            t,
            "wt-cr-submit",
            "Create worktree",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::PLUS),
            None,
            None,
            |st: &mut WatchmanState| st.create_worktree_modal_submit_action(),
        ));

    glass_modal(
        "wt-create-modal",
        t,
        "Create worktree",
        Some("Work on another branch in a separate folder without disturbing your current checkout."),
        500.0,
        body,
        Some(footer),
        |st: &mut WatchmanState| st.wp_pages.wt_create_open = false,
    )
}

fn delete_worktree_modal(s: &WatchmanState, tree: &WorktreeInfo, t: &WatchmanTheme) -> El {
    let sess_count = s
        .deep
        .indexed_sessions
        .iter()
        .filter(|e| e.project_path.eq_ignore_ascii_case(&tree.path))
        .count();

    let mut consequences = col()
        .w_full()
        .min_w(0.0)
        .padding(12.0)
        .gap(8.0)
        .radius(8.0)
        .fill(t.selection_subtle)
        .border(t.hair, t.stroke)
        .child(
            text(tree.path.clone())
                .font(typo::mono())
                .color(t.content_secondary)
                .w_full()
                .wrap(),
        );

    if sess_count > 0 {
        consequences = consequences.child(
            text(format!(
                "{sess_count} session{} using this worktree will be {}.",
                if sess_count == 1 { "" } else { "s" },
                if s.wp_pages.wt_delete_sessions {
                    "permanently deleted"
                } else {
                    "kept"
                }
            ))
            .font(typo::small())
            .color(if s.wp_pages.wt_delete_sessions { t.danger } else { t.content_secondary })
            .wrap(),
        );
    }
    if tree.dirty {
        consequences = consequences.child(
            text("All uncommitted and untracked changes in this folder will be discarded.")
                .font(typo::small())
                .color(t.skill)
                .wrap(),
        );
    }
    consequences = consequences.child(
        text(format!(
            "The {} branch and its commits are kept.",
            if tree.branch.is_empty() { "Git" } else { tree.branch.as_str() }
        ))
        .font(typo::small())
        .color(t.content_secondary)
        .wrap(),
    );

    let mut body = col()
        .w_full()
        .min_w(0.0)
        .gap(10.0)
        .child(
            text("This permanently deletes the working copy and everything inside it.")
                .font(typo::small())
                .color(t.content_secondary),
        )
        .child(consequences);

    if sess_count > 0 {
        body = body.child(settings_row(
            t,
            "Also delete associated sessions",
            None,
            toggle(
                t,
                "wt-del-sessions-toggle",
                "Also delete associated sessions",
                s.wp_pages.wt_delete_sessions,
                |st: &mut WatchmanState, _| {
                    st.wp_pages.wt_delete_sessions = !st.wp_pages.wt_delete_sessions;
                },
            ),
        ));
    }

    if let Some(ref err) = s.wp_pages.wt_delete_error {
        body = body.child(text(err.clone()).font(typo::small()).color(t.danger).wrap());
    }

    let footer = row()
        .w_full()
        .justify_end()
        .gap(8.0)
        .child(button(
            t,
            "wt-del-cancel",
            "Cancel",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.wp_pages.wt_delete_target = None,
        ))
        .child(button(
            t,
            "wt-del-confirm",
            "Delete worktree",
            ButtonKind::Danger,
            ButtonSize::Sm,
            Some(&ic::TRASH2),
            None,
            None,
            |st: &mut WatchmanState| st.confirm_delete_worktree_action(),
        ));

    glass_modal(
        "wt-delete-modal",
        t,
        "Delete worktree?",
        None,
        480.0,
        body,
        Some(footer),
        |st: &mut WatchmanState| st.wp_pages.wt_delete_target = None,
    )
}
