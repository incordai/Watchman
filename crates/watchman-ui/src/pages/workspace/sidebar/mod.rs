//! Modular Workspace Sidebar (260px, strictly clipped — zero overflow):
//! - Header: `SidebarWorktreeSwitcher` popover + `+ New session` + Refresh
//! - Tabs: `Sessions` | `Explorer` | `Changes` (with live green/red `+add -del` DiffStat)
//! - Clean sub-modules: `sessions_tab`, `explorer_tab`, `changes_tab`
//! - Real confirmation/creation modals for Worktrees, Explorer delete, and Git discard.

#![forbid(unsafe_code)]

mod changes_tab;
mod explorer_tab;
mod git_graph;
mod sessions_tab;

use rune::{Color, El, Key, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, button, diff_stat, dropdown, file_type_icon,
    glass_divider, glass_icon, glass_input, glass_modal, glass_popover, icon_button, menu_divider,
    menu_header, menu_item, segment_button, segmented_tray, tab_item, with_glass_ghost_dotted,
    with_glass_pressed_edge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{WatchmanState, WorkspaceTab};

/// Renders the 260px Workspace Sidebar (`Sessions`, `Explorer`, `Changes`) and mounts its
/// confirmation modals and Explorer right-click context menu overlay.
/// Topic: workspace sidebar
pub(crate) fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let header = header_view(s, t, kit, overlays);
    let tabs = tabs_view(s, t);
    let body = match s.workspace_tab {
        WorkspaceTab::Sessions => sessions_tab::view(s, t, kit, overlays),
        WorkspaceTab::Explorer => explorer_tab::view(s, t, kit),
        WorkspaceTab::Changes => changes_tab::view(s, t, kit, overlays),
    };

    push_sidebar_modals(s, t, kit, overlays);
    // Mount the VS Code–style Explorer right-click menu overlay above the workspace when open.
    if let Some(exp_ctx) = explorer_tab::context_menu_overlay(s, t) {
        overlays.push(exp_ctx);
    }

    col()
        .key("workspace-sidebar")
        .w(dim::WORKSPACE_SIDEBAR_W)
        .min_w(dim::WORKSPACE_SIDEBAR_W)
        .max_w(dim::WORKSPACE_SIDEBAR_W)
        .h_full()
        .clip_x()
        .fill(t.sidebar_bg)
        .child(header)
        .child(glass_divider(t))
        .child(tabs)
        .child(glass_divider(t))
        .child(body)
}

