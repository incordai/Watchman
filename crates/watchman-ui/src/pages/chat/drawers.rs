//! Slide-Up Glass Drawers docked cleanly above the UMA Composer (`AssistantModeBar.tsx`):
//! 1. Proactive Alerts Strip (`ProactiveAlertsStrip` — live market/weather alerts + Check Now + Dismiss)
//! 2. Assistant Controls Drawer (`AssistantSettingsDrawer` — Global Kill Switch, per-channel pause,
//!    Neumorphism Soft Persona sliders, Quiet Hours, Nudge Cap, Watchers, Schedule, Websites,
//!    Auto Research Template + Run Now)
//! 3. Social Growth Copilot preview drawer (wired for live sync; full calendar expansion in Phase 2)

#![forbid(unsafe_code)]

use rune::{El, ScrollSpec, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::ASSISTANT_CHANNELS;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, chip_button, glass_box, glass_divider, glass_icon,
    glass_input, icon_button, neu_outset, slider_row, wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{UmaDrawer, WatchmanState};

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> Option<El> {
    let drawer = s.uma.active_drawer?;
    let inner = match drawer {
        UmaDrawer::Alerts => alerts_drawer(s, t),
        UmaDrawer::Controls => controls_drawer(s, t, kit),
        UmaDrawer::Growth => growth_drawer(s, t, kit),
    };
    Some(
        el().key(format!("uma-drawer-{drawer:?}"))
            .w_full()
            .max_w(860.0)
            .pb(6.0)
            .child(glass_box(t, 12.0, inner)),
    )
}

fn drawer_header(
    t: &WatchmanTheme,
    icon: &'static rune::Icon,
    title: &'static str,
    right: Option<El>,
) -> El {
    row()
        .w_full()
        .px(12.0)
        .py(8.0)
        .center_y()
        .justify_between()
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(glass_icon(t, icon, 14.0, t.accent))
                .child(text(title).font(typo::label()).color(t.content)),
        )
        .child(
            row()
                .center_y()
                .gap(6.0)
                .children(right)
                .child(icon_button(
                    t,
                    "uma-drawer-close",
                    &ic::CLOSE,
                    "Close panel (Esc)",
                    22.0,
                    false,
                    false,
                    |st: &mut WatchmanState| st.uma.active_drawer = None,
                )),
        )
}

