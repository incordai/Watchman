//! Interactive Session cards for Orchestration Proposals (Go / Workers / Discard),
//! Active Orchestration Runs (Workers + Pause / Resume / Wake / Stop),
//! Standalone Plan Previews (Approve & Build), and Saved Drafts.

#![forbid(unsafe_code)]

// Import Kit/Placement and glass popover primitives for the Go card per-task Model Picker dropdown.
use rune::{El, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, dropdown_trigger, glass_icon, glass_input,
    glass_popover, icon_button, menu_header, neu_outset, neu_raised, neu_thinking_dots_inline,
    status_dot,
};
use watchman_theme::{WatchmanTheme, dim, srgb, typo};

use crate::state::{
    SessionDraftItem, SessionOrchProposal, SessionOrchRun, SessionPlanPreview, WatchmanState,
};

/// 1:1 `OrchestrationPreview.tsx`: Proposal card rendered ONLY after the lead settles
/// (`!sess.busy && prop.status != "planning"`, matching `AgentTranscript.tsx` lines 1094–1105).
/// Shows explicit worker count, assigned worker models, and an interactive per-task Model Picker
/// dropdown (1:1 `OrchestrationPreview.tsx::AssignmentModel`) before the owner clicks Go.
/// Topic: orchestration ui
pub(super) fn orch_proposal_card(
    s: &WatchmanState,
    sess_idx: usize,
    prop: &SessionOrchProposal,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let busy = s.sessions.get(sess_idx).is_some_and(|x| x.busy);
    let editable = prop.status == "ready" && !prop.approving && !busy;
    let starting = prop.approving || prop.status == "starting";
    let can_start = prop.status == "ready" || prop.status == "starting";

    let total_est: u64 = prop.tasks.iter().filter_map(|tk| tk.estimate).sum();
    let est_missing = prop.tasks.iter().filter(|tk| tk.estimate.is_none()).count();
    let author_label = if prop.author_name.trim().is_empty() {
        watchman_engine::harness_title(&prop.author_harness).to_string()
    } else {
        prop.author_name.clone()
    };
    let mut sub_parts = vec![format!("Lead · {author_label}")];
    let effective_workers = prop.max_workers.max(1).min(prop.tasks.len().max(1));
    sub_parts.push(format!(
        "{effective_workers} {}",
        if effective_workers == 1 { "worker" } else { "workers" }
    ));
    if !prop.tasks.is_empty() {
        sub_parts.push(format!(
            "{} {}",
            prop.tasks.len(),
            if prop.tasks.len() == 1 { "task" } else { "tasks" }
        ));
    }
    let mut unique_models: Vec<String> = Vec::new();
    for tk in &prop.tasks {
        let lbl = if tk.model.trim().is_empty() {
            watchman_engine::harness_title(&tk.harness).to_string()
        } else {
            tk.model.trim().to_string()
        };
        if !lbl.is_empty() && !unique_models.iter().any(|m| m.eq_ignore_ascii_case(&lbl)) {
            unique_models.push(lbl);
        }
    }
    if !unique_models.is_empty() {
        sub_parts.push(format!("Models · {}", unique_models.join(", ")));
    }
    if prop.docs_only {
        sub_parts.push("Documents only".into());
    }
    if total_est > 0 {
        let suffix = if est_missing > 0 {
            format!(" + {est_missing} not estimated")
        } else {
            String::new()
        };
        sub_parts.push(format!(
            "about {}{suffix}",
            watchman_engine::format_orch_estimate(total_est)
        ));
    }
    let subtitle = sub_parts.join(" · ");

    // Only hide Go / Talk more / Research more when an orchestration run is actually active
    // or paused (or this proposal itself was already approved). A finished/stopped earlier
    // run card in the same session MUST NEVER block confirmation on a newer ready proposal!
    let has_active_run = s
        .sessions
        .get(sess_idx)
        .and_then(|x| x.orch_run.as_ref())
        .is_some_and(|r| matches!(r.status.as_str(), "active" | "paused"));
    let has_approved_run = prop.status == "approved"
        && s.sessions
            .get(sess_idx)
            .is_some_and(|x| x.orch_run.is_some());
    let mut action_row = row().shrink_by(0.0).flex_wrap().center_y().gap(6.0);
    if has_active_run || has_approved_run {
        // Open the Task Board drawer (where live worker tasks, tests, and traces live) instead of
        // switching to the `Sessions` sidebar tab which only lists lead sessions.
        action_row = action_row.child(button(
            t,
            "orch-view-agents-btn",
            "View workers",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::BOT),
            None,
            None,
            move |st: &mut WatchmanState| {
                if !st.tasks_drawer_open {
                    st.toggle_tasks_drawer();
                } else {
                    st.refresh_task_board(None);
                }
            },
        ));
    } else {
        if prop.status == "invalid" {
            action_row = action_row.child(button(
                t,
                "orch-retry-btn",
                "Try again",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::REFRESH),
                None,
                None,
                move |st: &mut WatchmanState| st.orch_proposal_retry(sess_idx),
            ));
        }
        if prop.status == "ready" {
            action_row = action_row
                .child(button(
                    t,
                    "orch-talk-more-btn",
                    "Talk more",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    move |st: &mut WatchmanState| st.orch_proposal_talk_more(sess_idx),
                ))
                .child(button(
                    t,
                    "orch-research-more-btn",
                    "Research more",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    move |st: &mut WatchmanState| st.orch_proposal_research_more(sess_idx),
                ));
        }
        if can_start {
            action_row = action_row.child(button(
                t,
                "orch-approve-btn",
                if starting { "Starting…" } else { "Go" },
                ButtonKind::Primary,
                ButtonSize::Sm,
                Some(&ic::PLAY),
                None,
                None,
                move |st: &mut WatchmanState| st.orch_proposal_approve_and_start(sess_idx),
            ));
        }
    }

    let header = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .px(12.0)
        .py(10.0)
        .center_y()
        .gap(10.0)
        .child(
            el().size(32.0, 32.0)
                .shrink_by(0.0)
                .radius(8.0)
                .fill(t.content.alpha(0.07))
                .center()
                .child(glass_icon(t, &ic::SPARKLES, 15.0, t.content_muted)),
        )
        .child(
            col()
                .grow(1.0)
                .min_w(180.0)
                .gap(2.0)
                .child(
                    text(prop.title.clone())
                        .font(typo::label())
                        .color(t.content)
                        .truncate(),
                )
                .child(
                    text(subtitle)
                        .font(typo::badge())
                        .color(t.content_faint)
                        .truncate(),
                ),
        )
        .child(action_row);

    // Constrain card and every wrapped text section via `col().w_full().min_w(0.0)` plus
    // `text(...).w_full().min_w(0.0).shrink().wrap()` instead of `el()` (which is a horizontal
    // Row and gives non-shrinking wrapped text its full unwrapped single-line width, clipping it).
    let mut card = col()
        .key("orch-proposal-card")
        .w_full()
        .min_w(0.0)
        .radius(12.0)
        .clip_rounded(12.0)
        .fill(t.content.alpha(0.03))
        .border(t.hair, t.content.alpha(0.10))
        .child(header);

    if let Some(ref expl) = prop.explanation
        && !expl.trim().is_empty()
    {
        card = card.child(
            col().w_full().min_w(0.0).px(12.0).pb(10.0).child(
                text(expl.trim().to_string())
                    .font(typo::small())
                    .color(t.content_secondary)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .wrap(),
            ),
        );
    } else if !prop.summary.trim().is_empty() {
        card = card.child(
            col().w_full().min_w(0.0).px(12.0).pb(10.0).child(
                text(prop.summary.trim().to_string())
                    .font(typo::small())
                    .color(t.content_secondary)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .wrap(),
            ),
        );
    }

    if prop.status == "replaced" {
        card = card.child(
            col().w_full().min_w(0.0).px(12.0).pb(10.0).child(
                text("Replaced by a newer plan after Research more. Use the newest card.")
                    .font(typo::small())
                    .color(t.content_muted)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .wrap(),
            ),
        );
    } else if starting {
        card = card.child(
            col().w_full().min_w(0.0).px(12.0).pb(10.0).child(
                text("Go confirmed — starting work now…")
                    .font(typo::small())
                    .color(t.content_secondary)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .wrap(),
            ),
        );
    }

    if !prop.tasks.is_empty() {
        let visible_count = if prop.show_all_tasks {
            prop.tasks.len()
        } else {
            prop.tasks.len().min(3)
        };
        let mut tasks_col = col()
            .w_full()
            .child(el().w_full().h(t.hair).fill(t.stroke))
            .py(4.0);
        for task in prop.tasks.iter().take(visible_count) {
            let open = prop.expanded_task_ids.iter().any(|x| x == &task.id);
            let tid_toggle = task.id.clone();
            let model_lbl = if task.model.is_empty() {
                watchman_engine::harness_title(&task.harness).to_string()
            } else {
                format!(
                    "{} · {}",
                    watchman_engine::harness_title(&task.harness),
                    task.model
                )
            };
            let diff_est = match (&task.difficulty, task.estimate) {
                (Some(d), Some(e)) => Some(format!("{d} · ~{}", watchman_engine::format_orch_estimate(e))),
                (Some(d), None) => Some(d.clone()),
                (None, Some(e)) => Some(format!("~{}", watchman_engine::format_orch_estimate(e))),
                (None, None) => None,
            };
            let mut item = col().w_full().child(
                row()
                    .key(format!("orch-task-row-{}", task.id))
                    .w_full()
                    .px(12.0)
                    .py(6.0)
                    .center_y()
                    .gap(8.0)
                    .hover(t.content.alpha(0.05))
                    .on_press(move |st: &mut WatchmanState, _: &mut rune::Tx| {
                        st.orch_proposal_toggle_task(sess_idx, tid_toggle.clone());
                    })
                    .child(glass_icon(
                        t,
                        if open { &ic::CHEVRON_DOWN } else { &ic::CHEVRON_RIGHT },
                        12.0,
                        t.content_muted,
                    ))
                    .children((!task.id.trim().is_empty()).then(|| {
                        badge(t, task.id.clone(), t.content_faint)
                    }))
                    .child(
                        text(task.title.clone())
                            .font(typo::small())
                            .color(t.content)
                            .grow(1.0)
                            .min_w(0.0)
                            .truncate(),
                    )
                    .children(diff_est.map(|lbl| {
                        text(lbl)
                            .font(typo::badge())
                            .color(t.content_faint)
                            .shrink_by(0.0)
                    }))
                    // Editable Go card task rows expose a wide non-shrinking Model Picker dropdown
                    // so full names like `Antigravity · gemini-helium` stay readable without clipping.
                    .child({
                        if editable {
                            el().shrink_by(0.0).child(orch_task_model_picker_popover(
                                s,
                                sess_idx,
                                task,
                                &model_lbl,
                                t,
                                kit,
                                overlays,
                            ))
                        } else {
                            el().key(format!("orch-task-harness-{}", task.id))
                                .shrink_by(0.0)
                                .px(8.0)
                                .py(3.0)
                                .radius(6.0)
                                .fill(t.content.alpha(0.05))
                                .child(
                                    text(model_lbl)
                                        .font(typo::badge())
                                        .color(t.content_muted)
                                        .max_w(240.0)
                                        .truncate(),
                                )
                        }
                    }),
            );
            if open {
                let mut details = col()
                    .w_full()
                    .pl(32.0)
                    .pr(12.0)
                    .pb(8.0)
                    .gap(5.0);
                if !task.prompt.trim().is_empty() {
                    // Allow selecting and copying proposed task instructions.
                    details = details.child(
                        text(task.prompt.trim().to_string())
                            .font(typo::small())
                            .color(t.content_secondary)
                            .selectable(true)
                            .wrap(),
                    );
                }
                if !task.files.is_empty() {
                    details = details.child(
                        text(format!("Files · {}", task.files.join(", ")))
                            .font(typo::badge())
                            .color(t.content_faint)
                            .wrap(),
                    );
                }
                if let Some(ref tst) = task.test
                    && !tst.trim().is_empty()
                {
                    details = details.child(
                        text(format!("Tested by · {}", tst.trim()))
                            .font(typo::badge())
                            .color(t.content_faint)
                            .wrap(),
                    );
                }
                if let Some(est) = task.estimate {
                    details = details.child(
                        text(format!(
                            "Estimate · about {}",
                            watchman_engine::format_orch_estimate(est)
                        ))
                        .font(typo::badge())
                        .color(t.content_faint),
                    );
                }
                if !task.depends_on.is_empty() {
                    let dep_names = task
                        .depends_on
                        .iter()
                        .map(|did| {
                            prop.tasks
                                .iter()
                                .find(|e| &e.id == did)
                                .map(|e| e.title.as_str())
                                .unwrap_or(did.as_str())
                        })
                        .collect::<Vec<_>>()
                        .join(", ");
                    details = details.child(
                        text(format!("After · {dep_names}"))
                            .font(typo::badge())
                            .color(t.content_faint)
                            .wrap(),
                    );
                }
                item = item.child(details);
            }
            tasks_col = tasks_col.child(item);
        }
        card = card.child(tasks_col);

        if prop.tasks.len() > 3 {
            let remaining = prop.tasks.len() - 3;
            let toggle_lbl = if prop.show_all_tasks {
                "Show fewer tasks".to_string()
            } else {
                format!(
                    "Show {remaining} more {}",
                    if remaining == 1 { "task" } else { "tasks" }
                )
            };
            card = card
                .child(el().w_full().h(t.hair).fill(t.stroke))
                .child(
                    row()
                        .key("orch-show-all-tasks")
                        .w_full()
                        .h(30.0)
                        .px(12.0)
                        .center_y()
                        .gap(6.0)
                        .hover(t.content.alpha(0.05))
                    .on_press(move |st: &mut WatchmanState, _: &mut rune::Tx| {
                        st.orch_proposal_toggle_show_all(sess_idx);
                    })
                    .child(glass_icon(
                        t,
                        if prop.show_all_tasks {
                            &ic::CHEVRON_DOWN
                        } else {
                            &ic::CHEVRON_RIGHT
                        },
                        12.0,
                        t.content_faint,
                    ))
                    .child(
                        text(toggle_lbl)
                            .font(typo::badge())
                            .color(t.content_muted),
                    ),
            );
        }
    }

    // Use vertical flex containers with `min_w(0.0)` so rating updates and long CLI error
    // strings wrap cleanly inside the card instead of clipping past the right border.
    if !prop.rating_changes.is_empty() {
        let rc_text = prop.rating_changes.join(" · ");
        card = card.child(
            col().w_full().min_w(0.0).px(12.0).py(6.0).child(
                text(format!("Model ratings updated: {rc_text}"))
                    .font(typo::badge())
                    .color(t.content_faint)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .wrap(),
            ),
        );
    }

    if let Some(ref err) = prop.error {
        // Keep Go refusal errors selectable so the user can copy them directly.
        card = card.child(
            col().w_full().min_w(0.0).px(12.0).py(8.0).child(
                text(err.clone())
                    .font(typo::small())
                    .color(t.danger)
                    .w_full()
                    .min_w(0.0)
                    .shrink()
                    .selectable(true)
                    .wrap(),
            ),
        );
    }

    // Exact `OrchestrationPreviewFooter` 1:1
    let status_lbl = match prop.status.as_str() {
        "approved" => "Approved",
        "ready" => "Awaiting confirmation",
        "replaced" => "Replaced",
        "invalid" => "Needs retry",
        _ => "",
    };
    let worker_limit = prop.worker_limit.clamp(1, 3);
    let mut workers_ctrl = row().center_y().gap(6.0);
    if editable {
        let mut pills = row()
            .center_y()
            .gap(2.0)
            .padding(2.0)
            .radius(6.0)
            .fill(t.content.alpha(0.05));
        for n in 1..=worker_limit {
            let active_n = prop.max_workers == n;
            pills = pills.child(
                el().key(format!("orch-workers-{n}"))
                    .size(20.0, 20.0)
                    .radius(5.0)
                    .center()
                    .fill(if active_n {
                        t.content.alpha(0.14)
                    } else {
                        t.content.alpha(0.0)
                    })
                    .hover(t.content.alpha(0.09))
                    .on_press(move |st: &mut WatchmanState, _: &mut rune::Tx| {
                        st.orch_proposal_set_workers(sess_idx, n);
                    })
                    .child(
                        text(n.to_string())
                            .font(typo::badge())
                            .color(if active_n { t.content } else { t.content_faint }),
                    ),
            );
        }
        workers_ctrl = workers_ctrl
            .child(
                text("Parallel workers")
                    .font(typo::badge())
                    .color(t.content_faint),
            )
            .child(pills);
    } else {
        workers_ctrl = workers_ctrl.child(
            text(format!("{} parallel", prop.max_workers))
                .font(typo::badge())
                .color(t.content_faint),
        );
    }
    workers_ctrl = workers_ctrl.child(
        el().size(18.0, 18.0)
            .center()
            .radius(9.0)
            .help("How many workers run at once. Tasks with dependencies wait either way; each worker edits in its assigned isolated task lane.")
            .child(glass_icon(t, &ic::HELP_CIRCLE, 12.5, t.content_faint)),
    );
    let footer_right = if status_lbl.is_empty() {
        "Shared project folder".to_string()
    } else {
        format!("{status_lbl} · Shared project folder")
    };
    card = card
        .child(el().w_full().h(t.hair).fill(t.stroke))
        // Allow the right-side footer status label to shrink and truncate cleanly on narrow viewports.
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .px(12.0)
                .py(8.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(workers_ctrl)
                .child(
                    text(footer_right)
                        .font(typo::badge())
                        .color(t.content_faint)
                        .min_w(0.0)
                        .shrink()
                        .truncate(),
                ),
        );

    card
}

