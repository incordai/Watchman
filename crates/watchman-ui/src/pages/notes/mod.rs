//! 1:1 Pure-Rust port of `D:\Projects\watchman\src\features\notes\ui\NotesView.tsx`:
//! - Minimal `h-10` title bar: `[File icon] Pages & Notes`
//! - Resizable left `NotesList` (`240px–420px`, default `280px`) with inline filter + 4 compact
//!   icon actions (`Group by project`, `Import document`, `New Explainer Page`, `New note`)
//! - Right `NoteDetail` editorial canvas with `NoteEditorHeader`, `NotePlacePicker` (Personal | Projects),
//!   `NoteTagsEditor`, 5 header actions (`Add to chat`, `Dictate`, `Export HTML`, `History`, `Delete`),
//!   `NoteModeTabs` (`Interactive Page | Preview | Source`), `NoteSource` with line-number gutter,
//!   `ExplainerPageView`, `InteractiveDiagram`, and inline `SurgicalEditBar`.

#![forbid(unsafe_code)]

mod diagram;
pub(crate) mod editor;
mod explainer;
mod header;
mod list;

use rune::{El, col, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{glass_divider, glass_icon};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub(crate) fn note_slug(title: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in title.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 42 {
            break;
        }
    }
    slug.trim_end_matches('-').to_string()
}

pub(crate) fn project_leaf_name(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return String::new();
    }
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(trimmed)
        .to_string()
}

pub(crate) fn format_relative_time_ms(ts_ms: i64) -> String {
    if ts_ms <= 0 {
        return String::new();
    }
    let now = watchman_engine::current_unix_ms();
    let secs = ((now - ts_ms).max(0)) / 1000;
    if secs < 45 {
        "now".into()
    } else if secs < 3600 {
        format!("{}m", secs / 60)
    } else if secs < 86_400 {
        format!("{}h", secs / 3600)
    } else if secs < 86_400 * 30 {
        format!("{}d", secs / 86_400)
    } else {
        format!("{}mo", secs / (86_400 * 30))
    }
}

pub(crate) fn note_preview_line(body: &str, title: &str) -> String {
    let norm_title = title.trim().to_ascii_lowercase();
    for line in body.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with("```") {
            continue;
        }
        let clean = t.trim_start_matches(['#', '>', '-', '*', ' ']).trim();
        if clean.is_empty() {
            continue;
        }
        if !norm_title.is_empty() && clean.to_ascii_lowercase() == norm_title {
            continue;
        }
        return clean.chars().take(90).collect();
    }
    String::new()
}

pub(crate) fn revision_line_delta(older: &str, current: &str) -> (usize, usize) {
    let old_lines: Vec<&str> = older.lines().collect();
    let cur_lines: Vec<&str> = current.lines().collect();
    let mut added = 0usize;
    let mut removed = 0usize;
    let max_len = old_lines.len().max(cur_lines.len());
    for i in 0..max_len {
        match (old_lines.get(i), cur_lines.get(i)) {
            (Some(a), Some(b)) if a != b => {
                added += 1;
                removed += 1;
            }
            (None, Some(_)) => added += 1,
            (Some(_), None) => removed += 1,
            _ => {}
        }
    }
    (added, removed)
}

/// Single-sidebar Pages & Notes list for the shared shell left-sidebar slot (no 2nd sidebar!).
pub fn sidebar_list_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    list::view(s, t, kit)
}

/// Full-width Note editor/preview pane without duplicating the left sidebar when rendered inside
/// the Chat top-bar `Notes` tab (`shell/mod.rs` places `sidebar_list_view` in the single sidebar).
pub fn editor_only_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    col()
        .key("page-notes-editor-only")
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .w_full()
        .h_full()
        .child(editor::view(s, t, kit))
}

/// Renders the Pages & Notes split workspace with a horizontally bounded editor pane.
/// Topic: layout containment
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    // 1:1 NotesTitleBar (h-10, file icon + "Pages & Notes")
    let title_bar = row()
        .key("notes-title-bar")
        .w_full()
        .h(40.0)
        .px(12.0)
        .center_y()
        .gap(8.0)
        .child(glass_icon(t, &ic::FILE, 14.0, t.content_faint))
        .child(
            text("Pages & Notes")
                .font(typo::label())
                .color(t.content)
                .truncate(),
        );

    // Bound the Notes editor pane in a zero-basis `clip_x` slot so long note content never clips right.
    col()
        .key("page-notes")
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .clip_x()
        .w_full()
        .child(title_bar)
        .child(glass_divider(t))
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .clip_x()
                .w_full()
                .child(list::view(s, t, kit))
                .child(
                    rune::el()
                        .w(0.0)
                        .grow(1.0)
                        .min_w(0.0)
                        .min_h(0.0)
                        .clip_x()
                        .h_full()
                        .child(editor::view(s, t, kit)),
                ),
        )
}

#[cfg(test)]
mod tests {
    /// Verifies the Notes split page stays bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn notes_page_stays_within_narrow_viewport() {
        let s = crate::state::WatchmanState { page: crate::state::Page::Notes, ..Default::default() };
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("page-notes").expect("notes page laid out");
        assert!(x > 0.0 && x < 820.0, "notes pane overflowed right: {x}");
    }
}
