//! Memory › Tool records — 1:1 port of `D:\Projects\watchman\src\features\memory\ui\ToolRecordsPage.tsx`.
//!
//! Displays:
//! - 4 × 270° instrument dials (`Proven %`, `Tool calls`, `Deterministic`, `Divergent`)
//! - `What the recorder knows` proportional RankBars (`proven_by_tool`)
//! - `Confidence split` stacked bar + legend + `Seen once` / `Witnessed` stats + `Produced by` models
//! - `Recent` | `Solved` segmented tab showing recent runs with tool spans or deterministic solved calls.

#![forbid(unsafe_code)]

use rune::{Color, El, ScrollSpec, col, el, row, text};
use watchman_engine::{current_unix_ms, proven_by_tool, saved_tokens_by_tool, time_ago_ms};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, neu_inset, neu_raised, segment_button, segmented_tray,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::charts::{
    amber_color, format_compact, gauge_270, kind_color, rank_bars, stat_tile, tile,
};
use crate::state::{ToolRecordsSubTab, WatchmanState};

/// Renders the top 4 determinism gauge dials for the Tool Records page.
/// Topic: watchman adaptive
fn render_dials(t: &WatchmanTheme, rep: &watchman_engine::RecorderReportFull) -> El {
    let proven_pct = rep
        .deterministic_fraction
        .map(|f| (f * 100.0).round() as usize)
        .unwrap_or(0);
    let total_calls = rep.calls_deterministic + rep.calls_divergent + rep.calls_unwitnessed;
    let calls_denom = total_calls.max(1) as f32;
    let amber = amber_color();

    row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .gap(12.0)
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Proven"),
            None,
            gauge_270(
                t,
                if rep.deterministic_fraction.is_some() {
                    format!("{proven_pct}%")
                } else {
                    "—".into()
                },
                format!("{} / {} witnessed", rep.witnessed_deterministic, rep.witnessed_total),
                proven_pct as f32 / 100.0,
                t.sage,
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Tool calls"),
            None,
            gauge_270(
                t,
                format_compact(total_calls as usize),
                format!("{} runs", format_compact(rep.records as usize)),
                (total_calls as f32 / 250.0).clamp(0.0, 1.0),
                kind_color("Conversation"),
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Deterministic"),
            None,
            gauge_270(
                t,
                format_compact(rep.calls_deterministic as usize),
                "identical replays",
                rep.calls_deterministic as f32 / calls_denom,
                kind_color("File"),
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Divergent"),
            None,
            gauge_270(
                t,
                format_compact(rep.calls_divergent as usize),
                "varied outputs",
                rep.calls_divergent as f32 / calls_denom,
                amber,
            ),
        )))
}

/// Renders the Confidence Split tile showing deterministic/divergent/unwitnessed proportions and producer models.
/// Topic: watchman adaptive
fn render_confidence_tile(
    t: &WatchmanTheme,
    rep: &watchman_engine::RecorderReportFull,
) -> El {
    let total_calls = rep.calls_deterministic + rep.calls_divergent + rep.calls_unwitnessed;
    let calls_denom = total_calls.max(1) as f32;
    let amber = amber_color();
    let det_f = (rep.calls_deterministic as f32 / calls_denom).max(0.0);
    let div_f = (rep.calls_divergent as f32 / calls_denom).max(0.0);
    let unw_f = (rep.calls_unwitnessed as f32 / calls_denom).max(0.0);
    let empty_f = if det_f + div_f + unw_f <= 0.001 { 1.0 } else { 0.0 };

    let mut models_row = row().w_full().gap(6.0).flex_wrap();
    if rep.producer_models.is_empty() {
        models_row = models_row.child(
            text("No producer models recorded yet.")
                .font(typo::small())
                .color(t.content_muted),
        );
    } else {
        for m in &rep.producer_models {
            models_row = models_row.child(badge(t, m.clone(), t.content_secondary));
        }
    }

    tile(
        t,
        Some("Confidence split"),
        Some(&format!("{} calls", format_compact(total_calls as usize))),
        col()
            .w_full()
            .min_w(0.0)
            .gap(12.0)
            .child(neu_inset(
                row()
                    .w_full()
                    .h(10.0)
                    .clip_rounded(4.0)
                    .children((det_f > 0.0).then(|| el().grow(det_f).h(10.0).fill(t.sage)))
                    .children((div_f > 0.0).then(|| el().grow(div_f).h(10.0).fill(amber)))
                    .children((unw_f > 0.0).then(|| {
                        el().grow(unw_f).h(10.0).fill(t.content.alpha(0.24))
                    }))
                    .children((empty_f > 0.0).then(|| {
                        el().grow(empty_f).h(10.0).fill(t.content.alpha(0.08))
                    })),
                t,
                4.0,
            ))
            .child(
                row()
                    .w_full()
                    .gap(12.0)
                    .flex_wrap()
                    .child(legend_dot(
                        t,
                        t.sage,
                        format!("Deterministic ({})", rep.calls_deterministic),
                    ))
                    .child(legend_dot(
                        t,
                        amber,
                        format!("Divergent ({})", rep.calls_divergent),
                    ))
                    .child(legend_dot(
                        t,
                        t.content.alpha(0.35),
                        format!("Seen once ({})", rep.calls_unwitnessed),
                    )),
            )
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(stat_tile(
                        t,
                        "Witnessed",
                        format_compact(rep.witnessed_total as usize),
                        Some(&witnessed_sublabel(rep.witnessed_deterministic)),
                    ))
                    .child(stat_tile(
                        t,
                        "Seen once",
                        format_compact(rep.witnessed_unwitnessed as usize),
                        Some("awaiting replay"),
                    )),
            )
            .child(
                col()
                    .w_full()
                    .gap(5.0)
                    .child(text("Produced by").font(typo::small()).color(t.content_muted))
                    .child(models_row),
            ),
    )
}