/// Exact `SidebarWorktreeSwitcher.tsx` header + `+ New session` & Refresh actions.
/// Uses `.grow(1.0).min_w(0.0)` + `.truncate()` so long project/branch names NEVER spill outside 260px.
fn header_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let in_blank_new_proj = s.is_in_blank_new_project();
    let proj_name = if in_blank_new_proj {
        "New project"
    } else {
        s.current_project()
            .map(|p| p.name.as_str())
            .unwrap_or("Workspace")
    };
    let focused_wt = if in_blank_new_proj {
        None
    } else {
        s.ws.focused_worktree.as_deref().and_then(|p| {
            s.ws.worktrees
                .iter()
                .find(|w| w.path.eq_ignore_ascii_case(p))
        })
    };
    let active_branch = if in_blank_new_proj {
        String::new()
    } else {
        s.active_workspace_branch()
    };
    // Match `SidebarWorktreeSwitcher.tsx`: "New project" for blank sessions, "Workspace" on
    // main checkout, or the focused linked worktree branch name.
    let header_title = if in_blank_new_proj {
        "New project".to_string()
    } else if let Some(wt) = focused_wt {
        wt.branch.clone()
    } else {
        "Workspace".to_string()
    };
    let header_glyph = if in_blank_new_proj {
        &ic::SPARKLES
    } else if focused_wt.is_some() {
        &ic::FOLDER_TREE
    } else {
        &ic::GIT_BRANCH
    };
    let header_tooltip = if focused_wt.is_some() {
        format!("Worktree: {header_title} — click to switch")
    } else if !active_branch.is_empty() {
        format!("{proj_name} · {active_branch} — click to switch worktree")
    } else {
        format!("{proj_name} — click to switch worktree")
    };

    let trigger_base = row()
        .key("ws-worktree-switcher")
        .role("button")
        .label("Switch workspace or worktree")
        .help(header_tooltip)
        .w(122.0)
        .max_w(122.0)
        .h(26.0)
        .px(5.0)
        .gap(4.0)
        .center_y()
        .clip_x()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .hover(t.selection_subtle)
        .on_press(|s: &mut WatchmanState| {
            s.ws.worktree_dd_open = !s.ws.worktree_dd_open;
            if s.ws.worktree_dd_open && s.ws.worktrees.is_empty() {
                s.refresh_workspace_sidebar();
            }
        })
        .child(glass_icon(t, header_glyph, 12.5, t.accent))
        .child(
            el().grow(1.0).min_w(0.0).clip_x().child(
                text(header_title)
                    .font(typo::label())
                    .color(t.content)
                    .truncate(),
            ),
        )
        .child(glass_icon(t, &ic::CHEVRONS_UP_DOWN, 11.5, t.content_faint));

    let trigger = if s.ws.worktree_dd_open {
        with_glass_pressed_edge(trigger_base, t, dim::RADIUS_CHIP)
    } else {
        trigger_base
    };

    let mut menu = col().padding(6.0).gap(2.0);
    menu = menu.child(menu_header(t, "WORKSPACE & WORKTREES"));

    let main_cwd = s.main_project_cwd();
    menu = menu.child(menu_item(
        t,
        "wt-switch-main",
        proj_name,
        Some("Project folder · all sessions"),
        Some(&ic::GIT_BRANCH),
        s.ws.focused_worktree.is_none(),
        true,
        Some("Main"),
        |s: &mut WatchmanState| s.focus_worktree(None),
    ));

    let linked: Vec<_> = s
        .ws
        .worktrees
        .iter()
        .filter(|w| !w.is_main && !w.is_missing)
        .collect();
    if !linked.is_empty() {
        menu = menu.child(menu_divider(t));
        menu = menu.child(menu_header(t, format!("LINKED WORKTREES ({})", linked.len())));
        for (idx, wt) in linked.iter().enumerate() {
            let wt_path = wt.path.clone();
            let active = s
                .ws
                .focused_worktree
                .as_deref()
                .is_some_and(|p| p.eq_ignore_ascii_case(&wt.path));
            let leaf = short_path_tail(&wt.path);
            let stat_badge = if wt.changed_files > 0 {
                Some(format!("{} chg", wt.changed_files))
            } else {
                None
            };
            menu = menu.child(menu_item(
                t,
                format!("wt-switch-{idx}"),
                wt.branch.clone(),
                Some(leaf.as_str()),
                Some(&ic::FOLDER_TREE),
                active,
                active,
                stat_badge.as_deref(),
                move |s: &mut WatchmanState| s.focus_worktree(Some(wt_path.clone())),
            ));
        }
    }

    menu = menu.child(menu_divider(t)).child(menu_item(
        t,
        "wt-switch-create",
        "New worktree…",
        Some("Branch an isolated working tree for parallel tasks"),
        Some(&ic::PLUS),
        false,
        true,
        None,
        |s: &mut WatchmanState| s.open_create_worktree_modal(),
    ));

    if !main_cwd.is_empty() {
        let open_dir = s.active_workspace_cwd();
        menu = menu.child(menu_item(
            t,
            "wt-switch-reveal",
            "Open folder in Explorer",
            Some(short_path_tail(&open_dir).as_str()),
            Some(&ic::EXTERNAL_LINK),
            false,
            false,
            None,
            move |s: &mut WatchmanState| {
                s.ws.worktree_dd_open = false;
                s.reveal_workspace_path(open_dir.clone());
            },
        ));
    }

    let switcher = glass_popover(
        "ws-worktree-popover",
        t,
        kit,
        overlays,
        s.ws.worktree_dd_open,
        Placement::BottomStart,
        248.0,
        trigger,
        menu,
        |s: &mut WatchmanState| s.ws.worktree_dd_open = false,
    );

    let header_right = if s.rail_open {
        // Rail open -> WorkspaceTitleActions live right here in the Workspace header (`RailHeader`)
        row()
            .key("ws-title-actions")
            .center_y()
            .gap(1.0)
            .children(s.notes_enabled.then(|| {
                icon_button(
                    t,
                    "ws-act-notes",
                    &ic::FILE_TEXT,
                    "Notes",
                    22.0,
                    s.page == crate::state::Page::Notes,
                    false,
                    |s: &mut WatchmanState| s.open_notes_page(),
                )
            }))
            .child(icon_button(
                t,
                "ws-act-browser",
                &ic::APP_WINDOW,
                "New Browser Tab",
                22.0,
                false,
                false,
                |s: &mut WatchmanState| s.open_browser_in_top_bar(None),
            ))
            .child(icon_button(
                t,
                "ws-act-term",
                &ic::TERMINAL,
                "New Terminal Tab",
                22.0,
                false,
                false,
                |s: &mut WatchmanState| {
                    s.open_terminal_in_top_bar();
                },
            ))
            .child(icon_button(
                t,
                "ws-search-files",
                &ic::SEARCH,
                "Go to File (Ctrl+P)",
                22.0,
                s.ws.quick_open_modal,
                false,
                |s: &mut WatchmanState| s.open_quick_file_search(),
            ))
            .child(icon_button(
                t,
                "ws-new-session",
                &ic::PLUS,
                "New session (Ctrl+T)",
                22.0,
                false,
                false,
                |s: &mut WatchmanState| s.new_workspace_session_tab(),
            ))
    } else {
        // Rail collapsed -> 5 workspace actions move to TitleBar right; visit arrows + expand rail sit here (`SidebarVisitBar`)!
        row()
            .key("ws-visit-nav")
            .center_y()
            .gap(2.0)
            .child(icon_button(
                t,
                "ws-nav-back",
                &ic::CHEVRON_LEFT,
                "Back",
                22.0,
                false,
                false,
                |s: &mut WatchmanState| s.go_back(),
            ))
            .child(icon_button(
                t,
                "ws-nav-fwd",
                &ic::CHEVRON_RIGHT,
                "Forward",
                22.0,
                false,
                false,
                |s: &mut WatchmanState| s.go_forward(),
            ))
            .child(icon_button(
                t,
                "ws-nav-expand-rail",
                &ic::PANEL_LEFT,
                "Toggle Projects Sidebar (Ctrl+B)",
                22.0,
                false,
                false,
                |s: &mut WatchmanState| s.rail_open = true,
            ))
    };

    row()
        .key("ws-rail-header")
        .w_full()
        .h(dim::TITLEBAR_H)
        .px(8.0)
        .gap(4.0)
        .center_y()
        .justify_between()
        .window_drag()
        .child(el().w(122.0).max_w(122.0).clip_x().child(switcher))
        .child(header_right)
}

