//! Session Polish Widgets (`UsageLimitAccountPicker.tsx`, `useInterruptConfirm.tsx`,
//! `ReminderNotices.tsx`, `LinkSessionWorkItemDialog.tsx`, `TranscriptSelectionMenu.tsx`,
//! `ToolDiffPreview.tsx`, `turnCelebration.ts` 1:1 native GPU port).

#![forbid(unsafe_code)]

use rune::{Color, El, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_icon, glass_modal, glass_popover, icon_button,
    menu_divider, menu_item, neu_clock_button, toggle,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use crate::state::{ProvidersTab, SessionTurn, SettingsSection, WatchmanState};

/// Detects genuine unrecovered quota / rate-limit failures on a failed turn.
/// Previously matched any succeeded reply that merely mentioned `"quota"` or `"429"` in prose,
/// wrongly flashing a manual account-switch box even when auto-fallback already handled it.
/// Topic: fallback quota banner
pub fn is_quota_limit_turn(turn: &SessionTurn) -> bool {
    if turn.pending {
        return false;
    }
    let summary_low = turn.work_summary.to_ascii_lowercase();
    let md_low = turn.assistant_markdown.to_ascii_lowercase();
    // Only trigger when the turn actually failed (never on normal prose or auto-recovered turns).
    let is_turn_error = summary_low.contains("failed")
        || summary_low.contains("error")
        || md_low.starts_with("**request failed")
        || md_low.starts_with("**orchestrator lead error:")
        || md_low.contains(" error:**");
    if !is_turn_error {
        return false;
    }
    let hay = format!("{summary_low}\n{md_low}");
    if hay.contains("switched to") || hay.contains("auto-fallback succeeded") {
        return false;
    }
    hay.contains("rate limit")
        || hay.contains("quota")
        || hay.contains("(code 429)")
        || hay.contains("status 429")
        || hay.contains("usage limit")
        || hay.contains("resource_exhausted")
        || hay.contains("too many requests")
}

/// Inline `UsageLimitAccountPicker` fallback banner: shown ONLY when a turn actually failed
/// after automatic fallback exhausted every configured account/model, pairing the error with a
/// clear Solution line and 1-click account/provider management actions.
/// Topic: fallback quota banner
pub fn usage_limit_account_banner(
    s: &WatchmanState,
    turn: &SessionTurn,
    t: &WatchmanTheme,
) -> Option<El> {
    if !is_quota_limit_turn(turn) {
        return None;
    }
    let prov = if !turn.agent.trim().is_empty() {
        watchman_engine::normalize_provider_id(&turn.agent)
    } else {
        watchman_engine::normalize_provider_id(&s.selected_agent)
    };
    // Suppress the manual switch prompt whenever another healthy account already exists and
    // Watchman's automatic fallback engine is actively enabled to rotate without nagging the user.
    let active_acct = s
        .providers
        .snapshot
        .accounts
        .defaults
        .get(&prov)
        .map(String::as_str)
        .unwrap_or("default");
    let other_accounts: Vec<(String, String)> = s
        .providers
        .snapshot
        .accounts
        .accounts
        .get(&prov)
        .into_iter()
        .flatten()
        .filter(|a| a.id != active_acct)
        .take(3)
        .map(|a| {
            let lbl = if a.label.trim().is_empty() {
                a.id.clone()
            } else {
                a.label.clone()
            };
            (a.id.clone(), lbl)
        })
        .collect();

    let mut actions = row().shrink_by(0.0).center_y().gap(6.0);
    for (aid, label) in other_accounts {
        let p_sw = prov.clone();
        let a_sw = aid.clone();
        actions = actions.child(button(
            t,
            format!("turn-quota-sw-{}-{aid}", turn.id),
            format!("Retry on {label}"),
            ButtonKind::Primary,
            ButtonSize::Xs,
            Some(&ic::USERS),
            None,
            Some("Manually override active provider account and retry now"),
            move |st: &mut WatchmanState| {
                st.switch_account_and_resume_session(&p_sw, &a_sw);
            },
        ));
    }
    actions = actions.child(button(
        t,
        format!("turn-quota-add-{}", turn.id),
        "Manage accounts",
        ButtonKind::Secondary,
        ButtonSize::Xs,
        Some(&ic::PLUS),
        None,
        Some("Open Settings › Providers › Accounts"),
        |st: &mut WatchmanState| {
            st.providers.tab = ProvidersTab::Accounts;
            st.open_settings(SettingsSection::Providers);
        },
    ));

    let amber = Color::srgb_u8(245, 158, 11);
    Some(
        row()
            .key(format!("turn-quota-banner-{}", turn.id))
            .w_full()
            .min_w(0.0)
            .px(12.0)
            .py(8.0)
            .center_y()
            .justify_between()
            .gap(10.0)
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(amber.alpha(0.09))
            .border(t.hair, amber.alpha(0.35))
            .child(
                row()
                    .grow(1.0)
                    .min_w(0.0)
                    .shrink()
                    .gap(8.0)
                    .child(el().pt(2.0).shrink_by(0.0).child(glass_icon(t, &ic::ALERT_TRIANGLE, 14.0, amber)))
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .shrink()
                            .gap(2.0)
                            .child(
                                text(format!(
                                    "{} exhausted automatic fallback headroom.",
                                    watchman_engine::harness_title(&prov)
                                ))
                                .font(typo::small())
                                .color(t.content)
                                .selectable(true)
                                .wrap(),
                            )
                            .child(
                                text("Solution: Automatic fallback already checked sibling accounts/models. Pick another provider in the composer, wait for quota reset, or add an account in Settings › Providers.")
                                    .font(typo::badge())
                                    .color(t.content_muted)
                                    .selectable(true)
                                    .wrap(),
                            ),
                    ),
            )
            .child(actions),
    )
}

