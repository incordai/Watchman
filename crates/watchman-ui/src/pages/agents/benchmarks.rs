//! Agents › Memory & Benchmarks tab: live Agent Memory recall + Inmetric P50/P95 metrics +
//! CLI harness version status (`providers/updates.rs`).

#![forbid(unsafe_code)]

use rune::{El, col, el, row};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, form_surface, glass_input, settings_group, settings_row,
};
use watchman_theme::WatchmanTheme;

use crate::state::WatchmanState;

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let recall_card = form_surface(
        t,
        None,
        row()
            .w_full()
            .center_y()
            .gap(8.0)
            .child(
                el().grow(1.0).child(glass_input(
                    t,
                    kit,
                    "agent-recall-in",
                    &s.ac.recall_query,
                    "Recall agent lessons & memory for this project…",
                    Some(&ic::SEARCH),
                    |st: &mut WatchmanState| &mut st.ac.recall_query,
                )),
            )
            .child(button(
                t,
                "agent-recall-btn",
                "Recall",
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::BRAIN),
                None,
                None,
                |st: &mut WatchmanState| st.run_agent_memory_recall(),
            )),
    );

    let recall_hits = (!s.ac.recall_hits.is_empty()).then(|| {
        settings_group(
            t,
            Some("Recalled Agent Lessons"),
            s.ac.recall_hits
                .iter()
                .map(|h| {
                    settings_row(
                        t,
                        h.title.clone(),
                        (!h.snippet.is_empty()).then_some(h.snippet.as_str()),
                        badge(t, format!("{}%", h.score_pct), t.accent),
                    )
                })
                .collect(),
        )
    });

    let ins = &s.mem.dashboard.insights;
    let bench_card = settings_group(
        t,
        Some("Inmetric Continuous Benchmarks"),
        vec![
            settings_row(
                t,
                "Total Benchmarked Events",
                Some("Recorded turns & Orchestrator actions in inmetric/metrics.jsonl"),
                badge(t, ins.total_events.to_string(), t.accent),
            ),
            settings_row(
                t,
                "P50 / P95 Latency",
                Some("Observed response & action latency percentiles"),
                badge(
                    t,
                    format!(
                        "{:.1}ms / {:.1}ms",
                        ins.p50_latency_us as f64 / 1000.0,
                        ins.p95_latency_us as f64 / 1000.0
                    ),
                    t.sage,
                ),
            ),
            settings_row(
                t,
                "Token Throughput (Input / Output)",
                None,
                badge(
                    t,
                    format!("{} / {}", ins.total_input_tokens, ins.total_output_tokens),
                    t.content_secondary,
                ),
            ),
        ],
    );

    let versions_card = (!s.ac.harness_versions.is_empty()).then(|| {
        settings_group(
            t,
            Some("Harness CLI Versions"),
            s.ac.harness_versions
                .iter()
                .map(|v| {
                    settings_row(
                        t,
                        v.label.clone(),
                        Some(v.update_hint),
                        badge(
                            t,
                            if v.installed {
                                v.current_version
                                    .clone()
                                    .unwrap_or_else(|| "installed".into())
                            } else {
                                "not installed".into()
                            },
                            if v.installed { t.sage } else { t.content_muted },
                        ),
                    )
                })
                .collect(),
        )
    });

    col()
        .key("agents-benchmarks")
        .w_full()
        .gap(14.0)
        .child(recall_card)
        .children(recall_hits)
        .child(bench_card)
        .children(versions_card)
}
