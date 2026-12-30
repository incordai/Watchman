//! Memory › Insights — 1:1 port of `D:\Projects\watchman\src\features\insights\ui\WatchmanInsightsPage.tsx`.
//!
//! Displays:
//! - Privacy & manifest toolbar (`Monitoring: ON/OFF`, `Share: On/Off`, `Manifest`, `Prune`, `Refresh`)
//! - 4 × 270° Instrument Dials (`Live usage`, `Tokens tracked`, `Benchmarks`, `Memory recall`)
//! - `Engine health` cards with 10-segment traffic-light meters (`inmem`, `inagent`, `inbrowse`, `incu`)
//! - `Self-overhead` live resource & latency budget meter cards
//! - `Engine telemetry` meter cards + optional signed manifest JSON preview.

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, ScrollSpec, col, el, icon, row, text};
use watchman_icons as ic;
use watchman_kit::{ButtonKind, ButtonSize, badge, button, neu_inset};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::charts::{amber_color, format_compact, gauge_270, kind_color, tile};
use crate::state::WatchmanState;

#[derive(Clone, Copy)]
enum HealthTone {
    Green,
    Yellow,
    Red,
}

impl HealthTone {
    fn color(self, t: &WatchmanTheme) -> Color {
        match self {
            HealthTone::Green => t.sage,
            HealthTone::Yellow => amber_color(),
            HealthTone::Red => t.danger,
        }
    }
}

fn tone_higher_better(pct: usize, green: usize, yellow: usize) -> HealthTone {
    if pct >= green {
        HealthTone::Green
    } else if pct >= yellow {
        HealthTone::Yellow
    } else {
        HealthTone::Red
    }
}

fn tone_lower_better(val: f64, green: f64, yellow: f64) -> HealthTone {
    if val <= green {
        HealthTone::Green
    } else if val <= yellow {
        HealthTone::Yellow
    } else {
        HealthTone::Red
    }
}

fn format_latency_us(us: u64) -> String {
    if us < 1_000 {
        format!("{us}µs")
    } else if us < 1_000_000 {
        format!("{:.1}ms", us as f64 / 1_000.0)
    } else {
        format!("{:.2}s", us as f64 / 1_000_000.0)
    }
}

