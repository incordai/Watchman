//! Workspace Sidebar — `Explorer` tab (`FileTree.tsx`):
//! - Action bar: New File, New Folder, Collapse All, Search in files, Show/Hide excluded, Refresh
//! - Live recursive project file search bar
//! - Collapsible root header + real nested expandable folder tree with Git status coloring (`M`/`A`/`?`/`D`)
//! - Inline New File / New Folder & Rename rows, click file to view, Reveal in Explorer, Delete.

#![forbid(unsafe_code)]

use rune::{Color, El, Key, ScrollSpec, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::DirEntryInfo;
use watchman_icons as ic;
use watchman_kit::{
    file_type_icon, glass_divider, glass_icon, glass_input, icon_button, with_glass_pressed_edge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::git_status_color;
use crate::state::WatchmanState;

pub(super) fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    if s.is_in_blank_new_project() {
        return col()
            .w_full()
            .grow(1.0)
            .padding(14.0)
            .gap(6.0)
            .child(text("No project folder yet").font(typo::label()).color(t.content))
            .child(
                text("Describe what you want to build or click Create project folder to bind a workspace.")
                    .font(typo::small())
                    .color(t.content_faint)
                    .wrap(),
            );
    }
    let toolbar = row()
        .w_full()
        .h(34.0)
        .px(6.0)
        .gap(2.0)
        .center_y()
        .justify_between()
        .child(
            row()
                .center_y()
                .gap(2.0)
                .child(icon_button(
                    t,
                    "exp-new-file",
                    &ic::FILE_PLUS,
                    "New File",
                    24.0,
                    false,
                    false,
                    |s: &mut WatchmanState| s.start_create_fs_entry(false),
                ))
                .child(icon_button(
                    t,
                    "exp-new-folder",
                    &ic::FOLDER_PLUS,
                    "New Folder",
                    24.0,
                    false,
                    false,
                    |s: &mut WatchmanState| s.start_create_fs_entry(true),
                ))
                .child(icon_button(
                    t,
                    "exp-collapse-all",
                    &ic::FOLD_VERTICAL,
                    "Collapse All Folders",
                    24.0,
                    false,
                    false,
                    |s: &mut WatchmanState| s.collapse_all_explorer_dirs(),
                ))
                .child(icon_button(
                    t,
                    "exp-search-toggle",
                    &ic::SEARCH,
                    "Search files in workspace",
                    24.0,
                    s.ws.explorer_search_open,
                    s.ws.explorer_search_open,
                    |s: &mut WatchmanState| {
                        s.ws.explorer_search_open = !s.ws.explorer_search_open;
                        if !s.ws.explorer_search_open {
                            s.ws.explorer_search_results.clear();
                        }
                    },
                )),
        )
        .child(
            row()
                .center_y()
                .gap(2.0)
                .child(icon_button(
                    t,
                    "exp-toggle-excluded",
                    if s.show_excluded_files { &ic::EYE } else { &ic::EYE_OFF },
                    if s.show_excluded_files {
                        "Hide excluded/hidden files"
                    } else {
                        "Show excluded/hidden files"
                    },
                    24.0,
                    s.show_excluded_files,
                    s.show_excluded_files,
                    |s: &mut WatchmanState| {
                        s.show_excluded_files = !s.show_excluded_files;
                        s.refresh_workspace_sidebar();
                    },
                ))
                .child(icon_button(
                    t,
                    "exp-refresh",
                    &ic::REFRESH_CW,
                    "Refresh Explorer",
                    24.0,
                    false,
                    false,
                    |s: &mut WatchmanState| s.refresh_workspace_sidebar(),
                )),
        );

    let mut panel = col()
        .key("ws-tab-explorer")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .child(toolbar)
        .child(glass_divider(t));

    if s.ws.explorer_search_open {
        let mode_row = row()
            .w_full()
            .px(8.0)
            .pt(4.0)
            .gap(4.0)
            .center_y()
            .child(
                el().key("exp-mode-files")
                    .role("button")
                    .px(6.0)
                    .py(2.0)
                    .radius(4.0)
                    .fill(if !s.ws.explorer_content_mode {
                        t.accent.alpha(0.18)
                    } else {
                        Color::TRANSPARENT
                    })
                    .on_press(|st: &mut WatchmanState| {
                        st.ws.explorer_content_mode = false;
                        st.run_explorer_search();
                    })
                    .child(
                        text("Files")
                            .font(typo::badge())
                            .color(if !s.ws.explorer_content_mode {
                                t.accent
                            } else {
                                t.content_muted
                            }),
                    ),
            )
            .child(
                el().key("exp-mode-content")
                    .role("button")
                    .px(6.0)
                    .py(2.0)
                    .radius(4.0)
                    .fill(if s.ws.explorer_content_mode {
                        t.accent.alpha(0.18)
                    } else {
                        Color::TRANSPARENT
                    })
                    .on_press(|st: &mut WatchmanState| {
                        st.ws.explorer_content_mode = true;
                        st.run_explorer_search();
                    })
                    .child(
                        text("Content")
                            .font(typo::badge())
                            .color(if s.ws.explorer_content_mode {
                                t.accent
                            } else {
                                t.content_muted
                            }),
                    ),
            )
            .children(s.ws.explorer_content_mode.then(|| {
                row()
                    .gap(3.0)
                    .child(
                        el().key("exp-flag-case")
                            .role("button")
                            .px(4.0)
                            .py(2.0)
                            .radius(4.0)
                            .fill(if s.ws.explorer_search_case {
                                t.accent.alpha(0.18)
                            } else {
                                Color::TRANSPARENT
                            })
                            .help("Match case")
                            .on_press(|st: &mut WatchmanState| {
                                st.ws.explorer_search_case = !st.ws.explorer_search_case;
                                st.run_explorer_search();
                            })
                            .child(text("Aa").font(typo::badge()).color(t.content_muted)),
                    )
                    .child(
                        el().key("exp-flag-word")
                            .role("button")
                            .px(4.0)
                            .py(2.0)
                            .radius(4.0)
                            .fill(if s.ws.explorer_search_whole_word {
                                t.accent.alpha(0.18)
                            } else {
                                Color::TRANSPARENT
                            })
                            .help("Whole word")
                            .on_press(|st: &mut WatchmanState| {
                                st.ws.explorer_search_whole_word = !st.ws.explorer_search_whole_word;
                                st.run_explorer_search();
                            })
                            .child(text("W").font(typo::badge()).color(t.content_muted)),
                    )
                    .child(
                        el().key("exp-flag-regex")
                            .role("button")
                            .px(4.0)
                            .py(2.0)
                            .radius(4.0)
                            .fill(if s.ws.explorer_search_regex {
                                t.accent.alpha(0.18)
                            } else {
                                Color::TRANSPARENT
                            })
                            .help("Regex")
                            .on_press(|st: &mut WatchmanState| {
                                st.ws.explorer_search_regex = !st.ws.explorer_search_regex;
                                st.run_explorer_search();
                            })
                            .child(text(".*").font(typo::badge()).color(t.content_muted)),
                    )
            }));
        let search_bar = row()
            .w_full()
            .px(8.0)
            .py(6.0)
            .gap(4.0)
            .center_y()
            .child(el().grow(1.0).min_w(0.0).child(
                glass_input(
                    t,
                    kit,
                    "exp-search-input",
                    &s.ws.explorer_search_input,
                    if s.ws.explorer_content_mode {
                        "Search text across workspace…"
                    } else {
                        "Filter files by name…"
                    },
                    Some(&ic::SEARCH),
                    |s: &mut WatchmanState| &mut s.ws.explorer_search_input,
                )
                .on_key(|s: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter {
                        s.run_explorer_search();
                        true
                    } else {
                        false
                    }
                }),
            ))
            .child(icon_button(
                t,
                "exp-search-run",
                &ic::CHECK,
                "Run search",
                24.0,
                false,
                true,
                |s: &mut WatchmanState| s.run_explorer_search(),
            ));
        let replace_bar = s.ws.explorer_content_mode.then(|| {
            row()
                .w_full()
                .px(8.0)
                .pb(6.0)
                .gap(4.0)
                .center_y()
                .child(el().grow(1.0).min_w(0.0).child(
                    glass_input(
                        t,
                        kit,
                        "exp-replace-input",
                        &s.ws.explorer_replace_input,
                        "Replace across files…",
                        None,
                        |s: &mut WatchmanState| &mut s.ws.explorer_replace_input,
                    )
                    .on_key(|s: &mut WatchmanState, ev, _| {
                        if ev.key == Key::Enter {
                            s.run_explorer_replace_all();
                            true
                        } else {
                            false
                        }
                    }),
                ))
                .child(icon_button(
                    t,
                    "exp-replace-all",
                    &ic::REFRESH_CW,
                    "Replace all matches across project files",
                    24.0,
                    false,
                    false,
                    |s: &mut WatchmanState| s.run_explorer_replace_all(),
                ))
        });
        panel = panel
            .child(mode_row)
            .child(search_bar)
            .children(replace_bar)
            .child(glass_divider(t));
    }

    let active_cwd = s.active_workspace_cwd();
    let root_label = std::path::Path::new(&active_cwd)
        .file_name()
        .map(|n| n.to_string_lossy().to_uppercase())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "WORKSPACE".into());

    let root_chevron = if s.ws.root_open {
        &ic::CHEVRON_DOWN
    } else {
        &ic::CHEVRON_RIGHT
    };

    let root_header = row()
        .key("exp-root-header")
        .role("button")
        .help(active_cwd.clone())
        .w_full()
        .h(28.0)
        .px(8.0)
        .gap(5.0)
        .center_y()
        .hover(t.selection_subtle)
        .on_press(|s: &mut WatchmanState| s.ws.root_open = !s.ws.root_open)
        .child(glass_icon(t, root_chevron, 12.0, t.content_faint))
        .child(file_type_icon(t, &root_label, true, s.ws.root_open, true, 14.5))
        .child(
            el().grow(1.0).min_w(0.0).child(
                text(root_label)
                    .font(typo::section_title())
                    .color(t.content_muted)
                    .truncate(),
            ),
        );

    let mut tree = col().w_full().px(4.0).py(4.0).gap(1.0);

    if s.ws.explorer_search_open && !s.ws.explorer_search_input.text.trim().is_empty() {
        if s.ws.explorer_content_mode {
            if s.ws.explorer_content_results.is_empty() {
                tree = tree.child(
                    col().padding(12.0).gap(4.0).child(
                        text("Press Enter or ✓ to search text across files")
                            .font(typo::small())
                            .color(t.content_faint)
                            .wrap(),
                    ),
                );
            } else {
                for (idx, m) in s.ws.explorer_content_results.iter().enumerate() {
                    let rel = m.rel_path.clone();
                    let line_no = m.line;
                    tree = tree.child(
                        col()
                            .key(format!("exp-grep-{idx}"))
                            .role("button")
                            .w_full()
                            .px(8.0)
                            .py(4.0)
                            .gap(2.0)
                            .radius(dim::RADIUS_CHIP)
                            .hover(t.selection_subtle)
                            .on_press(move |st: &mut WatchmanState| {
                                let cwd = st.active_workspace_cwd();
                                st.open_file_at_line(&cwd, &rel, line_no);
                            })
                            .child(
                                text(format!("{}:{}", m.rel_path, m.line))
                                    .font(typo::badge())
                                    .color(t.accent)
                                    .truncate(),
                            )
                            .child(
                                text(m.line_text.trim().to_string())
                                    .font(typo::mono())
                                    .color(t.content_muted)
                                    .truncate(),
                            ),
                    );
                }
            }
        } else if s.ws.explorer_search_results.is_empty() {
            tree = tree.child(
                col().padding(12.0).gap(4.0).child(
                    text("Press Enter or ✓ to search files")
                        .font(typo::small())
                        .color(t.content_faint)
                        .wrap(),
                ),
            );
        } else {
            for (idx, entry) in s.ws.explorer_search_results.iter().enumerate() {
                tree = tree.child(search_result_row(s, t, idx, entry));
            }
        }
    } else if s.ws.root_open {
        if let Some((ref parent, is_dir)) = s.ws.creating_entry
            && parent.is_empty()
        {
            tree = tree.child(inline_create_row(s, t, kit, 0, is_dir));
        }

        if let Some(root_entries) = s.ws.dir_cache.get("") {
            if root_entries.is_empty() {
                tree = tree.child(
                    col().padding(12.0).child(
                        text("Empty folder")
                            .font(typo::small())
                            .color(t.content_faint),
                    ),
                );
            } else {
                tree = append_tree_entries(tree, s, t, kit, root_entries, 0);
            }
        } else if !s.engine.project_files.is_empty() {
            // Instant fallback while initial async readdir completes
            for entry in &s.engine.project_files {
                let info = DirEntryInfo {
                    rel_path: entry.rel_path.clone(),
                    full_path: format!("{}\\{}", active_cwd, entry.rel_path),
                    name: entry.name.clone(),
                    is_dir: entry.is_dir,
                    ext: entry.ext.clone(),
                    excluded: false,
                    size_bytes: 0,
                };
                tree = tree.child(tree_entry_row(s, t, kit, &info, 0));
            }
        } else {
            tree = tree.child(
                col().padding(12.0).child(
                    text(if s.ws.loading {
                        "Loading files…"
                    } else {
                        "No local project folder"
                    })
                    .font(typo::small())
                    .color(t.content_faint),
                ),
            );
        }
    }

    panel
        .child(root_header)
        .child(tree.grow(1.0).min_h(0.0).scroll(ScrollSpec::default()))
}

