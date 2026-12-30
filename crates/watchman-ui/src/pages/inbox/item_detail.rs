//! 1:1 `InboxDetail` (`InboxView.tsx`) for a selected GitHub / Linear / Jira / GitLab /
//! Azure DevOps work item — clean metadata header, status mark, actions (`Work on it`,
//! `Open on <Provider>`, `Load Comments & Checks`, `View PR Diff`), CI check-runs with
//! one-click `Fix failing CI`, labels, PR branch refs, description body, and live comments.

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, ScrollSpec, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::InboxWorkItem;
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, glass_divider, glass_icon, glass_input,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub fn provider_icon(provider: &str) -> &'static Icon {
    match provider {
        "linear" => &ic::LINEAR_MARK,
        "jira" => &ic::JIRA_MARK,
        "gitlab" => &ic::GITLAB_MARK,
        "azuredevops" => &ic::ADO_MARK,
        "email" => &ic::MAIL,
        _ => &ic::GITHUB,
    }
}

pub fn provider_label(provider: &str) -> &'static str {
    match provider {
        "linear" => "Linear",
        "jira" => "Jira",
        "gitlab" => "GitLab",
        "azuredevops" => "Azure DevOps",
        "email" => "Email",
        _ => "GitHub",
    }
}

pub fn status_visual(item: &InboxWorkItem, t: &WatchmanTheme) -> (&'static Icon, Color, &'static str) {
    let st = item.state.trim().to_ascii_lowercase();
    let is_pr = item.kind == "pr";
    if item.draft {
        return (&ic::GIT_PULL_REQUEST_DRAFT, t.content_muted, "Draft");
    }
    if st == "merged" {
        return (&ic::GIT_MERGE, t.skill, "Merged");
    }
    if st == "closed" || st == "done" || st == "completed" {
        return (
            if is_pr {
                &ic::GIT_PULL_REQUEST_CLOSED
            } else {
                &ic::CIRCLE_X
            },
            t.danger,
            "Closed",
        );
    }
    (
        if is_pr {
            &ic::GIT_PULL_REQUEST
        } else {
            &ic::CIRCLE_DOT
        },
        t.sage,
        "Open",
    )
}

