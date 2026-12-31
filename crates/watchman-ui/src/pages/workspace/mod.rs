//! Session workspace page (`Sidebar` + `SessionPane` + `Composer` + `Pickers`).

#![forbid(unsafe_code)]

mod arcade_strip;
pub mod composer;
mod composer_pickers;
pub mod orch_cards;
pub mod pickers;
// Composer plus-mode and proxy-authority popovers split out of `pickers.rs`.
mod pickers_menus;
pub mod project_board;
pub mod question_card;
mod session_polish;
pub mod sidebar;
pub mod terminal;
pub mod terminal_overlay;
pub mod transcript;
pub mod viewer;
pub mod watchman_mask;

use rune::{El, PayloadHoverPhase, Phase, ScrollSpec, SurfaceFit, col, el, row, text};
use rune_kit::Kit;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, diff_stat, file_type_icon, icon_button,
    status_dot,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{SessionRecord, TitleTabDrag, WatchmanState};

/// Pure helper returning `true` ONLY when a scrollable transcript has content below the current
/// viewport (`max_y > 24.0` and `max_y - offset_y > 28.0`), so the centered scroll-to-bottom
/// down-arrow button stays hidden at the bottom and appears only when scrolled up.
/// Topic: workspace transcript scroll
pub(crate) fn transcript_has_content_below(pos: rune::ScrollPos) -> bool {
    pos.max[1] > 24.0 && (pos.max[1] - pos.offset[1]) > 28.0
}

/// Main Workspace Pane (`PaneTree.tsx` 1:1 port):
/// - `WorkspaceSidebar` sits full-height as Column 2 in `shell/mod.rs`.
/// - Renders the active Top-Bar tab's split layout:
///     * Session + Side-by-Side Editor Pane with a draggable vertical resize sash
///     * OR full-width detached File/Diff Editor Pane
///     * OR full-width Session Pane (which also accepts Top-Bar file tabs dragged down to split!)
///
/// Topic: workspace transcript scroll
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    if s.project_board.open {
        return row()
            .key("page-workspace")
            .grow(1.0)
            .min_w(0.0)
            .min_h(0.0)
            .w_full()
            .clip_x()
            .child(
                el().w(0.0)
                    .grow(1.0)
                    .min_w(0.0)
                    .h_full()
                    .clip_x()
                    .child(project_board::view(s, t, kit, overlays)),
            );
    }
    let active_tab = s.active_workspace_tab();
    let active_tab_id = active_tab.map(|tab| tab.id.clone()).unwrap_or_default();

    let content = match active_tab {
        Some(tab) if tab.has_split() => {
            let ratio = tab.split_ratio.clamp(0.25, 0.75);
            let left_pane = el()
                .w(0.0)
                .grow(ratio)
                .min_w(220.0)
                .h_full()
                .clip_x()
                .child(session_pane(s, t, kit, overlays, &active_tab_id));
            let sash = el()
                .key("ws-split-sash")
                .w(5.0)
                .shrink_by(0.0)
                .h_full()
                .center()
                .hover(t.accent.alpha(0.18))
                .on_drag(|s: &mut WatchmanState, drag, _| {
                    match drag.phase {
                        Phase::Down => {
                            drag.data = s
                                .active_workspace_tab()
                                .map(|tab| tab.split_ratio)
                                .unwrap_or(0.5);
                        }
                        Phase::Move => {
                            if let Some(tab) = s.active_workspace_tab_mut() {
                                tab.split_ratio = (drag.data + drag.dx / 900.0).clamp(0.25, 0.75);
                            }
                        }
                        _ => {}
                    }
                })
                .child(el().w(t.hair).h_full().fill(t.stroke));
            let right_pane = el()
                .w(0.0)
                .grow(1.0 - ratio)
                .min_w(220.0)
                .h_full()
                .clip_x()
                .child(viewer::editor_pane_view(tab, t, kit));

            row()
                .key("ws-split-panes")
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .w_full()
                .clip_x()
                .child(left_pane)
                .child(sash)
                .child(right_pane)
        }
        Some(tab) if tab.has_terminal_split() => {
            let ratio = tab.split_ratio.clamp(0.25, 0.75);
            let tid = tab.terminal_id.clone().unwrap_or_default();
            let left_pane = el()
                .w(0.0)
                .grow(ratio)
                .min_w(220.0)
                .h_full()
                .clip_x()
                .child(session_pane(s, t, kit, overlays, &active_tab_id));
            let sash = el()
                .key("ws-split-sash")
                .w(5.0)
                .shrink_by(0.0)
                .h_full()
                .center()
                .hover(t.accent.alpha(0.18))
                .on_drag(|s: &mut WatchmanState, drag, _| match drag.phase {
                    Phase::Down => {
                        drag.data = s
                            .active_workspace_tab()
                            .map(|tab| tab.split_ratio)
                            .unwrap_or(0.5);
                    }
                    Phase::Move => {
                        if let Some(tab) = s.active_workspace_tab_mut() {
                            tab.split_ratio = (drag.data + drag.dx / 900.0).clamp(0.25, 0.75);
                        }
                    }
                    _ => {}
                })
                .child(el().w(t.hair).h_full().fill(t.stroke));
            let right_pane = el()
                .w(0.0)
                .grow(1.0 - ratio)
                .min_w(220.0)
                .h_full()
                .clip_x()
                .child(terminal::terminal_view(s, &tid, t, kit, true));

            row()
                .key("ws-split-panes")
                .grow(1.0)
                .min_w(0.0)
                .min_h(0.0)
                .w_full()
                .clip_x()
                .child(left_pane)
                .child(sash)
                .child(right_pane)
        }
        Some(tab) if tab.is_browser_only() => {
            let bid = tab.browser_tab_id.clone().unwrap_or_default();
            crate::pages::browser::browser_tab_view(s, &bid, t, kit, overlays)
        }
        Some(tab) if tab.is_terminal_only() => {
            let tid = tab.terminal_id.clone().unwrap_or_default();
            terminal::terminal_view(s, &tid, t, kit, true)
        }
        Some(tab) if tab.is_file_only() => viewer::editor_pane_view(tab, t, kit),
        _ => session_pane(s, t, kit, overlays, &active_tab_id),
    };

    row()
        .key("page-workspace")
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .w_full()
        .child(content)
}

