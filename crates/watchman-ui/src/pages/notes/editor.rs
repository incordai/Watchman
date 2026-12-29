//! 1:1 Pure-Rust port of `NoteEditor.tsx` + `NoteEditorBody.tsx` + `NoteSource.tsx`:
//! - Empty state: centered `[File]` icon + `"Select a note"`
//! - Single scrollable centered editorial canvas (`max-w-5xl`):
//!   - `NoteEditorHeader` (meta breadcrumb + `NotePlacePicker`, big frameless title, Updated time,
//!     `NoteTagsEditor`, 5 actions + floating Revision History)
//!   - `NoteModeTabs` (`Interactive Page | Preview | Source`) with bottom border
//!   - `NoteEditorBody` rounded glass card (`min-h-[448px]`):
//!     - `Source`: Line-numbered gutter (`1, 2, 3…`) + vertical hairline + monospace Markdown editor
//!     - `Page`: `ExplainerPageView` (4 styles, Conclusion-first hero, panels, GPU diagrams)
//!     - `Preview`: Inline right-aligned `Edit 1 section via Haru (N sections)` toggle (when >= 2 sections)
//!       + cleaned Markdown + embedded 10-Mode Interactive GPU Diagrams (or `"No description"` when empty).

#![forbid(unsafe_code)]

use rune::{Color, El, ScrollSpec, SurfaceFit, col, el, row, text};
use rune_kit::{Kit, Markdown};
use watchman_engine::{extract_diagram_blocks, fnv1a_hash, slice_document_sections};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, badge, button, glass_divider, glass_icon, glass_textarea};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{NoteViewTab, WatchmanState};

use super::{diagram, explainer, header};

pub(crate) fn extract_local_markdown_images(body: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = body;
    while let Some(start) = rest.find("![") {
        let after = &rest[start + 2..];
        let Some(alt_end) = after.find("](") else {
            rest = after;
            continue;
        };
        let alt_raw = &after[..alt_end];
        if alt_raw.contains('\n') || alt_raw.contains('\r') {
            rest = after;
            continue;
        }
        let alt = alt_raw.trim().to_string();
        let after_paren = &after[alt_end + 2..];
        let Some(url_end) = after_paren.find(')') else {
            rest = after;
            continue;
        };
        let target_raw = &after_paren[..url_end];
        if target_raw.contains('\n') || target_raw.contains('\r') {
            rest = after;
            continue;
        }
        let target = target_raw.trim();
        let lower = target.to_ascii_lowercase();
        let is_img_ext = lower.ends_with(".png")
            || lower.ends_with(".jpg")
            || lower.ends_with(".jpeg")
            || lower.ends_with(".webp");
        if is_img_ext
            && !lower.starts_with("http://")
            && !lower.starts_with("https://")
            && !lower.starts_with("data:")
            && !target.contains("..")
        {
            out.push((
                if alt.is_empty() {
                    "Image".to_string()
                } else {
                    alt
                },
                target.to_string(),
            ));
        }
        rest = &after_paren[url_end + 1..];
    }
    out
}

fn extract_note_widget_blocks(body: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = body;
    while !rest.is_empty() {
        let low = rest.to_ascii_lowercase();
        let next = ["```widget", "```html-widget"]
            .iter()
            .filter_map(|pat| low.find(pat))
            .min();
        let Some(pos) = next else { break };
        let after = &rest[pos..];
        let Some(nl) = after.find('\n') else { break };
        let inner = &after[nl + 1..];
        let Some(end) = inner.find("```") else { break };
        let html = inner[..end].trim().to_string();
        if !html.is_empty() {
            let key = format!("w-{}", fnv1a_hash(&html));
            out.push((key, html));
        }
        rest = &inner[end + 3..];
    }
    out
}

