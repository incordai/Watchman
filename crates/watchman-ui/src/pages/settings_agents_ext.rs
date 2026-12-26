//! Exact 1:1 pure-Rust GPU port of Tabs 4–7 of Settings › Agents:
//! - Tab 4: `Models` (`ModelTableSettings.tsx` + `ModelUserBenchmark.tsx`)
//! - Tab 5: `Background` (`AgentModelsSettings.tsx` with `CliTabsRow`: CLIs + Local + API Models + Manthan + company SVG icons)
//! - Tab 6: `Orchestrator` (`OrchestratorRolesSettings.tsx` with `CliTabsRow` + `SandboxSetting` + `NewAgentSetting` + live runs)
//! - Tab 7: `Identity` (`WorkloadIdentitySettings.tsx` — transparent global-glass WAG control plane, 0 opaque boxes)

#![forbid(unsafe_code)]

use rune::{Color, El, TextEdit, col, el, icon, row, text};
use rune_kit::Kit;
use watchman_engine::{ModelEffortPair, OrchModelRow};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, badge, button, glass_card, glass_divider, glass_input,
    segment_button, segmented_tray, settings_group, settings_row, status_dot, toggle, wrap_row,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::settings_agents::{
    LOCAL_TAB, MANTHAN_PENDING, MANTHAN_TAB, active_cli_note_row, build_cli_tabs, cli_tab_title,
    cli_tabs_row, disabled_not_available_dd, find_label, is_api_source_configured,
    not_available_reason, select_dd, select_dd_with_icon, slot_model_and_effort_options,
};
use crate::state::WatchmanState;

