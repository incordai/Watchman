//! Native in-workspace Code Editor, Syntax-Highlighted File Viewer, Binary Hex Viewer &
//! Git Diff Pane (`FilePane.tsx` + `SurfaceTabs.tsx` 1:1 port):
//! - Real 190-language syntax highlighting via `rune_kit::syntax::{SyntaxSession, SyntaxTheme}` + `rune::rich`.
//! - No silent 800/1200 line caps (up to 4,000 lines immediately + 1-click "Show all N lines").
//! - Built-in inline **Find & Replace** (`ed-find-toggle`, match count, Replace All, line highlights).
//! - Built-in inline **Edit (`Pencil`)** & **Save (`Save` / `Ctrl+S`)** directly inside the file pane.
//! - Rich `BinaryFileView` with size, extension badge, and 256-byte hex + ASCII dump preview.

#![forbid(unsafe_code)]

use rune::{Color, El, Key, ScrollSpec, col, el, rich, row, text};
use rune_kit::Kit;
use rune_kit::syntax::{SyntaxSession, SyntaxTheme};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, file_type_icon, glass_divider, glass_icon, glass_input,
    glass_textarea, icon_button, with_glass_pressed_edge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{
    EditorFileTab, FileTabDrag, WatchmanState, WorkspaceTabEntry, WorkspaceViewer,
};

const DEFAULT_VISIBLE_LINES: usize = 4_000;

pub(super) fn editor_pane_view(tab: &WorkspaceTabEntry, t: &WatchmanTheme, kit: &Kit) -> El {
    let active_file = tab.active_editor_file();
    let tab_id = tab.id.clone();

    let show_surface_tabs = tab.has_split() || tab.editor_files.len() > 1;

    let surface_bar = show_surface_tabs.then(|| {
        let mut tabs_strip = row()
            .key("ed-surface-tabs")
            .grow(1.0)
            .min_w(0.0)
            .h_full()
            .gap(3.0)
            .center_y()
            .scroll_x()
            .scroll_x_wheel(true);

        for (idx, file) in tab.editor_files.iter().enumerate() {
            let is_active = active_file.is_some_and(|a| a.id == file.id);
            tabs_strip = tabs_strip.child(surface_tab_item(tab, idx, file, is_active, t));
        }

        let mut right_actions = row().shrink_by(0.0).center_y().gap(3.0);

        if let Some(af) = active_file
            && af.is_editable_file()
        {
            right_actions = right_actions.child(edit_save_controls(&tab_id, af, t));
        }

        if tab.has_split()
            && let Some(af) = active_file
        {
            let tid = tab_id.clone();
            let fid = af.id.clone();
            right_actions = right_actions.child(icon_button(
                t,
                "ed-move-top",
                &ic::ARROW_UP,
                "Move file to top bar (or drag grip/tab up)",
                22.0,
                false,
                false,
                move |s: &mut WatchmanState| s.detach_file_to_top_bar(&tid, &fid, None),
            ));
        }

        let grip = active_file.map(|af| {
            let payload = FileTabDrag {
                from_tab_id: tab_id.clone(),
                file_id: af.id.clone(),
            };
            el().key("ed-drag-grip")
                .size(18.0, 22.0)
                .center()
                .radius(4.0)
                .hover(t.selection_subtle)
                .help("Drag up to top bar to open as its own tab")
                .drag_payload(payload)
                .drag_preview_label(af.title.clone())
                .child(glass_icon(t, &ic::GRIP_VERTICAL, 12.5, t.content_faint))
        });

        col()
            .w_full()
            .min_w(0.0)
            .child(
                row()
                    .key("ed-surface-bar")
                    .w_full()
                    .min_w(0.0)
                    .h(34.0)
                    .px(6.0)
                    .gap(4.0)
                    .center_y()
                    .justify_between()
                    .clip_x()
                    .fill(t.sidebar_bg)
                    .children(grip)
                    .child(tabs_strip)
                    .child(right_actions),
            )
            .child(glass_divider(t))
    });

    let body = match active_file {
        Some(af) => viewer_content(&tab_id, af, !show_surface_tabs, t, kit),
        None => col().grow(1.0).min_h(0.0),
    };

    col()
        .key("ws-editor-pane")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .clip_x()
        .children(surface_bar)
        .child(body)
}

