//! 1:1 Pure-Rust port of `D:\Projects\watchman\src\features\tasks\ui\TaskBoardDrawer.tsx`
//! and `D:\Projects\watchman\src\features\sessions\ui\TaskListPreview.tsx`:
//! - Slide-over right glass-neumorphic Task Blackboard drawer (`max_w: 540px`, full height,
//!   scrim backdrop, Escape or outside-click dismisses)
//! - Top bar: Task Selector dropdown, `+ New task`, `Repo map`, `Refresh`, `Close ×`
//! - Inline `+ New task` form (Title, Goal, Acceptance criteria)
//! - Stage & Budget Strip (`stage`, `status`, `active_agent`, `iter X/Y · $cost/$max`,
//!   `.incord/tasks/<id>/`, repeated failures, provenance, `Approve` & `Resume` when waiting)
//! - 4 exact tabs: `Scratchpad (N)` | `Handoffs (N)` | `Reviews & Gates (N)` | `Trace (N)`
//!   (including Real Functional Tests `PASS`/`FAIL`/`PENDING`, Gates, and Reviews!)

#![forbid(unsafe_code)]

use rune::{Color, El, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
// Import `TaskBoardSnapshot` and `TaskBoardWorkerItem` for the rich Overview tab.
use watchman_engine::{
    RealTestResult, RealTestSpec, SCRATCHPAD_KINDS, TaskBoardSnapshot, TaskBoardWorkerItem,
    TaskGateResult, TaskHandoff, TaskReview, TaskScratchpadEntry, TaskTraceEvent,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_divider, glass_floating, glass_icon, glass_input,
    glass_popover, glass_textarea, icon_button, menu_item, neu_inset, neu_outset, neu_raised,
};
use watchman_theme::{WatchmanTheme, dim, srgb, typo};

use crate::state::{TaskBoardTab, WatchmanState};

fn stage_color(stage: &str, t: &WatchmanTheme) -> Color {
    match stage {
        "done" => t.sage,
        "escalated" => t.danger,
        "approval" => t.accent,
        "review" | "gate" => srgb(0x4C, 0xA3, 0xFF),
        _ => t.content_secondary,
    }
}

fn kind_color(kind: &str, t: &WatchmanTheme) -> Color {
    match kind {
        "blocker" => t.danger,
        "decision" => srgb(0x9C, 0x7A, 0xF5),
        "command" => srgb(0x4C, 0xA3, 0xFF),
        "fact" => t.sage,
        _ => t.content_secondary,
    }
}

fn agent_tag(agent: Option<&str>, account: Option<&str>) -> String {
    match (agent.filter(|s| !s.is_empty()), account.filter(|s| !s.is_empty())) {
        (Some(ag), Some(acc)) => format!("{ag} · {acc}"),
        (Some(ag), None) => ag.to_string(),
        _ => "unassigned".into(),
    }
}

/// Formats a USD cost without ever printing negative zero (`$-0.000`).
/// Topic: task board ui
fn format_cost(cost: f64) -> String {
    let clean = if !cost.is_finite() || cost.abs() < 1e-9 { 0.0 } else { cost };
    if clean >= 1.0 { format!("${clean:.2}") } else { format!("${clean:.3}") }
}

/// Shortens RFC3339 nanosecond timestamps to compact `HH:MM:SS` so event rows never clip right.
/// Topic: task board ui
fn format_compact_ts(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some((_, time_part)) = trimmed.split_once('T') {
        let base = time_part.split(['.', '+', 'Z', 'z', '-']).next().unwrap_or(time_part);
        if base.len() >= 8 { return base[..8].to_string(); }
        if !base.is_empty() { return base.to_string(); }
    }
    trimmed.chars().take(19).collect()
}

/// Renders a labeled bullet list inside a Task Board card with strict horizontal wrap bounds.
/// Topic: task board ui
fn bullet_group(t: &WatchmanTheme, label: &str, items: &[String], mono: bool, danger: bool) -> Option<El> {
    if items.is_empty() {
        return None;
    }
    let mut g = col().w_full().min_w(0.0).gap(3.0).child(
        text(label.to_ascii_uppercase())
            .font(typo::badge())
            .color(if danger { t.danger } else { t.content_faint }),
    );
    for item in items {
        g = g.child(
            text(format!("• {item}"))
                .font(if mono { typo::mono() } else { typo::small() })
                .color(if danger { t.danger } else { t.content_secondary })
                .w_full()
                .min_w(0.0)
                .shrink()
                .wrap(),
        );
    }
    Some(g)
}

/// Renders the slide-over Task Blackboard drawer with live orchestration tasks and reviews.
/// Topic: task board
pub fn overlay(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> Option<El> {
    if !s.tasks_drawer_open {
        return None;
    }
    let tb = &s.task_board;
    let selected_label = tb
        .selected_id
        .as_deref()
        .and_then(|id| tb.tasks.iter().find(|x| x.task_id == id))
        .map(|x| format!("{} ({})", x.title, x.stage))
        .or_else(|| {
            tb.snapshot
                .as_ref()
                .map(|sn| format!("{} ({})", sn.state.title, sn.state.stage))
        })
        .unwrap_or_else(|| "No tasks yet".into());

    // Constrain picker trigger width and clip X so long task titles truncate cleanly instead of
    // spilling right over `+ New task` and `Repo map` inside the 540px drawer header.
    let picker_trigger = row()
        .key("task-board-selector")
        .role("button")
        .w_full()
        .min_w(0.0)
        .clip_x()
        .h(28.0)
        .px(8.0)
        .center_y()
        .justify_between()
        .gap(6.0)
        .radius(dim::RADIUS_CHIP)
        .fill(t.content.alpha(0.05))
        .border(t.hair, t.stroke)
        .hover(t.selection_subtle)
        .on_press(|st: &mut WatchmanState| {
            st.task_board.task_picker_open = !st.task_board.task_picker_open;
        })
        .child(
            el().grow(1.0).min_w(0.0).clip_x().child(
                text(selected_label)
                    .font(typo::small())
                    .color(t.content)
                    .truncate(),
            ),
        )
        .child(
            el().shrink_by(0.0)
                .child(glass_icon(t, &ic::CHEVRON_DOWN, 12.0, t.content_muted)),
        );

    let mut picker_menu = col()
        .w_full()
        .max_h(260.0)
        .scroll(ScrollSpec::default())
        .padding(4.0)
        .gap(2.0);
    if tb.tasks.is_empty() {
        picker_menu = picker_menu.child(
            el().px(8.0).py(6.0).child(
                text("No tasks yet")
                    .font(typo::small())
                    .color(t.content_faint),
            ),
        );
    } else {
        for (idx, item) in tb.tasks.iter().enumerate() {
            let tid = item.task_id.clone();
            let active = tb.selected_id.as_deref() == Some(item.task_id.as_str());
            picker_menu = picker_menu.child(menu_item(
                t,
                format!("task-opt-{idx}"),
                item.title.clone(),
                Some(item.stage.as_str()),
                None,
                active,
                false,
                Some(item.status.as_str()),
                move |st: &mut WatchmanState| st.select_task_board(tid.clone()),
            ));
        }
    }

    let task_picker = glass_popover(
        "task-board-selector-pop",
        t,
        kit,
        overlays,
        tb.task_picker_open,
        Placement::BottomStart,
        290.0,
        picker_trigger,
        picker_menu,
        |st: &mut WatchmanState| st.task_board.task_picker_open = false,
    );

    // ── Top Bar (1:1 TaskBoardDrawer.tsx) ─────────────────────────────────
    // Clip the growing task picker container on X and keep every right-side action button
    // non-shrinking so long task titles never overlap `+ New task` or `Repo map`.
    let top_bar = row()
        .w_full()
        .min_w(0.0)
        .px(14.0)
        .py(10.0)
        .center_y()
        .gap(6.0)
        .child(el().shrink_by(0.0).child(glass_icon(t, &ic::LIST_BULLET, 15.0, t.accent)))
        // Bound the popover anchor wrapper itself to the growing header column so it can never overflow.
        .child(
            el().grow(1.0)
                .min_w(0.0)
                .clip_x()
                .child(task_picker.w_full().min_w(0.0).clip_x()),
        )
        .child(button(
            t,
            "task-board-new-btn",
            "New task",
            if tb.creating {
                ButtonKind::ActiveAccent
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Xs,
            Some(&ic::PLUS),
            None,
            Some("Create a new task blackboard for this project"),
            |st: &mut WatchmanState| st.task_board.creating = !st.task_board.creating,
        ))
        .child(button(
            t,
            "task-board-repomap-btn",
            "Repo map",
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::FOLDER_TREE),
            None,
            Some("Refresh repo map (POST /memory/tasks/repo-map)"),
            |st: &mut WatchmanState| st.refresh_task_repo_map_action(),
        ))
        .child(icon_button(
            t,
            "task-board-refresh-btn",
            &ic::REFRESH,
            "Refresh task blackboard",
            26.0,
            false,
            false,
            |st: &mut WatchmanState| st.refresh_task_board(None),
        ))
        .child(icon_button(
            t,
            "task-board-close-btn",
            &ic::X,
            "Close task blackboard",
            26.0,
            false,
            false,
            |st: &mut WatchmanState| st.close_tasks_drawer(),
        ));

    // Clamp drawer width to the live viewport so narrow windows never clip the right edge.
    let drawer_w = s
        .composer_voice
        .window_size
        .map(|[w, _]| (w - 24.0).clamp(320.0, 540.0))
        .unwrap_or(540.0);
    // Enable drag-selection and horizontal clip across task board alerts, notices, and detail cards.
    let mut drawer_col = col()
        .key("task-board-drawer")
        .w(drawer_w)
        .max_w(drawer_w)
        .min_w(0.0)
        .clip_x()
        .h_full()
        .selection_group(true)
        .child(top_bar)
        .child(glass_divider(t));

    // ── Inline + New task form ────────────────────────────────────────────
    if tb.creating {
        let form = col()
            .key("task-board-create-form")
            .w_full()
            .px(14.0)
            .py(12.0)
            .gap(8.0)
            .fill(t.content.alpha(0.025))
            .child(
                text("Create task blackboard")
                    .font(typo::label())
                    .color(t.content),
            )
            .child(glass_input(
                t,
                kit,
                "task-new-title-in",
                &tb.new_title,
                "Task title",
                None,
                |st: &mut WatchmanState| &mut st.task_board.new_title,
            ))
            .child(neu_inset(
                el().w_full().padding(8.0).child(glass_textarea(
                    kit,
                    &tb.new_goal,
                    "Goal & expected outcome",
                    2,
                    4,
                    |st: &mut WatchmanState| &mut st.task_board.new_goal,
                    |_, _, _| false,
                )),
                t,
                dim::RADIUS_CHIP,
            ))
            .child(neu_inset(
                el().w_full().padding(8.0).child(glass_textarea(
                    kit,
                    &tb.new_acceptance,
                    "Acceptance criteria (one per line, optional)",
                    2,
                    4,
                    |st: &mut WatchmanState| &mut st.task_board.new_acceptance,
                    |_, _, _| false,
                )),
                t,
                dim::RADIUS_CHIP,
            ))
            .child(
                row()
                    .w_full()
                    .justify_end()
                    .gap(8.0)
                    .child(button(
                        t,
                        "task-create-cancel",
                        "Cancel",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.task_board.creating = false,
                    ))
                    .child(button(
                        t,
                        "task-create-submit",
                        if tb.busy_action == Some("create") {
                            "Creating…"
                        } else {
                            "Create task"
                        },
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::CHECK),
                        None,
                        None,
                        |st: &mut WatchmanState| st.create_task_board_action(),
                    )),
            );
        drawer_col = drawer_col.child(form).child(glass_divider(t));
    }

    // ── Alerts ────────────────────────────────────────────────────────────
    if let Some(ref err) = tb.error {
        // Keep task board error banners selectable so users can copy failure details.
        let mut err_col = col().grow(1.0).min_w(0.0).gap(3.0).child(
            text(err.clone())
                .font(typo::small())
                .color(t.danger)
                .selectable(true)
                .wrap(),
        );
        if let Some(ref guide) = tb.error_guide {
            err_col = err_col.child(
                text(format!("Next step: {guide}"))
                    .font(typo::small())
                    .color(t.content_secondary)
                    .selectable(true)
                    .wrap(),
            );
        }
        drawer_col = drawer_col
            .child(
                row()
                    .w_full()
                    .px(14.0)
                    .py(8.0)
                    .gap(8.0)
                    .fill(t.danger.alpha(0.10))
                    .child(glass_icon(t, &ic::ALERT_TRIANGLE, 14.0, t.danger))
                    .child(err_col),
            )
            .child(glass_divider(t));
    }
    // Use `col().w_full().min_w(0.0)` with `.w_full().min_w(0.0).shrink().wrap()` instead of
    // horizontal `el()` so notice banners wrap cleanly inside the task board drawer.
    if let Some(ref note) = tb.notice {
        drawer_col = drawer_col
            .child(
                col().w_full()
                    .min_w(0.0)
                    .px(14.0)
                    .py(7.0)
                    .fill(t.sage.alpha(0.10))
                    .child(
                        text(note.clone())
                            .font(typo::small())
                            .color(t.sage)
                            .w_full()
                            .min_w(0.0)
                            .shrink()
                            .wrap(),
                    ),
            )
            .child(glass_divider(t));
    }

    // ── Active Snapshot Body (Stage Strip + 4 Tabs) or Empty State ───────
    if let Some(ref snap) = tb.snapshot {
        let st = &snap.state;
        let needs_decision = matches!(
            st.status.as_str(),
            "waiting_approval" | "escalated"
        ) || matches!(st.stage.as_str(), "approval" | "escalated");

        // Wrap stage/provenance chips and truncate task paths so the header strip never overflows right.
        let mut strip = col()
            .key("task-stage-strip")
            .w_full()
            .min_w(0.0)
            .px(14.0)
            .py(10.0)
            .gap(6.0)
            .fill(t.content.alpha(0.02))
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(6.0)
                    .child(badge(t, st.stage.to_ascii_uppercase(), stage_color(&st.stage, t)))
                    .child(badge(t, st.status.clone(), t.content_secondary))
                    .child(badge(t, agent_tag(st.active_agent.as_deref(), st.active_account.as_deref()), t.content_muted))
                    .child(el().grow(1.0).min_w(0.0))
                    // Show human-readable worker progress (`X/Y workers done`) instead of confusing
                    // `iter 4/0 · $0.000/$0.000` whenever max_cost_usd is unconfigured.
                    .child(
                        text(if !snap.worker_tasks.is_empty() {
                            let done = snap.worker_tasks.iter().filter(|w| {
                                w.accepted || matches!(w.status.as_str(), "completed" | "done" | "accepted" | "merged")
                            }).count();
                            format!("{done}/{} workers done", snap.worker_tasks.len())
                        } else if st.max_iterations > 0 || st.max_cost_usd > 0.0 {
                            format!("iter {}/{} · {}/{}", st.iteration, st.max_iterations, format_cost(st.cost_usd), format_cost(st.max_cost_usd))
                        } else {
                            format!("step {}", st.iteration)
                        })
                        .font(typo::mono())
                        .color(t.content_muted),
                    ),
            )
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        text(format!(".incord/tasks/{}/", st.task_id))
                            .font(typo::mono())
                            .color(t.content_faint)
                            .grow(1.0)
                            .shrink()
                            .min_w(0.0)
                            .truncate(),
                    )
                    .children((st.repeated_failures > 0).then(|| {
                        badge(t, format!("{} repeated {}", st.repeated_failures, if st.repeated_failures == 1 { "failure" } else { "failures" }), t.skill)
                    })),
            );

        if st.project_id.is_some()
            || st.lead_agent.is_some()
            || st.orchestrator_run_id.is_some()
            || st.updated_at.is_some()
        {
            // Flex-wrap provenance metadata so long project/run IDs stay within drawer bounds.
            let mut prov = row().w_full().min_w(0.0).center_y().flex_wrap().gap(10.0);
            if let Some(ref pid) = st.project_id {
                prov = prov.child(text(format!("project: {pid}")).font(typo::mono()).color(t.content_faint).min_w(0.0).shrink().truncate());
            }
            if st.lead_agent.is_some() {
                prov = prov.child(text(format!("lead: {}", agent_tag(st.lead_agent.as_deref(), st.lead_account.as_deref()))).font(typo::small()).color(t.content_faint).min_w(0.0).shrink().truncate());
            }
            if let Some(ref run_id) = st.orchestrator_run_id {
                prov = prov.child(text(format!("run: {run_id}")).font(typo::mono()).color(t.content_faint).min_w(0.0).shrink().truncate());
            }
            strip = strip.child(prov);
        }

        if needs_decision {
            strip = strip.child(
                row()
                    .w_full()
                    .pt(2.0)
                    .gap(8.0)
                    .child(button(
                        t,
                        "task-board-approve-btn",
                        "Approve",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::CHECK_CIRCLE),
                        None,
                        None,
                        |state: &mut WatchmanState| state.task_board_state_action("approve"),
                    ))
                    .child(button(
                        t,
                        "task-board-resume-btn",
                        "Resume",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::PLAY),
                        None,
                        None,
                        |state: &mut WatchmanState| state.task_board_state_action("resume"),
                    )),
            );
        }

        // Surface 5 clear tabs with `Overview` first so goal, required tests, acceptance criteria,
        // and all worker subtasks are immediately visible on open.
        let review_count = snap.real_tests.len() + snap.reviews.len() + snap.gates.len();
        let tab_defs: [(TaskBoardTab, &'static str, String); 5] = [
            (
                TaskBoardTab::Overview,
                "task-tab-overview",
                if snap.worker_tasks.is_empty() {
                    "Overview".to_string()
                } else {
                    format!("Overview ({})", snap.worker_tasks.len())
                },
            ),
            (
                TaskBoardTab::Reviews,
                "task-tab-reviews",
                format!("Tests & Gates ({review_count})"),
            ),
            (
                TaskBoardTab::Scratchpad,
                "task-tab-scratchpad",
                format!("Notes ({})", snap.scratchpad_tail.len()),
            ),
            (
                TaskBoardTab::Handoffs,
                "task-tab-handoffs",
                format!("Handoffs ({})", snap.handoffs.len()),
            ),
            (
                TaskBoardTab::Trace,
                "task-tab-trace",
                format!("Trace ({})", snap.recent_trace.len()),
            ),
        ];

        // Wrap tab buttons cleanly when drawer is narrow and clip/pad inner scroll body on X.
        let mut tabs_row = row().w_full().min_w(0.0).flex_wrap().px(14.0).pt(6.0).gap(4.0);
        for (tv, key, lbl) in tab_defs {
            let active = tb.tab == tv;
            tabs_row = tabs_row.child(
                col()
                    .key(key)
                    .role("button")
                    .px(8.0)
                    .py(6.0)
                    .gap(4.0)
                    .hover(t.selection_subtle)
                    .on_press(move |state: &mut WatchmanState| state.task_board.tab = tv)
                    .child(text(lbl).font(typo::small()).color(if active { t.content } else { t.content_muted }))
                    .child(el().w_full().h(2.0).fill(if active { t.accent } else { Color::TRANSPARENT })),
            );
        }

        let tab_body = match tb.tab {
            TaskBoardTab::Overview => overview_tab(t, snap),
            TaskBoardTab::Scratchpad => scratchpad_tab(s, t, kit, overlays, &snap.scratchpad_tail),
            TaskBoardTab::Handoffs => handoffs_tab(t, &snap.handoffs),
            TaskBoardTab::Reviews => reviews_and_gates_tab(t, &snap.real_tests, &snap.test_results, &snap.gates, &snap.reviews),
            TaskBoardTab::Trace => trace_tab(t, &snap.recent_trace),
        };

        drawer_col = drawer_col
            .child(strip)
            .child(glass_divider(t))
            .child(tabs_row)
            .child(glass_divider(t))
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .min_h(0.0)
                    .w_full()
                    .clip_x()
                    .scroll(ScrollSpec::default())
                    .child(col().w_full().min_w(0.0).clip_x().padding(14.0).child(tab_body)),
            );
    } else if let Some((sess_idx, run)) = active_project_orch_run(s) {
        let done_cnt = run
            .tasks
            .iter()
            .filter(|tk| matches!(tk.status.as_str(), "completed" | "done" | "accepted" | "merged"))
            .count();
        let active = run.status == "active";
        let paused = run.status == "paused";
        let run_col = match run.status.as_str() {
            "active" => t.accent,
            "paused" => srgb(245, 158, 11),
            "finished" | "completed" => t.sage,
            _ => t.danger,
        };
        let strip = col()
            .key("task-board-orch-strip")
            .w_full()
            .px(14.0)
            .py(10.0)
            .gap(6.0)
            .fill(t.content.alpha(0.02))
            .child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .center_y()
                            .gap(6.0)
                            .child(badge(t, "ORCHESTRATION", run_col))
                            .child(badge(t, run.status.clone(), run_col))
                            .child(
                                text(format!("{done_cnt}/{} tasks", run.tasks.len()))
                                    .font(typo::mono())
                                    .color(t.content_muted),
                            ),
                    )
                    .child(
                        row()
                            .shrink_by(0.0)
                            .center_y()
                            .gap(4.0)
                            .children(active.then(|| {
                                button(
                                    t,
                                    "tb-orch-pause",
                                    "Pause",
                                    ButtonKind::Secondary,
                                    ButtonSize::Xs,
                                    Some(&ic::STOP_SQUARE),
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| st.orch_run_pause_active(sess_idx),
                                )
                            }))
                            .children(paused.then(|| {
                                button(
                                    t,
                                    "tb-orch-resume",
                                    "Resume",
                                    ButtonKind::Primary,
                                    ButtonSize::Xs,
                                    Some(&ic::PLAY),
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| st.orch_run_resume_active(sess_idx),
                                )
                            }))
                            .children((active || paused).then(|| {
                                button(
                                    t,
                                    "tb-orch-stop",
                                    "Stop",
                                    ButtonKind::Danger,
                                    ButtonSize::Xs,
                                    Some(&ic::CLOSE),
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| st.orch_run_stop_active(sess_idx),
                                )
                            })),
                    ),
            )
            .child(
                text(format!("Run · {}", run.run_id))
                    .font(typo::mono())
                    .color(t.content_faint)
                    .truncate(),
            );

        let mut list = col().w_full().gap(8.0);
        for task in &run.tasks {
            let st_low = task.status.to_ascii_lowercase();
            // Only animate task-drawer worker mascots while the parent orchestration run is active.
            let is_active =
                run.status == "active" && matches!(st_low.as_str(), "running" | "starting" | "in_progress");
            let is_cancelable = is_active || matches!(st_low.as_str(), "queued" | "waiting");
            let is_failed = matches!(st_low.as_str(), "failed" | "error" | "blocked");
            let is_done = matches!(st_low.as_str(), "completed" | "done" | "accepted" | "merged");
            let col_st = if is_done {
                t.sage
            } else if is_failed {
                t.danger
            } else if is_active {
                t.accent
            } else {
                t.content_muted
            };
            let title_lbl = if task.title.trim().is_empty() {
                task.task_id.clone()
            } else {
                task.title.clone()
            };
            let (_, mascot_rest, _) = ic::resolve_project_mascot_pair(&title_lbl, None);
            let mascot = if is_active {
                crate::shell::project_menu::animated_mascot_icon(
                    s,
                    &title_lbl,
                    None,
                    col_st,
                    14.0,
                    true,
                )
            } else {
                rune::icon(mascot_rest, 14.0).color(col_st)
            };
            let tid_cancel = task.task_id.clone();
            let mut card = col()
                .key(format!("tb-orch-task-{}", task.task_id))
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
                        .gap(8.0)
                        .child(
                            row()
                                .grow(1.0)
                                .min_w(0.0)
                                .center_y()
                                .gap(7.0)
                                .child(mascot)
                                .child(
                                    text(title_lbl)
                                        .font(typo::label())
                                        .color(t.content)
                                        .truncate(),
                                ),
                        )
                        .child(
                            row()
                                .shrink_by(0.0)
                                .center_y()
                                .gap(5.0)
                                .child(badge(t, task.status.clone(), col_st))
                                .children(is_cancelable.then(|| {
                                    button(
                                        t,
                                        format!("tb-orch-cancel-{}", task.task_id),
                                        "Cancel",
                                        ButtonKind::Ghost,
                                        ButtonSize::Xs,
                                        Some(&ic::CLOSE),
                                        None,
                                        None,
                                        move |st: &mut WatchmanState| {
                                            st.orch_run_cancel_worker(sess_idx, tid_cancel.clone());
                                        },
                                    )
                                })),
                        ),
                )
                .child(
                    text(if task.model.trim().is_empty() {
                        task.harness.clone()
                    } else {
                        format!("{} · {}", task.harness, task.model)
                    })
                    .font(typo::badge())
                    .color(t.content_faint)
                    .truncate(),
                );
            if !task.files.is_empty() {
                card = card.child(
                    text(format!("Files · {}", task.files.join(", ")))
                        .font(typo::badge())
                        .color(t.content_faint)
                        .w_full()
                        .wrap(),
                );
            }
            if !task.result.trim().is_empty() {
                card = card.child(
                    text(task.result.trim().to_string())
                        .font(typo::small())
                        .color(t.content_secondary)
                        .w_full()
                        .wrap(),
                );
            }
            if let Some(ref err) = task.error
                && !err.trim().is_empty()
            {
                card = card.child(
                    text(err.trim().to_string())
                        .font(typo::small())
                        .color(t.danger)
                        .w_full()
                        .wrap(),
                );
            }
            list = list.child(if is_active {
                neu_raised(card, t, 10.0)
            } else {
                neu_outset(card, t, 10.0)
            });
        }
        // Bound the live orchestration fallback list horizontally inside the scroll container.
        drawer_col = drawer_col
            .child(strip)
            .child(glass_divider(t))
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .min_h(0.0)
                    .w_full()
                    .clip_x()
                    .scroll(ScrollSpec::default())
                    .child(col().w_full().min_w(0.0).clip_x().padding(14.0).child(list)),
            );
    } else {
        let mut empty = col()
            .key("task-board-empty")
            .grow(1.0)
            .w_full()
            .center()
            .padding(24.0)
            .gap(10.0);
        if tb.loading {
            empty = empty.child(
                text("Loading task blackboard…")
                    .font(typo::small())
                    .color(t.content_muted),
            );
        } else {
            empty = empty
                .child(glass_icon(t, &ic::LIST_BULLET, 24.0, t.content_faint))
                .child(
                    text("No active task blackboard for this project yet.")
                        .font(typo::small())
                        .color(t.content_muted),
                )
                .children(tb.empty_guide.as_ref().map(|g| {
                    text(g.clone())
                        .font(typo::small())
                        .color(t.content_faint)
                        .wrap()
                }))
                .child(button(
                    t,
                    "task-board-create-first",
                    "Create first task",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::PLUS),
                    None,
                    None,
                    |state: &mut WatchmanState| state.task_board.creating = true,
                ));
        }
        drawer_col = drawer_col.child(empty);
    }

    // Match the responsive `drawer_w` on the outer glass surface so narrow windows never clip right.
    let drawer_surface = el()
        .w(drawer_w)
        .max_w(drawer_w)
        .min_w(0.0)
        .h_full()
        .radius(12.0)
        .clip_rounded(12.0)
        .fill(if t.dark { t.window_bg.alpha(0.92) } else { t.window_bg.alpha(0.95) })
        .child(glass_floating(t, 12.0, drawer_col));

    // Full-screen translucent scrim with right-docked slide-over drawer
    Some(
        row()
            .key("task-board-backdrop")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .w_full()
            .h_full()
            .fill(Color::BLACK.alpha(0.42))
            .child(
                el().grow(1.0)
                    .h_full()
                    .on_press(|st: &mut WatchmanState| st.close_tasks_drawer()),
            )
            .child(el().h_full().padding(12.0).child(drawer_surface)),
    )
}