/// Renders the Proactive Alerts side drawer with watched DNA holdings, Check Now trigger, and active alert cards.
/// Topic: proactive alerts
fn alerts_drawer(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let visible = s.uma.visible_alerts();
    let check_btn = button(
        t,
        "uma-alerts-check-now",
        if s.uma.alerts_checking { "Checking…" } else { "Check Now" },
        ButtonKind::Secondary,
        ButtonSize::Xs,
        Some(&ic::REFRESH),
        None,
        Some("Evaluate watched holdings & local weather now"),
        |st: &mut WatchmanState| st.uma_check_alerts_now(),
    );

    let mut body = col()
        .w_full()
        .max_h(220.0)
        .scroll(ScrollSpec::default())
        .px(12.0)
        .py(8.0)
        .gap(6.0);

    if let Some(note) = &s.uma.alerts_notice {
        body = body.child(text(note.clone()).font(typo::small()).color(t.content_secondary).wrap());
    }

    // Always surface the user's watched asset holdings and their active alert rules inside the
    // Proactive Alerts drawer so it is clear which tickers are monitored and at what threshold.
    let watched_assets: Vec<&watchman_engine::DnaHoldingRecord> = s
        .dna
        .snapshot
        .dna_interests_holdings
        .iter()
        .filter(|h| {
            !h.symbol.trim().is_empty()
                && !matches!(
                    h.status.trim().to_ascii_lowercase().as_str(),
                    "archived" | "ignored" | "paused"
                )
        })
        .collect();
    if !watched_assets.is_empty() {
        let mut strip = wrap_row(6.0).w_full().min_w(0.0);
        for h in &watched_assets {
            let mut rules = Vec::new();
            if let Some(p24) = h.watch_rules.pct_move_24h {
                rules.push(format!("±{p24:.0}% 24h"));
            }
            if let Some(p1) = h.watch_rules.pct_move_1h {
                rules.push(format!("±{p1:.0}% 1h"));
            }
            if let Some(lo) = h.watch_rules.price_below_usd {
                rules.push(format!("<=${lo:.0}"));
            }
            if let Some(hi) = h.watch_rules.price_above_usd {
                rules.push(format!(">=${hi:.0}"));
            }
            let rule_str = if rules.is_empty() {
                "watching".to_string()
            } else {
                rules.join(", ")
            };
            strip = strip.child(badge(
                t,
                format!("{} · {rule_str}", h.symbol.trim().to_ascii_uppercase()),
                t.sage,
            ));
        }
        body = body.child(
            row()
                .w_full()
                .min_w(0.0)
                .flex_wrap()
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(strip)
                .child(button(
                    t,
                    "uma-alerts-edit-assets",
                    "Edit assets",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(&ic::SETTINGS),
                    None,
                    Some("Configure watched assets and alert thresholds in Settings › DNA"),
                    |st: &mut WatchmanState| st.open_settings(crate::state::SettingsSection::Dna),
                )),
        );
    }

    if visible.is_empty() {
        let empty_msg = if watched_assets.is_empty() {
            "No active alerts and no asset tickers configured yet. Add a ticker in Settings › DNA › User › Holdings or click Check Now."
        } else {
            "No active alerts right now — your watched assets above are within their configured alert thresholds. Click Check Now to re-check live prices."
        };
        body = body.child(
            text(empty_msg)
                .font(typo::small())
                .color(t.content_muted)
                .wrap(),
        );
    } else {
        for alert in visible {
            let aid = alert.id.clone();
            let sev_color = match alert.severity.to_ascii_lowercase().as_str() {
                "urgent" | "high" => t.danger,
                "warning" | "warn" => t.accent,
                _ => t.content_secondary,
            };
            body = body.child(neu_outset(
                row()
                    .key(format!("uma-alert-{}", alert.id))
                    .w_full()
                    .px(10.0)
                    .py(8.0)
                    .gap(8.0)
                    .center_y()
                    .justify_between()
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(3.0)
                            .child(
                                row()
                                    .w_full()
                                    .gap(6.0)
                                    .center_y()
                                    .child(badge(t, alert.severity.to_uppercase(), sev_color))
                                    .children(alert.symbol.as_ref().map(|sym| badge(t, sym.clone(), t.content_secondary)))
                                    .child(
                                        text(alert.title.clone())
                                            .font(typo::label())
                                            .color(t.content)
                                            .truncate(),
                                    ),
                            )
                            .children((!alert.body.is_empty()).then(|| {
                                text(alert.body.clone())
                                    .font(typo::small())
                                    .color(t.content_muted)
                                    .wrap()
                            })),
                    )
                    .child(icon_button(
                        t,
                        format!("uma-alert-dismiss-{}", alert.id),
                        &ic::CLOSE,
                        "Dismiss alert",
                        22.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| {
                            st.uma.dismissed_alert_ids.insert(aid.clone());
                        },
                    )),
                t,
                8.0,
            ));
        }
    }

    col()
        .key("uma-alerts-drawer")
        .w_full()
        .child(drawer_header(t, &ic::BELL, "Proactive Alerts", Some(check_btn)))
        .child(glass_divider(t))
        .child(body)
}

fn channel_label(ch: &str) -> &'static str {
    match ch {
        "whatsapp" => "WhatsApp",
        "x" => "X",
        "linkedin" => "LinkedIn",
        "reddit" => "Reddit",
        "telegram" => "Telegram",
        "email" => "Email",
        "calendar" => "Calendar",
        _ => "Channel",
    }
}