fn edit_save_controls(tab_id: &str, file: &EditorFileTab, t: &WatchmanTheme) -> El {
    let tid_find = tab_id.to_string();
    let fid_find = file.id.clone();
    let tid_edit = tab_id.to_string();
    let fid_edit = file.id.clone();
    let tid_save = tab_id.to_string();
    let fid_save = file.id.clone();

    row()
        .center_y()
        .gap(2.0)
        .child(icon_button(
            t,
            "ed-find-toggle",
            &ic::SEARCH,
            "Find & Replace in file",
            22.0,
            file.find_open,
            false,
            move |s: &mut WatchmanState| s.toggle_editor_find(&tid_find, &fid_find),
        ))
        .child(icon_button(
            t,
            "ed-edit-toggle",
            &ic::PENCIL,
            if file.editing {
                "Exit edit mode"
            } else {
                "Edit file inline"
            },
            22.0,
            file.editing,
            false,
            move |s: &mut WatchmanState| s.toggle_editor_file_edit(&tid_edit, &fid_edit),
        ))
        .children((file.editing || file.dirty).then(|| {
            icon_button(
                t,
                "ed-save-file",
                &ic::SAVE,
                "Save file (Ctrl+S)",
                22.0,
                file.dirty,
                file.dirty,
                move |s: &mut WatchmanState| s.save_editor_file(&tid_save, &fid_save),
            )
        }))
}

fn surface_tab_item(
    tab: &WorkspaceTabEntry,
    idx: usize,
    file: &EditorFileTab,
    active: bool,
    t: &WatchmanTheme,
) -> El {
    let fg = if active { t.content } else { t.content_muted };
    let tid_sel = tab.id.clone();
    let fid_sel = file.id.clone();
    let tid_close = tab.id.clone();
    let fid_close = file.id.clone();

    let lead_icon = if file.is_diff {
        glass_icon(t, &ic::GIT_COMPARE, 13.0, t.accent)
    } else {
        file_type_icon(t, &file.icon_name, false, false, false, 13.5)
    };

    let drag_payload = FileTabDrag {
        from_tab_id: tab.id.clone(),
        file_id: file.id.clone(),
    };

    let base = row()
        .key(format!("ed-tab-{idx}"))
        .role("tab")
        .label(file.title.clone())
        .help(format!(
            "{} · Drag up to top bar to open as its own tab",
            file.title
        ))
        .checked(active)
        .max_w(190.0)
        .h(24.0)
        .pl(6.0)
        .pr(3.0)
        .gap(5.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if active {
            t.selection
        } else {
            Color::TRANSPARENT
        })
        .hover(if active {
            t.selection
        } else {
            t.selection_subtle
        })
        .on_press(move |s: &mut WatchmanState| s.select_editor_file(&tid_sel, &fid_sel))
        .drag_payload(drag_payload)
        .drag_preview_label(file.title.clone())
        .child(lead_icon)
        .child(
            text(file.title.clone())
                .font(typo::small())
                .color(fg)
                .truncate(),
        )
        .children(file.dirty.then(|| {
            el().size(6.0, 6.0)
                .radius(3.0)
                .fill(t.accent)
                .help("Unsaved changes")
        }))
        .child(
            el().key(format!("ed-tab-close-{idx}"))
                .role("button")
                .label(format!("Close {}", file.title))
                .help("Close file")
                .size(16.0, 16.0)
                .center()
                .radius(4.0)
                .clip_rounded(4.0)
                .hover(t.content.alpha(0.12))
                .on_press(move |s: &mut WatchmanState| s.close_editor_file(&tid_close, &fid_close))
                .child(glass_icon(t, &ic::CLOSE, 10.0, t.content_muted)),
        );

    if active {
        with_glass_pressed_edge(base, t, dim::RADIUS_CHIP)
    } else {
        base
    }
}