fn append_tree_entries(
    mut container: El,
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    entries: &[DirEntryInfo],
    depth: usize,
) -> El {
    if depth > 8 {
        return container;
    }
    for entry in entries {
        container = container.child(tree_entry_row(s, t, kit, entry, depth));
        if entry.is_dir && s.ws.expanded_dirs.contains(&entry.rel_path) {
            if let Some((ref parent, is_dir)) = s.ws.creating_entry
                && parent == &entry.rel_path
            {
                container = container.child(inline_create_row(s, t, kit, depth + 1, is_dir));
            }
            if let Some(children) = s.ws.dir_cache.get(&entry.rel_path) {
                container = append_tree_entries(container, s, t, kit, children, depth + 1);
            } else {
                container = container.child(
                    row()
                        .w_full()
                        .h(22.0)
                        .pl(((depth + 1) as f32 * 13.0) + 22.0)
                        .center_y()
                        .child(text("Loading…").font(typo::small()).color(t.content_faint)),
                );
            }
        }
    }
    container
}

fn tree_entry_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    entry: &DirEntryInfo,
    depth: usize,
) -> El {
    let indent = (depth as f32 * 13.0) + 4.0;
    let selected = s.ws.selected_path.as_deref() == Some(entry.rel_path.as_str());
    let renaming = s.ws.renaming_path.as_deref() == Some(entry.rel_path.as_str());
    let expanded = entry.is_dir && s.ws.expanded_dirs.contains(&entry.rel_path);
    let git_code = s.ws.git_status_map.get(&entry.rel_path).map(String::as_str);

    if renaming {
        return row()
            .key(format!("exp-ren-row-{}", entry.rel_path))
            .w_full()
            .h(28.0)
            .pl(indent)
            .pr(4.0)
            .gap(4.0)
            .center_y()
            .child(el().grow(1.0).min_w(0.0).child(
                glass_input(
                    t,
                    kit,
                    "exp-rename-input",
                    &s.ws.rename_entry_input,
                    "New name",
                    None,
                    |s: &mut WatchmanState| &mut s.ws.rename_entry_input,
                )
                .on_key(|s: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter {
                        s.commit_rename_fs_entry();
                        true
                    } else if ev.key == Key::Escape {
                        s.ws.renaming_path = None;
                        true
                    } else {
                        false
                    }
                }),
            ))
            .child(icon_button(
                t,
                "exp-rename-ok",
                &ic::CHECK,
                "Confirm rename",
                20.0,
                false,
                true,
                |s: &mut WatchmanState| s.commit_rename_fs_entry(),
            ));
    }

    let name_color = if let Some(code) = git_code {
        git_status_color(t, code)
    } else if entry.excluded {
        t.content_faint
    } else if selected {
        t.content
    } else {
        t.content_secondary
    };

    let rel_click = entry.rel_path.clone();
    let is_dir = entry.is_dir;

    let mut r = row()
        .key(format!("exp-node-{}", entry.rel_path))
        .role("button")
        .label(entry.rel_path.clone())
        .help(entry.rel_path.clone())
        .w_full()
        .h(25.0)
        .pl(indent)
        .pr(4.0)
        .gap(5.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if selected { t.selection } else { Color::TRANSPARENT })
        .hover(t.selection_subtle)
        .on_press(move |s: &mut WatchmanState| {
            if is_dir {
                s.toggle_explorer_dir(rel_click.clone());
            } else {
                s.open_workspace_file(rel_click.clone());
            }
        });

    if entry.is_dir {
        r = r.child(glass_icon(
            t,
            if expanded {
                &ic::CHEVRON_DOWN
            } else {
                &ic::CHEVRON_RIGHT
            },
            11.0,
            t.content_faint,
        ));
    } else {
        r = r.child(el().w(11.0).h(11.0));
    }

    r = r
        .child(file_type_icon(t, &entry.name, entry.is_dir, expanded, false, 14.5))
        .child(
            el().grow(1.0).min_w(0.0).child(
                text(entry.name.clone())
                    .font(typo::mono())
                    .color(name_color)
                    .truncate(),
            ),
        );

    if selected {
        let ren_rel = entry.rel_path.clone();
        let del_rel = entry.rel_path.clone();
        let del_dir = entry.is_dir;
        let rev_full = entry.full_path.clone();
        r = r
            .child(icon_button(
                t,
                format!("exp-rev-{}", entry.rel_path),
                &ic::EXTERNAL_LINK,
                "Reveal in File Explorer",
                18.0,
                false,
                false,
                move |s: &mut WatchmanState| s.reveal_workspace_path(rev_full.clone()),
            ))
            .child(icon_button(
                t,
                format!("exp-ren-{}", entry.rel_path),
                &ic::PENCIL,
                "Rename",
                18.0,
                false,
                false,
                move |s: &mut WatchmanState| s.start_rename_fs_entry(ren_rel.clone()),
            ))
            .child(icon_button(
                t,
                format!("exp-del-{}", entry.rel_path),
                &ic::TRASH2,
                "Delete",
                18.0,
                false,
                false,
                move |s: &mut WatchmanState| {
                    s.ws.confirm_delete_path = Some((del_rel.clone(), del_dir));
                },
            ));
    } else if let Some(code) = git_code {
        r = r.child(
            text(code.to_string())
                .font(typo::mono())
                .color(git_status_color(t, code)),
        );
    }

    if selected {
        with_glass_pressed_edge(r, t, dim::RADIUS_CHIP)
    } else {
        r
    }
}

