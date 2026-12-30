//! Centralized Per-Project Coding Board (`project_board::view`):
//! Unifies Proxy, Auditor & Checker issue debates, Insi checks/commit handoffs,
//! Orchestrator Lead & Subagent job updates, Heartbeat status, and Owner `@tag`
//! messages into one strictly per-project shared room (zero cross-project bleed).

#![forbid(unsafe_code)]

use rune::{Color, El, Key, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{audit_on_for, project_board_id, same_project_ref};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, chip_button, glass_box, glass_card, glass_divider,
    glass_icon, glass_popover, glass_textarea, icon_button, menu_divider, menu_header, menu_item,
    neu_outset, neu_raised, status_dot, toggle_switch, wrap_row,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::composer::voice_controls;
use crate::state::project_board::{BOARD_PARTICIPANTS, extract_board_tags};
use crate::state::{BuiltinSelection, Page, WatchmanState};

struct BoardEntry {
    id: String,
    at: i64,
    from_id: &'static str,
    from_label: String,
    to_label: String,
    status: String,
    pending: bool,
    status_urgent: bool,
    status_ok: bool,
    title: String,
    body: String,
    tags: Vec<&'static str>,
    card_token: Option<String>,
    post_id: Option<String>,
}

/// Renders the centralized per-project board combining approvals, auditor rounds, Insi runs, and feed posts.
/// Topic: project board
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let proj_name = s
        .current_project()
        .map(|p| s.project_display_name(p))
        .unwrap_or_else(|| "Project".into());
    let proj_path = s
        .current_project()
        .map(|p| p.path.trim().to_string())
        .unwrap_or_default();

    let entries = collect_project_entries(s, &proj_path);
    let compact = s.session_composer_width() < 580.0;
    let header = header_bar(s, t, kit, overlays, &proj_name, &proj_path, &entries, compact);
    let tabs_bar = status_tabs_bar(s, t, &proj_path, &entries, compact);

    let active_filter = s.project_board.filter.as_str();
    let status_filter = s.project_board.status_filter.as_str();
    let visible: Vec<&BoardEntry> = entries
        .iter()
        .filter(|e| {
            let role_ok = active_filter == "all"
                || e.from_id == active_filter
                || e.tags.contains(&active_filter);
            let status_ok = match status_filter {
                "pending" => e.pending,
                "completed" => !e.pending,
                _ => true,
            };
            role_ok && status_ok
        })
        .collect();

    let mut feed = col()
        .key("proj-board-feed")
        .w_full()
        .max_w(860.0)
        .min_w(0.0)
        .gap(10.0);

    // Tailor the empty-state guidance to the active Pending/Completed tab so completed history stays discoverable.
    let pending_total = entries.iter().filter(|e| e.pending).count();
    let done_total = entries.len().saturating_sub(pending_total);
    if visible.is_empty() {
        let (empty_title, empty_desc) = match status_filter {
            "pending" if done_total > 0 => (
                "All caught up — no pending items on this board.".to_string(),
                format!(
                    "{done_total} completed item(s) are archived in the Completed tab (you can review or clear them there)."
                ),
            ),
            "completed" => (
                "No completed items on this board.".to_string(),
                "Completed agent pings, resolved findings, and finished checks appear here and can be cleared anytime.".to_string(),
            ),
            _ => (
                "No agent communication on this board yet.".to_string(),
                "Auditor findings, Proxy decisions, Insi checks, Orchestrator & Subagent updates, and @tagged messages for this project appear here automatically.".to_string(),
            ),
        };
        feed = feed.child(glass_card(
            t,
            col()
                .w_full()
                .min_w(0.0)
                .padding(18.0)
                .gap(6.0)
                .child(text(empty_title).font(typo::label()).color(t.content))
                .child(
                    text(empty_desc)
                        .font(typo::small())
                        .color(t.content_muted)
                        .w_full()
                        .wrap(),
                ),
        ));
    } else {
        for entry in visible {
            feed = feed.child(entry_card(entry, t));
        }
    }

    let composer = composer_bar(s, t, kit, overlays, &proj_name, &proj_path, compact);

    col()
        .key("page-project-board")
        .w(0.0)
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .min_h(0.0)
        .h_full()
        .clip_x()
        .child(header)
        .child(glass_divider(t))
        .child(tabs_bar)
        .child(glass_divider(t))
        .child(
            col()
                .key("proj-board-scroll")
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .w_full()
                .items_center()
                .px(if compact { 10.0 } else { 24.0 })
                .py(14.0)
                .scroll(ScrollSpec::default())
                .child(feed),
        )
        .child(composer)
}