/// Exact `Sidebar.tsx` workspace tabs: `Sessions`, `Explorer`, and `Changes`
/// (with live green/red `+add -del` DiffStat when working tree has edits).
fn tabs_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let in_blank_new_proj = s.is_in_blank_new_project();
    let add = if in_blank_new_proj { 0 } else { s.ws.git.total_additions };
    let del = if in_blank_new_proj { 0 } else { s.ws.git.total_deletions };
    let file_count = if in_blank_new_proj {
        0
    } else {
        s.ws.git.staged.len() + s.ws.git.unstaged.len()
    };
    let changes_active = s.workspace_tab == WorkspaceTab::Changes;

    let changes_tab = if add > 0 || del > 0 {
        let base = row()
            .key("ws-changes")
            .role("tab")
            .label(format!("Changes (+{add} -{del})"))
            .help(format!("{file_count} changed file(s): +{add} -{del}"))
            .shrink_by(0.0)
            .min_w(0.0)
            .h(25.0)
            .px(6.0)
            .center_y()
            .justify_center()
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .hover(t.selection_subtle)
            .on_press(|s: &mut WatchmanState| {
                s.workspace_tab = WorkspaceTab::Changes;
                s.refresh_workspace_sidebar();
            })
            .child(diff_stat(t, add, del));
        if changes_active {
            with_glass_pressed_edge(base, t, dim::RADIUS_CHIP)
        } else {
            with_glass_ghost_dotted(base, t, dim::RADIUS_CHIP)
        }
    } else {
        let tip = if file_count > 0 {
            format!("{file_count} changed file(s) in working tree")
        } else {
            "Live Git staging, commit & graph".to_string()
        };
        tab_item(
            t,
            "ws-changes",
            "Changes",
            changes_active,
            Some(tip.as_str()),
            |s: &mut WatchmanState| {
                s.workspace_tab = WorkspaceTab::Changes;
                s.refresh_workspace_sidebar();
            },
        )
    };

    row()
        .key("ws-sidebar-tabs")
        .w_full()
        .min_w(0.0)
        .clip_x()
        .px(6.0)
        .py(6.0)
        .gap(3.0)
        .center_y()
        .child(tab_item(
            t,
            "ws-sessions",
            "Sessions",
            s.workspace_tab == WorkspaceTab::Sessions,
            Some("Sessions & Git worktrees"),
            // Clicking the Sessions tab closes Project Board / file viewer and opens the session window.
            |s: &mut WatchmanState| {
                s.workspace_tab = WorkspaceTab::Sessions;
                s.project_board.open = false;
                s.ws.active_viewer = None;
                s.navigate(crate::state::Page::Workspace);
            },
        ))
        .child(tab_item(
            t,
            "ws-explorer",
            "Explorer",
            s.workspace_tab == WorkspaceTab::Explorer,
            Some("Project file tree"),
            |s: &mut WatchmanState| {
                s.workspace_tab = WorkspaceTab::Explorer;
                if s.ws.dir_cache.is_empty() {
                    s.refresh_workspace_sidebar();
                }
            },
        ))
        .child(changes_tab)
}