/// Renders the active workspace session transcript, empty-state mascot, and composer pane.
/// Topic: workspace session
fn session_pane(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    active_tab_id: &str,
) -> El {
    // Strictly resolve the session belonging to the active Top-Bar tab (never fall back to
    // another tab's `active_session` when the active tab explicitly names a different `session_id`).
    let tab_sid = s
        .ws_tabs
        .tabs
        .iter()
        .find(|tab| tab.id == active_tab_id)
        .and_then(|tab| tab.session_id.as_deref());
    let (sess_idx, raw_sess) = if let Some(sid) = tab_sid {
        match s.sessions.iter().position(|x| x.id == sid) {
            Some(pos) => (pos, Some(&s.sessions[pos])),
            None if s.ws_tabs.tabs.len() <= 1 => (s.active_session, s.current_session()),
            None => (s.active_session, None),
        }
    } else {
        (s.active_session, s.current_session())
    };
    let sess = raw_sess.filter(|sess| {
        if sess.project_path.trim().is_empty() {
            return true;
        }
        if s.is_project_archived(&sess.project_path) && !sess.busy {
            return false;
        }
        // If projects list is empty (all projects removed), do not render a stale removed project's transcript.
        if s.engine.projects.is_empty() {
            return false;
        }
        true
    });

    let transcript = match sess {
        Some(sess)
            if !sess.turns.is_empty()
                || sess
                    .orch_proposal
                    .as_ref()
                    .is_some_and(|p| !sess.busy && p.status != "planning")
                || sess.orch_run.is_some()
                || sess.pending_plan.is_some()
                || !sess.saved_drafts.is_empty() =>
        {
            // Enforce `min_w(0.0)` so markdown paragraphs and orchestration cards shrink inside
            // narrow viewports, honor Settings › Chat › Transcript layout (`full` vs `chat`),
            // and enable `selection_group(true)` so drag-selection spans turns.
            let full_width = s.agent_sec.chat_prefs.transcript_layout.eq_ignore_ascii_case("full");
            let mut turns_col = col()
                .key("session-turns")
                .w_full()
                .min_w(0.0)
                .gap(22.0)
                .selection_group(true);
            if !full_width {
                turns_col = turns_col.max_w(860.0);
            }

            for (turn_idx, turn) in sess.turns.iter().enumerate() {
                turns_col = turns_col.child(transcript::turn_view(s, sess_idx, turn_idx, turn, t, kit));
            }

            // Exact `AgentTranscript.tsx` lines 1094–1105 1:1:
            // NEVER render `OrchestrationPreview` while the turn is still running (`sess.busy`)
            // or while `proposal.status == "planning"`. Show ONLY after the agent settles!
            // When a previous run is terminal (`finished`/`stopped`/`cancelled`/`failed`) and a
            // newer proposal is awaiting confirmation, render the finished run first and the new
            // Go card chronologically below it right above the composer.
            let show_proposal = !sess.busy
                && sess
                    .orch_proposal
                    .as_ref()
                    .is_some_and(|p| p.status != "planning");
            let render_terminal_run_first = show_proposal
                && sess
                    .orch_run
                    .as_ref()
                    .is_some_and(|r| !matches!(r.status.as_str(), "active" | "paused"));
            if render_terminal_run_first {
                if let Some(ref run) = sess.orch_run {
                    turns_col = turns_col.child(orch_cards::orch_run_card(
                        s,
                        sess_idx,
                        run,
                        t,
                    ));
                }
                if let Some(ref prop) = sess.orch_proposal {
                    turns_col = turns_col.child(orch_cards::orch_proposal_card(
                        s,
                        sess_idx,
                        prop,
                        t,
                        kit,
                        overlays,
                    ));
                }
            } else {
                if show_proposal
                    && let Some(ref prop) = sess.orch_proposal
                {
                    turns_col = turns_col.child(orch_cards::orch_proposal_card(
                        s,
                        sess_idx,
                        prop,
                        t,
                        kit,
                        overlays,
                    ));
                }
                if let Some(ref run) = sess.orch_run {
                    turns_col = turns_col.child(orch_cards::orch_run_card(
                        s,
                        sess_idx,
                        run,
                        t,
                    ));
                }
            }
            if let Some(ref plan) = sess.pending_plan {
                turns_col = turns_col.child(orch_cards::plan_preview_card(
                    sess_idx,
                    plan,
                    t,
                ));
            }
            if !sess.saved_drafts.is_empty() {
                turns_col = turns_col.child(orch_cards::saved_drafts_strip(
                    sess_idx,
                    &sess.saved_drafts,
                    t,
                ));
            }
            if let Some(q_card) = question_card::inline_session_question_card(s, sess, t, kit) {
                turns_col = turns_col.child(q_card);
            }

            // Hide the per-session changed-files strip while an orchestration run is active/paused
            // (worker diffs live in task cards & Sidebar › Changes; showing a bottom strip mid-run
            // collided with the runner mascot and displayed incomplete lead-only scratch edits).
            let orch_in_flight = sess.orch_run.as_ref().is_some_and(|r| {
                matches!(r.status.as_str(), "active" | "paused")
            });
            if !sess.busy && !orch_in_flight && !sess.edited_files.is_empty() {
                turns_col = turns_col.child(transcript::session_review_strip(s, sess, t));
            }

            let selected_non_last = s.phase7.prompt_outline_selected_turn.is_some_and(|sel_id| {
                sess.turns.last().is_some_and(|last| last.id != sel_id)
                    && sess.turns.iter().any(|tr| tr.id == sel_id)
            });
            let show_outline = sess.turns.len() >= 2 && s.ws.active_viewer.is_none();
            // Scroll container snaps to bottom on normal streaming or when the centered down-arrow button is clicked.
            // Extra 68px bottom padding ensures the last turn and Changed-files bar always clear the
            // pinned runner mascot & centered scroll-to-bottom button cleanly.
            let scroll_key = format!("session-scroll-{}", s.ws_tabs.scroll_to_bottom_seq);
            let scroll_view = col()
                .key(scroll_key)
                .grow(1.0)
                .min_w(0.0)
                .h_full()
                .items_center()
                .scroll(if selected_non_last {
                    ScrollSpec::default()
                } else {
                    ScrollSpec::stick_bottom()
                })
                // Track live scroll position so the centered jump-to-bottom button only appears when
                // scrolled up with content below; call `tx.live_only()` when unchanged to avoid rebuilds.
                .on_scroll_offset_state(|st: &mut WatchmanState, pos: rune::ScrollPos, tx| {
                    let below = transcript_has_content_below(pos);
                    if st.ws_tabs.transcript_has_content_below != below {
                        st.ws_tabs.transcript_has_content_below = below;
                    } else {
                        tx.live_only();
                    }
                })
                .pl(28.0)
                .pr(if show_outline { 12.0 } else { 28.0 })
                .pt(22.0)
                .pb(68.0)
                .child(turns_col);

            let (outline_rail, outline_preview) = if show_outline {
                let (rail, preview) = prompt_outline_rail(s, sess, t);
                (Some(rail), preview)
            } else {
                (None, None)
            };

            // `Ctrl+F` Transcript Find bar (`TranscriptFind.tsx` 1:1)
            let find_bar = s.ws.transcript_find_open.then(|| {
                let q = s.ws.transcript_find_query.text.trim().to_ascii_lowercase();
                let hits = if q.is_empty() {
                    0
                } else {
                    sess.turns
                        .iter()
                        .filter(|tr| {
                            tr.user_prompt.to_ascii_lowercase().contains(&q)
                                || tr.assistant_markdown.to_ascii_lowercase().contains(&q)
                        })
                        .count()
                };
                row()
                    .key("session-transcript-find")
                    .pin(Some(16.0), Some(10.0), Some(16.0), None)
                    .max_w(380.0)
                    .px(10.0)
                    .py(6.0)
                    .gap(8.0)
                    .center_y()
                    .radius(8.0)
                    .clip_rounded(8.0)
                    .fill(t.menu_bg)
                    .border(t.hair, t.stroke_strong)
                    .child(el().grow(1.0).min_w(0.0).child(watchman_kit::glass_input(
                        t,
                        kit,
                        "session-find-in",
                        &s.ws.transcript_find_query,
                        "Find in transcript…",
                        Some(&ic::SEARCH),
                        |st: &mut WatchmanState| &mut st.ws.transcript_find_query,
                    )))
                    .child(badge(t, format!("{hits} match{}", if hits == 1 { "" } else { "es" }), t.accent))
                    .child(icon_button(
                        t,
                        "session-find-close",
                        &ic::CLOSE,
                        "Close find (Esc)",
                        20.0,
                        false,
                        false,
                        |st: &mut WatchmanState| st.ws.transcript_find_open = false,
                    ))
            });

            // `/btw` quick side-question sheet (`BtwSheet.tsx` 1:1)
            let btw_sheet = s.ws.btw_question.as_ref().map(|q| {
                col()
                    .key("session-btw-sheet")
                    .pin(Some(24.0), None, Some(24.0), Some(10.0))
                    .max_w(640.0)
                    .padding(12.0)
                    .gap(6.0)
                    .radius(10.0)
                    .clip_rounded(10.0)
                    .fill(t.menu_bg)
                    .border(t.hair, t.accent.alpha(0.45))
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .justify_between()
                            .gap(8.0)
                            .child(
                                row()
                                    .center_y()
                                    .gap(6.0)
                                    .child(badge(t, "/btw", t.accent))
                                    .child(text(q.clone()).font(typo::label()).color(t.content).truncate()),
                            )
                            .child(icon_button(
                                t,
                                "session-btw-close",
                                &ic::CLOSE,
                                "Close side-question (Esc)",
                                20.0,
                                false,
                                false,
                                |st: &mut WatchmanState| {
                                    st.ws.btw_question = None;
                                    st.ws.btw_answer = None;
                                    st.ws.btw_busy = false;
                                },
                            )),
                    )
                    .child(
                        text(if s.ws.btw_busy {
                            "Answering side-question…".to_string()
                        } else {
                            s.ws.btw_answer
                                .clone()
                                .unwrap_or_else(|| "No answer yet.".into())
                        })
                        .font(typo::small())
                        .color(t.content_secondary)
                        .selectable(true)
                        .wrap(),
                    )
            });

            el().key("session-transcript-wrap")
                .grow(1.0)
                .min_h(0.0)
                .w_full()
                .child(
                    row()
                        .w_full()
                        .h_full()
                        .min_w(0.0)
                        .child(scroll_view)
                        .children(outline_rail),
                )
                .children(outline_preview)
                .children(find_bar)
                .children(btw_sheet)
        }
        _ => {
            let is_blank_new = sess.is_some_and(|x| x.is_new_project || x.project_path.trim().is_empty());
            let proj = if is_blank_new {
                None
            } else {
                s.current_project()
                    .map(|p| s.project_display_name(p))
                    .filter(|n| !n.trim().is_empty())
            };
            let empty_title = if is_blank_new {
                "What do you want to build?".to_string()
            } else {
                match proj {
                    Some(project) => format!("What should we work on in {project}?"),
                    None => "What should we work on?".to_string(),
                }
            };
            if s.arcade.playing && !s.arcade.detached_window && s.agent_sec.chat_prefs.empty_games {
                // Full-page takeover overlay (`full_page_arcade`) covers `session-pane-wrap` edge-to-edge.
                el().key("session-arcade-active-spacer").grow(1.0).w_full()
            } else {
                let arcade_el = arcade_strip::view(s, t, overlays);
                let show_inline_intro = !s.phase7.orch_intro_dismissed && !s.voice.hands_free;
                let stage = if show_inline_intro {
                    // Exact 1:1 `EmptySession.tsx` + `OrchestratorIntro.tsx`:
                    // Greeting title + inline SpokenDeck dot-art player directly on Watchman's background
                    // between the top games strip and bottom composer (NO card box, NO popup modal!).
                    col()
                        .key("session-empty-with-intro")
                        .grow(1.0)
                        .min_h(0.0)
                        .w_full()
                        .center()
                        .px(24.0)
                        .py(8.0)
                        .gap(6.0)
                        .child(
                            text(empty_title)
                                .font(typo::title())
                                .color(t.content),
                        )
                        .child(crate::pages::explain_deck::inline_orchestrator_intro(s, t))
                } else {
                    col()
                        .key("session-empty")
                        .grow(1.0)
                        .min_h(0.0)
                        .w_full()
                        .center()
                        .gap(10.0)
                        .padding(24.0)
                        .child(watchman_mask::watchman_relief_mask_view(
                            t,
                            s.thinking_anim_secs,
                            221.0,
                        ))
                        .child(
                            text(empty_title)
                                .font(typo::page_title())
                                .color(t.content),
                        )
                        .child(
                            text("Ask, build, type / for commands or @ for files.")
                                .font(typo::body())
                                .color(t.content_muted),
                        )
                };
                if let Some(strip) = arcade_el {
                    col()
                        .key("session-empty-with-arcade")
                        .grow(1.0)
                        .min_h(0.0)
                        .w_full()
                        .child(strip)
                        .child(stage)
                } else {
                    stage
                }
            }
        }
    };

    let composer = composer::view(s, sess, t, kit, overlays);
    session_polish::push_session_modals(s, t, overlays);
    if let Some(modal) = question_card::new_project_dialog_modal(s, t, kit) {
        overlays.push(modal);
    }
    let sess_busy = sess.is_some_and(|x| {
        x.busy || x.turns.iter().any(|tr| tr.pending || tr.subagents.iter().any(|sub| sub.active))
    });
    let sess_proj_path = if sess.is_some_and(|x| x.is_new_project) {
        None
    } else {
        sess.map(|x| x.project_path.as_str())
            .filter(|p| !p.trim().is_empty())
            .or_else(|| s.current_project().map(|p| p.path.as_str()))
    };
    let runner_status = sess
        .map(|x| x.active_activity.as_str())
        .filter(|a| !a.trim().is_empty())
        .unwrap_or("Working…");
    let runner_ledge = crate::shell::composer_runner::composer_runner_ledge(
        s,
        t,
        sess_busy,
        sess_proj_path,
        runner_status,
    );
    let sync_gate = s.cloud_sync_blocking_work().map(|pct| {
        let fill_w = (160.0 * (pct as f32 / 100.0)).max(if pct > 0 { 4.0 } else { 0.0 });
        col()
            .key("ws-sync-gate-banner")
            .w_full()
            .fill(t.accent.alpha(0.10))
            .child(
                row()
                    .w_full()
                    .px(16.0)
                    .py(8.0)
                    .center_y()
                    .justify_between()
                    .gap(12.0)
                    .child(
                        row()
                            .center_y()
                            .gap(8.0)
                            .child(status_dot(t.accent, 7.0, None))
                            .child(
                                text(format!(
                                    "Syncing latest Incord Cloud data ({pct}%) — wait for 100% before starting desktop work"
                                ))
                                .font(typo::small())
                                .color(t.content),
                            )
                            .child(badge(t, format!("{pct}%"), t.accent)),
                    )
                    .child(
                        row()
                            .center_y()
                            .gap(8.0)
                            .child(
                                row()
                                    .w(160.0)
                                    .h(5.0)
                                    .radius(2.5)
                                    .clip_rounded(2.5)
                                    .fill(t.content.alpha(0.14))
                                    .child(el().w(fill_w).h(5.0).radius(2.5).fill(t.accent)),
                            )
                            .child(button(
                                t,
                                "ws-sync-now",
                                if s.account.loading { "Syncing…" } else { "Sync now" },
                                ButtonKind::Secondary,
                                ButtonSize::Sm,
                                Some(&ic::REFRESH),
                                None,
                                None,
                                |s: &mut WatchmanState| s.refresh_account(),
                            )),
                    ),
            )
            .child(el().w_full().h(t.hair).fill(t.accent.alpha(0.30)))
    });

    // Prefer per-project background override, falling back to the global Settings › Appearance ›
    // Background image/wallpaper/effect (honoring Empty only vs All sessions and visibility sliders).
    let is_empty_session = sess.is_none_or(|x| x.turns.is_empty());
    let bg_layer = s
        .current_project()
        .and_then(|p| s.project_background_image(&p.path))
        .or_else(|| s.chat_background_image(is_empty_session))
        .map(|(img, op)| {
            el().key("ws-proj-bg-image")
                .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
                .opacity(op)
                .pixels_fit(img.pixels(), SurfaceFit::Fill)
        });

    let target_tab_id = active_tab_id.to_string();
    let split_hint = s.ws_tabs.split_drop_hover.then(|| {
        el().key("ws-split-drop-hint")
            .pin(Some(8.0), Some(8.0), Some(8.0), None)
            .w(240.0)
            .radius(8.0)
            .fill(t.accent.alpha(0.12))
            .border(1.5, t.accent.alpha(0.65))
            .center()
            .child(
                text("Drop to open side-by-side")
                    .font(typo::label())
                    .color(t.accent),
            )
    });

    let full_page_arcade_active = sess.is_none_or(|x| x.turns.is_empty())
        && s.arcade.playing
        && !s.arcade.detached_window
        && s.agent_sec.chat_prefs.empty_games;

    let lead_run_notice = sess.and_then(|x| {
        x.orch_run
            .as_ref()
            .and_then(|run| orch_cards::lead_run_notice(sess_idx, run, x.busy, t))
    });

    let session_body = if full_page_arcade_active {
        // Exact 1:1 `TerminalGridBackground.tsx`: active game takes over the ENTIRE pane cleanly
        // with ZERO bottom composer bleeding through underneath!
        col()
            .key("session-pane")
            .w_full()
            .h_full()
            .children(arcade_strip::view(s, t, overlays))
    } else {
        // Exact 1:1 `ComposerRunner.tsx`: the runner pet & jump game float TRANSPARENTLY over the
        // bottom of the coding transcript (0px layout height — NEVER a separate empty black box!).
        // Centered scroll-to-bottom down-arrow button (`[data-jump-to-bottom]`) sits on the rim ONLY
        // when scrolled up with content below the viewport (`transcript_has_content_below`).
        let show_jump_to_bottom =
            sess.is_some_and(|x| !x.turns.is_empty()) && s.ws_tabs.transcript_has_content_below;
        let jump_to_bottom_btn = show_jump_to_bottom.then(|| {
            // Use a full-width horizontal `row()` with `justify_center()` so the down-arrow button
            // sits dead-center above the composer instead of left-aligned (`el().items_center()`).
            row()
                .key("session-jump-to-bottom-wrap")
                .w_full()
                .pin(Some(0.0), None, Some(0.0), Some(8.0))
                .justify_center()
                .child(
                    watchman_kit::glass_floating(
                        t,
                        15.0,
                        el().key("session-jump-to-bottom")
                            .role("button")
                            .label("Scroll to bottom")
                            .help("Scroll to latest message")
                            .size(30.0, 30.0)
                            .center()
                            .hover(t.selection_subtle)
                            .on_press(|st: &mut WatchmanState| {
                                st.phase7.prompt_outline_selected_turn = None;
                                st.ws_tabs.transcript_has_content_below = false;
                                st.ws_tabs.scroll_to_bottom_seq =
                                    st.ws_tabs.scroll_to_bottom_seq.wrapping_add(1);
                            })
                            .child(watchman_kit::glass_icon(t, &ic::CHEVRON_DOWN, 15.0, t.content)),
                    )
                    .size(30.0, 30.0)
                    .border(t.hair, t.stroke_strong),
                )
        });
        let runner_overlay = runner_ledge.map(|ledge| {
            el().key("session-runner-overlay")
                .pin(Some(0.0), None, Some(0.0), Some(0.0))
                .child(ledge)
        });
        let transcript_with_runner = el()
            .key("session-transcript-stage")
            .grow(1.0)
            .w_full()
            .min_w(0.0)
            .min_h(0.0)
            .child(transcript)
            .children(runner_overlay)
            .children(jump_to_bottom_btn);
        col()
            .key("session-pane")
            .w_full()
            .h_full()
            .children(sync_gate)
            .child(transcript_with_runner)
            .children(lead_run_notice)
            .child(composer)
    };

    el().key("session-pane-wrap")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .accepts_payload(|s: &WatchmanState, p| {
            p.downcast_ref::<TitleTabDrag>().is_some_and(|d| {
                s.ws_tabs
                    .tabs
                    .iter()
                    .any(|tab| tab.id == d.tab_id && tab.is_file_only())
            })
        })
        .on_payload_hover(|s: &mut WatchmanState, hover, _| {
            s.ws_tabs.split_drop_hover = !matches!(hover.phase(), PayloadHoverPhase::Leave);
        })
        .on_payload_drop_as(move |s: &mut WatchmanState, drag: &TitleTabDrag, _, _| {
            s.dock_top_tab_side_by_side(&drag.tab_id, &target_tab_id);
        })
        .children(bg_layer)
        .child(session_body)
        .children(split_hint)
}

