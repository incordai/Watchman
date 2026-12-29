//! Exact 1:1 port of Watchman's full-width bottom `UsageFooter` (`UsageFooter.tsx` +
//! `UsageProviderChip.tsx` + `IncodeUsageChip.tsx` + `SystemResourceMeter.tsx` +
//! `SocialLinks.tsx` + `FeedbackButton.tsx`):
//! - Spans the ENTIRE bottom width of the window (under both ProjectRail and main pane).
//! - Left side:
//!     * On Session & Chat: ONE compact AI usage chip (`IncodeUsageChip` or active CLI's
//!       `UsageProviderChip`: `[icon] [MiniBar] 24% 5h · 38% 7d` or `[icon] [MiniBar] 38%`)
//!       + tiny `Refresh` icon + frosted glass Usage Details popover (with Refresh cleanly
//!         aligned inside the header, never overflowing!).
//!     * Always: Feedback icon popover + Social Media icon links (`incord.ai`, GitHub, X, LinkedIn, YouTube).
//! - Right side:
//!     * Always: Privacy Mask (`Show`/`Hide`) + live 5-bar CPU / GPU / RAM SystemResourceMeter.
//!     * On Session: `Tasks` + `Terminal` (clean flat footer items, zero button chrome).
//!     * On Chat: `Terminal` (same as Session).
//!     * On all other pages (Inbox, Memory, etc.): ONLY Social + Privacy + CPU/GPU/RAM.

#![forbid(unsafe_code)]

use rune::{Color, El, Icon, Key, ScrollSpec, col, el, row, text};
use rune_kit::{Kit, Placement};
use watchman_engine::{
    ProviderAccountRecord, ProviderUsageItem, UsageWindow, current_unix_ms,
};
use watchman_icons as ic;
use watchman_kit::{
    ButtonKind, ButtonSize, badge, button, glass_divider, glass_icon, glass_input,
    glass_popover, icon_button, menu_divider, with_glass_pressed_edge,
};
use watchman_theme::{WatchmanTheme, dim, srgb, typo};

use crate::state::{FooterUsageView, Page, SessionPopover, WatchmanState};

struct SocialLink {
    key: &'static str,
    label: &'static str,
    url: &'static str,
    glyph: &'static Icon,
}

const SOCIAL_LINKS: [SocialLink; 5] = [
    SocialLink {
        key: "soc-website",
        label: "Incord's website (incord.ai)",
        url: watchman_engine::INCORD_CLOUD_WEB,
        glyph: &ic::WWW,
    },
    SocialLink {
        key: "soc-github",
        label: "Incord on GitHub",
        url: "https://github.com/incordai",
        glyph: &ic::GITHUB,
    },
    SocialLink {
        key: "soc-x",
        label: "Incord on X",
        url: "https://x.com/incordai",
        glyph: &ic::X_LOGO,
    },
    SocialLink {
        key: "soc-linkedin",
        label: "Incord on LinkedIn",
        url: "https://www.linkedin.com/company/incordai",
        glyph: &ic::LINKEDIN,
    },
    SocialLink {
        key: "soc-youtube",
        label: "Incord on YouTube",
        url: "https://www.youtube.com/@incordai",
        glyph: &ic::YOUTUBE,
    },
];

/// Renders the full-width Watchman bottom usage footer (provider quota chip, live adaptive
/// token-gain badge, social links, privacy mask, resource meter, Tasks, and Terminal toggles).
/// Topic: usage footer
pub fn view(s: &WatchmanState, t: &WatchmanTheme, kit: &Kit, overlays: &mut Vec<El>) -> El {
    let is_session = s.page == Page::Workspace;
    let is_chat = s.page == Page::Chat;
    let show_ai_usage = is_session || is_chat;
    let show_terminal = is_session || is_chat;
    let show_tasks = is_session;

    let narrow = watchman_theme::is_narrow_viewport();
    // ── LEFT SIDE: Compact AI Usage Chip (Session & Chat) + Feedback + Social Links ──
    let mut left = row()
        .key("footer-left")
        .min_w(0.0)
        .shrink()
        .clip_x()
        .center_y()
        .gap(6.0);

    if show_ai_usage {
        left = left
            .child(usage_chip_popover(s, t, kit, overlays))
            .child(icon_button(
                t,
                "footer-refresh-usage",
                &ic::REFRESH,
                "Refresh provider usage",
                19.0,
                s.usage_polling,
                false,
                |s: &mut WatchmanState| s.refresh_usage(),
            ));
        // Surface live adaptive tool-trimming savings badge when tokens have been saved; clicking opens Memory › Tool records.
        let saved_tok = s
            .mem
            .records_gain
            .as_ref()
            .map(|g| g.est_saved_tokens)
            .unwrap_or(0);
        if !narrow && saved_tok > 0 {
            let lbl = if saved_tok >= 1_000 {
                format!("saved {:.1}k tok", saved_tok as f64 / 1_000.0)
            } else {
                format!("saved {saved_tok} tok")
            };
            left = left.child(
                row()
                    .key("footer-token-gain")
                    .role("button")
                    .px(6.0)
                    .h(20.0)
                    .center_y()
                    .gap(4.0)
                    .radius(dim::RADIUS_CHIP)
                    .hover(t.selection_subtle)
                    .help("Adaptive tool output trimming savings — click to open Memory › Tool records")
                    .on_press(|st: &mut WatchmanState| {
                        st.mem.memory_tab = crate::state::MemoryTab::ToolRecords;
                        st.navigate(Page::Memory);
                    })
                    .child(text(lbl).font(typo::badge()).color(t.sage)),
            );
        }
    }

    left = left.child(feedback_popover(s, t, kit, overlays));
    if !narrow {
        left = left.child(social_links_row(t));
    }
    left = left.child(privacy_mask_button(s, t));

    // ── RIGHT SIDE: Liquid-Water System Monitor Power Icon + Tasks + Terminal ──
    let mut right = row()
        .key("footer-right")
        .center_y()
        .gap(8.0)
        .shrink_by(0.0)
        .child(crate::shell::footer_resources::popover_button(s, t, kit, overlays));

    if show_tasks {
        right = right.child(footer_flat_item(
            t,
            "footer-tasks",
            if narrow { "" } else { "Tasks" },
            "Task blackboard",
            &ic::LIST_BULLET,
            s.tasks_drawer_open,
            |s: &mut WatchmanState| s.toggle_tasks_drawer(),
        ));
    }

    if show_terminal {
        right = right.child(footer_flat_item(
            t,
            "footer-terminal",
            if narrow { "" } else { "Terminal" },
            "Toggle Terminal (Ctrl+`)",
            &ic::TERMINAL,
            s.terminal_dock_open,
            |s: &mut WatchmanState| s.toggle_terminal_dock(),
        ));
    }

    col()
        .key("usage-footer-wrap")
        .w_full()
        .child(glass_divider(t))
        .child(
            row()
                .key("usage-footer")
                .w_full()
                .h(dim::FOOTER_H)
                .px(12.0)
                .center_y()
                .gap(8.0)
                .fill(t.rail_bg)
                .child(left)
                .child(el().grow(1.0).min_w(0.0))
                .children(crate::shell::notices::footer_minimized_chips(s, t))
                .child(right),
        )
}