/// Renders the default **Overview** tab showing everything about the active task at a glance:
/// what the task is (title, goal, plan), required tests & acceptance criteria with live pass/fail
/// status, and every worker subtask with model, files, required test, and result/error.
/// Topic: task board ui
fn overview_tab(t: &WatchmanTheme, snap: &TaskBoardSnapshot) -> El {
    let mut out = col().w_full().gap(12.0);

    // 1. Task Goal & Plan card ("What is this task?")
    let mut goal_card = col()
        .w_full()
        .padding(12.0)
        .gap(6.0)
        .child(
            text("TASK OBJECTIVE")
                .font(typo::badge())
                .color(t.content_faint),
        )
        .child(
            text(snap.state.title.clone())
                .font(typo::label())
                .color(t.content)
                .selectable(true)
                .wrap(),
        );
    if let Some(ref g) = snap.state.goal
        && !g.trim().is_empty()
    {
        goal_card = goal_card.child(
            text(g.trim().to_string())
                .font(typo::small())
                .color(t.content_secondary)
                .selectable(true)
                .wrap(),
        );
    }
    if let Some(ref p) = snap.plan
        && !p.trim().is_empty()
        && snap.state.goal.as_deref() != Some(p.as_str())
    {
        goal_card = goal_card.child(
            text(p.trim().chars().take(600).collect::<String>())
                .font(typo::small())
                .color(t.content_muted)
                .selectable(true)
                .wrap(),
        );
    }
    out = out.child(neu_raised(goal_card, t, 10.0));

    // 2. Required Tests & Acceptance Criteria ("What tests & criteria must pass?")
    if !snap.real_tests.is_empty() || !snap.acceptance.is_empty() {
        let mut req_card = col().w_full().padding(12.0).gap(8.0).child(
            text(format!(
                "REQUIRED TESTS & ACCEPTANCE ({} tests · {} criteria)",
                snap.real_tests.len(),
                snap.acceptance.len()
            ))
            .font(typo::badge())
            .color(t.content_faint),
        );
        for spec in &snap.real_tests {
            let latest = snap.test_results.iter().rev().find(|r| r.test_id == spec.id);
            let (st_lbl, st_col) = match latest {
                Some(r) if r.passed => ("PASS", t.sage),
                Some(_) => ("FAIL", t.danger),
                None => ("PENDING", t.skill),
            };
            req_card = req_card.child(
                col()
                    .w_full()
                    .gap(3.0)
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .gap(6.0)
                            .child(badge(t, st_lbl, st_col))
                            .child(
                                text(spec.title.clone())
                                    .font(typo::small())
                                    .color(t.content)
                                    .wrap(),
                            ),
                    )
                    .children((!spec.command.trim().is_empty()).then(|| {
                        text(format!("$ {}", spec.command.trim()))
                            .font(typo::mono())
                            .color(t.content_muted)
                            .selectable(true)
                            .wrap()
                    })),
            );
        }
        for item in snap.acceptance.iter().take(12) {
            req_card = req_card.child(
                row()
                    .w_full()
                    .gap(6.0)
                    .child(text("•").font(typo::small()).color(t.accent))
                    .child(
                        text(item.clone())
                            .font(typo::small())
                            .color(t.content_secondary)
                            .selectable(true)
                            .wrap(),
                    ),
            );
        }
        out = out.child(neu_outset(req_card, t, 10.0));
    }

    // 3. Worker Subtasks & Live Status ("What each worker is doing, its tests, and its status")
    if !snap.worker_tasks.is_empty() {
        let mut workers_sec = col().w_full().gap(8.0).child(
            text(format!("WORKER SUBTASKS ({})", snap.worker_tasks.len()))
                .font(typo::badge())
                .color(t.content_faint),
        );
        for w in &snap.worker_tasks {
            workers_sec = workers_sec.child(worker_task_overview_card(t, w));
        }
        out = out.child(workers_sec);
    }

    out
}