fn controls_drawer(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let st = &s.uma.settings;
    let save_btn = button(
        t,
        "uma-controls-save",
        if s.uma.settings_saving { "Saving…" } else { "Save" },
        ButtonKind::Secondary,
        ButtonSize::Xs,
        Some(&ic::SAVE),
        None,
        Some("Persist guard, schedule, and persona settings to inmem"),
        |state: &mut WatchmanState| state.uma_save_settings(),
    );

    // 1. Global Kill Switch
    let kill_row = neu_outset(
        row()
            .w_full()
            .px(10.0)
            .py(8.0)
            .center_y()
            .justify_between()
            .gap(8.0)
            .child(
                row()
                    .center_y()
                    .gap(8.0)
                    .child(glass_icon(t, &ic::SHIELD, 15.0, if st.kill_all { t.danger } else { t.accent }))
                    .child(
                        col()
                            .gap(1.0)
                            .child(text("Global Kill Switch").font(typo::label()).color(t.content))
                            .child(
                                text("Pause all outbound actions immediately")
                                    .font(typo::small())
                                    .color(t.content_muted),
                            ),
                    ),
            )
            .child(button(
                t,
                "uma-kill-all-btn",
                if st.kill_all { "Paused (Resume)" } else { "Pause all outbound" },
                if st.kill_all { ButtonKind::Danger } else { ButtonKind::Secondary },
                ButtonSize::Xs,
                None,
                None,
                None,
                |state: &mut WatchmanState| {
                    state.uma.settings.kill_all = !state.uma.settings.kill_all;
                    state.uma_save_settings();
                },
            )),
        t,
        8.0,
    );

    // 2. Per-channel kill switches
    let mut ch_items = Vec::new();
    for ch in ASSISTANT_CHANNELS {
        let ch_owned = ch.to_string();
        let paused = st.killed_channels.iter().any(|c| c == ch);
        let label = if paused {
            format!("{} · Paused", channel_label(ch))
        } else {
            channel_label(ch).to_string()
        };
        ch_items.push(chip_button(
            t,
            format!("uma-ch-kill-{ch}"),
            label,
            None,
            paused,
            "Toggle outbound pause for this channel",
            move |state: &mut WatchmanState| {
                if let Some(pos) = state.uma.settings.killed_channels.iter().position(|c| c == &ch_owned) {
                    state.uma.settings.killed_channels.remove(pos);
                } else {
                    state.uma.settings.killed_channels.push(ch_owned.clone());
                }
                state.uma_save_settings();
            },
        ));
    }

    // 3. Persona Blend (Unified Neumorphism Soft Sliders!)
    let persona_card = neu_outset(
        col()
            .w_full()
            .px(10.0)
            .py(8.0)
            .gap(4.0)
            .child(text("PERSONA BLEND").font(typo::section_title()).color(t.content_faint))
            .child(slider_row(
                t,
                kit,
                "uma-persona-warmth",
                "Warmth",
                Some("0 = crisp, 10 = warm companion"),
                st.warmth as f32,
                0.0..=10.0,
                1.0,
                format!("{}/10", st.warmth),
                |state: &mut WatchmanState, v| {
                    state.uma.settings.warmth = v.round().clamp(0.0, 10.0) as u8;
                },
            ))
            .child(slider_row(
                t,
                kit,
                "uma-persona-humor",
                "Humor",
                Some("0 = serious, 10 = witty & playful"),
                st.humor as f32,
                0.0..=10.0,
                1.0,
                format!("{}/10", st.humor),
                |state: &mut WatchmanState, v| {
                    state.uma.settings.humor = v.round().clamp(0.0, 10.0) as u8;
                },
            ))
            .child(slider_row(
                t,
                kit,
                "uma-persona-direct",
                "Directness",
                Some("0 = exploratory, 10 = concise & direct"),
                st.directness as f32,
                0.0..=10.0,
                1.0,
                format!("{}/10", st.directness),
                |state: &mut WatchmanState, v| {
                    state.uma.settings.directness = v.round().clamp(0.0, 10.0) as u8;
                },
            )),
        t,
        8.0,
    );

    // 4. Guards, Schedule & Watchers
    let watcher_chips = wrap_row(6.0).children(vec![
            chip_button(
                t,
                "uma-watch-markets",
                format!("Markets: {}", if st.watchers_markets { "On" } else { "Off" }),
                None,
                st.watchers_markets,
                "Toggle live market & holdings watcher",
                |state: &mut WatchmanState| {
                    state.uma.settings.watchers_markets = !state.uma.settings.watchers_markets;
                    state.uma_save_settings();
                },
            ),
            chip_button(
                t,
                "uma-watch-weather",
                format!("Plans & Weather: {}", if st.watchers_plans_weather { "On" } else { "Off" }),
                None,
                st.watchers_plans_weather,
                "Toggle local weather & calendar plans watcher",
                |state: &mut WatchmanState| {
                    state.uma.settings.watchers_plans_weather = !state.uma.settings.watchers_plans_weather;
                    state.uma_save_settings();
                },
            ),
            chip_button(
                t,
                "uma-watch-radar",
                format!("Research Radar: {}", if st.watchers_research_radar { "On" } else { "Off" }),
                None,
                st.watchers_research_radar,
                "Toggle automatic research radar sweeps",
                |state: &mut WatchmanState| {
                    state.uma.settings.watchers_research_radar = !state.uma.settings.watchers_research_radar;
                    state.uma_save_settings();
                },
            ),
        ]);

    let schedule_card = neu_outset(
        col()
            .w_full()
            .px(10.0)
            .py(8.0)
            .gap(8.0)
            .child(text("GUARDS, SCHEDULE & WATCHERS").font(typo::section_title()).color(t.content_faint))
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(
                        col()
                            .grow(1.0)
                            .gap(2.0)
                            .child(text("Quiet start").font(typo::small()).color(t.content_muted))
                            .child(glass_input(
                                t,
                                kit,
                                "uma-quiet-start",
                                &s.uma.quiet_start_input,
                                "23:00",
                                None,
                                |state: &mut WatchmanState| &mut state.uma.quiet_start_input,
                            )),
                    )
                    .child(
                        col()
                            .grow(1.0)
                            .gap(2.0)
                            .child(text("Quiet end").font(typo::small()).color(t.content_muted))
                            .child(glass_input(
                                t,
                                kit,
                                "uma-quiet-end",
                                &s.uma.quiet_end_input,
                                "07:00",
                                None,
                                |state: &mut WatchmanState| &mut state.uma.quiet_end_input,
                            )),
                    )
                    .child(
                        col()
                            .grow(1.0)
                            .gap(2.0)
                            .child(text("Morning brief").font(typo::small()).color(t.content_muted))
                            .child(glass_input(
                                t,
                                kit,
                                "uma-morning-time",
                                &s.uma.morning_time_input,
                                "08:00",
                                None,
                                |state: &mut WatchmanState| &mut state.uma.morning_time_input,
                            )),
                    )
                    .child(
                        col()
                            .grow(1.0)
                            .gap(2.0)
                            .child(text("Night wrap").font(typo::small()).color(t.content_muted))
                            .child(glass_input(
                                t,
                                kit,
                                "uma-night-time",
                                &s.uma.night_time_input,
                                "21:00",
                                None,
                                |state: &mut WatchmanState| &mut state.uma.night_time_input,
                            )),
                    ),
            )
            .child(watcher_chips)
            .child(
                col()
                    .w_full()
                    .gap(2.0)
                    .child(
                        text("Websites to watch (comma separated)")
                            .font(typo::small())
                            .color(t.content_muted),
                    )
                    .child(glass_input(
                        t,
                        kit,
                        "uma-websites-in",
                        &s.uma.websites_input,
                        "example.com, docs.example.com",
                        Some(&ic::GLOBE),
                        |state: &mut WatchmanState| &mut state.uma.websites_input,
                    )),
            ),
        t,
        8.0,
    );

    // 5. Auto Research Template + Run Now
    let tpl_count = s
        .uma
        .research_template
        .as_ref()
        .map(|rt| rt.items.len())
        .unwrap_or(0);
    let mut tpl_chips = Vec::new();
    if let Some(rt) = &s.uma.research_template {
        for item in rt.items.iter().take(10) {
            tpl_chips.push(badge(t, item.topic.clone(), t.content_secondary));
        }
    }
    let radar_card = neu_outset(
        col()
            .w_full()
            .px(10.0)
            .py(8.0)
            .gap(6.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .child(
                        text(format!("AUTO RESEARCH RADAR ({tpl_count})"))
                            .font(typo::section_title())
                            .color(t.content_faint),
                    )
                    .child(button(
                        t,
                        "uma-radar-run-now",
                        if s.uma.radar_running { "Checking…" } else { "Run now" },
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::REFRESH),
                        None,
                        None,
                        |state: &mut WatchmanState| state.uma_run_research_radar_now(),
                    )),
            )
            .children((!tpl_chips.is_empty()).then(|| wrap_row(5.0).children(tpl_chips)))
            .children((tpl_count == 0).then(|| {
                text("Built automatically from your DNA interests, developer stack, and websites.")
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap()
            }))
            .children(s.uma.radar_notice.as_ref().map(|n| {
                text(n.clone()).font(typo::small()).color(t.accent).wrap()
            })),
        t,
        8.0,
    );

    let body = col()
        .w_full()
        .max_h(320.0)
        .scroll(ScrollSpec::default())
        .px(12.0)
        .py(10.0)
        .gap(8.0)
        .child(kill_row)
        .child(
            col()
                .w_full()
                .gap(4.0)
                .child(
                    text("PER-CHANNEL KILL SWITCHES")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(wrap_row(5.0).children(ch_items)),
        )
        .child(persona_card)
        .child(schedule_card)
        .child(radar_card);

    col()
        .key("uma-controls-drawer")
        .w_full()
        .child(drawer_header(t, &ic::SLIDERS, "Assistant Controls & Guards", Some(save_btn)))
        .child(glass_divider(t))
        .child(body)
}

