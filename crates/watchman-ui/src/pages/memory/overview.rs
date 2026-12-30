//! Memory › Overview — 1:1 port of `D:\Projects\watchman\src\features\memory\ui\OverviewPage.tsx`.
//!
//! Displays:
//! 1. 4 × 270° instrument dials (`Memories`, `Connections`, `Connected`, `Spaces`)
//! 2. `Memory growth` cumulative area chart
//! 3. `What's in memory` segmented donut + `Biggest spaces` clickable rank bars
//! 4. `Connection shape` 7-bucket degree histogram + `Edges / memory`, `Orphans`, `Undated` stats.

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, col, el, row, text};
use watchman_engine::{MEMORY_GRAPH_MAX_NODES, pretty_space};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, button};
use watchman_theme::{WatchmanTheme, typo};

use super::charts::{
    area_chart, donut_chart, format_compact, format_short_date, gauge_270, histogram_bars,
    kind_color, rank_bars, stat_tile, tile,
};
use crate::state::{MemoryTab, WatchmanState};

/// Renders the Memory Overview dashboard inside a horizontally clipped scroll container.
/// Topic: layout containment
pub fn view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let st = &s.mem.stats;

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
                .child(text("Overview").font(typo::title()).color(t.content))
                .child(
                    text("Live shape, growth, and connectivity of everything stored in inmem.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                ),
        )
        .child(el().shrink_by(0.0).child(button(
            t,
            "mem-overview-refresh",
            if s.mem.graph_loading { "Loading…" } else { "Refresh" },
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::REFRESH),
            None,
            Some("Reload live memory graph export"),
            |state: &mut WatchmanState| state.refresh_memory_graph_live(),
        )));

    if let Some(ref err) = s.mem.graph_error
        && s.mem.raw_graph.nodes.is_empty()
    {
        return col()
            .key("mem-overview")
            .w_full()
            .h_full()
            .min_w(0.0)
            .padding(20.0)
            .gap(14.0)
            .child(header)
            .child(tile(
                t,
                Some("Memory engine unreachable"),
                None,
                col()
                    .gap(10.0)
                    .child(text(err.clone()).font(typo::small()).color(t.content_secondary))
                    .child(button(
                        t,
                        "mem-overview-retry",
                        "Retry",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::REFRESH),
                        None,
                        None,
                        |state: &mut WatchmanState| state.refresh_memory_graph_live(),
                    )),
            ));
    }

    let connected_count = st.node_count.saturating_sub(st.orphans);
    let mem_frac = (st.node_count as f32 / MEMORY_GRAPH_MAX_NODES as f32).clamp(0.0, 1.0);
    let edge_frac = if st.node_count > 0 {
        (st.edge_count as f32 / (st.node_count as f32 * 4.0)).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let conn_frac = (st.connected_pct / 100.0).clamp(0.0, 1.0);
    let spaces_frac = (st.spaces as f32 / 24.0).clamp(0.0, 1.0);

    let dials = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .gap(12.0)
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Memories"),
            None,
            gauge_270(
                t,
                format_compact(st.node_count),
                format!("{} spaces", st.spaces),
                mem_frac,
                kind_color("Conversation"),
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Connections"),
            None,
            gauge_270(
                t,
                format_compact(st.edge_count),
                format!("{:.2} / memory", st.density),
                edge_frac,
                kind_color("File"),
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Connected"),
            None,
            gauge_270(
                t,
                format!("{}%", st.connected_pct.round() as usize),
                format!("{} / {}", format_compact(connected_count), format_compact(st.node_count)),
                conn_frac,
                kind_color("Tag"),
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Spaces"),
            None,
            gauge_270(
                t,
                format_compact(st.spaces),
                format!("{} kinds", st.kinds.len()),
                spaces_frac,
                kind_color("Project"),
            ),
        )));

    let growth_aside = if st.growth.len() >= 2 {
        format!(
            "{} → {}",
            st.growth.first().map(|g| format_short_date(g.t)).unwrap_or_default(),
            st.growth.last().map(|g| format_short_date(g.t)).unwrap_or_default()
        )
    } else {
        format!("{} dated", st.node_count.saturating_sub(st.undated))
    };

    let growth_tile = tile(
        t,
        Some("Memory growth"),
        Some(&growth_aside),
        area_chart(t, &st.growth, kind_color("Conversation")),
    );

    let kind_aside = format!("{} kinds", st.kinds.len());
    let spaces_aside = format!("top {}", st.top_spaces.len());

    let middle_row = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .gap(12.0)
        .child(el().grow(1.0).min_w(240.0).child(tile(
            t,
            Some("What's in memory"),
            Some(&kind_aside),
            donut_chart(t, &st.kinds),
        )))
        .child(el().grow(1.0).min_w(240.0).child(tile(
            t,
            Some("Biggest spaces"),
            Some(&spaces_aside),
            rank_bars(
                t,
                &st.top_spaces,
                kind_color("Project"),
                Some(|state: &mut WatchmanState, clicked_label: String| {
                    // Find matching raw space key and jump to Graph focused on it
                    let matched = state
                        .mem
                        .raw_graph
                        .nodes
                        .iter()
                        .find(|n| pretty_space(&n.space) == clicked_label)
                        .map(|n| n.space.clone())
                        .unwrap_or(clicked_label);
                    state.select_graph_space(matched);
                    state.select_memory_tab(MemoryTab::Graph);
                }),
            ),
        )));

    let shape_tile = tile(
        t,
        Some("Connection shape"),
        Some("degree distribution"),
        col()
            .w_full()
            .min_w(0.0)
            .gap(14.0)
            .child(histogram_bars(t, &st.degree_buckets, kind_color("File")))
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .flex_wrap()
                    .gap(10.0)
                    .child(stat_tile(
                        t,
                        "Edges / memory",
                        format!("{:.2}", st.density),
                        Some("mean degree"),
                    ))
                    .child(stat_tile(
                        t,
                        "Orphans",
                        format_compact(st.orphans),
                        Some("unlinked memories"),
                    ))
                    .child(stat_tile(
                        t,
                        "Undated",
                        format_compact(st.undated),
                        Some("missing timestamp"),
                    )),
            ),
    );

    // Clip the overview scroll container on X and keep the inner column shrinkable.
    col()
        .key("mem-overview")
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
                .child(growth_tile)
                .child(middle_row)
                .child(shape_tile),
        )
}

#[cfg(test)]
mod tests {
    /// Verifies Memory Overview scroll view stays horizontally bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn memory_overview_stays_within_narrow_viewport() {
        let mut s = crate::state::WatchmanState { page: crate::state::Page::Memory, ..Default::default() };
        s.mem.memory_tab = crate::state::MemoryTab::Overview;
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("mem-overview").expect("mem overview laid out");
        assert!(x > 0.0 && x < 820.0, "memory overview overflowed right: {x}");
    }
}
