//! Inbox › Email sidebar list, rich HTML/Plain email detail pane, and `EmailComposePane`
//! (`InboxEmailMailbox.tsx` 1:1 port — including the `From` box/selector, attachment link,
//! booking link checkbox, Save as Draft & Send Now, and Approve/Discard draft actions).

#![forbid(unsafe_code)]

use rune::{Color, El, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{EmailSummary, parse_email_document};
use watchman_icons as ic;
// Import dropdown and segmented controls for Inbox Compose/Reply separated email template picker.
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, badge, button, dropdown, glass_card, glass_divider,
    glass_icon, glass_input, glass_popover, glass_textarea, icon_button, menu_item, neu_outset,
    neu_raised, segment_button, segmented_tray, status_dot,
};
use watchman_theme::{WatchmanTheme, dim, typo};

use super::email_html;
use crate::state::inbox_ext::{available_from_addresses, folder_matches};
use crate::state::{InboxScope, Page, WatchmanState};

fn provider_tint(provider: &str, t: &WatchmanTheme) -> Color {
    match provider.to_ascii_lowercase().as_str() {
        "resend" => t.sage,
        "gmail" => t.danger,
        _ => t.accent,
    }
}

pub fn email_matches_filters(s: &WatchmanState, e: &EmailSummary) -> bool {
    if s.inbox_scope == InboxScope::Email && !folder_matches(&e.folder, s.inbox_folder) {
        return false;
    }
    if s.inbox_ext.unread_only && !e.unread {
        return false;
    }
    if let Some(ref acct) = s.inbox_ext.email_account_filter {
        let mut parts = acct.splitn(2, ':');
        let p = parts.next().unwrap_or("").to_ascii_lowercase();
        let a = parts.next().unwrap_or("").to_ascii_lowercase();
        let matches_p = !p.is_empty() && e.provider.to_ascii_lowercase() == p;
        let matches_a = !a.is_empty()
            && (e.account.to_ascii_lowercase().contains(&a)
                || e.from.to_ascii_lowercase().contains(&a)
                || e.to.to_ascii_lowercase().contains(&a));
        if !matches_p && !matches_a {
            return false;
        }
    }
    let q = s.inbox_ext.search_input.text.trim().to_ascii_lowercase();
    if !q.is_empty() {
        let hay = format!("{} {} {} {}", e.subject, e.from, e.to, e.preview).to_ascii_lowercase();
        if !hay.contains(&q) {
            return false;
        }
    }
    true
}

pub fn email_sidebar_row(s: &WatchmanState, t: &WatchmanTheme, idx: usize, email: &EmailSummary) -> El {
    let selected = s.inbox_ext.selected_email_id.as_deref() == Some(email.id.as_str())
        && !s.inbox_ext.compose_open;
    let eid = email.id.clone();
    let is_incoming = email.folder == "incoming";
    let party = if is_incoming {
        if email.from.is_empty() {
            email.account.as_str()
        } else {
            email.from.as_str()
        }
    } else {
        email.to.as_str()
    };
    let prov = if email.provider.is_empty() {
        "email"
    } else {
        email.provider.as_str()
    };

    let card = col()
        .key(format!("email-{idx}"))
        .role("button")
        .label(email.subject.clone())
        .w_full()
        .min_w(0.0)
        .padding(10.0)
        .gap(4.0)
        .hover(t.selection_subtle)
        .on_press(move |st: &mut WatchmanState| st.select_inbox_email(eid.clone()))
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(6.0)
                .child(
                    row()
                        .center_y()
                        .gap(5.0)
                        .child(glass_icon(t, &ic::MAIL, 12.0, t.content_muted))
                        .child(badge(t, prov.to_ascii_uppercase(), provider_tint(prov, t)))
                        .children(email.unread.then(|| status_dot(t.accent, 6.0, None))),
                )
                .child(
                    text(email.timestamp.clone())
                        .font(typo::small())
                        .color(t.content_faint),
                ),
        )
        .child(
            text(email.subject.clone())
                .font(typo::body_medium())
                .color(t.content)
                .truncate(),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .justify_between()
                .gap(4.0)
                .child(
                    text(format!(
                        "{}{}",
                        if is_incoming { "From: " } else { "To: " },
                        s.maybe_mask(party)
                    ))
                    .font(typo::small())
                    .color(t.content_muted)
                    .truncate(),
                )
                .children((!email.status.is_empty()).then(|| {
                    badge(t, email.status.clone(), t.content_muted)
                })),
        )
        .children((!email.preview.trim().is_empty()).then(|| {
            text(email.preview.clone())
                .font(typo::small())
                .color(t.content_faint)
                .truncate()
        }));
    if selected {
        neu_raised(card, t, 10.0)
    } else {
        neu_outset(card, t, 10.0)
    }
}