/// Interactive per-task Model Picker dropdown on the editable Go card (1:1 `AssignmentModel` in
/// old `OrchestrationPreview.tsx`), letting the owner search and select any installed provider
/// and model for each worker task before clicking Go.
/// Topic: orchestration ui
fn orch_task_model_picker_popover(
    s: &WatchmanState,
    sess_idx: usize,
    task: &watchman_engine::OrchProposedTask,
    trigger_label: &str,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let task_id = task.id.as_str();
    let cur_harness = task.harness.as_str();
    let cur_model = task.model.as_str();
    let pop_open = s
        .ws
        .orch_task_model_picker
        .as_ref()
        .is_some_and(|(si, tid)| *si == sess_idx && tid == task_id);
    let cur_norm = WatchmanState::normalize_provider_id(cur_harness);
    let lead_icon = if cur_norm.is_empty() {
        &ic::BOT
    } else {
        ic::resolve_provider(&cur_norm)
    };
    let tid_toggle = task_id.to_string();
    let trigger = dropdown_trigger(
        t,
        format!("orch-task-model-btn-{task_id}"),
        trigger_label.to_string(),
        Some(lead_icon),
        false,
        pop_open,
        Some("Change the worker agent and model for this task before clicking Go"),
        move |st: &mut WatchmanState| {
            let same = st
                .ws
                .orch_task_model_picker
                .as_ref()
                .is_some_and(|(si, tid)| *si == sess_idx && tid == &tid_toggle);
            if same {
                st.ws.orch_task_model_picker = None;
            } else {
                st.ws.orch_task_model_search.clear();
                st.ws.orch_task_model_picker = Some((sess_idx, tid_toggle.clone()));
            }
        },
    );

    let q = s
        .ws
        .orch_task_model_search
        .text
        .trim()
        .to_ascii_lowercase();
    let search_bar = el().w_full().px(8.0).pt(8.0).pb(4.0).child(glass_input(
        t,
        kit,
        format!("orch-task-model-search-{task_id}"),
        &s.ws.orch_task_model_search,
        "Search worker models…",
        Some(&ic::SEARCH),
        |st: &mut WatchmanState| &mut st.ws.orch_task_model_search,
    ));

    let mut list = col()
        .w_full()
        .min_w(0.0)
        .max_h(320.0)
        .scroll(ScrollSpec::default())
        .px(6.0)
        .pb(6.0)
        .gap(2.0);
    let mut shown = 0usize;
    let providers = ["antigravity", "claude", "codex", "copilot", "incode", "opencode"];
    for prov in providers {
        let models = s.models_for_agent(prov);
        if models.is_empty() {
            continue;
        }
        let prov_title = watchman_engine::harness_title(prov);
        let matching: Vec<_> = models
            .iter()
            .filter(|m| {
                q.is_empty()
                    || m.label.to_ascii_lowercase().contains(&q)
                    || m.value.to_ascii_lowercase().contains(&q)
                    || prov_title.to_ascii_lowercase().contains(&q)
            })
            .collect();
        if matching.is_empty() {
            continue;
        }
        list = list.child(menu_header(t, prov_title.to_ascii_uppercase()));
        for m in matching {
            shown += 1;
            let selected = cur_norm == prov
                && (cur_model.eq_ignore_ascii_case(&m.value)
                    || cur_model.eq_ignore_ascii_case(&m.label));
            let disabled = s.model_disabled_reason(prov, Some(&m.value));
            let tid_pick = task_id.to_string();
            let prov_pick = prov.to_string();
            let val_pick = m.value.clone();
            let mut r = row()
                .key(format!("orch-mopt-{task_id}-{prov}-{}", m.value))
                .role("menuitem")
                .w_full()
                .min_w(0.0)
                .px(8.0)
                .py(5.0)
                .gap(7.0)
                .center_y()
                .justify_between()
                .radius(dim::RADIUS_CHIP)
                .fill(if selected {
                    t.selection
                } else {
                    rune::Color::TRANSPARENT
                })
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(glass_icon(
                            t,
                            ic::resolve_provider(prov),
                            13.0,
                            if disabled.is_some() {
                                t.content_faint
                            } else {
                                t.content_secondary
                            },
                        ))
                        .child(
                            text(m.label.clone())
                                .font(typo::small())
                                .color(if disabled.is_some() {
                                    t.content_faint
                                } else {
                                    t.content
                                })
                                .truncate()
                                .grow(1.0)
                                .min_w(0.0),
                        ),
                )
                .children(disabled.as_ref().map(|d| badge(t, d.badge, t.danger)))
                .children(selected.then(|| glass_icon(t, &ic::CHECK, 12.5, t.accent)));
            if disabled.is_none() {
                r = r
                    .hover(t.selection_subtle)
                    .on_press(move |st: &mut WatchmanState| {
                        st.orch_proposal_set_task_model(
                            sess_idx,
                            tid_pick.clone(),
                            prov_pick.clone(),
                            val_pick.clone(),
                        );
                    });
            }
            list = list.child(r);
        }
    }
    if shown == 0 {
        list = list.child(
            el().px(10.0).py(12.0).child(
                text("No matching models found.")
                    .font(typo::small())
                    .color(t.content_faint),
            ),
        );
    }

    let body = col().w_full().min_w(0.0).child(search_bar).child(list);
    glass_popover(
        format!("orch-task-model-pop-{task_id}"),
        t,
        kit,
        overlays,
        pop_open,
        Placement::BottomEnd,
        320.0,
        trigger,
        body,
        |st: &mut WatchmanState| st.ws.orch_task_model_picker = None,
    )
}