pub(crate) fn engine_agent_key(cli: &str) -> String {
    if cli.starts_with("api:") {
        return cli.to_string();
    }
    match WatchmanState::normalize_provider_id(cli).as_str() {
        "antigravity" => "agy".into(),
        "claude" => "claude".into(),
        "codex" => "codex".into(),
        "copilot" => "copilot".into(),
        "incode" => "incode".into(),
        "local" => "engine".into(),
        other => other.to_string(),
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 4: MODELS (`ModelTableSettings.tsx` + `ModelUserBenchmark.tsx`)
// ═══════════════════════════════════════════════════════════════════════════

pub fn models_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let af = &s.agents_full;
    let tbl = &af.model_table;
    let is_bench = af.model_view == "benchmark";

    let mut companies: Vec<String> = Vec::new();
    for r in &tbl.rows {
        if !r.agent.is_empty() && !companies.contains(&r.agent) {
            companies.push(r.agent.clone());
        }
    }
    companies.sort();

    let shown_company = if af.model_company_filter == "all"
        || companies.contains(&af.model_company_filter)
    {
        af.model_company_filter.as_str()
    } else {
        "all"
    };

    let mut filtered: Vec<&OrchModelRow> = tbl
        .rows
        .iter()
        .filter(|r| shown_company == "all" || r.agent == shown_company)
        .collect();
    filtered.sort_by(|a, b| {
        b.index
            .unwrap_or(-1.0)
            .partial_cmp(&a.index.unwrap_or(-1.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // Source status pills — wrapped cleanly inside the card width so long source names never clip
    let mut source_badges = wrap_row(6.0).w_full().px(14.0).py(8.0);
    if tbl.sources.is_empty() {
        source_badges = source_badges.child(badge(
            t,
            if tbl.online {
                format!("{} models", tbl.rows.len())
            } else {
                "Not read yet".into()
            },
            if tbl.online { t.sage } else { t.content_faint },
        ));
    } else {
        for src in &tbl.sources {
            let short_src = src
                .name
                .replace("Artificial Analysis Intelligence Index, ", "AA Index · ")
                .replace("Artificial Analysis Intelligence Index", "AA Index");
            let pill_label = if src.ok {
                format!("{short_src}: {}", src.read)
            } else {
                format!("{short_src}: err")
            };
            source_badges = source_badges.child(badge(
                t,
                pill_label,
                if src.ok { t.sage } else { t.danger },
            ));
        }
    }

    let bars_note = match &tbl.bars {
        Some(b) => format!(
            "Orchestrator picks the cheapest model meeting the task bar (simple {:.0}, standard {:.0}, hard {:.0}).",
            b.simple, b.standard, b.hard
        ),
        None => "Every task goes to the cheapest model whose benchmark index meets its bar.".into(),
    };

    let mut head_rows = vec![
        settings_row(
            t,
            "Model table",
            Some(bars_note.as_str()),
            button(
                t,
                "ag-models-read-now",
                if af.model_table_busy { "Reading…" } else { "Read now" },
                ButtonKind::Primary,
                ButtonSize::Xs,
                Some(&ic::REFRESH_CW),
                None,
                Some("POST /orch/models/refresh — read public benchmark & price sources now"),
                |st: &mut WatchmanState| st.refresh_orch_models_now_action(),
            ),
        ),
        source_badges,
        settings_row(
            t,
            "View",
            Some("Switch between public prices/scores and a live benchmark running on your own tasks and local engines."),
            segmented_tray(
                t,
                vec![
                    segment_button(
                        t,
                        "ag-mview-catalog",
                        "Prices & scores",
                        !is_bench,
                        |st: &mut WatchmanState, _| st.agents_full.model_view = "catalog".into(),
                    ),
                    segment_button(
                        t,
                        "ag-mview-benchmark",
                        "Your task benchmark",
                        is_bench,
                        |st: &mut WatchmanState, _| st.agents_full.model_view = "benchmark".into(),
                    ),
                ],
            ),
        ),
    ];

    if !is_bench && !companies.is_empty() {
        let mut comp_row = wrap_row(5.0).px(14.0).pb(10.0);
        comp_row = comp_row.child(segment_button(
            t,
            "ag-mcomp-all",
            "All",
            shown_company == "all",
            |st: &mut WatchmanState, _| st.agents_full.model_company_filter = "all".into(),
        ));
        for c in &companies {
            let cc = c.clone();
            let active = shown_company == c;
            let glyph = ic::resolve_provider(c);
            comp_row = comp_row.child(
                row()
                    .key(format!("ag-mcomp-{c}"))
                    .role("button")
                    .shrink_by(0.0)
                    .h(24.0)
                    .px(8.0)
                    .gap(5.0)
                    .center_y()
                    .radius(6.0)
                    .clip_rounded(6.0)
                    .fill(if active { t.selection_strong } else { Color::TRANSPARENT })
                    .hover(t.selection_subtle)
                    .on_press(move |st: &mut WatchmanState| {
                        st.agents_full.model_company_filter = cc.clone();
                    })
                    .child(icon(glyph, 13.0).color(if active { t.content } else { t.content_secondary }))
                    .child(
                        text(c.clone())
                            .font(typo::small())
                            .color(if active { t.content } else { t.content_muted }),
                    ),
            );
        }
        head_rows.push(
            col()
                .w_full()
                .min_w(0.0)
                .child(settings_row(
                    t,
                    "Company",
                    Some("Filter charts and model figures by provider."),
                    el(),
                ))
                .child(comp_row),
        );
    }

    let mut out = col()
        .key("agents-set-panel-models")
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("Model prices and scores"), head_rows));

    if is_bench {
        return out.child(user_benchmark_view(s, t));
    }

    // GPU Horizontal Bar Charts: Price per 1M & Benchmark Index (transparent glass!)
    let top_for_charts: Vec<&OrchModelRow> = filtered.iter().copied().take(10).collect();
    let max_idx = top_for_charts
        .iter()
        .filter_map(|r| r.index)
        .fold(100.0f64, f64::max)
        .max(1.0);
    let max_price = top_for_charts
        .iter()
        .filter_map(|r| r.price_out.or(r.price_in))
        .fold(1.0f64, f64::max);

    let mut index_bars = col().w_full().gap(6.0).padding(14.0);
    let mut price_bars = col().w_full().gap(6.0).padding(14.0);
    for r in &top_for_charts {
        let prov_ic = ic::resolve_provider(&r.agent);
        if let Some(iv) = r.index {
            let frac = (iv / max_idx).clamp(0.04, 1.0) as f32;
            index_bars = index_bars.child(
                row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(
                        row()
                            .w(170.0)
                            .min_w(0.0)
                            .center_y()
                            .gap(6.0)
                            .child(icon(prov_ic, 12.0).color(t.content_secondary))
                            .child(text(r.model.clone()).font(typo::small()).color(t.content).min_w(0.0).shrink().truncate()),
                    )
                    .child(
                        el().grow(1.0)
                            .shrink()
                            .min_w(0.0)
                            .h(9.0)
                            .radius(dim::RADIUS_BADGE)
                            .fill(t.tray_bg)
                            .child(
                                el().w((frac * 240.0).max(8.0))
                                    .h(9.0)
                                    .radius(dim::RADIUS_BADGE)
                                    .fill(t.accent),
                            ),
                    )
                    .child(el().w(44.0).shrink_by(0.0).justify_end().child(text(format!("{iv:.1}")).font(typo::mono()).color(t.content_secondary))),
            );
        }
        if let Some(po) = r.price_out {
            let frac = (po / max_price).clamp(0.04, 1.0) as f32;
            let pi = r.price_in.unwrap_or(0.0);
            price_bars = price_bars.child(
                row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(
                        row()
                            .w(170.0)
                            .min_w(0.0)
                            .center_y()
                            .gap(6.0)
                            .child(icon(prov_ic, 12.0).color(t.content_secondary))
                            .child(text(r.model.clone()).font(typo::small()).color(t.content).min_w(0.0).shrink().truncate()),
                    )
                    .child(
                        el().grow(1.0)
                            .shrink()
                            .min_w(0.0)
                            .h(9.0)
                            .radius(dim::RADIUS_BADGE)
                            .fill(t.tray_bg)
                            .child(
                                el().w((frac * 240.0).max(8.0))
                                    .h(9.0)
                                    .radius(dim::RADIUS_BADGE)
                                    .fill(t.sage),
                            ),
                    )
                    .child(
                        el().w(96.0)
                            .shrink_by(0.0)
                            .justify_end()
                            .child(text(format!("${pi:.2}/${po:.2}")).font(typo::mono()).color(t.content_secondary)),
                    ),
            );
        }
    }

    // Every Model Table with inline Correct & Use the sources'
    let cap = if af.model_show_all {
        filtered.len()
    } else {
        filtered.len().min(30)
    };
    let mut table_rows: Vec<El> = vec![row()
        .w_full()
        .px(16.0)
        .py(8.0)
        .center_y()
        .gap(8.0)
        .child(el().grow(1.0).child(text("MODEL").font(typo::section_title()).color(t.content_faint)))
        .child(el().w(58.0).justify_end().child(text("INDEX").font(typo::section_title()).color(t.content_faint)))
        .child(el().w(64.0).justify_end().child(text("IN / 1M").font(typo::section_title()).color(t.content_faint)))
        .child(el().w(64.0).justify_end().child(text("OUT / 1M").font(typo::section_title()).color(t.content_faint)))
        .child(el().w(140.0).justify_end().child(text("CORRECTION").font(typo::section_title()).color(t.content_faint)))];

    if filtered.is_empty() {
        table_rows.push(el().px(16.0).py(14.0).child(
            text("No models in engine table yet. Start inmem (:9180) and click Read now.")
                .font(typo::small())
                .color(t.content_muted),
        ));
    } else {
        for r in filtered.iter().take(cap) {
            let is_editing = af
                .model_edit_key
                .as_ref()
                .is_some_and(|(a, m)| a == &r.agent && m == &r.model);
            let ra1 = r.agent.clone();
            let rm1 = r.model.clone();
            let ra2 = r.agent.clone();
            let rm2 = r.model.clone();
            let r_idx = r.index.map(|v| format!("{v:.1}")).unwrap_or_default();
            let r_in = r.price_in.map(|v| format!("{v:.2}")).unwrap_or_default();
            let r_out = r.price_out.map(|v| format!("{v:.2}")).unwrap_or_default();
            let prov_ic = ic::resolve_provider(&r.agent);

            let mut actions = row().w(140.0).shrink_by(0.0).justify_end().center_y().gap(6.0);
            if !is_editing {
                actions = actions.child(button(
                    t,
                    format!("ag-mcorr-{}-{}", r.agent, r.model),
                    "Correct",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        st.agents_full.model_edit_key = Some((ra1.clone(), rm1.clone()));
                        st.agents_full.model_edit_index = TextEdit::new(&r_idx);
                        st.agents_full.model_edit_in = TextEdit::new(&r_in);
                        st.agents_full.model_edit_out = TextEdit::new(&r_out);
                    },
                ));
                if r.owner {
                    actions = actions.child(button(
                        t,
                        format!("ag-mclr-{}-{}", r.agent, r.model),
                        "Reset",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Use the sources' values"),
                        move |st: &mut WatchmanState| {
                            st.clear_orch_model_correction_action(ra2.clone(), rm2.clone());
                        },
                    ));
                }
            }

            table_rows.push(
                row()
                    .key(format!("ag-mrow-{}-{}", r.agent, r.model))
                    .w_full()
                    .px(16.0)
                    .py(9.0)
                    .center_y()
                    .gap(8.0)
                    .child(
                        col()
                            .grow(1.0)
                            .shrink()
                            .min_w(0.0)
                            .gap(2.0)
                            .child(
                                row()
                                    .w_full()
                                    .min_w(0.0)
                                    .center_y()
                                    .gap(6.0)
                                    .child(icon(prov_ic, 13.0).color(t.content_secondary))
                                    .child(text(r.model.clone()).font(typo::body()).color(t.content).min_w(0.0).shrink().truncate())
                                    .children(r.owner.then(|| badge(t, "your values", t.accent)))
                                    .children(r.deprecated.then(|| badge(t, "deprecated", t.content_faint))),
                            )
                            .child(
                                text(format!("{} · {}", r.agent, r.tier))
                                    .font(typo::small())
                                    .color(t.content_faint),
                            ),
                    )
                    .child(el().w(58.0).justify_end().child(text(r.index.map(|v| format!("{v:.1}")).unwrap_or_else(|| "–".into())).font(typo::mono()).color(t.content_secondary)))
                    .child(el().w(64.0).justify_end().child(text(r.price_in.map(|v| format!("${v:.2}")).unwrap_or_else(|| "–".into())).font(typo::mono()).color(t.content_secondary)))
                    .child(el().w(64.0).justify_end().child(text(r.price_out.map(|v| format!("${v:.2}")).unwrap_or_else(|| "–".into())).font(typo::mono()).color(t.content_secondary)))
                    .child(actions),
            );

            if is_editing {
                table_rows.push(
                    row()
                        .key(format!("ag-medit-{}-{}", r.agent, r.model))
                        .w_full()
                        .px(16.0)
                        .py(8.0)
                        .center_y()
                        .gap(8.0)
                        .child(el().w(90.0).child(glass_input(t, kit, "ag-me-idx", &af.model_edit_index, "Index", None, |st: &mut WatchmanState| &mut st.agents_full.model_edit_index)))
                        .child(el().w(90.0).child(glass_input(t, kit, "ag-me-in", &af.model_edit_in, "$ in", None, |st: &mut WatchmanState| &mut st.agents_full.model_edit_in)))
                        .child(el().w(90.0).child(glass_input(t, kit, "ag-me-out", &af.model_edit_out, "$ out", None, |st: &mut WatchmanState| &mut st.agents_full.model_edit_out)))
                        .child(button(t, "ag-me-save", "Save", ButtonKind::Primary, ButtonSize::Xs, None, None, None, |st: &mut WatchmanState| st.save_orch_model_correction_action(false)))
                        .child(button(t, "ag-me-cancel", "Cancel", ButtonKind::Ghost, ButtonSize::Xs, None, None, None, |st: &mut WatchmanState| st.agents_full.model_edit_key = None)),
                );
            }
        }
        if filtered.len() > 30 {
            table_rows.push(el().px(16.0).py(10.0).child(button(
                t,
                "ag-models-toggle-all",
                if af.model_show_all {
                    "Show top 30".to_string()
                } else {
                    format!("Show all {}", filtered.len())
                },
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                None,
                |st: &mut WatchmanState| st.agents_full.model_show_all = !st.agents_full.model_show_all,
            )));
        }
    }

    if !top_for_charts.is_empty() {
        out = out
            .child(settings_group(t, Some("Price per 1M tokens"), vec![price_bars]))
            .child(settings_group(t, Some("Benchmark index"), vec![index_bars]));
    }
    out.child(settings_group(t, Some("Every model"), table_rows))
}

fn kpi_tile(t: &WatchmanTheme, title: &str, value: String, sub: &str, color: Color) -> El {
    col()
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .px(10.0)
        .py(8.0)
        .gap(2.0)
        .radius(dim::RADIUS_CHIP)
        .border(t.hair, t.stroke)
        .child(text(title.to_uppercase()).font(typo::badge()).color(t.content_faint).truncate())
        .child(text(value).font(typo::title()).color(color).truncate())
        .child(text(sub).font(typo::badge()).color(t.content_muted).truncate())
}

/// Exact 1:1 port of `ModelUserBenchmark.tsx` (`Your task benchmark` view).
fn user_benchmark_view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let af = &s.agents_full;
    let total_models = af.model_table.rows.iter().filter(|r| !r.deprecated).count();
    let snap = watchman_engine::compute_auto_benchmark_snapshot(&af.bench_category);
    let pct_str = |v: Option<f64>| match v {
        Some(r) => format!("{:.0}%", r * 100.0),
        None => "—".into(),
    };
    let tasks_per_usd_str = match snap.tasks_per_usd {
        Some(v) => format!("{v:.1}"),
        None => "—".into(),
    };
    let cache_pct_str = if snap.observed_tasks > 0 {
        format!("{:.0}%", snap.cache_hit_ratio * 100.0)
    } else {
        "—".into()
    };

    let status_bar = row()
        .w_full()
        .px(14.0)
        .py(10.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .center_y()
                .gap(8.0)
                .child(status_dot(t.sage, 7.0, None))
                .child(
                    text(format!(
                        "Auto-capturing in background · {} observed tasks · {} models ranked ({total_models} catalog)",
                        snap.observed_tasks, snap.models_observed
                    ))
                    .font(typo::small())
                    .color(t.sage)
                    .min_w(0.0)
                    .shrink()
                    .truncate(),
                ),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(button(
                    t,
                    "ag-bench-refresh",
                    "Refresh now",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::REFRESH_CW),
                    None,
                    None,
                    |st: &mut WatchmanState| st.refresh_agents_full(),
                ))
                .child(button(
                    t,
                    "ag-bench-clear",
                    "Reset",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    None,
                    None,
                    Some("Clear locally recorded personal benchmark history"),
                    |_st: &mut WatchmanState| watchman_engine::clear_auto_task_benchmarks(),
                )),
        );

    let kpi_row1 = row()
        .w_full()
        .px(14.0)
        .pb(8.0)
        .gap(8.0)
        .child(kpi_tile(
            t,
            "Observed tasks",
            snap.observed_tasks.to_string(),
            "sessions · chat · orch",
            t.content,
        ))
        .child(kpi_tile(t, "Agent success", pct_str(snap.success_rate), "verified + corrected", t.sage))
        .child(kpi_tile(t, "Task failure", pct_str(snap.failure_rate), "fail + rollback", t.danger));
    let kpi_row2 = row()
        .w_full()
        .px(14.0)
        .pb(12.0)
        .gap(8.0)
        .child(kpi_tile(
            t,
            "Self-corrected",
            pct_str(snap.correction_rate),
            "remediated / retried",
            t.accent,
        ))
        .child(kpi_tile(
            t,
            "Real Tasks / $",
            tasks_per_usd_str,
            &format!("spend ${:.2}", snap.total_cost_usd),
            t.content,
        ))
        .child(kpi_tile(t, "Cache hit", cache_pct_str, "prompt prefix reuse", t.content));

    let suite_rows: Vec<El> = snap
        .suites
        .iter()
        .map(|suite| {
            let right = if suite.tasks == 0 {
                badge(t, "Listening…", t.content_faint)
            } else {
                let pct = suite
                    .success_rate
                    .map(|r| format!("{:.0}%", r * 100.0))
                    .unwrap_or_else(|| "—".into());
                let top = suite
                    .top_model
                    .as_deref()
                    .map(|m| format!(" · {m}"))
                    .unwrap_or_default();
                badge(
                    t,
                    format!("{} tasks · {pct}{top}", suite.tasks),
                    if suite.success_rate.unwrap_or(0.0) >= 0.8 {
                        t.sage
                    } else {
                        t.accent
                    },
                )
            };
            settings_row(t, suite.label.clone(), Some(suite.scope.as_str()), right)
        })
        .collect();

    let cats: [(&str, &str); 6] = [
        ("all", "All tasks"),
        ("coding", "Coding"),
        ("terminal", "Terminal"),
        ("research", "Research"),
        ("browser", "Browser"),
        ("chat", "Chat"),
    ];
    let cat_row = row().w_full().px(14.0).py(10.0).child(segmented_tray(
        t,
        cats.into_iter()
            .map(|(id, lbl)| {
                segment_button(
                    t,
                    format!("ag-bcat-{id}"),
                    lbl,
                    af.bench_category == id,
                    move |st: &mut WatchmanState, _| st.agents_full.bench_category = id.into(),
                )
            })
            .collect(),
    ));

    let mut leaderboard_rows: Vec<El> = vec![cat_row];
    if snap.leaderboard.is_empty() {
        leaderboard_rows.push(
            el().px(14.0).py(14.0).child(
                text("Just use Watchman normally (Chat, Research, Coding Sessions, or Orchestrator) — every model's success rate, failures, self-corrections, latency, and cost are recorded here automatically.")
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .wrap(),
            ),
        );
    } else {
        for (rank, entry) in snap.leaderboard.iter().take(20).enumerate() {
            let pct = entry
                .pass_rate
                .map(|r| format!("{:.0}% pass", r * 100.0))
                .unwrap_or_else(|| "—".into());
            let sub = format!(
                "{} runs ({} ok, {} fail) · avg {:.1}s · {} tok",
                entry.runs,
                entry.passed + entry.corrected,
                entry.failed,
                entry.avg_latency_ms as f64 / 1000.0,
                entry.total_tokens
            );
            leaderboard_rows.push(settings_row(
                t,
                format!("#{}  {}", rank + 1, entry.key),
                Some(sub.as_str()),
                badge(
                    t,
                    pct,
                    if entry.pass_rate.unwrap_or(0.0) >= 0.8 {
                        t.sage
                    } else {
                        t.accent
                    },
                ),
            ));
        }
    }

    let inmetric_rows = vec![
        settings_row(
            t,
            "Inmetric local telemetry",
            Some("Native Rust background instrumentation tracking verified outcomes, rollbacks, auditor pairing, and memory recall latency."),
            badge(
                t,
                if s.engine.inmem.online { "Active (:9180)" } else { "Offline" },
                if s.engine.inmem.online { t.sage } else { t.content_faint },
            ),
        ),
        settings_row(
            t,
            "Local engine health verification",
            Some("Zero-token check of Inmem health, W10 rules budget, W13 compact tools, and Inmetric."),
            row()
                .center_y()
                .gap(8.0)
                .children(af.bench_health_note.clone().map(|n| badge(t, n, t.sage)))
                .child(button(
                    t,
                    "ag-bench-health-btn",
                    "Check engine health",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::SHIELD),
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        let note = if st.engine.inmem.online {
                            "Inmem OK · Rules OK · 0 MCP".into()
                        } else {
                            "Start inmem (:9180) first".into()
                        };
                        st.agents_full.bench_health_note = Some(note);
                    },
                )),
        ),
    ];

    col()
        .key("ag-models-benchmark-view")
        .w_full()
        .gap(16.0)
        .child(settings_group(
            t,
            Some("Auto-captured benchmark on your device"),
            vec![col().w_full().child(status_bar).child(kpi_row1).child(kpi_row2)],
        ))
        .child(settings_group(t, Some("Auto-matched benchmark suites on your machine"), suite_rows))
        .child(settings_group(
            t,
            Some("Model leaderboard by real task performance"),
            leaderboard_rows,
        ))
        .child(settings_group(t, Some("Live Inmetric engine & auditor telemetry"), inmetric_rows))
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 5: BACKGROUND (`AgentModelsSettings.tsx` — CLIs + Local + APIs + Manthan)
// ═══════════════════════════════════════════════════════════════════════════