fn strip_rich_blocks_for_preview(body: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut rest = body;
    while !rest.is_empty() {
        let low = rest.to_ascii_lowercase();
        let next = ["```diagram", "```archify", "```widget", "```html-widget"]
            .iter()
            .filter_map(|pat| low.find(pat))
            .min();
        let Some(pos) = next else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        let Some(nl) = after.find('\n') else {
            break;
        };
        let inner = &after[nl + 1..];
        if let Some(end) = inner.find("```") {
            rest = &inner[end + 3..];
        } else {
            break;
        }
    }
    out.trim().to_string()
}

fn note_mode_tabs(s: &WatchmanState, t: &WatchmanTheme, has_rich: bool) -> El {
    let make_tab = |tab: NoteViewTab, label: &'static str, key: &'static str| {
        let selected = s.mem.note_view_tab == tab;
        el().key(key)
            .role("button")
            .h(32.0)
            .px(14.0)
            .center()
            .radius(dim::RADIUS_CHIP)
            .fill(if selected {
                t.content.alpha(0.10)
            } else {
                Color::TRANSPARENT
            })
            .hover(if selected {
                t.content.alpha(0.10)
            } else {
                t.content.alpha(0.05)
            })
            .on_press(move |st: &mut WatchmanState| {
                st.mem.note_view_tab = tab;
                st.mem.note_preview_md = tab != NoteViewTab::Source;
                if tab != NoteViewTab::Source {
                    st.preload_active_note_images();
                }
            })
            .child(
                text(label)
                    .font(typo::label())
                    .color(if selected { t.content } else { t.content_muted }),
            )
    };

    col()
        .key("note-mode-tabs")
        .w_full()
        .gap(10.0)
        .child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(make_tab(
                    NoteViewTab::Page,
                    if has_rich { "Interactive Page" } else { "Page" },
                    "note-tab-page",
                ))
                .child(make_tab(
                    NoteViewTab::Preview,
                    "Preview",
                    "note-preview-toggle",
                ))
                .child(make_tab(NoteViewTab::Source, "Source", "note-tab-source")),
        )
        .child(glass_divider(t))
}

fn note_source_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let line_count = s.mem.note_body.text.lines().count().max(18);
    let mut gutter = col().w(34.0).pr(8.0).gap(2.0);
    for i in 1..=line_count.min(120) {
        gutter = gutter.child(
            el().w_full().h(19.0).center_y().child(
                text(format!("{i}"))
                    .font(typo::small())
                    .color(t.content_faint),
            ),
        );
    }

    row()
        .key("note-source-editor")
        .w_full()
        .min_h(420.0)
        .gap(10.0)
        .child(gutter)
        .child(el().w(1.0).h_full().fill(t.content.alpha(0.10)))
        .child(
            el().grow(1.0).min_w(0.0).child(glass_textarea(
                kit,
                &s.mem.note_body,
                "Write markdown…",
                18,
                60,
                |st: &mut WatchmanState| &mut st.mem.note_body,
                |_, _, _| false,
            )),
        )
}