fn find_replace_bar(
    tab_id: &str,
    file: &EditorFileTab,
    content: &str,
    t: &WatchmanTheme,
    kit: &Kit,
) -> El {
    let needle = file.find_buf.text.as_str();
    let match_count = if needle.is_empty() {
        0
    } else {
        content.matches(needle).count()
    };
    let tid_rep = tab_id.to_string();
    let fid_rep = file.id.clone();
    let tid_close = tab_id.to_string();
    let fid_close = file.id.clone();

    row()
        .key("ed-find-replace-bar")
        .w_full()
        .px(12.0)
        .py(6.0)
        .gap(8.0)
        .center_y()
        .flex_wrap()
        .fill(t.sidebar_bg)
        .child(
            el().w(180.0).child(glass_input(
                t,
                kit,
                "ed-find-in",
                &file.find_buf,
                "Find in file...",
                None,
                |s: &mut WatchmanState| s.active_editor_find_buf_mut(),
            )),
        )
        .child(
            el().w(180.0).child(glass_input(
                t,
                kit,
                "ed-replace-in",
                &file.replace_buf,
                "Replace with...",
                None,
                |s: &mut WatchmanState| s.active_editor_replace_buf_mut(),
            )),
        )
        .child(badge(
            t,
            if needle.is_empty() {
                "Find".to_string()
            } else {
                format!("{match_count} match{}", if match_count == 1 { "" } else { "es" })
            },
            if match_count > 0 {
                t.accent
            } else {
                t.content_muted
            },
        ))
        .child(button(
            t,
            "ed-replace-all-btn",
            "Replace All",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            None,
            None,
            Some("Replace all occurrences in this file"),
            move |s: &mut WatchmanState| s.editor_replace_all(&tid_rep, &fid_rep),
        ))
        .child(icon_button(
            t,
            "ed-find-close",
            &ic::CLOSE,
            "Close find bar",
            20.0,
            false,
            false,
            move |s: &mut WatchmanState| s.toggle_editor_find(&tid_close, &fid_close),
        ))
}