/// Compact separated Investor vs. User email template picker mounted inside both Inbox Compose
/// and Inline Reply composers so manual replies reuse the exact same templates as Uma.
/// Topic: uma email templates
fn inbox_template_picker_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
    for_reply: bool,
) -> El {
    let pool = if s.inbox_ext.compose_tpl_pool == "investors" {
        "investors"
    } else {
        "users_customers"
    };
    let tpls: Vec<DropdownOption> = s
        .dna
        .email_templates
        .iter()
        .filter(|tpl| tpl.pool == pool)
        .map(|tpl| DropdownOption::simple(tpl.id.clone(), tpl.label.clone()))
        .collect();
    let dd_open = if for_reply {
        s.inbox_ext.reply_tpl_dd_open
    } else {
        s.inbox_ext.compose_tpl_dd_open
    };
    let dd_key = if for_reply {
        "inbox-reply-tpl-dd"
    } else {
        "inbox-compose-tpl-dd"
    };
    let pfx = if for_reply { "reply" } else { "compose" };
    let trigger_lbl = if tpls.is_empty() {
        "Loading templates…"
    } else {
        "Insert Template"
    };
    let tpl_dd = dropdown(
        dd_key,
        t,
        kit,
        overlays,
        dd_open,
        Placement::BottomStart,
        280.0,
        Some(if pool == "investors" {
            "Investor / VC Templates"
        } else {
            "User / Customer Templates"
        }),
        trigger_lbl,
        Some(&ic::FILE_TEXT),
        false,
        Some("Insert a pool-separated email template into this message"),
        &tpls,
        "",
        None,
        move |st: &mut WatchmanState| {
            if st.dna.email_templates.is_empty() {
                st.refresh_uma_email_and_rules_action();
            }
            if for_reply {
                st.inbox_ext.reply_tpl_dd_open = !st.inbox_ext.reply_tpl_dd_open;
            } else {
                st.inbox_ext.compose_tpl_dd_open = !st.inbox_ext.compose_tpl_dd_open;
            }
        },
        move |st: &mut WatchmanState| {
            if for_reply {
                st.inbox_ext.reply_tpl_dd_open = false;
            } else {
                st.inbox_ext.compose_tpl_dd_open = false;
            }
        },
        move |st: &mut WatchmanState, id| st.apply_inbox_email_template_action(id, for_reply),
    );
    row()
        .w_full()
        .min_w(0.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .child(segmented_tray(
            t,
            vec![
                segment_button(
                    t,
                    format!("inbox-{pfx}-tpl-users"),
                    "Users",
                    pool != "investors",
                    |st: &mut WatchmanState, _| {
                        st.inbox_ext.compose_tpl_pool = "users_customers".into();
                    },
                ),
                segment_button(
                    t,
                    format!("inbox-{pfx}-tpl-investors"),
                    "Investors",
                    pool == "investors",
                    |st: &mut WatchmanState, _| {
                        st.inbox_ext.compose_tpl_pool = "investors".into();
                    },
                ),
            ],
        ))
        .child(tpl_dd)
}

/// Renders the Inbox Email detail pane with rich HTML/Plain rendering, right-edge clipping guard,
/// and inline Reply / Forward composer with separated email template selection.
/// Topic: inbox email rendering
pub fn email_detail_view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    email: &EmailSummary,
    overlays: &mut Vec<El>,
) -> El {
    let doc = parse_email_document(&email.body_html, &email.body_text, &email.preview);
    let prov = if email.provider.is_empty() {
        "email"
    } else {
        email.provider.as_str()
    };
    let is_draft = email.folder == "drafts" || email.folder == "draft";
    let card_id = email.card_id;
    let reply_to = email.from.clone();
    let reply_subj = if email.subject.to_ascii_lowercase().starts_with("re:") {
        email.subject.clone()
    } else {
        format!("Re: {}", email.subject)
    };

    let mut header_actions = row().center_y().gap(4.0);
    if doc.is_html {
        header_actions = header_actions.child(button(
            t,
            "email-html-toggle",
            if s.inbox_ext.email_plain_mode {
                "HTML"
            } else {
                "Plain"
            },
            ButtonKind::Secondary,
            ButtonSize::Xs,
            Some(&ic::FILE_TEXT),
            None,
            Some("Switch between rendered HTML and plain text view"),
            |st: &mut WatchmanState| st.inbox_ext.email_plain_mode = !st.inbox_ext.email_plain_mode,
        ));
    }

    if is_draft
        && let Some(cid) = card_id
    {
        header_actions = header_actions
            .child(icon_button(
                t,
                "email-draft-approve",
                &ic::CHECK,
                "Approve and send email",
                28.0,
                true,
                false,
                move |st: &mut WatchmanState| st.decide_email_draft(cid, "approve"),
            ))
            .child(icon_button(
                t,
                "email-draft-reject",
                &ic::TRASH2,
                "Discard draft",
                28.0,
                false,
                false,
                move |st: &mut WatchmanState| st.decide_email_draft(cid, "reject"),
            ));
    } else if !reply_to.is_empty() {
        header_actions = header_actions.child(icon_button(
            t,
            "email-draft-reply-btn",
            &ic::PEN_LINE,
            "Draft reply in composer",
            28.0,
            false,
            false,
            move |st: &mut WatchmanState| {
                st.open_email_compose(reply_to.clone(), reply_subj.clone(), String::new());
            },
        ));
    }

    let reply_box = s.inbox_ext.reply_open.then(|| {
        glass_card(
            t,
            col()
                .key("inbox-reply-composer")
                .w_full()
                .padding(14.0)
                .gap(8.0)
                .child(
                    text(if s.inbox_ext.reply_mode == "forward" {
                        "Forward Message"
                    } else {
                        "Inline Reply"
                    })
                    .font(typo::label())
                    .color(t.content),
                )
                .child(glass_input(
                    t,
                    kit,
                    "reply-to-input",
                    &s.host.mail_to_input,
                    "Recipient email",
                    None,
                    |st: &mut WatchmanState| &mut st.host.mail_to_input,
                ))
                // Offer the same separated Investor vs. User email templates in Inline Reply.
                .child(inbox_template_picker_row(s, t, kit, overlays, true))
                .child(glass_textarea(
                    kit,
                    &s.inbox_ext.reply_body,
                    "Type your reply…",
                    4,
                    12,
                    |st: &mut WatchmanState| &mut st.inbox_ext.reply_body,
                    |_, _, _| false,
                ))
                .child(
                    row()
                        .w_full()
                        .justify_end()
                        .gap(8.0)
                        .child(button(
                            t,
                            "reply-cancel-btn",
                            "Cancel",
                            ButtonKind::Secondary,
                            ButtonSize::Sm,
                            None,
                            None,
                            None,
                            |st: &mut WatchmanState| st.inbox_ext.reply_open = false,
                        ))
                        .child(button(
                            t,
                            "reply-send-btn",
                            "Send",
                            ButtonKind::Primary,
                            ButtonSize::Sm,
                            Some(&ic::SEND),
                            None,
                            None,
                            |st: &mut WatchmanState| st.send_inline_email_reply(),
                        )),
                ),
        )
    });

    let body_section = if s.inbox_ext.email_body_loading {
        glass_card(
            t,
            row()
                .w_full()
                .padding(16.0)
                .center_y()
                .gap(8.0)
                .child(glass_icon(t, &ic::LOADER_CIRCLE, 14.0, t.content_muted))
                .child(
                    text("Loading full email…")
                        .font(typo::small())
                        .color(t.content_muted),
                ),
        )
    } else {
        glass_card(
            t,
            col()
                .w_full()
                .min_w(0.0)
                .clip_rounded(dim::RADIUS_CARD)
                .padding(18.0)
                .child(email_html::render_document(
                    &doc,
                    t,
                    s.inbox_ext.email_plain_mode,
                )),
        )
    };

    // Clip email detail scroll view horizontally so wide headers/cards never overflow right.
    col()
        .key("inbox-detail")
        .grow(1.0)
        .min_w(0.0)
        .clip_x()
        .h_full()
        .scroll(ScrollSpec::default())
        .padding(24.0)
        .gap(14.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .justify_between()
                .gap(12.0)
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(6.0)
                        .child(
                            text(email.subject.clone())
                                .font(typo::page_title())
                                .color(t.content)
                                .w_full()
                                .wrap(),
                        )
                        .child(
                            row()
                                .w_full()
                                .min_w(0.0)
                                .flex_wrap()
                                .center_y()
                                .gap(8.0)
                                .child(badge(
                                    t,
                                    prov.to_ascii_uppercase(),
                                    provider_tint(prov, t),
                                ))
                                .children(doc.is_html.then(|| badge(t, "HTML", t.accent)))
                                .child(
                                    text(format!("From {}", s.maybe_mask(&email.from)))
                                        .font(typo::small())
                                        .color(t.content_secondary),
                                )
                                .child(
                                    text(format!("→ To {}", s.maybe_mask(&email.to)))
                                        .font(typo::small())
                                        .color(t.content_muted),
                                )
                                .children((!email.timestamp.is_empty()).then(|| {
                                    text(format!("· {}", email.timestamp))
                                        .font(typo::small())
                                        .color(t.content_faint)
                                })),
                        ),
                )
                .child(header_actions),
        )
        .child(glass_divider(t))
        .child(body_section)
        .child(
            row()
                .gap(8.0)
                .child(button(
                    t,
                    "email-inline-reply",
                    "Reply",
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::SEND),
                    None,
                    None,
                    |st: &mut WatchmanState| st.start_email_reply("reply"),
                ))
                .child(button(
                    t,
                    "email-inline-forward",
                    "Forward",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::MAIL),
                    None,
                    None,
                    |st: &mut WatchmanState| st.start_email_reply("forward"),
                ))
                .child(button(
                    t,
                    "email-draft-reply",
                    "Draft with Assistant",
                    ButtonKind::Secondary,
                    ButtonSize::Sm,
                    Some(&ic::SPARKLES),
                    None,
                    Some("Open assistant to draft a reply"),
                    |st: &mut WatchmanState| st.navigate(Page::Chat),
                )),
        )
        .children(reply_box)
}