/// Renders the Social Growth Copilot & Scheduler drawer with editable niche rules,
/// live auto-researched drafts, trends, manual draft editor, and schedule queue.
/// Topic: social growth
fn growth_drawer(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let g = &s.uma.growth;
    let header_right = row()
        .center_y()
        .gap(6.0)
        .child(button(
            t,
            "uma-growth-toggle",
            if g.enabled { "Enabled" } else { "Paused" },
            if g.enabled {
                ButtonKind::Primary
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Xs,
            None,
            None,
            Some("POST /personal/social/growth/config"),
            |st: &mut WatchmanState| st.uma_toggle_social_growth_enabled(),
        ))
        .child(button(
            t,
            "uma-growth-refresh",
            if s.uma.growth_loading { "Refreshing…" } else { "Refresh" },
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::REFRESH_CW),
            None,
            Some("POST /personal/social/growth/refresh"),
            |st: &mut WatchmanState| st.uma_load_social_growth(true),
        ));

    let platforms_row = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(6.0)
        .child(
            row()
                .center_y()
                .gap(4.0)
                .children([("x", "X"), ("linkedin", "LinkedIn"), ("reddit", "Reddit")].into_iter().map(
                    |(pid, lbl)| {
                        let active = s.uma.growth_platform.eq_ignore_ascii_case(pid);
                        let p_owned = pid.to_string();
                        chip_button(
                            t,
                            format!("uma-growth-plat-{pid}"),
                            lbl,
                            None,
                            active,
                            format!("Target platform: {lbl}"),
                            move |st: &mut WatchmanState| st.uma.growth_platform = p_owned.clone(),
                        )
                    },
                )),
        )
        .child(
            row()
                .center_y()
                .gap(5.0)
                .children((!s.uma.connectors_context_summary.is_empty()).then(|| {
                    badge(t, s.uma.connectors_context_summary.clone(), t.sage)
                }))
                .children((!s.uma.connected_apps.is_empty()).then(|| {
                    badge(
                        t,
                        format!("{} apps", s.uma.connected_apps.len()),
                        t.accent,
                    )
                })),
        );

    let best_times_el = (!g.best_times.is_empty()).then(|| {
        row()
            .w_full()
            .center_y()
            .gap(5.0)
            .child(
                text("BEST TIMES")
                    .font(typo::section_title())
                    .color(t.content_faint),
            )
            .child(wrap_row(4.0).children(
                g.best_times
                    .iter()
                    .take(4)
                    .map(|bt| badge(t, bt.clone(), t.sage)),
            ))
    });

    // Editable Niche Research & Watch Rules card (hydrated live from `inagent`, never hardcoded).
    let niche_card = neu_outset(
        col()
            .w_full()
            .px(10.0)
            .py(8.0)
            .gap(6.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(6.0)
                    .child(
                        text("NICHE RESEARCH & WATCH RULES")
                            .font(typo::section_title())
                            .color(t.content_faint),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(button(
                                t,
                                "uma-growth-fill-proj-btn",
                                "Fill from Projects",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                Some(&ic::BRAIN),
                                None,
                                Some("Seed niche topics from active workspace projects & outreach audiences"),
                                |st: &mut WatchmanState| st.uma_fill_social_niche_from_projects(),
                            ))
                            .child(button(
                                t,
                                "uma-growth-save-niche-btn",
                                if s.uma.growth_busy {
                                    "Researching…"
                                } else {
                                    "Save Niche & Research"
                                },
                                ButtonKind::Primary,
                                ButtonSize::Xs,
                                Some(&ic::SPARKLES),
                                None,
                                Some("PUT /personal/social/growth/config + live trend & draft sweep"),
                                |st: &mut WatchmanState| st.uma_save_social_growth_niche_config(),
                            )),
                    ),
            )
            .child(glass_input(
                t,
                kit,
                "uma-growth-niche-in",
                &s.uma.growth_niche_input,
                "Your niche topics (comma-separated, e.g. AI coding agents, Rust, local-first dev tools)…",
                // Use `ic::TAGS` (hugeicons static name) for the niche topics field.
                Some(&ic::TAGS),
                |st: &mut WatchmanState| &mut st.uma.growth_niche_input,
            ))
            .child(
                row()
                    .w_full()
                    .gap(6.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "uma-growth-monitored-in",
                        &s.uma.growth_monitored_input,
                        "Monitored accounts (@handle1, @handle2)…",
                        Some(&ic::USERS),
                        |st: &mut WatchmanState| &mut st.uma.growth_monitored_input,
                    )))
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "uma-growth-criteria-in",
                        &s.uma.growth_criteria_input,
                        "Semantic watch rules (;-separated)…",
                        Some(&ic::SEARCH),
                        |st: &mut WatchmanState| &mut st.uma.growth_criteria_input,
                    ))),
            ),
        t,
        8.0,
    );

    // Live auto-researched niche drafts from `inagent` (`cross_platform_drafts` + `x_growth.draft_suggestions`).
    let ready_drafts_section = (!g.drafts.is_empty()).then(|| {
        let mut dc = col().w_full().gap(5.0).child(
            text(format!("READY NICHE DRAFTS ({})", g.drafts.len()))
                .font(typo::section_title())
                .color(t.content_faint),
        );
        for (idx, draft) in g.drafts.iter().take(6).enumerate() {
            dc = dc.child(neu_outset(
                col()
                    .key(format!("uma-growth-ready-draft-{idx}"))
                    .w_full()
                    .px(9.0)
                    .py(7.0)
                    .gap(5.0)
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .justify_between()
                            .gap(6.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(5.0)
                                    .child(badge(t, draft.platform.to_uppercase(), t.accent))
                                    .children((!draft.style.is_empty()).then(|| {
                                        badge(t, draft.style.clone(), t.sage)
                                    }))
                                    .children((!draft.hook_topic.is_empty()).then(|| {
                                        badge(t, draft.hook_topic.clone(), t.content_muted)
                                    })),
                            )
                            .child(
                                row()
                                    .center_y()
                                    .gap(4.0)
                                    .child(button(
                                        t,
                                        format!("uma-growth-use-draft-{idx}"),
                                        "Edit",
                                        ButtonKind::Ghost,
                                        ButtonSize::Xs,
                                        None,
                                        None,
                                        Some("Load draft into editor below"),
                                        move |st: &mut WatchmanState| st.uma_use_social_draft(idx),
                                    ))
                                    .child(button(
                                        t,
                                        format!("uma-growth-queue-draft-{idx}"),
                                        "Queue Card",
                                        ButtonKind::Secondary,
                                        ButtonSize::Xs,
                                        None,
                                        None,
                                        Some("Queue approval card in Daily Chat feed"),
                                        move |st: &mut WatchmanState| {
                                            st.uma_queue_social_draft_card(idx);
                                        },
                                    ))
                                    .child(button(
                                        t,
                                        format!("uma-growth-sched-draft-{idx}"),
                                        "+2h",
                                        ButtonKind::Primary,
                                        ButtonSize::Xs,
                                        None,
                                        None,
                                        Some("Quick-schedule this niche draft 2 hours from now"),
                                        move |st: &mut WatchmanState| {
                                            st.uma_quick_schedule_social_draft(idx);
                                        },
                                    )),
                            ),
                    )
                    .child(
                        text(draft.draft_text.clone())
                            .font(typo::small())
                            .color(t.content)
                            .wrap(),
                    )
                    .children((!draft.why_it_works.is_empty()).then(|| {
                        text(draft.why_it_works.clone())
                            .font(typo::small())
                            .color(t.content_faint)
                            .wrap()
                    })),
                t,
                8.0,
            ));
        }
        dc
    });

    let draft_card = neu_outset(
        col()
            .w_full()
            .px(10.0)
            .py(8.0)
            .gap(6.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(6.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "uma-growth-topic-in",
                        &s.uma.growth_topic_input,
                        "Topic or trend to draft a social post…",
                        Some(&ic::SPARKLES),
                        |st: &mut WatchmanState| &mut st.uma.growth_topic_input,
                    )))
                    .child(button(
                        t,
                        "uma-growth-draft-btn",
                        if s.uma.growth_busy { "Working…" } else { "Draft Post" },
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::SPARKLES),
                        None,
                        Some("POST /personal/draft/social"),
                        |st: &mut WatchmanState| st.uma_draft_social_post(None),
                    )),
            )
            .child(glass_input(
                t,
                kit,
                "uma-growth-draft-in",
                &s.uma.growth_draft_input,
                "Draft post text (edit before scheduling)…",
                None,
                |st: &mut WatchmanState| &mut st.uma.growth_draft_input,
            ))
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(6.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "uma-growth-when-in",
                        &s.uma.growth_when_input,
                        "When (optional ISO / e.g. 2026-12-22 09:00 or blank for next peak)",
                        Some(&ic::CLOCK),
                        |st: &mut WatchmanState| &mut st.uma.growth_when_input,
                    )))
                    .child(button(
                        t,
                        "uma-growth-schedule-btn",
                        "Schedule",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::CALENDAR),
                        None,
                        Some("POST /personal/social/schedule"),
                        |st: &mut WatchmanState| st.uma_schedule_social_post(),
                    ))
                    .child(button(
                        t,
                        "uma-growth-flush-btn",
                        "Flush Due",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::SEND),
                        None,
                        Some("POST /personal/social/schedule/flush"),
                        |st: &mut WatchmanState| st.uma_flush_scheduled_posts(),
                    )),
            ),
        t,
        8.0,
    );

    let mut topics_col = col().w_full().gap(5.0);
    if g.topics.is_empty() {
        topics_col = topics_col.child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(
                    text(if g.summary.is_empty() {
                        "No live trends loaded yet — click Refresh or ask Uma for social ideas."
                    } else {
                        g.summary.as_str()
                    })
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
                )
                .child(button(
                    t,
                    "uma-growth-ask",
                    "Ask Uma",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::SPARKLES),
                    None,
                    None,
                    |state: &mut WatchmanState| {
                        state.uma.active_drawer = None;
                        state.uma_prefill_and_send(
                            "Give me 3 high-signal social post ideas based on today's briefing.".into(),
                        );
                    },
                )),
        );
    } else {
        for (idx, topic) in g.topics.iter().take(6).enumerate() {
            let title_draft = topic.title.clone();
            let title_sig = topic.title.clone();
            topics_col = topics_col.child(neu_outset(
                row()
                    .key(format!("uma-growth-topic-{idx}"))
                    .w_full()
                    .px(9.0)
                    .py(6.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(2.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(5.0)
                                    .child(badge(t, topic.platform.to_uppercase(), t.accent))
                                    .children((!topic.delta.is_empty()).then(|| {
                                        badge(t, topic.delta.clone(), t.sage)
                                    }))
                                    .child(
                                        text(topic.title.clone())
                                            .font(typo::label())
                                            .color(t.content)
                                            .truncate(),
                                    ),
                            )
                            .children((!topic.signal.is_empty()).then(|| {
                                text(topic.signal.clone())
                                    .font(typo::small())
                                    .color(t.content_muted)
                                    .truncate()
                            })),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .child(button(
                                t,
                                format!("uma-growth-topic-draft-{idx}"),
                                "Draft",
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.uma_draft_social_post(Some(title_draft.clone()));
                                },
                            ))
                            .child(button(
                                t,
                                format!("uma-growth-topic-sig-{idx}"),
                                "Pin",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                None,
                                None,
                                Some("POST /personal/research/template/signals"),
                                move |st: &mut WatchmanState| {
                                    st.uma_push_research_signal(title_sig.clone());
                                },
                            )),
                    ),
                t,
                8.0,
            ));
        }
    }

    let scheduled_section = (!g.scheduled.is_empty()).then(|| {
        let mut sc = col().w_full().gap(4.0).child(
            text(format!("SCHEDULED QUEUE ({})", g.scheduled.len()))
                .font(typo::section_title())
                .color(t.content_faint),
        );
        for post in g.scheduled.iter().take(6) {
            let pid = post.id.clone();
            sc = sc.child(neu_outset(
                row()
                    .key(format!("uma-sched-{}", post.id))
                    .w_full()
                    .px(9.0)
                    .py(6.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(2.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(5.0)
                                    .child(badge(t, post.platform.to_uppercase(), t.accent))
                                    .child(badge(
                                        t,
                                        if post.scheduled_at.is_empty() {
                                            post.status.clone()
                                        } else {
                                            post.scheduled_at.clone()
                                        },
                                        t.sage,
                                    )),
                            )
                            .child(
                                text(post.text.clone())
                                    .font(typo::small())
                                    .color(t.content)
                                    .truncate(),
                            ),
                    )
                    .child(icon_button(
                        t,
                        format!("uma-sched-del-{}", post.id),
                        &ic::TRASH2,
                        "Delete scheduled post",
                        22.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| st.uma_delete_scheduled_post(pid.clone()),
                    )),
                t,
                8.0,
            ));
        }
        sc
    });

    // Mount niche research config + ready auto-researched drafts ahead of manual editor & queue.
    let body = col()
        .key("uma-growth-body")
        .w_full()
        .max_h(460.0)
        .scroll(ScrollSpec::default())
        .px(12.0)
        .py(10.0)
        .gap(8.0)
        .child(el().key("uma-growth-platforms").w_full().child(platforms_row))
        .children(s.uma.growth_notice.as_ref().map(|n| {
            text(n.clone())
                .key("uma-growth-notice")
                .font(typo::small())
                .color(t.accent)
                .wrap()
        }))
        .child(el().key("uma-growth-niche-card").w_full().child(niche_card))
        .children(best_times_el.map(|b| el().key("uma-growth-best-times").w_full().child(b)))
        .children(
            ready_drafts_section
                .map(|rd| el().key("uma-growth-ready-drafts").w_full().child(rd)),
        )
        .child(el().key("uma-growth-draft-card").w_full().child(draft_card))
        .children(scheduled_section.map(|sc| el().key("uma-growth-sched-sec").w_full().child(sc)))
        .child(el().key("uma-growth-topics-col").w_full().child(topics_col));

    col()
        .key("uma-growth-drawer")
        .w_full()
        .child(drawer_header(
            t,
            &ic::CHART_BREAKOUT_SQUARE,
            "Social Growth Copilot & Scheduler",
            Some(header_right),
        ))
        .child(glass_divider(t))
        .child(body)
}

#[cfg(test)]
mod tests {
    use crate::state::{Page, UmaDrawer, WatchmanState};
    use rune::{Env, Runtime};

    /// Verifies Proactive Alerts drawer renders configured DNA holdings and Edit assets button.
    /// Topic: tests
    #[test]
    fn alerts_drawer_renders_watched_holdings_and_edit_button() {
        // Initialize state on Page::Chat using struct-update syntax for clippy cleanliness.
        let mut st = WatchmanState { page: Page::Chat, ..WatchmanState::default() };
        st.uma.active_drawer = Some(UmaDrawer::Alerts);
        // Build watched BTC holding with struct-update syntax (satisfies clippy field_reassign_with_default).
        let mut h = watchman_engine::DnaHoldingRecord {
            id: "hold-btc".into(),
            symbol: "BTC".into(),
            name: "Bitcoin".into(),
            status: "active".into(),
            ..watchman_engine::DnaHoldingRecord::default()
        };
        h.watch_rules.pct_move_24h = Some(6.0);
        st.dna.snapshot.dna_interests_holdings.push(h);
        let mut rt = Runtime::new(st, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        assert!(rt.find("uma-alerts-check-now").is_some());
        assert!(rt.find("uma-alerts-edit-assets").is_some());
    }
}