/// Renders one worker subtask card inside the Task Board Overview tab.
/// Topic: task board ui
fn worker_task_overview_card(t: &WatchmanTheme, w: &TaskBoardWorkerItem) -> El {
    let st_low = w.status.to_ascii_lowercase();
    let st_col = if w.accepted || matches!(st_low.as_str(), "completed" | "done" | "accepted" | "merged") {
        t.sage
    } else if matches!(st_low.as_str(), "failed" | "error" | "blocked") {
        t.danger
    } else if matches!(st_low.as_str(), "running" | "starting" | "in_progress") {
        t.accent
    } else {
        t.content_muted
    };
    let status_lbl = if w.accepted {
        "accepted".to_string()
    } else {
        w.status.clone()
    };
    // Constrain worker title inside the header row so the status badge never clips right.
    let mut card = col()
        .key(format!("tb-ov-worker-{}", w.task_id))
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
                .gap(8.0)
                .child(
                    text(w.title.clone())
                        .font(typo::label())
                        .color(t.content)
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .selectable(true)
                        .wrap(),
                )
                .child(el().shrink_by(0.0).child(badge(t, status_lbl, st_col))),
        )
        .child(
            text(if w.model.is_empty() {
                w.harness.clone()
            } else {
                format!("{} · {}", w.harness, w.model)
            })
            .font(typo::badge())
            .color(t.content_faint),
        );
    if !w.files.is_empty() {
        card = card.child(
            text(format!("Scope: {}", w.files.join(", ")))
                .font(typo::mono())
                .color(t.content_faint)
                .wrap(),
        );
    }
    if let Some(ref cmd) = w.test
        && !cmd.trim().is_empty()
    {
        card = card.child(
            text(format!("Required test: {}", cmd.trim()))
                .font(typo::mono())
                .color(t.content_muted)
                .selectable(true)
                .wrap(),
        );
    }
    if !w.result.trim().is_empty() {
        let preview: String = w.result.trim().chars().take(300).collect();
        card = card.child(
            text(preview)
                .font(typo::small())
                .color(t.content_secondary)
                .selectable(true)
                .wrap(),
        );
    }
    if let Some(ref err) = w.error
        && !err.trim().is_empty()
    {
        card = card.child(
            text(format!("Error: {}", err.trim()))
                .font(typo::small())
                .color(t.danger)
                .selectable(true)
                .wrap(),
        );
    }
    neu_raised(card, t, 10.0)
}

