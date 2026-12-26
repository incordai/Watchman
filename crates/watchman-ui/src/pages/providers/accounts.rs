//! Settings › Providers › Accounts tab: isolated multi-account profiles, real OAuth/API-key
//! sign-in, per-account live usage bars, and usage/privacy switches.

#![forbid(unsafe_code)]

use rune::{El, col, el, row, text};
use rune_kit::Kit;
use watchman_engine::{
    PROVIDER_ACCOUNT_PROVIDERS, ProviderAccountRecord, UsageWindow, current_unix_ms, harness_title,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_card, glass_divider, glass_icon, glass_input,
    icon_button, info_tooltip, segment_button, segmented_tray, settings_group, settings_row,
    toggle,
};
use watchman_theme::{WatchmanTheme, typo};

use crate::state::WatchmanState;

pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit) -> El {
    let accounts_header = row()
        .w_full()
        .center_y()
        .justify_between()
        .child(
            row()
                .center_y()
                .gap(6.0)
                .child(
                    text("ACCOUNTS")
                        .font(typo::section_title())
                        .color(t.content_faint),
                )
                .child(info_tooltip(
                    t,
                    "Create isolated sign-ins for Claude Code, Codex, Antigravity, and Grok Build. Switch accounts per task from the model selector or footer.",
                )),
        )
        .child(icon_button(
            t,
            "prov-accounts-refresh",
            &ic::REFRESH,
            "Refresh account usage and identities",
            24.0,
            s.providers.loading || s.usage_polling,
            false,
            |s: &mut WatchmanState| {
                s.refresh_providers(false);
                s.refresh_usage();
            },
        ));

    let mut sections = col().w_full();
    for (idx, provider) in PROVIDER_ACCOUNT_PROVIDERS.iter().enumerate() {
        if idx > 0 {
            sections = sections.child(glass_divider(t));
        }
        sections = sections.child(provider_accounts_section(s, t, kit, provider));
    }

    let accounts_card = col()
        .w_full()
        .gap(8.0)
        .child(accounts_header)
        .child(glass_card(t, sections));

    let usage_privacy = settings_group(
        t,
        Some("Usage and privacy"),
        vec![
            settings_row(
                t,
                "Show remaining usage",
                Some("Fill usage meters with what is left in each limit instead of what has been used."),
                toggle(
                    t,
                    "prov-show-remaining",
                    "Show remaining usage",
                    s.providers.snapshot.prefs.show_remaining_usage,
                    |s: &mut WatchmanState, _| s.providers_toggle_show_remaining(),
                ),
            ),
            settings_row(
                t,
                "Mask personal data & emails",
                Some("Mask account names, emails, keys, and personal details by default for screen recording."),
                toggle(
                    t,
                    "prov-mask-emails",
                    "Mask personal data & emails",
                    s.mask_emails,
                    |s: &mut WatchmanState, _| s.toggle_privacy_mask(),
                ),
            ),
        ],
    );

    col()
        .key("prov-tab-accounts-body")
        .w_full()
        .gap(16.0)
        .child(accounts_card)
        .child(usage_privacy)
}

fn provider_accounts_section(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    provider: &'static str,
) -> El {
    let list = s.providers.snapshot.accounts.list_for(provider);
    let default_id = s.providers.snapshot.accounts.default_id_for(provider);
    let adding = s
        .providers
        .editing_account
        .as_ref()
        .is_some_and(|e| e.provider == provider && e.account_id.is_none());

    let header = row()
        .w_full()
        .px(14.0)
        .py(11.0)
        .center_y()
        .justify_between()
        .gap(12.0)
        .child(
            row()
                .center_y()
                .gap(10.0)
                .child(glass_icon(t, ic::resolve_provider(provider), 18.0, t.content))
                .child(
                    col()
                        .gap(1.0)
                        .child(
                            text(harness_title(provider))
                                .font(typo::body_medium())
                                .color(t.content),
                        )
                        .child(
                            text(format!(
                                "{} {}",
                                list.len(),
                                if list.len() == 1 { "account" } else { "accounts" }
                            ))
                            .font(typo::small())
                            .color(t.content_faint),
                        ),
                ),
        )
        .child(button(
            t,
            format!("prov-add-acc-{provider}"),
            "Add account",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            Some(&ic::PLUS),
            None,
            Some("Create an isolated account profile"),
            move |s: &mut WatchmanState| s.providers_start_add_account(provider),
        ));

    let mut rows = col().w_full().pl(28.0);
    for (idx, account) in list.iter().enumerate() {
        if idx > 0 {
            rows = rows.child(glass_divider(t));
        }
        let editing_this = s
            .providers
            .editing_account
            .as_ref()
            .is_some_and(|e| e.provider == provider && e.account_id.as_deref() == Some(&account.id));
        if editing_this {
            rows = rows.child(account_editor_row(s, t, kit, false));
        } else {
            rows = rows.child(account_row(s, t, account, account.id == default_id));
        }
    }
    if adding {
        rows = rows
            .child(glass_divider(t))
            .child(account_editor_row(s, t, kit, true));
    }

    col()
        .key(format!("prov-acc-section-{provider}"))
        .w_full()
        .child(header)
        .child(glass_divider(t))
        .child(rows)
}

