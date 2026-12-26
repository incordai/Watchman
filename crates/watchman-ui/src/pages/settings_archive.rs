//! Settings › Archive — exact 1:1 port of `ArchivePage` in
//! `D:\Projects\watchman\src\features\settings\ui\SettingsArchiveAndWorktrees.tsx`:
//! - `Projects` tab: archived projects with Open Folder, Restore, and Delete confirmation modal.
//! - `Conversations` tab: "Show archived in the sidebar" toggle, search & bundle export, and
//!   archived conversations with Open, Unarchive/Restore, and Delete.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, SettingsTabDef, badge, button, glass_card, glass_input, glass_modal,
    icon_button, settings_group, settings_row, settings_tabs, toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{ArchiveSettingsTab, Page, WatchmanState};

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let tabs = [
        SettingsTabDef {
            id: "projects",
            label: "Projects",
            icon: &ic::FOLDER,
            description: Some("Archive a project from the rail to keep its chats without listing it in the sidebar."),
        },
        SettingsTabDef {
            id: "conversations",
            label: "Conversations",
            icon: &ic::MESSAGE_SQUARE,
            description: Some("Archived conversations in your projects, plus cloud bundle export."),
        },
    ];

    let tab_bar = settings_tabs(
        t,
        "archive-set",
        &tabs,
        s.wp_pages.archive_tab.id(),
        |st: &mut WatchmanState, id| {
            st.wp_pages.archive_tab = ArchiveSettingsTab::from_id(id);
        },
    );

    let body = match s.wp_pages.archive_tab {
        ArchiveSettingsTab::Projects => projects_tab(s, t),
        ArchiveSettingsTab::Conversations => conversations_tab(s, t, kit),
    };

    if let Some(ref target) = s.wp_pages.confirm_delete_archived {
        let p_del = target.path.clone();
        let lbl = if target.label.is_empty() {
            target.path.clone()
        } else {
            target.label.clone()
        };
        overlays.push(glass_modal(
            "archive-remove-project-modal",
            t,
            format!("Remove \"{lbl}\"?"),
            Some("This removes the archived project from Watchman. Your files on disk are not deleted."),
            460.0,
            col().w_full().min_w(0.0).child(
                text(target.path.clone())
                    .font(typo::mono())
                    .color(t.content_secondary)
                    .w_full()
                    .wrap(),
            ),
            Some(
                row()
                    .w_full()
                    .justify_end()
                    .gap(8.0)
                    .child(button(
                        t,
                        "archive-rm-cancel",
                        "Cancel",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.wp_pages.confirm_delete_archived = None,
                    ))
                    .child(button(
                        t,
                        "archive-rm-confirm",
                        "Delete",
                        ButtonKind::Danger,
                        ButtonSize::Sm,
                        Some(&ic::TRASH2),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.delete_archived_project_action(p_del.clone()),
                    )),
            ),
            |st: &mut WatchmanState| st.wp_pages.confirm_delete_archived = None,
        ));
    }

    col()
        .key("settings-archive")
        .w_full()
        .min_w(0.0)
        .gap(16.0)
        .child(tab_bar)
        .child(body)
}

fn projects_tab(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let rows: Vec<El> = if s.wp_pages.archived_projects.is_empty() {
        vec![col().w_full().padding(14.0).child(
            text("No archived projects.")
                .font(typo::small())
                .color(t.content_muted),
        )]
    } else {
        s.wp_pages
            .archived_projects
            .iter()
            .enumerate()
            .map(|(i, proj)| {
                let lbl = if proj.label.is_empty() {
                    proj.path.clone()
                } else {
                    proj.label.clone()
                };
                let p_open = proj.path.clone();
                let p_restore = proj.path.clone();
                let p_confirm = proj.clone();
                settings_row(
                    t,
                    lbl,
                    Some(proj.path.as_str()),
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(icon_button(
                            t,
                            format!("archive-proj-open-{i}"),
                            &ic::FOLDER_OPEN,
                            "Open project folder",
                            26.0,
                            false,
                            false,
                            move |_: &mut WatchmanState| {
                                let _ = watchman_engine::open_folder_in_explorer(&p_open);
                            },
                        ))
                        .child(button(
                            t,
                            format!("archive-proj-restore-{i}"),
                            "Restore",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| st.restore_archived_project_action(p_restore.clone()),
                        ))
                        .child(button(
                            t,
                            format!("archive-proj-del-{i}"),
                            "Delete",
                            ButtonKind::Danger,
                            ButtonSize::Xs,
                            None,
                            None,
                            None,
                            move |st: &mut WatchmanState| {
                                st.wp_pages.confirm_delete_archived = Some(p_confirm.clone());
                            },
                        )),
                )
            })
            .collect()
    };

    let header_bar = (!s.wp_pages.archived_projects.is_empty()).then(|| {
        row()
            .w_full()
            .center_y()
            .justify_between()
            .child(
                text(format!(
                    "{} archived project(s)",
                    s.wp_pages.archived_projects.len()
                ))
                .font(typo::small())
                .color(t.content_muted),
            )
            .child(button(
                t,
                "archive-proj-clear-all",
                "Clear all",
                ButtonKind::Danger,
                ButtonSize::Xs,
                Some(&ic::TRASH2),
                None,
                Some("Permanently remove all archived projects from Watchman"),
                |st: &mut WatchmanState| st.clear_all_archived_projects_action(),
            ))
    });

    col()
        .w_full()
        .min_w(0.0)
        .gap(10.0)
        .children(header_bar)
        .child(settings_group(t, Some("Archived projects"), rows))
}