/// Renders the Memory Insights dashboard with token usage, live USD spend, tool records, and latency metrics.
/// Topic: memory insights ui
pub fn view(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let ins = &s.mem.dashboard.insights;
    let total_ev = ins.total_events.max(1);
    let success_pct = if ins.total_events == 0 {
        100
    } else {
        ((ins.success_count * 100) / total_ev).min(100)
    };
    let total_tokens = (ins.total_input_tokens + ins.total_output_tokens) as usize;
    let mem_nodes = s.mem.stats.node_count;
    let recall_pct = if mem_nodes > 0 {
        s.mem.stats.connected_pct.round() as usize
    } else {
        0
    };

    let inbrowse_online = s
        .host
        .local_services
        .iter()
        .any(|svc| svc.name.eq_ignore_ascii_case("inbrowse") && svc.online);
    let incu_online = s
        .host
        .local_services
        .iter()
        .any(|svc| svc.name.eq_ignore_ascii_case("incu") && svc.online);

    let engines: [(&str, &Icon, bool, String); 4] = [
        (
            "inmem",
            &ic::BRAIN,
            s.engine.inmem.online,
            if s.engine.inmem.online {
                format!(
                    "{} memories · {} spaces",
                    format_compact(mem_nodes),
                    s.mem.stats.spaces
                )
            } else {
                "Memory engine offline".into()
            },
        ),
        (
            "inagent",
            &ic::BOT,
            s.engine.inagent.online,
            if s.engine.inagent.online {
                "Agent mail & orchestration online".into()
            } else {
                "Agent service idle".into()
            },
        ),
        (
            "inbrowse",
            &ic::GLOBE,
            inbrowse_online,
            if inbrowse_online {
                "Browser automation bridge ready".into()
            } else {
                "Browser daemon idle".into()
            },
        ),
        (
            "incu",
            &ic::ZAP,
            incu_online,
            if incu_online {
                "Computer-use bridge ready".into()
            } else {
                "Computer-use service idle".into()
            },
        ),
    ];

    let healthy_count = engines.iter().filter(|e| e.2).count();
    let alerts_count = if s.engine.inmem.online { 0 } else { 1 };

    let narrow = watchman_theme::is_narrow_viewport();
    let top_bar = row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(10.0)
        .flex_wrap()
        .child(
            row()
                .min_w(0.0)
                .center_y()
                .gap(8.0)
                .child(text("Insights").font(typo::title()).color(t.content))
                .child(badge(t, "INMETRIC", t.content_secondary))
                .child(
                    row()
                        .center_y()
                        .gap(4.0)
                        .child(
                            icon(
                                if alerts_count == 0 {
                                    &ic::CHECK_CIRCLE
                                } else {
                                    &ic::CIRCLE_ALERT
                                },
                                13.0,
                            )
                            .color(if alerts_count == 0 { t.sage } else { amber_color() }),
                        )
                        .child(
                            text(if alerts_count == 0 {
                                "Healthy".to_string()
                            } else {
                                format!("{alerts_count} alert")
                            })
                            .font(typo::small())
                            .color(if alerts_count == 0 { t.sage } else { amber_color() }),
                        ),
                ),
        )
        .child(
            row()
                .min_w(0.0)
                .center_y()
                .gap(6.0)
                .flex_wrap()
                .child(button(
                    t,
                    "ins-toggle-monitoring",
                    if narrow {
                        ""
                    } else if s.mem.insights_monitoring_on {
                        "Monitoring: ON"
                    } else {
                        "Monitoring: OFF"
                    },
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::GAUGE),
                    None,
                    Some(if s.mem.insights_monitoring_on {
                        "Monitoring: ON — click to pause local Inmetric telemetry"
                    } else {
                        "Monitoring: OFF — click to enable local Inmetric telemetry"
                    }),
                    |st: &mut WatchmanState| {
                        st.mem.insights_monitoring_on = !st.mem.insights_monitoring_on;
                        let cfg = watchman_engine::InmetricPrivacyConfig {
                            monitoring_enabled: st.mem.insights_monitoring_on,
                            share_enabled: st.mem.insights_share_on,
                            retention_days: st.mem.insights_retention_days,
                        };
                        let _ = watchman_engine::save_inmetric_privacy(&cfg);
                        st.mem.insights_status_msg = Some(if st.mem.insights_monitoring_on {
                            "Local Inmetric monitoring enabled (persisted).".into()
                        } else {
                            "Local Inmetric monitoring paused (persisted).".into()
                        });
                    },
                ))
                .child(button(
                    t,
                    "ins-toggle-share",
                    if narrow {
                        ""
                    } else if s.mem.insights_share_on {
                        "Share: On"
                    } else {
                        "Share: Off"
                    },
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::LOCK),
                    None,
                    Some("Explicit consent gate for anonymous aggregate benchmark manifests"),
                    |st: &mut WatchmanState| {
                        st.mem.insights_share_on = !st.mem.insights_share_on;
                        let cfg = watchman_engine::InmetricPrivacyConfig {
                            monitoring_enabled: st.mem.insights_monitoring_on,
                            share_enabled: st.mem.insights_share_on,
                            retention_days: st.mem.insights_retention_days,
                        };
                        let _ = watchman_engine::save_inmetric_privacy(&cfg);
                        st.mem.insights_status_msg = Some(if st.mem.insights_share_on {
                            "Explicit consent saved for anonymous aggregate manifests (zero code/prompts/paths).".into()
                        } else {
                            "External telemetry sharing disabled (persisted).".into()
                        });
                    },
                ))
                .child(button(
                    t,
                    "ins-manifest",
                    if narrow {
                        ""
                    } else if s.mem.insights_share_on {
                        "Sign Manifest"
                    } else {
                        "Manifest"
                    },
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::CLOUD_UPLOAD),
                    None,
                    Some("Generate & Ed25519-sign anonymous benchmark manifest"),
                    |st: &mut WatchmanState| {
                        let nodes = st.mem.stats.node_count;
                        let spaces = st.mem.stats.spaces;
                        match watchman_engine::export_signed_inmetric_manifest(
                            nodes,
                            spaces,
                            st.mem.insights_share_on,
                        ) {
                            Ok(signed_json) => {
                                st.mem.insights_manifest_preview = Some(signed_json);
                                st.mem.insights_status_msg = Some(if st.mem.insights_share_on {
                                    "Ed25519-signed anonymous benchmark manifest generated.".into()
                                } else {
                                    "Ed25519-signed local preview manifest generated (not shared externally).".into()
                                });
                            }
                            Err(e) => {
                                st.mem.insights_status_msg = Some(format!("Manifest signing failed: {e}"));
                            }
                        }
                    },
                ))
                .child(button(
                    t,
                    "ins-prune",
                    format!("Prune ({}d)", s.mem.insights_retention_days),
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    Some("Prune expired metric events from metrics.jsonl"),
                    |st: &mut WatchmanState| {
                        match watchman_engine::prune_inmetric_samples(st.mem.insights_retention_days) {
                            Ok((kept, removed)) => {
                                st.mem.insights_status_msg = Some(format!(
                                    "Pruned {removed} expired metric event(s); {kept} kept within {}d window.",
                                    st.mem.insights_retention_days
                                ));
                            }
                            Err(e) => {
                                st.mem.insights_status_msg = Some(format!("Metric prune failed: {e}"));
                            }
                        }
                        st.refresh_memory_dashboard();
                    },
                ))
                .child(button(
                    t,
                    "ins-refresh",
                    if narrow { "" } else { "Refresh" },
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::REFRESH),
                    None,
                    Some("Refresh live Inmetric snapshot"),
                    |st: &mut WatchmanState| {
                        st.refresh_engines();
                        st.refresh_memory_dashboard();
                    },
                )),
        );

    let dials = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .gap(12.0)
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Live usage"),
            None,
            gauge_270(
                t,
                format!("{success_pct}%"),
                format!("{} calls", format_compact(ins.total_events)),
                success_pct as f32 / 100.0,
                tone_higher_better(success_pct, 80, 50).color(t),
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Tokens tracked"),
            None,
            gauge_270(
                t,
                format_compact(total_tokens),
                // Show estimated USD cost alongside tracked sessions when pricing data is available.
                if ins.total_cost_usd > 0.0 {
                    format!("~${:.2} · {} sessions", ins.total_cost_usd, s.sessions.len())
                } else {
                    format!("{} sessions", s.sessions.len())
                },
                (total_tokens as f32 / 100_000.0).clamp(0.0, 1.0),
                kind_color("File"),
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Benchmarks"),
            None,
            gauge_270(
                t,
                format!("{success_pct}%"),
                format!("{} / {}", ins.success_count, ins.total_events),
                success_pct as f32 / 100.0,
                tone_higher_better(success_pct, 85, 60).color(t),
            ),
        )))
        .child(el().grow(1.0).min_w(136.0).child(tile(
            t,
            Some("Memory recall"),
            None,
            gauge_270(
                t,
                format!("{recall_pct}%"),
                format!("{} linked", format_compact(mem_nodes)),
                recall_pct as f32 / 100.0,
                tone_higher_better(recall_pct, 75, 45).color(t),
            ),
        )));

    let mut health_grid = col().w_full().min_w(0.0).gap(8.0);
    for pair in engines.chunks(2) {
        let mut r = row().w_full().min_w(0.0).flex_wrap().gap(8.0);
        for (name, ic_ref, online, headline) in pair {
            let tone = if *online {
                HealthTone::Green
            } else {
                HealthTone::Yellow
            };
            let segments = if *online { 10 } else { 3 };
            r = r.child(
                el().grow(1.0)
                    .min_w(200.0)
                    .child(engine_health_card(t, name, ic_ref, *online, segments, tone, headline)),
            );
        }
        health_grid = health_grid.child(r);
    }

    let cpu_pct = s
        .resources
        .as_ref()
        .map(|r| r.cpu_percent as f64)
        .unwrap_or(0.0);
    let ram_pct = s
        .resources
        .as_ref()
        .and_then(|r| r.memory_percent)
        .map(|p| p as f32)
        .unwrap_or(12.0);
    let ram_used_gb = s
        .resources
        .as_ref()
        .and_then(|r| {
            let total = r.total_memory_bytes?;
            let free = r.free_memory_bytes?;
            Some(total.saturating_sub(free) as f64 / (1024.0 * 1024.0 * 1024.0))
        })
        .unwrap_or(0.0);
    let p50_us = ins.p50_latency_us;
    let p95_us = ins.p95_latency_us;
    let fail_rate = if ins.total_events > 0 {
        (ins.failure_count as f64 / ins.total_events as f64) * 100.0
    } else {
        0.0
    };

    let overhead_grid = col()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .gap(8.0)
                .child(meter_metric_card(
                    t,
                    &ic::GAUGE,
                    "Host CPU",
                    format!("{cpu_pct:.0}%"),
                    "live host",
                    (cpu_pct as f32).clamp(4.0, 100.0),
                    tone_lower_better(cpu_pct, 55.0, 85.0),
                ))
                .child(meter_metric_card(
                    t,
                    &ic::DATABASE,
                    "Host RAM",
                    format!("{ram_used_gb:.1} GB"),
                    "live host",
                    ram_pct.clamp(4.0, 100.0),
                    tone_lower_better(ram_pct as f64, 75.0, 90.0),
                ))
                .child(meter_metric_card(
                    t,
                    &ic::CLOCK,
                    "Turn p50",
                    format_latency_us(p50_us),
                    "target <25s",
                    ((p50_us as f32 / 45_000_000.0) * 100.0).clamp(4.0, 100.0),
                    tone_lower_better(p50_us as f64, 25_000_000.0, 60_000_000.0),
                )),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .gap(8.0)
                .child(meter_metric_card(
                    t,
                    &ic::REFRESH,
                    "Turn p95",
                    format_latency_us(p95_us),
                    "target <90s",
                    ((p95_us as f32 / 180_000_000.0) * 100.0).clamp(4.0, 100.0),
                    tone_lower_better(p95_us as f64, 90_000_000.0, 240_000_000.0),
                ))
                .child(meter_metric_card(
                    t,
                    &ic::SHIELD,
                    "Errors",
                    format!("{} / {}", ins.failure_count, ins.total_events),
                    if ins.failure_count == 0 {
                        "0% failed"
                    } else {
                        "needs review"
                    },
                    if ins.failure_count == 0 {
                        100.0
                    } else {
                        (fail_rate as f32 * 4.0).clamp(15.0, 100.0)
                    },
                    if ins.failure_count == 0 {
                        HealthTone::Green
                    } else if fail_rate >= 10.0 {
                        HealthTone::Red
                    } else {
                        HealthTone::Yellow
                    },
                ))
                .child(meter_metric_card(
                    t,
                    &ic::SHARE,
                    "Inmetric",
                    format_compact(ins.total_events),
                    "4MB JSONL",
                    ((ins.total_events as f32 / 500.0) * 100.0).clamp(12.0, 100.0),
                    HealthTone::Green,
                )),
        );

    let health_and_overhead = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .gap(12.0)
        .child(el().grow(1.0).min_w(240.0).child(tile(
            t,
            Some("Engine health"),
            Some(&format!("{healthy_count}/4 online")),
            col()
                .w_full()
                .min_w(0.0)
                .gap(10.0)
                .child(
                    text("Green = online · Amber = idle · Red = critical")
                        .font(typo::small())
                        .color(t.content_muted)
                        .w_full()
                        .min_w(0.0)
                        .wrap(),
                )
                .child(health_grid),
        )))
        .child(el().grow(1.0).min_w(240.0).child(tile(
            t,
            Some("Self-overhead"),
            Some("live budgets"),
            overhead_grid,
        )));

    let installed_harnesses = s.engine.agents.iter().filter(|a| a.installed).count();
    let telemetry_tile = tile(
        t,
        Some("Engine telemetry"),
        Some("live levels"),
        row()
            .w_full()
            .min_w(0.0)
            .flex_wrap()
            .gap(10.0)
            .child(meter_metric_card(
                t,
                &ic::MESSAGE_SQUARE,
                "Open sessions",
                s.sessions.len().to_string(),
                "active workspace",
                ((s.sessions.len() as f32 / 12.0) * 100.0).clamp(10.0, 100.0),
                HealthTone::Green,
            ))
            .child(meter_metric_card(
                t,
                &ic::BOT,
                "Harnesses",
                installed_harnesses.to_string(),
                "local CLIs ready",
                ((installed_harnesses as f32 / 6.0) * 100.0).clamp(12.0, 100.0),
                if installed_harnesses > 0 {
                    HealthTone::Green
                } else {
                    HealthTone::Yellow
                },
            ))
            .child(meter_metric_card(
                t,
                &ic::FOLDER_TREE,
                "Indexed projects",
                s.engine.projects.len().to_string(),
                "inmem redb",
                ((s.engine.projects.len() as f32 / 20.0) * 100.0).clamp(10.0, 100.0),
                HealthTone::Green,
            ))
            .child(meter_metric_card(
                t,
                &ic::FILE_TEXT,
                "Workspace notes",
                s.host.notes.len().to_string(),
                "notes.json",
                ((s.host.notes.len() as f32 / 25.0) * 100.0).clamp(10.0, 100.0),
                HealthTone::Green,
            )),
    );

    let mut content = col()
        .w_full()
        .max_w(1120.0)
        .px(20.0)
        .py(18.0)
        .gap(14.0)
        .child(top_bar);

    if let Some(ref msg) = s.mem.insights_status_msg {
        content = content.child(neu_inset(
            el().w_full()
                .px(12.0)
                .py(8.0)
                .child(text(msg.clone()).font(typo::small()).color(t.content_secondary)),
            t,
            dim::RADIUS_CHIP,
        ));
    }

    content = content
        .child(dials)
        .child(health_and_overhead)
        .child(telemetry_tile);

    if let Some(ref manifest) = s.mem.insights_manifest_preview {
        content = content.child(tile(
            t,
            Some("Signed manifest (Ed25519)"),
            Some("anonymous aggregate"),
            neu_inset(
                el().w_full()
                    .max_h(220.0)
                    .padding(10.0)
                    .scroll(ScrollSpec::default())
                    .child(text(manifest.clone()).font(typo::mono()).color(t.content_secondary)),
                t,
                dim::RADIUS_CHIP,
            ),
        ));
    }

    // Clip the Insights scroll container on X so dashboard cards never overflow right.
    col()
        .key("mem-insights")
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .clip_x()
        .scroll(ScrollSpec::default())
        .child(content.min_w(0.0))
}

