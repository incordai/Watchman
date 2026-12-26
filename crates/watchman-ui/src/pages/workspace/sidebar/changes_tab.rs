//! Workspace Sidebar — `Changes` / Source Control tab (`GitChangesPanel.tsx`):
//! - Branch & ahead/behind header + Branch actions popover (Pull, Push, Sync, Refresh)
//! - Commit message textarea + split Commit/Amend button + Commit options popover (Commit & Push, Amend)
//! - Sync / Publish branch action bar when ahead/behind or unpublished
//! - Collapsible `Staged Changes` (Unstage All, per-file Unstage & diff view)
//! - Collapsible `Changes` (Discard All, Stage All, per-file Stage, Discard & diff view)
//! - Collapsible `History` (`Graph`) section with clickable recent commits.

#![forbid(unsafe_code)]

use rune::{Color, El, Key, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::GitDetailedFile;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, diff_stat, file_type_icon, glass_divider, glass_icon,
    glass_popover, glass_textarea, icon_button, menu_divider, menu_header, menu_item,
    with_glass_pressed_edge,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::git_status_color;
use crate::state::WatchmanState;

pub(super) fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    if s.is_in_blank_new_project() {
        return col()
            .w_full()
            .grow(1.0)
            .padding(14.0)
            .gap(6.0)
            .child(text("No Git repository yet").font(typo::label()).color(t.content))
            .child(
                text("Create a project folder first to inspect changes and commits.")
                    .font(typo::small())
                    .color(t.content_faint)
                    .wrap(),
            );
    }
    let git = &s.ws.git;
    let commit_box = commit_controls(s, t, kit);
    let branch_menu = branch_actions_menu(s, t, kit, overlays);

    let mut list = col().w_full().padding(6.0).gap(6.0);

    if !git.is_repo {
        list = list.child(
            col().padding(12.0).gap(4.0).child(
                text("Not a Git repository")
                    .font(typo::small())
                    .color(t.content_faint),
            ),
        );
    } else if git.staged.is_empty() && git.unstaged.is_empty() {
        let msg = if git.ahead > 0 && git.behind > 0 {
            format!("Diverged (↑{} ↓{})", git.ahead, git.behind)
        } else if git.ahead > 0 {
            format!("{} unpushed commit(s)", git.ahead)
        } else if git.behind > 0 {
            format!("{} commit(s) behind upstream", git.behind)
        } else {
            "Working tree clean — no uncommitted changes".to_string()
        };
        list = list.child(
            row()
                .w_full()
                .px(8.0)
                .py(8.0)
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(el().grow(1.0).min_w(0.0).child(
                    text(msg).font(typo::small()).color(t.content_faint).wrap(),
                ))
                .child(branch_menu),
        );
    } else {
        let mut menu_slot = Some(branch_menu);
        // Staged Changes section
        if !git.staged.is_empty() {
            list = list.child(file_group_section(
                t,
                "Staged Changes",
                "ws-staged-toggle",
                s.ws.staged_open,
                &git.staged,
                true,
                menu_slot.take(),
                |s: &mut WatchmanState| s.ws.staged_open = !s.ws.staged_open,
            ));
        }

        // Unstaged & Untracked Changes section
        if !git.unstaged.is_empty() {
            list = list.child(file_group_section(
                t,
                "Changes",
                "ws-unstaged-toggle",
                s.ws.unstaged_open,
                &git.unstaged,
                false,
                menu_slot.take(),
                |s: &mut WatchmanState| s.ws.unstaged_open = !s.ws.unstaged_open,
            ));
        }
    }

    // Collapsible native GPU Git Commit Graph pinned cleanly at the bottom
    let graph = super::git_graph::view(s, t);

    col()
        .key("ws-tab-changes")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .children(git.is_repo.then_some(commit_box))
        .children(git.is_repo.then(|| glass_divider(t)))
        .child(list.grow(1.0).min_h(0.0).scroll(ScrollSpec::default()))
        .children(git.is_repo.then(|| glass_divider(t)))
        .children(git.is_repo.then_some(graph))
}