/// `TranscriptSelectionMenu` quick actions (`Quote` into composer + `Explain` visually)
/// on every turn footer right beside Copy / Save to Notes / Second Opinion.
pub fn turn_quote_and_explain_buttons(
    sess_idx: usize,
    turn_idx: usize,
    turn: &SessionTurn,
    t: &WatchmanTheme,
) -> El {
    row()
        .center_y()
        .gap(2.0)
        .child(icon_button(
            t,
            format!("turn-quote-{}", turn.id),
            &ic::MESSAGE_SQUARE,
            "Quote excerpt into composer",
            24.0,
            false,
            false,
            move |st: &mut WatchmanState| st.quote_turn_into_composer(sess_idx, turn_idx),
        ))
        .child(icon_button(
            t,
            format!("turn-explain-{}", turn.id),
            &ic::SPARKLES,
            "Explain this reply visually",
            24.0,
            false,
            false,
            move |st: &mut WatchmanState| st.explain_turn_action(sess_idx, turn_idx),
        ))
}

/// Subtle `turnCelebration` sparkle pill on settled turns that completed cleanly with edits.
pub fn turn_celebration_pill(turn: &SessionTurn, t: &WatchmanTheme) -> Option<El> {
    if turn.pending || turn.assistant_markdown.trim().is_empty() || is_quota_limit_turn(turn) {
        return None;
    }
    let edited = turn
        .phases
        .iter()
        .flat_map(|p| p.steps.iter())
        .any(|st| st.succeeded && matches!(st.verb.as_str(), "Edit" | "Write" | "Create" | "Patch"));
    if !edited {
        return None;
    }
    Some(
        row()
            .key(format!("turn-celeb-{}", turn.id))
            .px(6.0)
            .py(1.0)
            .gap(4.0)
            .center_y()
            .radius(watchman_theme::dim::RADIUS_BADGE)
            .fill(t.sage.alpha(0.14))
            .border(t.hair, t.sage.alpha(0.35))
            .child(glass_icon(t, &ic::SPARKLES, 10.0, t.sage))
            .child(text("Applied").font(typo::badge()).color(t.sage)),
    )
}