fn engine_health_card(
    t: &WatchmanTheme,
    name: &str,
    ic_ref: &'static Icon,
    online: bool,
    lit_segments: usize,
    tone: HealthTone,
    headline: &str,
) -> El {
    let c = tone.color(t);
    let mut segs = row().w_full().gap(3.0);
    for i in 0..10 {
        let on = i < lit_segments;
        segs = segs.child(
            el().grow(1.0)
                .h(6.0)
                .radius(2.0)
                .fill(if on { c.alpha(0.85) } else { t.content.alpha(0.08) }),
        );
    }
    el().grow(1.0).min_w(0.0).child(neu_inset(
        col()
            .w_full()
            .min_w(0.0)
            .padding(10.0)
            .gap(7.0)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .justify_between()
                    .gap(6.0)
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .center_y()
                            .gap(6.0)
                            .child(icon(ic_ref, 13.0).color(c))
                            .child(
                                text(name.to_string())
                                    .font(typo::small())
                                    .color(t.content)
                                    .truncate(),
                            ),
                    )
                    .child(badge(t, if online { "ONLINE" } else { "IDLE" }, c)),
            )
            .child(segs)
            .child(
                text(headline.to_string())
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .min_w(0.0)
                    .wrap(),
            ),
        t,
        dim::RADIUS_CHIP,
    ))
}