/// Renders the Task Board Notes/Scratchpad tab with wrapped entries and compact timestamps.
/// Topic: task board ui
fn scratchpad_tab(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    entries: &[TaskScratchpadEntry],
) -> El {
    let tb = &s.task_board;
    let kind_trigger = row()
        .key("task-pad-kind-btn")
        .role("button")
        .h(26.0)
        .px(8.0)
        .center_y()
        .gap(5.0)
        .radius(dim::RADIUS_CHIP)
        .fill(t.content.alpha(0.06))
        .border(t.hair, t.stroke)
        .hover(t.selection_subtle)
        .on_press(|st: &mut WatchmanState| {
            st.task_board.kind_picker_open = !st.task_board.kind_picker_open;
        })
        .child(text(tb.pad_kind).font(typo::small()).color(t.content))
        .child(glass_icon(t, &ic::CHEVRON_DOWN, 11.0, t.content_muted));

    let mut kind_menu = col().w_full().padding(4.0).gap(2.0);
    for k in SCRATCHPAD_KINDS {
        let kv = k;
        kind_menu = kind_menu.child(menu_item(
            t,
            format!("task-pad-kind-{k}"),
            k,
            None,
            None,
            tb.pad_kind == k,
            false,
            None,
            move |st: &mut WatchmanState| {
                st.task_board.pad_kind = kv;
                st.task_board.kind_picker_open = false;
            },
        ));
    }

    let kind_pop = glass_popover(
        "task-pad-kind-pop",
        t,
        kit,
        overlays,
        tb.kind_picker_open,
        Placement::BottomStart,
        140.0,
        kind_trigger,
        kind_menu,
        |st: &mut WatchmanState| st.task_board.kind_picker_open = false,
    );

    let compose = neu_outset(
        col()
            .w_full()
            .padding(10.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(kind_pop)
                    .child(
                        text("Append directive or note for all agents")
                            .font(typo::small())
                            .color(t.content_faint),
                    ),
            )
            .child(
                row()
                    .w_full()
                    .center_y()
                    .gap(8.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "task-pad-body-in",
                        &tb.pad_body,
                        "Write a note, decision, or blocker…",
                        None,
                        |st: &mut WatchmanState| &mut st.task_board.pad_body,
                    )))
                    .child(button(
                        t,
                        "task-pad-append-btn",
                        if tb.busy_action == Some("scratchpad") {
                            "Saving…"
                        } else {
                            "Append"
                        },
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.append_task_scratchpad_action(),
                    )),
            ),
        t,
        10.0,
    );

    let mut out = col().w_full().gap(10.0).child(compose);
    if entries.is_empty() {
        out = out.child(
            el().w_full().py(20.0).center().child(
                text("No scratchpad entries yet.")
                    .font(typo::small())
                    .color(t.content_faint),
            ),
        );
    } else {
        for (i, entry) in entries.iter().enumerate() {
            // Wrap scratchpad metadata and compact timestamps so note headers never overflow right.
            let mut card = col()
                .key(format!("task-sp-{i}"))
                .w_full()
                .min_w(0.0)
                .padding(10.0)
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .center_y()
                        .flex_wrap()
                        .gap(6.0)
                        .child(badge(t, entry.kind.to_ascii_uppercase(), kind_color(&entry.kind, t)))
                        .child(text(agent_tag(Some(&entry.agent), entry.account.as_deref())).font(typo::small()).color(t.content_secondary).min_w(0.0).shrink().truncate())
                        .child(el().grow(1.0).min_w(0.0))
                        .children(entry.ts.as_ref().map(|ts| {
                            text(format_compact_ts(ts)).font(typo::mono()).color(t.content_faint)
                        })),
                )
                .child(text(entry.body.clone()).font(typo::small()).color(t.content).w_full().min_w(0.0).shrink().wrap());
            if !entry.refs.is_empty() {
                let mut refs_row = row().w_full().min_w(0.0).flex_wrap().gap(4.0);
                for r in entry.refs.iter().take(6) {
                    refs_row = refs_row.child(badge(t, r.clone(), t.content_muted));
                }
                card = card.child(refs_row);
            }
            out = out.child(neu_raised(card, t, 10.0));
        }
    }
    out
}

