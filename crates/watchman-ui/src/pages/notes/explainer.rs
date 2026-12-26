//! Conclusion-First Interactive Explainer Page (`ExplainerPageView.tsx` 1:1)
//! + Haru Surgical 1-Section Editor bar (`SurgicalEditBar.tsx` 1:1).

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{
    ExplainerStyle, parse_explainer_from_note, slice_document_sections,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_input, neu_inset, neu_raised,
    segment_button, segmented_tray,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::WatchmanState;

use super::diagram;

/// Haru Surgical 1-Section Editor bar (edits ONE FNV-1a hashed section without regenerating the rest).
pub fn surgical_edit_bar(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let sections = slice_document_sections(&s.mem.note_body.text);
    let active_sec = s
        .mem
        .surgical_section_id
        .as_deref()
        .or_else(|| sections.first().map(|sec| sec.id.as_str()))
        .unwrap_or("intro");

    let mut sec_row = row().w_full().min_w(0.0).flex_wrap().center_y().gap(6.0);
    for sec in sections.iter().take(6) {
        let sid = sec.id.clone();
        let active = active_sec == sec.id;
        let lbl: String = sec.title.chars().take(24).collect();
        sec_row = sec_row.child(button(
            t,
            format!("surg-sec-{}", sec.id),
            lbl,
            if active {
                ButtonKind::ActiveAccent
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Xs,
            None,
            None,
            Some("Target this section only (all other sections stay byte-identical)"),
            move |st: &mut WatchmanState| st.mem.surgical_section_id = Some(sid.clone()),
        ));
    }

    let send_sec_id = active_sec.to_string();

    let mut box_col = col()
        .w_full()
        .padding(12.0)
        .gap(8.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(
                    row()
                        .center_y()
                        .gap(8.0)
                        .child(
                            text("Haru Surgical 1-Section Editor")
                                .font(typo::label())
                                .color(t.content),
                        )
                        .child(badge(
                            t,
                            format!("{} sections", sections.len()),
                            t.accent,
                        )),
                )
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .children(s.mem.surgical_before_body.as_ref().map(|_| {
                            button(
                                t,
                                "surg-revert-btn",
                                "Revert",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                Some("Undo last surgical patch"),
                                |st: &mut WatchmanState| st.revert_surgical_edit(),
                            )
                        }))
                        .child(button(
                            t,
                            "surg-close-btn",
                            "Close",
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::X),
                            None,
                            None,
                            |st: &mut WatchmanState| st.mem.surgical_open = false,
                        )),
                ),
        )
        .child(sec_row)
        .child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(
                    el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "surg-instruction-in",
                        &s.mem.surgical_instruction,
                        "Describe the surgical edit for ONLY this section…",
                        Some(&ic::SPARKLES),
                        |st: &mut WatchmanState| &mut st.mem.surgical_instruction,
                    )),
                )
                .child(button(
                    t,
                    "surg-run-haru-btn",
                    if s.mem.surgical_busy { "Editing…" } else { "Haru Local Edit" },
                    ButtonKind::Primary,
                    ButtonSize::Xs,
                    Some(&ic::SPARKLES),
                    None,
                    Some("Run Haru locally via inmem on only the selected section"),
                    |st: &mut WatchmanState| st.run_haru_surgical_edit(),
                ))
                .child(button(
                    t,
                    "surg-send-chat-btn",
                    "Send Section to Chat",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::MESSAGE_SQUARE),
                    None,
                    Some("Send compact TOC + 1 target section to Chat for cloud-model revision"),
                    move |st: &mut WatchmanState| {
                        st.send_note_to_chat(Some(send_sec_id.clone()))
                    },
                )),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(
                    el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "surg-patch-in",
                        &s.mem.surgical_patch_input,
                        "Or paste <section_patch>…</section_patch> from Chat to splice safely…",
                        None,
                        |st: &mut WatchmanState| &mut st.mem.surgical_patch_input,
                    )),
                )
                .child(button(
                    t,
                    "surg-apply-patch-btn",
                    "Apply Patch",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::CHECK),
                    None,
                    Some("Verify FNV-1a hashes of untouched sections and splice patch"),
                    |st: &mut WatchmanState| st.apply_pasted_section_patch(),
                )),
        );

    if let Some(ref rep) = s.mem.surgical_report {
        box_col = box_col.child(
            text(rep.clone())
                .font(typo::small())
                .color(t.sage)
                .wrap(),
        );
    }

    el().key("note-surgical-edit-bar")
        .w_full()
        .child(neu_raised(box_col, t, dim::RADIUS_CARD))
}