/// Exact 1:1 `EmailComposePane` from `InboxEmailMailbox.tsx`:
/// - `To` + `From` box (dropdown when multiple connected addresses exist, editable input otherwise)
/// - `Subject`, `Message`, Attachment link input, `Attach free slots & booking link` toggle
/// - `Save as Draft` (`send_now: false`) + `Send Now` (`send_now: true`) + `×` Close button
///
/// Topic: uma email templates
pub fn email_compose_pane(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let from_addrs = available_from_addresses(s);
    let from_field = if from_addrs.len() > 1 {
        let current_from = if s.inbox_ext.compose_from.text.trim().is_empty() {
            from_addrs[0].clone()
        } else {
            s.inbox_ext.compose_from.text.clone()
        };
        let trigger = row()
            .key("mail-from")
            .role("button")
            .label(current_from.clone())
            .w_full()
            .h(34.0)
            .px(10.0)
            .center_y()
            .justify_between()
            .gap(6.0)
            .radius(dim::RADIUS_CHIP)
            .clip_rounded(dim::RADIUS_CHIP)
            .fill(t.content.alpha(0.04))
            .border(t.hair, t.stroke_strong)
            .hover(t.selection_subtle)
            .on_press(|st: &mut WatchmanState| {
                st.inbox_ext.compose_from_dd_open = !st.inbox_ext.compose_from_dd_open;
            })
            .child(
                text(s.maybe_mask(&current_from))
                    .font(typo::small())
                    .color(t.content)
                    .truncate(),
            )
            .child(glass_icon(t, &ic::CHEVRON_DOWN, 12.0, t.content_muted));

        let mut list = col().w_full().padding(4.0).gap(2.0);
        for (idx, addr) in from_addrs.iter().enumerate() {
            let pick = addr.clone();
            let active = current_from.eq_ignore_ascii_case(addr);
            list = list.child(menu_item(
                t,
                format!("mail-from-opt-{idx}"),
                s.maybe_mask(addr),
                None,
                Some(&ic::MAIL),
                active,
                false,
                None,
                move |st: &mut WatchmanState| {
                    st.inbox_ext.compose_from = rune::TextEdit::new(&pick);
                    st.inbox_ext.compose_from_dd_open = false;
                },
            ));
        }

        glass_popover(
            "mail-from-pop",
            t,
            kit,
            overlays,
            s.inbox_ext.compose_from_dd_open,
            Placement::BottomStart,
            240.0,
            trigger,
            list,
            |st: &mut WatchmanState| st.inbox_ext.compose_from_dd_open = false,
        )
    } else {
        glass_input(
            t,
            kit,
            "mail-from",
            &s.inbox_ext.compose_from,
            from_addrs
                .first()
                .map(String::as_str)
                .unwrap_or("you@yourdomain.com"),
            Some(&ic::MAIL),
            |st: &mut WatchmanState| &mut st.inbox_ext.compose_from,
        )
    };

    // Clip email compose scroll view horizontally so template pickers never overflow right.
    col()
        .key("inbox-compose-pane")
        .grow(1.0)
        .min_w(0.0)
        .clip_x()
        .h_full()
        .scroll(ScrollSpec::default())
        .padding(24.0)
        .gap(12.0)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(
                    text("Compose / Draft Email")
                        .font(typo::page_title())
                        .color(t.content),
                )
                .child(icon_button(
                    t,
                    "inbox-compose-close",
                    &ic::CLOSE,
                    "Close composer",
                    26.0,
                    false,
                    false,
                    |st: &mut WatchmanState| st.close_email_compose(),
                )),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(10.0)
                .child(
                    col()
                        .grow(2.0)
                        .min_w(0.0)
                        .gap(4.0)
                        .child(text("To").font(typo::small()).color(t.content_muted))
                        .child(glass_input(
                            t,
                            kit,
                            "mail-to",
                            &s.host.mail_to_input,
                            "founder@example.com",
                            None,
                            |st: &mut WatchmanState| &mut st.host.mail_to_input,
                        )),
                )
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(4.0)
                        .child(text("From").font(typo::small()).color(t.content_muted))
                        .child(from_field),
                ),
        )
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .gap(4.0)
                .child(text("Subject").font(typo::small()).color(t.content_muted))
                .child(glass_input(
                    t,
                    kit,
                    "mail-subject",
                    &s.host.mail_subject_input,
                    "Subject",
                    None,
                    |st: &mut WatchmanState| &mut st.host.mail_subject_input,
                )),
        )
        // Offer the exact same separated Investor vs. User email templates in New Email Compose.
        .child(inbox_template_picker_row(s, t, kit, overlays, false))
        .child(
            col()
                .w_full()
                .min_w(0.0)
                .gap(4.0)
                .child(text("Message").font(typo::small()).color(t.content_muted))
                .child(glass_card(
                    t,
                    col().w_full().padding(12.0).child(glass_textarea(
                        kit,
                        &s.host.mail_body_input,
                        "Write your email or reply…",
                        7,
                        18,
                        |st: &mut WatchmanState| &mut st.host.mail_body_input,
                        |_, _, _| false,
                    )),
                )),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .center_y()
                .gap(10.0)
                .child(el().grow(1.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "mail-attachment-url",
                    &s.inbox_ext.compose_attachment_url,
                    "Attach post link, demo video URL, or doc link (optional)",
                    Some(&ic::LINK2),
                    |st: &mut WatchmanState| &mut st.inbox_ext.compose_attachment_url,
                )))
                .child(button(
                    t,
                    "mail-booking-toggle",
                    "Attach free slots & booking link",
                    if s.inbox_ext.compose_include_booking {
                        ButtonKind::ActiveAccent
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Sm,
                    Some(&ic::CALENDAR),
                    None,
                    None,
                    |st: &mut WatchmanState| {
                        st.inbox_ext.compose_include_booking =
                            !st.inbox_ext.compose_include_booking;
                    },
                )),
        )
        .child(
            row()
                .w_full()
                .justify_end()
                .gap(8.0)
                .child(button(
                    t,
                    "mail-save-draft-btn",
                    "Save as Draft",
                    ButtonKind::Secondary,
                    ButtonSize::Md,
                    None,
                    None,
                    Some("Save to Drafts for approval"),
                    |st: &mut WatchmanState| st.submit_email_compose(false),
                ))
                .child(button(
                    t,
                    "mail-send-btn",
                    if s.host.mail_sending { "Sending…" } else { "Send Now" },
                    ButtonKind::Primary,
                    ButtonSize::Md,
                    Some(&ic::SEND),
                    None,
                    Some("Deliver via connected mail route"),
                    |st: &mut WatchmanState| st.submit_email_compose(true),
                )),
        )
}

#[cfg(test)]
mod tests {
    /// Verifies Inbox compose pane stays horizontally bounded inside an 820px viewport.
    /// Topic: tests
    #[test]
    fn inbox_mailbox_compose_stays_within_narrow_viewport() {
        let mut s = crate::state::WatchmanState { page: crate::state::Page::Inbox, ..Default::default() };
        s.inbox_ext.compose_open = true;
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("inbox-compose-pane").expect("compose pane laid out");
        assert!(x > 0.0 && x < 820.0, "inbox compose overflowed right: {x}");
    }
}