/// Renders the middle row: proven calls by tool and the determinism confidence split.
/// Topic: watchman adaptive
fn render_middle_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    rep: &watchman_engine::RecorderReportFull,
) -> El {
    let top_tools = proven_by_tool(&s.mem.records_solved, 8);
    row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .gap(12.0)
        .child(el().grow(1.0).min_w(240.0).child(tile(
            t,
            Some("What the recorder knows"),
            Some("proven calls by tool"),
            rank_bars::<WatchmanState>(t, &top_tools, kind_color("File"), None),
        )))
        .child(el().grow(1.0).min_w(240.0).child(render_confidence_tile(t, rep)))
}

/// Renders the Recent / Solved recorded activity card.
/// Topic: watchman adaptive
fn render_activity_card(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let sub_tabs = segmented_tray(
        t,
        vec![
            segment_button(
                t,
                "mem-rec-tab-recent",
                format!("Recent ({})", s.mem.records_recent.len()),
                s.mem.records_tab == ToolRecordsSubTab::Recent,
                |st: &mut WatchmanState, _| st.mem.records_tab = ToolRecordsSubTab::Recent,
            ),
            segment_button(
                t,
                "mem-rec-tab-solved",
                format!("Solved ({})", s.mem.records_solved.len()),
                s.mem.records_tab == ToolRecordsSubTab::Solved,
                |st: &mut WatchmanState, _| st.mem.records_tab = ToolRecordsSubTab::Solved,
            ),
        ],
    );

    let now_ms = current_unix_ms() as i64;
    let list_body = match s.mem.records_tab {
        ToolRecordsSubTab::Recent => render_recent_runs_list(s, t, now_ms),
        ToolRecordsSubTab::Solved => render_solved_calls_list(s, t),
    };

    neu_raised(
        col()
            .w_full()
            .padding(16.0)
            .gap(12.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(text("Recorded activity").font(typo::label()).color(t.content))
                    .child(sub_tabs),
            )
            .child(list_body),
        t,
        dim::RADIUS_CARD,
    )
}

/// Renders recent recorded tool runs list.
/// Topic: watchman adaptive
fn render_recent_runs_list(s: &WatchmanState, t: &WatchmanTheme, now_ms: i64) -> El {
    if s.mem.records_recent.is_empty() {
        return el().w_full().py(24.0).center().child(
            text("No recorded runs for this project yet.")
                .font(typo::small())
                .color(t.content_muted),
        );
    }
    let mut rows = col().w_full().gap(8.0);
    for r in &s.mem.records_recent {
        let mut spans = row().w_full().gap(5.0).flex_wrap();
        for tool in r.tools.iter().take(12) {
            spans = spans.child(badge(t, tool.clone(), kind_color("File")));
        }
        rows = rows.child(neu_inset(
            col()
                .w_full()
                .padding(10.0)
                .gap(6.0)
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
                                .child(text(r.id.clone()).font(typo::mono()).color(t.content))
                                .children((!r.model.is_empty()).then(|| {
                                    badge(t, r.model.clone(), t.content_secondary)
                                })),
                        )
                        .child(
                            text(time_ago_ms(r.started_at_ms, now_ms))
                                .font(typo::small())
                                .color(t.content_muted),
                        ),
                )
                .child(spans),
            t,
            dim::RADIUS_CHIP,
        ));
    }
    rows
}

/// Renders proven deterministic solved tool calls list.
/// Topic: watchman adaptive
fn render_solved_calls_list(s: &WatchmanState, t: &WatchmanTheme) -> El {
    if s.mem.records_solved.is_empty() {
        return el().w_full().py(24.0).center().child(
            text("No proven deterministic tool calls yet.")
                .font(typo::small())
                .color(t.content_muted),
        );
    }
    let mut rows = col().w_full().gap(8.0);
    for c in &s.mem.records_solved {
        let in_snip = truncate_chars(&c.input, 160);
        let out_snip = truncate_chars(&c.output, 200);
        rows = rows.child(neu_inset(
            col()
                .w_full()
                .padding(10.0)
                .gap(5.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .child(text(c.name.clone()).font(typo::label()).color(t.content))
                        .child(badge(t, format!("{}× proven", c.observations), t.sage)),
                )
                .children((!in_snip.is_empty()).then(|| {
                    text(format!("in: {in_snip}"))
                        .font(typo::mono())
                        .color(t.content_secondary)
                        .wrap()
                }))
                .children((!out_snip.is_empty()).then(|| {
                    text(format!("out: {out_snip}"))
                        .font(typo::mono())
                        .color(t.content_muted)
                        .wrap()
                })),
            t,
            dim::RADIUS_CHIP,
        ));
    }
    rows
}

