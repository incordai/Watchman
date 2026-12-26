//! Persistent Notifications Center Drawer (`DecisionCard.tsx` + `NotificationMuteControl.tsx` port):
//! Unified live SSE `OwnerCard` approvals (Approve/Deny/Open Session across Orchestrator, Risk Guard,
//! Proxy, Questions, Email Drafts), mute & quiet hours (22:00–08:00), and clickable notification history.

#![forbid(unsafe_code)]

use std::collections::HashSet;

use rune::{El, col, row, text};
use watchman_engine::{owner_card_kind, owner_card_short_clock, project_short_label};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, glass_modal, settings_group, settings_row,
    toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::{Page, WatchmanState};

pub fn overlay(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let quiet_on = s.inbox_ext.notify_prefs.quiet_hours_start.is_some();
    let now = s.notices_ui.now_unix_secs;
    let timed_mute_mins = s
        .inbox_ext
        .notify_prefs
        .muted_until_unix
        .filter(|&u| u > now)
        .map(|u| ((u - now + 59) / 60).max(1));
    let timed_mute_desc = match timed_mute_mins {
        Some(m) => format!("Temporarily muted for ~{m}m. Pick a duration or unmute."),
        None => "Pause desktop alerts temporarily without turning off history.".to_string(),
    };
    let timed_mute_btns = if timed_mute_mins.is_some() {
        row().gap(5.0).child(button(
            t,
            "notif-unmute-btn",
            "Unmute",
            ButtonKind::Primary,
            ButtonSize::Xs,
            None,
            None,
            None,
            |st: &mut WatchmanState| st.mute_notifications_for(0, "Notifications unmuted"),
        ))
    } else {
        row()
            .gap(5.0)
            .child(button(
                t,
                "notif-mute-30m",
                "30m",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                None,
                |st: &mut WatchmanState| {
                    st.mute_notifications_for(30 * 60, "Notifications muted for 30 minutes")
                },
            ))
            .child(button(
                t,
                "notif-mute-1h",
                "1h",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                None,
                |st: &mut WatchmanState| {
                    st.mute_notifications_for(60 * 60, "Notifications muted for 1 hour")
                },
            ))
            .child(button(
                t,
                "notif-mute-8h",
                "8h",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                None,
                |st: &mut WatchmanState| {
                    st.mute_notifications_for(8 * 3600, "Notifications muted for 8 hours")
                },
            ))
    };

    let controls = settings_group(
        t,
        Some("Delivery & Quiet Hours"),
        vec![
            settings_row(
                t,
                "Mute desktop alerts",
                Some("Silence OS notifications while keeping the history feed live."),
                toggle(
                    t,
                    "notif-mute-sw",
                    "Mute",
                    !s.inbox_ext.notify_prefs.enabled,
                    |st: &mut WatchmanState, _| st.toggle_notifications_mute(),
                ),
            ),
            settings_row(
                t,
                "Snooze notifications",
                Some(timed_mute_desc.as_str()),
                timed_mute_btns,
            ),
            settings_row(
                t,
                "Quiet hours (22:00 – 08:00)",
                Some("Automatically hold overnight OS notifications."),
                toggle(
                    t,
                    "notif-quiet-sw",
                    "Quiet hours",
                    quiet_on,
                    |st: &mut WatchmanState, _| st.toggle_quiet_hours(),
                ),
            ),
        ],
    );

    let active_cards = s.active_owner_cards();
    let mut seen_tokens: HashSet<String> = HashSet::new();
    let mut decision_rows: Vec<El> = Vec::new();

    for card in &active_cards {
        seen_tokens.insert(card.token.clone());
        let tok_ok = card.token.clone();
        let tok_no = card.token.clone();
        let jump_sid = card.session_id.clone();
        let jump_proj = if !card.cwd.trim().is_empty() {
            card.cwd.clone()
        } else {
            card.project.clone()
        };
        let kind_lbl = owner_card_kind(&card.source);
        let title_line = match owner_card_short_clock(card, now) {
            Some(clk) => format!("{kind_lbl} · {} ({clk})", card.title),
            None => format!("{kind_lbl} · {}", card.title),
        };
        let proj_lbl = project_short_label(&card.project);
        let desc = if !card.detail.trim().is_empty() {
            format!("{proj_lbl} — {}", card.detail.trim())
        } else {
            proj_lbl
        };
        let mut actions = row().gap(6.0);
        if !jump_sid.trim().is_empty() || !jump_proj.trim().is_empty() {
            actions = actions.child(button(
                t,
                format!("notif-card-open-{}", card.token),
                "Open",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| {
                    st.inbox_ext.notifications_drawer_open = false;
                    if !jump_sid.trim().is_empty()
                        && let Some(idx) = st.sessions.iter().position(|x| x.id == jump_sid)
                    {
                        st.active_session = idx;
                    } else if !jump_proj.trim().is_empty()
                        && let Some(pidx) = st.engine.projects.iter().position(|p| {
                            p.path.eq_ignore_ascii_case(&jump_proj)
                                || p.name.eq_ignore_ascii_case(&jump_proj)
                        })
                    {
                        st.select_project(pidx);
                    }
                    st.navigate(Page::Workspace);
                },
            ));
        }
        actions = actions
            .child(button(
                t,
                format!("notif-card-ok-{}", card.token),
                "Approve",
                ButtonKind::Primary,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| {
                    st.decide_floating_card_action(tok_ok.clone(), "approve", String::new(), String::new());
                },
            ))
            .child(button(
                t,
                format!("notif-card-no-{}", card.token),
                "Deny",
                ButtonKind::Danger,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| {
                    st.decide_floating_card_action(tok_no.clone(), "dismiss", String::new(), String::new());
                },
            ));
        decision_rows.push(settings_row(
            t,
            title_line,
            (!desc.trim().is_empty()).then_some(desc.as_str()),
            actions,
        ));
    }

    for a in &s.mem.dashboard.guard.pending_approvals {
        if seen_tokens.contains(&a.id) {
            continue;
        }
        let id_ok = a.id.clone();
        let id_no = a.id.clone();
        let cwd_jump = a.cwd.clone();
        let mut actions = row().gap(6.0);
        if !cwd_jump.trim().is_empty() {
            actions = actions.child(button(
                t,
                format!("notif-dec-open-{}", a.id),
                "Open",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| {
                    st.inbox_ext.notifications_drawer_open = false;
                    if let Some(pidx) = st
                        .engine
                        .projects
                        .iter()
                        .position(|p| p.path.eq_ignore_ascii_case(&cwd_jump))
                    {
                        st.select_project(pidx);
                    }
                    st.navigate(Page::Workspace);
                },
            ));
        }
        actions = actions
            .child(button(
                t,
                format!("notif-dec-ok-{}", a.id),
                "Approve",
                ButtonKind::Primary,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| {
                    st.decide_guard_approval(id_ok.clone(), "approve");
                },
            ))
            .child(button(
                t,
                format!("notif-dec-no-{}", a.id),
                "Deny",
                ButtonKind::Danger,
                ButtonSize::Xs,
                None,
                None,
                None,
                move |st: &mut WatchmanState| {
                    st.decide_guard_approval(id_no.clone(), "deny");
                },
            ));
        decision_rows.push(settings_row(
            t,
            format!("{} · {}", a.tool, a.summary),
            (!a.cwd.is_empty()).then_some(a.cwd.as_str()),
            actions,
        ));
    }

    let decisions = (!decision_rows.is_empty()).then(|| {
        settings_group(
            t,
            Some("Pending Confirmations & Approvals (SSE Decision Cards)"),
            decision_rows,
        )
    });

    let history_el = if s.inbox_ext.notification_history.is_empty() {
        glass_card(
            t,
            col().w_full().padding(14.0).child(
                text("No recent notifications recorded in this session.")
                    .font(typo::small())
                    .color(t.content_muted),
            ),
        )
    } else {
        settings_group(
            t,
            Some("Recent Activity Feed"),
            s.inbox_ext
                .notification_history
                .iter()
                .take(20)
                .map(|item| {
                    settings_row(
                        t,
                        item.title.clone(),
                        (!item.detail.is_empty()).then_some(item.detail.as_str()),
                        badge(
                            t,
                            item.source.clone(),
                            if item.unread { t.accent } else { t.content_muted },
                        ),
                    )
                })
                .collect(),
        )
    };

    let now_ms = watchman_engine::current_unix_ms();
    let reminders = &s.host.reminders;
    let reminders_el = (!reminders.is_empty()).then(|| {
        settings_group(
            t,
            Some("Scheduled Reminders"),
            reminders
                .iter()
                .take(8)
                .map(|rem| {
                    let id_done = rem.id.clone();
                    let id_del = rem.id.clone();
                    let title = if rem.completed {
                        format!("✓ {}", rem.title)
                    } else {
                        rem.title.clone()
                    };
                    let due_fmt = rem
                        .due_iso
                        .as_deref()
                        .map(|d| WatchmanState::format_reminder_due_label(d, now_ms))
                        .unwrap_or_default();
                    settings_row(
                        t,
                        title,
                        (!due_fmt.is_empty()).then_some(due_fmt.as_str()),
                        row()
                            .gap(6.0)
                            .child(button(
                                t,
                                format!("notif-rem-done-{}", rem.id),
                                if rem.completed { "Undo" } else { "Done" },
                                ButtonKind::Secondary,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| st.toggle_reminder_completed(&id_done),
                            ))
                            .child(button(
                                t,
                                format!("notif-rem-del-{}", rem.id),
                                "Clear",
                                ButtonKind::Danger,
                                ButtonSize::Xs,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| st.delete_reminder_item(&id_del),
                            )),
                    )
                })
                .collect(),
        )
    });

    glass_modal(
        "notifications-drawer",
        t,
        "Notifications Center",
        Some("Live SSE approvals, confirmation cards, quiet hours, reminders, and workspace alerts."),
        580.0,
        col()
            .w_full()
            .gap(12.0)
            .child(controls)
            .children(decisions)
            .children(reminders_el)
            .child(history_el),
        Some(
            row()
                .w_full()
                .justify_end()
                .gap(8.0)
                .child(button(
                    t,
                    "notif-mark-read",
                    "Mark all read",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::CHECK),
                    None,
                    None,
                    |st: &mut WatchmanState| st.mark_all_notifications_read(),
                ))
                .child(button(
                    t,
                    "notif-close-btn",
                    "Close",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |st: &mut WatchmanState| st.inbox_ext.notifications_drawer_open = false,
                )),
        ),
        |st: &mut WatchmanState| st.inbox_ext.notifications_drawer_open = false,
    )
}