/// Maps an orchestration worker or run error message to a concrete, actionable next-step solution
/// so every error banner tells the owner both what failed and how Watchman / the user resolves it.
/// Topic: orchestration ui
pub(crate) fn orchestration_error_solution(error: &str) -> &'static str {
    const RULES: &[(&[&str], &str)] = &[
        (
            &[
                "subscriber fell behind",
                "conversation update stream lost",
                "connection to the agent was interrupted",
                "stream lost",
                "broken pipe",
                "connection reset",
            ],
            "Solution: Transient agent stream drop — Watchman auto-retries on transport drops, or the Lead will re-dispatch this task on its retained worktree.",
        ),
        (
            &["quota", "rate limit", "429", "usage limit", "resource_exhausted"],
            "Solution: Provider limit hit — automatic fallback switches to the next healthy account/model; add another account or provider in Settings › Providers if all are exhausted.",
        ),
        (
            &["not signed in", "token has expired", "unauthorized", "authentication", "401"],
            "Solution: Provider login expired — re-authenticate in Settings › Providers › Accounts and resume the run.",
        ),
        (
            &["e_accessdenied", "e_target", "sandbox", "docker", "wsl"],
            "Solution: Host/sandbox capability boundary — Lead can verify outside the sandbox or accept with `leadVerifiedEvidence`.",
        ),
        (
            &["timeout", "timed out"],
            "Solution: Command or turn timed out — Lead will narrow the test scope and retry on the retained worktree.",
        ),
    ];
    let low = error.to_ascii_lowercase();
    RULES
        .iter()
        .find(|(keys, _)| keys.iter().any(|k| low.contains(k)))
        .map(|(_, sol)| *sol)
        .unwrap_or(
            "Solution: Expand the failed worker card above to inspect the full error, then let the Lead retry or pick another model.",
        )
}

