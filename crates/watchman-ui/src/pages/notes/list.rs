//! 1:1 Pure-Rust port of `NotesList.tsx` + `NoteCard.tsx` + `notesListModel.ts`:
//! - Resizable left pane (`240px–420px`, default `280px`) with vertical drag separator
//! - Single `h-9` toolbar row: borderless `"Filter pages & notes"` + 4 compact `24×24` icon buttons
//!   (`FolderTree` group-by-project, `CloudUpload` import doc, `Sparkles` new Explainer Page, `Plus` new note)
//! - Flat or Project-grouped list of `NoteCard`s (project mascot + name, relative time, 1-line title,
//!   1-line preview, up to 3 `#tag` chips + `+N`).

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

use rune::{Color, El, Phase, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, TextInput};
use watchman_engine::NoteRecord;
use watchman_icons as ic;
use watchman_kit::{glass_divider, glass_icon};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

use super::{format_relative_time_ms, note_preview_line, note_slug, project_leaf_name};

const MIN_WIDTH: f32 = 240.0;
const MAX_WIDTH: f32 = 420.0;

fn toolbar_icon_btn(
    t: &WatchmanTheme,
    key: &'static str,
    icon: &'static rune::Icon,
    tooltip: &'static str,
    active: bool,
    accent_tint: bool,
    on_press: fn(&mut WatchmanState),
) -> El {
    let fg = if active || accent_tint {
        t.accent
    } else {
        t.content_muted
    };
    let bg = if active {
        t.accent.alpha(0.16)
    } else {
        Color::TRANSPARENT
    };
    el().key(key)
        .role("button")
        .w(24.0)
        .h(24.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(bg)
        .hover(if accent_tint {
            t.accent.alpha(0.16)
        } else {
            t.content.alpha(0.10)
        })
        .help(tooltip)
        .on_press(on_press)
        .child(glass_icon(t, icon, 14.0, fg))
}

fn note_group_label(note: &NoteRecord, s: &WatchmanState) -> String {
    let raw = note.project.trim();
    if raw.is_empty() {
        return "Personal".to_string();
    }
    if let Some(gid) = raw.strip_prefix("group:") {
        if let Some(ws) = s.uma.workspaces.iter().find(|w| w.id == gid) {
            return ws.name.clone();
        }
        return "Chat Groups".to_string();
    }
    project_leaf_name(raw)
}

fn note_card_el(note: &NoteRecord, active: bool, s: &WatchmanState, t: &WatchmanTheme) -> El {
    let cloned = note.clone();
    let is_project = !note.project.trim().is_empty() && !note.project.trim().starts_with("group:");
    let proj_name = if is_project {
        project_leaf_name(&note.project)
    } else {
        String::new()
    };
    let rel_time = format_relative_time_ms(note.updated_at_ms);
    let title = if note.title.trim().is_empty() {
        "Untitled".to_string()
    } else {
        note.title.clone()
    };
    let preview = note_preview_line(&note.body, &title);

    let mascot_icon = is_project.then(|| s.project_mascot(&note.project).1);

    let mut card = col()
        .key(format!("note-card-{}", note.id))
        .role("button")
        .w_full()
        .px(10.0)
        .py(8.0)
        .gap(3.0)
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
            t.content.alpha(0.05)
        })
        .on_press(move |st: &mut WatchmanState| st.load_note_into_editor(&cloned));

    // Row 1: [Project mascot + name] (left) + relative timestamp (right)
    let mut top_row = row().w_full().center_y().gap(6.0);
    if is_project {
        let mut pmark = row().grow(1.0).min_w(0.0).center_y().gap(5.0);
        if let Some(m_ic) = mascot_icon {
            pmark = pmark.child(glass_icon(t, m_ic, 12.0, t.accent));
        }
        pmark = pmark.child(
            text(proj_name)
                .font(typo::small())
                .color(t.content_muted)
                .truncate(),
        );
        top_row = top_row.child(pmark);
    } else {
        top_row = top_row.child(el().grow(1.0));
    }
    if !rel_time.is_empty() {
        top_row = top_row.child(
            text(rel_time)
                .font(typo::small())
                .color(t.content_faint),
        );
    }
    card = card.child(top_row);

    // Row 2: 1-line semibold title
    card = card.child(
        text(title)
            .font(typo::label())
            .color(t.content)
            .truncate(),
    );

    // Row 3: 1-line muted body preview
    if !preview.is_empty() {
        card = card.child(
            text(preview)
                .font(typo::small())
                .color(t.content_muted)
                .truncate(),
        );
    }

    // Row 4: Up to 3 compact #tag chips + "+N"
    if !note.tags.is_empty() {
        let mut tags_row = row().w_full().center_y().gap(4.0).pt(2.0).clip_x();
        for tag in note.tags.iter().take(3) {
            tags_row = tags_row.child(
                el().px(5.0)
                    .py(2.0)
                    .radius(4.0)
                    .fill(t.content.alpha(0.08))
                    .child(
                        text(format!("#{tag}"))
                            .font(typo::small())
                            .color(t.content_secondary)
                            .truncate(),
                    ),
            );
        }
        if note.tags.len() > 3 {
            tags_row = tags_row.child(
                text(format!("+{}", note.tags.len() - 3))
                    .font(typo::small())
                    .color(t.content_faint),
            );
        }
        card = card.child(tags_row);
    }

    card
}

