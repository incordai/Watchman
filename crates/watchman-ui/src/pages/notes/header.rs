//! 1:1 Pure-Rust port of `NoteEditorHeader.tsx` + `NotePlacePicker.tsx` + `NoteTagsEditor.tsx`:
//! - Row 1: `[File] Note` · `slug` · `NotePlacePicker` dropdown (`Personal` chat groups | `Projects` searchable list)
//! - Row 2: Big frameless `20px` semibold title input (`placeholder: "Untitled"`)
//! - Row 3: `Updated <relative time>`
//! - Row 4: `NoteTagsEditor` (`Tags` label + removable `#tag ×` chips + inline `Add tag…` field)
//! - Row 5: Exact 5 action buttons (`Add to chat`, `Dictate`, `Export HTML`, `History (N)`, `Delete`)
//!   + floating Revision History popover (`Save snapshot`, `+added/-removed lines`, `Restore`).

#![forbid(unsafe_code)]

use rune::{Color, El, Key, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, TextInput};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, button, glass_icon, glass_input, neu_raised,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{NotePlaceTab, WatchmanState};

use super::{format_relative_time_ms, note_slug, project_leaf_name, revision_line_delta};

fn current_place_label(s: &WatchmanState) -> (bool, String) {
    let raw = s.mem.note_project.text.trim();
    if raw.is_empty() {
        let name = s
            .uma
            .workspaces
            .first()
            .map(|w| w.name.clone())
            .unwrap_or_else(|| "Personal".into());
        return (false, name);
    }
    if let Some(gid) = raw.strip_prefix("group:") {
        let name = s
            .uma
            .workspaces
            .iter()
            .find(|w| w.id == gid)
            .map(|w| w.name.clone())
            .unwrap_or_else(|| "Personal".into());
        return (false, name);
    }
    (true, project_leaf_name(raw))
}

fn place_picker_popover(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let tab = s.mem.note_place_tab;
    let raw_place = s.mem.note_project.text.trim();
    let cur_group = raw_place
        .strip_prefix("group:")
        .or_else(|| {
            if raw_place.is_empty() {
                s.uma.workspaces.first().map(|w| w.id.as_str())
            } else {
                None
            }
        });
    let filter_q = s.mem.note_place_filter.text.trim().to_ascii_lowercase();

    let tab_btn = |id: NotePlaceTab, label: &'static str, key: &'static str| {
        let active = tab == id;
        el().key(key)
            .role("button")
            .grow(1.0)
            .h(24.0)
            .px(8.0)
            .center()
            .radius(dim::RADIUS_CHIP)
            .fill(if active {
                t.content.alpha(0.10)
            } else {
                Color::TRANSPARENT
            })
            .hover(t.content.alpha(0.06))
            .on_press(move |st: &mut WatchmanState| st.mem.note_place_tab = id)
            .child(
                text(label)
                    .font(typo::small())
                    .color(if active { t.content } else { t.content_muted }),
            )
    };

    let mut content = col()
        .w(248.0)
        .padding(6.0)
        .gap(6.0)
        .child(
            row()
                .w_full()
                .gap(4.0)
                .child(tab_btn(NotePlaceTab::Personal, "Personal", "note-place-tab-personal"))
                .child(tab_btn(NotePlaceTab::Projects, "Projects", "note-place-tab-projects")),
        );

    if tab == NotePlaceTab::Personal {
        let mut list = col().w_full().gap(2.0);
        for ws in &s.uma.workspaces {
            let chosen = cur_group == Some(ws.id.as_str());
            let gid = ws.id.clone();
            list = list.child(
                row()
                    .key(format!("note-place-group-{}", ws.id))
                    .role("button")
                    .w_full()
                    .h(28.0)
                    .px(8.0)
                    .center_y()
                    .radius(dim::RADIUS_CHIP)
                    .fill(if chosen { t.selection } else { Color::TRANSPARENT })
                    .hover(t.content.alpha(0.08))
                    .on_press(move |st: &mut WatchmanState| st.note_move_to_group(gid.clone()))
                    .child(
                        text(ws.name.clone())
                            .font(typo::small())
                            .color(if chosen { t.content } else { t.content_secondary })
                            .truncate(),
                    ),
            );
        }
        content = content.child(list);
    } else {
        content = content.child(glass_input(
            t,
            kit,
            "note-place-search",
            &s.mem.note_place_filter,
            "Search projects…",
            Some(&ic::SEARCH),
            |st: &mut WatchmanState| &mut st.mem.note_place_filter,
        ));
        let mut plist = col()
            .w_full()
            .max_h(210.0)
            .scroll(ScrollSpec::default())
            .gap(2.0);
        let mut count = 0usize;
        for proj in &s.engine.projects {
            let pname = s.project_display_name(proj);
            if !filter_q.is_empty() && !pname.to_ascii_lowercase().contains(&filter_q) {
                continue;
            }
            count += 1;
            let chosen = raw_place.eq_ignore_ascii_case(&proj.path)
                || raw_place.eq_ignore_ascii_case(&proj.name);
            let path_clone = proj.path.clone();
            plist = plist.child(
                row()
                    .key(format!("note-place-proj-{}", proj.id))
                    .role("button")
                    .w_full()
                    .h(28.0)
                    .px(8.0)
                    .center_y()
                    .radius(dim::RADIUS_CHIP)
                    .fill(if chosen { t.selection } else { Color::TRANSPARENT })
                    .hover(t.content.alpha(0.08))
                    .on_press(move |st: &mut WatchmanState| {
                        st.note_move_to_project(path_clone.clone())
                    })
                    .child(
                        text(pname)
                            .font(typo::small())
                            .color(if chosen { t.content } else { t.content_secondary })
                            .truncate(),
                    ),
            );
        }
        if count == 0 {
            plist = plist.child(
                el().px(8.0).py(4.0).child(
                    text("No projects")
                        .font(typo::small())
                        .color(t.content_faint),
                ),
            );
        }
        content = content.child(plist);
    }

    el().key("note-place-popover")
        .child(neu_raised(content, t, dim::RADIUS_CARD))
}

