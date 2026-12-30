//! Compact Settings › DNA › Agent › Outreach UI cards for:
//! 1. Company Email Access & Separate Per-Pool Sender Selection (`investors` vs `users_customers`)
//! 2. Strictly Pool-Separated Email Templates (`5 Investor` + `5 User/Customer` built-ins & overrides)
//! 3. Live Platform Native Formatting & Posting Rules (LinkedIn, X, Reddit, Facebook, Email, etc.)
//!
//! Topic: uma email and platform policies

#![forbid(unsafe_code)]

use rune::{El, TextEdit, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, DropdownOption, badge, button, dropdown, glass_input, segment_button,
    segmented_tray, settings_group, settings_row, wrap_row,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

/// Renders the three compact dropdown/tooltip groups for Company Email Sender Selection,
/// Separated Email Templates, and Platform Posting Rules inside Settings › DNA › Agent › Outreach.
/// Topic: uma email and platform policies
pub fn email_and_rules_sections(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let email_group = company_email_sender_group(s, t, kit, overlays);
    let tpl_group = email_templates_group(s, t, kit, overlays);
    let rules_group = platform_rules_group(s, t, kit, overlays);

    col()
        .w_full()
        .gap(16.0)
        .child(email_group)
        .child(tpl_group)
        .child(rules_group)
}

/// Renders Company Email Access status plus separate Investor and User/Customer sender pickers.
/// Topic: uma email access
fn company_email_sender_group(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let acct = &s.dna.email_accounts;
    let route_label = acct
        .active_send_route
        .as_deref()
        .filter(|r| !r.is_empty())
        .unwrap_or("none");

    // Build shared dropdown options from all detected company mailboxes (Resend, Gmail, SMTP).
    let mut mail_opts: Vec<DropdownOption> = vec![DropdownOption::simple(
        "",
        "Default configured mailbox",
    )];
    for a in &acct.accounts {
        let lbl = format!("{} ({})", a.address, a.provider);
        mail_opts.push(DropdownOption::simple(a.address.clone(), lbl));
    }

    let inv_cur = s.dna.outreach_investor_sender.text.trim();
    let inv_dd = dropdown(
        "dna-outreach-inv-sender-dd",
        t,
        kit,
        overlays,
        s.dna.outreach_inv_sender_dd_open,
        Placement::BottomEnd,
        240.0,
        Some("Investor Sender Mailbox"),
        if inv_cur.is_empty() {
            "Default mailbox"
        } else {
            inv_cur
        },
        Some(&ic::MAIL),
        false,
        Some("Pick a configured company address used exclusively for Investor / VC emails"),
        &mail_opts,
        inv_cur,
        None,
        |st: &mut WatchmanState| {
            let next = !st.dna.outreach_inv_sender_dd_open;
            st.dna.close_dropdowns();
            st.dna.outreach_inv_sender_dd_open = next;
        },
        |st: &mut WatchmanState| st.dna.outreach_inv_sender_dd_open = false,
        |st: &mut WatchmanState, addr| {
            st.dna.outreach_investor_sender = TextEdit::new(&addr);
            st.save_outreach_sender_emails_action();
        },
    );

    let usr_cur = s.dna.outreach_user_sender.text.trim();
    let usr_dd = dropdown(
        "dna-outreach-usr-sender-dd",
        t,
        kit,
        overlays,
        s.dna.outreach_usr_sender_dd_open,
        Placement::BottomEnd,
        240.0,
        Some("User / Customer Sender Mailbox"),
        if usr_cur.is_empty() {
            "Default mailbox"
        } else {
            usr_cur
        },
        Some(&ic::MAIL),
        false,
        Some("Pick a configured company address used exclusively for User / Developer / Customer emails"),
        &mail_opts,
        usr_cur,
        None,
        |st: &mut WatchmanState| {
            let next = !st.dna.outreach_usr_sender_dd_open;
            st.dna.close_dropdowns();
            st.dna.outreach_usr_sender_dd_open = next;
        },
        |st: &mut WatchmanState| st.dna.outreach_usr_sender_dd_open = false,
        |st: &mut WatchmanState, addr| {
            st.dna.outreach_user_sender = TextEdit::new(&addr);
            st.save_outreach_sender_emails_action();
        },
    );

    let status_badge = if acct.can_send {
        badge(t, format!("Draft + Send Ready ({route_label})"), t.sage)
    } else {
        badge(t, "Draft Only — Configure Mail Connector", t.danger)
    };

    settings_group(
        t,
        Some("Company Email Access & Per-Pool Senders"),
        vec![
            settings_row(
                t,
                "Email Access",
                Some(
                    acct.next_step
                        .as_deref()
                        .unwrap_or("Uma checks Resend, Gmail OAuth, and Watchman SMTP/IMAP mailboxes live."),
                ),
                // Wrap email status chips & button cleanly so they never clip on narrower viewports.
                row()
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(8.0)
                    .child(status_badge)
                    .child(badge(
                        t,
                        format!("{} mailbox(es)", acct.accounts.len()),
                        t.content_muted,
                    ))
                    .child(button(
                        t,
                        "dna-email-open-connectors",
                        "Configure Mail…",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::SETTINGS),
                        None,
                        Some("Open Settings › Connectors to connect Resend, Gmail, or Company SMTP/IMAP"),
                        |st: &mut WatchmanState| {
                            st.open_settings(crate::state::SettingsSection::Connectors);
                        },
                    )),
            ),
            settings_row(
                t,
                "Investor Sender",
                Some("Company From address strictly for Investors / VCs (e.g. founders@company.com). Never mixed with User outreach."),
                // Use shrinkable max-width container instead of rigid 420px width so inputs stay inside card.
                row()
                    .w_full()
                    .max_w(420.0)
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(6.0)
                    .child(inv_dd)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-inv-sender-in",
                        &s.dna.outreach_investor_sender,
                        "founders@company.com",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.outreach_investor_sender,
                    ))),
            ),
            settings_row(
                t,
                "User Sender",
                Some("Company From address strictly for Users / Developers / Customers (e.g. hello@company.com)."),
                // Use shrinkable max-width container instead of rigid 420px width so Save never clips right.
                row()
                    .w_full()
                    .max_w(420.0)
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(6.0)
                    .child(usr_dd)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-usr-sender-in",
                        &s.dna.outreach_user_sender,
                        "hello@company.com",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.outreach_user_sender,
                    )))
                    .child(button(
                        t,
                        "dna-outreach-save-senders-btn",
                        "Save",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::SAVE),
                        None,
                        Some("Save separate Investor & User sender emails"),
                        |st: &mut WatchmanState| st.save_outreach_sender_emails_action(),
                    )),
            ),
        ],
    )
}