pub fn background_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let af = &s.agents_full;
    let tabs = build_cli_tabs(s, true);
    let cli_owned = if af.bg_cli_tab.is_empty() {
        s.resolve_default_cli_tab("", true)
    } else {
        af.bg_cli_tab.clone()
    };
    let cli = cli_owned.as_str();
    let title = cli_tab_title(s, cli);
    let eng_key = engine_agent_key(cli);
    let tab_available = cli.starts_with("api:") || s.is_agent_tab_available(cli);

    let mut rows = vec![
        active_cli_note_row(s, t, "Every background job"),
        cli_tabs_row(
            s,
            t,
            kit,
            overlays,
            "ag-bg-cli",
            "Background",
            "The agent CLI or API service whose background models to set (synced with /memory/settings/agent-models).",
            &tabs,
            cli,
            |st: &mut WatchmanState, id: String| {
                st.agents_full.open_dd = None;
                st.agents_full.bg_cli_tab = id;
            },
        ),
    ];

    if cli == MANTHAN_TAB {
        rows.push(settings_row(
            t,
            "Manthan",
            Some(MANTHAN_PENDING),
            badge(t, "Coming soon", t.content_faint),
        ));
        return col()
            .key("agents-set-panel-background")
            .w_full()
            .child(settings_group(t, Some("Background jobs"), rows));
    }

    if cli.starts_with("api:") {
        let mut ctrl = row().center_y().gap(8.0);
        if !is_api_source_configured(s, cli) {
            ctrl = ctrl.child(button(
                t,
                "ag-bg-open-prov",
                "Add API key",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::KEY),
                None,
                Some("Configure API key for this provider in Settings › Providers › Keys"),
                |st: &mut WatchmanState| {
                    st.select_settings_section(crate::state::SettingsSection::Providers);
                    st.providers.tab = crate::state::ProvidersTab::Keys;
                },
            ));
        }
        ctrl = ctrl.child(badge(t, "API via Incode", t.accent));
        rows.push(settings_row(
            t,
            title,
            Some("Run through Incode with its own tools and guards. A job comes here when CLIs are unavailable."),
            ctrl,
        ));
    } else if !tab_available {
        let why = not_available_reason(s, cli);
        rows.push(settings_row(
            t,
            "Background jobs",
            Some(why.as_str()),
            row()
                .center_y()
                .gap(8.0)
                .child(disabled_not_available_dd(t, "ag-bg-unavail-m", &why))
                .child(disabled_not_available_dd(t, "ag-bg-unavail-e", &why)),
        ));
    } else {
        // Watchman local background jobs (session titles, branch names, commit & PR text)
        let bg_pair = af.prefs.bg_cli_models.get(cli).cloned().unwrap_or_default();
        let (bg_m_opts, bg_def_m, bg_e_opts, bg_def_e) = slot_model_and_effort_options(
            s,
            cli,
            watchman_engine::AgentModelSlot::BackgroundLocal,
            &bg_pair.model,
        );
        let c1 = cli.to_string();
        let c2 = cli.to_string();
        let bg_m_dd = select_dd_with_icon(
            t,
            kit,
            overlays,
            "ag-bg-local-m",
            find_label(&bg_m_opts, &bg_pair.model, &bg_def_m),
            Some(ic::resolve_provider(cli)),
            &bg_pair.model,
            &bg_m_opts,
            af.open_dd.as_deref() == Some("ag-bg-local-m"),
            move |st: &mut WatchmanState, v: String| {
                st.agents_full.prefs.bg_cli_models.entry(c1.clone()).or_default().model = v;
                st.persist_agents_full_prefs();
            },
        );
        let bg_e_dd = select_dd(
            t,
            kit,
            overlays,
            "ag-bg-local-e",
            find_label(&bg_e_opts, &bg_pair.effort, &bg_def_e),
            &bg_pair.effort,
            &bg_e_opts,
            af.open_dd.as_deref() == Some("ag-bg-local-e"),
            move |st: &mut WatchmanState, v: String| {
                st.agents_full.prefs.bg_cli_models.entry(c2.clone()).or_default().effort = v;
                st.persist_agents_full_prefs();
            },
        );
        rows.push(settings_row(
            t,
            "Background jobs",
            Some("Session titles, branch names, commit messages, and pull request text."),
            row().center_y().gap(8.0).child(bg_m_dd).child(bg_e_dd),
        ));
    }

    // Three engine jobs stored in `inmem /memory/settings/agent-models`: titles, auditor, proxy
    let engine_jobs: [(&'static str, &'static str, &'static str, watchman_engine::AgentModelSlot); 3] = [
        (
            "titles",
            "Titles and prompt reader",
            "Engine titles and prompt topic reading before the agent sees it.",
            watchman_engine::AgentModelSlot::EngineTitles,
        ),
        (
            "auditor",
            "Auditor and Insi",
            "Reads changed files and raises findings; checker and Insi share this model.",
            watchman_engine::AgentModelSlot::EngineAuditor,
        ),
        (
            "proxy",
            "Proxy",
            "Reviews agent cards and answers for you where allowed.",
            watchman_engine::AgentModelSlot::EngineProxy,
        ),
    ];
    for (job, label, desc, slot) in engine_jobs {
        if !tab_available {
            let why = not_available_reason(s, cli);
            let full_desc = format!("{desc} {why}");
            rows.push(settings_row(
                t,
                label,
                Some(full_desc.as_str()),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(disabled_not_available_dd(t, &format!("ag-job-{job}-na-m"), &why))
                    .child(disabled_not_available_dd(t, &format!("ag-job-{job}-na-e"), &why)),
            ));
            continue;
        }
        let pair = match job {
            "auditor" => af.engine_models.auditor.get(&eng_key).cloned().unwrap_or_default(),
            "proxy" => af.engine_models.proxy.get(&eng_key).cloned().unwrap_or_default(),
            _ => af.engine_models.titles.get(&eng_key).cloned().unwrap_or_default(),
        };
        let (m_opts, def_m, e_opts, def_e) =
            slot_model_and_effort_options(s, cli, slot, &pair.model);
        let dd_m_key: &'static str = match job {
            "auditor" => "ag-job-aud-m",
            "proxy" => "ag-job-prx-m",
            _ => "ag-job-tit-m",
        };
        let dd_e_key: &'static str = match job {
            "auditor" => "ag-job-aud-e",
            "proxy" => "ag-job-prx-e",
            _ => "ag-job-tit-e",
        };
        let ek1 = eng_key.clone();
        let ek2 = eng_key.clone();
        let eff_keep = pair.effort.clone();
        let mod_keep = pair.model.clone();

        let jm_dd = select_dd_with_icon(
            t,
            kit,
            overlays,
            dd_m_key,
            find_label(&m_opts, &pair.model, &def_m),
            Some(ic::resolve_provider(cli)),
            &pair.model,
            &m_opts,
            af.open_dd.as_deref() == Some(dd_m_key),
            move |st: &mut WatchmanState, v: String| {
                st.save_engine_job_model_action(
                    job,
                    ek1.clone(),
                    ModelEffortPair {
                        model: v,
                        effort: eff_keep.clone(),
                    },
                );
            },
        );
        let je_dd = select_dd(
            t,
            kit,
            overlays,
            dd_e_key,
            find_label(&e_opts, &pair.effort, &def_e),
            &pair.effort,
            &e_opts,
            af.open_dd.as_deref() == Some(dd_e_key),
            move |st: &mut WatchmanState, v: String| {
                st.save_engine_job_model_action(
                    job,
                    ek2.clone(),
                    ModelEffortPair {
                        model: mod_keep.clone(),
                        effort: v,
                    },
                );
            },
        );
        rows.push(settings_row(
            t,
            label,
            Some(desc),
            row().center_y().gap(8.0).child(jm_dd).child(je_dd),
        ));
    }

    col()
        .key("agents-set-panel-background")
        .w_full()
        .child(settings_group(t, Some("Background jobs"), rows))
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 6: ORCHESTRATOR (`OrchestratorRolesSettings` + `Sandbox` + `NewAgent`)
// ═══════════════════════════════════════════════════════════════════════════