/// Sleek right-edge `PromptOutline` scrubber rail (`PromptOutline.tsx:1-120`) shown in its own
/// dedicated non-overlapping right-side lane (transparent hairline bars, zero opaque box over text).
fn prompt_outline_rail(s: &WatchmanState, sess: &SessionRecord, t: &WatchmanTheme) -> (El, Option<El>) {
    let total = sess.turns.len();
    let max_bars = 24usize;
    let selected_id = s.phase7.prompt_outline_selected_turn;
    let hovered_id = s.phase7.prompt_outline_hovered_turn;
    let active_id = selected_id.or_else(|| sess.turns.last().map(|tr| tr.id));

    let active_idx = active_id
        .and_then(|aid| sess.turns.iter().position(|tr| tr.id == aid))
        .unwrap_or(total.saturating_sub(1));
    let start = if total <= max_bars {
        0
    } else {
        let half = max_bars / 2;
        active_idx
            .saturating_sub(half)
            .min(total.saturating_sub(max_bars))
    };
    let end = (start + max_bars).min(total);

    let mut markers = col()
        .key("prompt-outline-rail")
        .items_end()
        .gap(5.0)
        .px(4.0)
        .py(6.0);

    for (abs_idx, turn) in sess.turns[start..end].iter().enumerate() {
        let turn_num = start + abs_idx + 1;
        let tid = turn.id;
        let is_selected = selected_id == Some(tid);
        let is_hovered = hovered_id == Some(tid);
        let is_active = active_id == Some(tid);
        let lit = if hovered_id.is_some() {
            is_hovered
        } else {
            is_active
        };

        let bar_w = if is_hovered || is_selected {
            24.0
        } else if is_active {
            18.0
        } else {
            11.0
        };
        let bar_color = if is_selected || is_hovered {
            t.accent
        } else if lit {
            t.content.alpha(0.75)
        } else {
            t.content.alpha(0.22)
        };

        // Omit `.help(...)` here because `prompt-outline-preview` renders the full hover card;
        // keeping both caused a second overlapping tooltip right over the transcript text.
        markers = markers.child(
            row()
                .key(format!("prompt-outline-bar-{tid}"))
                .role("button")
                .label(format!("Prompt #{turn_num}"))
                .h(14.0)
                .px(3.0)
                .center_y()
                .gap(5.0)
                .radius(4.0)
                .hover(t.selection_subtle)
                .on_hover_change(move |st: &mut WatchmanState, inside, _| {
                    if inside {
                        st.phase7.prompt_outline_hovered_turn = Some(tid);
                    } else if st.phase7.prompt_outline_hovered_turn == Some(tid) {
                        st.phase7.prompt_outline_hovered_turn = None;
                    }
                })
                .on_press(move |st: &mut WatchmanState| {
                    if st.phase7.prompt_outline_selected_turn == Some(tid) {
                        st.phase7.prompt_outline_selected_turn = None;
                    } else {
                        st.phase7.prompt_outline_selected_turn = Some(tid);
                    }
                })
                .children((is_hovered || is_selected).then(|| {
                    text(format!("{turn_num}"))
                        .font(typo::badge())
                        .color(if is_selected { t.accent } else { t.content_muted })
                }))
                .child(el().w(bar_w).h(2.0).radius(1.0).fill(bar_color)),
        );
    }

    if selected_id.is_some() {
        markers = markers.child(
            el().key("prompt-outline-clear")
                .role("button")
                .label("Jump to latest turn")
                .help("Clear highlight & return to latest prompt")
                .px(4.0)
                .py(2.0)
                .radius(4.0)
                .hover(t.selection_subtle)
                .on_press(|st: &mut WatchmanState| {
                    st.phase7.prompt_outline_selected_turn = None;
                })
                .child(text("Latest").font(typo::badge()).color(t.accent)),
        );
    }

    let hover_preview = hovered_id.and_then(|hid| {
        sess.turns.iter().enumerate().find(|(_, tr)| tr.id == hid).map(|(idx, tr)| {
            let prompt_line: String = tr
                .user_prompt
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(120)
                .collect();
            let reply_line: String = watchman_engine::strip_project_create_directives(
                &watchman_engine::without_reply_topic(&tr.assistant_markdown, tr.pending),
            )
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(110)
                .collect();
            let mut card = col()
                .w_full()
                .min_w(0.0)
                .padding(11.0)
                .gap(5.0)
                .child(
                    row()
                        .w_full()
                        .center_y()
                        .justify_between()
                        .child(badge(t, format!("Prompt #{} / {total}", idx + 1), t.accent))
                        .child(
                            text(tr.timestamp.clone())
                                .font(typo::badge())
                                .color(t.content_faint),
                        ),
                )
                .child(
                    text(prompt_line)
                        .font(typo::small())
                        .color(t.content)
                        .w_full()
                        .wrap(),
                );
            if !reply_line.is_empty() {
                card = card.child(
                    text(reply_line)
                        .font(typo::badge())
                        .color(t.content_muted)
                        .w_full()
                        .wrap(),
                );
            }
            // Use the exact same solid opaque card surface as notifications so transcript text
            // behind the right-side prompt-outline hover card never bleeds through.
            el().key("prompt-outline-preview")
                .w(268.0)
                .child(crate::shell::notices::opaque_popup_surface(t, 12.0, card))
        })
    });

    let rail_col = col()
        .key("prompt-outline-lane")
        .w(34.0)
        .shrink_by(0.0)
        .h_full()
        .justify_center()
        .items_end()
        .pr(8.0)
        .child(markers);

    let preview_overlay = hover_preview.map(|card| {
        el().key("prompt-outline-overlay")
            .pin(None, Some(28.0), Some(42.0), None)
            .child(card)
    });

    (rail_col, preview_overlay)
}