fn account_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    account: &ProviderAccountRecord,
    is_default: bool,
) -> El {
    let prov = account.provider.clone();
    let acc_id = account.id.clone();
    let id_key = format!("{}:{}", account.provider, account.id);
    let identity = s.providers.snapshot.identities.get(&id_key);
    let usage_item = s.providers.snapshot.account_usage.get(&id_key).or_else(|| {
        account.is_default_profile().then(|| {
            s.footer_usage
                .providers
                .iter()
                .find(|p| p.provider == account.provider)
        })?
    });

    let display_label = if s.mask_emails && !account.is_default_profile() {
        "••••••".to_string()
    } else {
        account.label.clone()
    };

    let mut title_row = row()
        .center_y()
        .gap(6.0)
        .child(text(display_label).font(typo::label()).color(t.content));

    let is_signed_in = identity.is_some_and(|i| i.signed_in)
        || usage_item.is_some_and(|u| u.status == "ok");
    if is_signed_in {
        title_row = title_row.child(badge(t, "Signed in", t.sage));
    } else if !account.is_api_key() {
        title_row = title_row.child(badge(t, "Not signed in", t.content_faint));
    }
    if !account.is_default_profile() {
        title_row = title_row.child(badge(
            t,
            if account.is_api_key() {
                "API key"
            } else {
                "Subscription"
            },
            t.content_muted,
        ));
    }
    if let Some(org) = identity.and_then(|i| i.org.as_deref()) {
        title_row = title_row.child(badge(t, s.maybe_mask(org), t.content_muted));
    }

    let subtitle = if account.is_api_key() {
        "Billed per token via API key".to_string()
    } else if let Some(ident) = identity {
        match (&ident.email, &ident.plan) {
            (Some(email), Some(plan)) => format!("{} · {}", s.maybe_mask(email), plan),
            (Some(email), None) => s.maybe_mask(email),
            (None, Some(plan)) => plan.clone(),
            (None, None) => "Signed in".into(),
        }
    } else if is_signed_in {
        if account.provider == "antigravity" {
            "Signed in · Google".into()
        } else {
            "Signed in".into()
        }
    } else if account.is_default_profile() {
        "Click Sign in to connect this provider CLI".into()
    } else {
        "Isolated profile".into()
    };

    let signing_in = s.providers.busy.as_deref()
        == Some(format!("signin:{}:{}", account.provider, account.id).as_str());

    let mut actions = row().center_y().gap(6.0);
    if is_default {
        actions = actions.child(badge(t, "Default", t.accent));
    } else {
        let p = prov.clone();
        let id = acc_id.clone();
        actions = actions.child(button(
            t,
            format!("acc-default-{p}-{id}"),
            "Set default",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            move |s: &mut WatchmanState| s.providers_set_default_account(&p, &id),
        ));
    }

    if !account.is_api_key() {
        let p = prov.clone();
        let id = acc_id.clone();
        let lbl = account.label.clone();
        actions = actions.child(button(
            t,
            format!("acc-signin-{p}-{id}"),
            if signing_in { "Waiting…" } else { "Sign in" },
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            Some("Launch real CLI browser/terminal sign-in for this account"),
            move |s: &mut WatchmanState| {
                s.providers_sign_in_existing_account(p.clone(), id.clone(), lbl.clone());
            },
        ));
    }

    let rename_rec = account.clone();
    actions = actions.child(icon_button(
        t,
        format!("acc-rename-{}-{}", account.provider, account.id),
        &ic::PEN_LINE,
        "Rename account",
        24.0,
        false,
        false,
        move |s: &mut WatchmanState| s.providers_start_rename_account(&rename_rec),
    ));

    if !account.is_default_profile() {
        let p = prov.clone();
        let id = acc_id.clone();
        actions = actions.child(icon_button(
            t,
            format!("acc-remove-{p}-{id}"),
            &ic::TRASH2,
            "Remove account",
            24.0,
            false,
            false,
            move |s: &mut WatchmanState| s.providers_remove_account(&p, &id),
        ));
    }

    let mut top = row()
        .w_full()
        .px(14.0)
        .py(9.0)
        .center_y()
        .justify_between()
        .gap(12.0)
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .child(title_row)
                .child(
                    text(subtitle)
                        .font(typo::small())
                        .color(t.content_faint)
                        .truncate(),
                ),
        );

    let now_ms = current_unix_ms();

    // Inline usage meter when provider has single session/weekly limits
    if let Some(u) = usage_item
        && u.groups.len() <= 1
    {
        let mut meters = row().center_y().gap(10.0);
        for win in [&u.session, &u.weekly, &u.monthly].into_iter().flatten() {
            meters = meters.child(compact_usage_meter(
                win,
                s.providers.snapshot.prefs.show_remaining_usage,
                now_ms,
                t,
            ));
        }
        top = top.child(meters);
    }

    top = top.child(actions);

    let mut out = col().w_full().child(top);
    // Multi-group meters (e.g. Antigravity "Gemini Models", "Claude and GPT models")
    if let Some(u) = usage_item
        && u.groups.len() > 1
    {
        let mut grp_box = col().w_full().px(14.0).pb(10.0).gap(6.0);
        for g in &u.groups {
            let mut g_meters = row().center_y().gap(12.0);
            for win in [&g.session, &g.weekly].into_iter().flatten() {
                g_meters = g_meters.child(compact_usage_meter(
                    win,
                    s.providers.snapshot.prefs.show_remaining_usage,
                    now_ms,
                    t,
                ));
            }
            grp_box = grp_box.child(
                row()
                    .w_full()
                    .center_y()
                    .justify_between()
                    .gap(10.0)
                    .child(
                        text(g.label.clone())
                            .font(typo::small())
                            .color(t.content_muted)
                            .truncate(),
                    )
                    .child(g_meters),
            );
        }
        out = out.child(grp_box);
    }
    out
}