/// Renders the adaptive tool-output optimization & per-tool token savings HUD (7-day window).
/// Topic: watchman adaptive
fn render_adaptive_tile(s: &WatchmanState, t: &WatchmanTheme) -> Option<El> {
    let g = s.mem.records_gain.as_ref()?;
    let top_saved = saved_tokens_by_tool(g, 6);
    let aside = format!(
        "{}d · {:.1}% saved · {} active / {} discovered tools",
        g.days, g.savings_pct, g.active_filters, g.discovered_tools
    );
    let mut body = col().w_full().min_w(0.0).gap(12.0).child(
        row()
            .w_full()
            .min_w(0.0)
            .flex_wrap()
            .gap(10.0)
            .child(stat_tile(
                t,
                "Tokens saved",
                format_compact(g.est_saved_tokens as usize),
                Some(&format!("{:.1}% of raw", g.savings_pct)),
            ))
            .child(stat_tile(
                t,
                "Cache skips",
                format_compact(g.cache_skips as usize),
                Some("proven lookups"),
            ))
            .child(stat_tile(
                t,
                "Delta hits",
                format_compact(g.delta_hits as usize),
                Some("session diffs"),
            ))
            .child(stat_tile(
                t,
                "Filter hits",
                format_compact(g.filter_hits as usize),
                Some(&format!("avg {} µs", g.avg_latency_us)),
            )),
    );
    if !top_saved.is_empty() {
        // Specify `WatchmanState` explicitly because `on_select` is `None`.
        body = body.child(rank_bars::<WatchmanState>(t, &top_saved, t.sage, None));
    }
    Some(tile(t, Some("Adaptive tool optimization"), Some(&aside), body))
}

/// Renders the Memory -> Tool Records page including determinism dials, adaptive token savings HUD,
/// and recorded activity tabs.
/// Topic: watchman adaptive
pub fn view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let proj_name = s
        .mem
        .records_projects
        .iter()
        .find(|p| p.task == s.mem.records_task)
        .map(|p| p.name.clone())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| {
            if s.mem.records_task.is_empty() {
                "Select a recorded project".into()
            } else {
                s.mem.records_task.clone()
            }
        });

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
                .child(
                    text(format!("Tool records · {proj_name}"))
                        .font(typo::title())
                        .color(t.content)
                        .truncate(),
                )
                .child(
                    text("Deterministic tool-call recordings proven by Watchman across runs.")
                        .font(typo::small())
                        .color(t.content_muted)
                        .wrap(),
                ),
        )
        .child(el().shrink_by(0.0).child(button(
            t,
            "mem-rec-refresh",
            if s.mem.records_loading { "Loading…" } else { "Refresh" },
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::REFRESH),
            None,
            Some("Reload tool recorder report, recent runs, and solved calls"),
            |st: &mut WatchmanState| st.refresh_tool_records_projects_and_data(),
        )));

    if let Some(ref err) = s.mem.records_error {
        return col()
            .key("mem-records")
            .w_full()
            .h_full()
            .padding(20.0)
            .gap(14.0)
            .child(header)
            .child(tile(
                t,
                Some("Recorder unavailable"),
                None,
                text(err.clone()).font(typo::small()).color(t.danger),
            ));
    }

    let rep = s.mem.records_report.clone().unwrap_or_default();
    // Clip the Tool Records scroll container on X and keep the inner column shrinkable.
    col()
        .key("mem-records")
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
                .child(render_dials(t, &rep))
                .child(render_middle_row(s, t, &rep))
                .children(render_adaptive_tile(s, t))
                .child(render_activity_card(s, t)),
        )
}

/// Formats the Witnessed tile subtitle showing how many witnessed records are deterministic.
/// Topic: watchman adaptive
fn witnessed_sublabel(deterministic: u64) -> String {
    format!("{deterministic} deterministic")
}

fn legend_dot(t: &WatchmanTheme, color: Color, label: String) -> El {
    row()
        .center_y()
        .gap(5.0)
        .child(el().size(8.0, 8.0).radius(4.0).fill(color))
        .child(text(label).font(typo::small()).color(t.content_secondary))
}

/// Truncates a string to at most `max` Unicode scalar values in a single pass.
/// Topic: watchman adaptive
fn truncate_chars(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        None => s.to_string(),
        Some((idx, _)) => format!("{}…", &s[..idx]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies single-pass Unicode truncation and witnessed deterministic sub-label formatting.
    /// Topic: tests
    #[test]
    fn records_truncate_chars_and_witnessed_sublabel() {
        assert_eq!(truncate_chars("hello", 5), "hello");
        assert_eq!(truncate_chars("hello world", 5), "hello…");
        assert_eq!(truncate_chars("αβγδεζ", 3), "αβγ…");
        assert_eq!(witnessed_sublabel(14), "14 deterministic");
    }
}
