//! Watchman Memory workspace — 1:1 port of `D:\Projects\watchman\src\features\memory\ui\MemoryView.tsx`.
//!
//! 2-pane split:
//! - Left 224px navigation rail with the exact 5 `MEMORY_PAGES` (`Overview`, `Insights`, `Graph`,
//!   `Topics`, `Tool records`) and contextual embedded `MenuSearchList` space/project choosers
//!   directly beneath the active `Graph`, `Topics`, or `Tool records` row.
//! - Right content pane rendering the active subpage with 100% live `inmem :9180` data.

#![forbid(unsafe_code)]

mod charts;
mod graph;
mod graph_3d;
mod insights;
mod overview;
mod records;
mod topics;

use rune::{El, Icon, ScrollSpec, col, el, icon, row, text};
use rune_kit::Kit;
use watchman_engine::{pretty_space, space_graph};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, button, glass_input, glass_vdivider, neu_outset, neu_raised,
    offline_badge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{MemoryTab, WatchmanState};

fn tab_icon(tab: MemoryTab) -> &'static Icon {
    match tab {
        MemoryTab::Overview => &ic::GAUGE,
        MemoryTab::Insights => &ic::CHART_BREAKOUT_SQUARE,
        MemoryTab::Graph => &ic::SHARE,
        MemoryTab::Topics => &ic::TAGS,
        MemoryTab::ToolRecords => &ic::TERMINAL,
    }
}

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let mut nav = col().w_full().min_w(0.0).gap(4.0);

    for tab in MemoryTab::ALL {
        let active = s.mem.memory_tab == tab;
        let row_inner = row()
            .w_full()
            .min_w(0.0)
            .h(34.0)
            .px(10.0)
            .center_y()
            .gap(8.0)
            .child(
                icon(tab_icon(tab), 14.0)
                    .color(if active { t.content } else { t.content_muted }),
            )
            .child(
                text(tab.label())
                    .font(if active { typo::label() } else { typo::small() })
                    .color(if active { t.content } else { t.content_secondary }),
            );

        let nav_item = if active {
            neu_raised(row_inner, t, dim::RADIUS_CHIP)
        } else {
            el().w_full()
                .radius(dim::RADIUS_CHIP)
                .hover(t.selection_subtle)
                .child(row_inner)
        };

        nav = nav.child(
            el().key(format!("mem-tab-{}", tab.key_slug()))
                .role("button")
                .label(tab.label())
                .w_full()
                .on_press(move |st: &mut WatchmanState| {
                    st.select_memory_tab(tab);
                })
                .child(nav_item),
        );

        // Contextual embedded space/project chooser directly under the active row (1:1 MemoryView.tsx)
        if active {
            match tab {
                MemoryTab::Graph => {
                    nav = nav.child(graph_spaces_chooser(s, t, kit));
                }
                MemoryTab::Topics => {
                    nav = nav.child(topics_projects_chooser(s, t, kit));
                }
                MemoryTab::ToolRecords => {
                    nav = nav.child(records_projects_chooser(s, t, kit));
                }
                MemoryTab::Overview | MemoryTab::Insights => {}
            }
        }
    }

    let compact = watchman_theme::is_compact_viewport();
    let narrow = watchman_theme::is_narrow_viewport();
    let rail_w = if narrow {
        156.0
    } else if compact {
        184.0
    } else {
        224.0
    };
    let left_rail = col()
        .key("mem-left-rail")
        .w(rail_w)
        .shrink_by(0.0)
        .h_full()
        .min_h(0.0)
        .fill(t.sidebar_bg)
        .px(10.0)
        .py(12.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .px(4.0)
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(icon(&ic::BRAIN, 14.0).color(t.content_muted))
                        .child(text("Memory").font(typo::label()).color(t.content)),
                )
                .children((!s.engine.inmem.online).then(|| {
                    offline_badge(t, "mem-offline", "offline")
                })),
        )
        .child(
            col()
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .scroll(ScrollSpec::default())
                .child(nav),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(6.0)
                .child(button(
                    t,
                    "mem-open-notes",
                    if compact { "" } else { "Notes" },
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::FILE_TEXT),
                    None,
                    Some("Open Workspace Notes"),
                    |st: &mut WatchmanState| st.open_notes_page(),
                ))
                .child(button(
                    t,
                    "mem-refresh",
                    if compact {
                        ""
                    } else if s.engine.inmem.online {
                        if s.mem.graph_loading || s.mem.topics_loading || s.mem.records_loading {
                            "Syncing…"
                        } else {
                            "Refresh"
                        }
                    } else {
                        "Start"
                    },
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(if s.engine.inmem.online {
                        &ic::REFRESH
                    } else {
                        &ic::ZAP
                    }),
                    None,
                    Some("Refresh live memory data from inmem :9180"),
                    |st: &mut WatchmanState| {
                        if st.engine.inmem.online {
                            st.refresh_engines();
                            st.refresh_memory_dashboard();
                        } else {
                            st.start_inmem_engine();
                        }
                    },
                )),
        );

    let right_body = match s.mem.memory_tab {
        MemoryTab::Overview => overview::view(s, t),
        MemoryTab::Insights => insights::view(s, t),
        MemoryTab::Graph => graph::view(s, t, kit, overlays),
        MemoryTab::Topics => topics::view(s, t, kit),
        MemoryTab::ToolRecords => records::view(s, t),
    };

    row()
        .key("page-memory")
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .clip_x()
        .child(left_rail)
        .child(glass_vdivider(t))
        .child(
            el().w(0.0)
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .clip_x()
                .h_full()
                .child(right_body),
        )
}

