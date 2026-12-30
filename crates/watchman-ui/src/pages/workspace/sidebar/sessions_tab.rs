//! Workspace Sidebar — `Sessions` tab:
//! - Live search & `ListFilter` popover toolbar (`SidebarSessionsTab.tsx`)
//! - Collapsible `WORKTREES` section (`WorktreesSection.tsx`): main checkout + linked worktrees,
//!   live `+add -del` stats, switch focus, Merge, Discard, and `+ New worktree`
//! - Collapsible `Pinned` section + full `Sessions` list with pin, inline rename, and archive.

#![forbid(unsafe_code)]

use rune::{Color, El, Key, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::WorktreeInfo;
use watchman_icons as ic;
use watchman_kit::{
    badge, diff_stat, glass_divider, glass_icon, glass_input, glass_popover, icon_button,
    menu_header, menu_item, neu_outset, neu_raised, single_line_label, status_dot,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::short_path_tail;
use crate::shell::project_menu::project_mark_active;
use crate::state::{SessionFilter, SessionRecord, WatchmanState};

/// Renders the workspace sidebar Sessions tab including separated subagent tabs per session.
/// Topic: workspace sidebar
pub(super) fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let toolbar = toolbar_view(s, t, kit, overlays);
    let mut list = col().w_full().padding(10.0).gap(10.0);

    // 1. Filtered Sessions (Pinned + Regular) — strictly scoped to the selected project!
    let query = s.ws.session_search.text.trim().to_ascii_lowercase();
    let active_branch = s.active_workspace_branch();
    let current_proj_path = s
        .current_project()
        .map(|p| p.path.trim().to_string())
        .filter(|p| !p.is_empty());
    let active_is_blank_new_proj = s.is_in_blank_new_project();

    // Only trust `s.ws.worktrees` when they actually belong to the currently selected project
    // (never show another project's stale worktrees during/after a project switch or in New project!).
    let worktrees_match_project = if active_is_blank_new_proj {
        false
    } else {
        match current_proj_path.as_deref() {
            None => true,
            Some(proj_path) => {
                (!s.ws.loaded_cwd.trim().is_empty()
                    && watchman_engine::same_project_ref(&s.ws.loaded_cwd, proj_path))
                    || s.ws
                        .worktrees
                        .iter()
                        .any(|w| w.is_main && watchman_engine::same_project_ref(&w.path, proj_path))
            }
        }
    };

    let mut pinned: Vec<(usize, &SessionRecord)> = Vec::new();
    let mut regular: Vec<(usize, &SessionRecord)> = Vec::new();
    let mut project_has_active_agent = false;

    for (idx, sess) in s.sessions.iter().enumerate() {
        // Strict per-project isolation (1:1 original Watchman `SidebarSessionsTab.tsx`):
        // - In a blank `"New project"` workspace, show ONLY blank new-project sessions.
        // - In a saved project, show ONLY that project's sessions (including its linked
        //   worktrees), never blank new-project sessions or another project's sessions.
        let is_blank_sess = sess.is_new_project && sess.project_path.trim().is_empty();
        if active_is_blank_new_proj {
            if !is_blank_sess {
                continue;
            }
        } else if let Some(ref proj_path) = current_proj_path {
            if is_blank_sess || sess.project_path.trim().is_empty() {
                continue;
            }
            let matches_main = watchman_engine::same_project_ref(&sess.project_path, proj_path);
            let matches_wt = worktrees_match_project
                && s.ws
                    .worktrees
                    .iter()
                    .any(|w| watchman_engine::same_project_ref(&sess.project_path, &w.path));
            if !matches_main && !matches_wt {
                continue;
            }
        }
        if sess.busy || !sess.subagents.is_empty() {
            project_has_active_agent = true;
        }
        let is_archived = s.ws.archived_session_ids.contains(&sess.id);
        if is_archived && !s.wp_pages.show_archived_in_sidebar {
            continue;
        }
        let is_pinned = s.ws.pinned_session_ids.contains(&sess.id);
        match s.ws.session_filter {
            SessionFilter::All => {}
            SessionFilter::Pinned => {
                if !is_pinned {
                    continue;
                }
            }
            SessionFilter::Active => {
                if !sess.busy {
                    continue;
                }
            }
            SessionFilter::CurrentWorktree => {
                if !active_branch.is_empty()
                    && !sess.branch.is_empty()
                    && !sess.branch.eq_ignore_ascii_case(&active_branch)
                {
                    continue;
                }
            }
        }
        if !query.is_empty() {
            let matches_title = sess.title.to_ascii_lowercase().contains(&query);
            let matches_branch = sess.branch.to_ascii_lowercase().contains(&query);
            if !matches_title && !matches_branch {
                continue;
            }
        }
        if is_pinned {
            pinned.push((idx, sess));
        } else {
            regular.push((idx, sess));
        }
    }

    // 2. Centralized Project Board card (for saved projects — mirrors Company Boardroom!)
    if !active_is_blank_new_proj
        && let Some(ref proj_path) = current_proj_path
    {
        let board_cnt =
            crate::pages::workspace::project_board::project_board_item_count(s, proj_path);
        let board_active = s.project_board.open;
        let board_card_inner = row()
            .key("ws-project-board-card")
            .role("button")
            .label("Project Board")
            .help("Open centralized per-project board for Proxy, Auditor, Insi & Subagents")
            .w_full()
            .min_w(0.0)
            .px(10.0)
            .py(8.0)
            .center_y()
            .justify_between()
            .gap(8.0)
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(if board_active {
                t.selection
            } else {
                t.content.alpha(0.03)
            })
            .hover(t.selection_subtle)
            .on_press(|st: &mut WatchmanState| st.open_project_board())
            .child(
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .center_y()
                    .gap(8.0)
                    .child(glass_icon(t, &ic::MESSAGE_SQUARE, 14.0, t.accent))
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(1.0)
                            .child(
                                text("Project Board")
                                    .font(typo::label())
                                    .color(t.content)
                                    .truncate(),
                            )
                            .child(
                                text("Proxy · Auditor · Insi · Subagents")
                                    .font(typo::badge())
                                    .color(t.content_faint)
                                    .truncate(),
                            ),
                    ),
            )
            .children((board_cnt > 0).then(|| badge(t, board_cnt.to_string(), t.accent)));
        list = list.child(neu_outset(board_card_inner, t, 8.0));
        list = list.child(glass_divider(t).key("ws-board-div"));
    }

    // 3. Worktrees Section (matches `WorktreesSection.tsx`: shown ONLY for the selected project
    //    when >=2 user worktrees exist or an agent is working IN THIS PROJECT).
    let visible_wt_count = if worktrees_match_project {
        s.ws
            .worktrees
            .iter()
            .filter(|w| !w.is_missing && !is_internal_orch_worktree(w))
            .count()
    } else {
        0
    };
    if worktrees_match_project && (visible_wt_count >= 2 || (visible_wt_count >= 1 && project_has_active_agent)) {
        list = list.child(worktrees_section(s, t));
        list = list.child(glass_divider(t).key("ws-wt-div"));
    }

    if !pinned.is_empty() {
        let chevron = if s.ws.pinned_open {
            &ic::CHEVRON_DOWN
        } else {
            &ic::CHEVRON_RIGHT
        };
        let mut pin_sec = col().key("ws-pinned-sec").w_full().gap(8.0).child(
            row()
                .key("ws-pinned-toggle")
                .role("button")
                .w_full()
                .h(22.0)
                .px(4.0)
                .gap(4.0)
                .center_y()
                .radius(dim::RADIUS_CHIP)
                .hover(t.selection_subtle)
                .on_press(|s: &mut WatchmanState| s.ws.pinned_open = !s.ws.pinned_open)
                .child(glass_icon(t, chevron, 11.5, t.content_faint))
                .child(
                    text("PINNED")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(badge(t, pinned.len().to_string(), t.accent)),
        );
        if s.ws.pinned_open {
            // Workers and subagents live inside the Worktrees branched tree — never duplicate
            // them as extra standalone cards under Pinned/Sessions.
            for (idx, sess) in &pinned {
                pin_sec = pin_sec.child(session_card(s, t, kit, *idx, sess, true));
            }
        }
        list = list.child(pin_sec);
    }

    let mut sess_sec = col().key("ws-sessions-sec").w_full().gap(8.0).child(
        row()
            .w_full()
            .h(22.0)
            .px(4.0)
            .center_y()
            .justify_between()
            .child(
                row()
                    .center_y()
                    .gap(5.0)
                    .child(
                        text("SESSIONS")
                            .font(typo::section_title())
                            .color(t.content_faint),
                    )
                    .children((!regular.is_empty()).then(|| {
                        text(regular.len().to_string())
                            .font(typo::small())
                            .color(t.content_faint)
                    })),
            )
            .children((s.ws.session_filter != SessionFilter::All).then(|| {
                badge(t, s.ws.session_filter.label(), t.accent)
            })),
    );

    if pinned.is_empty() && regular.is_empty() {
        sess_sec = sess_sec.child(
            col()
                .w_full()
                .padding(12.0)
                .gap(5.0)
                .child(
                    text(if !query.is_empty() || s.ws.session_filter != SessionFilter::All {
                        "No matching sessions"
                    } else {
                        "No sessions yet"
                    })
                    .font(typo::label())
                    .color(t.content_muted),
                )
                .child(
                    text(if !query.is_empty() {
                        "Try a different search query or reset the filter."
                    } else if s.engine.inmem.online {
                        "Start a prompt in the composer or click + above."
                    } else {
                        "Start inmem to load saved project sessions."
                    })
                    .font(typo::small())
                    .color(t.content_faint)
                    .wrap(),
                ),
        );
    } else {
        // Show only real sessions here (matching old `SidebarSessionCard.tsx` default state);
        // orchestration workers belong in the Worktrees branched tree, not duplicated as sessions.
        for (idx, sess) in &regular {
            sess_sec = sess_sec.child(session_card(s, t, kit, *idx, sess, false));
        }
    }

    list = list.child(sess_sec);

    col()
        .key("ws-tab-sessions")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .child(toolbar)
        .child(glass_divider(t))
        .child(list.grow(1.0).min_h(0.0).scroll(ScrollSpec::default()))
}

fn toolbar_view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let filter_active = s.ws.session_filter != SessionFilter::All;
    let trigger = icon_button(
        t,
        "ws-session-filter-btn",
        &ic::LIST_FILTER,
        "Filter sessions",
        26.0,
        s.ws.session_filter_open || filter_active,
        filter_active,
        |s: &mut WatchmanState| s.ws.session_filter_open = !s.ws.session_filter_open,
    );

    let mut menu = col().padding(6.0).gap(2.0);
    menu = menu.child(menu_header(t, "FILTER SESSIONS"));
    for f in SessionFilter::ALL {
        menu = menu.child(menu_item(
            t,
            format!("ws-filter-{f:?}"),
            f.label(),
            None,
            None,
            s.ws.session_filter == f,
            s.ws.session_filter == f,
            None,
            move |s: &mut WatchmanState| {
                s.ws.session_filter = f;
                s.ws.session_filter_open = false;
            },
        ));
    }

    let filter_pop = glass_popover(
        "ws-session-filter-pop",
        t,
        kit,
        overlays,
        s.ws.session_filter_open,
        Placement::BottomEnd,
        196.0,
        trigger,
        menu,
        |s: &mut WatchmanState| s.ws.session_filter_open = false,
    );

    row()
        .w_full()
        .px(8.0)
        .py(6.0)
        .gap(5.0)
        .center_y()
        .child(el().grow(1.0).min_w(0.0).child(glass_input(
            t,
            kit,
            "ws-session-search",
            &s.ws.session_search,
            "Search sessions…",
            Some(&ic::SEARCH),
            |s: &mut WatchmanState| &mut s.ws.session_search,
        )))
        .child(filter_pop)
}