/// Renders the Task Board Handoffs tab with wrapped next-action cards and evidence groups.
/// Topic: task board ui
fn handoffs_tab(t: &WatchmanTheme, handoffs: &[TaskHandoff]) -> El {
    if handoffs.is_empty() {
        return el().w_full().py(24.0).center().child(
            text("No structured handoffs recorded yet.")
                .font(typo::small())
                .color(t.content_faint),
        );
    }
    let mut out = col().w_full().gap(10.0);
    for (i, ho) in handoffs.iter().enumerate() {
        // Wrap handoff agent header and shorten timestamps so handoff cards never overflow right.
        let mut card = col()
            .key(format!("task-ho-{i}"))
            .w_full()
            .min_w(0.0)
            .padding(12.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(6.0)
                    .child(text(agent_tag(Some(&ho.from_agent), ho.from_account.as_deref())).font(typo::label()).color(t.content))
                    .child(text("→").font(typo::small()).color(t.content_faint))
                    .child(text(agent_tag(Some(&ho.to_agent), ho.to_account.as_deref())).font(typo::label()).color(t.content))
                    .child(el().grow(1.0).min_w(0.0))
                    .children(ho.ts.as_ref().map(|ts| {
                        text(format_compact_ts(ts)).font(typo::mono()).color(t.content_faint)
                    })),
            );
        // Wrap handoff next-action text inside a vertical container so long lines never clip.
        if !ho.requested_next_action.is_empty() {
            card = card.child(neu_inset(
                col().w_full().min_w(0.0).px(10.0).py(7.0).child(
                    text(format!("Next: {}", ho.requested_next_action))
                        .font(typo::small())
                        .color(t.content)
                        .w_full()
                        .min_w(0.0)
                        .shrink()
                        .wrap(),
                ),
                t,
                8.0,
            ));
        }
        card = card
            .children(bullet_group(t, "Facts", &ho.facts, false, false))
            .children(bullet_group(t, "Files touched", &ho.files_touched, true, false))
            .children(bullet_group(t, "Evidence", &ho.evidence, false, false))
            .children(bullet_group(t, "Uncertainties", &ho.uncertainties, false, false));
        out = out.child(neu_raised(card, t, 10.0));
    }
    out
}