/// Renders the Conclusion-First Interactive Explainer Page with 4 style themes, numbered panels,
/// inline 10-mode Interactive GPU Diagrams, per-panel Haru Edit triggers, and standalone HTML export.
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let title = if s.mem.note_title.text.trim().is_empty() {
        "Interactive Explainer Page".to_string()
    } else {
        s.mem.note_title.text.trim().to_string()
    };
    let doc = parse_explainer_from_note(&title, &s.mem.note_body.text);
    let style = s.mem.explainer_style;
    let pad = match style {
        ExplainerStyle::Compact => 12.0,
        ExplainerStyle::Technical => 14.0,
        ExplainerStyle::Blueprint => 16.0,
        ExplainerStyle::Editorial => 18.0,
    };

    let style_bar = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(segmented_tray(
            t,
            ExplainerStyle::ALL
                .iter()
                .map(|st_opt| {
                    let v = *st_opt;
                    segment_button(
                        t,
                        format!("explainer-style-{:?}", v).to_ascii_lowercase(),
                        v.label(),
                        style == v,
                        move |state: &mut WatchmanState, _| state.mem.explainer_style = v,
                    )
                })
                .collect(),
        ))
        .child(button(
            t,
            "explainer-export-html",
            "Export HTML",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::SAVE),
            None,
            Some("Export a standalone themed Interactive Explainer HTML page"),
            |st: &mut WatchmanState| st.export_explainer_html(),
        ));

    // Conclusion-First Hero Card
    let mut hero = col()
        .w_full()
        .padding(pad)
        .gap(8.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(badge(t, format!("Conclusion · {}", style.label()), t.accent))
                .child(badge(t, format!("{} panels", doc.panels.len()), t.content_secondary)),
        )
        .child(
            text(doc.title.clone())
                .font(typo::title())
                .color(t.content)
                .wrap(),
        )
        .child(
            text(if doc.conclusion.is_empty() {
                "Start the note with a `> blockquote` summary to populate the Conclusion-First hero."
                    .to_string()
            } else {
                doc.conclusion.clone()
            })
            .font(typo::body())
            .color(t.content_secondary)
            .wrap(),
        );

    if !doc.reasons.is_empty() {
        let mut reasons_col = col().w_full().gap(4.0).padding(10.0);
        for r in &doc.reasons {
            reasons_col = reasons_col.child(
                text(format!("• {r}"))
                    .font(typo::small())
                    .color(t.content)
                    .wrap(),
            );
        }
        hero = hero.child(neu_inset(reasons_col, t, dim::RADIUS_CHIP));
    }

    let mut stream = col()
        .key("explainer-page-scroll")
        .w_full()
        .gap(12.0)
        .child(style_bar)
        .child(neu_raised(hero, t, dim::RADIUS_CARD));

    let mut diag_counter = 0usize;
    for (idx, panel) in doc.panels.iter().enumerate() {
        let panel_id = panel.id.clone();
        let mut pcol = col()
            .w_full()
            .padding(pad)
            .gap(10.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        row()
                            .center_y()
                            .gap(8.0)
                            .child(badge(t, format!("#{}", idx + 1), t.sage))
                            .child(
                                text(panel.title.clone())
                                    .font(typo::label())
                                    .color(t.content),
                            ),
                    )
                    .child(button(
                        t,
                        format!("panel-haru-edit-{}", panel.id),
                        "Edit 1 Section",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::PEN_LINE),
                        None,
                        Some("Surgically edit only this section via Haru"),
                        move |st: &mut WatchmanState| st.open_surgical_for_section(panel_id.clone()),
                    )),
            );

        if !panel.steps.is_empty() {
            let mut steps_col = col().w_full().gap(4.0);
            for (si, step) in panel.steps.iter().enumerate() {
                steps_col = steps_col.child(
                    row()
                        .w_full()
                        .gap(8.0)
                        .child(badge(t, format!("{}", si + 1), t.accent))
                        .child(
                            el().grow(1.0).min_w(0.0).child(
                                text(step.clone())
                                    .font(typo::small())
                                    .color(t.content)
                                    .wrap(),
                            ),
                        ),
                );
            }
            pcol = pcol.child(steps_col);
        }

        if !panel.body.trim().is_empty() {
            pcol = pcol.child(
                text(panel.body.trim().to_string())
                    .font(typo::small())
                    .color(t.content_secondary)
                    .wrap(),
            );
        }

        if let Some(ref diag) = panel.diagram {
            pcol = pcol.child(diagram::view(s, t, kit, diag, diag_counter));
            diag_counter += 1;
        }

        stream = stream.child(
            el().key(format!("explainer-panel-{idx}"))
                .w_full()
                .child(neu_raised(pcol, t, dim::RADIUS_CARD)),
        );
    }

    stream
}