fn search_result_row(s: &WatchmanState, t: &WatchmanTheme, idx: usize, entry: &DirEntryInfo) -> El {
    let rel = entry.rel_path.clone();
    let is_dir = entry.is_dir;
    let git_code = s.ws.git_status_map.get(&entry.rel_path).map(String::as_str);

    row()
        .key(format!("exp-sres-{idx}"))
        .role("button")
        .w_full()
        .h(26.0)
        .px(6.0)
        .gap(6.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .hover(t.selection_subtle)
        .on_press(move |s: &mut WatchmanState| {
            if is_dir {
                s.ws.explorer_search_open = false;
                s.toggle_explorer_dir(rel.clone());
            } else {
                s.open_workspace_file(rel.clone());
            }
        })
        .child(file_type_icon(t, &entry.name, is_dir, false, false, 14.0))
        .child(
            el().grow(1.0).min_w(0.0).child(
                text(entry.rel_path.clone())
                    .font(typo::mono())
                    .color(if let Some(code) = git_code {
                        git_status_color(t, code)
                    } else {
                        t.content_secondary
                    })
                    .truncate(),
            ),
        )
}

fn inline_create_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    depth: usize,
    is_dir: bool,
) -> El {
    let indent = (depth as f32 * 13.0) + 12.0;
    row()
        .key("exp-create-inline")
        .w_full()
        .h(30.0)
        .pl(indent)
        .pr(4.0)
        .gap(4.0)
        .center_y()
        .child(glass_icon(
            t,
            if is_dir { &ic::FOLDER_PLUS } else { &ic::FILE_PLUS },
            12.5,
            t.accent,
        ))
        .child(el().grow(1.0).min_w(0.0).child(
            glass_input(
                t,
                kit,
                "exp-create-input",
                &s.ws.create_entry_input,
                if is_dir { "folder-name" } else { "file-name.rs" },
                None,
                |s: &mut WatchmanState| &mut s.ws.create_entry_input,
            )
            .on_key(|s: &mut WatchmanState, ev, _| {
                if ev.key == Key::Enter {
                    s.commit_create_fs_entry();
                    true
                } else if ev.key == Key::Escape {
                    s.ws.creating_entry = None;
                    true
                } else {
                    false
                }
            }),
        ))
        .child(icon_button(
            t,
            "exp-create-ok",
            &ic::CHECK,
            "Create",
            20.0,
            false,
            true,
            |s: &mut WatchmanState| s.commit_create_fs_entry(),
        ))
        .child(icon_button(
            t,
            "exp-create-cancel",
            &ic::X,
            "Cancel",
            20.0,
            false,
            false,
            |s: &mut WatchmanState| s.ws.creating_entry = None,
        ))
}