/// Inline color-coded `+` / `-` mini-diff preview inside expanded Edit/Patch tool steps (`ToolDiffPreview.tsx`).
pub fn inline_tool_diff_preview(detail: &str, t: &WatchmanTheme) -> Option<El> {
    let lines: Vec<&str> = detail.lines().collect();
    let looks_diff = lines.iter().any(|l| {
        l.starts_with("@@")
            || l.starts_with("+++ ")
            || l.starts_with("--- ")
            || (l.starts_with('+') && !l.starts_with("+++"))
            || (l.starts_with('-') && !l.starts_with("---"))
    });
    if !looks_diff {
        return None;
    }
    let mut rows = col()
        .w_full()
        .padding(8.0)
        .gap(1.0)
        .radius(6.0)
        .fill(t.content.alpha(0.03))
        .border(t.hair, t.stroke);
    for (i, ln) in lines.iter().take(28).enumerate() {
        let (bg, fg) = if ln.starts_with('+') && !ln.starts_with("+++") {
            (t.sage.alpha(0.14), t.sage)
        } else if ln.starts_with('-') && !ln.starts_with("---") {
            (t.danger.alpha(0.14), t.danger)
        } else if ln.starts_with("@@") {
            (t.accent.alpha(0.10), t.accent)
        } else {
            (Color::TRANSPARENT, t.content_muted)
        };
        rows = rows.child(
            el().key(format!("tdiff-{i}"))
                .w_full()
                .px(4.0)
                .fill(bg)
                .child(text((*ln).to_string()).font(typo::mono()).color(fg).truncate()),
        );
    }
    Some(rows)
}