fn conversations_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let active_proj_path = s
        .current_project()
        .map(|p| p.path.trim().to_string())
        .filter(|p| !p.is_empty());
    let active_proj = s
        .current_project()
        .map(|p| s.project_display_name(p))
        .filter(|n| !n.trim().is_empty());
    let group_title = match active_proj {
        Some(name) => format!("Archived in {name}"),
        None => "Archived conversations".into(),
    };

    let q = s.deep.archive_search.text.trim().to_ascii_lowercase();
    let entries: Vec<_> = s
        .deep
        .indexed_sessions
        .iter()
        .filter(|e| {
            // When viewing a specific active project, ONLY list conversations belonging to it
            // (never show unrelated or removed-project sessions under "Archived in <project>").
            let project_ok = match active_proj_path.as_deref() {
                Some(cur_path) => {
                    !e.project_path.trim().is_empty()
                        && watchman_engine::same_project_ref(&e.project_path, cur_path)
                }
                None => {
                    e.project_path.trim().is_empty()
                        || std::path::Path::new(&e.project_path).is_dir()
                }
            };
            project_ok
                && (q.is_empty()
                    || e.title.to_ascii_lowercase().contains(&q)
                    || e.id.to_ascii_lowercase().contains(&q)
                    || e.project_path.to_ascii_lowercase().contains(&q))
        })
        .take(40)
        .collect();

    let bar = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .gap(8.0)
        .child(el().grow(1.0).min_w(0.0).child(glass_input(
            t,
            kit,
            "archive-search-in",
            &s.deep.archive_search,
            "Search indexed & archived conversations…",
            Some(&ic::SEARCH),
            |st: &mut WatchmanState| &mut st.deep.archive_search,
        )))
        .child(button(
            t,
            "archive-export-bundle",
            "Export Bundle",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::ARCHIVE),
            None,
            None,
            |st: &mut WatchmanState| st.export_first_session_bundle_action(),
        ))
        .children(
            s.deep
                .indexed_sessions
                .iter()
                .any(|e| e.archived)
                .then(|| {
                    button(
                        t,
                        "archive-sessions-clear-all",
                        "Clear archived",
                        ButtonKind::Danger,
                        ButtonSize::Sm,
                        Some(&ic::TRASH2),
                        None,
                        Some("Permanently delete all archived conversations"),
                        |st: &mut WatchmanState| st.clear_all_archived_sessions_action(),
                    )
                }),
        );

    let bundle_banner = s.deep.last_bundle_path.as_ref().map(|p| {
        glass_card(
            t,
            col().w_full().min_w(0.0).padding(12.0).child(
                text(format!("Last exported cloud bundle: {p}"))
                    .font(typo::mono())
                    .color(t.sage)
                    .w_full()
                    .wrap(),
            ),
        )
    });

    let mut rows = vec![settings_row(
        t,
        "Show archived in the sidebar",
        Some("Keep archived conversations listed alongside the active ones."),
        toggle(
            t,
            "archive-show-sidebar",
            "Show archived in the sidebar",
            s.wp_pages.show_archived_in_sidebar,
            |st: &mut WatchmanState, _| {
                st.wp_pages.show_archived_in_sidebar = !st.wp_pages.show_archived_in_sidebar;
            },
        ),
    )];

    if entries.is_empty() {
        rows.push(col().w_full().padding(14.0).child(
            text("No archived conversations in this project.")
                .font(typo::small())
                .color(t.content_muted),
        ));
    } else {
        for e in entries {
            let id_open = e.id.clone();
            let id_toggle = e.id.clone();
            let id_del = e.id.clone();
            let next_arch = !e.archived;
            rows.push(settings_row(
                t,
                e.title.clone(),
                Some(e.project_path.as_str()),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(badge(
                        t,
                        if e.archived { "archived" } else { "active" },
                        if e.archived { t.content_muted } else { t.sage },
                    ))
                    .child(button(
                        t,
                        format!("archive-open-{}", e.id),
                        "Open",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.settings_open = false;
                            if let Some(pos) = st.sessions.iter().position(|s| s.id == id_open) {
                                st.active_session = pos;
                                if let Some(tab) = st.active_workspace_tab_mut() {
                                    tab.session_id = Some(id_open.clone());
                                }
                            }
                            st.navigate(Page::Workspace);
                        },
                    ))
                    .child(button(
                        t,
                        format!("archive-toggle-{}", e.id),
                        if e.archived { "Unarchive" } else { "Archive" },
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.toggle_session_archive_action(id_toggle.clone(), next_arch);
                        },
                    ))
                    .child(button(
                        t,
                        format!("archive-del-{}", e.id),
                        "Delete",
                        ButtonKind::Danger,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.delete_archived_session_action(id_del.clone());
                        },
                    )),
            ));
        }
    }

    col()
        .key("settings-deep-archive")
        .w_full()
        .min_w(0.0)
        .gap(14.0)
        .child(bar)
        .children(bundle_banner)
        .child(settings_group(t, Some(group_title.as_str()), rows))
}