#[allow(clippy::too_many_arguments)]
/// Topic: project board header
/// Renders the Project Board header bar with isolated channel chips, live Insi status, and filter controls.
fn header_bar(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    proj_name: &str,
    proj_path: &str,
    entries: &[BoardEntry],
    compact: bool,
) -> El {
    let proj_aud = proj_path.to_string();
    let board_id = project_board_id(proj_path);
    let pending_cnt = entries.iter().filter(|e| e.pending).count();
    let done_cnt = entries.len().saturating_sub(pending_cnt);

    // 1. Unified Filter dropdown (Status + @Participants in ONE clean menu)
    let filter_summary = match (
        s.project_board.status_filter.as_str(),
        s.project_board.filter.as_str(),
    ) {
        ("all", "all") => format!("All ({})", entries.len()),
        ("pending", "all") => format!("Pending ({pending_cnt})"),
        ("completed", "all") => format!("Completed ({done_cnt})"),
        ("all", who) => format!("@{who}"),
        (st_f, who) => format!("{st_f} · @{who}"),
    };
    let filter_active =
        s.project_board.status_filter != "all" || s.project_board.filter != "all";
    let filter_trigger = row()
        .key("proj-board-filter-btn")
        .role("button")
        .label(format!("Filter: {filter_summary}"))
        .help(format!("Filter board items ({filter_summary})"))
        .h(26.0)
        .px(if compact { 7.0 } else { 9.0 })
        .center_y()
        .gap(5.0)
        .radius(dim::RADIUS_CHIP)
        .fill(if filter_active || s.project_board.filter_dd_open {
            t.accent.alpha(0.14)
        } else {
            t.content.alpha(0.05)
        })
        .border(
            t.hair,
            if filter_active {
                t.accent.alpha(0.45)
            } else {
                t.stroke
            },
        )
        .hover(t.selection_subtle)
        .on_press(|st: &mut WatchmanState| {
            let next = !st.project_board.filter_dd_open;
            st.close_popovers();
            st.project_board.filter_dd_open = next;
        })
        .child(glass_icon(
            t,
            &ic::LIST_FILTER,
            12.0,
            if filter_active { t.accent } else { t.content_muted },
        ))
        .children((!compact).then(|| {
            text(filter_summary.clone())
                .font(typo::badge())
                .color(if filter_active { t.content } else { t.content_secondary })
        }))
        .child(glass_icon(t, &ic::CHEVRON_DOWN, 11.0, t.content_faint));

    let mut filter_menu = col()
        .key("proj-board-filters")
        .w_full()
        .max_h(340.0)
        .scroll(ScrollSpec::default())
        .padding(4.0)
        .gap(1.0)
        .child(menu_header(t, "STATUS"));
    for (sid, slbl, cnt) in [
        ("all", "All items", entries.len()),
        ("pending", "Pending", pending_cnt),
        ("completed", "Completed", done_cnt),
    ] {
        let active = s.project_board.status_filter == sid;
        let sid_owned = sid.to_string();
        let cnt_str = cnt.to_string();
        filter_menu = filter_menu.child(menu_item(
            t,
            format!("proj-board-st-{sid}"),
            slbl,
            None,
            None,
            active,
            false,
            Some(cnt_str.as_str()),
            move |st: &mut WatchmanState| {
                st.project_board.status_filter = sid_owned.clone();
                st.project_board.filter_dd_open = false;
            },
        ));
    }
    filter_menu = filter_menu
        .child(menu_divider(t))
        .child(menu_header(t, "PARTICIPANT"))
        .child(menu_item(
            t,
            "proj-board-f-all",
            "Everyone",
            None,
            Some(&ic::USERS),
            s.project_board.filter == "all",
            false,
            None,
            |st: &mut WatchmanState| {
                st.project_board.filter = "all".into();
                st.project_board.filter_dd_open = false;
            },
        ));
    for &(id, lbl) in BOARD_PARTICIPANTS {
        if id == "all" {
            continue;
        }
        let cnt = entries
            .iter()
            .filter(|e| e.from_id == id || e.tags.contains(&id))
            .count();
        let active = s.project_board.filter == id;
        let id_owned = id.to_string();
        let cnt_s = (cnt > 0).then(|| cnt.to_string());
        filter_menu = filter_menu.child(menu_item(
            t,
            format!("proj-board-f-{id}"),
            lbl,
            None,
            None,
            active,
            false,
            cnt_s.as_deref(),
            move |st: &mut WatchmanState| {
                st.project_board.filter = if st.project_board.filter == id_owned {
                    "all".into()
                } else {
                    id_owned.clone()
                };
                st.project_board.filter_dd_open = false;
            },
        ));
    }

    let filter_pop = glass_popover(
        "proj-board-filter-pop",
        t,
        kit,
        overlays,
        s.project_board.filter_dd_open,
        Placement::BottomEnd,
        220.0,
        filter_trigger,
        filter_menu,
        |st: &mut WatchmanState| st.project_board.filter_dd_open = false,
    );

    // 2. Unified Channels & Controls popover (tucks all 7 health/toggle items cleanly out of sight)
    let brief = s
        .auto
        .proxy_config
        .briefs
        .iter()
        .find(|b| !proj_path.is_empty() && same_project_ref(&b.project, proj_path));
    let watch_on = brief.map(|b| b.watch_agent).unwrap_or(true);
    let handoff_on = brief.map(|b| b.handoff).unwrap_or(true);
    let proxy_model = brief
        .and_then(|b| b.decision.as_ref())
        .map(|d| {
            if d.model.trim().is_empty() {
                "Neon · Low".into()
            } else {
                let eff = if d.effort.trim().is_empty() {
                    "low"
                } else {
                    d.effort.trim()
                };
                format!("{} · {}", watchman_engine::pretty_model_label(&d.model), eff)
            }
        })
        .unwrap_or_else(|| "Neon · Low".into());
    let aud_on = !proj_path.is_empty() && audit_on_for(&s.auto.audit_state.settings, proj_path);
    let open_findings = s
        .auto
        .findings
        .iter()
        .filter(|f| f.status != "resolved" && f.status != "dismissed")
        .count();
    let subagent_count: usize = s
        .sessions
        .iter()
        .filter(|sess| !proj_path.is_empty() && same_project_ref(&sess.project_path, proj_path))
        .map(|sess| sess.subagents.len())
        .sum();
    // Surface live running or already-completed Insi runs in the Board controls summary instead of stale failures.
    let insi_completed_on_board = s.auto.insi_report.as_ref().is_some_and(|rep| {
        s.auto.proxy_chat.feed.iter().any(|p| {
            p.kind == "completed"
                && p.reply_to.starts_with("insi-")
                && !p.project.trim().is_empty()
                && project_board_id(&p.project) == board_id
                && (rep.last_at <= 0 || p.at >= rep.last_at)
        })
    });
    let insi_lbl = if s.auto.insi_busy {
        "Running checks…".into()
    } else {
        s.auto
            .insi_report
            .as_ref()
            .map(|r| {
                if r.state_status.eq_ignore_ascii_case("running") {
                    "Running checks…".into()
                } else {
                    let low = r.last_outcome.to_ascii_lowercase();
                    if low.contains("fail") || low.contains("could not") {
                        if insi_completed_on_board {
                            "Completed".into()
                        } else {
                            "Needs commit / check".into()
                        }
                    } else if !r.checks.is_empty() {
                        let pass = r.checks.iter().filter(|c| c.passed).count();
                        format!("{pass}/{} checks passed", r.checks.len())
                    } else {
                        "Ready".into()
                    }
                }
            })
            .unwrap_or_else(|| "Idle".into())
    };

    let status_dot_col = if watch_on && handoff_on {
        t.sage
    } else {
        t.content_faint
    };
    let status_trigger = row()
        .key("proj-board-status-btn")
        .role("button")
        .label("Board channels & controls")
        .help(format!(
            "Board channels ({board_id}) · Watch: {} · Handoff: {} · Proxy: {proxy_model}",
            if watch_on { "ON" } else { "OFF" },
            if handoff_on { "ON" } else { "OFF" },
        ))
        .h(26.0)
        .px(if compact { 7.0 } else { 9.0 })
        .center_y()
        .gap(5.0)
        .radius(dim::RADIUS_CHIP)
        .fill(if s.project_board.status_pop_open {
            t.selection_subtle
        } else {
            t.content.alpha(0.05)
        })
        .border(t.hair, t.stroke)
        .hover(t.selection_subtle)
        .on_press(|st: &mut WatchmanState| {
            let next = !st.project_board.status_pop_open;
            st.close_popovers();
            st.project_board.status_pop_open = next;
        })
        .child(status_dot(status_dot_col, 6.0, None))
        .children((!compact).then(|| {
            text("Channels")
                .font(typo::badge())
                .color(t.content_secondary)
        }))
        .child(glass_icon(t, &ic::CHEVRON_DOWN, 11.0, t.content_faint));

    let proj_for_proxy = proj_path.to_string();
    let proj_for_auditor = proj_path.to_string();
    let status_menu = col()
        .key("proj-board-health")
        .w_full()
        .padding(8.0)
        .gap(6.0)
        .child(menu_header(t, "BOARD CHANNELS"))
        .child(
            row()
                .w_full()
                .px(4.0)
                .center_y()
                .justify_between()
                .child(text("Watch agent").font(typo::small()).color(t.content))
                .child(toggle_switch(
                    t,
                    "proj-board-pill-watch",
                    "Watch agent",
                    watch_on,
                    |st: &mut WatchmanState| st.toggle_project_board_proxy_flag("watch_agent"),
                )),
        )
        .child(
            row()
                .w_full()
                .px(4.0)
                .center_y()
                .justify_between()
                .child(text("Handoff").font(typo::small()).color(t.content))
                .child(toggle_switch(
                    t,
                    "proj-board-pill-handoff",
                    "Handoff",
                    handoff_on,
                    |st: &mut WatchmanState| st.toggle_project_board_proxy_flag("handoff"),
                )),
        )
        .child(menu_divider(t))
        .child(status_kv_row(t, "Proxy", proxy_model, t.accent))
        .child(status_kv_row(
            t,
            "Auditor",
            format!("{} ({open_findings} open)", if aud_on { "ON" } else { "Off" }),
            if aud_on { t.sage } else { t.content_faint },
        ))
        .child(status_kv_row(t, "Insi", insi_lbl, t.content_secondary))
        .child(status_kv_row(
            t,
            "Subagents",
            format!("{subagent_count} · {}m heartbeat", s.agents_full.prefs.heartbeat_mins),
            t.content_muted,
        ))
        .children((!board_id.is_empty()).then(|| {
            status_kv_row(t, "Board ID", board_id.clone(), t.content_faint)
        }))
        .child(menu_divider(t))
        .child(menu_item(
            t,
            "proj-board-open-proxy",
            "Proxy & Roadmap",
            Some("Edit milestones, PRD & rules in Proxy"),
            Some(&ic::LAYERS),
            false,
            false,
            None,
            move |st: &mut WatchmanState| {
                st.project_board.status_pop_open = false;
                st.project_board.open = false;
                st.navigate(Page::Automations);
                if !proj_for_proxy.is_empty() {
                    st.open_builtin_selection(Some(BuiltinSelection::Proxy(Some(
                        proj_for_proxy.clone(),
                    ))));
                    st.auto.proxy_chat_open = false;
                    st.refresh_automations();
                }
            },
        ))
        .child(menu_item(
            t,
            "proj-board-open-auditor",
            "Auditor settings",
            Some("Configure code auditor & Insi"),
            Some(&ic::SHIELD),
            false,
            false,
            None,
            move |st: &mut WatchmanState| {
                st.project_board.status_pop_open = false;
                st.project_board.open = false;
                st.navigate(Page::Automations);
                if !proj_for_auditor.is_empty() {
                    st.open_builtin_selection(Some(BuiltinSelection::Auditor(Some(
                        proj_for_auditor.clone(),
                    ))));
                    st.auto.auditor_tab = crate::state::AuditorViewTab::Settings;
                }
            },
        ));

    let status_pop = glass_popover(
        "proj-board-status-pop",
        t,
        kit,
        overlays,
        s.project_board.status_pop_open,
        Placement::BottomEnd,
        276.0,
        status_trigger,
        status_menu,
        |st: &mut WatchmanState| st.project_board.status_pop_open = false,
    );

    row()
        .key("proj-board-header")
        .w_full()
        .min_w(0.0)
        .h(44.0)
        .px(if compact { 10.0 } else { 14.0 })
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(7.0)
                .child(if compact {
                    icon_button(
                        t,
                        "proj-board-back",
                        &ic::ARROW_LEFT,
                        "Return to coding session",
                        26.0,
                        false,
                        false,
                        |st: &mut WatchmanState| st.close_project_board(),
                    )
                } else {
                    button(
                        t,
                        "proj-board-back",
                        "Sessions",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::ARROW_LEFT),
                        None,
                        Some("Return to coding session"),
                        |st: &mut WatchmanState| st.close_project_board(),
                    )
                })
                .child(
                    el().help(format!("Isolated board ({board_id}) — locked to {proj_path}"))
                        .child(glass_icon(t, &ic::MESSAGE_SQUARE, 14.5, t.accent)),
                )
                .child(
                    text(format!("{proj_name} · Project Board"))
                        .font(typo::label())
                        .color(t.content)
                        .min_w(0.0)
                        .shrink()
                        .truncate(),
                ),
        )
        .child(
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(5.0)
                .child(filter_pop)
                .child(status_pop)
                .child(icon_button(
                    t,
                    "proj-board-run-insi",
                    &ic::PLAY,
                    if s.auto.insi_busy {
                        "Insi check running…"
                    } else {
                        "Run Insi check now"
                    },
                    26.0,
                    s.auto.insi_busy,
                    false,
                    move |st: &mut WatchmanState| {
                        st.auto.auditor_draft.project = proj_aud.clone();
                        st.run_insi_now_action();
                    },
                ))
                .child(icon_button(
                    t,
                    "proj-board-refresh",
                    &ic::REFRESH_CW,
                    if s.project_board.loading {
                        "Syncing board…"
                    } else {
                        "Refresh board"
                    },
                    26.0,
                    s.project_board.loading,
                    false,
                    |st: &mut WatchmanState| st.refresh_project_board_live(),
                )),
        )
}