/// Exact `LeadRunNotice.tsx` 1:1: shown right above the composer (aligned cleanly inside the
/// 860px composer frame, never clipping) whenever the session has a paused orchestration run
/// or a failed worker, pairing every error with an actionable Solution line.
/// Topic: orchestration ui
pub(super) fn lead_run_notice(
    sess_idx: usize,
    run: &SessionOrchRun,
    lead_busy: bool,
    t: &WatchmanTheme,
) -> Option<El> {
    let paused = run.status == "paused";
    let budget_hold = run.budget_hold;
    let failed_tasks: Vec<_> = run
        .tasks
        .iter()
        .filter(|tk| matches!(tk.status.as_str(), "failed" | "error"))
        .collect();
    let failed_count = failed_tasks.len();
    if !paused && !budget_hold && failed_count == 0 {
        return None;
    }
    let (headline, solution) = if budget_hold {
        (
            "Orchestration paused on token budget hold.".to_string(),
            "Solution: Click Continue (Unlimited) to finish the remaining tasks, or Stop run."
                .to_string(),
        )
    } else if paused {
        let reason = run
            .last_pause_reason
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Orchestration is paused.");
        (
            reason.to_string(),
            "Solution: Message the lead to adjust the plan, or click Resume to continue workers."
                .to_string(),
        )
    } else {
        let raw_err = failed_tasks
            .first()
            .and_then(|tk| tk.error.as_deref())
            .map(str::trim)
            .unwrap_or("");
        let short_err = if raw_err.is_empty() {
            String::new()
        } else {
            let one_line = raw_err.replace(['\r', '\n'], " ");
            if one_line.chars().count() > 140 {
                let head: String = one_line.chars().take(139).collect();
                format!(" — {head}…")
            } else {
                format!(" — {one_line}")
            }
        };
        let sol = orchestration_error_solution(raw_err).to_string();
        (
            format!(
                "{failed_count} orchestration {} failed{short_err}",
                if failed_count == 1 { "worker" } else { "workers" }
            ),
            sol,
        )
    };
    let dot_col = if paused || budget_hold {
        srgb(245, 158, 11)
    } else {
        t.danger
    };
    // Center inside the same 860px max width as the composer dock and clip cleanly so long
    // worker errors never cut across the right frame or collide with the scrollbar.
    Some(
        el().key("lead-run-notice")
            .w_full()
            .min_w(0.0)
            .px(24.0)
            .pt(4.0)
            .pb(2.0)
            .items_center()
            .child(
                row()
                    .w_full()
                    .max_w(860.0)
                    .min_w(0.0)
                    .px(12.0)
                    .py(8.0)
                    .radius(10.0)
                    .clip_rounded(10.0)
                    .fill(dot_col.alpha(0.09))
                    .border(t.hair, dot_col.alpha(0.32))
                    .center_y()
                    .justify_between()
                    .gap(10.0)
                    .child(
                        row()
                            .grow(1.0)
                            .min_w(0.0)
                            .shrink()
                            .gap(8.0)
                            .child(el().pt(4.0).shrink_by(0.0).child(status_dot(dot_col, 7.0, None)))
                            .child(
                                col()
                                    .grow(1.0)
                                    .min_w(0.0)
                                    .shrink()
                                    .gap(2.0)
                                    .child(
                                        text(headline)
                                            .font(typo::small())
                                            .color(t.content)
                                            .selectable(true)
                                            .wrap(),
                                    )
                                    .child(
                                        text(solution)
                                            .font(typo::badge())
                                            .color(t.content_muted)
                                            .selectable(true)
                                            .wrap(),
                                    ),
                            ),
                    )
                    .child(
                        row()
                            .shrink_by(0.0)
                            .center_y()
                            .gap(6.0)
                            .children(budget_hold.then(|| {
                                button(
                                    t,
                                    "lead-notice-budget-cont",
                                    "Continue (Unlimited)",
                                    ButtonKind::Primary,
                                    ButtonSize::Xs,
                                    None,
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| st.orch_continue_budget_hold(sess_idx),
                                )
                            }))
                            .children((!paused && failed_count > 0).then(|| {
                                button(
                                    t,
                                    "lead-notice-dismiss",
                                    "Dismiss",
                                    ButtonKind::Ghost,
                                    ButtonSize::Xs,
                                    None,
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| st.orch_run_dismiss_active(sess_idx),
                                )
                            }))
                            .children((paused && !budget_hold && !lead_busy).then(|| {
                                button(
                                    t,
                                    "lead-notice-resume",
                                    "Resume",
                                    ButtonKind::Primary,
                                    ButtonSize::Sm,
                                    Some(&ic::PLAY),
                                    None,
                                    None,
                                    move |st: &mut WatchmanState| st.orch_run_resume_active(sess_idx),
                                )
                            }))
                            .child(button(
                                t,
                                "lead-notice-stop",
                                "Stop run",
                                ButtonKind::Secondary,
                                ButtonSize::Sm,
                                Some(&ic::CLOSE),
                                None,
                                None,
                                move |st: &mut WatchmanState| st.orch_run_stop_active(sess_idx),
                            )),
                    ),
            ),
    )
}