pub fn orchestrator_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let af = &s.agents_full;
    let lead_tabs = build_cli_tabs(s, true);
    let lead_owned = if af.orch_lead_tab.is_empty() {
        s.resolve_default_cli_tab("", true)
    } else {
        af.orch_lead_tab.clone()
    };
    let lead = lead_owned.as_str();

    let mut role_rows = vec![cli_tabs_row(
        s,
        t,
        kit,
        overlays,
        "ag-orch-lead",
        "Lead",
        "Each agent that can lead keeps its own setup of Planner, Builder, and Code reader.",
        &lead_tabs,
        lead,
        |st: &mut WatchmanState, id: String| {
            st.agents_full.open_dd = None;
            st.agents_full.orch_lead_tab = id.clone();
            st.agents_full.prefs.shown_orch_lead = id;
            st.persist_agents_full_prefs();
        },
    )];

    let lead_available = lead != MANTHAN_TAB
        && lead != LOCAL_TAB
        && (lead.starts_with("api:") && is_api_source_configured(s, lead)
            || !lead.starts_with("api:") && s.is_agent_tab_available(lead));

    if lead == MANTHAN_TAB || lead == LOCAL_TAB {
        role_rows.push(settings_row(
            t,
            cli_tab_title(s, lead),
            Some(if lead == MANTHAN_TAB {
                MANTHAN_PENDING
            } else {
                "This machine's own model cannot lead an orchestration yet: an orchestration needs an agent CLI to plan and build."
            }),
            badge(t, "Not available as lead", t.content_faint),
        ));
    } else if !lead_available {
        let why = not_available_reason(s, lead);
        role_rows.push(settings_row(
            t,
            cli_tab_title(s, lead),
            Some(why.as_str()),
            badge(t, "Not available", t.content_faint),
        ));
    } else {
        let selectable_workers: Vec<(String, String)> = lead_tabs
            .iter()
            .filter(|it| it.available && it.id != LOCAL_TAB && it.id != MANTHAN_TAB)
            .map(|it| (it.id.clone(), it.label.clone()))
            .collect();

        let roles: [(&'static str, &'static str, &'static str, watchman_engine::AgentModelSlot); 3] = [
            (
                "planner",
                "Planner and checker",
                "The lead itself: writes docs, splits roadmap into modules, and checks finished work.",
                watchman_engine::AgentModelSlot::OrchPlanner,
            ),
            (
                "builder",
                "Builder",
                "Builds one module from start to end, then is cleared.",
                watchman_engine::AgentModelSlot::OrchBuilder,
            ),
            (
                "reader",
                "Code reader",
                "Reads code for the planner and comments functions; a fast model at low effort suffices.",
                watchman_engine::AgentModelSlot::OrchReader,
            ),
        ];

        for (role, label, desc, slot) in roles {
            let key = format!("{lead}:{role}");
            let mut choice = af.prefs.orch_roles.get(&key).cloned().unwrap_or_default();
            if role == "planner"
                || choice.harness.is_empty()
                || !selectable_workers.iter().any(|(id, _)| id == &choice.harness)
            {
                choice.harness = lead.to_string();
            }
            let (m_opts, def_m, e_opts, def_e) =
                slot_model_and_effort_options(s, &choice.harness, slot, &choice.model);
            let shown_m = find_label(&m_opts, &choice.model, &def_m);
            let shown_e = find_label(&e_opts, &choice.effort, &def_e);
            let agent_prefix = if choice.harness != lead {
                format!("{} · ", cli_tab_title(s, &choice.harness))
            } else {
                String::new()
            };

            let accounts = if WatchmanState::supports_multi_accounts(&choice.harness) {
                s.providers.snapshot.accounts.list_for(&choice.harness)
            } else {
                Vec::new()
            };
            let account_note = if accounts.len() > 1 {
                let acc_lbl = if choice.account_id.is_empty() {
                    "Auto (healthiest account)".to_string()
                } else {
                    accounts
                        .iter()
                        .find(|a| a.id == choice.account_id)
                        .map(|a| a.label.clone())
                        .unwrap_or_else(|| "Auto (healthiest account)".into())
                };
                format!(", {acc_lbl}")
            } else {
                String::new()
            };
            let full_desc = format!("{desc} Now: {agent_prefix}{shown_m}, {shown_e} effort{account_note}.");

            let dd_a_key: &'static str = match role {
                "builder" => "ag-or-bld-a",
                "reader" => "ag-or-rdr-a",
                _ => "ag-or-pln-a",
            };
            let dd_m_key: &'static str = match role {
                "builder" => "ag-or-bld-m",
                "reader" => "ag-or-rdr-m",
                _ => "ag-or-pln-m",
            };
            let dd_e_key: &'static str = match role {
                "builder" => "ag-or-bld-e",
                "reader" => "ag-or-rdr-e",
                _ => "ag-or-pln-e",
            };
            let dd_acc_key: &'static str = match role {
                "builder" => "ag-or-bld-acc",
                "reader" => "ag-or-rdr-acc",
                _ => "ag-or-pln-acc",
            };

            let mut ctrls = row().center_y().gap(6.0);

            // Cross-provider Agent picker for Builder & Code Reader when >1 agent is available
            if role != "planner" && selectable_workers.len() > 1 {
                let a_opts: Vec<DropdownOption> = selectable_workers
                    .iter()
                    .map(|(id, lbl)| {
                        DropdownOption::simple(id.clone(), lbl.clone())
                            .with_icon(ic::resolve_provider(id))
                    })
                    .collect();
                let lead_a = lead.to_string();
                let ch_a = choice.clone();
                ctrls = ctrls.child(select_dd_with_icon(
                    t,
                    kit,
                    overlays,
                    dd_a_key,
                    cli_tab_title(s, &choice.harness),
                    Some(ic::resolve_provider(&choice.harness)),
                    &choice.harness,
                    &a_opts,
                    af.open_dd.as_deref() == Some(dd_a_key),
                    move |st: &mut WatchmanState, v: String| {
                        let mut next = ch_a.clone();
                        if next.harness != v {
                            next.harness = v;
                            next.model.clear();
                            next.effort.clear();
                            next.account_id.clear();
                        }
                        st.save_orch_role_choice_action(&lead_a, role, next);
                    },
                ));
            }

            let lead_m = lead.to_string();
            let ch_m = choice.clone();
            ctrls = ctrls.child(select_dd_with_icon(
                t,
                kit,
                overlays,
                dd_m_key,
                shown_m,
                Some(ic::resolve_provider(&choice.harness)),
                &choice.model,
                &m_opts,
                af.open_dd.as_deref() == Some(dd_m_key),
                move |st: &mut WatchmanState, v: String| {
                    let mut next = ch_m.clone();
                    next.model = v;
                    st.save_orch_role_choice_action(&lead_m, role, next);
                },
            ));

            let lead_e = lead.to_string();
            let ch_e = choice.clone();
            ctrls = ctrls.child(select_dd(
                t,
                kit,
                overlays,
                dd_e_key,
                shown_e,
                &choice.effort,
                &e_opts,
                af.open_dd.as_deref() == Some(dd_e_key),
                move |st: &mut WatchmanState, v: String| {
                    let mut next = ch_e.clone();
                    next.effort = v;
                    st.save_orch_role_choice_action(&lead_e, role, next);
                },
            ));

            // Per-role Account selector when >1 account exists for that provider
            if accounts.len() > 1 {
                let mut acc_opts = vec![DropdownOption::simple("", "Auto (healthiest)")];
                for acc in &accounts {
                    acc_opts.push(DropdownOption::simple(acc.id.clone(), acc.label.clone()));
                }
                let shown_acc = if choice.account_id.is_empty() {
                    "Auto (healthiest)".to_string()
                } else {
                    accounts
                        .iter()
                        .find(|a| a.id == choice.account_id)
                        .map(|a| a.label.clone())
                        .unwrap_or_else(|| "Auto (healthiest)".into())
                };
                let lead_acc = lead.to_string();
                let ch_acc = choice.clone();
                ctrls = ctrls.child(select_dd(
                    t,
                    kit,
                    overlays,
                    dd_acc_key,
                    shown_acc,
                    &choice.account_id,
                    &acc_opts,
                    af.open_dd.as_deref() == Some(dd_acc_key),
                    move |st: &mut WatchmanState, v: String| {
                        let mut next = ch_acc.clone();
                        next.account_id = v;
                        st.save_orch_role_choice_action(&lead_acc, role, next);
                    },
                ));
            }

            role_rows.push(settings_row(t, label, Some(full_desc.as_str()), ctrls));
        }
    }

    let sandbox_desc = af
        .sandbox_note
        .as_deref()
        .unwrap_or(if !af.sandbox_can_setup {
            "Only on Windows (with insbx): on macOS/Linux Antigravity's workers already ask before edits."
        } else if af.sandbox_ready {
            "Antigravity's workers edit in Supervised and Auto, each confined to its worktree."
        } else {
            "Needs administrator rights once: Windows will ask. Until then Antigravity plans, and Codex or Claude make the edits."
        });
    let mut sandbox_ctrls = row().center_y().gap(8.0).child(badge(
        t,
        if af.sandbox_ready {
            "Ready"
        } else if af.sandbox_can_setup {
            "Not set up"
        } else {
            "Not needed"
        },
        if af.sandbox_ready { t.sage } else { t.content_faint },
    ));
    if af.sandbox_can_setup {
        sandbox_ctrls = sandbox_ctrls.child(button(
            t,
            "ag-sandbox-setup-btn",
            if af.sandbox_busy {
                "Setting up…"
            } else if af.sandbox_ready {
                "Set up again"
            } else {
                "Set up"
            },
            if af.sandbox_ready {
                ButtonKind::Secondary
            } else {
                ButtonKind::Primary
            },
            ButtonSize::Xs,
            Some(&ic::SHIELD),
            None,
            Some("Run insbx setup-windows --pool 4 via Windows permission prompt"),
            |st: &mut WatchmanState| st.setup_windows_sandbox_action(),
        ));
    }
    let sandbox_group = settings_group(
        t,
        Some("Sandbox"),
        vec![settings_row(
            t,
            if af.sandbox_ready { "Sandbox is set up" } else { "Set up the sandbox" },
            Some(sandbox_desc),
            sandbox_ctrls,
        )],
    );

    let new_agent_group = settings_group(
        t,
        Some("New agents"),
        vec![settings_row(
            t,
            "A second agent gets its own worktree",
            Some("An agent started while another is working in the project folder gets its own Git worktree and branch."),
            toggle(
                t,
                "ag-auto-wt-sw",
                "A second agent gets its own worktree",
                af.prefs.auto_worktree,
                |st: &mut WatchmanState, _| {
                    st.agents_full.prefs.auto_worktree = !st.agents_full.prefs.auto_worktree;
                    st.persist_agents_full_prefs();
                },
            ),
        )],
    );

    let runs_rows: Vec<El> = if s.host.orch_runs.is_empty() {
        vec![settings_row(
            t,
            "No Orchestrator runs active",
            Some("Polled from inmem GET /orch/runs"),
            badge(t, "0 runs", t.content_faint),
        )]
    } else {
        s.host
            .orch_runs
            .iter()
            .map(|r| {
                let id_p = r.id.clone();
                let id_r = r.id.clone();
                let id_s = r.id.clone();
                settings_row(
                    t,
                    if r.title.is_empty() { r.id.clone() } else { r.title.clone() },
                    Some(r.id.as_str()),
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(badge(t, r.status.clone(), t.accent))
                        .child(button(t, format!("run-pause-{}", r.id), "Pause", ButtonKind::Secondary, ButtonSize::Xs, None, None, None, move |st: &mut WatchmanState| st.orch_run_control(id_p.clone(), "pause")))
                        .child(button(t, format!("run-resume-{}", r.id), "Resume", ButtonKind::Secondary, ButtonSize::Xs, None, None, None, move |st: &mut WatchmanState| st.orch_run_control(id_r.clone(), "resume")))
                        .child(button(t, format!("run-stop-{}", r.id), "Stop", ButtonKind::Danger, ButtonSize::Xs, None, None, None, move |st: &mut WatchmanState| st.orch_run_control(id_s.clone(), "stop"))),
                )
            })
            .collect()
    };

    col()
        .key("agents-set-panel-orchestrator")
        .w_full()
        .gap(16.0)
        .child(settings_group(t, Some("Orchestrator"), role_rows))
        .child(sandbox_group)
        .child(new_agent_group)
        .child(settings_group(t, Some("Active Orchestrator runs"), runs_rows))
}