/// Topic: project board status tab bar
/// Dedicated Pending / Completed tab strip with one-click Clear Completed action so the main
/// header never overflows narrow viewports while keeping completed messages cleanly separated.
fn status_tabs_bar(
    s: &WatchmanState,
    t: &WatchmanTheme,
    proj_path: &str,
    entries: &[BoardEntry],
    compact: bool,
) -> El {
    let pending_cnt = entries.iter().filter(|e| e.pending).count();
    let completed_ids: Vec<String> = entries
        .iter()
        .filter(|e| !e.pending)
        .map(|e| e.id.clone())
        .collect();
    let done_cnt = completed_ids.len();
    let proj_clear = proj_path.to_string();

    row()
        .key("proj-board-status-tabs")
        .w_full()
        .min_w(0.0)
        .h(34.0)
        .px(if compact { 10.0 } else { 14.0 })
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(4.0)
                .child(board_status_tab(
                    t,
                    "proj-board-tab-pending",
                    format!("Pending ({pending_cnt})"),
                    "Show active pending items",
                    s.project_board.status_filter == "pending",
                    |st: &mut WatchmanState| st.project_board.status_filter = "pending".into(),
                ))
                .child(board_status_tab(
                    t,
                    "proj-board-tab-completed",
                    format!("Completed ({done_cnt})"),
                    "Show completed board items",
                    s.project_board.status_filter == "completed",
                    |st: &mut WatchmanState| st.project_board.status_filter = "completed".into(),
                )),
        )
        .children((done_cnt > 0).then(|| {
            let ids_clear = completed_ids.clone();
            button(
                t,
                "proj-board-clear-done",
                if compact { "Clear" } else { "Clear completed" },
                ButtonKind::Ghost,
                ButtonSize::Xs,
                Some(&ic::TRASH2),
                None,
                Some("Clear completed messages from this board"),
                move |st: &mut WatchmanState| {
                    st.clear_completed_board_entries(&proj_clear, ids_clear.clone());
                },
            )
        }))
}

/// Topic: project board header tabs
/// Renders one rectangular segmented tab button (`Pending` / `Completed`) inside the board tab bar.
fn board_status_tab(
    t: &WatchmanTheme,
    key: &'static str,
    label: String,
    tip: &'static str,
    active: bool,
    on_press: impl Fn(&mut WatchmanState) + 'static,
) -> El {
    row()
        .key(key)
        .role("button")
        .label(label.clone())
        .help(tip)
        .h(22.0)
        .px(8.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .fill(if active { t.selection } else { Color::TRANSPARENT })
        .hover(t.selection_subtle)
        .on_press(on_press)
        .child(
            text(label)
                .font(typo::badge())
                .color(if active { t.content } else { t.content_muted }),
        )
}

fn status_kv_row(t: &WatchmanTheme, k: &str, v: String, v_col: Color) -> El {
    row()
        .w_full()
        .px(4.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(text(k).font(typo::badge()).color(t.content_faint))
        .child(
            text(v)
                .font(typo::badge())
                .color(v_col)
                .min_w(0.0)
                .shrink()
                .truncate(),
        )
}

/// Renders one communication board entry card with clipped header, actor badge, and status pill.
/// Topic: project board
fn entry_card(entry: &BoardEntry, t: &WatchmanTheme) -> El {
    let status_col = if entry.status_urgent {
        t.danger
    } else if entry.status_ok {
        t.sage
    } else {
        t.accent
    };
    let actor_col = match entry.from_id {
        "auditor" => t.skill,
        "proxy" => t.accent,
        "insi" => t.sage,
        "subagent" | "orchestrator" => t.accent,
        "heartbeat" => t.content_secondary,
        _ => t.content,
    };

    let mut card = col()
        .key(entry.id.clone())
        .w_full()
        .min_w(0.0)
        .clip_x()
        .padding(12.0)
        .gap(6.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .flex_wrap()
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(status_dot(actor_col, 7.0, None))
                        .child(
                            text(entry.from_label.clone())
                                .font(typo::label())
                                .color(actor_col)
                                .min_w(0.0)
                                .shrink()
                                .truncate(),
                        )
                        .child(text("→").font(typo::badge()).color(t.content_faint))
                        .child(
                            text(entry.to_label.clone())
                                .font(typo::small())
                                .color(t.content_secondary)
                                .min_w(0.0)
                                .shrink()
                                .truncate(),
                        ),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(5.0)
                        .child(badge(
                            t,
                            if entry.pending { "Pending" } else { "Completed" },
                            if entry.pending { t.accent } else { t.sage },
                        ))
                        .children((!entry.status.trim().is_empty()).then(|| {
                            badge(t, entry.status.clone(), status_col)
                        })),
                ),
        )
        .children((!entry.title.trim().is_empty()).then(|| {
            text(entry.title.clone())
                .font(typo::body_medium())
                .color(t.content)
                .w_full()
                .min_w(0.0)
                .wrap()
        }))
        .children((!entry.body.trim().is_empty()).then(|| {
            text(entry.body.clone())
                .font(typo::small())
                .color(t.content_secondary)
                .w_full()
                .min_w(0.0)
                .wrap()
        }));

    if !entry.tags.is_empty() {
        let mut trow = wrap_row(5.0).w_full();
        for &tg in &entry.tags {
            trow = trow.child(badge(t, format!("@{tg}"), t.accent));
        }
        card = card.child(trow);
    }

    if let Some(ref tok) = entry.card_token {
        let tok_a = tok.clone();
        let tok_d = tok.clone();
        card = card.child(
            wrap_row(6.0)
                .pt(2.0)
                .child(button(
                    t,
                    format!("pb-approve-{tok}"),
                    "Approve",
                    ButtonKind::Primary,
                    ButtonSize::Xs,
                    Some(&ic::CHECK),
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                        st.decide_floating_card_action(tok_a.clone(), "approve", String::new(), pin);
                    },
                ))
                .child(button(
                    t,
                    format!("pb-dismiss-{tok}"),
                    "Dismiss",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::CLOSE),
                    None,
                    None,
                    move |st: &mut WatchmanState| {
                        let pin = st.notices_ui.card_pin_input.text.trim().to_string();
                        st.decide_floating_card_action(tok_d.clone(), "dismiss", String::new(), pin);
                    },
                )),
        );
    }

    if entry.pending
        && let Some(ref pid) = entry.post_id
    {
        let pid_done = pid.clone();
        card = card.child(
            wrap_row(6.0).pt(2.0).child(button(
                t,
                format!("pb-complete-{pid}"),
                "Mark completed",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                Some(&ic::CHECK),
                None,
                Some("Mark Completed so future heartbeats stop pinging this item"),
                move |st: &mut WatchmanState| st.complete_project_board_item(pid_done.clone()),
            )),
        );
    }

    neu_raised(card, t, 10.0)
}