/// Renders strictly separated Investor (5) vs User/Customer (5) email templates with dropdown + editor.
/// Topic: uma email templates
fn email_templates_group(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let active_pool = if s.dna.email_tpl_pool == "investors" {
        "investors"
    } else {
        "users_customers"
    };
    let inv_cnt = s
        .dna
        .email_templates
        .iter()
        .filter(|x| x.pool == "investors")
        .count();
    let usr_cnt = s
        .dna
        .email_templates
        .iter()
        .filter(|x| x.pool == "users_customers")
        .count();
    let pool_tpls: Vec<_> = s
        .dna
        .email_templates
        .iter()
        .filter(|x| x.pool == active_pool)
        .collect();
    let cur_tpl = pool_tpls
        .iter()
        .find(|x| x.id == s.dna.email_tpl_selected_id)
        .or_else(|| pool_tpls.first())
        .copied();
    let tpl_opts: Vec<DropdownOption> = pool_tpls
        .iter()
        .map(|tpl| DropdownOption::simple(tpl.id.clone(), tpl.label.clone()))
        .collect();
    let cur_label = cur_tpl
        .map(|x| x.label.as_str())
        .unwrap_or("Select template");
    let cur_id = cur_tpl.map(|x| x.id.as_str()).unwrap_or("");

    let tpl_dd = dropdown(
        "dna-outreach-tpl-dd",
        t,
        kit,
        overlays,
        s.dna.email_tpl_dd_open,
        Placement::BottomEnd,
        290.0,
        Some(if active_pool == "investors" {
            "Investor / VC Email Templates"
        } else {
            "User / Customer Email Templates"
        }),
        cur_label,
        Some(&ic::FILE_TEXT),
        false,
        Some("Templates are strictly pool-isolated: Investor templates never contain Pro-credits copy"),
        &tpl_opts,
        cur_id,
        None,
        |st: &mut WatchmanState| {
            let next = !st.dna.email_tpl_dd_open;
            st.dna.close_dropdowns();
            st.dna.email_tpl_dd_open = next;
        },
        |st: &mut WatchmanState| st.dna.email_tpl_dd_open = false,
        |st: &mut WatchmanState, id| st.select_email_template_id_action(id),
    );

    settings_group(
        t,
        Some("Email Templates (Investor vs. User Separated)"),
        vec![
            settings_row(
                t,
                "Audience Pool",
                Some("Switch between strictly separated Investor/VC templates and User/Developer/Customer templates."),
                row()
                    .center_y()
                    .gap(8.0)
                    .child(segmented_tray(
                        t,
                        vec![
                            segment_button(
                                t,
                                "dna-tpl-pool-investors",
                                format!("Investors ({inv_cnt})"),
                                active_pool == "investors",
                                |st: &mut WatchmanState, _| {
                                    st.select_email_template_pool_action("investors");
                                },
                            ),
                            segment_button(
                                t,
                                "dna-tpl-pool-users",
                                format!("Users ({usr_cnt})"),
                                active_pool != "investors",
                                |st: &mut WatchmanState, _| {
                                    st.select_email_template_pool_action("users_customers");
                                },
                            ),
                        ],
                    ))
                    .child(tpl_dd),
            ),
            settings_row(
                t,
                "Subject",
                Some("Supports placeholders: {{name}}, {{company}}, {{project}}, {{hook_short}}, {{referrer}}."),
                // Responsive subject template input bounded by parent width.
                el().w_full().max_w(420.0).min_w(0.0).child(glass_input(
                    t,
                    kit,
                    "dna-outreach-tpl-subj-in",
                    &s.dna.email_tpl_subject,
                    "Email subject template…",
                    None,
                    |st: &mut WatchmanState| &mut st.dna.email_tpl_subject,
                )),
            ),
            settings_row(
                t,
                "Body",
                Some("Placeholders: {{name}}, {{company}}, {{project}}, {{hook}}, {{summary}}, {{proof}}, {{cta}}, {{slots}}, {{booking_line}}, {{sender_name}}."),
                // Responsive body template row that wraps cleanly instead of clipping Save/Reset right.
                row()
                    .w_full()
                    .max_w(420.0)
                    .min_w(0.0)
                    .center_y()
                    .flex_wrap()
                    .gap(6.0)
                    .child(el().grow(1.0).min_w(0.0).child(glass_input(
                        t,
                        kit,
                        "dna-outreach-tpl-body-in",
                        &s.dna.email_tpl_body,
                        "Email body template…",
                        None,
                        |st: &mut WatchmanState| &mut st.dna.email_tpl_body,
                    )))
                    .child(button(
                        t,
                        "dna-outreach-tpl-save-btn",
                        "Save",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        Some(&ic::SAVE),
                        None,
                        Some("Save custom template override (enforces strict pool purity)"),
                        |st: &mut WatchmanState| st.save_email_template_action(),
                    ))
                    .child(button(
                        t,
                        "dna-outreach-tpl-reset-btn",
                        "Reset",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        None,
                        None,
                        Some("Revert built-in template to default"),
                        |st: &mut WatchmanState| st.reset_email_template_action(),
                    )),
            ),
        ],
    )
}