// Exact `AgentTranscript.tsx` turn:

pub(super) fn diff_row(t: &WatchmanTheme, path: &str, status: &str, add: u32, del: u32) -> El {
    row()
        .w_full()
        .h(26.0)
        .px(8.0)
        .gap(6.0)
        .center_y()
        .justify_between()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .hover(t.selection_subtle)
        .child(
            row()
                .center_y()
                .gap(6.0)
                .min_w(0.0)
                .child(file_type_icon(t, path, false, false, false, 13.5))
                .child(
                    text(status.to_string())
                        .font(typo::mono())
                        .color(t.accent),
                )
                .child(
                    text(path.to_string())
                        .font(typo::mono())
                        .color(t.content_secondary)
                        .truncate(),
                ),
        )
        .child(diff_stat(t, add, del))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies that `transcript_has_content_below` stays `false` when non-scrollable or at the
    /// bottom, and returns `true` only when scrolled up with content remaining below the viewport.
    /// Topic: tests
    #[test]
    fn jump_to_bottom_only_shows_when_content_remains_below() {
        let mut pos = rune::ScrollPos::default();
        // Short transcript (no overflow) -> hidden.
        pos.max = [0.0, 0.0];
        pos.offset = [0.0, 0.0];
        assert!(!transcript_has_content_below(pos));

        // Long transcript scrolled all the way to the bottom -> hidden.
        pos.max = [0.0, 800.0];
        pos.offset = [0.0, 800.0];
        assert!(!transcript_has_content_below(pos));

        // Within 28px of the bottom -> hidden.
        pos.offset = [0.0, 780.0];
        assert!(!transcript_has_content_below(pos));

        // Scrolled up with >28px below -> visible.
        pos.offset = [0.0, 420.0];
        assert!(transcript_has_content_below(pos));
    }

    /// Verifies that when a session has a finished orchestration run and a newer ready proposal,
    /// the workspace pane places the finished run above the new Go card in chronological order
    /// with the Go confirmation button rendered.
    /// Topic: tests
    #[test]
    fn finished_run_renders_before_new_ready_proposal_card() {
        // Seed a real session with both a finished run and a newer ready proposal.
        let mut st = WatchmanState::default();
        st.sessions.push(crate::state::SessionRecord {
            id: "sess-order".into(),
            busy: false,
            orch_run: Some(crate::state::SessionOrchRun {
                run_id: "run-prev".into(),
                status: "finished".into(),
                ..crate::state::SessionOrchRun::default()
            }),
            orch_proposal: Some(crate::state::SessionOrchProposal {
                proposal_id: "prop-next".into(),
                status: "ready".into(),
                title: "Next milestone".into(),
                ..crate::state::SessionOrchProposal::default()
            }),
            ..crate::state::SessionRecord::default()
        });
        st.active_session = 0;
        let mut rt = rune::Runtime::new(
            st,
            |s, _| {
                let t = watchman_theme::WatchmanTheme::resolve(
                    watchman_theme::AppearanceParams::default(),
                );
                // Build a default dark `Kit` and render the workspace view at desktop size.
                let kit = rune_kit::Kit::neutral(true);
                let mut overlays = Vec::new();
                view(s, &t, &kit, &mut overlays)
            },
            (960.0, 900.0),
            rune::Env::new(true, 1.0),
        );
        rt.frame(0.0);
        // `rt.find` returns center `(cx, cy)`: verify the finished run sits above the new Go card.
        let (_, run_y) = rt.find("orch-run-stack").expect("finished run card");
        let (_, prop_y) = rt.find("orch-proposal-card").expect("new proposal card");
        assert!(rt.find("orch-approve-btn").is_some(), "Go button must be present");
        assert!(
            run_y < prop_y,
            "finished run (y={run_y}) should sit above new proposal (y={prop_y})"
        );
    }
}