/// Exact Company-Page glass composer (`company_composer_dock` 1:1 styling):
/// centered `max_w(860)` curved `glass_box`, top board badge + orb, transparent auto-growing
/// `glass_textarea`, bottom `+` `@tag` popover + ModelPicker + Voice + sculpted Send button.
fn composer_bar(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    proj_name: &str,
    proj_path: &str,
    compact: bool,
) -> El {
    let board_id = project_board_id(proj_path);
    let plus_trigger = icon_button(
        t,
        "proj-board-tag-btn",
        &ic::PLUS,
        "Mention an agent on this Project Board",
        26.0,
        s.project_board.tag_pop_open,
        false,
        |st: &mut WatchmanState| {
            let next = !st.project_board.tag_pop_open;
            st.close_popovers();
            st.project_board.tag_pop_open = next;
        },
    );

    let mut tag_menu = col()
        .key("proj-board-tag-popover")
        .w_full()
        .padding(4.0)
        .gap(2.0)
        .child(menu_header(t, "TAG AGENT ON BOARD"));
    for &(id, mention) in BOARD_PARTICIPANTS {
        if id == "all" {
            continue;
        }
        let desc = match id {
            "proxy" => "Ping Proxy reviewer & coordinator",
            "auditor" => "Ping Code Auditor for review",
            "insi" => "Ping Insi static & test runner",
            "orchestrator" => "Ping Orchestrator lead",
            "subagent" => "Ping active subagent workers",
            "coder" => "Ping active coding session",
            "heartbeat" => "Attach heartbeat check",
            _ => "Mention on board",
        };
        tag_menu = tag_menu.child(menu_item(
            t,
            format!("proj-board-tag-{id}"),
            mention,
            Some(desc),
            Some(&ic::TAGS),
            false,
            false,
            None,
            move |st: &mut WatchmanState| {
                st.insert_project_board_tag(mention);
                st.project_board.tag_pop_open = false;
            },
        ));
    }

    let tag_chip = chip_button(
        t,
        "proj-board-tag-chip",
        if compact { "" } else { "@ Tag" },
        Some(&ic::TAGS),
        s.project_board.tag_pop_open,
        "Tag @proxy, @auditor, @insi, @coder on this board",
        |st: &mut WatchmanState| {
            let next = !st.project_board.tag_pop_open;
            st.close_popovers();
            st.project_board.tag_pop_open = next;
        },
    );

    let plus_pop = glass_popover(
        "proj-board-tag-pop",
        t,
        kit,
        overlays,
        s.project_board.tag_pop_open,
        Placement::TopStart,
        252.0,
        row()
            .min_w(0.0)
            .center_y()
            .gap(4.0)
            .child(plus_trigger)
            .child(tag_chip),
        tag_menu,
        |st: &mut WatchmanState| st.project_board.tag_pop_open = false,
    );

    let voice_group = voice_controls(s, t, kit, overlays);
    let has_text = !s.project_board.input.text.trim().is_empty();

    let send_btn_base = el()
        .key("proj-board-send")
        .role("button")
        .label(if s.project_board.sending {
            "Sending…"
        } else {
            "Send"
        })
        .help("Post message to Project Board (Enter)")
        .size(27.0, 27.0)
        .center()
        .hover(t.selection)
        .press(t.selection_strong)
        .on_press(|st: &mut WatchmanState| st.send_project_board_message())
        .child(glass_icon(
            t,
            &ic::ARROW_UP,
            13.5,
            if has_text { t.content } else { t.content_muted },
        ));
    let send_btn = if has_text {
        neu_raised(send_btn_base, t, 8.0)
    } else {
        neu_outset(send_btn_base, t, 8.0)
    };

    let composer_top = row()
        .key("proj-board-composer-top")
        .w_full()
        .px(12.0)
        .pt(8.0)
        .pb(0.0)
        .center_y()
        .justify_between()
        .child(
            row()
                .center_y()
                .gap(5.0)
                .help(format!("Isolated board ({board_id}) — {proj_path}"))
                .child(glass_icon(t, &ic::SHIELD, 12.0, t.sage))
                .child(
                    text(format!("{proj_name} · Project Board"))
                        .font(typo::badge())
                        .color(t.sage)
                        .truncate(),
                ),
        )
        .child(crate::shell::voice_help::composer_orb(
            s,
            t,
            kit,
            overlays,
            "workspace",
            "proj-board-help-btn",
        ));

    let composer_inner = col()
        .key("proj-board-composer-box")
        .w_full()
        .child(composer_top)
        .child(el().w_full().px(10.0).py(4.0).child(glass_textarea(
            kit,
            &s.project_board.input,
            "Message the Project Board or @tag @proxy @auditor @insi @coder…",
            1,
            6,
            |st: &mut WatchmanState| &mut st.project_board.input,
            |st: &mut WatchmanState, ev, _| {
                if ev.key == Key::Enter && !ev.mods.shift {
                    st.send_project_board_message();
                    return true;
                }
                false
            },
        )))
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .px(if compact { 8.0 } else { 10.0 })
                .pb(8.0)
                .pt(2.0)
                .center_y()
                .justify_between()
                .gap(4.0)
                .child(plus_pop)
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(if compact { 3.0 } else { 4.0 })
                        .child(voice_group)
                        .child(send_btn),
                ),
        );

    col()
        .key("proj-board-composer")
        .w_full()
        .min_w(0.0)
        .items_center()
        .px(if compact { 10.0 } else { 24.0 })
        .pb(14.0)
        .pt(6.0)
        .child(
            el().w_full()
                .max_w(860.0)
                .child(glass_box(t, 12.0, composer_inner)),
        )
}