fn graph_spaces_chooser(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let sv = space_graph(&s.mem.raw_graph, &s.mem.graph_space);
    let q = s.mem.graph_space_filter.text.trim().to_ascii_lowercase();
    let mut list = col()
        .w_full()
        .min_w(0.0)
        .gap(2.0)
        .max_h(260.0)
        .scroll(ScrollSpec::default());
    let mut shown = 0usize;
    for sp in &sv.spaces {
        let label = pretty_space(&sp.name);
        if !q.is_empty() && !label.to_ascii_lowercase().contains(&q) {
            continue;
        }
        shown += 1;
        let is_sel = sv.active == sp.name;
        let target = sp.name.clone();
        let inner = row()
            .w_full()
            .min_w(0.0)
            .h(26.0)
            .px(8.0)
            .center_y()
            .justify_between()
            .gap(6.0)
            .child(
                text(label)
                    .font(typo::small())
                    .color(if is_sel { t.content } else { t.content_secondary })
                    .truncate(),
            )
            .child(
                text(sp.count.to_string())
                    .font(typo::small())
                    .color(t.content_muted),
            );
        let row_el = if is_sel {
            neu_outset(inner, t, 6.0)
        } else {
            el().w_full().radius(6.0).hover(t.selection_subtle).child(inner)
        };
        list = list.child(
            el().key(format!("mem-space-{}", sp.name))
                .role("button")
                .w_full()
                .on_press(move |st: &mut WatchmanState| st.select_graph_space(target.clone()))
                .child(row_el),
        );
    }
    if shown == 0 {
        list = list.child(
            el().px(8.0).py(6.0).child(
                text(if sv.spaces.is_empty() {
                    "No spaces yet."
                } else {
                    "No matching spaces."
                })
                .font(typo::small())
                .color(t.content_muted),
            ),
        );
    }

    col()
        .w_full()
        .min_w(0.0)
        .pl(10.0)
        .pt(4.0)
        .pb(6.0)
        .gap(5.0)
        .child(glass_input(
            t,
            kit,
            "mem-space-filter",
            &s.mem.graph_space_filter,
            "Filter spaces…",
            Some(&ic::SEARCH),
            |st: &mut WatchmanState| &mut st.mem.graph_space_filter,
        ))
        .child(list)
}