/// Renders the Notes editor pane supporting source editing, explainer page view, and selectable markdown preview.
/// Topic: notes editor ui
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    if s.mem.selected_note_id.is_none() {
        return col()
            .key("notes-editor-pane")
            .grow(1.0)
            .min_w(0.0)
            .h_full()
            .center()
            .gap(10.0)
            .child(glass_icon(t, &ic::FILE, 24.0, t.content_faint))
            .child(
                text("Select a note")
                    .font(typo::label())
                    .color(t.content_muted),
            );
    }

    let body_text = s.mem.note_body.text.as_str();
    let diagrams = extract_diagram_blocks(body_text);
    let widgets = extract_note_widget_blocks(body_text);
    let has_rich = !diagrams.is_empty()
        || !widgets.is_empty()
        || body_text.contains("```explainer");

    let body_inner = match s.mem.note_view_tab {
        NoteViewTab::Source => note_source_view(s, t, kit),
        NoteViewTab::Page => {
            let mut pcol = col().w_full().gap(12.0);
            if s.mem.surgical_open {
                pcol = pcol.child(explainer::surgical_edit_bar(s, t, kit));
            }
            pcol.child(explainer::view(s, t, kit))
        }
        NoteViewTab::Preview => {
            if body_text.trim().is_empty() {
                el().w_full().py(4.0).child(
                    text("No description")
                        .font(typo::body())
                        .color(t.content_muted),
                )
            } else {
                let section_count = slice_document_sections(body_text).len();
                let cleaned = if diagrams.is_empty() && widgets.is_empty() {
                    body_text.to_string()
                } else {
                    strip_rich_blocks_for_preview(body_text)
                };
                let mut pcol = col().w_full().gap(12.0);
                if section_count >= 2 {
                    pcol = pcol.child(
                        row()
                            .w_full()
                            .justify_end()
                            .child(button(
                                t,
                                "note-surgical-toggle",
                                if s.mem.surgical_open {
                                    "Hide surgical edit".to_string()
                                } else {
                                    format!("Edit 1 section via Haru ({section_count} sections)")
                                },
                                if s.mem.surgical_open {
                                    ButtonKind::ActiveAccent
                                } else {
                                    ButtonKind::Secondary
                                },
                                ButtonSize::Xs,
                                Some(&ic::SPARKLES),
                                None,
                                Some("Surgically edit only 1 section while leaving all other sections untouched"),
                                |st: &mut WatchmanState| st.mem.surgical_open = !st.mem.surgical_open,
                            )),
                    );
                    if s.mem.surgical_open {
                        pcol = pcol.child(explainer::surgical_edit_bar(s, t, kit));
                    }
                }
                if !cleaned.is_empty() {
                    // Render Note Markdown previews with native GPU Mermaid diagram cards when fenced
                    // ```mermaid blocks are present, keeping all surrounding Markdown selectable.
                    let segments = watchman_kit::split_markdown_and_mermaid(&cleaned);
                    if segments.iter().any(|seg| matches!(seg, watchman_kit::MdSegment::Mermaid(_))) {
                        for (seg_idx, seg) in segments.into_iter().enumerate() {
                            match seg {
                                watchman_kit::MdSegment::Markdown(md_chunk) => {
                                    if !md_chunk.trim().is_empty() {
                                        pcol = pcol.child(
                                            Markdown::new(&md_chunk)
                                                .selectable(true)
                                                .wrap_anywhere(true)
                                                .build(kit)
                                                .key(format!("note-md-preview-{seg_idx}")),
                                        );
                                    }
                                }
                                watchman_kit::MdSegment::Mermaid(src) => {
                                    pcol = pcol.child(watchman_kit::mermaid_diagram_card(
                                        t,
                                        format!("note-mermaid-{seg_idx}"),
                                        &src,
                                    ));
                                }
                            }
                        }
                    } else {
                        pcol = pcol.child(
                            Markdown::new(&cleaned)
                                .selectable(true)
                                .wrap_anywhere(true)
                                .build(kit)
                                .key("note-md-preview"),
                        );
                    }
                }
                for (idx, (alt, img_path)) in extract_local_markdown_images(body_text)
                    .into_iter()
                    .enumerate()
                {
                    if let Some(img) = s.media_image(&img_path) {
                        pcol = pcol.child(
                            col()
                                .key(format!("note-inline-img-{idx}"))
                                .w_full()
                                .gap(4.0)
                                .child(
                                    el().w_full()
                                        .max_w(520.0)
                                        .h(260.0)
                                        .radius(dim::RADIUS_CARD)
                                        .clip_rounded(dim::RADIUS_CARD)
                                        .border(1.0, t.stroke)
                                        .pixels_fit(img.pixels(), SurfaceFit::Fill),
                                )
                                .child(
                                    text(alt)
                                        .font(typo::small())
                                        .color(t.content_faint),
                                ),
                        );
                    }
                }
                for (idx, diag) in diagrams.iter().enumerate() {
                    pcol = pcol.child(diagram::view(s, t, kit, diag, idx));
                }
                for (idx, (wkey, html)) in widgets.iter().enumerate() {
                    let cached_png = s.phase7.note_widget_pngs.get(wkey);
                    let preview_el = cached_png.and_then(|p| s.media_image(p)).map(|img| {
                        el().w_full()
                            .h(280.0)
                            .radius(dim::RADIUS_CARD)
                            .clip_rounded(dim::RADIUS_CARD)
                            .border(1.0, t.stroke)
                            .pixels_fit(img.pixels(), SurfaceFit::Fill)
                    });
                    let wk = wkey.clone();
                    let wh = html.clone();
                    pcol = pcol.child(
                        col()
                            .key(format!("note-widget-card-{idx}"))
                            .w_full()
                            .padding(12.0)
                            .gap(8.0)
                            .radius(dim::RADIUS_CARD)
                            .fill(t.sidebar_bg)
                            .border(1.0, t.stroke)
                            .child(
                                row()
                                    .w_full()
                                    .center_y()
                                    .justify_between()
                                    .child(badge(t, format!("Widget #{} (Offscreen CDP)", idx + 1), t.accent))
                                    .child(button(
                                        t,
                                        format!("note-widget-render-{idx}"),
                                        if preview_el.is_some() { "Refresh Preview" } else { "Render Widget" },
                                        ButtonKind::Secondary,
                                        ButtonSize::Xs,
                                        Some(&ic::REFRESH),
                                        None,
                                        Some("Render HTML widget offscreen via headless Chromium CDP into native GPU pixels"),
                                        move |st: &mut WatchmanState| {
                                            st.render_note_widget_via_cdp(wk.clone(), wh.clone());
                                        },
                                    )),
                            )
                            .children(preview_el),
                    );
                }
                pcol
            }
        }
    };

    // 1:1 NoteEditorBody container: rounded-lg border-stroke/60 bg-content/[0.015] min-h-[448px] px-5 py-4
    let body_box = col()
        .key("note-editor-body")
        .w_full()
        .min_h(448.0)
        .px(20.0)
        .py(16.0)
        .radius(dim::RADIUS_CARD)
        .fill(t.content.alpha(0.015))
        .border(1.0, t.stroke)
        .child(body_inner);

    // Centered single-scroll editorial column (1:1 NoteEditor.tsx max-w-5xl px-8 py-8 gap-5)
    col()
        .key("notes-editor-pane")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .scroll(ScrollSpec::default())
        .child(
            row().w_full().justify_center().child(
                col()
                    .w_full()
                    .max_w(980.0)
                    .px(28.0)
                    .py(24.0)
                    .gap(18.0)
                    .child(header::view(s, t, kit))
                    .child(note_mode_tabs(s, t, has_rich))
                    .child(body_box),
            ),
        )
}