/// Collects strictly project-isolated board entries (approvals, tasks, auditor findings, posts).
/// Topic: project board
fn collect_project_entries(s: &WatchmanState, proj_path: &str) -> Vec<BoardEntry> {
    let mut out: Vec<BoardEntry> = Vec::new();
    let active_board_id = project_board_id(proj_path);
    if active_board_id.is_empty() {
        return out;
    }
    let cache_matches_project = s.project_board.last_loaded_project.trim().is_empty()
        || project_board_id(&s.project_board.last_loaded_project) == active_board_id;

    // 1. Live pending Owner / Proxy approval & escalation cards strictly for THIS board_id
    //    (NEVER match empty `c.project` or bare folder basename — zero cross-project bleed!)
    for c in &s.notices_ui.pending_cards {
        if project_board_id(&c.project) != active_board_id {
            continue;
        }
        let body = if !c.proxy_note.trim().is_empty() {
            format!("Proxy note: {}\n{}", c.proxy_note.trim(), c.detail.trim())
        } else {
            c.detail.clone()
        };
        // Mirror `IncordCardToasts.tsx` / `decisionCards.ts::cardMove` so Project Board status
        // shows "Proxy is on it" or "Proxy ↔ agent · N/4" while Proxy handles the card and only
        // switches to "Your call" once Proxy escalates it (replacing the old dead `held` check).
        let proxy_watching = s.is_proxy_on_for(&c.project);
        let proxy_lvl = crate::shell::notices::proxy_authority_level_for(s, &c.project);
        let (mv, move_lbl) =
            crate::shell::notices::owner_card_move_label(c, proxy_watching, proxy_lvl);
        out.push(BoardEntry {
            id: format!("pb-card-{}", c.token),
            at: c.created_at.max(1),
            from_id: "proxy",
            from_label: "Proxy".into(),
            to_label: "Owner & Coder".into(),
            status: move_lbl,
            pending: true,
            status_urgent: mv == crate::shell::notices::OwnerCardMove::Owner,
            status_ok: false,
            title: c.title.clone(),
            body,
            tags: vec!["proxy", "coder"],
            card_token: Some(c.token.clone()),
            post_id: None,
        });
    }

    // 2. Auditor ↔ Checker ↔ Coding Agent findings & rounds (gated to active board_id!)
    // Surface ALL sev 3+ issues (including static complexity/fan-out, bugs, security, watch,
    // Insi, and AI Auditor); only non-blocking sev 1–2 static length metrics stay in Static Checks.
    if cache_matches_project {
        for (idx, f) in s.auto.findings.iter().enumerate() {
            let is_low_sev_static = f.severity < 3
                && f.category.eq_ignore_ascii_case("improvement")
                && f.rounds
                    .first()
                    .is_some_and(|r| r.author.eq_ignore_ascii_case("static_sensor"));
            if is_low_sev_static {
                continue;
            }
            let mut debate = String::new();
            for r in &f.rounds {
                if !r.text.trim().is_empty() {
                    if !debate.is_empty() {
                        debate.push('\n');
                    }
                    debate.push_str(&format!("• {}: {}", r.author, r.text.trim()));
                }
            }
            let resolved =
                f.status == "resolved" || f.status == "withdrawn" || f.status == "dismissed";
            out.push(BoardEntry {
                id: format!("pb-find-{}-{idx}", f.id),
                at: if f.updated_at > 0 { f.updated_at } else { 2_000_000_000 - idx as i64 },
                from_id: "auditor",
                from_label: "Auditor ↔ Checker".into(),
                to_label: "Coding Agent".into(),
                status: format!("sev {} · {}", f.severity, f.status),
                pending: !resolved,
                status_urgent: !resolved && f.severity >= 4,
                status_ok: resolved,
                title: if f.symbol.trim().is_empty() {
                    format!("{} ({})", f.file, f.category)
                } else {
                    format!("{} :: {} ({})", f.file, f.symbol, f.category)
                },
                body: debate,
                tags: vec!["auditor", "coder"],
                card_token: None,
                post_id: None,
            });
        }
    }

    // 3. Orchestrator Lead & Subagent jobs on THIS project (centralized right on the board!)
    for sess in &s.sessions {
        if !proj_path.is_empty() && !same_project_ref(&sess.project_path, proj_path) {
            continue;
        }
        let mut emitted_task_ids: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        if let Some(ref run) = sess.orch_run {
            let body = run
                .awaiting_lead_prompt
                .as_deref()
                .or(run.error.as_deref())
                .unwrap_or("Orchestrator run active on this project")
                .to_string();
            // Treat finished, stopped, and cancelled orchestration runs as completed (never pending).
            let done = matches!(
                run.status.as_str(),
                "completed" | "finished" | "done" | "stopped" | "cancelled" | "canceled"
            );
            out.push(BoardEntry {
                id: format!("pb-orch-{}", run.run_id),
                at: 1_960_000_000,
                from_id: "orchestrator",
                from_label: "Orchestrator".into(),
                to_label: "Subagents & Board".into(),
                status: run.status.clone(),
                pending: !done,
                status_urgent: run.error.is_some(),
                status_ok: done,
                title: format!("Run {} ({} tasks)", run.run_id, run.tasks.len()),
                body,
                tags: vec!["orchestrator", "subagent"],
                card_token: None,
                post_id: None,
            });
            for (ti, task) in run.tasks.iter().enumerate() {
                emitted_task_ids.insert(task.task_id.clone());
                let st_low = task.status.to_ascii_lowercase();
                // Treat cancelled/stopped/skipped worker tasks as non-pending so finished runs
                // never leave stale cancelled workers sitting under the Pending tab.
                let is_done = matches!(
                    st_low.as_str(),
                    "completed"
                        | "done"
                        | "accepted"
                        | "merged"
                        | "cancelled"
                        | "canceled"
                        | "stopped"
                        | "skipped"
                );
                let is_urgent = matches!(st_low.as_str(), "failed" | "error" | "blocked");
                let status_lbl = if task.status.trim().is_empty() {
                    "queued".to_string()
                } else {
                    task.status.clone()
                };
                let mut body_parts = Vec::new();
                if let Some(ref err) = task.error
                    && !err.trim().is_empty()
                {
                    body_parts.push(err.trim().to_string());
                } else if !task.result.trim().is_empty() {
                    body_parts.push(task.result.trim().to_string());
                }
                if !task.files.is_empty() {
                    body_parts.push(format!("Files: {}", task.files.join(", ")));
                }
                let title_lbl = if task.model.trim().is_empty() {
                    format!("worker ({})", task.harness)
                } else {
                    format!("worker ({} · {})", task.harness, task.model)
                };
                out.push(BoardEntry {
                    id: format!("pb-task-{}-{}", sess.id, task.task_id),
                    at: 1_955_000_000 - ti as i64,
                    from_id: "subagent",
                    from_label: format!(
                        "Subagent · {}",
                        if task.title.trim().is_empty() {
                            &task.task_id
                        } else {
                            &task.title
                        }
                    ),
                    to_label: format!("Lead ({})", sess.title),
                    status: status_lbl,
                    pending: !is_done,
                    status_urgent: is_urgent,
                    status_ok: is_done,
                    title: title_lbl,
                    body: body_parts.join("\n"),
                    tags: vec!["subagent", "orchestrator", "coder"],
                    card_token: None,
                    post_id: None,
                });
            }
        }
        for (si, sub) in sess.subagents.iter().enumerate() {
            if emitted_task_ids.contains(&sub.id) {
                continue;
            }
            let status = if sub.failed {
                "failed"
            } else if sub.active {
                "running"
            } else {
                "done"
            };
            let body = sub
                .report
                .as_deref()
                .filter(|r| !r.trim().is_empty())
                .unwrap_or(&sub.brief)
                .to_string();
            out.push(BoardEntry {
                id: format!("pb-sub-{}-{si}", sess.id),
                at: 1_950_000_000 - si as i64,
                from_id: "subagent",
                from_label: format!("Subagent · {}", sub.name),
                to_label: format!("Lead ({})", sess.title),
                status: status.into(),
                pending: sub.active || sub.failed,
                status_urgent: sub.failed,
                status_ok: !sub.active && !sub.failed,
                title: format!("{} ({})", sub.type_name, sub.model),
                body,
                tags: vec!["subagent", "orchestrator", "coder"],
                card_token: None,
                post_id: None,
            });
        }
    }

    // 4. Insi checks & issues worked strictly for THIS board_id
    if cache_matches_project
        && let Some(ref rep) = s.auto.insi_report
    {
        // Treat `state_status == "running"` as live ONLY when actively busy or recent (< 30m),
        // so a timed-out/crashed run stuck in `running` from days ago surfaces as Pending instead of hiding.
        let now_s = watchman_engine::current_unix_ms() / 1000;
        let stale_stuck = rep.state_status.eq_ignore_ascii_case("running")
            && !s.auto.insi_busy
            && rep.last_at > 0
            && now_s.saturating_sub(rep.last_at) > 1800;
        let insi_running = s.auto.insi_busy || (rep.state_status.eq_ignore_ascii_case("running") && !stale_stuck);
        let insi_completed_on_board = s.auto.proxy_chat.feed.iter().any(|p| {
            p.kind == "completed"
                && p.reply_to.starts_with("insi-")
                && !p.project.trim().is_empty()
                && project_board_id(&p.project) == active_board_id
                && (rep.last_at <= 0 || p.at >= rep.last_at)
        });
        if insi_running {
            let body = if !rep.last_outcome.trim().is_empty() {
                format!(
                    "Running isolated checks on current HEAD… (previous: {})",
                    rep.last_outcome.trim().trim_end_matches(':').trim()
                )
            } else {
                "Running isolated checks on current HEAD…".into()
            };
            out.push(BoardEntry {
                id: "pb-insi-outcome".into(),
                at: 1_900_000_000,
                from_id: "insi",
                from_label: "Insi".into(),
                to_label: "Proxy & Coder".into(),
                status: "Running".into(),
                pending: false,
                status_urgent: false,
                status_ok: false,
                title: "Insi check running…".into(),
                body,
                tags: vec!["insi", "proxy", "coder"],
                card_token: None,
                post_id: None,
            });
        } else if !rep.last_outcome.trim().is_empty() || !rep.checks.is_empty() {
            // Flag failing checks (`!c.passed`) and timeout/limit-stopped outcomes as Pending Needs action.
            let passed_n = rep.checks.iter().filter(|c| c.passed).count();
            let total_n = rep.checks.len();
            let any_failed_check = total_n > passed_n;
            let low = rep.last_outcome.to_ascii_lowercase();
            let raw_err = any_failed_check
                || stale_stuck
                || low.contains("fail")
                || low.contains("error")
                || low.contains("could not")
                || low.starts_with("stopped")
                || low.contains("timed out")
                || low.starts_with("waiting");
            let is_err = raw_err && !insi_completed_on_board;
            let mut body = rep.last_outcome.trim().to_string();
            if body.ends_with(':') && !rep.state_error.trim().is_empty() {
                body = format!("{body} {}", rep.state_error.trim());
            }
            let summary_title = if total_n > 0 {
                format!("Insi checks ({passed_n}/{total_n} passed)")
            } else {
                "Insi latest check".into()
            };
            out.push(BoardEntry {
                id: "pb-insi-outcome".into(),
                at: 1_900_000_000,
                from_id: "insi",
                from_label: "Insi".into(),
                to_label: "Proxy & Coder".into(),
                status: if is_err {
                    "Needs action".into()
                } else if raw_err && insi_completed_on_board {
                    "Completed".into()
                } else {
                    "Passed".into()
                },
                pending: is_err,
                status_urgent: is_err,
                status_ok: !is_err,
                title: summary_title,
                body,
                tags: vec!["insi", "proxy", "coder"],
                card_token: None,
                post_id: None,
            });
        }
        for (ti, task) in rep.tasks.iter().enumerate() {
            let done = task.status == "delivered" || task.status == "completed";
            out.push(BoardEntry {
                id: format!("pb-insi-task-{ti}"),
                at: 1_890_000_000 - ti as i64,
                from_id: "insi",
                from_label: "Insi".into(),
                to_label: "Project Board".into(),
                status: task.status.clone(),
                pending: !done,
                status_urgent: task.status == "failed",
                status_ok: done,
                title: task.title.clone(),
                body: String::new(),
                tags: vec!["insi", "auditor"],
                card_token: None,
                post_id: None,
            });
        }
    }

    // 5. Proxy & Owner Board feed posts scoped strictly to THIS board_id
    //    (NEVER match empty `post.project` or bare folder basename — prevents same-name repo leaks!)
    let feed = &s.auto.proxy_chat.feed;
    for post in feed {
        if post.kind == "completed" || post.kind == "processing" {
            continue;
        }
        if project_board_id(&post.project) != active_board_id {
            continue;
        }
        let from_id: &'static str = match post.by.as_str() {
            "proxy" => "proxy",
            "auditor" => "auditor",
            "insi" => "insi",
            "heartbeat" => "heartbeat",
            _ => "coder",
        };
        let mut tags = extract_board_tags(&post.text);
        if tags.is_empty() && from_id == "proxy" {
            tags.push("proxy");
        }
        let has_completed_marker = feed.iter().any(|r| {
            r.reply_to == post.id
                && r.kind == "completed"
                && project_board_id(&r.project) == active_board_id
        });
        let has_reply = feed.iter().any(|r| {
            r.reply_to == post.id
                && r.kind != "processing"
                && project_board_id(&r.project) == active_board_id
        });
        let targets_coder = tags.contains(&"coder")
            || tags.contains(&"orchestrator")
            || tags.contains(&"subagent")
            || post.by == "insi";
        let is_pending = match post.kind.as_str() {
            "ask" | "board" | "question" => {
                if targets_coder {
                    !has_completed_marker
                } else {
                    !has_reply
                }
            }
            _ => false,
        };
        out.push(BoardEntry {
            id: format!("pb-feed-{}", post.id),
            at: post.at,
            from_id,
            from_label: if post.by == "owner" {
                "You (Owner)".into()
            } else {
                format!("{}{}", post.by[..1].to_ascii_uppercase(), &post.by[1..])
            },
            to_label: if tags.is_empty() {
                "Project Board".into()
            } else {
                tags.iter().map(|t| format!("@{t}")).collect::<Vec<_>>().join(" ")
            },
            status: post.kind.clone(),
            pending: is_pending,
            status_urgent: post.text.contains("within 0 s") || post.kind == "question",
            status_ok: !is_pending,
            title: String::new(),
            body: post.text.clone(),
            tags,
            card_token: None,
            post_id: Some(post.id.clone()),
        });
    }

    // Drop completed entries the owner explicitly cleared on THIS isolated board (never hides pending items).
    if let Some(cleared) = s.project_board.cleared_completed_ids.get(&active_board_id) {
        out.retain(|e| e.pending || !cleared.contains(&e.id));
    }

    out.sort_by_key(|a| std::cmp::Reverse(a.at));
    out
}