/// Renders deterministic Platform Native Formatting & Posting Rules with a single platform dropdown.
/// Topic: platform posting rules
fn platform_rules_group(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let cur_plat = if s.dna.platform_rule_selected.is_empty() {
        "linkedin"
    } else {
        s.dna.platform_rule_selected.as_str()
    };
    let rule_opts: Vec<DropdownOption> = s
        .dna
        .platform_rules
        .iter()
        .map(|r| DropdownOption::simple(r.platform.clone(), r.display_name.clone()))
        .collect();
    let active_rule = s
        .dna
        .platform_rules
        .iter()
        .find(|r| r.platform.eq_ignore_ascii_case(cur_plat))
        .or_else(|| s.dna.platform_rules.first());
    let trigger_lbl = active_rule
        .map(|r| r.display_name.as_str())
        .unwrap_or("LinkedIn");

    let plat_dd = dropdown(
        "dna-platform-rule-dd",
        t,
        kit,
        overlays,
        s.dna.platform_rule_dd_open,
        Placement::BottomEnd,
        220.0,
        Some("Platform Rules"),
        trigger_lbl,
        Some(&ic::GLOBE),
        false,
        Some("Inspect deterministic length, hashtag, and Markdown enforcement rules enforced by Uma"),
        &rule_opts,
        cur_plat,
        None,
        |st: &mut WatchmanState| {
            let next = !st.dna.platform_rule_dd_open;
            st.dna.close_dropdowns();
            st.dna.platform_rule_dd_open = next;
        },
        |st: &mut WatchmanState| st.dna.platform_rule_dd_open = false,
        |st: &mut WatchmanState, slug| st.dna.platform_rule_selected = slug,
    );

    let summary_el = if let Some(r) = active_rule {
        // Responsive platform rule summary bounded horizontally inside the card.
        col()
            .w_full()
            .max_w(420.0)
            .min_w(0.0)
            .gap(4.0)
            .child(
                wrap_row(6.0)
                    .child(badge(t, format!("Max {} chars", r.max_chars), t.accent))
                    .child(badge(
                        t,
                        format!("Hashtags: {}", r.recommended_hashtags),
                        t.content_muted,
                    ))
                    .child(badge(
                        t,
                        if r.supports_markdown {
                            "Markdown: Supported"
                        } else {
                            "Plain Text (No Raw Markdown)"
                        },
                        if r.supports_markdown { t.sage } else { t.accent },
                    ))
                    .children(
                        r.requires_assisted_submit
                            .then(|| badge(t, "Assisted Submit Required", t.danger)),
                    ),
            )
            .child(
                text(r.best_style_tip.clone())
                    .font(typo::small())
                    .color(t.content_secondary)
                    .wrap(),
            )
    } else {
        text("Refresh DNA to load live platform posting rules from Inagent.")
            .font(typo::small())
            .color(t.content_faint)
    };

    settings_group(
        t,
        Some("Platform Posting & Formatting Policies"),
        vec![
            settings_row(
                t,
                "Platform",
                Some("Enforced deterministically in Rust before any draft is queued: rejects raw Markdown on X/LinkedIn/Facebook/Email and blocks #hashtags on Reddit."),
                plat_dd,
            ),
            settings_row(
                t,
                "Active Rules",
                Some("Live limits, Markdown support, and native style rubric used automatically by Uma."),
                summary_el,
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    /// Verifies Outreach email & rules inputs stay bounded inside an 820px Settings viewport.
    /// Topic: tests
    #[test]
    fn outreach_email_rules_stay_within_narrow_viewport() {
        let mut s = crate::state::WatchmanState { settings_open: true, settings_section: crate::state::SettingsSection::Dna, ..Default::default() };
        s.dna.top_tab = crate::state::DnaTopTab::Agent;
        s.dna.agent_sub_tab = crate::state::DnaAgentSubTab::Outreach;
        let mut rt = rune::Runtime::new(s, crate::shell::view, (820.0, 600.0), rune::Env::new(true, 1.0));
        rt.frame(0.0);
        let (x, _) = rt.find("dna-outreach-save-senders-btn").expect("save senders btn laid out");
        assert!(x > 0.0 && x < 820.0, "outreach email controls overflowed right: {x}");
    }
}