fn branch_actions_menu(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let git = &s.ws.git;
    let trigger = icon_button(
        t,
        "git-branch-menu-btn",
        &ic::MORE_HORIZONTAL,
        "Git & branch actions (Commit & Push, Amend, Pull, Push, Sync)",
        20.0,
        s.ws.branch_menu_open,
        s.ws.amend_mode,
        |s: &mut WatchmanState| s.ws.branch_menu_open = !s.ws.branch_menu_open,
    );

    let menu = col()
        .padding(6.0)
        .gap(2.0)
        .child(menu_header(t, "BRANCH & COMMIT ACTIONS"))
        .child(menu_item(
            t,
            "git-commit-push",
            "Commit & Push",
            None,
            Some(&ic::CLOUD_UPLOAD),
            false,
            false,
            None,
            |s: &mut WatchmanState| {
                s.ws.branch_menu_open = false;
                s.git_run_commit(true);
            },
        ))
        .child(menu_item(
            t,
            "git-toggle-amend",
            "Amend Last Commit",
            None,
            Some(&ic::GIT_COMMIT),
            s.ws.amend_mode,
            s.ws.amend_mode,
            None,
            |s: &mut WatchmanState| {
                s.ws.branch_menu_open = false;
                s.toggle_git_amend();
            },
        ))
        .child(menu_divider(t))
        .child(menu_item(
            t,
            "git-act-pull",
            "Pull",
            git.upstream.as_deref(),
            Some(&ic::REFRESH_CW),
            false,
            false,
            None,
            |s: &mut WatchmanState| s.git_run_bulk_action("pull"),
        ))
        .child(menu_item(
            t,
            "git-act-push",
            "Push",
            git.remote.as_deref(),
            Some(&ic::CLOUD_UPLOAD),
            false,
            false,
            None,
            |s: &mut WatchmanState| s.git_run_bulk_action("push"),
        ))
        .child(menu_item(
            t,
            "git-act-sync",
            "Sync (Pull & Push)",
            None,
            Some(&ic::GIT_COMPARE),
            false,
            true,
            None,
            |s: &mut WatchmanState| s.git_run_bulk_action("sync"),
        ))
        .child(menu_divider(t))
        .child(menu_item(
            t,
            "git-act-stash-push",
            "Stash Changes",
            Some("git stash push -u"),
            Some(&ic::ARCHIVE),
            false,
            false,
            None,
            |s: &mut WatchmanState| s.git_run_bulk_action("stash_push"),
        ))
        .child(menu_item(
            t,
            "git-act-stash-pop",
            "Pop Latest Stash",
            Some("git stash pop"),
            Some(&ic::ROTATE_CCW),
            false,
            false,
            None,
            |s: &mut WatchmanState| s.git_run_bulk_action("stash_pop"),
        ))
        .child(menu_divider(t))
        .child(menu_item(
            t,
            "git-act-all-diff",
            "Open All Changes",
            Some("Combined unified diff"),
            Some(&ic::FILE_DIFF),
            false,
            false,
            None,
            |s: &mut WatchmanState| s.git_open_all_changes(),
        ))
        .child(menu_item(
            t,
            "git-act-pr",
            "Open / Create Pull Request",
            Some("Opens in Watchman Browser"),
            Some(&ic::GIT_PULL_REQUEST),
            false,
            false,
            None,
            |s: &mut WatchmanState| s.git_open_or_create_pr(),
        ))
        .child(menu_divider(t))
        .child(menu_item(
            t,
            "git-act-refresh",
            "Refresh status",
            None,
            Some(&ic::REFRESH_CW),
            false,
            false,
            None,
            |s: &mut WatchmanState| {
                s.ws.branch_menu_open = false;
                s.refresh_workspace_sidebar();
            },
        ));

    glass_popover(
        "git-branch-actions-pop",
        t,
        kit,
        overlays,
        s.ws.branch_menu_open,
        Placement::BottomEnd,
        204.0,
        trigger,
        menu,
        |s: &mut WatchmanState| s.ws.branch_menu_open = false,
    )
}