/// Renders the searchable, project-grouped Notes list pane with a resizable drag handle.
/// Topic: notes list ui
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let q = s.mem.notes_search.text.trim().to_ascii_lowercase();
    let tag_needle = q.trim_start_matches('#');

    let visible: Vec<&NoteRecord> = s
        .host
        .notes
        .iter()
        .filter(|n| !n.archived)
        .filter(|n| {
            if q.is_empty() {
                return true;
            }
            let proj = note_group_label(n, s).to_ascii_lowercase();
            let slug = note_slug(&n.title);
            n.title.to_ascii_lowercase().contains(&q)
                || n.body.to_ascii_lowercase().contains(&q)
                || slug.contains(&q)
                || proj.contains(&q)
                || n.tags
                    .iter()
                    .any(|tag| tag.to_ascii_lowercase().contains(tag_needle))
        })
        .collect();

    // 1:1 NotesListToolbar: single h-9 row with inline search + 4 compact icon buttons
    let toolbar = row()
        .key("notes-list-toolbar")
        .w_full()
        .h(36.0)
        .px(8.0)
        .center_y()
        .gap(4.0)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .h(28.0)
                .px(6.0)
                .center_y()
                .gap(6.0)
                .child(glass_icon(t, &ic::SEARCH, 12.0, t.content_faint))
                .child(
                    el().key("notes-search").grow(1.0).min_w(0.0).child(
                        TextInput::new(&s.mem.notes_search)
                            .plain()
                            .width(None)
                            .label("Filter notes")
                            .placeholder("Filter pages & notes")
                            .on_edit(|st: &mut WatchmanState| &mut st.mem.notes_search)
                            .build(kit),
                    ),
                ),
        )
        .child(toolbar_icon_btn(
            t,
            "notes-group-toggle",
            &ic::FOLDER_TREE,
            if s.mem.notes_grouped {
                "Show flat list"
            } else {
                "Group pages by project"
            },
            s.mem.notes_grouped,
            false,
            |st: &mut WatchmanState| st.mem.notes_grouped = !st.mem.notes_grouped,
        ))
        .child(toolbar_icon_btn(
            t,
            "notes-import-doc-btn",
            &ic::CLOUD_UPLOAD,
            "Import document (PDF, Word, PowerPoint, Excel, CSV, HTML, MD)",
            false,
            false,
            |st: &mut WatchmanState| st.import_document_into_notes(),
        ))
        .child(toolbar_icon_btn(
            t,
            "notes-new-explainer-btn",
            &ic::SPARKLES,
            "New Interactive Explainer Page (diagram + template)",
            false,
            true,
            |st: &mut WatchmanState| st.create_explainer_note(),
        ))
        .child(toolbar_icon_btn(
            t,
            "notes-new-btn",
            &ic::PLUS,
            "New note",
            false,
            false,
            |st: &mut WatchmanState| st.start_new_note_draft(),
        ));

    let mut list_body = col()
        .grow(1.0)
        .min_h(0.0)
        .w_full()
        .scroll(ScrollSpec::default())
        .padding(6.0)
        .gap(2.0);

    if visible.is_empty() {
        let empty_msg = if !q.is_empty() {
            "No matching notes"
        } else {
            "No pages yet. Create a note, Explainer Page, or import a document."
        };
        // Wrap empty-state guidance inside a vertical container so narrow list panes never clip.
        list_body = list_body.child(
            col().w_full().min_w(0.0).px(8.0).py(8.0).child(
                text(empty_msg)
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .wrap(),
            ),
        );
    } else if s.mem.notes_grouped {
        let mut groups: BTreeMap<String, Vec<&NoteRecord>> = BTreeMap::new();
        for n in visible {
            groups.entry(note_group_label(n, s)).or_default().push(n);
        }
        for (gname, gnotes) in groups {
            let mut gcol = col().w_full().gap(2.0).pb(8.0).child(
                row()
                    .w_full()
                    .px(8.0)
                    .py(3.0)
                    .center_y()
                    .justify_between()
                    .child(
                        text(gname.to_ascii_uppercase())
                            .font(typo::small())
                            .color(t.content_faint)
                            .truncate(),
                    )
                    .child(
                        text(format!("{}", gnotes.len()))
                            .font(typo::small())
                            .color(t.content_faint),
                    ),
            );
            for note in gnotes {
                let active = s.mem.selected_note_id.as_deref() == Some(note.id.as_str());
                gcol = gcol.child(note_card_el(note, active, s, t));
            }
            list_body = list_body.child(gcol);
        }
    } else {
        for note in visible {
            let active = s.mem.selected_note_id.as_deref() == Some(note.id.as_str());
            list_body = list_body.child(note_card_el(note, active, s, t));
        }
    }

    let pane_w = s.mem.notes_list_width.clamp(MIN_WIDTH, MAX_WIDTH);

    // Resizable vertical drag handle on right border (1:1 NotesList.tsx useDragResize)
    let resize_handle = el()
        .key("notes-list-resize")
        .w(5.0)
        .h_full()
        .fill(Color::TRANSPARENT)
        .hover(t.content.alpha(0.10))
        .on_drag(|st: &mut WatchmanState, drag, _| match drag.phase {
            Phase::Down => {
                drag.data = st.mem.notes_list_width;
            }
            Phase::Move => {
                st.mem.notes_list_width = (drag.data + drag.dx).clamp(MIN_WIDTH, MAX_WIDTH);
            }
            _ => {}
        })
        .child(el().w(1.0).h_full().fill(t.stroke));

    row()
        .key("notes-list-pane")
        .w(pane_w)
        .min_w(MIN_WIDTH)
        .max_w(MAX_WIDTH)
        .h_full()
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .h_full()
                .child(toolbar)
                .child(glass_divider(t))
                .child(list_body),
        )
        .child(resize_handle)
}