/// Returns true for internal orchestrator worker worktrees (`mc/orch-*`, `mc-orch-*`, or
/// `.incord/worktrees/*`) so they nest cleanly inside the project's single Worktree box instead
/// of duplicating a second empty worktree card below it.
/// Topic: workspace sidebar ui
fn is_internal_orch_worktree(wt: &WorktreeInfo) -> bool {
    if wt.is_main {
        return false;
    }
    let br = wt.branch.trim().to_ascii_lowercase();
    let norm_path = wt.path.trim().replace('\\', "/").to_ascii_lowercase();
    let folder = norm_path
        .rsplit('/')
        .find(|s| !s.is_empty())
        .unwrap_or("");
    // Match only orchestrator worker worktrees (`mc/orch-*`, `orch/*`, `mc-orch-*`),
    // preserving user-created Watchman worktrees that also live inside `.incord/worktrees/`.
    br.starts_with("mc/orch-") || br.starts_with("orch/") || folder.starts_with("mc-orch-")
}

/// Renders the collapsible Worktrees section in the Sessions sidebar, keeping internal
/// orchestrator worktrees folded into the single main project box.
/// Topic: workspace sidebar ui
fn worktrees_section(s: &WatchmanState, t: &WatchmanTheme) -> El {
    // Keep internal orchestrator worker worktrees folded into the single main project box;
    // user-created Git worktrees continue to render as their own cards.
    let visible: Vec<&WorktreeInfo> = s
        .ws
        .worktrees
        .iter()
        .filter(|w| !w.is_missing && !is_internal_orch_worktree(w))
        .collect();
    let count = visible.len();
    let chevron = if s.ws.worktrees_section_open {
        &ic::CHEVRON_DOWN
    } else {
        &ic::CHEVRON_RIGHT
    };

    let header = row()
        .w_full()
        .h(24.0)
        .px(4.0)
        .center_y()
        .justify_between()
        .gap(4.0)
        .child(
            row()
                .key("ws-worktrees-toggle")
                .role("button")
                .grow(1.0)
                .min_w(0.0)
                .h_full()
                .gap(4.0)
                .center_y()
                .radius(dim::RADIUS_CHIP)
                .hover(t.selection_subtle)
                .on_press(|s: &mut WatchmanState| {
                    s.ws.worktrees_section_open = !s.ws.worktrees_section_open;
                })
                .child(glass_icon(t, chevron, 11.5, t.content_faint))
                .child(
                    text("WORKTREES")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .children((count > 0).then(|| badge(t, count.to_string(), t.content_muted))),
        )
        .child(icon_button(
            t,
            "ws-add-worktree-btn",
            &ic::PLUS,
            "New Git worktree",
            20.0,
            false,
            false,
            |s: &mut WatchmanState| s.open_create_worktree_modal(),
        ));

    let mut sec = col().key("ws-worktrees-sec").w_full().gap(4.0).child(header);

    if s.ws.worktrees_section_open {
        if visible.is_empty() {
            sec = sec.child(
                col()
                    .w_full()
                    .min_w(0.0)
                    .px(8.0)
                    .py(6.0)
                    .child(
                        text("Main checkout only — click + to branch a worktree.")
                            .font(typo::small())
                            .color(t.content_faint)
                            .wrap(),
                    ),
            );
        } else {
            for (idx, wt) in visible.iter().enumerate() {
                sec = sec.child(worktree_card(s, t, idx, wt));
            }
        }
    }

    sec
}

/// Renders one worktree row inside the Sessions sidebar branch tree with focus, merge, and discard controls.
/// Topic: workspace sidebar ui
fn worktree_card(s: &WatchmanState, t: &WatchmanTheme, idx: usize, wt: &WorktreeInfo) -> El {
    let focused = if wt.is_main {
        s.ws.focused_worktree.is_none()
    } else {
        s.ws.focused_worktree
            .as_deref()
            .is_some_and(|p| p.eq_ignore_ascii_case(&wt.path))
    };
    let wt_path = wt.path.clone();
    let is_main = wt.is_main;
    let branch_label = if wt.branch.is_empty() {
        "HEAD".to_string()
    } else {
        wt.branch.clone()
    };
    let proj_path = s
        .current_project()
        .map(|p| p.path.clone())
        .unwrap_or_else(|| wt.path.clone());
    let folder_name = wt
        .path
        .rsplit(['/', '\\'])
        .find(|seg| !seg.is_empty())
        .unwrap_or(&branch_label)
        .to_string();

    // Matching live agents working in this worktree (`WorktreesSection.tsx` `AgentRow`!)
    let wt_agents: Vec<(usize, &SessionRecord)> = s
        .sessions
        .iter()
        .enumerate()
        .filter(|(_, ss)| {
            (ss.busy || !ss.subagents.is_empty())
                && ((wt.is_main && (ss.branch.is_empty() || ss.branch.eq_ignore_ascii_case(&wt.branch)))
                    || (!wt.is_main && !wt.branch.is_empty() && ss.branch.eq_ignore_ascii_case(&wt.branch)))
        })
        .collect();

    // Animate THIS worktree's mascot ONLY when an agent or orchestration worker inside THIS
    // specific worktree is actively running (never animate stopped/paused/sibling worktrees).
    let norm_wt = wt
        .path
        .trim()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase();
    let wt_working = wt_agents.iter().any(|(_, a)| {
        a.busy
            || a.turns.iter().any(|tr| tr.pending)
            || a.orch_run.as_ref().is_some_and(|r| {
                r.status == "active"
                    && r.tasks.iter().any(|tk| {
                        let running = matches!(
                            tk.status.to_ascii_lowercase().as_str(),
                            "running" | "starting" | "in_progress"
                        );
                        if !running {
                            return false;
                        }
                        // Unwrap optional worker workspace path safely (older tasks leave it None).
                        let ws = tk.workspace.as_deref().unwrap_or("").trim();
                        if wt.is_main {
                            ws.is_empty()
                                || ws
                                    .replace('\\', "/")
                                    .trim_end_matches('/')
                                    .to_ascii_lowercase()
                                    == norm_wt
                        } else {
                            ws.replace('\\', "/")
                                .trim_end_matches('/')
                                .to_ascii_lowercase()
                                == norm_wt
                        }
                    })
            })
    }) || (!wt.is_main
        && s.sessions.iter().any(|ss| {
            ss.orch_run.as_ref().is_some_and(|r| {
                r.status == "active"
                    && r.tasks.iter().any(|tk| {
                        // Match running worker tasks assigned to this non-main worktree path.
                        matches!(
                            tk.status.to_ascii_lowercase().as_str(),
                            "running" | "starting" | "in_progress"
                        ) && tk
                            .workspace
                            .as_deref()
                            .unwrap_or("")
                            .trim()
                            .replace('\\', "/")
                            .trim_end_matches('/')
                            .to_ascii_lowercase()
                            == norm_wt
                    })
            })
        }));

    // Only animate the outer worktree header mascot when the inline agent list is collapsed
    // (or empty), so an actively working agent does not show duplicate jumping mascots in one box.
    let agents_collapsed = s.ws.collapsed_wt_agents.contains(&wt.path);
    let header_mascot_working = wt_working && (wt_agents.is_empty() || agents_collapsed);

    // Row 1: project mascot/logo + folder name + diff stat (or `changed`)
    let mut top = row()
        .w_full()
        .center_y()
        .gap(6.0)
        .child(project_mark_active(s, t, &proj_path, 14.0, header_mascot_working))
        .child(
            el().grow(1.0).min_w(0.0).child(
                text(folder_name)
                    .font(typo::label())
                    .color(if focused { t.content } else { t.content_secondary })
                    .truncate(),
            ),
        );

    if wt.additions > 0 || wt.deletions > 0 {
        top = top.child(diff_stat(t, wt.additions, wt.deletions));
    } else if wt.dirty {
        top = top.child(text("changed").font(typo::small()).color(t.content_faint));
    }

    // Row 2: branch + `· main checkout` (and merge/discard for non-main worktrees)
    let branch_sub = if wt.is_main {
        format!("{branch_label} · main checkout")
    } else {
        branch_label.clone()
    };
    let mut bottom = row()
        .w_full()
        .pl(20.0)
        .center_y()
        .justify_between()
        .gap(4.0)
        .child(
            el().grow(1.0).min_w(0.0).child(
                text(branch_sub)
                    .font(typo::small())
                    .color(t.content_faint)
                    .truncate()
                    .help(short_path_tail(&wt.path)),
            ),
        );

    if !wt.is_main {
        let merge_path = wt.path.clone();
        let merge_branch = branch_label.clone();
        let disc_path = wt.path.clone();
        let disc_branch = branch_label.clone();
        bottom = bottom.child(
            row()
                .center_y()
                .gap(2.0)
                .child(icon_button(
                    t,
                    format!("wt-merge-{idx}"),
                    &ic::GIT_MERGE,
                    "Merge worktree into main checkout",
                    20.0,
                    false,
                    false,
                    move |s: &mut WatchmanState| {
                        s.ws.confirm_merge_wt = Some((merge_path.clone(), merge_branch.clone()));
                    },
                ))
                .child(icon_button(
                    t,
                    format!("wt-discard-{idx}"),
                    &ic::TRASH2,
                    "Remove worktree",
                    20.0,
                    false,
                    false,
                    move |s: &mut WatchmanState| {
                        s.ws.confirm_discard_wt = Some((disc_path.clone(), disc_branch.clone()));
                    },
                )),
        );
    }

    let mut card = col()
        .key(format!("ws-wt-card-{idx}"))
        .role("button")
        .label(format!("Switch to worktree {branch_label}"))
        .w_full()
        .px(8.0)
        .py(6.0)
        .gap(3.0)
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(if focused {
            t.selection
        } else {
            Color::TRANSPARENT
        })
        .hover(t.selection_subtle)
        .on_press(move |s: &mut WatchmanState| {
            s.focus_worktree(if is_main { None } else { Some(wt_path.clone()) });
        })
        .child(top)
        .child(bottom);

    // Render live agents inside this worktree in the clean old-app `WorktreesSection.tsx` card
    // layout: subtle divider + `N agent` header + compact `[icon] Working  [age]` rows with
    // indented edited files and subagents (no awkward curved SVG tree lines).
    if !wt_agents.is_empty() {
        let agent_count = wt_agents.len();
        let header_lbl = format!(
            "{} {}",
            agent_count,
            if agent_count == 1 { "agent" } else { "agents" }
        );
        let toggle_wt_key = wt.path.clone();
        let toggle_chevron = if agents_collapsed {
            &ic::CHEVRON_RIGHT
        } else {
            &ic::CHEVRON_DOWN
        };
        let mut agents_col = col()
            .key(format!("wt-agents-box-{idx}"))
            .w_full()
            .min_w(0.0)
            .mt(4.0)
            .pt(5.0)
            .gap(3.0)
            .child(el().w_full().h(t.hair).fill(t.stroke))
            .child(
                // Make the `N agent` chevron row interactive so clicking shows/hides the worker list.
                row()
                    .key(format!("wt-agents-toggle-{idx}"))
                    .role("button")
                    .label(if agents_collapsed {
                        "Show agents in worktree"
                    } else {
                        "Hide agents in worktree"
                    })
                    .w_full()
                    .px(4.0)
                    .py(2.0)
                    .center_y()
                    .justify_between()
                    .radius(4.0)
                    .hover(t.selection_subtle)
                    .on_press(move |s: &mut WatchmanState| {
                        if !s.ws.collapsed_wt_agents.remove(&toggle_wt_key) {
                            s.ws.collapsed_wt_agents.insert(toggle_wt_key.clone());
                        }
                    })
                    .child(
                        text(header_lbl)
                            .font(typo::badge())
                            .color(t.content_faint),
                    )
                    .child(glass_icon(t, toggle_chevron, 10.5, t.content_faint)),
            );

        for (a_idx, agent) in wt_agents {
            if agents_collapsed {
                break;
            }
            let doing_raw = if agent.busy {
                if !agent.active_activity.is_empty() {
                    agent.active_activity.as_str()
                } else {
                    "Working"
                }
            } else {
                agent.title.as_str()
            };
            let doing = single_line_label(doing_raw, "Working");
            let age_lbl = if !agent.updated.is_empty() && agent.updated != "now" {
                agent.updated.clone()
            } else if let Some(last_t) = agent.turns.last()
                && !last_t.duration.is_empty()
                && last_t.duration != "…"
            {
                last_t.duration.clone()
            } else {
                String::new()
            };
            // Preserve the stable `wt-agent-{idx}-{a_idx}` key expected by sidebar navigation and UI tests.
            let agent_row = row()
                .key(format!("wt-agent-{idx}-{a_idx}"))
                .role("button")
                .w_full()
                .min_w(0.0)
                .px(6.0)
                .py(4.0)
                .gap(6.0)
                .center_y()
                .justify_between()
                .radius(6.0)
                .fill(if a_idx == s.active_session {
                    t.content.alpha(0.06)
                } else {
                    Color::TRANSPARENT
                })
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| {
                    s.active_session = a_idx;
                    if let Some(ss) = s.sessions.get_mut(a_idx) {
                        ss.status_done = false;
                    }
                    s.ws.active_viewer = None;
                })
                .child(
                    row()
                        .grow(1.0)
                        .min_w(0.0)
                        .center_y()
                        .gap(6.0)
                        .child(project_mark_active(s, t, &proj_path, 12.0, agent.busy))
                        .child(
                            text(doing)
                                .font(typo::small())
                                .color(if agent.busy || a_idx == s.active_session {
                                    t.content
                                } else {
                                    t.content_secondary
                                })
                                .truncate()
                                .grow(1.0)
                                .min_w(0.0),
                        ),
                )
                .children((!age_lbl.is_empty()).then(|| {
                    text(age_lbl)
                        .font(typo::badge())
                        .color(t.content_faint)
                        .shrink_by(0.0)
                }));
            agents_col = agents_col.child(agent_row);

            // Show up to 4 recently edited files indented under the active agent row.
            if !agent.edited_files.is_empty() {
                let mut files_col = col().w_full().min_w(0.0).pl(20.0).gap(1.0);
                for fpath in agent.edited_files.iter().take(4) {
                    let fname = fpath
                        .rsplit(['/', '\\'])
                        .next()
                        .unwrap_or(fpath.as_str())
                        .to_string();
                    files_col = files_col.child(
                        row()
                            .w_full()
                            .min_w(0.0)
                            .center_y()
                            .gap(5.0)
                            .child(glass_icon(t, &ic::FILE, 10.5, t.content_faint))
                            .child(
                                text(fname)
                                    .font(typo::badge())
                                    .color(t.content_faint)
                                    .truncate()
                                    .grow(1.0)
                                    .min_w(0.0),
                            ),
                    );
                }
                agents_col = agents_col.child(files_col);
            }

            // Show live subagents indented cleanly under their parent agent inside the box.
            // Gate mascot animation on live session/run activity so stopped or paused workers stay still.
            let parent_run_active = agent
                .orch_run
                .as_ref()
                .is_some_and(|r| r.status == "active");
            for sub in &agent.subagents {
                let (_, sub_rest, _) = ic::resolve_project_mascot_pair(&sub.name, None);
                let sub_live_active = sub.active && (agent.busy || parent_run_active);
                let sub_accent = if sub.failed {
                    t.danger
                } else if sub_live_active {
                    t.accent
                } else {
                    t.content_faint
                };
                let sub_icon = if sub_live_active {
                    crate::shell::project_menu::animated_mascot_icon(
                        s,
                        &sub.name,
                        None,
                        sub_accent,
                        11.5,
                        true,
                    )
                } else {
                    rune::icon(sub_rest, 11.5).color(sub_accent)
                };
                let sub_label = single_line_label(&sub.name, "Subagent");
                let sub_id = sub.id.clone();
                // Preserve the stable `wt-sub-{idx}-{a_idx}-{id}` key expected by sidebar navigation and UI tests.
                let sub_row = row()
                    .key(format!("wt-sub-{idx}-{a_idx}-{}", sub.id))
                    .role("button")
                    .w_full()
                    .min_w(0.0)
                    .pl(18.0)
                    .pr(6.0)
                    .py(3.0)
                    .gap(6.0)
                    .center_y()
                    .radius(5.0)
                    .hover(t.selection_subtle)
                    .on_press(move |s: &mut WatchmanState| {
                        s.active_session = a_idx;
                        s.ws.active_viewer = None;
                        s.orch_run_toggle_worker_detail(a_idx, sub_id.clone());
                    })
                    .child(sub_icon)
                    .child(
                        text(sub_label)
                            .font(typo::badge())
                            .color(if sub.failed {
                                t.danger
                            } else if sub.active {
                                t.content
                            } else {
                                t.content_muted
                            })
                            .truncate()
                            .grow(1.0)
                            .min_w(0.0),
                    );
                agents_col = agents_col.child(sub_row);
            }
        }
        card = card.child(agents_col);
    }

    if focused {
        neu_raised(card, t, 10.0)
    } else {
        neu_outset(card, t, 10.0)
    }
}