/// Exact compact Watchman footer usage chip (`IncodeUsageChip.tsx` / `UsageProviderChip.tsx`):
/// - Single-CLI session (`claude`, `codex`, `antigravity`, `opencode`, `grok`):
///     * `[icon] [account label if >1] [MiniBar] 24% 5h · 38% 7d`
///     * Popover shows active account email, usage bars, Switch account, Add account, & Manage accounts
/// - Incode / combined mode: ONE compact chip `[API or Incode icon] [MiniBar] 38%` (or `$7.50`),
///   popover lists all connected API providers (with company icons) and CLI limits + Manage providers.
fn usage_chip_popover(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let open = s.active_popover == Some(SessionPopover::FooterUsage);
    // Use the ACTIVE page's provider & model (Chat has its own `uma.chat_agent`/`uma.chat_model`,
    // Session has `selected_agent`/`selected_model`), falling back to the user's `default_harness`.
    let (raw_agent, raw_model) = if s.page == Page::Chat {
        let a = if !s.uma.chat_agent.trim().is_empty() {
            s.uma.chat_agent.as_str()
        } else if !s.selected_agent.trim().is_empty() {
            s.selected_agent.as_str()
        } else {
            s.providers.snapshot.prefs.default_harness.as_str()
        };
        let m = if !s.uma.chat_model.trim().is_empty() {
            s.uma.chat_model.as_str()
        } else {
            s.selected_model.as_str()
        };
        (a, m)
    } else {
        let a = if !s.selected_agent.trim().is_empty() {
            s.selected_agent.as_str()
        } else {
            s.providers.snapshot.prefs.default_harness.as_str()
        };
        (a, s.selected_model.as_str())
    };
    let active_norm = WatchmanState::normalize_provider_id(raw_agent);
    let active_api_route = WatchmanState::api_route_of(raw_model);
    let is_single_cli_mode = active_api_route.is_none()
        && matches!(
            active_norm.as_str(),
            "claude"
                | "codex"
                | "antigravity"
                | "grok"
                | "opencode"
                | "copilot"
                | "cursor"
                | "pi"
                | "omp"
                | "fx"
                | "hermes"
        );
    let supports_accounts = is_single_cli_mode && WatchmanState::supports_multi_accounts(&active_norm);
    let active_acc_id = if supports_accounts {
        s.active_account_id_for(&active_norm)
    } else {
        "default".into()
    };
    let accounts = if supports_accounts {
        s.providers.snapshot.accounts.list_for(&active_norm)
    } else {
        Vec::new()
    };
    let active_account = accounts.iter().find(|a| a.id == active_acc_id);
    let active_identity = if supports_accounts {
        s.identity_for_account(&active_norm, &active_acc_id)
    } else {
        None
    };
    let single_cli = if is_single_cli_mode {
        s.usage_for_account(&active_norm, &active_acc_id)
    } else {
        None
    };

    let active_title = watchman_engine::harness_title(&active_norm);
    let now_ms = current_unix_ms();

    let trigger_tip = if let Some(cli) = single_cli {
        let mut bits = Vec::new();
        for w in [&cli.session, &cli.weekly, &cli.monthly].into_iter().flatten() {
            bits.push(format!(
                "{}: {}% used · {}",
                w.label,
                w.used_percent,
                w.reset_countdown_label(now_ms)
            ));
        }
        if bits.is_empty() {
            format!("Click to inspect {active_title} usage limits, account email & switch accounts")
        } else {
            bits.join(" · ")
        }
    } else if is_single_cli_mode {
        format!("Click to inspect {active_title} usage limits, account email & switch accounts")
    } else {
        "Click to inspect every connected AI provider's usage limits & API credits".into()
    };

    let mut trigger_row = row()
        .key("footer-usage-chip")
        .role("button")
        .label("Provider usage details")
        .help(trigger_tip)
        .h(20.0)
        .px(5.0)
        .gap(5.0)
        .center_y()
        .radius(4.0)
        .fill(if open {
            t.selection_subtle
        } else {
            Color::TRANSPARENT
        })
        .hover(t.selection_subtle)
        .on_press(|s: &mut WatchmanState| s.toggle_popover(SessionPopover::FooterUsage));

    if let Some(cli) = single_cli {
        // Exact `UsageProviderChip`: [Brand icon] [Account label if >1] [MiniBar] 81% 2h 14m · 77% 1d 5h
        trigger_row = trigger_row.child(glass_icon(
            t,
            ic::resolve_provider(&cli.provider),
            12.5,
            t.content_secondary,
        ));
        if accounts.len() > 1
            && let Some(acc) = active_account
        {
            let lbl = if s.mask_emails {
                "•••".to_string()
            } else {
                acc.label.clone()
            };
            trigger_row = trigger_row.child(
                text(lbl)
                    .font(typo::small())
                    .color(t.content_faint)
                    .truncate(),
            );
        }
        // Scope Antigravity footer chip to the active model's bucket (`Gemini Models` vs `Claude and GPT models`)
        let (chip_session, chip_weekly, chip_pct) = if active_norm == "antigravity"
            && cli.groups.len() > 1
        {
            let low_m = raw_model.to_ascii_lowercase();
            let wants_cg = low_m.contains("claude") || low_m.contains("gpt");
            let grp = cli
                .groups
                .iter()
                .find(|g| {
                    let gl = g.label.to_ascii_lowercase();
                    if wants_cg {
                        gl.contains("claude") || gl.contains("gpt")
                    } else {
                        gl.contains("gemini")
                    }
                })
                .or_else(|| cli.groups.first());
            if let Some(g) = grp {
                let gmax = [&g.session, &g.weekly]
                    .into_iter()
                    .flatten()
                    .map(|w| w.used_percent)
                    .max();
                (g.session.as_ref(), g.weekly.as_ref(), gmax)
            } else {
                (cli.session.as_ref(), cli.weekly.as_ref(), cli.tightest_percent())
            }
        } else {
            (cli.session.as_ref(), cli.weekly.as_ref(), cli.tightest_percent())
        };
        if let Some(pct) = chip_pct {
            trigger_row = trigger_row.child(usage_mini_bar(pct, t));
        }
        let mut parts = Vec::new();
        if let Some(w) = chip_session {
            parts.push(format!("{}% {}", w.used_percent, w.chip_label(now_ms)));
        }
        if let Some(w) = chip_weekly {
            parts.push(format!("{}% {}", w.used_percent, w.chip_label(now_ms)));
        }
        if parts.is_empty()
            && let Some(w) = &cli.monthly
        {
            parts.push(format!("{}% {}", w.used_percent, w.chip_label(now_ms)));
        }
        let label = if parts.is_empty() {
            cli.status.clone()
        } else {
            parts.join(" · ")
        };
        trigger_row = trigger_row.child(text(label).font(typo::mono()).color(t.content_secondary));
    } else if is_single_cli_mode {
        // Selected CLI has no live reading yet (or is not signed in) — NEVER show a different CLI!
        let status_txt = if s.usage_polling {
            "···"
        } else {
            s.provider_unavailable_reason(&active_norm).unwrap_or("—")
        };
        trigger_row = trigger_row
            .child(glass_icon(
                t,
                ic::resolve_provider(&active_norm),
                12.5,
                t.content_muted,
            ))
            .child(text(status_txt).font(typo::small()).color(t.content_faint));
    } else if let Some(ref route) = active_api_route {
        // Exact `IncodeUsageChip` when an API route model is active (`incode:<route>::<model>`)
        let matching_credit = s.footer_usage.api_credits.iter().find(|c| {
            c.route.eq_ignore_ascii_case(route)
                || c.title.to_ascii_lowercase().starts_with(route.as_str())
        });
        let label = matching_credit
            .map(|c| c.display_value())
            .unwrap_or_else(|| route.clone());
        trigger_row = trigger_row
            .child(glass_icon(
                t,
                ic::resolve_provider(route),
                12.5,
                t.content_secondary,
            ))
            .child(text(label).font(typo::mono()).color(t.content_secondary));
    } else if let Some((best_cli, pct)) = s.footer_usage.tightest_cli() {
        // Exact `IncodeUsageChip`: ONE compact chip `[icon] [MiniBar] 81% 2h 14m`
        let tight_win = [&best_cli.session, &best_cli.weekly, &best_cli.monthly]
            .into_iter()
            .flatten()
            .max_by_key(|w| w.used_percent);
        let label = match tight_win.and_then(|w| w.reset_duration_label(now_ms)) {
            Some(dur) => format!("{pct}% {dur}"),
            None => format!("{pct}%"),
        };
        trigger_row = trigger_row
            .child(glass_icon(
                t,
                ic::resolve_provider(&best_cli.provider),
                12.5,
                t.content_secondary,
            ))
            .child(usage_mini_bar(pct, t))
            .child(text(label).font(typo::mono()).color(t.content_secondary));
    } else if let Some(usd) = s.footer_usage.incord_balance_usd {
        trigger_row = trigger_row
            .child(glass_icon(t, &ic::INCORD_MARK, 12.0, t.logo))
            .child(
                text(format!("${usd:.2}"))
                    .font(typo::mono())
                    .color(t.content_secondary),
            );
    } else if let Some(credit) = s.footer_usage.api_credits.first() {
        trigger_row = trigger_row
            .child(glass_icon(
                t,
                ic::resolve_provider(&credit.route),
                12.0,
                t.content_secondary,
            ))
            .child(
                text(credit.display_value())
                    .font(typo::mono())
                    .color(t.content_secondary),
            );
    } else {
        let icon_glyph = if !active_norm.is_empty() {
            ic::resolve_provider(&active_norm)
        } else {
            &ic::INCORD_MARK
        };
        trigger_row = trigger_row
            .child(glass_icon(t, icon_glyph, 12.5, t.content_muted))
            .child(
                text(if s.usage_polling { "···" } else { "usage" })
                    .font(typo::small())
                    .color(t.content_faint),
            );
    }

    // ── Popover body: 3-view `UsageProviderChip` (`Usage` / `Accounts` / `AddAccount`) or `IncodeUsageChip` ──
    let pop_width = if supports_accounts && s.footer_usage_view == FooterUsageView::Accounts {
        350.0
    } else {
        330.0
    };

    let body = if supports_accounts && s.footer_usage_view == FooterUsageView::Accounts {
        footer_accounts_picker_view(s, t, &active_norm, active_title, &accounts, &active_acc_id)
    } else if supports_accounts && s.footer_usage_view == FooterUsageView::AddAccount {
        footer_add_account_view(s, t, kit, &active_norm, active_title)
    } else {
        footer_usage_details_view(
            s,
            t,
            is_single_cli_mode,
            supports_accounts,
            &active_norm,
            active_title,
            single_cli,
            active_account,
            active_identity,
            &active_acc_id,
        )
    };

    glass_popover(
        "footer-usage-pop",
        t,
        kit,
        overlays,
        open,
        Placement::TopStart,
        pop_width,
        trigger_row,
        body,
        |s: &mut WatchmanState| s.close_popovers(),
    )
}