fn topics_projects_chooser(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let q = s.mem.topics_project_filter.text.trim().to_ascii_lowercase();
    let mut list = col()
        .w_full()
        .min_w(0.0)
        .gap(2.0)
        .max_h(260.0)
        .scroll(ScrollSpec::default());
    let mut shown = 0usize;
    for proj in &s.mem.topics_projects {
        if !q.is_empty() && !proj.name.to_ascii_lowercase().contains(&q) {
            continue;
        }
        shown += 1;
        let is_sel = s.mem.topics_project == proj.id;
        let pid = proj.id.clone();
        let inner = row()
            .w_full()
            .min_w(0.0)
            .h(26.0)
            .px(8.0)
            .center_y()
            .child(
                text(proj.name.clone())
                    .font(typo::small())
                    .color(if is_sel { t.content } else { t.content_secondary })
                    .truncate(),
            );
        let row_el = if is_sel {
            neu_outset(inner, t, 6.0)
        } else {
            el().w_full().radius(6.0).hover(t.selection_subtle).child(inner)
        };
        list = list.child(
            el().key(format!("mem-topics-proj-{}", proj.id))
                .role("button")
                .w_full()
                .on_press(move |st: &mut WatchmanState| st.select_topics_project(pid.clone()))
                .child(row_el),
        );
    }
    if shown == 0 {
        list = list.child(
            el().px(8.0).py(6.0).child(
                text(if s.mem.topics_projects.is_empty() {
                    "No projects yet."
                } else {
                    "No matching projects."
                })
                .font(typo::small())
                .color(t.content_muted),
            ),
        );
    }

    col()
        .w_full()
        .min_w(0.0)
        .pl(10.0)
        .pt(4.0)
        .pb(6.0)
        .gap(5.0)
        .child(glass_input(
            t,
            kit,
            "mem-topics-proj-filter",
            &s.mem.topics_project_filter,
            "Filter projects…",
            Some(&ic::SEARCH),
            |st: &mut WatchmanState| &mut st.mem.topics_project_filter,
        ))
        .child(list)
}

fn records_projects_chooser(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let q = s.mem.records_project_filter.text.trim().to_ascii_lowercase();
    let mut list = col()
        .w_full()
        .min_w(0.0)
        .gap(2.0)
        .max_h(260.0)
        .scroll(ScrollSpec::default());
    let mut shown = 0usize;
    for proj in &s.mem.records_projects {
        if !q.is_empty() && !proj.name.to_ascii_lowercase().contains(&q) {
            continue;
        }
        shown += 1;
        let is_sel = s.mem.records_task == proj.task;
        let task = proj.task.clone();
        let inner = row()
            .w_full()
            .min_w(0.0)
            .h(26.0)
            .px(8.0)
            .center_y()
            .justify_between()
            .gap(6.0)
            .child(
                text(proj.name.clone())
                    .font(typo::small())
                    .color(if is_sel { t.content } else { t.content_secondary })
                    .truncate(),
            )
            .child(
                text(proj.records.to_string())
                    .font(typo::small())
                    .color(t.content_muted),
            );
        let row_el = if is_sel {
            neu_outset(inner, t, 6.0)
        } else {
            el().w_full().radius(6.0).hover(t.selection_subtle).child(inner)
        };
        list = list.child(
            el().key(format!("mem-rec-proj-{}", proj.task))
                .role("button")
                .w_full()
                .on_press(move |st: &mut WatchmanState| st.select_tool_records_task(task.clone()))
                .child(row_el),
        );
    }
    if shown == 0 {
        list = list.child(
            el().px(8.0).py(6.0).child(
                text(if s.mem.records_projects.is_empty() {
                    "No recordings yet."
                } else {
                    "No matching projects."
                })
                .font(typo::small())
                .color(t.content_muted),
            ),
        );
    }

    col()
        .w_full()
        .min_w(0.0)
        .pl(10.0)
        .pt(4.0)
        .pb(6.0)
        .gap(5.0)
        .child(glass_input(
            t,
            kit,
            "mem-rec-proj-filter",
            &s.mem.records_project_filter,
            "Filter projects…",
            Some(&ic::SEARCH),
            |st: &mut WatchmanState| &mut st.mem.records_project_filter,
        ))
        .child(list)
}