/// Renders the Task Board Reviews & Gates tab with wrapped test commands and review cards.
/// Topic: task board ui
fn reviews_and_gates_tab(
    t: &WatchmanTheme,
    real_tests: &[RealTestSpec],
    test_results: &[RealTestResult],
    gates: &[TaskGateResult],
    reviews: &[TaskReview],
) -> El {
    if real_tests.is_empty() && gates.is_empty() && reviews.is_empty() {
        return el().w_full().py(24.0).center().child(
            text("No functional tests, gate runs, or reviews yet.")
                .font(typo::small())
                .color(t.content_faint),
        );
    }
    let mut out = col().w_full().gap(12.0);

    if !real_tests.is_empty() {
        let mut sec = col().w_full().gap(8.0).child(
            row()
                .center_y()
                .gap(6.0)
                .child(glass_icon(t, &ic::CHECK_CIRCLE, 13.0, t.content_muted))
                .child(
                    text(format!("REAL FUNCTIONAL TESTS ({})", real_tests.len()))
                        .font(typo::badge())
                        .color(t.content_muted),
                ),
        );
        for spec in real_tests {
            let latest = test_results.iter().rev().find(|r| r.test_id == spec.id);
            let (status_lbl, status_col) = match latest {
                Some(r) if r.passed => ("PASS", t.sage),
                Some(_) => ("FAIL", t.danger),
                None => ("PENDING", t.skill),
            };
            let mut card = col()
                .key(format!("task-rt-{}", spec.id))
                .w_full()
                .padding(10.0)
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(6.0)
                        .child(badge(t, status_lbl, status_col))
                        .child(
                            text(spec.title.clone())
                                .font(typo::label())
                                .color(t.content)
                                .truncate(),
                        )
                        .children((!spec.target_component.is_empty()).then(|| {
                            badge(t, spec.target_component.clone(), t.content_muted)
                        })),
                )
                // Wrap verification commands inside a vertical box so long shell lines never clip.
                .child(neu_inset(
                    col().w_full().min_w(0.0).px(8.0).py(5.0).child(
                        text(spec.command.clone())
                            .font(typo::mono())
                            .color(t.content_secondary)
                            .w_full()
                            .min_w(0.0)
                            .shrink()
                            .wrap(),
                    ),
                    t,
                    6.0,
                ));
            if !spec.expected_behavior.is_empty() {
                card = card.child(
                    text(format!("Expected: {}", spec.expected_behavior))
                        .font(typo::small())
                        .color(t.content_secondary)
                        .wrap(),
                );
            }
            if let Some(res) = latest {
                card = card.child(
                    col()
                        .w_full()
                        .px(8.0)
                        .py(6.0)
                        .gap(4.0)
                        .radius(6.0)
                        .fill(t.content.alpha(0.03))
                        .child(
                            row()
                                .w_full()
                                .gap(8.0)
                                .child(
                                    text(agent_tag(
                                        Some(&res.tested_by_agent),
                                        res.tested_by_account.as_deref(),
                                    ))
                                    .font(typo::small())
                                    .color(t.content_muted),
                                )
                                .child(
                                    text(format!("exit {}", res.exit_code))
                                        .font(typo::mono())
                                        .color(t.content_faint),
                                ),
                        )
                        .children((!res.observed_output.is_empty()).then(|| {
                            text(res.observed_output.chars().take(280).collect::<String>())
                                .font(typo::mono())
                                .color(t.content_secondary)
                                .wrap()
                        })),
                );
            }
            sec = sec.child(neu_raised(card, t, 10.0));
        }
        out = out.child(sec);
    }

    if !gates.is_empty() {
        let mut sec = col().w_full().gap(8.0).child(
            row()
                .center_y()
                .gap(6.0)
                .child(glass_icon(t, &ic::SHIELD, 13.0, t.content_muted))
                .child(
                    text(format!("GATES ({})", gates.len()))
                        .font(typo::badge())
                        .color(t.content_muted),
                ),
        );
        for (i, gate) in gates.iter().enumerate() {
            let card = col()
                .key(format!("task-gate-{i}"))
                .w_full()
                .padding(10.0)
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(6.0)
                        .child(badge(
                            t,
                            if gate.passed { "PASSED" } else { "BLOCKED" },
                            if gate.passed { t.sage } else { t.danger },
                        ))
                        .children(gate.observed_test_count.map(|n| {
                            text(format!("{n} tests"))
                                .font(typo::mono())
                                .color(t.content_muted)
                        }))
                        .children(gate.agent.as_deref().map(|ag| {
                            text(agent_tag(Some(ag), gate.account.as_deref()))
                                .font(typo::small())
                                .color(t.content_faint)
                        })),
                )
                .children(gate.summary.as_ref().map(|sm| {
                    text(sm.clone())
                        .font(typo::small())
                        .color(t.content_secondary)
                        .wrap()
                }))
                .children(bullet_group(t, "Violations", &gate.violations, false, true));
            sec = sec.child(neu_raised(card, t, 10.0));
        }
        out = out.child(sec);
    }

    if !reviews.is_empty() {
        let mut sec = col().w_full().gap(8.0).child(
            text(format!("REVIEWS ({})", reviews.len()))
                .font(typo::badge())
                .color(t.content_muted),
        );
        for (i, rev) in reviews.iter().enumerate() {
            let approved = matches!(
                rev.verdict.to_ascii_lowercase().as_str(),
                "approve" | "approved"
            );
            let card = col()
                .key(format!("task-rev-{i}"))
                .w_full()
                .padding(10.0)
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(6.0)
                        .child(
                            text(agent_tag(
                                Some(&rev.reviewer_agent),
                                rev.reviewer_account.as_deref(),
                            ))
                            .font(typo::label())
                            .color(t.content),
                        )
                        .child(badge(
                            t,
                            rev.verdict.to_ascii_uppercase(),
                            if approved { t.sage } else { t.skill },
                        ))
                        .child(el().grow(1.0))
                        .child(
                            text(format!("score {:.1}", rev.score))
                                .font(typo::mono())
                                .color(t.content_muted),
                        ),
                )
                .children(bullet_group(t, "Blocking issues", &rev.blocking_issues, false, true))
                .children(bullet_group(t, "Non-blocking", &rev.non_blocking_issues, false, false))
                .children(bullet_group(t, "Evidence checked", &rev.evidence_checked, false, false))
                .children(rev.recommended_next_step.as_ref().map(|nxt| {
                    text(format!("Next: {nxt}"))
                        .font(typo::small())
                        .color(t.content_secondary)
                        .wrap()
                }));
            sec = sec.child(neu_raised(card, t, 10.0));
        }
        out = out.child(sec);
    }

    out
}