#[allow(clippy::too_many_arguments)]
fn footer_usage_details_view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    is_single_cli_mode: bool,
    supports_accounts: bool,
    active_norm: &str,
    active_title: &str,
    single_cli: Option<&ProviderUsageItem>,
    active_account: Option<&ProviderAccountRecord>,
    active_identity: Option<&watchman_engine::AccountIdentity>,
    active_acc_id: &str,
) -> El {
    let header_title = if is_single_cli_mode {
        format!("{active_title} usage")
    } else {
        "Incode usage".into()
    };
    let header_icon = if is_single_cli_mode {
        ic::resolve_provider(active_norm)
    } else {
        &ic::INCORD_MARK
    };

    // Account name + plan + email subtitle row (clickable to switch accounts — exact `UsageDetailsHeader`)
    let account_email_row = if supports_accounts {
        let acc_label = active_account
            .map(|a| a.label.as_str())
            .unwrap_or("Default account");
        let display_label = if s.mask_emails && acc_label.contains('@') {
            "•••@•••".to_string()
        } else {
            acc_label.to_string()
        };
        let mut sub_parts = Vec::new();
        if let Some(id) = active_identity {
            if let Some(ref plan) = id.plan
                && !plan.trim().is_empty()
            {
                sub_parts.push(plan.trim().to_string());
            }
            if let Some(ref em) = id.email
                && !em.trim().is_empty()
            {
                sub_parts.push(if s.mask_emails {
                    "•••@•••".to_string()
                } else {
                    em.trim().to_string()
                });
            }
        }
        let email_sub = sub_parts.join(" · ");

        Some(
            row()
                .key("footer-acc-switch-row")
                .role("button")
                .label(format!("Switch {active_title} account"))
                .help("Click to view all accounts & switch")
                .px(4.0)
                .py(2.0)
                .gap(4.0)
                .center_y()
                .radius(4.0)
                .clip_rounded(4.0)
                .hover(t.selection_subtle)
                .on_press(|s: &mut WatchmanState| {
                    s.footer_usage_view = FooterUsageView::Accounts;
                })
                .child(
                    text(display_label)
                        .font(typo::small())
                        .color(t.content_secondary)
                        .truncate(),
                )
                .children((!email_sub.is_empty()).then(|| {
                    text(email_sub)
                        .font(typo::badge())
                        .color(t.content_faint)
                        .truncate()
                }))
                .child(glass_icon(t, &ic::CHEVRON_RIGHT, 11.0, t.content_faint)),
        )
    } else {
        None
    };

    let title_row = row()
        .w_full()
        .center_y()
        .gap(6.0)
        .child(
            text(header_title)
                .font(typo::label())
                .color(t.content)
                .truncate(),
        )
        .children(is_single_cli_mode.then_some(single_cli).flatten().map(|cli| {
            badge(
                t,
                cli.status.clone(),
                if cli.status == "ok" { t.sage } else { t.skill },
            )
        }));

    let mut title_col = col()
        .grow(1.0)
        .min_w(0.0)
        .gap(1.0)
        .child(title_row);
    if let Some(acc_row) = account_email_row {
        title_col = title_col.child(acc_row);
    } else {
        title_col = title_col.child(
            text(if is_single_cli_mode {
                "Active provider rate limits"
            } else {
                "Every API provider and CLI this session can use"
            })
            .font(typo::small())
            .color(t.content_faint)
            .truncate(),
        );
    }

    // Header row: left grows with min_w(0.0) so right-side Refresh stays cleanly INSIDE the popup!
    let header = row()
        .w_full()
        .px(4.0)
        .pb(6.0)
        .gap(8.0)
        .center_y()
        .justify_between()
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .center_y()
                .gap(8.0)
                .child(
                    el().size(26.0, 26.0)
                        .center()
                        .radius(7.0)
                        .fill(t.content.alpha(0.06))
                        .border(t.hair, t.stroke)
                        .child(glass_icon(t, header_icon, 15.0, t.content)),
                )
                .child(title_col),
        )
        .child(icon_button(
            t,
            "usage-pop-refresh",
            &ic::REFRESH,
            "Refresh usage now",
            22.0,
            s.usage_polling,
            false,
            |s: &mut WatchmanState| s.refresh_usage(),
        ));

    let mut content = col()
        .w_full()
        .max_h(360.0)
        .scroll(ScrollSpec::default())
        .gap(8.0);
    let now_ms = current_unix_ms();
    let show_remaining = s.providers.snapshot.prefs.show_remaining_usage;

    if is_single_cli_mode {
        // Single-provider mode (`UsageProviderChip`): show ONLY the selected provider's usage — NEVER other providers!
        // Status badge is already in the header; each model group (`Gemini Models`, `Claude and GPT models`) gets its own card.
        if let Some(cli) = single_cli {
            content = content.child(single_provider_usage_blocks(cli, show_remaining, now_ms, t));
        } else {
            let reason = s
                .provider_unavailable_reason(active_norm)
                .map(|b| format!("{active_title}: {b}. Sign in or add an account below."))
                .unwrap_or_else(|| format!("No live {active_title} usage read yet."));
            content = content.child(
                col().w_full().px(4.0).py(8.0).child(
                    text(if s.usage_polling {
                        format!("Reading live {active_title} usage...")
                    } else {
                        reason
                    })
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
                ),
            );
        }

        // Smart Switch suggestion when active account is >=80% or exhausted
        if supports_accounts
            && let Some(alt) = s.best_alternative_account(active_norm, active_acc_id)
        {
            let prov_cl = active_norm.to_string();
            let alt_id = alt.id.clone();
            let alt_pct = s
                .usage_for_account(active_norm, &alt.id)
                .and_then(|u| u.tightest_percent())
                .unwrap_or(0);
            content = content.child(
                row()
                    .key("footer-switch-suggestion")
                    .w_full()
                    .px(8.0)
                    .py(7.0)
                    .gap(8.0)
                    .center_y()
                    .justify_between()
                    .radius(8.0)
                    .fill(t.content.alpha(0.05))
                    .border(t.hair, t.stroke)
                    .child(
                        col()
                            .grow(1.0)
                            .min_w(0.0)
                            .gap(1.0)
                            .child(
                                text("Running low · switch to")
                                    .font(typo::badge())
                                    .color(t.content_faint),
                            )
                            .child(
                                text(format!("{} ({}% used)", alt.label, alt_pct))
                                    .font(typo::small())
                                    .color(t.content)
                                    .truncate(),
                            ),
                    )
                    .child(button(
                        t,
                        "footer-switch-suggestion-btn",
                        "Switch",
                        ButtonKind::Primary,
                        ButtonSize::Xs,
                        None,
                        None,
                        None,
                        move |s: &mut WatchmanState| {
                            s.select_provider_account(&prov_cl, &alt_id);
                            s.close_popovers();
                        },
                    )),
            );
        }
    } else {
        // Global / Incode router mode (`IncodeUsageChip`): show ALL API providers & all connected CLIs
        let has_api_pool_keys = s
            .providers
            .snapshot
            .api_pool
            .as_ref()
            .is_some_and(|p| p.providers.iter().any(|pr| pr.has_free_key || pr.has_paid_key));
        if s.footer_usage.incord_balance_usd.is_some()
            || !s.footer_usage.api_credits.is_empty()
            || has_api_pool_keys
        {
            let mut api_sec = col().w_full().gap(4.0).child(
                text("API providers")
                    .font(typo::small())
                    .color(t.content_muted),
            );
            let mut listed_routes = std::collections::BTreeSet::new();
            if let Some(usd) = s.footer_usage.incord_balance_usd {
                listed_routes.insert("incord".to_string());
                api_sec = api_sec.child(credit_row(
                    t,
                    "Incord",
                    "incord",
                    format!("${usd:.2} left"),
                    usd <= 0.0,
                ));
            }
            for c in &s.footer_usage.api_credits {
                listed_routes.insert(c.route.to_ascii_lowercase());
                let low = c.limited && c.left_usd.is_some_and(|v| v <= 0.0);
                api_sec = api_sec.child(credit_row(t, &c.title, &c.route, c.display_value(), low));
            }
            if let Some(pool) = s.providers.snapshot.api_pool.as_ref() {
                for pr in &pool.providers {
                    let route = pr.id.to_ascii_lowercase();
                    if (!pr.has_free_key && !pr.has_paid_key) || listed_routes.contains(&route) {
                        continue;
                    }
                    let status = if pr.has_paid_key {
                        "API key active"
                    } else {
                        "Free key active"
                    };
                    api_sec = api_sec.child(credit_row(
                        t,
                        &pr.name,
                        &route,
                        status.into(),
                        false,
                    ));
                }
            }
            content = content.child(api_sec);
        }

        let def_norm = WatchmanState::normalize_provider_id(&s.providers.snapshot.prefs.default_harness);
        let mut visible_provs: Vec<&ProviderUsageItem> = s
            .footer_usage
            .providers
            .iter()
            .filter(|p| p.status != "unavailable")
            .collect();
        if !def_norm.is_empty() {
            visible_provs.sort_by_key(|p| {
                if WatchmanState::normalize_provider_id(&p.provider) == def_norm {
                    0u8
                } else {
                    1u8
                }
            });
        }
        for prov in visible_provs {
            content = content.child(provider_usage_card(prov, show_remaining, now_ms, t));
        }

        if s.footer_usage.providers.is_empty()
            && s.footer_usage.incord_balance_usd.is_none()
            && s.footer_usage.api_credits.is_empty()
            && !has_api_pool_keys
        {
            content = content.child(
                col().w_full().px(4.0).py(8.0).child(
                    text(if s.usage_polling {
                        "Reading live CLI & API usage..."
                    } else {
                        "No provider usage read yet. Sign in to Claude, Codex, Antigravity, or add API keys."
                    })
                    .font(typo::small())
                    .color(t.content_muted)
                    .wrap(),
                ),
            );
        }
    }

    // Bottom account actions bar (`Add account` + `Manage accounts…`) right inside the footer popover!
    let actions_bar = if supports_accounts {
        row()
            .w_full()
            .pt(4.0)
            .gap(6.0)
            .child(
                button(
                    t,
                    "footer-add-acc-btn",
                    "Add account",
                    ButtonKind::Secondary,
                    ButtonSize::Xs,
                    Some(&ic::PLUS),
                    None,
                    Some("Sign in and add another account profile"),
                    |s: &mut WatchmanState| s.footer_start_add_account(),
                )
                .grow(1.0)
                .justify_center(),
            )
            .child(
                button(
                    t,
                    "footer-manage-acc-btn",
                    "Manage accounts",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    Some(&ic::SETTINGS),
                    None,
                    Some("Open Settings → Providers → Accounts"),
                    |s: &mut WatchmanState| s.open_manage_provider_accounts(),
                )
                .grow(1.0)
                .justify_center(),
            )
    } else {
        row().w_full().pt(4.0).child(
            button(
                t,
                "footer-manage-acc-btn",
                "Manage providers…",
                ButtonKind::Ghost,
                ButtonSize::Xs,
                Some(&ic::SETTINGS),
                None,
                Some("Open Settings → Providers"),
                |s: &mut WatchmanState| s.open_manage_provider_accounts(),
            )
            .grow(1.0)
            .justify_center(),
        )
    };

    col()
        .w_full()
        .padding(10.0)
        .gap(4.0)
        .child(header)
        .child(menu_divider(t))
        .child(content)
        .child(menu_divider(t))
        .child(actions_bar)
}