/// Exact `ProviderAccountUsage.tsx` `UsageMeter`: shows `5h · 2h 14m` + bar + `81%` (or `19% left`).
fn compact_usage_meter(
    win: &UsageWindow,
    show_remaining: bool,
    now_ms: i64,
    t: &WatchmanTheme,
) -> El {
    let used = win.used_percent.min(100);
    let rem = 100u8.saturating_sub(used);
    let pct = if show_remaining { rem } else { used };
    let full = used >= 100 && win.resets_at_ms().is_none_or(|ms| ms > now_ms);
    let fill = if used >= 90 {
        t.danger
    } else if used >= 75 {
        t.skill
    } else {
        t.accent
    };
    let reset = match win.resets_at_ms() {
        Some(ms) if ms <= now_ms => "reset due".to_string(),
        Some(ms) => watchman_engine::format_reset_duration_ms(ms - now_ms),
        None => win.label.clone(),
    };
    let header_left = if win.resets_at_ms().is_some() {
        format!("{} · {reset}", win.label)
    } else {
        win.label.clone()
    };
    let right_val = if show_remaining {
        format!("{rem}% left")
    } else if full {
        "Full".to_string()
    } else {
        format!("{used}%")
    };
    let bar_w = 128.0;
    let fill_w = (bar_w * (pct as f32 / 100.0)).max(if pct > 0 { 2.0 } else { 0.0 });
    col()
        .w(bar_w)
        .gap(3.0)
        .help(win.reset_countdown_label(now_ms))
        .child(
            row()
                .w_full()
                .justify_between()
                .gap(6.0)
                .child(
                    text(header_left)
                        .font(typo::badge())
                        .color(t.content_faint)
                        .truncate(),
                )
                .child(
                    text(right_val)
                        .font(typo::badge())
                        .color(if full { t.danger } else { t.content_secondary }),
                ),
        )
        .child(
            el().w(bar_w)
                .h(4.0)
                .radius(2.0)
                .clip_rounded(2.0)
                .fill(t.content.alpha(0.12))
                .child(el().w(fill_w).h(4.0).radius(2.0).fill(fill)),
        )
}