/// Compact summary count of live pending items strictly scoped to THIS project's `board_id`.
/// Derived directly from [`collect_project_entries`] so the sidebar Project Board badge ALWAYS
/// matches the board's `Pending (N)` tab count exactly (single source of truth).
/// Topic: project board
pub fn project_board_item_count(s: &WatchmanState, proj_path: &str) -> usize {
    if project_board_id(proj_path).is_empty() {
        return 0;
    }
    collect_project_entries(s, proj_path)
        .into_iter()
        .filter(|e| e.pending)
        .count()
}

#[cfg(test)]
mod project_board_view_tests {
    use super::*;
    use crate::state::{SessionRecord, SubagentRun};
    use watchman_engine::{
        AuditFindingFull, FeedPost, FindingRound, InsiReportFull, OwnerCard, ProjectItem,
    };

    fn make_session(id: &str, title: &str, proj: &str) -> SessionRecord {
        SessionRecord {
            id: id.into(),
            title: title.into(),
            agent: "Antigravity".into(),
            model: "gemini-helium".into(),
            project_path: proj.into(),
            branch: "main".into(),
            updated: "just now".into(),
            busy: false,
            status_done: false,
            active_activity: String::new(),
            provider_session_id: None,
            memory_primed_agent: None,
            memory_project: None,
            memory_topics: Vec::new(),
            memory_session_ids: Vec::new(),
            capture_seq: 0,
            context_pct: 0,
            context_tokens: 0,
            cache_last_used_ms: 0,
            cache_spell_acted: false,
            cache_warm: false,
            prefix_stability: Default::default(),
            last_prefix_status: None,
            review_open: false,
            edited_files: Vec::new(),
            subagents: Vec::new(),
            turns: Vec::new(),
            operator_enabled: false,
            saved_drafts: Vec::new(),
            pending_plan: None,
            orch_proposal: None,
            orch_run: None,
            turn_gen: 0,
            is_new_project: false,
        }
    }