/// Renders one session card in the workspace sidebar with model, branch, and quick actions.
/// Topic: workspace sidebar
fn session_card(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    idx: usize,
    sess: &SessionRecord,
    is_pinned: bool,
) -> El {
    // Only highlight a session card as active when its session window is actually visible
    // (not while the Project Board or an inline file viewer is covering the main pane).
    let active = idx == s.active_session && !s.project_board.open && s.ws.active_viewer.is_none();
    let renaming = s.ws.renaming_session_id.as_deref() == Some(sess.id.as_str());
    let sess_id_pin = sess.id.clone();
    let sess_id_ren = sess.id.clone();
    let sess_title_ren = sess.title.clone();
    let sess_id_arch = sess.id.clone();
    let sess_id_rm = sess.id.clone();
    let is_archived = s.ws.archived_session_ids.contains(&sess.id);

    let eff_agent = if !sess.agent.is_empty() {
        sess.agent.as_str()
    } else {
        s.selected_agent.as_str()
    };
    let eff_model_label = if !sess.model.is_empty() {
        sess.model.clone()
    } else if !eff_agent.is_empty() {
        watchman_engine::harness_title(eff_agent).to_string()
    } else {
        "Session".into()
    };
    let proj_path = if !sess.project_path.is_empty() {
        sess.project_path.clone()
    } else {
        s.active_workspace_cwd()
    };

    // Row 1 (`SidebarSessionCard.tsx` `CardHeading`): AI icon + model name (left) · status/age (right)
    let heading_meta = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(6.0)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(5.0)
                .child(glass_icon(
                    t,
                    if eff_agent.is_empty() {
                        &ic::INCORD_MARK
                    } else {
                        ic::resolve_provider(eff_agent)
                    },
                    12.5,
                    t.content_muted,
                ))
                .child(
                    text(eff_model_label)
                        .font(typo::badge())
                        .color(t.content_faint)
                        .truncate(),
                ),
        )
        .child(if sess.busy {
            row()
                .center_y()
                .gap(4.0)
                .child(status_dot(t.accent, 5.5, Some("Working")))
                .child(text("Working…").font(typo::badge()).color(t.accent))
        } else if sess.status_done {
            row()
                .center_y()
                .gap(3.0)
                .child(glass_icon(t, &ic::CHECK, 10.5, t.sage))
                .child(text("Done").font(typo::badge()).color(t.sage))
        } else {
            row().child(
                text(sess.updated.clone())
                    .font(typo::badge())
                    .color(t.content_faint),
            )
        });

    // Row 2: optional pin + project mascot/logo + session title
    let title_row = if renaming {
        row()
            .w_full()
            .center_y()
            .gap(4.0)
            .child(el().grow(1.0).min_w(0.0).child(
                glass_input(
                    t,
                    kit,
                    format!("sess-rename-in-{idx}"),
                    &s.ws.rename_session_input,
                    "Session title",
                    None,
                    |s: &mut WatchmanState| &mut s.ws.rename_session_input,
                )
                .on_key(|s: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter {
                        s.commit_rename_session();
                        true
                    } else if ev.key == Key::Escape {
                        s.ws.renaming_session_id = None;
                        true
                    } else {
                        false
                    }
                }),
            ))
            .child(icon_button(
                t,
                format!("sess-rename-ok-{idx}"),
                &ic::CHECK,
                "Save title",
                20.0,
                false,
                true,
                |s: &mut WatchmanState| s.commit_rename_session(),
            ))
    } else {
        // Animate a sidebar session mascot ONLY while this session has an active turn or running worker.
        let has_running_worker = sess.orch_run.as_ref().is_some_and(|r| {
            r.status == "active"
                && r.tasks.iter().any(|tk| {
                    matches!(
                        tk.status.to_ascii_lowercase().as_str(),
                        "running" | "starting" | "in_progress"
                    )
                })
        });
        let sess_working =
            sess.busy || sess.turns.iter().any(|tr| tr.pending) || has_running_worker;
        let sess_icon = if sess.is_new_project && sess.project_path.trim().is_empty() {
            glass_icon(t, &ic::SPARKLES, 13.5, t.accent)
        } else {
            project_mark_active(s, t, &proj_path, 13.5, sess_working)
        };
        // Show the compact Incord memory-link brain mark (1:1 old `SessionMemoryMark.tsx`)
        // whenever this sidebar session is linked to an Incord engine session or project.
        let has_mem_link = !sess.memory_session_ids.is_empty()
            || sess.memory_project.as_deref().is_some_and(|p| !p.trim().is_empty());
        let mem_tip = if !sess.memory_session_ids.is_empty() {
            let rev: Vec<&str> = sess
                .memory_session_ids
                .iter()
                .rev()
                .map(String::as_str)
                .collect();
            format!("Linked to Incord memory · engine session {}", rev.join(", "))
        } else if let Some(ref proj) = sess.memory_project {
            format!("Linked to Incord memory · project {proj}")
        } else {
            String::new()
        };
        row()
            .w_full()
            .center_y()
            .gap(5.0)
            .children(is_pinned.then(|| glass_icon(t, &ic::PIN, 11.0, t.content_faint)))
            .child(sess_icon)
            .child(
                el().grow(1.0).min_w(0.0).child(
                    text(sess.title.clone())
                        .font(typo::label())
                        .color(if active { t.content } else { t.content_secondary })
                        .truncate(),
                ),
            )
            .children(has_mem_link.then(|| {
                el().key(format!("sess-mem-link-{idx}"))
                    .help(mem_tip)
                    .child(glass_icon(t, &ic::BRAIN, 11.0, t.content_faint))
            }))
    };

    // Row 3 (`SidebarSessionCard.tsx` `CardFooter`): GitBranch icon + branch (left) · actions & subagents (right)
    let sub_done = sess.subagents.iter().filter(|sb| !sb.active && !sb.failed).count();
    let sub_tip = if sess.subagents.is_empty() {
        String::new()
    } else {
        let mut lines = vec![format!("Subagents ({}/{})", sub_done, sess.subagents.len())];
        for sb in &sess.subagents {
            let st = if sb.failed {
                "failed"
            } else if sb.active {
                "working"
            } else {
                "done"
            };
            lines.push(format!("• {} — {st}", sb.name));
        }
        lines.join("\n")
    };
    let meta_row = row()
        .w_full()
        .center_y()
        .justify_between()
        .gap(6.0)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(4.0)
                .children((!sess.branch.is_empty()).then(|| {
                    glass_icon(t, &ic::GIT_BRANCH, 10.5, t.content_faint)
                }))
                .child(
                    text(sess.branch.clone())
                        .font(typo::badge())
                        .color(t.content_faint)
                        .truncate(),
                ),
        )
        .child(
            row()
                .center_y()
                .gap(1.0)
                .children((!sess.subagents.is_empty()).then(|| {
                    row()
                        .px(3.0)
                        .gap(2.0)
                        .center_y()
                        .help(sub_tip)
                        .child(glass_icon(t, &ic::SHARE, 10.5, t.accent))
                        .child(
                            text(format!("{}/{}", sub_done, sess.subagents.len()))
                                .font(typo::badge())
                                .color(t.accent),
                        )
                }))
                .child(icon_button(
                    t,
                    format!("sess-pin-{idx}"),
                    if is_pinned { &ic::PIN_OFF } else { &ic::PIN },
                    if is_pinned { "Unpin session" } else { "Pin session" },
                    18.0,
                    false,
                    is_pinned,
                    move |s: &mut WatchmanState| s.toggle_pin_session(sess_id_pin.clone()),
                ))
                .child(icon_button(
                    t,
                    format!("sess-ren-{idx}"),
                    &ic::PENCIL,
                    "Rename session",
                    18.0,
                    false,
                    false,
                    move |s: &mut WatchmanState| {
                        s.start_rename_session(sess_id_ren.clone(), sess_title_ren.clone())
                    },
                ))
                .child(icon_button(
                    t,
                    format!("sess-arch-{idx}"),
                    &ic::ARCHIVE,
                    if is_archived {
                        "Unarchive session"
                    } else {
                        "Archive session"
                    },
                    18.0,
                    false,
                    is_archived,
                    move |s: &mut WatchmanState| {
                        if is_archived {
                            s.unarchive_session(sess_id_arch.clone());
                        } else {
                            s.archive_session(sess_id_arch.clone());
                        }
                    },
                ))
                .children((!sess.busy).then(|| {
                    icon_button(
                        t,
                        format!("sess-rm-{idx}"),
                        &ic::X,
                        "Remove this chat from Watchman",
                        18.0,
                        false,
                        false,
                        move |s: &mut WatchmanState| {
                            s.ws.confirm_remove_session = Some(sess_id_rm.clone());
                        },
                    )
                })),
        );

    let card = col()
        .key(format!("sess-card-{idx}"))
        .role("button")
        .label(sess.title.clone())
        .w_full()
        .padding(10.0)
        .gap(5.0)
        .hover(t.selection_subtle)
        // Clicking any session card closes Project Board/file viewer, opens or focuses that
        // session's workspace tab (supporting multi-session tabs in one project), and syncs state.
        .on_press(move |s: &mut WatchmanState| {
            s.open_or_focus_session(idx);
        })
        .child(heading_meta)
        .child(title_row)
        .child(meta_row);

    if active {
        neu_raised(card, t, 10.0)
    } else {
        neu_outset(card, t, 10.0)
    }
}