fn commit_controls(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let git = &s.ws.git;
    let busy = s.ws.git_busy.is_some();
    let msg_box = with_glass_pressed_edge(
        row()
            .w_full()
            .px(8.0)
            .py(6.0)
            .gap(4.0)
            .items_start()
            .child(el().grow(1.0).min_w(0.0).child(glass_textarea(
                kit,
                &s.ws.commit_message,
                if s.ws.amend_mode {
                    "Amend message (Ctrl+Enter)"
                } else {
                    "Commit message (Ctrl+Enter)"
                },
                1,
                4,
                |s: &mut WatchmanState| &mut s.ws.commit_message,
                |s: &mut WatchmanState, ev, _| {
                    if ev.key == Key::Enter && (ev.mods.ctrl || ev.mods.cmd) {
                        s.git_run_commit(false);
                        true
                    } else {
                        false
                    }
                },
            )))
            .child(icon_button(
                t,
                "git-gen-commit-msg",
                &ic::WAND_SPARKLES,
                "Generate commit message with AI",
                20.0,
                s.ws.git_busy.as_deref() == Some("generate"),
                false,
                |s: &mut WatchmanState| s.generate_git_commit_message(),
            )),
        t,
        dim::RADIUS_CHIP,
    );

    let commit_label = if busy {
        "Working…"
    } else if s.ws.amend_mode {
        "Amend"
    } else {
        "Commit"
    };
    let commit_tip = if s.ws.amend_mode {
        "Amend the last commit with staged changes"
    } else if git.staged.is_empty() {
        "Stage files first to commit (or use ⋯ above for Amend)"
    } else {
        "Commit staged changes (Ctrl+Enter)"
    };

    // Clean 2-button side-by-side row ONLY — zero extra dropdown clutter (extra actions live in ⋯ above)
    let mut actions_row = row().w_full().gap(6.0).center_y().child(
        button(
            t,
            "git-commit-btn",
            commit_label,
            if !git.staged.is_empty() || s.ws.amend_mode {
                ButtonKind::Primary
            } else {
                ButtonKind::Secondary
            },
            ButtonSize::Sm,
            Some(&ic::CHECK),
            None,
            Some(commit_tip),
            |s: &mut WatchmanState| s.git_run_commit(false),
        )
        .grow(1.0)
        .justify_center(),
    );

    if git.remote.is_some() && (git.upstream.is_none() || git.ahead > 0 || git.behind > 0) {
        let sync_label = if git.upstream.is_none() {
            "Publish".to_string()
        } else if git.ahead > 0 && git.behind > 0 {
            format!("↑{} ↓{}", git.ahead, git.behind)
        } else if git.ahead > 0 {
            format!("Sync ↑{}", git.ahead)
        } else {
            format!("Pull ↓{}", git.behind)
        };
        let sync_tip = if git.upstream.is_none() {
            "Publish branch to remote"
        } else {
            "Sync branch with upstream (Pull & Push)"
        };
        let act = if git.upstream.is_none() { "push" } else { "sync" };
        actions_row = actions_row.child(
            button(
                t,
                "git-sync-btn",
                sync_label,
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::CLOUD_UPLOAD),
                None,
                Some(sync_tip),
                move |s: &mut WatchmanState| s.git_run_bulk_action(act),
            )
            .grow(1.0)
            .justify_center(),
        );
    }

    col()
        .w_full()
        .px(8.0)
        .py(8.0)
        .gap(6.0)
        .child(msg_box)
        .child(actions_row)
}