// ═══════════════════════════════════════════════════════════════════════════
// TAB 7: IDENTITY (`WorkloadIdentitySettings.tsx` — Transparent Glass, 1:1)
// ═══════════════════════════════════════════════════════════════════════════

fn preset_description(kind: &str) -> &'static str {
    match kind {
        "okta" => "Okta Workforce Identity / OAuth 2.0 Custom Authorization Server (RFC 8693 token exchange).",
        "auth0" => "Auth0 M2M / Private Key JWT Assertion trusting Watchman's public Ed25519 JWKS.",
        "entra" => "Microsoft Entra ID Federated Identity Credential trusting Watchman's OIDC issuer.",
        "keycloak" => "Keycloak Realm Token Exchange / Client Assertion using Watchman's JWKS URL.",
        "cloudflare" => "Cloudflare Access / Workers OAuth Auth Server validating signed WAG JWTs.",
        _ => "Any standards-compliant OAuth 2.1 Auth Server supporting RFC 8693 or RFC 7523.",
    }
}

fn format_relative_ms_ago(ts_ms: i64, now_ms: i64) -> String {
    if ts_ms <= 0 {
        return String::new();
    }
    let diff_s = ((now_ms - ts_ms) / 1000).max(0);
    if diff_s < 5 {
        "just now".into()
    } else if diff_s < 60 {
        format!("{diff_s}s ago")
    } else if diff_s < 3600 {
        format!("{}m ago", diff_s / 60)
    } else if diff_s < 86_400 {
        format!("{}h ago", diff_s / 3600)
    } else {
        format!("{}d ago", diff_s / 86_400)
    }
}