/// View 2 of Footer AI popover (`ProviderAccountPicker` from `UsageProviderChip.tsx`):
/// Lists every account with label, plan, email, status, live 5h/7d bars, `+ Add account`, & `Manage accounts…`.
fn footer_accounts_picker_view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    provider: &str,
    provider_title: &str,
    accounts: &[ProviderAccountRecord],
    active_acc_id: &str,
) -> El {
    let header = row()
        .w_full()
        .gap(6.0)
        .center_y()
        .child(icon_button(
            t,
            "footer-acc-back",
            &ic::ARROW_LEFT,
            "Back to usage",
            22.0,
            false,
            false,
            |s: &mut WatchmanState| s.footer_usage_view = FooterUsageView::Usage,
        ))
        .child(
            text(format!("{provider_title} accounts"))
                .font(typo::label())
                .color(t.content),
        );

    let mut list = col()
        .key(format!("footer-accounts-list-{provider}"))
        .w_full()
        .max_h(280.0)
        .scroll(ScrollSpec::default())
        .gap(4.0);

    for acc in accounts {
        let selected = acc.id == active_acc_id;
        let ident = s.identity_for_account(provider, &acc.id);
        let usage = s.usage_for_account(provider, &acc.id);
        let mut sub_bits = Vec::new();
        if let Some(id) = ident {
            if let Some(ref plan) = id.plan
                && !plan.trim().is_empty()
            {
                sub_bits.push(plan.trim().to_string());
            }
            if let Some(ref em) = id.email
                && !em.trim().is_empty()
            {
                sub_bits.push(if s.mask_emails {
                    "•••@•••".to_string()
                } else {
                    em.trim().to_string()
                });
            }
        }
        let subtitle = sub_bits.join(" · ");

        let (status_txt, status_col) = if acc.is_api_key() {
            ("API key", t.sage)
        } else if let Some(u) = usage {
            if u.status == "unavailable" {
                ("Not signed in", t.content_faint)
            } else if u.tightest_percent().is_some_and(|p| p >= 100) {
                ("Limit reached", t.danger)
            } else if u.tightest_percent().is_some_and(|p| p >= 80) {
                ("Low", srgb(251, 191, 36))
            } else if u.status == "ok" {
                ("Ready", t.sage)
            } else {
                ("—", t.content_faint)
            }
        } else {
            ("—", t.content_faint)
        };

        let mut meters_col = col().w_full().gap(3.0);
        let now_ms = current_unix_ms();
        let show_remaining = s.providers.snapshot.prefs.show_remaining_usage;
        if let Some(u) = usage
            && provider == "antigravity"
            && u.groups.len() > 1
        {
            meters_col = meters_col.child(
                text(status_txt).font(typo::badge()).color(status_col),
            );
            for g in &u.groups {
                let low = g.label.to_ascii_lowercase();
                let short_lbl = if low.contains("claude") || low.contains("gpt") {
                    "Claude & GPT"
                } else if low.contains("gemini") {
                    "Google"
                } else {
                    g.label.as_str()
                };
                let mut g_row = row().w_full().center_y().justify_between().gap(6.0).child(
                    text(short_lbl)
                        .font(typo::badge())
                        .color(t.content_faint)
                        .truncate(),
                );
                let mut g_bars = row().center_y().gap(6.0);
                for win in [&g.session, &g.weekly].into_iter().flatten() {
                    let pct = win.used_percent.min(100);
                    let shown = if show_remaining {
                        100u8.saturating_sub(pct)
                    } else {
                        pct
                    };
                    let tone = tone_color(pct, t);
                    let bar_w =
                        (30.0 * (shown as f32 / 100.0)).max(if shown > 0 { 2.0 } else { 0.0 });
                    let lbl_txt = match win.reset_duration_label(now_ms) {
                        Some(dur) => format!("{} · {dur}", win.label),
                        None => win.label.clone(),
                    };
                    g_bars = g_bars.child(
                        row()
                            .center_y()
                            .gap(3.0)
                            .help(format!("{}: {}", g.label, win.reset_countdown_label(now_ms)))
                            .child(text(lbl_txt).font(typo::badge()).color(t.content_faint))
                            .child(
                                row()
                                    .w(30.0)
                                    .h(4.0)
                                    .radius(2.0)
                                    .clip_rounded(2.0)
                                    .fill(t.content.alpha(0.14))
                                    .child(el().w(bar_w).h(4.0).radius(2.0).fill(tone)),
                            )
                            .child(text(format!("{shown}%")).font(typo::badge()).color(tone)),
                    );
                }
                g_row = g_row.child(g_bars);
                meters_col = meters_col.child(g_row);
            }
        } else {
            let mut meters_row = row().w_full().center_y().gap(8.0).child(
                text(status_txt).font(typo::badge()).color(status_col),
            );
            if let Some(u) = usage {
                for win in [&u.session, &u.weekly, &u.monthly].into_iter().flatten() {
                    let pct = win.used_percent.min(100);
                    let shown = if show_remaining {
                        100u8.saturating_sub(pct)
                    } else {
                        pct
                    };
                    let tone = tone_color(pct, t);
                    let bar_w =
                        (36.0 * (shown as f32 / 100.0)).max(if shown > 0 { 2.0 } else { 0.0 });
                    let lbl_txt = match win.reset_duration_label(now_ms) {
                        Some(dur) => format!("{} · {dur}", win.label),
                        None => win.label.clone(),
                    };
                    meters_row = meters_row.child(
                        row()
                            .center_y()
                            .gap(4.0)
                            .help(win.reset_countdown_label(now_ms))
                            .child(text(lbl_txt).font(typo::badge()).color(t.content_faint))
                            .child(
                                row()
                                    .w(36.0)
                                    .h(4.0)
                                    .radius(2.0)
                                    .clip_rounded(2.0)
                                    .fill(t.content.alpha(0.14))
                                    .child(el().w(bar_w).h(4.0).radius(2.0).fill(tone)),
                            )
                            .child(text(format!("{shown}%")).font(typo::badge()).color(tone)),
                    );
                }
            }
            meters_col = meters_col.child(meters_row);
        }

        let prov_cl = provider.to_string();
        let acc_id_cl = acc.id.clone();
        list = list.child(
            row()
                .key(format!("footer-acc-row-{}", acc.id))
                .role("button")
                .label(format!("Use account {}", acc.label))
                .w_full()
                .px(8.0)
                .py(7.0)
                .gap(8.0)
                .center_y()
                .radius(8.0)
                .clip_rounded(8.0)
                .fill(if selected {
                    t.accent.alpha(0.12)
                } else {
                    t.content.alpha(0.04)
                })
                .border(t.hair, if selected { t.accent.alpha(0.35) } else { t.stroke })
                .hover(t.selection_subtle)
                .on_press(move |s: &mut WatchmanState| {
                    s.select_provider_account(&prov_cl, &acc_id_cl);
                    s.footer_usage_view = FooterUsageView::Usage;
                })
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(3.0)
                        .child(
                            row()
                                .w_full()
                                .center_y()
                                .gap(6.0)
                                .child(
                                    text(if s.mask_emails && acc.label.contains('@') {
                                        "•••@•••".to_string()
                                    } else {
                                        acc.label.clone()
                                    })
                                    .font(typo::label())
                                    .color(t.content)
                                    .truncate(),
                                )
                                .children((!subtitle.is_empty()).then(|| {
                                    text(subtitle)
                                        .font(typo::badge())
                                        .color(t.content_faint)
                                        .truncate()
                                })),
                        )
                        .child(meters_col),
                )
                .children(selected.then(|| glass_icon(t, &ic::CHECK, 13.0, t.accent))),
        );
    }

    col()
        .key("footer-accounts-view")
        .w_full()
        .padding(10.0)
        .gap(6.0)
        .child(header)
        .child(
            text("Each conversation stays pinned to the account that started it.")
                .font(typo::badge())
                .color(t.content_faint)
                .wrap(),
        )
        .child(list)
        .child(menu_divider(t))
        .child(
            row()
                .w_full()
                .gap(6.0)
                .child(
                    button(
                        t,
                        "footer-add-acc-btn",
                        "Add account",
                        ButtonKind::Secondary,
                        ButtonSize::Xs,
                        Some(&ic::PLUS),
                        None,
                        None,
                        |s: &mut WatchmanState| s.footer_start_add_account(),
                    )
                    .grow(1.0)
                    .justify_center(),
                )
                .child(
                    button(
                        t,
                        "footer-manage-acc-btn",
                        "Manage accounts…",
                        ButtonKind::Ghost,
                        ButtonSize::Xs,
                        Some(&ic::SETTINGS),
                        None,
                        None,
                        |s: &mut WatchmanState| s.open_manage_provider_accounts(),
                    )
                    .grow(1.0)
                    .justify_center(),
                ),
        )
}