/// Active live Orchestration Run Card (`Pause` / `Resume` / `Wake` / `Stop` + separated worker cards).
/// Topic: orchestration ui
pub(super) fn orch_run_card(
    s: &WatchmanState,
    sess_idx: usize,
    run: &SessionOrchRun,
    t: &WatchmanTheme,
) -> El {
    let active = run.status == "active";
    let paused = run.status == "paused";
    let status_color = match run.status.as_str() {
        "active" => t.accent,
        "paused" => srgb(245, 158, 11),
        "finished" => t.sage,
        _ => t.danger,
    };

    // Constrain `header` with `min_w(0.0)` so long run IDs truncate instead of pushing action
    // buttons (`Pause`, `Wake`, `Stop`) past the right viewport edge.
    let header = row()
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
                .gap(8.0)
                .child(status_dot(status_color, 8.0, None))
                .child(
                    text(format!("Orchestration Run · {}", run.run_id))
                        .font(typo::label())
                        .color(t.content)
                        .truncate(),
                )
                .child(badge(t, run.status.clone(), status_color))
                .children(active.then(|| {
                    neu_thinking_dots_inline(t, s.thinking_anim_secs, t.content, 7.5)
                })),
        )
        .child(
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(5.0)
                .children(active.then(|| {
                    button(
                        t,
                        "orch-pause-btn",
                        "Pause",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        Some(&ic::STOP_SQUARE),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.orch_run_pause_active(sess_idx),
                    )
                }))
                .children(paused.then(|| {
                    button(
                        t,
                        "orch-resume-btn",
                        "Resume",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::PLAY),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.orch_run_resume_active(sess_idx),
                    )
                }))
                .children(active.then(|| {
                    button(
                        t,
                        "orch-wake-btn",
                        "Wake",
                        ButtonKind::Ghost,
                        ButtonSize::Sm,
                        Some(&ic::REFRESH),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.orch_run_wake_active(sess_idx),
                    )
                }))
                .children((active || paused).then(|| {
                    button(
                        t,
                        "orch-stop-btn",
                        "Stop",
                        ButtonKind::Danger,
                        ButtonSize::Sm,
                        Some(&ic::CLOSE),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.orch_run_stop_active(sess_idx),
                    )
                }))
                .children((!active && !paused).then(|| {
                    icon_button(
                        t,
                        "orch-dismiss-run-btn",
                        &ic::CLOSE,
                        "Dismiss finished run card",
                        22.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| st.orch_run_dismiss_active(sess_idx),
                    )
                })),
        );

    // Constrain `body` with `min_w(0.0)` so long run IDs and status badges stay
    // inside the pane border instead of clipping off the right edge.
    let mut body = col()
        .key("orch-run-card")
        .w_full()
        .min_w(0.0)
        .px(14.0)
        .py(12.0)
        .gap(8.0)
        .child(header);

    if let Some(ref prompt) = run.awaiting_lead_prompt
        && !prompt.trim().is_empty()
    {
        let trimmed = prompt.trim();
        let preview: String = trimmed.chars().take(280).collect();
        let banner_text = if trimmed.chars().count() > 280 {
            format!("{preview}…")
        } else {
            preview
        };
        body = body.child(
            col()
                .key("orch-awaiting-lead-banner")
                .w_full()
                .px(10.0)
                .py(8.0)
                .radius(dim::RADIUS_CHIP)
                .fill(t.accent.alpha(0.10))
                .gap(4.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .gap(6.0)
                        .child(status_dot(t.accent, 6.5, None))
                        .child(badge(t, "Waiting on lead", t.accent)),
                )
                .child(
                    text(banner_text)
                        .font(typo::small())
                        .color(t.content)
                        .wrap(),
                ),
        );
    }

    if let Some(ref reason) = run.last_pause_reason {
        body = body.child(
            text(reason.clone())
                .font(typo::small())
                .color(srgb(245, 158, 11))
                .wrap(),
        );
    }
    if let Some(ref err) = run.error {
        // Keep orchestration run error text selectable and copyable.
        body = body.child(
            text(err.clone())
                .font(typo::small())
                .color(t.danger)
                .selectable(true)
                .wrap(),
        );
    }

    // Render orchestration workers as clean, compact inline rows (matching old
    // `LiveWorkersTerminalPanel.tsx`) with active running workers highlighted first and
    // expandable selectable details inline directly below each worker (no curved SVG tree).
    if !run.tasks.is_empty() {
        let sess_subagents = s
            .sessions
            .get(sess_idx)
            .map(|x| x.subagents.as_slice())
            .unwrap_or(&[]);
        let active_count = run
            .tasks
            .iter()
            .filter(|tk| {
                matches!(
                    tk.status.to_ascii_lowercase().as_str(),
                    "running" | "starting" | "in_progress"
                )
            })
            .count();
        let header_lbl = if active_count > 0 {
            format!("WORKERS ({} active · {} total)", active_count, run.tasks.len())
        } else {
            format!("WORKERS ({})", run.tasks.len())
        };
        let mut workers_box = col()
            .key(format!("orch-run-workers-{}", run.run_id))
            .w_full()
            .min_w(0.0)
            .gap(4.0)
            .child(
                text(header_lbl)
                    .font(typo::section_title())
                    .color(t.content_faint),
            );

        for task in &run.tasks {
            let st_low = task.status.to_ascii_lowercase();
            // Never animate worker rows when the parent orchestration run is paused or stopped.
            let is_active =
                run.status == "active" && matches!(st_low.as_str(), "running" | "starting" | "in_progress");
            let is_cancelable = is_active || matches!(st_low.as_str(), "queued" | "waiting");
            let is_failed = matches!(st_low.as_str(), "failed" | "error" | "blocked");
            let is_done = matches!(st_low.as_str(), "completed" | "done" | "accepted" | "merged");
            let dot_col = if is_done {
                t.sage
            } else if is_failed {
                t.danger
            } else if is_active {
                t.accent
            } else {
                t.content_muted
            };
            let detail_open = sess_subagents
                .iter()
                .any(|sa| sa.id == task.task_id && sa.open)
                || task.error.as_deref().is_some_and(|e| !e.trim().is_empty());
            let tid_toggle = task.task_id.clone();
            let tid_cancel = task.task_id.clone();
            let title_single = watchman_kit::single_line_label(&task.title, &task.task_id);
            let (_, mascot_rest, _) = ic::resolve_project_mascot_pair(&title_single, None);
            let mascot_el = if is_active {
                crate::shell::project_menu::animated_mascot_icon(
                    s,
                    &title_single,
                    None,
                    dot_col,
                    13.0,
                    true,
                )
            } else {
                rune::icon(mascot_rest, 13.0).color(dot_col)
            };
            let runner_lbl = if task.model.is_empty() {
                task.harness.clone()
            } else {
                format!("{} · {}", task.harness, task.model)
            };

            let worker_row = row()
                .key(format!("orch-worker-row-{}", task.task_id))
                .role("button")
                .w_full()
                .min_w(0.0)
                .px(8.0)
                .py(6.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .radius(dim::RADIUS_CHIP)
                .fill(if is_active {
                    t.content.alpha(0.06)
                } else {
                    t.content.alpha(0.025)
                })
                .border(
                    t.hair,
                    if is_active {
                        t.accent.alpha(0.35)
                    } else if is_failed {
                        t.danger.alpha(0.35)
                    } else {
                        t.stroke
                    },
                )
                .hover(t.selection_subtle)
                .on_press(move |st: &mut WatchmanState, _: &mut rune::Tx| {
                    st.orch_run_toggle_worker_detail(sess_idx, tid_toggle.clone());
                })
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(glass_icon(
                            t,
                            if detail_open {
                                &ic::CHEVRON_DOWN
                            } else {
                                &ic::CHEVRON_RIGHT
                            },
                            10.0,
                            t.content_faint,
                        ))
                        .child(mascot_el)
                        .child(
                            text(title_single.clone())
                                .font(typo::small())
                                .color(if is_active { t.content } else { t.content_secondary })
                                .truncate()
                                .grow(1.0)
                                .min_w(0.0),
                        )
                        .child(
                            text(runner_lbl)
                                .font(typo::badge())
                                .color(t.content_faint)
                                .truncate(),
                        ),
                )
                .child(
                    row()
                        .shrink_by(0.0)
                        .center_y()
                        .gap(6.0)
                        .children(is_active.then(|| {
                            neu_thinking_dots_inline(t, s.thinking_anim_secs, t.accent, 6.0)
                        }))
                        .child(badge(t, task.status.clone(), dot_col))
                        .children(is_cancelable.then(|| {
                            button(
                                t,
                                format!("orch-worker-cancel-{}", task.task_id),
                                "Cancel",
                                ButtonKind::Ghost,
                                ButtonSize::Xs,
                                Some(&ic::CLOSE),
                                None,
                                Some("Cancel this worker task"),
                                move |st: &mut WatchmanState| {
                                    st.orch_run_cancel_worker(sess_idx, tid_cancel.clone());
                                },
                            )
                        })),
                );
            workers_box = workers_box.child(worker_row);

            if detail_open {
                let mut det = col()
                    .key(format!("orch-worker-detail-{}", task.task_id))
                    .w_full()
                    .min_w(0.0)
                    .px(10.0)
                    .py(6.0)
                    .radius(dim::RADIUS_CHIP)
                    .fill(t.content.alpha(0.03))
                    .gap(3.0)
                    .child(
                        text(format!("{title_single} · {}", task.status))
                            .font(typo::badge())
                            .color(dot_col)
                            .truncate(),
                    );
                if let Some(ref ws) = task.workspace
                    && !ws.trim().is_empty()
                {
                    det = det.child(
                        text(format!("Workspace · {ws}"))
                            .font(typo::badge())
                            .color(t.content_faint)
                            .w_full()
                            .min_w(0.0)
                            .selectable(true)
                            .wrap(),
                    );
                }
                if !task.files.is_empty() {
                    det = det.child(
                        text(format!("Files · {}", task.files.join(", ")))
                            .font(typo::badge())
                            .color(t.content_faint)
                            .w_full()
                            .min_w(0.0)
                            .selectable(true)
                            .wrap(),
                    );
                }
                if !task.result.trim().is_empty() {
                    det = det.child(
                        text(task.result.trim().to_string())
                            .font(typo::small())
                            .color(t.content_secondary)
                            .w_full()
                            .min_w(0.0)
                            .selectable(true)
                            .wrap(),
                    );
                }
                if let Some(ref err) = task.error
                    && !err.trim().is_empty()
                {
                    det = det.child(
                        text(err.trim().to_string())
                            .font(typo::small())
                            .color(t.danger)
                            .w_full()
                            .min_w(0.0)
                            .selectable(true)
                            .wrap(),
                    );
                }
                workers_box = workers_box.child(det);
            }
        }
        body = body.child(workers_box);
    }

    col()
        .key("orch-run-stack")
        .w_full()
        .min_w(0.0)
        .child(neu_raised(body, t, 12.0))
}