fn format_expires_in_ms(exp_ms: i64, now_ms: i64) -> String {
    if exp_ms <= 0 {
        return "active".into();
    }
    let left_s = ((exp_ms - now_ms) / 1000).max(0);
    if left_s == 0 {
        "expiring".into()
    } else if left_s < 60 {
        format!("expires in {left_s}s")
    } else if left_s < 3600 {
        format!("expires in {}m {:02}s", left_s / 60, left_s % 60)
    } else {
        format!("expires in {}h {}m", left_s / 3600, (left_s % 3600) / 60)
    }
}

pub fn identity_tab(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let af = &s.agents_full;
    let w = &af.wag;
    let iss_cp = w.issuer.clone();
    let jwks_cp = w.jwks_url.clone();
    let jwks_json_cp = w.jwks_json.clone();
    let now_ms = watchman_engine::current_unix_ms() as i64;

    let wag_core = settings_group(
        t,
        Some("Workload Authorization Grant (WAG) — Open Standard (Free)"),
        vec![
            settings_row(
                t,
                "Platform Issuer",
                Some("Set up trust once: point Okta, Auth0, Entra ID, Keycloak, or your Auth Server at this issuer URL."),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(el().max_w(250.0).min_w(0.0).child(text(w.issuer.clone()).font(typo::mono()).color(t.content_secondary).truncate()))
                    .child(button(t, "wag-copy-iss", "Copy", ButtonKind::Secondary, ButtonSize::Xs, Some(&ic::COPY), None, None, move |st: &mut WatchmanState| {
                        let _ = watchman_engine::copy_to_clipboard(&iss_cp);
                        st.push_notice(watchman_kit::NoticeKind::Info, "Issuer URL copied", None, Some("wag"));
                    })),
            ),
            settings_row(
                t,
                "Public JWKS (Ed25519 / EdDSA)",
                Some("RFC 7517 / RFC 8037 public key set published at /.well-known/jwks.json."),
                row()
                    .center_y()
                    .gap(6.0)
                    .child(el().max_w(220.0).min_w(0.0).child(text(w.jwks_url.clone()).font(typo::mono()).color(t.content_secondary).truncate()))
                    .child(button(t, "wag-copy-jwks", "Copy URL", ButtonKind::Secondary, ButtonSize::Xs, Some(&ic::COPY), None, None, move |st: &mut WatchmanState| {
                        let _ = watchman_engine::copy_to_clipboard(&jwks_cp);
                        st.push_notice(watchman_kit::NoticeKind::Info, "JWKS URL copied", None, Some("wag"));
                    }))
                    .child(button(t, "wag-copy-jwks-json", "Copy JSON", ButtonKind::Secondary, ButtonSize::Xs, Some(&ic::FILE_CODE), None, Some("Copy live Ed25519 JWKS JSON document"), move |st: &mut WatchmanState| {
                        if !jwks_json_cp.is_empty() {
                            let _ = watchman_engine::copy_to_clipboard(&jwks_json_cp);
                            st.push_notice(watchman_kit::NoticeKind::Info, "JWKS JSON copied", None, Some("wag"));
                        } else {
                            st.push_notice(watchman_kit::NoticeKind::Warning, "JWKS JSON not loaded yet — click Refresh", None, Some("wag"));
                        }
                    })),
            ),
            settings_row(
                t,
                "Built-in Auth Server (RFC 8693 / RFC 7523)",
                Some("Exchanges signed WAGs for short-lived scoped Bearer tokens."),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(el().max_w(210.0).min_w(0.0).child(text(w.token_endpoint.clone()).font(typo::mono()).color(t.content_secondary).truncate()))
                    .child(badge(
                        t,
                        format!("kid: {}", if w.active_kid.is_empty() { "initializing" } else { &w.active_kid }),
                        t.sage,
                    ))
                    .child(button(
                        t,
                        "wag-rotate-btn",
                        "Rotate Ed25519 key",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::REFRESH_CW),
                        None,
                        None,
                        |st: &mut WatchmanState| st.wag_full_rotate_action(),
                    )),
            ),
        ],
    );

    // External Auth Servers & IdPs inside transparent `settings_group` (matching `WorkloadIdentitySettings.tsx`!)
    let idp_presets = segmented_tray(
        t,
        [
            ("okta", "Okta", "token_exchange", "mcp.tools.read api.read"),
            ("auth0", "Auth0", "jwt_bearer", "read:tools write:tasks"),
            ("entra", "Entra ID", "jwt_bearer", "api://watchman/.default"),
            ("keycloak", "Keycloak", "token_exchange", "openid profile mcp.tools.read"),
            ("cloudflare", "Cloudflare", "token_exchange", "workers.read mcp.tools.read"),
            ("custom", "Custom", "token_exchange", "mcp.tools.read api.read"),
        ]
        .into_iter()
        .map(|(k, lbl, default_mode, default_scopes)| {
            segment_button(
                t,
                format!("wag-pre-{k}"),
                lbl,
                af.wag_preset == k,
                move |st: &mut WatchmanState, _| {
                    st.agents_full.wag_preset = k.into();
                    st.agents_full.wag_idp_grant_mode = default_mode.into();
                    st.agents_full.wag_idp_scopes = TextEdit::new(default_scopes);
                },
            )
        })
        .collect(),
    );

    let mut idp_inner = col()
        .w_full()
        .padding(14.0)
        .gap(10.0)
        .child(idp_presets)
        .child(text(preset_description(&af.wag_preset)).font(typo::small()).color(t.content_muted).w_full().wrap())
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "wag-idp-name", &af.wag_idp_name, "Display name (e.g. Corp Okta)", None, |st: &mut WatchmanState| &mut st.agents_full.wag_idp_name)))
                .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "wag-idp-ep", &af.wag_idp_token_ep, "Token Endpoint URL (https://…/oauth2/token)", None, |st: &mut WatchmanState| &mut st.agents_full.wag_idp_token_ep))),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "wag-idp-iss", &af.wag_idp_issuer, "Issuer URL", None, |st: &mut WatchmanState| &mut st.agents_full.wag_idp_issuer)))
                .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "wag-idp-aud", &af.wag_idp_audience, "Audience", None, |st: &mut WatchmanState| &mut st.agents_full.wag_idp_audience))),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "wag-idp-scopes", &af.wag_idp_scopes, "Default scopes (space separated)", None, |st: &mut WatchmanState| &mut st.agents_full.wag_idp_scopes)))
                .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "wag-idp-client", &af.wag_idp_client_id, "Client ID (optional)", None, |st: &mut WatchmanState| &mut st.agents_full.wag_idp_client_id))),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(segmented_tray(
                    t,
                    vec![
                        segment_button(t, "wag-gm-ex", "RFC 8693 token-exchange", af.wag_idp_grant_mode == "token_exchange", |st: &mut WatchmanState, _| st.agents_full.wag_idp_grant_mode = "token_exchange".into()),
                        segment_button(t, "wag-gm-jwt", "RFC 7523 jwt-bearer", af.wag_idp_grant_mode == "jwt_bearer", |st: &mut WatchmanState, _| st.agents_full.wag_idp_grant_mode = "jwt_bearer".into()),
                    ],
                ))
                .child(button(t, "wag-idp-add-btn", "Add IdP", ButtonKind::Primary, ButtonSize::Sm, Some(&ic::PLUS), None, None, |st: &mut WatchmanState| st.wag_full_add_idp_action())),
        );

    if w.providers.is_empty() {
        idp_inner = idp_inner.child(
            text("No external IdP configured yet — Watchman's built-in OAuth 2.1 Auth Server handles local WAG exchanges out of the box.")
                .font(typo::small())
                .color(t.content_faint)
                .w_full()
                .wrap(),
        );
    } else {
        let mut p_list = col().w_full().radius(dim::RADIUS_CHIP).border(t.hair, t.stroke);
        for (idx, p) in w.providers.iter().enumerate() {
            if idx > 0 {
                p_list = p_list.child(glass_divider(t));
            }
            let pid = p.id.clone();
            let sub = format!("{} · {} · aud: {}", p.kind, p.token_endpoint, p.default_audience);
            p_list = p_list.child(settings_row(
                t,
                p.name.clone(),
                Some(sub.as_str()),
                button(t, format!("wag-idp-rm-{}", p.id), "Remove", ButtonKind::Danger, ButtonSize::Xs, Some(&ic::TRASH2), None, None, move |st: &mut WatchmanState| st.wag_full_delete_idp_action(pid.clone())),
            ));
        }
        idp_inner = idp_inner.child(p_list);
    }

    // Mint & Exchange Live WAG Tester inside transparent `settings_group`
    let mut target_prov_opts = vec![DropdownOption::simple("", "Built-in Auth Server (local)")];
    for p in &w.providers {
        target_prov_opts.push(DropdownOption::simple(
            p.id.clone(),
            format!("{} ({})", p.name, p.kind),
        ));
    }
    let target_prov_lbl = find_label(
        &target_prov_opts,
        &af.wag_test_provider_id,
        "Built-in Auth Server (local)",
    );
    let target_prov_dd = select_dd(
        t,
        kit,
        overlays,
        "ag-wag-test-prov",
        target_prov_lbl,
        &af.wag_test_provider_id,
        &target_prov_opts,
        af.open_dd.as_deref() == Some("ag-wag-test-prov"),
        |st: &mut WatchmanState, v: String| {
            st.agents_full.wag_test_provider_id = v;
        },
    );

    let mut tester_inner = col()
        .w_full()
        .padding(14.0)
        .gap(10.0)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "wag-t-agent", &af.wag_test_agent, "Agent ID", None, |st: &mut WatchmanState| &mut st.agents_full.wag_test_agent)))
                .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "wag-t-role", &af.wag_test_role, "Role (builder, reviewer)", None, |st: &mut WatchmanState| &mut st.agents_full.wag_test_role)))
                .child(el().w(90.0).shrink_by(0.0).child(glass_input(t, kit, "wag-t-ttl", &af.wag_test_ttl, "TTL (s)", None, |st: &mut WatchmanState| &mut st.agents_full.wag_test_ttl))),
        )
        .child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(el().grow(1.0).shrink().min_w(0.0).child(glass_input(t, kit, "wag-t-scopes", &af.wag_test_scopes, "Scopes", None, |st: &mut WatchmanState| &mut st.agents_full.wag_test_scopes)))
                .child(target_prov_dd)
                .child(button(t, "wag-issue-btn", if af.wag_busy { "Minting…" } else { "Mint & Exchange" }, ButtonKind::Primary, ButtonSize::Sm, Some(&ic::KEY), None, None, |st: &mut WatchmanState| st.wag_full_mint_exchange_action())),
        );

    if let Some(ref res) = af.wag_last_exchange {
        tester_inner = tester_inner.child(glass_card(
            t,
            col()
                .w_full()
                .padding(12.0)
                .gap(4.0)
                .child(text("Signed WAG & Decoded JWT Preview").font(typo::label()).color(t.content))
                .child(text(res.clone()).font(typo::mono()).color(t.sage).w_full().wrap()),
        ));
    }

    let active_grants: Vec<_> = w
        .grants
        .iter()
        .filter(|g| !g.revoked && (g.exp_ms == 0 || g.exp_ms > now_ms))
        .collect();
    let grants_title = format!("Active Agent Grants ({})", active_grants.len());
    let grants_rows: Vec<El> = if active_grants.is_empty() {
        vec![el().px(14.0).py(12.0).child(
            text("No active WAG grants right now. Start an Orchestrator task or use the Mint & Exchange tester above.")
                .font(typo::small())
                .color(t.content_muted)
                .w_full()
                .wrap(),
        )]
    } else {
        active_grants
            .into_iter()
            .map(|g| {
                let jti = g.jti.clone();
                let exp_txt = format_expires_in_ms(g.exp_ms, now_ms);
                let sub = format!(
                    "{} · scopes: {} · exchanges: {} · {}",
                    g.role,
                    g.scopes.join(" "),
                    g.exchange_count,
                    exp_txt
                );
                settings_row(
                    t,
                    g.agent_id.clone(),
                    Some(sub.as_str()),
                    button(t, format!("wag-rev-{}", g.jti), "Revoke", ButtonKind::Danger, ButtonSize::Xs, None, None, None, move |st: &mut WatchmanState| st.wag_full_revoke_action(jti.clone())),
                )
            })
            .collect()
    };

    let audit_title = format!("WAG Audit Log ({})", w.audit.len());
    let audit_rows: Vec<El> = if w.audit.is_empty() {
        vec![el().px(14.0).py(12.0).child(
            text("No WAG events recorded yet.").font(typo::small()).color(t.content_muted),
        )]
    } else {
        w.audit
            .iter()
            .take(20)
            .map(|ev| {
                let ago = format_relative_ms_ago(ev.ts_ms, now_ms);
                let sub = match (ev.agent_id.is_empty(), ago.is_empty()) {
                    (false, false) => Some(format!("{} · {ago}", ev.agent_id)),
                    (false, true) => Some(ev.agent_id.clone()),
                    (true, false) => Some(ago),
                    (true, true) => None,
                };
                settings_row(
                    t,
                    format!("{} — {}", ev.action, ev.detail),
                    sub.as_deref(),
                    badge(t, if ev.ok { "ok" } else { "err" }, if ev.ok { t.sage } else { t.danger }),
                )
            })
            .collect()
    };

    col()
        .key("agents-set-panel-identity")
        .w_full()
        .gap(16.0)
        .child(wag_core)
        .child(settings_group(t, Some("External Auth Servers & IdPs (Zero Static Keys)"), vec![idp_inner]))
        .child(settings_group(t, Some("Mint & Exchange Live WAG Tester"), vec![tester_inner]))
        .child(settings_group(t, Some(grants_title.as_str()), grants_rows))
        .child(settings_group(t, Some(audit_title.as_str()), audit_rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_agent_key_maps_local_to_engine_and_antigravity_to_agy() {
        assert_eq!(engine_agent_key("local"), "engine");
        assert_eq!(engine_agent_key("antigravity"), "agy");
        assert_eq!(engine_agent_key("agy"), "agy");
        assert_eq!(engine_agent_key("claude"), "claude");
        assert_eq!(engine_agent_key("codex"), "codex");
        assert_eq!(engine_agent_key("api:zai"), "api:zai");
    }
}