/// View 3 of Footer AI popover (`AddProviderAccount` from `UsageProviderChip.tsx`):
/// Runs REAL OAuth / CLI / API-key sign-in before adding the new account profile.
fn footer_add_account_view(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    provider: &str,
    provider_title: &str,
) -> El {
    let busy = s.providers.busy.is_some();
    let supports_api_key = provider != "antigravity";
    let use_api_key = supports_api_key && s.footer_add_account_auth == "apiKey";
    let prov_enter = provider.to_string();
    let prov_submit = provider.to_string();

    let header = row()
        .w_full()
        .gap(6.0)
        .center_y()
        .child(icon_button(
            t,
            "footer-add-back",
            &ic::ARROW_LEFT,
            "Back to accounts",
            22.0,
            false,
            false,
            |s: &mut WatchmanState| s.footer_usage_view = FooterUsageView::Accounts,
        ))
        .child(
            text(format!("Add {provider_title} account"))
                .font(typo::label())
                .color(t.content),
        );

    let auth_toggle = supports_api_key.then(|| {
        let sub_active = !use_api_key;
        let sub_el = el()
            .key("footer-add-auth-sub")
            .role("radio")
            .label("Sign in with browser")
            .grow(1.0)
            .h(24.0)
            .center()
            .radius(5.0)
            .clip_rounded(5.0)
            .fill(if sub_active {
                t.selection
            } else {
                Color::TRANSPARENT
            })
            .hover(t.selection_subtle)
            .on_press(|s: &mut WatchmanState| s.footer_add_account_auth = "subscription".into())
            .child(
                text("Browser sign-in")
                    .font(typo::small())
                    .color(if sub_active { t.content } else { t.content_muted }),
            );
        let key_el = el()
            .key("footer-add-auth-key")
            .role("radio")
            .label("API key")
            .grow(1.0)
            .h(24.0)
            .center()
            .radius(5.0)
            .clip_rounded(5.0)
            .fill(if use_api_key {
                t.selection
            } else {
                Color::TRANSPARENT
            })
            .hover(t.selection_subtle)
            .on_press(|s: &mut WatchmanState| s.footer_add_account_auth = "apiKey".into())
            .child(
                text("API key")
                    .font(typo::small())
                    .color(if use_api_key { t.content } else { t.content_muted }),
            );
        row()
            .w_full()
            .padding(2.0)
            .gap(4.0)
            .radius(6.0)
            .fill(t.content.alpha(0.04))
            .border(t.hair, t.stroke)
            .child(if sub_active {
                with_glass_pressed_edge(sub_el, t, 5.0)
            } else {
                sub_el
            })
            .child(if use_api_key {
                with_glass_pressed_edge(key_el, t, 5.0)
            } else {
                key_el
            })
    });

    col()
        .key("footer-add-account-view")
        .w_full()
        .padding(10.0)
        .gap(8.0)
        .child(header)
        .child(
            text("Name this profile, then sign in through the real CLI flow.")
                .font(typo::badge())
                .color(t.content_faint)
                .wrap(),
        )
        .child(
            glass_input(
                t,
                kit,
                "footer-add-acc-name",
                &s.footer_add_account_name,
                "Account name (e.g. Work, Personal)",
                None,
                |s: &mut WatchmanState| &mut s.footer_add_account_name,
            )
            .on_key(move |s: &mut WatchmanState, ev, _| {
                if ev.key == Key::Enter {
                    s.footer_submit_add_account(prov_enter.clone());
                    true
                } else {
                    false
                }
            }),
        )
        .children(auth_toggle)
        .children(use_api_key.then(|| {
            glass_input(
                t,
                kit,
                "footer-add-apikey-in",
                &s.footer_add_account_key,
                "Paste API key...",
                Some(&ic::KEY),
                |s: &mut WatchmanState| &mut s.footer_add_account_key,
            )
        }))
        .child(
            row()
                .w_full()
                .justify_end()
                .gap(6.0)
                .child(button(
                    t,
                    "footer-add-cancel",
                    "Cancel",
                    ButtonKind::Ghost,
                    ButtonSize::Sm,
                    None,
                    None,
                    None,
                    |s: &mut WatchmanState| s.footer_usage_view = FooterUsageView::Accounts,
                ))
                .child(button(
                    t,
                    "footer-add-acc-submit",
                    if busy { "Signing in…" } else { "Sign in & add" },
                    ButtonKind::Primary,
                    ButtonSize::Sm,
                    Some(&ic::PLUS),
                    None,
                    None,
                    move |s: &mut WatchmanState| s.footer_submit_add_account(prov_submit.clone()),
                )),
        )
}