fn revisions_popover(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let mut box_col = col()
        .w(360.0)
        .padding(12.0)
        .gap(8.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(
                    text("Revision History")
                        .font(typo::label())
                        .color(t.content),
                )
                .child(button(
                    t,
                    "note-rev-snapshot-btn",
                    "Save snapshot",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.save_note_snapshot("Manual snapshot"),
                )),
        );

    if s.mem.note_revisions.is_empty() {
        box_col = box_col.child(
            el().w_full().py(10.0).center().child(
                text("No snapshots yet. Snapshots are saved automatically as you edit.")
                    .font(typo::small())
                    .color(t.content_faint)
                    .wrap(),
            ),
        );
    } else {
        let mut list = col()
            .w_full()
            .max_h(220.0)
            .scroll(ScrollSpec::default())
            .gap(6.0);
        for rev in s.mem.note_revisions.iter().rev().take(12) {
            let rid = rev.id.clone();
            let (added, removed) = revision_line_delta(&rev.body, &s.mem.note_body.text);
            let when = format_relative_time_ms(rev.saved_at_ms);
            let title_lbl = if !rev.label.is_empty() {
                rev.label.clone()
            } else if !rev.title.is_empty() {
                rev.title.clone()
            } else {
                "Snapshot".into()
            };
            list = list.child(
                row()
                    .key(format!("note-rev-row-{}", rev.id))
                    .w_full()
                    .px(10.0)
                    .py(7.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .radius(dim::RADIUS_CHIP)
                    .fill(t.content.alpha(0.03))
                    .border(1.0, t.stroke)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(2.0)
                            .child(
                                text(title_lbl)
                                    .font(typo::small())
                                    .color(t.content)
                                    .truncate(),
                            )
                            .child(
                                text(format!("{when} · +{added}/-{removed} lines"))
                                    .font(typo::small())
                                    .color(t.content_muted),
                            ),
                    )
                    .child(button(
                        t,
                        format!("note-rev-restore-{}", rev.id),
                        "Restore",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::ROTATE_CCW),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.restore_note_revision(&rid),
                    )),
            );
        }
        box_col = box_col.child(list);
    }

    el().key("note-revisions-drawer")
        .child(neu_raised(box_col, t, dim::RADIUS_CARD))
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let title_str = s.mem.note_title.text.trim();
    let slug = note_slug(title_str);
    let (is_project, place_label) = current_place_label(s);
    let updated_rel = format_relative_time_ms(s.mem.note_updated_at_ms);
    let can_add_to_chat = !s.mem.note_body.text.trim().is_empty();

    // Row 1: `[File] Note  <slug>  [Place ▾]`
    let mut breadcrumb = row()
        .w_full()
        .center_y()
        .gap(8.0)
        .child(glass_icon(t, &ic::FILE, 14.0, t.content_muted))
        .child(text("Note").font(typo::small()).color(t.content_muted));
    if !slug.is_empty() {
        breadcrumb = breadcrumb.child(
            text(slug)
                .font(typo::small())
                .color(t.content_faint)
                .truncate(),
        );
    }
    breadcrumb = breadcrumb.child(
        row()
            .key("note-place-picker-btn")
            .role("button")
            .h(26.0)
            .px(7.0)
            .center_y()
            .gap(4.0)
            .radius(dim::RADIUS_CHIP)
            .fill(if s.mem.note_place_open {
                t.content.alpha(0.08)
            } else {
                Color::TRANSPARENT
            })
            .hover(t.content.alpha(0.06))
            .help("Which memory keeps this note: a chat group or a project")
            .on_press(move |st: &mut WatchmanState| {
                st.mem.note_place_tab = if is_project {
                    NotePlaceTab::Projects
                } else {
                    NotePlaceTab::Personal
                };
                st.mem.note_place_open = !st.mem.note_place_open;
            })
            .child(
                text(place_label)
                    .font(typo::small())
                    .color(t.content_secondary)
                    .truncate(),
            )
            .child(glass_icon(t, &ic::CHEVRON_DOWN, 12.0, t.content_muted)),
    );

    // Row 2: Big frameless 20px bold title input (`placeholder: "Untitled"`)
    let title_input = el()
        .key("note-title-input")
        .w_full()
        .child(
            TextInput::new(&s.mem.note_title)
                .plain()
                .width(None)
                .label("Note title")
                .placeholder("Untitled")
                .on_edit(|st: &mut WatchmanState| &mut st.mem.note_title)
                .on_key_preview(|st: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter {
                        st.save_active_note_quiet();
                        return true;
                    }
                    false
                })
                .build(kit),
        );

    // Row 4: `NoteTagsEditor` (`Tags` + removable `#tag ×` chips + inline `Add tag…`)
    let mut tags_row = row()
        .key("note-tags-editor")
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .center_y()
        .gap(6.0)
        .child(text("Tags").font(typo::small()).color(t.content_faint));

    for tag in &s.mem.note_tags_list {
        let rm_tag = tag.clone();
        tags_row = tags_row.child(
            row()
                .key(format!("note-tag-chip-{tag}"))
                .h(24.0)
                .pl(8.0)
                .pr(4.0)
                .center_y()
                .gap(4.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.content.alpha(0.08))
                .child(
                    text(format!("#{tag}"))
                        .font(typo::small())
                        .color(t.content_secondary),
                )
                .child(
                    el().key(format!("note-tag-rm-{tag}"))
                        .role("button")
                        .w(16.0)
                        .h(16.0)
                        .center()
                        .radius(4.0)
                        .hover(t.content.alpha(0.12))
                        .on_press(move |st: &mut WatchmanState| st.note_remove_tag(&rm_tag))
                        .child(glass_icon(t, &ic::X, 10.0, t.content_muted)),
                ),
        );
    }

    if s.mem.note_tags_list.len() < 12 {
        tags_row = tags_row.child(
            el().key("note-tag-add-input").w(120.0).h(24.0).child(
                TextInput::new(&s.mem.note_tag_input)
                    .plain()
                    .width(None)
                    .label("Add note tag")
                    .placeholder("Add tag…")
                    .on_edit(|st: &mut WatchmanState| &mut st.mem.note_tag_input)
                    .on_key_preview(|st: &mut WatchmanState, ev, _| {
                        if ev.key == Key::Enter {
                            let val = st.mem.note_tag_input.text.clone();
                            st.note_add_tag(&val);
                            return true;
                        }
                        if ev.key == Key::Backspace && st.mem.note_tag_input.text.is_empty()
                            && let Some(last) = st.mem.note_tags_list.last().cloned() {
                                st.note_remove_tag(&last);
                                return true;
                            }
                        false
                    })
                    .build(kit),
            ),
        );
    }

    // Row 5: Exact 5 action buttons (`Add to chat`, `Dictate`, `Export HTML`, `History (N)`, `Delete`) + Save
    let narrow = watchman_theme::is_narrow_viewport();
    let history_lbl = if narrow {
        String::new()
    } else if s.mem.note_revisions.is_empty() {
        "History".to_string()
    } else {
        format!("History ({})", s.mem.note_revisions.len())
    };
    let actions_row = row()
        .key("note-editor-actions")
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .center_y()
        .gap(8.0)
        .pt(2.0)
        .child(button(
            t,
            "note-add-chat-btn",
            "Add to chat",
            if can_add_to_chat {
                ButtonKind::Primary
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Sm,
            None,
            None,
            Some("Attach this note into the Chat composer"),
            |st: &mut WatchmanState| {
                if !st.mem.note_body.text.trim().is_empty() {
                    st.send_note_to_chat(None);
                }
            },
        ))
        .child(button(
            t,
            "note-dictate-btn",
            if narrow {
                ""
            } else if s.mem.note_dictating {
                "Listening…"
            } else {
                "Dictate"
            },
            if s.mem.note_dictating {
                ButtonKind::ActiveAccent
            } else {
                ButtonKind::Ghost
            },
            ButtonSize::Sm,
            Some(&ic::MIC),
            None,
            Some("Speak to insert text into this note"),
            |st: &mut WatchmanState| {
                st.mem.note_view_tab = crate::state::NoteViewTab::Source;
                st.mem.note_preview_md = false;
                st.toggle_note_dictation();
            },
        ))
        .child(button(
            t,
            "note-paste-image-btn",
            if narrow { "" } else { "Paste Image" },
            ButtonKind::Ghost,
            ButtonSize::Sm,
            Some(&ic::IMAGE),
            None,
            Some("Paste a PNG image from the clipboard into this note"),
            |st: &mut WatchmanState| st.paste_clipboard_image_into_note(),
        ))
        .child(button(
            t,
            "note-export-html-btn",
            if narrow { "" } else { "Export HTML" },
            ButtonKind::Ghost,
            ButtonSize::Sm,
            Some(&ic::SHARE),
            None,
            Some("Export as portable standalone HTML page"),
            |st: &mut WatchmanState| {
                if !st.mem.note_body.text.trim().is_empty() {
                    st.export_explainer_html();
                }
            },
        ))
        .child(button(
            t,
            "note-revisions-toggle",
            history_lbl,
            if s.mem.revisions_open {
                ButtonKind::ActiveAccent
            } else {
                ButtonKind::Ghost
            },
            ButtonSize::Sm,
            Some(&ic::CLOCK),
            None,
            Some("View & restore revision history"),
            |st: &mut WatchmanState| st.mem.revisions_open = !st.mem.revisions_open,
        ))
        .child(button(
            t,
            "note-delete-btn",
            if narrow { "" } else { "Delete" },
            ButtonKind::Ghost,
            ButtonSize::Sm,
            Some(&ic::TRASH2),
            None,
            Some("Delete this note"),
            |st: &mut WatchmanState| st.delete_active_note(),
        ))
        .child(el().grow(1.0).min_w(0.0))
        .child(button(
            t,
            "note-save-btn",
            if narrow { "" } else { "Save" },
            ButtonKind::Ghost,
            ButtonSize::Sm,
            Some(&ic::CHECK),
            None,
            Some("Save note immediately"),
            |st: &mut WatchmanState| st.save_active_note(),
        ));

    let mut hdr = col()
        .key("note-editor-header")
        .w_full()
        .gap(10.0)
        .child(breadcrumb);

    if s.mem.note_place_open {
        hdr = hdr.child(place_picker_popover(s, t, kit));
    }

    hdr = hdr.child(title_input);

    if !updated_rel.is_empty() {
        hdr = hdr.child(
            text(format!("Updated {updated_rel}"))
                .font(typo::small())
                .color(t.content_muted),
        );
    }

    hdr = hdr.child(tags_row).child(actions_row);

    if s.mem.revisions_open {
        hdr = hdr.child(revisions_popover(s, t));
    }

    hdr
}