/// 1:1 `PlanPreview.tsx`: Reviewable Plan Card with **Approve & Build** button.
pub(super) fn plan_preview_card(
    sess_idx: usize,
    plan: &SessionPlanPreview,
    t: &WatchmanTheme,
) -> El {
    let body = row()
        .key("plan-preview-card")
        .w_full()
        .px(14.0)
        .py(10.0)
        .center_y()
        .justify_between()
        .gap(10.0)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(8.0)
                .child(glass_icon(t, &ic::LIST_BULLET, 15.0, t.accent))
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(2.0)
                        .child(
                            text(plan.title.clone())
                                .font(typo::label())
                                .color(t.content)
                                .truncate(),
                        )
                        .child(
                            text(if plan.approved {
                                "Approved & saved to Inmem memory — building now"
                            } else {
                                "Review the plan above, then click Approve & Build"
                            })
                            .font(typo::small())
                            .color(t.content_muted)
                            .truncate(),
                        ),
                ),
        )
        .child(
            row()
                .shrink_by(0.0)
                .center_y()
                .gap(6.0)
                .children((!plan.approved).then(|| {
                    button(
                        t,
                        "plan-approve-btn",
                        "Approve & Build",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::PLAY),
                        None,
                        None,
                        move |st: &mut WatchmanState| st.approve_and_build_session_plan(sess_idx),
                    )
                }))
                .child(icon_button(
                    t,
                    "plan-dismiss-btn",
                    &ic::CLOSE,
                    "Dismiss plan card",
                    22.0,
                    false,
                    false,
                    move |st: &mut WatchmanState| st.dismiss_session_plan(sess_idx),
                )),
        );
    neu_raised(body, t, 12.0)
}