#[cfg(test)]
mod project_scoping_tests {
    use rune::{Env, Runtime};
    use watchman_engine::ProjectItem;

    use crate::state::{Page, SessionRecord, WatchmanState, WorkspaceTab};

    fn make_session(id: &str, title: &str, project_path: &str) -> SessionRecord {
        SessionRecord {
            id: id.into(),
            title: title.into(),
            agent: "claude".into(),
            model: "sonnet".into(),
            project_path: project_path.into(),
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
    fn sidebar_shows_only_sessions_belonging_to_selected_project() {
        let mut s = WatchmanState {
            page: Page::Workspace,
            workspace_tab: WorkspaceTab::Sessions,
            active_project: 0,
            ..WatchmanState::default()
        };
        s.engine.projects = vec![
            ProjectItem {
                id: "proj-a".into(),
                name: "Alpha".into(),
                path: r"D:\Work\Alpha".into(),
                branch: "main".into(),
                branches: vec!["main".into()],
                pinned: false,
                additions: 0,
                deletions: 0,
            },
            ProjectItem {
                id: "proj-b".into(),
                name: "Beta".into(),
                path: r"D:\Work\Beta".into(),
                branch: "main".into(),
                branches: vec!["main".into()],
                pinned: false,
                additions: 0,
                deletions: 0,
            },
        ];
        s.sessions = vec![
            make_session("sa", "Alpha Chat", r"D:\Work\Alpha"),
            make_session("sb", "Beta Chat", r"D:\Work\Beta"),
        ];

        let mut rt = Runtime::new(s, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        // Project Alpha selected: sess-card-0 visible, sess-card-1 hidden
        assert!(rt.find("sess-card-0").is_some(), "Alpha session must be visible");
        assert!(
            rt.find("sess-card-1").is_none(),
            "Beta session must NOT appear under Alpha"
        );

        // Switch to Project Beta: sess-card-1 visible, sess-card-0 hidden
        rt.update(|st, _| st.select_project(1));
        rt.frame(0.016);
        assert!(rt.find("sess-card-1").is_some(), "Beta session must be visible");
        assert!(
            rt.find("sess-card-0").is_none(),
            "Alpha session must NOT appear under Beta"
        );
    }

    /// Verifies internal orchestrator worktrees fold into one single project box and that
    /// clicking the `N agent` chevron toggles visibility of inline agents and subagents.
    /// Topic: tests
    #[test]
    fn orch_worktrees_collapse_to_one_box_and_agent_chevron_toggles_visibility() {
        let mut s = WatchmanState {
            page: Page::Workspace,
            workspace_tab: WorkspaceTab::Sessions,
            ..WatchmanState::default()
        };
        s.ws.loaded_cwd = r"D:\Work\Niyam".into();
        s.engine.projects = vec![ProjectItem {
            id: "niyam".into(),
            name: "niyam".into(),
            path: r"D:\Work\Niyam".into(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 0,
            deletions: 0,
        }];
        s.ws.worktrees = vec![
            watchman_engine::WorktreeInfo {
                path: r"D:\Work\Niyam".into(),
                branch: "main".into(),
                is_main: true,
                dirty: true,
                ..watchman_engine::WorktreeInfo::default()
            },
            watchman_engine::WorktreeInfo {
                path: r"D:\Work\Niyam\.incord\worktrees\mc-orch-01TEST".into(),
                branch: "mc/orch-01TEST".into(),
                is_main: false,
                dirty: true,
                ..watchman_engine::WorktreeInfo::default()
            },
        ];
        let mut lead = make_session("lead-1", "Niyam Lead", r"D:\Work\Niyam");
        lead.busy = true;
        s.sessions = vec![lead];

        let mut rt = Runtime::new(s, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        // Only one Worktree box should render (main); the internal `mc-orch-*` worktree must not create box #2.
        assert!(rt.find("ws-wt-card-0").is_some());
        assert!(rt.find("ws-wt-card-1").is_none());
        assert!(rt.find("wt-agent-0-0").is_some());

        // Clicking the `1 agent` chevron must hide the inline agent list; clicking again restores it.
        rt.click("wt-agents-toggle-0");
        rt.frame(0.016);
        assert!(rt.find("wt-agent-0-0").is_none());
        rt.click("wt-agents-toggle-0");
        rt.frame(0.032);
        assert!(rt.find("wt-agent-0-0").is_some());
    }

    /// Verifies clicking a sidebar session card closes Project Board and opens/switches multi-session
    /// tabs inside the same project without overwriting another open session's tab.
    /// Topic: tests
    #[test]
    fn clicking_session_card_closes_project_board_and_switches_multi_sessions() {
        let mut s = WatchmanState {
            page: Page::Workspace,
            workspace_tab: WorkspaceTab::Sessions,
            ..WatchmanState::default()
        };
        let proj = r"D:\Work\Multi";
        s.engine.projects = vec![ProjectItem {
            id: "multi".into(),
            name: "Multi".into(),
            path: proj.into(),
            branch: "main".into(),
            branches: vec!["main".into()],
            pinned: false,
            additions: 0,
            deletions: 0,
        }];
        let mut s0 = make_session("s-one", "Session One", proj);
        s0.turns.push(crate::state::SessionTurn {
            id: 1,
            user_prompt: "First".into(),
            ..crate::state::SessionTurn::default()
        });
        let mut s1 = make_session("s-two", "Session Two", proj);
        s1.turns.push(crate::state::SessionTurn {
            id: 2,
            user_prompt: "Second".into(),
            ..crate::state::SessionTurn::default()
        });
        s.sessions = vec![s0, s1];
        s.active_session = 0;
        s.ws_tabs.tabs = vec![crate::state::WorkspaceTabEntry {
            id: "wtab-1".into(),
            project_path: proj.into(),
            project_name: "Multi".into(),
            session_id: Some("s-one".into()),
            terminal_id: None,
            browser_tab_id: None,
            group_id: None,
            editor_files: Vec::new(),
            active_file_id: None,
            split_ratio: 0.5,
        }];
        s.ws_tabs.active_tab_id = "wtab-1".into();
        s.project_board.open = true;

        let mut rt = Runtime::new(s, crate::shell::view, (1280.0, 800.0), Env::new(true, 1.0));
        rt.frame(0.0);
        // Click Session Two while Project Board is open -> closes board and opens a dedicated tab.
        rt.click("sess-card-1");
        rt.frame(0.016);
        assert!(!rt.state.project_board.open);
        assert_eq!(rt.state.active_session, 1);
        assert_eq!(rt.state.ws_tabs.tabs.len(), 2, "second session must open its own tab");
        // Clicking Session One switches back to wtab-1 without creating a 3rd tab.
        rt.click("sess-card-0");
        rt.frame(0.032);
        assert_eq!(rt.state.active_session, 0);
        assert_eq!(rt.state.ws_tabs.active_tab_id, "wtab-1");
        assert_eq!(rt.state.ws_tabs.tabs.len(), 2);
    }
}
