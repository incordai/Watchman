//! Memory › Topics — 1:1 port of `D:\Projects\watchman\src\features\memory\ui\TopicsPage.tsx`.
//!
//! Displays:
//! - 3 × 270° instrument dials (`Active`, `Dormant`, `Summarized`)
//! - Toolbar: semantic search box, `Subjects` / `Sessions` / `All` segmented control, `Show dormant` toggle
//! - Collapsible `Merged automatically` audit card with per-merge `Undo`
//! - Expandable topic rows with store-grouped items (`topic_store_label`) and inline `Rename`.

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, TextEdit, col, el, icon, row, text};
use rune_kit::Kit;
use watchman_engine::topic_store_label;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_input, neu_inset, neu_raised, segment_button,
    segmented_tray, toggle,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::charts::{amber_color, format_compact, gauge_270, kind_color, tile};
use crate::state::{TopicsKindFilter, WatchmanState};

/// Renders the Memory › Topics page with searchable subject/session cards and selectable items.
/// Topic: memory topics ui
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let proj_name = s
        .mem
        .topics_projects
        .iter()
        .find(|p| p.id == s.mem.topics_project)
        .map(|p| p.name.clone())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| {
            if s.mem.topics_project.is_empty() {
                "Select a project".into()
            } else {
                s.mem.topics_project.clone()
            }
        });

    let active_cnt = s.mem.topics_rows.iter().filter(|r| !r.dormant).count();
    let dormant_cnt = s.mem.topics_rows.iter().filter(|r| r.dormant).count();
    let summarized_cnt = s
        .mem
        .topics_rows
        .iter()
        .filter(|r| !r.summary.trim().is_empty())
        .count();
    let total_rows = s.mem.topics_rows.len().max(1);

    let header = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .center_y()
        .justify_between()
        .gap(12.0)
        .child(
            col()
                .grow(1.0)
                .min_w(160.0)
                .gap(2.0)
                .child(text(format!("Topics · {proj_name}")).font(typo::title()).color(t.content).truncate())
                .child(
                    text("Subjects and session threads automatically organized by inmem.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                ),
        )
        .child(el().shrink_by(0.0).child(button(
            t,
            "mem-topics-refresh",
            if s.mem.topics_loading { "Loading…" } else { "Refresh" },
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::REFRESH),
            None,
            Some("Reload topics and merge history"),
            |st: &mut WatchmanState| st.refresh_topics_projects_and_list(),
        )));

    let dials = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .gap(12.0)
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Active"),
            None,
            gauge_270(
                t,
                format_compact(active_cnt),
                format!("of {} listed", s.mem.topics_rows.len()),
                active_cnt as f32 / total_rows as f32,
                kind_color("File"),
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Dormant"),
            None,
            gauge_270(
                t,
                format_compact(dormant_cnt),
                if s.mem.topics_show_dormant {
                    "shown"
                } else {
                    "hidden"
                },
                dormant_cnt as f32 / total_rows as f32,
                amber_color(),
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Summarized"),
            None,
            gauge_270(
                t,
                format_compact(summarized_cnt),
                "with briefs",
                summarized_cnt as f32 / total_rows as f32,
                kind_color("Topic"),
            ),
        )));

    let kind_tray = segmented_tray(
        t,
        vec![
            kind_btn(s, t, TopicsKindFilter::Subjects, "topics-kind-subjects"),
            kind_btn(s, t, TopicsKindFilter::Sessions, "topics-kind-sessions"),
            kind_btn(s, t, TopicsKindFilter::All, "topics-kind-all"),
        ],
    );

    let toolbar = neu_raised(
        row()
            .w_full()
            .min_w(0.0)
            .padding(12.0)
            .center_y()
            .justify_between()
            .gap(10.0)
            .flex_wrap()
            .child(
                row()
                    .grow(1.0)
                    .min_w(140.0)
                    .center_y()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "mem-topics-search",
                        &s.mem.topics_find,
                        "Search topics by subject or concept…",
                        Some(&ic::SEARCH),
                        |st: &mut WatchmanState| &mut st.mem.topics_find,
                    )))
                    .child(button(
                        t,
                        "mem-topics-find-run",
                        "Find",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::SEARCH),
                        None,
                        Some("Rank topics matching this query"),
                        |st: &mut WatchmanState| st.refresh_topics_list_only(),
                    )),
            )
            .child(
                row()
                    .center_y()
                    .gap(10.0)
                    .flex_wrap()
                    .child(kind_tray)
                    .child(
                        row()
                            .center_y()
                            .gap(6.0)
                            .child(
                                text("Show dormant")
                                    .font(typo::small())
                                    .color(t.content_secondary),
                            )
                            .child(toggle(
                                t,
                                "topics-toggle-dormant",
                                "Show dormant",
                                s.mem.topics_show_dormant,
                                |st: &mut WatchmanState, _| {
                                    st.mem.topics_show_dormant = !st.mem.topics_show_dormant;
                                    st.refresh_topics_list_only();
                                },
                            )),
                    ),
            ),
        t,
        dim::RADIUS_CARD,
    );

    let active_merges: Vec<_> = s.mem.topics_merges.iter().filter(|m| !m.undone).collect();
    let merges_card = (!active_merges.is_empty()).then(|| {
        let mut inner = col().w_full().min_w(0.0).gap(8.0).child(
            el().key("topics-merges-toggle")
                .role("button")
                .w_full()
                .on_press(|st: &mut WatchmanState| {
                    st.mem.topics_merges_open = !st.mem.topics_merges_open;
                })
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .child(
                            row()
                                .center_y()
                                .gap(6.0)
                                .child(
                                    icon(
                                        if s.mem.topics_merges_open {
                                            &ic::CHEVRON_DOWN
                                        } else {
                                            &ic::CHEVRON_RIGHT
                                        },
                                        13.0,
                                    )
                                    .color(t.content_muted),
                                )
                                .child(
                                    text(format!("Merged automatically ({})", active_merges.len()))
                                        .font(typo::label())
                                        .color(t.content),
                                ),
                        )
                        .child(
                            text("Click to review or undo")
                                .font(typo::small())
                                .color(t.content_muted),
                        ),
                ),
        );

        if s.mem.topics_merges_open {
            let mut mlist = col().w_full().gap(6.0);
            for (mi, m) in active_merges.iter().enumerate() {
                let from_id = m.from.clone();
                let busy = s.mem.topics_undo_busy.as_deref() == Some(m.from.as_str());
                mlist = mlist.child(neu_inset(
                    row()
                        .w_full()
                        .px(10.0)
                        .py(8.0)
                        .center_y()
                        .justify_between()
                        .gap(10.0)
                        .child(
                            col()
                                .grow(1.0)
                                .min_w(0.0)
                                .gap(2.0)
                                .child(
                                    text(format!("{}  →  {}", m.from_label, m.into_label))
                                        .font(typo::small())
                                        .color(t.content),
                                )
                                .child(
                                    text(if m.reason.is_empty() {
                                        format!("similarity {:.0}%", m.score * 100.0)
                                    } else {
                                        format!("{} · {:.0}%", m.reason, m.score * 100.0)
                                    })
                                    .font(typo::small())
                                    .color(t.content_muted),
                                ),
                        )
                        .child(button(
                            t,
                            format!("topics-undo-{mi}"),
                            if busy { "Undoing…" } else { "Undo" },
                            ButtonKind::Secondary,
                            ButtonSize::Xs,
                            Some(&ic::UNDO2),
                            None,
                            Some("Split this merged topic back apart"),
                            move |st: &mut WatchmanState| st.undo_topic_merge_action(from_id.clone()),
                        )),
                    t,
                    dim::RADIUS_CHIP,
                ));
            }
            inner = inner.child(mlist);
        }

        neu_raised(el().w_full().padding(14.0).child(inner), t, dim::RADIUS_CARD)
    });

    // Enable cross-row text selection across topic summaries and expanded memory items.
    let mut rows_col = col().w_full().min_w(0.0).gap(8.0).selection_group(true);
    if let Some(ref err) = s.mem.topics_error {
        rows_col = rows_col.child(neu_inset(
            el().w_full()
                .padding(12.0)
                .child(text(err.clone()).font(typo::small()).color(t.danger)),
            t,
            dim::RADIUS_CHIP,
        ));
    } else if s.mem.topics_rows.is_empty() {
        rows_col = rows_col.child(neu_inset(
            el().w_full().py(28.0).center().child(
                text(if s.mem.topics_loading {
                    "Loading topics…"
                } else {
                    "No topics found for this project."
                })
                .font(typo::small())
                .color(t.content_muted),
            ),
            t,
            dim::RADIUS_CHIP,
        ));
    } else {
        for (idx, row_item) in s.mem.topics_rows.iter().enumerate() {
            let tid = row_item.id.clone();
            let tid_rename = row_item.id.clone();
            let label_for_edit = row_item.label.clone();
            let is_expanded = s.mem.topics_expanded_id.as_deref() == Some(row_item.id.as_str());
            let is_renaming = s.mem.topics_renaming_id.as_deref() == Some(row_item.id.as_str());

            let header_left = if is_renaming {
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .center_y()
                    .gap(6.0)
                    .child(el().grow(1.0).min_w(160.0).child(glass_input(
                        t,
                        kit,
                        format!("topics-rename-in-{idx}"),
                        &s.mem.topics_rename_input,
                        "Topic label…",
                        None,
                        |st: &mut WatchmanState| &mut st.mem.topics_rename_input,
                    )))
                    .child(button(
                        t,
                        format!("topics-rename-save-{idx}"),
                        "Save",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::CHECK),
                        None,
                        None,
                        |st: &mut WatchmanState| st.submit_topic_rename(),
                    ))
                    .child(button(
                        t,
                        format!("topics-rename-cancel-{idx}"),
                        "Cancel",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::CLOSE),
                        None,
                        None,
                        |st: &mut WatchmanState| st.mem.topics_renaming_id = None,
                    ))
            } else {
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .center_y()
                    .gap(8.0)
                    .child(
                        icon(
                            if is_expanded {
                                &ic::CHEVRON_DOWN
                            } else {
                                &ic::CHEVRON_RIGHT
                            },
                            13.0,
                        )
                        .color(t.content_muted),
                    )
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(2.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(6.0)
                                    .flex_wrap()
                                    .child(
                                        text(row_item.label.clone())
                                            .font(typo::label())
                                            .color(t.content),
                                    )
                                    .children(row_item.session.then(|| {
                                        badge(t, "session", kind_color("Conversation"))
                                    }))
                                    .children(
                                        row_item.dormant.then(|| badge(t, "dormant", amber_color())),
                                    )
                                    .children(row_item.score.map(|sc| {
                                        badge(t, format!("{:.0}%", sc * 100.0), t.accent)
                                    })),
                            )
                            // Allow selecting and copying topic summaries directly.
                            .children((!row_item.summary.is_empty()).then(|| {
                                text(row_item.summary.clone())
                                    .font(typo::small())
                                    .color(t.content_muted)
                                    .selectable(true)
                                    .wrap()
                            })),
                    )
            };

            let mut card_col = col().w_full().min_w(0.0).padding(12.0).gap(10.0).child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .justify_between()
                    .gap(10.0)
                    .child(
                        el().key(format!("topics-row-{idx}"))
                            .role("button")
                            .grow(1.0)
                            .min_w(0.0)
                            .on_press(move |st: &mut WatchmanState| {
                                if st.mem.topics_renaming_id.as_deref() != Some(tid.as_str()) {
                                    st.toggle_expand_topic(tid.clone());
                                }
                            })
                            .child(header_left),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(8.0)
                            .child(
                                text(format!("{} items", row_item.items))
                                    .font(typo::small())
                                    .color(t.content_muted),
                            )
                            .children((!is_renaming).then(|| {
                                button(
                                    t,
                                    format!("topics-rename-{idx}"),
                                    "Rename",
                                    ButtonKind::Ghost,
                                    ButtonSize::Xs,
                                    Some(&ic::PENCIL),
                                    None,
                                    Some("Rename this topic"),
                                    move |st: &mut WatchmanState| {
                                        st.mem.topics_renaming_id = Some(tid_rename.clone());
                                        st.mem.topics_rename_input = TextEdit::new(&label_for_edit);
                                    },
                                )
                            })),
                    ),
            );

            if is_expanded {
                if s.mem.topics_expanded_loading {
                    card_col = card_col.child(
                        text("Loading topic items…")
                            .font(typo::small())
                            .color(t.content_muted),
                    );
                } else if let Some(ref view_data) = s.mem.topics_expanded_view {
                    if view_data.stores.is_empty() {
                        card_col = card_col.child(
                            text("No stored items in this topic yet.")
                                .font(typo::small())
                                .color(t.content_muted),
                        );
                    } else {
                        let mut stores_col = col().w_full().gap(8.0);
                        for bucket in &view_data.stores {
                            let mut items_col = col().w_full().gap(4.0);
                            for it in &bucket.items {
                                items_col = items_col.child(
                                    row()
                                        .w_full()
                                        .center_y()
                                        .gap(6.0)
                                        .child(el().size(5.0, 5.0).radius(3.0).fill(if it.stale {
                                            t.content_muted
                                        } else {
                                            t.accent
                                        }))
                                        // Make stored topic item text selectable and copyable.
                                        .child(
                                            text(it.line.clone())
                                                .font(typo::small())
                                                .color(if it.stale {
                                                    t.content_muted
                                                } else {
                                                    t.content_secondary
                                                })
                                                .selectable(true)
                                                .wrap(),
                                        )
                                        .children(
                                            it.stale.then(|| badge(t, "stale", t.content_muted)),
                                        ),
                                );
                            }
                            stores_col = stores_col.child(neu_inset(
                                col()
                                    .w_full()
                                    .padding(10.0)
                                    .gap(6.0)
                                    .child(
                                        row()
                                            .w_full()
                                            .center_y()
                                            .justify_between()
                                            .child(
                                                text(topic_store_label(&bucket.store).to_string())
                                                    .font(typo::small())
                                                    .color(t.content),
                                            )
                                            .child(
                                                text(format!("{} total", bucket.total))
                                                    .font(typo::small())
                                                    .color(t.content_muted),
                                            ),
                                    )
                                    .child(items_col),
                                t,
                                dim::RADIUS_CHIP,
                            ));
                        }
                        card_col = card_col.child(stores_col);
                    }
                }
            }

            rows_col = rows_col.child(neu_raised(card_col, t, dim::RADIUS_CARD));
        }
    }

    // Clip the Topics scroll container on X and keep the inner column shrinkable.
    col()
        .key("mem-topics")
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .clip_x()
        .scroll(ScrollSpec::default())
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .max_w(1120.0)
                .px(20.0)
                .py(18.0)
                .gap(14.0)
                .child(header)
                .child(dials)
                .child(toolbar)
                .children(merges_card)
                .child(rows_col),
        )
}

fn kind_btn(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kind: TopicsKindFilter,
    key: &'static str,
) -> El {
    segment_button(
        t,
        key,
        kind.label(),
        s.mem.topics_kind == kind,
        move |st: &mut WatchmanState, _| {
            st.mem.topics_kind = kind;
            st.refresh_topics_list_only();
        },
    )
}

#[cfg(test)]
mod tests {
    /// Verifies Memory Topics scroll view stays horizontally bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn memory_topics_stays_within_narrow_viewport() {
        let mut s = crate::state::WatchmanState { page: crate::state::Page::Memory, ..Default::default() };
        s.mem.memory_tab = crate::state::MemoryTab::Topics;
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("mem-topics").expect("mem topics laid out");
        assert!(x > 0.0 && x < 820.0, "memory topics overflowed right: {x}");
    }
}