/// Renders an Inbox work item detail pane (PR/Issue metadata, actions, checks, and comments).
/// Topic: layout containment
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, item: &InboxWorkItem) -> El {
    let (st_icon, st_color, st_label) = status_visual(item, t);
    let p_icon = provider_icon(&item.provider);
    let p_name = provider_label(&item.provider);
    let open_label = if item.kind == "pr" {
        format!("Review on {p_name}")
    } else {
        format!("Open on {p_name}")
    };
    let open_url = item.url.clone();
    let work_item = item.clone();
    let load_item = item.clone();
    let diff_item = item.clone();
    let fix_ci_item = item.clone();
    let post_item = item.clone();

    let is_loaded = s.inbox_ext.detail_item_id.as_deref() == Some(item.id.as_str());
    let has_diff = is_loaded && s.inbox_ext.detail_pr_diff.is_some();
    let checks = if is_loaded {
        s.inbox_ext.detail_checks.as_slice()
    } else {
        &[]
    };
    let comments = if is_loaded {
        s.inbox_ext.detail_comments.as_slice()
    } else {
        &[]
    };
    let has_failing_checks = checks.iter().any(|c| {
        matches!(
            c.conclusion.to_ascii_lowercase().as_str(),
            "failure" | "timed_out" | "cancelled" | "action_required"
        )
    });

    let mut meta_row = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .center_y()
        .gap(8.0)
        .child(glass_icon(t, p_icon, 14.0, t.content_muted))
        .child(
            row()
                .center_y()
                .gap(4.0)
                .child(glass_icon(t, st_icon, 13.0, st_color))
                .child(text(st_label).font(typo::label()).color(st_color)),
        )
        .child(
            text(item.identifier.clone())
                .font(typo::mono())
                .color(t.content_secondary),
        );

    if !item.repo.is_empty() {
        meta_row = meta_row.child(
            text(item.repo.clone())
                .font(typo::small())
                .color(t.content_muted),
        );
    }
    if !item.author.is_empty() {
        meta_row = meta_row.child(
            text(format!("by @{}", item.author))
                .font(typo::small())
                .color(t.content_faint),
        );
    }
    if !item.head_ref.is_empty() && !item.base_ref.is_empty() {
        meta_row = meta_row.child(badge(
            t,
            format!("{} → {}", item.head_ref, item.base_ref),
            t.accent,
        ));
    }
    if !item.review_decision.is_empty() {
        meta_row = meta_row.child(badge(t, item.review_decision.clone(), t.skill));
    }

    let labels_row = (!item.labels.is_empty()).then(|| {
        row()
            .w_full()
            .min_w(0.0)
            .flex_wrap()
            .gap(6.0)
            .children(item.labels.iter().map(|lbl| badge(t, lbl.clone(), t.content_muted)))
    });

    let actions = row()
        .w_full()
        .min_w(0.0)
        .flex_wrap()
        .center_y()
        .gap(8.0)
        .child(button(
            t,
            "inbox-item-work-btn",
            "Work on it",
            ButtonKind::Primary,
            ButtonSize::Sm,
            Some(&ic::SPARKLES),
            None,
            Some("Start a Watchman session on this item"),
            move |st: &mut WatchmanState| st.start_session_from_inbox_item(&work_item),
        ))
        .child(button(
            t,
            "inbox-item-load-details-btn",
            if is_loaded && s.inbox_ext.detail_loading {
                "Loading…"
            } else if item.kind == "pr" {
                "Load Diff, Checks & Comments"
            } else {
                "Load Comments"
            },
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::REFRESH),
            None,
            None,
            move |st: &mut WatchmanState| st.load_inbox_item_details(&load_item),
        ))
        .children(has_diff.then(|| {
            button(
                t,
                "inbox-item-pr-diff-btn",
                "View PR Diff",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::GIT_COMPARE),
                None,
                Some("Open full unified PR diff in Workspace editor"),
                move |st: &mut WatchmanState| st.open_inbox_pr_diff(&diff_item),
            )
        }))
        .children(has_failing_checks.then(|| {
            button(
                t,
                "inbox-item-fix-ci-btn",
                "Fix Failing CI",
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::WRENCH),
                None,
                Some("Launch an agent session to repair failing CI checks"),
                move |st: &mut WatchmanState| st.repair_inbox_pr_checks(&fix_ci_item),
            )
        }))
        .children((!open_url.is_empty()).then(|| {
            button(
                t,
                "inbox-item-open-btn",
                open_label,
                ButtonKind::Secondary,
                ButtonSize::Sm,
                Some(&ic::EXTERNAL_LINK),
                None,
                None,
                move |_: &mut WatchmanState| {
                    let _ = watchman_engine::open_external_url(&open_url);
                },
            )
        }));

    let body_text = if item.body.trim().is_empty() {
        "No description provided.".to_string()
    } else {
        item.body.clone()
    };

    let checks_card = (!checks.is_empty()).then(|| {
        let mut list = col().w_full().min_w(0.0).padding(14.0).gap(6.0).child(
            text(format!("CI Checks ({})", checks.len()))
                .font(typo::label())
                .color(t.content),
        );
        for chk in checks {
            let concl = if chk.conclusion.is_empty() {
                chk.status.as_str()
            } else {
                chk.conclusion.as_str()
            };
            let color = match concl.to_ascii_lowercase().as_str() {
                "success" => t.sage,
                "failure" | "timed_out" | "cancelled" => t.danger,
                _ => t.accent,
            };
            list = list.child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(8.0)
                    .child(
                        text(chk.name.clone())
                            .font(typo::small())
                            .color(t.content_secondary)
                            .truncate(),
                    )
                    .child(badge(t, concl.to_string(), color)),
            );
        }
        glass_card(t, list)
    });

    let comments_section = {
        let mut card_col = col().w_full().min_w(0.0).padding(14.0).gap(10.0).child(
            text(format!("Comments ({})", comments.len()))
                .font(typo::label())
                .color(t.content),
        );
        if is_loaded
            && let Some(ref err) = s.inbox_ext.detail_error
        {
            card_col = card_col.child(
                text(err.clone())
                    .font(typo::small())
                    .color(t.danger)
                    .w_full()
                    .wrap(),
            );
        }
        for c in comments {
            card_col = card_col.child(
                col()
                    .w_full()
                    .min_w(0.0)
                    .gap(4.0)
                    .child(
                        row()
                            .w_full()
                            .center_y()
                            .justify_between()
                            .child(
                                text(format!("@{}", c.author))
                                    .font(typo::label())
                                    .color(t.content),
                            )
                            .child(
                                text(c.created_at.clone())
                                    .font(typo::small())
                                    .color(t.content_faint),
                            ),
                    )
                    .child(
                        text(c.body.clone())
                            .font(typo::body())
                            .color(t.content_secondary)
                            .w_full()
                            .wrap(),
                    ),
            );
        }
        card_col = card_col.child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(
                    el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "inbox-item-comment-in",
                        &s.inbox_ext.detail_comment_draft,
                        "Add a comment…",
                        None,
                        |st: &mut WatchmanState| &mut st.inbox_ext.detail_comment_draft,
                    )),
                )
                .child(button(
                    t,
                    "inbox-item-post-comment-btn",
                    "Comment",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::SEND),
                    None,
                    None,
                    move |st: &mut WatchmanState| st.post_inbox_item_comment(&post_item),
                )),
        );
        glass_card(t, card_col)
    };

    // Clip work-item detail scroll view horizontally so badges and links never overflow right.
    col()
        .key("inbox-work-item-detail")
        .grow(1.0)
        .min_w(0.0)
        .clip_x()
        .h_full()
        .scroll(ScrollSpec::default())
        .padding(24.0)
        .gap(14.0)
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .gap(6.0)
                .child(meta_row)
                .child(
                    text(item.title.clone())
                        .font(typo::page_title())
                        .color(t.content)
                        .w_full()
                        .wrap(),
                )
                .children(labels_row),
        )
        .child(actions)
        .child(glass_divider(t))
        .child(glass_card(
            t,
            col().w_full().min_w(0.0).padding(16.0).child(
                text(body_text)
                    .font(typo::body())
                    .color(if item.body.trim().is_empty() {
                        t.content_faint
                    } else {
                        t.content
                    })
                    .w_full()
                    .wrap(),
            ),
        ))
        .children(checks_card)
        .child(comments_section)
}

#[cfg(test)]
mod tests {
    /// Verifies Inbox work-item detail pane stays horizontally bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn inbox_item_detail_stays_within_narrow_viewport() {
        let mut s = crate::state::WatchmanState { page: crate::state::Page::Inbox, ..Default::default() };
        let item = watchman_engine::InboxWorkItem {
            id: "gh-1".into(),
            provider: "github".into(),
            kind: "pr".into(),
            identifier: "#42".into(),
            title: "Fix right-side layout clipping across pages".into(),
            ..Default::default()
        };
        s.inbox_ext.selected_item_id = Some(item.id.clone());
        s.inbox_ext.items.push(item);
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("inbox-work-item-detail").expect("item detail laid out");
        assert!(x > 0.0 && x < 820.0, "inbox item detail overflowed right: {x}");
    }
}