    #[test]
    fn collects_project_scoped_entries_counts_items_and_renders_within_frame() {
        let mut s = WatchmanState::default();
        let proj = r"D:\Projects\Alpha";
        let other = r"D:\Projects\Beta";
        s.engine.projects = vec![ProjectItem {
            id: "alpha".into(),
            name: "Alpha".into(),
            path: proj.into(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 295_931,
            deletions: 1_012,
        }];
        s.active_project = 0;
        s.project_board.open = true;

        s.notices_ui.pending_cards = vec![
            OwnerCard {
                token: "tok-alpha".into(),
                title: "Approve Alpha deploy".into(),
                detail: "Needs check".into(),
                project: proj.into(),
                created_at: 2_000_000_010,
                ..Default::default()
            },
            OwnerCard {
                token: "tok-beta".into(),
                title: "Approve Beta deploy".into(),
                detail: "Other project".into(),
                project: other.into(),
                created_at: 2_000_000_020,
                ..Default::default()
            },
        ];

        s.auto.findings = vec![
            AuditFindingFull {
                id: "f-open".into(),
                file: "src/lib.rs".into(),
                category: "correctness".into(),
                severity: 4,
                status: "open".into(),
                updated_at: 2_000_000_005,
                rounds: vec![FindingRound {
                    author: "auditor".into(),
                    text: "Missing boundary check".into(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            AuditFindingFull {
                id: "f-done".into(),
                file: "src/old.rs".into(),
                category: "style".into(),
                severity: 2,
                status: "resolved".into(),
                updated_at: 1_900_000_000,
                ..Default::default()
            },
        ];

        let mut alpha_sess = make_session("sess-alpha", "Alpha Session", proj);
        alpha_sess.subagents.push(SubagentRun {
            id: "sub-1".into(),
            name: "builder-1".into(),
            type_name: "coder".into(),
            model: "gemini-helium".into(),
            brief: "Implement parser".into(),
            active: true,
            failed: false,
            open: false,
            steps: Vec::new(),
            report: None,
        });
        let mut beta_sess = make_session("sess-beta", "Beta Session", other);
        beta_sess.subagents.push(SubagentRun {
            id: "sub-2".into(),
            name: "beta-worker".into(),
            type_name: "coder".into(),
            model: "gemini-helium".into(),
            brief: "Other work".into(),
            active: true,
            failed: false,
            open: false,
            steps: Vec::new(),
            report: None,
        });
        s.sessions = vec![alpha_sess, beta_sess];

        s.auto.insi_report = Some(InsiReportFull {
            last_outcome: "waiting: repository has 0 commits yet".into(),
            ..Default::default()
        });

        s.auto.proxy_chat.feed = vec![
            FeedPost {
                id: "p1".into(),
                at: 2_000_000_008,
                by: "owner".into(),
                kind: "ask".into(),
                project: proj.into(),
                text: "@auditor @coder please verify parser".into(),
                reply_to: String::new(),
            },
            FeedPost {
                id: "p2".into(),
                at: 2_000_000_009,
                by: "proxy".into(),
                kind: "ask".into(),
                project: other.into(),
                text: "Other project note".into(),
                reply_to: String::new(),
            },
        ];

        assert_eq!(project_board_item_count(&s, ""), 0);
        // Exact single-source-of-truth pending count: card + open finding + subagent + pending insi + feed ask = 5.
        assert_eq!(project_board_item_count(&s, proj), 5);

        let entries = collect_project_entries(&s, proj);
        assert!(entries.iter().any(|e| e.id == "pb-card-tok-alpha" && e.pending));
        assert!(!entries.iter().any(|e| e.id == "pb-card-tok-beta"));
        assert!(entries.iter().any(|e| e.id == "pb-sub-sess-alpha-0" && e.pending));
        assert!(!entries.iter().any(|e| e.id == "pb-sub-sess-beta-0"));
        assert!(entries.iter().any(|e| {
            e.id == "pb-feed-p1" && e.pending && e.tags == vec!["auditor", "coder"]
        }));
        assert!(!entries.iter().any(|e| e.id == "pb-feed-p2"));
        assert!(entries.iter().any(|e| e.id == "pb-insi-outcome" && e.pending));
        // Sorted descending by timestamp
        assert_eq!(entries[0].id, "pb-card-tok-alpha");

        // Security & isolation assertions:
        // 1. Two repos with IDENTICAL folder basenames (`ClientA/app` vs `ClientB/app`) MUST get
        //    distinct cryptographic board IDs and NEVER mix entries or spoof completions!
        assert_ne!(
            project_board_id(r"D:\ClientA\app"),
            project_board_id(r"D:\ClientB\app")
        );
        // 2. Empty-project posts/cards MUST NEVER leak into a project board!
        s.auto.proxy_chat.feed.push(FeedPost {
            id: "p-empty".into(),
            at: 2_000_000_050,
            by: "proxy".into(),
            kind: "ask".into(),
            project: String::new(),
            text: "@coder unscoped message must never leak".into(),
            reply_to: String::new(),
        });
        assert!(
            !collect_project_entries(&s, proj)
                .iter()
                .any(|e| e.id == "pb-feed-p-empty")
        );
        // 3. Cross-project spoof completion from Beta MUST NOT mark Alpha's `p1` Completed!
        s.auto.proxy_chat.feed.push(FeedPost {
            id: "spoof-done".into(),
            at: 2_000_000_060,
            by: "owner".into(),
            kind: "completed".into(),
            project: other.into(),
            text: "Completed".into(),
            reply_to: "p1".into(),
        });
        assert!(
            collect_project_entries(&s, proj)
                .iter()
                .any(|e| e.id == "pb-feed-p1" && e.pending),
            "cross-project completion spoof must NOT close Alpha's pending item"
        );
        // 4. Stale cached findings/Insi from Alpha MUST NOT appear when inspecting Beta's board!
        s.project_board.last_loaded_project = proj.into();
        let beta_entries = collect_project_entries(&s, other);
        assert!(
            !beta_entries.iter().any(|e| e.from_id == "auditor" || e.from_id == "insi"),
            "stale Alpha findings/Insi must never bleed into Beta's board"
        );

        // Marking `p1` Completed from Alpha flips it from Pending -> Completed and hides marker!
        s.complete_project_board_item("p1".into());
        let after = collect_project_entries(&s, proj);
        assert!(
            after.iter().any(|e| e.id == "pb-feed-p1" && !e.pending),
            "completed board item must flip to Completed"
        );
        assert!(
            !after.iter().any(|e| e.status == "completed"),
            "completion marker itself should not duplicate as a separate card"
        );

        // Headless Rune layout check: clean single-row Board header + Company-style composer +
        // Sidebar tabs (+295931 -1012) fit cleanly inside 920px, and approval card stays on 1 row!
        use rune::{Env, Runtime};
        watchman_theme::set_viewport_size(920.0, 680.0);
        let mut rt = Runtime::new(s, crate::shell::view, (920.0, 680.0), Env::new(true, 1.0));
        rt.update(|st, _| {
            st.boot.phase = crate::state::BootPhase::Dismissed;
            st.page = crate::state::Page::Workspace;
            st.ws.git.total_additions = 295_931;
            st.ws.git.total_deletions = 1_012;
        });
        rt.frame(0.0);
        rt.frame(0.016);

        for key in [
            "ws-sessions",
            "ws-explorer",
            "ws-changes",
            "page-project-board",
            "proj-board-header",
            "proj-board-filter-btn",
            "proj-board-status-btn",
            "proj-board-run-insi",
            "proj-board-refresh",
            "proj-board-composer",
            "proj-board-tag-btn",
            "proj-board-send",
        ] {
            let (kx, _) = rt
                .find(key)
                .unwrap_or_else(|| panic!("expected key `{key}` in workspace/project_board view"));
            assert!(
                (0.0..916.0).contains(&kx),
                "`{key}` clipped viewport at 920px (x={kx:.1})"
            );
        }
        // Duplicated roadmap block and AI model picker MUST NOT appear inside Project Board
        assert!(
            rt.find("proj-board-roadmap").is_none(),
            "Roadmap belongs in Proxy and must not clutter Project Board"
        );
        assert!(
            rt.find("comp-model-btn").is_none(),
            "Project Board composer must not show an AI model picker (each tagged agent uses its own configured model)"
        );
        // Floating approval card buttons MUST sit on ONE single horizontal line (zero 2nd-line wrap!)
        // (`tok-beta` is newest so it renders on front of the collapsed NoticeStack).
        let (ax, ay) = rt.find("card-approve-tok-beta").expect("card-approve-tok-beta");
        let (dx, dy) = rt.find("card-dismiss-tok-beta").expect("card-dismiss-tok-beta");
        let (rx, ry) = rt.find("card-revise-tok-beta").expect("card-revise-tok-beta");
        let (ix, iy) = rt.find("card-info-tok-beta").expect("card-info-tok-beta");
        assert!(
            (ay - dy).abs() < 2.0 && (ay - ry).abs() < 2.0 && (ay - iy).abs() < 2.0,
            "approval card buttons must stay on 1 single line: approve={ay:.1} dismiss={dy:.1} revise={ry:.1} info={iy:.1}"
        );
        assert!(
            ax < dx && dx < rx && rx < ix,
            "approval card buttons must sit strictly left-to-right without overlap: approve={ax:.1} dismiss={dx:.1} revise={rx:.1} info={ix:.1}"
        );
        // Filter dropdown opens cleanly with Status + Participant filters
        rt.update(|st, _| st.project_board.filter_dd_open = true);
        rt.frame(0.032);
        assert!(rt.find("proj-board-st-pending").is_some());
        assert!(rt.find("proj-board-st-completed").is_some());
        // Channels & Controls popover opens cleanly with Watch agent & Handoff toggles
        rt.update(|st, _| {
            st.project_board.filter_dd_open = false;
            st.project_board.status_pop_open = true;
        });
        rt.frame(0.048);
        assert!(rt.find("proj-board-pill-watch").is_some());
        assert!(rt.find("proj-board-pill-handoff").is_some());

        // Sidebar tabs must stay strictly inside the 260px sidebar (expanded rail 240px + sidebar 260px = 500px)
        let (sess_x, _) = rt.find("ws-sessions").expect("ws-sessions");
        let (exp_x, _) = rt.find("ws-explorer").expect("ws-explorer");
        let (chg_x, _) = rt.find("ws-changes").expect("ws-changes");
        let (sb_x, _) = rt.find("workspace-sidebar").expect("workspace-sidebar");
        let sb_right = sb_x + 130.0;
        let sb_left = sb_x - 130.0;
        assert!(
            sess_x > sb_left && sess_x < exp_x && exp_x < chg_x && chg_x < sb_right,
            "sidebar tabs must fit cleanly inside sidebar [{sb_left:.1}..{sb_right:.1}]: sessions={sess_x:.1} explorer={exp_x:.1} changes={chg_x:.1}"
        );
        watchman_theme::set_viewport_size(1280.0, 800.0);
    }

    /// Verifies live active Insi shows `Running`, stale stuck `running` timeout surfaces as Pending
    /// `Needs action`, and a matching `completed` board post resolves it.
    /// Topic: tests
    #[test]
    fn insi_running_and_completed_board_posts_clear_stale_pending_status() {
        let proj = r"D:\Projects\Watchman-RUST";
        let now_s = watchman_engine::current_unix_ms() / 1000;
        let mut s = WatchmanState::default();
        s.project_board.last_loaded_project = proj.into();
        // 1. Live active run (recent timestamp) shows Running (not pending).
        s.auto.insi_report = Some(InsiReportFull {
            last_outcome: "failed (38s, draft PR allowed): ".into(),
            last_at: now_s,
            state_status: "running".into(),
            ..Default::default()
        });
        let insi_running = collect_project_entries(&s, proj).into_iter().find(|e| e.id == "pb-insi-outcome").expect("insi running");
        assert_eq!(insi_running.status, "Running");
        assert!(!insi_running.pending && !insi_running.status_urgent);

        // 2. Stale stuck `"running"` (>30m old) with timeout/failed check surfaces as Pending Needs action.
        s.auto.insi_report = Some(InsiReportFull {
            last_outcome: "stopped after 16 minutes (the limit)".into(),
            last_at: 1_798_325_508,
            state_status: "running".into(),
            checks: vec![watchman_engine::InsiCheckItem { command: "cargo test".into(), passed: false, timed_out: false, output: "fail".into() }],
            ..Default::default()
        });
        let insi_stale = collect_project_entries(&s, proj).into_iter().find(|e| e.id == "pb-insi-outcome").expect("insi stale");
        assert_eq!(insi_stale.status, "Needs action");
        assert!(insi_stale.pending && insi_stale.status_urgent);

        // 3. Matching `completed` post for the same board resolves the old failure.
        s.auto.proxy_chat.feed.push(FeedPost {
            id: "done-1".into(), at: 1_798_325_900, by: "coder".into(), kind: "completed".into(),
            project: proj.into(), text: "Fixed and triggered fresh Insi run".into(), reply_to: "insi-1798325508-abc".into(),
        });
        let insi_done = collect_project_entries(&s, proj).into_iter().find(|e| e.id == "pb-insi-outcome").expect("insi completed");
        assert_eq!(insi_done.status, "Completed");
        assert!(!insi_done.pending && insi_done.status_ok);
    }

    /// Topic: tests
    /// Verifies Pending default hides completed items and Clear Completed is isolated per board.
    #[test]
    fn pending_default_hides_completed_and_clear_completed_is_isolated() {
        let mut s = WatchmanState::default();
        assert_eq!(s.project_board.status_filter, "pending");
        let (proj_a, proj_b) = (r"D:\Projects\Alpha", r"D:\Projects\Beta");
        s.auto.proxy_chat.feed = vec![
            FeedPost { id: "ask-open".into(), at: 200, by: "insi".into(), kind: "ask".into(), project: proj_a.into(), text: "@coder open task".into(), reply_to: String::new() },
            FeedPost { id: "ask-done".into(), at: 100, by: "insi".into(), kind: "ask".into(), project: proj_a.into(), text: "@coder finished task".into(), reply_to: String::new() },
            FeedPost { id: "done-reply".into(), at: 110, by: "coder".into(), kind: "completed".into(), project: proj_a.into(), text: "done".into(), reply_to: "ask-done".into() },
            FeedPost { id: "beta-done".into(), at: 120, by: "proxy".into(), kind: "status".into(), project: proj_b.into(), text: "beta status".into(), reply_to: String::new() },
        ];
        let before_a = collect_project_entries(&s, proj_a);
        assert_eq!(before_a.iter().filter(|e| e.pending).count(), 1);
        assert_eq!(before_a.iter().filter(|e| !e.pending).count(), 1);
        assert_eq!(project_board_item_count(&s, proj_a), 1);

        let completed_a_ids: Vec<String> = before_a.iter().filter(|e| !e.pending).map(|e| e.id.clone()).collect();
        s.clear_completed_board_entries(proj_a, completed_a_ids);

        let after_a = collect_project_entries(&s, proj_a);
        assert_eq!(after_a.iter().filter(|e| e.pending).count(), 1);
        assert_eq!(after_a.iter().filter(|e| !e.pending).count(), 0);
        assert_eq!(collect_project_entries(&s, proj_b).len(), 1);

        let mut sess = make_session("s-fin", "Done run", proj_b);
        sess.orch_run = Some(crate::state::SessionOrchRun {
            run_id: "r-fin".into(), status: "finished".into(),
            tasks: vec![watchman_engine::OrchTaskSnapshot { task_id: "t-canc".into(), status: "cancelled".into(), title: "Cancelled".into(), ..watchman_engine::OrchTaskSnapshot::default() }],
            ..crate::state::SessionOrchRun::default()
        });
        s.sessions.push(sess);
        assert_eq!(project_board_item_count(&s, proj_b), 0);
    }
}