fn usage_mini_bar(pct: u8, t: &WatchmanTheme) -> El {
    let pct = pct.min(100);
    let fill = tone_color(pct, t);
    let fill_w = (26.0 * (pct as f32 / 100.0)).max(if pct > 0 { 2.0 } else { 0.0 });
    row()
        .w(26.0)
        .h(4.0)
        .radius(2.0)
        .clip_rounded(2.0)
        .fill(t.content.alpha(0.14))
        .child(el().w(fill_w).h(4.0).radius(2.0).fill(fill))
}

/// Single-provider usage blocks for the Footer AI popover:
/// - No duplicate provider title or `ok` badge (both live in the popover header!)
/// - Multi-bucket providers (e.g. Antigravity: `Gemini Models` and `Claude and GPT models`)
///   render each bucket in its OWN separate card box, each showing exact time left to reset.
fn single_provider_usage_blocks(
    prov: &ProviderUsageItem,
    show_remaining: bool,
    now_ms: i64,
    t: &WatchmanTheme,
) -> El {
    let mut wrap = col()
        .key(format!("usage-card-{}", prov.provider))
        .w_full()
        .gap(8.0);

    if prov.groups.len() > 1 {
        for (idx, group) in prov.groups.iter().enumerate() {
            let mut card = col()
                .key(format!("usage-group-{}-{idx}", prov.provider))
                .w_full()
                .padding(9.0)
                .gap(7.0)
                .radius(8.0)
                .clip_rounded(8.0)
                .fill(t.content.alpha(0.045))
                .border(t.hair, t.stroke)
                .child(
                    text(group.label.clone())
                        .font(typo::label())
                        .color(t.content_secondary),
                );
            for win in [&group.session, &group.weekly].into_iter().flatten() {
                card = card.child(window_progress_row(win, show_remaining, now_ms, t));
            }
            wrap = wrap.child(card);
        }
    } else {
        let mut card = col()
            .w_full()
            .padding(9.0)
            .gap(7.0)
            .radius(8.0)
            .clip_rounded(8.0)
            .fill(t.content.alpha(0.045))
            .border(t.hair, t.stroke);
        for win in [&prov.session, &prov.weekly, &prov.monthly]
            .into_iter()
            .flatten()
        {
            card = card.child(window_progress_row(win, show_remaining, now_ms, t));
        }
        wrap = wrap.child(card);
    }

    if let Some(err) = &prov.error {
        wrap = wrap.child(text(err.clone()).font(typo::small()).color(t.skill).wrap());
    }
    wrap
}