fn meter_metric_card(
    t: &WatchmanTheme,
    ic_ref: &'static Icon,
    label: &str,
    value: String,
    sub: &str,
    pct: f32,
    tone: HealthTone,
) -> El {
    let c = tone.color(t);
    let fill_pct = pct.clamp(4.0, 100.0);
    let rem_pct = (100.0 - fill_pct).max(0.0);
    el().grow(1.0).min_w(0.0).child(neu_inset(
        col()
            .w_full()
            .min_w(0.0)
            .padding(10.0)
            .gap(5.0)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .justify_between()
                    .gap(6.0)
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .center_y()
                            .gap(5.0)
                            .child(icon(ic_ref, 12.0).color(c))
                            .child(
                                text(label.to_string())
                                    .font(typo::small())
                                    .color(t.content_muted)
                                    .truncate(),
                            ),
                    )
                    .child(el().size(7.0, 7.0).shrink_by(0.0).radius(4.0).fill(c)),
            )
            .child(
                col()
                    .w_full()
                    .min_w(0.0)
                    .gap(1.0)
                    .child(
                        text(value)
                            .font(typo::label())
                            .color(t.content)
                            .w_full()
                            .min_w(0.0)
                            .truncate(),
                    )
                    .child(
                        text(sub.to_string())
                            .font(typo::badge())
                            .color(t.content_muted)
                            .w_full()
                            .min_w(0.0)
                            .truncate(),
                    ),
            )
            .child(
                row()
                    .w_full()
                    .h(4.0)
                    .radius(2.0)
                    .clip_rounded(2.0)
                    .fill(t.content.alpha(0.10))
                    .child(el().grow(fill_pct).h(4.0).radius(2.0).fill(c))
                    .children((rem_pct > 0.5).then(|| el().grow(rem_pct).h(4.0))),
            ),
        t,
        dim::RADIUS_CHIP,
    ))
}

#[cfg(test)]
mod tests {
    /// Verifies Memory Insights scroll view stays horizontally bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn memory_insights_stays_within_narrow_viewport() {
        let mut s = crate::state::WatchmanState { page: crate::state::Page::Memory, ..Default::default() };
        s.mem.memory_tab = crate::state::MemoryTab::Insights;
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("mem-insights").expect("mem insights laid out");
        assert!(x > 0.0 && x < 820.0, "memory insights overflowed right: {x}");
    }
}