/// Unsent Draft cards saved via Draft mode without starting an agent.
pub(super) fn saved_drafts_strip(
    sess_idx: usize,
    drafts: &[SessionDraftItem],
    t: &WatchmanTheme,
) -> El {
    let mut wrap = col().key("session-drafts-strip").w_full().gap(8.0);
    for draft in drafts {
        let did_send = draft.id.clone();
        let did_edit = draft.id.clone();
        let did_rm = draft.id.clone();
        let card = row()
            .key(format!("session-draft-card-{}", draft.id))
            .w_full()
            .px(12.0)
            .py(9.0)
            .center_y()
            .justify_between()
            .gap(10.0)
            .child(
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .center_y()
                    .gap(8.0)
                    .child(glass_icon(t, &ic::PEN_LINE, 14.0, t.content_muted))
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(2.0)
                            .child(
                                text(draft.text.clone())
                                    .font(typo::small())
                                    .color(t.content)
                                    .truncate(),
                            )
                            .child(
                                text("Saved draft · not sent to any agent")
                                    .font(typo::badge())
                                    .color(t.content_faint),
                            ),
                    ),
            )
            .child(
                row()
                    .shrink_by(0.0)
                    .center_y()
                    .gap(5.0)
                    .child(button(
                        t,
                        format!("draft-edit-{}", draft.id),
                        "Edit",
                        ButtonKind::Ghost,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.load_session_draft_to_composer(sess_idx, &did_edit);
                        },
                    ))
                    .child(button(
                        t,
                        format!("draft-send-{}", draft.id),
                        "Send",
                        ButtonKind::Primary,
                        ButtonSize::Sm,
                        Some(&ic::ARROW_UP),
                        None,
                        None,
                        move |st: &mut WatchmanState| {
                            st.send_session_draft_now(sess_idx, &did_send);
                        },
                    ))
                    .child(icon_button(
                        t,
                        format!("draft-rm-{}", draft.id),
                        &ic::CLOSE,
                        "Discard draft",
                        22.0,
                        false,
                        false,
                        move |st: &mut WatchmanState| {
                            st.discard_session_draft(sess_idx, &did_rm);
                        },
                    )),
            );
        wrap = wrap.child(neu_outset(card, t, 10.0));
    }
    el().w_full().child(wrap)
}