fn push_sidebar_modals(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) {
    // 0. Quick Go-to-File Search Popup (`Ctrl+P` / header Search icon)
    if s.ws.quick_open_modal {
        let q = s.ws.quick_open_query.text.trim().to_ascii_lowercase();
        let search_bar = row()
            .w_full()
            .gap(6.0)
            .center_y()
            .child(el().grow(1.0).min_w(0.0).child(
                glass_input(
                    t,
                    kit,
                    "ws-quick-open-input",
                    &s.ws.quick_open_query,
                    "Type a filename or path and press Enter…",
                    Some(&ic::SEARCH),
                    |s: &mut WatchmanState| &mut s.ws.quick_open_query,
                )
                .on_key(|s: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter {
                        s.run_quick_file_search();
                        true
                    } else if ev.key == Key::Escape {
                        s.ws.quick_open_modal = false;
                        true
                    } else {
                        false
                    }
                }),
            ))
            .child(button(
                t,
                "ws-quick-open-go",
                "Search",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::SEARCH),
                None,
                None,
                |s: &mut WatchmanState| s.run_quick_file_search(),
            ));

        let mut results_col = col().w_full().gap(2.0);
        let displayed: Vec<_> = if !s.ws.quick_open_results.is_empty() {
            s.ws.quick_open_results.iter().collect()
        } else {
            s.ws.dir_cache
                .values()
                .flatten()
                .filter(|e| !e.is_dir && (q.is_empty() || e.rel_path.to_ascii_lowercase().contains(&q)))
                .take(40)
                .collect()
        };

        if displayed.is_empty() {
            results_col = results_col.child(
                col().padding(14.0).child(
                    text("No matching files — type a query and press Enter to search the whole workspace.")
                        .font(typo::small())
                        .color(t.content_faint)
                        .wrap(),
                ),
            );
        } else {
            for (idx, entry) in displayed.iter().enumerate() {
                let rel = entry.rel_path.clone();
                let leaf = entry.name.clone();
                let parent = entry
                    .rel_path
                    .rsplit_once('/')
                    .map(|(p, _)| p.to_string())
                    .unwrap_or_default();
                let git_code = s.ws.git_status_map.get(&entry.rel_path).map(String::as_str);

                results_col = results_col.child(
                    row()
                        .key(format!("ws-qo-res-{idx}"))
                        .role("button")
                        .w_full()
                        .h(28.0)
                        .px(8.0)
                        .gap(7.0)
                        .center_y()
                        .radius(dim::RADIUS_CHIP)
                        .clip_rounded(dim::RADIUS_CHIP)
                        .hover(t.selection_subtle)
                        .on_press(move |s: &mut WatchmanState| {
                            s.ws.quick_open_modal = false;
                            s.open_workspace_file(rel.clone());
                        })
                        .child(file_type_icon(t, &leaf, false, false, false, 14.5))
                        .child(
                            text(leaf)
                                .font(typo::mono())
                                .color(if let Some(code) = git_code {
                                    git_status_color(t, code)
                                } else {
                                    t.content
                                }),
                        )
                        .children((!parent.is_empty()).then(|| {
                            el().grow(1.0).min_w(0.0).clip_x().child(
                                text(parent)
                                    .font(typo::small())
                                    .color(t.content_faint)
                                    .truncate(),
                            )
                        })),
                );
            }
        }

        let body = col()
            .w_full()
            .gap(10.0)
            .child(search_bar)
            .child(results_col.max_h(340.0).scroll(ScrollSpec::default()));

        overlays.push(glass_modal(
            "ws-quick-open-modal",
            t,
            "Go to File",
            Some("Search and open any file in the active workspace"),
            480.0,
            body,
            None,
            |s: &mut WatchmanState| s.ws.quick_open_modal = false,
        ));
    }

    // 1. Create Worktree Modal (`CreateWorktreeDialog.tsx`)
    if s.ws.create_wt_open {
        let mut base_options = vec![DropdownOption::simple(
            "HEAD",
            format!(
                "Current commit ({})",
                if s.ws.git.branch.is_empty() {
                    "HEAD"
                } else {
                    s.ws.git.branch.as_str()
                }
            ),
        )];
        for br in &s.ws.branches {
            let ref_name = match &br.remote {
                Some(rem) => format!("{rem}/{}", br.name),
                None => br.name.clone(),
            };
            base_options.push(DropdownOption::simple(ref_name.clone(), ref_name));
        }

        let mode_row = segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    "wt-mode-new",
                    "New branch",
                    !s.ws.create_wt_existing,
                    |s: &mut WatchmanState, _| s.ws.create_wt_existing = false,
                ),
                segment_button(
                    t,
                    "wt-mode-existing",
                    "Existing branch",
                    s.ws.create_wt_existing,
                    |s: &mut WatchmanState, _| s.ws.create_wt_existing = true,
                ),
            ],
        );

        let mut body = col()
            .w_full()
            .gap(12.0)
            .child(mode_row)
            .child(
                col()
                    .w_full()
                    .gap(5.0)
                    .child(
                        text(if s.ws.create_wt_existing {
                            "Existing local branch"
                        } else {
                            "New branch name"
                        })
                        .font(typo::small())
                        .color(t.content_muted),
                    )
                    .child(
                        glass_input(
                            t,
                            kit,
                            "wt-branch-input",
                            &s.ws.create_wt_branch,
                            if s.ws.create_wt_existing {
                                "e.g. main or feature/x"
                            } else {
                                "feature/my-task"
                            },
                            Some(&ic::GIT_BRANCH),
                            |s: &mut WatchmanState| &mut s.ws.create_wt_branch,
                        )
                        .on_key(|s: &mut WatchmanState, ev, _| {
                            if ev.key == Key::Enter {
                                s.submit_create_worktree();
                                true
                            } else {
                                false
                            }
                        }),
                    ),
            );

        if !s.ws.create_wt_existing {
            let base_picker = dropdown(
                "wt-base-dd",
                t,
                kit,
                overlays,
                s.ws.create_wt_base_dd_open,
                Placement::BottomStart,
                340.0,
                Some("START FROM"),
                s.ws.create_wt_base.clone(),
                Some(&ic::GIT_COMMIT),
                false,
                Some("Base branch or commit"),
                &base_options,
                &s.ws.create_wt_base,
                None::<(&rune::TextEdit, fn(&mut WatchmanState) -> &mut rune::TextEdit)>,
                |s: &mut WatchmanState| s.ws.create_wt_base_dd_open = !s.ws.create_wt_base_dd_open,
                |s: &mut WatchmanState| s.ws.create_wt_base_dd_open = false,
                |s: &mut WatchmanState, val| {
                    s.ws.create_wt_base = val;
                    s.ws.create_wt_base_dd_open = false;
                },
            );
            body = body.child(
                col()
                    .w_full()
                    .gap(5.0)
                    .child(text("Start from").font(typo::small()).color(t.content_muted))
                    .child(base_picker),
            );
        }

        let main_cwd = s.main_project_cwd();
        body = body.child(
            text(format!(
                "Created under {}/.incord/worktrees/ and excluded from git status.",
                short_path_tail(&main_cwd)
            ))
            .font(typo::small())
            .color(t.content_faint)
            .wrap(),
        );

        let busy = s.ws.wt_busy.is_some();
        let footer = row()
            .gap(8.0)
            .child(button(
                t,
                "wt-create-cancel",
                "Cancel",
                ButtonKind::Ghost,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.ws.create_wt_open = false,
            ))
            .child(button(
                t,
                "wt-create-submit",
                if busy { "Creating…" } else { "Create worktree" },
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::FOLDER_TREE),
                None,
                None,
                |s: &mut WatchmanState| s.submit_create_worktree(),
            ));

        overlays.push(glass_modal(
            "ws-create-worktree-modal",
            t,
            "New Git worktree",
            Some("Create an isolated checkout on its own branch"),
            400.0,
            body,
            Some(footer),
            |s: &mut WatchmanState| s.ws.create_wt_open = false,
        ));
    }

    // 2. Confirm Discard Worktree Modal
    if let Some((wt_path, branch)) = s.ws.confirm_discard_wt.clone() {
        let p_soft = wt_path.clone();
        let p_force = wt_path.clone();
        let body = col()
            .gap(8.0)
            .child(
                text(format!("Remove worktree '{branch}'?"))
                    .font(typo::label())
                    .color(t.content),
            )
            .child(
                text(wt_path)
                    .font(typo::mono())
                    .color(t.content_faint)
                    .wrap(),
            )
            .child(
                text("Use Force remove if the worktree contains uncommitted edits.")
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
            );
        let footer = row()
            .gap(8.0)
            .child(button(
                t,
                "wt-discard-cancel",
                "Cancel",
                ButtonKind::Ghost,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.ws.confirm_discard_wt = None,
            ))
            .child(button(
                t,
                "wt-discard-soft",
                "Remove",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::TRASH2),
                None,
                None,
                move |s: &mut WatchmanState| s.confirm_remove_worktree(p_soft.clone(), false),
            ))
            .child(button(
                t,
                "wt-discard-force",
                "Force remove",
                ButtonKind::Danger,
                ButtonSize::Sm,
                Some(&ic::TRASH2),
                None,
                None,
                move |s: &mut WatchmanState| s.confirm_remove_worktree(p_force.clone(), true),
            ));

        overlays.push(glass_modal(
            "ws-discard-wt-modal",
            t,
            "Remove worktree",
            Some("Deletes the linked working directory"),
            400.0,
            body,
            Some(footer),
            |s: &mut WatchmanState| s.ws.confirm_discard_wt = None,
        ));
    }

    // 3. Confirm Merge Worktree Modal
    if let Some((wt_path, branch)) = s.ws.confirm_merge_wt.clone() {
        let p_merge = wt_path.clone();
        let b_merge = branch.clone();
        let body = col()
            .gap(8.0)
            .child(
                text(format!("Merge '{branch}' into the main checkout and clean up this worktree?"))
                    .font(typo::label())
                    .color(t.content)
                    .wrap(),
            )
            .child(
                text(wt_path)
                    .font(typo::mono())
                    .color(t.content_faint)
                    .wrap(),
            );
        let footer = row()
            .gap(8.0)
            .child(button(
                t,
                "wt-merge-cancel",
                "Cancel",
                ButtonKind::Ghost,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.ws.confirm_merge_wt = None,
            ))
            .child(button(
                t,
                "wt-merge-go",
                "Merge worktree",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::GIT_MERGE),
                None,
                None,
                move |s: &mut WatchmanState| {
                    s.confirm_merge_worktree(p_merge.clone(), b_merge.clone())
                },
            ));

        overlays.push(glass_modal(
            "ws-merge-wt-modal",
            t,
            "Merge worktree",
            Some("Runs git merge --no-edit in the main checkout"),
            400.0,
            body,
            Some(footer),
            |s: &mut WatchmanState| s.ws.confirm_merge_wt = None,
        ));
    }

    // 4. Confirm Delete Explorer File/Folder Modal
    if let Some((rel, is_dir)) = s.ws.confirm_delete_path.clone() {
        let del_rel = rel.clone();
        let kind = if is_dir { "folder" } else { "file" };
        let body = col()
            .gap(8.0)
            .child(
                text(format!("Permanently delete this {kind}?"))
                    .font(typo::label())
                    .color(t.content),
            )
            .child(text(rel).font(typo::mono()).color(t.content_faint).wrap());
        let footer = row()
            .gap(8.0)
            .child(button(
                t,
                "exp-del-cancel",
                "Cancel",
                ButtonKind::Ghost,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.ws.confirm_delete_path = None,
            ))
            .child(button(
                t,
                "exp-del-go",
                "Delete",
                ButtonKind::Danger,
                ButtonSize::Sm,
                Some(&ic::TRASH2),
                None,
                None,
                move |s: &mut WatchmanState| s.confirm_delete_fs_entry(del_rel.clone()),
            ));

        overlays.push(glass_modal(
            "ws-delete-file-modal",
            t,
            format!("Delete {kind}"),
            Some("This removes the item from disk"),
            360.0,
            body,
            Some(footer),
            |s: &mut WatchmanState| s.ws.confirm_delete_path = None,
        ));
    }

    // 5. Confirm Discard Git File or All Changes Modal
    if let Some((rel, untracked)) = s.ws.confirm_discard_file.clone() {
        let disc_rel = rel.clone();
        let verb = if untracked { "Delete untracked file" } else { "Discard changes in" };
        let body = col()
            .gap(8.0)
            .child(text(format!("{verb} '{rel}'?")).font(typo::label()).color(t.content).wrap())
            .child(
                text("This cannot be undone.")
                    .font(typo::small())
                    .color(t.content_muted),
            );
        let footer = row()
            .gap(8.0)
            .child(button(
                t,
                "git-disc-cancel",
                "Cancel",
                ButtonKind::Ghost,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.ws.confirm_discard_file = None,
            ))
            .child(button(
                t,
                "git-disc-go",
                if untracked { "Delete" } else { "Discard" },
                ButtonKind::Danger,
                ButtonSize::Sm,
                Some(&ic::UNDO2),
                None,
                None,
                move |s: &mut WatchmanState| {
                    s.git_run_file_action(disc_rel.clone(), "discard", untracked)
                },
            ));

        overlays.push(glass_modal(
            "ws-discard-file-modal",
            t,
            if untracked { "Delete untracked file" } else { "Discard changes" },
            None,
            360.0,
            body,
            Some(footer),
            |s: &mut WatchmanState| s.ws.confirm_discard_file = None,
        ));
    } else if s.ws.confirm_discard_all {
        let count = s.ws.git.unstaged.len();
        let body = col()
            .gap(8.0)
            .child(
                text(format!("Discard all unstaged changes across {count} file(s)?"))
                    .font(typo::label())
                    .color(t.content)
                    .wrap(),
            )
            .child(
                text("Tracked edits will be reverted and untracked files removed. This cannot be undone.")
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
            );
        let footer = row()
            .gap(8.0)
            .child(button(
                t,
                "git-discall-cancel",
                "Cancel",
                ButtonKind::Ghost,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.ws.confirm_discard_all = false,
            ))
            .child(button(
                t,
                "git-discall-go",
                "Discard all",
                ButtonKind::Danger,
                ButtonSize::Sm,
                Some(&ic::UNDO2),
                None,
                None,
                |s: &mut WatchmanState| s.git_run_bulk_action("discard_all"),
            ));

        overlays.push(glass_modal(
            "ws-discard-all-modal",
            t,
            "Discard all unstaged changes",
            None,
            380.0,
            body,
            Some(footer),
            |s: &mut WatchmanState| s.ws.confirm_discard_all = false,
        ));
    }

    // 6. Confirm Remove Session from Watchman Modal (1:1 `DeleteSessionDialog.tsx` `CloseNote`)
    if let Some(rm_sid) = s.ws.confirm_remove_session.clone() {
        let sess = s.sessions.iter().find(|ss| ss.id == rm_sid);
        let title = sess
            .map(|ss| {
                if ss.title.trim().is_empty() {
                    "Untitled session".to_string()
                } else {
                    ss.title.clone()
                }
            })
            .unwrap_or_else(|| rm_sid.clone());
        let (msg_count, tool_count, file_count) = sess.map_or((0usize, 0usize, 0usize), |ss| {
            let mut msgs = 0usize;
            let mut tools = 0usize;
            let mut files = 0usize;
            for tr in &ss.turns {
                if !tr.user_prompt.trim().is_empty() {
                    msgs += 1;
                }
                if !tr.assistant_markdown.trim().is_empty() {
                    msgs += 1;
                }
                for ph in &tr.phases {
                    tools += ph.steps.len();
                }
                files += tr.attachments.len();
            }
            (msgs, tools, files)
        });
        let plural = |n: usize, one: &str, many: &str| -> String {
            format!("{n} {}", if n == 1 { one } else { many })
        };
        let counts_line = format!(
            "“{title}”: {}, {} and {}.",
            plural(msg_count, "message", "messages"),
            plural(tool_count, "tool result", "tool results"),
            plural(file_count, "pasted file", "pasted files"),
        );
        let sid_go = rm_sid.clone();
        let body = col()
            .w_full()
            .min_w(0.0)
            .gap(10.0)
            .child(
                col()
                    .w_full()
                    .min_w(0.0)
                    .gap(3.0)
                    .child(
                        text("Will be removed from Watchman")
                            .font(typo::label())
                            .color(t.content),
                    )
                    .child(
                        text(counts_line)
                            .font(typo::small())
                            .color(t.content_secondary)
                            .w_full()
                            .wrap(),
                    ),
            )
            .child(
                col()
                    .w_full()
                    .min_w(0.0)
                    .gap(3.0)
                    .child(text("Stays saved").font(typo::label()).color(t.content))
                    .child(
                        text("This chat is saved in Incord memory. Nothing is removed from Incord memory or from Claude.")
                            .font(typo::small())
                            .color(t.content_secondary)
                            .w_full()
                            .wrap(),
                    ),
            );
        let footer = row()
            .w_full()
            .justify_end()
            .gap(8.0)
            .child(button(
                t,
                "sess-rm-keep",
                "Keep",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                None,
                None,
                None,
                |s: &mut WatchmanState| s.ws.confirm_remove_session = None,
            ))
            .child(button(
                t,
                "sess-rm-confirm",
                "Remove from Watchman",
                ButtonKind::Danger,
                ButtonSize::Sm,
                Some(&ic::TRASH2),
                None,
                None,
                move |s: &mut WatchmanState| s.confirm_remove_session(sid_go.clone()),
            ));

        overlays.push(glass_modal(
            "ws-remove-session-modal",
            t,
            "Remove this chat from Watchman?",
            None,
            420.0,
            body,
            Some(footer),
            |s: &mut WatchmanState| s.ws.confirm_remove_session = None,
        ));
    }
}