fn account_editor_row(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    is_new: bool,
) -> El {
    let target = s.providers.editing_account.as_ref();
    let provider = target.map(|e| e.provider.as_str()).unwrap_or("codex");
    let auth = target.map(|e| e.auth.as_str()).unwrap_or("subscription");
    let is_agy = provider == "antigravity";
    let with_api_key = is_new && !is_agy && auth == "apiKey";
    let working = s
        .providers
        .busy
        .as_deref()
        .is_some_and(|b| b.starts_with("add:"));

    let submit_label = if !is_new {
        "Save"
    } else if with_api_key {
        if working { "Saving key…" } else { "Add with key" }
    } else if is_agy {
        if working { "Opening terminal…" } else { "Add & sign in" }
    } else if working {
        "Waiting for browser…"
    } else {
        "Sign in and add"
    };

    let mut field_row = row().w_full().center_y().gap(8.0).child(
        el().grow(1.0).min_w(150.0).child(glass_input(
            t,
            kit,
            "acc-label-input",
            &s.providers.account_label_input,
            "Work or Personal",
            None,
            |s: &mut WatchmanState| &mut s.providers.account_label_input,
        )),
    );

    if with_api_key {
        let placeholder = match provider {
            "codex" => "OpenAI API key (sk-…)",
            "grok" => "xAI API key (xai-…)",
            _ => "Anthropic API key (sk-ant-…)",
        };
        field_row = field_row.child(
            el().grow(1.0).min_w(180.0).child(glass_input(
                t,
                kit,
                "acc-apikey-input",
                &s.providers.account_api_key_input,
                placeholder,
                None,
                |s: &mut WatchmanState| &mut s.providers.account_api_key_input,
            )),
        );
    }

    field_row = field_row
        .child(button(
            t,
            "acc-editor-cancel",
            "Cancel",
            ButtonKind::Secondary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |s: &mut WatchmanState| {
                if s.providers.busy.is_none() {
                    s.providers.editing_account = None;
                }
            },
        ))
        .child(button(
            t,
            "acc-editor-save",
            submit_label,
            ButtonKind::Primary,
            ButtonSize::Sm,
            None,
            None,
            None,
            |s: &mut WatchmanState| s.providers_save_account_editor(),
        ));

    let mut form = col().w_full().px(14.0).py(10.0).gap(8.0);
    if is_new && is_agy {
        form = form.child(
            text("Opens Antigravity in a terminal — run /login there to sign in to this isolated account.")
                .font(typo::small())
                .color(t.content_muted)
                .wrap(),
        );
    } else if is_new {
        let hint = if with_api_key {
            "Billed per token via API key"
        } else {
            "Opens provider OAuth sign-in in your browser; account is added only after login completes"
        };
        form = form.child(
            row()
                .w_full()
                .center_y()
                .gap(8.0)
                .child(segmented_tray(
                    t,
                    vec![
                        segment_button(
                            t,
                            "acc-auth-sub",
                            "Subscription",
                            auth != "apiKey",
                            |s: &mut WatchmanState, _| {
                                if let Some(e) = s.providers.editing_account.as_mut() {
                                    e.auth = "subscription".into();
                                }
                                s.providers.account_api_key_input = rune::TextEdit::default();
                            },
                        ),
                        segment_button(
                            t,
                            "acc-auth-key",
                            "API key",
                            auth == "apiKey",
                            |s: &mut WatchmanState, _| {
                                if let Some(e) = s.providers.editing_account.as_mut() {
                                    e.auth = "apiKey".into();
                                }
                            },
                        ),
                    ],
                ))
                .child(text(hint).font(typo::small()).color(t.content_faint).truncate()),
        );
    }
    form.child(field_row)
}