/// Orders task trace events chronologically for the compact Swarm Replay timeline
/// and totals measured latency and USD cost across all recorded steps.
///
/// Topic: task board
fn sort_swarm_replay_events(events: &[TaskTraceEvent]) -> (Vec<&TaskTraceEvent>, u64, f64) {
    let mut ordered: Vec<&TaskTraceEvent> = events.iter().collect();
    ordered.sort_by(|a, b| a.ts.as_deref().unwrap_or("").cmp(b.ts.as_deref().unwrap_or("")));
    let total_ms: u64 = ordered.iter().filter_map(|e| e.latency_ms).sum();
    let total_cost: f64 = ordered.iter().filter_map(|e| e.cost_usd).sum();
    (ordered, total_ms, total_cost)
}

/// Renders the chronological Swarm Replay timeline and summary metrics inside the Trace tab.
/// Uses bounded, wrapped cards with compact timestamps so agent/model labels never overflow right.
/// Topic: task board
fn trace_tab(t: &WatchmanTheme, events: &[TaskTraceEvent]) -> El {
    if events.is_empty() {
        return el().w_full().py(24.0).center().child(
            text("No trace events recorded yet.")
                .font(typo::small())
                .color(t.content_faint),
        );
    }
    let (ordered, total_ms, total_cost) = sort_swarm_replay_events(events);
    let mut out = col().w_full().min_w(0.0).gap(6.0).child(
        row()
            .key("swarm-replay-summary")
            .w_full()
            .min_w(0.0)
            .px(10.0)
            .py(6.0)
            .center_y()
            .flex_wrap()
            .gap(8.0)
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(t.content.alpha(0.035))
            .border(t.hair, t.stroke)
            .child(
                text(format!("Swarm Replay · {} events", ordered.len()))
                    .font(typo::label())
                    .color(t.content)
                    .min_w(0.0)
                    .shrink()
                    .truncate(),
            )
            .child(el().grow(1.0).min_w(0.0))
            .child(
                text(format!("{total_ms}ms · {}", format_cost(total_cost)))
                    .font(typo::mono())
                    .color(t.content_muted),
            ),
    );
    for (i, ev) in ordered.iter().enumerate() {
        let mut metrics = Vec::new();
        if let Some(ms) = ev.latency_ms {
            metrics.push(format!("{ms}ms"));
        }
        if let Some(c) = ev.cost_usd {
            metrics.push(format_cost(c));
        }
        let has_meta = ev.agent.as_deref().is_some_and(|a| !a.is_empty())
            || ev.model.as_deref().is_some_and(|m| !m.is_empty());
        // Render each trace event inside a clipped vertical box with compact time + wrapped metadata.
        let mut ev_card = col()
            .key(format!("task-trace-{i}"))
            .w_full()
            .min_w(0.0)
            .px(10.0)
            .py(7.0)
            .gap(4.0)
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(t.content.alpha(0.025))
            .border(t.hair, t.stroke)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(7.0)
                    .children(ev.ts.as_ref().map(|ts| {
                        text(format_compact_ts(ts))
                            .font(typo::mono())
                            .color(t.content_faint)
                    }))
                    .child(badge(t, ev.event.clone(), t.content))
                    .child(el().grow(1.0).min_w(0.0))
                    .children((!metrics.is_empty()).then(|| {
                        text(metrics.join(" · "))
                            .font(typo::mono())
                            .color(t.content_faint)
                    })),
            );
        if has_meta {
            ev_card = ev_card.child(
                row()
                    .key(format!("task-trace-meta-{i}"))
                    .w_full()
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(8.0)
                    .children(ev.agent.as_deref().filter(|a| !a.is_empty()).map(|ag| {
                        text(agent_tag(Some(ag), ev.account.as_deref()))
                            .font(typo::small())
                            .color(t.content_secondary)
                            .min_w(0.0)
                            .shrink()
                            .truncate()
                    }))
                    .children(ev.model.as_deref().filter(|m| !m.is_empty()).map(|m| {
                        text(m.to_string())
                            .font(typo::mono())
                            .color(t.content_faint)
                            .min_w(0.0)
                            .shrink()
                            .truncate()
                    })),
            );
        }
        out = out.child(ev_card);
    }
    out
}

/// 1:1 `TaskListPreview.tsx` compact live checklist card (shows completed / in-progress / pending
/// checklist items inside Session transcripts or previews).
pub fn task_list_preview(
    t: &WatchmanTheme,
    key: impl Into<String>,
    items: &[(&str, &str)],
    explanation: Option<&str>,
) -> El {
    let done = items.iter().filter(|(_, st)| *st == "completed").count();
    let progress = format!("{done}/{} done", items.len());
    let mut list = col().w_full().py(4.0).gap(2.0);
    for (idx, (label, status)) in items.iter().enumerate() {
        let (icon, col_ic, text_col) = match *status {
            "completed" => (&ic::CHECK_CIRCLE, t.sage, t.content_faint),
            "in_progress" => (&ic::PLAY, t.accent, t.content),
            "cancelled" => (&ic::MINIMIZE, t.content_faint, t.content_faint),
            _ => (&ic::CIRCLE_DASHED, t.content_muted, t.content_secondary),
        };
        list = list.child(
            row()
                .key(format!("task-preview-item-{idx}"))
                .w_full()
                .px(10.0)
                .py(5.0)
                .center_y()
                .gap(8.0)
                .child(glass_icon(t, icon, 13.0, col_ic))
                .child(
                    text((*label).to_string())
                        .font(typo::small())
                        .color(text_col)
                        .wrap(),
                ),
        );
    }

    let mut hdr_col = col()
        .grow(1.0)
        .min_w(0.0)
        .gap(2.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(text("Tasks").font(typo::mono()).color(t.content))
                .child(badge(t, progress, t.content_muted)),
        );
    if let Some(exp) = explanation {
        hdr_col = hdr_col.child(
            text(exp.to_string())
                .font(typo::small())
                .color(t.content_muted)
                .wrap(),
        );
    }

    neu_outset(
        col()
            .key(key.into())
            .w_full()
            .child(
                row()
                    .w_full()
                    .px(10.0)
                    .py(8.0)
                    .gap(8.0)
                    .child(glass_icon(t, &ic::LIST_END, 14.0, t.content_muted))
                    .child(hdr_col),
            )
            .child(glass_divider(t))
            .child(list),
        t,
        10.0,
    )
}