#[cfg(test)]
mod tests {
    use super::extract_local_markdown_images;

    #[test]
    fn extracts_only_safe_local_markdown_image_paths() {
        let md = "#![allow(unused)]\n![broken\nIntro\n![Shot](C:/tmp/note-1.png)\n![Remote](https://example.com/a.png)\n![Bad](../escape.png)\n![Photo](/tmp/pic.webp)";
        let imgs = extract_local_markdown_images(md);
        assert_eq!(imgs.len(), 2);
        assert_eq!(imgs[0], ("Shot".into(), "C:/tmp/note-1.png".into()));
        assert_eq!(imgs[1], ("Photo".into(), "/tmp/pic.webp".into()));
    }

    /// Notes Preview must split fenced `mermaid` blocks into native `MdSegment::Mermaid` cards
    /// while preserving surrounding prose for selectable Markdown rendering.
    /// Topic: tests
    #[test]
    fn notes_preview_splits_mermaid_blocks_for_gpu_cards() {
        let md = "# Spec\n\n```mermaid\ngraph LR\n  A[Start] --> B[End]\n```\n\nSummary.";
        let segs = watchman_kit::split_markdown_and_mermaid(md);
        assert!(segs.iter().any(|s| matches!(s, watchman_kit::MdSegment::Mermaid(src) if src.contains("A[Start]"))));
        assert!(segs.iter().any(|s| matches!(s, watchman_kit::MdSegment::Markdown(txt) if txt.contains("Summary."))));
    }
}