#[cfg(test)]
mod tests {
    use rune::{Env, Runtime};
    use watchman_engine::OrchTaskSnapshot;

    use super::*;
    use crate::state::SessionOrchRun;

    #[test]
    fn orch_run_card_renders_separated_worker_cards_per_task() {
        let run = SessionOrchRun {
            run_id: "run-1".into(),
            status: "active".into(),
            tasks: vec![
                OrchTaskSnapshot {
                    task_id: "t1".into(),
                    title: "Scaffold Vite".into(),
                    harness: "codex".into(),
                    model: "gpt-6.1-terra".into(),
                    status: "running".into(),
                    files: vec!["package.json".into()],
                    ..OrchTaskSnapshot::default()
                },
                OrchTaskSnapshot {
                    task_id: "t2".into(),
                    title: "Physics engine".into(),
                    harness: "agy".into(),
                    model: "gemini-4-neon".into(),
                    status: "queued".into(),
                    files: vec!["src/physics.ts".into()],
                    ..OrchTaskSnapshot::default()
                },
            ],
            ..SessionOrchRun::default()
        };
        let s = WatchmanState::default();
        let mut rt = Runtime::new(
            (s, run),
            |(st, r), _| {
                let t = watchman_theme::WatchmanTheme::resolve(
                    watchman_theme::AppearanceParams::default(),
                );
                orch_run_card(st, 0, r, &t)
            },
            (960.0, 600.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.0);
        // Verify the unified curved branched-tree renders each worker row inside `orch-run-stack`.
        assert!(rt.find("orch-run-stack").is_some());
        assert!(rt.find("orch-worker-row-t1").is_some());
        assert!(rt.find("orch-worker-row-t2").is_some());
    }

    /// Verifies that a ready proposal card still renders Go / Talk more / Research more when the
    /// session also retains a previously finished orchestration run, and keeps Go inside bounds
    /// on both wide and narrow viewports.
    /// Topic: tests
    #[test]
    fn orch_proposal_card_shows_go_button_even_when_previous_run_finished() {
        let prop = SessionOrchProposal {
            proposal_id: "prop-m2".into(),
            status: "ready".into(),
            title: "Complete Milestone m2 Verified Direct ELF Backend and Execution Scalability"
                .into(),
            summary: "Plan ready for confirmation.".into(),
            max_workers: 2,
            worker_limit: 2,
            ..SessionOrchProposal::default()
        };
        for width in [960.0_f32, 420.0_f32] {
            // Seed a real session holding a finished earlier run so the Go-card active-run guard runs.
            let mut s = WatchmanState::default();
            s.sessions.push(crate::state::SessionRecord {
                id: "sess-m2".into(),
                busy: false,
                orch_run: Some(SessionOrchRun {
                    run_id: "run-prev-m1".into(),
                    status: "finished".into(),
                    ..SessionOrchRun::default()
                }),
                ..crate::state::SessionRecord::default()
            });
            s.active_session = 0;
            let mut rt = Runtime::new(
                (s, prop.clone()),
                |(st, p), _| {
                    let t = watchman_theme::WatchmanTheme::resolve(
                        watchman_theme::AppearanceParams::default(),
                    );
                    let kit = rune_kit::Kit::neutral(true);
                    let mut overlays = Vec::new();
                    orch_proposal_card(st, 0, p, &t, &kit, &mut overlays)
                },
                (width, 600.0),
                Env::new(true, 1.0),
            );
            rt.frame(0.0);
            let (go_cx, _) = rt
                .find("orch-approve-btn")
                .expect("Go button must be rendered on ready proposal after finished run");
            assert!(
                go_cx > 0.0 && go_cx <= width,
                "Go button must stay within {width}px viewport, got cx={go_cx}"
            );
            assert!(rt.find("orch-talk-more-btn").is_some());
            assert!(rt.find("orch-research-more-btn").is_some());
            assert!(rt.find("orch-view-agents-btn").is_none());
        }
    }

    /// Verifies that an actively running orchestration run still replaces proposal actions with
    /// View agents so two runs cannot be launched concurrently in the same session.
    /// Topic: tests
    #[test]
    fn orch_proposal_card_shows_view_agents_while_run_is_active() {
        // Seed a real session holding both an active run and a proposal so Runtime<WatchmanState>
        // can dispatch the View workers button callback and open the Task Board drawer.
        let mut s = WatchmanState::default();
        s.sessions.push(crate::state::SessionRecord {
            id: "sess-live".into(),
            busy: false,
            orch_run: Some(SessionOrchRun {
                run_id: "run-live".into(),
                status: "active".into(),
                ..SessionOrchRun::default()
            }),
            orch_proposal: Some(SessionOrchProposal {
                proposal_id: "prop-live".into(),
                status: "ready".into(),
                title: "Active run check".into(),
                ..SessionOrchProposal::default()
            }),
            ..crate::state::SessionRecord::default()
        });
        s.active_session = 0;
        let mut rt = Runtime::new(
            s,
            |st, _| {
                let t = watchman_theme::WatchmanTheme::resolve(
                    watchman_theme::AppearanceParams::default(),
                );
                let kit = rune_kit::Kit::neutral(true);
                let mut overlays = Vec::new();
                let prop = st.sessions[0].orch_proposal.as_ref().expect("proposal");
                orch_proposal_card(st, 0, prop, &t, &kit, &mut overlays)
            },
            (960.0, 600.0),
            Env::new(true, 1.0),
        );
        rt.frame(0.0);
        assert!(rt.find("orch-view-agents-btn").is_some());
        assert!(rt.find("orch-approve-btn").is_none());
        // Clicking View workers must open the Task Board drawer instead of a no-op Sessions switch.
        rt.click("orch-view-agents-btn");
        rt.frame(0.1);
        assert!(rt.state.tasks_drawer_open);
    }
}