/// Finds the active (or most recent) Orchestration Run belonging to the currently selected project
/// so the Tasks drawer displays live orchestration tasks even before a `/v1/memory/tasks` blackboard exists.
/// Topic: task board
fn active_project_orch_run(s: &WatchmanState) -> Option<(usize, &crate::state::SessionOrchRun)> {
    let cwd = s.active_workspace_cwd();
    let norm = |p: &str| {
        p.trim()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_ascii_lowercase()
    };
    let want = norm(&cwd);
    if let Some(sess) = s.sessions.get(s.active_session)
        && let Some(ref run) = sess.orch_run
        && !run.tasks.is_empty()
        && (want.is_empty() || norm(&sess.project_path) == want)
    {
        return Some((s.active_session, run));
    }
    s.sessions
        .iter()
        .enumerate()
        .find_map(|(idx, sess)| {
            let run = sess.orch_run.as_ref()?;
            if run.tasks.is_empty() {
                return None;
            }
            if !want.is_empty() && norm(&sess.project_path) != want {
                return None;
            }
            Some((idx, run))
        })
}

#[cfg(test)]
mod tests {
    use watchman_engine::{OrchTaskSnapshot, ProjectItem};

    use super::*;
    use crate::state::{SessionOrchRun, SessionRecord};

    #[test]
    fn active_project_orch_run_surfaces_live_tasks_for_selected_project() {
        let mut s = WatchmanState::default();
        s.engine.projects = vec![ProjectItem {
            id: "p1".into(),
            name: "Pool".into(),
            path: r"D:\Systum\pool".into(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 0,
            deletions: 0,
        }];
        s.active_project = 0;
        let sess = SessionRecord {
            id: "s1".into(),
            project_path: r"D:\Systum\pool".into(),
            orch_run: Some(SessionOrchRun {
                run_id: "r1".into(),
                status: "active".into(),
                tasks: vec![OrchTaskSnapshot {
                    task_id: "t1".into(),
                    title: "Build table".into(),
                    harness: "agy".into(),
                    model: "gemini-4-neon".into(),
                    status: "running".into(),
                    ..OrchTaskSnapshot::default()
                }],
                ..SessionOrchRun::default()
            }),
            ..SessionRecord::default()
        };
        s.sessions = vec![sess];
        let found = active_project_orch_run(&s).expect("finds active project orch run");
        assert_eq!(found.0, 0);
        assert_eq!(found.1.tasks.len(), 1);
    }

    /// A very long task title in the Task Board selector must truncate inside its flex slot and
    /// never overlap the `+ New task` or `Repo map` buttons.
    /// Topic: tests
    #[test]
    fn task_board_long_title_selector_never_overlaps_header_buttons() {
        // Initialize the drawer open inside the struct literal to satisfy clippy::field_reassign_with_default.
        let mut s = WatchmanState {
            tasks_drawer_open: true,
            ..WatchmanState::default()
        };
        s.task_board.selected_id = Some("t-long".into());
        s.task_board.tasks = vec![watchman_engine::TaskBoardSummary {
            task_id: "t-long".into(),
            title: "Continue and complete the current development plan for this project with many extra words".into(),
            stage: "discover".into(),
            status: "active".into(),
            iteration: 1,
            ..Default::default()
        }];
        let mut rt = rune::Runtime::new(
            s,
            crate::shell::view,
            (1280.0, 800.0),
            rune::Env::new(true, 1.0),
        );
        rt.frame(0.0);
        let (sel_x, sel_y) = rt.find("task-board-selector").expect("selector center");
        let (new_x, new_y) = rt.find("task-board-new-btn").expect("new task button center");
        let (repo_x, repo_y) = rt.find("task-board-repomap-btn").expect("repo map button center");
        assert!(
            sel_x + 20.0 < new_x && new_x + 20.0 < repo_x,
            "header controls must stay cleanly separated left-to-right: sel={sel_x} new={new_x} repo={repo_x}"
        );
        assert!(
            (sel_y - new_y).abs() < 6.0 && (new_y - repo_y).abs() < 6.0,
            "header controls must align on one row: sel_y={sel_y} new_y={new_y} repo_y={repo_y}"
        );
        // Clicking `+ New task` must toggle creating without being intercepted by the task selector.
        rt.pointer_down(new_x, new_y);
        rt.pointer_up(new_x, new_y);
        rt.frame(0.016);
        assert!(rt.state.task_board.creating);
        assert!(!rt.state.task_board.task_picker_open);
    }

    /// Verifies that Swarm Replay orders trace events chronologically by timestamp
    /// and accurately totals latency and USD cost.
    ///
    /// Topic: tests
    #[test]
    fn swarm_replay_orders_events_chronologically_and_totals_metrics() {
        let evs = vec![
            TaskTraceEvent {
                ts: Some("2026-12-28T16:10:00Z".into()),
                event: "worker.done".into(),
                agent: Some("codex".into()),
                latency_ms: Some(420),
                cost_usd: Some(0.02),
                ..Default::default()
            },
            TaskTraceEvent {
                ts: Some("2026-12-28T16:05:00Z".into()),
                event: "worker.spawn".into(),
                agent: Some("claude".into()),
                latency_ms: Some(80),
                cost_usd: Some(0.01),
                ..Default::default()
            },
        ];
        let (ordered, total_ms, total_cost) = sort_swarm_replay_events(&evs);
        assert_eq!(ordered[0].event, "worker.spawn");
        assert_eq!(ordered[1].event, "worker.done");
        assert_eq!(total_ms, 500);
        assert!((total_cost - 0.03).abs() < 1e-6);
        assert_eq!(format_cost(-0.0), "$0.000");
        assert_eq!(format_compact_ts("2026-12-30T02:15:54.764873700+00:00"), "02:15:54");
    }

    /// Verifies Trace tab Swarm Replay event rows and metadata stay inside the drawer bounds.
    /// Topic: tests
    #[test]
    fn swarm_replay_trace_rows_stay_within_drawer_width() {
        let mut s = WatchmanState { tasks_drawer_open: true, ..WatchmanState::default() };
        s.task_board.tab = TaskBoardTab::Trace;
        s.task_board.snapshot = Some(TaskBoardSnapshot {
            recent_trace: vec![TaskTraceEvent {
                ts: Some("2026-12-30T02:15:54.764873700+00:00".into()),
                event: "scratchpad_appended".into(),
                agent: Some("watchman/orchestrator-lead".into()),
                model: Some("gemini-4-neon".into()),
                latency_ms: Some(0),
                cost_usd: Some(-0.0),
                ..Default::default()
            }],
            ..Default::default()
        });
        let mut rt = rune::Runtime::new(s, crate::shell::view, (1000.0, 720.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (card_x, _) = rt.find("task-trace-0").expect("trace card laid out");
        let (meta_x, _) = rt.find("task-trace-meta-0").expect("trace metadata row laid out");
        assert!(card_x < 1000.0 && meta_x < 1000.0, "trace row overflowed right edge: card={card_x} meta={meta_x}");
    }
}