fn binary_file_view(rel_path: &str, full_path: &str, t: &WatchmanTheme) -> El {
    let size_bytes = std::fs::metadata(full_path).map(|m| m.len()).unwrap_or(0);
    let ext = std::path::Path::new(rel_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin")
        .to_ascii_uppercase();
    let hex_dump = std::fs::File::open(full_path)
        .ok()
        .and_then(|mut f| {
            use std::io::Read;
            let mut buf = vec![0u8; 256];
            let n = f.read(&mut buf).ok()?;
            buf.truncate(n);
            let mut lines = Vec::new();
            for (row_idx, chunk) in buf.chunks(16).enumerate() {
                let hex: String = chunk
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<Vec<_>>()
                    .join(" ");
                let ascii: String = chunk
                    .iter()
                    .map(|&b| {
                        if b.is_ascii_graphic() || b == b' ' {
                            b as char
                        } else {
                            '.'
                        }
                    })
                    .collect();
                lines.push(format!("{:04x}: {:<47}  {ascii}", row_idx * 16, hex));
            }
            Some(lines.join("\n"))
        })
        .unwrap_or_default();

    col()
        .key("ws-binary-file-view")
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .padding(20.0)
        .gap(12.0)
        .scroll(ScrollSpec::default())
        .child(
            row()
                .center_y()
                .gap(8.0)
                .child(badge(t, format!("BINARY · {ext}"), t.accent))
                .child(badge(
                    t,
                    watchman_engine::format_bytes(size_bytes),
                    t.content_muted,
                )),
        )
        .child(
            text(format!(
                "Binary file `{rel_path}` — showing first 256 bytes (hex + ASCII)."
            ))
            .font(typo::small())
            .color(t.content_muted),
        )
        .children((!hex_dump.is_empty()).then(|| {
            el().w_full()
                .padding(12.0)
                .radius(dim::RADIUS_CARD)
                .fill(t.sidebar_bg)
                .child(
                    text(hex_dump)
                        .font(typo::mono())
                        .color(t.content_secondary)
                        .wrap(),
                )
        }))
}

/// Renders the workspace file preview, editor, or hunk-stageable Git diff viewer surface.
/// Topic: workspace viewer ui
fn viewer_content(
    tab_id: &str,
    file: &EditorFileTab,
    show_edit_in_meta: bool,
    t: &WatchmanTheme,
    kit: &Kit,
) -> El {
    match &file.viewer {
        WorkspaceViewer::File(preview) => {
            let lang_label = rune_kit::syntax::lang_for_path(&preview.rel_path)
                .unwrap_or("plain")
                .to_string();
            let meta_bar = row()
                .key("ws-file-meta-bar")
                .w_full()
                .min_w(0.0)
                .px(10.0)
                .py(5.0)
                .gap(8.0)
                .center_y()
                .justify_between()
                .clip_x()
                .child(
                    el().grow(1.0).min_w(0.0).clip_x().child(
                        text(preview.rel_path.clone())
                            .font(typo::small())
                            .color(t.content_faint)
                            .truncate(),
                    ),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(6.0)
                        .children(
                            file.dirty
                                .then(|| badge(t, "Modified", watchman_theme::srgb(251, 191, 36))),
                        )
                        .children((!preview.is_binary).then(|| {
                            badge(t, lang_label.clone(), t.accent)
                        }))
                        .child(badge(
                            t,
                            format!("{} lines", preview.line_count),
                            t.content_muted,
                        ))
                        .children(preview.truncated.then(|| {
                            badge(t, "Truncated", watchman_theme::srgb(251, 191, 36))
                        }))
                        .children(
                            (show_edit_in_meta && file.is_editable_file())
                                .then(|| edit_save_controls(tab_id, file, t)),
                        ),
                );

            let active_find_text = if file.editing || file.dirty {
                file.edit_buf.text.as_str()
            } else {
                preview.content.as_str()
            };
            let find_bar = (file.find_open && !preview.is_binary)
                .then(|| find_replace_bar(tab_id, file, active_find_text, t, kit));

            let body = if preview.is_binary {
                binary_file_view(&preview.rel_path, &preview.full_path, t)
            } else if file.editing {
                let tid_save = tab_id.to_string();
                let fid_save = file.id.clone();
                let editor_el = glass_textarea(
                    kit,
                    &file.edit_buf,
                    "Edit file...",
                    24,
                    200,
                    |s: &mut WatchmanState| s.active_editor_file_buf_mut(),
                    move |s: &mut WatchmanState, ev, _| {
                        if (ev.mods.ctrl || ev.mods.cmd)
                            && matches!(&ev.key, Key::Text(c) if c.eq_ignore_ascii_case("s"))
                        {
                            s.save_editor_file(&tid_save, &fid_save);
                            true
                        } else {
                            false
                        }
                    },
                )
                .key(format!("ed-textarea-{}", file.id));

                col()
                    .key("ws-file-editor-surface")
                    .grow(1.0)
                    .min_h(0.0)
                    .w_full()
                    .padding(12.0)
                    .scroll(ScrollSpec::default())
                    .child(editor_el)
            } else {
                let all_lines: Vec<&str> = preview.content.lines().collect();
                let total_lines = all_lines.len();
                let limit = if file.show_all_lines {
                    total_lines
                } else {
                    DEFAULT_VISIBLE_LINES.min(total_lines)
                };
                let mut syn = SyntaxSession::for_path(&preview.rel_path, &preview.content);
                syn.flush();
                let syn_theme = SyntaxTheme::from_kit(kit);
                let needle = file.find_buf.text.as_str();

                // Group code lines into one selection container while keeping line numbers unselectable
                // so dragging across lines copies pure source code cleanly.
                let mut lines_col = col()
                    .w_full()
                    .min_w(0.0)
                    .px(10.0)
                    .py(10.0)
                    .gap(2.0)
                    .selection_group(true);
                for (i, line) in all_lines.iter().take(limit).enumerate() {
                    let line_no = i + 1;
                    let is_jump = file.highlight_line == Some(line_no);
                    let is_match = !needle.is_empty() && line.contains(needle);
                    let row_bg = if is_jump {
                        t.accent.alpha(0.18)
                    } else if is_match {
                        t.accent.alpha(0.10)
                    } else {
                        Color::TRANSPARENT
                    };
                    let code_el = match syn.line_spans(i, &syn_theme, 0) {
                        Some((_, spans)) if !spans.is_empty() => rich((*line).to_string(), spans)
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .w_full()
                            .selectable(true)
                            .wrap(),
                        _ => text((*line).to_string())
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .w_full()
                            .selectable(true)
                            .wrap(),
                    };
                    lines_col = lines_col.child(
                        row()
                            .w_full()
                            .min_w(0.0)
                            .gap(8.0)
                            .px(4.0)
                            .radius(3.0)
                            .fill(row_bg)
                            .child(
                                el().w(36.0).shrink_by(0.0).child(
                                    text(format!("{line_no:>4}"))
                                        .font(typo::mono())
                                        .color(if is_jump { t.accent } else { t.content_faint }),
                                ),
                            )
                            .child(el().w(0.0).grow(1.0).min_w(0.0).clip_x().child(code_el)),
                    );
                }
                if total_lines > limit {
                    let tid_more = tab_id.to_string();
                    let fid_more = file.id.clone();
                    lines_col = lines_col.child(
                        row().w_full().py(10.0).center().child(button(
                            t,
                            "ed-show-all-lines",
                            format!("Show all {total_lines} lines (+{})", total_lines - limit),
                            ButtonKind::Secondary,
                            ButtonSize::Sm,
                            None,
                            None,
                            None,
                            move |s: &mut WatchmanState| s.editor_show_all_lines(&tid_more, &fid_more),
                        )),
                    );
                }
                lines_col.grow(1.0).min_w(0.0).min_h(0.0).scroll(ScrollSpec::default())
            };

            col()
                .key("ws-file-viewer")
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .w_full()
                .clip_x()
                .child(meta_bar)
                .children(find_bar)
                .child(glass_divider(t))
                .child(body)
        }
        WorkspaceViewer::Diff {
            title,
            subtitle,
            badge_label,
            diff_text,
            ..
        } => {
            let meta_bar = row()
                .w_full()
                .min_w(0.0)
                .px(10.0)
                .py(5.0)
                .gap(8.0)
                .center_y()
                .justify_between()
                .clip_x()
                .child(
                    el().grow(1.0).min_w(0.0).clip_x().child(
                        text(format!("{title} — {subtitle}"))
                            .font(typo::small())
                            .color(t.content_faint)
                            .truncate(),
                    ),
                )
                .child(el().shrink_by(0.0).child(badge(t, badge_label.clone(), t.accent)));

            let all_lines: Vec<&str> = diff_text.lines().collect();
            let total_lines = all_lines.len();
            let limit = if file.show_all_lines {
                total_lines
            } else {
                DEFAULT_VISIBLE_LINES.min(total_lines)
            };
            let allow_hunk_actions = matches!(
                badge_label.to_ascii_uppercase().as_str(),
                "UNSTAGED" | "DIFF"
            );

            let mut diff_col = col().w_full().px(12.0).py(10.0).gap(1.0);
            for (line_idx, line) in all_lines.iter().take(limit).enumerate() {
                if line.starts_with("@@") && allow_hunk_actions
                    && let Some(patch) = extract_single_hunk_patch(&all_lines, line_idx)
                {
                    let patch_stage = patch.clone();
                    let patch_revert = patch;
                    diff_col = diff_col.child(
                        row()
                            .key(format!("diff-hunk-{line_idx}"))
                            .w_full()
                            .px(6.0)
                            .py(2.0)
                            .gap(6.0)
                            .center_y()
                            .fill(t.accent.alpha(0.08))
                            .child(el().grow(1.0).min_w(0.0).child(
                                text((*line).to_string())
                                    .font(typo::mono())
                                    .color(t.accent)
                                    .truncate(),
                            ))
                            .child(button(
                                t,
                                format!("diff-hunk-stage-{line_idx}"),
                                "Stage Hunk",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                None,
                                None,
                                Some("Stage only this diff hunk into the Git index"),
                                move |s: &mut WatchmanState| {
                                    s.apply_git_diff_hunk(patch_stage.clone(), true);
                                },
                            ))
                            .child(button(
                                t,
                                format!("diff-hunk-revert-{line_idx}"),
                                "Revert Hunk",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                None,
                                None,
                                Some("Revert only this diff hunk from the working tree"),
                                move |s: &mut WatchmanState| {
                                    s.apply_git_diff_hunk(patch_revert.clone(), false);
                                },
                            )),
                    );
                    continue;
                }
                let (fg, bg) = if line.starts_with('+') && !line.starts_with("+++") {
                    (t.sage, t.sage.alpha(0.10))
                } else if line.starts_with('-') && !line.starts_with("---") {
                    (t.danger, t.danger.alpha(0.10))
                } else if line.starts_with("@@") {
                    (t.accent, t.accent.alpha(0.08))
                } else {
                    (t.content_secondary, Color::TRANSPARENT)
                };
                // Wrap diff lines inside a vertical container so long lines never clip horizontally.
                diff_col = diff_col.child(
                    col().w_full().min_w(0.0).px(6.0).py(1.0).fill(bg).child(
                        text((*line).to_string())
                            .font(typo::mono())
                            .color(fg)
                            .w_full()
                            .min_w(0.0)
                            .shrink()
                            .wrap(),
                    ),
                );
            }
            if total_lines > limit {
                let tid_more = tab_id.to_string();
                let fid_more = file.id.clone();
                diff_col = diff_col.child(
                    row().w_full().py(10.0).center().child(button(
                        t,
                        "ed-diff-show-all",
                        format!("Show all {total_lines} diff lines"),
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        move |s: &mut WatchmanState| s.editor_show_all_lines(&tid_more, &fid_more),
                    )),
                );
            }

            col()
                .key("ws-diff-viewer")
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .child(meta_bar)
                .child(glass_divider(t))
                .child(diff_col.grow(1.0).min_h(0.0).scroll(ScrollSpec::default()))
        }
    }
}

/// Parses `(old_count, new_count)` from a unified diff hunk header `@@ -a[,b] +c[,d] @@`.
fn parse_hunk_counts(header: &str) -> Option<(usize, usize)> {
    let rest = header.strip_prefix("@@ ")?;
    let end = rest.find(" @@")?;
    let mut parts = rest[..end].split_whitespace();
    let old_tok = parts.next()?.strip_prefix('-')?;
    let new_tok = parts.next()?.strip_prefix('+')?;
    let parse_count = |tok: &str| -> Option<usize> {
        match tok.split_once(',') {
            Some((_, cnt)) => cnt.parse::<usize>().ok(),
            None => Some(1),
        }
    };
    Some((parse_count(old_tok)?, parse_count(new_tok)?))
}

/// Extracts a standalone unified diff patch containing only the hunk starting at `hunk_idx`,
/// paired with its exact file headers (preserving `diff --git`, mode/rename/index, `--- `, `+++ `)
/// and tracking exact `@@` old/new line counts so content lines like `--- comment` or `+++ count`
/// never truncate the hunk or corrupt headers.
fn extract_single_hunk_patch(lines: &[&str], hunk_idx: usize) -> Option<String> {
    let hunk_hdr = *lines.get(hunk_idx)?;
    let (mut old_rem, mut new_rem) = parse_hunk_counts(hunk_hdr)?;

    // Locate the start of this file's diff section (`diff --git ` or start of buffer).
    let mut file_start = 0usize;
    for i in (0..hunk_idx).rev() {
        if lines[i].starts_with("diff --git ") {
            file_start = i;
            break;
        }
    }

    // Collect the exact file header block preceding the FIRST `@@` in this file section.
    let mut patch = String::new();
    let mut has_old_hdr = false;
    let mut has_new_hdr = false;
    for &line in &lines[file_start..=hunk_idx] {
        if line.starts_with("@@") {
            break;
        }
        if line.starts_with("--- ") {
            has_old_hdr = true;
        } else if line.starts_with("+++ ") {
            has_new_hdr = true;
        }
        patch.push_str(line);
        patch.push('\n');
    }
    if !has_old_hdr || !has_new_hdr {
        return None;
    }

    patch.push_str(hunk_hdr);
    patch.push('\n');

    for &line in lines.iter().skip(hunk_idx + 1) {
        if old_rem == 0 && new_rem == 0 {
            if line.starts_with('\\') {
                patch.push_str(line);
                patch.push('\n');
                continue;
            }
            break;
        }
        if let Some(first) = line.bytes().next() {
            match first {
                b' ' => {
                    old_rem = old_rem.saturating_sub(1);
                    new_rem = new_rem.saturating_sub(1);
                    patch.push_str(line);
                    patch.push('\n');
                }
                b'-' => {
                    old_rem = old_rem.saturating_sub(1);
                    patch.push_str(line);
                    patch.push('\n');
                }
                b'+' => {
                    new_rem = new_rem.saturating_sub(1);
                    patch.push_str(line);
                    patch.push('\n');
                }
                b'\\' => {
                    patch.push_str(line);
                    patch.push('\n');
                }
                _ => break,
            }
        } else {
            break;
        }
    }
    Some(patch)
}

#[cfg(test)]
mod tests {
    use super::extract_single_hunk_patch;

    #[test]
    fn extracts_single_hunk_with_file_headers_and_handles_dash_plus_content() {
        let diff = "\
diff --git a/src/a.sql b/src/a.sql
new file mode 100644
index 1111111..2222222 100644
--- a/src/a.sql
+++ b/src/a.sql
@@ -1,3 +1,3 @@
 SELECT 1;
--- old sql comment
+++ added marker
 SELECT 2;
@@ -10,3 +10,3 @@
 SELECT 3;
-old2();
+new2();
 SELECT 4;
\\ No newline at end of file";
        let lines: Vec<&str> = diff.lines().collect();
        let hunk1 = extract_single_hunk_patch(&lines, 5).expect("first hunk");
        assert!(hunk1.contains("new file mode 100644\n"));
        assert!(hunk1.contains("--- a/src/a.sql\n+++ b/src/a.sql\n@@ -1,3 +1,3 @@"));
        assert!(hunk1.contains("--- old sql comment\n+++ added marker\n SELECT 2;\n"));
        assert!(!hunk1.contains("new2()"));

        let hunk2 = extract_single_hunk_patch(&lines, 10).expect("second hunk");
        assert!(hunk2.contains("--- a/src/a.sql\n+++ b/src/a.sql\n@@ -10,3 +10,3 @@"));
        assert!(!hunk2.contains("old sql comment"));
        assert!(hunk2.contains("+new2();"));
        assert!(hunk2.contains("\\ No newline at end of file"));
    }
}