fn provider_usage_card(
    prov: &ProviderUsageItem,
    show_remaining: bool,
    now_ms: i64,
    t: &WatchmanTheme,
) -> El {
    let mut card = col()
        .key(format!("usage-card-{}", prov.provider))
        .w_full()
        .padding(8.0)
        .gap(6.0)
        .radius(8.0)
        .clip_rounded(8.0)
        .fill(t.content.alpha(0.04))
        .border(t.hair, t.stroke)
        .child(
            row()
                .w_full()
                .center_y()
                .justify_between()
                .child(
                    row()
                        .center_y()
                        .gap(6.0)
                        .child(glass_icon(t, ic::resolve_provider(&prov.provider), 13.5, t.content))
                        .child(text(prov.label.clone()).font(typo::label()).color(t.content)),
                )
                .child(badge(
                    t,
                    prov.status.clone(),
                    if prov.status == "ok" { t.sage } else { t.skill },
                )),
        );

    // For Antigravity (multiple model groups like "Gemini Models", "Claude and GPT models")
    if prov.groups.len() > 1 {
        for group in &prov.groups {
            let mut grp_col = col().w_full().gap(5.0).pt(2.0).child(
                text(group.label.clone())
                    .font(typo::small())
                    .color(t.content_secondary),
            );
            for win in [&group.session, &group.weekly].into_iter().flatten() {
                grp_col = grp_col.child(window_progress_row(win, show_remaining, now_ms, t));
            }
            card = card.child(grp_col);
        }
    } else {
        for win in [&prov.session, &prov.weekly, &prov.monthly].into_iter().flatten() {
            card = card.child(window_progress_row(win, show_remaining, now_ms, t));
        }
    }

    if let Some(err) = &prov.error {
        card = card.child(text(err.clone()).font(typo::small()).color(t.skill).wrap());
    }
    card
}

/// Exact Watchman `UsageWindowCard` layout:
/// - Top: window title (`Session (5h)` / `Weekly (7d)` / `Monthly (30d)`) + `{pct}% used`
/// - Middle: progress bar (respects `show_remaining`)
/// - Bottom: `{remaining}% remaining` + exact reset countdown (`Resets in 2h 14m` / `Resets now` / `5h window`)
fn window_progress_row(
    win: &UsageWindow,
    show_remaining: bool,
    now_ms: i64,
    t: &WatchmanTheme,
) -> El {
    let pct = win.used_percent.min(100);
    let rem = 100u8.saturating_sub(pct);
    let shown = if show_remaining { rem } else { pct };
    let rest = 100u8.saturating_sub(shown);
    let fill = tone_color(pct, t);
    let title = match win.label.as_str() {
        "5h" => "Session (5h)",
        "7d" => "Weekly (7d)",
        "30d" => "Monthly (30d)",
        other => other,
    };
    let reset_txt = win.reset_countdown_label(now_ms);
    let reset_tip = win.resets_at.as_deref().unwrap_or(reset_txt.as_str());

    col()
        .w_full()
        .min_w(0.0)
        .gap(3.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .justify_between()
                .gap(8.0)
                .child(text(title).font(typo::small()).color(t.content_muted).min_w(0.0).shrink().truncate())
                .child(el().shrink_by(0.0).child(text(format!("{pct}% used")).font(typo::mono()).color(fill))),
        )
        .child(
            row()
                .w_full()
                .h(5.0)
                .radius(2.5)
                .clip_rounded(2.5)
                .fill(t.content.alpha(0.12))
                .children((shown > 0).then(|| {
                    el().grow(shown as f32).min_w(3.0).h(5.0).radius(2.5).fill(fill)
                }))
                .children((rest > 0).then(|| el().grow(rest as f32).h(5.0))),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .justify_between()
                .gap(8.0)
                .child(
                    el().shrink_by(0.0).child(
                        text(format!("{rem}% remaining"))
                            .font(typo::badge())
                            .color(t.content_faint),
                    ),
                )
                .child(
                    text(reset_txt.clone())
                        .font(typo::badge())
                        .color(t.content_secondary)
                        .help(format!("Reset time: {reset_tip}"))
                        .min_w(0.0)
                        .shrink()
                        .truncate(),
                ),
        )
}

fn credit_row(t: &WatchmanTheme, name: &str, route: &str, val: String, low: bool) -> El {
    row()
        .w_full()
        .min_w(0.0)
        .px(8.0)
        .py(6.0)
        .center_y()
        .justify_between()
        .gap(8.0)
        .radius(dim::RADIUS_CHIP)
        .fill(t.content.alpha(0.04))
        .border(t.hair, t.stroke)
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .clip_x()
                .center_y()
                .gap(6.0)
                .child(el().shrink_by(0.0).child(glass_icon(t, ic::resolve_provider(route), 13.0, t.content_secondary)))
                .child(text(name.to_string()).font(typo::small()).color(t.content_secondary).min_w(0.0).shrink().truncate()),
        )
        .child(
            el().shrink_by(0.0).child(
                text(val)
                    .font(typo::mono())
                    .color(if low { t.danger } else { t.content }),
            ),
        )
}