pub(super) fn short_path_tail(path: &str) -> String {
    let norm = path.replace('\\', "/");
    let parts: Vec<&str> = norm.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() <= 2 {
        norm
    } else {
        format!("…/{}/{}", parts[parts.len() - 2], parts[parts.len() - 1])
    }
}

pub(super) fn git_status_color(t: &WatchmanTheme, code: &str) -> Color {
    match code {
        "M" => watchman_theme::srgb(251, 191, 36),
        "A" | "?" => t.sage,
        "D" => t.danger,
        "R" => t.accent,
        _ => t.content_muted,
    }
}

#[cfg(test)]
mod sidebar_tab_tests {
    use rune::{Env, Runtime};

    use crate::state::{Page, WatchmanState, WorkspaceTab};

    /// Verifies clicking the `Sessions` sidebar tab closes Project Board and returns to the
    /// active Workspace session window instead of being a no-op when already on the tab.
    /// Topic: tests
    #[test]
    fn clicking_sessions_tab_closes_project_board_and_opens_session_window() {
        let mut s = WatchmanState {
            page: Page::Workspace,
            workspace_tab: WorkspaceTab::Sessions,
            ..WatchmanState::default()
        };
        s.project_board.open = true;
        let mut rt = Runtime::new(s, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        rt.click("ws-sessions");
        rt.frame(0.016);
        assert!(!rt.state.project_board.open, "Sessions tab must close Project Board");
        assert_eq!(rt.state.page, Page::Workspace);
        assert_eq!(rt.state.workspace_tab, WorkspaceTab::Sessions);
    }
}