#[allow(clippy::too_many_arguments)]
fn file_group_section(
    t: &WatchmanTheme,
    title: &str,
    toggle_key: &str,
    open: bool,
    files: &[GitDetailedFile],
    is_staged: bool,
    extra_action: Option<El>,
    on_toggle: fn(&mut WatchmanState),
) -> El {
    let chevron = if open {
        &ic::CHEVRON_DOWN
    } else {
        &ic::CHEVRON_RIGHT
    };

    let mut actions = row().center_y().gap(2.0);
    if is_staged {
        actions = actions.child(icon_button(
            t,
            "git-unstage-all",
            &ic::MINUS,
            "Unstage All Changes",
            20.0,
            false,
            false,
            |s: &mut WatchmanState| s.git_run_bulk_action("unstage_all"),
        ));
    } else {
        actions = actions
            .child(icon_button(
                t,
                "git-discard-all",
                &ic::UNDO2,
                "Discard All Unstaged Changes",
                20.0,
                false,
                false,
                |s: &mut WatchmanState| s.ws.confirm_discard_all = true,
            ))
            .child(icon_button(
                t,
                "git-stage-all",
                &ic::PLUS,
                "Stage All Changes",
                20.0,
                false,
                true,
                |s: &mut WatchmanState| s.git_run_bulk_action("stage_all"),
            ));
    }
    if let Some(extra) = extra_action {
        actions = actions.child(extra);
    }

    let hdr = row()
        .w_full()
        .h(24.0)
        .px(4.0)
        .center_y()
        .justify_between()
        .gap(4.0)
        .child(
            row()
                .key(toggle_key)
                .role("button")
                .grow(1.0)
                .min_w(0.0)
                .h_full()
                .gap(4.0)
                .center_y()
                .radius(dim::RADIUS_CHIP)
                .hover(t.selection_subtle)
                .on_press(on_toggle)
                .child(glass_icon(t, chevron, 11.5, t.content_faint))
                .child(
                    text(title.to_uppercase())
                        .font(typo::section_title())
                        .color(t.content_faint)
                        .truncate(),
                )
                .child(badge(t, files.len().to_string(), t.content_muted)),
        )
        .child(actions);

    const MAX_VISIBLE_FILES: usize = 150;
    let mut sec = col().w_full().gap(2.0).child(hdr);
    if open {
        for (idx, file) in files.iter().take(MAX_VISIBLE_FILES).enumerate() {
            sec = sec.child(changed_file_row(t, idx, file, is_staged));
        }
        if files.len() > MAX_VISIBLE_FILES {
            sec = sec.child(
                row().w_full().px(8.0).py(4.0).child(
                    text(format!(
                        "Showing {MAX_VISIBLE_FILES} of {} files",
                        files.len()
                    ))
                    .font(typo::small())
                    .color(t.content_faint),
                ),
            );
        }
    }
    sec
}

fn changed_file_row(
    t: &WatchmanTheme,
    idx: usize,
    file: &GitDetailedFile,
    is_staged: bool,
) -> El {
    let color = git_status_color(t, &file.status);
    let leaf = file
        .path
        .rsplit_once('/')
        .map(|(_, n)| n)
        .unwrap_or(&file.path)
        .to_string();

    let open_path = file.path.clone();
    let untracked = file.untracked;
    let act_path = file.path.clone();
    let disc_path = file.path.clone();
    let prefix = if is_staged { "stg" } else { "ustg" };

    let mut r = row()
        .key(format!("git-{prefix}-{idx}"))
        .role("button")
        .help(file.path.clone())
        .w_full()
        .h(26.0)
        .px(6.0)
        .gap(5.0)
        .center_y()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .fill(Color::TRANSPARENT)
        .hover(t.selection_subtle)
        .on_press(move |s: &mut WatchmanState| {
            s.open_git_file_diff(open_path.clone(), is_staged, untracked);
        })
        .child(file_type_icon(t, &leaf, false, false, false, 14.0))
        .child(text(file.status.clone()).font(typo::mono()).color(color))
        .child(
            el().grow(1.0).min_w(0.0).child(
                text(leaf)
                    .font(typo::mono())
                    .color(t.content_secondary)
                    .truncate(),
            ),
        );

    if file.additions > 0 || file.deletions > 0 {
        r = r.child(diff_stat(t, file.additions, file.deletions));
    }
    if !untracked {
        let blame_path = file.path.clone();
        r = r.child(icon_button(
            t,
            format!("git-blame-{prefix}-{idx}"),
            &ic::EYE,
            "Git blame this file",
            18.0,
            false,
            false,
            move |s: &mut WatchmanState| s.git_open_blame_for_file(blame_path.clone()),
        ));
    }

    if is_staged {
        r = r.child(icon_button(
            t,
            format!("git-unstage-{idx}"),
            &ic::MINUS,
            "Unstage file",
            18.0,
            false,
            false,
            move |s: &mut WatchmanState| s.git_run_file_action(act_path.clone(), "unstage", false),
        ));
    } else {
        r = r
            .child(icon_button(
                t,
                format!("git-discard-{idx}"),
                &ic::UNDO2,
                if untracked { "Delete untracked file" } else { "Discard changes" },
                18.0,
                false,
                false,
                move |s: &mut WatchmanState| {
                    s.ws.confirm_discard_file = Some((disc_path.clone(), untracked));
                },
            ))
            .child(icon_button(
                t,
                format!("git-stage-{idx}"),
                &ic::PLUS,
                "Stage file",
                18.0,
                false,
                true,
                move |s: &mut WatchmanState| {
                    s.git_run_file_action(act_path.clone(), "stage", untracked)
                },
            ));
    }

    r
}