/// Exact Watchman `FeedbackButton.tsx` icon opening a frosted glass report popover
/// wired to `POST {gateway}/v1/contact` (`features/feedback/model/feedback.ts` 1:1).
fn feedback_popover(
    s: &WatchmanState,
    t: &WatchmanTheme,
    kit: &Kit,
    overlays: &mut Vec<El>,
) -> El {
    let open = s.active_popover == Some(SessionPopover::FooterFeedback);
    let trigger = icon_button(
        t,
        "footer-feedback",
        &ic::MESSAGE_SQUARE,
        "Report an issue",
        21.0,
        open,
        false,
        |s: &mut WatchmanState| {
            s.feedback_sent = false;
            s.feedback_error = None;
            s.toggle_popover(SessionPopover::FooterFeedback);
        },
    );

    let body = if s.feedback_sent {
        let email_shown = s.feedback_email.text.trim().to_string();
        col()
            .w_full()
            .padding(12.0)
            .gap(10.0)
            .child(
                text(format!(
                    "Thanks, it's sent to the Incord team. A copy is on its way to {email_shown}."
                ))
                .font(typo::small())
                .color(t.content_secondary)
                .wrap(),
            )
            .child(row().w_full().justify_end().child(button(
                t,
                "footer-fb-done",
                "Close",
                ButtonKind::Secondary,
                ButtonSize::Xs,
                None,
                None,
                None,
                |s: &mut WatchmanState| {
                    s.feedback_sent = false;
                    s.close_popovers();
                },
            )))
    } else {
        let kind_row = row()
            .w_full()
            .gap(4.0)
            .children([("bug", "Problem"), ("idea", "Idea"), ("question", "Question")].into_iter().map(
                |(val, lbl)| {
                    let active = s.feedback_kind == val;
                    let val_s = val.to_string();
                    el().key(format!("footer-fb-kind-{val}"))
                        .px(8.0)
                        .py(3.0)
                        .radius(dim::RADIUS_CHIP)
                        .fill(if active {
                            t.selection
                        } else {
                            Color::TRANSPARENT
                        })
                        .hover(t.selection_subtle)
                        .on_press(move |s: &mut WatchmanState| {
                            s.feedback_kind = val_s.clone();
                        })
                        .child(
                            text(lbl)
                                .font(typo::small())
                                .color(if active { t.content } else { t.content_muted }),
                        )
                },
            ));

        let with_sys = s.feedback_with_system;
        let sys_row = row()
            .key("footer-fb-sys-toggle")
            .w_full()
            .center_y()
            .gap(6.0)
            .py(2.0)
            .hover(t.selection_subtle)
            .on_press(|s: &mut WatchmanState| {
                s.feedback_with_system = !s.feedback_with_system;
            })
            .child(
                el().w(14.0)
                    .h(14.0)
                    .radius(3.0)
                    .border(t.hair, if with_sys { t.accent } else { t.stroke })
                    .fill(if with_sys {
                        t.accent.alpha(0.22)
                    } else {
                        Color::TRANSPARENT
                    })
                    .center()
                    .children(with_sys.then(|| {
                        rune::icon(&ic::CHECK, 10.0).color(t.accent)
                    })),
            )
            .child(
                text("Include the Watchman version and system")
                    .font(typo::small())
                    .color(t.content_muted),
            );

        let email_ok = watchman_engine::looks_like_email(&s.feedback_email.text);
        let can_send = !s.feedback_sending && !s.feedback_input.text.trim().is_empty() && email_ok;

        let mut form = col()
            .w_full()
            .padding(12.0)
            .gap(8.0)
            .child(text("Report an issue").font(typo::label()).color(t.content))
            .child(kind_row)
            .child(glass_input(
                t,
                kit,
                "footer-fb-input",
                &s.feedback_input,
                "What happened, and what did you expect?",
                None,
                |s: &mut WatchmanState| &mut s.feedback_input,
            ))
            .child(glass_input(
                t,
                kit,
                "footer-fb-email",
                &s.feedback_email,
                "Your email, for the reply",
                None,
                |s: &mut WatchmanState| &mut s.feedback_email,
            ))
            .child(sys_row);

        if let Some(ref err) = s.feedback_error {
            form = form.child(
                text(err.clone())
                    .font(typo::small())
                    .color(t.danger)
                    .wrap(),
            );
        }

        form.child(
            row()
                .w_full()
                .justify_end()
                .gap(6.0)
                .child(button(
                    t,
                    "footer-fb-cancel",
                    "Cancel",
                    ButtonKind::Ghost,
                    ButtonSize::Xs,
                    None,
                    None,
                    None,
                    |s: &mut WatchmanState| s.close_popovers(),
                ))
                .child(button(
                    t,
                    "footer-fb-send",
                    if s.feedback_sending { "Sending…" } else { "Send" },
                    if can_send {
                        ButtonKind::Primary
                    } else {
                        ButtonKind::Secondary
                    },
                    ButtonSize::Xs,
                    Some(&ic::SEND),
                    None,
                    None,
                    |s: &mut WatchmanState| s.submit_feedback_action(),
                )),
        )
    };

    glass_popover(
        "footer-feedback-pop",
        t,
        kit,
        overlays,
        open,
        Placement::TopStart,
        340.0,
        trigger,
        body,
        |s: &mut WatchmanState| s.close_popovers(),
    )
}

/// Exact Watchman `SocialLinks compact`: `Www` (`incord.ai`), `Github`, `XLogo`, `Linkedin`, `Youtube`.
fn social_links_row(t: &WatchmanTheme) -> El {
    let mut r = row().key("footer-social-links").center_y().gap(2.0);
    for link in SOCIAL_LINKS {
        let url = link.url;
        r = r.child(
            el().key(link.key)
                .role("button")
                .label(link.label)
                .help(link.label)
                .size(21.0, 21.0)
                .center()
                .radius(dim::RADIUS_CHIP)
                .clip_rounded(dim::RADIUS_CHIP)
                .hover(t.selection_subtle)
                .press(t.selection)
                .on_press(move |s: &mut WatchmanState, _tx: &mut rune::Tx| {
                    s.open_link_in_watchman_browser(url.to_string());
                })
                .child(glass_icon(t, link.glyph, 13.0, t.content_muted)),
        );
    }
    r
}

/// Icon-only privacy mask toggle (`Eye` / `EyeOff`, amber when unmasked) matching social icons.
fn privacy_mask_button(s: &WatchmanState, t: &WatchmanTheme) -> El {
    let fg = if s.mask_emails { t.content_muted } else { t.skill };
    let tip = if s.mask_emails {
        "Privacy mask is on — click to show personal details"
    } else {
        "Privacy mask is off — click to hide personal details"
    };
    el().key("footer-mask")
        .role("button")
        .label(tip)
        .help(tip)
        .size(21.0, 21.0)
        .center()
        .radius(dim::RADIUS_CHIP)
        .clip_rounded(dim::RADIUS_CHIP)
        .hover(t.selection_subtle)
        .press(t.selection)
        .on_press(|s: &mut WatchmanState| s.toggle_privacy_mask())
        .child(glass_icon(
            t,
            if s.mask_emails { &ic::EYE_OFF } else { &ic::EYE },
            13.0,
            fg,
        ))
}

fn tone_color(percent: u8, t: &WatchmanTheme) -> Color {
    if percent <= 50 {
        if t.dark { srgb(52, 211, 153) } else { srgb(5, 150, 105) }
    } else if percent <= 80 {
        if t.dark { srgb(251, 191, 36) } else { srgb(217, 119, 6) }
    } else {
        t.danger
    }
}

fn footer_flat_item(
    t: &WatchmanTheme,
    key: &'static str,
    label: &'static str,
    tooltip: &'static str,
    glyph: &'static Icon,
    active: bool,
    on_press: impl Fn(&mut WatchmanState) + 'static,
) -> El {
    let fg = if active { t.accent } else { t.content_muted };
    row()
        .key(key)
        .role("button")
        .label(label)
        .help(tooltip)
        .h(20.0)
        .px(5.0)
        .gap(4.0)
        .center_y()
        .radius(4.0)
        .hover(t.selection_subtle)
        .on_press(on_press)
        .child(glass_icon(t, glyph, 13.0, fg))
        .child(text(label).font(typo::small()).color(fg))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Verifies `footer::view` renders cleanly with positive adaptive token-gain savings without panicking.
    /// Topic: tests
    #[test]
    fn footer_renders_with_live_token_gain_savings() {
        let mut s = WatchmanState {
            page: Page::Workspace,
            ..WatchmanState::default()
        };
        s.mem.records_gain = Some(watchman_engine::WatchmanGainSummary {
            est_saved_tokens: 12_400,
            ..watchman_engine::WatchmanGainSummary::default()
        });
        let t = WatchmanTheme::resolve(watchman_theme::AppearanceParams::default());
        let kit = Kit::neutral(true);
        let mut overlays = Vec::new();
        let _el = view(&s, &t, &kit, &mut overlays);
    }
}