/// Quick Session Reminder preset popover (`ReminderNotices.tsx` + `sessionReminderPresets.ts`):
/// sculpted neumorphic clock button, on/off toggle, live countdown, and Owner Notification wiring.
pub fn reminder_popover(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let active_rem = s.active_session_reminder();
    let armed = active_rem.is_some();
    let now_ms = watchman_engine::current_unix_ms();
    let active_due = active_rem
        .as_ref()
        .and_then(|r| r.due_iso.as_deref())
        .map(|d| WatchmanState::format_reminder_due_label(d, now_ms))
        .unwrap_or_default();
    let tip = if armed {
        format!("Session reminder ON ({active_due}) — notifies Watchman, OS & Owner Feed")
    } else {
        "Session reminder OFF — click to toggle on or pick a time".to_string()
    };
    let trigger = neu_clock_button(
        t,
        "comp-reminder-btn",
        armed,
        s.ws.reminder_menu_open,
        tip,
        |st: &mut WatchmanState| {
            let next = !st.ws.reminder_menu_open;
            st.close_popovers();
            st.ws.reminder_menu_open = next;
        },
    );
    let mut menu = col()
        .w_full()
        .padding(8.0)
        .gap(4.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .px(4.0)
                .py(2.0)
                .center_y()
                .justify_between()
                .gap(8.0)
                .child(
                    text("SESSION REMINDER")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(toggle(
                    t,
                    "rem-enabled-sw",
                    "Session reminder on/off",
                    armed,
                    |st: &mut WatchmanState, _| {
                        let enable = st.active_session_reminder().is_none();
                        st.toggle_session_reminder(enable);
                    },
                )),
        );
    if armed {
        menu = menu.child(
            row()
                .key("rem-active-status")
                .w_full()
                .px(6.0)
                .py(5.0)
                .center_y()
                .justify_between()
                .gap(6.0)
                .radius(6.0)
                .fill(t.sage.alpha(0.10))
                .border(t.hair, t.sage.alpha(0.32))
                .child(
                    text(if active_due.is_empty() {
                        "Active reminder".to_string()
                    } else {
                        format!("Active · {active_due}")
                    })
                    .font(typo::small())
                    .color(t.sage)
                    .min_w(0.0)
                    .truncate(),
                )
                .child(button(
                    t,
                    "rem-clear-active",
                    "Clear",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    None,
                    None,
                    Some("Turn off active session reminder"),
                    |st: &mut WatchmanState| st.clear_session_reminders(),
                )),
        );
    }
    menu = menu
        .child(menu_divider(t))
        .child(menu_item(
            t,
            "rem-5m",
            "In 5 minutes",
            None,
            Some(&ic::CLOCK),
            false,
            false,
            None,
            |st: &mut WatchmanState| st.schedule_session_reminder_mins(5, "in 5 min"),
        ))
        .child(menu_item(
            t,
            "rem-15m",
            "In 15 minutes",
            None,
            Some(&ic::CLOCK),
            false,
            false,
            None,
            |st: &mut WatchmanState| st.schedule_session_reminder_mins(15, "in 15 min"),
        ))
        .child(menu_item(
            t,
            "rem-1h",
            "In 1 hour",
            None,
            Some(&ic::CLOCK),
            false,
            false,
            None,
            |st: &mut WatchmanState| st.schedule_session_reminder_mins(60, "in 1 hour"),
        ))
        .child(menu_divider(t))
        .child(menu_item(
            t,
            "rem-tom",
            "Tomorrow morning",
            Some("16 hours"),
            Some(&ic::SUN),
            false,
            false,
            None,
            |st: &mut WatchmanState| st.schedule_session_reminder_mins(960, "tomorrow"),
        ))
        .child(
            text("Alerts Watchman, OS & Owner Notifications when due.")
                .font(typo::badge())
                .color(t.content_faint)
                .px(4.0)
                .pt(2.0)
                .wrap(),
        );

    glass_popover(
        "comp-reminder-pop",
        t,
        kit,
        overlays,
        s.ws.reminder_menu_open,
        Placement::TopEnd,
        256.0,
        trigger,
        menu,
        |st: &mut WatchmanState| st.ws.reminder_menu_open = false,
    )
}

/// Link-to-Ticket button + linked-issue badge in the composer top bar (`LinkSessionWorkItemDialog.tsx`).
pub fn link_work_item_trigger(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let linked = s
        .current_session()
        .and_then(|sess| s.ws.linked_work_items.get(&sess.id));
    if let Some((src, key, title)) = linked {
        row()
            .key("comp-linked-issue-pill")
            .role("button")
            .px(7.0)
            .py(2.0)
            .gap(4.0)
            .center_y()
            .radius(watchman_theme::dim::RADIUS_BADGE)
            .fill(t.accent.alpha(0.14))
            .border(t.hair, t.accent.alpha(0.4))
            .help(format!("{src}: {title} (click to change or unlink)"))
            .on_press(|st: &mut WatchmanState| {
                st.ws.link_issue_modal_open = true;
            })
            .child(glass_icon(t, &ic::LINK2, 11.0, t.accent))
            .child(text(key.clone()).font(typo::badge()).color(t.accent))
    } else {
        icon_button(
            t,
            "comp-link-issue-btn",
            &ic::LINK2,
            "Link session to a GitHub / Linear / Jira issue",
            24.0,
            s.ws.link_issue_modal_open,
            false,
            |st: &mut WatchmanState| {
                st.ws.link_issue_modal_open = true;
                if st.inbox_ext.items.is_empty() {
                    st.refresh_inbox_live();
                }
            },
        )
    }
}

/// Renders both `InterruptConfirm` modal and `LinkSessionWorkItemDialog` modal into `overlays`.
pub fn push_session_modals(s: &WatchmanState, t: &WatchmanTheme, overlays: &mut Vec<El>) {
    if s.ws.confirm_interrupt_open {
        overlays.push(glass_modal(
            "confirm-interrupt-modal",
            t,
            "Stop active run and workers?",
            Some("Subagents or orchestrated workers are currently running in this session."),
            420.0,
            text("Stopping now cancels the active CLI turn and pauses active workers. Partial edits stay in your working tree.")
                .font(typo::body())
                .color(t.content_secondary)
                .wrap(),
            Some(
                row()
                    .w_full()
                    .justify_end()
                    .gap(8.0)
                    .child(button(
                        t,
                        "interrupt-cancel-btn",
                        "Keep running",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.ws.confirm_interrupt_open = false,
                    ))
                    .child(button(
                        t,
                        "interrupt-confirm-btn",
                        "Stop now",
                        ButtonKind::Danger,
                        ButtonSize::Sm,
                        Some(&ic::STOP_SQUARE),
                        None,
                        None,
                        |st: &mut WatchmanState| {
                            st.ws.confirm_interrupt_open = false;
                            st.stop_active_session_turn();
                        },
                    )),
            ),
            |st: &mut WatchmanState| st.ws.confirm_interrupt_open = false,
        ));
    }

    if s.ws.link_issue_modal_open {
        let sess_id = s
            .current_session()
            .map(|x| x.id.clone())
            .unwrap_or_default();
        let current_link = s.ws.linked_work_items.get(&sess_id).cloned();
        let mut list = col().w_full().gap(6.0);
        if s.inbox_ext.items.is_empty() {
            list = list.child(
                text("No tracker work items loaded yet. Connect GitHub, Linear, Jira, GitLab, or Azure DevOps in Settings › Inbox.")
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
            );
        } else {
            for item in s.inbox_ext.items.iter().take(20) {
                let sid = sess_id.clone();
                let src = item.provider.clone();
                let key = if item.identifier.trim().is_empty() {
                    item.id.clone()
                } else {
                    item.identifier.clone()
                };
                let title = item.title.clone();
                let is_sel = current_link
                    .as_ref()
                    .is_some_and(|(_, k, _)| k == &item.id);
                list = list.child(
                    row()
                        .key(format!("link-wi-{}", item.id))
                        .role("button")
                        .w_full()
                        .px(10.0)
                        .py(7.0)
                        .gap(8.0)
                        .center_y()
                        .radius(dim::RADIUS_CHIP)
                        .fill(if is_sel {
                            t.accent.alpha(0.14)
                        } else {
                            t.content.alpha(0.03)
                        })
                        .border(t.hair, if is_sel { t.accent } else { t.stroke })
                        .hover(t.selection_subtle)
                        .on_press(move |st: &mut WatchmanState| {
                            if !sid.is_empty() {
                                st.ws.linked_work_items.insert(
                                    sid.clone(),
                                    (src.clone(), key.clone(), title.clone()),
                                );
                            }
                            st.ws.link_issue_modal_open = false;
                        })
                        .child(badge(t, item.provider.clone(), t.accent))
                        .child(
                            text(item.title.clone())
                                .font(typo::small())
                                .color(t.content)
                                .grow(1.0)
                                .min_w(0.0)
                                .truncate(),
                        ),
                );
            }
        }
        let sid_rm = sess_id.clone();
        overlays.push(glass_modal(
            "link-work-item-modal",
            t,
            "Link Session to Work Item",
            Some("Associate this session with a live GitHub, Linear, Jira, GitLab, or ADO ticket."),
            500.0,
            el().w_full()
                .max_h(320.0)
                .scroll(ScrollSpec::default())
                .child(list),
            Some(
                row()
                    .w_full()
                    .justify_between()
                    .child(
                        el().children(current_link.is_some().then(|| {
                            button(
                                t,
                                "link-wi-unlink",
                                "Unlink",
                                ButtonKind::Danger,
                                ButtonSize::Sm,
                                None,
                                None,
                                None,
                                move |st: &mut WatchmanState| {
                                    st.ws.linked_work_items.remove(&sid_rm);
                                    st.ws.link_issue_modal_open = false;
                                },
                            )
                        })),
                    )
                    .child(button(
                        t,
                        "link-wi-close",
                        "Close",
                        ButtonKind::Secondary,
                        ButtonSize::Sm,
                        None,
                        None,
                        None,
                        |st: &mut WatchmanState| st.ws.link_issue_modal_open = false,
                    )),
            ),
            |st: &mut WatchmanState| st.ws.link_issue_modal_open = false,
        ));
    }
}
